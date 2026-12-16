import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { categoryEmoji, dayHeading, monthRange, pickerCategories, rm, todayISO, withinLastHours, accountName } from "@/lib/mobile";
import { assignTransactionLeg, setMonthAllowance, updateTransactionCategory } from "@/lib/actions/mobile";
import { HomeFeed, type FeedItem } from "@/components/mobile/HomeFeed";
import { Panel } from "@/components/mobile/ui";
import { formatForeign } from "@/lib/fx";

export default async function HomePage() {
  const supabase = await createClient();
  const { start, end, year, month } = monthRange();
  const monthKey = `${year}-${String(month).padStart(2, "0")}`;

  const [{ data: txs }, { data: categories }, { data: assets }, { data: monthTx }, { data: allowance }] =
    await Promise.all([
      supabase
        .from("transactions")
        .select("id, type, amount, occurred_on, note, merchant, category_id, asset_id, to_asset_id, source, created_at, original_amount, original_currency, needs_review, needs_account, needs_to_account, is_transfer")
        .order("occurred_on", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(200),
      supabase.from("categories").select("id, label_zh, type, icon, sort_order").order("sort_order").order("label_zh"),
      supabase.from("assets").select("id, name, bank, balance").order("created_at"),
      supabase.from("transactions").select("type, amount, category_id").eq("is_transfer", false).gte("occurred_on", start).lt("occurred_on", end),
      supabase.from("month_allowances").select("amount").eq("month", `${monthKey}-01`).maybeSingle(),
    ]);

  const catName = new Map((categories ?? []).map((c) => [c.id, c.label_zh]));
  const catIcon = new Map((categories ?? []).map((c) => [c.id, c.icon]));
  const assetName = new Map((assets ?? []).map((a) => [a.id, accountName(a)]));

  const items: FeedItem[] = (txs ?? []).map((t) => {
    const category = catName.get(t.category_id) ?? "其他";
    return {
      id: t.id,
      type: t.type,
      amount: Number(t.amount),
      date: t.occurred_on,
      title: t.merchant || t.note || category,
      category,
      emoji: categoryEmoji(category, catIcon.get(t.category_id)),
      account: t.asset_id ? (assetName.get(t.asset_id) ?? null) : null,
      fromScreenshot: t.source === "screenshot",
      transfer: t.is_transfer,
      flow: t.type === "income" || (t.is_transfer && !t.asset_id && !!t.to_asset_id) ? "in" : "out",
      route: t.is_transfer
        ? `${t.asset_id ? (assetName.get(t.asset_id) ?? "未知") : "未知"} → ${t.to_asset_id ? (assetName.get(t.to_asset_id) ?? "未知") : "未知"}`
        : null,
      original:
        t.original_amount && t.original_currency
          ? formatForeign(Number(t.original_amount), t.original_currency)
          : null,
    };
  });

  const expenseIds = new Set(
    (categories ?? []).filter((c) => c.type === "expense" && c.label_zh !== "内部转账").map((c) => c.id),
  );
  const expense = (monthTx ?? [])
    .filter((t) => t.type === "expense" && expenseIds.has(t.category_id))
    .reduce((s, t) => s + Number(t.amount), 0);
  const income = (monthTx ?? []).filter((t) => t.type === "income").reduce((s, t) => s + Number(t.amount), 0);
  const budget = allowance ? Number(allowance.amount) : null;
  const remaining = budget == null ? null : budget - expense;

  // 最近 24 小时内记的、但交易日期不是今天的（补记旧截图）：它们排在各自的日期下面，提醒一下免得以为没记到
  const today = todayISO();
  const backfilled = (txs ?? []).filter(
    (t) => t.source === "screenshot" && t.occurred_on !== today && withinLastHours(t.created_at, 24),
  );
  const backfilledDays = [...new Set(backfilled.map((t) => t.occurred_on))].sort();

  // 截图记账时拿不准分类的那些：放在最上面让用户点一下
  const pending = (txs ?? []).filter((t) => t.needs_review || t.needs_account || t.needs_to_account).slice(0, 5);
  // 支出用支出的分类，进账用收入的分类
  const choicesFor = (type: "expense" | "income") =>
    pickerCategories(categories ?? [], type).map((c) => ({ id: c.id, label: c.label_zh, icon: c.icon }));

  return (
    <>
      {pending.length > 0 && (
        <section className="mb-5 rounded-3xl border border-[#e9a84a]/40 bg-[#e9a84a]/[0.08] p-4">
          <p className="mb-3 text-[13px] font-semibold text-[#f3c57c]">🤔 {pending.length} 笔还差一点资料，点一下补上</p>
          <div className="flex flex-col gap-4">
            {pending.map((t) => (
              <div key={t.id}>
                <div className="mb-1.5 flex items-baseline justify-between gap-3">
                  <span className="truncate text-[15px] font-semibold">{t.merchant || "（没读到商家）"}</span>
                  <span
                    className={`shrink-0 text-[15px] font-semibold ${t.type === "income" ? "text-emerald-400" : "text-rose-400"}`}
                  >
                    {t.type === "income" ? "+" : ""}
                    {rm(Number(t.amount))}
                  </span>
                </div>
                {t.needs_account && (
                  <form action={assignTransactionLeg.bind(null, t.id, "from")} className="mb-2">
                    <p className="mb-1 text-[11px] text-white/45">
                      {t.is_transfer ? "钱从哪个户口出去？先记成未知，选一次就会记住" : t.type === "income" ? "钱进了哪个账户？" : "用哪个账户付的？"}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {(assets ?? []).map((a) => (
                        <button
                          key={a.id}
                          type="submit"
                          name="asset_id"
                          value={a.id}
                          className="max-w-full truncate rounded-xl border border-white/10 bg-[#1c1f28] px-3 py-2 text-[13px] text-white/85 active:scale-95 active:border-[#d9748a]"
                        >
                          🏦 {accountName(a)}
                        </button>
                      ))}
                    </div>
                  </form>
                )}
                {t.needs_to_account && (
                  <form action={assignTransactionLeg.bind(null, t.id, "to")} className="mb-2">
                    <p className="mb-1 text-[11px] text-white/45">钱进了哪个户口？选一次，下次同样的名字会自动对上</p>
                    <div className="flex flex-wrap gap-1.5">
                      {(assets ?? []).map((a) => (
                        <button
                          key={a.id}
                          type="submit"
                          name="asset_id"
                          value={a.id}
                          className="max-w-full truncate rounded-xl border border-white/10 bg-[#1c1f28] px-3 py-2 text-[13px] text-white/85 active:scale-95 active:border-[#d9748a]"
                        >
                          🏦 {accountName(a)}
                        </button>
                      ))}
                    </div>
                  </form>
                )}
                {t.needs_review && (
                  <form action={updateTransactionCategory.bind(null, t.id)}>
                    <p className="mb-1 text-[11px] text-white/45">
                      {t.type === "income" ? "这笔进账算哪一类？" : "这笔算哪一类？"}
                    </p>
                    <div className="grid grid-cols-3 gap-1.5">
                      {choicesFor(t.type).map((c) => (
                        <button
                          key={c.id}
                          type="submit"
                          name="category_id"
                          value={c.id}
                          className="flex min-w-0 flex-col items-center gap-0.5 rounded-xl border border-white/10 bg-[#1c1f28] py-2 active:scale-95 active:border-[#d9748a]"
                        >
                          <span className="text-lg leading-none">{categoryEmoji(c.label, c.icon)}</span>
                          <span className="max-w-full truncate px-0.5 text-[11px] text-white/80">
                            {c.label.replace("支出", "")}
                          </span>
                        </button>
                      ))}
                    </div>
                  </form>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {backfilled.length > 0 && (
        <p className="mb-4 rounded-2xl border border-sky-400/25 bg-sky-400/[0.07] px-4 py-3 text-[13px] leading-relaxed text-sky-100/85">
          📥 最近补记了 {backfilled.length} 笔较早的交易，按截图上的日期排在{" "}
          <b>{backfilledDays.map((d) => dayHeading(d).label).join("、")}</b> 下面，往下滑就看得到。
        </p>
      )}

      <Panel className="mb-5 overflow-hidden p-0">
        <div className="bg-gradient-to-br from-[#2a1f2a] via-[#1c1f28] to-[#1c1f28] p-5">
          <div className="flex items-center justify-between text-[13px] text-white/50">
            <span>{budget == null ? `${month}月支出` : remaining != null && remaining < 0 ? `${month}月超出了` : `${month}月还剩`}</span>
            <Link href="/stats" className="text-white/40">
              统计 ›
            </Link>
          </div>
          <p className={`mt-1 text-[34px] font-bold tracking-tight ${remaining != null && remaining < 0 ? "text-rose-400" : ""}`}>
            {budget == null ? rm(expense) : rm(Math.abs(remaining ?? 0))}
          </p>
          {budget != null && (
            <>
              <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10">
                <div
                  className={`h-full rounded-full ${expense > budget ? "bg-rose-400" : "bg-[#e9a84a]"}`}
                  style={{ width: `${Math.min(100, budget > 0 ? (expense / budget) * 100 : 0)}%` }}
                />
              </div>
              <p className="mt-2 text-[12px] text-white/45">
                已花 {rm(expense)} · 预算 {rm(budget)}
              </p>
            </>
          )}
          <form action={setMonthAllowance} className="mt-3 flex gap-2">
            <input type="hidden" name="month" value={monthKey} />
            <input
              name="amount"
              inputMode="decimal"
              defaultValue={budget ?? ""}
              placeholder="这个月想花多少"
              aria-label="这个月的预算"
              className="min-w-0 flex-1 rounded-xl border border-white/10 bg-black/20 px-3 py-2 text-[15px] text-white outline-none placeholder:text-white/30"
            />
            <button type="submit" className="shrink-0 rounded-xl bg-[#d9748a] px-3 py-2 text-[13px] font-semibold text-white active:opacity-80">
              {budget == null ? "设定" : "改预算"}
            </button>
          </form>
        </div>
        <div className="grid grid-cols-2 border-t border-white/[0.06]">
          <div className="border-r border-white/[0.06] px-5 py-3">
            <p className="text-[11px] text-emerald-400/80">↗ 收入</p>
            <p className="text-base font-semibold text-emerald-400">{rm(income)}</p>
          </div>
          <div className="px-5 py-3">
            <p className="text-[11px] text-white/45">支出</p>
            <p className="text-base font-semibold text-rose-300">{rm(expense)}</p>
          </div>
        </div>
      </Panel>

      {(assets ?? []).length > 0 && (
        <div className="mb-5 grid grid-cols-2 gap-2">
          {(assets ?? []).map((a) => (
            <Link
              key={a.id}
              href={`/accounts/${a.id}`}
              className="rounded-2xl border border-white/[0.07] bg-[#1c1f28] px-3 py-2.5 active:bg-[#232733]"
            >
              <p className="truncate text-[11px] text-white/40">{a.bank || "账户"}</p>
              <p className="truncate text-[14px] font-semibold">{a.name}</p>
              <p className="text-[15px] font-bold">{rm(Number(a.balance))}</p>
            </Link>
          ))}
        </div>
      )}

      <HomeFeed items={items} />

      <Link
        href="/add"
        aria-label="记一笔"
        className="fixed z-30 flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-b from-[#ff7a4d] to-[#e5482f] text-4xl font-light text-white shadow-[0_5px_0_#9c3420,0_12px_24px_rgba(229,72,47,0.35)] active:translate-y-1"
        style={{
          right: "max(calc((100vw - 480px) / 2 + 20px), 20px)",
          bottom: "calc(env(safe-area-inset-bottom) + 96px)",
        }}
      >
        +
      </Link>
    </>
  );
}
