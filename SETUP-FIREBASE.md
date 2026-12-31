# Switch on Google sign-in + the online leaderboard (one-time, ~5 minutes, free)

The homepage and game are already fully wired for Firebase. They stay in
"coming soon" mode until you paste your project config. Steps:

## 1. Create the Firebase project
1. Go to https://console.firebase.google.com and sign in with your Google account.
2. **Add project** → name it `stack-and-snap` → Google Analytics can stay OFF → Create.

## 2. Register the web app and get the config
1. In the project overview, click the **`</>` (Web)** icon → nickname `web` → **Register app**.
2. It shows a `firebaseConfig = { ... }` block. Copy the values into
   [`firebase-config.js`](firebase-config.js) in this repo (replace the PASTE_ placeholders).

## 3. Enable Google sign-in
1. Left menu: **Build → Authentication → Get started**.
2. **Sign-in method** tab → **Google** → Enable → pick your support email → Save.
3. Still in Authentication: **Settings → Authorized domains → Add domain** →
   add `harshvardhanvg10.github.io`.

## 4. Create the leaderboard database
1. Left menu: **Build → Firestore Database → Create database** →
   **Start in production mode** → pick any region → Enable.
2. Open the **Rules** tab and replace everything with the contents of
   [`firestore.rules`](firestore.rules) (see **Hardened rules** below).
3. **Publish**.

## 5. Push the config
Commit and push the edited `firebase-config.js` (these keys are public by
design — the security lives in the rules above):

```
git add firebase-config.js
git commit -m "Connect Firebase"
git push
```

Two minutes later: Google sign-in works on the homepage, every signed-in
player's best score uploads automatically after each game, and the top-10
leaderboard is live for everyone.

Note: like any client-side game, a determined cheater could still post a fake
score (the rules cap it at 99,999, only ever let it go up, and rate-limit it).
Fine for a fun leaderboard; a tamper-proof one needs server-side validation
(see below).

## Hardened rules (manual step for the repo owner)

`firestore.rules` in this repo is the tightened rule set. **Nothing deploys it
automatically: pushing to GitHub does NOT change your live database rules.** You
must publish it yourself, once (and again whenever the file changes):

**Option A: paste into the console (no tools needed)**
1. Open https://console.firebase.google.com -> project `stack-and-snap` ->
   **Build -> Firestore Database -> Rules**.
2. Select everything, delete it, paste the full contents of `firestore.rules`.
3. Click **Publish**. Takes effect in about a minute.

**Option B: Firebase CLI**
```
npm i -g firebase-tools
firebase login
firebase deploy --only firestore:rules --project stack-and-snap
```
(`firebase.json` already points at `firestore.rules`.)

What the rules enforce for `/scores/{uid}`:
- anyone can read the board (list queries must use `limit()` of 50 or less);
  only the signed-in owner can create/update their own document; nobody can delete
- fields are whitelisted: `name`, `photo`, `score`, `updatedAt` (`name` + `score`
  required, `photo` + `updatedAt` optional)
- `name`: string, 1-40 characters; `score`: whole number 0-99,999 that can never go down;
  `photo`: empty or an `https://` URL of at most 400 characters
- `updatedAt` must be the server time (`serverTimestamp()`), and once a document has
  it, writes must be at least 3 seconds apart

These accept exactly what the current homepage and game write
(`{ name, photo, score, updatedAt }` with `merge: true`), so already-installed
copies keep working. Google display names longer than 40 characters are
truncated by the current clients; very old cached copies that do not truncate
would have their (rare) long-name writes refused until they update.

### Limits: what rules cannot do
A client-side game cannot be made fully cheat-proof with rules alone: anyone can
open dev tools and submit a score of 99,999 for their own account. To go further:

1. **Enable App Check** (Firebase console -> Build -> App Check -> register the web
   app with reCAPTCHA Enterprise/v3, and the Android app with Play Integrity), then
   **enforce** it for Cloud Firestore. This stops scripts and other apps from
   writing to your database with your public keys. The game clients must send App
   Check tokens before enforcement is switched on, otherwise writes will fail, so
   treat this as a separate change.
2. **Restrict the web API key by HTTP referrer.** Google Cloud Console ->
   APIs & Services -> Credentials -> the "Browser key" used in `firebase-config.js` ->
   *Application restrictions: Websites* -> allow `https://harshvardhanvg10.github.io/*`
   and `https://stack-and-snap.firebaseapp.com/*` (the Android app loads the same
   github.io site, so it is covered; test sign-in on the web **and** in the app after
   saving). Also under *API restrictions* limit the key to Identity Toolkit, Token
   Service and Cloud Firestore.
3. For a truly tamper-proof board, validate scores on the server (a Cloud Function
   that replays/validates a game run and writes the score), and let clients only read.
