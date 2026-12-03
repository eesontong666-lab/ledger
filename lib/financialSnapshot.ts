import { createClient } from "@/lib/supabase/server";
import { computeEmergencyFundStatus } from "@/lib/calculations";
import { monthRange, shiftMonth } from "@/lib/mobile";
import type { FinancialProfile, Liability, SavingsGoal, SpendingStyle } from "@/lib/types";

const EMERGENCY_FUND_GOAL_NAME = "紧急储备金";
/** 用最近几个整月的记账算平均（靠佣金、收入不固定的人也准） */
export const CHECKUP_MONTHS = 5;

export type MonthFigures = { ym: string; income: number; expense: number };

export interface FinancialSnapshot {
  profile: FinancialProfile | null;
  /** 有记账的月份（最多 CHECKUP_MONTHS 个），旧到新 */
  months: MonthFigures[];
  monthlyIncome: number;
  monthlyExpense: number;
  existingMonthlyDebt: number;
  targetCarPrice: number | null;
  spendingStyle: SpendingStyle | null;
  liabilities: Liability[];
  totalLiabilitiesBalance: number;
  emergencyFundGoal: SavingsGoal | null;
  /** 紧急储备金是不是用户自己填的 */
  emergencyFundFilled: boolean;
  emergencyFund: ReturnType<typeof computeEmergencyFundStatus>;
}

// 体检的数字全部从记账来：最近 5 个整月（这个月还没过完不算）的平均收入和开销，转账不算。
// 用户只需要填记账看不出来的：紧急储备金有多少、每月要还多少贷款。
export async function getFinancialSnapshot(): Promise<FinancialSnapshot> {
  const supabase = await createClient();

  const thisMonth = monthRange();
  const from = monthRange(shiftMonth(thisMonth.year, thisMonth.month, -CHECKUP_MONTHS)).start;

  const [{ data: profile }, { data: liabilities }, { data: goals }, { data: recent }] = await Promise.all([
    supabase.from("financial_profile").select("*").maybeSingle(),
    supabase.from("liabilities").select("*"),
    supabase.from("savings_goals").select("*").eq("archived", false),
    supabase
      .from("transactions")
      .select("type, amount, occurred_on")
      .eq("is_transfer", false)
      .gte("occurred_on", from)
      .lt("occurred_on", thisMonth.start),
  ]);

  const byMonth = new Map<string, MonthFigures>();
  for (const t of recent ?? []) {
    const ym = t.occurred_on.slice(0, 7);
    const m = byMonth.get(ym) ?? { ym, income: 0, expense: 0 };
    if (t.type === "income") m.income += Number(t.amount);
    else m.expense += Number(t.amount);
    byMonth.set(ym, m);
  }
  const months = [...byMonth.values()].sort((a, b) => a.ym.localeCompare(b.ym));
  const n = months.length || 1;
  const monthlyIncome = months.reduce((s, m) => s + m.income, 0) / n;
  const monthlyExpense = months.reduce((s, m) => s + m.expense, 0) / n;

  const emergencyFundGoal = (goals ?? []).find((g) => g.name.trim() === EMERGENCY_FUND_GOAL_NAME) ?? null;
  const emergencyFundFilled = profile?.emergency_fund != null;
  const emergencyCurrent = emergencyFundFilled
    ? Number(profile?.emergency_fund)
    : emergencyFundGoal
      ? Number(emergencyFundGoal.current_amount)
      : 0;

  return {
    profile: profile ?? null,
    months,
    monthlyIncome,
    monthlyExpense,
    existingMonthlyDebt: Number(profile?.existing_monthly_debt ?? 0),
    targetCarPrice: profile?.target_car_price != null ? Number(profile.target_car_price) : null,
    spendingStyle: (profile?.spending_style ?? null) as SpendingStyle | null,
    liabilities: liabilities ?? [],
    totalLiabilitiesBalance: (liabilities ?? []).reduce((sum, l) => sum + Number(l.balance), 0),
    emergencyFundGoal,
    emergencyFundFilled,
    emergencyFund: computeEmergencyFundStatus(monthlyExpense, emergencyCurrent),
  };
}
