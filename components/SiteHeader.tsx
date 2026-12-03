import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { signOut } from "@/lib/actions/auth";
import { Button } from "@/components/ui/Button";

export async function SiteHeader() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  return (
    <header className="border-b border-black/10 dark:border-white/10">
      <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
        <Link href={user ? "/home" : "/"} className="text-sm font-semibold">
          ‹ 财务规划师
        </Link>
        {user ? (
          <form action={signOut}>
            <Button type="submit" variant="secondary" className="text-xs">
              登出
            </Button>
          </form>
        ) : (
          <Link href="/login" className="text-xs text-emerald-600 hover:underline">
            登录
          </Link>
        )}
      </div>
    </header>
  );
}
