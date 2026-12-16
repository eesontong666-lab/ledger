// 券商同步写进账本的规则。余额用平台报的总额盖上，不要在旧余额上再加减，
// 否则同一笔出入金会被算两次。出入金是自己户口之间的转账。

export const OWNER_EMAIL = "eesontong666@gmail.com";
export const OWNER_ID_PREFIX = "152989fe";
export const BLOCKED_EMAILS = new Set(["caiwuguihuashi.test1@mailinator.com"]);
export const BLOCKED_USER_IDS = new Set(["e3eb625e-5ab9-42c5-891a-6ba33ac360f2"]);

export const ASSET_NAMES = {
  bingx: "BINGX 储备金",
  ibkr: "IBKR",
  tiger: "Tiger Broker",
};

/** 这个户口不参与同步，也不许被改名合并。 */
export const BLOCKED_ASSET_NAMES = new Set(["IBKR WINZ"]);

export const TRANSFER_CATEGORY = "内部转账";

/**
 * 已经记在账上的两笔。同步只插入带 external_id 的新行，不会改它们。
 * 写在这里是为了测试锁住这个约定。
 */
export const FROZEN_TRANSACTIONS = [
  { occurredOn: "2026-11-23", amount: 3000, merchantIncludes: "MOK WEI JIE" },
  { occurredOn: "2026-12-14", amount: 3339.84 },
];

const MERCHANTS = {
  bingx: "BingX",
  ibkr: "IBKR",
  tiger: "Tiger Broker",
};

export function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function round8(value) {
  return Math.round((value + Number.EPSILON) * 1e8) / 1e8;
}

export function sameMoney(a, b) {
  return Math.round(Number(a) * 100) === Math.round(Number(b) * 100);
}

export function klDate(instant, now = instant) {
  const date = instant instanceof Date ? instant : new Date(now);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kuala_Lumpur",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function klToday(now = new Date()) {
  return klDate(now);
}

export function assertSyncOwner(user, expectedEmail = OWNER_EMAIL) {
  const email = String(user?.email ?? "").trim().toLowerCase();
  const expected = String(expectedEmail ?? "").trim().toLowerCase();
  if (!email || !user?.id) throw new Error("找不到要同步的账本主人");
  if (BLOCKED_EMAILS.has(email) || BLOCKED_EMAILS.has(expected) || BLOCKED_USER_IDS.has(user.id)) {
    throw new Error("测试账号不参与同步");
  }
  if (email !== expected) throw new Error("账本主人的邮箱和设定不一致");
  if (expected === OWNER_EMAIL && !String(user.id).startsWith(OWNER_ID_PREFIX)) {
    throw new Error("账本主人的 id 和预期不一致");
  }
}

export function assertAssetName(broker, name) {
  if (BLOCKED_ASSET_NAMES.has(name)) throw new Error(`不会改「${name}」`);
  if (name !== ASSET_NAMES[broker]) throw new Error(`${broker} 只能写入「${ASSET_NAMES[broker]}」`);
}

export function isFrozenTransaction(row) {
  return FROZEN_TRANSACTIONS.some((frozen) => {
    if (row?.occurredOn !== frozen.occurredOn) return false;
    if (!sameMoney(row.amount, frozen.amount)) return false;
    if (frozen.merchantIncludes && !String(row.merchant ?? "").toUpperCase().includes(frozen.merchantIncludes)) {
      return false;
    }
    return true;
  });
}

/**
 * 把一家券商的总额和出入金换成要写入的计划。
 * 余额 = 平台总额 × 汇率，不是旧余额 ± 出入金。
 * rate(currency, onDate, today) 用账本现有的汇率。
 */
export async function buildPlan(snapshot, rate, today) {
  assertAssetName(snapshot.broker, ASSET_NAMES[snapshot.broker]);
  const native = Number(snapshot.total);
  const currency = String(snapshot.currency ?? "").toUpperCase();
  if (!Number.isFinite(native)) throw new Error(`${snapshot.broker} 没有可用的总额`);
  const balanceRate = await rate(currency, null, today);
  if (!balanceRate) throw new Error(`${snapshot.broker} 的 ${currency} 换不成马币`);
  const balanceMyr = round2(native * balanceRate);

  const movements = [];
  const seen = new Set();
  const unconverted = [];
  for (const movement of snapshot.movements ?? []) {
    const externalId = String(movement.externalId ?? "").trim();
    if (!/^(bingx:|ibkr:|tiger:)/.test(externalId)) {
      throw new Error(`${snapshot.broker} 的流水没有稳定 id`);
    }
    if (seen.has(externalId)) throw new Error(`重复的 id ${externalId}`);
    seen.add(externalId);
    const original = Math.abs(Number(movement.amount));
    const code = String(movement.currency ?? "").toUpperCase();
    if (!Number.isFinite(original) || original <= 0 || !code) continue;
    const fx = await rate(code, movement.occurredOn, today);
    if (!fx) {
      unconverted.push(externalId);
      continue;
    }
    const amountMyr = round2(original * fx);
    if (amountMyr <= 0) continue;
    const direction = movement.direction === "out" ? "out" : "in";
    movements.push({
      externalId,
      occurredOn: movement.occurredOn,
      direction,
      amountMyr,
      originalAmount: round8(original),
      originalCurrency: code,
      note: `${movement.label || (direction === "in" ? "Deposit" : "Withdrawal")} ${code}`,
      merchant: MERCHANTS[snapshot.broker],
      isTransfer: true,
      transferLocked: true,
    });
  }

  return {
    broker: snapshot.broker,
    assetName: ASSET_NAMES[snapshot.broker],
    balanceMyr,
    balanceCurrency: currency,
    balanceNative: native,
    movements,
    unconverted,
  };
}

/**
 * 先插入还没有的出入金，再把余额改成平台总额。
 * 插入本身不许改余额。已有的 external_id 保持原样，不更新。
 */
export async function applyLedger(db, userId, plans) {
  if (BLOCKED_USER_IDS.has(userId)) throw new Error("测试账号不参与同步");
  const applied = [];
  for (const plan of plans) {
    assertAssetName(plan.broker, plan.assetName);
    const asset = await db.findAsset(userId, plan.assetName);
    if (!asset || asset.name !== plan.assetName || BLOCKED_ASSET_NAMES.has(asset.name)) {
      throw new Error(`找不到「${plan.assetName}」，没有改余额`);
    }
    const ids = plan.movements.map((movement) => movement.externalId);
    const existing = await db.existingExternalIds(userId, ids);
    const fresh = plan.movements.filter((movement) => !existing.has(movement.externalId));
    if (fresh.length) await db.insertMovements(userId, asset.id, fresh);
    const updated = await db.setBalance(userId, asset.id, plan.assetName, plan.balanceMyr);
    if (updated !== 1) throw new Error(`「${plan.assetName}」的余额没有写成平台总额`);
    applied.push({ broker: plan.broker, assetName: plan.assetName, inserted: fresh.length, balanceMyr: plan.balanceMyr });
  }
  return applied;
}
