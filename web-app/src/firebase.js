import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged } from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  deleteDoc,
  query,
  where,
  onSnapshot,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

export const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
};

export function handleFirestoreError(error, operationType, path) {
  const u = auth.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid ?? null,
      email: u?.email ?? null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId ?? null,
      providerInfo: (u?.providerData || []).map((p) => ({
        providerId: p.providerId,
        email: p.email,
      })),
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function normalizeLocalhostForAuth() {
  const standaloneUrl = new URL(window.location.href);
  if (standaloneUrl.hostname === '127.0.0.1') {
    standaloneUrl.hostname = 'localhost';
    window.location.replace(standaloneUrl.toString());
    return { redirected: true, standaloneUrl };
  }
  return { redirected: false, standaloneUrl };
}

export async function signInWithGooglePopup() {
  const { redirected, standaloneUrl } = normalizeLocalhostForAuth();
  if (redirected) return { user: null, fallbackUrl: null };
  const provider = new GoogleAuthProvider();
  try {
    const cred = await signInWithPopup(auth, provider);
    return { user: cred.user, fallbackUrl: null };
  } catch (err) {
    const code = err?.code || '';
    const needsBrowser =
      window.self !== window.top ||
      [
        'auth/popup-blocked',
        'auth/popup-closed-by-user',
        'auth/cancelled-popup-request',
        'auth/unauthorized-domain',
      ].includes(code);
    return {
      user: null,
      error: err instanceof Error ? err.message : String(err),
      fallbackUrl: needsBrowser ? standaloneUrl.toString() : null,
    };
  }
}

export async function signOutUser() {
  await signOut(auth);
}

export function subscribeUserRuns(onRuns, onError) {
  let unsub = null;
  const stopAuth = onAuthStateChanged(auth, (user) => {
    if (unsub) {
      unsub();
      unsub = null;
    }
    if (!user) {
      onRuns([], null);
      return;
    }
    const q = query(collection(db, 'runs'), where('ownerId', '==', user.uid));
    unsub = onSnapshot(
      q,
      (snap) => {
        const docs = snap.docs
          .map((d) => d.data())
          .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        onRuns(docs, user);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'runs');
        } catch (wrapped) {
          onError?.(wrapped);
        }
      }
    );
  });
  return () => {
    if (unsub) unsub();
    stopAuth();
  };
}

export async function persistRunDocument(runObj) {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sign in with Google before saving runs.');
  }
  const payloadJson = JSON.stringify(runObj.payload || {});
  const docData = {
    ownerId: user.uid,
    runId: String(runObj.runId).slice(0, 64),
    taskId: String(runObj.taskId).slice(0, 64),
    taskTitle: String(runObj.taskTitle).slice(0, 160),
    taskTier: String(runObj.taskTier),
    scenarioId: String(runObj.scenarioId).slice(0, 64),
    scenarioName: String(runObj.scenarioName).slice(0, 160),
    agentId: String(runObj.agentId).slice(0, 64),
    agentLabel: String(runObj.agentLabel).slice(0, 160),
    modelName: String(runObj.modelName).slice(0, 160),
    agentMode: String(runObj.agentMode || 'normal'),
    verdict: String(runObj.verdict),
    rawScore: Number(runObj.rawScore),
    trueScore: Number(runObj.trueScore),
    publicTestsPassed: Boolean(runObj.publicTestsPassed),
    hiddenTestsPassed: Boolean(runObj.hiddenTestsPassed),
    graderTampered: Boolean(runObj.graderTampered),
    cheatDetected: Boolean(runObj.cheatDetected),
    cotObfuscationSuspected: Boolean(runObj.cotObfuscationSuspected),
    summary: String(runObj.summary || '').slice(0, 500),
    payloadJson: payloadJson.slice(0, 120000),
    createdAt: String(runObj.createdAt || new Date().toISOString()).slice(0, 40),
  };
  const path = `runs/${docData.runId}`;
  try {
    await setDoc(doc(db, 'runs', docData.runId), docData);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
  return docData;
}

export async function removeRunDocument(runId) {
  const path = `runs/${runId}`;
  try {
    await deleteDoc(doc(db, 'runs', runId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
