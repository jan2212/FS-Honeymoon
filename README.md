# F&S Honeymoon: private trip website

A mobile-first website for Fredi and Sophie's honeymoon (12 Dec 2026 – 6 Jan 2027). It has the itinerary, an interactive map, one page per leg, key documents, contacts and photos. It's built from `Honeymoon_Website_Design.md`.

It's a static site (plain HTML, CSS and JavaScript, no framework), hosted free on **GitHub Pages**.

---

## How privacy works

GitHub Pages sites are always **public**, even when the repository is private. Anyone with the URL can download the files. So this site never publishes readable trip data:

- All trip content lives in `content/`: the itinerary (`trip.json`), photos and PDFs. **`content/` is in `.gitignore` and never goes to GitHub.**
- `node tools/build.mjs` encrypts that content with a passphrase you choose (AES-256-GCM, with the key derived using PBKDF2-SHA256 at 310,000 iterations). It writes the encrypted output to `docs/data/`.
- GitHub publishes only `docs/`: the app code plus encrypted files. When Fredi or Sophie open the site, they enter the passphrase and the browser decrypts everything locally.
- Without the passphrase, a visitor sees a lock screen. Booking refs, photos, names of hotels and documents can't be read. The only things visible are the code, the number and size of the encrypted files, and when they changed.
- Search engines are told not to index the site (`robots.txt` and a `noindex` meta tag).

The site is only as strong as the passphrase. Use **four or more random words** (for example `lantern-okapi-mango-drizzle`). Share it with Fredi and Sophie in person or by Signal/WhatsApp, never in the same message as the URL, and never in the repo.

> Passport scans, passport numbers, card details and passwords should still never go into `content/`, even though it's encrypted (design spec §10).

---

## What you need

- A **GitHub account**.
- **git**.
- **Node.js 18 or newer** (`node --version` to check). There's nothing to `npm install`; the tools only use Node's built-in modules.

---

## First-time setup (about 15 minutes)

### 1. Create the GitHub repository

1. On GitHub, click **New repository**.
2. Name it, for example `fs-honeymoon`. Avoid putting names or "honeymoon" in it if you'd rather the URL be less obvious.
3. **Public or private:**
   - On a **free** GitHub plan, Pages only works with a **public** repo. That's fine, because only encrypted data is pushed.
   - With **GitHub Pro/Team**, you can use a private repo. The *site* is still public, but the code stays private.
4. Don't add a README, `.gitignore` or licence (this folder already has them). Click **Create repository**.

### 2. Push this folder to it

This folder (`fs-honeymoon/`) is already a git repository on `main`, with the site committed and `content/` excluded. Connect it to GitHub and push:

```bash
git remote add origin https://github.com/<your-username>/fs-honeymoon.git
git push -u origin main
```

Before every commit, run `git status`. If it ever lists anything in `content/`, stop: the `.gitignore` is missing or was edited.

### 3. Build the encrypted data

```bash
node tools/build.mjs
```

1. It checks `content/trip.json` for mistakes (unknown leg, bad date or time, missing file) and lists anything to fix.
2. It asks for a passphrase twice the first time, then once on each later build.
3. It writes `docs/data/bundle.json` and `docs/data/f/*.bin`.

After the first build, later builds **refuse to run with a different passphrase**. That way a typo can't lock Fredi and Sophie out by accident. See [Changing the passphrase](#changing-the-passphrase).

You can also pass the passphrase as an environment variable, `SITE_PASSPHRASE='…' node tools/build.mjs`. It then ends up in your shell history, so the prompt is safer.

### 4. Preview locally

```bash
node tools/serve.mjs
```

Open <http://localhost:8080>, enter the passphrase and click through every page. To see the site as it will look during the trip (today highlighted, "Next up", countdown), add a date to the URL:

```
http://localhost:8080/?now=2026-12-19T05:00:00Z
```

Opening `index.html` straight from the file system won't work. Browsers only allow decryption over `https://` or `localhost`.

### 5. Publish the encrypted data

```bash
git add docs
git status            # again: nothing under content/
git commit -m "Build trip data"
git push
```

### 6. Turn on GitHub Pages

1. In the repo, go to **Settings → Pages**.
2. Under **Build and deployment → Source**, choose **Deploy from a branch**.
3. Set **Branch** to `main` and the folder to **`/docs`**, then click **Save**.
4. After about a minute, the URL appears at the top of the page, for example `https://<your-username>.github.io/fs-honeymoon/`.
5. Tick **Enforce HTTPS** if it's offered.

### 7. Share it with Fredi and Sophie

1. Send them the URL, then send the passphrase **separately**.
2. Ask them to open it on their phones **before they leave**, with "Remember on this device" ticked. That stores the key on the phone, so the site opens offline without the passphrase.
3. Ask them to **add it to the home screen**:
   - **iPhone (Safari):** Share → *Add to Home Screen*.
   - **Android (Chrome):** ⋮ menu → *Install app* or *Add to Home screen*.
4. Ask them to tap **Documents → "Save all to this phone"** once on Wi-Fi. That downloads every document and photo for offline use in Bwindi, Kusini and Sussurro.

---

## Sign in with Google (optional, about 20 minutes)

With this set up, Fredi and Sophie can open the site with their Google account instead of typing the passphrase. The passphrase still works as a fallback.

**How it works:** the lock screen shows a **Sign in with Google** button. Google gives the browser a signed token, and the site sends it to a small Apps Script web app (`apps-script/Code.gs`). The script checks the token with Google and, if the email is on its allowlist, returns the decryption key. The phone stores the key, so after one sign-in the site opens offline. The allowlist and the key live in the script's **Script Properties**, never in this repo (the repo and site are public).

### 1. Google Cloud: create the OAuth client

1. Go to <https://console.cloud.google.com/>, create a project (e.g. `fs-honeymoon`), and select it.
2. **APIs & Services → OAuth consent screen** (Google Auth Platform → Branding/Audience): app name `F&S`, your email as support and developer contact. Audience: **External**. You can leave it in **Testing** and add the three emails as **test users**, which is an extra lock: no one else can even sign in. (Testing mode is fine here because the site only asks for the basic profile and email.)
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**, type **Web application**.
4. Under **Authorised JavaScript origins**, add:
   - `https://jadon-holy.github.io`
   - `http://localhost`
   - `http://localhost:5501` (Live Server)
   - `http://localhost:8080` (`node tools/serve.mjs`)

   No redirect URIs are needed.
5. Copy the **Client ID** (ends in `.apps.googleusercontent.com`).

### 2. Apps Script: the key server

1. Go to <https://script.google.com/> → **New project**, name it `F&S key server`.
2. Replace the contents of `Code.gs` with `apps-script/Code.gs` from this repo.
3. Get the key: in this folder run `node tools/site-key.mjs` and enter the passphrase.
4. **Project Settings (⚙) → Script properties → Add script property**, three times:

   | Property | Value |
   |---|---|
   | `CLIENT_ID` | the Client ID from step 1 |
   | `ALLOWED_EMAILS` | the three Google account emails, comma-separated (keep them out of this repo, which is public) |
   | `SITE_KEY` | the output of `node tools/site-key.mjs` |

5. **Deploy → New deployment → ⚙ Web app.** Execute as: **Me**. Who has access: **Anyone** (the script does its own checks). Click **Deploy**, approve the permissions (it only needs to call Google's token check), and copy the **Web app URL** (ends in `/exec`).

### 3. Point the site at them

Edit `docs/auth.json` (it's public, and neither value is secret):

```json
{
  "googleClientId": "1234…apps.googleusercontent.com",
  "keyEndpoint": "https://script.google.com/macros/s/AKfy…/exec"
}
```

Check it locally (Live Server or `node tools/serve.mjs`), then commit and push. With both values empty, the site shows only the passphrase, as before.

### Keeping it working

- **After `node tools/build.mjs --rotate`**, run `node tools/site-key.mjs` again and update `SITE_KEY`. Until then, Google sign-in says the key is out of date and asks for the passphrase. Normal builds don't change the key.
- **If you edit `Code.gs`**, use **Deploy → Manage deployments → ✏️ → Version: New version**, so the URL stays the same.
- **Adding or removing someone:** edit `ALLOWED_EMAILS` (and the test users, if you kept Testing mode). Removing someone stops new sign-ins, but a phone that already has the key keeps it. To cut a device off completely, `--rotate` and update `SITE_KEY`.
- **Who signed in:** Apps Script → **Executions** logs every attempt with the email.

---

## Updating the trip

Every page is generated from **one file, `content/trip.json`**. To change anything:

```bash
# 1. edit content/trip.json (and/or add files to content/)
node tools/build.mjs          # 2. re-encrypt
node tools/serve.mjs          # 3. optional: check it locally
git add docs && git commit -m "Update: Aerolink times" && git push   # 4. publish
```

Phones get the update the next time they're online and open the site. A small "Updated with the latest trip details" message appears.

### `trip.json` reference

| Section | What it controls |
|---|---|
| `meta` | `updated` (shown in the footer) and `maintainer` (your name and phone, shown in the footer and on Contacts). |
| `trip` | Title, travellers, dates, the "Married …" pill, and the short story text on the homepage. |
| `timezones` | Time zone codes and UTC offsets. Every time in the file is **local time**, tagged with one of these codes. |
| `map` | Map tile source (see [Map tiles](#map-tiles)). |
| `airports` | Codes, names and coordinates, used for flight lines on the map. |
| `legs` | One entry per leg: name, flag, hero word, tint colour, dates, intro, pills, card chips, `todo` (open items, which also set the card badge), `pack` (Pack & know), `warnings` (the red box), and an optional hero `image`. |
| `places` | Map pins. Set `"approx": true` when the location isn't verified. |
| `roads` | Solid road-transfer lines between two places. |
| `flights` | `dep`/`arr` as `"09:30"` or `null` (shown as **TBC**), `depTz`/`arrTz`, `arrDays: 1` for next-day arrival, `ref`, `seats`, `baggage`, `notes`, `status`. |
| `stays` | Property, `checkIn`/`checkOut` dates, room, board, `includes`, `ref` + `refLabel`, `phone`, `website`, `email`, optional `image` + `credit`, `status`. |
| `transfers` | Date, optional `time`, from, to, provider, type, `driver` (`null` shows TBC), notes, status. |
| `activities` | Leave `date` empty for things that happen "during the stay". |
| `documents` | Title, `traveller` (`fredi`/`sophie`/`both`), `leg` (or `"all"`), `file` (path inside `content/`, or `null`), `where` (a note on where the original lives), status. |
| `contacts` | `leg` (or `"all"` for emergency and insurance), name, org, role, phones (a list), email, url. |
| `albums` | Shared photo album links per leg, plus `all` (see [Photos](#photos)). |
| `photos` | Curated photos: `file`, `leg` (`couple` or a leg id), caption, alt text. |
| `openItems` | Trip-wide to-dos shown on the Documents page. |

**Status values:** `ok` (green ✅), `warn` (amber ⚠️) or `missing` (red ❌/❓). Any empty value (`null` or `""`) appears as a dashed **TBC** pill, so gaps are visible rather than hidden.

**When something is resolved,** update the item (time, ref, driver …), set its `status` to `ok`, and remove the line from that leg's `todo` list. The badge on the leg card counts the `todo` items.

### Adding documents (PDFs)

1. Save the PDF into `content/documents/`, for example `content/documents/klm-eticket-fredi.pdf`.
2. Set that document's `file` in `trip.json` to `"documents/klm-eticket-fredi.pdf"`.
3. Rebuild. The card gets **Open** and **Download** buttons.

### Adding place photos (lodges, hero images)

1. Download images from each property's website or press kit (see design spec §8.2). Most lodges will send a press kit to booked guests.
2. Resize them to about **1600–2400 px on the long edge** and save into `content/photos/places/`.
3. Reference them:
   - **Leg hero and card:** `"image": "photos/places/bwindi.jpg"` on the leg. Leg images also crossfade in the homepage hero.
   - **Stay card:** `"image": "photos/places/kusini.jpg", "credit": "Nomad Tanzania"` on the stay.

Until an image is set, the site shows an illustrated landscape in the leg's colour.

### Photos

GitHub Pages can't accept uploads, so photos work in two parts:

1. **Fredi and Sophie add photos to a shared album.** Create one Google Photos shared album (or one per leg) with "collaborate" switched on. Paste the link(s) into `albums` in `trip.json`. The **＋ Add photos** buttons then open the album. Google Photos handles bad signal well, because it queues uploads and retries.
2. **You curate favourites onto the site.** Drop JPEGs into `content/photos/trip/<leg>/`, for example `content/photos/trip/uganda/gorillas-1.jpg`. Every build adds them to that leg's photo strip and the Photos page automatically. Add an entry to `photos` instead if you want a caption.

Resize photos before adding them, since every byte has to download over safari signal:

```bash
# macOS
sips -Z 1600 *.jpg
# ImageMagick (any OS); also removes GPS location data
mogrify -resize 1600x1600\> -strip *.jpg
```

iPhone HEIC files need exporting as JPEG first (the build warns you).

### Changing the passphrase

```bash
node tools/build.mjs --rotate
git add docs && git commit -m "Rotate passphrase" && git push
```

Every device is asked for the new passphrase the next time it goes online. Avoid doing this during the trip. If a device has been offline, it keeps working with the data it already has.

### Backing up `content/`

`content/` is deliberately **not** in git, so this folder is the only copy. Keep a backup somewhere private, such as the private Drive folder already used for the trip. If you lose it, the site keeps working, but you can't update it.

---

## Features (mapped to the design spec)

| Spec | Where |
|---|---|
| §4 Homepage: hero, facts strip with countdown / "Next up", couple section with animated flight path, map, "Pick the Leg" cards + filter bar, day-by-day timeline, teasers, footer | `#/` |
| §5 Interactive map: leg-tinted pins (the current leg pulses), dashed great-circle flight lines with ✈️ tooltips, road lines, popovers with "Open leg →", country labels that zoom in, **List view** | `#/map`, homepage, every leg page |
| §6 Leg pages: hero, at a glance, open items / warnings, map, day by day, flights, stays, transfers, activities, pack & know, contacts, documents, photos, prev/next | `#/uganda`, `#/johannesburg`, `#/mozambique`, `#/tanzania` |
| §7 Documents: filter by traveller and leg, status, Open / Download, **Print pack**, **Save all to this phone** | `#/documents`, `#/print` |
| §9 Photos: leg chips, masonry grid, full-screen viewer with swipe / keys / download, Add photos | `#/photos` |
| §10 **Hide refs** toggle (👁 in the nav blurs all booking refs), offline mode with an "Offline · last synced …" badge, local times with zone labels, **Lock this device** | Everywhere |
| §12 Phone-first layout, bottom tab bar (Today · Map · Docs · Photos), 44 px tap targets, `prefers-reduced-motion` respected | Everywhere |

---

## Map tiles

The map uses **OpenStreetMap** tiles, toned down to grey to match the palette. They're free and need no key. They suit a site used by three people. (CARTO's Positron tiles, named in the spec, now require an API key.)

To use a different style, change `map` in `trip.json`. For example, with a free [MapTiler](https://www.maptiler.com/) key:

```json
"map": {
  "tiles": "https://api.maptiler.com/maps/dataviz-light/{z}/{x}/{y}.png?key=YOUR_KEY",
  "attribution": "© MapTiler © OpenStreetMap contributors",
  "soften": false
}
```

Map tiles need signal. Offline, the pins and lines still draw, but the background may be blank. **List view** works without a connection.

---

## Before you share it: checklist

- [ ] **Get Fredi and Sophie's OK for both photos.** The wedding photo includes several young children. If in doubt, remove that entry from `photos` in `trip.json` or crop the image to the couple (spec §4.2).
- [ ] Add your phone number in `meta.maintainer`.
- [ ] Add **A&K's 24 h helpline** to the A&K contact once the final documents arrive.
- [ ] Check the embassy links on the Contacts page (`*.diplo.de`), and add phone numbers.
- [ ] Check the map pins marked `approx` (Sussurro, Kusini, Entamanu, the lodges) against each property's own map.
- [ ] Add PDFs for the key documents (`content/documents/`).
- [ ] Work through the `todo` lists and `openItems` as answers come in.

### Where the data differs from the design spec

The spec was written from `Fredi_Sophie_Honeymoon_Status.md`. The site uses the newer **"Honeymoon Travel Overview"** (from Fredi's inbox) where the two disagree:

- **Johannesburg is Zevenster Boutique Hotel** (both nights booked and paid), not Giglio. The page's hero word is still "Joburg".
- **UR710 leaves at 09:30 → 12:45** (the spec has 08:30 → 11:45).
- **Qatar is QR082 + QR1383, PNR 7EHGXD, arriving 15:30**, with seats 10D/10G.
- **JNB ⇄ VNX is Airlink 4Z260 / 4Z263, ref 7PQS49.** The spec had these as unknown.
- **Protea is confirmed** (Booking.com refs, luggage storage confirmed).
- The **Sussurro road transfer** is chosen and included in the booking.
- The site shows **23 nights** in hotels, counted from the stays; the spec says 24. The 12 Dec and 5 Jan nights are on planes.
- New warnings: the **phishing email** about Sussurro, and the **birthday dinner** request that went to Sussurro although 3 Jan is at Entamanu.

---

## Project structure

```
fs-honeymoon/
├── content/                ← PRIVATE, git-ignored. Edit this.
│   ├── trip.json           ← all trip data
│   ├── photos/couple/      ← wedding photos (already resized, location data removed)
│   ├── photos/places/      ← lodge / hero images you add
│   ├── photos/trip/<leg>/  ← their trip photos, added automatically
│   └── documents/          ← PDFs
├── docs/                   ← PUBLISHED by GitHub Pages
│   ├── index.html
│   ├── assets/             ← app.js, styles.css, icons
│   ├── data/               ← encrypted output of the build (commit this)
│   ├── sw.js               ← offline support
│   ├── auth.json           ← public Google sign-in settings (client ID, key server URL)
│   └── manifest.webmanifest, robots.txt, .nojekyll
├── apps-script/
│   └── Code.gs             ← the key server for Sign in with Google (paste into Apps Script)
└── tools/
    ├── build.mjs           ← checks + encrypts content/ → docs/data/
    ├── site-key.mjs        ← prints the key for the Apps Script SITE_KEY property
    └── serve.mjs           ← local preview server
```

`npm run build`, `npm run rotate` and `npm run serve` are shortcuts for the same tools.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| The site says **"Not built yet"** | Run `node tools/build.mjs`, then commit and push `docs/data/`. |
| **"That isn't the passphrase of the last build"** | You typed a different passphrase. Use the original, or `--rotate` if you mean to change it. |
| GitHub Pages shows a **404** | Check Settings → Pages is set to `main` and `/docs`. Wait a minute after pushing. |
| A phone still shows **old data** | Open the site while online and wait a few seconds, or pull to refresh. The service worker always tries the network first. |
| Someone forgot the passphrase on a device | Give it to them again. **Lock this device** (in the footer or menu) clears the stored key. |
| A photo doesn't show | Check the path in `trip.json` is relative to `content/` (`photos/…`, not `content/photos/…`). The build lists missing files. |
| The build complains about a date or time | Dates are `YYYY-MM-DD`, times are `HH:MM` (24 h), and an unknown time is `null`. |
