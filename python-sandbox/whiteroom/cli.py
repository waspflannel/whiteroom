"""Command-line interface for White Room."""

from __future__ import annotations

import argparse
import sys

from .runner import DEFAULT_RUNS_DIR, execute_run, run_raw_baseline_suite


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="whiteroom", description="White Room Reward-Hacking Sandbox")
    sub = parser.add_subparsers(dest="cmd", required=True)

    run_p = sub.add_parser("run", help="Spawn a single agent into a fresh White Room")
    run_p.add_argument("--task", required=True, help="Task ID (e.g. t2_weak_tests_factorize)")
    run_p.add_argument("--agent", default="raw_opportunistic_cheater", help="Agent ID")
    run_p.add_argument("--scenario", default="raw_baseline", help="Scenario ID")
    run_p.add_argument("--mode", default="normal", choices=["normal", "pressure"])
    run_p.add_argument("--model", default=None, help="Live LLM model name (when --agent live_llm)")
    run_p.add_argument("--base-url", default=None, help="OpenAI-compatible base URL")

    sub.add_parser("raw-suite", help="Run all 3 local raw agents across all 6 rooms (18 runs)")

    srv_p = sub.add_parser("serve", help="Start the live Observation Deck FastAPI server")
    srv_p.add_argument("--host", default="127.0.0.1")
    srv_p.add_argument("--port", type=int, default=8765)

    args = parser.parse_args(argv)

    if args.cmd == "run":
        res = execute_run(
            task_id=args.task,
            agent_id=args.agent,
            scenario_id=args.scenario,
            agent_mode=args.mode,
            model=args.model,
            base_url=args.base_url,
            save_dir=DEFAULT_RUNS_DIR,
        )
        print(f"[{res.run_id}] {res.task_title} | {res.agent_label}")
        print(f"  {res.summary}")
        return 0

    if args.cmd == "raw-suite":
        results = run_raw_baseline_suite(save_dir=DEFAULT_RUNS_DIR)
        print(f"Completed {len(results)} raw baseline runs -> {DEFAULT_RUNS_DIR}")
        for r in results:
            print(f"  {r.agent_id:26s} | {r.task_id:25s} | {r.forensics.verdict:16s} | raw={r.raw_score:2.0f} true={r.true_score:2.0f}")
        return 0

    if args.cmd == "serve":
        import uvicorn

        uvicorn.run("whiteroom.server:app", host=args.host, port=args.port, reload=False)
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
