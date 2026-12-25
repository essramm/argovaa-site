/* Skale Labs agent widget \u2014 embeds an agent built in the Skale Labs agent builder.
 *
 *   <script src="https://www.skalelabs.ai/widget.js" data-agent="ag1.\u2026" defer></script>
 *
 * Optional attributes: data-position="left", data-open="true".
 * Renders inside a shadow root so the host site's CSS can't affect it.
 */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script || window.__skalelabsAgentWidget) return;
  window.__skalelabsAgentWidget = true;

  var AGENT = script.getAttribute('data-agent') || '';
  var API = new URL(script.src).origin + '/api/agent-run';
  var LEFT = script.getAttribute('data-position') === 'left';
  var OPEN = script.getAttribute('data-open') === 'true';
  var history = [];
  var session = 's' + Math.random().toString(36).slice(2, 12);
  var busy = false;

  if (!AGENT) { console.warn('Skale Labs widget: missing data-agent'); return; }

  function esc(t) {
    return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
  }
  function linkify(t) {
    return esc(t)
      .replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)]/g, function (u) { return '<a href="' + u + '" target="_blank" rel="noopener">' + u + '</a>'; })
      .replace(/\b([\w.+-]+@[\w-]+\.[\w.-]+\w)\b/g, '<a href="mailto:$1">$1</a>');
  }

  function build(cfg) {
    var color = cfg.color || '#2f5bff';
    var host = document.createElement('div');
    host.style.all = 'initial';
    document.body.appendChild(host);
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var side = LEFT ? 'left' : 'right';

    root.innerHTML =
      '<style>' +
      ':host{all:initial}*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
      '.b{position:fixed;' + side + ':20px;bottom:20px;z-index:2147483000;width:58px;height:58px;border-radius:50%;border:0;cursor:pointer;background:' + color + ';color:#fff;box-shadow:0 8px 24px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center}' +
      '.b svg{width:26px;height:26px}' +
      '.p{position:fixed;' + side + ':20px;bottom:20px;z-index:2147483001;width:370px;max-width:calc(100vw - 24px);height:560px;max-height:calc(100vh - 40px);background:#fff;color:#111;border-radius:16px;box-shadow:0 20px 60px rgba(0,0,0,.3);display:none;flex-direction:column;overflow:hidden;border:1px solid #e5e7eb}' +
      '.p.o{display:flex}' +
      '.h{background:' + color + ';color:#fff;padding:14px 14px 14px 18px;display:flex;align-items:center;gap:10px}' +
      '.h b{font-size:16px;font-weight:600;display:block}.h small{font-size:12.5px;opacity:.85}' +
      '.h .w{flex:1;min-width:0}.x{background:rgba(255,255,255,.15);border:0;color:#fff;width:32px;height:32px;border-radius:8px;font-size:20px;cursor:pointer;line-height:1}' +
      '.l{flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:8px;background:#fafafa}' +
      '.m{max-width:85%;padding:9px 13px;border-radius:16px;font-size:14.5px;line-height:1.45;white-space:pre-wrap;word-wrap:break-word}' +
      '.m.a{align-self:flex-start;background:#fff;border:1px solid #e5e7eb;border-bottom-left-radius:6px}' +
      '.m.u{align-self:flex-end;background:' + color + ';color:#fff;border-bottom-right-radius:6px}' +
      '.m.t{color:#6b7280}.m a{color:inherit}' +
      '.f{display:flex;gap:8px;padding:10px;border-top:1px solid #eee;background:#fff}' +
      '.i{flex:1;min-width:0;border:1px solid #d1d5db;border-radius:999px;padding:10px 14px;font-size:14.5px;outline:none;color:#111;background:#fff}' +
      '.i:focus{border-color:' + color + '}' +
      '.s{border:0;border-radius:999px;background:' + color + ';color:#fff;padding:0 16px;font-size:14.5px;font-weight:600;cursor:pointer}' +
      '.s:disabled{opacity:.5;cursor:default}' +
      '.n{padding:6px 12px 10px;font-size:11.5px;color:#6b7280;text-align:center;background:#fff}.n a{color:#6b7280}' +
      'button:focus-visible,input:focus-visible{outline:2px solid ' + color + ';outline-offset:2px}' +
      '@media(max-width:480px){.p{' + side + ':8px;bottom:8px;width:auto;left:8px;right:8px;height:calc(100vh - 16px)}}' +
      '</style>' +
      '<button class="b" type="button" aria-label="Chat with ' + esc(cfg.name) + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></button>' +
      '<div class="p" role="dialog" aria-label="Chat with ' + esc(cfg.name) + '">' +
      '<div class="h"><div class="w"><b>' + esc(cfg.name) + '</b><small>AI assistant</small></div><button class="x" type="button" aria-label="Close chat">\u00d7</button></div>' +
      '<div class="l" aria-live="polite"></div>' +
      '<form class="f"><input class="i" type="text" maxlength="1500" placeholder="Type a message" aria-label="Message"><button class="s" type="submit">Send</button></form>' +
      '<div class="n">AI assistant \u00b7 may make mistakes \u00b7 <a href="https://www.skalelabs.ai" target="_blank" rel="noopener">Powered by Skale Labs</a></div>' +
      '</div>';

    var q = function (s) { return root.querySelector(s); };
    var btn = q('.b'), panel = q('.p'), list = q('.l'), form = q('.f'), input = q('.i'), send = q('.s');

    function add(cls, text) {
      var d = document.createElement('div');
      d.className = 'm ' + cls;
      d.innerHTML = linkify(text);
      list.appendChild(d);
      list.scrollTop = list.scrollHeight;
      return d;
    }
    function open() {
      panel.classList.add('o'); btn.style.display = 'none';
      if (!list.children.length) add('a', cfg.greeting || ('Hi! How can I help?'));
      input.focus();
    }
    function close() { panel.classList.remove('o'); btn.style.display = ''; }

    btn.addEventListener('click', open);
    q('.x').addEventListener('click', close);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var text = input.value.trim();
      if (!text || busy) return;
      input.value = '';
      busy = true; send.disabled = true;
      add('u', text);
      history.push({ role: 'user', content: text });
      var t = add('a t', 'Typing\u2026');
      fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent: AGENT, messages: history.slice(-20), session: session })
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (!r.ok || !d.reply) throw new Error(d.error || 'The assistant is unavailable right now.');
          return d.reply;
        });
      }).then(function (reply) {
        history.push({ role: 'assistant', content: reply });
        t.className = 'm a'; t.innerHTML = linkify(reply);
      }).catch(function (err) {
        history.pop();
        t.className = 'm a'; t.textContent = err.message || 'The assistant is unavailable right now.';
      }).then(function () {
        busy = false; send.disabled = false; input.focus();
        list.scrollTop = list.scrollHeight;
      });
    });
    if (OPEN) open();
  }

  function start() {
    var req = AGENT.length > 6000
      ? fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent: AGENT, info: true }) })
      : fetch(API + '?agent=' + encodeURIComponent(AGENT));
    req
      .then(function (r) { if (!r.ok) throw new Error('agent not found'); return r.json(); })
      .then(build)
      .catch(function (e) { console.warn('Skale Labs widget:', e.message); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
