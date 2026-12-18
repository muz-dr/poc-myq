import {
  auth,
  db,
  doc,
  getDoc,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  limit,
  getDocs,
  onSnapshot,
  runTransaction
} from "./firebase-config.js";
import {
  uuid,
  slugify,
  sanitizeText,
  canViewRecord,
  canActOnRecord,
  getCurrentStage,
  TIER_LABEL
} from "./security.js";
import {
  DEFAULT_WORKFLOWS,
  mergeFacilities,
  isPrimaryCareType
} from "../js/master-data.js";

let facilitiesCache = null;
let facilitiesCacheAt = 0;
let workflowsCache = null;
let workflowsCacheAt = 0;
const CACHE_TTL_MS = 60000;

function nowIso() {
  return new Date().toISOString();
}

function sortDescBy(list, field = "createdAt") {
  return [...list].sort((a, b) => String(b?.[field] || "").localeCompare(String(a?.[field] || "")));
}

export function buildScopeConstraints(actor) {
  if (!actor || actor.status !== "ACTIVE") return null;
  if (actor.role === "HQ" || actor.role === "COMMITTEE") return [];
  if (actor.role === "JKN") {
    return actor.state ? [where("state", "==", actor.state)] : null;
  }
  if (actor.role === "PKD") {
    if (!actor.state) return null;
    if (actor.pkdId) {
      return [where("state", "==", actor.state), where("pkdId", "==", actor.pkdId)];
    }
    return [where("state", "==", actor.state)];
  }
  if (actor.role === "FACILITY_APPROVER" || actor.role === "FACILITY_PIC") {
    if (actor.facilityId) return [where("facilityId", "==", actor.facilityId)];
    if (actor.facilityName) return [where("facilityName", "==", actor.facilityName)];
    return null;
  }
  return null;
}

export async function getSystemInitStatus() {
  try {
    const snap = await getDoc(doc(db, "system_meta", "init"));
    return { initialized: snap.exists(), data: snap.exists() ? snap.data() : null };
  } catch {
    return { initialized: false, data: null };
  }
}

export async function bootstrapFirstAdmin(uid, profile) {
  const ts = nowIso();
  const userDoc = {
    uid,
    name: sanitizeText(profile.name, 140),
    email: sanitizeText(profile.email, 160).toLowerCase(),
    designation: sanitizeText(profile.designation || "System Administrator", 120),
    phone: sanitizeText(profile.phone || "", 40),
    role: "HQ",
    status: "ACTIVE",
    state: "WP Kuala Lumpur & Putrajaya",
    pkdId: "",
    facilityId: "fac-ipkkm",
    facilityName: "Ministry of Health Headquarters (IPKKM Putrajaya)",
    program: profile.program || "Medical Programme",
    initiatives: Array.isArray(profile.initiatives) && profile.initiatives.length
      ? profile.initiatives
      : ["IR 3.0 & RCA²", "MDRO 2.0 Surveillance", "MyPSQ Patient Satisfaction", "Custom Surveillances"],
    createdAt: ts,
    updatedAt: ts
  };
  await setDoc(doc(db, "users", uid), userDoc);
  await setDoc(doc(db, "system_meta", "init"), {
    initialized: true,
    adminUid: uid,
    adminEmail: userDoc.email,
    createdAt: ts
  });
  await initializeDefaultWorkflows(userDoc);
  await writeAuditLog({
    action: "SYSTEM_BOOTSTRAP",
    module: "SYSTEM",
    details: `Initial HQ Administrator account created (${userDoc.email})`
  }, userDoc);
  return userDoc;
}

export async function getUserProfile(uid) {
  if (!uid) return null;
  const snap = await getDoc(doc(db, "users", uid));
  return snap.exists() ? { uid: snap.id, ...snap.data() } : null;
}

export async function saveUserProfile(uid, data, actor = null) {
  const existing = await getUserProfile(uid);
  const ts = nowIso();
  const payload = {
    ...(existing || {}),
    ...data,
    uid,
    updatedAt: ts,
    createdAt: existing?.createdAt || data.createdAt || ts
  };
  await setDoc(doc(db, "users", uid), payload, { merge: true });
  if (actor) {
    await writeAuditLog({
      action: existing ? "USER_UPDATE" : "USER_CREATE",
      module: "ADMIN",
      recordId: uid,
      state: payload.state || "",
      facilityId: payload.facilityId || "",
      facilityName: payload.facilityName || "",
      pkdId: payload.pkdId || "",
      details: `${payload.name || payload.email} (${payload.role} · ${payload.status})`
    }, actor);
  }
  return payload;
}

export async function deleteUserProfile(uid, actor) {
  const target = await getUserProfile(uid);
  await deleteDoc(doc(db, "users", uid));
  if (actor) {
    await writeAuditLog({
      action: "USER_DELETE",
      module: "ADMIN",
      recordId: uid,
      state: target?.state || "",
      facilityId: target?.facilityId || "",
      facilityName: target?.facilityName || "",
      details: `Removed user profile ${target?.email || uid}`
    }, actor);
  }
}

export async function listUsers(actor) {
  const constraints = buildScopeConstraints(actor);
  if (constraints === null) return [];
  const q = query(collection(db, "users"), ...constraints, limit(500));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
  return sortDescBy(rows, "createdAt");
}

export async function submitPendingRegistration(regData) {
  const id = uuid();
  const ts = nowIso();
  const payload = {
    ...regData,
    id,
    status: "PENDING",
    submittedAt: ts
  };
  await setDoc(doc(db, "pending_registrations", id), payload);
  return payload;
}

export async function listPendingRegistrations(actor) {
  const constraints = buildScopeConstraints(actor);
  if (constraints === null) return [];
  const q = query(collection(db, "pending_registrations"), ...constraints, limit(300));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  return sortDescBy(rows, "submittedAt");
}

export async function updatePendingRegistration(regId, patch, actor) {
  const ts = nowIso();
  await updateDoc(doc(db, "pending_registrations", regId), {
    ...patch,
    processedBy: actor?.uid || "",
    processedByName: actor?.name || "",
    processedAt: ts
  });
  if (actor) {
    await writeAuditLog({
      action: `REGISTRATION_${String(patch.status || "UPDATED").toUpperCase()}`,
      module: "ADMIN",
      recordId: regId,
      state: patch.state || actor.state || "",
      facilityId: patch.facilityId || actor.facilityId || "",
      facilityName: patch.facilityName || actor.facilityName || "",
      details: patch.remarks || `Processed registration ${regId}`
    }, actor);
  }
}

export async function deletePendingRegistration(regId, actor) {
  await deleteDoc(doc(db, "pending_registrations", regId));
  if (actor) {
    await writeAuditLog({
      action: "REGISTRATION_DELETE",
      module: "ADMIN",
      recordId: regId,
      details: `Deleted registration ${regId}`
    }, actor);
  }
}

export async function listFacilities(forceRefresh = false) {
  if (!forceRefresh && facilitiesCache && Date.now() - facilitiesCacheAt < CACHE_TTL_MS) {
    return facilitiesCache;
  }
  try {
    const snap = await getDocs(query(collection(db, "facilities"), limit(500)));
    const custom = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    facilitiesCache = mergeFacilities(custom);
    facilitiesCacheAt = Date.now();
    return facilitiesCache;
  } catch {
    return mergeFacilities([]);
  }
}

export async function saveFacility(facData, actor) {
  const id = facData.id || `fac-${slugify(facData.code || facData.name)}-${Date.now().toString(36)}`;
  const ts = nowIso();
  const payload = {
    id,
    code: sanitizeText(facData.code, 20).toUpperCase(),
    name: sanitizeText(facData.name, 160),
    type: sanitizeText(facData.type, 80),
    state: sanitizeText(facData.state, 80),
    zone: sanitizeText(facData.zone || "", 80),
    program: sanitizeText(facData.program || "Medical Programme", 100),
    pkdId: sanitizeText(facData.pkdId || "", 80),
    active: facData.active !== false,
    updatedAt: ts,
    updatedBy: actor?.uid || ""
  };
  await setDoc(doc(db, "facilities", id), payload, { merge: true });
  facilitiesCache = null;
  if (actor) {
    await writeAuditLog({
      action: "FACILITY_SAVE",
      module: "ADMIN",
      recordId: id,
      state: payload.state,
      facilityId: id,
      facilityName: payload.name,
      details: `${payload.code} — ${payload.name} (${payload.type})`
    }, actor);
  }
  return payload;
}

export async function deleteFacility(facId, actor) {
  await deleteDoc(doc(db, "facilities", facId));
  facilitiesCache = null;
  if (actor) {
    await writeAuditLog({
      action: "FACILITY_DELETE",
      module: "ADMIN",
      recordId: facId,
      details: `Deleted custom facility ${facId}`
    }, actor);
  }
}

export async function listWorkflows(forceRefresh = false) {
  if (!forceRefresh && workflowsCache && Date.now() - workflowsCacheAt < CACHE_TTL_MS) {
    return workflowsCache;
  }
  try {
    const snap = await getDocs(collection(db, "workflows"));
    const merged = {};
    Object.keys(DEFAULT_WORKFLOWS).forEach((k) => {
      merged[k] = { ...DEFAULT_WORKFLOWS[k] };
    });
    snap.docs.forEach((d) => {
      merged[d.id] = { ...(merged[d.id] || {}), ...d.data(), moduleId: d.id };
    });
    workflowsCache = merged;
    workflowsCacheAt = Date.now();
    return merged;
  } catch {
    return { ...DEFAULT_WORKFLOWS };
  }
}

export async function saveWorkflow(moduleId, config, actor) {
  const ts = nowIso();
  const payload = {
    ...config,
    moduleId,
    updatedAt: ts,
    updatedBy: actor?.uid || ""
  };
  await setDoc(doc(db, "workflows", moduleId), payload, { merge: true });
  workflowsCache = null;
  if (actor) {
    await writeAuditLog({
      action: "WORKFLOW_UPDATE",
      module: "ADMIN",
      recordId: moduleId,
      details: `Updated workflow rules for ${moduleId} (SLA: ${payload.slaDays || 0}d)`
    }, actor);
  }
  return payload;
}

export async function initializeDefaultWorkflows(actor) {
  const keys = Object.keys(DEFAULT_WORKFLOWS);
  for (const key of keys) {
    const ref = doc(db, "workflows", key);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ...DEFAULT_WORKFLOWS[key],
        updatedAt: nowIso(),
        updatedBy: actor?.uid || ""
      });
    }
  }
  workflowsCache = null;
}

export async function resolveStagesForFacility(moduleId, facilityObj, customStages = null) {
  if (Array.isArray(customStages) && customStages.length) {
    return [...customStages];
  }
  const wfs = await listWorkflows();
  const wf = wfs[moduleId] || DEFAULT_WORKFLOWS[moduleId] || DEFAULT_WORKFLOWS.CUSTOM;
  const isPrimary = facilityObj ? isPrimaryCareType(facilityObj.type) : false;
  if (isPrimary) {
    return [...(wf.primaryCareStages || ["FACILITY_APPROVER", "PKD", "JKN", "HQ"])];
  }
  return [...(wf.hospitalStages || ["FACILITY_APPROVER", "JKN", "HQ"])];
}

export async function getRecord(recordId) {
  const snap = await getDoc(doc(db, "records", recordId));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function listRecords(actor, filters = {}) {
  const constraints = buildScopeConstraints(actor);
  if (constraints === null) return [];
  const q = query(collection(db, "records"), ...constraints, limit(600));
  const snap = await getDocs(q);
  let rows = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => canViewRecord(r, actor));
  if (filters.module && filters.module !== "ALL") {
    rows = rows.filter((r) => r.module === filters.module);
  }
  if (filters.customFormId) {
    rows = rows.filter((r) => r.customFormId === filters.customFormId);
  }
  if (filters.status && filters.status !== "ALL") {
    rows = rows.filter((r) => r.status === filters.status);
  }
  if (filters.state) {
    rows = rows.filter((r) => r.state === filters.state);
  }
  if (filters.facilityId) {
    rows = rows.filter((r) => r.facilityId === filters.facilityId);
  }
  return sortDescBy(rows, "createdAt");
}

export function subscribeRecords(actor, onData, onError = null) {
  const constraints = buildScopeConstraints(actor);
  if (constraints === null) {
    onData([]);
    return () => {};
  }
  const q = query(collection(db, "records"), ...constraints, limit(600));
  return onSnapshot(
    q,
    (snap) => {
      const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => canViewRecord(r, actor));
      onData(sortDescBy(rows, "createdAt"));
    },
    (err) => {
      if (typeof onError === "function") onError(err);
    }
  );
}

export async function createRecord(recordInput, actor) {
  const uid = auth.currentUser?.uid || actor?.uid;
  if (!uid) throw new Error("Authentication required to create records.");
  const id = recordInput.id || uuid();
  const ts = nowIso();
  const stages = Array.isArray(recordInput.stages) && recordInput.stages.length
    ? recordInput.stages
    : ["FACILITY_APPROVER", "JKN", "HQ"];
  const initAudit = Array.isArray(recordInput.audit) && recordInput.audit.length
    ? recordInput.audit
    : [{
      at: ts,
      by: actor?.name || actor?.email || "Staff",
      byUid: uid,
      role: actor?.role || "",
      action: `Submitted ${recordInput.module}`,
      remarks: recordInput.initialRemarks || `Routed to ${TIER_LABEL[stages[0]] || stages[0]}`
    }];

  const docObj = {
    id,
    module: recordInput.module,
    customFormId: recordInput.customFormId || "",
    customFormName: recordInput.customFormName || "",
    ref: sanitizeText(recordInput.ref || `${recordInput.module}-${Date.now().toString().slice(-6)}`, 60),
    date: recordInput.date || ts.slice(0, 10),
    state: sanitizeText(recordInput.state || actor?.state || "", 80),
    pkdId: sanitizeText(recordInput.pkdId || actor?.pkdId || "", 80),
    facilityId: sanitizeText(recordInput.facilityId || actor?.facilityId || "", 80),
    facilityName: sanitizeText(recordInput.facilityName || actor?.facilityName || "", 160),
    program: sanitizeText(recordInput.program || actor?.program || "Medical Programme", 100),
    stages,
    stageIdx: Number.isInteger(recordInput.stageIdx) ? recordInput.stageIdx : 0,
    status: recordInput.status || "ACTIVE",
    slaDueAt: recordInput.slaDueAt || "",
    linkedRef: recordInput.linkedRef || "",
    data: recordInput.data || {},
    signatures: recordInput.signatures || {},
    audit: initAudit,
    createdAt: ts,
    updatedAt: ts,
    createdBy: uid,
    createdByName: actor?.name || actor?.email || "Staff"
  };

  await setDoc(doc(db, "records", id), docObj);
  await writeAuditLog({
    action: "RECORD_CREATE",
    module: docObj.module,
    recordId: id,
    ref: docObj.ref,
    state: docObj.state,
    facilityId: docObj.facilityId,
    facilityName: docObj.facilityName,
    pkdId: docObj.pkdId,
    details: `Created ${docObj.module} record ${docObj.ref}`
  }, actor);
  return docObj;
}

export async function updateRecord(recordId, patch, actor, auditAction = "RECORD_UPDATE", remarks = "") {
  const current = await getRecord(recordId);
  if (!current) throw new Error("Record not found.");
  const ts = nowIso();
  const auditList = Array.isArray(current.audit) ? [...current.audit] : [];
  if (auditAction) {
    auditList.push({
      at: ts,
      by: actor?.name || actor?.email || "Staff",
      byUid: auth.currentUser?.uid || actor?.uid || "",
      role: actor?.role || "",
      action: auditAction,
      remarks: sanitizeText(remarks, 500)
    });
  }
  const safePatch = {
    ...patch,
    id: current.id,
    createdBy: current.createdBy,
    state: current.state,
    facilityId: current.facilityId,
    audit: auditList,
    updatedAt: ts
  };
  await updateDoc(doc(db, "records", recordId), safePatch);
  await writeAuditLog({
    action: auditAction.toUpperCase().replace(/[^A-Z0-9_]+/g, "_"),
    module: current.module,
    recordId,
    ref: current.ref,
    state: current.state,
    facilityId: current.facilityId,
    facilityName: current.facilityName,
    pkdId: current.pkdId,
    details: remarks || `${auditAction} on ${current.ref}`
  }, actor);
  return { ...current, ...safePatch };
}

export async function advanceWorkflow(recordId, decision, remarks, actor) {
  const rec = await getRecord(recordId);
  if (!rec) throw new Error("Record not found.");
  if (!canActOnRecord(rec, actor)) {
    throw new Error("You are not authorized to act on this record at its current stage.");
  }
  const cleanRemarks = sanitizeText(remarks, 500);
  if (decision === "REJECT" && !cleanRemarks) {
    throw new Error("Remarks are mandatory when returning a record for revision.");
  }
  let nextStageIdx = rec.stageIdx ?? 0;
  let nextStatus = rec.status || "ACTIVE";
  let actionLabel = "";
  if (decision === "APPROVE") {
    actionLabel = `Approved (${TIER_LABEL[actor.role] || actor.role})`;
    if (nextStageIdx + 1 >= (rec.stages || []).length) {
      nextStatus = "FINAL";
      nextStageIdx = (rec.stages || []).length;
    } else {
      nextStageIdx += 1;
      nextStatus = "ACTIVE";
    }
  } else {
    actionLabel = `Returned (${TIER_LABEL[actor.role] || actor.role})`;
    nextStageIdx = Math.max(0, nextStageIdx - 1);
    nextStatus = "REJECTED";
  }
  return updateRecord(
    recordId,
    { stageIdx: nextStageIdx, status: nextStatus },
    actor,
    actionLabel,
    cleanRemarks || (decision === "APPROVE" ? `Advanced to ${TIER_LABEL[getCurrentStage({ ...rec, stageIdx: nextStageIdx, status: nextStatus })]}` : "")
  );
}

export async function deleteRecord(recordId, actor) {
  const current = await getRecord(recordId);
  await deleteDoc(doc(db, "records", recordId));
  if (actor) {
    await writeAuditLog({
      action: "RECORD_DELETE",
      module: current?.module || "RECORD",
      recordId,
      ref: current?.ref || "",
      state: current?.state || "",
      facilityId: current?.facilityId || "",
      facilityName: current?.facilityName || "",
      details: `Deleted record ${current?.ref || recordId}`
    }, actor);
  }
}

export async function listMdroDenominators(actor, year = null) {
  const constraints = buildScopeConstraints(actor);
  if (constraints === null) return [];
  const q = query(collection(db, "mdro_denominators"), ...constraints, limit(500));
  const snap = await getDocs(q);
  let rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (year) rows = rows.filter((r) => Number(r.year) === Number(year));
  return rows;
}

export async function saveMdroDenominator(denomObj, actor) {
  const facId = sanitizeText(denomObj.facilityId || actor?.facilityId || "fac-unknown", 80);
  const yr = Number(denomObj.year) || new Date().getFullYear();
  const mo = Number(denomObj.month) || (new Date().getMonth() + 1);
  const id = `${facId}_${yr}_${String(mo).padStart(2, "0")}`;
  const payload = {
    id,
    facilityId: facId,
    facilityName: sanitizeText(denomObj.facilityName || actor?.facilityName || "", 160),
    state: sanitizeText(denomObj.state || actor?.state || "", 80),
    pkdId: sanitizeText(denomObj.pkdId || actor?.pkdId || "", 80),
    year: yr,
    month: mo,
    admissions: Math.max(0, parseInt(denomObj.admissions, 10) || 0),
    patientDays: Math.max(0, parseInt(denomObj.patientDays, 10) || 0),
    beds: Math.max(0, parseInt(denomObj.beds, 10) || 0),
    updatedAt: nowIso(),
    updatedBy: actor?.uid || ""
  };
  await setDoc(doc(db, "mdro_denominators", id), payload, { merge: true });
  await writeAuditLog({
    action: "MDRO_DENOMINATOR_SAVE",
    module: "MDRO",
    recordId: id,
    state: payload.state,
    facilityId: payload.facilityId,
    facilityName: payload.facilityName,
    details: `${payload.facilityName} (${yr}-${String(mo).padStart(2, "0")}): Adm=${payload.admissions}, PtDays=${payload.patientDays}`
  }, actor);
  return payload;
}

export async function listFormDefinitions(publicOnly = false) {
  const q = publicOnly
    ? query(collection(db, "form_definitions"), where("isPublic", "==", true), limit(100))
    : query(collection(db, "form_definitions"), limit(200));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  return sortDescBy(rows, "updatedAt");
}

export async function getFormDefinition(formId) {
  if (!formId) return null;
  const snap = await getDoc(doc(db, "form_definitions", formId));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function saveFormDefinition(defObj, actor) {
  const id = defObj.id || `form-${slugify(defObj.name)}-${Date.now().toString(36)}`;
  const ts = nowIso();
  const payload = {
    ...defObj,
    id,
    name: sanitizeText(defObj.name, 160),
    description: sanitizeText(defObj.description || "", 600),
    program: sanitizeText(defObj.program || "Medical Programme", 100),
    isPublic: !!defObj.isPublic,
    active: defObj.active !== false,
    stages: Array.isArray(defObj.stages) && defObj.stages.length ? defObj.stages : ["FACILITY_APPROVER", "JKN", "HQ"],
    fields: Array.isArray(defObj.fields) ? defObj.fields : [],
    formulas: Array.isArray(defObj.formulas) ? defObj.formulas : [],
    updatedAt: ts,
    createdAt: defObj.createdAt || ts,
    createdBy: defObj.createdBy || actor?.uid || "",
    createdByName: defObj.createdByName || actor?.name || ""
  };
  await setDoc(doc(db, "form_definitions", id), payload, { merge: true });
  if (actor) {
    await writeAuditLog({
      action: defObj.id ? "FORM_ENGINE_UPDATE" : "FORM_ENGINE_PUBLISH",
      module: "FORM_ENGINE",
      recordId: id,
      details: `${payload.name} (${payload.fields.length} elements · ${payload.isPublic ? "Public" : "Internal"})`
    }, actor);
  }
  return payload;
}

export async function deleteFormDefinition(formId, actor) {
  await deleteDoc(doc(db, "form_definitions", formId));
  if (actor) {
    await writeAuditLog({
      action: "FORM_ENGINE_DELETE",
      module: "FORM_ENGINE",
      recordId: formId,
      details: `Deleted form definition ${formId}`
    }, actor);
  }
}

export async function listIntegrations() {
  try {
    const snap = await getDocs(collection(db, "integrations"));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch {
    return [];
  }
}

export async function saveIntegration(docId, config, actor) {
  const payload = {
    ...config,
    id: docId,
    updatedAt: nowIso(),
    updatedBy: actor?.uid || ""
  };
  await setDoc(doc(db, "integrations", docId), payload, { merge: true });
  if (actor) {
    await writeAuditLog({
      action: "INTEGRATION_UPDATE",
      module: "INTEGRATIONS",
      recordId: docId,
      details: `Updated integration config: ${docId}`
    }, actor);
  }
  return payload;
}

export async function getPublicCounter(hospitalName) {
  if (!hospitalName) return { hospital: "", inpatientCount: 0, outpatientCount: 0 };
  const id = slugify(hospitalName);
  try {
    const snap = await getDoc(doc(db, "public_counters", id));
    if (snap.exists()) return snap.data();
  } catch {
    void 0;
  }
  return { hospital: hospitalName, inpatientCount: 0, outpatientCount: 0 };
}

export async function submitPublicResponse(subObj) {
  const id = uuid();
  const ts = nowIso();
  const payload = {
    id,
    formType: sanitizeText(subObj.formType || "MYPSQ", 80),
    formId: sanitizeText(subObj.formId || "mypsq", 80),
    formName: sanitizeText(subObj.formName || "Malaysia Patient Satisfaction Questionnaire (MyPSQ)", 160),
    state: sanitizeText(subObj.state || "", 80),
    facilityId: sanitizeText(subObj.facilityId || "", 80),
    facilityName: sanitizeText(subObj.facilityName || "", 160),
    pkdId: sanitizeText(subObj.pkdId || "", 80),
    treatmentType: sanitizeText(subObj.treatmentType || "", 40),
    language: sanitizeText(subObj.language || "en", 10),
    submittedAt: ts,
    payload: subObj.payload || {}
  };
  await setDoc(doc(db, "public_submissions", id), payload);

  if (payload.formType === "MYPSQ" && payload.facilityName) {
    const counterId = slugify(payload.facilityName);
    const counterRef = doc(db, "public_counters", counterId);
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(counterRef);
        const cur = snap.exists()
          ? snap.data()
          : { hospital: payload.facilityName, inpatientCount: 0, outpatientCount: 0 };
        const isInpatient = payload.treatmentType === "inpatient" || payload.treatmentType === "Inpatient" || payload.treatmentType === "Pesakit Dalam";
        const next = {
          hospital: payload.facilityName,
          inpatientCount: (parseInt(cur.inpatientCount, 10) || 0) + (isInpatient ? 1 : 0),
          outpatientCount: (parseInt(cur.outpatientCount, 10) || 0) + (!isInpatient ? 1 : 0),
          updatedAt: ts
        };
        tx.set(counterRef, next);
      });
    } catch {
      void 0;
    }
  }
  return payload;
}

export async function listPublicSubmissions(actor, filters = {}) {
  const constraints = buildScopeConstraints(actor);
  if (constraints === null) return [];
  const q = query(collection(db, "public_submissions"), ...constraints, limit(600));
  const snap = await getDocs(q);
  let rows = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => canViewRecord(r, actor));
  if (filters.formType) rows = rows.filter((r) => r.formType === filters.formType);
  if (filters.formId) rows = rows.filter((r) => r.formId === filters.formId);
  return sortDescBy(rows, "submittedAt");
}

export async function writeAuditLog(entry, actor = null) {
  const uid = auth.currentUser?.uid;
  if (!uid) return null;
  const log = {
    action: sanitizeText(entry.action || "EVENT", 80),
    module: sanitizeText(entry.module || "SYSTEM", 60),
    recordId: sanitizeText(entry.recordId || "", 120),
    ref: sanitizeText(entry.ref || "", 80),
    actorUid: uid,
    actorName: sanitizeText(actor?.name || auth.currentUser?.email || "User", 140),
    actorRole: sanitizeText(actor?.role || "", 40),
    state: sanitizeText(entry.state || actor?.state || "", 80),
    facilityId: sanitizeText(entry.facilityId || actor?.facilityId || "", 80),
    facilityName: sanitizeText(entry.facilityName || actor?.facilityName || "", 160),
    pkdId: sanitizeText(entry.pkdId || actor?.pkdId || "", 80),
    details: sanitizeText(entry.details || "", 500),
    timestamp: nowIso()
  };
  try {
    await addDoc(collection(db, "audit_logs"), log);
    return log;
  } catch {
    return null;
  }
}

export async function logPiiReveal(record, fieldNames, actor) {
  return writeAuditLog({
    action: "PII_REVEAL",
    module: record?.module || "CLINICAL",
    recordId: record?.id || "",
    ref: record?.ref || "",
    state: record?.state || "",
    facilityId: record?.facilityId || "",
    facilityName: record?.facilityName || "",
    pkdId: record?.pkdId || "",
    details: `Revealed protected PII fields (${(fieldNames || []).join(", ")}) for ${record?.ref || record?.id}`
  }, actor);
}

export async function listAuditLogs(actor, maxCount = 200) {
  const constraints = buildScopeConstraints(actor);
  if (constraints === null) return [];
  const q = query(collection(db, "audit_logs"), ...constraints, limit(maxCount));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  return sortDescBy(rows, "timestamp");
}

export async function getUserDashboardLayout(uid) {
  if (!uid) return null;
  try {
    const snap = await getDoc(doc(db, "user_dashboards", uid));
    return snap.exists() ? snap.data() : null;
  } catch {
    return null;
  }
}

export async function saveUserDashboardLayout(uid, layout) {
  if (!uid) return;
  await setDoc(doc(db, "user_dashboards", uid), {
    ...layout,
    updatedAt: nowIso()
  }, { merge: true });
}
