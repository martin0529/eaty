/**
 * 每週一次：跑 menu-watch + digest，合成一份週報，開一個 GitHub Issue。
 * 在 GitHub Actions 上跑（.github/workflows/growth-weekly.yml），不需要你的電腦開機。
 *
 * 本地測試：node scripts/growth/weekly.mjs --dry
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const DRY = process.argv.includes("--dry");

function run(script) {
  return execFileSync(process.execPath, [path.join(__dirname, script)], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024
  });
}

async function postIssue(title, body) {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo) {
    console.log("[skip] 沒有 GITHUB_TOKEN／GITHUB_REPOSITORY，只在本地輸出。");
    return;
  }
  const res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "content-type": "application/json",
      "user-agent": "eaty-growth-bot"
    },
    body: JSON.stringify({ title, body })
  });
  if (!res.ok) throw new Error(`開 issue 失敗 ${res.status}: ${await res.text()}`);
  const json = await res.json();
  console.log(`已開 issue: ${json.html_url}`);
}

async function main() {
  const menu = run("menu-watch.mjs");
  const digest = run("digest.mjs");

  const stamp = new Date().toISOString().slice(0, 10);
  const body = [
    digest.trim(),
    "",
    "---",
    "",
    menu.trim(),
    "",
    "---",
    "",
    "_由 `scripts/growth/weekly.mjs` 自動產生。改資料前先人手確認一次。_"
  ].join("\n");

  fs.mkdirSync(path.resolve(ROOT, "growth-data"), { recursive: true });
  fs.writeFileSync(path.resolve(ROOT, "growth-data", `weekly-${stamp}.md`), body, "utf8");

  if (DRY) {
    console.log(body);
    return;
  }
  await postIssue(`Eaty 週報 · ${stamp}`, body);
}

main().catch((e) => {
  console.error("weekly 失敗:", e.message);
  process.exit(1);
});
