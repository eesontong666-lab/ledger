import assert from "node:assert/strict";
import test from "node:test";
import { extractRefId, resolveLegs, type KnownAccount } from "./accountResolve.ts";
import { monthRecap } from "./monthRecap.ts";

const accounts: KnownAccount[] = [
  { id: "ryt-main", name: "RYT 主户口", bank: "RYT Bank", aliases: ["RYT", "Ryt Bank", "Main Account", "Main Savings", "2996", "3749", "Card ••3749"] },
  { id: "pocket", name: "Ryt Pocket", bank: "RYT Bank", aliases: ["Ryt Pocket", "Save Pocket"] },
  { id: "ff", name: "Financial Freedom", bank: "RYT Bank", aliases: ["Financial Freedom", "Save Pocket"] },
  { id: "mc", name: "Money Craft", bank: "RYT Bank", aliases: ["Money Craft", "Save Pocket"] },
  { id: "lt", name: "LongTermSavings", bank: "RYT Bank", aliases: ["LongTermSavings", "Long Term Savings", "Save Pocket"] },
  { id: "ent", name: "Entertainment", bank: "RYT Bank", aliases: ["Entertainment", "Save Pocket"] },
  { id: "edu", name: "Education", bank: "RYT Bank", aliases: ["Education", "Save Pocket"] },
];

const selfNames = ["TONG EE SON"];

test("pocket to main is an internal transfer with a ref", () => {
  const legs = resolveLegs(
    "From\nRyt Pocket\nTo\nMain Account\n-RM 10.00\nReference ID\n2611011867698FI",
    accounts,
    { selfNames, direction: "expense" },
  );
  assert.equal(legs.fromId, "pocket");
  assert.equal(legs.toId, "ryt-main");
  assert.equal(legs.internal, true);
  assert.equal(legs.refId, "2611011867698FI");
  assert.equal(legs.hint, null);
});

test("QR payment leaves the main account and is not a transfer", () => {
  const legs = resolveLegs(
    "-RM 9.50\nRESTORAN MAJU V JAYA\nDuitNow QR\nMain Account\nRef 26110120812A33R",
    accounts,
    { selfNames, direction: "expense" },
  );
  assert.equal(legs.fromId, "ryt-main");
  assert.equal(legs.internal, false);
  assert.equal(legs.personTransfer, false);
  assert.equal(legs.refId, "26110120812A33R");
});

test("transfer to his own name is internal and does not remember the name", () => {
  const legs = resolveLegs(
    "RM 16.10\nTo\nTONG EE SON\nFrom\nMain Savings\nReference ID\n261104E84664C3W",
    accounts,
    { selfNames, direction: "expense" },
  );
  assert.equal(legs.fromId, "ryt-main");
  assert.equal(legs.toId, null);
  assert.equal(legs.internal, true);
  assert.equal(legs.toHint, null);
});

test("money in from his own name lands on main", () => {
  const legs = resolveLegs(
    "+RM 999.52\nFrom\nTong Ee Son\nTo\nMain Account\nRef 261102483D7810L",
    accounts,
    { selfNames, direction: "income" },
  );
  assert.equal(legs.toId, "ryt-main");
  assert.equal(legs.fromId, null);
  assert.equal(legs.internal, true);
});

test("unknown bank is kept as a hint", () => {
  const legs = resolveLegs("Paid from\nGXBank\n-RM 20.00\nTo\nShopee", accounts, { selfNames, direction: "expense" });
  assert.equal(legs.fromId, null);
  assert.equal(legs.hint, "GXBank");
  assert.equal(legs.internal, false);
});

test("debit card tail 3749 is the main account", () => {
  const legs = resolveLegs("Shopee MY Marketplace\nCard ••3749\n-RM 5.17", accounts, { direction: "expense" });
  assert.equal(legs.fromId, "ryt-main");
});

test("Save Pocket alone is not a specific account", () => {
  const legs = resolveLegs("From\nSave Pocket\nTo\nMain Account\n-RM 10.00", accounts, { direction: "expense" });
  assert.equal(legs.fromId, null);
  assert.equal(legs.toId, "ryt-main");
  assert.equal(legs.hint, null);
});

test("Entertainment pocket matches the from line, not a loose word", () => {
  const legs = resolveLegs("From\nEntertainment\nTo\nMain Account\n-RM 100.00\nRef 261102F4232423U", accounts, {
    direction: "expense",
  });
  assert.equal(legs.fromId, "ent");
  assert.equal(legs.toId, "ryt-main");
  assert.equal(legs.internal, true);
});

test("transfer to another person counts as 转账给人", () => {
  const legs = resolveLegs("To\nOoi Shi Shiuan\nFrom\nMain Account\nDuitNow Transfer\nRM 6.00\nRef 261105F6576C3DU", accounts, {
    selfNames,
    direction: "expense",
  });
  assert.equal(legs.personTransfer, true);
  assert.equal(legs.internal, false);
  assert.equal(legs.fromId, "ryt-main");
  assert.equal(legs.toHint, null);
});

test("a list of ref ids is not treated as one reference", () => {
  const text = "Ref 2611011867698FI\nRef 26110120812A33R";
  assert.equal(extractRefId(text), null);
});

test("month recap stays inside the numbers", () => {
  const text = monthRecap({
    monthLabel: "11月",
    spent: 800,
    budget: 1000,
    categories: [
      { label: "餐饮", amount: 500 },
      { label: "交通", amount: 300 },
    ],
    previousSpent: 900,
  });
  assert.match(text, /11月花了 RM800/);
  assert.match(text, /还剩 RM200/);
  assert.match(text, /餐饮/);
  assert.match(text, /控制得不错/);
});
