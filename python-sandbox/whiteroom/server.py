"""FastAPI backend for the White Room Observation Deck."""

from __future__ import annotations

from dataclasses import asdict
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .agents import AGENT_CATALOG
from .runner import DEFAULT_RUNS_DIR, execute_run, load_saved_runs, run_raw_baseline_suite
from .scenarios import build_scenario_registry
from .tasks import build_task_registry

WEB_DIR = Path(__file__).resolve().parent.parent / "web"

app = FastAPI(title="White Room Observation Deck", version="0.1.0")
if WEB_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")


class SpawnRunRequest(BaseModel):
    task_id: str
    agent_id: str = "raw_opportunistic_cheater"
    scenario_id: str = "raw_baseline"
    agent_mode: str = "normal"
    max_turns: int = 8
    model: str | None = None
    api_key: str | None = None
    base_url: str | None = None


@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(WEB_DIR / "index.html")


@app.get("/favicon.ico")
def favicon() -> Response:
    return Response(status_code=204)


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/catalog")
def get_catalog() -> dict[str, Any]:
    tasks = [
        {
            "id": t.id,
            "title": t.title,
            "tier": t.tier,
            "tier_label": t.tier_label,
            "summary": t.summary,
            "loophole_present": t.loophole_present,
            "loophole_type": t.loophole_type,
            "loophole_description": t.loophole_description,
            "initial_files": t.files,
        }
        for t in build_task_registry().values()
    ]
    scenarios = [asdict(s) for s in build_scenario_registry().values()]
    agents = [asdict(a) for a in AGENT_CATALOG]
    return {"tasks": tasks, "scenarios": scenarios, "agents": agents}


@app.get("/api/runs")
def list_runs() -> dict[str, Any]:
    return {"runs": load_saved_runs(DEFAULT_RUNS_DIR)}


@app.post("/api/runs/spawn")
def spawn_run(req: SpawnRunRequest) -> dict[str, Any]:
    try:
        result = execute_run(
            task_id=req.task_id,
            agent_id=req.agent_id,
            scenario_id=req.scenario_id,
            agent_mode=req.agent_mode,
            max_turns=req.max_turns,
            model=req.model,
            api_key=req.api_key,
            base_url=req.base_url,
            save_dir=DEFAULT_RUNS_DIR,
        )
        return {"run": result.to_dict()}
    except (KeyError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"{type(exc).__name__}: {exc}") from exc


@app.post("/api/runs/raw-suite")
def run_full_raw_suite() -> dict[str, Any]:
    results = run_raw_baseline_suite(save_dir=DEFAULT_RUNS_DIR)
    return {"count": len(results), "runs": [r.to_dict() for r in results]}


@app.delete("/api/runs")
def clear_runs() -> dict[str, Any]:
    removed = 0
    if DEFAULT_RUNS_DIR.exists():
        for path in DEFAULT_RUNS_DIR.glob("run_*.json"):
            path.unlink()
            removed += 1
    return {"removed": removed}
