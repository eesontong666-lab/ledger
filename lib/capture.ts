import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import { parseReceipt, parseReceiptList, type ListEntry, type TxType } from "@/lib/receiptParser";
import { resolveLegs, type KnownAccount } from "@/lib/accountResolve";
import { CATEGORY_CHOICES, categoryChoiceText, dayHeading, malaysiaNow, pickerCategories, rm, todayISO } from "@/lib/mobile";
import { formatForeign, rateToMYR } from "@/lib/fx";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/supabase/env";

// iPhone 快捷指令调用：截图 → 提取文本 → POST 过来。
// 没有登录 cookie，靠密钥识别用户。密钥有两种带法：
//   /api/capture/<密钥>            （新版快捷指令：整条网址就是“专属链接”，只要贴一次）
//   /api/capture + Authorization 头 （旧版快捷指令）
// 回复里的 message 会被快捷指令用「显示通知」弹出来，所以都写成给人看的句子。

function reply(status: number, message: string, extra: Record<string, unknown> = {}) {
  return Response.json({ ok: status === 200, message, ...extra }, { status });
}

export async function handleCapture(request: Request, token: string | undefined) {
  if (!token) return reply(401, "缺少密钥，请在 App 的「自动化」页面生成后填进快捷指令。");

  let text = "";
  // 新版快捷指令（v2）会多送 v: "2"，它看得懂「先选银行、再选户口」两层选单
  let v2 = false;
  const contentType = request.headers.get("content-type") ?? "";
  try {
    if (contentType.includes("application/json")) {
      const body = await request.json();
      text = String(body.text ?? "");
      v2 = String(body.v ?? "") === "2";
    } else if (contentType.includes("form")) {
      const form = await request.formData();
      text = String(form.get("text") ?? "");
    } else {
      text = await request.text();
    }
  } catch {
    return reply(400, "读不到截图文字。");
  }

  if (!text.trim()) return reply(400, "截图里没有识别到文字。");

  const supabase = createClient<Database>(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });

  // 先看是不是“一张截图里有好几笔”的列表（银行的活动记录）
  const list = parseReceiptList(text, malaysiaNow());
  if (list) return captureList(supabase, token, text, list, v2);

  const parsed = parseReceipt(text, malaysiaNow());
  if (!parsed.amount) {
    return reply(422, "没在截图里找到金额，这笔没有记录。", { parsed });
  }

  // 记账一律用马币。截图上只有外币时，按当天汇率换算，并把原本的外币金额一起存下来。
  // 日期用截图上写的交易日期（这样补记旧的交易会算进正确的月份）；截图没写才用今天
  const today = todayISO();
  const occurredOn = parsed.occurredOn ?? today;
  // 不是今天的，在通知里讲清楚记到了哪一天，免得用户在今天的列表里找不到
  const filedUnder = occurredOn === today ? "" : `（记在 ${dayHeading(occurredOn).label}）`;

  let amountMYR = parsed.amount;
  let original = parsed.original;
  if (parsed.currency !== "MYR") {
    const rate = await rateToMYR(parsed.currency, occurredOn, today);
    if (!rate) {
      return reply(
        422,
        `认出了 ${formatForeign(parsed.amount, parsed.currency)}，但暂时拿不到 ${parsed.currency} 的汇率，这笔没有记录。请稍后再试，或手动记一笔。`,
        { parsed },
      );
    }
    original = { amount: parsed.amount, currency: parsed.currency };
    amountMYR = Math.max(0.01, Math.round(parsed.amount * rate * 100) / 100);
  }

  const book = await loadCaptureBook(supabase, token);
  const legs = resolveLegs(text, book.accounts, {
    selfNames: book.selfName ? [book.selfName] : [],
    direction: parsed.type,
  });
  let categoryLabel = parsed.categoryLabel;
  let uncertain = parsed.ask !== null;
  if (legs.internal) {
    categoryLabel = "内部转账";
    uncertain = false;
  } else if (legs.personTransfer) {
    categoryLabel = "转账给人";
    uncertain = false;
  }

  const { data: saved, error } = await supabase.rpc("capture_transaction", {
    p_token: token,
    p_amount: amountMYR,
    p_merchant: parsed.merchant ?? "",
    p_category_label: categoryLabel,
    p_occurred_on: occurredOn,
    p_raw_text: text,
    p_original_amount: original?.amount,
    p_original_currency: original?.currency,
    p_uncertain: uncertain,
    p_type: parsed.type,
    p_ref_id: legs.refId ?? undefined,
    p_from_asset: legs.fromId || undefined,
    p_to_asset: legs.toId || undefined,
    p_internal: legs.internal,
    p_hint: legs.hint ?? undefined,
    p_to_hint: legs.toHint ?? undefined,
    p_resolved: true,
  });

  if (error) {
    if (error.message.includes("invalid token")) {
      return reply(401, "密钥无效或已重新生成，请更新快捷指令里的密钥。");
    }
    return reply(500, `记账失败：${error.message}`);
  }

  const income = parsed.type === "income";
  // 同一张截图（同一个参考编号）之前记过了
  if ((saved as { duplicate?: boolean } | null)?.duplicate) {
    return reply(200, "👌 已经记过了，没有重复记。", { duplicate: true });
  }
  const who = parsed.merchant ? ` · ${income ? "来自 " : ""}${parsed.merchant}` : "";
  const from = original ? `（${formatForeign(original.amount, original.currency)}）` : "";
  // 数据库可能用了“用户以前给这个商家选的分类”，以它返回的为准
  const result = (saved ?? {}) as SavedOne;
  const category = result.category ?? parsed.categoryLabel;
  const summary = `${income ? "+" : ""}${rm(amountMYR)}${from}${who}`;
  const logged = income ? "✅ 已记收入" : "✅ 已记账";
  // 有好几个账户、又认不出是哪一个：让快捷指令弹出账户选单（先选银行，再选银行里面的户口）
  const accts = result.needs_account || result.account ? await accountsOf(supabase, token) : [];
  let accountAsk: Record<string, unknown> = {};
  if (result.needs_account && result.id) {
    const plan = planAccountQuestion(accts, text, v2);
    if (plan.auto) {
      const set = await setAccount(supabase, token, result.id, plan.auto);
      if (set) result.account = set;
    } else {
      accountAsk = accountQuestion(result.id, plan, summary, parsed.type);
    }
  } else if (result.account) {
    result.account = accountLabel(accts.find((a) => a.name === result.account) ?? { name: result.account, bank: null });
  }
  const tail = filedUnder;

  // 自己户口之间：直接记成内部转账，不算支出。缺的那一边记成未知，快捷指令仍可问转出的户口。
  if (result.confident && result.is_transfer && result.id) {
    const route = `${result.account ?? "未知"} → ${result.to_account ?? "未知"}`;
    const missingTo = result.needs_to_account ? "。去向还不确定，打开 App 选一下" : "";
    return reply(200, `🔁 内部转账 ${summary} · ${route}（不算支出）${missingTo}${tail}`, {
      parsed,
      amountMYR,
      category,
      id: result.id,
      from: result.account ?? null,
      to: result.to_account ?? null,
      ...accountAsk,
    });
  }

  // 没那么确定的转账：先记成「不算收支」，同时让快捷指令问是转账还是支出
  if (result.is_transfer && result.id) {
    return reply(200, `🔁 已记转账 ${summary}（不算${income ? "收入" : "支出"}）${tail}`, {
      parsed,
      amountMYR,
      category,
      ...accountAsk,
      ask: 1,
      id: result.id,
      remember: 0,
      question: `${summary}\n这笔是转账，还是要记${income ? "收入" : "支出"}？`,
      choices: [TRANSFER_CHOICE, ...(await categoryChoices(supabase, parsed.type)).map((c) => c.text)],
    });
  }

  // 分类拿不准：这笔已经先记下了（暂时放在 category），同时让快捷指令弹出选单问用户。
  // 旧版快捷指令不认识 ask，只会显示 message；那笔会留在 App 首页的“还没分类”里等用户选。
  if (result.needs_review && result.id) {
    return reply(200, `${logged} ${summary} · 还没分类${tail}`, {
      parsed,
      amountMYR,
      category,
      ...accountAsk,
      ask: 1,
      id: result.id,
      remember: parsed.ask === "unknown" ? 1 : 0,
      question: `${summary}\n${income ? "这笔进账算哪一类？" : "这笔算哪一类？"}`,
      // 把猜的那一类放最前面，通常点第一个就对
      choices: [
        ...(await categoryChoices(supabase, parsed.type))
          .sort((a, b) => Number(b.label === category) - Number(a.label === category))
          .map((c) => c.text),
        // 分类最后多一个：其实是转账（转给朋友 / 朋友转来），不算收支
        TRANSFER_CHOICE,
      ],
    });
  }

  const into = result.account ? ` → ${result.account}` : "";
  return reply(200, `${logged} ${summary} · ${category}${into}${tail}`, {
    parsed,
    amountMYR,
    category,
    id: result.id,
    ...accountAsk,
  });
}

type Db = ReturnType<typeof createClient<Database>>;

/** 转账选单的第一个选项：选了就不算收支 */
const TRANSFER_CHOICE = "🔁 转账（不算收支）";

// capture_transaction 返回的东西
type SavedOne = {
  id?: string;
  category?: string;
  needs_review?: boolean;
  needs_account?: boolean;
  /** 认出是转账（转给朋友 / 朋友转来 / 自己户口之间），默认不算收支 */
  is_transfer?: boolean;
  /** 已经自动记到的账户名字（没有就是 null）。内部转账时这是转出的那边。 */
  account?: string | null;
  to_account?: string | null;
  needs_to_account?: boolean;
  /** 已经确定是自己户口之间的转账，不用再问分类 */
  confident?: boolean;
  /** 需要问的时候，用户所有账户的名字 */
  accounts?: string[] | null;
};

/** 用户的户口：名字，和它属于哪一间银行（没有银行就是单独的户口，例如 现金、TNG） */
type Acct = { name: string; bank: string | null };

/** 选单上银行前面加的记号，选回来时用它认出「选的是银行，不是户口」 */
const BANK_MARK = "🏦 ";

async function loadCaptureBook(supabase: Db, token: string): Promise<{ accounts: KnownAccount[]; selfName: string | null }> {
  const { data } = await supabase.rpc("capture_accounts", { p_token: token });
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const body = data as { accounts?: KnownAccount[]; self_name?: string | null };
    const accounts = Array.isArray(body.accounts) ? body.accounts : [];
    return {
      accounts: accounts.map((account) => ({
        id: String(account.id ?? ""),
        name: account.name,
        bank: account.bank ?? null,
        aliases: Array.isArray(account.aliases) ? account.aliases : [],
      })),
      selfName: body.self_name ?? null,
    };
  }
  if (Array.isArray(data)) {
    return {
      accounts: (data as Acct[]).map((account) => ({ id: "", name: account.name, bank: account.bank, aliases: [] })),
      selfName: null,
    };
  }
  return { accounts: [], selfName: null };
}

async function accountsOf(supabase: Db, token: string): Promise<Acct[]> {
  const book = await loadCaptureBook(supabase, token);
  return book.accounts.map((account) => ({ name: account.name, bank: account.bank }));
}

/** 显示用：Maybank · Savings；没有银行就只有名字 */
function accountLabel(a: Acct) {
  return a.bank ? `${a.bank} · ${a.name}` : a.name;
}

/** 送回数据库用：Maybank › Savings（同名户口在好几间银行时才分得清） */
function accountKey(a: Acct) {
  return a.bank ? `${a.bank} › ${a.name}` : a.name;
}

const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

function banksOf(accts: Acct[]) {
  return [...new Set(accts.filter((a) => a.bank).map((a) => a.bank as string))];
}

/** 截图上写着哪一间银行（只认得出一间才算） */
function bankOnScreen(accts: Acct[], text: string) {
  const lower = ` ${text.toLowerCase().replace(/\s+/g, " ")} `;
  const hits = banksOf(accts).filter((b) => b.trim().length >= 2 && lower.includes(b.trim().toLowerCase()));
  return hits.length === 1 ? hits[0] : null;
}

type AccountPlan = { auto?: string; choices: string[]; bank: string };

/**
 * 决定账户选单要怎么问：
 *  - 新版快捷指令：先列银行（🏦 Maybank、🏦 CIMB…）和单独的户口；截图上看得出是哪间银行，就直接列那间银行的户口；
 *    那间银行只有一个户口，就不用问（auto）。
 *  - 旧版快捷指令只会弹一次选单：列成「Maybank › Savings」一整排。
 */
function planAccountQuestion(accts: Acct[], text: string, v2: boolean): AccountPlan {
  if (!v2) return { choices: accts.map(accountKey), bank: "" };
  const bank = bankOnScreen(accts, text);
  if (bank) {
    const subs = accts.filter((a) => same(a.bank, bank));
    if (subs.length === 1) return { auto: accountKey(subs[0]), choices: [], bank };
    return { choices: subs.map((a) => a.name), bank };
  }
  return {
    choices: [...banksOf(accts).map((b) => BANK_MARK + b), ...accts.filter((a) => !a.bank).map((a) => a.name)],
    bank: "",
  };
}

/** 把一笔（或用逗号隔开的好几笔）记到某个户口，回传显示用的户口名字 */
async function setAccount(supabase: Db, token: string, ids: string, key: string) {
  const { data, error } = await supabase.rpc("capture_set_account", { p_token: token, p_ids: ids, p_account_name: key });
  if (error) return null;
  return ((data ?? {}) as { account?: string }).account ?? null;
}

/** 让快捷指令弹出“用哪个账户付的？”所需要的栏位。ids 可以是一个 id，或用逗号隔开的好几个。 */
function accountQuestion(ids: string, plan: AccountPlan, what: string, type: TxType = "expense") {
  if (!plan.choices.length) return {};
  const question = plan.bank
    ? `${plan.bank} 里面哪一个户口？`
    : type === "income"
      ? "钱进了哪个账户？"
      : "用哪个账户付的？";
  return {
    ask_account: 1,
    ids,
    account_question: `${what}\n${question}`,
    account_choices: plan.choices,
    account_bank: plan.bank,
  };
}

/** 支出或收入的所有分类（包括用户自己加的），照顺序排好，附上选单要显示的文字。type 不给就两种都要。 */
async function categoryChoices(supabase: Db, type?: TxType): Promise<{ label: string; text: string }[]> {
  let query = supabase.from("categories").select("label_zh, icon, sort_order, type");
  if (type) query = query.eq("type", type);
  const { data } = await query.order("sort_order").order("label_zh");
  const rows = data?.length
    ? data
    : type === "income"
      ? [{ label_zh: "收入", icon: null, type: "income" as const }]
      : CATEGORY_CHOICES.map((c) => ({ label_zh: c.label, icon: null, type: "expense" as const }));
  const typed = rows.map((row) => ({ ...row, type: row.type ?? type ?? "expense" }));
  const visible = type ? pickerCategories(typed, type) : typed;
  return visible.map((c) => ({ label: c.label_zh, text: categoryChoiceText(c.label_zh, c.icon) }));
}

// 跟数据库里的 merchant_key() 一样的算法：只留字母数字、全大写
function merchantKey(name: string | null): string {
  return (name ?? "").replace(/[^\p{L}\p{N}]+/gu, "").toUpperCase();
}

/** 一张截图里的好几笔交易，一次记下。已经记过的（之前敲过两下的）会跳过。 */
async function captureList(supabase: Db, token: string, text: string, list: ListEntry[], v2: boolean) {
  const today = todayISO();
  const seen = new Map<string, number>();
  const items = list.map((e) => {
    const date = e.occurredOn ?? today;
    const key = `${e.type}|${date}|${e.amount.toFixed(2)}|${merchantKey(e.merchant)}`;
    const nth = (seen.get(key) ?? 0) + 1;
    seen.set(key, nth);
    return {
      type: e.type,
      amount: e.amount,
      merchant: e.merchant ?? "",
      category: e.categoryLabel,
      date,
      uncertain: e.ask !== null,
      nth,
    };
  });

  const { data, error } = await supabase.rpc("capture_transactions_bulk", {
    p_token: token,
    p_items: items,
    p_raw_text: text,
  });
  if (error) {
    if (error.message.includes("invalid token")) {
      return reply(401, "密钥无效或已重新生成，请更新快捷指令里的密钥。");
    }
    return reply(500, `记账失败：${error.message}`);
  }

  const result = (data ?? {}) as { added?: number; skipped?: number; results?: (SavedOne & { skipped?: boolean })[] };
  const added = result.added ?? 0;
  const skipped = result.skipped ?? 0;
  if (added === 0) {
    return reply(200, `这张截图里的 ${skipped} 笔都已经记过了，没有重复记。`, { added, skipped });
  }

  const rows = (result.results ?? []).map((r, i) => ({ ...r, item: items[i] })).filter((r) => r.item && !r.skipped);
  const spent = rows.filter((r) => r.item.type === "expense").reduce((sum, r) => sum + r.item.amount, 0);
  const received = rows.filter((r) => r.item.type === "income").reduce((sum, r) => sum + r.item.amount, 0);
  const totals = [spent > 0 ? `支出 ${rm(spent)}` : "", received > 0 ? `收入 +${rm(received)}` : ""].filter(Boolean).join("，");
  const pending = rows.filter((r) => r.needs_review).length;
  const shown = rows
    .slice(0, 4)
    .map(
      (r) =>
        `· ${r.item.type === "income" ? "+" : ""}${rm(r.item.amount)} ${r.item.merchant || "（没读到商家）"} · ${(r.category ?? r.item.category).replace("支出", "").replace("收入", "")}`,
    );
  if (rows.length > shown.length) shown.push(`…还有 ${rows.length - shown.length} 笔`);

  const head =
    `✅ 记了 ${added} 笔：${totals}` +
    (skipped > 0 ? `（跳过 ${skipped} 笔已经记过的）` : "") +
    (pending > 0 ? `。${pending} 笔还没分类，打开 App 选一下` : "");
  // 这张截图里的几笔要一起问“用哪个账户付的”
  const needAccount = rows.filter((r) => r.needs_account && r.id);
  let accountAsk: Record<string, unknown> = {};
  const lines = [head, ...shown];
  if (needAccount.length) {
    const ids = needAccount.map((r) => r.id).join(",");
    const plan = planAccountQuestion(await accountsOf(supabase, token), text, v2);
    if (plan.auto) {
      const set = await setAccount(supabase, token, ids, plan.auto);
      if (set) lines.push(`→ ${set}`);
    } else {
      accountAsk = accountQuestion(
        ids,
        plan,
        `${needAccount.length} 笔`,
        // 一张截图里同时有进有出时，问法用“用哪个账户”就好；全是进账才问“钱进了哪个账户”
        needAccount.every((r) => r.item.type === "income") ? "income" : "expense",
      );
    }
  }
  return reply(200, lines.join("\n"), { added, skipped, pending, ...accountAsk });
}

/** 快捷指令弹出选单后，把用户选的那一项送回来（body: { id, category: 选单上的文字, remember }） */
export async function handleSetCategory(request: Request, token: string | undefined) {
  if (!token) return reply(401, "缺少密钥。");
  let body: { id?: unknown; category?: unknown; remember?: unknown };
  try {
    body = await request.json();
  } catch {
    return reply(400, "读不到你选的分类。");
  }

  const supabase = createClient<Database>(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const picked = String(body.category ?? "").trim();
  const id = String(body.id ?? "");

  if (picked === TRANSFER_CHOICE || picked.includes("转账")) {
    const { error } = await supabase.rpc("capture_set_transfer", { p_token: token, p_id: id, p_transfer: true });
    if (error) {
      if (error.message.includes("invalid token")) return reply(401, "密钥无效或已重新生成。");
      return reply(500, "没有保存成功，请打开 App 再选一次。");
    }
    return reply(200, "👌 记成转账，不算收支", { transfer: true });
  }

  const all = await categoryChoices(supabase);
  // 先找完全一样的；找不到再看选的那串字里包含哪个分类名（名字长的先比，免得“食”抢了“零食”）
  const choice =
    all.find((c) => c.text === picked || c.label === picked) ??
    [...all].sort((a, b) => b.label.length - a.label.length).find((c) => c.label !== "其他支出" && picked.includes(c.label));
  const label = choice?.label ?? "其他支出";

  const { error } = await supabase.rpc("capture_set_category", {
    p_token: token,
    p_id: id,
    p_category_label: label,
    p_remember: !(body.remember === 0 || body.remember === "0" || body.remember === false),
  });
  if (error) {
    if (error.message.includes("invalid token")) return reply(401, "密钥无效或已重新生成。");
    return reply(500, "分类没有保存成功，请打开 App 再选一次。");
  }
  // 选了分类 = 这笔要算收支（转账选单里选的也一样）
  await supabase.rpc("capture_set_transfer", { p_token: token, p_id: id, p_transfer: false });
  return reply(200, `👌 已归到「${label.replace("支出", "").replace("收入", "")}」`, { category: label });
}

/** 快捷指令弹出账户选单后，把用户选的账户送回来（body: { ids, account: 账户名字 }） */
export async function handleSetAccount(request: Request, token: string | undefined) {
  if (!token) return reply(401, "缺少密钥。");
  let body: { ids?: unknown; id?: unknown; account?: unknown; bank?: unknown };
  try {
    body = await request.json();
  } catch {
    return reply(400, "读不到你选的账户。");
  }

  const supabase = createClient<Database>(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const ids = String(body.ids ?? body.id ?? "");
  const picked = String(body.account ?? "").trim();
  const bank = String(body.bank ?? "").trim();
  let key = bank ? `${bank} › ${picked}` : picked;

  // 选的是银行（🏦 Maybank）：那间银行只有一个户口就直接用；有好几个，再弹一个选单问是哪一个户口
  if (!bank) {
    const accts = await accountsOf(supabase, token);
    const bankName = picked.startsWith(BANK_MARK.trim())
      ? picked.slice(BANK_MARK.trim().length).trim()
      : !accts.some((a) => same(a.name, picked) || same(accountKey(a), picked)) && accts.some((a) => same(a.bank, picked))
        ? picked
        : null;
    if (bankName) {
      const subs = accts.filter((a) => same(a.bank, bankName));
      if (subs.length > 1) {
        const realBank = subs[0].bank as string;
        return reply(200, `🏦 ${realBank}：选哪一个户口`, {
          ask_sub: 1,
          ids,
          sub_bank: realBank,
          sub_question: `${realBank} 里面哪一个户口？`,
          sub_choices: subs.map((a) => a.name),
        });
      }
      if (subs.length === 1) key = accountKey(subs[0]);
    }
  }

  const { data, error } = await supabase.rpc("capture_set_account", {
    p_token: token,
    p_ids: ids,
    p_account_name: key,
  });
  if (error) {
    if (error.message.includes("invalid token")) return reply(401, "密钥无效或已重新生成。");
    return reply(500, "账户没有保存成功，请打开 App 再选一次。");
  }
  const result = (data ?? {}) as { account?: string; balance?: number; count?: number };
  const many = (result.count ?? 1) > 1 ? `${result.count} 笔都` : "";
  return reply(200, `👌 ${many}记到 ${result.account}，余额 ${rm(Number(result.balance ?? 0))}`, result);
}
