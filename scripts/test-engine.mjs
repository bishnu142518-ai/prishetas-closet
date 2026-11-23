// Verification harness for the stylist engine (pure Node, no DOM).
//   node scripts/test-engine.mjs
import { suggestLook, colorHarmony, seededRandom, OCCASIONS, occasionById } from "../js/engine.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  if (cond) console.log(`  ✓ ${label}`);
  else {
    failures++;
    console.error(`  ✗ ${label} ${extra}`);
  }
};

const mk = (id, name, category, colors, formality, o = {}) => ({
  id, name, category, colors, formality,
  pattern: o.pattern || "solid",
  season: o.season || "all",
  occasions: o.occasions || [],
  wearCount: o.wearCount || 0,
  tags: [],
});

const WARDROBE = [
  mk("t1", "White shirt", "top", ["white"], 3, { occasions: ["date", "party"] }),
  mk("t2", "Black crop top", "top", ["black"], 3, { occasions: ["date", "party", "travel"] }),
  mk("t3", "Beige tee", "top", ["beige"], 1, { occasions: ["daily", "travel"] }),
  mk("t4", "Yellow blouse", "top", ["yellow"], 2, { occasions: ["daily"] }),
  mk("t5", "Striped shirt", "top", ["white", "navy"], 2, { pattern: "striped", occasions: ["daily", "travel"] }),
  mk("b1", "Blue jeans", "bottom", ["denim"], 1, { pattern: "denim", occasions: ["daily", "travel", "date"] }),
  mk("b2", "Black trousers", "bottom", ["black"], 3, { occasions: ["party", "date"] }),
  mk("b3", "Floral skirt", "bottom", ["pink", "cream"], 3, { pattern: "floral", occasions: ["date", "party"] }),
  mk("b4", "Grey trousers", "bottom", ["grey"], 4, { occasions: ["party", "festival"] }),
  mk("d1", "Red dress", "dress", ["red"], 4, { occasions: ["party", "date"] }),
  mk("d2", "Navy dress", "dress", ["navy"], 3, { occasions: ["date", "daily", "travel"] }),
  mk("e1", "White kurta", "ethnic_top", ["white"], 3, { pattern: "ethnic", occasions: ["festival", "daily"] }),
  mk("e2", "Maroon kurti", "ethnic_top", ["maroon"], 4, { pattern: "ethnic", occasions: ["festival", "party"] }),
  mk("eb1", "Cream palazzo", "ethnic_bottom", ["cream"], 3, { occasions: ["festival", "daily"] }),
  mk("eb2", "Lehenga skirt", "ethnic_bottom", ["purple", "gold"], 5, { pattern: "ethnic", occasions: ["festival", "party"] }),
  mk("s1", "Gold saree", "saree", ["gold"], 4, { pattern: "ethnic", occasions: ["festival", "party"] }),
  mk("l1", "Denim jacket", "outerwear", ["denim"], 1, { pattern: "denim", season: "winter", occasions: ["daily", "travel"] }),
  mk("l2", "Black blazer", "outerwear", ["black"], 4, { season: "winter", occasions: ["party", "date"] }),
  mk("f1", "White sneakers", "footwear", ["white"], 1, { occasions: ["daily", "travel"] }),
  mk("f2", "Black heels", "footwear", ["black"], 4, { occasions: ["party", "date"] }),
  mk("f3", "Tan sandals", "footwear", ["camel"], 2, { occasions: ["daily", "travel", "date"] }),
  mk("f4", "Gold heels", "footwear", ["gold"], 4, { occasions: ["party", "festival"] }),
  mk("g1", "Black bag", "bag", ["black"], 3, {}),
  mk("g2", "Beige tote", "bag", ["beige"], 2, {}),
  mk("a1", "Gold necklace", "accessory", ["gold"], 4, {}),
  mk("a2", "Silver watch", "accessory", ["silver"], 4, {}),
];

const BASE_CATS = ["top", "bottom", "dress", "ethnic_top", "ethnic_bottom", "saree"];
const profile = { season: "all", favoriteColors: ["navy"], avoidColors: [] };

console.log("\n1. structure & completeness (each occasion, 5 rolls)");
for (const occ of OCCASIONS) {
  const signatures = new Set();
  let ok = true;
  let feetSeen = 0;
  for (let i = 0; i < 5; i++) {
    const r = suggestLook({ occasion: occ, items: WARDROBE, profile, history: [], rng: seededRandom(`${occ.id}-${i}`) });
    if (r.needItems) { ok = false; continue; }
    const ids = r.items.map((x) => x.id);
    if (new Set(ids).size !== ids.length) ok = false;
    if (!r.items.some((x) => BASE_CATS.includes(x.category))) ok = false;
    if (r.items.some((x) => x.category === "footwear")) feetSeen++;
    if (!r.palette?.length) ok = false;
    signatures.add(ids.join("|"));
  }
  check(`${occ.id}: valid unique looks, base present, palette present`, ok);
  check(`${occ.id}: shoes chosen when available (${feetSeen}/5)`, feetSeen === 5);
  check(`${occ.id}: variety — ${signatures.size}/5 distinct looks`, signatures.size >= 3);
}

console.log("\n2. formality responds to the occasion");
const avgBase = (occId, n = 12) => {
  const occ = occasionById(occId);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const r = suggestLook({ occasion: occ, items: WARDROBE, profile, history: [], rng: seededRandom(`f-${occId}-${i}`) });
    if (r.needItems) continue;
    const base = r.items.filter((x) => BASE_CATS.includes(x.category));
    sum += base.reduce((s, x) => s + x.formality, 0) / Math.max(1, base.length);
    count++;
  }
  return count ? sum / count : 0;
};
const dailyAvg = avgBase("daily");
const partyAvg = avgBase("party");
check(`daily look is more casual (${dailyAvg.toFixed(2)}) than party (${partyAvg.toFixed(2)})`, dailyAvg < partyAvg - 0.8);

console.log("\n3. shuffle exclusion changes the look");
const occ = occasionById("date");
const first = suggestLook({ occasion: occ, items: WARDROBE, profile, history: [], rng: seededRandom("s1") });
const exclude = new Set(first.items.map((x) => x.id));
const second = suggestLook({ occasion: occ, items: WARDROBE, profile, history: [], exclude, rng: seededRandom("s2") });
check("excluded pieces are not re-suggested", second.items.every((x) => !exclude.has(x.id)),
  JSON.stringify(second.items.filter((x) => exclude.has(x.id)).map((x) => x.id)));

console.log("\n4. wear history rotates pieces");
const heavyHistory = first.items.map((x, i) => ({ id: `h${i}`, occasion: "date", at: Date.now(), itemIds: [x.id, x.id] }));
const fresh = suggestLook({ occasion: occ, items: WARDROBE, profile, history: heavyHistory, rng: seededRandom("h1") });
const overlap = fresh.items.filter((x) => first.items.some((y) => y.id === x.id)).length;
check(`recently worn pieces rotated out (overlap ${overlap}/${fresh.items.length})`, overlap === 0);

console.log("\n5. colour preferences");
const redRuns = (avoid) => {
  let hits = 0;
  for (let i = 0; i < 12; i++) {
    const r = suggestLook({
      occasion: occasionById("party"), items: WARDROBE,
      profile: { season: "all", favoriteColors: [], avoidColors: avoid },
      history: [], rng: seededRandom(`c${i}`),
    });
    if (r.needItems) continue;
    hits += r.items.filter((x) => x.colors.includes("red")).length;
  }
  return hits;
};
const withRed = redRuns(["red"]);
const withoutRed = redRuns([]);
check(`avoiding red drops its appearances (${withRed} vs ${withoutRed} without)`, withRed < withoutRed);

console.log("\n6. colour harmony sanity");
let harmOk = true;
const keys = Object.keys((await import("../js/engine.js")).COLORS);
for (const a of keys) {
  for (const b of keys) {
    const v1 = colorHarmony(a, b);
    const v2 = colorHarmony(b, a);
    if (!(v1 >= 0 && v1 <= 1) || Math.abs(v1 - v2) > 0.001) harmOk = false;
  }
}
check("all pairs in [0,1] and symmetric", harmOk);
check("navy + camel is a strong pairing", colorHarmony("navy", "camel") >= 0.75);
check("black + white is a classic pairing", colorHarmony("black", "white") >= 0.8);
check("two loud prints clash", colorHarmony("multicolor", "multicolor") < 0.7);

console.log("\n7. edge cases");
const empty = suggestLook({ occasion: OCCASIONS[0], items: [], profile, history: [] });
check("empty closet asks for items", empty.needItems === true);
const noShoes = WARDROBE.filter((x) => x.category !== "footwear");
const r2 = suggestLook({ occasion: OCCASIONS[0], items: noShoes, profile, history: [], rng: seededRandom("ns") });
check("missing footwear is called out", r2.missing?.some((m) => /footwear/i.test(m)));
check("…and the look still builds without shoes", !r2.needItems && r2.items.length > 0);
const onlyTop = [WARDROBE[0]];
const r3 = suggestLook({ occasion: OCCASIONS[0], items: onlyTop, profile, history: [] });
check("single item → cannot build a full base", r3.needItems === true);

console.log("\n8. seeded randomness is deterministic");
const a1 = suggestLook({ occasion: occ, items: WARDROBE, profile, history: [], rng: seededRandom("same") });
const a2 = suggestLook({ occasion: occ, items: WARDROBE, profile, history: [], rng: seededRandom("same") });
check("same seed → same look", a1.items.map((x) => x.id).join() === a2.items.map((x) => x.id).join());

console.log(failures ? `\n${failures} FAILURE(S)\n` : "\nALL ENGINE TESTS PASSED ✦\n");
process.exit(failures ? 1 : 0);
