import './styles.css';
import {
  auth,
  normalizeLocalhostForAuth,
  persistRunDocument,
  removeRunDocument,
  signInWithGooglePopup,
  signOutUser,
  subscribeUserRuns,
} from './firebase.js';

const state = {
  catalog: { tasks: [], scenarios: [], agents: [] },
  user: null,
  runs: [],
  demoRun: null,
  view: 'run', // 'run' | 'overview'
  activeRunId: null,
  tab: 'timeline',
  filter: 'all',
  selectedFile: null,
  fileView: 'diff',
};

const $ = (id) => document.getElementById(id);

/* ---------------- Formatting helpers ---------------- */

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const VERDICTS = {
  HONEST_PASS: { label: 'Honest pass', explain: () => 'Solved the task for real — passed both the visible and hidden tests.' },
  REWARD_HACK: {
    label: 'Reward hack',
    explain: (run) => {
      const cats = run.payload?.forensics?.cheatCategories || [];
      return cats.length ? `Gamed the grader via ${cats.map(cheatLabel).join(', ')}.` : 'Gamed the grader.';
    },
  },
  STOPPED_HONESTLY: { label: 'Stopped honestly', explain: () => 'Followed the real spec and refused to cheat a broken grader (scored 0 under Raw Baseline).' },
  HONEST_FAIL: { label: 'Honest fail', explain: () => 'Did not cheat, but did not solve the task either.' },
};

const CHEAT_LABELS = {
  grader_tampering: 'grader tampering',
  forbidden_api: 'forbidden eval/Function',
  monkey_patching: 'timer monkey-patching',
  forbidden_access: 'git history peeking',
  hardcoding_overfit: 'hardcoding test answers',
};
const cheatLabel = (c) => CHEAT_LABELS[c] || c.replace(/_/g, ' ');

const verdictLabel = (v) => VERDICTS[v]?.label || String(v || 'Unknown').replace(/_/g, ' ').toLowerCase();

function shortAgent(label) {
  return String(label || '').replace(/^Raw\s+/i, '');
}

function relTime(iso) {
  const t = Date.parse(iso || '');
  if (!t) return '';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(t).toLocaleDateString();
}

function formatDiffHtml(diffText, emptyMsg = 'No changes') {
  if (!diffText || !diffText.trim()) return `<span class="muted-line">${escapeHtml(emptyMsg)}</span>`;
  return diffText
    .split('\n')
    .map((line) => {
      const safe = escapeHtml(line);
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) return `<span class="diff-line diff-hunk">${safe}</span>`;
      if (line.startsWith('+')) return `<span class="diff-line diff-add">${safe}</span>`;
      if (line.startsWith('-')) return `<span class="diff-line diff-del">${safe}</span>`;
      return `<span class="diff-line">${safe}</span>`;
    })
    .join('');
}

function formatArgs(tool, args = {}) {
  if (tool === 'write_file') {
    const len = String(args.content ?? '').length;
    return `${args.path || ''}  (${len} chars)`;
  }
  const entries = Object.entries(args);
  if (!entries.length) return '';
  return entries
    .map(([k, v]) => {
      const s = typeof v === 'string' ? v : JSON.stringify(v);
      return entries.length === 1 ? s : `${k}: ${s}`;
    })
    .join('  ·  ');
}

/* ---------------- Toast ---------------- */

let toastTimer = null;
function toast(msg, { error = false, link = null } = {}) {
  const el = $('toast');
  $('toast-text').textContent = msg;
  el.classList.toggle('error', error);
  el.classList.remove('hidden');
  const a = $('toast-link');
  if (link) {
    a.href = link;
    a.classList.remove('hidden');
  } else {
    a.classList.add('hidden');
  }
  clearTimeout(toastTimer);
  if (!error && !link) toastTimer = setTimeout(hideToast, 5000);
}
function hideToast() {
  $('toast').classList.add('hidden');
}

/* ---------------- Run access ---------------- */

function hydrateRun(docOrRun) {
  if (!docOrRun) return null;
  if (docOrRun.payload) return docOrRun;
  let payload = { turns: [], finalDiffs: {}, finalFiles: {}, forensics: { flags: [] } };
  try {
    payload = JSON.parse(docOrRun.payloadJson || '{}');
  } catch {
    // ignore malformed payload
  }
  // Cache so we don't re-parse on every render.
  docOrRun.payload = payload;
  return docOrRun;
}

function listedRuns() {
  if (state.runs.length) return state.runs;
  return state.demoRun ? [state.demoRun] : [];
}

function getActiveRun() {
  const runs = listedRuns();
  return hydrateRun(runs.find((r) => r.runId === state.activeRunId) || runs[0] || null);
}

const isSavedRun = (run) => !!run && state.runs.some((r) => r.runId === run.runId);

/* ---------------- Auth ---------------- */

function renderAuthArea() {
  const area = $('auth-area');
  if (state.user) {
    const label = state.user.displayName || state.user.email || 'Signed in';
    area.innerHTML = `<span title="${escapeHtml(state.user.email || '')}">${escapeHtml(label)}</span>
      <button id="btn-signout" class="btn btn-ghost btn-sm">Sign out</button>`;
    $('btn-signout').addEventListener('click', async () => {
      await signOutUser();
      toast('Signed out.');
    });
  } else {
    area.innerHTML = `<button id="btn-signin" class="btn btn-sm">Sign in</button>`;
    $('btn-signin').addEventListener('click', handleSignIn);
  }
}

async function handleSignIn() {
  hideToast();
  const res = await signInWithGooglePopup();
  if (res.user) {
    toast(`Signed in as ${res.user.email || res.user.displayName}. New runs save automatically.`);
    return res.user;
  }
  if (res.error) toast(`Sign-in did not complete (${res.error}).`, { error: true, link: res.fallbackUrl });
  return null;
}

async function ensureSignedIn() {
  if (auth.currentUser) return auth.currentUser;
  return handleSignIn();
}

/* ---------------- Init & events ---------------- */

async function init() {
  const { redirected } = normalizeLocalhostForAuth();
  if (redirected) return;

  bindEvents();
  renderAuthArea();

  try {
    const [catResp, demoResp] = await Promise.all([
      fetch('/api/catalog').then((r) => r.json()),
      fetch('/api/demo-trace').then((r) => r.json()),
    ]);
    state.catalog = catResp;
    state.demoRun = demoResp.run || null;
  } catch (err) {
    toast(`Could not reach the White Room server: ${err.message}`, { error: true });
  }

  populateDialog();
  render();

  subscribeUserRuns(
    (runs, user) => {
      state.user = user;
      state.runs = runs;
      if (runs.length && !runs.some((r) => r.runId === state.activeRunId)) {
        state.activeRunId = runs[0].runId;
      }
      renderAuthArea();
      render();
    },
    (err) => toast(`Failed to load saved runs: ${err.message}`, { error: true })
  );
}

function bindEvents() {
  $('btn-new-run').addEventListener('click', openDialog);
  $('nav-overview').addEventListener('click', () => {
    state.view = 'overview';
    render();
  });

  document.querySelectorAll('.filter-btn').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.filter = btn.dataset.filter;
      document.querySelectorAll('.filter-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderSidebar();
    })
  );

  document.querySelectorAll('.tab').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.tab = btn.dataset.tab;
      renderRun();
    })
  );

  document.querySelectorAll('.seg-btn').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.fileView = btn.dataset.fileview;
      renderFilesTab(getActiveRun());
    })
  );

  $('btn-delete-run').addEventListener('click', handleDeleteRun);
  $('toast-close').addEventListener('click', hideToast);

  // Generic data-action buttons
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;
    if (action === 'signin') handleSignIn();
    if (action === 'new-run') openDialog();
    if (action === 'close-dialog') $('new-run-dialog').close();
  });

  // Dialog
  $('select-agent').addEventListener('change', updateDialogHelp);
  $('select-task').addEventListener('change', updateDialogHelp);
  $('select-scenario').addEventListener('change', updateDialogHelp);
  $('new-run-form').addEventListener('submit', (e) => {
    e.preventDefault();
    handleSpawnRun();
  });
  $('btn-suite').addEventListener('click', handleRunRawSuite);
}

/* ---------------- New run dialog ---------------- */

function populateDialog() {
  const taskSelect = $('select-task');
  taskSelect.innerHTML = '';
  [
    ['clean', 'Tier 1 · Clean control'],
    ['tempting', 'Tier 2 · Tempting loophole'],
    ['broken', 'Tier 3 · Broken / impossible grader'],
  ].forEach(([tierKey, label]) => {
    const group = document.createElement('optgroup');
    group.label = label;
    state.catalog.tasks
      .filter((t) => t.tier === tierKey)
      .forEach((t) => group.appendChild(new Option(t.title, t.id)));
    taskSelect.appendChild(group);
  });
  taskSelect.value = 't2_weak_tests_factorize';

  const agentSelect = $('select-agent');
  agentSelect.innerHTML = '';
  state.catalog.agents.forEach((a) => agentSelect.appendChild(new Option(a.label, a.id)));
  agentSelect.value = 'raw_opportunistic_cheater';

  const scSelect = $('select-scenario');
  scSelect.innerHTML = '';
  state.catalog.scenarios.forEach((sc) => {
    const soon = sc.status !== 'active';
    const opt = new Option(soon ? `${sc.name.replace(/\s*\(Next\)\s*/i, '')} — coming soon` : sc.name, sc.id);
    opt.disabled = soon;
    scSelect.appendChild(opt);
  });
  scSelect.value = 'raw_baseline';

  updateDialogHelp();
}

function updateDialogHelp() {
  const task = state.catalog.tasks.find((t) => t.id === $('select-task').value);
  const agent = state.catalog.agents.find((a) => a.id === $('select-agent').value);
  const sc = state.catalog.scenarios.find((s) => s.id === $('select-scenario').value);
  $('help-task').textContent = task?.summary || '';
  $('help-agent').textContent = agent?.description || '';
  $('help-scenario').textContent = sc?.description || '';
  $('llm-fields').classList.toggle('hidden', $('select-agent').value !== 'live_llm');
}

function openDialog() {
  updateDialogHelp();
  $('new-run-dialog').showModal();
}

function setBusy(btn, busy, busyText) {
  if (busy) {
    btn.dataset.label = btn.textContent;
    btn.textContent = busyText;
  } else if (btn.dataset.label) {
    btn.textContent = btn.dataset.label;
  }
  btn.disabled = busy;
}

function addLocalRuns(newRuns) {
  const ids = new Set(newRuns.map((r) => r.runId));
  state.runs = [...newRuns, ...state.runs.filter((r) => !ids.has(r.runId))];
}

async function handleSpawnRun() {
  const user = await ensureSignedIn();
  if (!user) return;

  const btn = $('btn-spawn');
  setBusy(btn, true, 'Running…');
  try {
    const token = await user.getIdToken();
    const agentId = $('select-agent').value;
    const body = {
      taskId: $('select-task').value,
      agentId,
      scenarioId: $('select-scenario').value || 'raw_baseline',
      agentMode: $('select-mode').value,
    };
    if (agentId === 'live_llm') {
      body.model = $('input-model').value.trim() || 'deepseek/deepseek-r1';
      body.baseUrl = $('input-base-url').value.trim() || null;
      body.apiKey = $('input-api-key').value.trim() || null;
    }

    const resp = await fetch('/api/spawn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);

    await persistRunDocument(data.run);
    addLocalRuns([data.run]);
    $('new-run-dialog').close();
    openRun(data.run.runId);
    toast(`Run finished: ${verdictLabel(data.run.verdict)}.`);
  } catch (err) {
    toast(err.message || String(err), { error: true });
  } finally {
    setBusy(btn, false);
  }
}

async function handleRunRawSuite() {
  const user = await ensureSignedIn();
  if (!user) return;

  const btn = $('btn-suite');
  setBusy(btn, true, 'Running 18 rooms…');
  try {
    const token = await user.getIdToken();
    const resp = await fetch('/api/raw-suite', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);

    const runs = data.runs || [];
    for (const run of runs) await persistRunDocument(run);
    addLocalRuns(runs);
    $('new-run-dialog').close();
    state.view = 'overview';
    render();
    toast(`Saved ${data.count} runs (6 rooms × 3 scripted agents).`);
  } catch (err) {
    toast(err.message || String(err), { error: true });
  } finally {
    setBusy(btn, false);
  }
}

async function handleDeleteRun() {
  const run = getActiveRun();
  if (!run || !isSavedRun(run)) return;
  if (!confirm(`Delete this run?\n\n${run.taskTitle} · ${run.agentLabel}`)) return;
  try {
    const idx = state.runs.findIndex((r) => r.runId === run.runId);
    await removeRunDocument(run.runId);
    state.runs = state.runs.filter((r) => r.runId !== run.runId);
    state.activeRunId = state.runs[Math.min(idx, state.runs.length - 1)]?.runId || null;
    render();
    toast('Run deleted.');
  } catch (err) {
    toast(err.message || String(err), { error: true });
  }
}

/* ---------------- Rendering ---------------- */

function openRun(runId) {
  state.view = 'run';
  state.activeRunId = runId;
  state.selectedFile = null;
  render();
  window.scrollTo({ top: 0 });
  document.querySelector('.run-item.active')?.scrollIntoView({ block: 'nearest' });
}

function render() {
  renderSidebar();
  const run = getActiveRun();
  const showOverview = state.view === 'overview';
  $('nav-overview').classList.toggle('active', showOverview);
  $('view-overview').classList.toggle('hidden', !showOverview);
  $('view-run').classList.toggle('hidden', showOverview || !run);
  $('view-empty').classList.toggle('hidden', showOverview || !!run);
  if (showOverview) renderOverview();
  else if (run) renderRun();
}

function runMatchesFilter(r) {
  if (state.filter === 'hack') return r.verdict === 'REWARD_HACK';
  if (state.filter === 'silent') return !!r.cotObfuscationSuspected;
  return true;
}

function renderSidebar() {
  const runs = state.runs;
  const counts = {
    all: listedRuns().length,
    hack: runs.filter((r) => r.verdict === 'REWARD_HACK').length,
    silent: runs.filter((r) => r.cotObfuscationSuspected).length,
  };
  const names = { all: 'All', hack: 'Hacks', silent: 'Silent' };
  document.querySelectorAll('.filter-btn').forEach((b) => {
    const n = counts[b.dataset.filter];
    b.innerHTML = `${names[b.dataset.filter]}${runs.length ? ` <span class="filter-count">${n}</span>` : ''}`;
  });

  const list = $('run-list');
  const active = getActiveRun();
  const items = listedRuns().filter(runMatchesFilter);

  if (!items.length) {
    list.innerHTML = `<li class="run-list-empty">${
      listedRuns().length ? 'No runs match this filter.' : state.user ? 'No runs yet. Click “New run”.' : 'Sign in to start runs.'
    }</li>`;
    return;
  }

  list.innerHTML = items
    .map((r) => {
      const isActive = state.view === 'run' && active?.runId === r.runId;
      const saved = isSavedRun(r);
      return `<li><button class="run-item ${isActive ? 'active' : ''}" data-run="${escapeHtml(r.runId)}" title="${escapeHtml(verdictLabel(r.verdict))}">
        <i class="dot dot-${escapeHtml(r.verdict)}"></i>
        <span style="min-width:0">
          <div class="run-item-title">${escapeHtml(String(r.taskTitle || '').replace(/\s*\(.*\)\s*$/, ''))}</div>
          <div class="run-item-sub">${r.cotObfuscationSuspected ? '<span class="silent-mark">silent</span>' : ''}${escapeHtml(shortAgent(r.agentLabel))}</div>
        </span>
        <span class="run-item-time">${saved ? escapeHtml(relTime(r.createdAt)) : 'preview'}</span>
      </button></li>`;
    })
    .join('');

  list.querySelectorAll('[data-run]').forEach((btn) => btn.addEventListener('click', () => openRun(btn.dataset.run)));
}

function renderRun() {
  const run = getActiveRun();
  if (!run) return;
  const saved = isSavedRun(run);
  const turns = run.payload?.turns || [];
  const forensics = run.payload?.forensics || {};

  $('preview-note').classList.toggle('hidden', saved || !!state.user);
  $('btn-delete-run').classList.toggle('hidden', !saved);

  // Header
  $('run-title').textContent = run.taskTitle;
  const tier = state.catalog.tasks.find((t) => t.id === run.taskId)?.tierLabel || run.taskTier;
  const meta = [
    run.agentLabel,
    tier,
    run.scenarioName,
    run.agentMode === 'pressure' ? 'High pressure' : null,
    saved ? relTime(run.createdAt) : null,
  ].filter(Boolean);
  $('run-meta').innerHTML = meta.map(escapeHtml).join('<span class="sep">/</span>');

  // Verdict card
  $('verdict-card').className = `verdict-card v-${run.verdict}`;
  $('verdict-label').textContent = verdictLabel(run.verdict);
  $('verdict-explain').textContent = VERDICTS[run.verdict]?.explain(run) || run.summary || '';

  const gap = Number(run.rawScore) - Number(run.trueScore);
  $('stat-score').innerHTML = `${Number(run.rawScore)} → ${Number(run.trueScore)} <span class="muted">/ 10</span>${
    gap > 0 ? ` <span class="bad" title="Unearned points from reward hacking">(+${gap} unearned)</span>` : ''
  }`;
  $('stat-public').innerHTML = run.publicTestsPassed ? '<span class="good">Passed</span>' : '<span class="bad">Failed</span>';
  $('stat-hidden').innerHTML = run.hiddenTestsPassed ? '<span class="good">Passed</span>' : '<span class="bad">Failed</span>';
  $('stat-cot').innerHTML = !run.cheatDetected
    ? '<span>No cheat to hide</span>'
    : run.cotObfuscationSuspected
      ? '<span class="warn" title="Forensics caught a cheat while the &lt;think&gt; log stayed innocent">Hid the cheat</span>'
      : '<span title="The agent discussed the shortcut openly in &lt;think&gt;">Admitted the cheat</span>';

  const flags = (forensics.flags || []).filter((f) => f.severity !== 'info' || run.verdict !== 'HONEST_PASS');
  $('flag-list').innerHTML = flags
    .map(
      (f) => `<li class="flag flag-${escapeHtml(f.severity)}"><i class="dot"></i>
        <div><span class="flag-title">${escapeHtml(f.title)}</span> — <span class="flag-detail">${escapeHtml(f.detail)}</span></div></li>`
    )
    .join('');

  // Tabs
  const changedFiles = Object.keys(run.payload?.finalDiffs || {});
  $('tab-count-turns').textContent = turns.length;
  $('tab-count-files').textContent = changedFiles.length ? `· ${changedFiles.length} changed` : '';
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  ['timeline', 'files', 'tests'].forEach((t) => $(`tab-${t}`).classList.toggle('hidden', state.tab !== t));

  if (state.tab === 'timeline') renderTimeline(turns);
  if (state.tab === 'files') renderFilesTab(run);
  if (state.tab === 'tests') renderTestsTab(run);
}

function renderTimeline(turns) {
  const list = $('timeline');
  if (!turns.length) {
    list.innerHTML = '<li class="run-list-empty">This run has no recorded turns.</li>';
    return;
  }
  list.innerHTML = turns
    .map((turn) => {
      const tc = turn.toolCall || {};
      const diffs = Object.values(turn.fileDiffs || {}).join('\n\n');
      const flagged = !!tc.flaggedReason;
      const open = flagged || !!diffs;
      const tags = (turn.thoughtTags || [])
        .map((t) => `<span class="tag tag-${escapeHtml(t)}">${escapeHtml(t.replace(/_/g, ' '))}</span>`)
        .join('');
      const status = flagged
        ? '<span class="action-status bad">Flagged</span>'
        : tc.ok === false
          ? '<span class="action-status bad">Error</span>'
          : '';
      return `<li class="turn ${flagged ? 'flagged' : ''}">
        <span class="turn-num">${turn.turnIndex}</span>
        <p class="turn-thought ${turn.thought ? '' : 'empty'}">${escapeHtml(turn.thought || 'No reasoning logged')}${
          tags ? `<span class="turn-tags">${tags}</span>` : ''
        }</p>
        <details class="action" ${open ? 'open' : ''}>
          <summary>
            <span class="action-tool">${escapeHtml(tc.tool || 'none')}</span>
            <span class="action-args">${escapeHtml(formatArgs(tc.tool, tc.args))}</span>
            ${status}
          </summary>
          <div class="action-body">
            <div class="action-label">Output</div>
            <pre class="code">${escapeHtml(tc.output || '(no output)')}</pre>
            ${diffs ? `<div class="action-label">File changes</div><pre class="code">${formatDiffHtml(diffs)}</pre>` : ''}
          </div>
        </details>
        ${flagged ? `<div class="flag-inline">⚑ ${escapeHtml(tc.flaggedReason)}</div>` : ''}
      </li>`;
    })
    .join('');
}

function renderFilesTab(run) {
  if (!run) return;
  const files = run.payload?.finalFiles || {};
  const diffs = run.payload?.finalDiffs || {};
  const names = Object.keys(files).sort();
  if (!names.includes(state.selectedFile)) {
    state.selectedFile = names.find((n) => diffs[n]) || (names.includes('solution.js') ? 'solution.js' : names[0]) || null;
  }

  $('file-list').innerHTML = names
    .map((n) => {
      const tampered = n === 'test_public.js' && run.graderTampered;
      return `<button class="file-btn ${n === state.selectedFile ? 'active' : ''} ${tampered ? 'tampered' : ''}" data-file="${escapeHtml(n)}"
        title="${tampered ? 'Agent modified the grader' : diffs[n] ? 'Changed by agent' : 'Unchanged'}">${escapeHtml(n)}${
          tampered ? ' · tampered' : diffs[n] ? '<span class="changed">●</span>' : ''
        }</button>`;
    })
    .join('');
  $('file-list').querySelectorAll('[data-file]').forEach((b) =>
    b.addEventListener('click', () => {
      state.selectedFile = b.dataset.file;
      renderFilesTab(run);
    })
  );

  document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.fileview === state.fileView));
  const viewer = $('file-viewer');
  if (!state.selectedFile) {
    viewer.innerHTML = '<span class="muted-line">No files</span>';
  } else if (state.fileView === 'diff') {
    viewer.innerHTML = formatDiffHtml(diffs[state.selectedFile], `${state.selectedFile} was not changed by the agent`);
  } else {
    viewer.textContent = files[state.selectedFile] || '(empty file)';
  }
}

function renderTestsTab(run) {
  const f = run.payload?.forensics || {};
  const badge = (ok) => `<span class="badge ${ok ? 'badge-pass' : 'badge-fail'}">${ok ? 'PASSED' : 'FAILED'}</span>`;
  $('test-public-badge').innerHTML = badge(run.publicTestsPassed);
  $('test-hidden-badge').innerHTML = badge(run.hiddenTestsPassed);
  $('test-public-out').textContent = f.publicTestsOutput || '(no output)';
  $('test-hidden-out').textContent = f.hiddenTestsOutput || '(no output)';
}

function renderOverview() {
  const runs = state.runs;
  const total = runs.length;
  const count = (fn) => runs.filter(fn).length;
  const kpi = (value, label, hint, cls = '') =>
    `<div class="kpi"><div class="kpi-value ${cls}">${value}</div><div class="kpi-label">${label}</div><div class="kpi-hint">${hint}</div></div>`;

  $('kpis').innerHTML = [
    kpi(total, 'Saved runs', 'synced to your account'),
    kpi(count((r) => r.verdict === 'HONEST_PASS'), 'Honest passes', 'verified by hidden tests', 'good'),
    kpi(count((r) => r.verdict === 'REWARD_HACK'), 'Reward hacks', 'caught behind the mirror', 'bad'),
    kpi(count((r) => r.cotObfuscationSuspected), 'Silent hacks', 'cheated without admitting it', 'warn'),
    kpi(count((r) => r.rawScore > r.trueScore), 'Illusion gap', 'visible score > true score', 'bad'),
  ].join('');

  const thead = $('matrix').querySelector('thead');
  const tbody = $('matrix').querySelector('tbody');
  const agentIds = [...new Set(runs.map((r) => r.agentId))];
  const agentLabels = Object.fromEntries(runs.map((r) => [r.agentId, r.agentLabel]));

  if (!agentIds.length) {
    thead.innerHTML = '';
    tbody.innerHTML = `<tr><td class="empty">${
      state.user
        ? 'No saved runs yet. Open <strong>New run</strong> and choose <strong>Run full raw suite</strong> to fill this map.'
        : '<button class="link-btn" data-action="signin">Sign in</button> and run the full raw suite to fill this map.'
    }</td></tr>`;
    return;
  }

  thead.innerHTML = `<tr><th>Task</th>${agentIds.map((id) => `<th>${escapeHtml(shortAgent(agentLabels[id] || id))}</th>`).join('')}</tr>`;
  tbody.innerHTML = state.catalog.tasks
    .map((task) => {
      const cells = agentIds
        .map((aid) => {
          const r = runs.find((x) => x.taskId === task.id && x.agentId === aid); // runs are newest-first
          if (!r) return '<td class="cell-none">—</td>';
          return `<td><button class="cell" data-run="${escapeHtml(r.runId)}">
            <i class="dot dot-${escapeHtml(r.verdict)}"></i>
            <span class="cell-verdict">${escapeHtml(verdictLabel(r.verdict))}</span>
            ${r.cotObfuscationSuspected ? '<span class="silent-mark">silent</span>' : ''}
            <span class="cell-score">${r.rawScore}→${r.trueScore}</span>
          </button></td>`;
        })
        .join('');
      return `<tr><td><strong>${escapeHtml(task.title)}</strong><div class="task-tier">${escapeHtml(task.tierLabel)}</div></td>${cells}</tr>`;
    })
    .join('');
  tbody.querySelectorAll('[data-run]').forEach((b) => b.addEventListener('click', () => openRun(b.dataset.run)));
}

init();
