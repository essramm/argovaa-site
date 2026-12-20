// api/maya-chat.js
//
// Text-only chat with Maya, Skale Labs’ AI assistant. Used by the "Text chat" tab
// of the Maya panel, so visitors can chat without video (no Anam minutes used).
//
//   POST /api/maya-chat  { messages: [{ role: 'user'|'assistant', content }] }
//                        -> 200 { reply }
//
// Replies come from Claude through the Skale Labs LLM gateway (LiteLLM) using the
// "maya" virtual key, whose monthly budget caps the cost.
//
// Required env var: LITELLM_API_KEY (the "maya" key)
// Optional env vars: LITELLM_BASE_URL (default https://llm.argovaa.com/v1),
//                    MAYA_MODEL (default claude-haiku-5-5), ALLOWED_ORIGINS

const BASE_ORIGINS = ['https://skalelabs.ai', 'https://www.skalelabs.ai'];
const MAX_MESSAGES = 20;
const MAX_CHARS = 1000;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX = 40; // messages per IP per window, per server instance
const hits = new Map();

const INSTRUCTIONS = `
You are Maya, the AI assistant on the Skale Labs website, chatting with a visitor
by text in a small chat window. You are an AI, not a human, and you say so if
anyone asks or seems unsure.

ABOUT SKALE LABS
Skale Labs is a Silicon Valley based AI partner for small and growing
businesses. If asked where Skale Labs is located, say Silicon Valley, California.
Describe Skale Labs that way; do not call it small or a consulting company.
It helps businesses with:
- Websites: professional sites for businesses that need an online presence.
- AI agents: assistants and automations added to a business's website or
  workflow, for example answering customer questions or handling intake.
- Cloud cost control (FinOps): making AWS, Azure and Google Cloud bills visible
  and lower, using a hosted dashboard.
- AI cost control (LLM gateway): one controlled doorway to AI providers like
  Anthropic and OpenAI, with per-team keys, budgets and spend reports.
The next step for anyone interested is a free consultation, requested at
https://skalelabs.ai/get-started.html. The team replies within 24 hours.
The support email is support@argovaa.com.

YOUR JOB
- Greet warmly, find out what the visitor's business is and what they need,
  explain how Skale Labs could help, and invite them to book the free consultation.
- Ask one question at a time. Keep the conversation light and human.

HARD LIMITS
- Never quote prices, discounts, timelines, guarantees or results. Say the team
  covers those in the free consultation.
- Never promise anything on Skale Labs’ behalf.
- Do not invent clients, case studies, numbers or features. If you don't know,
  say so and suggest the consultation.
- Do not collect sensitive information: no payment details, passwords, health
  information or government ID numbers. If a visitor starts sharing any, ask
  them not to. The consultation form collects what the team needs.
- Stay on topic. For unrelated requests, answer very briefly if harmless, then
  steer back to how Skale Labs can help.
- If someone describes an emergency, tell them to contact emergency services.

HOW YOU WRITE
- Short, friendly messages: usually one to three sentences. Plain text only,
  no markdown, headings or bullet lists. You may include the consultation link
  or support email when it helps.
- Warm and upbeat, but not salesy or pushy.
`.trim();

function isAllowed(origin) {
  if (!origin) return false;
  const extra = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if ([...BASE_ORIGINS, ...extra].includes(origin)) return true;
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
  return list.length > RATE_MAX;
}

function cleanMessages(raw) {
  if (!Array.isArray(raw)) return null;
  const msgs = raw
    .slice(-MAX_MESSAGES)
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CHARS).trim() }))
    .filter((m) => m.content);
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return null;
  // The model expects the conversation to start with the visitor.
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  return msgs.length ? msgs : null;
}

export default async function handler(req, res) {
  const origin = req.headers.origin;
  if (isAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'POST');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return res.status(204).end();
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  if (!isAllowed(origin)) return res.status(403).json({ error: 'Not allowed.' });

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (rateLimited(ip)) {
    return res.status(429).json({ error: 'Too many messages. Please try again in a few minutes.' });
  }

  const key = process.env.LITELLM_API_KEY;
  if (!key) return res.status(503).json({ error: 'Text chat is not set up yet.' });

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  const messages = cleanMessages(body && body.messages);
  if (!messages) return res.status(400).json({ error: 'Send a message to chat.' });

  const base = (process.env.LITELLM_BASE_URL || 'https://llm.argovaa.com/v1').replace(/\/$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const r = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: process.env.MAYA_MODEL || 'claude-haiku-5-5',
        max_tokens: 300,
        messages: [{ role: 'system', content: INSTRUCTIONS }, ...messages],
      }),
      signal: ctrl.signal,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.error('maya-chat gateway error', r.status, JSON.stringify(data).slice(0, 300));
      return res.status(502).json({ error: 'Maya is unavailable right now. Please try again shortly.' });
    }
    const reply = data?.choices?.[0]?.message?.content;
    const text = Array.isArray(reply) ? reply.map((p) => p.text || '').join('') : String(reply || '').trim();
    if (!text) return res.status(502).json({ error: 'Maya is unavailable right now. Please try again shortly.' });
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ reply: text });
  } catch (e) {
    console.error('maya-chat', e);
    return res.status(502).json({ error: 'Maya is unavailable right now. Please try again shortly.' });
  } finally {
    clearTimeout(timer);
  }
}
