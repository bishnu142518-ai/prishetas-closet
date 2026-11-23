/* ============================================================
   cloud.js — Supabase client (auth + storage + table sync)
   Zero-dependency REST wrapper, so the app stays a small PWA.
   ============================================================ */
import * as db from "./db.js";

const SETTINGS_KEY = "settings";
const BUCKET = "wardrobe";

export const DEFAULT_SETTINGS = {
  name: "Prisheta",
  season: "all",
  favoriteColors: [],
  avoidColors: [],
  customOccasions: [],
  weather: null, // { at, temp, code, isDay, tz }
  weatherAware: true,
  cloud: { url: "", key: "" },
  session: null, // { token, refresh, userId, email, expiresAt }
  tombstones: [], // [{ type, id, at }]
};

export const Cloud = {
  settings: { ...DEFAULT_SETTINGS },
  lastError: null,

  /* ---------- settings persistence ---------- */
  async init() {
    const saved = await db.getMeta(SETTINGS_KEY, null);
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(saved || {}),
      cloud: { ...DEFAULT_SETTINGS.cloud, ...(saved?.cloud || {}) },
    };
    return this.settings;
  },
  async saveSettings() {
    await db.setMeta(SETTINGS_KEY, this.settings);
  },

  get configured() {
    return Boolean(this.settings.cloud.url && this.settings.cloud.key);
  },
  get session() {
    return this.settings.session;
  },
  get authed() {
    return Boolean(this.configured && this.settings.session?.token);
  },

  /* ---------- low level ---------- */
  async request(path, { method = "GET", body, token, headers = {} } = {}) {
    const { url, key } = this.settings.cloud;
    if (!url) throw new Error("Cloud storage is not configured yet.");
    const res = await fetch(`${url.replace(/\/$/, "")}${path}`, {
      method,
      headers: {
        apikey: key,
        Authorization: `Bearer ${token || key}`,
        ...(body && typeof body !== "string" ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: body && typeof body !== "string" ? JSON.stringify(body) : body,
    });
    if (!res.ok) {
      let msg = `Request failed (${res.status})`;
      try {
        const data = await res.json();
        msg = data.error_description || data.msg || data.message || data.error || msg;
      } catch {
        /* ignore */
      }
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    const text = await res.text();
    try {
      return text ? JSON.parse(text) : null;
    } catch {
      return text;
    }
  },

  /* ---------- auth ---------- */
  async _saveSession(data, email) {
    this.settings.session = {
      token: data.access_token,
      refresh: data.refresh_token || null,
      userId: data.user?.id || data.id || null,
      email: email || data.user?.email || null,
      expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
    };
    await this.saveSettings();
    return this.settings.session;
  },

  async signUp(email, password) {
    const data = await this.request("/auth/v1/signup", {
      method: "POST",
      body: { email, password },
    });
    if (!data?.access_token) {
      throw new Error("Account created — confirm the email in Supabase, then sign in.");
    }
    return this._saveSession(data, email);
  },

  async signIn(email, password) {
    const data = await this.request("/auth/v1/token?grant_type=password", {
      method: "POST",
      body: { email, password },
    });
    return this._saveSession(data, email);
  },

  async signInAnon() {
    const data = await this.request("/auth/v1/signup", { method: "POST", body: {} });
    if (!data?.access_token) throw new Error("Anonymous sign-in unavailable — use email instead.");
    return this._saveSession(data, null);
  },

  async _refreshIfNeeded() {
    const s = this.settings.session;
    if (!s) throw new Error("Not signed in.");
    if (s.expiresAt && Date.now() < s.expiresAt - 60000) return s.token;
    if (!s.refresh) return s.token;
    try {
      const data = await this.request("/auth/v1/token?grant_type=refresh_token", {
        method: "POST",
        body: { refresh_token: s.refresh },
      });
      return (await this._saveSession(data, s.email)).token;
    } catch {
      return s.token; // let the caller fail with 401 if truly invalid
    }
  },

  async signOut() {
    this.settings.session = null;
    await this.saveSettings();
  },

  /* ---------- photos ---------- */
  async uploadPhoto(itemId, dataUrl) {
    const token = await this._refreshIfNeeded();
    const { userId } = this.settings.session;
    const blob = dataUrlToBlob(dataUrl);
    const path = `${userId}/${itemId}-${Date.now()}.jpg`;
    await this.request(`/storage/v1/object/${BUCKET}/${path}`, {
      method: "POST",
      body: blob,
      token,
      headers: { "Content-Type": "image/jpeg" },
    });
    return `${this.settings.cloud.url.replace(/\/$/, "")}/storage/v1/object/public/${BUCKET}/${path}`;
  },

  async deletePhoto(pathname) {
    const token = await this._refreshIfNeeded();
    const m = pathname.match(new RegExp(`/object/public/${BUCKET}/(.+)$`));
    if (!m) return;
    try {
      await this.request(`/storage/v1/object/${BUCKET}/${m[1]}`, { method: "DELETE", token });
    } catch {
      /* best effort */
    }
  },

  /* ---------- tables ---------- */
  async _pull(table) {
    const token = await this._refreshIfNeeded();
    const { userId } = this.settings.session;
    return this.request(`/rest/v1/${table}?select=id,data,updated_at&user_id=eq.${userId}`, {
      token,
    });
  },

  async _push(table, rows) {
    if (!rows.length) return;
    const token = await this._refreshIfNeeded();
    const { userId } = this.settings.session;
    const payload = rows.map((r) => ({
      id: r.id,
      user_id: userId,
      data: r,
      updated_at: new Date(r.updatedAt || Date.now()).toISOString(),
    }));
    await this.request(`/rest/v1/${table}`, {
      method: "POST",
      body: payload,
      token,
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    });
  },

  async _deleteRows(table, ids) {
    if (!ids.length) return;
    const token = await this._refreshIfNeeded();
    const { userId } = this.settings.session;
    await this.request(
      `/rest/v1/${table}?id=in.(${ids.join(",")})&user_id=eq.${userId}`,
      { method: "DELETE", token }
    );
  },

  /**
   * Two-way merge. Local wins when it is newer (last-write-wins).
   * @returns {{items: object[], outfits: object[]}} merged wardrobe
   */
  async sync({ localItems, localOutfits }) {
    if (!this.authed) throw new Error("Sign in to sync.");
    const tomb = this.settings.tombstones || [];
    const now = Date.now();

    // 1. push local changes
    await this._push("items", localItems);
    await this._push("outfits", localOutfits);

    // 2. push deletions
    const deadItems = tomb.filter((t) => t.type === "items" && now - t.at < 30 * 864e5).map((t) => t.id);
    const deadOutfits = tomb.filter((t) => t.type === "outfits" && now - t.at < 30 * 864e5).map((t) => t.id);
    await this._deleteRows("items", deadItems);
    await this._deleteRows("outfits", deadOutfits);
    this.settings.tombstones = tomb.filter((t) => now - t.at < 30 * 864e5 && !deadItems.includes(t.id) && !deadOutfits.includes(t.id));

    // 3. pull remote and merge
    const [remoteItems, remoteOutfits] = await Promise.all([
      this._pull("items").catch(() => []),
      this._pull("outfits").catch(() => []),
    ]);

    const merge = (local, remote, dead) => {
      const byId = new Map();
      for (const r of local) byId.set(r.id, r);
      for (const row of remote) {
        if (dead.includes(row.id)) continue;
        const data = row.data;
        const loc = byId.get(row.id);
        const remoteAt = Date.parse(row.updated_at || 0) || 0;
        if (!loc || remoteAt > (loc.updatedAt || 0)) byId.set(row.id, data);
      }
      return [...byId.values()];
    };

    const items = merge(localItems, remoteItems, deadItems);
    const outfits = merge(localOutfits, remoteOutfits, deadOutfits);
    await this.saveSettings();
    return { items, outfits };
  },
};

/* ---------- helpers ---------- */
export function dataUrlToBlob(dataUrl) {
  const [head, body] = dataUrl.split(",");
  const mime = /data:([^;]+)/.exec(head)?.[1] || "image/jpeg";
  const bin = atob(body);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}
