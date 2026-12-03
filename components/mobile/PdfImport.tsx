"use client";

import { useState } from "react";
import Link from "next/link";
import { Panel, fieldClass, primaryButton } from "@/components/mobile/ui";
import { findStatementDuplicates, importStatement, type StatementItem } from "@/lib/actions/mobile";
import { parseStatement } from "@/lib/statementParser";
import { guessCategory, guessIncome } from "@/lib/receiptParser";
import { identifyMerchant } from "@/lib/brands";
import { categoryEmoji, rm } from "@/lib/mobile";

type Row = StatementItem & { duplicate: boolean; internal: boolean; checked: boolean };

/**
 * 自己户口之间转钱（Ryt 的 “Money movement”、转去 / 转自你自己的账户）不是花掉也不是赚到，
 * 默认不记，不然统计里的收入和支出都会多算。
 */
function isInternalMove(description: string, accountNames: string[]): boolean {
  if (/money movement/i.test(description)) return true;
  const m = description.match(/^(?:from|to|daripada|ke|kepada)\s+(.+)/i);
  if (!m) return false;
  const who = m[1].toLowerCase().replace(/\s+/g, " ");
  return /^ryt pocket\b/.test(who) || accountNames.some((n) => n.length >= 3 && who.startsWith(n.toLowerCase().replace(/\s+/g, " ")));
}

/** 在手机上把 PDF 的字读出来（不上传），按页面上的位置拼回一行一行 */
async function readPdfLines(file: File, password?: string): Promise<string[]> {
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(await file.arrayBuffer()), password ? { password } : {});
  const lines: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const content = await page.getTextContent();
    const rows: { y: number; parts: { x: number; str: string }[] }[] = [];
    for (const item of content.items) {
      if (!("str" in item) || !item.str.trim()) continue;
      const [x, y] = [item.transform[4], item.transform[5]];
      let row = rows.find((r) => Math.abs(r.y - y) < 3);
      if (!row) rows.push((row = { y, parts: [] }));
      row.parts.push({ x, str: item.str });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) lines.push(r.parts.sort((a, b) => a.x - b.x).map((p) => p.str).join(" "));
  }
  return lines;
}

function categoryFor(description: string, type: "expense" | "income"): string {
  if (type === "income") return guessIncome(description).label;
  return guessCategory(description, identifyMerchant(description)?.name ?? description);
}

export function PdfImport({
  accounts,
  today,
  defaultAccount,
}: {
  accounts: { id: string; name: string }[];
  today: string;
  defaultAccount: string | null;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [needPassword, setNeedPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<"idle" | "reading" | "ready" | "saving" | "done">("idle");
  const [error, setError] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [account, setAccount] = useState(defaultAccount ?? "");
  const [added, setAdded] = useState(0);

  async function read(f: File, pw?: string) {
    setStatus("reading");
    setError("");
    try {
      const lines = await readPdfLines(f, pw);
      const parsed = parseStatement(lines, today);
      if (!parsed.length) {
        setStatus("idle");
        setError(
          lines.length
            ? "这份 PDF 里认不出交易。可能是这家银行的排版还没见过，把 PDF 发给帮你装 App 的人看看。"
            : "这份 PDF 里没有文字，可能是扫描的图片，读不了。",
        );
        return;
      }
      const items = parsed.map((p) => ({ ...p, category: categoryFor(p.description, p.type) }));
      const duplicates = await findStatementDuplicates(items);
      const names = accounts.map((a) => a.name);
      setRows(
        items.map((item, i) => {
          const internal = isInternalMove(item.description, names);
          return { ...item, duplicate: duplicates[i], internal, checked: !duplicates[i] && !internal };
        }),
      );
      setNeedPassword(false);
      setStatus("ready");
    } catch (e) {
      setStatus("idle");
      const name = (e as { name?: string })?.name;
      if (name === "PasswordException") {
        setNeedPassword(true);
        setError(pw ? "密码不对，再试一次。" : "");
      } else {
        setError("读不了这个文件，请确认是银行的 PDF 账单。");
      }
    }
  }

  async function save() {
    setStatus("saving");
    const chosen: StatementItem[] = rows
      .filter((r) => r.checked)
      .map((r) => ({ date: r.date, time: r.time, description: r.description, amount: r.amount, type: r.type, category: r.category }));
    const result = await importStatement(chosen, account || null);
    if (result.message) {
      setError(result.message);
      setStatus("ready");
      return;
    }
    setAdded(result.added);
    setStatus("done");
  }

  if (status === "done") {
    return (
      <Panel className="p-6 text-center">
        <p className="text-4xl">✅</p>
        <p className="mt-3 text-lg font-bold">记好了 {added} 笔</p>
        <p className="mt-1 text-sm text-white/50">时间、金额、对方都一样的，没有再记一次。</p>
        <Link href="/home" className={`${primaryButton} mt-6 block`}>
          回首页
        </Link>
      </Panel>
    );
  }

  const chosen = rows.filter((r) => r.checked);
  const dupCount = rows.filter((r) => r.duplicate).length;
  const moveCount = rows.filter((r) => r.internal && !r.duplicate).length;
  const net = chosen.reduce((s, r) => s + (r.type === "income" ? r.amount : -r.amount), 0);

  return (
    <div className="flex flex-col gap-4">
      {status !== "ready" && (
        <Panel className="p-5">
          <p className="text-[15px] font-semibold">选一份银行的 PDF 账单</p>
          <p className="mt-1 text-xs leading-relaxed text-white/45">
            PDF 只在你的手机上读，不会上传。读完会先列出来给你看，已经记过的会标出来、不会重复记。
          </p>
          <label className={`${primaryButton} mt-4 block cursor-pointer text-center`}>
            {status === "reading" ? "读取中…" : file ? `重新选择（${file.name}）` : "📄 选择 PDF 文件"}
            <input
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              disabled={status === "reading"}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setFile(f);
                setPassword("");
                read(f);
              }}
            />
          </label>
          {needPassword && file && (
            <form
              className="mt-4 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                read(file, password);
              }}
            >
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="这份 PDF 的密码"
                className={fieldClass}
                autoFocus
              />
              <button type="submit" className="shrink-0 rounded-full bg-[#d9748a] px-5 text-sm font-semibold">
                打开
              </button>
            </form>
          )}
          {needPassword && <p className="mt-2 text-xs text-white/40">银行账单通常有密码（常见的是身份证号码的一部分或生日），银行寄账单的邮件里会写。</p>}
          {error && <p className="mt-3 text-sm text-rose-400">{error}</p>}
        </Panel>
      )}

      {(status === "ready" || status === "saving") && (
        <>
          <Panel className="p-4">
            <p className="text-[15px] font-semibold">
              找到 {rows.length} 笔
              {dupCount > 0 && <span className="text-white/50">，{dupCount} 笔已经记过</span>}
              {moveCount > 0 && <span className="text-white/50">，{moveCount} 笔是自己户口之间转钱</span>}
            </p>
            <p className="mt-1 text-xs text-white/45">打勾的才会记进去。时间、金额、对方三样都跟旧记录一样的标「已记过」；钱在你自己的户口之间转（包括 Ryt Pocket）标「自己户口之间」，不算收入也不算支出。这两种默认不勾。转给朋友 / 朋友转来的钱记进去后会标成「转账」，余额照变，但不算收入或支出。</p>
            <select value={account} onChange={(e) => setAccount(e.target.value)} className={`${fieldClass} mt-3`}>
              <option value="">不记到账户（余额不变）</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  记到 {a.name}
                </option>
              ))}
            </select>
          </Panel>

          <Panel className="divide-y divide-white/[0.06] px-4">
            {rows.map((r, i) => (
              <label key={i} className={`flex items-center gap-3 py-3 ${r.checked ? "" : "opacity-45"}`}>
                <input
                  type="checkbox"
                  checked={r.checked}
                  onChange={() => setRows(rows.map((x, j) => (j === i ? { ...x, checked: !x.checked } : x)))}
                  className="h-5 w-5 shrink-0 accent-[#d9748a]"
                />
                <span className="text-xl">{categoryEmoji(r.category)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px]">{r.description}</span>
                  <span className="block text-[11px] text-white/40">
                    {r.date}
                    {r.time && ` ${r.time}`} · {r.category}
                    {r.duplicate && <span className="ml-1 rounded bg-white/10 px-1 text-white/60">已记过</span>}
                    {r.internal && !r.duplicate && <span className="ml-1 rounded bg-white/10 px-1 text-white/60">自己户口之间</span>}
                  </span>
                </span>
                <span className={`shrink-0 text-[14px] font-semibold ${r.type === "income" ? "text-emerald-400" : "text-rose-400"}`}>
                  {r.type === "income" ? "+" : "-"}
                  {rm(r.amount).replace("-", "")}
                </span>
              </label>
            ))}
          </Panel>

          {error && <p className="text-sm text-rose-400">{error}</p>}
          <button type="button" onClick={save} disabled={!chosen.length || status === "saving"} className={primaryButton}>
            {status === "saving" ? "记账中…" : `记下打勾的 ${chosen.length} 笔（${rm(net, { sign: true })}）`}
          </button>
          <button type="button" onClick={() => { setRows([]); setStatus("idle"); }} className="text-sm text-white/45">
            换一份 PDF
          </button>
        </>
      )}
    </div>
  );
}
