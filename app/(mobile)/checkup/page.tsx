import Link from "next/link";
import { getFinancialSnapshot } from "@/lib/financialSnapshot";
import { upsertFinancialProfile } from "@/lib/actions/checkup";
import { BackHeader, Panel, SectionLabel, fieldClass } from "@/components/mobile/ui";
import { SaveButton } from "@/components/mobile/SaveButton";
import { rm } from "@/lib/mobile";

// 财务体检：用你记的账，一页看清钱够不够用、应急钱够不够、买车买房负不负担得起。

type Level = "good" | "warn" | "bad";
const COLOR: Record<Level, string> = { good: "#7fcf9a", warn: "#e9a84a", bad: "#e8607a" };
const pct = (n: number) => `${Math.round(n * 100)}%`;

function Ring({ passed, total }: { passed: number; total: number }) {
  const r = 34;
  const c = 2 * Math.PI * r;
  const ratio = total ? passed / total : 0;
  const color = ratio >= 0.75 ? COLOR.good : ratio >= 0.5 ? COLOR.warn : COLOR.bad;
  return (
    <svg viewBox="0 0 80 80" className="h-24 w-24 shrink-0 -rotate-90">
      <circle cx="40" cy="40" r={r} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="8" />
      <circle cx="40" cy="40" r={r} fill="none" stroke={color} strokeWidth="8" strokeLinecap="round" strokeDasharray={`${c * ratio} ${c}`} />
      <text x="40" y="40" transform="rotate(90 40 40)" textAnchor="middle" dominantBaseline="central" fill="white" fontSize="20" fontWeight="700">
        {passed}/{total}
      </text>
    </svg>
  );
}

function Bar({ ratio, color }: { ratio: number; color: string }) {
  return (
    <div className="h-2 overflow-hidden rounded-full bg-white/10">
      <div className="h-full rounded-full" style={{ width: `${Math.max(2, Math.min(100, ratio * 100))}%`, background: color }} />
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2.5">
      <span className="text-[14px] text-white/60">{label}</span>
      <span className="text-right">
        <span className="text-[15px] font-semibold">{value}</span>
        {hint && <span className="block text-[11px] text-white/35">{hint}</span>}
      </span>
    </div>
  );
}

export default async function CheckupPage() {
  const s = await getFinancialSnapshot();
  const { profile, monthlyIncome: income, monthlyExpense: expense, existingMonthlyDebt: debt, emergencyFund } = s;
  const hasData = income > 0;

  const left = income - expense - debt;
  const saveRate = income > 0 ? left / income : 0;
  const livingRate = income > 0 ? (expense + debt) / income : 0;
  const dsr = income > 0 ? debt / income : 0;

  const checks: { icon: string; title: string; level: Level; value: string; tip: string }[] = [
    {
      icon: "💰",
      title: "每月存得下钱",
      level: saveRate >= 0.2 ? "good" : saveRate > 0 ? "warn" : "bad",
      value: `存 ${pct(Math.max(saveRate, 0))}`,
      tip: saveRate >= 0.2 ? "很好，保持每月存 20% 以上。" : saveRate > 0 ? "有存，但未到 20%。先从最大的开销下手。" : "花的比赚的多，先把开销降下来。",
    },
    {
      icon: "🛒",
      title: "生活开销不超过一半",
      level: livingRate <= 0.5 ? "good" : livingRate <= 0.7 ? "warn" : "bad",
      value: pct(livingRate),
      tip: "开销 + 还款最好在收入的 50% 以内。",
    },
    {
      icon: "🛟",
      title: "应急钱够 6 个月",
      level: emergencyFund.isFunded ? "good" : emergencyFund.fundedRatio >= 0.5 ? "warn" : "bad",
      value: emergencyFund.target > 0 ? pct(emergencyFund.fundedRatio) : "—",
      tip: "失业或生病时，靠这笔钱撑 6 个月。",
    },
    {
      icon: "🏦",
      title: "还款负担不重",
      level: dsr <= 0.3 ? "good" : dsr <= 0.4 ? "warn" : "bad",
      value: pct(dsr),
      tip: "每月贷款 + 卡数还款，最好低过收入的 40%。",
    },
  ];
  const passed = checks.filter((c) => c.level === "good").length;

  const carMax = income * 12;
  const carMonthly = income * 0.15;
  const fiNumber = expense * 300;
  const houseReady = emergencyFund.isFunded && dsr <= 0.4 && saveRate >= 0.2;

  return (
    <>
      <BackHeader title="财务体检" href="/settings" />

      <Panel className="p-5">
        <p className="text-[15px] font-semibold">🩺 一分钟看清你的钱</p>
        <p className="mt-1.5 text-[13px] leading-relaxed text-white/55">
          用你记的账算出：每月存不存得下钱、应急钱够不够、买车买房负不负担得起。
          <span className="text-white/80">每个月发薪后看一次</span>，收入或开销有变就更新下面的数字。
        </p>
      </Panel>

      {hasData ? (
        <>
          <Panel className="mt-4 flex items-center gap-5 p-5">
            <Ring passed={passed} total={checks.length} />
            <div className="min-w-0">
              <p className="text-lg font-bold">
                {passed === checks.length ? "很健康 👍" : passed >= 2 ? "还不错，有几项要注意" : "需要调整一下"}
              </p>
              <p className="mt-1 text-[13px] text-white/50">
                每月收入 {rm(income)} · 开销 {rm(expense)}
                {debt > 0 && ` · 还款 ${rm(debt)}`}
              </p>
            </div>
          </Panel>

          <div className="mt-3 flex flex-col gap-2">
            {checks.map((c) => (
              <div key={c.title} className="flex items-center gap-3 rounded-2xl border border-white/[0.07] bg-[#1c1f28] px-4 py-3">
                <span className="text-2xl">{c.icon}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-semibold">{c.title}</p>
                  <p className="text-[12px] text-white/45">{c.tip}</p>
                </div>
                <span className="shrink-0 rounded-full px-2.5 py-1 text-[12px] font-bold" style={{ background: `${COLOR[c.level]}22`, color: COLOR[c.level] }}>
                  {c.value}
                </span>
              </div>
            ))}
          </div>

          <SectionLabel>每月的钱去了哪里</SectionLabel>
          <Panel className="p-4">
            <div className="flex h-4 overflow-hidden rounded-full bg-white/10">
              {[
                { v: expense, c: "#d9748a" },
                { v: debt, c: "#e9a84a" },
                { v: Math.max(left, 0), c: "#7fcf9a" },
              ].map((x, i) => (
                <div key={i} style={{ width: `${income > 0 ? (x.v / Math.max(income, expense + debt)) * 100 : 0}%`, background: x.c }} />
              ))}
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center text-[12px]">
              <div><p className="text-white/45"><span className="text-[#d9748a]">●</span> 开销</p><p className="font-semibold">{rm(expense)}</p></div>
              <div><p className="text-white/45"><span className="text-[#e9a84a]">●</span> 还款</p><p className="font-semibold">{rm(debt)}</p></div>
              <div><p className="text-white/45"><span className="text-[#7fcf9a]">●</span> 剩下</p><p className={`font-semibold ${left < 0 ? "text-rose-400" : ""}`}>{rm(left)}</p></div>
            </div>
            <p className="mt-3 border-t border-white/[0.06] pt-3 text-[12px] text-white/45">
              建议：开销 ≤ {rm(income * 0.5)} · 每月存 / 投资 ≥ {rm(income * 0.2)}
            </p>
          </Panel>

          <SectionLabel>应急钱</SectionLabel>
          <Panel className="p-4">
            <div className="mb-2 flex items-baseline justify-between">
              <span className="text-2xl font-bold">{rm(emergencyFund.current)}</span>
              <span className="text-[13px] text-white/45">目标 {rm(emergencyFund.target)}</span>
            </div>
            <Bar ratio={emergencyFund.fundedRatio} color={emergencyFund.isFunded ? COLOR.good : COLOR.warn} />
            <p className="mt-3 text-[12px] text-white/45">
              {s.emergencyFundGoal ? (
                emergencyFund.isFunded ? "够了 ✅ 多出来的钱可以拿去投资。" : `还差 ${rm(emergencyFund.target - emergencyFund.current)}，每个月先存一点进去。`
              ) : (
                <>
                  还没开应急钱的目标。去{" "}
                  <Link href="/accounts?tab=goals" className="text-[#f0a3b3] underline">目标</Link>
                  {" "}加一个叫「紧急储备金」的，存进去的钱会算在这里。
                </>
              )}
            </p>
          </Panel>

          <SectionLabel>买车买得起吗</SectionLabel>
          <Panel className="divide-y divide-white/[0.06] px-4">
            <Stat label="车价最多" value={rm(carMax)} hint="一年的收入" />
            <Stat label="每月车贷最多" value={rm(carMonthly)} hint="收入的 15%" />
            <Stat label="首付准备" value={rm((s.targetCarPrice ?? carMax) * 0.2)} hint="车价的 20%，贷款不超过 7 年" />
            {s.targetCarPrice !== null && (
              <Stat
                label={`你想买的 ${rm(s.targetCarPrice)}`}
                value={s.targetCarPrice <= carMax ? "✅ 负担得起" : "⚠️ 超出预算"}
              />
            )}
          </Panel>

          <SectionLabel>可以考虑买房了吗</SectionLabel>
          <Panel className="p-4">
            <p className={`text-[15px] font-semibold ${houseReady ? "text-emerald-400" : "text-white"}`}>
              {houseReady ? "✅ 基础打好了，可以开始看房" : "先完成这几项再考虑"}
            </p>
            <ul className="mt-3 flex flex-col gap-2 text-[13px]">
              {[
                { ok: emergencyFund.isFunded, t: "应急钱存够 6 个月" },
                { ok: dsr <= 0.4, t: `每月还款低过收入 40%（现在 ${pct(dsr)}）` },
                { ok: saveRate >= 0.2, t: `每月固定存 / 投资 20%（现在 ${pct(Math.max(saveRate, 0))}）` },
              ].map((x) => (
                <li key={x.t} className="flex items-center gap-2">
                  <span style={{ color: x.ok ? COLOR.good : COLOR.bad }}>{x.ok ? "✓" : "✗"}</span>
                  <span className={x.ok ? "text-white/80" : "text-white/55"}>{x.t}</span>
                </li>
              ))}
            </ul>
          </Panel>

          <SectionLabel>财务自由要多少钱</SectionLabel>
          <Panel className="p-4">
            <p className="text-2xl font-bold">{rm(fiNumber)}</p>
            <p className="mt-1 text-[12px] text-white/45">每月开销 × 300。存到这个数，每年只拿 4% 出来用，就够生活。</p>
          </Panel>

          <Link href="/credit-cards" className="mt-4 flex items-center gap-3 rounded-2xl border border-white/[0.07] bg-[#1c1f28] px-4 py-3.5 active:bg-[#232733]">
            <span className="text-2xl">💳</span>
            <span className="flex-1 text-[14px] font-semibold">哪张信用卡最适合你？</span>
            <span className="text-white/40">›</span>
          </Link>
        </>
      ) : (
        <Panel className="mt-4 p-5 text-center">
          <p className="text-4xl">📝</p>
          <p className="mt-2 font-semibold">还没有收入记录</p>
          <p className="mt-1 text-[13px] text-white/50">记一个月的账，或在下面填你的月收入，就能看到体检结果。</p>
        </Panel>
      )}

      <details open={!hasData} className="group mt-6 rounded-3xl border border-white/[0.07] bg-[#1c1f28] p-4">
        <summary className="flex cursor-pointer list-none items-center justify-between text-[15px] font-semibold">
          ✏️ 我的数字
          <span className="text-white/40 transition group-open:rotate-90">›</span>
        </summary>
        <form action={upsertFinancialProfile} className="mt-4 flex flex-col gap-3">
          <input type="hidden" name="spending_style" value={profile?.spending_style ?? ""} />
          <label className="text-xs text-white/45">
            每月收入 RM
            <input
              name="monthly_income"
              type="number"
              step="0.01"
              min="0"
              inputMode="decimal"
              defaultValue={Number(profile?.monthly_income) > 0 ? Number(profile?.monthly_income) : ""}
              placeholder={s.trackedMonthlyIncome > 0 ? `留空 = 用记账的 ${rm(s.trackedMonthlyIncome)}` : "例如 4000"}
              className={`${fieldClass} mt-1`}
            />
          </label>
          <label className="text-xs text-white/45">
            每月开销 RM
            <input
              name="monthly_expense_override"
              type="number"
              step="0.01"
              min="0"
              inputMode="decimal"
              defaultValue={profile?.monthly_expense_override ?? ""}
              placeholder={s.trackedMonthlyAverage > 0 ? `留空 = 用记账的 ${rm(s.trackedMonthlyAverage)}` : "例如 2000"}
              className={`${fieldClass} mt-1`}
            />
          </label>
          <label className="text-xs text-white/45">
            每月要还的贷款 + 分期 RM
            <input
              name="existing_monthly_debt"
              type="number"
              step="0.01"
              min="0"
              inputMode="decimal"
              defaultValue={Number(profile?.existing_monthly_debt) > 0 ? Number(profile?.existing_monthly_debt) : ""}
              placeholder="车贷、房贷、PTPTN、信用卡分期，没有就留空"
              className={`${fieldClass} mt-1`}
            />
            {s.totalLiabilitiesBalance > 0 && !(debt > 0) && (
              <span className="mt-1 block text-amber-400/80">你记了 {rm(s.totalLiabilitiesBalance)} 的负债，记得填每月要还多少。</span>
            )}
          </label>
          <label className="text-xs text-white/45">
            想买的车价 RM（选填）
            <input
              name="target_car_price"
              type="number"
              step="0.01"
              min="0"
              inputMode="decimal"
              defaultValue={profile?.target_car_price ?? ""}
              className={`${fieldClass} mt-1`}
            />
          </label>
          <SaveButton className="mt-1 w-full rounded-full bg-[#d9748a] py-3.5 text-[15px] font-semibold text-white shadow-[0_4px_0_#8d3a4b] active:translate-y-1">
            保存，重新计算
          </SaveButton>
        </form>
      </details>

      <p className="mt-5 text-center text-[11px] text-white/30">按常见理财法则估算，只供参考，不是投资建议。</p>
    </>
  );
}
