// Stack & Snap homepage: Google sign-in + online leaderboard (Firebase).
// Loaded as <script type="module" src="js/home-auth.js"> so the CSP needs no inline script.
import { firebaseConfig } from '../firebase-config.js';
import { renderRows, cleanName, clampScore, safePhotoUrl } from './leaderboard.js';

const FIREBASE_CDN = 'https://www.gstatic.com/firebasejs/10.12.2/';

const $ = (id) => document.getElementById(id);
const loginBtn = $('loginBtn');
const userChip = $('userChip');
const userPhoto = $('userPhoto');
const userName = $('userName');
const logoutBtn = $('logoutBtn');
const rows = $('rows');
const boardNote = $('boardNote');

const framed = window.top !== window.self;      // js/home.js blanks the page; do nothing here
const configured = !framed && firebaseConfig && !String(firebaseConfig.apiKey).includes('PASTE');

function readLocalBest() {
  try { return clampScore(parseInt(localStorage.getItem('stackSnapBest') || '0', 10)); }
  catch (e) { return 0; }
}

if (framed) {
  /* nothing to do */
} else if (!configured) {
  boardNote.textContent = 'The online leaderboard & Google sign-in switch on once Firebase is connected (free, 5 min \u2014 see SETUP-FIREBASE.md). Your best score is saved on this device meanwhile.';
  loginBtn.addEventListener('click', () => {
    boardNote.textContent = '\u2699 Sign-in needs the one-time Firebase setup \u2014 open SETUP-FIREBASE.md in the GitHub repo for the 5-minute steps.';
  });
} else {
  start().catch((e) => {
    // Firebase SDK failed to load (offline, blocked, ...): keep the page usable.
    console.warn('Firebase unavailable', e);
    boardNote.textContent = navigator.onLine === false
      ? 'You\u2019re offline \u2014 the leaderboard and sign-in need a connection. You can still play!'
      : 'Couldn\u2019t reach the leaderboard right now. You can still play!';
  });
}

async function start() {
  // Until the SDK has loaded the button must not be dead.
  let signIn = null;
  loginBtn.addEventListener('click', () => {
    if (signIn) signIn();
    else boardNote.textContent = 'Sign-in is still loading\u2026';
  });
  boardNote.textContent = 'Loading leaderboard\u2026';

  const { initializeApp } = await import(FIREBASE_CDN + 'firebase-app.js');
  const { getAuth, GoogleAuthProvider, signInWithPopup, signInWithCredential, onAuthStateChanged, signOut } =
    await import(FIREBASE_CDN + 'firebase-auth.js');
  const { getFirestore, collection, query, orderBy, limit, getDocs, doc, setDoc, getDoc, serverTimestamp } =
    await import(FIREBASE_CDN + 'firebase-firestore.js');

  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);
  let me = null;

  // Google blocks its own OAuth sign-in inside an embedded app WebView, so the
  // packaged Android app uses native sign-in (Capacitor plugin) instead of the
  // browser popup. The native result is then mirrored into this Firebase Auth instance
  // (signInWithCredential below), so onAuthStateChanged and the
  // rest of the leaderboard code need no changes either way.
  const cap = window.Capacitor;
  const isNativeApp = !!(cap && cap.isNativePlatform && cap.isNativePlatform());

  function signInMessage(e) {
    const code = (e && e.code) || '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request' || code === 'auth/user-cancelled') return '';
    if (code === 'auth/popup-blocked') return 'Your browser blocked the sign-in window \u2014 allow pop-ups for this site and try again.';
    if (code === 'auth/network-request-failed') return 'No connection \u2014 check your internet and try again.';
    return 'Sign-in failed' + (code ? ' (' + code.replace(/^auth\//, '') + ')' : '') + '. Please try again.';
  }

  signIn = async () => {
    loginBtn.disabled = true;
    try {
      if (isNativeApp) {
        const res = await cap.Plugins.FirebaseAuthentication.signInWithGoogle();
        // The plugin signs in natively only (skipNativeAuth:false). The leaderboard and score sync use the Firebase JS SDK,
        // so hand it the same Google ID token -- otherwise onAuthStateChanged never fires inside the app.
        const idToken = res && res.credential && res.credential.idToken;
        if (idToken) await signInWithCredential(auth, GoogleAuthProvider.credential(idToken));
      } else {
        await signInWithPopup(auth, new GoogleAuthProvider());
      }
      boardNote.textContent = '';
    } catch (e) {
      boardNote.textContent = signInMessage(e);
    } finally {
      loginBtn.disabled = false;
    }
  };

  logoutBtn.addEventListener('click', async () => {
    logoutBtn.disabled = true;
    try {
      if (isNativeApp) await cap.Plugins.FirebaseAuthentication.signOut();
      await signOut(auth);
    } catch (e) {
      console.warn('sign-out failed', e);
    } finally {
      logoutBtn.disabled = false;
    }
  });

  // Push the locally saved best if it beats the one in the cloud. The payload shape
  // ({name, photo, score, updatedAt}) is exactly what firestore.rules whitelists.
  async function syncLocalBest(user) {
    const localBest = readLocalBest();
    if (localBest <= 0) return;
    try {
      const ref = doc(db, 'scores', user.uid);
      const snap = await getDoc(ref);
      const serverBest = snap.exists() ? clampScore(snap.data().score) : 0;
      if (localBest > serverBest) {
        await setDoc(ref, {
          name: cleanName(user.displayName),
          photo: safePhotoUrl(user.photoURL) || '',
          score: localBest,
          updatedAt: serverTimestamp()
        }, { merge: true });
      }
    } catch (e) {
      console.warn('score sync skipped', e && e.code);   // offline / rules: local best is still saved
    }
  }

  onAuthStateChanged(auth, async (user) => {
    me = user;
    loginBtn.style.display = user ? 'none' : 'inline-flex';
    userChip.style.display = user ? 'flex' : 'none';
    if (user) {
      const photo = safePhotoUrl(user.photoURL);
      if (photo) { userPhoto.src = photo; userPhoto.hidden = false; }
      else { userPhoto.removeAttribute('src'); userPhoto.hidden = true; }
      userName.textContent = cleanName(user.displayName);
      await syncLocalBest(user);
    }
    loadBoard();
  });

  let boardSeq = 0;
  async function loadBoard() {
    const seq = ++boardSeq;
    try {
      const snap = await getDocs(query(collection(db, 'scores'), orderBy('score', 'desc'), limit(10)));
      if (seq !== boardSeq) return;                        // a newer load superseded this one
      const entries = [];
      snap.forEach((d) => entries.push({ id: d.id, data: d.data() }));
      const n = renderRows(document, rows, entries, me && me.uid, 10);
      if (n === 0 && snap.metadata && snap.metadata.fromCache) {
        // offline: an empty *cached* result does not mean the board is empty
        boardNote.textContent = 'You\u2019re offline \u2014 the leaderboard will load when you\u2019re back online.';
      } else {
        boardNote.textContent = n === 0 ? 'No scores yet \u2014 be the first on the board!' : '';
      }
    } catch (e) {
      if (seq !== boardSeq) return;
      console.warn('leaderboard load failed', e && e.code);
      boardNote.textContent = navigator.onLine === false
        ? 'You\u2019re offline \u2014 the leaderboard will load when you\u2019re back online.'
        : 'Couldn\u2019t load the leaderboard right now.';
    }
  }

  // Returning from the game with the back button restores this page from the bfcache.
  window.addEventListener('pageshow', (e) => { if (e.persisted) loadBoard(); });
  window.addEventListener('online', loadBoard);
}
