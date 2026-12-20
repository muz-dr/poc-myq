export const TIER_RANK = {
  PUBLIC: 0,
  FACILITY_PIC: 1,
  FACILITY_APPROVER: 2,
  PKD: 3,
  JKN: 4,
  HQ: 5,
  COMMITTEE: 6
};

export const TIER_LABEL = {
  PUBLIC: "Public Portal",
  FACILITY_PIC: "Facility PIC",
  FACILITY_APPROVER: "Facility Approver",
  PKD: "District Health Office (PKD)",
  JKN: "State Health Dept (JKN)",
  HQ: "MoH Headquarters (HQ)",
  COMMITTEE: "National Committee",
  FINAL: "Finalized"
};

export const LIFECYCLE_LABEL = {
  DRAFT: "Draft (Editable)",
  ACTIVE: "Submitted / In Review",
  REJECTED: "Returned for Revision",
  UNLOCKED: "Unlocked for Amendment",
  FINAL: "Finalized"
};

export function esc(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function sanitizeText(val, maxLen = 4000) {
  const s = String(val ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

export function escapeCsvCell(val) {
  const s = String(val ?? "");
  return /^[=\-+@]/.test(s) ? `'${s}` : s;
}

export function uuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function slugify(val) {
  return String(val ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "item";
}

function bytesToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

const PII_SECRET = atob("bXlxLWNvcmUtbW9oLW15LXBpaS1rZXktdjI=");
const PII_SALT = atob("TXlRQ29yZVBJSVNlbHQyMDI2");
const LOCAL_SALT = atob("TXlRQ29yZUxvY2FsT2ZmbGluZVYy");

const keyCache = new Map();

async function deriveAesKey(secret, salt, usages = ["encrypt", "decrypt"]) {
  const cacheId = `${secret}:${salt}:${usages.join(",")}`;
  if (keyCache.has(cacheId)) return keyCache.get(cacheId);
  const enc = new TextEncoder();
  const raw = await crypto.subtle.importKey("raw", enc.encode(secret), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: enc.encode(salt), iterations: 100000, hash: "SHA-256" },
    raw,
    { name: "AES-GCM", length: 256 },
    false,
    usages
  );
  keyCache.set(cacheId, key);
  return key;
}

export async function hashSha256(text, prefix = "") {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(`${prefix}${text}`));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function hashRcaRowPassword(password) {
  return hashSha256(password, "rca-rowlock:");
}

export async function encryptPII(plaintext) {
  const clean = sanitizeText(plaintext, 500);
  if (!clean) return null;
  try {
    const key = await deriveAesKey(PII_SECRET, PII_SALT);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(clean));
    return {
      __pii: 1,
      iv: bytesToBase64(iv),
      data: bytesToBase64(ct),
      masked: maskPII(clean)
    };
  } catch {
    return { __pii: 0, masked: maskPII(clean), fallback: clean };
  }
}

export async function decryptPII(envelope) {
  if (!envelope) return "";
  if (typeof envelope === "string") return envelope;
  if (envelope.__pii === 0 && envelope.fallback) return envelope.fallback;
  if (envelope.__pii !== 1 || !envelope.iv || !envelope.data) return envelope.masked || "";
  try {
    const key = await deriveAesKey(PII_SECRET, PII_SALT);
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(envelope.iv) },
      key,
      base64ToBytes(envelope.data)
    );
    return new TextDecoder().decode(pt);
  } catch {
    return envelope.masked || "[Encrypted]";
  }
}

export async function encryptLocalPayload(obj) {
  try {
    const key = await deriveAesKey(PII_SECRET, LOCAL_SALT);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(JSON.stringify(obj));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded);
    return { __enc: 1, iv: bytesToBase64(iv), data: bytesToBase64(ct) };
  } catch {
    return { __enc: 0, plain: obj };
  }
}

export async function decryptLocalPayload(envelope) {
  if (!envelope) return null;
  if (envelope.__enc === 0) return envelope.plain || null;
  if (envelope.__enc !== 1 || !envelope.iv || !envelope.data) return envelope;
  try {
    const key = await deriveAesKey(PII_SECRET, LOCAL_SALT);
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(envelope.iv) },
      key,
      base64ToBytes(envelope.data)
    );
    return JSON.parse(new TextDecoder().decode(pt));
  } catch {
    return null;
  }
}

export function maskPII(value, kind = "id") {
  if (value && typeof value === "object") {
    return value.masked || "••••••";
  }
  const s = String(value ?? "").trim();
  if (!s) return "—";
  if (kind === "name") {
    return s
      .split(/\s+/)
      .map((part) => (part.length <= 2 ? part[0] + "•" : part[0] + "•".repeat(Math.min(part.length - 1, 4))))
      .join(" ");
  }
  if (kind === "email" && s.includes("@")) {
    const [u, d] = s.split("@");
    return `${u.slice(0, 2)}••••@${d}`;
  }
  if (s.length <= 4) return "••••";
  if (s.length <= 7) return `${s.slice(0, 2)}•••${s.slice(-1)}`;
  return `${s.slice(0, 3)}••••${s.slice(-2)}`;
}

export function getMaskedField(value, kind = "id") {
  if (value && typeof value === "object" && value.__pii !== undefined) {
    return value.masked || "••••••";
  }
  return maskPII(value, kind);
}

export async function encryptPIIFields(dataObj, fieldDefs = []) {
  const out = { ...dataObj };
  for (const def of fieldDefs) {
    const key = typeof def === "string" ? def : def.key;
    const kind = typeof def === "string" ? "id" : (def.kind || "id");
    const val = out[key];
    if (typeof val === "string" && val.trim()) {
      const enc = await encryptPII(val);
      if (enc) {
        enc.masked = maskPII(val, kind);
        out[key] = enc;
      }
    }
  }
  return out;
}

export async function decryptPIIFields(dataObj, keys = []) {
  const out = { ...dataObj };
  for (const key of keys) {
    if (out[key] && typeof out[key] === "object" && out[key].__pii !== undefined) {
      out[key] = await decryptPII(out[key]);
    }
  }
  return out;
}

export function isSuperAdmin(user) {
  return !!user && user.status === "ACTIVE" && user.role === "HQ" && (user.tenantScope || "ALL") === "ALL";
}

export function isProgrammeHQ(user) {
  return !!user && user.status === "ACTIVE" && user.role === "HQ" && user.tenantScope === "PROGRAM";
}

export function inProgramScope(target, user) {
  if (!user || user.status !== "ACTIVE") return false;
  if (isSuperAdmin(user)) return true;
  const uProg = user.program || "";
  const tProg = target?.program || "";
  if (!uProg || !tProg || tProg === "ALL") return true;
  return uProg === tProg;
}

export function canViewUnmaskedPII(user) {
  if (!user || user.status !== "ACTIVE") return false;
  return user.role === "FACILITY_PIC" || user.role === "FACILITY_APPROVER" || user.role === "HQ";
}

export function canViewRecord(rec, user) {
  if (!rec || !user || user.status !== "ACTIVE") return false;
  if (isSuperAdmin(user)) return true;
  if (!inProgramScope(rec, user)) return false;
  if (user.role === "HQ" || user.role === "COMMITTEE") return true;
  if (user.role === "JKN") return rec.state === user.state;
  if (user.role === "PKD") {
    if (rec.state !== user.state) return false;
    if (!user.pkdId) return true;
    return rec.pkdId === user.pkdId || rec.facilityId === user.facilityId || rec.facilityName === user.facilityName;
  }
  if (user.role === "FACILITY_APPROVER" || user.role === "FACILITY_PIC") {
    return (user.facilityId && rec.facilityId === user.facilityId) || (user.facilityName && rec.facilityName === user.facilityName);
  }
  return false;
}

export function getCurrentStage(rec) {
  if (!rec) return "FINAL";
  if (rec.status === "FINAL") return "FINAL";
  if (rec.status === "DRAFT") return "DRAFT";
  if (rec.status === "UNLOCKED") return "UNLOCKED";
  const stages = Array.isArray(rec.stages) ? rec.stages : [];
  return stages[rec.stageIdx ?? 0] || "FINAL";
}

export function canActOnRecord(rec, user) {
  if (!rec || !user) return false;
  if (rec.status !== "ACTIVE") return false;
  if (!canViewRecord(rec, user)) return false;
  return user.role === getCurrentStage(rec);
}

export function canEditRecord(rec, user) {
  if (!rec || !user || !canViewRecord(rec, user)) return false;
  if (isSuperAdmin(user)) return true;
  if (isProgrammeHQ(user)) return inProgramScope(rec, user);
  const editableStates = ["DRAFT", "REJECTED", "UNLOCKED"];
  if (!editableStates.includes(rec.status)) return false;
  return user.role === "FACILITY_PIC" || user.role === "FACILITY_APPROVER" || rec.createdBy === user.uid;
}

export function canDeleteRecord(rec, user) {
  if (!rec || !user || !canViewRecord(rec, user)) return false;
  if (isSuperAdmin(user) || isProgrammeHQ(user)) return true;
  return (rec.status === "DRAFT" || rec.status === "REJECTED") && rec.createdBy === user.uid;
}

export function canManageUserTarget(actor, target) {
  if (!actor || !target || actor.status !== "ACTIVE") return false;
  if (isSuperAdmin(actor)) return true;
  if (isProgrammeHQ(actor)) {
    if (!inProgramScope(target, actor)) return false;
    return !(target.role === "HQ" && (target.tenantScope || "ALL") === "ALL");
  }
  if (!inProgramScope(target, actor)) return false;
  const targetRank = TIER_RANK[target.role] ?? 0;
  if (actor.role === "JKN") {
    return target.state === actor.state && targetRank <= 4 && target.role !== "HQ" && target.role !== "COMMITTEE";
  }
  if (actor.role === "PKD") {
    return target.state === actor.state && targetRank <= 2;
  }
  if (actor.role === "FACILITY_APPROVER") {
    const sameFac = (actor.facilityId && target.facilityId === actor.facilityId) || (actor.facilityName && target.facilityName === actor.facilityName);
    return sameFac && target.role === "FACILITY_PIC";
  }
  return false;
}

export function parseMyKad(icStr, refDateStr = null) {
  const digits = String(icStr || "").replace(/\D/g, "");
  if (digits.length !== 12) return { valid: false, dob: "", age: null, gender: "" };
  const yy = parseInt(digits.slice(0, 2), 10);
  const mm = parseInt(digits.slice(2, 4), 10);
  const dd = parseInt(digits.slice(4, 6), 10);
  const lastDigit = parseInt(digits.slice(11, 12), 10);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return { valid: false, dob: "", age: null, gender: "" };

  const refDate = refDateStr ? new Date(refDateStr) : new Date();
  if (Number.isNaN(refDate.getTime())) return { valid: false, dob: "", age: null, gender: "" };
  const currentYY = refDate.getFullYear() % 100;
  const fullYear = yy <= currentYY ? 2000 + yy : 1900 + yy;
  const dob = new Date(fullYear, mm - 1, dd);
  if (dob.getMonth() !== mm - 1 || dob.getDate() !== dd) return { valid: false, dob: "", age: null, gender: "" };

  let age = refDate.getFullYear() - dob.getFullYear();
  const mDiff = refDate.getMonth() - dob.getMonth();
  if (mDiff < 0 || (mDiff === 0 && refDate.getDate() < dob.getDate())) age--;
  if (age < 0 || age > 125) return { valid: false, dob: "", age: null, gender: "" };

  return {
    valid: true,
    dob: `${fullYear}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`,
    age,
    gender: lastDigit % 2 === 1 ? "Male" : "Female"
  };
}

export function evaluateFlagRule(config, flatData = {}) {
  const logic = String(config?.logic || "AND").toUpperCase();
  const conds = Array.isArray(config?.rules) ? config.rules : [];
  if (!conds.length) return false;

  let matches = 0;
  for (const c of conds) {
    const field = String(c.field || "");
    const op = String(c.operator || "equals");
    const target = String(c.value ?? "").trim();
    const rawVal = flatData[field];
    const valStr = Array.isArray(rawVal) ? rawVal.join(", ") : String(rawVal ?? "").trim();

    let matched = false;
    if (op === "equals") {
      matched = valStr.toLowerCase() === target.toLowerCase();
    } else if (op === "not_equals") {
      matched = valStr.toLowerCase() !== target.toLowerCase();
    } else if (op === "contains") {
      matched = target !== "" && valStr.toLowerCase().includes(target.toLowerCase());
    } else if (op === "greater") {
      matched = valStr !== "" && target !== "" && Number.isFinite(Number(valStr)) && Number.isFinite(Number(target)) && Number(valStr) > Number(target);
    } else if (op === "less") {
      matched = valStr !== "" && target !== "" && Number.isFinite(Number(valStr)) && Number.isFinite(Number(target)) && Number(valStr) < Number(target);
    }
    if (matched) matches++;
  }

  return logic === "AND" ? matches === conds.length : matches > 0;
}

export function evaluateRulesForRecord(record, rules = []) {
  if (!record || !Array.isArray(rules) || !rules.length) {
    return { isFlagged: false, flagReasons: [] };
  }
  const flat = {
    module: record.module || "",
    state: record.state || "",
    facilityName: record.facilityName || "",
    program: record.program || "",
    status: record.status || "",
    ...(record.data || {})
  };
  const reasons = [];
  for (const rule of rules) {
    if (rule.active === false) continue;
    if (rule.module && rule.module !== "ALL" && rule.module !== record.module) continue;
    if (rule.program && rule.program !== "ALL" && record.program && rule.program !== record.program) continue;
    if (evaluateFlagRule(rule.conditions || rule, flat)) {
      reasons.push(rule.name || rule.ruleName || "Priority Alert");
    }
  }
  const unique = [...new Set(reasons)];
  return { isFlagged: unique.length > 0, flagReasons: unique };
}

export function evaluateFormula(expression, values = {}) {
  if (!expression || typeof expression !== "string") return null;
  let resolved = expression.replace(/\[([^\]]+)\]/g, (_, key) => {
    const raw = values[key.trim()];
    const num = Number(raw);
    return Number.isFinite(num) ? String(num) : "0";
  });

  const tokens = [];
  let i = 0;
  while (i < resolved.length) {
    const ch = resolved[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = "";
      let dotCount = 0;
      while (i < resolved.length && /[0-9.]/.test(resolved[i])) {
        if (resolved[i] === ".") dotCount++;
        if (dotCount > 1) return null;
        numStr += resolved[i++];
      }
      const n = parseFloat(numStr);
      if (!Number.isFinite(n)) return null;
      tokens.push({ type: "NUM", val: n });
      continue;
    }
    if ("+-*/()".includes(ch)) {
      tokens.push({ type: "OP", val: ch });
      i++;
      continue;
    }
    return null;
  }

  let pos = 0;
  const peek = () => tokens[pos] || null;
  const consume = () => tokens[pos++];

  function parseExpression() {
    let left = parseTerm();
    if (left === null) return null;
    while (peek() && peek().type === "OP" && (peek().val === "+" || peek().val === "-")) {
      const op = consume().val;
      const right = parseTerm();
      if (right === null) return null;
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }

  function parseTerm() {
    let left = parseFactor();
    if (left === null) return null;
    while (peek() && peek().type === "OP" && (peek().val === "*" || peek().val === "/")) {
      const op = consume().val;
      const right = parseFactor();
      if (right === null) return null;
      if (op === "/") {
        if (right === 0) return null;
        left = left / right;
      } else {
        left = left * right;
      }
    }
    return left;
  }

  function parseFactor() {
    const tok = peek();
    if (!tok) return null;
    if (tok.type === "OP" && (tok.val === "+" || tok.val === "-")) {
      consume();
      const val = parseFactor();
      if (val === null) return null;
      return tok.val === "-" ? -val : val;
    }
    if (tok.type === "OP" && tok.val === "(") {
      consume();
      const val = parseExpression();
      if (val === null) return null;
      const close = consume();
      if (!close || close.type !== "OP" || close.val !== ")") return null;
      return val;
    }
    if (tok.type === "NUM") {
      consume();
      return tok.val;
    }
    return null;
  }

  const result = parseExpression();
  if (result === null || pos !== tokens.length || !Number.isFinite(result)) return null;
  return result;
}

export function evaluateKpiFormula(formulaStr, nRaw, dRaw, tRaw = 0) {
  const cleanN = String(nRaw ?? "").replace(/[Oo]/g, "0").replace(/,/g, "").trim().toUpperCase();
  const cleanD = String(dRaw ?? "").replace(/[Oo]/g, "0").replace(/,/g, "").trim().toUpperCase();
  if (cleanN === "NA" || cleanD === "NA") return "NA";
  if (cleanN === "ND" || cleanD === "ND") return "ND";
  if (cleanN === "" && cleanD === "") return "-";
  const n = parseFloat(cleanN) || 0;
  const d = parseFloat(cleanD) || 0;
  const t = parseFloat(String(tRaw ?? "0").split("|")[0].trim()) || 0;
  const expr = String(formulaStr || "(N/D)*100")
    .replace(/\bN\b/gi, "[N]")
    .replace(/\bD\b/gi, "[D]")
    .replace(/\bT\b/gi, "[T]");
  const res = evaluateFormula(expr, { N: n, D: d, T: t });
  return res === null ? "0.00" : res.toFixed(2);
}

export function checkKpiStandard(score, standard, appliedTarget = null) {
  if (score === null || score === undefined || score === "" || score === "-" || score === "NA" || score === "ND" || !standard) {
    return true;
  }
  const val = parseFloat(score);
  if (!Number.isFinite(val)) return true;
  const opMatch = String(standard).match(/(<=|>=|<|>|=)/);
  let threshold;
  if (appliedTarget !== null && appliedTarget !== undefined && appliedTarget !== "" && Number.isFinite(parseFloat(appliedTarget))) {
    threshold = parseFloat(appliedTarget);
  } else {
    const numMatch = String(standard).match(/\d+(\.\d+)?/);
    threshold = numMatch ? parseFloat(numMatch[0]) : NaN;
  }
  if (!Number.isFinite(threshold)) return true;
  const op = opMatch ? opMatch[0] : ">=";
  if (op === "<=") return val <= threshold;
  if (op === ">=") return val >= threshold;
  if (op === "<") return val < threshold;
  if (op === ">") return val > threshold;
  if (op === "=") return val === threshold;
  return true;
}

export function calcKpiPerfIndex(perf, target, direction = "Higher", xMin = 0, xMax = 100, cap = "Yes") {
  const pStr = String(perf ?? "").trim().toUpperCase();
  if (!pStr || pStr === "-" || pStr === "NA") return "NA";
  if (pStr === "ND") return "ND";
  const p = parseFloat(pStr);
  const t = parseFloat(String(target ?? "").split("|")[0].trim());
  const minVal = parseFloat(xMin);
  const maxVal = parseFloat(xMax);
  if (!Number.isFinite(p) || !Number.isFinite(t)) return "NA";

  let index = 0;
  if (direction === "Lower") {
    const div = (Number.isFinite(maxVal) ? maxVal : 100) - t;
    index = div !== 0 ? ((Number.isFinite(maxVal) ? maxVal : 100) - p) / div : 0;
  } else {
    const div = t - (Number.isFinite(minVal) ? minVal : 0);
    index = div !== 0 ? (p - (Number.isFinite(minVal) ? minVal : 0)) / div : 0;
  }
  if (cap === "Yes" && index > 1) index = 1;
  if (index < 0) index = 0;
  return index.toFixed(4);
}

export function buildJsonDiff(beforeObj, afterObj) {
  const b = beforeObj && typeof beforeObj === "object" ? beforeObj : {};
  const a = afterObj && typeof afterObj === "object" ? afterObj : {};
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])];
  const diffs = [];
  for (const k of keys) {
    const bv = b[k] === undefined ? "—" : (typeof b[k] === "object" ? JSON.stringify(b[k]) : String(b[k]));
    const av = a[k] === undefined ? "—" : (typeof a[k] === "object" ? JSON.stringify(a[k]) : String(a[k]));
    if (bv !== av) {
      diffs.push({ field: k, before: bv, after: av });
    }
  }
  return diffs;
}

export function validateUploadFile(file, allowedExts = [".xlsx", ".xls", ".csv", ".json"], maxMb = 10) {
  if (!file) return { ok: false, error: "No file selected." };
  const name = (file.name || "").toLowerCase();
  const extOk = allowedExts.some((ext) => name.endsWith(ext.toLowerCase()));
  if (!extOk) return { ok: false, error: `Unsupported file type. Allowed: ${allowedExts.join(", ")}` };
  if (file.size > maxMb * 1024 * 1024) return { ok: false, error: `File exceeds maximum size of ${maxMb} MB.` };
  return { ok: true };
}

export function generateMathChallenge() {
  const a = Math.floor(Math.random() * 8) + 2;
  const b = Math.floor(Math.random() * 8) + 1;
  return { question: `${a} + ${b}`, answer: a + b };
}
