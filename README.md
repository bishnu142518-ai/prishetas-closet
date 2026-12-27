# Prisheta's Closet

A private, installable virtual wardrobe. She photographs each piece once; the app remembers
its colours, formality, season and occasions, then builds full outfits for date nights,
weddings, work, festivals and travel — with a reason for every choice.

**Midnight & gold edition** · works offline · installs to any phone · optional cloud sync.

---

## Run it locally

```bash
npm start
```

Open <http://localhost:8080>. No dependencies to install.

Photos and wardrobe data live in IndexedDB on the device. The service worker caches the app
shell so it opens with no signal. On `localhost` the install button and location-aware
weather both work (they require HTTPS or localhost).

---

## Put it on her phone (free)

A PWA needs an HTTPS address once. Any of these work:

### Netlify Drop (fastest, no git)
1. Go to <https://app.netlify.com/drop>.
2. Drag the whole project folder onto the page.
3. Open the `*.netlify.app` link on her phone.
4. **Android/Chrome:** menu → *Install app* (or the gold download icon in the app).
   **iPhone/Safari:** Share → *Add to Home Screen*.

### GitHub Pages
1. Push this folder to a GitHub repository.
2. Settings → Pages → *Deploy from a branch* → `main` / root.
3. Open `https://<user>.github.io/<repo>/` on her phone and install it the same way.

> The icon is the gold **P** monogram. The app opens full-screen, remembers everything
> offline, and can be launched like any other app.

---

## Cloud sync (chosen setup)

The app already contains the Supabase client. To turn sync on:

1. Create a free project at <https://supabase.com>.
2. Open **SQL Editor** → paste [`sql/schema.sql`](sql/schema.sql) → **Run**.
3. Project Settings → API → copy the **Project URL** and **anon public** key.
4. In the app: **Settings → Cloud wardrobe**, paste both, tap **Enable cloud sync**.
5. Create her account (or use *Continue without email* if anonymous sign-ins are enabled).
6. On a second phone, sign in with the same account and everything merges.

Then in Supabase: **Authentication → Providers → Email** → turn off *Confirm email* if you
want sign-in to work immediately.

What syncs: pieces, saved looks and photos. Wear history and preferences stay on the
device. The `wardrobe` bucket is public-read (needed for photo URLs) but only the signed-in
owner can upload, replace or delete a photo. Paths include her user id, so they are not
guessable. For a fully private bucket later, swap `photoUrl` for Supabase signed URLs.

---

## The stylist engine

Each suggestion is scored, not random:

- **Colour harmony** across the whole outfit (neutrals, tone, metals, print balance).
- **Formality match** for the occasion (casual → black tie).
- **Occasion fit**, season and weather, personal favourite/avoid colours.
- **Wear variety** so favourites don't repeat too often, plus an extra nudge toward
  pieces that have never been worn.
- Weighted random pick among the top six looks — always valid, never the same twice.

It understands tops, bottoms, dresses, sarees, ethnic separates, layers, footwear, bags and
accessories, including kurta + jeans and crop top + lehenga combinations.

## Features

- Snap or upload a garment; it is compressed and stored privately on the device.
- Occasions: Daily, Date Night, Party & Wedding, Festival & Traditional, Travel, Work &
  Office — plus her own custom occasions.
- Look of the day (stable for the whole day), shuffle, save, love, “I wore this”.
- **Loved looks** board, **recently worn** archive, and laundry state that removes pieces
  from suggestions until they're clean again.
- **Weather-aware styling** via Open-Meteo: temperature and rain shift the season weighting.
- **Packing assistant** for trips: choose the number of days and get a grouped checklist.
- Search, filters, formality dots and colour swatches in the closet.
- Export / import a JSON backup. Installable PWA with offline shell.
- Optional Supabase sync with email or anonymous sign-in.

## Files

```
index.html                 app shell + icon sprite
css/styles.css             midnight & gold design system
css/fonts.css              self-hosted Playfair Display + Jost
js/app.js                  screens, forms, sheets, weather, packing, PWA
js/engine.js               colour / formality / occasion styling engine
js/db.js                   IndexedDB storage
js/cloud.js                zero-dependency Supabase client
manifest.webmanifest       install metadata + shortcuts
sw.js                      offline service worker
sql/schema.sql             Supabase tables, RLS and photo bucket
scripts/                   local server, font + icon generators
icons/                     gold P monogram at every size
```

## Regenerate assets

```bash
npm run fonts    # refresh self-hosted woff2 files
npm run icons    # re-render the gold-P app icons (Windows PowerShell)
```

## Checks

```bash
npm test         # styling-engine logic and edge cases
npm run smoke    # headless Edge end-to-end pass (writes screenshots/)
```
