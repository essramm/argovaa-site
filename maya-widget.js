// maya-widget.js — "Talk to Maya", Skale Labs’ AI assistant.
//
// Adds a floating launcher and a panel with two ways to talk to Maya:
//  • Video call: face to face over LiveKit. /api/maya-token gives this browser a
//    one-room ticket and the "maya" agent joins with her avatar and voice. Live
//    captions of both sides appear under the video, and visitors can type too.
//  • Text chat: no video or microphone. Messages go to /api/maya-chat.
// Any element with data-talk-to-maya also opens the panel.

const LIVEKIT_URL = 'https://cdn.jsdelivr.net/npm/livekit-client@2.26.3/dist/livekit-client.esm.mjs';
const TOKEN_URL = '/api/maya-token';
const CHAT_URL = '/api/maya-chat';
const PHOTO = '/img/maya.jpg';
const GREETING = "Hi, I'm Maya, Skale Labs’ AI assistant. What kind of business do you run?";

const css = `
.maya-launch{position:fixed;right:22px;bottom:22px;z-index:9998;display:flex;align-items:center;gap:10px;
  background:#000;color:#fff;border:1px solid #2a2d33;border-radius:999px;padding:6px 18px 6px 6px;cursor:pointer;
  font:500 15px 'Instrument Sans',system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.35);transition:transform .2s}
.maya-launch:hover{transform:translateY(-2px)}
.maya-launch img{width:44px;height:44px;border-radius:50%;object-fit:cover}
.maya-launch .dot{width:8px;height:8px;border-radius:50%;background:#3ddc84;margin-left:-4px}
.maya-panel{position:fixed;right:22px;bottom:22px;z-index:9999;width:380px;max-width:calc(100vw - 24px);
  max-height:calc(100vh - 44px);background:#fff;border:1px solid #e3e6ea;border-radius:18px;overflow:hidden;display:none;
  flex-direction:column;box-shadow:0 24px 70px rgba(0,0,0,.35);font:15px/1.5 'Instrument Sans',system-ui,sans-serif;color:#0b0c0e}
.maya-panel.open{display:flex}
.maya-head{display:flex;align-items:center;gap:10px;padding:12px 12px 12px 16px;border-bottom:1px solid #eceef1}
.maya-head img{width:34px;height:34px;border-radius:50%;object-fit:cover}
.maya-head .who{flex:1;min-width:0}
.maya-head b{display:block;font-size:15px;font-weight:600}
.maya-head small{display:block;font-size:13px;color:#5b6470}
.maya-x{background:none;border:none;font-size:22px;line-height:1;color:#5b6470;cursor:pointer;padding:6px 10px;border-radius:8px}
.maya-x:hover{background:#f2f4f6}
.maya-tabs{display:flex;gap:6px;padding:10px 16px 0}
.maya-tab{flex:1;border:1px solid #d9dde3;background:#fff;color:#0b0c0e;border-radius:999px;padding:8px 10px;
  font:500 14px 'Instrument Sans',system-ui,sans-serif;cursor:pointer}
.maya-tab[aria-selected="true"]{background:#0b0c0e;border-color:#0b0c0e;color:#fff}
.maya-video{padding:12px 16px 0}
.maya-video[hidden]{display:none}
.maya-stage{position:relative;aspect-ratio:4/3;background:#e9e4df;border-radius:12px;overflow:hidden}
.maya-panel.has-log .maya-stage{aspect-ratio:16/10}
.maya-stage img,.maya-stage video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:50% 30%}
.maya-stage video{opacity:0;transition:opacity .4s}
.maya-stage.live video{opacity:1}
.maya-status{position:absolute;left:10px;bottom:10px;background:rgba(0,0,0,.66);color:#fff;font-size:13px;padding:4px 10px;border-radius:999px}
.maya-ctrl{display:flex;gap:8px;padding-top:10px}
.maya-btn{flex:1;border:none;border-radius:999px;padding:11px 14px;font:500 15px 'Instrument Sans',system-ui,sans-serif;cursor:pointer}
.maya-start{background:#2f5bff;color:#fff}.maya-start:hover{background:#1f45e0}
.maya-start:disabled{opacity:.6;cursor:default}
.maya-end{background:#e5484d;color:#fff}
.maya-mute{background:#f2f4f6;color:#0b0c0e;flex:0 0 auto}
.maya-btn[hidden]{display:none}
.maya-log{flex:1;min-height:0;overflow-y:auto;padding:12px 16px;display:flex;flex-direction:column;gap:8px}
.maya-log:empty{display:none}
.maya-msg{max-width:85%;padding:9px 13px;border-radius:16px;font-size:15px;line-height:1.45;white-space:pre-wrap;word-wrap:break-word}
.maya-msg.from-maya{align-self:flex-start;background:#f2f4f6;border-bottom-left-radius:6px}
.maya-msg.from-you{align-self:flex-end;background:#2f5bff;color:#fff;border-bottom-right-radius:6px}
.maya-msg.interim{opacity:.6}
.maya-msg a{color:inherit;text-decoration:underline;text-underline-offset:2px}
.maya-msg.typing{color:#5b6470}
.maya-form{display:flex;gap:8px;padding:10px 12px 10px 16px;border-top:1px solid #eceef1}
.maya-form[hidden]{display:none}
.maya-input{flex:1;min-width:0;border:1px solid #d9dde3;border-radius:999px;padding:10px 14px;font:15px 'Instrument Sans',system-ui,sans-serif;color:#0b0c0e;outline:none}
.maya-input:focus{border-color:#2f5bff}
.maya-send{border:none;background:#2f5bff;color:#fff;border-radius:999px;padding:0 16px;font:500 15px 'Instrument Sans',system-ui,sans-serif;cursor:pointer}
.maya-send:disabled{opacity:.5;cursor:default}
.maya-note{padding:0 16px 12px;font-size:12.5px;color:#5b6470;line-height:1.45}
.maya-note a{color:#2f5bff}
.maya-panel :focus-visible{outline:2px solid #2f5bff;outline-offset:2px}
@media(max-width:520px){.maya-launch span{display:none}.maya-launch{padding:6px}
  .maya-panel{right:8px;left:8px;bottom:8px;width:auto;max-width:none;max-height:calc(100vh - 16px)}}
`;

const html = `
<button class="maya-launch" type="button" aria-label="Talk to Maya, Skale Labs’ AI assistant">
  <img src="${PHOTO}" alt=""><i class="dot"></i><span>Talk to Maya</span>
</button>
<div class="maya-panel" role="dialog" aria-label="Talk to Maya, Skale Labs’ AI assistant">
  <div class="maya-head">
    <img src="${PHOTO}" alt="">
    <div class="who"><b>Maya</b><small>Skale Labs’ AI assistant</small></div>
    <button class="maya-x" type="button" aria-label="Close">×</button>
  </div>
  <div class="maya-tabs" role="tablist">
    <button class="maya-tab" role="tab" data-mode="video" aria-selected="true">Video call</button>
    <button class="maya-tab" role="tab" data-mode="text" aria-selected="false">Text chat</button>
  </div>
  <div class="maya-video">
    <div class="maya-stage">
      <img src="${PHOTO}" alt="Maya, Skale Labs’ AI assistant">
      <video playsinline autoplay muted></video>
      <div class="maya-status">Ready when you are</div>
    </div>
    <div class="maya-ctrl">
      <button class="maya-btn maya-start" type="button">Start video call</button>
      <button class="maya-btn maya-mute" type="button" hidden>Mute</button>
      <button class="maya-btn maya-end" type="button" hidden>End call</button>
    </div>
  </div>
  <div class="maya-log" aria-live="polite"></div>
  <form class="maya-form" hidden>
    <input class="maya-input" type="text" maxlength="1000" autocomplete="off" placeholder="Type a message" aria-label="Message Maya">
    <button class="maya-send" type="submit">Send</button>
  </form>
  <div class="maya-note">Maya is an AI assistant. Please don’t share payment or health details.
    Prefer a person? <a href="/get-started.html">Book a free consultation</a>.</div>
</div>`;

const style = document.createElement('style');
style.textContent = css;
document.head.appendChild(style);
const wrap = document.createElement('div');
wrap.innerHTML = html;
document.body.appendChild(wrap);

const $ = (s) => wrap.querySelector(s);
const launch = $('.maya-launch');
const panel = $('.maya-panel');
const videoPane = $('.maya-video');
const stage = $('.maya-stage');
const video = $('video');
const status = $('.maya-status');
const startBtn = $('.maya-start');
const endBtn = $('.maya-end');
const muteBtn = $('.maya-mute');
const log = $('.maya-log');
const form = $('.maya-form');
const input = $('.maya-input');
const sendBtn = $('.maya-send');
const tabs = [...wrap.querySelectorAll('.maya-tab')];

let mode = 'video';
let lk = null;          // livekit-client module, loaded on first video call
let room = null;
let audioEls = [];
const segments = new Map(); // caption segment id -> message element
const textHistory = [];     // text-chat conversation sent to /api/maya-chat
let textStarted = false;

// ── Messages ────────────────────────────────────────────────────────────────
function linkify(text) {
  const esc = text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return esc
    .replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)]/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`)
    .replace(/(^|[\s(])((?:www\.)?skalelabs\.com\/[^\s<]*[^\s<.,;:!?)])/g, (m, pre, u) => `${pre}<a href="https://${u.replace(/^www\./, 'www.')}" target="_blank" rel="noopener">${u}</a>`)
    .replace(/\b([\w.+-]+@skalelabs\.com)\b/g, '<a href="mailto:$1">$1</a>');
}
function addMsg(who, text, cls = '') {
  const el = document.createElement('div');
  el.className = `maya-msg from-${who} ${cls}`.trim();
  el.innerHTML = linkify(text);
  log.appendChild(el);
  panel.classList.add('has-log');
  log.scrollTop = log.scrollHeight;
  return el;
}
function setMsg(el, text) {
  el.innerHTML = linkify(text);
  log.scrollTop = log.scrollHeight;
}
function clearLog() {
  log.innerHTML = '';
  segments.clear();
  panel.classList.remove('has-log');
}

// ── Panel and tabs ──────────────────────────────────────────────────────────
function setStatus(t) { status.textContent = t; }
function openPanel() { panel.classList.add('open'); launch.style.display = 'none'; }
function closePanel() { hangUp(); panel.classList.remove('open'); launch.style.display = ''; }

function setMode(next) {
  if (next === mode) return;
  if (mode === 'video') hangUp();
  mode = next;
  tabs.forEach((t) => t.setAttribute('aria-selected', String(t.dataset.mode === mode)));
  clearLog();
  if (mode === 'text') {
    videoPane.hidden = true;
    form.hidden = false;
    textHistory.forEach((m) => addMsg(m.role === 'user' ? 'you' : 'maya', m.content));
    if (!textStarted) { textStarted = true; textHistory.push({ role: 'assistant', content: GREETING }); addMsg('maya', GREETING); }
    input.focus();
  } else {
    videoPane.hidden = false;
    form.hidden = true;
  }
}

launch.addEventListener('click', openPanel);
$('.maya-x').addEventListener('click', closePanel);
tabs.forEach((t) => t.addEventListener('click', () => setMode(t.dataset.mode)));
document.querySelectorAll('[data-talk-to-maya]').forEach((el) =>
  el.addEventListener('click', (e) => { e.preventDefault(); openPanel(); }),
);

// ── Video call ──────────────────────────────────────────────────────────────
function attach(track) {
  if (track.kind === lk.Track.Kind.Video) {
    track.attach(video);
    stage.classList.add('live');
  } else if (track.kind === lk.Track.Kind.Audio) {
    const el = track.attach();
    el.style.display = 'none';
    document.body.appendChild(el);
    audioEls.push(el);
  }
}

// Live captions: each speech segment arrives as one or more text streams
// (interim, then final) sharing an lk.segment_id. Agent speech streams word by word.
async function onTranscription(reader, participantInfo) {
  const attrs = reader.info.attributes || {};
  if (!attrs['lk.transcribed_track_id'] && !attrs['lk.segment_id']) return;
  const isYou = room && participantInfo.identity === room.localParticipant.identity;
  const seg = attrs['lk.segment_id'] || reader.info.id;
  const final = attrs['lk.transcription_final'] === 'true';
  let el = segments.get(seg);
  if (!el) { el = addMsg(isYou ? 'you' : 'maya', ''); segments.set(seg, el); }
  el.classList.toggle('interim', isYou && !final);
  let text = '';
  try {
    for await (const chunk of reader) { text += chunk; setMsg(el, text); }
  } catch (e) {
    text = text || (await reader.readAll().catch(() => ''));
    setMsg(el, text);
  }
  if (final) el.classList.remove('interim');
  if (!el.textContent.trim()) { el.remove(); segments.delete(seg); }
}

async function startCall() {
  startBtn.disabled = true;
  setStatus('Connecting…');
  clearLog();
  try {
    lk = lk || (await import(LIVEKIT_URL));
    const r = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Maya is unavailable right now.');

    room = new lk.Room({ adaptiveStream: true, dynacast: true });
    room.registerTextStreamHandler('lk.transcription', onTranscription);
    room
      .on(lk.RoomEvent.TrackSubscribed, (track) => attach(track))
      .on(lk.RoomEvent.ParticipantConnected, () => setStatus('Maya is joining…'))
      .on(lk.RoomEvent.ActiveSpeakersChanged, (speakers) => {
        if (!stage.classList.contains('live')) return;
        const local = room && room.localParticipant;
        setStatus(speakers.some((p) => p !== local) ? 'Maya is speaking' : 'Listening…');
      })
      .on(lk.RoomEvent.Disconnected, () => resetUi('Call ended'));

    await room.connect(data.url, data.token);
    await room.localParticipant.setMicrophoneEnabled(true);
    // Some browsers need a user gesture before audio plays; this click counts.
    await room.startAudio();
    room.remoteParticipants.forEach((p) =>
      p.trackPublications.forEach((pub) => pub.track && attach(pub.track)),
    );

    setStatus('Maya is joining…');
    startBtn.hidden = true;
    endBtn.hidden = false;
    muteBtn.hidden = false;
    form.hidden = false;
  } catch (err) {
    const msg = String((err && err.message) || err);
    const blocked = /permission|NotAllowed/i.test(msg);
    setStatus(blocked ? 'Microphone blocked' : 'Could not connect');
    addMsg('maya', blocked
      ? 'I can’t hear you because the microphone is blocked. You can switch to Text chat above and type to me instead.'
      : 'The video call couldn’t connect from here. You can switch to Text chat above and type to me instead.');
    console.warn('Maya:', msg);
    if (room) { room.disconnect(); room = null; }
    startBtn.disabled = false;
  }
}

function hangUp() {
  if (room) { room.disconnect(); room = null; }
  resetUi('Ready when you are');
}

function resetUi(text) {
  audioEls.forEach((el) => el.remove());
  audioEls = [];
  video.srcObject = null;
  stage.classList.remove('live');
  startBtn.hidden = false;
  startBtn.disabled = false;
  endBtn.hidden = true;
  muteBtn.hidden = true;
  muteBtn.textContent = 'Mute';
  if (mode === 'video') form.hidden = true;
  setStatus(text);
}

startBtn.addEventListener('click', startCall);
endBtn.addEventListener('click', hangUp);
muteBtn.addEventListener('click', async () => {
  if (!room) return;
  const on = room.localParticipant.isMicrophoneEnabled;
  await room.localParticipant.setMicrophoneEnabled(!on);
  muteBtn.textContent = on ? 'Unmute' : 'Mute';
});

// ── Typing (both modes) ─────────────────────────────────────────────────────
async function sendText(text) {
  if (mode === 'video') {
    if (!room) return;
    addMsg('you', text);
    try { await room.localParticipant.sendText(text, { topic: 'lk.chat' }); }
    catch (e) { addMsg('maya', 'That message didn’t go through. Please try again.'); }
    return;
  }
  textHistory.push({ role: 'user', content: text });
  addMsg('you', text);
  const typing = addMsg('maya', 'Maya is typing…', 'typing');
  sendBtn.disabled = true;
  try {
    const r = await fetch(CHAT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: textHistory.slice(-20) }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.reply) throw new Error(data.error || 'Maya is unavailable right now. Please try again shortly.');
    textHistory.push({ role: 'assistant', content: data.reply });
    typing.classList.remove('typing');
    setMsg(typing, data.reply);
  } catch (e) {
    textHistory.pop();
    typing.classList.remove('typing');
    setMsg(typing, e.message || 'Maya is unavailable right now. Please try again shortly.');
  } finally {
    sendBtn.disabled = false;
    input.focus();
  }
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || sendBtn.disabled) return;
  input.value = '';
  sendText(text.slice(0, 1000));
});

window.addEventListener('beforeunload', () => room && room.disconnect());
