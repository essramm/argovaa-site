// maya-widget.js — "Talk to Maya", Argovaa's AI video assistant.
//
// Adds a floating launcher and a call panel to the page. Any element with
// data-talk-to-maya also opens the panel. The call itself runs on LiveKit:
// /api/maya-token gives this browser a one-room ticket, and the "maya" agent
// joins that room with her avatar video and voice.

import {
  Room,
  RoomEvent,
  Track,
} from 'https://cdn.jsdelivr.net/npm/livekit-client@2.26.3/dist/livekit-client.esm.mjs';

const TOKEN_URL = '/api/maya-token';
const PHOTO = '/img/maya.jpg';

const css = `
.maya-launch{position:fixed;right:22px;bottom:22px;z-index:9998;display:flex;align-items:center;gap:10px;
  background:#0d1420;color:#fff;border:none;border-radius:999px;padding:6px 18px 6px 6px;cursor:pointer;
  font:500 14px 'DM Sans',system-ui,sans-serif;box-shadow:0 8px 28px rgba(13,20,32,.28);transition:transform .2s}
.maya-launch:hover{transform:translateY(-2px)}
.maya-launch img{width:44px;height:44px;border-radius:50%;object-fit:cover;border:2px solid #3b82f6}
.maya-launch .dot{width:8px;height:8px;border-radius:50%;background:#22c55e;margin-left:-4px;box-shadow:0 0 0 3px rgba(34,197,94,.25)}
.maya-panel{position:fixed;right:22px;bottom:22px;z-index:9999;width:360px;max-width:calc(100vw - 24px);
  background:#fff;border:1px solid rgba(13,20,32,.1);border-radius:16px;overflow:hidden;display:none;
  box-shadow:0 20px 60px rgba(13,20,32,.3);font-family:'DM Sans',system-ui,sans-serif;color:#0d1420}
.maya-panel.open{display:block}
.maya-head{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid rgba(13,20,32,.08)}
.maya-head b{font-size:15px}
.maya-head small{display:block;font:11px 'DM Mono',monospace;color:#64748b;letter-spacing:.3px}
.maya-x{background:none;border:none;font-size:20px;line-height:1;color:#64748b;cursor:pointer;padding:4px 8px}
.maya-stage{position:relative;aspect-ratio:1/1;background:#e9e4df}
.maya-stage img,.maya-stage video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.maya-stage video{opacity:0;transition:opacity .4s}
.maya-stage.live video{opacity:1}
.maya-status{position:absolute;left:12px;bottom:12px;background:rgba(13,20,32,.72);color:#fff;
  font:12px 'DM Mono',monospace;padding:5px 10px;border-radius:999px}
.maya-ctrl{display:flex;gap:8px;padding:12px 14px}
.maya-btn{flex:1;border:none;border-radius:10px;padding:11px 12px;font:500 14px 'DM Sans',system-ui,sans-serif;cursor:pointer}
.maya-start{background:#2563eb;color:#fff}.maya-start:hover{background:#3b82f6}
.maya-end{background:#ef4444;color:#fff}
.maya-mute{background:#f1f5f9;color:#0d1420;flex:0 0 auto}
.maya-btn[hidden]{display:none}
.maya-note{padding:0 14px 12px;font-size:11.5px;color:#64748b;line-height:1.45}
.maya-note a{color:#2563eb}
@media(max-width:520px){.maya-launch span{display:none}.maya-launch{padding:6px}.maya-panel{right:12px;bottom:12px}}
`;

const html = `
<button class="maya-launch" type="button" aria-label="Talk to Maya, Argovaa's AI assistant">
  <img src="${PHOTO}" alt=""><i class="dot"></i><span>Talk to Maya</span>
</button>
<div class="maya-panel" role="dialog" aria-label="Video call with Maya, Argovaa's AI assistant">
  <div class="maya-head">
    <div><b>Maya</b><small>ARGOVAA AI ASSISTANT</small></div>
    <button class="maya-x" type="button" aria-label="Close">×</button>
  </div>
  <div class="maya-stage">
    <img src="${PHOTO}" alt="Maya, Argovaa's AI assistant">
    <video playsinline autoplay muted></video>
    <div class="maya-status">Ready when you are</div>
  </div>
  <div class="maya-ctrl">
    <button class="maya-btn maya-start" type="button">Start talking</button>
    <button class="maya-btn maya-mute" type="button" hidden>Mute</button>
    <button class="maya-btn maya-end" type="button" hidden>End call</button>
  </div>
  <div class="maya-note">Maya is an AI assistant. Calls use your microphone and last up to 5 minutes.
    Please don't share payment or health details. Prefer a person? <a href="/get-started.html">Book a free consultation</a>.</div>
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
const stage = $('.maya-stage');
const video = $('video');
const status = $('.maya-status');
const startBtn = $('.maya-start');
const endBtn = $('.maya-end');
const muteBtn = $('.maya-mute');

let room = null;
let audioEls = [];

function setStatus(t) { status.textContent = t; }

function openPanel() { panel.classList.add('open'); launch.style.display = 'none'; }
function closePanel() { hangUp(); panel.classList.remove('open'); launch.style.display = ''; }

launch.addEventListener('click', openPanel);
$('.maya-x').addEventListener('click', closePanel);
document.querySelectorAll('[data-talk-to-maya]').forEach((el) =>
  el.addEventListener('click', (e) => { e.preventDefault(); openPanel(); }),
);

function attach(track) {
  if (track.kind === Track.Kind.Video) {
    track.attach(video);
    stage.classList.add('live');
  } else if (track.kind === Track.Kind.Audio) {
    const el = track.attach();
    el.style.display = 'none';
    document.body.appendChild(el);
    audioEls.push(el);
  }
}

async function startCall() {
  startBtn.disabled = true;
  setStatus('Connecting…');
  try {
    const r = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Maya is unavailable right now.');

    room = new Room({ adaptiveStream: true, dynacast: true });
    room
      .on(RoomEvent.TrackSubscribed, (track) => attach(track))
      .on(RoomEvent.ParticipantConnected, () => setStatus('Maya is joining…'))
      .on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
        if (!stage.classList.contains('live')) return;
        const local = room && room.localParticipant;
        setStatus(speakers.some((p) => p !== local) ? 'Maya is speaking' : 'Listening…');
      })
      .on(RoomEvent.Disconnected, () => resetUi('Call ended'));

    await room.connect(data.url, data.token);
    await room.localParticipant.setMicrophoneEnabled(true);
    // Some browsers need a user gesture before audio plays; this click counts.
    await room.startAudio();

    // Attach anything already published before our handlers ran.
    room.remoteParticipants.forEach((p) =>
      p.trackPublications.forEach((pub) => pub.track && attach(pub.track)),
    );

    setStatus('Maya is joining…');
    startBtn.hidden = true;
    endBtn.hidden = false;
    muteBtn.hidden = false;
  } catch (err) {
    const msg = String((err && err.message) || err);
    setStatus(/permission|NotAllowed/i.test(msg) ? 'Microphone blocked' : 'Could not connect');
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
  startBtn.textContent = 'Start talking';
  endBtn.hidden = true;
  muteBtn.hidden = true;
  muteBtn.textContent = 'Mute';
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
window.addEventListener('beforeunload', () => room && room.disconnect());
