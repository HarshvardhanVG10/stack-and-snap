// Score sync: when signed in (via the homepage), new bests upload automatically.
import { firebaseConfig } from '../firebase-config.js';
const configured = firebaseConfig && !String(firebaseConfig.apiKey).includes('PASTE');
if (configured) {
  const { initializeApp } = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js');
  const { getAuth, onAuthStateChanged } = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js');
  const { getFirestore, doc, getDoc, setDoc, serverTimestamp } =
    await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);
  let user = null, serverBest = 0;
  onAuthStateChanged(auth, async (u) => {
    user = u;
    if (u) {
      try {
        const snap = await getDoc(doc(db, 'scores', u.uid));
        serverBest = snap.exists() ? (snap.data().score || 0) : 0;
      } catch (e) { serverBest = 0; }
    }
  });
  // Everything we send is validated/clamped first: the leaderboard shows it to strangers, and the Firestore rules refuse anything odd.
  const cleanName = (n) => String(n || 'Player').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 40) || 'Player';
  const cleanPhoto = (u) => { try { const x = new URL(String(u || '')); return x.protocol === 'https:' && x.href.length <= 400 ? x.href : ''; } catch (e) { return ''; } };
  window.__submitScore = async (raw) => {
    const score = Math.min(99999, Math.max(0, Math.floor(Number(raw))));
    if (!user || !Number.isFinite(score) || !(score > serverBest)) return;
    serverBest = score;
    try {
      await setDoc(doc(db, 'scores', user.uid), {
        name: cleanName(user.displayName),
        photo: cleanPhoto(user.photoURL),
        score: score,
        updatedAt: serverTimestamp()
      }, { merge: true });
    } catch (e) { /* offline or rules issue — local best is still saved */ }
  };
}
