// 外币 → 马币的汇率。用免费、不需要钥匙的公开汇率（每天更新一次），结果缓存 6 小时。
// 这是市场中间价，跟银行/信用卡实际扣的会差一点（通常 1–3%），记账够用，不能当作对账单。
// 换算规则在 lib/fxRates.mjs，券商同步脚本用同一份。这里只加上网页的缓存。

import { rateToMYR as rateToMYRWithFetch } from "./fxRates.mjs";

function nextFetch(url: string, revalidateSeconds = 6 * 60 * 60): Promise<Response> {
  return fetch(url, { next: { revalidate: revalidateSeconds } });
}

/**
 * 1 单位外币等于多少马币。拿不到时返回 null（调用方应该拒绝记账，而不是乱猜）。
 * onDate（YYYY-MM-DD）：交易发生的那一天。补记以前的消费时用那一天的汇率；
 * 不传、是今天、或那一天的汇率拿不到时，用最新的汇率。
 */
export function rateToMYR(currency: string, onDate?: string | null, today?: string): Promise<number | null> {
  return rateToMYRWithFetch(currency, onDate, today, nextFetch);
}

/** 显示用：USD 10.00、USDT 12.5、IDR 25,000 */
export function formatForeign(amount: number, currency: string): string {
  // 没有小数的货币不补 .00；其他至少两位；加密货币的小数原样保留（最多 8 位）
  const noDecimals = ["IDR", "VND", "JPY", "KRW"].includes(currency);
  const decimals = (String(amount).split(".")[1] ?? "").length;
  const digits = noDecimals ? Math.min(decimals, 2) : Math.min(8, Math.max(2, decimals));
  return `${currency} ${amount.toLocaleString("en-MY", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
