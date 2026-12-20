// api/benchmarks.js
//
// Live data for the Model leaderboard (benchmarks.html).
//
//   GET /api/benchmarks  ->  200 { updated_at, sources, models: [...] }
//
// Prices, context length and quality scores come from OpenRouter's public model
// list (no key needed). If ARTIFICIAL_ANALYSIS_API_KEY is set in Vercel, measured
// output speed and time to first token are added from Artificial Analysis.
// Vercel's CDN caches the response for an hour, so visitors always get data that
// is at most an hour old without calling the sources on every page view.

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/models';
const AA_URLS = [
  'https://artificialanalysis.ai/api/v2/language/models',
  'https://artificialanalysis.ai/api/v2/data/llms/models',
];

// Labs shown on the leaderboard, keyed by OpenRouter id prefix.
const LABS = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  'meta-llama': 'Meta',
  meta: 'Meta',
  mistralai: 'Mistral',
  deepseek: 'DeepSeek',
  'x-ai': 'xAI',
  qwen: 'Qwen',
};
const PER_LAB = 3; // newest general-purpose models per lab

async function getJson(url, headers = {}, ms = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { headers, signal: ctrl.signal });
    if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

const perMillion = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1e6 * 1000) / 1000 : null;
};
// "Anthropic: Claude Opus 5.5 (max)" -> "claudeopus55"
const key = (name) =>
  String(name || '')
    .replace(/^[^:]*:\s*/, '')
    .replace(/\([^)]*\)/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

function pickOpenRouterModels(list) {
  const byLab = {};
  for (const m of list) {
    const [prefix] = String(m.id || '').split('/');
    const lab = LABS[prefix];
    if (!lab) continue;
    if (m.id.includes(':') || m.id.startsWith('~')) continue; // :free, :batch, :tee variants and aliases
    if (/-\d{4}$|-\d{4}-\d{2}-\d{2}$|-\d{8}$/.test(m.id)) continue; // dated snapshots
    const out = m.architecture?.output_modalities;
    if (Array.isArray(out) && (out.length !== 1 || out[0] !== 'text')) continue; // text models only
    const input = perMillion(m.pricing?.prompt);
    const output = perMillion(m.pricing?.completion);
    if (input == null || output == null) continue;
    (byLab[lab] ||= []).push({
      id: m.id,
      name: String(m.name || m.id).replace(/^[^:]*:\s*/, ''),
      provider: lab,
      created: m.created || 0,
      context_length: m.context_length || m.top_provider?.context_length || null,
      input_per_1m: input,
      output_per_1m: output,
      open_weight: !!m.is_open_weight,
      intelligence: m.benchmarks?.artificial_analysis?.intelligence_index ?? null,
      speed_tps: null,
      ttft_s: null,
    });
  }
  return Object.values(byLab).flatMap((models) =>
    models.sort((a, b) => b.created - a.created).slice(0, PER_LAB)
  );
}

async function getArtificialAnalysis(apiKey) {
  for (const url of AA_URLS) {
    try {
      const j = await getJson(url, { 'x-api-key': apiKey });
      const rows = Array.isArray(j) ? j : j.data || j.models || [];
      if (rows.length) return rows;
    } catch (e) {
      console.warn('Artificial Analysis:', e.message);
    }
  }
  return [];
}

function mergeSpeed(models, aaRows) {
  const best = new Map();
  for (const r of aaRows) {
    const k = key(r.name || r.slug);
    const perf = r.performance || r.performance_v3 || r;
    const tps = perf.median_output_tokens_per_second ?? perf.mean_output_tokens_per_second ?? null;
    const ttft = perf.median_time_to_first_token_seconds ?? null;
    const iq = r.evaluations?.artificial_analysis_intelligence_index ?? null;
    const prev = best.get(k);
    if (!prev || (iq ?? 0) > (prev.iq ?? 0)) best.set(k, { tps, ttft, iq });
  }
  for (const m of models) {
    const hit = best.get(key(m.name));
    if (!hit) continue;
    if (typeof hit.tps === 'number') m.speed_tps = Math.round(hit.tps);
    if (typeof hit.ttft === 'number') m.ttft_s = Math.round(hit.ttft * 100) / 100;
    if (m.intelligence == null && typeof hit.iq === 'number') m.intelligence = hit.iq;
  }
}

export default async function handler(req, res) {
  try {
    const or = await getJson(OPENROUTER_URL);
    const models = pickOpenRouterModels(or.data || []);
    let speed = false;
    const aaKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    if (aaKey) {
      const rows = await getArtificialAnalysis(aaKey);
      mergeSpeed(models, rows);
      speed = models.some((m) => m.speed_tps != null);
    }
    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
    res.status(200).json({
      updated_at: new Date().toISOString(),
      sources: { openrouter: true, artificial_analysis: speed },
      models,
    });
  } catch (e) {
    console.error('benchmarks:', e);
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: 'Could not load live model data right now.' });
  }
}
