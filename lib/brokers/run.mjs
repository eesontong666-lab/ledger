// 每天把 BingX、IBKR、Tiger 的总额和出入金写进账本。
// 缺哪一家的钥匙就跳过那一家，不改它的余额。

import { rateToMYR } from "../fxRates.mjs";
import { bingxConfigured, fetchBingxSnapshot } from "./bingx.mjs";
import { fetchIbkrStatement, ibkrConfigured } from "./ibkr.mjs";
import { applyLedger, buildPlan, klToday } from "./ledger.mjs";
import { fetchTigerSnapshot, tigerConfigured } from "./tiger.mjs";

const EXAMPLE_RATE = 4.5;

function historyDays(env) {
  const days = Number(env.BROKER_HISTORY_DAYS ?? 365);
  if (!Number.isInteger(days) || days < 1 || days > 3650) return 365;
  return days;
}

export function publicError(error, env) {
  let message = error?.message || String(error);
  for (const value of Object.values(env ?? {})) {
    if (typeof value === "string" && value.length >= 6) message = message.split(value).join("[redacted]");
  }
  return message.replace(/\s+/g, " ").slice(0, 300);
}

export function exampleSnapshots() {
  return [
    {
      broker: "bingx",
      total: 1500,
      currency: "USDT",
      movements: [
        { direction: "in", externalId: "bingx:dep:abc", occurredOn: "2026-10-02", amount: 100, currency: "USDT", label: "Deposit" },
        { direction: "out", externalId: "bingx:wd:9", occurredOn: "2026-12-01", amount: 20, currency: "USDT", label: "Withdrawal" },
      ],
    },
    {
      broker: "ibkr",
      total: 10000,
      currency: "USD",
      movements: [
        { direction: "in", externalId: "ibkr:55", occurredOn: "2026-10-02", amount: 500, currency: "USD", label: "Deposit" },
      ],
    },
    {
      broker: "tiger",
      total: 2000,
      currency: "USD",
      movements: [
        { direction: "out", externalId: "tiger:fund:42", occurredOn: "2026-12-01", amount: 80, currency: "USD", label: "Withdrawal" },
      ],
    },
  ];
}

function exampleRate(currency) {
  return String(currency).toUpperCase() === "MYR" ? 1 : EXAMPLE_RATE;
}

async function planBroker(snapshot, rate, today) {
  const plan = await buildPlan(snapshot, rate, today);
  return {
    status: plan.unconverted.length ? "error" : "ok",
    reason: plan.unconverted.length ? `有 ${plan.unconverted.length} 笔换不了马币，这次没记` : "",
    plan,
  };
}

export async function runSync({ mode = "write", env = {}, fetch: fetchImpl = fetch, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = () => new Date(), rate, openDatabase } = {}) {
  const today = klToday(now());
  const convert = rate ?? ((currency, onDate, day) => rateToMYR(currency, onDate, day ?? today));

  if (mode === "write" && !openDatabase) {
    const key = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY;
    const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
    if (!key || !url) {
      return {
        mode,
        wrote: false,
        failed: false,
        brokers: [
          {
            broker: "sync",
            status: "skipped",
            reason: "没有 SUPABASE_URL 或 SUPABASE_SERVICE_ROLE_KEY，没有读取券商，也没有改余额",
          },
        ],
      };
    }
  }

  if (mode === "example") {
    const brokers = [];
    for (const snapshot of exampleSnapshots()) {
      const planned = await planBroker(snapshot, async (currency) => exampleRate(currency), today);
      brokers.push(rowFromPlan(planned, false));
    }
    return { mode, wrote: false, failed: false, brokers };
  }

  const jobs = [
    {
      broker: "bingx",
      configured: bingxConfigured(env),
      missing: "没有 BINGX_API_KEY 或 BINGX_API_SECRET",
      load: () => fetchBingxSnapshot({ env, fetchImpl, now: () => now().getTime(), klDate: (ms) => klToday(new Date(ms)), historyDays: historyDays(env) }),
    },
    {
      broker: "ibkr",
      configured: ibkrConfigured(env),
      missing: "没有 IBKR_FLEX_TOKEN 或 IBKR_FLEX_QUERY_ID",
      load: () => fetchIbkrStatement({ env, fetchImpl, sleep }),
    },
    {
      broker: "tiger",
      configured: tigerConfigured(env),
      missing: "没有 TIGER_ID、TIGER_PRIVATE_KEY 或 TIGER_ACCOUNT",
      load: () => fetchTigerSnapshot({ env, fetchImpl, now, klDate: (ms) => klToday(new Date(ms)) }),
    },
  ];

  const loaded = [];
  for (const job of jobs) {
    if (!job.configured) {
      loaded.push({ broker: job.broker, status: "skipped", reason: job.missing });
      continue;
    }
    try {
      const snapshot = await job.load();
      if (snapshot?.skipped) {
        loaded.push({ broker: job.broker, status: "error", reason: snapshot.reason });
        continue;
      }
      const planned = await planBroker(snapshot, convert, today);
      if (snapshot.movementError) {
        planned.status = "error";
        planned.reason = snapshot.movementError;
        planned.plan = { ...planned.plan, movements: [] };
      }
      loaded.push({ ...planned, broker: job.broker });
    } catch (error) {
      loaded.push({ broker: job.broker, status: "error", reason: publicError(error, env) });
    }
  }

  const writable = loaded.filter((row) => row.plan);
  let wrote = false;
  if (mode === "write" && writable.length) {
    let opened = null;
    let openError = "";
    try {
      opened = openDatabase ? await openDatabase(env) : await defaultDatabase(env);
    } catch (error) {
      openError = publicError(error, env);
    }
    if (openError || !opened) {
      for (const row of writable) {
        row.status = openError ? "error" : "skipped";
        row.reason = openError || "没有 SUPABASE_SERVICE_ROLE_KEY，余额和流水都没有改";
        row.plan = null;
      }
    } else {
      for (const row of writable) {
        try {
          if (!opened.categoryId && row.plan.movements.length) {
            row.plan = { ...row.plan, movements: [] };
            row.status = "error";
            row.reason = "没有「内部转账」分类，只准备更新余额";
          }
          const applied = await applyLedger(opened.db, opened.userId, [row.plan]);
          wrote = true;
          row.inserted = applied[0].inserted;
          if (row.status !== "error") row.status = "ok";
        } catch (error) {
          row.status = "error";
          row.reason = publicError(error, env);
          row.plan = null;
        }
      }
    }
  }

  return {
    mode,
    wrote,
    failed: loaded.some((row) => row.status === "error"),
    brokers: loaded.map((row) => rowFromPlan(row, mode === "write")),
  };
}

function rowFromPlan(row, writing) {
  if (!row.plan) return { broker: row.broker, status: row.status, reason: row.reason };
  return {
    broker: row.plan.broker,
    status: row.status,
    reason: row.reason,
    assetName: row.plan.assetName,
    balanceMyr: row.plan.balanceMyr,
    balanceNative: row.plan.balanceNative,
    balanceCurrency: row.plan.balanceCurrency,
    inserted: writing ? (row.inserted ?? 0) : row.plan.movements.length,
    movements: row.plan.movements,
  };
}

async function defaultDatabase(env) {
  const { createSupabase, resolveOwner, loadTransferCategory, createLedgerDb } = await import("./supabaseLedger.mjs");
  const supabase = createSupabase(env);
  if (!supabase) return null;
  const user = await resolveOwner(supabase, env);
  const categoryId = await loadTransferCategory(supabase);
  return { userId: user.id, categoryId, db: createLedgerDb(supabase, categoryId) };
}

export function formatReport(report) {
  const lines = [];
  if (report.mode === "example") lines.push("[dry-run] 使用示例数据，没有连网，没有写数据库");
  else if (!report.wrote) lines.push("[sync] 没有写数据库");
  else lines.push("[sync] 已写入");
  for (const row of report.brokers) {
    if (row.status === "skipped") {
      lines.push(`[${row.broker}] 跳过：${row.reason}`);
      continue;
    }
    if (row.status === "error" && row.balanceMyr === undefined) {
      lines.push(`[${row.broker}] 失败：${row.reason}`);
      continue;
    }
    const headline = `[${row.broker}] ${row.assetName} 余额 ${Number(row.balanceMyr).toFixed(2)} MYR（平台 ${row.balanceNative} ${row.balanceCurrency}），出入金 ${row.inserted} 笔`;
    lines.push(row.status === "error" ? `${headline}；${row.reason}` : headline);
    if (report.mode !== "write") {
      for (const movement of row.movements ?? []) {
        lines.push(`  ${movement.externalId} ${movement.occurredOn} ${movement.direction} ${movement.amountMyr.toFixed(2)} MYR 转账`);
      }
    }
  }
  return lines.join("\n");
}
