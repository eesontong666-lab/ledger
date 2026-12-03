import Link from "next/link";
import { CHECKUP_MONTHS, getFinancialSnapshot } from "@/lib/financialSnapshot";
import { upsertFinancialProfile } from "@/lib/actions/checkup";
import { BackHeader, Panel, SectionLabel, fieldClass } from "@/components/mobile/ui";
import { SaveButton } from "@/components/mobile/SaveButton";
import { rm } from "@/lib/mobile";

// 财务体检：用最近几个月的记账平均（收入不固定、靠佣金的人也准），一页看清钱够不够用、紧急储备金够不够、买车买房负不负担得起。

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

/** 体检里直接在那一格填数字 */
function InlineNumber({ name, value, placeholder }: { name: string; value: number | null; placeholder: string }) {
  return (
    <form action={upsertFinancialProfile} className="mt-3 flex gap-2">
      <div className="relative min-w-0 flex-1">
        <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-sm text-white/40">RM</span>
        <input
          name={name}
          type="number"
          step="0.01"
          min="0"
          inputMode="decimal"
          defaultValue={value ?? ""}
          placeholder={placeholder}
          className={`${fieldClass} pl-12`}
        />
      </div>
      <SaveButton className="shrink-0 rounded-2xl bg-[#d9748a] px-5 text-sm font-semibold text-white shadow-[0_4px_0_#8d3a4b] active:translate-y-1">
        保存
      </SaveButton>
    </form>
  );
}

export default async function CheckupPage() {
  const s = await getFinancialSnapshot();
  const { profile, months, monthlyIncome: income, monthlyExpense: expense, existingMonthlyDebt: debt, emergencyFund } = s;
  const hasData = months.length > 0 && income > 0;
  const hasEmergency = s.emergencyFundFilled || !!s.emergencyFundGoal;

  // 开销是记账来的，贷款分期从户口扣的话已经算在里面，所以存下 = 收入 − 开销
  const left = income - expense;
  const saveRate = income > 0 ? left / income : 0;
  const livingRate = income > 0 ? expense / income : 0;
  const maxMonth = Math.max(1, ...months.map((m) => Math.max(m.income, m.expense)));
  const dsr = income > 0 ? debt / income : 0;

  const checks: {
    icon: string;
    title: string;
    level: Level;
    value: string;
    tip: string;
    field?: { name: string; value: number | null; placeholder: string; open: boolean };
  }[] = [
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
      tip: "每月开销最好在收入的 50% 以内。",
    },
    {
      icon: "🛟",
      title: "紧急储备金够 6 个月",
      level: !hasEmergency ? "warn" : emergencyFund.isFunded ? "good" : emergencyFund.fundedRatio >= 0.5 ? "warn" : "bad",
      value: !hasEmergency ? "未填" : pct(emergencyFund.fundedRatio),
      tip: hasEmergency
        ? `有 ${rm(emergencyFund.current)}，目标 ${rm(emergencyFund.target)}（6 个月开销）`
        : "先填你现在存了多少紧急储备金 👇",
      field: {
        name: "emergency_fund",
        value: s.emergencyFundFilled ? Number(profile?.emergency_fund) : s.emergencyFundGoal ? Number(s.emergencyFundGoal.current_amount) : null,
        placeholder: "专门留着应急、不会动的钱",
        open: !hasEmergency,
      },
    },
    {
      icon: "🏦",
      title: "还款负担不重",
      level: dsr <= 0.3 ? "good" : dsr <= 0.4 ? "warn" : "bad",
      value: pct(dsr),
      tip: debt > 0 ? `每月还 ${rm(debt)}，最好低过收入的 40%` : "有车贷、房贷、PTPTN、分期？点这里填每月还多少",
      field: { name: "existing_monthly_debt", value: debt > 0 ? debt : null, placeholder: "每月要还的贷款 + 分期", open: false },
    },
  ];
  const passed = checks.filter((c) => c.level === "good").length;

  const carMax = income * 12;
  const carMonthly = income * 0.15;
  const fiNumber = expense * 300;
  const carPrice = s.targetCarPrice ?? carMax;
  // 马来西亚车贷是固定利率（flat rate），约 3%：利息 = 借的钱 × 利率 × 年数
  const carLoan = carPrice * 0.8;
  const carInstallment = (carLoan + carLoan * 0.03 * 7) / (7 * 12);
  // 房子：每月供期不超过收入 30%（扣掉已有的还款），35 年、利率约 4.2% 估算；银行最多借 90%
  const houseMonthly = Math.max(0, income * 0.3 - debt);
  const r = 0.042 / 12;
  const houseLoan = houseMonthly * ((1 - Math.pow(1 + r, -420)) / r);
  const housePrice = houseLoan / 0.9;
  const houseReady = emergencyFund.isFunded && dsr <= 0.4 && saveRate >= 0.2;

  return (
    <>
      <BackHeader title="财务体检" href="/settings" />

      <Panel className="p-5">
        <p className="text-[15px] font-semibold">🩺 一分钟看清你的钱</p>
        <p className="mt-1.5 text-[13px] leading-relaxed text-white/55">
          不用填收入开销：直接用你
          <span className="text-white/80">最近 {months.length || CHECKUP_MONTHS} 个月记账的平均</span>
          算，收入不固定（佣金、生意）也准。每个月看一次。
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
                平均每月赚 {rm(income)} · 花 {rm(expense)} · 存 {rm(left)}
              </p>
            </div>
          </Panel>

          <div className="mt-3 flex flex-col gap-2">
            {checks.map((c) => {
              const row = (
                <>
                  <span className="text-2xl">{c.icon}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-semibold">{c.title}</p>
                    <p className="text-[12px] text-white/45">{c.tip}</p>
                  </div>
                  <span className="shrink-0 rounded-full px-2.5 py-1 text-[12px] font-bold" style={{ background: `${COLOR[c.level]}22`, color: COLOR[c.level] }}>
                    {c.value}
                  </span>
                </>
              );
              return c.field ? (
                <details key={c.title} open={c.field.open} className="rounded-2xl border border-white/[0.07] bg-[#1c1f28] px-4 py-3">
                  <summary className="flex cursor-pointer list-none items-center gap-3">{row}</summary>
                  <InlineNumber name={c.field.name} value={c.field.value} placeholder={c.field.placeholder} />
                </details>
              ) : (
                <div key={c.title} className="flex items-center gap-3 rounded-2xl border border-white/[0.07] bg-[#1c1f28] px-4 py-3">
                  {row}
                </div>
              );
            })}
          </div>

          <SectionLabel>{`最近 ${months.length} 个月`}</SectionLabel>
          <Panel className="p-4">
            <div className="flex flex-col gap-3">
              {months.map((m) => (
                <div key={m.ym}>
                  <div className="mb-1 flex items-baseline justify-between text-[12px]">
                    <span className="font-semibold text-white/80">{Number(m.ym.slice(5))}月</span>
                    <span className={m.income - m.expense >= 0 ? "text-emerald-400" : "text-rose-400"}>
                      {m.income - m.expense >= 0 ? "存 " : "超支 "}
                      {rm(Math.abs(m.income - m.expense))}
                    </span>
                  </div>
                  <div className="flex flex-col gap-1">
                    <div className="h-2 rounded-full bg-[#7fcf9a]" style={{ width: `${Math.max(1, (m.income / maxMonth) * 100)}%` }} />
                    <div className="h-2 rounded-full bg-[#d9748a]" style={{ width: `${Math.max(1, (m.expense / maxMonth) * 100)}%` }} />
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-3 border-t border-white/[0.06] pt-3 text-[12px] text-white/45">
              <span className="text-[#7fcf9a]">●</span> 收入 <span className="ml-2 text-[#d9748a]">●</span> 开销 · 转账不算。建议每月开销 ≤ {rm(income * 0.5)}、存 ≥ {rm(income * 0.2)}
            </p>
          </Panel>

          <SectionLabel>紧急储备金</SectionLabel>
          <Panel className="p-4">
            <div className="mb-2 flex items-baseline justify-between">
              <span className="text-2xl font-bold">{rm(emergencyFund.current)}</span>
              <span className="text-[13px] text-white/45">目标 {rm(emergencyFund.target)}</span>
            </div>
            <Bar ratio={emergencyFund.fundedRatio} color={emergencyFund.isFunded ? COLOR.good : COLOR.warn} />
            <p className="mt-3 text-[12px] text-white/45">
              {!hasEmergency
                ? "还没填。在上面「紧急储备金够 6 个月」那一格填你存了多少。"
                : emergencyFund.isFunded
                  ? "够了 ✅ 多出来的钱可以拿去投资。"
                  : `目标是 6 个月开销。还差 ${rm(emergencyFund.target - emergencyFund.current)}，每个月先存一点进去。`}
            </p>
          </Panel>

          <SectionLabel>买车买得起吗</SectionLabel>
          <Panel className="divide-y divide-white/[0.06] px-4">
            <Stat label="车价最多" value={rm(carMax)} hint="不要超过一年的收入，这样就够了" />
            <Stat label="首付最少（一次付清）" value={rm(carPrice * 0.1)} hint="车价的 10%，法律规定银行最多借 90%" />
            <Stat label="首付建议（一次付清）" value={rm(carPrice * 0.2)} hint="付 20%，借少一点、利息少很多" />
            <Stat label="每月要还大约" value={rm(carInstallment)} hint="首付 20%、7 年、利率约 3%（最长可借 9 年）" />
            <Stat label="每月车贷上限" value={rm(carMonthly)} hint={carInstallment <= carMonthly ? "收入的 15% · ✅ 还得起" : "收入的 15% · ⚠️ 每月要还的超过了"} />
            <div className="py-3">
              <p className="text-[14px] text-white/60">
                你想买的车价
                {s.targetCarPrice !== null && (
                  <span className={`ml-2 font-semibold ${s.targetCarPrice <= carMax ? "text-emerald-400" : "text-amber-400"}`}>
                    {s.targetCarPrice <= carMax ? "✅ 负担得起" : "⚠️ 超出一年收入"}
                  </span>
                )}
              </p>
              <InlineNumber name="target_car_price" value={s.targetCarPrice} placeholder="填了就用这个价钱算首付" />
            </div>
          </Panel>

          <SectionLabel>可以考虑买房了吗</SectionLabel>
          <Panel className="p-4">
            <p className={`text-[15px] font-semibold ${houseReady ? "text-emerald-400" : "text-white"}`}>
              {houseReady ? "✅ 基础打好了，可以开始看房" : "先完成这几项再考虑"}
            </p>
            <ul className="mt-3 flex flex-col gap-2 text-[13px]">
              {[
                { ok: emergencyFund.isFunded, t: "紧急储备金存够 6 个月" },
                { ok: dsr <= 0.4, t: `每月还款低过收入 40%（现在 ${pct(dsr)}）` },
                { ok: saveRate >= 0.2, t: `每月固定存 / 投资 20%（现在 ${pct(Math.max(saveRate, 0))}）` },
              ].map((x) => (
                <li key={x.t} className="flex items-center gap-2">
                  <span style={{ color: x.ok ? COLOR.good : COLOR.bad }}>{x.ok ? "✓" : "✗"}</span>
                  <span className={x.ok ? "text-white/80" : "text-white/55"}>{x.t}</span>
                </li>
              ))}
            </ul>
            <div className="mt-4 divide-y divide-white/[0.06] border-t border-white/[0.06]">
              <Stat label="房价大约负担到" value={rm(housePrice)} hint="每月供期 ≤ 收入 30%，35 年，利率约 4.2%" />
              <Stat label="每月供期大约" value={rm(houseMonthly)} hint="收入的 30%，扣掉你已有的还款" />
              <Stat label="首付最少（一次付清）" value={rm(housePrice * 0.1)} hint="房价的 10%（第 3 间起要 30%）" />
              <Stat label="另外准备（一次付清）" value={rm(housePrice * 0.04)} hint="律师费、估价、印花税等，约 3–5%" />
            </div>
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
          <p className="mt-2 font-semibold">还没有完整一个月的记录</p>
          <p className="mt-1 text-[13px] text-white/50">记满一个月的账（收入和开销），下个月初就能看到体检结果。</p>
        </Panel>
      )}


      <p className="mt-5 text-center text-[11px] text-white/30">按常见理财法则估算，只供参考，不是投资建议。</p>
    </>
  );
}
