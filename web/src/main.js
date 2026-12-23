import './style.css';
import './util.js';
import './data.js';
import './offers.js';
import './shell.js';
import './intake.js';
import './run.js';
import './quote.js';
import './results.js';
import './compare.js';
import './detail.js';
import './pages.js';
import './chat.js';
import './keys.js';
import { $, S, esc, getJSON } from './util.js';
import { route, view } from './shell.js';
import { runTitles } from './intake.js';

/* ---------------- boot ---------------- */
(async function boot() {
  try {
    const [searches, chat] = await Promise.all([getJSON('searches.json'), getJSON('chat-examples.json').catch(() => [])]);
    S.searches = searches;
    S.chat = Array.isArray(chat) ? chat : chat.examples || chat.questions || [];
  } catch (err) {
    view.innerHTML = `<div class="empty">Could not load demo data (${esc(err.message)}). Run <code>npm run build</code> so the data is copied in.</div>`;
    return;
  }
  S.api = false;
  try {
    const r = await fetch('/api/health', { cache: 'no-store' });
    if (r.ok && (r.headers.get('content-type') || '').includes('json')) {
      const j = await r.json();
      // The local engine identifies itself as "car-tographer".
      if (j && j.engine === 'car-tographer') {
        S.api = true;
        S.apiMode = j.mode;
        S.health = j;
      }
    }
  } catch {
    S.api = false;
  }
  if (S.api) {
    try {
      const r = await fetch('/api/runs', { cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        S.unfinishedRuns = j.unfinished || [];
        if (j.summaries?.length) S.pastRuns = j.summaries;
        else {
          S.pastRuns = j.runs || [];
          runTitles();
        }
      }
    } catch {}
    const pill = $('.pill.demo');
    pill.textContent = S.apiMode === 'dry-run' ? 'dry run' : 'local';
    pill.dataset.tip =
      S.apiMode === 'dry-run'
        ? 'Local engine in dry-run mode: the full flow, with fictional data.'
        : 'Connected to the Car-tographer engine on this computer.';
    document.title = 'Car-tographer: maps car deals by true cost' + (S.apiMode === 'dry-run' ? ' (engine dry run)' : ' (local)');
    const f = $('.foot strong');
    if (f)
      f.textContent = S.apiMode === 'dry-run' ? 'Dry-run data is fictional.' : 'Results come from public dealer pages and can be wrong.';
  }
  route();
})();
