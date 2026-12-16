// 用 service role 写入。只插入带券商 external_id 的新流水，再把余额改成平台总额。
// 不更新、不删除已有流水，所以不会改到 2026-11-23 和 2026-12-14 那两笔。

import { createClient } from "@supabase/supabase-js";
import { assertSyncOwner, BLOCKED_ASSET_NAMES, OWNER_EMAIL, TRANSFER_CATEGORY } from "./ledger.mjs";

export function createSupabase(env) {
  const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function resolveOwner(supabase, env) {
  const expected = (env.LEDGER_USER_EMAIL || OWNER_EMAIL).trim();
  if (env.LEDGER_USER_ID) {
    const { data, error } = await supabase.auth.admin.getUserById(env.LEDGER_USER_ID);
    if (error || !data?.user) throw new Error("LEDGER_USER_ID 不存在");
    assertSyncOwner({ id: data.user.id, email: data.user.email }, expected);
    return data.user;
  }
  for (let page = 1; page <= 20; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error("无法读取用户列表");
    const found = data.users.find((user) => user.email?.toLowerCase() === expected.toLowerCase());
    if (found) {
      assertSyncOwner({ id: found.id, email: found.email }, expected);
      return found;
    }
    if ((data.users?.length ?? 0) < 200) break;
  }
  throw new Error("没有找到账本主人");
}

export async function loadTransferCategory(supabase) {
  const { data, error } = await supabase
    .from("categories")
    .select("id")
    .eq("label_zh", TRANSFER_CATEGORY)
    .eq("type", "expense")
    .limit(1);
  if (error) throw new Error(error.message);
  return data?.[0]?.id ?? null;
}

export function createLedgerDb(supabase, categoryId) {
  return {
    async findAsset(userId, name) {
      if (BLOCKED_ASSET_NAMES.has(name)) return null;
      const { data, error } = await supabase.from("assets").select("id,name").eq("user_id", userId).eq("name", name);
      if (error) throw new Error(error.message);
      if (data?.length !== 1) return null;
      return data[0];
    },
    async existingExternalIds(userId, ids) {
      const found = new Set();
      for (let index = 0; index < ids.length; index += 100) {
        const chunk = ids.slice(index, index + 100);
        if (!chunk.length) continue;
        const { data, error } = await supabase
          .from("transactions")
          .select("external_id")
          .eq("user_id", userId)
          .in("external_id", chunk);
        if (error) throw new Error(error.message);
        for (const row of data ?? []) found.add(row.external_id);
      }
      return found;
    },
    async insertMovements(userId, assetId, movements) {
      if (!categoryId) throw new Error("没有「内部转账」分类，出入金没有写入");
      for (const movement of movements) {
        if (!/^(bingx:|ibkr:|tiger:)/.test(movement.externalId)) throw new Error("拒绝写入没有券商 id 的流水");
        const { error } = await supabase.from("transactions").insert({
          user_id: userId,
          category_id: categoryId,
          type: "expense",
          amount: movement.amountMyr,
          occurred_on: movement.occurredOn,
          note: movement.note,
          merchant: movement.merchant,
          asset_id: movement.direction === "out" ? assetId : null,
          to_asset_id: movement.direction === "in" ? assetId : null,
          source: "broker",
          is_transfer: true,
          transfer_locked: true,
          external_id: movement.externalId,
          original_amount: movement.originalAmount,
          original_currency: movement.originalCurrency,
          needs_review: false,
          needs_account: false,
          needs_to_account: false,
        });
        if (error && !/duplicate|unique|23505/i.test(error.message)) throw new Error(error.message);
      }
    },
    async setBalance(userId, assetId, name, balance) {
      if (BLOCKED_ASSET_NAMES.has(name)) return 0;
      const { data, error } = await supabase
        .from("assets")
        .update({ balance, updated_at: new Date().toISOString() })
        .eq("id", assetId)
        .eq("user_id", userId)
        .eq("name", name)
        .select("id");
      if (error) throw new Error(error.message);
      return data?.length ?? 0;
    },
  };
}
