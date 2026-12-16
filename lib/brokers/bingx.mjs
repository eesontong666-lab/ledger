// BingX 只读：全账户 USDT 估值、链上充值、链上提现、站内转账记录。
// 新钥匙默认只读。这里只发 GET，也不会调用提现或划转。

import { createHmac } from "node:crypto";

export const BINGX_ORIGIN = "https://open-api.bingx.com";

export const BINGX_READ_PATHS = new Set([
  "/openApi/account/v1/allAccountBalance",
  "/openApi/api/v3/capital/deposit/hisrec",
  "/openApi/api/v3/capital/withdraw/history",
  "/openApi/wallets/v1/capital/innerTransfer/records",
]);

const CONFIRMED = 6;

export function assertBingxRead(method, path) {
  if (method !== "GET") throw new Error("BingX 同步只发送 GET");
  if (!BINGX_READ_PATHS.has(path)) throw new Error(`BingX 同步不会调用 ${path}`);
}

export function bingxConfigured(env) {
  return Boolean(env.BINGX_API_KEY && (env.BINGX_API_SECRET || env.BINGX_SECRET_KEY));
}

export function bingxSignedQuery(params, secret) {
  const qs = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");
  const signature = createHmac("sha256", secret).update(qs).digest("hex");
  return `${qs}&signature=${signature}`;
}

export function parseBingxJson(text) {
  const safe = String(text).replace(/([:[,]\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"');
  return JSON.parse(safe);
}

export function bingxRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  if ("code" in payload && payload.code !== undefined && payload.code !== null && Number(payload.code) !== 0) {
    throw new Error(`BingX ${payload.code}: ${payload.msg || payload.message || "error"}`);
  }
  const data = "data" in payload ? payload.data : payload;
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.data)) return data.data;
  if (data && Array.isArray(data.rows)) return data.rows;
  return [];
}

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function occurredOn(value, klDate) {
  if (typeof value === "number" || (typeof value === "string" && /^\d{12,}$/.test(value))) {
    const ms = Number(value);
    if (!Number.isFinite(ms)) return null;
    return klDate(ms);
  }
  const text = String(value ?? "").trim();
  const day = /^(\d{4}-\d{2}-\d{2})/.exec(text);
  return day ? day[1] : null;
}

/** 全部账户的 USDT 估值加总。没有 usdtBalance 字段时返回 null，避免把余额写成 0。 */
export function parseBingxBalance(payload, accountType) {
  const rows = bingxRows(payload);
  let saw = false;
  let total = 0;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const type = String(row.accountType ?? "");
    if (accountType && type !== accountType) continue;
    if (!("usdtBalance" in row)) continue;
    const value = finite(row.usdtBalance);
    if (value === null) continue;
    saw = true;
    total += value;
  }
  if (!saw) return null;
  return { total, currency: "USDT" };
}

export function parseBingxDeposits(payload, klDate) {
  const out = [];
  for (const row of bingxRows(payload)) {
    if (Number(row?.status) !== CONFIRMED) continue;
    const txId = String(row.txId ?? "").trim();
    const amount = finite(row.amount);
    const date = occurredOn(row.insertTime, klDate);
    const currency = String(row.coin ?? "").trim().toUpperCase();
    if (!txId || amount === null || amount <= 0 || !date || !currency) continue;
    out.push({
      direction: "in",
      externalId: `bingx:dep:${txId}`,
      occurredOn: date,
      amount,
      currency,
      label: "Deposit",
    });
  }
  return out;
}

export function parseBingxWithdrawals(payload, klDate) {
  const out = [];
  for (const row of bingxRows(payload)) {
    if (Number(row?.status) !== CONFIRMED) continue;
    const id = String(row.id ?? "").trim();
    const amount = finite(row.amount);
    const date = occurredOn(row.applyTime ?? row.insertTime ?? row.timestamp, klDate);
    const currency = String(row.coin ?? "").trim().toUpperCase();
    if (!id || amount === null || amount <= 0 || !date || !currency) continue;
    out.push({
      direction: "out",
      externalId: `bingx:wd:${id}`,
      occurredOn: date,
      amount,
      currency,
      label: "Withdrawal",
    });
  }
  return out;
}

export function parseBingxInnerTransfers(payload, klDate) {
  const out = [];
  for (const row of bingxRows(payload)) {
    if (Number(row?.status) !== CONFIRMED) continue;
    const id = String(row.id ?? "").trim();
    const amount = finite(row.amount);
    const currency = String(row.coin ?? "").trim().toUpperCase();
    const side = String(row.recordType ?? "").toLowerCase();
    const date = occurredOn(
      row.timestamp ?? row.applyTime ?? row.createTime ?? row.createdTime ?? row.insertTime ?? row.transferTime,
      klDate,
    );
    if (!id || amount === null || amount <= 0 || !currency || (side !== "in" && side !== "out") || !date) continue;
    out.push({
      direction: side,
      externalId: `bingx:inner:${id}`,
      occurredOn: date,
      amount,
      currency,
      label: side === "in" ? "Internal transfer in" : "Internal transfer out",
    });
  }
  return out;
}

async function bingxGet(path, params, creds, fetchImpl, now) {
  assertBingxRead("GET", path);
  const signed = bingxSignedQuery({ ...params, recvWindow: 5000, timestamp: now() }, creds.secret);
  const res = await fetchImpl(`${BINGX_ORIGIN}${path}?${signed}`, {
    method: "GET",
    headers: { "X-BX-APIKEY": creds.apiKey },
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`BingX HTTP ${res.status}`);
  try {
    return parseBingxJson(text);
  } catch {
    throw new Error("BingX 返回的不是 JSON");
  }
}

async function paged(path, params, creds, fetchImpl, now, parse) {
  const rows = [];
  for (let offset = 0, page = 0; page < 20; page += 1) {
    const payload = await bingxGet(path, { ...params, limit: 1000, offset }, creds, fetchImpl, now);
    const batch = bingxRows(payload);
    rows.push(...parse(payload));
    if (batch.length < 1000) break;
    offset += 1000;
  }
  return rows;
}

export async function fetchBingxSnapshot({ env, fetchImpl, now, klDate, historyDays }) {
  const creds = { apiKey: env.BINGX_API_KEY, secret: env.BINGX_API_SECRET || env.BINGX_SECRET_KEY };
  const accountType = env.BINGX_ACCOUNT_TYPE?.trim() || "";
  const balancePayload = await bingxGet("/openApi/account/v1/allAccountBalance", accountType ? { accountType } : {}, creds, fetchImpl, now);
  const balance = parseBingxBalance(balancePayload, accountType);
  if (!balance) throw new Error("BingX 没有返回 usdtBalance，余额保持原样");

  const startTime = now() - historyDays * 24 * 60 * 60 * 1000;
  let movementError = null;
  let movements = [];
  try {
    const deposits = await paged(
      "/openApi/api/v3/capital/deposit/hisrec",
      { startTime },
      creds,
      fetchImpl,
      now,
      (payload) => parseBingxDeposits(payload, klDate),
    );
    const withdrawals = await paged(
      "/openApi/api/v3/capital/withdraw/history",
      { startTime },
      creds,
      fetchImpl,
      now,
      (payload) => parseBingxWithdrawals(payload, klDate),
    );
    const coins = (env.BINGX_INNER_COINS || "USDT,USDC")
      .split(",")
      .map((coin) => coin.trim().toUpperCase())
      .filter(Boolean);
    const inner = [];
    for (const coin of coins) {
      try {
        inner.push(
          ...(await paged(
            "/openApi/wallets/v1/capital/innerTransfer/records",
            { coin, startTime },
            creds,
            fetchImpl,
            now,
            (payload) => parseBingxInnerTransfers(payload, klDate),
          )),
        );
      } catch (error) {
        if (!/100437|100400|100204/.test(error.message)) throw error;
      }
    }
    movements = [...deposits, ...withdrawals, ...inner];
  } catch (error) {
    movementError = error.message || String(error);
  }

  return { broker: "bingx", ...balance, movements, movementError };
}
