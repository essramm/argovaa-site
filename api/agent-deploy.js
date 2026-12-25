// api/agent-deploy.js
//
// Turns an agent built in the agent builder into an embeddable agent.
//
//   POST /api/agent-deploy
//     { name, instructions, website, greeting?, color?, template?, knowledge? }
//   knowledge: plain text from documents uploaded in the builder (up to 30,000 characters)
//   -> 200 { id, agentKey, name, website }
//
// Only our own site (the builder page) may call this. The returned agentKey goes
// in the customer's embed snippet; see api/_agent-token.js for how it works.

import crypto from 'node:crypto';
import { sealAgent, cleanDomain, isOwnSite, limited, clientIp, cleanText } from './_agent-token.js';

const MAX_NAME = 60;
const MAX_INSTRUCTIONS = 4000;
const MAX_GREETING = 240;
const MAX_KNOWLEDGE = 30000; // text from uploaded documents, kept inside the sealed key

export default async function handler(req, res) {
  const origin = req.headers.origin;
  if (isOwnSite(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'POST');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return res.status(204).end();
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  if (!isOwnSite(origin)) return res.status(403).json({ error: 'Not allowed.' });
  if (limited('deploy:' + clientIp(req), 10, 60 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many deployments from this network. Try again in an hour.' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  body = body || {};

  const name = String(body.name || '').trim().slice(0, MAX_NAME);
  const instructions = cleanText(String(body.instructions || '').trim().slice(0, MAX_INSTRUCTIONS));
  const website = cleanDomain(body.website);
  const greeting = String(body.greeting || '').trim().slice(0, MAX_GREETING);
  const color = /^#[0-9a-fA-F]{6}$/.test(body.color || '') ? body.color : '#2f5bff';
  const template = String(body.template || '').trim().slice(0, 80);
  const knowledge = cleanText(String(body.knowledge || '').trim().slice(0, MAX_KNOWLEDGE));

  if (!name) return res.status(400).json({ error: 'Give your agent a name.' });
  if (!instructions) return res.status(400).json({ error: 'Add instructions for your agent.' });
  if (!website) return res.status(400).json({ error: 'Enter the website where the agent will run, like yourbusiness.com.' });

  const id = 'ag_' + crypto.randomBytes(5).toString('hex');
  try {
    const agentKey = sealAgent({
      v: 1, id, n: name, p: instructions, d: [website],
      g: greeting || `Hi! I'm ${name}. How can I help you today?`,
      c: color, t: template, ...(knowledge ? { k: knowledge } : {}), iat: Math.floor(Date.now() / 1000),
    });
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ id, agentKey, name, website });
  } catch (e) {
    console.error('agent-deploy', e);
    return res.status(503).json({ error: 'Deployment is not set up yet.' });
  }
}
