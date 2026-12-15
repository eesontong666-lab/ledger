import { createClient } from "@/lib/supabase/server";
import { BackHeader } from "@/components/mobile/ui";
import { PdfImport } from "@/components/mobile/PdfImport";
import { todayISO, accountName } from "@/lib/mobile";

export default async function PdfImportPage() {
  const supabase = await createClient();
  const [{ data: assets }, { data: token }] = await Promise.all([
    supabase.from("assets").select("id, name, bank").order("created_at"),
    supabase.from("capture_tokens").select("default_asset_id").maybeSingle(),
  ]);

  return (
    <>
      <BackHeader title="导入 PDF 账单" href="/add" />
      <PdfImport
        accounts={(assets ?? []).map((a) => ({ id: a.id, name: accountName(a) }))}
        today={todayISO()}
        defaultAccount={token?.default_asset_id ?? null}
      />
    </>
  );
}
