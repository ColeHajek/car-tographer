import { $, KEY, S, esc } from './util.js';
import { isUser } from './quote.js';

/* ---------------- chat ---------------- */
const chatLog = $('#chatLog'),
  chatIn = $('#chatInput');
const tok = (s) =>
  new Set(
    String(s)
      .toLowerCase()
      .replace(/[^a-z0-9$ ]/g, ' ')
      .split(/\s+/)
      .filter(
        (w) =>
          w.length > 2 &&
          ![
            'the',
            'and',
            'are',
            'what',
            'which',
            'for',
            'this',
            'that',
            'with',
            'about',
            'there',
            'these',
            'deal',
            'deals',
            'does',
            'how',
          ].includes(w),
      ),
  );
function chatPool() {
  const ids = new Set(S.offers.map((o) => o.id));
  const mine = S.chat.filter((c) => (c.search_id ? c.search_id === S.search?.id : (c.offer_ids || []).some((i) => ids.has(i))));
  const generic = S.chat.filter((c) => !c.search_id && !(c.offer_ids || []).length);
  return [...mine, ...generic];
}
function bestAnswer(q) {
  const qt = tok(q);
  let best = null,
    sc = 0;
  const pool = chatPool();
  for (const c of pool) {
    // only this search's pre-written answers (never another search's)
    const ct = tok(c.question || c.q);
    const inter = [...qt].filter((w) => ct.has(w)).length;
    const j = inter / (new Set([...qt, ...ct]).size || 1);
    if (j > sc) {
      sc = j;
      best = c;
    }
  }
  // a pre-written answer only when the question is clearly the same one (most words shared); else the honest reply
  return sc >= 0.5 ? best : null;
}
// Basic markdown for chat answers (bold, italics, bullet/numbered lists, line breaks), from escaped text only
function mdLite(text) {
  const lines = esc(String(text ?? '')).split(/\r?\n/);
  let out = '',
    list = null;
  const inline = (t) => t.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<i>$2</i>');
  for (const ln of lines) {
    const m = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/.exec(ln);
    if (m) {
      const kind = m[1] ? 'ol' : 'ul';
      if (list !== kind) {
        if (list) out += `</${list}>`;
        out += `<${kind}>`;
        list = kind;
      }
      out += `<li>${inline(m[2])}</li>`;
      continue;
    }
    if (list) {
      out += `</${list}>`;
      list = null;
    }
    out += ln.trim() ? `<p>${inline(ln)}</p>` : '';
  }
  return out + (list ? `</${list}>` : '');
}
const ADVICE = '<span class="advice">Not financial advice · verify with the dealer</span>';
function addMsg(html, cls = '') {
  const d = document.createElement('div');
  d.className = 'msg ' + cls;
  d.innerHTML = html;
  chatLog.appendChild(d);
  chatLog.scrollTop = chatLog.scrollHeight;
  return d;
}
let chatCtx = null;
// The hosted demo only has pre-written answers, so its placeholder is always one of them (never a question it refuses).
// With the local engine any question is answered, so the general example stays.
const PLACEHOLDER = chatIn.placeholder;
const setPlaceholder = (q) =>
  (chatIn.placeholder = S.api
    ? PLACEHOLDER
    : q || (S.search ? 'Run it locally to ask your own questions' : 'Open an example search to ask about it'));
function chatRefresh() {
  const ctx = $('#chatCtx'),
    sugg = $('#chatSugg');
  if (S.api)
    $('#chatNote').textContent =
      S.apiMode === 'dry-run'
        ? 'Engine dry run: answers come through the local engine (fictional data).'
        : 'Local engine connected: answers come from this search.';
  if (S.chatLive) {
    ctx.innerHTML = '<span class="dot-live"></span>Live run in progress';
    if (chatCtx !== 'live:' + S.chatLive) {
      chatCtx = 'live:' + S.chatLive;
      S.chatHist = [];
      sugg.innerHTML =
        '<p class="hint" style="margin:0">Results are still coming in. Ask about this search once the run finishes; answers come from its results.</p>';
    }
    return;
  }
  if (!S.search) {
    setPlaceholder(null);
    ctx.textContent = 'No search yet';
    chatCtx = null;
    sugg.innerHTML = '<p class="hint" style="margin:0">Start a search, or open a recorded demo, to ask about its deals.</p>';
    return;
  }
  ctx.innerHTML = `<span class="dot-live"></span>${esc(S.search.title)} · ${S.offers.length} offers`;
  if (chatCtx === S.search.id) return;
  chatCtx = S.search.id;
  S.chatHist = [];
  const ex = chatPool().slice(0, 4);
  setPlaceholder(ex[0] && (ex[0].question || ex[0].q));
  sugg.innerHTML = ex.length
    ? ex.map((c) => `<button class="sugg" data-q="${esc(c.question || c.q)}">${esc(c.question || c.q)}</button>`).join('')
    : S.api
      ? ''
      : '<p class="hint" style="margin:0">No pre-written questions for this search in the demo. Run Car-tographer on your computer to ask anything.</p>';
  if (chatLog.children.length) addMsg(`<span class="faint">Now asking about: ${esc(S.search.title)}</span>`, 'sys');
}
$('#chatSugg').onclick = (e) => {
  const b = e.target.closest('[data-q]');
  if (b) ask(b.dataset.q);
};
async function ask(q) {
  q = q.trim();
  if (!q) return;
  if (!S.search || S.chatLive) {
    setChat(true);
    addMsg(
      S.chatLive
        ? 'This run is still reading dealer sites. Ask again when it finishes and the answer will come from its results.'
        : 'Start a search first (or open an example search); then I can answer from its offers.',
      'sys',
    );
    chatIn.value = '';
    return;
  }
  setChat(true);
  addMsg(esc(q), 'q');
  chatIn.value = '';
  const m = addMsg('<span class="faint">Thinking…</span>', 'a');
  if (S.api) {
    try {
      const r = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: q,
          search_id: S.search?.id,
          history: (S.chatHist || []).slice(-6),
          user_offers: S.offers
            .filter(isUser)
            .map(({ _rec, _rankIf, ...o }) => ({ ...o, rank_if_added: _rankIf ?? null }))
            .slice(0, 20),
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.answer == null) {
        m.innerHTML = esc(j.error || 'The engine could not answer (HTTP ' + r.status + ').');
        return;
      }
      (S.chatHist ||= []).push({ role: 'user', content: q }, { role: 'assistant', content: String(j.answer) });
      m.innerHTML =
        mdLite(j.answer) +
        ADVICE +
        `<span class="src">${j.dry_run ? 'engine dry run' : `answered on your computer${j.provider ? ` (${esc(j.provider)})` : ''}`}</span>`;
      chatLog.scrollTop = chatLog.scrollHeight;
      return;
    } catch {
      m.innerHTML = 'The local engine did not answer. Is it still running?';
      return;
    }
  }
  await new Promise((r) => setTimeout(r, 350));
  let b = null;
  try {
    b = bestAnswer(q);
  } catch {}
  m.innerHTML = b
    ? `${mdLite(b.answer || b.a)}${ADVICE}<span class="src">pre-written demo answer to: "${esc(b.question || b.q)}"${S.search?._repriced ? " · uses the example's numbers, before re-pricing for your answers" : ''}</span>`
    : `The hosted demo only has pre-written answers, and this question isn't one of them. Run Car-tographer on your computer to ask anything about your results.${chatPool().length ? ' Questions it can answer here are listed above.' : ''}<span class="src">demo</span>`;
  chatLog.scrollTop = chatLog.scrollHeight;
}
$('#chatForm').onsubmit = (e) => {
  e.preventDefault();
  ask(chatIn.value);
};
const phone = matchMedia('(max-width: 900px)');
function setChat(open, remember = true) {
  document.documentElement.classList.toggle('chat-closed', !open);
  $('#chatToggle').setAttribute('aria-expanded', open);
  $('#chatToggle').setAttribute('aria-label', open ? 'Collapse chat' : 'Open chat');
  if (remember && !phone.matches)
    try {
      localStorage.setItem(KEY.chat, open ? '1' : '0');
    } catch {}
}
// Until the user opens or closes the chat themselves: closed on the landing page, open next to results on wide screens.
const chatPref = () => {
  try {
    return localStorage.getItem(KEY.chat);
  } catch {
    return null;
  }
};
function chatDefaultFor(page) {
  if (phone.matches || chatPref() != null) return;
  setChat(['run', 'results', 'offer', 'compare'].includes(page) && innerWidth >= 1500, false);
}
$('#chatToggle').onclick = () => setChat(document.documentElement.classList.contains('chat-closed'));
$('#chatHead').addEventListener('click', (e) => {
  if (phone.matches && !e.target.closest('#chatToggle')) setChat(document.documentElement.classList.contains('chat-closed'));
});
chatIn.addEventListener('focus', () => {
  if (document.documentElement.classList.contains('chat-closed')) setChat(true);
});
setChat(phone.matches ? false : chatPref() != null ? chatPref() !== '0' : false, false);

export {
  chatLog,
  chatIn,
  tok,
  chatPool,
  bestAnswer,
  mdLite,
  ADVICE,
  addMsg,
  chatCtx,
  chatRefresh,
  ask,
  phone,
  setChat,
  chatPref,
  chatDefaultFor,
};
