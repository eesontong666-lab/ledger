"use client";

import { useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";
import { pinkButton } from "@/components/mobile/ui";

/** 表单的保存按钮：按下去马上变成「保存中…」，不会让人以为没反应 */
export function SaveButton({ children = "保存", className = pinkButton }: { children?: ReactNode; className?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className={`${className} disabled:opacity-60`}>
      {pending ? "保存中…" : children}
    </button>
  );
}

/** 存好就回到上一页（上一页会显示改过的结果）；没有上一页就回首页 */
export function SaveAndBackForm({
  action,
  className,
  children,
}: {
  action: (formData: FormData) => Promise<void>;
  className?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const [error, setError] = useState("");
  return (
    <form
      className={className}
      action={async (formData) => {
        setError("");
        try {
          await action(formData);
        } catch (e) {
          setError(e instanceof Error ? e.message : "保存不了，再试一次");
          return;
        }
        if (window.history.length > 1) router.back();
        else router.push("/home");
      }}
    >
      {children}
      {error && <p className="text-sm text-rose-400">{error}</p>}
    </form>
  );
}
