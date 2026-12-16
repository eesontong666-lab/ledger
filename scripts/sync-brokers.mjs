// 同步 BingX、IBKR、Tiger 的余额和出入金。
//
//   node scripts/sync-brokers.mjs --dry-run    示例数据，不连网、不写数据库
//   node scripts/sync-brokers.mjs --preview    读取券商，只打印，不写数据库
//   node scripts/sync-brokers.mjs              写入账本
//
// 钥匙放在环境变量或 GitHub Actions secrets 里，不要写进这个公开仓库。
// 缺哪一家就跳过哪一家，不会把余额清零。

import { pathToFileURL } from "node:url";
import { formatReport, publicError, runSync } from "../lib/brokers/run.mjs";

export function syncMode(argv) {
  if (argv.includes("--dry-run")) return "example";
  if (argv.includes("--preview")) return "preview";
  return "write";
}

async function main() {
  const mode = syncMode(process.argv);
  const report = await runSync({ mode, env: process.env });
  console.log(formatReport(report));
  process.exit(report.failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[sync] 失败：${publicError(error, process.env)}`);
    process.exit(1);
  });
}
