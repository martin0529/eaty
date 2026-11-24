/**
 * Eaty 菜單巡檢 — 比對官方點餐 API 與 Supabase 現有資料
 *
 * 為什麼要做：站上 783 道菜的價錢、供應狀態全靠人工核對，
 * 這是整個專案唯一真正的營運成本，也是「覆蓋越多校、成本線性上升」的根源。
 * 港大兩個食堂的菜單來自 order.place／Aigens 官方 API，可以直接每天 diff。
 *
 * 用法：node scripts/growth/menu-watch.mjs [--verbose]
 * 輸出：markdown 到 stdout；同時寫 growth-data/menu-watch-latest.md
 */
import fs from "node:fs";
import path from "node:path";

const SUPABASE = "https://adnownneldfalplbdhvd.supabase.co";
// publishable key：本來就公開在 js/config.js，只讀權限
const KEY = "sb_publishable_CxKEG57uh9UR3f6QEGLI0Q__9Q7I46N";

const STORES = [
  { canteen: "hku-cym", store: 102858, label: "CYM 食堂" },
  { canteen: "hku-hw", store: 12827, label: "黃克競食堂" }
];

const VERBOSE = process.argv.includes("--verbose");

async function sb(table, query) {
  const rows = [];
  const size = 1000;
  for (let offset = 0; ; offset += size) {
    const url = `${SUPABASE}/rest/v1/${table}?${query}&limit=${size}&offset=${offset}&apikey=${KEY}`;
    const res = await fetch(url, { headers: { apikey: KEY } });
    if (!res.ok) throw new Error(`Supabase ${table} ${res.status}: ${await res.text()}`);
    const batch = await res.json();
    rows.push(...batch);
    if (batch.length < size) break;
  }
  return rows;
}

async function fetchStore(store) {
  const url = `https://aigensstoreapp.appspot.com/api/v1/menu/store/${store}.json?locale=default&open=true&menu=prekiosk&groupId=1000&country=hk`;
  const res = await fetch(url, { headers: { "user-agent": "eaty-menu-watch/1.0" } });
  if (!res.ok) throw new Error(`store ${store} HTTP ${res.status}`);
  const json = await res.json();
  const menu = json?.data?.menu;
  if (!menu) throw new Error(`store ${store} 沒有 menu 欄位`);

  const groups = new Map((menu.groups || []).map((g) => [g.id, g]));
  const items = new Map();
  const allItems = new Map();

  // 先建全量索引（任何 group、任何價錢），用來判斷「站上有、官方還有」但被移到別的 group
  for (const g of menu.groups || []) {
    for (const it of g.items || []) {
      if (it.backendId) allItems.set(String(it.backendId), { name: (it.name || "").trim(), archived: !!it.archived, published: it.published !== false });
    }
  }

  for (const cat of menu.categories || []) {
    if (cat.archived || cat.published === false) continue;
    // 每個分類只有第一個 group 是菜品本身，其餘是配碼／加配選項
    const gid = (cat.groupIds || [])[0];
    const group = gid ? groups.get(gid) : null;
    const list = group?.items || (cat.groups || [])[0]?.items || [];
    for (const it of list) {
      if (!it.backendId) continue;
      if (it.archived || it.published === false) continue;
      if (!it.price || Number(it.price) <= 0) continue;
      if (items.has(String(it.backendId))) continue;
      items.set(String(it.backendId), {
        id: String(it.backendId),
        name: (it.name || "").trim(),
        price: Number(it.price),
        suspended: !!it.suspended,
        category: cat.name
      });
    }
  }
  return { menuVersion: menu.version, syncedAt: menu.syncDate, items, allItems };
}

function fmt(n) {
  return Number(n).toFixed(1).replace(/\.0$/, "");
}

async function main() {
  const lines = [];
  const stamp = new Date().toISOString().slice(0, 10);
  let totalChanges = 0;

  lines.push(`## 菜單巡檢 · ${stamp}`);
  lines.push("");
  lines.push("> 判讀提醒：「新增」是官方 API 有、站上未有；「已無」是官方已下架或封存（archived／未發佈）。");
  lines.push("> 兩者都只是**候選清單**，改資料前人手確認一次：換季菜單會整批上落，不代表出錯。");
  lines.push("> 站上不會自動跟隨官方變動——這個檔案存在的意義就是讓你知道哪一天該動手。");
  lines.push("");

  for (const store of STORES) {
    let api;
    try {
      api = await fetchStore(store.store);
    } catch (e) {
      lines.push(`### ${store.label} — 抓取失敗`);
      lines.push(`> ${e.message}（官方 API 可能改版，先人工確認一次）`);
      lines.push("");
      continue;
    }

    const dishes = await sb(
      "dishes",
      `select=id,zh,en,price,available&canteen_id=eq.${store.canteen}`
    );
    const byItemId = new Map();
    for (const d of dishes) {
      const m = d.id.match(/(\d{6,})$/);
      if (m) byItemId.set(m[1], d);
    }

    const priceChanged = [];
    const added = [];
    const gone = [];
    const moved = [];
    const nowSoldOut = [];
    const backOnSale = [];

    for (const [id, item] of api.items) {
      const d = byItemId.get(id);
      if (!d) { added.push(item); continue; }
      if (d.price != null && Math.abs(Number(d.price) - item.price) > 0.5) {
        priceChanged.push({ name: item.name, from: Number(d.price), to: item.price, dbId: d.id });
      }
      if (item.suspended && d.available) nowSoldOut.push({ name: item.name, dbId: d.id });
      if (!item.suspended && !d.available) backOnSale.push({ name: item.name, dbId: d.id });
    }
    for (const [id, d] of byItemId) {
      if (api.items.has(id)) continue;
      const alt = api.allItems.get(id);
      if (alt && !alt.archived && alt.published) {
        moved.push({ name: d.zh || d.en || d.id, dbId: d.id, groupName: alt.name });
      } else {
        gone.push({ name: d.zh || d.en || d.id, dbId: d.id, available: d.available });
      }
    }

    const changes = priceChanged.length + added.length + gone.length;
    totalChanges += changes;

    lines.push(`### ${store.label}（menu v${api.menuVersion}・官方 ${api.items.size} 道 / 站上 ${byItemId.size} 道）`);
    lines.push("");

    if (priceChanged.length) {
      lines.push(`**價錢變動 ${priceChanged.length} 項**`);
      for (const p of priceChanged.slice(0, VERBOSE ? 999 : 12)) {
        lines.push(`- ${p.name}：$${fmt(p.from)} → **$${fmt(p.to)}**（\`${p.dbId}\`）`);
      }
      lines.push("");
    }
    if (added.length) {
      lines.push(`**官方新增 ${added.length} 道（站上還沒有）**`);
      for (const a of added.slice(0, VERBOSE ? 999 : 12)) {
        lines.push(`- ${a.name}　$${fmt(a.price)}　〔${a.category}〕　id:${a.id}`);
      }
      lines.push("");
    }
    if (gone.length) {
      lines.push(`**官方已無 ${gone.length} 道（站上仍掛著，可能要下架）**`);
      for (const g of gone.slice(0, VERBOSE ? 999 : 12)) {
        lines.push(`- ${g.name}　\`${g.dbId}\`${g.available ? "（站上仍標供應中）" : ""}`);
      }
      lines.push("");
    }
    if (moved.length) {
      lines.push(`<details><summary>官方仍在、但被移到套餐／非首個 group ${moved.length} 道（站上照留即可）</summary>`);
      lines.push("");
      for (const m of moved) lines.push(`- ${m.name}　\`${m.dbId}\``);
      lines.push("");
      lines.push("</details>");
      lines.push("");
    }
    if (nowSoldOut.length) {
      lines.push(`<details><summary>今日售完／暫停 ${nowSoldOut.length} 道</summary>`);
      lines.push("");
      for (const s of nowSoldOut) lines.push(`- ${s.name}　\`${s.dbId}\``);
      lines.push("");
      lines.push("</details>");
      lines.push("");
    }
    if (backOnSale.length) {
      lines.push(`<details><summary>恢復供應 ${backOnSale.length} 道</summary>`);
      lines.push("");
      for (const s of backOnSale) lines.push(`- ${s.name}　\`${s.dbId}\``);
      lines.push("");
      lines.push("</details>");
      lines.push("");
    }
    if (!changes) lines.push("價錢與品項無變動。");
    lines.push("");
  }

  lines.push("---");
  lines.push(`合計需要處理的變動：**${totalChanges}** 項。`);

  const md = lines.join("\n");
  const dir = path.resolve("growth-data");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "menu-watch-latest.md"), md, "utf8");
  fs.writeFileSync(path.join(dir, `menu-watch-${stamp}.md`), md, "utf8");
  process.stdout.write(md + "\n");
}

main().catch((e) => {
  console.error("menu-watch 失敗:", e.message);
  process.exit(1);
});
