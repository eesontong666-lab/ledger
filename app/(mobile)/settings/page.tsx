import { signOut } from "@/lib/actions/auth";
import Link from "next/link";
import { PageTitle, SectionLabel, Tile } from "@/components/mobile/ui";

export default function SettingsPage() {
  return (
    <>
      <PageTitle>设置</PageTitle>

      <SectionLabel>自动化与安全</SectionLabel>
      <div className="grid grid-cols-3 gap-3">
        <Tile href="/settings/automation" icon="📲" label="截图记账" />
        <Tile href="/settings/automation#guide" icon="⚡" label="快捷指令" />
        <Tile href="/settings/security" icon="🔒" label="密码锁" />
      </div>

      <SectionLabel>资金</SectionLabel>
      <div className="grid grid-cols-3 gap-3">
        <Tile href="/accounts" icon="🏦" label="账户" />
        <Tile href="/settings/account-types" icon="🗂️" label="账户类型" />
        <Tile href="/accounts?tab=goals" icon="🎯" label="目标" />
        <Tile href="/settings/categories" icon="🏷️" label="分类" />
        <Tile href="/settings/split" icon="🔀" label="收入分配" />
        <Tile href="/stats" icon="📊" label="统计" />
        <Tile href="/add" icon="✍️" label="记一笔" />
        <Tile href="/transactions" icon="📒" label="全部明细" />
      </div>

      <SectionLabel>财务规划师</SectionLabel>
      <Link
        href="/checkup"
        className="mb-3 flex items-center gap-4 rounded-3xl border border-[#d9748a]/30 bg-gradient-to-br from-[#2a1f2a] to-[#1c1f28] p-5 shadow-[0_5px_0_#0b0c10] transition active:translate-y-1 active:shadow-[0_1px_0_#0b0c10]"
      >
        <span className="text-[44px] leading-none">🩺</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[17px] font-bold">财务体检</span>
          <span className="mt-0.5 block text-[13px] text-white/55">一分钟看清钱够不够用 · 每月发薪后看一次</span>
        </span>
        <span className="text-xl text-white/40">›</span>
      </Link>
      <div className="grid grid-cols-3 gap-3">
        <Tile href="/credit-cards" icon="💳" label="信用卡推荐" />
        <Tile href="/dashboard" icon="🖥️" label="完整版" />
        <Tile href="/settings/update" icon="🔄" label="版本与更新" />
      </div>

      <form action={signOut} className="mt-8">
        <button
          type="submit"
          className="w-full rounded-full border border-white/10 bg-[#1c1f28] py-3.5 text-[15px] font-semibold text-white/60 active:bg-[#232733]"
        >
          锁定并退出
        </button>
      </form>
    </>
  );
}
