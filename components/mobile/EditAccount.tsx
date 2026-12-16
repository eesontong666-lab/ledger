"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { fieldClass } from "@/components/mobile/ui";
import { SaveButton } from "@/components/mobile/SaveButton";

/** 折叠的「修改」区：改名称、直接改余额。银行账户、投资、负债共用。存好就收起来，页面上的数字马上更新。 */
export function EditAccount({
  action,
  name,
  balance,
  balanceLabel,
  type,
  typeOptions,
  bank,
  banks,
  aliases,
}: {
  action: (formData: FormData) => Promise<{ redirectTo?: string } | void>;
  name: string;
  balance: number;
  balanceLabel: string;
  /** 现在的类型（bank / investment / liability / g:id）和可以换成的类型 */
  type: string;
  typeOptions: { value: string; label: string }[];
  /** 这个户口属于哪一间银行（只有银行户口 / 投资有），和已经有的银行给用户挑 */
  bank?: string | null;
  banks?: string[];
  /** 截图里用来认出这个户口的名字，逗号分开 */
  aliases?: string;
}) {
  const router = useRouter();
  const [chosen, setChosen] = useState(type);
  const crossing = (type === "liability") !== (chosen === "liability");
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
        {saved && !open ? "✅ 已保存 · 再修改" : "✏️ 修改名称 / 金额 / 类型"}
      </summary>
      <form
        key={`${name}-${balance}-${type}-${bank ?? ""}`}
        action={async (formData) => {
          setError("");
          try {
            const result = await action(formData);
            if (result?.redirectTo) {
              router.replace(result.redirectTo);
              return;
            }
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
        {banks && (
          <label className="text-xs text-white/45">
            银行（选填）：同一间银行的户口会放在一起，截图后先选银行再选户口
            <input
              name="bank"
              list="bank-list"
              defaultValue={bank ?? ""}
              placeholder="例如 Maybank、CIMB、UOB"
              className={`${fieldClass} mt-1`}
            />
            <datalist id="bank-list">
              {banks.map((b) => (
                <option key={b} value={b} />
              ))}
            </datalist>
          </label>
        )}
        <label className="text-xs text-white/45">
          类型
          <select name="type" value={chosen} onChange={(e) => setChosen(e.target.value)} className={`${fieldClass} mt-1`}>
            {typeOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        {crossing && (
          <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-200/90">
            {type === "liability"
              ? "换成资产后，这笔负债的还款记录会删掉，名称和金额会保留。"
              : "换成信用卡 / 负债后，这个账户的进出记录会留在首页，但不再属于它；名称和金额会保留，金额当成欠款。"}
          </p>
        )}
        {aliases !== undefined && (
          <label className="text-xs text-white/45">
            别名（截图里的名字、尾号，逗号分开）
            <input name="aliases" defaultValue={aliases} placeholder="例如 2996、Card ••3749、GXBank" className={`${fieldClass} mt-1`} />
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
