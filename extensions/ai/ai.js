/*
 * AI add-on for the Verso editor (installed from the Store; extensions/ai/manifest.json).
 * Talks to the local helper (verso/ai/helper.py, 127.0.0.1:8472), which the user installs on the
 * host with ai/install.sh: it runs their own Claude Code login, or calls a local model.
 * The AI never writes: it returns text, shown in a review dialog; only "Accept" changes the page,
 * through the normal save path, and the server keeps the text from before as an "ai" version.
 * Builds on window.VersoApp (static/app.js) the same way the desktop app does, and brings its own
 * button, menu and dialogs (below), so nothing of it is in the page until it is installed.
 */
(() => {
  'use strict';
  const V = window.VersoApp;
  if (!V || document.getElementById('aiBtn')) return;
  const AI = 'http://127.0.0.1:8472';
  const $ = id => document.getElementById(id);
  const { src, state, toast } = V;
  const job = { kind: '', body: null, start: 0, end: 0, original: '', page: '', doc: '', result: '', view: 'diff', busy: false, timer: 0 };

  // --------------------------------------------------------------- the markup
  // The AI button sits just before View in the top bar; the dialogs go at the end of the page.
  $('viewBtn').closest('.menu-wrap').insertAdjacentHTML('beforebegin', `
      <div class="menu-wrap">
        <button class="ib" id="aiBtn" data-ic="ai" data-tip="AI: help with writing, and questions about your notes" aria-haspopup="true"></button>
        <div class="menu ai-menu" id="aiMenu" hidden>
          <div class="ai-setup" id="aiSetup" hidden><p id="aiSetupText"></p><button class="pbtn primary" id="aiSetupGo"></button></div>
          <p class="menu-label">Rewrite the selection</p>
          <button data-ai="rewrite" data-how="clearer"><span><b>Clearer</b><small>Easier to read, about the same length</small></span></button>
          <button data-ai="rewrite" data-how="shorter"><span><b>Shorter</b><small>Every fact kept, filler dropped</small></span></button>
          <button data-ai="rewrite" data-how="grammar"><span><b>Fix spelling and grammar</b><small>Nothing else changes</small></span></button>
          <button data-ai="rewrite" data-how="structure"><span><b>Better structure</b><small>Headings, lists, callouts where they help</small></span></button>
          <button data-ai="rewrite" data-how="custom"><span><b>Your own instruction…</b><small>Say how to rewrite it</small></span></button>
          <p class="menu-label">Create</p>
          <button data-ai="write"><span><b>Write…</b><small>Say what to write; it goes in at the cursor, also on a blank page</small></span></button>
          <button data-ai="convert"><span><b>Convert to Verso</b><small>Notes or Markdown: the selection, or the whole page</small></span></button>
          <button data-ai="diagram"><span><b>Diagram…</b><small>Describe it; a diagram: block goes in at the cursor</small></span></button>
          <p class="menu-label" id="aiAskLabel">Your notes</p>
          <button data-ai="ask"><span><b>Ask your notes…</b><small>${location.protocol === 'verso:' ? 'Answers from your pages' : 'Answers from the Verso library on this computer'} (reads, never writes)</small></span></button>
          <p class="menu-note" id="aiNote"></p>
          <button data-ai="settings"><span><b>AI settings…</b><small>Engine, model, which features are on</small></span></button>
          <button data-ai="disconnect" hidden><span><b>Disconnect</b><small>This Verso stops using the AI on this computer. Its settings are in the desktop app.</small></span></button>
        </div>
      </div>`);
  window.VersoIcons.fill($('aiBtn').parentElement);
  document.body.insertAdjacentHTML('beforeend', `
    <div class="modal-backdrop" id="aiReview" hidden>
      <div class="modal ai-modal" role="dialog" aria-modal="true" aria-labelledby="aiReviewTitle">
        <header class="modal-head"><b id="aiReviewTitle">AI</b><button class="find-close" data-close aria-label="Close">✕</button></header>
        <div class="version-tools">
          <div class="mode-seg" role="group" aria-label="Show">
            <button data-aiview="diff" class="on" data-help="The lines the AI would change: − lines go, + lines come in.">Changes</button><button data-aiview="page" data-help="The AI’s text as your page would show it.">Preview</button><button data-aiview="text" data-help="Fix the AI’s text yourself before you accept it.">Edit text</button>
          </div>
          <span class="spacer"></span><span class="ai-status" id="aiStatus"></span>
        </div>
        <div class="version-diff" id="aiDiff"></div>
        <iframe class="version-page" id="aiPage" title="Preview of the AI text" sandbox="allow-same-origin" hidden></iframe>
        <textarea class="ai-text" id="aiText" spellcheck="false" aria-label="AI text" hidden></textarea>
        <footer class="ai-foot">
          <span class="ai-note">Written by AI: read it before you accept. The page's text from before stays in History.</span>
          <button class="pbtn" id="aiCancel">Cancel</button><button class="pbtn" id="aiRetry">Try again</button><button class="pbtn primary" id="aiAccept" disabled>Accept</button>
        </footer>
      </div>
    </div>
    <div class="modal-backdrop" id="aiPrompt" hidden>
      <div class="modal ai-small" role="dialog" aria-modal="true" aria-labelledby="aiPromptTitle">
        <header class="modal-head"><b id="aiPromptTitle">AI</b><button class="find-close" data-close aria-label="Close">✕</button></header>
        <div class="ai-form">
          <label for="aiPromptInput" id="aiPromptLabel"></label>
          <textarea id="aiPromptInput" rows="4" spellcheck="true"></textarea>
          <div class="ai-row"><span class="ai-count" id="aiPromptCount" aria-live="polite"></span><span class="spacer"></span><button class="pbtn primary" id="aiPromptGo">Go</button></div>
        </div>
      </div>
    </div>
    <div class="modal-backdrop" id="aiAsk" hidden>
      <div class="modal ai-small" role="dialog" aria-modal="true" aria-labelledby="aiAskTitle">
        <header class="modal-head"><b id="aiAskTitle">Ask your notes</b><button class="find-close" data-close aria-label="Close">✕</button></header>
        <div class="ai-form">
          <div class="ai-row"><input id="aiAskInput" maxlength="100" placeholder="e.g. how do I put a service behind Caddy?" spellcheck="true" data-help="A question about what is in your own pages, up to 100 characters. The answer says which pages it came from.
Example: which pages mention backups?"><button class="pbtn primary" id="aiAskGo">Ask</button></div>
          <p class="ai-count" id="aiAskCount" aria-live="polite"></p>
          <div class="ai-answer" id="aiAnswer"></div>
          <p class="ai-note">The AI can search and read your pages. It cannot change, rename or delete anything.</p>
        </div>
      </div>
    </div>
    <div class="modal-backdrop" id="aiSettings" hidden>
      <div class="modal ai-small" role="dialog" aria-modal="true" aria-labelledby="aiSettingsTitle">
        <header class="modal-head"><b id="aiSettingsTitle">AI settings</b><button class="find-close" data-close aria-label="Close">✕</button></header>
        <div class="ai-form">
          <label class="ai-check" data-help="The main switch. While it is off, Verso never sends anything to an AI, and the AI menu only opens this window."><input type="checkbox" id="aiEnabled"> <b>Use AI in Verso</b></label>
          <p class="ai-note">When on, the text you choose is sent to the engine below. Nothing is saved until you press Accept.</p>
          <fieldset><legend>Engine</legend>
            <label class="ai-check" data-help="Uses the Claude Code program on this computer, signed in with your own Claude Pro or Max plan. No API key and no extra cost: it counts towards your plan’s usage."><input type="radio" name="aiEngine" value="claude"> Claude Code: your own Claude login (Pro/Max), no API key</label>
            <div class="ai-grid">
              <span class="help-mark" data-help="Which Claude model writes.
Account default: what your plan normally uses.
opus: the best writing, the slowest.
sonnet: faster, still very good.
haiku: the fastest, fine for spelling and short fixes.">Model</span><select id="aiModel" data-help="Which Claude model writes. opus: best, slowest. sonnet: faster. haiku: fastest."><option value="">Account default</option><option value="opus">opus</option><option value="sonnet">sonnet (faster)</option><option value="haiku">haiku (fastest)</option></select>
              <span class="help-mark" data-help="Where the claude program is. Leave it empty: Verso finds it by itself.
Fill it in only if Verso says it cannot find Claude Code.
Example: ~/.local/bin/claude (Windows: C:\\Users\\you\\.local\\bin\\claude.exe)">claude command</span><input id="aiClaudePath" placeholder="found automatically" data-help="Leave empty to let Verso find it. Example: ~/.local/bin/claude">
              <span class="help-mark" data-help="The command that signs Claude Code in. Copy it, run it once in a terminal and follow the steps, then open this window again: Status should say you are signed in.">Sign in</span><input id="aiLogin" readonly data-help="Copy this and run it once in a terminal to sign Claude Code in.">
              <span class="help-mark" data-help="Whether Claude Code is installed and signed in. Verso checks each time this window opens.">Status</span><span id="aiSignIn" class="ai-status"></span>
            </div>
            <label class="ai-check" data-help="Gives Verso its own Claude Code sign-in and settings, kept apart from the Claude Code you use yourself. After turning it on, run the Sign in command above once more."><input type="checkbox" id="aiSeparate"> Separate Claude profile for Verso (needs its own sign-in)</label>
            <label class="ai-check" data-help="Uses a model that runs on your own computer or network, e.g. in Ollama, LM Studio or llama.cpp. Your text goes only to that server. Ask your notes needs Claude Code."><input type="radio" name="aiEngine" value="local"> Local model: an OpenAI-compatible server on your hardware</label>
            <div class="ai-grid">
              <span class="help-mark" data-help="The address of the model server’s OpenAI-compatible API (it usually ends in /v1).
Ollama: http://127.0.0.1:11434/v1
LM Studio: http://127.0.0.1:1234/v1">Server URL</span><input id="aiLocalUrl" placeholder="http://127.0.0.1:11434/v1" data-help="Example: http://127.0.0.1:11434/v1 (Ollama) or http://127.0.0.1:1234/v1 (LM Studio)">
              <span class="help-mark" data-help="The model’s name exactly as the server lists it.
Example: llama3.1:8b (in Ollama, ollama list shows the names you have).">Model name</span><input id="aiLocalModel" placeholder="e.g. llama3.1:8b" data-help="Exactly as the server lists it. Example: llama3.1:8b">
            </div>
          </fieldset>
          <fieldset><legend class="help-mark" data-help="Tick what the AI menu may do. A feature that is not ticked is greyed out in the menu, and the AI helper refuses it too.">Features</legend><div id="aiFeatures"></div></fieldset>
          <fieldset id="aiConnected" hidden><legend class="help-mark" data-help="Verso web apps on other addresses that you allowed to use the AI on this computer. Disconnect one and it has to ask again.">Connected web apps</legend><div id="aiConnectedList"></div></fieldset>
          <div class="ai-row"><span class="spacer"></span><button class="pbtn primary" id="aiSave">Save</button></div>
        </div>
      </div>
    </div>`);
  // the same dialog behaviour as the editor's own (app.js wires those up when it starts)
  ['aiReview', 'aiPrompt', 'aiAsk', 'aiSettings'].forEach(id => {
    const m = $(id);
    m.addEventListener('mousedown', e => { if (e.target === m) close(id); });
    m.querySelector('[data-close]').onclick = () => close(id);
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(id); } });
  });

  async function ai(method, path, body) {
    const res = await fetch(AI + path, {
      method, body: body ? JSON.stringify(body) : undefined,
      headers: { 'X-Verso-AI': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    });
    let data = {};
    try { data = await res.json(); } catch { /* not json */ }
    if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status, data });
    return data;
  }

  function open(id) { $(id).hidden = false; ($(id).querySelector('textarea:not([hidden]), input:not([readonly])') || $(id).querySelector('[data-close]')).focus(); }
  function close(id) { $(id).hidden = true; src.focus(); }

  // ---------------------------------------------------------------- the menu
  // Whatever still stands between the user and the AI is one card at the top of the menu, with the button that
  // solves it. The features show up once it works, never as a list of greyed-out names.
  const CARDS = {
    off: ['AI is off. When it is on, the text you choose is sent to your own AI; nothing changes in a page until you press Accept.', 'Turn on AI', turnOn],
    offweb: ['AI is off on this computer. Press Turn on, then Allow in the window that opens.', 'Turn on…', connect],
    connect: [`This Verso (${location.host}) may not use the AI on this computer yet. Press Connect, then Allow in the window that opens. Once is enough.`, 'Connect…', connect],
    login: ['Claude Code is not signed in on this computer. Copy the command, run it in a terminal and follow the steps, then open this menu again.', 'Copy the command', copyLogin],
    address: [`The AI can only be used when Verso is opened over https:// (or on this computer itself), and this one is at ${location.origin}. Open Verso at its https address, or use the desktop app.`],
    none: ['The Verso AI helper is not answering on this computer. The desktop app starts it by itself (it needs Python). For the web app, run ai/install.sh in the Verso folder once. If your browser asked about apps or devices on this computer and you said no, allow it in the site’s settings.', 'Check again', () => refreshStatus()],
  };
  // the addresses the helper can be asked to allow (ai/connect.py ORIGIN_RE)
  const canConnect = /^https:|^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(location.origin);
  let ready = '';       // '' = works, else a key of CARDS

  /** Something answers on the helper's port? An address it does not know gets no readable answer, but it does get one. */
  const helperRuns = () => fetch(AI + '/', { mode: 'no-cors' }).then(() => true, () => false);

  async function refreshStatus() {
    let s = null;
    try { s = await ai('GET', '/status'); } catch { /* not running, or this address is not allowed */ }
    ready = !s ? (!canConnect ? 'address' : await helperRuns() ? 'connect' : 'none') : !s.enabled ? (s.web ? 'offweb' : 'off')
      : s.engine === 'claude' && s.signIn && !s.signIn.error && !s.signIn.loggedIn ? 'login' : '';
    $('aiSetup').hidden = !ready;
    if (ready) {
      const [text, label, run] = CARDS[ready];
      $('aiSetupText').textContent = text;
      $('aiSetupGo').hidden = !run;
      $('aiSetupGo').textContent = label || '';
      $('aiSetupGo').onclick = run || null;
    }
    $('aiNote').textContent = ready ? '' : s.signIn && s.signIn.error ? 'Engine problem: ' + s.signIn.error
      : `Engine: ${s.engine === 'local' ? 'local model' : 'Claude Code' + (s.model ? ' · ' + s.model : '')}`;
    $('aiMenu').classList.toggle('ai-waiting', !!ready);
    document.querySelectorAll('#aiMenu [data-ai]').forEach(b => {
      const f = b.dataset.ai;
      // a web app on another address only works on text it sends: this computer's pages and settings stay here
      if (f === 'settings') { b.hidden = !s || s.web; return; }
      if (f === 'disconnect') { b.hidden = !s || !s.web; return; }
      if (f === 'ask') b.hidden = $('aiAskLabel').hidden = !!(s && s.web);
      const off = s && !s.features[f], needsClaude = s && f === 'ask' && s.engine !== 'claude';
      b.disabled = !!ready || off || needsClaude;
      b.title = ready ? '' : off ? `Switched off in AI settings${s.web ? ' (in the desktop app)' : ''}` : needsClaude ? 'Needs the Claude Code engine (AI settings)' : '';
    });
    return s;
  }

  async function turnOn() {
    try { await ai('PUT', '/settings', { enabled: true }); } catch (e) { return toast('Could not turn AI on: ' + e.message, 6000); }
    await refreshStatus();
    if (!ready) toast('AI is on.');
  }
  /** The helper asks in a window of its own: this page can't press Allow for the user. */
  let look = 0;
  function connect() {
    clearInterval(look);
    const w = window.open(`${AI}/connect?origin=${encodeURIComponent(location.origin)}`, 'versoAiConnect', 'popup,width=520,height=460');
    if (!w) return toast('Your browser blocked the window: allow pop-ups for Verso, then press Connect again.', 6000);
    const end = Date.now() + 5 * 60000;
    const mine = look = setInterval(async () => {
      if (Date.now() > end) return clearInterval(mine);
      const s = await ai('GET', '/status').catch(() => null);
      if (!s || !s.enabled) { if (w.closed) clearInterval(mine); return; }      // Allow connects it and turns the AI on
      if (mine !== look) return;
      look = 0;
      clearInterval(mine);
      await refreshStatus();
      toast(ready ? 'Connected. One more step: see the AI menu.' : 'Connected: AI is ready.', 6000);
    }, 1000);
  }
  async function disconnect() {
    try { await ai('POST', '/disconnect', { origin: location.origin }); } catch { /* the helper's answer can't be read any more */ }
    await refreshStatus();
    toast(ready === 'connect' ? 'Disconnected from the AI on this computer.' : 'Could not disconnect: try again.', 5000);
  }
  async function copyLogin() {
    try {
      const { login } = await ai('GET', '/settings');
      if (!login) return toast('Sign in from Verso on this computer (the desktop app): AI > AI settings shows the command.', 7000);
      await navigator.clipboard.writeText(login);
      toast('Copied: ' + login, 5000);
    } catch (e) { return toast('Could not copy it: ' + e.message, 6000); }
    $('aiSetupGo').textContent = 'Check again';
    $('aiSetupGo').onclick = () => refreshStatus();
  }

  $('aiBtn').onclick = async e => {
    e.stopPropagation();
    const menu = $('aiMenu'), opening = menu.hidden;
    document.querySelectorAll('.menu').forEach(m => { m.hidden = true; });
    if (!opening) return;
    job.start = src.selectionStart; job.end = src.selectionEnd;     // remember the selection before focus moves
    menu.hidden = false;
    await refreshStatus();
  };
  $('aiMenu').addEventListener('click', e => {
    e.stopPropagation();
    const b = e.target.closest('button[data-ai]');
    if (!b || b.disabled) return;
    $('aiMenu').hidden = true;
    const f = b.dataset.ai;
    if (f === 'settings') return openSettings();
    if (f === 'disconnect') return disconnect();
    if (f === 'ask') return openAsk();
    if (f === 'diagram') return askFor('Diagram', 'Describe the diagram: the boxes and how they connect.', d => run('diagram', { description: d }), 0,
      'the laptop connects to the router over Wi-Fi, the router to the server, and the server backs up to a NAS');
    if (f === 'write' || (f === 'rewrite' && b.dataset.how === 'custom' && !src.value.trim() && !$('aiMenu').querySelector('[data-ai="write"]').disabled)) {
      return askFor('Write', 'What should the AI write?', req => run('write', { request: req }), MAX_HOW,
        'a guide on how to upgrade an Ubuntu server');
    }
    if (f === 'rewrite' && b.dataset.how === 'custom') {
      return askFor('Rewrite', 'How should the AI rewrite the text?', how => startEdit('rewrite', how), MAX_HOW,
        'friendlier, for someone new to this, and turn the steps into a numbered list');
    }
    startEdit(f, b.dataset.how);
  });
  document.addEventListener('click', () => { $('aiMenu').hidden = true; });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') $('aiMenu').hidden = true; });

  // Character limits (the helper checks the same): "Ask your notes" 100, "Your own instruction" and "Write" 1000.
  const MAX_QUESTION = 100, MAX_HOW = 1000;
  /** "37 / 100" by a box with a limit, red at the limit. */
  function counter(input, out) {
    const max = input.maxLength;
    const n = input.value.length;
    out.textContent = max > 0 ? `${n} / ${max}` : '';
    out.classList.toggle('full', max > 0 && n >= max);
  }
  $('aiPromptInput').addEventListener('input', () => counter($('aiPromptInput'), $('aiPromptCount')));
  $('aiAskInput').addEventListener('input', () => counter($('aiAskInput'), $('aiAskCount')));
  /** A one-field question (custom instruction, write request, diagram description), then fn(answer). max: a character limit. */
  function askFor(title, label, fn, max = 0, example = '') {
    $('aiPromptTitle').textContent = title;
    $('aiPromptLabel').textContent = label + (max ? ` (up to ${max} characters)` : '');
    $('aiPromptInput').placeholder = example ? 'e.g. ' + example : '';
    $('aiPromptInput').dataset.ownKeys = '';           // Ctrl+Enter here is not the shortcut for to-dos
    $('aiPromptInput').dataset.help = label + (example ? `\nExample: ${example}` : '') + '\nCtrl+Enter runs it.';
    if (max) $('aiPromptInput').maxLength = max; else $('aiPromptInput').removeAttribute('maxlength');
    $('aiPromptInput').value = '';
    counter($('aiPromptInput'), $('aiPromptCount'));
    $('aiPromptGo').onclick = () => {
      const v = $('aiPromptInput').value.trim();
      if (!v) return;
      $('aiPrompt').hidden = true;
      fn(v);
    };
    open('aiPrompt');
  }
  $('aiPromptInput').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('aiPromptGo').click(); });

  /** Rewrite / convert work on the selection, or on the whole page when nothing is selected. */
  function startEdit(kind, how) {
    if (job.start === job.end) { job.start = 0; job.end = src.value.length; }
    const text = src.value.slice(job.start, job.end);
    if (!text.trim()) return toast('There is no text to work on.');
    run(kind, kind === 'rewrite' ? { text, how } : { text });
  }

  // ------------------------------------------------------------ review dialog
  const TITLES = { rewrite: 'AI rewrite', write: 'AI write', convert: 'Convert to Verso', diagram: 'Diagram' };

  async function run(kind, body) {
    if (job.busy) return toast('The AI is still working on the last request.');
    if (kind === 'diagram' || kind === 'write') job.start = job.end;   // new text goes in at the cursor, nothing is replaced
    Object.assign(job, { kind, body, original: src.value.slice(job.start, job.end), page: src.value, doc: state.current, result: '', busy: true });
    $('aiReviewTitle').textContent = TITLES[kind];
    $('aiAccept').disabled = true;
    $('aiRetry').disabled = true;
    $('aiDiff').innerHTML = '<p class="diff-same">Waiting for the AI… Claude Code can take a minute.</p>';
    setView('diff');
    open('aiReview');
    const t0 = Date.now();
    clearInterval(job.timer);
    job.timer = setInterval(() => { $('aiStatus').textContent = `Working… ${Math.round((Date.now() - t0) / 1000)} s`; }, 500);
    try {
      const r = await ai('POST', '/' + kind, body);
      job.result = kind === 'diagram' || (kind === 'write' && src.value.trim()) ? '\n' + r.text.trim() + '\n'
        : kind === 'write' ? r.text.trim() + '\n' : r.text;
      $('aiText').value = job.result;
      $('aiStatus').textContent = `${r.seconds} s` + (r.usage_pct != null ? ` · Pro allowance ${Math.round(r.usage_pct)}% used` : '');
      $('aiAccept').disabled = false;
      showResult();
    } catch (e) {
      $('aiStatus').textContent = '';
      $('aiDiff').innerHTML = `<p class="diff-same ai-error">${V.esc(e.message)}</p>`;
    } finally {
      clearInterval(job.timer);
      job.busy = false;
      $('aiRetry').disabled = false;
    }
  }

  function setView(view) {
    job.view = view;
    document.querySelectorAll('[data-aiview]').forEach(b => b.classList.toggle('on', b.dataset.aiview === view));
    $('aiDiff').hidden = view !== 'diff';
    $('aiPage').hidden = view !== 'page';
    $('aiText').hidden = view !== 'text';
  }
  document.querySelectorAll('[data-aiview]').forEach(b => {
    b.onclick = () => { if (job.result) job.result = $('aiText').value; setView(b.dataset.aiview); if (job.result) showResult(); };
  });
  $('aiText').addEventListener('input', () => { job.result = $('aiText').value; });

  async function showResult() {
    if (job.view === 'diff') renderChanges(job.original, job.result, $('aiDiff'));
    else if (job.view === 'page') {
      $('aiPage').srcdoc = await V.renderStandalone(job.result);
    }
  }

  /** Line diff of the selection before and after (same look as History, AI wording). */
  function renderChanges(before, after, box) {
    const d = V.lineDiff(before.split('\n'), after.split('\n'));
    const gone = d.filter(x => x[0] === '-').length, added = d.filter(x => x[0] === '+').length;
    if (!gone && !added) { box.innerHTML = '<p class="diff-same">The AI changed nothing.</p>'; return; }
    let html = `<p class="diff-sum"><span class="d-del">${V.plural(gone, 'line')} removed</span><span class="d-add">${V.plural(added, 'line')} added</span></p><div class="diff-lines">`;
    for (const [op, line] of d) {
      html += `<div class="d-row ${op === '-' ? 'd-del' : op === '+' ? 'd-add' : ''}"><span class="d-op" aria-hidden="true">${op === ' ' ? '' : op === '-' ? '−' : '+'}</span><span class="d-text">${V.esc(line) || ' '}</span></div>`;
    }
    box.innerHTML = html + '</div>';
  }

  $('aiRetry').onclick = () => { if (!job.busy && job.kind) { const { kind, body } = job; job.busy = false; run(kind, body); } };
  $('aiCancel').onclick = () => {
    if (job.busy) ai('POST', '/cancel', {}).catch(() => {});
    close('aiReview');
  };

  /** Where the AI text goes now (-1: not safe to put it in). The page may have changed while the AI worked:
   *  a rewrite looks for its original text again; new text (Write, Diagram), which replaces nothing, keeps
   *  its spot only while the text before it, or after it, is unchanged. */
  function acceptAt() {
    if (state.current !== job.doc) return -1;
    if (src.value === job.page) return job.start;
    if (job.original) return src.value.slice(job.start, job.end) === job.original ? job.start : src.value.indexOf(job.original);
    const before = job.page.slice(0, job.start), after = job.page.slice(job.start);
    if (src.value.startsWith(before)) return job.start;
    if (src.value.endsWith(after)) return src.value.length - after.length;
    return -1;
  }

  /** Put the AI text in place of what it was made from. The page is saved first, so the server's
   *  "ai" version holds exactly the text from before; Ctrl+Z also undoes it. */
  $('aiAccept').onclick = async () => {
    const text = $('aiText').value;
    const where = acceptAt();
    if (where < 0) {
      await navigator.clipboard.writeText(text).catch(() => {});
      return toast(state.current === job.doc
        ? 'The page changed while the AI worked, so nothing was put in. The AI text is on the clipboard.'
        : 'Another page is open now, so nothing was put in. The AI text is on the clipboard.', 6000);
    }
    const start = where, end = where + job.original.length;
    close('aiReview');
    await V.save();
    if (state.current && state.current !== V.GUIDE) state.snap = 'ai';   // the guide playground is never saved
    V.replaceRange(start, end, text, start, start + text.length);
    await V.save();
    toast('Done. The text from before is in History, and Ctrl+Z undoes it.', 4500);
  };

  // ------------------------------------------------------------ ask your notes
  function openAsk() {
    $('aiAnswer').textContent = '';
    $('aiAskInput').maxLength = MAX_QUESTION;
    counter($('aiAskInput'), $('aiAskCount'));
    open('aiAsk');
  }
  /** The answer is Markdown-ish text: shown escaped, with **bold**, `code`, lists and [[Page]] links. */
  function answerHtml(text) {
    const inline = t => V.esc(t)
      .replace(/\[\[([^\]\n|]+)(?:\|[^\]\n]*)?\]\]/g, (m, n) => `<a href="#" data-doc="${n.trim()}">${n.trim()}</a>`)
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/`([^`\n]+)`/g, '<code>$1</code>');
    let html = '', list = false;
    for (const line of text.split('\n')) {
      const item = /^\s*(?:[-*]|\d+\.)\s+(.*)/.exec(line), head = /^#{1,6}\s+(.*)/.exec(line);
      if (item) { if (!list) { html += '<ul>'; list = true; } html += `<li>${inline(item[1])}</li>`; continue; }
      if (list) { html += '</ul>'; list = false; }
      if (head) html += `<p><b>${inline(head[1])}</b></p>`;
      else if (line.trim()) html += `<p>${inline(line)}</p>`;
    }
    return html + (list ? '</ul>' : '');
  }
  $('aiAskGo').onclick = async () => {
    const q = $('aiAskInput').value.trim();
    if (!q || job.busy) return;
    job.busy = true;
    $('aiAskGo').disabled = true;
    const t0 = Date.now();
    const tick = setInterval(() => { $('aiAnswer').innerHTML = `<p class="ai-status">Reading your notes… ${Math.round((Date.now() - t0) / 1000)} s</p>`; }, 500);
    try {
      const r = await ai('POST', '/ask', { question: q });
      clearInterval(tick);
      $('aiAnswer').innerHTML = answerHtml(r.text) + `<p class="ai-status">${r.seconds} s` +
        (r.usage_pct != null ? ` · Pro allowance ${Math.round(r.usage_pct)}% used` : '') + '</p>';
    } catch (e) {
      clearInterval(tick);
      $('aiAnswer').innerHTML = `<p class="ai-error">${V.esc(e.message)}</p>`;
    } finally {
      job.busy = false;
      $('aiAskGo').disabled = false;
    }
  };
  $('aiAskInput').addEventListener('keydown', e => { if (e.key === 'Enter') $('aiAskGo').click(); });
  $('aiAnswer').addEventListener('click', e => {
    const a = e.target.closest('a[data-doc]');
    if (!a) return;
    e.preventDefault();
    const name = a.dataset.doc, doc = state.docs.find(d => d.name.toLowerCase() === name.toLowerCase());
    if (!doc) return toast(`No page called “${name}”.`);
    close('aiAsk');
    V.openDoc(doc.name);
  });

  // ---------------------------------------------------------------- settings
  const FEATURE_HELP = {
    rewrite: 'AI > Rewrite: makes the selected text clearer or shorter, fixes spelling, or follows your own instruction. You see every change before anything is saved.',
    convert: 'AI > Convert to Verso: turns rough notes or Markdown into Verso, with headings, lists and boxes.',
    write: 'AI > Write: say what you want, e.g. a guide on how to upgrade an Ubuntu server; the new text goes in at the cursor, also on a blank page. You see it before anything is saved.',
    diagram: 'AI > Diagram: describe the boxes and how they connect; a diagram: block goes in at the cursor.',
    ask: 'AI > Ask your notes: answers a question from your pages. It can read them, never change them. Needs Claude Code.',
  };
  async function openSettings() {
    let s;
    try { s = await ai('GET', '/settings'); } catch (e) { return toast('The AI helper is not answering: ' + e.message, 6000); }
    const c = s.settings;
    $('aiEnabled').checked = c.enabled;
    document.querySelectorAll('input[name="aiEngine"]').forEach(r => { r.checked = r.value === c.engine; });
    $('aiModel').value = ['', 'opus', 'sonnet', 'haiku'].includes(c.model) ? c.model : '';
    $('aiClaudePath').value = c.claude_path;
    $('aiSeparate').checked = c.separate_profile;
    $('aiLocalUrl').value = c.local_url;
    $('aiLocalModel').value = c.local_model;
    $('aiLogin').value = s.login;
    $('aiFeatures').innerHTML = Object.entries(s.labels).map(([k, label]) =>
      `<label class="ai-check"${FEATURE_HELP[k] ? ` data-help="${V.esc(FEATURE_HELP[k])}"` : ''}><input type="checkbox" data-feature="${k}"${c.features[k] ? ' checked' : ''}> ${V.esc(label)}</label>`).join('');
    showConnected(s.connected);
    $('aiSignIn').textContent = '';
    open('aiSettings');
    if (c.enabled) {
      $('aiSignIn').textContent = 'Checking…';
      const st = await refreshStatus();
      const si = st && st.signIn;
      $('aiSignIn').textContent = !si ? '' : si.error ? 'Not reachable: ' + si.error
        : c.engine === 'local' ? 'Server answers.' : si.loggedIn ? `Signed in (${si.subscriptionType || si.authMethod || 'ok'}).`
        : 'Not signed in: run the sign-in command in a terminal.';
    }
  }
  function showConnected(list = []) {
    $('aiConnected').hidden = !list.length;
    $('aiConnectedList').replaceChildren(...list.map(origin => {
      const row = Object.assign(document.createElement('div'), { className: 'ai-row' });
      const name = Object.assign(document.createElement('span'), { textContent: origin });
      const b = Object.assign(document.createElement('button'), { className: 'pbtn', textContent: 'Disconnect' });
      b.onclick = async () => {
        try { const r = await ai('POST', '/disconnect', { origin }); showConnected(r.connected); }
        catch (e) { toast('Could not disconnect it: ' + e.message, 6000); }
      };
      row.append(name, Object.assign(document.createElement('span'), { className: 'spacer' }), b);
      return row;
    }));
  }
  $('aiSave').onclick = async () => {
    const features = {};
    document.querySelectorAll('[data-feature]').forEach(cb => { features[cb.dataset.feature] = cb.checked; });
    const engine = (document.querySelector('input[name="aiEngine"]:checked') || {}).value || 'claude';
    try {
      await ai('PUT', '/settings', { enabled: $('aiEnabled').checked, engine, model: $('aiModel').value,
        claude_path: $('aiClaudePath').value.trim(), separate_profile: $('aiSeparate').checked,
        local_url: $('aiLocalUrl').value.trim(), local_model: $('aiLocalModel').value.trim(), features });
    } catch (e) { return toast('Could not save AI settings: ' + e.message, 6000); }
    close('aiSettings');
    toast('AI settings saved.');
    refreshStatus();
  };

  // Just installed from Extensions: say what is left to do, if anything.
  const fresh = $('storeModal') && !$('storeModal').hidden;
  refreshStatus().then(() => {
    if (!fresh || !ready) return;
    const [, label, run] = CARDS[ready];
    toast(ready === 'off' ? 'AI is installed but still off.' : ready === 'connect' ? 'AI is installed. One step left: connect it to the AI on this computer.' : 'AI is installed. The AI menu says what it still needs.',
      9000, ready === 'off' || ready === 'connect' ? { label, run } : null);
  });
  // The desktop app starts the helper alongside the window, so it can come up after this page.
  window.addEventListener('verso:ai-ready', () => refreshStatus());
})();
