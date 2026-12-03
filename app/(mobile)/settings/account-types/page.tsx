import { createClient } from "@/lib/supabase/server";
import { createAccountGroup, deleteAccountGroup } from "@/lib/actions/mobile";
import { BackHeader, Panel, SectionLabel, fieldClass, pinkButton } from "@/components/mobile/ui";
import { SaveButton } from "@/components/mobile/SaveButton";
import { DeleteButton } from "@/components/mobile/DeleteButton";
import { BUILT_IN_TYPES } from "@/lib/accountTypes";

export default async function AccountTypesPage() {
  const supabase = await createClient();
  const [{ data: groups }, { data: assets }] = await Promise.all([
    supabase.from("account_groups").select("id, name, icon").order("sort_order").order("created_at"),
    supabase.from("assets").select("group_id"),
  ]);
  const count = (id: string) => (assets ?? []).filter((a) => a.group_id === id).length;

  return (
    <>
      <BackHeader title="账户类型" href="/settings" />
      <p className="px-1 text-xs leading-relaxed text-white/45">
        账户页会按类型分组显示。加了新类型后，在「添加账户」或账户里的「修改」就可以选它。
      </p>

      <SectionLabel>加一个新的类型</SectionLabel>
      <Panel className="p-4">
        <form action={createAccountGroup} className="flex flex-col gap-3">
          <div className="flex gap-2">
            <input name="icon" placeholder="🗂️" maxLength={4} className={`${fieldClass} !w-16 shrink-0 text-center text-xl`} />
            <input name="name" required maxLength={16} placeholder="名称，例如 旅行基金、电子钱包" className={`${fieldClass} min-w-0 flex-1`} />
          </div>
          <SaveButton className={pinkButton}>加进去</SaveButton>
        </form>
      </Panel>

      <SectionLabel>我的类型</SectionLabel>
      <Panel className="divide-y divide-white/[0.06] px-4">
        {BUILT_IN_TYPES.map((t) => (
          <div key={t.value} className="flex items-center gap-3 py-3">
            <span className="flex-1 font-medium">{t.label}</span>
            <span className="text-[11px] text-white/30">内置</span>
          </div>
        ))}
        {(groups ?? []).map((g) => (
          <div key={g.id} className="flex items-center gap-3 py-3">
            <span className="text-2xl">{g.icon}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{g.name}</p>
              <p className="text-[11px] text-white/40">{count(g.id)} 个账户</p>
            </div>
            <DeleteButton
              compact
              action={deleteAccountGroup.bind(null, g.id)}
              label="删除"
              confirmText={`删除「${g.name}」？里面的账户不会删，会回到「银行账户」。`}
            />
          </div>
        ))}
      </Panel>
    </>
  );
}
