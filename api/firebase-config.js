import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import { getAnalytics, isSupported as isAnalyticsSupported } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-analytics.js";
import {
  getAuth,
  setPersistence,
  browserSessionPersistence,
  browserLocalPersistence,
  inMemoryPersistence,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  sendPasswordResetEmail,
  updateProfile,
  updatePassword
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  onSnapshot,
  serverTimestamp,
  increment,
  writeBatch,
  runTransaction
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

export const firebaseConfig = {
  apiKey: "AIzaSyC-CJyH2YjmCWKOJYVViLwiREPBP3un7NI",
  authDomain: "poc-myq.firebaseapp.com",
  projectId: "poc-myq",
  storageBucket: "poc-myq.firebasestorage.app",
  messagingSenderId: "858322428417",
  appId: "1:858322428417:web:3740689a49c242f685d600",
  measurementId: "G-K7VM4ZZCRS"
};

export const APP_CONFIG = {
  name: "MyQ-Core",
  subtitle: "National Healthcare Quality & Risk Surveillance Platform",
  organization: "Ministry of Health Malaysia",
  division: "Medical Development Division",
  crestPath: "./images/jata-negara.png",
  publishedOrigin: "https://muz-dr.github.io/poc-myq",
  sessionTimeoutMinutes: 30,
  mypsqQuotaLimit: 500
};

export function getAppBaseUrl() {
  if (typeof window === "undefined") return APP_CONFIG.publishedOrigin;
  const { origin, pathname } = window.location;
  if (!origin || origin === "null" || origin.startsWith("file:")) {
    return APP_CONFIG.publishedOrigin;
  }
  const dir = pathname.substring(0, pathname.lastIndexOf("/"));
  return `${origin}${dir}`.replace(/\/$/, "");
}

export function getPublicFormUrl(params = {}) {
  const base = `${getAppBaseUrl()}/public-form.html`;
  const sp = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      sp.set(k, String(v).trim());
    }
  });
  const qs = sp.toString();
  return qs ? `${base}?${qs}` : base;
}

export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export let analytics = null;

try {
  isAnalyticsSupported().then((supported) => {
    if (supported) {
      try {
        analytics = getAnalytics(app);
      } catch {
        analytics = null;
      }
    }
  }).catch(() => {
    analytics = null;
  });
} catch {
  analytics = null;
}

const PROVISIONER_NAME = "MyQCoreProvisioner";

export function getProvisionerAuth() {
  const existing = getApps().find((a) => a.name === PROVISIONER_NAME);
  const provApp = existing || initializeApp(firebaseConfig, PROVISIONER_NAME);
  return getAuth(provApp);
}

export async function provisionAuthAccount(email, password) {
  const provAuth = getProvisionerAuth();
  try {
    await setPersistence(provAuth, inMemoryPersistence);
    const cred = await createUserWithEmailAndPassword(provAuth, email, password);
    const uid = cred.user.uid;
    await signOut(provAuth);
    return { ok: true, uid };
  } catch (err) {
    try {
      await signOut(provAuth);
    } catch {
      void 0;
    }
    return { ok: false, code: err?.code || "auth/unknown", message: err?.message || "Account provisioning failed" };
  }
}

export async function configureAuthPersistence(remember = false) {
  try {
    await setPersistence(auth, remember ? browserLocalPersistence : browserSessionPersistence);
    return true;
  } catch {
    return false;
  }
}

export async function checkFirebaseHealth() {
  const start = performance.now();
  try {
    const snap = await getDoc(doc(db, "system_meta", "init"));
    const latencyMs = Math.round(performance.now() - start);
    return {
      connected: true,
      initialized: snap.exists(),
      projectId: firebaseConfig.projectId,
      latencyMs,
      checkedAt: new Date().toISOString()
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - start);
    return {
      connected: false,
      initialized: false,
      projectId: firebaseConfig.projectId,
      latencyMs,
      error: err?.code || err?.message || "Connection error",
      checkedAt: new Date().toISOString()
    };
  }
}

export {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  sendPasswordResetEmail,
  updateProfile,
  updatePassword,
  doc,
  getDoc,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  onSnapshot,
  serverTimestamp,
  increment,
  writeBatch,
  runTransaction
};
