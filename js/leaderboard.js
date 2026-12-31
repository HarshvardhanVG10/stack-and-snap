// Safe leaderboard rendering. Everything that comes out of Firestore (display name,
// photo URL, score) is attacker-controlled -- the rules only constrain shape, not
// intent -- so nothing here ever touches innerHTML: rows are built with
// createElement + textContent, photo URLs are allow-listed and scores are clamped.

export const MAX_SCORE = 99999;
export const NAME_MAX = 40;
export const PHOTO_MAX = 400;

const MEDALS = ['\u{1F947}', '\u{1F948}', '\u{1F949}'];

// control chars, zero-width + bidi override/isolate marks (visual spoofing), BOM
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** Plain display name: string only, control/bidi chars removed, <= NAME_MAX characters. */
export function cleanName(raw) {
  const s = typeof raw === 'string' ? raw.replace(UNSAFE_TEXT, '').replace(/\s+/g, ' ').trim() : '';
  const cut = Array.from(s).slice(0, NAME_MAX).join('').trim();
  return cut || 'Player';
}

/** Integer in [0, MAX_SCORE]; anything that is not a finite number becomes 0. */
export function clampScore(raw) {
  const n = typeof raw === 'number' ? raw : (typeof raw === 'string' && raw.length < 24 ? Number(raw) : NaN);
  if (!Number.isFinite(n)) return 0;
  return Math.min(MAX_SCORE, Math.max(0, Math.floor(n)));
}

/**
 * Returns a normalised https URL only for Google profile-photo hosts
 * (*.googleusercontent.com), otherwise null. Rejects javascript:/data:/http:,
 * credentials-in-URL, odd ports, and look-alike hosts such as evilgoogleusercontent.com.
 */
export function safePhotoUrl(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > PHOTO_MAX) return null;
  let u;
  try { u = new URL(raw); } catch (e) { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  if (!host.endsWith('.googleusercontent.com')) return null;
  return u.href;
}

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** One <li> row for a leaderboard entry. `entry` = { id, data } (data comes from Firestore). */
export function buildRow(doc, entry, index, meUid) {
  const data = (entry && entry.data && typeof entry.data === 'object') ? entry.data : {};
  const name = cleanName(data.name);
  const photo = safePhotoUrl(data.photo);
  const isMe = !!meUid && entry && entry.id === meUid;

  const li = el(doc, 'li', isMe ? 'me' : '');
  if (isMe) li.setAttribute('aria-current', 'true');

  li.appendChild(el(doc, 'span', 'rank', MEDALS[index] || String(index + 1)));

  const avatar = el(doc, 'span', 'avatar');
  const initial = Array.from(name)[0] || '?';
  avatar.textContent = initial.toUpperCase();          // placeholder initial; the photo (if any) covers it
  if (photo) {
    const img = doc.createElement('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.decoding = 'async';
    img.addEventListener('error', () => img.remove(), { once: true });   // broken photo -> keep the initial
    img.src = photo;
    avatar.appendChild(img);
  }
  li.appendChild(avatar);

  li.appendChild(el(doc, 'span', 'name', name));
  li.appendChild(el(doc, 'span', 'pts', String(clampScore(data.score))));
  return li;
}

/** Replace the contents of `container` (an <ol>) with up to `max` rows. Returns the row count. */
export function renderRows(doc, container, entries, meUid, max = 10) {
  const frag = doc.createDocumentFragment();
  const list = Array.isArray(entries) ? entries.slice(0, max) : [];
  list.forEach((entry, i) => frag.appendChild(buildRow(doc, entry, i, meUid)));
  container.replaceChildren(frag);
  return list.length;
}
