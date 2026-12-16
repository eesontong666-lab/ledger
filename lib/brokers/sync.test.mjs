import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, createVerify } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bingxSignedQuery, assertBingxRead, fetchBingxSnapshot, parseBingxBalance, parseBingxDeposits, parseBingxWithdrawals } from "./bingx.mjs";
import { fetchIbkrStatement, parseFlexStatement } from "./ibkr.mjs";
import {
  FROZEN_TRANSACTIONS,
  applyLedger,
  assertSyncOwner,
  buildPlan,
  isFrozenTransaction,
  round2,
} from "./ledger.mjs";
import { exampleSnapshots, formatReport, runSync } from "./run.mjs";
import { syncMode } from "../../scripts/sync-brokers.mjs";
import { assertTigerReadMethod, fetchTigerSnapshot, parseTigerBalance, parseTigerFunding, signTiger, tigerCall, tigerSignContent } from "./tiger.mjs";

const TODAY = "2026-12-16";
const OWNER = "152989fe-900d-4061-beb4-58cdcee98a32";
const klDate = (ms) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));

function rateOf(currency) {
  return String(currency).toUpperCase() === "MYR" ? 1 : 4.5;
}

function memoryDb() {
  const assets = [
    { id: "bingx-id", userId: OWNER, name: "BINGX 储备金", balance: 8300 },
    { id: "ibkr-id", userId: OWNER, name: "IBKR", balance: 240000 },
    { id: "winz-id", userId: OWNER, name: "IBKR WINZ", balance: 100000 },
    { id: "tiger-id", userId: OWNER, name: "Tiger Broker", balance: 72000 },
    { id: "other-ibkr", userId: "e3eb625e-5ab9-42c5-891a-6ba33ac360f2", name: "IBKR", balance: 194360 },
  ];
  const transactions = FROZEN_TRANSACTIONS.map((row, index) => ({
    id: `frozen-${index}`,
    userId: OWNER,
    occurredOn: row.occurredOn,
    amount: row.amount,
    merchant: row.merchantIncludes ? "To MOK WEI JIE Transfer" : "reference",
    externalId: null,
  }));
  const frozenCopy = structuredClone(transactions);
  return {
    assets,
    transactions,
    frozenCopy,
    balanceChanges: [],
    async findAsset(userId, name) {
      const asset = assets.find((item) => item.userId === userId && item.name === name);
      return asset ? { id: asset.id, name: asset.name } : null;
    },
    async existingExternalIds(userId, ids) {
      return new Set(transactions.filter((row) => row.userId === userId && ids.includes(row.externalId)).map((row) => row.externalId));
    },
    async insertMovements(userId, assetId, movements) {
      for (const movement of movements) {
        transactions.push({ ...movement, userId, assetId });
      }
    },
    async setBalance(userId, assetId, name, balance) {
      const asset = assets.find((item) => item.userId === userId && item.id === assetId && item.name === name);
      if (!asset || asset.name === "IBKR WINZ") return 0;
      this.balanceChanges.push({ name, from: asset.balance, to: balance, addedMovements: false });
      asset.balance = balance;
      return 1;
    },
  };
}

const FLEX = `
<FlexQueryResponse>
<FlexStatements count="1">
<FlexStatement accountId="U111" fromDate="20260101" toDate="20261216">
<AccountInformation accountId="U111" currency="USD" />
<EquitySummaryByReportDateInBase accountId="U111" currency="BASE_SUMMARY" reportDate="20261215" total="10000" />
<EquitySummaryByReportDateInBase accountId="U111" currency="BASE_SUMMARY" reportDate="20261216" total="11000" />
<CashTransaction accountId="U111" currency="USD" amount="500" type="Deposits/Withdrawals" transactionID="55" reportDate="20261002" />
<CashTransaction accountId="U111" currency="USD" amount="-40" type="Deposits/Withdrawals" transactionID="56" reportDate="20261201" />
<CashTransaction accountId="U111" currency="USD" amount="3" type="Dividends" transactionID="57" reportDate="20261201" />
</FlexStatement>
</FlexStatements>
</FlexQueryResponse>`;

test("dry-run uses the example and does not touch the network or a database", async () => {
  let fetched = false;
  let opened = false;
  const report = await runSync({
    mode: syncMode(["node", "sync", "--dry-run"]),
    fetch: () => {
      fetched = true;
      throw new Error("network");
    },
    openDatabase: () => {
      opened = true;
      throw new Error("database");
    },
  });
  assert.equal(report.wrote, false);
  assert.equal(report.failed, false);
  assert.equal(fetched, false);
  assert.equal(opened, false);
  assert.deepEqual(report.brokers.map((row) => [row.broker, row.assetName, row.balanceMyr]), [
    ["bingx", "BINGX 储备金", 6750],
    ["ibkr", "IBKR", 45000],
    ["tiger", "Tiger Broker", 9000],
  ]);
  assert.match(formatReport(report), /没有连网，没有写数据库/);
  assert.equal(report.brokers[0].movements.every((row) => row.isTransfer && row.transferLocked), true);
});

test("a synced balance is the platform total, not the old balance plus transfers", async () => {
  const db = memoryDb();
  const plans = [];
  for (const snapshot of exampleSnapshots()) plans.push(await buildPlan(snapshot, async (currency) => rateOf(currency), TODAY));
  await applyLedger(db, OWNER, plans);
  assert.equal(db.assets.find((asset) => asset.name === "BINGX 储备金").balance, 6750);
  assert.notEqual(6750, round2(8300 + 100 * 4.5 - 20 * 4.5));
  assert.equal(db.assets.find((asset) => asset.name === "IBKR").balance, 45000);
  assert.equal(db.assets.find((asset) => asset.name === "Tiger Broker").balance, 9000);
  assert.equal(db.assets.find((asset) => asset.name === "IBKR WINZ").balance, 100000);
  assert.equal(db.assets.find((asset) => asset.id === "other-ibkr").balance, 194360);
  assert.deepEqual(db.transactions.slice(0, 2), db.frozenCopy);
  assert.equal(isFrozenTransaction(db.frozenCopy[0]), true);
  assert.equal(isFrozenTransaction(db.frozenCopy[1]), true);
  assert.equal(db.transactions.filter((row) => row.externalId).every((row) => row.isTransfer), true);

  const again = await applyLedger(db, OWNER, plans);
  assert.deepEqual(again.map((row) => row.inserted), [0, 0, 0]);
  assert.equal(db.transactions.length, 2 + plans.reduce((sum, plan) => sum + plan.movements.length, 0));
});

test("the test user and IBKR WINZ are refused", async () => {
  assert.throws(() => assertSyncOwner({ id: "e3eb625e-5ab9-42c5-891a-6ba33ac360f2", email: "caiwuguihuashi.test1@mailinator.com" }));
  assert.throws(() => assertSyncOwner({ id: "ffffffff-900d-4061-beb4-58cdcee98a32", email: "eesontong666@gmail.com" }));
  const db = memoryDb();
  const plan = await buildPlan(exampleSnapshots()[1], async (currency) => rateOf(currency), TODAY);
  await assert.rejects(applyLedger(db, "e3eb625e-5ab9-42c5-891a-6ba33ac360f2", [{ ...plan, assetName: "IBKR" }]));
  assert.equal(db.assets.find((asset) => asset.id === "other-ibkr").balance, 194360);
  assert.equal(db.assets.find((asset) => asset.name === "IBKR WINZ").balance, 100000);
  await assert.rejects(applyLedger(db, OWNER, [{ ...plan, assetName: "IBKR WINZ", broker: "ibkr" }]));
});

test("missing broker credentials skip that broker and do not wipe balances", async () => {
  let fetched = false;
  const db = memoryDb();
  const report = await runSync({
    mode: "preview",
    env: { BINGX_API_KEY: "key", BINGX_API_SECRET: "secret" },
    rate: async (currency) => rateOf(currency),
    fetch: async (url) => {
      fetched = true;
      assert.equal(new URL(url).origin, "https://open-api.bingx.com");
      assert.equal([...new URL(url).pathname].join("").includes("order"), false);
      const path = new URL(url).pathname;
      if (path.endsWith("allAccountBalance")) return new Response(JSON.stringify({ code: 0, data: [{ accountType: "sopt", usdtBalance: "10" }] }));
      return new Response("[]");
    },
    openDatabase: async () => {
      throw new Error("preview must not open the database");
    },
  });
  assert.equal(fetched, true);
  assert.equal(report.wrote, false);
  assert.equal(report.brokers.find((row) => row.broker === "bingx").balanceMyr, 45);
  assert.equal(report.brokers.find((row) => row.broker === "ibkr").status, "skipped");
  assert.equal(report.brokers.find((row) => row.broker === "tiger").status, "skipped");
  assert.equal(db.assets.every((asset) => [8300, 240000, 100000, 72000, 194360].includes(asset.balance)), true);
});

test("a database error is reported without the service key and does not change balances", async () => {
  const secret = "service-role-super-secret";
  const db = memoryDb();
  const report = await runSync({
    mode: "write",
    env: {
      BINGX_API_KEY: "key",
      BINGX_API_SECRET: "secret",
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: secret,
    },
    rate: async (currency) => rateOf(currency),
    fetch: async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith("allAccountBalance")) {
        return new Response(JSON.stringify({ code: 0, data: [{ accountType: "sopt", usdtBalance: "10" }] }));
      }
      return new Response("[]");
    },
    openDatabase: async () => {
      throw new Error(`connect failed ${secret}`);
    },
  });
  assert.equal(report.wrote, false);
  assert.equal(report.failed, true);
  assert.equal(String(report.brokers.find((row) => row.broker === "bingx").reason).includes(secret), false);
  assert.match(report.brokers.find((row) => row.broker === "bingx").reason, /redacted/);
  assert.equal(db.assets.find((asset) => asset.name === "BINGX 储备金").balance, 8300);
});

test("write mode without a database key does not call brokers", async () => {
  let fetched = false;
  const report = await runSync({
    mode: "write",
    env: { IBKR_FLEX_TOKEN: "token", IBKR_FLEX_QUERY_ID: "1" },
    fetch: () => {
      fetched = true;
      throw new Error("network");
    },
  });
  assert.equal(fetched, false);
  assert.equal(report.wrote, false);
  assert.equal(report.failed, false);
  assert.match(report.brokers[0].reason, /SUPABASE_SERVICE_ROLE_KEY/);
});

test("BingX keeps confirmed cash movements and sums USDT balances", () => {
  assert.equal(bingxSignedQuery({ timestamp: 1, recvWindow: 5000 }, "secret"), `recvWindow=5000&timestamp=1&signature=${createHmac("sha256", "secret").update("recvWindow=5000&timestamp=1").digest("hex")}`);
  assert.throws(() => assertBingxRead("POST", "/openApi/wallets/v1/capital/withdraw/apply"));
  assert.throws(() => assertBingxRead("POST", "/openApi/api/asset/v1/transfer"));
  assert.throws(() => assertBingxRead("GET", "/openApi/swap/v2/trade/order"));
  const balance = parseBingxBalance({ code: 0, data: [{ accountType: "sopt", usdtBalance: "1000" }, { accountType: "USDTMPerp", usdtBalance: "500" }] });
  assert.deepEqual(balance, { total: 1500, currency: "USDT" });
  assert.equal(parseBingxBalance({ code: 0, data: [] }), null);
  const deposits = parseBingxDeposits(
    [{ amount: "100", coin: "USDT", txId: "abc", status: 6, insertTime: Date.parse("2026-10-02T00:00:00Z") }, { amount: "5", coin: "USDT", txId: "pending", status: 0, insertTime: Date.parse("2026-10-02T00:00:00Z") }],
    klDate,
  );
  assert.deepEqual(deposits.map((row) => row.externalId), ["bingx:dep:abc"]);
  const withdrawals = parseBingxWithdrawals([{ id: "9", amount: "20", coin: "USDT", status: 6, applyTime: "2026-12-01 10:00:00" }], klDate);
  assert.equal(withdrawals[0].externalId, "bingx:wd:9");
  assert.equal(withdrawals[0].direction, "out");
});

test("BingX fetch stays on the read endpoints", async () => {
  const paths = [];
  await fetchBingxSnapshot({
    env: { BINGX_API_KEY: "key", BINGX_API_SECRET: "secret" },
    now: () => Date.parse("2026-12-16T00:00:00Z"),
    klDate,
    historyDays: 30,
    fetchImpl: async (url, init) => {
      assert.equal(init.method, "GET");
      const path = new URL(url).pathname;
      paths.push(path);
      assertBingxRead("GET", path);
      if (path.endsWith("allAccountBalance")) return new Response(JSON.stringify({ code: 0, data: [{ accountType: "sopt", usdtBalance: "8" }] }));
      return new Response(JSON.stringify({ code: 0, data: { data: [], total: 0 } }));
    },
  });
  assert.deepEqual(paths, [
    "/openApi/account/v1/allAccountBalance",
    "/openApi/api/v3/capital/deposit/hisrec",
    "/openApi/api/v3/capital/withdraw/history",
    "/openApi/wallets/v1/capital/innerTransfer/records",
    "/openApi/wallets/v1/capital/innerTransfer/records",
  ]);
});

test("IBKR uses the latest base total and only deposits or withdrawals", async () => {
  const parsed = parseFlexStatement(FLEX);
  assert.equal(parsed.total, 11000);
  assert.equal(parsed.currency, "USD");
  assert.deepEqual(parsed.movements.map((row) => [row.externalId, row.direction, row.amount]), [
    ["ibkr:55", "in", 500],
    ["ibkr:56", "out", 40],
  ]);
  const two = `${FLEX.replace('count="1"', 'count="2"')}<FlexStatement accountId="U222"></FlexStatement>`;
  assert.equal(parseFlexStatement(two).skipped, true);
  assert.equal(parseFlexStatement(two, "U111").accountId, "U111");
});

test("a Flex file with two accounts does not write either balance", async () => {
  const db = memoryDb();
  const two = `${FLEX}<FlexStatement accountId="U222"><EquitySummaryByReportDateInBase accountId="U222" currency="USD" reportDate="20261216" total="999" /></FlexStatement>`;
  const queue = [
    "<FlexStatementResponse><Status>Success</Status><ReferenceCode>7</ReferenceCode></FlexStatementResponse>",
    two,
  ];
  const report = await runSync({
    mode: "write",
    env: { IBKR_FLEX_TOKEN: "token-value", IBKR_FLEX_QUERY_ID: "77", SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-test" },
    rate: async (currency) => rateOf(currency),
    sleep: async () => {},
    openDatabase: async () => ({ userId: OWNER, categoryId: "cat", db }),
    fetch: async () => ({ text: async () => queue.shift() }),
  });
  assert.equal(report.wrote, false);
  assert.equal(db.assets.find((asset) => asset.name === "IBKR").balance, 240000);
  assert.equal(db.assets.find((asset) => asset.name === "IBKR WINZ").balance, 100000);
  assert.match(report.brokers.find((row) => row.broker === "ibkr").reason, /多个账户/);
  assert.equal(parseFlexStatement(two).skipped, true);
});

test("IBKR statement retry then parse", async () => {
  const queue = [
    "<FlexStatementResponse><Status>Success</Status><ReferenceCode>42</ReferenceCode></FlexStatementResponse>",
    "<FlexStatementResponse><Status>Fail</Status><ErrorCode>1019</ErrorCode><ErrorMessage>Statement generation in progress</ErrorMessage></FlexStatementResponse>",
    FLEX,
  ];
  const token = "SUPERSECRETTOKEN";
  let sleeps = 0;
  const parsed = await fetchIbkrStatement({
    env: { IBKR_FLEX_TOKEN: token, IBKR_FLEX_QUERY_ID: "77" },
    sleep: async () => {
      sleeps += 1;
    },
    fetchImpl: async (url) => {
      assert.equal(String(url).includes(token), true);
      const xml = queue.shift();
      return { text: async () => xml };
    },
  });
  assert.equal(sleeps, 2);
  assert.equal(parsed.total, 11000);
  assert.equal(String(parsed).includes(token), false);
});

test("Tiger refuses order methods before any request and reads net liquidation once", async () => {
  let called = false;
  await assert.rejects(() => tigerCall({ method: "place_order", biz: {}, env: {}, fetchImpl: () => { called = true; }, now: () => new Date() }));
  assert.throws(() => assertTigerReadMethod("cancel_order"));
  assert.throws(() => assertTigerReadMethod("modify_order"));
  assert.throws(() => assertTigerReadMethod("transfer_segment_fund"));
  assert.equal(called, false);

  const balance = parseTigerBalance({
    code: 0,
    data: { items: [{ account: "U1", currency: "USD", netLiquidation: 100, segments: [{ currency: "USD", netLiquidation: 100 }] }] },
  }, "U1");
  assert.deepEqual(balance, { total: 100, currency: "USD" });
  const summed = parseTigerBalance({
    code: 0,
    data: { account: "501", segments: { S: { currency: "USD", netLiquidation: 70 }, C: { currency: "USD", netLiquidation: 30 } } },
  }, "501");
  assert.deepEqual(summed, { total: 100, currency: "USD" });

  const funding = parseTigerFunding({
    code: 0,
    data: {
      items: [
        { id: 42, type: 1, amount: 300, currency: "USD", businessDate: "2026/10/02", completedStatus: true },
        { id: 43, type: 3, amount: -50, currency: "USD", businessDate: "2026-12-01", completedStatus: true },
        { id: 44, type: 20, amount: 1, currency: "USD", businessDate: "2026-12-01", completedStatus: true },
        { id: 45, type: 1, amount: 9, currency: "USD", businessDate: "2026-12-01", completedStatus: false },
      ],
    },
  }, klDate);
  assert.deepEqual(funding.map((row) => [row.externalId, row.direction, row.amount]), [
    ["tiger:fund:42", "in", 300],
    ["tiger:fund:43", "out", 50],
  ]);
});

test("Tiger snapshot calls only asset and funding reads", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const methods = [];
  const snapshot = await fetchTigerSnapshot({
    env: { TIGER_ID: "tiger-id", TIGER_PRIVATE_KEY: pem, TIGER_ACCOUNT: "U123", TIGER_LICENSE: "TBSG" },
    now: () => new Date("2026-12-16T02:00:00Z"),
    klDate,
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://openapi.tigerfintech.com/hkg/gateway");
      const body = JSON.parse(init.body);
      methods.push(body.method);
      assertTigerReadMethod(body.method);
      const content = tigerSignContent(body);
      assert.equal(createVerify("RSA-SHA1").update(content).verify(privateKey, body.sign, "base64"), true);
      assert.equal(signTiger(pem, content), body.sign);
      if (body.method === "transfer_fund") return new Response(JSON.stringify({ code: 0, data: { items: [] } }));
      return new Response(JSON.stringify({ code: 0, data: { items: [{ account: "U123", currency: "USD", netLiquidation: 80 }] } }));
    },
  });
  assert.deepEqual(methods, ["assets", "transfer_fund"]);
  assert.equal(snapshot.total, 80);
});

test("a paper Tiger account is not queried", async () => {
  let called = false;
  await assert.rejects(() => fetchTigerSnapshot({
    env: { TIGER_ID: "id", TIGER_PRIVATE_KEY: "key", TIGER_ACCOUNT: "20191106192858300" },
    fetchImpl: () => { called = true; },
    now: () => new Date(),
    klDate,
  }));
  assert.equal(called, false);
});

test("the database writer never updates or deletes transactions", () => {
  const source = readFileSync(new URL("./supabaseLedger.mjs", import.meta.url), "utf8");
  assert.match(source, /from\("transactions"\)\.insert/);
  assert.doesNotMatch(source, /from\("transactions"\)[\s\S]{0,120}\.update/);
  assert.doesNotMatch(source, /from\("transactions"\)[\s\S]{0,120}\.delete/);
  assert.match(source, /from\("assets"\)\s*\.update/);
  assert.match(source, /BLOCKED_ASSET_NAMES/);
});

test("one broker failure does not block the others", async () => {
  const db = memoryDb();
  const report = await runSync({
    mode: "write",
    env: { BINGX_API_KEY: "key", BINGX_API_SECRET: "secret", TIGER_ID: "id", TIGER_PRIVATE_KEY: "not-a-key", TIGER_ACCOUNT: "U9" },
    now: () => new Date("2026-12-16T00:00:00Z"),
    rate: async (currency) => rateOf(currency),
    openDatabase: async () => ({ userId: OWNER, categoryId: "cat", db }),
    fetch: async (url) => {
      if (String(url).includes("bingx")) {
        const path = new URL(url).pathname;
        if (path.endsWith("allAccountBalance")) return new Response(JSON.stringify({ code: 0, data: [{ accountType: "sopt", usdtBalance: "10" }] }));
        return new Response("[]");
      }
      return new Response("{}", { status: 500 });
    },
  });
  assert.equal(report.failed, true);
  assert.equal(db.assets.find((asset) => asset.name === "BINGX 储备金").balance, 45);
  assert.equal(db.assets.find((asset) => asset.name === "Tiger Broker").balance, 72000);
  assert.equal(db.assets.find((asset) => asset.name === "IBKR WINZ").balance, 100000);
  assert.equal(report.wrote, true);
});
