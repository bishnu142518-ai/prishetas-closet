/* ============================================================
   engine.js — Prisheta's Closet stylist engine
   Pure logic: colour harmony, formality matching, occasion fit,
   season, print balance, personal preferences and wear-variety.
   Results are weighted-random: always valid, never the same look
   twice in a row.
   ============================================================ */

/* ---------- colour system ---------- */
export const COLORS = {
  black:      { hex: "#1C1C1E", group: "neutral", tone: "cool", label: "Black" },
  white:      { hex: "#F6F3EE", group: "neutral", tone: "cool", label: "White" },
  cream:      { hex: "#EFE3CE", group: "neutral", tone: "warm", label: "Cream" },
  beige:      { hex: "#D8C6A6", group: "neutral", tone: "warm", label: "Beige" },
  camel:      { hex: "#C08A4B", group: "neutral", tone: "warm", label: "Camel" },
  brown:      { hex: "#6E4A2E", group: "neutral", tone: "warm", label: "Brown" },
  grey:       { hex: "#9B9BA1", group: "neutral", tone: "cool", label: "Grey" },
  navy:       { hex: "#24304C", group: "neutral", tone: "cool", label: "Navy" },
  denim:      { hex: "#5C7CA6", group: "neutral", tone: "cool", label: "Denim" },
  red:        { hex: "#C0392B", group: "bright",  tone: "warm", label: "Red" },
  maroon:     { hex: "#7B1E32", group: "deep",    tone: "warm", label: "Maroon" },
  pink:       { hex: "#E9A6B4", group: "soft",    tone: "warm", label: "Pink" },
  coral:      { hex: "#E97A5E", group: "bright",  tone: "warm", label: "Coral" },
  yellow:     { hex: "#EFC75E", group: "bright",  tone: "warm", label: "Yellow" },
  olive:      { hex: "#6E7440", group: "earthy",  tone: "warm", label: "Olive" },
  green:      { hex: "#2F6B4F", group: "earthy",  tone: "cool", label: "Green" },
  teal:       { hex: "#2E6E70", group: "earthy",  tone: "cool", label: "Teal" },
  purple:     { hex: "#5B3E77", group: "deep",    tone: "cool", label: "Purple" },
  lavender:   { hex: "#B9AEDB", group: "soft",    tone: "cool", label: "Lavender" },
  gold:       { hex: "#C9A227", group: "metal",   tone: "warm", label: "Gold" },
  silver:     { hex: "#C7CBD1", group: "metal",   tone: "cool", label: "Silver" },
  multicolor: { hex: "#A86A6A", group: "print",   tone: "warm", label: "Multi" },
};

export const COLOR_KEYS = Object.keys(COLORS);

/* ---------- categories ---------- */
export const CATEGORIES = {
  top:           { label: "Top",            slot: "western" },
  bottom:        { label: "Bottom",         slot: "western" },
  dress:         { label: "Dress",          slot: "onepiece" },
  ethnic_top:    { label: "Ethnic Top",     slot: "ethnic" },
  ethnic_bottom: { label: "Ethnic Bottom",  slot: "ethnic" },
  saree:         { label: "Saree",          slot: "onepiece" },
  outerwear:     { label: "Layer / Jacket", slot: "layer" },
  footwear:      { label: "Footwear",       slot: "feet" },
  bag:           { label: "Bag",            slot: "extra" },
  accessory:     { label: "Accessory",      slot: "extra" },
};

export const PATTERNS = ["solid", "printed", "striped", "floral", "ethnic", "sequin", "denim"];
export const SEASONS = ["all", "summer", "winter", "monsoon"];
export const FORMALITY = [
  { v: 1, label: "Casual" },
  { v: 2, label: "Smart casual" },
  { v: 3, label: "Dressy" },
  { v: 4, label: "Formal" },
  { v: 5, label: "Black tie" },
];

/* ---------- occasions ---------- */
export const OCCASIONS = [
  {
    id: "daily", n: "01", label: "Daily & Casual",
    tagline: "Classes, coffee runs & easy days",
    target: 1.6, tolerance: 1.5, noBling: true,
  },
  {
    id: "date", n: "02", label: "Date Night",
    tagline: "Dinners, movies & long walks",
    target: 3.1, tolerance: 1.6,
  },
  {
    id: "party", n: "03", label: "Party & Wedding",
    tagline: "Sangeet, receptions & celebrations",
    target: 4.2, tolerance: 1.7, sparkle: true,
  },
  {
    id: "festival", n: "04", label: "Festival & Traditional",
    tagline: "Diwali, puja & cultural days",
    target: 3.5, tolerance: 1.7, ethnicOk: true, sparkle: true,
  },
  {
    id: "work", n: "05", label: "Work & Office",
    tagline: "Desk days, meetings & interviews",
    target: 3.3, tolerance: 1.2, noBling: true,
  },
  {
    id: "travel", n: "06", label: "Travel & Outdoors",
    tagline: "Trips, sightseeing & getaways",
    target: 1.5, tolerance: 1.5, noBling: true, comfort: true,
  },
];

export const occasionById = (id) => OCCASIONS.find((o) => o.id === id) || OCCASIONS[0];

/* ---------- helpers ---------- */
const mean = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const uniq = (arr) => [...new Set(arr)];

/* Deterministic RNG so "today's look" stays stable all day. */
export function seededRandom(seedStr) {
  let a = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    a ^= seedStr.charCodeAt(i);
    a = Math.imul(a, 16777619);
  }
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- colour harmony ---------- */
const WEAK_NEUTRAL_PAIRS = {
  "black+brown": 0.55,
  "black+navy": 0.66,
  "brown+navy": 0.72,
  "brown+grey": 0.72,
  "grey+navy": 0.82,
};
const SAFE_WITH_EVERYTHING = ["black", "white", "cream", "grey", "denim"];

export function colorHarmony(a, b) {
  if (!a || !b) return 0.78;
  if (a === b) return a === "multicolor" ? 0.55 : 0.97;
  const A = COLORS[a];
  const B = COLORS[b];
  if (!A || !B) return 0.75;
  if (A.group === "print" || B.group === "print") return 0.55;

  if (A.group === "metal" || B.group === "metal") {
    const metal = A.group === "metal" ? A : B;
    const other = A.group === "metal" ? B : A;
    if (other.group === "metal") return 0.6;
    if (other.group === "neutral" && (a === "black" || b === "black" || a === "white" || b === "white"))
      return 0.93;
    if (other.group === "neutral" && other.tone === metal.tone) return 0.9;
    return metal.tone === other.tone ? 0.93 : 0.7;
  }

  if (A.group === "neutral" && B.group === "neutral") {
    const key = [a, b].sort().join("+");
    return WEAK_NEUTRAL_PAIRS[key] ?? 0.88;
  }

  if (A.group === "neutral" || B.group === "neutral") {
    const neu = A.group === "neutral" ? a : b;
    const pop = A.group === "neutral" ? b : a;
    const popTone = A.group === "neutral" ? B.tone : A.tone;
    if (neu === pop) return 0.97;
    if (SAFE_WITH_EVERYTHING.includes(neu)) return popTone === (COLORS[neu].tone) ? 0.92 : 0.87;
    return COLORS[neu].tone === popTone ? 0.92 : 0.78;
  }

  // two statement colours
  if (A.tone !== B.tone) return 0.58;
  if (A.group === B.group) return A.group === "bright" ? 0.55 : 0.82;
  const combo = [A.group, B.group].sort().join("+");
  if (combo === "bright+deep") return 0.74;
  if (combo === "deep+soft" || combo === "earthy+soft") return 0.87;
  if (combo === "bright+earthy" || combo === "earthy+deep") return 0.8;
  return 0.7;
}

function lookColorScore(items) {
  const colored = items.filter((i) => i.colors && i.colors.length);
  if (colored.length < 2) return 0.8;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < colored.length; i++) {
    for (let j = i + 1; j < colored.length; j++) {
      // lower-weight pairs that include small extras
      const w = ["footwear", "accessory", "bag"].includes(colored[i].category) &&
                ["footwear", "accessory", "bag"].includes(colored[j].category) ? 0.4 : 1;
      sum += colorHarmony(colored[i].colors[0], colored[j].colors[0]) * w;
      n += w;
    }
  }
  return n ? sum / n : 0.8;
}

/* ---------- suitability ---------- */
function occasionFit(item, occId) {
  if (!item.occasions || !item.occasions.length) return 0.62;
  return item.occasions.includes(occId) ? 1 : 0.3;
}

function seasonFit(item, season) {
  if (!season || season === "all" || !item.season || item.season === "all") return 1;
  return item.season === season ? 1 : 0.45;
}

/* ---------- history / variety ---------- */
function buildHistoryMap(history, occId) {
  const map = new Map();
  const now = Date.now();
  const DAY = 86400000;
  for (const h of history || []) {
    const ageDays = (now - (h.at || 0)) / DAY;
    for (const id of h.itemIds || []) {
      const rec = map.get(id) || { count: 0, recent: 0, occasionRecent: 0 };
      rec.count++;
      if (ageDays <= 7) rec.recent++;
      if (h.occasion === occId && ageDays <= 30) rec.occasionRecent++;
      map.set(id, rec);
    }
  }
  return map;
}

/* ---------- base outfit building ---------- */
function buildBases(items, rng) {
  const cat = {};
  for (const it of items) (cat[it.category] ||= []).push(it);

  const bases = [];
  const add = (...arr) => {
    if (arr.every(Boolean)) bases.push(arr);
  };

  for (const d of cat.dress || []) add(d);
  for (const s of cat.saree || []) add(s);

  const tops = [...(cat.top || [])];
  const bottoms = [...(cat.bottom || [])];
  const eTops = [...(cat.ethnic_top || [])];
  const eBottoms = [...(cat.ethnic_bottom || [])];

  for (const t of tops) for (const b of bottoms) add(t, b);
  for (const t of eTops) for (const b of eBottoms) add(t, b);
  for (const t of eTops) for (const b of bottoms) add(t, b); // kurta + jeans
  for (const t of tops) for (const b of eBottoms) add(t, b); // crop top + lehenga skirt

  if (bases.length > 300) {
    const sampled = [];
    for (let i = 0; i < 300; i++) sampled.push(bases[Math.floor(rng() * bases.length)]);
    return sampled;
  }
  return bases;
}

/* ---------- scoring ---------- */
function formalityScore(base, occ) {
  const avg = mean(base.map((i) => i.formality || 2));
  const d = Math.abs(avg - occ.target);
  if (d <= 0.6) return 1;
  return clamp(1 - (d - 0.6) / Math.max(0.6, occ.tolerance - 0.4), 0.1, 1);
}

function printScore(base, occ) {
  const patterns = base.map((i) => i.pattern || "solid");
  const prints = patterns.filter((p) => p !== "solid" && p !== "denim").length;
  let s = prints === 0 ? 0.93 : prints === 1 ? 1 : 0.42;
  const hasBling = patterns.includes("sequin");
  if (hasBling) s += occ.sparkle ? 0.07 : -0.35;
  if (occ.ethnicOk && patterns.includes("ethnic")) s += 0.08;
  if (occ.comfort && patterns.includes("striped")) s += 0.03;
  return clamp(s, 0.1, 1);
}

/* traditional pieces for traditional moments; easy pieces for easy ones */
function silhouetteScore(base, occ) {
  const cats = base.map((i) => i.category);
  const ethnic = cats.some((c) => ["saree", "ethnic_top", "ethnic_bottom"].includes(c));
  const western = cats.some((c) => ["top", "bottom", "dress"].includes(c));
  if (occ.id === "festival") return ethnic ? 1 : 0.32;
  if (occ.id === "party") return ethnic || cats.includes("dress") ? 1 : 0.68;
  if (occ.id === "work") return ethnic ? 0.86 : 1;
  if (occ.id === "daily" || occ.id === "travel") return ethnic ? 0.5 : 1;
  if (!ethnic && !western) return 0.7;
  return 0.86;
}

function scoreLook(look, ctx) {
  const { occ, season, favorites, avoids, historyMap } = ctx;
  const all = [...(look.base || []), look.feet, look.layer, look.accessory, look.bag].filter(Boolean);

  const f = formalityScore(look.base, occ);
  const c = lookColorScore(all);
  const o = mean(all.map((i) => occasionFit(i, occ.id)));
  const s = mean(all.map((i) => seasonFit(i, season)));
  const p = printScore(look.base, occ);
  const sil = silhouetteScore(look.base, occ);

  let score = 0.24 * f + 0.25 * c + 0.19 * o + 0.08 * s + 0.1 * p + 0.08 * sil;

  // personal colour preferences
  let bonus = 0;
  let penalty = 0;
  let favHit = false;
  for (const item of all) {
    for (const col of item.colors || []) {
      if (avoids.has(col)) penalty += 0.12;
      if (favorites.has(col)) {
        bonus += 0.04;
        favHit = true;
      }
    }
  }
  score += Math.min(bonus, 0.08) - Math.min(penalty, 0.3);

  // wear variety — gently rotate what she wears most
  let varietyPenalty = 0;
  for (const item of all) {
    const rec = historyMap.get(item.id);
    if (rec) varietyPenalty += Math.min(rec.recent, 3) * 0.04 + Math.min(rec.occasionRecent, 3) * 0.05;
  }
  score -= Math.min(varietyPenalty, 0.18);
  score += Math.min(all.reduce((n, i) => n + ((i.wearCount || 0) === 0 ? 0.015 : 0), 0), 0.05);

  return { score: clamp(score, 0, 1), favHit };
}

/* ---------- main entry ---------- */
/**
 * @param {object} opts
 * @param {object} opts.occasion  OCCASIONS entry
 * @param {object[]} opts.items   wardrobe items
 * @param {object}  opts.profile  { season, favoriteColors, avoidColors }
 * @param {object[]} opts.history wear history
 * @param {Set<string>} [opts.exclude] item ids to avoid this roll
 * @param {() => number} [opts.rng]
 */
export function suggestLook({ occasion, items, profile = {}, history = [], exclude, rng = Math.random }) {
  const occ = occasion || OCCASIONS[0];
  const pool = (items || []).filter((i) => i && i.category);
  if (!pool.length) return { needItems: true };

  // exclusion is strict when the closet can afford it (so shuffles really change)
  let workingPool = pool;
  if (exclude && exclude.size) {
    const strict = pool.filter((i) => !exclude.has(i.id));
    if (buildBases(strict, rng).length) workingPool = strict;
  }

  const bases = buildBases(workingPool, rng);
  if (!bases.length) return { needItems: true, reason: "base" };

  const cat = {};
  for (const it of workingPool) (cat[it.category] ||= []).push(it);
  const feet = cat.footwear || [];
  const layers = cat.outerwear || [];
  const extras = [...(cat.bag || []), ...(cat.accessory || [])];

  const ctx = {
    occ,
    season: profile.season || "all",
    favorites: new Set(profile.favoriteColors || []),
    avoids: new Set(profile.avoidColors || []),
    historyMap: buildHistoryMap(history, occ.id),
  };

  // exclusion already applied to workingPool above
  const poolBases = bases;

  const pickBest = (candidates, currentLook, slot) => {
    let best = null;
    let bestGain = slot === "feet" ? -Infinity : 0.005;
    for (const cand of candidates) {
      if (exclude && exclude.has(cand.id)) continue;
      const trial = { ...currentLook, [slot]: cand };
      const gain = scoreLook(trial, ctx).score;
      if (gain > bestGain + rng() * 0.02) {
        best = cand;
        bestGain = gain;
      }
    }
    return best;
  };

  const candidates = [];
  for (const base of poolBases) {
    const foot = feet.length ? pickBest(feet, { base }, "feet") : null;
    const partial = { base, feet: foot };

    // layer: only if it genuinely helps (or keeps her warm)
    let layer = null;
    if (layers.length) {
      let bestScore = scoreLook(partial, ctx).score;
      for (const l of layers) {
        if (exclude && exclude.has(l.id)) continue;
        const sc = scoreLook({ ...partial, layer: l }, ctx).score;
        if (sc > bestScore + 0.01) {
          bestScore = sc;
          layer = l;
        }
      }
    }

    // extras: add only when they lift the look
    let withExtras = { ...partial, layer };
    const used = new Set([layer && layer.id]);
    for (const slot of ["accessory", "bag"]) {
      const opts = extras.filter((e) => !used.has(e.id) &&
        (slot === "bag" ? e.category === "bag" : e.category === "accessory"));
      if (!opts.length) continue;
      const baseScore = scoreLook(withExtras, ctx).score;
      let best = null;
      let bestScore = baseScore;
      for (const cand of opts) {
        if (exclude && exclude.has(cand.id)) continue;
        const sc = scoreLook({ ...withExtras, [slot]: cand }, ctx).score;
        if (sc > bestScore + 0.005) {
          bestScore = sc;
          best = cand;
        }
      }
      if (best) {
        withExtras = { ...withExtras, [slot]: best };
        used.add(best.id);
      }
    }

    const { score } = scoreLook(withExtras, ctx);
    candidates.push({ ...withExtras, score: score + rng() * 0.09 });
  }

  candidates.sort((a, b) => b.score - a.score);
  const top = candidates.slice(0, 6);
  const weights = [1, 0.7, 0.5, 0.35, 0.24, 0.15];
  const total = weights.slice(0, top.length).reduce((s, w) => s + w, 0);
  let roll = rng() * total;
  let chosen = top[0];
  for (let i = 0; i < top.length; i++) {
    roll -= weights[i];
    if (roll <= 0) {
      chosen = top[i];
      break;
    }
  }

  const chosenItems = [
    ...(chosen.base || []),
    chosen.feet,
    chosen.layer,
    chosen.accessory,
    chosen.bag,
  ].filter(Boolean);

  const missing = [];
  if (!pool.some((i) => i.category === "footwear"))
    missing.push("No footwear tagged yet — add a pair to complete the look.");
  const hasBase = pool.some((i) =>
    ["top", "bottom", "dress", "ethnic_top", "ethnic_bottom", "saree"].includes(i.category)
  );
  if (!hasBase) missing.push("Add a top, bottom or dress to build outfits.");

  return {
    look: { base: chosen.base, feet: chosen.feet, layer: chosen.layer, accessory: chosen.accessory, bag: chosen.bag },
    items: chosenItems,
    score: chosen.score,
    palette: uniq(chosenItems.flatMap((i) => i.colors || [])).slice(0, 6),
    reasons: buildReasons(chosenItems, chosen, occ, ctx),
    missing,
  };
}

/* ---------- explanation ---------- */
function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

function buildReasons(items, chosen, occ, ctx) {
  const reasons = [];
  const colors = uniq(items.flatMap((i) => i.colors || []));
  const neutrals = colors.filter((c) => COLORS[c]?.group === "neutral");
  const pops = colors.filter((c) => !["neutral", "metal"].includes(COLORS[c]?.group));
  const metals = colors.filter((c) => COLORS[c]?.group === "metal");
  const patterns = items.map((i) => i.pattern || "solid");
  const ethnic = items.some((i) => ["ethnic_top", "ethnic_bottom", "saree"].includes(i.category));

  if (pops.length && neutrals.length) {
    reasons.push(`The ${COLORS[neutrals[0]].label.toLowerCase()} base keeps it grounded — ${COLORS[pops[0]].label.toLowerCase()} does the talking.`);
  } else if (pops.length > 1) {
    reasons.push(`Tonal ${COLORS[pops[0]].label.toLowerCase()} and ${COLORS[pops[1]].label.toLowerCase()} read as one considered palette.`);
  } else if (colors.length === 1) {
    reasons.push(`A head-to-toe ${COLORS[colors[0]].label.toLowerCase()} column is instantly polished.`);
  }

  if (metals.length) reasons.push(`${COLORS[metals[0]].label} details pick up the light and finish the look.`);

  if (occ.target >= 4) reasons.push(`Dressed-up formality — exactly right for ${occ.label.toLowerCase()}.`);
  else if (occ.target <= 2) reasons.push(`Relaxed proportions that stay comfortable from morning to night.`);
  else reasons.push(`A dressed-but-not-overdone balance that suits ${occ.label.toLowerCase()}.`);

  if (ethnic) reasons.push(`Traditional silhouettes, mixed with an easy modern edge.`);
  const prints = patterns.filter((p) => p !== "solid" && p !== "denim").length;
  if (prints === 1) reasons.push(`One print stays the hero — everything else keeps quiet.`);
  if (prints === 0 && occ.sparkle) reasons.push(`Texture and accessories do the shining, not the print.`);

  if ((ctx.favorites.size &&
       items.some((i) => (i.colors || []).some((c) => ctx.favorites.has(c))))) {
    reasons.push(`Features one of your favourite colours.`);
  }

  const season = ctx.season;
  if (season !== "all" && items.every((i) => !i.season || i.season === "all" || i.season === season)) {
    reasons.push(`Fabric weight suits the ${season} weather.`);
  }

  return uniq(reasons).slice(0, 4);
}

/* ---------- travel packing ---------- */
/**
 * Builds a grouped packing list from what she actually owns.
 * @param {object} opts
 * @param {number} opts.days
 * @param {object[]} opts.items
 * @param {object} opts.occasion
 * @param {object} [opts.profile]
 * @param {() => number} [opts.rng]
 */
export function buildPackingPlan({
  days = 4,
  items = [],
  occasion,
  profile = {},
  rng = Math.random,
}) {
  const tripDays = Math.round(clamp(Number(days) || 4, 1, 21));
  const occ = occasion || OCCASIONS.find((o) => o.id === "travel") || OCCASIONS[0];
  const pool = (items || []).filter((i) => i && i.category && !i.laundry);
  if (!pool.length) return { days: tripDays, groups: [], total: 0 };

  const byCat = {};
  for (const item of pool) (byCat[item.category] ||= []).push(item);

  const favorites = new Set(profile.favoriteColors || []);
  const avoids = new Set(profile.avoidColors || []);
  const used = new Set();

  const scoreItem = (item, reference) => {
    let s =
      0.5 * occasionFit(item, occ.id) +
      0.3 * seasonFit(item, profile.season || "all");
    if (reference) s += 0.26 * colorHarmony(reference.colors?.[0], item.colors?.[0]);
    if ((item.colors || []).some((c) => favorites.has(c))) s += 0.05;
    if ((item.colors || []).some((c) => avoids.has(c))) s -= 0.4;
    if (occ.sparkle && item.pattern === "sequin") s += 0.05;
    if (occ.noBling && item.pattern === "sequin") s -= 0.2;
    return s;
  };

  const pickOne = (cats, reference = null) => {
    const candidates = cats
      .flatMap((c) => byCat[c] || [])
      .filter((i) => !used.has(i.id));
    if (!candidates.length) return null;
    let best = null;
    let bestScore = -Infinity;
    for (const item of candidates) {
      const s = scoreItem(item, reference) + rng() * 0.2;
      if (s > bestScore) {
        best = item;
        bestScore = s;
      }
    }
    if (best) used.add(best.id);
    return best;
  };

  const pick = (cats, n) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      const next = pickOne(cats);
      if (!next) break;
      out.push(next);
    }
    return out;
  };

  const groups = [];
  const add = (key, label, groupItems) => {
    if (groupItems.length) groups.push({ key, label, items: groupItems });
  };

  const dresses = pick(
    ["dress", "saree"],
    Math.min(3, Math.floor(tripDays / 3))
  );
  add("dresses", "Dresses & sarees", dresses);

  add(
    "tops",
    "Tops",
    pick(["top"], clamp(Math.ceil(tripDays * 0.65), 1, 6))
  );
  add(
    "bottoms",
    "Bottoms",
    pick(["bottom"], clamp(Math.ceil(tripDays / 2), 1, 4))
  );

  // traditional sets are picked as coordinated pairs
  const traditional = [];
  const hasEthnic =
    (byCat.ethnic_top || []).length && (byCat.ethnic_bottom || []).length;
  if (hasEthnic) {
    const sets = clamp(Math.floor(tripDays / 4), 1, 2);
    for (let i = 0; i < sets; i++) {
      const top = pickOne(["ethnic_top"]);
      if (!top) break;
      const bottom = pickOne(["ethnic_bottom"], top);
      if (!bottom) break;
      traditional.push(top, bottom);
    }
  }
  add("traditional", "Traditional", traditional);

  const layer = pickOne(["outerwear"], null);
  if (layer) add("layers", "Layers", [layer]);
  add(
    "shoes",
    "Footwear",
    pick(["footwear"], tripDays <= 2 ? 1 : 2)
  );
  add("bags", "Bags", pick(["bag"], 1));
  add(
    "accessories",
    "Accessories",
    pick(["accessory"], clamp(Math.ceil(tripDays / 2), 1, 3))
  );

  // If no layer was picked and this is a longer trip, tuck in a just-in-case piece.
  if (!layer && tripDays >= 4 && (byCat.outerwear || []).length) {
    const extraLayer = pickOne(["outerwear"]);
    if (extraLayer) add("layers", "Layers", [extraLayer]);
  }

  const total = groups.reduce((n, g) => n + g.items.length, 0);
  return { days: tripDays, groups, total };
}
