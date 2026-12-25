// api/agent-source.js
//
// Imports a snapshot of a data source for the agent builder's "Connect your data" step.
//
//   POST /api/agent-source { type, ...fields } -> { name, text, items, chars, truncated }
//
// type is one of: sheets, api, s3, pg, mysql, mongo, slack.
// The builder adds the returned text to the agent's reference documents, so the
// deployed agent answers from it. Connection details are used for this one request
// and never stored or logged. Database queries run in read-only transactions.
// Only our own site (the builder page) may call this.

import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { isOwnSite, limited, clientIp, cleanText } from './_agent-token.js';

export const config = { maxDuration: 30 };

const MAX_CHARS = 30000;   // same as the agent's document limit
const MAX_ROWS = 500;
const MAX_FETCH = 5 * 1024 * 1024;
const TIMEOUT = 10000;

class UserError extends Error {}
const fail = (msg) => { throw new UserError(msg); };

// ── Safety: only public internet addresses ──────────────────────────────────
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const l = ip.toLowerCase();
  if (l.startsWith('::ffff:')) return privateIp(l.slice(7));
  return l === '::' || l === '::1' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80');
}

async function assertPublicHost(host) {
  if (process.env.SOURCE_ALLOW_PRIVATE === '1') return; // local testing only
  host = String(host || '').replace(/^\[|\]$/g, '');
  if (!host) fail('Missing a host name.');
  let addrs = [];
  try { addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }); }
  catch { fail(`Could not find ${host}. Check the address.`); }
  if (!addrs.length || addrs.some((a) => privateIp(a.address))) {
    fail(`${host} is on a private network, so it can't be reached from here. Use an address that's reachable from the internet.`);
  }
}

// fetch with a timeout, a size cap and checked redirects.
async function getUrl(url, { headers = {}, method = 'GET' } = {}, hops = 0) {
  let u;
  try { u = new URL(url); } catch { fail('That is not a valid web address.'); }
  if (!/^https?:$/.test(u.protocol)) fail('Use an http:// or https:// address.');
  await assertPublicHost(u.hostname);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
  let r;
  try {
    r = await fetch(u, { method, headers, redirect: 'manual', signal: ctrl.signal });
  } catch (e) {
    fail(e.name === 'AbortError' ? `${u.hostname} took too long to answer.` : `Could not reach ${u.hostname}.`);
  } finally {
    clearTimeout(timer);
  }
  if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
    if (hops >= 4) fail('Too many redirects.');
    return getUrl(new URL(r.headers.get('location'), u).href, { headers: hops ? {} : headers, method }, hops + 1);
  }
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_FETCH) fail('That response is larger than 5 MB.');
  return { status: r.status, ok: r.ok, headers: r.headers, body: buf, url: u.href };
}

// ── Formatting ──────────────────────────────────────────────────────────────
const cell = (v) => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v)) return '[binary]';
  if (v && v._bsontype) return String(v);
  if (typeof v === 'object') { try { return JSON.stringify(v); } catch { return String(v); } }
  return String(v);
};
const oneLine = (s) => cell(s).replace(/\s+/g, ' ').trim();

function rowsToText(rows, cols) {
  if (!rows.length) return '(no rows)';
  cols = cols || [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return [cols.join(' | '), ...rows.map((r) => cols.map((c) => oneLine(r[c])).join(' | '))].join('\n');
}

function parseCsv(text) {
  const rows = []; let row = []; let f = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(f); f = ''; rows.push(row); row = [];
    } else f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

const stripHtml = (h) => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+/g, ' ')
  .replace(/\n\s*\n+/g, '\n\n').trim();

function jsonToText(data) {
  const arr = Array.isArray(data) ? data
    : data && typeof data === 'object'
      ? Object.values(data).find((v) => Array.isArray(v) && v.length && typeof v[0] === 'object')
      : null;
  if (arr && arr.length && arr.every((x) => x && typeof x === 'object' && !Array.isArray(x))) {
    return { text: rowsToText(arr.slice(0, MAX_ROWS)), items: Math.min(arr.length, MAX_ROWS) };
  }
  return { text: JSON.stringify(data, null, 1), items: Array.isArray(data) ? data.length : 1 };
}

// ── Google Sheets (shared "anyone with the link") ───────────────────────────
async function fromSheets({ url }) {
  const m = String(url || '').match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
  if (!m) fail('Paste the full Google Sheets link, like https://docs.google.com/spreadsheets/d/…');
  const gid = (String(url).match(/[#&?]gid=(\d+)/) || [])[1] || '0';
  const r = await getUrl(`https://docs.google.com/spreadsheets/d/${m[1]}/export?format=csv&gid=${gid}`);
  const type = r.headers.get('content-type') || '';
  if (!r.ok || type.includes('text/html')) {
    fail('Google wouldn\'t share that sheet. In Google Sheets, click Share and set General access to "Anyone with the link" (Viewer), then try again.');
  }
  const rows = parseCsv(r.body.toString('utf8'));
  if (!rows.length) fail('That sheet is empty.');
  const [head, ...data] = rows;
  const cols = head.map((h, i) => h.trim() || `Column ${i + 1}`);
  const objs = data.slice(0, MAX_ROWS).map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i] ?? ''])));
  return { name: `Google Sheet (${cols.length} columns)`, text: rowsToText(objs, cols), items: objs.length };
}

// ── REST API (GET) ──────────────────────────────────────────────────────────
async function fromApi({ url, headerName, headerValue }) {
  const headers = { Accept: 'application/json, text/plain;q=0.9, */*;q=0.5', 'User-Agent': 'AgentBuilder/1.0' };
  const hn = String(headerName || '').trim();
  if (hn) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(hn)) fail('The header name can only use letters, numbers and dashes.');
    headers[hn] = String(headerValue || '').slice(0, 2000);
  }
  const r = await getUrl(url, { headers });
  if (r.status === 401 || r.status === 403) fail(`The API refused access (${r.status}). Check the header and key.`);
  if (!r.ok) fail(`The API answered with an error (${r.status}).`);
  const type = r.headers.get('content-type') || '';
  const raw = r.body.toString('utf8');
  let out;
  if (type.includes('json') || /^\s*[[{]/.test(raw)) {
    let data; try { data = JSON.parse(raw); } catch { fail('The API sent JSON that could not be read.'); }
    out = jsonToText(data);
  } else if (type.includes('html')) out = { text: stripHtml(raw), items: 1 };
  else out = { text: raw, items: 1 };
  return { name: `REST API: ${new URL(r.url).hostname}`, ...out };
}

// ── Amazon S3 (public, or with an access key) ───────────────────────────────
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

function s3Url(bucket, region, key = '', query = {}) {
  const pathStyle = bucket.includes('.');
  const host = pathStyle ? `s3.${region}.amazonaws.com` : `${bucket}.s3.${region}.amazonaws.com`;
  const path = (pathStyle ? `/${bucket}` : '') + '/' + key.split('/').map(enc).join('/');
  const qs = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k])}`).join('&');
  return { host, path, qs, url: `https://${host}${path}${qs ? '?' + qs : ''}` };
}

function s3Headers({ host, path, qs }, region, creds) {
  if (!creds) return {};
  const now = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = now.slice(0, 8);
  const h = { host, 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD', 'x-amz-date': now };
  if (creds.session) h['x-amz-security-token'] = creds.session;
  const names = Object.keys(h).sort();
  const canon = ['GET', path, qs, names.map((n) => `${n}:${h[n]}`).join('\n') + '\n', names.join(';'), 'UNSIGNED-PAYLOAD'].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', now, scope, sha(canon)].join('\n');
  const k = hmac(hmac(hmac(hmac('AWS4' + creds.secret, day), region), 's3'), 'aws4_request');
  const sig = crypto.createHmac('sha256', k).update(toSign).digest('hex');
  const { host: _h, ...rest } = h;
  return { ...rest, Authorization: `AWS4-HMAC-SHA256 Credential=${creds.id}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}` };
}

async function s3Get(bucket, region, key, query, creds) {
  const u = s3Url(bucket, region, key, query);
  return getUrl(u.url, { headers: s3Headers(u, region, creds) });
}

const TEXT_FILES = /\.(txt|csv|tsv|json|md|markdown|log|xml|html?|yaml|yml)$/i;
const xmlDecode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

async function fromS3({ location, region, accessKeyId, secretAccessKey, sessionToken }) {
  const loc = String(location || '').trim();
  let bucket, prefix = '';
  let m;
  if ((m = loc.match(/^s3:\/\/([^/]+)\/?(.*)$/i))) [, bucket, prefix] = m;
  else if ((m = loc.match(/^https?:\/\/([^.]+(?:\.[^.]+)*?)\.s3[.-](?:([a-z0-9-]+)\.)?amazonaws\.com\/?(.*)$/i))) { bucket = m[1]; region = region || m[2]; prefix = m[3]; }
  else if ((m = loc.match(/^https?:\/\/s3[.-](?:([a-z0-9-]+)\.)?amazonaws\.com\/([^/]+)\/?(.*)$/i))) { region = region || m[1]; bucket = m[2]; prefix = m[3]; }
  else fail('Enter the bucket as s3://bucket-name/folder/ (the folder is optional).');
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) fail('That bucket name is not valid.');
  prefix = decodeURIComponent(prefix || '');
  region = String(region || 'us-east-1').trim().toLowerCase();
  if (!/^[a-z]{2}(-gov)?-[a-z]+-\d$/.test(region)) fail('That region is not valid, like us-west-2.');
  const creds = accessKeyId ? { id: String(accessKeyId).trim(), secret: String(secretAccessKey || '').trim(), session: String(sessionToken || '').trim() } : null;
  if (creds && !creds.secret) fail('Add the secret access key, or leave both key fields empty for a public bucket.');

  let list = await s3Get(bucket, region, '', { 'list-type': '2', prefix, 'max-keys': '1000' }, creds);
  const realRegion = list.headers.get('x-amz-bucket-region');
  if (!list.ok && realRegion && realRegion !== region) {
    region = realRegion;
    list = await s3Get(bucket, region, '', { 'list-type': '2', prefix, 'max-keys': '1000' }, creds);
  }
  const xml = list.body.toString('utf8');
  if (!list.ok) {
    const code = (xml.match(/<Code>([^<]+)/) || [])[1] || list.status;
    if (code === 'NoSuchBucket') fail('That bucket does not exist.');
    if (code === 'AccessDenied' || list.status === 403) fail(creds ? 'Access denied. The key needs s3:ListBucket and s3:GetObject on this bucket.' : 'This bucket is not public. Add an access key that can read it.');
    if (/Signature|InvalidAccessKeyId/.test(code)) fail('The access key or secret is wrong.');
    fail(`S3 answered with an error (${code}).`);
  }
  const keys = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)]
    .map((c) => ({ key: xmlDecode((c[1].match(/<Key>([\s\S]*?)<\/Key>/) || [])[1] || ''), size: Number((c[1].match(/<Size>(\d+)/) || [])[1] || 0) }))
    .filter((o) => o.key && !o.key.endsWith('/'));
  const readable = keys.filter((o) => TEXT_FILES.test(o.key) && o.size <= 2 * 1024 * 1024);
  if (!keys.length) fail('No files found there.');
  if (!readable.length) fail(`Found ${keys.length} files, but none are text files this can read (txt, csv, json, md, html, xml, yaml under 2 MB).`);

  const parts = []; let total = 0; let read = 0;
  for (const o of readable.slice(0, 25)) {
    if (total >= MAX_CHARS) break;
    const r = await s3Get(bucket, region, o.key, {}, creds);
    if (!r.ok) continue;
    let t = r.body.toString('utf8');
    if (/\.html?$/i.test(o.key)) t = stripHtml(t);
    else if (/\.json$/i.test(o.key)) { try { t = jsonToText(JSON.parse(t)).text; } catch {} }
    parts.push(`--- ${o.key} ---\n${t.trim()}`);
    total += t.length; read++;
  }
  if (!read) fail('Could not read any of the files.');
  return { name: `S3: ${bucket}${prefix ? '/' + prefix : ''} (${read} file${read > 1 ? 's' : ''})`, text: parts.join('\n\n'), items: read };
}

// ── SQL databases ───────────────────────────────────────────────────────────
function checkQuery(sql) {
  const q = String(sql || '').trim().replace(/;\s*$/, '');
  if (!q) return '';
  if (q.includes(';')) fail('Run one query at a time.');
  if (!/^(select|with|table|show|describe|desc|explain)\b/i.test(q)) fail('Only read queries are allowed: start with SELECT.');
  return q;
}

function dbUrl(conn, schemes) {
  let u;
  try { u = new URL(String(conn || '').trim()); } catch { fail(`Paste a connection string like ${schemes[0]}://user:password@host:port/database`); }
  if (!schemes.includes(u.protocol.replace(':', ''))) fail(`The connection string should start with ${schemes[0]}://`);
  if (!u.hostname) fail('The connection string is missing the host.');
  return u;
}

const friendlyDbError = (e, what) => {
  const m = String(e && (e.code || e.message) || '');
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return `Could not find the ${what} server. Check the host name.`;
  if (/ECONNREFUSED|ETIMEDOUT|timeout|Timed out/i.test(m)) return `Could not connect to the ${what} server. Check the host and port, and that it accepts connections from the internet.`;
  if (/password|authentication|Access denied|28P01|ER_ACCESS_DENIED|bad auth/i.test(m)) return 'The username or password was rejected.';
  if (/does not exist|Unknown database|ER_BAD_DB|3D000/i.test(m)) return 'That database does not exist.';
  if (/42P01|ER_NO_SUCH_TABLE|doesn't exist/i.test(m)) return 'That table does not exist.';
  if (/42601|ER_PARSE_ERROR|syntax/i.test(m)) return 'There is a mistake in the query.';
  if (/read-only|READ ONLY|25006|ER_CANT_EXECUTE_IN_READ_ONLY/i.test(m)) return 'Only read queries are allowed.';
  if (/57014|max_execution_time|statement timeout|interrupted/i.test(m)) return 'The query took too long (over 8 seconds). Add a WHERE or LIMIT.';
  return `The ${what} server returned an error: ${String(e && e.message || m).slice(0, 160)}`;
};

async function fromPostgres({ conn, query }) {
  const u = dbUrl(conn, ['postgres', 'postgresql']);
  await assertPublicHost(u.hostname);
  const q = checkQuery(query);
  const { default: pg } = await import('pg');
  const wantsNoSsl = /sslmode=disable/i.test(u.search);
  const attempt = async (ssl) => {
    const client = new pg.Client({ connectionString: u.href, ssl, connectionTimeoutMillis: 8000, query_timeout: 15000 });
    await client.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query('SET LOCAL statement_timeout = 8000');
      if (q) {
        const r = await client.query(q);
        return { name: `PostgreSQL: ${u.hostname}${u.pathname}`, text: rowsToText(r.rows.slice(0, MAX_ROWS), r.fields.map((f) => f.name)), items: Math.min(r.rows.length, MAX_ROWS) };
      }
      const t = await client.query(`select table_schema, table_name from information_schema.tables
        where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog','information_schema')
        order by table_schema = 'public' desc, table_schema, table_name limit 10`);
      if (!t.rows.length) fail('That database has no tables.');
      const parts = []; let n = 0;
      for (const { table_schema: s, table_name: tn } of t.rows) {
        const id = `"${s.replace(/"/g, '""')}"."${tn.replace(/"/g, '""')}"`;
        const r = await client.query(`select * from ${id} limit 50`);
        parts.push(`=== table ${s === 'public' ? tn : s + '.' + tn} ===\n${rowsToText(r.rows, r.fields.map((f) => f.name))}`);
        n += r.rows.length;
      }
      return { name: `PostgreSQL: ${u.hostname}${u.pathname} (${t.rows.length} table${t.rows.length > 1 ? 's' : ''})`, text: parts.join('\n\n'), items: n };
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      await client.end().catch(() => {});
    }
  };
  try {
    return await attempt(wantsNoSsl ? false : { rejectUnauthorized: false });
  } catch (e) {
    if (e instanceof UserError) throw e;
    if (!wantsNoSsl && /does not support SSL/i.test(e.message)) {
      try { return await attempt(false); } catch (e2) { if (e2 instanceof UserError) throw e2; fail(friendlyDbError(e2, 'PostgreSQL')); }
    }
    fail(friendlyDbError(e, 'PostgreSQL'));
  }
}

async function fromMysql({ conn, query }) {
  const u = dbUrl(conn, ['mysql', 'mariadb']);
  await assertPublicHost(u.hostname);
  const q = checkQuery(query);
  const { default: mysql } = await import('mysql2/promise');
  const opts = {
    host: u.hostname, port: Number(u.port || 3306), user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password), database: decodeURIComponent(u.pathname.slice(1)) || undefined,
    connectTimeout: 8000, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true,
  };
  const attempt = async (ssl) => {
    const c = await mysql.createConnection({ ...opts, ...(ssl ? { ssl } : {}) });
    try {
      await c.query('SET SESSION MAX_EXECUTION_TIME = 8000').catch(() => c.query('SET SESSION max_statement_time = 8').catch(() => {}));
      await c.query('START TRANSACTION READ ONLY');
      if (q) {
        const [rows, fields] = await c.query({ sql: q, timeout: 15000 });
        const list = Array.isArray(rows) ? rows : [];
        return { name: `MySQL: ${u.hostname}${u.pathname}`, text: rowsToText(list.slice(0, MAX_ROWS), (fields || []).map((f) => f.name)), items: Math.min(list.length, MAX_ROWS) };
      }
      if (!opts.database) fail('Add the database name to the end of the connection string, or enter a query.');
      const [tables] = await c.query('select table_name as t from information_schema.tables where table_schema = database() and table_type = \'BASE TABLE\' order by table_name limit 10');
      if (!tables.length) fail('That database has no tables.');
      const parts = []; let n = 0;
      for (const { t } of tables) {
        const [rows, fields] = await c.query({ sql: `select * from \`${String(t).replace(/`/g, '``')}\` limit 50`, timeout: 15000 });
        parts.push(`=== table ${t} ===\n${rowsToText(rows, fields.map((f) => f.name))}`);
        n += rows.length;
      }
      return { name: `MySQL: ${u.hostname}${u.pathname} (${tables.length} table${tables.length > 1 ? 's' : ''})`, text: parts.join('\n\n'), items: n };
    } finally {
      await c.query('ROLLBACK').catch(() => {});
      await c.end().catch(() => {});
    }
  };
  try {
    return await attempt({ rejectUnauthorized: false });
  } catch (e) {
    if (e instanceof UserError) throw e;
    if (/SSL|HANDSHAKE_NO_SSL|does not support/i.test(String(e.code || e.message))) {
      try { return await attempt(null); } catch (e2) { if (e2 instanceof UserError) throw e2; fail(friendlyDbError(e2, 'MySQL')); }
    }
    fail(friendlyDbError(e, 'MySQL'));
  }
}

// ── MongoDB ─────────────────────────────────────────────────────────────────
async function fromMongo({ conn, database, collection, filter }) {
  const u = dbUrl(conn, ['mongodb', 'mongodb+srv']);
  if (u.protocol === 'mongodb+srv:') {
    let srv = [];
    try { srv = await dns.resolveSrv(`_mongodb._tcp.${u.hostname}`); } catch { fail('Could not find that MongoDB cluster. Check the host name.'); }
    for (const s of srv) await assertPublicHost(s.name);
  } else {
    for (const h of u.host.split(',')) await assertPublicHost(h.replace(/:\d+$/, ''));
  }
  let f = {};
  if (String(filter || '').trim()) {
    try { f = JSON.parse(filter); } catch { fail('The filter must be JSON, like {"status": "open"}.'); }
    if (JSON.stringify(f).includes('$where') || JSON.stringify(f).includes('$function')) fail('That filter is not allowed.');
  }
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(u.href, { serverSelectionTimeoutMS: 8000, connectTimeoutMS: 8000, socketTimeoutMS: 15000, readPreference: 'secondaryPreferred' });
  try {
    await client.connect();
    const db = client.db(String(database || '').trim() || decodeURIComponent(u.pathname.slice(1)) || undefined);
    const clean = (d) => { const { _id, ...rest } = d; return { _id: cell(_id), ...rest }; };
    const coll = String(collection || '').trim();
    if (coll) {
      const docs = await db.collection(coll).find(f).limit(MAX_ROWS).maxTimeMS(8000).toArray();
      if (!docs.length) fail('No documents matched in that collection.');
      return { name: `MongoDB: ${db.databaseName}.${coll}`, text: rowsToText(docs.map(clean)), items: docs.length };
    }
    const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).filter((n) => !n.startsWith('system.')).slice(0, 10);
    if (!names.length) fail('That database has no collections. Add the database name to the connection string or the Database field.');
    const parts = []; let n = 0;
    for (const name of names) {
      const docs = await db.collection(name).find({}).limit(50).maxTimeMS(8000).toArray();
      parts.push(`=== collection ${name} ===\n${rowsToText(docs.map(clean))}`);
      n += docs.length;
    }
    return { name: `MongoDB: ${db.databaseName} (${names.length} collection${names.length > 1 ? 's' : ''})`, text: parts.join('\n\n'), items: n };
  } catch (e) {
    if (e instanceof UserError) throw e;
    fail(friendlyDbError(e, 'MongoDB'));
  } finally {
    await client.close().catch(() => {});
  }
}

// ── Slack (bot token + channel) ─────────────────────────────────────────────
async function slack(method, token, params) {
  const r = await getUrl(`https://slack.com/api/${method}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${token}` } });
  let d; try { d = JSON.parse(r.body.toString('utf8')); } catch { fail('Slack sent a response that could not be read.'); }
  if (!d.ok) {
    const msg = {
      invalid_auth: 'Slack rejected the token. Use the Bot User OAuth Token (starts with xoxb-).',
      not_authed: 'Slack rejected the token. Use the Bot User OAuth Token (starts with xoxb-).',
      token_revoked: 'That Slack token has been revoked.',
      channel_not_found: 'Channel not found. Use the channel ID (like C0123ABCD) or its name, and invite the bot to it.',
      not_in_channel: 'The bot isn\'t in that channel. In Slack, type /invite @your-bot in the channel, then try again.',
      missing_scope: `The Slack app needs more permissions (${d.needed || 'channels:history'}). Add the scope, reinstall the app and try again.`,
      ratelimited: 'Slack is rate limiting requests. Wait a minute and try again.',
    }[d.error];
    fail(msg || `Slack returned an error: ${d.error}`);
  }
  return d;
}

async function fromSlack({ token, channel }) {
  const tok = String(token || '').trim();
  if (!/^xox[bp]-/.test(tok)) fail('Paste the Bot User OAuth Token. It starts with xoxb-.');
  let ch = String(channel || '').trim().replace(/^#/, '');
  if (!ch) fail('Enter the channel name or ID.');
  let label = ch;
  if (!/^[CGD][A-Z0-9]{6,}$/.test(ch)) {
    let found = null; let cursor = '';
    for (let i = 0; i < 5 && !found; i++) {
      const d = await slack('conversations.list', tok, { limit: '200', exclude_archived: 'true', types: 'public_channel,private_channel', ...(cursor ? { cursor } : {}) });
      found = (d.channels || []).find((c) => c.name === ch.toLowerCase());
      cursor = d.response_metadata?.next_cursor || '';
      if (!cursor) break;
    }
    if (!found) fail(`Couldn't find #${ch}. Check the name, or use the channel ID, and make sure the bot is invited.`);
    ch = found.id; label = '#' + found.name;
  }
  const d = await slack('conversations.history', tok, { channel: ch, limit: '200' });
  const msgs = (d.messages || []).filter((m) => m.text && !m.subtype).reverse();
  if (!msgs.length) fail('No messages found in that channel.');
  const names = {};
  for (const id of [...new Set(msgs.map((m) => m.user).filter(Boolean))].slice(0, 30)) {
    try { const u = await slack('users.info', tok, { user: id }); names[id] = u.user?.real_name || u.user?.name || id; } catch { names[id] = id; }
  }
  const text = msgs.map((m) => `[${new Date(Number(m.ts) * 1000).toISOString().slice(0, 16).replace('T', ' ')}] ${names[m.user] || m.username || 'bot'}: ${m.text.replace(/<@(\w+)>/g, (_, id) => '@' + (names[id] || id))}`).join('\n');
  return { name: `Slack: ${label} (${msgs.length} messages)`, text, items: msgs.length };
}

const SOURCES = { sheets: fromSheets, api: fromApi, s3: fromS3, pg: fromPostgres, mysql: fromMysql, mongo: fromMongo, slack: fromSlack };

export default async function handler(req, res) {
  const origin = req.headers.origin;
  if (isOwnSite(origin)) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'POST');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return res.status(204).end();
  }
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  if (!isOwnSite(origin) && process.env.SOURCE_ALLOW_PRIVATE !== '1') return res.status(403).json({ error: 'Not allowed.' });
  if (limited('source:' + clientIp(req), 40, 60 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many imports from this network. Try again in an hour.' });
  }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body || {};
  const run = SOURCES[body.type];
  if (!run) return res.status(400).json({ error: 'Unknown data source.' });
  try {
    const out = await run(body);
    let text = cleanText(String(out.text || '')).trim();
    const truncated = text.length > MAX_CHARS;
    if (truncated) text = text.slice(0, MAX_CHARS).replace(/[\uD800-\uDBFF]$/, '');
    return res.status(200).json({ name: cleanText(out.name), text, items: out.items || 0, chars: text.length, truncated });
  } catch (e) {
    if (e instanceof UserError) return res.status(400).json({ error: e.message });
    console.error('agent-source', body.type, e && (e.code || e.name));
    return res.status(502).json({ error: 'Could not import from that source. Please check the details and try again.' });
  }
}
