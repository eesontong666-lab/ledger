import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { categoryEmoji, monthRange, rm, shiftMonth, accountName } from "@/lib/mobile";
import { BackHeader, Panel, SectionLabel } from "@/components/mobile/ui";
import { HomeFeed, type FeedItem } from "@/components/mobile/HomeFeed";
import { formatForeign } from "@/lib/fx";
import { identifyMerchant } from "@/lib/brands";

// 统计页点「支出」或「收入」进来：这个月的每一笔，加上图表和自动分析（钱花在哪、为什么比较多）

const COLORS = ["#e9a84a", "#d9748a", "#5fb3d9", "#7fcf9a", "#a98be8", "#e8836a", "#58c4b8", "#c9c46a"];

/** 同一家店的不同写法归在一起：先认品牌，认不出就取前两个字 */
function placeName(raw: string | null): string {
  if (!raw) return "（没有名字）";
  const brand = identifyMerchant(raw)?.name;
  if (brand) return brand;
  const cleaned = raw
    .replace(/\s(card\s*[•·*.]+\s*\d{4}|ref\.?\s*id\b)[\s\S]*$/i, "")
    .replace(/^(to|from|daripada|kepada)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.split(" ").slice(0, 3).join(" ") || "（没有名字）";
}

function pctChange(now: number, before: number): string {
  if (before <= 0) return "";
  const p = Math.round(((now - before) / before) * 100);
  return p > 0 ? `+${p}%` : `${p}%`;
}

export default async function MonthListPage({ searchParams }: { searchParams: Promise<{ type?: string; m?: string }> }) {
  const { type: rawType, m } = await searchParams;
  const type = rawType === "income" ? "income" : "expense";
  const isExpense = type === "expense";
  const { start, end, year, month } = monthRange(m);
  const ym = `${year}-${String(month).padStart(2, "0")}`;
  const prev = monthRange(shiftMonth(year, month, -1));
  const supabase = await createClient();

  const [{ data: txs }, { data: prevTxs }, { data: categories }, { data: assets }, { data: transferTxs }] = await Promise.all([
    supabase
      .from("transactions")
      .select("id, type, amount, occurred_on, note, merchant, category_id, asset_id, source, created_at, original_amount, original_currency")
      .eq("type", type)
      .eq("is_transfer", false)
      .gte("occurred_on", start)
      .lt("occurred_on", end)
      .order("occurred_on", { ascending: false })
      .order("created_at", { ascending: false }),
    supabase.from("transactions").select("amount, category_id").eq("type", type).eq("is_transfer", false).gte("occurred_on", prev.start).lt("occurred_on", prev.end),
    supabase.from("categories").select("id, label_zh, icon"),
    supabase.from("assets").select("id, name, bank"),
    supabase
      .from("transactions")
      .select("id, type, amount, occurred_on, note, merchant, category_id, asset_id, source, created_at, original_amount, original_currency")
      .eq("type", type)
      .eq("is_transfer", true)
      .gte("occurred_on", start)
      .lt("occurred_on", end)
      .order("occurred_on", { ascending: false })
      .order("created_at", { ascending: false }),
  ]);

  const catById = new Map((categories ?? []).map((c) => [c.id, c]));
  const assetName = new Map((assets ?? []).map((a) => [a.id, accountName(a)]));
  const list = txs ?? [];
  const total = list.reduce((s, t) => s + Number(t.amount), 0);
  const prevTotal = (prevTxs ?? []).reduce((s, t) => s + Number(t.amount), 0);

  const toItem = (t: (typeof list)[number], transfer = false): FeedItem => {
    const c = catById.get(t.category_id);
    const label = c?.label_zh ?? "其他";
    return {
      id: t.id,
      type: t.type,
      amount: Number(t.amount),
      date: t.occurred_on,
      title: t.merchant || t.note || label,
      category: label,
      emoji: categoryEmoji(label, c?.icon),
      account: t.asset_id ? (assetName.get(t.asset_id) ?? null) : null,
      fromScreenshot: t.source === "screenshot",
      original: t.original_amount && t.original_currency ? formatForeign(Number(t.original_amount), t.original_currency) : null,
      transfer,
    };
  };
  const items: FeedItem[] = list.map((t) => toItem(t));
  const transferItems: FeedItem[] = (transferTxs ?? []).map((t) => toItem(t, true));
  const transferTotal = transferItems.reduce((sum, t) => sum + t.amount, 0);

  // 按分类
  const byCat = new Map<string, { amount: number; count: number }>();
  for (const t of list) {
    const cur = byCat.get(t.category_id) ?? { amount: 0, count: 0 };
    byCat.set(t.category_id, { amount: cur.amount + Number(t.amount), count: cur.count + 1 });
  }
  const prevByCat = new Map<string, number>();
  for (const t of prevTxs ?? []) prevByCat.set(t.category_id, (prevByCat.get(t.category_id) ?? 0) + Number(t.amount));
  const cats = [...byCat.entries()]
    .map(([id, v], i) => {
      const c = catById.get(id);
      const label = c?.label_zh ?? "其他";
      return { id, label, emoji: categoryEmoji(label, c?.icon), ...v, before: prevByCat.get(id) ?? 0, color: COLORS[i % COLORS.length] };
    })
    .sort((a, b) => b.amount - a.amount)
    .map((c, i) => ({ ...c, color: COLORS[i % COLORS.length] }));

  // 按商家 / 来源
  const byPlace = new Map<string, { amount: number; count: number }>();
  for (const t of list) {
    const name = t.merchant || t.note ? placeName(t.merchant || t.note) : `（没写名字的${catById.get(t.category_id)?.label_zh ?? "其他"}）`;
    const cur = byPlace.get(name) ?? { amount: 0, count: 0 };
    byPlace.set(name, { amount: cur.amount + Number(t.amount), count: cur.count + 1 });
  }
  const places = [...byPlace.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.amount - a.amount);
  const topPlaces = places.slice(0, 6);
  const maxPlace = Math.max(1, ...topPlaces.map((p) => p.amount));

  // 每周
  const weeks = [0, 0, 0, 0, 0];
  for (const t of list) weeks[Math.min(4, Math.floor((Number(t.occurred_on.slice(8, 10)) - 1) / 7))] += Number(t.amount);
  const maxWeek = Math.max(1, ...weeks);

  // ---------- 自动分析 ----------
  const insights: string[] = [];
  if (list.length === 0) {
    insights.push(isExpense ? "这个月还没有支出记录。" : "这个月还没有收入记录。");
  } else {
    if (prevTotal > 0) {
      const diff = total - prevTotal;
      insights.push(
        `这个月${isExpense ? "花了" : "收入"} ${rm(total)}，比上个月${diff >= 0 ? "多" : "少"} ${rm(Math.abs(diff))}（${pctChange(total, prevTotal)}）。`,
      );
    }
    const top = cats[0];
    if (top && total > 0) {
      insights.push(`${top.emoji} ${top.label}占了 ${Math.round((top.amount / total) * 100)}%（${rm(top.amount)}，${top.count} 笔），是${isExpense ? "最大的开销" : "最主要的收入"}。`);
    }
    // 哪个分类变化最大
    const moved = [...cats.map((c) => ({ ...c, diff: c.amount - c.before }))].sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))[0];
    if (moved && moved.before > 0 && Math.abs(moved.diff) >= 20) {
      insights.push(
        `${moved.emoji} ${moved.label}比上个月${moved.diff > 0 ? "多" : "少"} ${rm(Math.abs(moved.diff))}（${pctChange(moved.amount, moved.before)}），是变化最大的一类。`,
      );
    }
    const frequent = [...places].sort((a, b) => b.count - a.count)[0];
    if (frequent && frequent.count >= 3) {
      insights.push(`${isExpense ? "最常去" : "最常给你钱"}的是 ${frequent.name}：${frequent.count} 次，共 ${rm(frequent.amount)}。`);
    }
    const biggest = items.reduce((b, i) => (i.amount > b.amount ? i : b), items[0]);
    insights.push(`最大一笔：${biggest.title.slice(0, 30)} ${rm(biggest.amount)}（${Number(biggest.date.slice(5, 7))}月${Number(biggest.date.slice(8, 10))}日）。`);
    if (isExpense) {
      const small = list.filter((t) => Number(t.amount) < 20);
      const smallSum = small.reduce((s, t) => s + Number(t.amount), 0);
      if (small.length >= 5 && total > 0) {
        insights.push(`RM20 以下的小钱有 ${small.length} 笔，加起来 ${rm(smallSum)}（${Math.round((smallSum / total) * 100)}%）。小钱积少成多。`);
      }
      const top5 = [...list].sort((a, b) => Number(b.amount) - Number(a.amount)).slice(0, 5);
      const top5Sum = top5.reduce((s, t) => s + Number(t.amount), 0);
      if (list.length > 10 && total > 0) {
        insights.push(`最大的 5 笔加起来 ${rm(top5Sum)}，占了这个月支出的 ${Math.round((top5Sum / total) * 100)}%。`);
      }
    }
  }

  // 圆环图
  const R = 52;
  const C = 2 * Math.PI * R;
  const lengths = cats.map((c) => (total > 0 ? (c.amount / total) * C : 0));
  const arcs = cats.map((c, i) => {
    const before = lengths.slice(0, i).reduce((sum, l) => sum + l, 0);
    return { ...c, dash: `${lengths[i]} ${C - lengths[i]}`, offset: -before };
  });

  const accent = isExpense ? "text-rose-400" : "text-emerald-400";
  const barColor = isExpense ? "#e9a84a" : "#7fcf9a";

  return (
    <>
      <BackHeader title={`${year}年${month}月 ${isExpense ? "支出" : "收入"}`} href={`/stats?m=${ym}`} />

      <div className="mb-4 grid grid-cols-2 rounded-full border border-white/10 bg-[#1c1f28] p-1">
        {(["expense", "income"] as const).map((t) => (
          <Link
            key={t}
            href={`/stats/list?type=${t}&m=${ym}`}
            replace
            scroll={false}
            className={`rounded-full py-2 text-center text-sm font-semibold ${type === t ? "bg-[#d9748a] text-white" : "text-white/50"}`}
          >
            {t === "expense" ? "支出" : "收入"}
          </Link>
        ))}
      </div>

      <Panel className="p-5">
        <p className="text-[13px] text-white/50">{list.length} 笔</p>
        <p className={`mt-1 text-[30px] font-bold tracking-tight ${accent}`}>{rm(total)}</p>
        {prevTotal > 0 && (
          <p className="mt-1 text-xs text-white/45">
            上个月 {rm(prevTotal)} · {pctChange(total, prevTotal)}
          </p>
        )}
      </Panel>

      {list.length > 0 && (
        <>
          <SectionLabel>📊 分析</SectionLabel>
          <Panel className="p-4">
            <ul className="flex flex-col gap-2.5 text-[14px] leading-relaxed text-white/85">
              {insights.map((s, i) => (
                <li key={i} className="flex gap-2">
                  <span className="text-white/35">•</span>
                  <span>{s}</span>
                </li>
              ))}
            </ul>
          </Panel>

          <SectionLabel>{isExpense ? "钱花在哪一类" : "收入来自哪一类"}</SectionLabel>
          <Panel className="p-4">
            <div className="flex items-center gap-4">
              <svg viewBox="0 0 140 140" className="h-36 w-36 shrink-0 -rotate-90">
                <circle cx="70" cy="70" r={R} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="22" />
                {arcs.map((a) => (
                  <circle
                    key={a.id}
                    cx="70"
                    cy="70"
                    r={R}
                    fill="none"
                    stroke={a.color}
                    strokeWidth="22"
                    strokeDasharray={a.dash}
                    strokeDashoffset={a.offset}
                  />
                ))}
              </svg>
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                {cats.slice(0, 7).map((c) => (
                  <Link key={c.id} href={`/stats/${c.id}?m=${ym}`} className="flex items-center gap-2 text-[13px] active:opacity-60">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: c.color }} />
                    <span className="min-w-0 flex-1 truncate">
                      {c.emoji} {c.label}
                    </span>
                    <span className="text-white/60">{total > 0 ? Math.round((c.amount / total) * 100) : 0}%</span>
                  </Link>
                ))}
              </div>
            </div>
          </Panel>

          {prevTotal > 0 && (
            <>
              <SectionLabel>跟上个月比</SectionLabel>
              <Panel className="flex flex-col gap-3 p-4">
                {cats.slice(0, 6).map((c) => {
                  const max = Math.max(1, ...cats.slice(0, 6).flatMap((x) => [x.amount, x.before]));
                  return (
                    <div key={c.id}>
                      <div className="flex items-center justify-between text-[13px]">
                        <span>
                          {c.emoji} {c.label}
                        </span>
                        <span className="text-white/55">
                          {rm(c.before)} → <b className="text-white/90">{rm(c.amount)}</b>
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-col gap-1">
                        <div className="h-1.5 rounded-full bg-white/20" style={{ width: `${(c.before / max) * 100}%` }} />
                        <div className="h-1.5 rounded-full" style={{ width: `${(c.amount / max) * 100}%`, background: c.color }} />
                      </div>
                    </div>
                  );
                })}
                <p className="text-[11px] text-white/35">灰色是上个月，彩色是这个月。</p>
              </Panel>
            </>
          )}

          <SectionLabel>{isExpense ? "花最多的地方" : "钱从哪里来"}</SectionLabel>
          <Panel className="flex flex-col gap-3 p-4">
            {topPlaces.map((p) => (
              <div key={p.name}>
                <div className="flex items-center justify-between gap-2 text-[13px]">
                  <span className="min-w-0 truncate">{p.name}</span>
                  <span className="shrink-0 text-white/55">
                    {p.count} 次 · <b className="text-white/90">{rm(p.amount)}</b>
                  </span>
                </div>
                <div className="mt-1.5 h-2 rounded-full" style={{ width: `${Math.max(3, (p.amount / maxPlace) * 100)}%`, background: barColor }} />
              </div>
            ))}
          </Panel>

          <SectionLabel>每一周</SectionLabel>
          <Panel className="p-4">
            <div className="flex h-32 items-end gap-3">
              {weeks.map((w, i) => (
                <div key={i} className="flex flex-1 flex-col items-center gap-1">
                  <span className="text-[10px] text-white/55">{w > 0 ? Math.round(w) : ""}</span>
                  <div className="w-full rounded-t-md" style={{ height: `${Math.max(2, (w / maxWeek) * 90)}px`, background: barColor }} />
                  <span className="text-[11px] text-white/45">{i < 4 ? `${i * 7 + 1}-${i * 7 + 7}日` : "29日后"}</span>
                </div>
              ))}
            </div>
          </Panel>
        </>
      )}

      <SectionLabel>{isExpense ? "这个月的每一笔支出" : "这个月的每一笔收入"}</SectionLabel>
      <HomeFeed items={items} emptyText={isExpense ? "这个月还没有支出。" : "这个月还没有收入。"} />

      {transferItems.length > 0 && (
        <details className="mt-6 rounded-3xl border border-white/[0.07] bg-[#1c1f28] p-4">
          <summary className="cursor-pointer text-[14px] font-semibold text-white/70">
            🔁 另外 {transferItems.length} 笔转账 {rm(transferTotal)}，没算进{isExpense ? "支出" : "收入"}
          </summary>
          <p className="mb-4 mt-2 text-xs leading-relaxed text-white/45">
            {isExpense
              ? "转给朋友（没写用途）、转给自己、自己户口之间搬钱，都不算花掉。转给公司或你写了备注、改了分类的会照算。"
              : "朋友转来的、自己户口之间搬的钱不算收入。只有你自己记的工资、利息、退款这些才算。"}
            如果哪一笔其实要算，点进去按「改成：算{isExpense ? "支出" : "收入"}」。
          </p>
          <HomeFeed items={transferItems} />
        </details>
      )}
    </>
  );
}
