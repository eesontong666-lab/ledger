"use client";

import { useState } from "react";
import { fieldClass } from "@/components/mobile/ui";
import { SaveButton } from "@/components/mobile/SaveButton";

/** 折叠的「修改」区：改名称、直接改余额。银行账户、投资、负债共用。存好就收起来，页面上的数字马上更新。 */
export function EditAccount({
  action,
  name,
  balance,
  balanceLabel,
  category,
}: {
  action: (formData: FormData) => Promise<void>;
  name: string;
  balance: number;
  balanceLabel: string;
  /** 银行账户 / 投资 可以互换；负债不传 */
  category?: string;
}) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  return (
    <details
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="mt-3 rounded-3xl border border-white/[0.07] bg-[#1c1f28] p-4"
    >
      <summary className="cursor-pointer list-none text-center text-[15px] font-semibold text-[#f0a3b3]">
        {saved && !open ? "✅ 已保存 · 再修改" : category ? "✏️ 修改名称 / 金额 / 类型" : "✏️ 修改名称 / 金额"}
      </summary>
      <form
        key={`${name}-${balance}-${category}`}
        action={async (formData) => {
          setError("");
          try {
            await action(formData);
          } catch (e) {
            setError(e instanceof Error ? e.message : "保存不了，再试一次");
            return;
          }
          setSaved(true);
          setOpen(false);
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
        className="mt-4 flex flex-col gap-3"
      >
        <label className="text-xs text-white/45">
          名称
          <input name="name" required defaultValue={name} className={`${fieldClass} mt-1`} />
        </label>
        {category && (
          <label className="text-xs text-white/45">
            类型
            <select name="category" defaultValue={category} className={`${fieldClass} mt-1`}>
              <option value={category === "investment" ? "savings" : category}>🏦 银行账户</option>
              <option value="investment">📈 投资</option>
            </select>
          </label>
        )}
        <label className="text-xs text-white/45">
          {balanceLabel}
          <input
            name="balance"
            required
            inputMode="decimal"
            defaultValue={balance.toFixed(2)}
            className={`${fieldClass} mt-1`}
          />
        </label>
        <SaveButton />
        {error && <p className="text-sm text-rose-400">{error}</p>}
      </form>
    </details>
  );
}
