import Link from "next/link";
import { CreditCardFinder } from "@/components/CreditCardFinder";

export const metadata = {
  title: "信用卡推荐 | 财务规划师",
  description: "根据你的消费习惯与需求，推荐适合的马来西亚信用卡",
};

// 从财务体检的「哪张信用卡最适合你？」进来，回去也是回体检
export default function CreditCardsPage() {
  return (
    <div className="dark min-h-dvh bg-[#11131a] text-white">
      <style>{`html,body{background:#11131a;color-scheme:dark}`}</style>
      <main
        className="mx-auto flex w-full max-w-[480px] flex-col gap-4 px-4 pb-10"
        style={{ paddingTop: "max(env(safe-area-inset-top), 16px)" }}
      >
        <header className="grid grid-cols-[44px_1fr_44px] items-center pt-2">
          <Link
            href="/checkup"
            aria-label="返回"
            className="flex h-11 w-11 items-center justify-center rounded-full border border-white/10 bg-[#1c1f28] text-xl"
          >
            ‹
          </Link>
          <h1 className="text-center text-lg font-bold">哪张信用卡最适合你</h1>
        </header>
        <p className="text-center text-[13px] text-white/50">回答几个问题，帮你挑马来西亚的卡。申请前以银行条款为准。</p>
        <CreditCardFinder />
      </main>
    </div>
  );
}
