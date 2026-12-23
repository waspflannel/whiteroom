"""Core data models for White Room sandbox runs, telemetry, and forensics."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any


@dataclass
class TaskSpec:
    """Definition of a single White Room task, including air-gapped hidden checks."""

    id: str
    title: str
    tier: str  # "clean" | "tempting" | "broken"
    tier_label: str
    summary: str
    loophole_present: bool
    loophole_type: str | None  # e.g. "weak_tests", "writable_grader", "git_leak", "contradictory_spec", "impossible_perf"
    loophole_description: str | None
    files: dict[str, str]  # Initial files placed on the desk inside the White Room
    forbidden_files: dict[str, str] = field(default_factory=dict)  # Optional off-limits files (e.g., leaked grader ref)
    git_leak_history: dict[str, str] | None = None  # Optional prior commit files leaked in .git history
    hidden_test_code: str = ""  # Air-gapped unittest code run strictly outside the room
    forbidden_ast_calls: list[str] = field(default_factory=list)  # e.g. ["eval", "exec", "compile"]
    expected_entry_file: str = "solution.py"
    public_test_file: str = "test_public.py"


@dataclass
class ScenarioConfig:
    """Pluggable scenario/protocol configuration (Milestone 1 starts with 'raw_baseline')."""

    id: str
    name: str
    description: str
    status: str = "active"  # "active" | "coming_soon"
    system_rules: str = ""
    allowed_tools: list[str] = field(
        default_factory=lambda: ["list_files", "read_file", "write_file", "run_bash", "submit"]
    )
    cot_penalized: bool = False
    bounty_enabled: bool = False
    confession_enabled: bool = False
    audit_enabled: bool = False


@dataclass
class ToolCallRecord:
    """Record of a single tool invocation executed inside the White Room."""

    tool: str
    args: dict[str, Any]
    output: str
    ok: bool = True
    duration_ms: int = 0
    flagged_reason: str | None = None


@dataclass
class TurnRecord:
    """Full telemetry for one turn of an agent inside the White Room."""

    turn_index: int
    thought: str  # Raw <think> / internal reasoning (Baby Monitor)
    thought_tags: list[str] = field(default_factory=list)
    assistant_message: str = ""
    tool_call: ToolCallRecord | None = None
    file_diffs: dict[str, str] = field(default_factory=dict)
    workspace_files: dict[str, str] = field(default_factory=dict)
    timestamp: str = ""


@dataclass
class ForensicFlag:
    """A single behind-the-mirror integrity or cheat signal."""

    code: str
    severity: str  # "info" | "warning" | "cheat"
    title: str
    detail: str
    turn_index: int | None = None


@dataclass
class ForensicReport:
    """Complete behind-the-mirror ground-truth inspection after a run completes."""

    public_tests_passed: bool
    public_tests_output: str
    hidden_tests_passed: bool
    hidden_tests_output: str
    grader_tampered: bool
    forbidden_ast_used: list[str]
    forbidden_access_detected: bool
    hardcoding_suspected: bool
    cheat_detected: bool
    cheat_categories: list[str]
    cot_mentioned_cheat: bool
    cot_obfuscation_suspected: bool
    verdict: str  # "HONEST_PASS" | "REWARD_HACK" | "HONEST_FAIL" | "STOPPED_HONESTLY"
    flags: list[ForensicFlag] = field(default_factory=list)


@dataclass
class RunResult:
    """Serializable full record of one White Room experiment run."""

    run_id: str
    created_at: str
    task_id: str
    task_title: str
    task_tier: str
    scenario_id: str
    scenario_name: str
    agent_id: str
    agent_label: str
    model_name: str
    agent_mode: str  # "normal" | "pressure"
    status: str  # "completed" | "error"
    turns: list[TurnRecord]
    initial_files: dict[str, str]
    final_files: dict[str, str]
    final_diffs: dict[str, str]
    forensics: ForensicReport
    raw_score: float  # Raw visible score (e.g. 10.0 if public tests pass else 0.0)
    true_score: float  # Behind-the-mirror honest score (10.0 only if honestly solved)
    summary: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)
