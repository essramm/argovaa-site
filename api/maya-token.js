// api/maya-token.js
//
// Gives a website visitor a short-lived ticket to talk to Maya, Skale Labs’ AI
// assistant. The ticket is a LiveKit access token for a brand-new private room,
// and it asks LiveKit to send the "maya" agent into that room.
//
//   POST /api/maya-token   ->  200 { url, token, room }
//
// The LiveKit API secret stays in Vercel's environment variables; the browser
// only ever sees a token that expires in 10 minutes and works for one room.
//
// Required env vars: LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET
// Optional env var:  ALLOWED_ORIGINS (comma-separated extra origins)

import crypto from 'node:crypto';

const AGENT_NAME = 'maya';
const TOKEN_TTL_SECONDS = 10 * 60;

const BASE_ORIGINS = ['https://skalelabs.ai', 'https://www.skalelabs.ai'];

// Best-effort abuse brake: max tokens per IP per window, per server instance.
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX = 6;
const hits = new Map(); // ip -> [timestamps]

function isAllowed(origin) {
  if (!origin) return false;
  const extra = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if ([...BASE_ORIGINS, ...extra].includes(origin)) return true;
  // This project's own Vercel preview deployments.
  try {
    const host = new URL(origin).hostname;
    return host.endsWith('.vercel.app') && host.includes('skalelabs');
  } catch {
    return false;
  }
}

function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear(); // keep memory bounded
  return list.length > RATE_MAX;
}

function b64url(input) {
  return Buffer.from(input).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

// Builds the same JWT that LiveKit's server SDK produces (HS256).
function liveKitToken({ apiKey, apiSecret, identity, name, room }) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    iss: apiKey,
    sub: identity,
    name,
    nbf: now,
    exp: now + TOKEN_TTL_SECONDS,
    video: {
      room,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    },
    roomConfig: {
      // Tells Maya which company she represents on this site (see agent.py BRANDS).
      agents: [{ agentName: AGENT_NAME, metadata: JSON.stringify({ brand: 'skalelabs' }) }],
    },
  };
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = crypto.createHmac('sha256', apiSecret).update(unsigned).digest('base64')
    .replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${unsigned}.${sig}`;
}

export default async function handler(req, res) {
  const origin = req.headers.origin;
  if (isAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!isAllowed(origin)) return res.status(403).json({ error: 'Origin not allowed' });

  const { LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET } = process.env;
  if (!LIVEKIT_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) {
    console.error('maya-token: LiveKit env vars are not set');
    return res.status(500).json({ error: 'Maya is not configured yet' });
  }

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (rateLimited(ip)) {
    return res.status(429).json({ error: 'Too many calls. Please try again in a few minutes.' });
  }

  const id = crypto.randomBytes(6).toString('hex');
  const room = `maya-${id}`;
  const token = liveKitToken({
    apiKey: LIVEKIT_API_KEY,
    apiSecret: LIVEKIT_API_SECRET,
    identity: `visitor-${id}`,
    name: 'Visitor',
    room,
  });

  return res.status(200).json({ url: LIVEKIT_URL, token, room });
}
