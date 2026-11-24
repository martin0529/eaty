/**
 * Eaty 每週數據週報 — 全部從 Supabase 即時算，不估算
 *
 * 為什麼要做：你每次想「發什麼」都要先開 Supabase 手查一次，
 * 這一步直接吃掉發文動力。週報把「該發什麼」變成一個結論句。
 *
 * 用法：node scripts/growth/digest.mjs
 * 輸出：markdown 到 stdout；同時寫 growth-data/digest-latest.md
 */
import fs from "node:fs";
import path from "node:path";

const SUPABASE = "https://adnownneldfalplbdhvd.supabase.co";
const KEY = "sb_publishable_CxKEG57uh9UR3f6QEGLI0Q__9Q7I46N";

async function sb(table, query) {
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const url = `${SUPABASE}/rest/v1/${table}?${query}&limit=1000&offset=${offset}&apikey=${KEY}`;
    const res = await fetch(url, { headers: { apikey: KEY } });
    if (!res.ok) throw new Error(`Supabase ${table} ${res.status}: ${await res.text()}`);
    const batch = await res.json();
    rows.push(...batch);
    if (batch.length < 1000) break;
  }
  return rows;
}

const DAY = 86400000;
const iso = (d) => new Date(d).toISOString();
const dayKey = (d) => new Date(d).toISOString().slice(0, 10);

function pct(a, b) {
  if (!b) return a ? "新增" : "—";
  const v = ((a - b) / b) * 100;
  return (v >= 0 ? "+" : "") + v.toFixed(0) + "%";
}

async function main() {
  const now = Date.now();
  const from7 = new Date(now - 7 * DAY);
  const from14 = new Date(now - 14 * DAY);

  const [reviews, dishes, canteens] = await Promise.all([
    sb("reviews", "select=dish_id,rating,text,created&order=created.desc"),
    sb("dishes", "select=id,zh,en,price,canteen_id,available"),
    sb("canteens", "select=id,zh,en,uni,short")
  ]);

  const dishMap = new Map(dishes.map((d) => [d.id, d]));
  const canteenMap = new Map(canteens.map((c) => [c.id, c]));

  const thisWeek = reviews.filter((r) => new Date(r.created) >= from7);
  const prevWeek = reviews.filter((r) => new Date(r.created) >= from14 && new Date(r.created) < from7);
  const total = reviews.length;

  // 每食堂
  const perCanteen = new Map();
  for (const c of canteens) perCanteen.set(c.id, { dishes: 0, reviews: 0, week: 0 });
  for (const d of dishes) {
    const s = perCanteen.get(d.canteen_id);
    if (s) { s.dishes++; if (d.available) s.available = (s.available || 0) + 1; }
  }
  const reviewCountByCanteen = new Map();
  for (const r of reviews) {
    const d = dishMap.get(r.dish_id);
    if (!d) continue;
    const s = perCanteen.get(d.canteen_id);
    if (s) s.reviews++;
    reviewCountByCanteen.set(d.canteen_id, (reviewCountByCanteen.get(d.canteen_id) || 0) + 1);
  }
  for (const r of thisWeek) {
    const d = dishMap.get(r.dish_id);
    const s = d && perCanteen.get(d.canteen_id);
    if (s) s.week++;
  }

  // 樣本量
  const byDish = new Map();
  for (const r of reviews) byDish.set(r.dish_id, (byDish.get(r.dish_id) || 0) + 1);
  const reviewed = byDish.size;
  const ge3 = [...byDish.values()].filter((v) => v >= 3).length;
  const eq1 = [...byDish.values()].filter((v) => v === 1).length;

  // 本週被評的菜（含評分）
  const weekByDish = new Map();
  for (const r of thisWeek) {
    const e = weekByDish.get(r.dish_id) || { n: 0, sum: 0, canteen: dishMap.get(r.dish_id)?.canteen_id };
    e.n++; e.sum += r.rating;
    weekByDish.set(r.dish_id, e);
  }
  const weekTop = [...weekByDish.entries()]
    .sort((a, b) => b[1].n - a[1].n || b[1].sum / b[1].n - a[1].sum / a[1].n)
    .slice(0, 8);

  const withText = thisWeek.filter((r) => r.text && r.text.trim()).length;

  const lines = [];
  const stamp = dayKey(now);
  lines.push(`## Eaty 週報 · ${stamp}`);
  lines.push("");
  lines.push(`**本週 ${thisWeek.length} 則評論**（上週 ${prevWeek.length}，${pct(thisWeek.length, prevWeek.length)}）｜累計 ${total} 則`);
  lines.push(`本週有文字的 ${withText} 則（${thisWeek.length ? Math.round((withText / thisWeek.length) * 100) : 0}%）`);
  lines.push("");

  // 每日分佈
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = dayKey(now - i * DAY);
    days.push({ d, n: reviews.filter((r) => dayKey(r.created) === d).length });
  }
  lines.push(`近 7 日：` + days.map((x) => `${x.d.slice(5)} ${x.n}`).join("　"));
  lines.push("");

  lines.push("### 各食堂");
  lines.push("");
  lines.push("| 食堂 | 供應中菜品 | 累計評論 | 本週 |");
  lines.push("|---|---|---|---|");
  const sorted = [...perCanteen.entries()].sort((a, b) => b[1].reviews - a[1].reviews);
  for (const [id, s] of sorted) {
    const c = canteenMap.get(id);
    const name = c ? (c.zh || c.en) : id;
    lines.push(`| ${name} | ${s.available || 0} | ${s.reviews} | ${s.week} |`);
  }
  lines.push("");

  if (weekTop.length) {
    lines.push("### 本週被評的菜");
    lines.push("");
    for (const [id, e] of weekTop) {
      const d = dishMap.get(id);
      const name = d ? (d.zh || d.en) : id;
      const c = d ? canteenMap.get(d.canteen_id)?.short || d.canteen_id : "?";
      lines.push(`- **${name}**（${c}）— ${e.n} 則，平均 ${(e.sum / e.n).toFixed(1)} 星`);
    }
    lines.push("");
  } else {
    lines.push("### 本週被評的菜");
    lines.push("");
    lines.push("**本週零評論。** 沒有任何菜品被評過。");
    lines.push("");
  }

  lines.push("### 資料健康度");
  lines.push("");
  lines.push(`- 有評論的菜品：${reviewed} / ${dishes.length}（${((reviewed / dishes.length) * 100).toFixed(1)}%）`);
  lines.push(`- 樣本足夠（≥3 則）：**${ge3}** 道　｜　只有 1 則：${eq1} 道`);
  lines.push(`- 完全沒有評論的菜品：${dishes.length - reviewed} 道`);
  const zero = sorted.filter(([, s]) => s.reviews === 0).map(([id]) => canteenMap.get(id)?.zh || id);
  if (zero.length) lines.push(`- **零評論食堂：${zero.join("、")}**`);
  lines.push("");

  // 一句結論
  lines.push("### 這週該做的一件事");
  lines.push("");
  if (thisWeek.length === 0) {
    lines.push("先別寫貼文。這週零評論代表**沒有人被打到**，問題在分發不在文案：去補立牌／換位置，或直接約一間食堂經理。");
  } else if (thisWeek.length < 5) {
    lines.push("量還是不夠。把本週被評最多的那道菜寫成一篇貼文（有真實評分可引用），順便把立牌補到還沒有評論的食堂。");
  } else {
    lines.push("本週有真實素材。用下面「本週被評的菜」裡討論度最高的兩道寫一篇，並檢查新出現的負評有沒有集中在同一間食堂。");
  }
  lines.push("");

  const md = lines.join("\n");
  const dir = path.resolve("growth-data");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "digest-latest.md"), md, "utf8");
  fs.writeFileSync(path.join(dir, `digest-${stamp}.md`), md, "utf8");
  process.stdout.write(md + "\n");
}

main().catch((e) => {
  console.error("digest 失敗:", e.message);
  process.exit(1);
});
