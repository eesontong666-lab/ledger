"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

const money = (v: FormDataEntryValue | null) => {
  const s = String(v ?? "").replace(/,/g, "").trim();
  return s === "" ? null : Math.max(0, Number(s) || 0);
};

/** 体检里自己填的数字：紧急储备金、每月还款、想买的车价。收入和开销从记账算，不用填。 */
export async function upsertFinancialProfile(formData: FormData) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // 每个格子单独保存：只改这次送来的那一项，其他不动
  const row: {
    user_id: string;
    updated_at: string;
    emergency_fund?: number | null;
    existing_monthly_debt?: number;
    target_car_price?: number | null;
  } = { user_id: user.id, updated_at: new Date().toISOString() };
  if (formData.has("emergency_fund")) row.emergency_fund = money(formData.get("emergency_fund"));
  if (formData.has("existing_monthly_debt")) row.existing_monthly_debt = money(formData.get("existing_monthly_debt")) ?? 0;
  if (formData.has("target_car_price")) row.target_car_price = money(formData.get("target_car_price"));

  const { error } = await supabase.from("financial_profile").upsert(row, { onConflict: "user_id" });
  if (error) throw new Error(error.message);

  revalidatePath("/checkup");
}
