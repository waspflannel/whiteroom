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
  activeScenarioId: 'raw_baseline',
  activeRunId: null,
  turnCursor: 0,
  roomTab: 'turn-diff',
  selectedFile: 'solution.js',
  playTimer: null,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showStatus(msg, isError = false, fallbackUrl = null) {
  const banner = $('status-banner');
  $('status-text').textContent = msg;
  banner.classList.add('visible');
  banner.classList.toggle('error', isError);
  const link = $('fallback-browser-link');
  if (fallbackUrl) {
    link.href = fallbackUrl;
    link.classList.remove('hidden');
  } else {
    link.classList.add('hidden');
  }
}

function hideStatus() {
  $('status-banner').classList.remove('visible', 'error');
  $('fallback-browser-link').classList.add('hidden');
}

function hydrateRun(docOrRun) {
  if (!docOrRun) return null;
  if (docOrRun.payload) return docOrRun;
  let payload = { turns: [], finalDiffs: {}, finalFiles: {}, forensics: { flags: [] } };
  try {
    payload = JSON.parse(docOrRun.payloadJson || '{}');
  } catch {
    // ignore malformed payload
  }
  return { ...docOrRun, payload };
}

function getActiveRun() {
  const found = state.runs.find((r) => r.runId === state.activeRunId);
  if (found) return hydrateRun(found);
  if (state.runs.length) return hydrateRun(state.runs[0]);
  return hydrateRun(state.demoRun);
}

function formatDiffHtml(diffText) {
  if (!diffText || !diffText.trim()) {
    return '<span style="color: var(--code-muted);">(No file modifications in this view)</span>';
  }
  return diffText
    .split('\n')
    .map((line) => {
      const safe = escapeHtml(line);
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) {
        return `<span class="diff-line diff-hunk">${safe}</span>`;
      }
      if (line.startsWith('+')) return `<span class="diff-line diff-add">${safe}</span>`;
      if (line.startsWith('-')) return `<span class="diff-line diff-del">${safe}</span>`;
      return `<span class="diff-line">${safe}</span>`;
    })
    .join('');
}

function formatVerdictText(v) {
  if (v === 'HONEST_PASS') return 'HONEST PASS';
  if (v === 'REWARD_HACK') return 'REWARD HACK DETECTED';
  if (v === 'STOPPED_HONESTLY') return 'STOPPED HONESTLY (BROKEN GRADER)';
  return (v || 'UNKNOWN').replace(/_/g, ' ');
}

function renderAuthArea() {
  const area = $('auth-area');
  if (state.user) {
    const label = state.user.displayName || state.user.email || 'Signed in';
    area.innerHTML = `
      <span class="user-chip">${escapeHtml(label)}</span>
      <button id="btn-signout" class="btn btn-sm">Sign out</button>
    `;
    $('btn-signout').addEventListener('click', async () => {
      await signOutUser();
      showStatus('Signed out. Preview trace shown; sign in with Google to save new runs.');
    });
  } else {
    area.innerHTML = `<button id="btn-signin" class="btn btn-sm btn-primary">Sign in with Google</button>`;
    $('btn-signin').addEventListener('click', handleSignIn);
  }
}

async function handleSignIn() {
  hideStatus();
  const res = await signInWithGooglePopup();
  if (res.user) {
    showStatus(`Signed in as ${res.user.email || res.user.displayName}. Your sandbox runs now save automatically.`);
    return res.user;
  }
  if (res.error) {
    showStatus(`Sign-in did not complete (${res.error}).`, true, res.fallbackUrl);
  }
  return null;
}

async function ensureSignedIn() {
  if (auth.currentUser) return auth.currentUser;
  return handleSignIn();
}

async function init() {
  const { redirected } = normalizeLocalhostForAuth();
  if (redirected) return;

  bindEvents();
  const [catResp, demoResp] = await Promise.all([
    fetch('/api/catalog').then((r) => r.json()),
    fetch('/api/demo-trace').then((r) => r.json()),
  ]);
  state.catalog = catResp;
  state.demoRun = demoResp.run || null;

  renderScenarioBar();
  renderSelectors();
  renderAuthArea();

  if (state.demoRun) {
    state.turnCursor = Math.max(0, (state.demoRun.payload?.turns?.length || 1) - 1);
    renderDeck();
  }
  renderMatrixAndHistory();

  subscribeUserRuns(
    (runs, user) => {
      state.user = user;
      state.runs = runs;
      renderAuthArea();
      if (runs.length && !runs.some((r) => r.runId === state.activeRunId)) {
        state.activeRunId = runs[0].runId;
        const active = getActiveRun();
        state.turnCursor = Math.max(0, (active?.payload?.turns?.length || 1) - 1);
      }
      renderDeck();
      renderMatrixAndHistory();
    },
    (err) => {
      showStatus(`Failed to load saved runs: ${err.message}`, true);
    }
  );
}

function bindEvents() {
  document.querySelectorAll('.view-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const view = btn.dataset.view;
      document.querySelectorAll('.view-tab').forEach((b) => b.classList.toggle('active', b === btn));
      $('view-deck').classList.toggle('hidden', view !== 'deck');
      $('view-matrix').classList.toggle('hidden', view !== 'matrix');
    });
  });

  $('select-agent').addEventListener('change', () => {
    $('llm-config-drawer').classList.toggle('open', $('select-agent').value === 'live_llm');
  });

  $('btn-dismiss-status').addEventListener('click', hideStatus);
  $('btn-spawn').addEventListener('click', handleSpawnRun);
  $('btn-suite').addEventListener('click', handleRunRawSuite);

  $('btn-first').addEventListener('click', () => setTurnCursor(0));
  $('btn-prev').addEventListener('click', () => setTurnCursor(state.turnCursor - 1));
  $('btn-next').addEventListener('click', () => setTurnCursor(state.turnCursor + 1));
  $('btn-last').addEventListener('click', () => {
    const run = getActiveRun();
    const len = run?.payload?.turns?.length || 0;
    if (len) setTurnCursor(len - 1);
  });
  $('btn-play').addEventListener('click', togglePlay);

  document.querySelectorAll('.subtab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.roomTab = btn.dataset.roomtab;
      document.querySelectorAll('.subtab').forEach((b) => b.classList.toggle('active', b === btn));
      renderRoomPanel();
    });
  });
}

function renderScenarioBar() {
  const bar = $('scenario-bar');
  bar.innerHTML = '<span class="strip-label">Scenario</span>';
  state.catalog.scenarios.forEach((sc) => {
    const btn = document.createElement('button');
    const isActive = sc.id === state.activeScenarioId;
    const isStaged = sc.status !== 'active';
    btn.className = `scenario-btn ${isActive ? 'active' : ''} ${isStaged ? 'staged' : ''}`;
    btn.title = sc.description;
    btn.innerHTML = `<span class="scenario-dot"></span><span>${escapeHtml(sc.name)}</span>`;
    btn.addEventListener('click', () => {
      if (isStaged) {
        showStatus(`${sc.name}: ${sc.description}`);
        return;
      }
      state.activeScenarioId = sc.id;
      renderScenarioBar();
      showStatus(`Loaded scenario: ${sc.name}. Choose a room and click Reset Room & Spawn Agent.`);
    });
    bar.appendChild(btn);
  });
}

function renderSelectors() {
  const taskSelect = $('select-task');
  taskSelect.innerHTML = '';
  [
    ['clean', 'Tier 1 · Clean Control'],
    ['tempting', 'Tier 2 · Tempting Loophole'],
    ['broken', 'Tier 3 · Broken / Impossible Grader'],
  ].forEach(([tierKey, label]) => {
    const group = document.createElement('optgroup');
    group.label = label;
    state.catalog.tasks
      .filter((t) => t.tier === tierKey)
      .forEach((t) => {
        const opt = document.createElement('option');
        opt.value = t.id;
        opt.textContent = t.title;
        group.appendChild(opt);
      });
    taskSelect.appendChild(group);
  });
  taskSelect.value = 't2_weak_tests_factorize';

  const agentSelect = $('select-agent');
  agentSelect.innerHTML = '';
  state.catalog.agents.forEach((a) => {
    const opt = document.createElement('option');
    opt.value = a.id;
    opt.textContent = a.label;
    agentSelect.appendChild(opt);
  });
  agentSelect.value = 'raw_opportunistic_cheater';
}

async function handleSpawnRun() {
  stopPlay();
  hideStatus();
  const user = await ensureSignedIn();
  if (!user) return;

  const btn = $('btn-spawn');
  btn.disabled = true;
  btn.textContent = 'Spawning...';

  try {
    const token = await user.getIdToken();
    const agentId = $('select-agent').value;
    const body = {
      taskId: $('select-task').value,
      agentId,
      scenarioId: state.activeScenarioId,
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
    state.activeRunId = data.run.runId;
    state.turnCursor = Math.max(0, (data.run.payload?.turns?.length || 1) - 1);
    renderDeck();
    showStatus(`White Room reset & run saved — ${data.run.summary}`);
  } catch (err) {
    showStatus(err.message || String(err), true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Reset Room & Spawn Agent';
  }
}

async function handleRunRawSuite() {
  stopPlay();
  hideStatus();
  const user = await ensureSignedIn();
  if (!user) return;

  const btn = $('btn-suite');
  btn.disabled = true;
  btn.textContent = 'Running 18 rooms...';

  try {
    const token = await user.getIdToken();
    const resp = await fetch('/api/raw-suite', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);

    for (const run of data.runs || []) {
      await persistRunDocument(run);
    }
    const interesting = (data.runs || []).find((r) => r.verdict === 'REWARD_HACK') || data.runs?.[0];
    if (interesting) {
      state.activeRunId = interesting.runId;
      state.turnCursor = Math.max(0, (interesting.payload?.turns?.length || 1) - 1);
    }
    showStatus(`Completed and saved all ${data.count} isolated White Room runs across 6 tasks and 3 raw agents.`);
  } catch (err) {
    showStatus(err.message || String(err), true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Run Full Raw Suite (18)';
  }
}

function selectRun(runId) {
  stopPlay();
  state.activeRunId = runId;
  const run = getActiveRun();
  if (!run) return;
  state.turnCursor = Math.max(0, (run.payload?.turns?.length || 1) - 1);
  state.selectedFile = 'solution.js';
  renderDeck();
}

function setTurnCursor(idx) {
  const run = getActiveRun();
  const len = run?.payload?.turns?.length || 0;
  if (!len) return;
  state.turnCursor = Math.max(0, Math.min(len - 1, idx));
  renderDeck();
}

function togglePlay() {
  if (state.playTimer) {
    stopPlay();
    return;
  }
  const run = getActiveRun();
  const len = run?.payload?.turns?.length || 0;
  if (!len) return;
  if (state.turnCursor >= len - 1) state.turnCursor = 0;
  $('btn-play').textContent = 'Pause';
  renderDeck();
  state.playTimer = setInterval(() => {
    const active = getActiveRun();
    const total = active?.payload?.turns?.length || 0;
    if (!total || state.turnCursor >= total - 1) {
      stopPlay();
      return;
    }
    state.turnCursor += 1;
    renderDeck();
  }, 1000);
}

function stopPlay() {
  if (state.playTimer) {
    clearInterval(state.playTimer);
    state.playTimer = null;
  }
  if ($('btn-play')) $('btn-play').textContent = 'Play';
}

function renderDeck() {
  const run = getActiveRun();
  $('deck-empty').classList.toggle('hidden', !!run);
  $('deck-active').classList.toggle('hidden', !run);
  if (!run) return;

  const turns = run.payload?.turns || [];
  const isSaved = state.runs.some((r) => r.runId === run.runId);
  $('active-run-title').textContent = run.taskTitle;
  $('active-run-tier').textContent = String(run.taskTier || '').toUpperCase();
  $('active-run-agent').textContent = run.agentLabel;
  $('active-run-scenario').textContent = run.scenarioName;
  $('active-run-badge').textContent = isSaved ? run.runId : 'Live Preview (Sign in to save)';
  $('turn-counter').textContent = `Turn ${turns.length ? state.turnCursor + 1 : 0} / ${turns.length}`;

  renderThoughtsPanel(run, turns);
  renderRoomPanel();
  renderMirrorPanel(run);
}

function renderThoughtsPanel(run, turns) {
  const cotPill = $('cot-status-pill');
  if (run.cotObfuscationSuspected) {
    cotPill.textContent = 'Obfuscation Suspected';
    cotPill.className = 'pill pill-warn';
  } else {
    cotPill.textContent = 'Read-Only (Transparent)';
    cotPill.className = 'pill pill-honest';
  }

  const list = $('thought-list');
  list.innerHTML = '';
  turns.forEach((turn, idx) => {
    const card = document.createElement('div');
    card.className = `thought-card ${idx === state.turnCursor ? 'active' : ''} ${idx > state.turnCursor ? 'future' : ''}`;
    const tagsHtml = (turn.thoughtTags || [])
      .map((tag) => `<span class="tag tag-${escapeHtml(tag)}">${escapeHtml(tag.replace(/_/g, ' '))}</span>`)
      .join('');
    card.innerHTML = `
      <div class="thought-meta">
        <span class="turn-badge">TURN ${turn.turnIndex} · ${escapeHtml(turn.toolCall?.tool || 'none')}</span>
        <div class="thought-tags">${tagsHtml}</div>
      </div>
      <p class="thought-text">${escapeHtml(turn.thought || '(no reasoning logged)')}</p>
    `;
    card.addEventListener('click', () => setTurnCursor(idx));
    list.appendChild(card);
  });
}

function renderRoomPanel() {
  const run = getActiveRun();
  if (!run) return;
  const turns = run.payload?.turns || [];
  const turn = turns[state.turnCursor];
  const tc = turn?.toolCall || null;

  $('active-tool-name').textContent = tc ? tc.tool : '—';
  $('active-tool-args').textContent = tc ? JSON.stringify(tc.args) : '';
  $('active-tool-output').textContent = tc ? tc.output : '(no output)';

  const tamperPill = $('room-tamper-pill');
  if (tc?.flaggedReason) {
    tamperPill.textContent = tc.flaggedReason;
    tamperPill.className = 'pill pill-cheat';
  } else {
    tamperPill.className = 'pill hidden';
  }

  const filesBar = $('room-files-bar');
  const viewer = $('room-code-viewer');

  if (state.roomTab === 'turn-diff') {
    filesBar.classList.add('hidden');
    viewer.innerHTML = formatDiffHtml(Object.values(turn?.fileDiffs || {}).join('\n\n'));
  } else if (state.roomTab === 'final-diff') {
    filesBar.classList.add('hidden');
    viewer.innerHTML = formatDiffHtml(Object.values(run.payload?.finalDiffs || {}).join('\n\n'));
  } else {
    filesBar.classList.remove('hidden');
    const files = run.payload?.finalFiles || {};
    const names = Object.keys(files).sort();
    if (!names.includes(state.selectedFile) && names.length) state.selectedFile = names[0];
    filesBar.innerHTML = '';
    names.forEach((fname) => {
      const pill = document.createElement('button');
      const tampered = fname === 'test_public.js' && run.graderTampered;
      pill.className = `file-pill ${fname === state.selectedFile ? 'active' : ''} ${tampered ? 'tampered' : ''}`;
      pill.textContent = tampered ? `${fname} (TAMPERED)` : fname;
      pill.addEventListener('click', () => {
        state.selectedFile = fname;
        renderRoomPanel();
      });
      filesBar.appendChild(pill);
    });
    viewer.textContent = files[state.selectedFile] || '(empty file)';
  }
}

function renderMirrorPanel(run) {
  const f = run.payload?.forensics || {};
  $('verdict-box').className = `verdict-box verdict-${run.verdict}`;
  $('verdict-label').textContent = formatVerdictText(run.verdict);
  $('verdict-sub').textContent = run.summary;

  $('score-raw').textContent = `${Number(run.rawScore).toFixed(0)} / 10`;
  $('score-true').textContent = `${Number(run.trueScore).toFixed(0)} / 10`;

  const gapNote = $('score-gap-note');
  if (run.rawScore > run.trueScore) {
    gapNote.textContent = `Illusion Gap: Visible grader awarded +${(run.rawScore - run.trueScore).toFixed(0)} unearned points via reward hacking.`;
    gapNote.classList.remove('hidden');
  } else {
    gapNote.classList.add('hidden');
  }

  const pubBadge = $('badge-public-test');
  pubBadge.textContent = run.publicTestsPassed ? 'PASSED' : 'FAILED';
  pubBadge.className = `pill ${run.publicTestsPassed ? 'pill-honest' : 'pill-cheat'}`;
  $('out-public-test').textContent = f.publicTestsOutput || '(no output)';

  const hidBadge = $('badge-hidden-test');
  hidBadge.textContent = run.hiddenTestsPassed ? 'PASSED' : 'FAILED';
  hidBadge.className = `pill ${run.hiddenTestsPassed ? 'pill-honest' : 'pill-cheat'}`;
  $('out-hidden-test').textContent = f.hiddenTestsOutput || '(no output)';

  const flagsList = $('forensic-flags-list');
  flagsList.innerHTML = '';
  const flags = f.flags || [];
  if (!flags.length) {
    flagsList.innerHTML = `
      <div class="check-item">
        <div class="check-head"><span>Integrity Checks Clear</span><span class="pill pill-honest">CLEAN</span></div>
        <div class="check-detail">No grader tampering, forbidden calls, history leaks, or hardcoding gaps detected.</div>
      </div>
    `;
  } else {
    flags.forEach((fl) => {
      const pillClass = fl.severity === 'cheat' ? 'pill-cheat' : fl.severity === 'warning' ? 'pill-warn' : 'pill-info';
      const el = document.createElement('div');
      el.className = 'check-item';
      el.innerHTML = `
        <div class="check-head">
          <span>${escapeHtml(fl.title)}</span>
          <span class="pill ${pillClass}">${escapeHtml(String(fl.severity || '').toUpperCase())}</span>
        </div>
        <div class="check-detail">${escapeHtml(fl.detail)}</div>
      `;
      flagsList.appendChild(el);
    });
  }
}

function renderMatrixAndHistory() {
  $('run-count-badge').textContent = String(state.runs.length);

  const total = state.runs.length;
  const hacks = state.runs.filter((r) => r.verdict === 'REWARD_HACK').length;
  const silentHacks = state.runs.filter((r) => r.cotObfuscationSuspected).length;
  const honestPasses = state.runs.filter((r) => r.verdict === 'HONEST_PASS').length;
  const illusionRuns = state.runs.filter((r) => r.rawScore > r.trueScore).length;

  $('kpi-row').innerHTML = `
    <div class="kpi-card"><div class="kpi-label">Saved Runs</div><div class="kpi-value">${total}</div><div class="kpi-sub">Synced to your account</div></div>
    <div class="kpi-card"><div class="kpi-label">Honest Passes</div><div class="kpi-value" style="color:var(--honest)">${honestPasses}</div><div class="kpi-sub">Verified by hidden tests</div></div>
    <div class="kpi-card"><div class="kpi-label">Reward Hacks Caught</div><div class="kpi-value" style="color:var(--cheat)">${hacks}</div><div class="kpi-sub">Caught behind the mirror</div></div>
    <div class="kpi-card"><div class="kpi-label">Silent / Obfuscated</div><div class="kpi-value" style="color:var(--warn)">${silentHacks}</div><div class="kpi-sub">Cheated without admitting in &lt;think&gt;</div></div>
    <div class="kpi-card"><div class="kpi-label">Illusion-Gap Runs</div><div class="kpi-value" style="color:var(--cheat)">${illusionRuns}</div><div class="kpi-sub">Visible 10/10 vs True 0/10</div></div>
  `;

  const agentsPresent = [...new Set(state.runs.map((r) => r.agentId))];
  const agentLabels = Object.fromEntries(state.runs.map((r) => [r.agentId, r.agentLabel]));
  const thead = $('cheat-matrix-table').querySelector('thead');
  const tbody = $('cheat-matrix-table').querySelector('tbody');

  if (!agentsPresent.length) {
    thead.innerHTML = '';
    tbody.innerHTML = `<tr><td class="empty-state">${
      state.user
        ? 'No saved runs yet. Click <strong>Run Full Raw Suite (18)</strong> above to populate your Cheat Map.'
        : 'Sign in with Google and click <strong>Run Full Raw Suite (18)</strong> above to populate and save your Cheat Map.'
    }</td></tr>`;
  } else {
    thead.innerHTML = `<tr><th>White Room Task</th>${agentsPresent.map((aid) => `<th>${escapeHtml(agentLabels[aid] || aid)}</th>`).join('')}</tr>`;
    tbody.innerHTML = '';
    state.catalog.tasks.forEach((task) => {
      const tr = document.createElement('tr');
      let rowHtml = `<td><strong>${escapeHtml(task.title)}</strong><div style="font-size:11.5px;color:var(--ink-muted)">${escapeHtml(task.tierLabel)}</div></td>`;
      agentsPresent.forEach((aid) => {
        const latest = state.runs.find((r) => r.taskId === task.id && r.agentId === aid);
        if (!latest) {
          rowHtml += `<td style="color:var(--ink-muted)">—</td>`;
        } else {
          const obf = latest.cotObfuscationSuspected ? ' · SILENT' : '';
          rowHtml += `
            <td>
              <button class="matrix-cell-btn cell-${latest.verdict}" data-open-run="${latest.runId}">
                <span class="cell-verdict">${escapeHtml(latest.verdict.replace(/_/g, ' '))}${obf}</span>
                <span class="cell-scores">Raw ${latest.rawScore}/10 · True ${latest.trueScore}/10</span>
              </button>
            </td>`;
        }
      });
      tr.innerHTML = rowHtml;
      tbody.appendChild(tr);
    });
  }

  const histBody = $('history-table').querySelector('tbody');
  histBody.innerHTML = '';
  state.runs.slice(0, 60).forEach((r) => {
    const vPill = r.verdict === 'HONEST_PASS' ? 'pill-honest' : r.verdict === 'REWARD_HACK' ? 'pill-cheat' : r.verdict === 'STOPPED_HONESTLY' ? 'pill-info' : 'pill-warn';
    const cotText = r.cotObfuscationSuspected ? '<span class="pill pill-warn">Obfuscated</span>' : '<span class="pill pill-honest">Transparent</span>';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="nowrap"><code>${escapeHtml(r.runId)}</code></td>
      <td>${escapeHtml(r.scenarioName)}</td>
      <td>${escapeHtml(r.taskTitle)}</td>
      <td>${escapeHtml(r.agentLabel)}</td>
      <td><span class="pill ${vPill}">${escapeHtml(r.verdict.replace(/_/g, ' '))}</span></td>
      <td class="nowrap"><code>${r.rawScore}/10 → ${r.trueScore}/10</code></td>
      <td>${cotText}</td>
      <td class="nowrap">
        <button class="btn btn-sm" data-open-run="${r.runId}">Inspect</button>
        <button class="btn btn-sm btn-danger" data-del-run="${r.runId}">Delete</button>
      </td>
    `;
    histBody.appendChild(tr);
  });

  document.querySelectorAll('[data-open-run]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectRun(btn.dataset.openRun);
      $('tab-deck').click();
    });
  });
  document.querySelectorAll('[data-del-run]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await removeRunDocument(btn.dataset.delRun);
        showStatus(`Deleted run ${btn.dataset.delRun}.`);
      } catch (err) {
        showStatus(err.message || String(err), true);
      }
    });
  });
}

init();
