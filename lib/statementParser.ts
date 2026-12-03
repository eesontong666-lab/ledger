// 银行 PDF 账单（月结单）→ 一笔一笔的交易。
// 每家银行排版不一样，这里认的是常见的样子：一行开头是日期，后面是说明和金额，
// 最后一个金额通常是余额。读出来的结果会先给用户看过、勾选后才导入。
import type { TxType } from "@/lib/receiptParser";

export type StatementRow = {
  date: string;
  description: string;
  amount: number;
  type: TxType;
  /** 交易时间 "14:58"（账单上有写才有） */
  time: string | null;
};

/** 从一段字里找出交易时间，换成 24 小时制 "HH:MM"。datedOnly：只认紧跟在日期后面的（截图顶端的状态栏时间不算） */
export function findTime(text: string, datedOnly = false): string | null {
  const re = datedOnly
    ? /\b\d{1,2}[\s\-/]*[a-z]{3,9}\.?[\s\-/,]*\d{2,4},?\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?/i
    : /\b(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?\b/i;
  // PDF 导入的记录存成 “2026-11-20 14:58 …”
  const m = text.match(re) ?? (datedOnly ? text.match(/\b\d{4}-\d{2}-\d{2}\s+(\d{1,2}):(\d{2})()/) : null);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const ap = m[3]?.toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  mei: 5, ogo: 8, okt: 10, dis: 12,
};
const MON = "(jan|feb|mar|apr|may|mei|jun|jul|aug|ogo|sep|oct|okt|nov|dec|dis)[a-z]*\\.?";

const DATE_PATTERNS: { re: RegExp; build: (m: RegExpMatchArray) => [number | null, number, number] }[] = [
  { re: /^(\d{4})-(\d{1,2})-(\d{1,2})\b/, build: (m) => [+m[1], +m[2], +m[3]] },
  { re: /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})\b/, build: (m) => [+m[3], +m[2], +m[1]] },
  { re: new RegExp(`^(\\d{1,2})[\\s\\-/]*${MON}[\\s\\-/,]*(\\d{4}|\\d{2}(?!\\d|[.:,]\\d))?`, "i"), build: (m) => [m[3] ? +m[3] : null, MONTHS[m[2].slice(0, 3).toLowerCase()], +m[1]] },
  { re: new RegExp(`^${MON}\\s+(\\d{1,2}),?\\s*(\\d{4})?`, "i"), build: (m) => [m[3] ? +m[3] : null, MONTHS[m[1].slice(0, 3).toLowerCase()], +m[2]] },
  { re: /^(\d{1,2})[/\-.](\d{1,2})(?![/\-.\d])/, build: (m) => [null, +m[2], +m[1]] },
];

// 金额：12.50 / 1,234.56 / -RM 10.50 / RM10.50 CR / (10.50)
const AMOUNT_RE = /(\()?([+\-−–])?\s*(?:RM|MYR)?\s*([+\-−–])?\s*((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})(?!\d)\)?\s*(CR|DR)?\b/gi;

const SKIP_RE = /opening balance|closing balance|balance b\/f|balance c\/f|brought forward|carried forward|baki (awal|akhir|dibawa)|total (debit|credit)|jumlah|page \d+ of|halaman/i;
const OPENING_RE = /opening balance|balance b\/f|brought forward|baki (awal|dibawa)/i;
const INCOME_RE = /\b(cr|credit|received|receive|deposit|refund|reversal|cashback|salary|gaji|interest|dividend|transfer in|inward|from|daripada|incoming|top ?up received)\b|收到|转入|退款/i;

function parseDate(line: string, defaultYear: number, today: string): { date: string; rest: string } | null {
  const trimmed = line.trim();
  for (const { re, build } of DATE_PATTERNS) {
    const m = trimmed.match(re);
    if (!m) continue;
    const [y0, mo, d] = build(m);
    let y = y0;
    if (!mo || mo > 12 || d < 1 || d > 31) continue;
    if (y !== null && y < 100) y += 2000;
    const pad = (n: number) => String(n).padStart(2, "0");
    let year = y ?? defaultYear;
    let iso = `${year}-${pad(mo)}-${pad(d)}`;
    // 没写年份、算出来在未来 → 是去年的
    if (y === null && iso > today) {
      year -= 1;
      iso = `${year}-${pad(mo)}-${pad(d)}`;
    }
    const check = new Date(year, mo - 1, d);
    if (check.getMonth() !== mo - 1) continue;
    return { date: iso, rest: trimmed.slice(m[0].length) };
  }
  return null;
}

type Amount = { value: number; sign: 1 | -1 | 0 };

function amountsIn(text: string): { amounts: Amount[]; rest: string } {
  const amounts: Amount[] = [];
  const rest = text.replace(AMOUNT_RE, (_all, paren, s1, s2, num, crdr) => {
    const value = Number(String(num).replace(/,/g, ""));
    const signChar = s1 ?? s2;
    let sign: Amount["sign"] = 0;
    if (paren || (signChar && signChar !== "+") || /dr/i.test(crdr ?? "")) sign = -1;
    else if (signChar === "+" || /cr/i.test(crdr ?? "")) sign = 1;
    amounts.push({ value, sign });
    return " ";
  });
  return { amounts, rest };
}

function cleanDescription(text: string): string {
  return text
    // Ryt 的账单：“UNIQLO TRX Card ••3749 Ref. ID: | Transaction date: 11 Nov” 只留店名
    .replace(/\s(card\s*[•·*.]+\s*\d{4}|ref\.?\s*id\b|transaction date\b|\(dahulu dikenali)[\s\S]*$/i, "")
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\s*(am|pm)?\b/gi, " ")
    .replace(/(^|\s)20\d{2}(?=\s|$)/g, " ") // 换行掉下来的年份
    .replace(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{12,}\b/g, " ") // 参考编号
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

export function parseStatement(lines: string[], today: string): StatementRow[] {
  const allText = lines.join("\n");
  const years = [...allText.matchAll(/\b(20\d{2})\b/g)].map((m) => +m[1]).filter((y) => `${y}` <= today.slice(0, 4));
  const defaultYear = years.length ? Math.max(...years) : +today.slice(0, 4);

  type Pending = { date: string; text: string[]; amounts: Amount[]; extra: number };
  const rows: StatementRow[] = [];
  let pending: Pending | null = null;
  let prevBalance: number | null = null;

  const finish = () => {
    const p = pending;
    pending = null;
    if (!p || !p.amounts.length) return;
    const description = cleanDescription(p.text.join(" "));
    if (SKIP_RE.test(description)) {
      if (OPENING_RE.test(description)) prevBalance = p.amounts[p.amounts.length - 1].value;
      return;
    }
    const signed = p.amounts.find((a) => a.sign !== 0 && a !== p.amounts[p.amounts.length - 1]) ?? (p.amounts.length === 1 && p.amounts[0].sign !== 0 ? p.amounts[0] : undefined);
    let amount: number;
    let type: TxType;
    if (p.amounts.length >= 2) {
      const balance = p.amounts[p.amounts.length - 1].value;
      const first = signed ?? p.amounts[0];
      amount = first.value;
      if (first.sign !== 0) type = first.sign > 0 ? "income" : "expense";
      else if (prevBalance !== null && Math.abs(Math.abs(balance - prevBalance) - amount) < 0.011) type = balance > prevBalance ? "income" : "expense";
      else type = INCOME_RE.test(description) ? "income" : "expense";
      prevBalance = balance;
    } else {
      const only = p.amounts[0];
      amount = only.value;
      type = only.sign !== 0 ? (only.sign > 0 ? "income" : "expense") : INCOME_RE.test(description) ? "income" : "expense";
    }
    if (amount <= 0) return;
    // 卡的消费在账单上晚一两天才出现，真正的日期写在里面：“Transaction date: 05 Nov”
    const real = p.text.join(" ").match(/transaction date:?\s*(\d{1,2}[\s\-/]*[a-z]{3,9}\.?(?:[\s\-/,]*\d{4})?)/i);
    const realDate = real ? parseDate(real[1], +p.date.slice(0, 4), p.date)?.date : undefined;
    rows.push({
      date: realDate ?? p.date,
      description: description || "（没有说明）",
      amount: Math.round(amount * 100) / 100,
      type,
      time: findTime(p.text.join(" ")),
    });
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!line) continue;
    const dated = parseDate(line, defaultYear, today);
    if (dated) {
      finish();
      const { amounts, rest } = amountsIn(dated.rest);
      pending = { date: dated.date, text: [rest], amounts, extra: 0 };
      continue;
    }
    if (!pending) {
      // 日期前面的“期初余额”
      if (OPENING_RE.test(line)) {
        const { amounts } = amountsIn(line);
        if (amounts.length) prevBalance = amounts[amounts.length - 1].value;
      }
      continue;
    }
    const current: Pending = pending;
    const { amounts, rest } = amountsIn(line);
    if (amounts.length) {
      if (current.amounts.length) {
        finish(); // 新的一行金额却没有日期：当成页尾或总计，结束上一笔
      } else {
        current.amounts = amounts;
        current.text.push(rest);
      }
    } else if (current.extra < 3 && !SKIP_RE.test(line)) {
      current.text.push(line);
      current.extra += 1;
    }
  }
  finish();
  return rows;
}
