# F&S trip site: setup and maintenance guide

A private, phone-first trip website hosted on **GitHub Pages**, with **Sign in with Google** so the travellers never need to type a passphrase.

> This file is public, like the rest of the repo. Never put trip details, email addresses, the passphrase or the site key in it. The full `trip.json` reference is in `content/README.md` on Jadon's computer.

**Live site:** <https://jan2212.github.io/FS-Honeymoon/> (the capital letters matter)

---

## Contents

1. [How it works](#1-how-it-works)
2. [What you need](#2-what-you-need)
3. [Updating the trip and publishing](#3-updating-the-trip-and-publishing)
4. [Set up Sign in with Google](#4-set-up-sign-in-with-google) ← start here for SSO
5. [Hand it over to the travellers](#5-hand-it-over-to-the-travellers)
6. [Maintenance](#6-maintenance)
7. [Troubleshooting](#7-troubleshooting)

Also: [Live location](#live-location)

---

## 1. How it works

```
content/  (your computer only, never on GitHub)
   │  node tools/build.mjs   ← encrypts with the passphrase
   ▼
docs/data/  (encrypted)  ──git push──▶  GitHub Pages  ──▶  phone
                                                          │
                       Sign in with Google ───────────────┤
                                                          ▼
          Apps Script key server: "is this email allowed?" ──yes──▶ returns the key
```

- GitHub Pages sites are **always public**, so everything on it is encrypted. Without the key, a visitor sees only a lock screen.
- **The passphrase** is the master key. Only you need it, for building. It also works as a backup way in.
- **Sign in with Google** is how the travellers get in. A small Google Apps Script checks that their Google account is on the allowlist, then gives their phone the key. The phone keeps it, so the site then works **offline**.
- The allowlist and key live in the Apps Script's private **Script Properties**, never in this repo.

| Where | What | Public? |
|---|---|---|
| `content/` | trip data, photos, PDFs, private notes | **No.** Never committed (see [Keep content/ private](#keep-content-private)) |
| `docs/` | the website plus encrypted data | Yes (that's what Pages serves) |
| `docs/auth.json` | Google client ID and key server URL | Yes. Neither is secret |
| `apps-script/Code.gs` | key server code (contains no secrets) | Yes |
| `tools/` | build, preview and key tools | Yes |

---

## 2. What you need

- **Node.js 18+** (`node --version`). Nothing to install with npm.
- **git**, signed in to GitHub as the account that owns the repo (VS Code's Source Control panel does this for you).
- A **Google account** for Google Cloud and Apps Script. See [Which Google account?](#which-google-account) first.

### Keep content/ private

This repo has no `.gitignore`. Instead, `content/` is excluded in **`.git/info/exclude`**, which only applies on this computer. If you ever clone the repo somewhere else, add `content/` to that file there before doing anything:

```bash
echo "content/" >> .git/info/exclude
```

Before every commit, run `git status`. If anything under `content/` appears, **stop**.

---

## 3. Updating the trip and publishing

```bash
# 1. edit content/trip.json, or add photos/PDFs to content/
node tools/build.mjs          # 2. encrypt (asks for the passphrase)
node tools/serve.mjs          # 3. preview at http://localhost:8080
git pull                      # 4. bring in any edits made on github.com
git add docs                  # 5. publish
git status                    #    nothing under content/!
git commit -m "Update trip"
git push
```

You can also preview with VS Code's **Live Server** (click **Go Live**). `.vscode/settings.json` already points it at `docs/` on port 5501.

To preview a date during the trip: `http://localhost:8080/?now=2026-12-19T05:00:00Z`

### Adding documents (tickets, visas, insurance…)

Every document has a fixed file name, listed in **`content/documents/CHECKLIST.md`** (private) along with where to find the original.

1. Download the PDF (or a photo of a paper document, `.jpg`/`.png`).
2. Save it into `content/documents/` under its name from the checklist, e.g. `16-klm-etickets.pdf`. For one file each, add a suffix: `16-klm-etickets-fredi.pdf`, `16-klm-etickets-sophie.pdf`.
3. Run `node tools/build.mjs`. It attaches the file automatically (no `trip.json` editing), and prints **"Documents in the app: x of 28"** plus the ones still missing. A wrongly named file gets a warning.
4. Push. On the phones, **Documents → Save all to this phone** stores them for offline use.

**GitHub Pages settings** (already done): Settings → Pages → *Deploy from a branch* → `main` → `/docs`. After each push, the *pages build and deployment* run in the **Actions** tab goes green within a minute or two. That's GitHub publishing; it doesn't interfere with anything else.

---

## 4. Set up Sign in with Google

About 30 minutes, all in the browser, in three parts: **A** Google Cloud, **B** Apps Script, **C** connect the site.

### Which Google account?

Use the **same account for Parts A and B**.

- The travellers' accounts belong to **different organisations** (different email domains). So the sign-in screen must be **External**, not Internal.
- If you use a **company Google Workspace** account, its admin may block two things this needs: **External** sign-in apps, and Apps Script web apps with access set to **"Anyone"**. If you hit either, use a **personal Gmail account** for Parts A and B instead. That's simpler and fine for this.

---

### Part A: Google Cloud (OAuth client ID)

1. Go to <https://console.cloud.google.com/> and sign in.
2. **Create a project:** project picker (top left) → **New project** → name `fs-trip-site` → **Create**. Make sure it's selected.
3. **Set up the sign-in screen:** menu ☰ → **APIs & Services → OAuth consent screen** (newer consoles call it **Google Auth Platform**) → **Get started**.
   - **App name:** `F&S`
   - **User support email:** your email
   - **Audience:** **External**
   - **Contact information:** your email
   - Agree to the policy → **Create**
4. **Add the allowed people as test users:** **Audience** → **Test users** → **Add users** → enter the three Google emails → **Save**.
   Leave **Publishing status** on **Testing**. That's an extra lock: Google won't even start a sign-in for anyone else. (Testing mode is fine; the site only asks for name and email.)
5. **Create the client ID:** **Clients** (or **APIs & Services → Credentials → Create credentials → OAuth client ID**):
   - **Application type:** **Web application**
   - **Name:** `F&S site`
   - **Authorised JavaScript origins**: add all four:
     ```
     https://jan2212.github.io
     http://localhost
     http://localhost:5501
     http://localhost:8080
     ```
   - **Authorised redirect URIs:** leave empty.
   - **Create.**
6. **Copy the Client ID.** It looks like `1234567890-abc….apps.googleusercontent.com`. You don't need the client secret.

> New origins can take a few minutes to start working.

---

### Part B: Apps Script (the key server)

1. **Get the site key.** In VS Code's terminal, in this folder:
   ```bash
   node tools/site-key.mjs
   ```
   Enter the passphrase. It prints a line like `q3J…=`. Keep it on screen for step 5. **Treat it like the passphrase:** don't paste it in chats, email or this repo.
2. Go to <https://script.google.com/> → **New project**. Click "Untitled project" and rename it `F&S key server`.
3. Delete everything in `Code.gs`, then paste in the whole of [`apps-script/Code.gs`](apps-script/Code.gs) from this repo. Click **💾 Save**.
4. **Project Settings** (⚙ on the left) → scroll to **Script properties** → **Add script property**.
5. Add these three (names exactly as written, values without quotes):

   | Property | Value |
   |---|---|
   | `CLIENT_ID` | the Client ID from Part A, step 6 |
   | `ALLOWED_EMAILS` | the three Google emails, comma-separated, no spaces needed |
   | `SITE_KEY` | the line printed in step 1 |

   **Save script properties.**
6. **Deploy:** **Deploy** (top right) → **New deployment** → ⚙ next to "Select type" → **Web app**:
   - **Description:** `v1`
   - **Execute as:** **Me**
   - **Who has access:** **Anyone**. It's safe: the script does its own checks, and returns nothing to anyone not on the list.
   - **Deploy.**
7. **Authorise:** Google asks for permission. Choose your account. If you see *"Google hasn't verified this app"*, click **Advanced → Go to F&S key server (unsafe)**. It's your own script. Then **Allow**. It only needs to "connect to an external service", which is Google's own token check.
8. **Copy the Web app URL.** It ends in `/exec`.
9. **Check it:** open that URL in a browser. It should say *"F&S key server is running."*

---

### Part C: Connect the site

1. Open [`docs/auth.json`](docs/auth.json) and fill in both values:
   ```json
   {
     "googleClientId": "1234567890-abc….apps.googleusercontent.com",
     "keyEndpoint": "https://script.google.com/macros/s/AKfy…/exec"
   }
   ```
2. **Test locally:** start Live Server (or `node tools/serve.mjs`) and open the site in a **private/incognito window**, so no saved key gets in the way.
   - You should see **Sign in with Google** above the passphrase box.
   - Sign in with one of the allowed accounts. The site should open.
   - Try an account that **isn't** allowed. It should be refused (in Testing mode, Google itself blocks it).
3. **Publish:**
   ```bash
   git pull
   git add docs/auth.json
   git commit -m "Turn on Sign in with Google"
   git push
   ```
4. After a minute or two, test on the live site in a private window, **on a phone as well**.

---

## 5. Hand it over to the travellers

1. Send them the link: <https://jan2212.github.io/FS-Honeymoon/>
2. Before the trip, while on Wi-Fi, each of them should, **on their own phone**:
   1. **Add it to the home screen first.** iPhone, in Safari: Share → **Add to Home Screen**. Android, in Chrome: ⋮ → **Install app** / **Add to Home screen**.
   2. **Open it from the home-screen icon**, tap **Sign in with Google** and keep **Remember on this device** ticked.
      *On iPhone, the home-screen app and Safari keep separate storage, so sign in inside the home-screen app, not just in Safari.*
   3. Go to **Documents → Save all to this phone**, so documents and photos work offline.
3. Check with them that it opens in **flight mode**. If so, they're set for places with no signal.
4. If Google sign-in won't work on a phone, the passphrase still opens it. Send it separately from the link.

---

## Live location

The homepage map and the Map page show a **blue dot** where the travellers were last seen, and a **line** of where they've been. The trip log on the homepage says "📍 Last seen near … · 2 h ago".

**How it works:**
- On a phone, tap **Share our location** (above the map). The browser asks for location permission once.
- While the site is **open** on that phone, it sends a position whenever they've moved 300 m or every 15 minutes. **Websites can't track in the background.** When the site is closed, nothing is sent, so the dot shows where it was last open. Opening the site once or twice a day is enough for a good log.
- With no signal, positions are queued on the phone ("3 waiting to send") and sent when it's back online.
- Everyone who can unlock the site can see the location. Positions are stored in the Apps Script's Script Properties (`LOC_LAST`, `LOC_T_<date>`), which only the script owner can open.
- To stop sharing on a phone, tap **Sharing from this phone · Stop**.
- **After the trip, wipe the data:** in the Apps Script editor, choose `clearLocations` in the function menu and click **▶ Run**.

**Turning it on (one-off):** live location uses the same Apps Script as Google sign-in, so after updating `apps-script/Code.gs`, redeploy it:
1. Paste the new `apps-script/Code.gs` over the old code in the Apps Script editor → **💾 Save**.
2. **Deploy → Manage deployments → ✏️ (edit) → Version: New version → Deploy.** This keeps the same URL, so `docs/auth.json` doesn't change.
3. `SITE_KEY` must match the current passphrase (it does if Google sign-in works).

---

## 6. Maintenance

| Task | What to do |
|---|---|
| Update trip details | [Section 3](#3-updating-the-trip-and-publishing). Normal builds keep the same key, so nothing to change in Apps Script. |
| Add or remove a person | Apps Script → Project Settings → edit `ALLOWED_EMAILS`. Also edit **Test users** in Google Cloud. |
| Lock someone out completely | Removing them stops new sign-ins, but a phone that already has the key keeps it. To revoke it: `node tools/build.mjs --rotate` (new passphrase) → `node tools/site-key.mjs` → update `SITE_KEY` → push. Everyone then signs in again. |
| Change the passphrase | Same as above. **Always** update `SITE_KEY` after `--rotate`, or Google sign-in stops working. |
| Edit `Code.gs` | Deploy → **Manage deployments** → ✏️ → Version: **New version** → Deploy. This keeps the same URL. ("New deployment" creates a new URL, and you'd have to update `auth.json`.) |
| See who signed in | Apps Script → **Executions**. Every attempt is logged with the email. |
| Turn Google sign-in off | Empty both values in `docs/auth.json` and push. The site goes back to the passphrase only. |

---

## 7. Troubleshooting

| Problem | Fix |
|---|---|
| **404 "File not found"** on the live site | Check the capitals: `/FS-Honeymoon/`, not `/fs-honeymoon/`. After a push or settings change, wait 1–2 minutes. Check Settings → Pages shows `main` and `/docs`. |
| **No Google button** on the lock screen | `docs/auth.json` is empty or not pushed yet, or the phone is offline. Hard-refresh (Ctrl+Shift+R). |
| Google says **"origin_mismatch"**, or **"The given origin is not allowed"** | The exact address (including `http`/`https` and port) is missing from **Authorised JavaScript origins** in Part A. Add it and wait a few minutes. |
| Google says **"Access blocked: … has not completed the Google verification process"** | That account isn't a **test user** (Part A, step 4). |
| Site says **"… doesn't have access"** | That email isn't in `ALLOWED_EMAILS`, or it's spelled differently. Check which account they picked. |
| Site says **"Google sign-in isn't set up yet"** | One of the three Script Properties is missing. |
| Site says **"the Google key wasn't" updated** | The passphrase was changed. Run `node tools/site-key.mjs` and update `SITE_KEY`. |
| Site says **"Couldn't reach the sign-in service"** | No connection, or the `keyEndpoint` URL is wrong. Open it in a browser: it should say *"F&S key server is running."* If you get a Google login page or "access denied", redeploy with **Who has access: Anyone**. |
| "Anyone" isn't offered when deploying | Your Workspace admin restricts it. Use a personal Gmail account for Parts A and B (see [Which Google account?](#which-google-account)). |
| **No "Share our location" button** | `keyEndpoint` is empty in `docs/auth.json`. |
| **Location never appears** | Redeploy the Apps Script as a **New version** ([Live location](#live-location)). Check `SITE_KEY` matches the current passphrase (`node tools/site-key.mjs`). |
| **`git push` rejected ("fetch first")** | Someone edited on github.com. Run `git pull`, then push again. |
| **"That isn't the passphrase of the last build"** | You typed a different passphrase. Use the original, or `--rotate` on purpose (then update `SITE_KEY`). |
| A phone shows **old data** | Open the site while online and wait a few seconds. It updates by itself. |
