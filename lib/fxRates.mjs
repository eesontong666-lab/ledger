// 外币 → 马币。和 lib/fx.ts 用同一套免费汇率：稳定币按美元、历史日期用欧洲央行、
// 当天和拿不到历史时用最新中间价。记账够用，不是银行成交价。

const PEGGED_TO_USD = new Set(["USDT", "USDC", "BUSD", "DAI"]);

export const FX_LATEST_SECONDS = 6 * 60 * 60;
export const FX_HISTORY_SECONDS = 30 * 24 * 60 * 60;

async function defaultFxFetch(url) {
  return fetch(url);
}

function usable(rate) {
  return rate && Number.isFinite(rate) && rate > 0 ? rate : null;
}

async function readRate(res, latest) {
  if (!res?.ok) return null;
  const data = await res.json();
  if (latest) return data.result === "success" ? (data.rates?.MYR ?? null) : null;
  return data.rates?.MYR ?? null;
}

/**
 * 1 单位外币等于多少马币。拿不到时返回 null。
 * fetchRate(url, revalidateSeconds) 让网页继续用 Next 的缓存，脚本用普通 fetch。
 */
export async function rateToMYR(currency, onDate, today, fetchRate = defaultFxFetch) {
  const code = String(currency ?? "").toUpperCase();
  if (code === "MYR") return 1;
  const base = PEGGED_TO_USD.has(code) ? "USD" : code;
  if (!/^[A-Z]{3}$/.test(base)) return null;

  if (onDate && /^\d{4}-\d{2}-\d{2}$/.test(onDate) && onDate !== today) {
    try {
      const past = usable(
        await readRate(
          await fetchRate(`https://api.frankfurter.dev/v1/${onDate}?base=${base}&symbols=MYR`, FX_HISTORY_SECONDS),
          false,
        ),
      );
      if (past) return past;
    } catch {
      // 拿不到历史汇率就用最新的
    }
  }

  const latestUrls = [
    [`https://open.er-api.com/v6/latest/${base}`, true],
    [`https://api.frankfurter.dev/v1/latest?base=${base}&symbols=MYR`, false],
  ];
  for (const [url, latestShape] of latestUrls) {
    try {
      const rate = usable(await readRate(await fetchRate(url, FX_LATEST_SECONDS), latestShape));
      if (rate) return rate;
    } catch {
      // 换下一个来源
    }
  }
  return null;
}
