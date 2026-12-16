// 从银行截图的文字里认出：钱从哪个户口出去、进了哪个户口。
// 纯函数，快捷指令的 /api/capture 和本机测试都用它。
// 截图只有 OCR 文字，看不到商标颜色；能用的是户口名、别名、卡号尾号、银行名字。

export type KnownAccount = {
  id: string;
  name: string;
  bank: string | null;
  aliases: string[];
};

export type ResolvedLegs = {
  fromId: string | null;
  toId: string | null;
  /** 截图上“从哪边”的原文，没对上户口时留给用户选一次并记住 */
  fromLabel: string | null;
  toLabel: string | null;
  /** 自己的户口之间，或转到自己的名字 */
  internal: boolean;
  /** 转给别人，算支出（转账给人），不是内部转账 */
  personTransfer: boolean;
  /** 值得记成别名的、没认出来的那边 */
  hint: string | null;
  toHint: string | null;
  refId: string | null;
};

export const DEFAULT_SELF_NAMES = ["TONG EE SON", "Tong Ee Son", "Eeson", "EE SON"];

/** 截图里常见的银行 / 电子钱包。只在“这一间银行只有一个户口”时才直接用。 */
export const BANK_BRANDS: { name: string; re: RegExp }[] = [
  { name: "RYT Bank", re: /\bryt bank\b/i },
  { name: "Maybank", re: /\bmaybank\b|\bmae\b/i },
  { name: "CIMB", re: /\bcimb\b/i },
  { name: "GXBank", re: /\bgx\s*bank\b|\bgxbank\b/i },
  { name: "Touch 'n Go", re: /touch\s*'?n\s*go|\btng\b/i },
  { name: "GrabPay", re: /\bgrab\s*pay\b|\bgrabpay\b/i },
  { name: "ShopeePay", re: /\bshopee\s*pay\b/i },
  { name: "Boost", re: /\bboost\b/i },
  { name: "BigPay", re: /\bbig\s*pay\b|\bbigpay\b/i },
  { name: "Hong Leong", re: /\bhong leong\b|\bhlb\b/i },
  { name: "Public Bank", re: /\bpublic bank\b/i },
  { name: "RHB", re: /\brhb\b/i },
  { name: "UOB", re: /\buob\b/i },
  { name: "OCBC", re: /\bocbc\b/i },
  { name: "AmBank", re: /\bambank\b/i },
  { name: "Bank Islam", re: /\bbank islam\b/i },
];

const COMPANY =
  /\b(sdn|bhd|berhad|plt|enterprise|trading|restoran|restaurant|cafe|kopitiam|store|mart|ltd|company|holdings|group|marketplace|shopee|lazada|grab|merchant|family\s*mart)\b/i;

const GENERIC_LABEL =
  /^(main account|main savings|savings account|save pocket|savings|account|wallet|debit card|credit card|card|transfer|duitnow|payment|qr)$/i;

const FROM_RE =
  /^(?:from|pay from|paid from|debit from|transfer from|daripada|dari|来自|转出)\b\s*[:：]?\s*(.*)$/i;
const TO_RE =
  /^(?:to|pay to|paid to|transfer to|recipient|receiver|kepada|收款方|收款人|转给|去向)\b\s*[:：]?\s*(.*)$/i;

export function normLabel(value: string): string {
  return value
    .toLowerCase()
    .replace(/[•·.*_/\\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function letters(value: string): string {
  return value.toLowerCase().replace(/[^a-z]/g, "");
}

export function isSelfName(label: string, extra: string[] = []): boolean {
  const n = letters(label);
  if (n.length < 4) return false;
  return [...DEFAULT_SELF_NAMES, ...extra].some((name) => {
    const k = letters(name);
    return k.length >= 4 && (n === k || n.includes(k) || k.includes(n));
  });
}

export function parseAliases(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，、;\n]/)) {
    const alias = part.trim().replace(/\s+/g, " ");
    const key = alias.toLowerCase();
    if (alias.length < 2 || alias.length > 40 || seen.has(key)) continue;
    seen.add(key);
    out.push(alias);
    if (out.length >= 30) break;
  }
  return out;
}

function isJunk(line: string): boolean {
  const t = line.trim();
  if (t.length < 2 || t.length > 48) return true;
  if (/^[-+]?\s*(?:rm|myr)\b/i.test(t) || /^(?:rm|myr)\s*[-+]?\d/i.test(t)) return true;
  if (/^\d[\d,]*\.\d{2}$/.test(t)) return true;
  if (/^\d{6}[a-z0-9]{6,}$/i.test(t.replace(/\s/g, ""))) return true;
  if (/^(reference|ref(?:erence)?(?:\s*id)?|transaction|status|successful|completed|pending|date|time|today|share|details?|amount|total)$/i.test(t))
    return true;
  return false;
}

function cleanLabel(raw: string): string {
  return raw.replace(/\s+/g, " ").replace(/[›>]+$/g, "").trim();
}

function linesOf(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function labelAfter(lines: string[], re: RegExp): string | null {
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(re);
    if (!match) continue;
    const rest = cleanLabel(match[1] ?? "");
    if (rest && !isJunk(rest)) return rest;
    const next = lines[i + 1] ? cleanLabel(lines[i + 1]) : "";
    if (next && !isJunk(next)) return next;
  }
  return null;
}

function aliasesOf(account: KnownAccount): string[] {
  return [account.name, ...account.aliases].map((item) => item.trim()).filter(Boolean);
}

/** 一个别名会不会对上好几个户口（例如每人口袋都写了 Save Pocket） */
function sharedAliases(accounts: KnownAccount[]): Set<string> {
  const counts = new Map<string, number>();
  for (const account of accounts) {
    const seen = new Set<string>();
    for (const alias of aliasesOf(account)) {
      const key = normLabel(alias);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([key]) => key));
}

function isWeakName(value: string): boolean {
  return /^(entertainment|education|savings|cash|wallet)$/i.test(normLabel(value));
}

/** 可以在整段文字里搜的别名：尾号、主户口、口袋全名。Entertainment 这种普通词只在 From/To 那一行认。 */
function isStrongAlias(alias: string): boolean {
  const n = normLabel(alias);
  if (!n || isWeakName(n) || /^save pocket$/.test(n)) return false;
  if (/^\d{4,}$/.test(n.replace(/\s/g, ""))) return true;
  if (/main account|main savings|^card\b/.test(n)) return true;
  if (/pocket/.test(n)) return true;
  if (GENERIC_LABEL.test(n)) return false;
  if (n.length >= 10 && !/bank$/.test(n)) return true;
  return false;
}

function aliasHits(label: string, account: KnownAccount, shared: Set<string>): boolean {
  const n = normLabel(label);
  const compact = n.replace(/\s/g, "");
  if (!n) return false;
  return aliasesOf(account).some((raw) => {
    const alias = normLabel(raw);
    if (!alias || alias.length < 2 || shared.has(alias)) return false;
    if (alias === n) return true;
    const digits = alias.replace(/\s/g, "");
    return /^\d{4,}$/.test(digits) && new RegExp(`(?:^|\\D)${digits}(?:\\D|$)`).test(compact);
  });
}

export function matchAccount(label: string | null, accounts: KnownAccount[]): KnownAccount | null {
  if (!label) return null;
  const shared = sharedAliases(accounts);
  const hits = accounts.filter((account) => aliasHits(label, account, shared));
  return hits.length === 1 ? hits[0] : null;
}

function strongHits(text: string, accounts: KnownAccount[]): KnownAccount[] {
  const shared = sharedAliases(accounts);
  const hay = ` ${normLabel(text)} `;
  const compact = hay.replace(/\s/g, "");
  const found: KnownAccount[] = [];
  for (const account of accounts) {
    const hit = aliasesOf(account).some((raw) => {
      if (!isStrongAlias(raw)) return false;
      const alias = normLabel(raw);
      if (!alias || shared.has(alias)) return false;
      if (hay.includes(` ${alias} `) || hay.includes(alias)) return true;
      const digits = alias.replace(/\s/g, "");
      return /^\d{4,}$/.test(digits) && compact.includes(digits);
    });
    if (hit) found.push(account);
  }
  return found;
}

function soleBrandAccount(text: string, accounts: KnownAccount[]): KnownAccount | null {
  const brands = BANK_BRANDS.filter((brand) => brand.re.test(text));
  if (!brands.length) return null;
  const hits = accounts.filter((account) => {
    const bank = account.bank ?? "";
    if (!bank) return false;
    return brands.some((brand) => brand.re.test(bank) || normLabel(bank) === normLabel(brand.name));
  });
  return hits.length === 1 ? hits[0] : null;
}

function rememberable(label: string | null, selfNames: string[]): label is string {
  if (!label) return false;
  if (isSelfName(label, selfNames) || isJunk(label) || COMPANY.test(label)) return false;
  if (GENERIC_LABEL.test(normLabel(label))) return false;
  if (/\d{4}/.test(label)) return true;
  if (BANK_BRANDS.some((brand) => brand.re.test(label))) return true;
  if (/pocket/i.test(label)) return true;
  return label.length >= 3 && label.length <= 32 && !/\d{6,}/.test(label);
}

/** 银行参考号。一张截图里有好几个参考号（活动列表）时不拿，免得把后面的交易误判成重复。 */
export function extractRefId(text: string): string | null {
  const labeled = [
    ...text.matchAll(
      /(?:reference(?:\s*id|\s*no\.?|\s*number)?|ref\.?\s*(?:id|no\.?|number)?|transaction\s*id)\s*[:：#]?\s*([A-Z0-9]{8,})/gi,
    ),
  ]
    .map((match) => match[1].toUpperCase())
    .filter((token) => /[A-Z]/.test(token) && /\d/.test(token));
  const uniqueLabeled = [...new Set(labeled)];
  if (uniqueLabeled.length === 1) return uniqueLabeled[0];
  if (uniqueLabeled.length > 1) return null;

  const bare = [
    ...text.matchAll(/(?:^|[^A-Z0-9])(\d{6}[A-Z0-9]{8,24})(?![A-Z0-9])/gi),
  ]
    .map((match) => match[1].toUpperCase())
    .filter((token) => /[A-Z]/.test(token) && /\d/.test(token));
  const uniqueBare = [...new Set(bare)];
  return uniqueBare.length === 1 ? uniqueBare[0] : null;
}

export function resolveLegs(
  text: string,
  accounts: KnownAccount[],
  options: { selfNames?: string[]; direction?: "income" | "expense" } = {},
): ResolvedLegs {
  const selfNames = options.selfNames ?? [];
  const direction = options.direction ?? "expense";
  const lines = linesOf(text);
  const fromLabel = labelAfter(lines, FROM_RE);
  const toLabel = labelAfter(lines, TO_RE);
  let from = matchAccount(fromLabel, accounts);
  let to = matchAccount(toLabel, accounts);

  const strong = strongHits(text, accounts);
  const onlyBrand = soleBrandAccount(text, accounts);
  if (!from && !fromLabel && direction !== "income") {
    const pool = strong.filter((account) => account.id !== to?.id);
    if (pool.length === 1) from = pool[0];
    else if (!pool.length && onlyBrand && onlyBrand.id !== to?.id) from = onlyBrand;
  }
  if (!to && !toLabel && direction === "income") {
    const pool = strong.filter((account) => account.id !== from?.id);
    if (pool.length === 1) to = pool[0];
    else if (!pool.length && onlyBrand && onlyBrand.id !== from?.id) to = onlyBrand;
  }
  if (!from && fromLabel && onlyBrand && normLabel(fromLabel) === normLabel(onlyBrand.bank ?? "")) from = onlyBrand;
  if (!to && toLabel && onlyBrand && normLabel(toLabel) === normLabel(onlyBrand.bank ?? "")) to = onlyBrand;

  const fromSelf = !!fromLabel && isSelfName(fromLabel, selfNames);
  const toSelf = !!toLabel && isSelfName(toLabel, selfNames);
  const qr = /duitnow\s*qr|\bqr\s*(payment|pay)?\b/i.test(text);
  let internal = false;
  if (from && to && from.id !== to.id) internal = true;
  else if ((from && toSelf) || (to && fromSelf)) internal = true;

  let personTransfer = false;
  if (!internal && direction === "expense" && toLabel && !to && !toSelf && !COMPANY.test(toLabel) && !qr) {
    if (/transfer|duitnow|转账|fund transfer/i.test(text)) personTransfer = true;
  }
  if (qr && !(from && to)) internal = false;

  const hint = !from && rememberable(fromLabel, selfNames) ? fromLabel : null;
  const toHint = !to && !personTransfer && !toSelf && rememberable(toLabel, selfNames) ? toLabel : null;

  return {
    fromId: from?.id ?? null,
    toId: to?.id ?? null,
    fromLabel,
    toLabel,
    internal,
    personTransfer,
    hint,
    toHint,
    refId: extractRefId(text),
  };
}
