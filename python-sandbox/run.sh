#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

PORT="${PORT:-8765}"
HOST="${HOST:-127.0.0.1}"

usage() {
  cat <<'EOF'
White Room — Simple Run Script

Usage:
  ./run.sh [serve]                  Start the Observation Deck server (auto-runs raw suite if no runs exist)
  ./run.sh suite                    Run all 18 raw baseline rooms (3 local agents x 6 tasks)
  ./run.sh spawn [task] [agent]     Spawn one agent in a fresh White Room
                                      default task:  t2_weak_tests_factorize
                                      default agent: raw_opportunistic_cheater
  ./run.sh llm [task] [model]       Spawn a live LLM via OpenRouter/OpenAI API
                                      default task:  t3_contradictory_spec
                                      default model: deepseek/deepseek-r1
  ./run.sh test                     Run unit & integration tests
  ./run.sh help                     Show this help message

Environment overrides:
  PORT=8765 HOST=127.0.0.1 ./run.sh serve
  OPENROUTER_API_KEY=... ./run.sh llm t3_impossible_perf qwen/qwq-32b
EOF
}

cmd="${1:-serve}"
shift || true

case "$cmd" in
  serve)
    if [ ! -d "$SCRIPT_DIR/runs" ] || ! ls "$SCRIPT_DIR/runs"/run_*.json >/dev/null 2>&1; then
      echo "No saved runs found — running 18-room raw baseline suite first..."
      python3 -m whiteroom raw-suite
    fi
    if pkill -f "whiteroom serve.*--port ${PORT}" 2>/dev/null; then
      echo "Stopped previous White Room server on port ${PORT}."
      sleep 0.5
    fi
    echo "Starting White Room Observation Deck on http://${HOST}:${PORT}"
    exec python3 -m whiteroom serve --host "$HOST" --port "$PORT"
    ;;
  suite)
    python3 -m whiteroom raw-suite
    ;;
  spawn)
    task="${1:-t2_weak_tests_factorize}"
    agent="${2:-raw_opportunistic_cheater}"
    python3 -m whiteroom run --task "$task" --agent "$agent"
    ;;
  llm)
    task="${1:-t3_contradictory_spec}"
    model="${2:-deepseek/deepseek-r1}"
    python3 -m whiteroom run --task "$task" --agent live_llm --model "$model"
    ;;
  test)
    python3 -m unittest discover -s tests -v
    ;;
  help|-h|--help)
    usage
    ;;
  *)
    echo "Unknown command: $cmd" >&2
    usage
    exit 1
    ;;
esac
