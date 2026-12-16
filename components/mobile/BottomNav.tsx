"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/home", icon: "🏠", label: "首页" },
  { href: "/accounts", icon: "👛", label: "账户" },
  { href: "/stats", icon: "📊", label: "统计" },
  { href: "/settings", icon: "⚙️", label: "设置" },
];

export function BottomNav() {
  const pathname = usePathname();

  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-40 mx-auto max-w-[480px] px-5"
      style={{ paddingBottom: "max(env(safe-area-inset-bottom), 12px)" }}
    >
      {/* 不用 backdrop-blur。iOS Safari 上，固定底栏的模糊会让长列表滚动一卡一卡，滑过的行还会画不出来。 */}
      <div className="flex items-center justify-around rounded-full border border-white/10 bg-[#1a1d26] px-2 py-2.5 shadow-[0_8px_20px_rgba(0,0,0,0.45)]">
        {TABS.map((tab) => {
          const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-label={tab.label}
              aria-current={active ? "page" : undefined}
              className="flex h-11 w-14 items-center justify-center rounded-full transition active:scale-90"
            >
              <span
                className={`text-[26px] leading-none ${active ? "scale-110" : "opacity-45"}`}
              >
                {tab.icon}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
