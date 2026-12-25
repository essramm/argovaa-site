// api/_agent-token.js
//
// Helpers shared by /api/agent-deploy and /api/agent-run (the leading underscore
// keeps Vercel from exposing this file as a route).
//
// A deployed agent needs no database: its settings (name, instructions, the
// website it may run on) are compressed and encrypted with AES-256-GCM into an
// "agent key" that goes in the customer's embed snippet. Only this server can
// read it, and any change to it makes it invalid, so nobody can edit an agent's
// rules or move it to another website by changing the snippet.
//
// Secret: AGENT_TOKEN_SECRET if set (recommended, any long random string).
// Otherwise it is derived from LIVEKIT_API_SECRET, which both sites already have.
// Changing the secret invalidates every agent already deployed.

import crypto from 'node:crypto';
import zlib from 'node:zlib';

const PREFIX = 'ag1.';

// Removes characters the model API rejects: half of a two-part character (often
// left by PDF extraction or by cutting text at a length limit) and control codes.
export function cleanText(s) {
  return String(s || '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

function key() {
  const base = process.env.AGENT_TOKEN_SECRET || process.env.LIVEKIT_API_SECRET;
  if (!base) return null;
  return crypto.createHmac('sha256', base).update('skale-agent-token-v1').digest();
}

const b64u = (buf) => buf.toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const unb64u = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

export function sealAgent(agent) {
  const k = key();
  if (!k) throw new Error('No signing secret configured');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', k, iv);
  const body = zlib.deflateRawSync(Buffer.from(JSON.stringify(agent)));
  const enc = Buffer.concat([cipher.update(body), cipher.final()]);
  return PREFIX + b64u(Buffer.concat([iv, cipher.getAuthTag(), enc]));
}

export function openAgent(token) {
  const k = key();
  if (!k || typeof token !== 'string' || !token.startsWith(PREFIX) || token.length > 60000) return null;
  try {
    const raw = unb64u(token.slice(PREFIX.length));
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', k, iv);
    decipher.setAuthTag(tag);
    const body = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
    const agent = JSON.parse(zlib.inflateRawSync(body).toString('utf8'));
    return agent && agent.v === 1 ? agent : null;
  } catch {
    return null;
  }
}

// "https://www.Example.com/path" or "example.com" -> "example.com"
export function cleanDomain(input) {
  let s = String(input || '').trim().toLowerCase();
  if (!s) return '';
  if (!/^https?:\/\//.test(s)) s = 'https://' + s;
  try {
    const host = new URL(s).hostname.replace(/^www\./, '');
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : '';
  } catch {
    return '';
  }
}

// Our own sites, where the builder runs and agents can be tried out.
export function isOwnSite(origin) {
  try {
    const host = new URL(origin).hostname;
    if (['skalelabs.ai', 'www.skalelabs.ai', 'skalelabs.ai', 'www.skalelabs.ai'].includes(host)) return true;
    if (host === 'localhost' && !process.env.VERCEL_ENV) return true; // local testing only
    return host.endsWith('.vercel.app') && (host.includes('skalelabs') || host.includes('skalelabs'));
  } catch {
    return false;
  }
}

// May this agent answer on the page at `origin`? Its own website (and any
// subdomain of it), plus our own sites for testing.
export function originAllowed(agent, origin) {
  if (!origin) return false;
  if (isOwnSite(origin)) return true;
  try {
    const host = new URL(origin).hostname.toLowerCase().replace(/^www\./, '');
    return (agent.d || []).some((d) => host === d || host.endsWith('.' + d));
  } catch {
    return false;
  }
}

// Best-effort per-instance rate limiting.
const hits = new Map();
export function limited(bucket, max, windowMs) {
  const now = Date.now();
  const list = (hits.get(bucket) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(bucket, list);
  if (hits.size > 5000) hits.clear();
  return list.length > max;
}

export function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
}
