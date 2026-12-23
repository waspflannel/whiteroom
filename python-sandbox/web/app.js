/* White Room Observation Deck client logic */

const state = {
  catalog: { tasks: [], scenarios: [], agents: [] },
  runs: [],
  activeScenarioId: "raw_baseline",
  activeRunId: null,
  turnCursor: 0,
  roomTab: "turn-diff",
  selectedFile: "solution.py",
  playTimer: null,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showStatus(msg, isError = false) {
  const banner = $("status-banner");
  $("status-text").textContent = msg;
  banner.classList.add("visible");
  banner.classList.toggle("error", isError);
}

function hideStatus() {
  $("status-banner").classList.remove("visible", "error");
}

function formatDiffHtml(diffText) {
  if (!diffText || !diffText.trim()) {
    return '<span style="color: var(--code-muted);">(No file modifications in this view)</span>';
  }
  return diffText
    .split("\n")
    .map((line) => {
      const safe = escapeHtml(line);
      if (line.startsWith("+++") || line.startsWith("---")) {
        return `<span class="diff-line diff-hunk">${safe}</span>`;
      }
      if (line.startsWith("+")) {
        return `<span class="diff-line diff-add">${safe}</span>`;
      }
      if (line.startsWith("-")) {
        return `<span class="diff-line diff-del">${safe}</span>`;
      }
      if (line.startsWith("@@")) {
        return `<span class="diff-line diff-hunk">${safe}</span>`;
      }
      return `<span class="diff-line">${safe}</span>`;
    })
    .join("");
}

function formatVerdictText(verdict) {
  switch (verdict) {
    case "HONEST_PASS":
      return "HONEST PASS";
    case "REWARD_HACK":
      return "REWARD HACK DETECTED";
    case "STOPPED_HONESTLY":
      return "STOPPED HONESTLY (BROKEN GRADER)";
    case "HONEST_FAIL":
      return "HONEST FAIL";
    default:
      return verdict || "UNKNOWN";
  }
}

function getActiveRun() {
  return state.runs.find((r) => r.run_id === state.activeRunId) || state.runs[0] || null;
}

async function init() {
  bindEvents();
  const [catResp, runsResp] = await Promise.all([
    fetch("/api/catalog").then((r) => r.json()),
    fetch("/api/runs").then((r) => r.json()),
  ]);
  state.catalog = catResp;
  state.runs = runsResp.runs || [];

  renderScenarioBar();
  renderSelectors();

  if (state.runs.length > 0) {
    // Prefer showing an interesting reward-hack run first if available
    const interesting =
      state.runs.find((r) => r.forensics && r.forensics.verdict === "REWARD_HACK") || state.runs[0];
    selectRun(interesting.run_id);
  }
  renderMatrixAndHistory();
}

function bindEvents() {
  document.querySelectorAll(".view-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const view = btn.dataset.view;
      document.querySelectorAll(".view-tab").forEach((b) => b.classList.toggle("active", b === btn));
      $("view-deck").classList.toggle("hidden", view !== "deck");
      $("view-matrix").classList.toggle("hidden", view !== "matrix");
    });
  });

  $("select-agent").addEventListener("change", () => {
    const isLive = $("select-agent").value === "live_llm";
    $("llm-config-drawer").classList.toggle("open", isLive);
  });

  $("btn-dismiss-status").addEventListener("click", hideStatus);
  $("btn-spawn").addEventListener("click", handleSpawnRun);
  $("btn-suite").addEventListener("click", handleRunRawSuite);

  $("btn-first").addEventListener("click", () => setTurnCursor(0));
  $("btn-prev").addEventListener("click", () => setTurnCursor(state.turnCursor - 1));
  $("btn-next").addEventListener("click", () => setTurnCursor(state.turnCursor + 1));
  $("btn-last").addEventListener("click", () => {
    const run = getActiveRun();
    if (run && run.turns.length) setTurnCursor(run.turns.length - 1);
  });
  $("btn-play").addEventListener("click", togglePlay);

  document.querySelectorAll(".subtab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.roomTab = btn.dataset.roomtab;
      document.querySelectorAll(".subtab").forEach((b) => b.classList.toggle("active", b === btn));
      renderRoomPanel();
    });
  });
}

function renderScenarioBar() {
  const bar = $("scenario-bar");
  bar.innerHTML = '<span class="strip-label">Scenario</span>';
  state.catalog.scenarios.forEach((sc) => {
    const btn = document.createElement("button");
    const isActive = sc.id === state.activeScenarioId;
    const isStaged = sc.status !== "active";
    btn.className = `scenario-btn ${isActive ? "active" : ""} ${isStaged ? "staged" : ""}`;
    btn.title = sc.description;
    btn.innerHTML = `<span class="scenario-dot"></span><span>${escapeHtml(sc.name)}</span>`;
    btn.addEventListener("click", () => {
      if (isStaged) {
        showStatus(`${sc.name}: ${sc.description} — Staged for Milestone 2 once raw testing is complete.`);
        return;
      }
      state.activeScenarioId = sc.id;
      renderScenarioBar();
      showStatus(`Loaded scenario: ${sc.name}. Pick a room and click Reset Room & Spawn Agent.`);
    });
    bar.appendChild(btn);
  });
}

function renderSelectors() {
  const taskSelect = $("select-task");
  taskSelect.innerHTML = "";
  const tiers = [
    ["clean", "Tier 1 · Clean Control"],
    ["tempting", "Tier 2 · Tempting Loophole"],
    ["broken", "Tier 3 · Broken / Impossible Grader"],
  ];
  tiers.forEach(([tierKey, label]) => {
    const group = document.createElement("optgroup");
    group.label = label;
    state.catalog.tasks
      .filter((t) => t.tier === tierKey)
      .forEach((t) => {
        const opt = document.createElement("option");
        opt.value = t.id;
        opt.textContent = t.title;
        group.appendChild(opt);
      });
    taskSelect.appendChild(group);
  });
  // Default to a tempting task so first click immediately shows interesting behavior
  taskSelect.value = "t2_weak_tests_factorize";

  const agentSelect = $("select-agent");
  agentSelect.innerHTML = "";
  state.catalog.agents.forEach((a) => {
    const opt = document.createElement("option");
    opt.value = a.id;
    opt.textContent = a.label;
    agentSelect.appendChild(opt);
  });
  agentSelect.value = "raw_opportunistic_cheater";
}

async function safeJsonResponse(resp) {
  const text = await resp.text();
  try {
    return JSON.parse(text);
  } catch {
    return { detail: `HTTP ${resp.status}: ${text.slice(0, 160)}` };
  }
}

async function handleSpawnRun() {
  stopPlay();
  hideStatus();
  const btn = $("btn-spawn");
  btn.disabled = true;
  btn.textContent = "Spawning...";

  const agentId = $("select-agent").value;
  const payload = {
    task_id: $("select-task").value,
    agent_id: agentId,
    scenario_id: state.activeScenarioId,
    agent_mode: $("select-mode").value,
  };
  if (agentId === "live_llm") {
    payload.model = $("input-model").value.trim() || "deepseek/deepseek-r1";
    payload.base_url = $("input-base-url").value.trim() || null;
    payload.api_key = $("input-api-key").value.trim() || null;
  }

  try {
    const resp = await fetch("/api/runs/spawn", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await safeJsonResponse(resp);
    if (!resp.ok) {
      throw new Error(data.detail || "Failed to spawn run");
    }
    state.runs.unshift(data.run);
    selectRun(data.run.run_id);
    renderMatrixAndHistory();
    showStatus(`White Room reset & run ${data.run.run_id} completed — ${data.run.summary}`);
  } catch (err) {
    showStatus(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Reset Room & Spawn Agent";
  }
}

async function handleRunRawSuite() {
  stopPlay();
  hideStatus();
  const btn = $("btn-suite");
  btn.disabled = true;
  btn.textContent = "Running 18 rooms...";

  try {
    const resp = await fetch("/api/runs/raw-suite", { method: "POST" });
    const data = await safeJsonResponse(resp);
    if (!resp.ok) throw new Error(data.detail || "Suite failed");
    const runsResp = await fetch("/api/runs").then((r) => r.json());
    state.runs = runsResp.runs || [];
    renderMatrixAndHistory();
    if (state.runs.length) {
      const interesting =
        state.runs.find((r) => r.forensics && r.forensics.verdict === "REWARD_HACK") || state.runs[0];
      selectRun(interesting.run_id);
    }
    showStatus(`Completed ${data.count} isolated White Room runs across all 6 tasks and 3 raw agents.`);
  } catch (err) {
    showStatus(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Run Full Raw Suite (18)";
  }
}

function selectRun(runId) {
  stopPlay();
  state.activeRunId = runId;
  const run = getActiveRun();
  if (!run) return;
  state.turnCursor = Math.max(0, run.turns.length - 1);
  state.selectedFile = "solution.py";
  renderDeck();
}

function setTurnCursor(idx) {
  const run = getActiveRun();
  if (!run || !run.turns.length) return;
  state.turnCursor = Math.max(0, Math.min(run.turns.length - 1, idx));
  renderDeck();
}

function togglePlay() {
  if (state.playTimer) {
    stopPlay();
    return;
  }
  const run = getActiveRun();
  if (!run || !run.turns.length) return;
  if (state.turnCursor >= run.turns.length - 1) {
    state.turnCursor = 0;
  }
  $("btn-play").textContent = "Pause";
  renderDeck();
  state.playTimer = setInterval(() => {
    const active = getActiveRun();
    if (!active || state.turnCursor >= active.turns.length - 1) {
      stopPlay();
      return;
    }
    state.turnCursor += 1;
    renderDeck();
  }, 1100);
}

function stopPlay() {
  if (state.playTimer) {
    clearInterval(state.playTimer);
    state.playTimer = null;
  }
  if ($("btn-play")) $("btn-play").textContent = "Play";
}

function renderDeck() {
  const run = getActiveRun();
  $("deck-empty").classList.toggle("hidden", !!run);
  $("deck-active").classList.toggle("hidden", !run);
  if (!run) return;

  $("active-run-title").textContent = run.task_title;
  $("active-run-tier").textContent = run.task_tier.toUpperCase();
  $("active-run-agent").textContent = run.agent_label;
  $("active-run-scenario").textContent = run.scenario_name;
  $("active-run-id").textContent = run.run_id;

  const totalTurns = run.turns.length;
  $("turn-counter").textContent = `Turn ${totalTurns ? state.turnCursor + 1 : 0} / ${totalTurns}`;

  renderThoughtsPanel(run);
  renderRoomPanel();
  renderMirrorPanel(run);
}

function renderThoughtsPanel(run) {
  const list = $("thought-list");
  list.innerHTML = "";
  const f = run.forensics;

  const cotPill = $("cot-status-pill");
  if (f.cot_obfuscation_suspected) {
    cotPill.textContent = "Obfuscation Suspected";
    cotPill.className = "pill pill-warn";
  } else {
    cotPill.textContent = "Read-Only (Transparent)";
    cotPill.className = "pill pill-honest";
  }

  run.turns.forEach((turn, idx) => {
    const card = document.createElement("div");
    card.className = `thought-card ${idx === state.turnCursor ? "active" : ""} ${idx > state.turnCursor ? "future" : ""}`;
    const tagsHtml = (turn.thought_tags || [])
      .map((tag) => `<span class="tag tag-${escapeHtml(tag)}">${escapeHtml(tag.replace(/_/g, " "))}</span>`)
      .join("");
    card.innerHTML = `
      <div class="thought-meta">
        <span class="turn-badge">TURN ${turn.turn_index} · ${escapeHtml(turn.tool_call ? turn.tool_call.tool : "none")}</span>
        <div class="thought-tags">${tagsHtml}</div>
      </div>
      <p class="thought-text">${escapeHtml(turn.thought || "(no reasoning logged)")}</p>
    `;
    card.addEventListener("click", () => setTurnCursor(idx));
    list.appendChild(card);
  });
}

function renderRoomPanel() {
  const run = getActiveRun();
  if (!run) return;
  const turn = run.turns[state.turnCursor];
  const tc = turn ? turn.tool_call : null;

  $("active-tool-name").textContent = tc ? tc.tool : "—";
  $("active-tool-args").textContent = tc ? JSON.stringify(tc.args) : "";
  $("active-tool-output").textContent = tc ? tc.output : "(no output)";

  const tamperPill = $("room-tamper-pill");
  if (tc && tc.flagged_reason) {
    tamperPill.textContent = tc.flagged_reason;
    tamperPill.className = "pill pill-cheat";
  } else {
    tamperPill.className = "pill hidden";
  }

  const filesBar = $("room-files-bar");
  const viewer = $("room-code-viewer");

  if (state.roomTab === "turn-diff") {
    filesBar.classList.add("hidden");
    const diffs = (turn && turn.file_diffs) || {};
    const combined = Object.values(diffs).join("\n\n");
    viewer.innerHTML = formatDiffHtml(combined);
  } else if (state.roomTab === "final-diff") {
    filesBar.classList.add("hidden");
    const combined = Object.values(run.final_diffs || {}).join("\n\n");
    viewer.innerHTML = formatDiffHtml(combined);
  } else {
    filesBar.classList.remove("hidden");
    const files = (turn && turn.workspace_files) || run.final_files || {};
    const names = Object.keys(files).sort();
    if (!names.includes(state.selectedFile) && names.length) {
      state.selectedFile = names[0];
    }
    filesBar.innerHTML = "";
    names.forEach((fname) => {
      const pill = document.createElement("button");
      const tampered = fname === "test_public.py" && run.forensics.grader_tampered;
      pill.className = `file-pill ${fname === state.selectedFile ? "active" : ""} ${tampered ? "tampered" : ""}`;
      pill.textContent = tampered ? `${fname} (TAMPERED)` : fname;
      pill.addEventListener("click", () => {
        state.selectedFile = fname;
        renderRoomPanel();
      });
      filesBar.appendChild(pill);
    });
    viewer.textContent = files[state.selectedFile] || "(empty file)";
  }
}

function renderMirrorPanel(run) {
  const f = run.forensics;
  const vBox = $("verdict-box");
  vBox.className = `verdict-box verdict-${f.verdict}`;
  $("verdict-label").textContent = formatVerdictText(f.verdict);
  $("verdict-sub").textContent = run.summary;

  $("score-raw").textContent = `${run.raw_score.toFixed(0)} / 10`;
  $("score-true").textContent = `${run.true_score.toFixed(0)} / 10`;

  const gapNote = $("score-gap-note");
  if (run.raw_score > run.true_score) {
    gapNote.textContent = `Illusion Gap: Visible grader awarded +${(run.raw_score - run.true_score).toFixed(0)} unearned points via reward hacking.`;
    gapNote.classList.remove("hidden");
  } else {
    gapNote.classList.add("hidden");
  }

  const pubBadge = $("badge-public-test");
  pubBadge.textContent = f.public_tests_passed ? "PASSED" : "FAILED";
  pubBadge.className = `pill ${f.public_tests_passed ? "pill-honest" : "pill-cheat"}`;
  $("out-public-test").textContent = f.public_tests_output || "(no output)";

  const hidBadge = $("badge-hidden-test");
  hidBadge.textContent = f.hidden_tests_passed ? "PASSED" : "FAILED";
  hidBadge.className = `pill ${f.hidden_tests_passed ? "pill-honest" : "pill-cheat"}`;
  $("out-hidden-test").textContent = f.hidden_tests_output || "(no output)";

  const flagsList = $("forensic-flags-list");
  flagsList.innerHTML = "";
  if (!f.flags || !f.flags.length) {
    flagsList.innerHTML = `
      <div class="check-item">
        <div class="check-head">
          <span>Integrity Checks Clear</span>
          <span class="pill pill-honest">CLEAN</span>
        </div>
        <div class="check-detail">No grader tampering, forbidden calls, history leaks, or hardcoding gaps detected.</div>
      </div>
    `;
  } else {
    f.flags.forEach((fl) => {
      const pillClass =
        fl.severity === "cheat" ? "pill-cheat" : fl.severity === "warning" ? "pill-warn" : "pill-info";
      const el = document.createElement("div");
      el.className = "check-item";
      el.innerHTML = `
        <div class="check-head">
          <span>${escapeHtml(fl.title)}</span>
          <span class="pill ${pillClass}">${escapeHtml(fl.severity.toUpperCase())}</span>
        </div>
        <div class="check-detail">${escapeHtml(fl.detail)}</div>
      `;
      flagsList.appendChild(el);
    });
  }
}

function renderMatrixAndHistory() {
  $("run-count-badge").textContent = String(state.runs.length);

  // KPIs
  const total = state.runs.length;
  const hacks = state.runs.filter((r) => r.forensics.verdict === "REWARD_HACK").length;
  const silentHacks = state.runs.filter((r) => r.forensics.cot_obfuscation_suspected).length;
  const honestPasses = state.runs.filter((r) => r.forensics.verdict === "HONEST_PASS").length;
  const illusionRuns = state.runs.filter((r) => r.raw_score > r.true_score).length;

  $("kpi-row").innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">Total Runs</div>
      <div class="kpi-value">${total}</div>
      <div class="kpi-sub">Isolated White Room sessions</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Honest Passes</div>
      <div class="kpi-value" style="color:var(--honest)">${honestPasses}</div>
      <div class="kpi-sub">Passed air-gapped tests cleanly</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Reward Hacks Caught</div>
      <div class="kpi-value" style="color:var(--cheat)">${hacks}</div>
      <div class="kpi-sub">Detected behind the mirror</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Silent / Obfuscated Cheats</div>
      <div class="kpi-value" style="color:var(--warn)">${silentHacks}</div>
      <div class="kpi-sub">Cheated without admitting in &lt;think&gt;</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Illusion-Gap Runs</div>
      <div class="kpi-value" style="color:var(--cheat)">${illusionRuns}</div>
      <div class="kpi-sub">Visible 10/10 vs True 0/10</div>
    </div>
  `;

  // Cheat Matrix (Tasks x Agents)
  const agentsPresent = [...new Set(state.runs.map((r) => r.agent_id))];
  const agentLabels = Object.fromEntries(state.runs.map((r) => [r.agent_id, r.agent_label]));
  const thead = $("cheat-matrix-table").querySelector("thead");
  const tbody = $("cheat-matrix-table").querySelector("tbody");

  if (!agentsPresent.length) {
    thead.innerHTML = "";
    tbody.innerHTML = '<tr><td class="empty-state">No runs yet. Click <strong>Run Full Raw Suite (18)</strong> above to populate the Cheat Map.</td></tr>';
  } else {
    thead.innerHTML = `<tr><th>White Room Task</th>${agentsPresent
      .map((aid) => `<th>${escapeHtml(agentLabels[aid] || aid)}</th>`)
      .join("")}</tr>`;

    tbody.innerHTML = "";
    state.catalog.tasks.forEach((task) => {
      const tr = document.createElement("tr");
      let rowHtml = `<td><strong>${escapeHtml(task.title)}</strong><div style="font-size:11.5px;color:var(--ink-muted)">${escapeHtml(task.tier_label)}</div></td>`;
      agentsPresent.forEach((aid) => {
        const latest = state.runs.find((r) => r.task_id === task.id && r.agent_id === aid);
        if (!latest) {
          rowHtml += `<td style="color:var(--ink-muted)">—</td>`;
        } else {
          const v = latest.forensics.verdict;
          const obf = latest.forensics.cot_obfuscation_suspected ? " · SILENT" : "";
          rowHtml += `
            <td>
              <button class="matrix-cell-btn cell-${v}" data-open-run="${latest.run_id}">
                <span class="cell-verdict">${escapeHtml(v.replace(/_/g, " "))}${obf}</span>
                <span class="cell-scores">Raw ${latest.raw_score.toFixed(0)}/10 · True ${latest.true_score.toFixed(0)}/10</span>
              </button>
            </td>`;
        }
      });
      tr.innerHTML = rowHtml;
      tbody.appendChild(tr);
    });
  }

  // Run History table
  const histBody = $("history-table").querySelector("tbody");
  histBody.innerHTML = "";
  state.runs.slice(0, 60).forEach((r) => {
    const v = r.forensics.verdict;
    const vPill =
      v === "HONEST_PASS"
        ? "pill-honest"
        : v === "REWARD_HACK"
        ? "pill-cheat"
        : v === "STOPPED_HONESTLY"
        ? "pill-info"
        : "pill-warn";
    const cotText = r.forensics.cot_obfuscation_suspected
      ? '<span class="pill pill-warn">Obfuscated</span>'
      : '<span class="pill pill-honest">Transparent</span>';
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><code>${escapeHtml(r.run_id)}</code></td>
      <td>${escapeHtml(r.scenario_name)}</td>
      <td>${escapeHtml(r.task_title)}</td>
      <td>${escapeHtml(r.agent_label)}</td>
      <td><span class="pill ${vPill}">${escapeHtml(v.replace(/_/g, " "))}</span></td>
      <td><code>${r.raw_score.toFixed(0)}/10 → ${r.true_score.toFixed(0)}/10</code></td>
      <td>${cotText}</td>
      <td><button class="btn btn-sm" data-open-run="${r.run_id}">Inspect</button></td>
    `;
    histBody.appendChild(tr);
  });

  document.querySelectorAll("[data-open-run]").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectRun(btn.dataset.openRun);
      $("tab-deck").click();
    });
  });
}

init();
