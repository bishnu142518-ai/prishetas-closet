// End-to-end smoke test: drives the real UI in headless Edge over CDP.
//   node scripts/smoke.mjs
// Verifies: boot, no console errors, add-piece flow, occasion suggestions,
// shuffle, save, looks board, settings, search filter, persistence reload.
// Also writes screenshots to /screenshots for visual review.
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const SHOTS = path.join(ROOT, "screenshots");
const PORT = 8099;
const DEBUG_PORT = 9460;
const BASE = `http://127.0.0.1:${PORT}/`;
const EDGE =
  process.env.EDGE_PATH ||
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PROFILE = path.join(process.env.TEMP || "", "opencode", "edge-smoke-profile");

const failures = [];
const consoleIssues = [];
const check = (label, ok, extra = "") => {
  if (ok) console.log(`  ✓ ${label}`);
  else {
    failures.push(label);
    console.error(`  ✗ ${label} ${extra}`);
  }
};

/* ---------- CDP client ---------- */
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
        return;
      }
      const hs = this.handlers.get(msg.method) || [];
      for (const h of hs) h(msg.params);
    };
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`timeout: ${method}`));
        }
      }, 15000);
    });
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) {
      const d =
        r.exceptionDetails.exception?.description ||
        r.exceptionDetails.text ||
        "eval error";
      throw new Error(d);
    }
    return r.result.value;
  }
  async waitFor(expression, timeout = 9000, label = expression) {
    // Allow CSS selectors as a shorthand (e.g. "#f-save", ".item-card").
    const js = /^[#.\[]/.test(expression)
      ? `Boolean(document.querySelector(${JSON.stringify(expression)}))`
      : expression;
    const t0 = Date.now();
    let last = null;
    while (Date.now() - t0 < timeout) {
      try {
        last = await this.eval(js);
        if (last) return last;
      } catch (e) {
        last = e.message;
      }
      await sleep(160);
    }
    throw new Error(`timeout waiting for ${label} (last=${JSON.stringify(last)})`);
  }
  async shot(name) {
    const r = await this.send("Page.captureScreenshot", { format: "png" });
    await writeFile(path.join(SHOTS, name), Buffer.from(r.data, "base64"));
    console.log(`  📸 screenshots/${name}`);
  }
}

const connect = (wsUrl) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const t = setTimeout(() => reject(new Error("ws connect timeout")), 8000);
    ws.onopen = () => {
      clearTimeout(t);
      resolve(new CDP(ws));
    };
    ws.onerror = (e) => {
      clearTimeout(t);
      reject(new Error("ws error"));
    };
  });

/* ---------- helpers ---------- */
let cdp;
let edgeProc = null;
let serverProc = null;
const js = (expr) => cdp.eval(expr);
const click = async (sel) => {
  const r = await js(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return "MISSING";
    el.click(); return "ok";
  })()`);
  if (r !== "ok") throw new Error(`click failed: ${sel}`);
};

async function addItem({ name, cat, colors = [], occs = [] }) {
  await click('[data-act="add-item"]');
  await cdp.waitFor("#f-save", 6000, "item form");
  await js(`document.querySelector("#f-name").value = ${JSON.stringify(name)}`);
  await click(`#f-category [data-value="${cat}"]`);
  for (const c of colors) await click(`#f-colors [data-value="${c}"]`);
  for (const o of occs) await click(`#f-occasions [data-value="${o}"]`);
  await click("#f-save");
  await cdp.waitFor(`!document.querySelector("#f-save")`, 6000, "form to close");
}

/* ---------- main ---------- */
async function main() {
  await rm(PROFILE, { recursive: true, force: true });
  await mkdir(SHOTS, { recursive: true });

  // static server
  const server = (serverProc = spawn(process.execPath, [path.join(ROOT, "scripts", "serve.mjs")], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: "ignore",
  }));
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(BASE);
      if (r.ok) break;
    } catch {
      await sleep(150);
    }
  }

  // headless edge
  const edge = (edgeProc = spawn(
    EDGE,
    [
      "--headless=new",
      "--disable-gpu",
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${PROFILE}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--hide-scrollbars",
      "--window-size=414,896",
      "--disable-features=Translate,EdgeWelcome",
      BASE,
    ],
    { stdio: "ignore", detached: true, windowsHide: true }
  ));

  let wsUrl = null;
  for (let i = 0; i < 60 && !wsUrl; i++) {
    await sleep(250);
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) wsUrl = page.webSocketDebuggerUrl;
    } catch {
      /* retry */
    }
  }
  if (!wsUrl) throw new Error("could not attach to headless Edge");

  cdp = await connect(wsUrl);
  await Promise.all([
    cdp.send("Page.enable"),
    cdp.send("Runtime.enable"),
    cdp.send("Log.enable"),
  ]);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 414, height: 896, deviceScaleFactor: 2, mobile: true,
  });

  // console / exception capture
  cdp.on("Runtime.exceptionThrown", (p) =>
    consoleIssues.push(`exception: ${p.exceptionDetails.exception?.description || p.exceptionDetails.text}`)
  );
  cdp.on("Runtime.consoleAPICalled", (p) => {
    if (p.type === "error" || p.type === "warning") {
      consoleIssues.push(
        `${p.type}: ${p.args.map((a) => a.value ?? a.description ?? "").join(" ")}`
      );
    }
  });
  cdp.on("Log.entryAdded", (p) => {
    if (p.entry.level === "error" || p.entry.level === "warning")
      consoleIssues.push(`${p.entry.level}: ${p.entry.source} ${p.entry.text} ${p.entry.url || ""}`);
  });

  console.log("\n1. boot");
  await cdp.send("Page.navigate", { url: BASE });
  await cdp.waitFor("document.readyState === 'complete'", 9000, "load");
  await cdp.waitFor(
    "document.querySelector('#screen') && document.querySelector('#screen').innerHTML.length > 300",
    9000,
    "app render"
  );
  const bootFailed = await js("Boolean(document.querySelector('.boot-error'))");
  check("app rendered without boot error", !bootFailed);
  check(
    "empty-state CTA present",
    await js("Boolean(document.querySelector('.empty-state [data-act=\"add-item\"]'))")
  );
  check("tab bar with 5 tabs", (await js("document.querySelectorAll('.tab').length")) === 5);
  check("brand logo mark", await js("Boolean(document.querySelector('.logo-mark'))"));
  await cdp.shot("01-home-empty.png");

  console.log("\n2. add pieces (camera-less flow)");
  await click('[data-tab="closet"]');
  await cdp.waitFor("document.body.innerText.includes('Closet')", 6000, "closet screen");
  await addItem({ name: "Red satin dress", cat: "dress", colors: ["red"], occs: ["party", "date"] });
  check("dress saved to closet", (await js("document.querySelectorAll('.item-card').length")) === 1);
  await addItem({ name: "Black heels", cat: "footwear", colors: ["black"], occs: ["party", "date"] });
  await addItem({ name: "White shirt", cat: "top", colors: ["white"], occs: ["daily", "date"] });
  await addItem({ name: "Blue jeans", cat: "bottom", colors: ["denim"], occs: ["daily", "travel"] });
  check("4 pieces in closet", (await js("document.querySelectorAll('.item-card').length")) === 4);
  await cdp.shot("02-closet.png");

  console.log("\n3. search filter");
  await js(`(() => { const i = document.querySelector('.search'); i.value = 'heels';
    i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(250);
  check("search narrows results", (await js("document.querySelectorAll('.item-card').length")) === 1);
  await js(`(() => { const i = document.querySelector('.search'); i.value = '';
    i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(250);
  check("cleared search restores all", (await js("document.querySelectorAll('.item-card').length")) === 4);

  console.log("\n4. occasion suggestions");
  await click('[data-tab="occasions"]');
  await cdp.waitFor("document.querySelectorAll('.occ-card').length > 0", 6000, "occasion cards");
  check("6 occasions listed", (await js("document.querySelectorAll('.occ-card').length")) === 6);
  await cdp.shot("03-occasions.png");

  await click('.occ-card[data-occ="party"]');
  await cdp.waitFor("#look-sheet", 6000, "look sheet");
  await cdp.waitFor(".look-hero img.loaded, .look-hero .photo-ph", 6000, "hero visual");
  check("hero image cell rendered", await js("Boolean(document.querySelector('.look-hero'))"));
  check(
    "explanation present",
    (await js("document.querySelectorAll('.why-list li').length")) >= 1
  );
  check(
    "actions row (shuffle / wore / save)",
    await js("['shuffle','wear','save-look'].every(a => Boolean(document.querySelector(`[data-act='${a}']`)))")
  );
  await cdp.shot("04-look-sheet.png");

  console.log("\n5. shuffle + save + wear");
  const before = await js("[...document.querySelectorAll('.look-names .name-row b')].map(b => b.textContent).join('|')");
  await click('[data-act="shuffle"]');
  await sleep(400);
  const after = await js("[...document.querySelectorAll('.look-names .name-row b')].map(b => b.textContent).join('|')");
  check("shuffle re-renders a valid look", Boolean(after) && after.split("|").length >= 1);
  console.log(`      before: ${before}\n      after : ${after}`);
  await click('[data-act="save-look"]');
  await cdp.waitFor("document.querySelector('.toast')", 5000, "save toast");
  check("save confirmation toast", (await js("document.querySelector('.toast').textContent")).includes("saved"));
  await click('[data-act="wear"]');
  await sleep(300);
  await click("#look-sheet .x");
  await sleep(500);

  console.log("\n6. looks board");
  await click('[data-tab="looks"]');
  await cdp.waitFor("document.querySelectorAll('.look-card').length > 0", 6000, "saved looks");
  check("saved look appears on the board", (await js("document.querySelectorAll('.look-card').length")) === 1);
  await cdp.shot("05-looks.png");

  console.log("\n7. styled home + item detail");
  await click('[data-tab="home"]');
  await cdp.waitFor("[data-act='open-daily']", 7000, "daily look card");
  check("home shows look-of-the-day", await js("Boolean(document.querySelector('.feature .strip-cell'))"));
  check("stats strip present", await js("Boolean(document.querySelector('.stats'))"));
  await cdp.shot("06-home-styled.png");

  await click('[data-tab="closet"]');
  await sleep(300);
  await click(".item-card");
  await cdp.waitFor(".specs .spec", 6000, "item detail");
  check("item detail shows specs", (await js("document.querySelectorAll('.specs .spec').length")) >= 5);
  await cdp.shot("07-item-detail.png");
  await click(".sheet .x");
  await sleep(500);

  console.log("\n8. settings");
  await click('[data-tab="settings"]');
  await cdp.waitFor("#st-name", 6000, "settings");
  check("profile field present", await js("Boolean(document.querySelector('#st-name'))"));
  check("colour preference chips", (await js("document.querySelectorAll('[data-act=\"fav-color\"]').length")) > 10);
  check("cloud setup card present", await js("document.body.innerText.includes('Supabase')"));
  check("install button present", await js("Boolean(document.querySelector('[data-act=\"install\"]'))"));
  await cdp.shot("08-settings.png");

  console.log("\n9. persistence (hard reload)");
  await cdp.send("Page.reload", { ignoreCache: true });
  await cdp.waitFor("document.querySelector('#screen') && document.querySelector('#screen').innerHTML.length > 300", 9000, "rerender");
  await click('[data-tab="closet"]');
  await cdp.waitFor(".item-card", 7000, "items after reload");
  check("wardrobe survives reload (IndexedDB)", (await js("document.querySelectorAll('.item-card').length")) === 4);
  await click('[data-tab="looks"]');
  await sleep(400);
  check("saved looks survive reload", (await js("document.querySelectorAll('.look-card').length")) === 1);

  console.log("\n10. console hygiene");
  const real = consoleIssues.filter(
    (i) => !/geolocation|Geolocation|Permission|favicon/i.test(i)
  );
  check(`no console errors/warnings (${real.length} seen)`, real.length === 0, "\n    " + real.slice(0, 8).join("\n    "));

  await cdp.send("Browser.close").catch(() => {});
  try { edge.kill(); } catch {}
  try {
    spawn("taskkill", ["/pid", String(edge.pid), "/T", "/F"], { stdio: "ignore" });
  } catch {}
  server.kill();

  console.log(
    failures.length
      ? `\n${failures.length} FAILURE(S): ${failures.join(", ")}\n`
      : "\nALL SMOKE TESTS PASSED ✦\n"
  );
  process.exit(failures.length ? 1 : 0);
}

main().catch(async (err) => {
  console.error("\nSMOKE ABORTED:", err.message);
  try {
    if (edgeProc?.pid) {
      spawn("taskkill", ["/pid", String(edgeProc.pid), "/T", "/F"], { stdio: "ignore" });
    }
  } catch {}
  try { serverProc?.kill(); } catch {}
  process.exit(2);
});
