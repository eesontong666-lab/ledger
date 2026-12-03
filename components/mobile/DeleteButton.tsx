"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";

const redButton =
  "w-full rounded-full border border-rose-500/30 bg-rose-500/10 py-3.5 text-[15px] font-semibold text-rose-400 active:bg-rose-500/20";

function ConfirmButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="flex-1 rounded-full bg-rose-500 py-3.5 text-[15px] font-semibold text-white active:bg-rose-600 disabled:opacity-60"
    >
      {pending ? "删除中…" : "确定删除"}
    </button>
  );
}

/**
 * 页面底部的红色删除按钮。按一次会在页面上展开确认（不用手机弹窗：
 * 主屏幕 App 和内置浏览器有时会把弹窗直接当成「取消」，结果怎么按都删不掉）。
 */
export function DeleteButton({
  action,
  label,
  confirmText,
  compact = false,
}: {
  action: () => void;
  label: string;
  confirmText: string;
  /** 列表里的小按钮：确认时只换成一个「确定？」按钮，不展开说明 */
  compact?: boolean;
}) {
  const [asking, setAsking] = useState(false);

  if (compact) {
    return asking ? (
      <form action={action} className="flex flex-col items-end gap-1">
        <button type="submit" className="rounded-full bg-rose-500 px-3 py-2 text-xs font-semibold text-white">
          确定删除
        </button>
        <button type="button" onClick={() => setAsking(false)} className="px-1 text-[11px] text-white/45">
          取消
        </button>
      </form>
    ) : (
      <button
        type="button"
        onClick={() => setAsking(true)}
        aria-label={confirmText}
        className="rounded-full border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-400"
      >
        🗑 {label}
      </button>
    );
  }

  if (!asking) {
    return (
      <button type="button" onClick={() => setAsking(true)} className={`${redButton} mt-8`}>
        🗑 {label}
      </button>
    );
  }

  return (
    <form action={action} className="mt-8 rounded-3xl border border-rose-500/30 bg-rose-500/10 p-4">
      <p className="text-sm leading-relaxed text-rose-200">{confirmText}</p>
      <div className="mt-4 flex gap-2">
        <button
          type="button"
          onClick={() => setAsking(false)}
          className="flex-1 rounded-full border border-white/10 bg-[#1c1f28] py-3.5 text-[15px] font-semibold text-white/70"
        >
          取消
        </button>
        <ConfirmButton />
      </div>
    </form>
  );
}
