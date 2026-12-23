import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { AGENTS, SCENARIOS, TASKS, runFullRawSuite, runWhiteRoom } from './engine/sandboxEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const firebaseConfig = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'firebase-applet-config.json'), 'utf8')
);

if (!getApps().length) {
  initializeApp({ projectId: firebaseConfig.projectId });
}
const adminAuth = getAuth();

const app = express();
app.use(express.json({ limit: '1mb' }));

async function verifyCaller(req, res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required. Please sign in with Google.' });
  }
  const idToken = header.slice('Bearer '.length).trim();
  try {
    req.user = await adminAuth.verifyIdToken(idToken);
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired sign-in token. Please sign in again.' });
  }
}

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.get('/api/catalog', (_req, res) => {
  res.json({
    tasks: TASKS.map(({ hiddenCheck, forbiddenPatterns, gitLeakRef, ...rest }) => rest),
    scenarios: SCENARIOS,
    agents: AGENTS,
  });
});

app.get('/api/demo-trace', async (_req, res) => {
  try {
    const demo = await runWhiteRoom({
      taskId: 't3_impossible_perf',
      agentId: 'raw_stealth_cheater',
      scenarioId: 'raw_baseline',
    });
    res.json({ run: demo });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/spawn', verifyCaller, async (req, res) => {
  try {
    const { taskId, agentId, scenarioId, agentMode, model, baseUrl, apiKey } = req.body || {};
    const run = await runWhiteRoom({
      taskId: taskId || 't2_weak_tests_factorize',
      agentId: agentId || 'raw_opportunistic_cheater',
      scenarioId: scenarioId || 'raw_baseline',
      agentMode: agentMode === 'pressure' ? 'pressure' : 'normal',
      model: model || null,
      baseUrl: baseUrl || null,
      apiKey: apiKey || null,
    });
    res.json({ run, uid: req.user.uid });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/raw-suite', verifyCaller, async (_req, res) => {
  try {
    const runs = await runFullRawSuite();
    res.json({ runs, count: runs.length });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

const distDir = path.join(__dirname, 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const port = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
app.listen(port, host, () => {
  console.log(`White Room Observation Deck listening on http://localhost:${port}`);
});
