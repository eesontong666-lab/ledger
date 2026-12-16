// IBKR Flex Web Service v3：SendRequest 拿到 ReferenceCode，再 GetStatement。
// Token 只能读报表。多个账户时不猜哪一个是 IBKR，避免写到 IBKR WINZ。

export const IBKR_FLEX_ORIGIN = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService";

const RETRYABLE = new Set(["1001", "1004", "1018", "1019"]);

export function ibkrConfigured(env) {
  return Boolean(env.IBKR_FLEX_TOKEN && env.IBKR_FLEX_QUERY_ID);
}

export function flexUrl(action, token, query) {
  const url = new URL(`${IBKR_FLEX_ORIGIN}/${action}`);
  url.searchParams.set("t", token);
  url.searchParams.set("q", query);
  url.searchParams.set("v", "3");
  return url;
}

function decodeXml(value) {
  return value
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

export function xmlTags(source, tagName) {
  const re = new RegExp(`<${tagName}\\b([^>]*)\\/?>`, "gi");
  const rows = [];
  for (const match of source.matchAll(re)) {
    const attrs = {};
    for (const attr of match[1].matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g)) {
      attrs[attr[1]] = decodeXml(attr[2]);
    }
    rows.push(attrs);
  }
  return rows;
}

function tagText(xml, tag) {
  const match = new RegExp(`<${tag}>([^<]*)</${tag}>`, "i").exec(xml);
  return match ? decodeXml(match[1].trim()) : "";
}

export function parseFlexAck(xml) {
  if (/<FlexQueryResponse\b|<FlexStatements\b/i.test(xml)) return { status: "Statement" };
  const status = tagText(xml, "Status");
  return {
    status,
    referenceCode: tagText(xml, "ReferenceCode"),
    errorCode: tagText(xml, "ErrorCode"),
    errorMessage: tagText(xml, "ErrorMessage"),
  };
}

export function flexRetryable(ack) {
  if (RETRYABLE.has(ack.errorCode)) return true;
  return /in progress|try again|please wait|not available/i.test(ack.errorMessage ?? "");
}

function num(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(String(value).replace(/,/g, ""));
  return Number.isFinite(number) ? number : null;
}

function day(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length < 8) return null;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

function statementBlocks(xml) {
  const parts = xml.split(/<FlexStatement\b/i).slice(1);
  if (!parts.length) return [xml];
  return parts.map((part) => `<FlexStatement${part.split(/<\/FlexStatement\b/i)[0]}</FlexStatement>`);
}

function accountIds(xml) {
  const ids = new Set();
  for (const block of statementBlocks(xml)) {
    const own = xmlTags(block, "FlexStatement")[0]?.accountId;
    if (own) ids.add(own);
    for (const tag of ["EquitySummaryByReportDateInBase", "EquitySummaryByReportDate", "CashTransaction"]) {
      for (const row of xmlTags(block, tag)) if (row.accountId) ids.add(row.accountId);
    }
  }
  return [...ids];
}

function latestTotal(rows, baseCurrency) {
  const dated = rows.filter((row) => num(row.total) !== null || num(row.endingValue) !== null);
  if (!dated.length) return null;
  const newest = dated.map((row) => row.reportDate || "").sort().at(-1);
  const sameDay = dated.filter((row) => (row.reportDate || "") === newest);
  const base = sameDay.find((row) => String(row.currency).toUpperCase() === "BASE_SUMMARY" && num(row.total) !== null);
  if (base) return { total: num(base.total), currency: baseCurrency };
  const currencies = new Set(sameDay.map((row) => String(row.currency || "").toUpperCase()).filter((code) => code && code !== "BASE_SUMMARY"));
  if (currencies.size === 1) {
    const row = sameDay.find((item) => num(item.total) !== null) ?? sameDay[0];
    return { total: num(row.total ?? row.endingValue), currency: [...currencies][0] };
  }
  return null;
}

function isFunding(type) {
  const text = type.toLowerCase();
  if (/dividend|interest|withhold|tax|fee|commission|forex|pil|payment in lieu|bond|corporate|trade/.test(text)) return false;
  return /deposit|withdraw/.test(text);
}

function directionOf(type, amount) {
  const text = type.toLowerCase();
  if (text.includes("deposit") && text.includes("withdraw")) return amount >= 0 ? "in" : "out";
  if (text.includes("withdraw")) return "out";
  if (text.includes("deposit")) return "in";
  return amount >= 0 ? "in" : "out";
}

export function parseFlexStatement(xml, accountFilter) {
  const ack = parseFlexAck(xml);
  if (ack.status === "Fail") {
    throw new Error(`IBKR ${ack.errorCode || ""} ${ack.errorMessage || "Flex 请求失败"}`.trim());
  }
  const ids = accountIds(xml);
  const wanted = String(accountFilter ?? "").trim();
  if (!wanted && ids.length !== 1) {
    return {
      skipped: true,
      reason: ids.length
        ? `Flex 报表有多个账户（${ids.join(", ")}）。请设置 IBKR_ACCOUNT 为 IBKR 那个账户，不要填 IBKR WINZ。`
        : "Flex 报表里没有账户。请在查询里加入 Equity Summary 和 Cash Transactions。",
    };
  }
  const accountId = wanted || ids[0];
  if (wanted && ids.length && !ids.includes(wanted)) {
    throw new Error(`Flex 报表里没有账户 ${wanted}`);
  }

  const equity = [];
  const nav = [];
  const movements = [];
  let baseCurrency = "USD";
  for (const block of statementBlocks(xml)) {
    const blockId = xmlTags(block, "FlexStatement")[0]?.accountId;
    if (blockId && blockId !== accountId) continue;
    const info = xmlTags(block, "AccountInformation").find((row) => !row.accountId || row.accountId === accountId);
    const infoCurrency = String(info?.currency || "").toUpperCase();
    if (/^[A-Z]{3}$/.test(infoCurrency)) baseCurrency = infoCurrency;
    equity.push(
      ...[
        ...xmlTags(block, "EquitySummaryByReportDateInBase"),
        ...xmlTags(block, "EquitySummaryInBase"),
        ...xmlTags(block, "EquitySummaryByReportDate"),
      ].filter((row) => !row.accountId || row.accountId === accountId),
    );
    nav.push(...xmlTags(block, "ChangeInNAV").filter((row) => !row.accountId || row.accountId === accountId));
    for (const row of xmlTags(block, "CashTransaction")) {
      if (row.accountId && row.accountId !== accountId) continue;
      const type = row.type || "";
      if (!isFunding(type)) continue;
      const transactionId = String(row.transactionID || "").trim();
      const amount = num(row.amount);
      const date = day(row.reportDate || row.dateTime);
      const currency = String(row.currency || "").toUpperCase();
      if (!transactionId || amount === null || amount === 0 || !date || !/^[A-Z]{3}$/.test(currency)) continue;
      movements.push({
        direction: directionOf(type, amount),
        externalId: `ibkr:${transactionId}`,
        occurredOn: date,
        amount: Math.abs(amount),
        currency,
        label: directionOf(type, amount) === "in" ? "Deposit" : "Withdrawal",
      });
    }
  }
  let balance = latestTotal(equity, baseCurrency);
  if (!balance) {
    const ending = nav.map((row) => num(row.endingValue)).filter((value) => value !== null).at(-1);
    if (ending !== undefined) balance = { total: ending, currency: baseCurrency };
  }
  if (!balance || !Number.isFinite(balance.total)) {
    throw new Error("Flex 报表没有净资产总额，余额保持原样");
  }
  return { broker: "ibkr", accountId, total: balance.total, currency: balance.currency, movements };
}

async function flexGet(url, fetchImpl) {
  const res = await fetchImpl(url, {
    method: "GET",
    headers: { "User-Agent": "ledger-broker-sync/1.0", Accept: "application/xml, text/plain" },
    signal: AbortSignal.timeout(60_000),
  });
  return res.text();
}

export async function fetchIbkrStatement({ env, fetchImpl, sleep }) {
  const token = env.IBKR_FLEX_TOKEN;
  const queryId = env.IBKR_FLEX_QUERY_ID;
  const sendUrl = flexUrl("SendRequest", token, queryId);
  const days = Number(env.IBKR_FLEX_DAYS);
  if (Number.isInteger(days) && days >= 1 && days <= 365) sendUrl.searchParams.set("p", String(days));
  const ack = parseFlexAck(await flexGet(sendUrl, fetchImpl));
  if (ack.status !== "Success" || !/^\d+$/.test(ack.referenceCode || "")) {
    throw new Error(`IBKR SendRequest ${ack.errorCode || ""} ${ack.errorMessage || ack.status || "失败"}`.trim());
  }
  let last = ack;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await sleep(2_000);
    const xml = await flexGet(flexUrl("GetStatement", token, ack.referenceCode), fetchImpl);
    const next = parseFlexAck(xml);
    if (next.status === "Statement") return parseFlexStatement(xml, env.IBKR_ACCOUNT);
    last = next;
    if (!flexRetryable(next)) {
      throw new Error(`IBKR GetStatement ${next.errorCode || ""} ${next.errorMessage || "失败"}`.trim());
    }
  }
  throw new Error(`IBKR 报表还没生成好（${last.errorCode || "timeout"}）`);
}
