// Tiger OpenAPI 只调用查询：assets / prime_assets / transfer_fund。
// 私钥也能下单，所以方法名不在这份名单里就直接拒绝，请求不会发出去。

import { createPrivateKey, createSign } from "node:crypto";

export const TIGER_READ_METHODS = new Set(["assets", "prime_assets", "transfer_fund"]);

const FUND_IN = new Set([1, 21, 22]);
const FUND_OUT = new Set([3]);

export function assertTigerReadMethod(method) {
  if (!TIGER_READ_METHODS.has(method)) {
    throw new Error(`Tiger 同步拒绝调用 ${method}`);
  }
}

export function tigerConfigured(env) {
  return Boolean(env.TIGER_ID && env.TIGER_PRIVATE_KEY && env.TIGER_ACCOUNT);
}

export function tigerGateway(license, override) {
  if (override?.trim()) return override.trim().replace(/\/$/, "");
  const code = String(license ?? "").trim().toUpperCase();
  if (code === "TBSG" || code === "TBNZ") return "https://openapi.tigerfintech.com/hkg/gateway";
  if (code === "TBUS") return "https://openapi.tradeup.com/gateway";
  return "https://openapi.tigerfintech.com/gateway";
}

export function tigerAssetMethod(account, kind) {
  const choice = String(kind ?? "").trim().toLowerCase();
  if (choice === "global") return "assets";
  if (choice === "prime") return "prime_assets";
  if (/^U/i.test(account)) return "assets";
  return "prime_assets";
}

export function tigerBizContent(fields) {
  const clean = {};
  for (const key of Object.keys(fields).sort()) {
    if (fields[key] === undefined || fields[key] === null || fields[key] === "") continue;
    clean[key] = fields[key];
  }
  return JSON.stringify(clean);
}

export function tigerSignContent(params) {
  return Object.keys(params)
    .filter((key) => key !== "sign")
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");
}

export function normalizeTigerKey(raw) {
  let text = String(raw ?? "").replace(/\\n/g, "\n").trim();
  if (!text) throw new Error("TIGER_PRIVATE_KEY 是空的");
  if (text.includes("BEGIN")) return text;
  const decoded = Buffer.from(text, "base64").toString("utf8");
  if (decoded.includes("BEGIN")) return decoded;
  const body = text.replace(/\s+/g, "").match(/.{1,64}/g)?.join("\n") ?? text;
  return `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`;
}

export function signTiger(privateKey, content) {
  let key;
  try {
    key = createPrivateKey(normalizeTigerKey(privateKey));
  } catch {
    throw new Error("TIGER_PRIVATE_KEY 无法解析");
  }
  return createSign("RSA-SHA1").update(content).end().sign(key, "base64");
}

function tigerTimestamp(now) {
  const date = now instanceof Date ? now : new Date(now);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kuala_Lumpur",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const pick = (type) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")} ${pick("hour")}:${pick("minute")}:${pick("second")}`;
}

export function tigerData(payload) {
  if (!payload || typeof payload !== "object") throw new Error("Tiger 没有返回内容");
  if ("code" in payload && Number(payload.code) !== 0) {
    throw new Error(`Tiger ${payload.code}: ${payload.message || payload.msg || "error"}`);
  }
  return payload.data ?? payload;
}

function num(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function segmentsOf(value) {
  if (!value) return [];
  const list = Array.isArray(value) ? value : Object.values(value);
  return list.filter((item) => item && typeof item === "object");
}

/** 优先用账户自己的净清算值。没有这一层时，才把同一币种的分段加起来。 */
export function parseTigerBalance(payload, accountId) {
  const data = tigerData(payload);
  const items = Array.isArray(data?.items) ? data.items : data && !Array.isArray(data) ? [data] : [];
  const item =
    items.find((row) => row.account !== undefined && String(row.account) === String(accountId)) ??
    (items.length === 1 ? items[0] : null);
  if (!item) return null;
  const top = num(item.netLiquidation ?? item.net_liquidation);
  const currency = String(item.currency || item.baseCurrency || item.base_currency || "").toUpperCase();
  if (top !== null && /^[A-Z]{3}$/.test(currency)) return { total: top, currency };
  const segments = segmentsOf(item.segments);
  const priced = segments
    .map((segment) => ({
      total: num(segment.netLiquidation ?? segment.net_liquidation),
      currency: String(segment.currency || currency || "").toUpperCase(),
    }))
    .filter((segment) => segment.total !== null && /^[A-Z]{3}$/.test(segment.currency));
  if (!priced.length) return null;
  const currencies = new Set(priced.map((segment) => segment.currency));
  if (currencies.size !== 1) return null;
  return { total: priced.reduce((sum, segment) => sum + segment.total, 0), currency: [...currencies][0] };
}

function fundingRows(payload) {
  const data = tigerData(payload);
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.result)) return data.result;
  return [];
}

function fundingDay(row) {
  const raw = row.businessDate ?? row.business_date ?? row.createdAt ?? row.created_at;
  const text = String(raw ?? "").trim();
  const slashes = /^(\d{4})[/-](\d{2})[/-](\d{2})/.exec(text);
  if (slashes) return `${slashes[1]}-${slashes[2]}-${slashes[3]}`;
  if (/^\d{12,}$/.test(text)) return null;
  return null;
}

export function parseTigerFunding(payload, klDate) {
  const out = [];
  for (const row of fundingRows(payload)) {
    const completed = row.completedStatus ?? row.completed_status;
    if (completed === false || completed === 0 || completed === "false") continue;
    if (completed === undefined || completed === null) continue;
    const type = Number(row.type ?? row.fundType ?? row.fund_type);
    const direction = FUND_IN.has(type) ? "in" : FUND_OUT.has(type) ? "out" : null;
    if (!direction) continue;
    const id = String(row.id ?? "").trim();
    const amount = num(row.amount);
    const currency = String(row.currency ?? "").trim().toUpperCase();
    let date = fundingDay(row);
    if (!date) {
      const ms = num(row.createdAt ?? row.created_at);
      if (ms && ms > 1e11) date = klDate(ms);
    }
    if (!id || amount === null || amount === 0 || !/^[A-Z]{3}$/.test(currency) || !date) continue;
    out.push({
      direction,
      externalId: `tiger:fund:${id}`,
      occurredOn: date,
      amount: Math.abs(amount),
      currency,
      label: direction === "in" ? "Deposit" : "Withdrawal",
    });
  }
  return out;
}

export async function tigerCall({ method, biz, env, fetchImpl, now }) {
  assertTigerReadMethod(method);
  const params = {
    tiger_id: String(env.TIGER_ID).trim(),
    method,
    charset: "UTF-8",
    sign_type: "RSA",
    version: "2.0",
    timestamp: tigerTimestamp(now()),
    biz_content: tigerBizContent(biz),
    device_id: "ledger-broker-sync",
  };
  const body = { ...params, sign: signTiger(env.TIGER_PRIVATE_KEY, tigerSignContent(params)) };
  const res = await fetchImpl(tigerGateway(env.TIGER_LICENSE, env.TIGER_SERVER_URL), {
    method: "POST",
    headers: {
      "Content-Type": "application/json;charset=UTF-8",
      "User-Agent": "ledger-broker-sync/1.0",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Tiger HTTP ${res.status}`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Tiger 返回的不是 JSON");
  }
}

export async function fetchTigerSnapshot({ env, fetchImpl, now, klDate }) {
  const account = String(env.TIGER_ACCOUNT).trim();
  if (/^\d{17}$/.test(account) && env.TIGER_ALLOW_PAPER !== "1") {
    throw new Error("Tiger 账户像是模拟盘，没有写入");
  }
  const preferred = tigerAssetMethod(account, env.TIGER_ACCOUNT_KIND);
  const methods = preferred === "assets" ? ["assets", "prime_assets"] : ["prime_assets", "assets"];
  let balance = null;
  let lastError = null;
  for (const method of methods) {
    const biz =
      method === "prime_assets"
        ? { account, lang: "en_US", base_currency: env.TIGER_BASE_CURRENCY?.trim() || "USD", consolidated: false }
        : { account, lang: "en_US", segment: false, market_value: false };
    try {
      balance = parseTigerBalance(await tigerCall({ method, biz, env, fetchImpl, now }), account);
      if (balance) break;
    } catch (error) {
      lastError = error;
      if (/HTTP |无法解析|不是 JSON|拒绝调用|私钥|sign|signature|auth|permission/i.test(error.message)) throw error;
    }
  }
  if (!balance) throw lastError ?? new Error("Tiger 没有返回净清算值，余额保持原样");

  let movements = [];
  let movementError = null;
  try {
    const funding = await tigerCall({
      method: "transfer_fund",
      biz: { account, lang: "en_US", limit: 1000 },
      env,
      fetchImpl,
      now,
    });
    movements = parseTigerFunding(funding, klDate);
  } catch (error) {
    movementError = error.message || String(error);
  }
  return { broker: "tiger", ...balance, movements, movementError };
}
