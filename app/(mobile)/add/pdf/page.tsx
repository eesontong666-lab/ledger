import { createClient } from "@/lib/supabase/server";
import { BackHeader } from "@/components/mobile/ui";
import { PdfImport } from "@/components/mobile/PdfImport";
import { todayISO } from "@/lib/mobile";

export default async function PdfImportPage() {
  const supabase = await createClient();
  const { data: assets } = await supabase.from("assets").select("id, name").order("created_at");

  return (
    <>
      <BackHeader title="导入 PDF 账单" href="/add" />
      <PdfImport accounts={(assets ?? []).map((a) => ({ id: a.id, name: a.name }))} today={todayISO()} />
    </>
  );
}
