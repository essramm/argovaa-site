// api/_firebase-auth.js
//
// Checks the Firebase sign-in token the builder sends with a deployment
// (Authorization: Bearer <ID token>), using Google's public signing keys.
// No service account or extra secret is needed.
//
// Env: FIREBASE_PROJECT_ID (default: the site's Firebase project).

import crypto from 'node:crypto';

const PROJECT = process.env.FIREBASE_PROJECT_ID || 'argovaa-3df53';
const CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let certs = null;
let certsUntil = 0;

async function getCerts() {
  if (certs && Date.now() < certsUntil) return certs;
  const r = await fetch(CERTS_URL);
  if (!r.ok) throw new Error('Could not load Google signing keys');
  const maxAge = Number((r.headers.get('cache-control') || '').match(/max-age=(\d+)/)?.[1] || 3600);
  certs = await r.json();
  certsUntil = Date.now() + Math.min(maxAge, 6 * 3600) * 1000;
  return certs;
}

const b64json = (s) => JSON.parse(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));

// Returns { uid, email, emailVerified, provider } or null if the token is not valid.
export async function verifyIdToken(token) {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try { header = b64json(parts[0]); payload = b64json(parts[1]); } catch { return null; }
  if (header.alg !== 'RS256' || !header.kid) return null;

  let keys;
  try { keys = await getCerts(); } catch { return null; }
  let pem = keys[header.kid];
  if (!pem) { certsUntil = 0; try { pem = (await getCerts())[header.kid]; } catch { return null; } }
  if (!pem) return null;

  const ok = crypto.createVerify('RSA-SHA256').update(`${parts[0]}.${parts[1]}`)
    .verify(crypto.createPublicKey(pem), Buffer.from(parts[2].replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
  if (!ok) return null;

  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== PROJECT || payload.iss !== `https://securetoken.google.com/${PROJECT}`) return null;
  if (!payload.sub || typeof payload.sub !== 'string') return null;
  if (!(payload.exp > now) || payload.iat > now + 300 || payload.auth_time > now + 300) return null;

  return {
    uid: payload.sub,
    email: String(payload.email || '').toLowerCase(),
    emailVerified: payload.email_verified === true,
    provider: payload.firebase?.sign_in_provider || '',
  };
}

export function bearer(req) {
  const h = String(req.headers.authorization || '');
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

// Personal email providers. Deploying needs a company email.
const FREE = new Set(`gmail.com googlemail.com yahoo.com yahoo.co.uk yahoo.co.in ymail.com rocketmail.com
hotmail.com hotmail.co.uk outlook.com live.com msn.com passport.com icloud.com me.com mac.com aol.com
proton.me protonmail.com pm.me gmx.com gmx.net gmx.de mail.com email.com zoho.com zohomail.com yandex.com
yandex.ru mail.ru inbox.com hushmail.com tutanota.com tuta.io fastmail.com hey.com qq.com 163.com 126.com
sina.com rediffmail.com comcast.net att.net sbcglobal.net verizon.net cox.net charter.net bellsouth.net
earthlink.net optonline.net web.de t-online.de orange.fr free.fr laposte.net libero.it virgilio.it
btinternet.com sky.com shaw.ca rogers.com naver.com daum.net hanmail.net duck.com mailinator.com
guerrillamail.com 10minutemail.com tempmail.com yopmail.com`.split(/\s+/));

export const emailDomain = (email) => String(email || '').split('@')[1]?.toLowerCase() || '';
export const isPersonalEmail = (email) => FREE.has(emailDomain(email));

// jane@bayviewplumbing.com owns bayviewplumbing.com (and its subdomains).
export function domainMatches(email, website) {
  const d = emailDomain(email).replace(/^(mail|email|corp)\./, '');
  const w = String(website || '').toLowerCase().replace(/^www\./, '');
  if (!d || !w) return false;
  return w === d || w.endsWith('.' + d) || d.endsWith('.' + w);
}
