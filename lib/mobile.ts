// 手机版共用的展示工具

/** 截图记账的账户设定里「每次都问我」这个选项的值 */
export const ASK_ACCOUNT = "__ask__";

/** 记收入时账户下拉里「按比例分配」这个选项的值 */
export const SPLIT_CHOICE = "__split__";

export const CATEGORY_EMOJI: Record<string, string> = {
  收入: "💰",
  工资: "💼",
  奖金: "🎁",
  投资收益: "📈",
  利息: "🏦",
  其他收入: "💰",
  "奶茶/饮料": "🧋",
  餐饮: "🍜",
  交通: "🚗",
  购物: "🛍️",
  娱乐: "🎬",
  账单: "📄",
  日用: "🧴",
  转账给人: "🎁",
  其他: "🧾",
  内部转账: "🔁",
  衣: "👕",
  食: "🍜",
  住: "🏠",
  行: "🚗",
  其他支出: "🧾",
};

/** 分类的图标：用户自己加的分类用他选的 emoji（存在 categories.icon），内置的用上面这张表 */
export function categoryEmoji(label: string | undefined | null, icon?: string | null): string {
  return icon?.trim() || (label && CATEGORY_EMOJI[label]) || "🧾";
}

/** 这些分类是识别规则和统计会用到的，不能删 */
export const PROTECTED_CATEGORIES = [
  "奶茶/饮料",
  "餐饮",
  "交通",
  "购物",
  "娱乐",
  "账单",
  "日用",
  "转账给人",
  "其他",
  "内部转账",
  "收入",
  "衣",
  "食",
  "住",
  "行",
  "其他支出",
  "其他收入",
  "利息",
];

/** 旧的衣食住行。新分类已经在的时候，选单里不再重复列出。 */
const LEGACY_EXPENSE = new Set(["衣", "食", "住", "行", "其他支出"]);

export function pickerCategories<T extends { label_zh: string; type: string }>(rows: T[], type: "expense" | "income"): T[] {
  const ofType = rows.filter((row) => row.type === type);
  if (type === "income") return ofType;
  const hasNew = ofType.some((row) => row.label_zh === "餐饮");
  if (!hasNew) return ofType;
  return ofType.filter((row) => !LEGACY_EXPENSE.has(row.label_zh) && row.label_zh !== "内部转账");
}

export const ASSET_EMOJI: Record<string, string> = {
  cash: "💵",
  savings: "🏦",
  investment: "📈",
  property: "🏡",
  other_asset: "👛",
};

export const LIABILITY_EMOJI: Record<string, string> = {
  loan: "🧾",
  credit_card: "💳",
  mortgage: "🏠",
  other_liability: "📉",
};

// 账户卡片轮流用的底色（参照钱包叠卡）
export const ACCOUNT_TINTS = [
  "from-emerald-900/70 to-emerald-950/40 border-emerald-700/40",
  "from-sky-900/70 to-sky-950/40 border-sky-700/40",
  "from-fuchsia-900/60 to-fuchsia-950/40 border-fuchsia-700/40",
  "from-amber-900/60 to-amber-950/40 border-amber-700/40",
  "from-teal-900/70 to-teal-950/40 border-teal-700/40",
  "from-indigo-900/70 to-indigo-950/40 border-indigo-700/40",
];

export function rm(amount: number, opts: { sign?: boolean } = {}): string {
  const abs = Math.abs(amount).toLocaleString("en-MY", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const sign = opts.sign ? (amount < 0 ? "-" : "+") : amount < 0 ? "-" : "";
  return `${sign}RM${abs}`;
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export function dayHeading(isoDate: string): { label: string; weekday: string } {
  const [y, m, d] = isoDate.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return { label: `${m}月${d}日`, weekday: WEEKDAYS[date.getDay()] };
}

/**
 * “现在”的马来西亚时间。服务器（Vercel）的时钟是 UTC，比马来西亚慢 8 小时，
 * 直接用 new Date() 的话，半夜到早上 8 点之间会把“今天”算成昨天、月初算成上个月。
 * 返回的 Date 只能拿来读年月日时分（getFullYear / getMonth / getDate…）。
 */
export function malaysiaNow(): Date {
  return new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kuala_Lumpur" }));
}

export function todayISO(): string {
  const now = malaysiaNow();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function monthRange(ym?: string): { start: string; end: string; year: number; month: number } {
  const now = malaysiaNow();
  let year = now.getFullYear();
  let month = now.getMonth() + 1;
  if (ym && /^\d{4}-\d{2}$/.test(ym)) {
    [year, month] = ym.split("-").map(Number);
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };
  return { start: `${year}-${pad(month)}-01`, end: `${next.y}-${pad(next.m)}-01`, year, month };
}

export function shiftMonth(year: number, month: number, delta: number): string {
  const d = new Date(year, month - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** 目标进度。绑定了账户就看账户余额，否则看手动存入的累计。 */
export function goalProgress(
  goal: { target_amount: number | string; current_amount: number | string; target_date: string | null },
  linkedBalance: number | null,
) {
  const target = Number(goal.target_amount);
  const saved = Math.max(0, linkedBalance ?? Number(goal.current_amount));
  const percent = target > 0 ? Math.min(100, Math.round((saved / target) * 100)) : 0;
  const remaining = Math.max(0, target - saved);

  let daysLeft: number | null = null;
  let perMonth: number | null = null;
  if (goal.target_date) {
    const [y, m, d] = goal.target_date.split("-").map(Number);
    daysLeft = Math.ceil((new Date(y, m - 1, d).getTime() - malaysiaNow().getTime()) / 86_400_000);
    if (daysLeft > 0 && remaining > 0) perMonth = remaining / Math.max(1, daysLeft / 30.44);
  }
  return { target, saved, percent, remaining, daysLeft, perMonth, done: saved >= target && target > 0 };
}

/** 收入按比例拆到各账户。用“分”来算，最后一个账户吃掉四舍五入的差额，保证加起来刚好等于总数。 */
export function splitIncome<T extends { percent: number }>(total: number, parts: T[]): (T & { amount: number })[] {
  const active = parts.filter((p) => p.percent > 0);
  const totalCents = Math.round(total * 100);
  const percentSum = active.reduce((s, p) => s + p.percent, 0);
  let used = 0;
  return active.map((p, i) => {
    const cents = i === active.length - 1 ? totalCents - used : Math.round((totalCents * p.percent) / percentSum);
    used += cents;
    return { ...p, amount: cents / 100 };
  });
}

/** 问用户“这笔算哪一类”时的选项。快捷指令的选单和 App 首页的待分类都用这一份。 */
export const CATEGORY_CHOICES: { label: string; text: string }[] = [
  { label: "奶茶/饮料", text: "🧋 奶茶/饮料" },
  { label: "餐饮", text: "🍜 餐饮" },
  { label: "交通", text: "🚗 交通" },
  { label: "购物", text: "🛍️ 购物" },
  { label: "娱乐", text: "🎬 娱乐" },
  { label: "账单", text: "📄 账单" },
  { label: "日用", text: "🧴 日用" },
  { label: "转账给人", text: "🎁 转账给人" },
  { label: "其他", text: "🧾 其他" },
];

/** 这个时间点是不是在最近 N 小时内 */
export function withinLastHours(iso: string, hours: number): boolean {
  return Date.now() - new Date(iso).getTime() < hours * 60 * 60 * 1000;
}

/** 选单上显示的文字：内置的五类带说明，用户自己加的就是“图标 + 名字” */
export function categoryChoiceText(label: string, icon?: string | null): string {
  return CATEGORY_CHOICES.find((c) => c.label === label)?.text ?? `${categoryEmoji(label, icon) === "🧾" ? "🏷️" : categoryEmoji(label, icon)} ${label}`;
}

export type WeekdayStat = {
  /** 周一 … 周日 */
  label: string;
  /** 这个月所有这一天加起来 */
  total: number;
  /** 这个月已经过了几个这一天（例如 4 个周六）。还没到的日子不算。 */
  days: number;
  /** 平均每个这一天花多少 = total / days */
  average: number;
  count: number;
};

/**
 * 消费习惯：星期一到星期日，哪一天花得多。
 * 比的是“平均每个周几花多少”，不是总数：一个月里有的周几出现 5 次、有的只有 4 次，
 * 而且这个月还没过完时，后面的日子还没机会花钱，直接比总数会不公平。
 */
export function weekdayHabit(
  expenses: { amount: number | string; occurred_on: string }[],
  year: number,
  month: number,
  today: string,
): WeekdayStat[] {
  const order = [1, 2, 3, 4, 5, 6, 0]; // 周一排第一，周日排最后
  const stats = new Map(order.map((d) => [d, { label: WEEKDAYS[d], total: 0, days: 0, average: 0, count: 0 }]));

  const daysInMonth = new Date(year, month, 0).getDate();
  const pad = (n: number) => String(n).padStart(2, "0");
  for (let day = 1; day <= daysInMonth; day++) {
    if (`${year}-${pad(month)}-${pad(day)}` > today) break;
    stats.get(new Date(year, month - 1, day).getDay())!.days += 1;
  }
  for (const t of expenses) {
    const [y, m, d] = t.occurred_on.split("-").map(Number);
    const stat = stats.get(new Date(y, m - 1, d).getDay())!;
    stat.total += Number(t.amount);
    stat.count += 1;
  }
  return order.map((d) => {
    const stat = stats.get(d)!;
    return { ...stat, average: stat.days > 0 ? stat.total / stat.days : 0 };
  });
}

/** 户口显示的名字：有银行就写「Maybank · Savings」 */
export function accountName(a: { name: string; bank?: string | null }) {
  return a.bank ? `${a.bank} · ${a.name}` : a.name;
}
