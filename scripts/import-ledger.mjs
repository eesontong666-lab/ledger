// 把一份整理好的流水（CSV）和账户表（JSON）写进真正的数据库。
// 文件留在你自己的电脑上，不要放进这个公开仓库。
//
//   node scripts/import-ledger.mjs --ledger ./ledger.csv --accounts ./accounts.json
//   node scripts/import-ledger.mjs --ledger ./ledger.csv --accounts ./accounts.json --dry-run
//
// 需要和部署一样的数据库连接串：POSTGRES_URL 或 DATABASE_URL。
// 可选 LEDGER_USER_ID；不填就用 app_passcode 里的主人。
// 可以重复跑：同一笔 id 会更新，不会多出一行。余额按 JSON 里的截止日期写上，
// 如果这个户口已经有更晚的交易，就不动余额。
import { readFile } from "node:fs/promises";

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : null;
}

const dry = process.argv.includes("--dry-run");
const ledgerPath = arg("ledger");
const accountsPath = arg("accounts");
const asOf = arg("as-of") ?? "2026-11-30";

if (!ledgerPath || !accountsPath) {
  console.error(
    "用法：node scripts/import-ledger.mjs --ledger <csv> --accounts <json> [--dry-run] [--as-of 2026-11-30]",
  );
  process.exit(1);
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (c !== "\r") cell += c;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const filled = rows.filter((r) => r.some((c) => String(c).trim()));
  const [header, ...body] = filled;
  const idx = Object.fromEntries(header.map((h, i) => [h.trim(), i]));
  return body.map((r) =>
    Object.fromEntries(Object.keys(idx).map((h) => [h, (r[idx[h]] ?? "").trim()])),
  );
}

/** 钱的方向。account 是出去的一边，to_account 是进来的一边。只有一边时看备注。 */
export function classify(row) {
  if (row.category === "收入") return "in";
  if (row.category === "内部转账") {
    if (row.to_account) return "move";
    if (/从本人|转入/.test(`${row.item} ${row.note}`)) return "in";
    return "out";
  }
  return "out";
}

function refOf(note) {
  const match = /Ref\s+([A-Z0-9]+)/i.exec(note ?? "");
  return match ? match[1].toUpperCase() : null;
}

function assetCategory(type) {
  return type === "pocket" ? "savings" : "cash";
}

const book = JSON.parse(await readFile(accountsPath, "utf8"));
const accounts = Array.isArray(book) ? book : book.accounts;
if (!Array.isArray(accounts) || accounts.length === 0) {
  console.error("账户 JSON 里没有 accounts 数组。");
  process.exit(1);
}
const rows = parseCsv(await readFile(ledgerPath, "utf8"));
const keys = new Set(accounts.map((a) => a.id));
const missing = new Set();
const kinds = { in: 0, out: 0, move: 0 };
const ids = [];
for (const row of rows) {
  ids.push(row.id);
  const kind = classify(row);
  kinds[kind] += 1;
  if (row.account && !keys.has(row.account)) missing.add(row.account);
  if (row.to_account && !keys.has(row.to_account)) missing.add(row.to_account);
}
const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
const series = ids.filter((id) => /^RYT-202611-\d+$/.test(id));
const expected = Array.from({ length: 167 }, (_, i) => `RYT-202611-${String(i + 1).padStart(3, "0")}`);
const seriesGap = series.length
  ? expected.filter((id) => !ids.includes(id)).length + ids.filter((id) => id.startsWith("RYT-202611-") && !expected.includes(id)).length
  : 0;

console.log(
  `[import] ${rows.length} 笔，账户 ${accounts.length} 个。收入/转入 ${kinds.in}，支出/转出 ${kinds.out}，两边都有的转账 ${kinds.move}。`,
);
if (dupes.length) {
  console.error(`[import] 有重复 id：${[...new Set(dupes)].join(", ")}`);
  process.exit(1);
}
if (missing.size) {
  console.error(`[import] 流水里的户口不在账户表：${[...missing].join(", ")}`);
  process.exit(1);
}
if (series.length && (rows.length !== 167 || seriesGap)) {
  console.error("[import] RYT-202611 编号不完整，期望 001 到 167 各一笔。");
  process.exit(1);
}
if (dry) {
  console.log("[import] 只检查，没有写数据库。");
  process.exit(0);
}

const url =
  process.env.POSTGRES_URL_NON_POOLING ??
  process.env.POSTGRES_URL ??
  process.env.DATABASE_URL ??
  process.env.SUPABASE_DB_URL;
if (!url) {
  console.error("[import] 没有数据库连接串。请设置 POSTGRES_URL 或 DATABASE_URL。");
  process.exit(1);
}

const { default: pg } = await import("pg");
const connectionString = url.replace(/([?&])sslmode=[^&]*&?/, "$1").replace(/[?&]$/, "");
const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } });

try {
  await client.connect();
  await client.query("begin");
  const userId =
    process.env.LEDGER_USER_ID ??
    (await client.query("select owner_id from public.app_passcode limit 1")).rows[0]?.owner_id;
  if (!userId) {
    throw new Error("找不到账本主人。先在 App 里设好密码，或设置 LEDGER_USER_ID。");
  }

  const { rows: cats } = await client.query("select id, label_zh, type from public.categories");
  const categoryId = (label) => cats.find((c) => c.label_zh === label)?.id ?? null;

  const assetIds = new Map();
  for (const account of accounts) {
    const aliases = [...new Set((account.aliases ?? []).map((a) => String(a).trim()).filter(Boolean))];
    const found = await client.query(
      `select id from public.assets
        where user_id = $1 and (external_key = $2 or (external_key is null and lower(name) = lower($3)))`,
      [userId, account.id, account.name],
    );
    if (found.rows.length > 1) {
      throw new Error(`户口「${account.name}」对上了好几行，请先在 App 里删掉重复的。`);
    }
    let id = found.rows[0]?.id;
    if (id) {
      await client.query(
        `update public.assets set
           name = $2,
           bank = $3,
           external_key = $4,
           aliases = (
             select coalesce(array_agg(distinct item), '{}')
             from unnest(coalesce(aliases, '{}') || $5::text[]) item
           ),
           updated_at = now()
         where id = $1`,
        [id, account.name, account.bank ?? null, account.id, aliases],
      );
    } else {
      const inserted = await client.query(
        `insert into public.assets (user_id, name, bank, category, balance, aliases, external_key)
         values ($1, $2, $3, $4, 0, $5::text[], $6)
         returning id`,
        [userId, account.name, account.bank ?? null, assetCategory(account.type), aliases, account.id],
      );
      id = inserted.rows[0].id;
    }
    assetIds.set(account.id, id);
  }

  let written = 0;
  for (const row of rows) {
    const category = categoryId(row.category);
    if (!category) throw new Error(`没有分类「${row.category}」。先部署一次，让数据库补上分类。`);
    const kind = classify(row);
    const fromId = row.account ? assetIds.get(row.account) : null;
    const toId = row.to_account ? assetIds.get(row.to_account) : null;
    const internal = row.category === "内部转账";
    const type = internal || kind !== "in" ? "expense" : "income";
    const assetId = kind === "in" && internal ? null : fromId;
    const toAssetId = kind === "move" ? toId : kind === "in" && internal ? fromId : null;
    const amount = Number(row.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new Error(`${row.id} 的金额不对。`);
    await client.query(
      `insert into public.transactions (
         user_id, category_id, type, amount, occurred_on, note, merchant,
         asset_id, to_asset_id, source, is_transfer, transfer_locked,
         external_id, ref_id, needs_account, needs_to_account
       ) values (
         $1, $2, $3, $4, $5, $6, $7,
         $8, $9, 'statement', $10, true,
         $11, $12, $13, $14
       )
       on conflict (user_id, external_id) where external_id is not null do update set
         category_id = excluded.category_id,
         type = excluded.type,
         amount = excluded.amount,
         occurred_on = excluded.occurred_on,
         note = excluded.note,
         merchant = excluded.merchant,
         asset_id = excluded.asset_id,
         to_asset_id = excluded.to_asset_id,
         source = 'statement',
         is_transfer = excluded.is_transfer,
         transfer_locked = true,
         ref_id = excluded.ref_id,
         needs_account = excluded.needs_account,
         needs_to_account = excluded.needs_to_account`,
      [
        userId,
        category,
        type,
        amount,
        row.date,
        row.note || null,
        row.merchant || row.item || null,
        assetId,
        toAssetId,
        internal,
        row.id,
        refOf(row.note),
        internal && !assetId,
        internal && !toAssetId,
      ],
    );
    written += 1;
  }

  let balances = 0;
  let skipped = 0;
  for (const account of accounts) {
    const id = assetIds.get(account.id);
    const later = await client.query(
      `select 1 from public.transactions
        where user_id = $1 and (asset_id = $2 or to_asset_id = $2) and occurred_on > $3::date
        limit 1`,
      [userId, id, account.balance_as_of || asOf],
    );
    if (later.rows.length) {
      skipped += 1;
      continue;
    }
    await client.query("update public.assets set balance = $2, updated_at = now() where id = $1", [
      id,
      Number(account.balance),
    ]);
    balances += 1;
  }

  await client.query("commit");
  console.log(`[import] 写入 ${written} 笔。余额已按截止日期更新 ${balances} 个户口，跳过 ${skipped} 个（已有更晚的交易）。`);
} catch (error) {
  await client.query("rollback").catch(() => {});
  console.error("[import] 失败：", error.message);
  process.exit(1);
} finally {
  await client.end().catch(() => {});
}
