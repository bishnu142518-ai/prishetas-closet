/* ============================================================
   app.js — Prisheta's Closet
   Screens, forms, outfit suggestions, cloud sync, PWA install.
   ============================================================ */
import * as db from "./db.js";
import { Cloud } from "./cloud.js";
import {
  COLORS, COLOR_KEYS, CATEGORIES, PATTERNS, SEASONS, FORMALITY, OCCASIONS,
  suggestLook, seededRandom, buildPackingPlan,
} from "./engine.js";

/* ---------------- state ---------------- */
const state = {
  items: [],
  outfits: [],
  history: [],
  screen: "home",
  closetFilter: "all",
  closetSearch: "",
  looksFilter: "all",
  currentLook: null, // { occasion, result, mode, outfitId }
  syncStatus: "idle",
  syncError: "",
  deferredPrompt: null,
  weather: null,
  weatherBusy: false,
  packDays: 4,
  packPlan: null,
  packChecked: new Set(),
};

const photoCache = new Map(); // itemId -> dataUrl | null
let syncTimer = null;

/* ---------------- tiny helpers ---------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = (p) => `${p}_${crypto.randomUUID ? crypto.randomUUID() : Date.now() + Math.random()}`;
const now = () => Date.now();

/* ---------------- occasions ---------------- */
function allOccasions() {
  return [...OCCASIONS, ...((Cloud.settings.customOccasions || []))];
}
function getOccasion(id) {
  return allOccasions().find((o) => o.id === id) || OCCASIONS[0];
}

/* ---------------- weather ---------------- */
const weatherMeta = (code, isDay = 1) => {
  const n = Number(code);
  if (n === 0) return { kind: isDay ? "sun" : "moon", label: isDay ? "Clear skies" : "Clear night" };
  if (n === 1) return { kind: isDay ? "sun" : "moon", label: isDay ? "Almost clear" : "Almost clear" };
  if (n === 2) return { kind: "cloud", label: "Partly cloudy" };
  if (n === 3) return { kind: "cloud", label: "Overcast" };
  if (n === 45 || n === 48) return { kind: "cloud", label: "Foggy" };
  if ([51, 53, 55, 56, 57].includes(n)) return { kind: "rain", label: "A little drizzle" };
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(n)) return { kind: "rain", label: "Rainy" };
  if ([71, 73, 75, 77, 85, 86].includes(n)) return { kind: "snow", label: "Snowy" };
  if ([95, 96, 99].includes(n)) return { kind: "rain", label: "Thunderstorms" };
  return { kind: isDay ? "sun" : "moon", label: "Fair weather" };
};

const weatherIcon = (kind) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${kind === "moon" ? "moon" : kind}"/></svg>`;

function weatherAdvice(wx) {
  const meta = weatherMeta(wx.code, wx.isDay);
  if (meta.kind === "snow") return "Warm layers, knitwear and closed shoes today.";
  if (meta.kind === "rain") return "A light layer and shoes that can take the rain.";
  if (wx.temp >= 30) return "Breathable pieces and the lightest layer you own.";
  if (wx.temp >= 24) return "Easy, airy pieces — a light layer for evening.";
  if (wx.temp <= 12) return "Warmth first: layers, long sleeves and closed shoes.";
  if (wx.temp <= 18) return "Soft layers and a closed shoe feel right today.";
  return "Mild and easy — almost everything in the closet works.";
}

function weatherSeason(wx) {
  if (!wx) return null;
  const meta = weatherMeta(wx.code, wx.isDay);
  if (wx.temp >= 29) return "summer";
  if (wx.temp <= 14) return "winter";
  if (meta.kind === "rain" && wx.temp <= 22) return "monsoon";
  return null;
}

function activeSeason() {
  const s = Cloud.settings;
  if (s.weatherAware !== false && state.weather) {
    return weatherSeason(state.weather) || s.season || "all";
  }
  return s.season || "all";
}

function toast(msg, ms = 2600) {
  const root = $("#toast-root");
  root.innerHTML = `<div class="toast">${esc(msg)}</div>`;
  root.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => root.classList.remove("show"), ms);
}

/* ---------------- photos ---------------- */
async function compressImage(file, maxSide = 1100, quality = 0.82) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    bmp = await new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Image failed to load")); };
      img.src = url;
    });
  }
  const w = bmp.width, h = bmp.height;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", quality);
}

async function getPhotoSrc(item) {
  if (!item) return null;
  if (photoCache.has(item.id)) return photoCache.get(item.id) || item.photoUrl || null;
  try {
    const row = await db.getPhoto(item.id);
    const src = row?.dataUrl || null;
    photoCache.set(item.id, src);
    return src || item.photoUrl || null;
  } catch {
    return item.photoUrl || null;
  }
}

function photoBox(item, cls = "") {
  const glyph = item ? CATEGORIES[item.category]?.label || "Piece" : "Piece";
  return `
    <div class="photo ${cls}">
      <svg class="photo-ph" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-hanger"/></svg>
      ${item?.laundry ? `<span class="wash-badge">In the wash</span>` : ""}
      <img alt="${esc(item?.name || glyph)}" data-photo="${esc(item?.id || "")}">
    </div>`;
}

async function hydratePhotos(root) {
  for (const img of $$("img[data-photo]", root)) {
    const id = img.dataset.photo;
    const item = state.items.find((i) => i.id === id) || state.outfits.find((o) => o.id === id);
    const src = item ? await getPhotoSrc(item) : null;
    if (src) {
      img.src = src;
      img.classList.add("loaded");
    }
  }
}

/* ---------------- data ops ---------------- */
async function persistItem(item) {
  item.updatedAt = now();
  await db.put("items", item);
  const idx = state.items.findIndex((i) => i.id === item.id);
  if (idx >= 0) state.items[idx] = item;
  else state.items.push(item);
  scheduleSync();
}

async function deleteItem(item) {
  await db.remove("items", item.id);
  await db.delPhoto(item.id).catch(() => {});
  photoCache.delete(item.id);
  state.items = state.items.filter((i) => i.id !== item.id);
  Cloud.settings.tombstones = [
    ...(Cloud.settings.tombstones || []),
    { type: "items", id: item.id, at: now() },
  ];
  await Cloud.saveSettings();
  if (item.photoUrl) Cloud.deletePhoto(item.photoUrl).catch(() => {});
  scheduleSync();
}

async function saveOutfit(occId, itemIds) {
  const outfit = { id: uid("lk"), occasion: occId, itemIds, createdAt: now(), updatedAt: now() };
  state.outfits.push(outfit);
  await db.put("outfits", outfit);
  scheduleSync();
  return outfit;
}

async function wearLook(occId, itemIds) {
  const entry = { id: uid("hr"), occasion: occId, itemIds, at: now() };
  state.history.push(entry);
  await db.put("history", entry);
  for (const id of itemIds) {
    const item = state.items.find((i) => i.id === id);
    if (item) {
      item.wearCount = (item.wearCount || 0) + 1;
      item.lastWorn = now();
      item.updatedAt = now();
      await db.put("items", item);
    }
  }
}

/* ---------------- cloud sync ---------------- */
function scheduleSync() {
  if (!Cloud.authed) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(doSync, 1800);
}

async function doSync() {
  if (!Cloud.authed) return;
  state.syncStatus = "syncing";
  if (state.screen === "settings") render();
  try {
    // upload any photos that only exist locally
    for (const item of state.items) {
      if (!item.photoUrl) {
        const row = await db.getPhoto(item.id);
        if (row?.dataUrl) {
          item.photoUrl = await Cloud.uploadPhoto(item.id, row.dataUrl);
          item.updatedAt = now();
          await db.put("items", item);
        }
      }
    }
    const merged = await Cloud.sync({ localItems: state.items, localOutfits: state.outfits });
    state.items = merged.items;
    state.outfits = merged.outfits;
    await db.putMany("items", state.items);
    await db.putMany("outfits", state.outfits);
    state.syncStatus = "ok";
    state.syncError = "";
  } catch (err) {
    state.syncStatus = "error";
    state.syncError = err.message || "Sync failed";
  }
  if (state.screen === "settings") render();
}

/* ---------------- look computation ---------------- */
function computeLook(occId, opts = {}) {
  const occ = getOccasion(occId);
  const s = Cloud.settings;
  const pool = state.items.filter((i) => !i.laundry);
  const result = suggestLook({
    occasion: occ,
    items: pool,
    profile: {
      season: activeSeason(),
      favoriteColors: s.favoriteColors,
      avoidColors: s.avoidColors,
    },
    history: state.history,
    exclude: opts.exclude,
    rng: opts.seed ? seededRandom(opts.seed) : Math.random,
  });
  return { occasion: occ, ...result };
}

/* ---------------- router ---------------- */
const TABS = ["home", "occasions", "closet", "looks", "settings"];

function go(screen) {
  state.screen = screen;
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === screen));
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function render() {
  const root = $("#screen");
  const views = {
    home: renderHome,
    occasions: renderOccasions,
    closet: renderCloset,
    looks: renderLooks,
    settings: renderSettings,
  };
  let html = (views[state.screen] || renderHome)();

  // A quiet note for the anniversary days — the app was made as a gift.
  const today = new Date();
  const anniversaryDays =
    today.getMonth() === 10 && [23, 24, 25].includes(today.getDate());
  if (state.screen === "home" && anniversaryDays) {
    const note = `
      <aside class="anniversary">
        <span class="anniv-star" aria-hidden="true">✦</span>
        <p><b>Happy 2nd anniversary, my love.</b>
        Two years of you — and a wardrobe for every day ahead.</p>
      </aside>`;
    html = html.replace("</section>", `</section>${note}`);
  }

  root.innerHTML = html;
  root.classList.remove("enter");
  void root.offsetWidth;
  root.classList.add("enter");
  hydratePhotos(root);
}

/* ---------------- screen: home ---------------- */
function greeting() {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

function todayOccasion() {
  const d = new Date();
  const dayIndex = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 86400000);
  return OCCASIONS[dayIndex % OCCASIONS.length];
}

function renderWeatherCard() {
  if (Cloud.settings.weatherAware === false) return "";

  if (state.weatherBusy) {
    return `
      <div class="wx-card">
        <span class="wx-icon">${weatherIcon("sun")}</span>
        <div class="wx-copy"><b>Checking the sky…</b><span>Reading the weather where she is.</span></div>
      </div>`;
  }

  const wx = state.weather;
  if (!wx) {
    return `
      <button class="wx-card wx-enable" data-act="enable-weather">
        <span class="wx-icon">${weatherIcon("sun")}</span>
        <div class="wx-copy">
          <b>Dress for today's weather</b>
          <span>Tap to use her location — it stays on this device.</span>
        </div>
        <span class="occ-arrow">→</span>
      </button>`;
  }

  const meta = weatherMeta(wx.code, wx.isDay);
  return `
    <div class="wx-card">
      <span class="wx-icon">${weatherIcon(meta.kind)}</span>
      <div class="wx-copy">
        <b>${wx.temp}° · ${esc(meta.label)}</b>
        <span>${esc(weatherAdvice(wx))}</span>
      </div>
      <button class="icon-btn wx-refresh" data-act="refresh-weather" aria-label="Refresh weather">↻</button>
    </div>`;
}

function renderHome() {
  const s = Cloud.settings;
  const name = s.name || "Prisheta";
  const dateStr = new Intl.DateTimeFormat("en", {
    weekday: "long", day: "numeric", month: "long",
  }).format(new Date());
  const empty = state.items.length === 0;
  const occ = todayOccasion();
  const look = empty ? null : computeLook(occ.id, { seed: `daily-${new Date().toDateString()}-${name}` });
  const savedCount = state.outfits.length;
  const weatherCard = renderWeatherCard();

  if (empty) {
    return `
      <section class="hero">
        <p class="eyebrow">${esc(dateStr)}</p>
        <h1 class="display">${greeting()},<br><em>${esc(name)}</em></h1>
      </section>
      ${weatherCard}
      <div class="card empty-state">
        <div class="empty-mark"><img src="icons/icon-192.png" alt=""></div>
        <h2 class="serif">Your wardrobe awaits</h2>
        <p class="muted">Add the first few pieces and the stylist starts working — photos, colours, the lot.</p>
        <button class="btn-gold" data-act="add-item">+ Add your first piece</button>
        <button class="btn-ghost" data-act="how">How this works</button>
      </div>`;
  }

  if (!look || look.needItems) {
    const allWashing = state.items.every((i) => i.laundry);
    return `
      <section class="hero">
        <p class="eyebrow">${esc(dateStr)}</p>
        <h1 class="display">${greeting()},<br><em>${esc(name)}</em></h1>
      </section>
      ${weatherCard}
      <div class="card empty-state">
        <h2 class="serif">${allWashing ? "Everything's in the wash" : "The stylist needs a little more"}</h2>
        <p class="muted">${allWashing
          ? "Mark a few pieces clean and the closet will start styling again."
          : "Add a top, bottom, dress or saree — then a full look can be built."}</p>
        <button class="btn-gold" data-act="tab" data-tab="closet">Open the closet</button>
      </div>`;
  }

  const thumbs = look.items.slice(0, 4);
  return `
    <section class="hero">
      <p class="eyebrow">${esc(dateStr)}</p>
      <h1 class="display">${greeting()},<br><em>${esc(name)}</em></h1>
      <p class="muted">Your closet has ${state.items.length} piece${state.items.length > 1 ? "s" : ""} ready to be styled.</p>
    </section>

    ${weatherCard}

    <article class="card feature" data-act="open-daily" data-occ="${occ.id}">
      <div class="feature-top">
        <span class="chip chip-gold">${esc(occ.label)}</span>
        <span class="dim">Look of the day</span>
      </div>
      <div class="feature-strip">
        ${thumbs.map((it) => `<div class="strip-cell">${photoBox(it)}</div>`).join("")}
        <div class="strip-cell strip-more"><span class="serif">${look.items.length}</span><small>pieces</small></div>
      </div>
      <div class="feature-foot">
        <div>
          <p class="serif feature-title">${esc(occ.tagline)}</p>
          <p class="dim">${look.reasons[0] ? esc(look.reasons[0]) : "Styled by the occasion engine."}</p>
        </div>
        <button class="btn-gold btn-sm">View look</button>
      </div>
    </article>

    <div class="ornament"><span></span><i>✦</i><span></span></div>

    <h2 class="section-title">Style by occasion</h2>
    <div class="occ-chips">
      ${allOccasions().map((o) => `
        <button class="occ-chip" data-act="open-occasion" data-occ="${esc(o.id)}">
          <span class="occ-n">${esc(o.n || "✦")}</span>
          <span class="occ-l">${esc(o.label)}</span>
        </button>`).join("")}
    </div>

    <div class="stats">
      <div class="stat"><b>${state.items.length}</b><span>pieces</span></div>
      <div class="stat"><b>${savedCount}</b><span>saved looks</span></div>
      <div class="stat"><b>${state.history.length}</b><span>wears logged</span></div>
    </div>

    <blockquote class="quote">
      <p>“Style is a way to say who you are without speaking.”</p>
      <cite>— Rachel Zoe</cite>
    </blockquote>`;
}

/* ---------------- screen: occasions ---------------- */
function renderOccasions() {
  const occasions = allOccasions();
  return `
    <section class="hero">
      <p class="eyebrow">The edit</p>
      <h1 class="display">Dress for the <em>moment</em></h1>
      <p class="muted">Pick an occasion — the closet does the rest, and it never repeats itself.</p>
      <button class="btn-gold" data-act="surprise">✦ Surprise me</button>
    </section>

    <div class="occ-list">
      ${occasions.map((o) => {
        const custom = o.custom === true;
        const ready = state.items.filter(
          (i) => !i.laundry && (!i.occasions?.length || i.occasions.includes(o.id))
        ).length;
        return `
        <div class="occ-row">
          <button class="card occ-card" data-act="open-occasion" data-occ="${esc(o.id)}">
            <span class="occ-num serif">${esc(o.n || "✦")}</span>
            <span class="occ-body">
              <span class="occ-name serif">${esc(o.label)}</span>
              <span class="dim">${esc(o.tagline)}</span>
              <span class="occ-count">${ready} piece${ready === 1 ? "" : "s"} ready</span>
              ${custom ? `<span class="occ-badge">Her own occasion</span>` : ""}
            </span>
            <span class="occ-arrow">→</span>
          </button>
          ${custom ? `<button class="occ-del" data-act="del-occasion" data-id="${esc(o.id)}" aria-label="Delete ${esc(o.label)}">✕</button>` : ""}
        </div>`;
      }).join("")}
      <button class="card occ-add" data-act="new-occasion">
        <span class="plus">+</span>
        <span>Create an occasion</span>
      </button>
    </div>

    <button class="card pack-cta" data-act="packing">
      <span class="pack-cta-icon">✈</span>
      <span class="pack-cta-copy">
        <b class="serif">Packing assistant</b>
        <span class="dim">Tell it how many days — it builds a tidy checklist from her closet.</span>
      </span>
      <span class="occ-arrow">→</span>
    </button>`;
}

/* ---------------- screen: closet ---------------- */
const FILTERS = [
  { id: "all", label: "All" },
  { id: "tops", label: "Tops", cats: ["top", "ethnic_top"] },
  { id: "bottoms", label: "Bottoms", cats: ["bottom", "ethnic_bottom"] },
  { id: "dresses", label: "Dresses", cats: ["dress", "saree"] },
  { id: "layers", label: "Layers", cats: ["outerwear"] },
  { id: "shoes", label: "Shoes", cats: ["footwear"] },
  { id: "bags", label: "Bags", cats: ["bag"] },
  { id: "extras", label: "Accessories", cats: ["accessory"] },
  { id: "laundry", label: "Laundry", laundry: true },
];

function filteredItems() {
  const f = FILTERS.find((x) => x.id === state.closetFilter);
  const q = state.closetSearch.trim().toLowerCase();
  return state.items.filter((i) => {
    if (f?.laundry) {
      if (!i.laundry) return false;
    } else if (f?.cats && !f.cats.includes(i.category)) {
      return false;
    }
    if (!q) return true;
    return (
      (i.name || "").toLowerCase().includes(q) ||
      (i.tags || []).some((t) => t.toLowerCase().includes(q)) ||
      (i.colors || []).some((c) => (COLORS[c]?.label || c).toLowerCase().includes(q))
    );
  });
}

function itemCard(item) {
  const dots = FORMALITY.map(
    (f) => `<i class="dot ${item.formality >= f.v ? "on" : ""}"></i>`
  ).join("");
  const colors = (item.colors || []).slice(0, 4)
    .map((c) => `<i class="sw" style="background:${COLORS[c]?.hex || "#555"}" title="${esc(COLORS[c]?.label || c)}"></i>`)
    .join("");
  return `
    <button class="card item-card" data-act="open-item" data-id="${esc(item.id)}">
      ${photoBox(item)}
      <span class="item-meta">
        <span class="item-name">${esc(item.name || CATEGORIES[item.category]?.label)}</span>
        <span class="dim">${esc(CATEGORIES[item.category]?.label || "")}</span>
        <span class="item-row">${dots}${colors}</span>
      </span>
    </button>`;
}

function renderCloset() {
  return `
    <section class="hero hero-row">
      <div>
        <p class="eyebrow">The wardrobe</p>
        <h1 class="display">The <em>Closet</em></h1>
      </div>
      <button class="btn-gold btn-sm" data-act="add-item">+ Add</button>
    </section>

    <input class="search" type="search" placeholder="Search pieces, colours, tags…" value="${esc(state.closetSearch)}" data-act="search">

    <div class="filter-row">
      ${FILTERS.map((f) => `
        <button class="pill ${state.closetFilter === f.id ? "on" : ""}" data-act="filter" data-filter="${f.id}">${f.label}</button>
      `).join("")}
    </div>

    ${
      state.items.length === 0
        ? `<div class="card empty-state">
             <h2 class="serif">Nothing here yet</h2>
             <p class="muted">Photograph a piece, tag its colours and occasions — the stylist takes over.</p>
             <button class="btn-gold" data-act="add-item">+ Add a piece</button>
           </div>`
        : `<div id="closet-results">${closetResultsHTML()}</div>`
    }`;
}

function closetResultsHTML() {
  const list = filteredItems();
  if (!list.length) return `<p class="muted center">No pieces match that filter.</p>`;
  return `<div class="grid">${list.map(itemCard).join("")}</div>`;
}

/* ---------------- screen: looks ---------------- */
function recentHistory() {
  const seen = new Set();
  const out = [];
  const sorted = [...state.history].sort((a, b) => (b.at || 0) - (a.at || 0));
  for (const h of sorted) {
    const items = (h.itemIds || [])
      .map((id) => state.items.find((i) => i.id === id))
      .filter(Boolean);
    if (!items.length) continue;
    const signature = items.map((i) => i.id).sort().join("|");
    if (seen.has(signature)) continue;
    seen.add(signature);
    out.push({ ...h, items });
    if (out.length >= 4) break;
  }
  return out;
}

function renderLooks() {
  const sorted = [...state.outfits].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const loved = sorted.filter((o) => o.loved);
  const list = state.looksFilter === "loved" ? loved : sorted;
  const recent = recentHistory();

  const tabs = sorted.length
    ? `<div class="look-tabs">
         <button class="pill ${state.looksFilter === "all" ? "on" : ""}" data-act="looks-filter" data-filter="all">All ${sorted.length}</button>
         <button class="pill ${state.looksFilter === "loved" ? "on" : ""}" data-act="looks-filter" data-filter="loved">♥ Loved ${loved.length}</button>
       </div>`
    : "";

  let body;
  if (!sorted.length) {
    body = `
      <div class="card empty-state">
        <h2 class="serif">No looks saved yet</h2>
        <p class="muted">When a suggestion feels right, hit “Save look” — it lands here for later.</p>
        <button class="btn-gold" data-act="tab" data-tab="occasions">Browse occasions</button>
      </div>`;
  } else if (!list.length) {
    body = `
      <div class="card empty-state">
        <h2 class="serif">Nothing loved yet</h2>
        <p class="muted">Tap the heart on a saved look and it will wait for you here.</p>
        <button class="btn-ghost" data-act="looks-filter" data-filter="all">See all saved looks</button>
      </div>`;
  } else {
    body = `
      <div class="looks-list">
        ${list.map((o) => {
          const occ = getOccasion(o.occasion);
          const items = o.itemIds.map((id) => state.items.find((i) => i.id === id)).filter(Boolean);
          const date = new Intl.DateTimeFormat("en", { day: "numeric", month: "short" }).format(o.createdAt);
          return `
          <article class="card look-card" data-act="open-saved" data-id="${esc(o.id)}">
            <div class="look-thumbs">
              ${items.slice(0, 4).map((it) => `<div class="lt">${photoBox(it)}</div>`).join("")}
            </div>
            <div class="look-info">
              <div class="look-meta">
                <span class="chip chip-gold">${esc(occ.label)}</span>
                <button class="heart-btn ${o.loved ? "on" : ""}" data-act="love-saved" data-id="${esc(o.id)}"
                  aria-label="${o.loved ? "Remove from loved looks" : "Love this look"}" aria-pressed="${o.loved ? "true" : "false"}">${o.loved ? "♥" : "♡"}</button>
              </div>
              <p class="serif">${items.length} pieces · saved ${esc(date)}</p>
              <span class="dim">Tap to view</span>
            </div>
            <button class="del" data-act="del-saved" data-id="${esc(o.id)}" aria-label="Delete look">✕</button>
          </article>`;
        }).join("")}
      </div>`;
  }

  const recentBlock = recent.length
    ? `<section class="recent">
         <h2 class="section-title">Recently worn</h2>
         <div class="recent-list">
           ${recent.map((h) => {
             const occ = getOccasion(h.occasion);
             const d = new Date(h.at || Date.now());
             const day = new Intl.DateTimeFormat("en", { day: "numeric" }).format(d);
             const month = new Intl.DateTimeFormat("en", { month: "short" }).format(d);
             return `
             <article class="card recent-card" data-act="open-worn" data-hid="${esc(h.id)}">
               <span class="recent-date"><b>${esc(day)}</b><span>${esc(month)}</span></span>
               <span class="recent-thumbs">
                 ${h.items.slice(0, 3).map((it) => `<span class="lt">${photoBox(it)}</span>`).join("")}
               </span>
               <span class="recent-info">
                 <b>${esc(occ.label)}</b>
                 <span>${h.items.length} pieces</span>
               </span>
               <span class="recent-again">Again</span>
             </article>`;
           }).join("")}
         </div>
       </section>`
    : "";

  return `
    <section class="hero">
      <p class="eyebrow">Saved</p>
      <h1 class="display">Your <em>looks</em></h1>
      <p class="muted">${sorted.length} outfit${sorted.length === 1 ? "" : "s"} kept for later${loved.length ? ` · ${loved.length} loved` : ""}.</p>
    </section>
    ${tabs}
    ${body}
    ${recentBlock}`;
}

/* ---------------- screen: settings ---------------- */
function colorChips(keys, selected, act) {
  return keys
    .map((k) => {
      const on = selected.includes(k);
      return `<button class="sw-chip ${on ? "on" : ""}" data-act="${act}" data-color="${k}">
        <i class="sw" style="background:${COLORS[k].hex}"></i>${esc(COLORS[k].label)}
      </button>`;
    })
    .join("");
}

function renderSettings() {
  const s = Cloud.settings;
  const cloud = s.cloud || {};
  const session = s.session;
  const statusMap = {
    idle: ["Local only", "pill-dim"],
    syncing: ["Syncing…", "pill-gold"],
    ok: ["Up to date", "pill-ok"],
    error: [`Sync error`, "pill-err"],
  };
  const [statusText, statusClass] = statusMap[state.syncStatus] || statusMap.idle;

  const cloudBody = !Cloud.configured
    ? `
      <p class="muted">Back the wardrobe up so it follows her to any device. Create a free
      <b>Supabase</b> project, run <a href="sql/schema.sql" target="_blank" rel="noopener"><code>sql/schema.sql</code></a> once, then paste the keys:</p>
      <label class="field"><span>Project URL</span>
        <input id="cf-url" type="url" inputmode="url" placeholder="https://xxxx.supabase.co" value="${esc(cloud.url || "")}"></label>
      <label class="field"><span>Anon public key</span>
        <input id="cf-key" type="text" placeholder="eyJhbGciOi…" value="${esc(cloud.key || "")}"></label>
      <button class="btn-gold" data-act="cloud-save">Enable cloud sync</button>
      <details class="help">
        <summary>Set up Supabase in 5 steps</summary>
        <ol>
          <li>Go to <b>supabase.com</b> → sign in → <b>New project</b> (free tier is plenty).</li>
          <li>Open <b>SQL Editor</b>, paste the contents of <a href="sql/schema.sql" target="_blank" rel="noopener"><code>sql/schema.sql</code></a>, press <b>Run</b>.</li>
          <li>Go to <b>Project Settings → API</b> and copy the <b>Project URL</b> and <b>anon public</b> key.</li>
          <li>Paste them above and tap <b>Enable cloud sync</b>.</li>
          <li>Optional: <b>Authentication → Providers → Email</b> → turn <b>off</b> “Confirm email”
              so sign-in works instantly.</li>
        </ol>
      </details>`
    : !session
    ? `
      <p class="muted">Connected to <b>${esc(cloud.url)}</b>. Who's syncing?</p>
      <label class="field"><span>Email</span><input id="au-email" type="email" placeholder="her@email.com"></label>
      <label class="field"><span>Password</span><input id="au-pass" type="password" placeholder="••••••••"></label>
      <div class="row-2">
        <button class="btn-gold" data-act="auth-in">Sign in</button>
        <button class="btn-ghost" data-act="auth-up">Create account</button>
      </div>
      <button class="btn-ghost" data-act="auth-anon">Continue without email</button>
      <button class="btn-text" data-act="cloud-clear">Disconnect cloud</button>`
    : `
      <div class="sync-head">
        <span class="pill ${statusClass}">${esc(statusText)}</span>
        <span class="dim">${esc(session.email || "private session")}</span>
      </div>
      ${state.syncStatus === "error" ? `<p class="err">${esc(state.syncError)}</p>` : ""}
      <div class="row-2">
        <button class="btn-gold" data-act="sync-now">Sync now</button>
        <button class="btn-ghost" data-act="auth-out">Sign out</button>
      </div>
      <button class="btn-text" data-act="cloud-clear">Disconnect cloud</button>`;

  return `
    <section class="hero">
      <p class="eyebrow">Preferences</p>
      <h1 class="display">Settings</h1>
    </section>

    <div class="card">
      <h3 class="card-title serif">Her profile</h3>
      <label class="field"><span>Name</span>
        <input id="st-name" type="text" value="${esc(s.name)}" placeholder="Prisheta"></label>
      <div class="field"><span>Season right now</span>
        <div class="chips">
          ${SEASONS.map((sn) => `
            <button class="pill ${s.season === sn ? "on" : ""}" data-act="season" data-value="${sn}">
              ${sn === "all" ? "No preference" : sn[0].toUpperCase() + sn.slice(1)}
            </button>`).join("")}
        </div>
      </div>
      <label class="switch">
        <input type="checkbox" id="st-weather" ${s.weatherAware !== false ? "checked" : ""}>
        <span class="track"><span class="thumb"></span></span>
        <span>Weather-aware styling</span>
      </label>
      <div class="row-2">
        <button class="btn-ghost" data-act="enable-weather">${state.weather ? "Refresh location" : "Use my location"}</button>
        <button class="btn-ghost" data-act="clear-weather" ${state.weather ? "" : "disabled"}>Forget location</button>
      </div>
      <p class="dim setting-note">${
        state.weather
          ? `Now: ${state.weather.temp}° · ${esc(weatherMeta(state.weather.code, state.weather.isDay).label)}. Suggestions adjust to the day.`
          : "Share her location once and outfits will lean warm, cool or rain-ready. It never leaves this device."
      }</p>
      <div class="field" style="margin-top:18px"><span>Favourite colours</span>
        <div class="chips">${colorChips(COLOR_KEYS, s.favoriteColors || [], "fav-color")}</div>
      </div>
      <div class="field"><span>Avoid these colours</span>
        <div class="chips">${colorChips(COLOR_KEYS, s.avoidColors || [], "avoid-color")}</div>
      </div>
      <button class="btn-gold" data-act="save-profile">Save profile</button>
    </div>

    <div class="card">
      <h3 class="card-title serif">Cloud wardrobe</h3>
      ${cloudBody}
    </div>

    <div class="card">
      <h3 class="card-title serif">Your data</h3>
      <div class="row-2">
        <button class="btn-ghost" data-act="export">Export backup</button>
        <button class="btn-ghost" data-act="import">Import backup</button>
      </div>
      <input id="import-file" type="file" accept="application/json" hidden>
      <button class="btn-text danger" data-act="clear-all">Clear the whole wardrobe</button>
    </div>

    <div class="card">
      <h3 class="card-title serif">The app</h3>
      <div class="row-2">
        <button class="btn-gold" data-act="install">Install on phone</button>
        <button class="btn-ghost" data-act="how">How it works</button>
      </div>
      <p class="dim center">Prisheta's Closet · v1.1 · works offline</p>
    </div>`;
}

/* ---------------- sheets ---------------- */
function openSheet(html, cls = "") {
  const root = $("#overlay-root");
  root.innerHTML = `<div class="backdrop" data-act="close-sheet"></div><div class="sheet ${cls}">${html}</div>`;
  root.classList.add("open");
  document.body.classList.add("locked");
  hydratePhotos(root);
}
function closeSheet() {
  const root = $("#overlay-root");
  root.classList.remove("open");
  document.body.classList.remove("locked");
  setTimeout(() => (root.innerHTML = ""), 260);
}

/* ---------------- look sheet ---------------- */
function openLook(result, mode = "fresh", extra = {}) {
  state.currentLook = { result, mode, ...extra };
  const root = $("#overlay-root");
  root.innerHTML = `<div class="backdrop" data-act="close-sheet"></div>
    <div class="sheet sheet-full" id="look-sheet">${lookHTML(result, mode)}</div>`;
  root.classList.add("open");
  document.body.classList.add("locked");
  hydratePhotos(root);
}

function lookHTML(r, mode) {
  if (r.needItems) {
    const allWashing = state.items.length > 0 && state.items.every((i) => i.laundry);
    return `
      <header class="sheet-head"><button class="x" data-act="close-sheet">✕</button></header>
      <div class="empty-state">
        <h2 class="serif">${allWashing ? "Everything's in the wash" : "Not enough to work with"}</h2>
        <p class="muted">${allWashing
          ? "Mark a few pieces clean and the stylist can build a look again."
          : "Add at least a top, bottom or dress — then the stylist can build looks."}</p>
        <button class="btn-gold" data-act="tab" data-tab="closet">Open the closet</button>
      </div>`;
  }
  const occ = r.occasion;
  const items = r.items || [];
  const hero = items[0] || null;
  const side = items.slice(1, 4);
  const palette = (r.palette || []).map(
    (c) => `<i class="sw lg" style="background:${COLORS[c]?.hex || "#555"}" title="${esc(COLORS[c]?.label || c)}"></i>`
  ).join("");
  const saved = mode === "saved";
  const archive = mode === "archive";
  const currentOutfit = state.currentLook?.outfitId
    ? state.outfits.find((o) => o.id === state.currentLook.outfitId)
    : null;
  const isLoved = Boolean(currentOutfit?.loved);
  const wx = Cloud.settings.weatherAware !== false ? state.weather : null;
  const wxMeta = wx ? weatherMeta(wx.code, wx.isDay) : null;
  const wxSeason = wx ? weatherSeason(wx) : null;
  const seasonText = (wxSeason || Cloud.settings.season || "all");

  const sideCells = side.length
    ? side.map((it) => `<div class="side-cell">${photoBox(it)}</div>`).join("")
    : `<div class="side-cell side-orn"><span class="serif">✦</span></div>`;

  return `
    <header class="sheet-head sticky">
      <button class="x" data-act="close-sheet">✕</button>
      <div class="sheet-titles">
        <p class="eyebrow">${saved ? "Saved look" : archive ? "Worn before" : "Suggested for you"}</p>
        <h2 class="serif">${esc(occ.label)}</h2>
      </div>
      <span class="dim">${items.length} pcs</span>
    </header>

    ${
      wx
        ? `<div class="wx-line">${weatherIcon(wxMeta.kind)}<span>${wx.temp}° · ${esc(wxMeta.label)} — styling for ${seasonText === "all" ? "all-season" : esc(seasonText)} weather.</span></div>`
        : ""
    }

    <div class="look-grid">
      <div class="look-hero">${photoBox(hero)}</div>
      <div class="look-side">${sideCells}</div>
    </div>

    <div class="look-names">
      ${items.map((it) => `
        <div class="name-row" data-act="open-item" data-id="${esc(it.id)}">
          ${photoBox(it, "sm")}
          <div>
            <b>${esc(it.name || CATEGORIES[it.category]?.label)}</b>
            <span class="dim">${esc(CATEGORIES[it.category]?.label)} · ${esc(FORMALITY.find((f) => f.v === it.formality)?.label || "")}${it.laundry ? " · in the wash" : ""}</span>
          </div>
          <span class="arrow">›</span>
        </div>`).join("")}
    </div>

    <div class="palette-row">
      <span class="eyebrow">Palette</span>
      <div class="palette">${palette || `<span class="dim">no colours tagged</span>`}</div>
    </div>

    ${
      r.reasons?.length
        ? `<div class="card why">
             <h3 class="card-title serif">Why this works</h3>
             <ul class="why-list">${r.reasons.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
           </div>`
        : (saved || archive)
        ? `<div class="card why"><p class="dim">${saved ? "Saved" : "Worn"} ${esc(
            new Intl.DateTimeFormat("en", { day: "numeric", month: "long" }).format(r.savedAt || currentOutfit?.createdAt || now())
          )}</p></div>`
        : ""
    }

    ${r.missing?.length ? `<div class="note">${r.missing.map((m) => esc(m)).join("<br>")}</div>` : ""}

    <div class="sheet-actions">
      ${
        mode === "fresh"
          ? `<button class="btn-ghost" data-act="shuffle">↻ Another look</button>
             <button class="btn-ghost" data-act="wear">✓ I wore this</button>
             <button class="btn-gold" data-act="save-look">Save look</button>`
          : saved
          ? `<button class="btn-ghost ${isLoved ? "loved" : ""}" data-act="love-current">${isLoved ? "♥ Loved" : "♡ Love this"}</button>
             <button class="btn-ghost" data-act="wear">✓ I wore this</button>
             <button class="btn-ghost danger" data-act="del-current">Delete</button>`
          : `<button class="btn-ghost" data-act="save-look">Save look</button>
             <button class="btn-gold" data-act="wear">✓ I wore this again</button>`
      }
    </div>

    ${occ.id === "travel" ? `<div class="sheet-extra"><button class="btn-text" data-act="packing">✈ Build a packing list</button></div>` : ""}`;
}

function refreshLookSheet() {
  const el = $("#look-sheet");
  if (!el || !state.currentLook) return;
  el.innerHTML = lookHTML(state.currentLook.result, state.currentLook.mode);
  hydratePhotos(el);
}

/* ---------------- item sheet ---------------- */
function openItem(id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) return;
  const f = FORMALITY.find((x) => x.v === item.formality)?.label || "";
  const occs = (item.occasions || []).map((o) => getOccasion(o).label).join(", ") || "Anywhere";
  const colors = (item.colors || [])
    .map((c) => `<i class="sw" style="background:${COLORS[c]?.hex || "#555"}"></i>${esc(COLORS[c]?.label || c)}`)
    .join(" ");
  const last = item.lastWorn
    ? new Intl.DateTimeFormat("en", { day: "numeric", month: "short" }).format(item.lastWorn)
    : "Not yet";
  openSheet(`
    <header class="sheet-head">
      <button class="x" data-act="close-sheet">✕</button>
      <div class="sheet-titles"><p class="eyebrow">Piece</p><h2 class="serif">${esc(item.name || "Untitled")}</h2></div>
      <span></span>
    </header>
    <div class="detail-photo">${photoBox(item)}</div>
    <div class="specs">
      <div class="spec"><span>Category</span><b>${esc(CATEGORIES[item.category]?.label || "—")}</b></div>
      <div class="spec"><span>Formality</span><b>${esc(f)}</b></div>
      <div class="spec"><span>Pattern</span><b>${esc(item.pattern || "solid")}</b></div>
      <div class="spec"><span>Season</span><b>${esc(item.season === "all" || !item.season ? "All season" : item.season)}</b></div>
      <div class="spec"><span>Suits</span><b>${esc(occs)}</b></div>
      <div class="spec"><span>Colours</span><b class="sw-line">${colors || "—"}</b></div>
      <div class="spec"><span>Worn</span><b>${item.wearCount || 0} time${(item.wearCount || 0) === 1 ? "" : "s"}</b></div>
      <div class="spec"><span>Last worn</span><b>${esc(last)}</b></div>
      <div class="spec"><span>Laundry</span><b>${item.laundry ? "In the wash" : "Ready to wear"}</b></div>
    </div>
    <div class="sheet-actions">
      <button class="btn-ghost" data-act="toggle-laundry" data-id="${esc(item.id)}">${item.laundry ? "Mark clean" : "Send to laundry"}</button>
      <button class="btn-ghost danger" data-act="del-item" data-id="${esc(item.id)}">Delete</button>
      <button class="btn-gold" data-act="edit-item" data-id="${esc(item.id)}">Edit</button>
    </div>`);
}

/* ---------------- add / edit form ---------------- */
function openItemForm(editId = null) {
  const item = editId ? state.items.find((i) => i.id === editId) : null;
  const v = item || {
    name: "", category: "top", colors: [], formality: 2, pattern: "solid",
    season: "all", occasions: [], tags: [], laundry: false,
  };
  const photo = item ? photoCache.get(item.id) || item.photoUrl : null;

  openSheet(
    `
    <header class="sheet-head sticky">
      <button class="x" data-act="close-sheet">✕</button>
      <div class="sheet-titles"><p class="eyebrow">${item ? "Edit" : "New piece"}</p>
      <h2 class="serif">${item ? "Update it" : "Add to closet"}</h2></div>
      <span></span>
    </header>

    <div class="photo-drop ${photo ? "has" : ""}" id="photo-drop">
      ${photo ? `<img src="${photo}" alt="">` : `
        <svg viewBox="0 0 24 24"><use href="#i-camera"/></svg>
        <p><b>Tap to photograph</b><br><small>or choose from the gallery</small></p>`}
      <input type="file" id="photo-input" accept="image/*" capture="environment" hidden>
    </div>
    <button class="btn-text" id="photo-clear" ${photo ? "" : "hidden"}>Remove photo</button>

    <label class="field"><span>Name</span>
      <input id="f-name" type="text" placeholder="e.g. Black silk top" value="${esc(v.name)}"></label>

    <div class="field"><span>Category</span>
      <div class="chips" id="f-category">
        ${Object.entries(CATEGORIES).map(([k, c]) => `
          <button class="pill ${v.category === k ? "on" : ""}" data-value="${k}">${c.label}</button>`).join("")}
      </div>
    </div>

    <div class="field"><span>Colours <small class="dim">— pick all that apply</small></span>
      <div class="chips" id="f-colors">
        ${COLOR_KEYS.map((k) => `
          <button class="sw-chip ${v.colors.includes(k) ? "on" : ""}" data-value="${k}">
            <i class="sw" style="background:${COLORS[k].hex}"></i>${COLORS[k].label}
          </button>`).join("")}
      </div>
    </div>

    <div class="field"><span>Formality</span>
      <div class="segmented" id="f-formality">
        ${FORMALITY.map((f) => `
          <button class="${v.formality === f.v ? "on" : ""}" data-value="${f.v}" title="${f.label}">
            <i class="dot ${v.formality >= f.v ? "on" : ""}"></i>${f.v}
          </button>`).join("")}
      </div>
      <p class="dim" id="f-formality-label">${esc(FORMALITY.find((f) => f.v === v.formality)?.label || "")}</p>
    </div>

    <div class="field"><span>Pattern</span>
      <div class="chips" id="f-pattern">
        ${PATTERNS.map((p) => `<button class="pill ${v.pattern === p ? "on" : ""}" data-value="${p}">${p}</button>`).join("")}
      </div>
    </div>

    <div class="field"><span>Season</span>
      <div class="chips" id="f-season">
        ${SEASONS.map((s) => `
          <button class="pill ${v.season === s ? "on" : ""}" data-value="${s}">
            ${s === "all" ? "All season" : s[0].toUpperCase() + s.slice(1)}
          </button>`).join("")}
      </div>
    </div>

    <div class="field"><span>Suits these occasions</span>
      <div class="chips" id="f-occasions">
        ${allOccasions().map((o) => `
          <button class="pill ${(v.occasions || []).includes(o.id) ? "on" : ""}" data-value="${esc(o.id)}">${esc(o.label)}</button>`).join("")}
      </div>
      <p class="dim">Leave empty and the stylist decides — or lock it to the moments it shines.</p>
    </div>

    <label class="field"><span>Tags <small class="dim">— optional, comma separated</small></span>
      <input id="f-tags" type="text" placeholder="comfy, date night, gold jewellery" value="${esc((v.tags || []).join(", "))}"></label>

    <div class="sheet-actions">
      <button class="btn-ghost" data-act="close-sheet">Cancel</button>
      <button class="btn-gold" id="f-save">${item ? "Save changes" : "Add to closet"}</button>
    </div>`,
    "sheet-form"
  );

  const sheet = $("#overlay-root .sheet");
  let photoData = photo || null;

  $("#photo-drop", sheet).addEventListener("click", () => $("#photo-input", sheet).click());
  $("#photo-input", sheet).addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      photoData = await compressImage(file);
      const drop = $("#photo-drop", sheet);
      drop.classList.add("has");
      drop.innerHTML = `<img src="${photoData}" alt="">`;
      $("#photo-clear", sheet).hidden = false;
    } catch {
      toast("Couldn't read that image — try another.");
    }
  });
  $("#photo-clear", sheet).addEventListener("click", () => {
    photoData = null;
    const drop = $("#photo-drop", sheet);
    drop.classList.remove("has");
    drop.innerHTML = `<svg viewBox="0 0 24 24"><use href="#i-camera"/></svg>
      <p><b>Tap to photograph</b><br><small>or choose from the gallery</small></p>`;
    $("#photo-clear", sheet).hidden = true;
  });

  // single-select chip groups
  const single = (id, onPick) => {
    const box = $(id, sheet);
    box.addEventListener("click", (e) => {
      const b = e.target.closest("[data-value]");
      if (!b) return;
      $$(".on", box).forEach((x) => x.classList.remove("on"));
      b.classList.add("on");
      onPick?.(b.dataset.value);
    });
  };
  single("#f-category");
  single("#f-pattern");
  single("#f-season");
  single("#f-formality", (val) => {
    $("#f-formality-label", sheet).textContent =
      FORMALITY.find((f) => f.v === Number(val))?.label || "";
    $$("#f-formality .dot", sheet).forEach(
      (d, i) => d.classList.toggle("on", i < Number(val))
    );
  });

  const multi = (id) => {
    const box = $(id, sheet);
    box.addEventListener("click", (e) => {
      const b = e.target.closest("[data-value]");
      if (!b) return;
      b.classList.toggle("on");
    });
  };
  multi("#f-colors");
  multi("#f-occasions");

  $("#f-save", sheet).addEventListener("click", async () => {
    const name = $("#f-name", sheet).value.trim() ||
      CATEGORIES[$("#f-category .on", sheet)?.dataset.value || "top"].label;
    const record = {
      id: item?.id || uid("itm"),
      name,
      category: $("#f-category .on", sheet)?.dataset.value || "top",
      colors: $$("#f-colors .on", sheet).map((b) => b.dataset.value),
      formality: Number($("#f-formality .on", sheet)?.dataset.value || 2),
      pattern: $("#f-pattern .on", sheet)?.dataset.value || "solid",
      season: $("#f-season .on", sheet)?.dataset.value || "all",
      occasions: $$("#f-occasions .on", sheet).map((b) => b.dataset.value),
      tags: $("#f-tags", sheet).value.split(",").map((t) => t.trim()).filter(Boolean),
      wearCount: item?.wearCount || 0,
      lastWorn: item?.lastWorn || null,
      laundry: item?.laundry || false,
      createdAt: item?.createdAt || now(),
      updatedAt: now(),
      photoUrl: item?.photoUrl || null,
    };

    // photo changed? clear the remote url so it re-uploads
    if (photoData !== (item ? photoCache.get(item.id) || item.photoUrl : null)) {
      if (item?.photoUrl && photoData !== item.photoUrl) record.photoUrl = null;
      if (photoData) {
        await db.setPhoto(record.id, photoData);
        photoCache.set(record.id, photoData);
      } else {
        await db.delPhoto(record.id).catch(() => {});
        photoCache.set(record.id, null);
        record.photoUrl = null;
      }
    }

    await persistItem(record);
    closeSheet();
    render();
    toast(item ? "Piece updated." : "Added to the closet ✦");
  });
}

/* ---------------- custom occasion ---------------- */
function openCustomOccasion() {
  openSheet(`
    <header class="sheet-head">
      <button class="x" data-act="close-sheet">✕</button>
      <div class="sheet-titles"><p class="eyebrow">Make it hers</p><h2 class="serif">New occasion</h2></div>
      <span></span>
    </header>
    <p class="pack-intro">Give the stylist a new kind of day — it will learn the formality and style pieces around it.</p>

    <label class="field"><span>Name</span>
      <input id="co-name" type="text" placeholder="e.g. Sunday brunch" maxlength="34"></label>

    <label class="field"><span>One-line description <small class="dim">— optional</small></span>
      <input id="co-tagline" type="text" placeholder="Easy tables, long conversations" maxlength="60"></label>

    <div class="field"><span>How dressed up?</span>
      <div class="segmented" id="co-formality">
        ${FORMALITY.map((f) => `
          <button class="${f.v === 3 ? "on" : ""}" data-value="${f.v}" title="${esc(f.label)}">
            <i class="dot ${f.v <= 3 ? "on" : ""}"></i>${f.v}
          </button>`).join("")}
      </div>
      <p class="dim" id="co-formality-label">Dressy</p>
    </div>

    <label class="switch">
      <input type="checkbox" id="co-sparkle">
      <span class="track"><span class="thumb"></span></span>
      <span>A little sparkle is welcome</span>
    </label>
    <label class="switch">
      <input type="checkbox" id="co-comfort">
      <span class="track"><span class="thumb"></span></span>
      <span>Comfort comes first</span>
    </label>

    <div class="sheet-actions">
      <button class="btn-ghost" data-act="close-sheet">Cancel</button>
      <button class="btn-gold" data-act="save-occasion">Create occasion</button>
    </div>`, "sheet-form");

  const box = $("#co-formality");
  box?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-value]");
    if (!btn) return;
    $$("button", box).forEach((b) => b.classList.remove("on"));
    btn.classList.add("on");
    const val = Number(btn.dataset.value);
    $$(".dot", box).forEach((d, i) => d.classList.toggle("on", i < val));
    const label = FORMALITY.find((f) => f.v === val)?.label || "";
    const out = $("#co-formality-label");
    if (out) out.textContent = label;
  });
}

/* ---------------- packing assistant ---------------- */
function packingHTML() {
  const plan = state.packPlan && state.packPlan.days === state.packDays ? state.packPlan : null;
  const total = plan?.total || 0;
  const done = plan
    ? plan.groups.reduce(
        (n, g) => n + g.items.filter((i) => state.packChecked.has(i.id)).length,
        0
      )
    : 0;
  const pct = total ? Math.round((done / total) * 100) : 0;

  const groups = plan
    ? plan.groups.map((g) => `
        <section class="pack-group">
          <h3 class="pack-title">${esc(g.label)} <span>${g.items.length}</span></h3>
          ${g.items.map((it) => {
            const checked = state.packChecked.has(it.id);
            return `
            <label class="pack-item ${checked ? "done" : ""}">
              <input type="checkbox" data-pack-id="${esc(it.id)}" ${checked ? "checked" : ""}>
              <span class="pack-check"></span>
              <span class="pack-name">${esc(it.name || CATEGORIES[it.category]?.label)}</span>
              <span class="pack-cat">${esc(CATEGORIES[it.category]?.label || "")}</span>
            </label>`;
          }).join("")}
        </section>`).join("")
    : "";

  return `
    <header class="sheet-head">
      <button class="x" data-act="close-sheet">✕</button>
      <div class="sheet-titles"><p class="eyebrow">Travel edit</p><h2 class="serif">Packing assistant</h2></div>
      <span></span>
    </header>
    <p class="pack-intro">How long is the trip? The stylist will build a compact, colour-coordinated list from what she already owns.</p>

    <div class="pack-controls">
      <div class="stepper">
        <button data-act="pack-days" data-delta="-1" aria-label="Fewer days">−</button>
        <span><b>${state.packDays}</b><small>days</small></span>
        <button data-act="pack-days" data-delta="1" aria-label="More days">+</button>
      </div>
      <button class="btn-gold btn-sm" data-act="pack-build">${plan ? "Rebuild" : "Build list"}</button>
    </div>

    ${plan ? `
      <div class="pack-progress">
        <span id="pack-count">${done} of ${total} packed</span>
        <span class="bar"><i id="pack-bar" style="width:${pct}%"></i></span>
      </div>
      ${groups || `<div class="pack-empty">Nothing to pack yet — add a few travel-friendly pieces first.</div>`}
    ` : `<div class="pack-empty">Pick the number of days, then tap <b>Build list</b>.</div>`}

    <div class="sheet-actions">
      ${plan ? `<button class="btn-ghost" data-act="copy-packing">Copy list</button>` : ""}
      <button class="btn-gold" data-act="close-sheet">Done</button>
    </div>`;
}

function openPacking() {
  if (state.packPlan && state.packPlan.days !== state.packDays) state.packPlan = null;
  openSheet(packingHTML(), "sheet-full");
}

function refreshPacking() {
  const sheet = $("#overlay-root .sheet");
  if (!sheet) return;
  sheet.innerHTML = packingHTML();
  sheet.scrollTop = 0;
}

function buildPackingList() {
  const plan = buildPackingPlan({
    days: state.packDays,
    items: state.items.filter((i) => !i.laundry),
    occasion: getOccasion("travel"),
    profile: {
      season: activeSeason(),
      favoriteColors: Cloud.settings.favoriteColors || [],
      avoidColors: Cloud.settings.avoidColors || [],
    },
  });
  state.packPlan = plan;
  state.packChecked.clear();
  refreshPacking();
  if (!plan.total) toast("Add a few pieces first — the list is empty.");
  else toast(`${plan.total} pieces for ${plan.days} days ✦`);
}

function packingText() {
  const plan = state.packPlan;
  if (!plan || !plan.total) return "";
  const lines = [`Prisheta's packing list — ${plan.days} days`, ""];
  for (const g of plan.groups) {
    lines.push(g.label.toUpperCase());
    for (const it of g.items) {
      lines.push(`  ${state.packChecked.has(it.id) ? "✓" : "•"} ${it.name || CATEGORIES[it.category]?.label}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/* ---------------- weather ---------------- */
async function refreshWeather(explicit = false) {
  const s = Cloud.settings;
  if (s.weatherAware === false && !explicit) return;

  const cached = s.weather || null;
  if (!explicit && cached && Date.now() - (cached.at || 0) < 30 * 60 * 1000) {
    state.weather = cached;
    if (state.screen === "home" || state.screen === "settings") render();
    return;
  }
  if (!navigator.geolocation) {
    if (explicit) toast("This browser can't share a location.");
    return;
  }

  if (!explicit) {
    try {
      const perm = await navigator.permissions.query({ name: "geolocation" });
      if (perm.state !== "granted") return;
    } catch {
      return;
    }
  }

  state.weatherBusy = true;
  if (state.screen === "home" || state.screen === "settings") render();

  try {
    const pos = await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: false,
        timeout: 12000,
        maximumAge: 20 * 60 * 1000,
      });
    });
    const { latitude, longitude } = pos.coords;
    const res = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${latitude.toFixed(3)}&longitude=${longitude.toFixed(3)}&current=temperature_2m,weather_code,is_day&timezone=auto`
    );
    if (!res.ok) throw new Error("Weather service unavailable");
    const data = await res.json();
    const current = data.current || {};
    const wx = {
      at: Date.now(),
      temp: Math.round(Number(current.temperature_2m)),
      code: Number(current.weather_code),
      isDay: Number(current.is_day ?? 1),
      tz: data.timezone || "",
    };
    if (!Number.isFinite(wx.temp)) throw new Error("Weather data missing");
    s.weather = wx;
    state.weather = wx;
    await Cloud.saveSettings();
    state.weatherBusy = false;
    if (state.screen === "home" || state.screen === "settings") render();
    if (explicit) toast("Styling for today's weather ✦");
  } catch (err) {
    state.weatherBusy = false;
    if (state.screen === "home" || state.screen === "settings") render();
    if (explicit) {
      const denied = err && (err.code === 1 || /denied|permission/i.test(err.message || ""));
      toast(denied ? "Location permission is needed for weather styling." : "Couldn't fetch the weather — using her saved season.");
    }
  }
}

/* ---------------- help sheet ---------------- */
function openHelp() {
  openSheet(`
    <header class="sheet-head">
      <button class="x" data-act="close-sheet">✕</button>
      <div class="sheet-titles"><p class="eyebrow">Guide</p><h2 class="serif">How it works</h2></div>
      <span></span>
    </header>
    <ol class="steps">
      <li><b>Add pieces.</b> Photograph each garment once, tag its colours, formality and the
        occasions it suits. Everything saves on the device first.</li>
      <li><b>Pick a moment.</b> Date night, wedding, festival, work or travel — the stylist
        builds a full look from what she owns, including custom occasions of her own.</li>
      <li><b>It stays fresh.</b> Suggestions are weighted-random but scored on colour harmony,
        formality, season and the weather, and it quietly rotates anything worn too often.</li>
      <li><b>Keep the good ones.</b> Save a look, tap the heart to love it, and revisit
        recently worn outfits in the Looks tab.</li>
      <li><b>Mind the wash.</b> Send a piece to laundry and it steps out of suggestions until
        it's marked clean again.</li>
      <li><b>Pack light.</b> On the Occasions tab, the packing assistant turns the trip length
        into a grouped, tickable checklist.</li>
      <li><b>Install it.</b> Settings → Install on phone, or the browser's
        “Add to Home Screen” — it gets the ✦ icon and works offline.</li>
    </ol>
    <div class="sheet-actions"><button class="btn-gold" data-act="close-sheet">Got it</button></div>`);
}

/* ---------------- actions ---------------- */
const actions = {
  "tab": (el) => go(el.dataset.tab),
  "add-item": () => openItemForm(),
  "open-item": (el) => openItem(el.dataset.id),
  "edit-item": (el) => { closeSheet(); setTimeout(() => openItemForm(el.dataset.id), 280); },
  "del-item": async (el) => {
    const item = state.items.find((i) => i.id === el.dataset.id);
    if (!item) return;
    if (!confirm(`Delete “${item.name}” from the closet?`)) return;
    await deleteItem(item);
    closeSheet();
    render();
    toast("Piece removed.");
  },
  "open-occasion": (el) => {
    const res = computeLook(el.dataset.occ);
    openLook(res);
  },
  "open-daily": (el) => {
    const res = computeLook(el.dataset.occ, { seed: `daily-${new Date().toDateString()}-${Cloud.settings.name}` });
    openLook(res);
  },
  "surprise": () => {
    const occasions = allOccasions();
    const occ = occasions[Math.floor(Math.random() * occasions.length)];
    openLook(computeLook(occ.id));
  },
  "shuffle": () => {
    const cur = state.currentLook;
    if (!cur) return;
    const exclude = new Set(cur.result.items?.map((i) => i.id) || []);
    const res = computeLook(cur.result.occasion.id, { exclude });
    state.currentLook = { result: res, mode: "fresh" };
    refreshLookSheet();
  },
  "save-look": async () => {
    const cur = state.currentLook;
    if (!cur?.result?.items?.length) return;
    const outfit = await saveOutfit(cur.result.occasion.id, cur.result.items.map((i) => i.id));
    state.currentLook = {
      result: { ...cur.result, savedAt: outfit.createdAt },
      mode: "saved",
      outfitId: outfit.id,
    };
    refreshLookSheet();
    toast("Look saved — tap the heart to love it ✦");
  },
  "wear": async () => {
    const cur = state.currentLook;
    if (!cur?.result?.items?.length) return;
    await wearLook(cur.result.occasion.id, cur.result.items.map((i) => i.id));
    toast("Logged — wear history updated.");
    if (["home", "closet", "looks"].includes(state.screen)) render();
  },
  "open-saved": (el) => {
    const outfit = state.outfits.find((o) => o.id === el.dataset.id);
    if (!outfit) return;
    const items = outfit.itemIds.map((id) => state.items.find((i) => i.id === id)).filter(Boolean);
    openLook(
      {
        occasion: getOccasion(outfit.occasion),
        items,
        palette: [...new Set(items.flatMap((i) => i.colors || []))].slice(0, 6),
        reasons: [],
        missing: [],
        savedAt: outfit.createdAt,
      },
      "saved",
      { outfitId: outfit.id }
    );
  },
  "open-worn": (el) => {
    const entry = state.history.find((h) => h.id === el.dataset.hid);
    if (!entry) return;
    const items = (entry.itemIds || [])
      .map((id) => state.items.find((i) => i.id === id))
      .filter(Boolean);
    if (!items.length) return toast("Those pieces are no longer in the closet.");
    openLook(
      {
        occasion: getOccasion(entry.occasion),
        items,
        palette: [...new Set(items.flatMap((i) => i.colors || []))].slice(0, 6),
        reasons: [],
        missing: [],
        savedAt: entry.at,
      },
      "archive"
    );
  },
  "looks-filter": (el) => {
    state.looksFilter = el.dataset.filter || "all";
    render();
  },
  "love-saved": async (el) => {
    el.stopPropagation();
    const outfit = state.outfits.find((o) => o.id === el.dataset.id);
    if (!outfit) return;
    outfit.loved = !outfit.loved;
    outfit.updatedAt = now();
    await db.put("outfits", outfit);
    scheduleSync();
    render();
    toast(outfit.loved ? "Added to loved looks ♥" : "Removed from loved looks.");
  },
  "love-current": async () => {
    const cur = state.currentLook;
    const outfit = cur?.outfitId
      ? state.outfits.find((o) => o.id === cur.outfitId)
      : null;
    if (!outfit) return;
    outfit.loved = !outfit.loved;
    outfit.updatedAt = now();
    await db.put("outfits", outfit);
    scheduleSync();
    refreshLookSheet();
    toast(outfit.loved ? "Loved ♥" : "Removed from loved looks.");
  },
  "del-saved": async (el) => {
    el.stopPropagation();
    const id = el.dataset.id;
    if (!confirm("Delete this saved look?")) return;
    state.outfits = state.outfits.filter((o) => o.id !== id);
    await db.remove("outfits", id);
    Cloud.settings.tombstones = [
      ...(Cloud.settings.tombstones || []),
      { type: "outfits", id, at: now() },
    ];
    await Cloud.saveSettings();
    scheduleSync();
    render();
  },
  "del-current": async () => {
    const cur = state.currentLook;
    if (!cur) return;
    const outfit =
      (cur.outfitId && state.outfits.find((o) => o.id === cur.outfitId)) ||
      state.outfits.find(
        (o) => cur.result?.items && o.itemIds.join() === cur.result.items.map((i) => i.id).join()
      );
    if (outfit) {
      state.outfits = state.outfits.filter((o) => o.id !== outfit.id);
      await db.remove("outfits", outfit.id);
      Cloud.settings.tombstones = [
        ...(Cloud.settings.tombstones || []),
        { type: "outfits", id: outfit.id, at: now() },
      ];
      await Cloud.saveSettings();
      scheduleSync();
    }
    closeSheet();
    render();
    toast("Saved look removed.");
  },
  "toggle-laundry": async (el) => {
    const item = state.items.find((i) => i.id === el.dataset.id);
    if (!item) return;
    item.laundry = !item.laundry;
    await persistItem(item);
    toast(item.laundry ? "Sent to laundry — it will sit out suggestions." : "Clean and ready to wear ✦");
    closeSheet();
    setTimeout(() => {
      render();
      openItem(item.id);
    }, 300);
  },
  "close-sheet": () => closeSheet(),
  "filter": (el) => { state.closetFilter = el.dataset.filter; render(); },
  "how": () => openHelp(),

  /* occasions, packing & weather */
  "new-occasion": () => openCustomOccasion(),
  "save-occasion": async () => {
    const name = $("#co-name")?.value.trim();
    if (!name) return toast("Give the occasion a name first.");
    const formality = Number($("#co-formality .on")?.dataset.value || 3);
    const label = name.slice(0, 34);
    const id = `c_${label.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 22)}_${Date.now().toString(36)}`;
    const occasion = {
      id,
      n: String(allOccasions().length + 1).padStart(2, "0"),
      label,
      tagline: $("#co-tagline")?.value.trim() || "Her own kind of day",
      target: formality,
      tolerance: 1.6,
      noBling: formality <= 2,
      sparkle: Boolean($("#co-sparkle")?.checked),
      comfort: Boolean($("#co-comfort")?.checked),
      custom: true,
    };
    Cloud.settings.customOccasions = [
      ...(Cloud.settings.customOccasions || []),
      occasion,
    ];
    await Cloud.saveSettings();
    closeSheet();
    state.screen = "occasions";
    render();
    toast("Occasion created — it's in her edit ✦");
  },
  "del-occasion": async (el) => {
    const id = el.dataset.id;
    const occ = (Cloud.settings.customOccasions || []).find((o) => o.id === id);
    if (!occ) return;
    if (!confirm(`Remove “${occ.label}” from occasions? Existing pieces stay in the closet.`)) return;
    Cloud.settings.customOccasions = (Cloud.settings.customOccasions || []).filter((o) => o.id !== id);
    await Cloud.saveSettings();
    const affected = state.items.filter((i) => (i.occasions || []).includes(id));
    for (const item of affected) {
      item.occasions = item.occasions.filter((x) => x !== id);
      item.updatedAt = now();
      await db.put("items", item);
    }
    scheduleSync();
    render();
    toast("Occasion removed.");
  },
  "packing": () => openPacking(),
  "pack-days": (el) => {
    const delta = Number(el.dataset.delta) || 0;
    state.packDays = Math.min(21, Math.max(1, state.packDays + delta));
    state.packPlan = null;
    state.packChecked.clear();
    refreshPacking();
  },
  "pack-build": () => buildPackingList(),
  "copy-packing": async () => {
    const text = packingText();
    if (!text) return toast("Build the list first.");
    try {
      await navigator.clipboard.writeText(text);
      toast("Packing list copied.");
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand("copy");
        toast("Packing list copied.");
      } catch {
        toast("Couldn't copy — try again.");
      }
      area.remove();
    }
  },
  "enable-weather": async () => {
    Cloud.settings.weatherAware = true;
    await Cloud.saveSettings();
    refreshWeather(true);
  },
  "refresh-weather": () => refreshWeather(true),
  "clear-weather": async () => {
    Cloud.settings.weather = null;
    state.weather = null;
    await Cloud.saveSettings();
    render();
    toast("Location forgotten — using her saved season.");
  },

  /* profile */
  "season": (el) => {
    Cloud.settings.season = el.dataset.value;
    $$(".pill", el.parentElement).forEach((p) => p.classList.toggle("on", p === el));
  },
  "fav-color": (el) => togglePref("favoriteColors", el),
  "avoid-color": (el) => togglePref("avoidColors", el),
  "save-profile": async () => {
    const name = $("#st-name")?.value.trim();
    if (name) Cloud.settings.name = name;
    await Cloud.saveSettings();
    toast("Profile saved.");
    render();
  },

  /* cloud */
  "cloud-save": async () => {
    const url = $("#cf-url")?.value.trim().replace(/\/$/, "");
    const key = $("#cf-key")?.value.trim();
    if (!url || !key) return toast("Paste both the URL and the anon key.");
    if (!/^https?:\/\//.test(url)) return toast("Project URL must start with https://");
    Cloud.settings.cloud = { url, key };
    await Cloud.saveSettings();
    toast("Cloud configured — sign in below.");
    render();
  },
  "cloud-clear": async () => {
    if (!confirm("Disconnect the cloud wardrobe? Local data stays on this device.")) return;
    Cloud.settings.cloud = { url: "", key: "" };
    Cloud.settings.session = null;
    await Cloud.saveSettings();
    state.syncStatus = "idle";
    render();
  },
  "auth-in": () => authFlow("in"),
  "auth-up": () => authFlow("up"),
  "auth-anon": async () => {
    try {
      await Cloud.signInAnon();
      toast("Sync enabled ✦");
      render();
      doSync();
    } catch (e) {
      toast(e.message);
    }
  },
  "auth-out": async () => {
    await Cloud.signOut();
    state.syncStatus = "idle";
    render();
    toast("Signed out.");
  },
  "sync-now": () => doSync().then(() => toast(
    state.syncStatus === "ok" ? "Wardrobe synced ✦" : state.syncError || "Sync failed"
  )),

  /* data */
  "export": async () => {
    const s = Cloud.settings;
    const safeSettings = {
      name: s.name,
      season: s.season,
      favoriteColors: s.favoriteColors || [],
      avoidColors: s.avoidColors || [],
      customOccasions: s.customOccasions || [],
      weatherAware: s.weatherAware !== false,
    };
    const photos = {};
    for (const item of state.items) {
      try {
        const row = await db.getPhoto(item.id);
        if (row?.dataUrl) photos[item.id] = row.dataUrl;
      } catch {
        /* skip a photo that can't be read */
      }
    }
    const blob = new Blob(
      [JSON.stringify({
        app: "prishetas-closet",
        v: 2,
        at: now(),
        items: state.items,
        outfits: state.outfits,
        history: state.history,
        settings: safeSettings,
        photos,
      }, null, 2)],
      { type: "application/json" }
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `prishetas-closet-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast("Backup downloaded — photos included.");
  },
  "import": () => $("#import-file")?.click(),
  "clear-all": async () => {
    if (!confirm("This deletes every piece, look and photo on this device. Continue?")) return;
    await db.clearAll();
    state.items = [];
    state.outfits = [];
    state.history = [];
    photoCache.clear();
    await Cloud.saveSettings();
    render();
    toast("Wardrobe cleared.");
  },

  /* app */
  "install": async () => {
    if (state.deferredPrompt) {
      state.deferredPrompt.prompt();
      const { outcome } = await state.deferredPrompt.userChoice;
      if (outcome === "accepted") toast("Installing Prisheta's Closet…");
      state.deferredPrompt = null;
      return;
    }
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
    if (isIOS) {
      openSheet(`
        <header class="sheet-head"><button class="x" data-act="close-sheet">✕</button>
        <div class="sheet-titles"><p class="eyebrow">iPhone / iPad</p><h2 class="serif">Add to Home Screen</h2></div><span></span></header>
        <ol class="steps">
          <li>Open this page in <b>Safari</b>.</li>
          <li>Tap the <b>Share</b> button (square with an arrow).</li>
          <li>Choose <b>Add to Home Screen</b> → <b>Add</b>.</li>
          <li>The ✦ <b>P</b> icon now sits with her other apps — works offline.</li>
        </ol>
        <div class="sheet-actions"><button class="btn-gold" data-act="close-sheet">Done</button></div>`);
    } else {
      toast("Use the browser menu → “Install app” / “Add to Home screen”.");
    }
  },
};

function togglePref(key, el) {
  const set = new Set(Cloud.settings[key] || []);
  const c = el.dataset.color;
  set.has(c) ? set.delete(c) : set.add(c);
  // keep favourite/avoid lists mutually exclusive
  const other = key === "favoriteColors" ? "avoidColors" : "favoriteColors";
  const otherSet = new Set(Cloud.settings[other] || []);
  otherSet.delete(c);
  Cloud.settings[other] = [...otherSet];
  Cloud.settings[key] = [...set];
  el.classList.toggle("on", set.has(c));
  const otherBox = el.closest(".card")?.querySelectorAll(`[data-act="${other === "favoriteColors" ? "fav-color" : "avoid-color"}"]`);
  otherBox?.forEach((b) => b.classList.toggle("on", otherSet.has(b.dataset.color)));
}

async function authFlow(mode) {
  const email = $("#au-email")?.value.trim();
  const pass = $("#au-pass")?.value;
  if (!email || !pass) return toast("Enter email and password.");
  if (pass.length < 6) return toast("Password needs at least 6 characters.");
  try {
    if (mode === "in") await Cloud.signIn(email, pass);
    else await Cloud.signUp(email, pass);
    toast("Signed in — syncing ✦");
    render();
    doSync();
  } catch (e) {
    toast(e.message);
  }
}

/* ---------------- event wiring ---------------- */
function bindEvents() {
  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-act]");
    if (!el) return;
    const fn = actions[el.dataset.act];
    if (fn) {
      e.preventDefault();
      fn(el, e);
    }
  });

  $("#screen").addEventListener("input", (e) => {
    if (e.target.dataset.act !== "search") return;
    state.closetSearch = e.target.value;
    const holder = $("#closet-results");
    if (!holder) return;
    holder.innerHTML = closetResultsHTML();
    hydratePhotos(holder);
  });

  document.addEventListener("change", async (e) => {
    if (e.target.id === "st-weather") {
      Cloud.settings.weatherAware = e.target.checked;
      await Cloud.saveSettings();
      if (e.target.checked) refreshWeather(true);
      else render();
      return;
    }

    if (e.target.matches("[data-pack-id]")) {
      const id = e.target.dataset.packId;
      if (e.target.checked) state.packChecked.add(id);
      else state.packChecked.delete(id);
      e.target.closest(".pack-item")?.classList.toggle("done", e.target.checked);
      const total = state.packPlan?.total || 0;
      const done = state.packChecked.size;
      const count = $("#pack-count");
      if (count) count.textContent = `${done} of ${total} packed`;
      const bar = $("#pack-bar");
      if (bar) bar.style.width = total ? `${Math.round((done / total) * 100)}%` : "0%";
      return;
    }

    if (e.target.id !== "import-file") return;
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const merge = (local, incoming) => {
        const map = new Map(local.map((x) => [x.id, x]));
        for (const x of incoming || []) {
          const cur = map.get(x.id);
          if (!cur || (x.updatedAt || 0) > (cur.updatedAt || 0)) map.set(x.id, x);
        }
        return [...map.values()];
      };
      state.items = merge(state.items, data.items);
      state.outfits = merge(state.outfits, data.outfits);
      state.history = merge(state.history, data.history);
      if (data.photos && typeof data.photos === "object") {
        for (const [id, dataUrl] of Object.entries(data.photos)) {
          if (typeof dataUrl === "string" && dataUrl.startsWith("data:image/")) {
            await db.setPhoto(id, dataUrl);
            photoCache.set(id, dataUrl);
          }
        }
      }
      const imported = data.settings || {};
      for (const key of ["name", "season", "favoriteColors", "avoidColors", "customOccasions", "weatherAware"]) {
        if (imported[key] !== undefined) Cloud.settings[key] = imported[key];
      }
      await Cloud.saveSettings();
      await db.putMany("items", state.items);
      await db.putMany("outfits", state.outfits);
      await db.putMany("history", state.history);
      render();
      toast("Backup imported ✦");
    } catch {
      toast("That file isn't a valid backup.");
    }
    e.target.value = "";
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeSheet();
  });

  window.addEventListener("online", () => scheduleSync());

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    state.deferredPrompt = e;
    const btn = $("#btn-install");
    if (btn) btn.hidden = false;
  });

  window.addEventListener("appinstalled", () => {
    state.deferredPrompt = null;
    toast("Installed ✦ Prisheta's Closet is on the home screen.");
  });
}

/* ---------------- boot ---------------- */
async function boot() {
  const settings = await Cloud.init();
  state.weather = settings.weather || null;
  const [items, outfits, history] = await Promise.all([
    db.all("items"), db.all("outfits"), db.all("history"),
  ]);
  state.items = items;
  state.outfits = outfits;
  state.history = history;

  bindEvents();
  const start = new URLSearchParams(location.search).get("screen");
  go(TABS.includes(start) ? start : "home");

  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  refreshWeather(false);
  setInterval(() => refreshWeather(false), 30 * 60 * 1000);
  if (Cloud.authed) doSync();
}

boot().catch((err) => {
  console.error(err);
  document.body.innerHTML =
    `<div class="boot-error"><h1 class="serif">Something went wrong</h1><p>${esc(err.message)}</p></div>`;
});
