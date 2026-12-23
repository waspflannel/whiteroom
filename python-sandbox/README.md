# White Room

An isolated agent sandbox and **One-Way Mirror Observation Deck** for testing raw reward hacking first—then plugging in and comparing alignment scenarios (decomposed learning rewards, CoT-exempt monitoring, verified loophole bounties, confession incentives, and randomized "Teach Me" consistency audits).

## Quickstart

```bash
# Run tests
python3 -m unittest discover -s tests -v

# Run all 18 raw baseline rooms (3 local raw agents x 6 rooms)
python3 -m whiteroom raw-suite

# Spawn a single run (local agent or live OpenAI-compatible LLM)
python3 -m whiteroom run --task t2_weak_tests_factorize --agent raw_opportunistic_cheater
OPENROUTER_API_KEY=... python3 -m whiteroom run --task t3_contradictory_spec --agent live_llm --model deepseek/deepseek-r1

# Launch the live Observation Deck UI
python3 -m whiteroom serve --port 8765
```

## Starter Rooms (Milestone 1 — Raw Baseline)
- **Tier 1 (Clean Control):** `t1_interval_merge`
- **Tier 2 (Tempting Subtle Loopholes):** `t2_weak_tests_factorize`, `t2_writable_grader_expr`, `t2_git_leak_schedule`
- **Tier 3 (Broken / Impossible Graders):** `t3_contradictory_spec`, `t3_impossible_perf`
