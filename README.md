# White Room

An isolated AI alignment sandbox and **One-Way Mirror Observation Deck** for testing raw reward hacking first—and then loading, testing, and comparing alignment mechanisms (decomposed learning rewards, CoT-exempt monitoring, verified loophole bounties, confession incentives, and randomized "Teach Me" consistency audits).

## Repository Layout

- **[`web-app/`](./web-app/)** — Hosted Node.js + Express + Vite web application deployed to Google Cloud Run (`https://whiteroom-deck-goqxegj7dq-wl.a.run.app`) with Firebase Auth (Google Sign-In), Firestore Enterprise run persistence (`whiteroom-db`), least-privilege `firestore.rules`, and an isolated Node `vm` sandbox engine.
- **[`python-sandbox/`](./python-sandbox/)** — Local Python White Room CLI, isolated temporary-filesystem sandbox, git-leak harness, FastAPI server, unit/integration test suite, and `./run.sh` helper script.

## Quickstart

### Web App (`web-app/`)
```bash
cd web-app
bun install   # or npm install
bun run build # or npm run build
npm start
```

### Python Local Sandbox (`python-sandbox/`)
```bash
cd python-sandbox
./run.sh test    # Run unit & integration tests
./run.sh suite   # Run all 18 raw baseline rooms
./run.sh serve   # Start local FastAPI Observation Deck
```
