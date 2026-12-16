import Link from "next/link";
import { SaveButton } from "@/components/mobile/SaveButton";
import { createClient } from "@/lib/supabase/server";
import { createMobileAccount, createMobileGoal } from "@/lib/actions/mobile";
import { ACCOUNT_TINTS, ASSET_EMOJI, LIABILITY_EMOJI, goalProgress, rm } from "@/lib/mobile";
import { EmptyState, Panel, SectionLabel, fieldClass, pinkButton } from "@/components/mobile/ui";
import { typeOptions } from "@/lib/accountTypes";

export default async function AccountsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  const showGoals = tab === "goals";
  const supabase = await createClient();

  const [{ data: assets }, { data: liabilities }, { data: goals }, { data: groups }] = await Promise.all([
    supabase.from("assets").select("*").order("created_at"),
    supabase.from("liabilities").select("*").order("created_at"),
    supabase.from("savings_goals").select("*").eq("archived", false).order("created_at"),
    supabase.from("account_groups").select("id, name, icon").order("sort_order").order("created_at"),
  ]);

  // 自建类型里的账户放在自己那一组；其他的按内置类型分
  const grouped = new Set((groups ?? []).map((g) => g.id));
  const plain = (assets ?? []).filter((a) => !a.group_id || !grouped.has(a.group_id));
  const investments = plain.filter((a) => a.category === "investment");
  const bankAccounts = plain.filter((a) => a.category !== "investment");
  const sections = [
    { label: "银行账户", list: bankAccounts, icon: null as string | null },
    { label: "投资", list: investments, icon: null as string | null },
    ...(groups ?? []).map((g) => ({ label: g.name, icon: g.icon, list: (assets ?? []).filter((a) => a.group_id === g.id) })),
  ];
  const totalAssets = (assets ?? []).reduce((s, a) => s + Number(a.balance), 0);
  const banks = [...new Set((assets ?? []).map((a) => a.bank?.trim()).filter((b): b is string => !!b))];
  // 同一间银行的户口排在一起，银行上面写名字和合计
  const byBank = (list: NonNullable<typeof assets>) => {
    const chunks: { bank: string | null; list: typeof list }[] = [];
    for (const a of list) {
      const bank = a.bank?.trim() || null;
      const chunk = bank ? chunks.find((c) => c.bank?.toLowerCase() === bank.toLowerCase()) : undefined;
      if (chunk) chunk.list.push(a);
      else chunks.push({ bank, list: [a] });
    }
    // 没有银行的连在一起，就不用拆成很多小叠
    const merged: typeof chunks = [];
    for (const c of chunks) {
      const last = merged[merged.length - 1];
      if (!c.bank && last && !last.bank) last.list.push(...c.list);
      else merged.push(c);
    }
    return merged;
  };
  const totalDebt = (liabilities ?? []).reduce((s, l) => s + Number(l.balance), 0);

  return (
    <>
      <header className="mb-5 flex items-center justify-between pt-2">
        <div className="flex gap-6">
          {[
            { key: "accounts", label: "账户", href: "/accounts" },
            { key: "goals", label: "目标", href: "/accounts?tab=goals" },
          ].map((t) => {
            const active = (t.key === "goals") === showGoals;
            return (
              <Link
                key={t.key}
                href={t.href}
                className={`relative pb-1.5 text-[22px] font-bold ${active ? "text-white" : "text-white/40"}`}
              >
                {t.label}
                {active && <span className="absolute inset-x-0 bottom-0 h-[3px] rounded-full bg-[#d9748a]" />}
              </Link>
            );
          })}
        </div>
      </header>

      {!showGoals ? (
        <>
          <Panel className="overflow-hidden">
            <Link href="/stats" className="block px-5 pb-4 pt-4">
              <p className="text-[13px] text-white/55">👛 净资产 ›</p>
              <p className="mt-1 text-[30px] font-bold tracking-tight">{rm(totalAssets - totalDebt)}</p>
            </Link>
            <div className="grid grid-cols-2 border-t border-white/[0.06]">
              <div className="border-r border-white/[0.06] px-5 py-3">
                <p className="text-[11px] text-emerald-400/80">↗ 资产</p>
                <p className="font-semibold text-emerald-400">{rm(totalAssets)}</p>
              </div>
              <div className="px-5 py-3">
                <p className="text-[11px] text-rose-400/80">↘ 负债</p>
                <p className="font-semibold text-rose-400">{rm(totalDebt)}</p>
              </div>
            </div>
          </Panel>

          {(assets ?? []).length === 0 && (
            <p className="mt-6 rounded-2xl border border-dashed border-white/10 px-4 py-6 text-center text-sm text-white/40">
              还没有账户，下面添加第一个
            </p>
          )}
          {sections
            .filter((group) => group.list.length > 0)
            .map((group) => (
              <div key={group.label}>
                <SectionLabel
                  right={
                    <span className="text-[13px] font-semibold text-emerald-400">
                      {rm(group.list.reduce((sum, a) => sum + Number(a.balance), 0))}
                    </span>
                  }
                >
                  {group.label}
                </SectionLabel>
                {byBank(group.list).map((chunk) => (
                <div key={chunk.bank ?? chunk.list[0].id}>
                {chunk.bank && (
                  <p className="mb-1.5 mt-3 flex items-center justify-between px-1 text-[13px] text-white/60">
                    <span>🏦 {chunk.bank}</span>
                    <span>{rm(chunk.list.reduce((sum, a) => sum + Number(a.balance), 0))}</span>
                  </p>
                )}
                {/* 钱包叠卡：每张卡往上压一点 */}
                <div className="flex flex-col">
                  {chunk.list.map((a, i) => (
                    <Link
                      key={a.id}
                      href={`/accounts/${a.id}`}
                      className={`relative flex items-center gap-3 rounded-3xl border bg-gradient-to-br px-4 pb-7 pt-4 active:brightness-125 ${ACCOUNT_TINTS[i % ACCOUNT_TINTS.length]} ${i > 0 ? "-mt-4" : ""}`}
                      style={{ zIndex: i + 1 }}
                    >
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 text-2xl">
                        {group.icon ?? ASSET_EMOJI[a.category] ?? "🏦"}
                      </div>
                      <span className="flex-1 truncate text-[16px] font-semibold">{a.name}</span>
                      <span className="text-[17px] font-bold">{rm(Number(a.balance))}</span>
                      <span className="text-white/40">›</span>
                    </Link>
                  ))}
                </div>
                </div>
                ))}
              </div>
            ))}

          {(liabilities ?? []).length > 0 && (
            <>
              <SectionLabel right={<span className="text-[13px] font-semibold text-rose-400">{rm(totalDebt)}</span>}>
                信用卡 / 负债
              </SectionLabel>
              <div className="flex flex-col">
                {(liabilities ?? []).map((l, i) => (
                  <Link
                    key={l.id}
                    href={`/debts/${l.id}`}
                    className={`relative flex items-center gap-3 rounded-3xl border border-rose-700/40 bg-gradient-to-br from-rose-900/60 to-rose-950/40 px-4 pb-7 pt-4 active:brightness-125 ${i > 0 ? "-mt-4" : ""}`}
                    style={{ zIndex: i + 1 }}
                  >
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 text-2xl">
                      {LIABILITY_EMOJI[l.category] ?? "💳"}
                    </div>
                    <span className="flex-1 truncate text-[16px] font-semibold">{l.name}</span>
                    <span className="text-[17px] font-bold text-rose-300">{rm(Number(l.balance))}</span>
                    <span className="text-white/40">›</span>
                  </Link>
                ))}
              </div>
            </>
          )}

          <details className="mt-6 rounded-3xl border border-white/[0.07] bg-[#1c1f28] p-4">
            <summary className="cursor-pointer list-none text-center text-[15px] font-semibold text-[#f0a3b3]">
              ＋ 添加账户
            </summary>
            <form action={createMobileAccount} className="mt-4 flex flex-col gap-3">
              <select name="kind" defaultValue="bank" className={fieldClass}>
                {typeOptions(groups ?? []).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <Link href="/settings/account-types" className="-mt-1 px-1 text-xs text-[#f0a3b3]">
                ＋ 想要别的类型？自己加一个
              </Link>
              <input
                name="bank"
                list="bank-list"
                placeholder="银行（选填），例如 Maybank、CIMB、UOB"
                className={fieldClass}
              />
              <datalist id="bank-list">
                {banks.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
              <input name="name" required placeholder="户口名称，例如 Savings、Ryt Pocket、TNG" className={fieldClass} />
              <input
                name="aliases"
                placeholder="别名，用逗号分开。例如 2996、3749、Main Account"
                className={fieldClass}
              />
              <p className="-mt-1 px-1 text-xs leading-relaxed text-white/40">
                银行、电子钱包都可以。截图里出现别名、尾号或银行名，就会自动记到这个户口。同一间银行有好几个户口时，截图后会先问银行、再问哪一个。
              </p>
              <input name="balance" inputMode="decimal" placeholder="当前余额 / 市值 RM" className={fieldClass} />
              <SaveButton className={pinkButton}>保存</SaveButton>
            </form>
          </details>
        </>
      ) : (
        <>
          {(goals ?? []).length === 0 && (
            <EmptyState icon="🎯" title="还没有储蓄目标" text="旅行、买房、紧急备用金……给钱一个去处。" />
          )}

          <div className="flex flex-col gap-3">
            {(goals ?? []).map((g) => {
              const linked = g.asset_id ? (assets ?? []).find((a) => a.id === g.asset_id) : undefined;
              const p = goalProgress(g, linked ? Number(linked.balance) : null);
              return (
                <Link key={g.id} href={`/goal/${g.id}`} className="block active:opacity-70">
                  <Panel className="p-4">
                    <div className="flex items-center justify-between gap-3">
                      <span className="truncate font-semibold">🎯 {g.name}</span>
                      <span className={`shrink-0 text-sm font-semibold ${p.done ? "text-emerald-400" : "text-white/60"}`}>
                        {p.done ? "达成 🎉" : `${p.percent}%`}
                      </span>
                    </div>
                    <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-white/10">
                      <div
                        className={`h-full rounded-full ${p.done ? "bg-emerald-400" : "bg-[#e9a84a]"}`}
                        style={{ width: `${p.percent}%` }}
                      />
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-2 text-xs text-white/45">
                      <span>
                        {rm(p.saved)} / {rm(p.target)}
                      </span>
                      {linked && (
                        <span className="max-w-[150px] truncate rounded-md border border-[#d9748a]/40 bg-[#d9748a]/10 px-1.5 py-0.5 text-[11px] text-[#f0a3b3]">
                          🔗 {linked.name}
                        </span>
                      )}
                    </div>
                  </Panel>
                </Link>
              );
            })}
          </div>

          <details className="mt-6 rounded-3xl border border-white/[0.07] bg-[#1c1f28] p-4" open={(goals ?? []).length === 0}>
            <summary className="cursor-pointer list-none text-center text-[15px] font-semibold text-[#f0a3b3]">
              ＋ 新建目标
            </summary>
            <form action={createMobileGoal} className="mt-4 flex flex-col gap-3">
              <input name="name" required placeholder="目标名称，例如 胡志明之旅" className={fieldClass} />
              <input name="target_amount" required inputMode="decimal" placeholder="目标金额 RM" className={fieldClass} />
              <label className="text-xs text-white/45">
                目标日期（选填）
                <input type="date" name="target_date" className={`${fieldClass} mt-1`} />
              </label>
              <label className="text-xs text-white/45">
                绑定银行账户（选填）：进度会跟着这个账户的余额走
                <select name="asset_id" defaultValue="" className={`${fieldClass} mt-1`}>
                  <option value="">不绑定，手动存入</option>
                  {(assets ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}（{rm(Number(a.balance))}）
                    </option>
                  ))}
                </select>
              </label>
              <SaveButton className={pinkButton}>保存</SaveButton>
            </form>
          </details>
        </>
      )}
    </>
  );
}
