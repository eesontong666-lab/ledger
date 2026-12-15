import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { createMobileTransaction } from "@/lib/actions/mobile";
import { BackHeader } from "@/components/mobile/ui";
import { AddForm } from "@/components/mobile/AddForm";
import { categoryEmoji, todayISO, accountName } from "@/lib/mobile";

export default async function AddPage() {
  const supabase = await createClient();
  const [{ data: categories }, { data: assets }] = await Promise.all([
    supabase.from("categories").select("id, type, label_zh, sort_order, icon").order("sort_order"),
    supabase.from("assets").select("id, name, bank, income_split_percent").order("created_at"),
  ]);

  return (
    <>
      <BackHeader title="记一笔" href="/home" />
      <AddForm
        action={createMobileTransaction}
        today={todayISO()}
        categories={(categories ?? []).map((c) => ({
          id: c.id,
          type: c.type,
          label: c.label_zh,
          emoji: categoryEmoji(c.label_zh, c.icon),
        }))}
        accounts={(assets ?? []).map((a) => ({ id: a.id, name: accountName(a), percent: Number(a.income_split_percent) }))}
      />

      <Link
        href="/add/pdf"
        className="mt-6 flex items-center gap-4 rounded-3xl border border-white/[0.07] bg-[#1c1f28] p-4 shadow-[0_5px_0_#0b0c10] active:translate-y-1"
      >
        <span className="text-3xl">📄</span>
        <span className="flex-1">
          <span className="block text-[15px] font-semibold">导入银行 PDF 账单</span>
          <span className="block text-xs text-white/45">一次记下整份账单，已经记过的不会重复</span>
        </span>
        <span className="text-white/30">›</span>
      </Link>
    </>
  );
}
