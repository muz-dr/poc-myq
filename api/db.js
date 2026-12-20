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
  canEditRecord,
  canDeleteRecord,
  getCurrentStage,
  isSuperAdmin,
  inProgramScope,
  evaluateRulesForRecord,
  buildJsonDiff,
  TIER_LABEL
} from "./security.js";
import {
  DEFAULT_WORKFLOWS,
  DEFAULT_SYSTEM_SETTINGS,
  DEFAULT_SURVEILLANCE_CATALOG,
  DEFAULT_FLAG_RULES,
  DIRECT_HQ_FACILITIES,
  KPI_DATA,
  mergeFacilities,
  isPrimaryCareType,
  inferKpiFacilityType,
  getDefaultTaxonomy
} from "../js/master-data.js";

let facilitiesCache = null;
let facilitiesCacheAt = 0;
let workflowsCache = null;
let workflowsCacheAt = 0;
let settingsCache = null;
let settingsCacheAt = 0;
let catalogCache = null;
let catalogCacheAt = 0;
let rulesCache = null;
let rulesCacheAt = 0;
const taxonomyCache = new Map();
const CACHE_TTL_MS = 60000;

function nowIso() {
  return new Date().toISOString();
}

function sortDescBy(list, field = "createdAt") {
  return [...list].sort((a, b) => String(b?.[field] || "").localeCompare(String(a?.[field] || "")));
}

export function clearDbCaches() {
  facilitiesCache = null;
  workflowsCache = null;
  settingsCache = null;
  catalogCache = null;
  rulesCache = null;
  taxonomyCache.clear();
}

export function buildScopeConstraints(actor) {
  if (!actor || actor.status !== "ACTIVE") return null;
  if (isSuperAdmin(actor)) return [];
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

export async function getSystemSettings(forceRefresh = false) {
  if (!forceRefresh && settingsCache && Date.now() - settingsCacheAt < CACHE_TTL_MS) {
    return settingsCache;
  }
  try {
    const snap = await getDoc(doc(db, "system_settings", "global"));
    const merged = {
      ...DEFAULT_SYSTEM_SETTINGS,
      ...(snap.exists() ? snap.data() : {})
    };
    if (!Array.isArray(merged.directHqFacilities)) {
      merged.directHqFacilities = [...DIRECT_HQ_FACILITIES];
    }
    settingsCache = merged;
    settingsCacheAt = Date.now();
    return merged;
  } catch {
    return { ...DEFAULT_SYSTEM_SETTINGS };
  }
}

export async function saveSystemSettings(patch, actor) {
  const prev = await getSystemSettings(true);
  const ts = nowIso();
  const next = {
    ...prev,
    ...patch,
    updatedAt: ts,
    updatedBy: actor?.uid || ""
  };
  await setDoc(doc(db, "system_settings", "global"), next, { merge: true });
  settingsCache = next;
  settingsCacheAt = Date.now();
  if (actor) {
    await writeAuditLog({
      action: "SYSTEM_SETTINGS_UPDATE",
      module: "ADMIN",
      recordId: "global",
      details: `Updated global settings (Reg: ${next.registrationOpen ? "Open" : "Closed"}, Maint: ${next.maintenanceMode ? "ON" : "OFF"})`,
      before: prev,
      after: next
    }, actor);
  }
  return next;
}

export async function bootstrapFirstAdmin(uid, profile) {
  const ts = nowIso();
  const userDoc = {
    uid,
    name: sanitizeText(profile.name, 140),
    email: sanitizeText(profile.email, 160).toLowerCase(),
    designation: sanitizeText(profile.designation || "Platform Superadmin", 120),
    phone: sanitizeText(profile.phone || "", 40),
    role: "HQ",
    tenantScope: "ALL",
    status: "ACTIVE",
    state: "WP Kuala Lumpur & Putrajaya",
    pkdId: "",
    facilityId: "fac-ipkkm",
    facilityName: "Ministry of Health Headquarters (IPKKM Putrajaya)",
    program: profile.program || "Medical Programme",
    disciplines: ["HPIA"],
    initiatives: Array.isArray(profile.initiatives) && profile.initiatives.length
      ? profile.initiatives
      : ["IR 3.0 & RCA²", "MDRO 2.0 Surveillance", "MyMedical KPI (HPIA & CliSQi)", "Woundcare Registry", "MyPSQ Patient Satisfaction", "Custom Surveillances"],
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
  await setDoc(doc(db, "system_settings", "global"), {
    ...DEFAULT_SYSTEM_SETTINGS,
    updatedAt: ts,
    updatedBy: uid
  }, { merge: true });
  await initializeDefaultWorkflows(userDoc);
  await writeAuditLog({
    action: "SYSTEM_BOOTSTRAP",
    module: "SYSTEM",
    details: `Initial HQ Platform Superadmin created (${userDoc.email})`
  }, userDoc);
  return userDoc;
}

export async function getUserProfile(uid) {
  if (!uid) return null;
  const snap = await getDoc(doc(db, "users", uid));
  if (!snap.exists()) return null;
  const d = snap.data();
  return {
    uid: snap.id,
    tenantScope: d.role === "HQ" ? (d.tenantScope || "ALL") : (d.tenantScope || "PROGRAM"),
    disciplines: Array.isArray(d.disciplines) ? d.disciplines : [],
    ...d
  };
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
  if (payload.role === "HQ" && !payload.tenantScope) {
    payload.tenantScope = "PROGRAM";
  }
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
      details: `${payload.name || payload.email} (${payload.role} · ${payload.status})`,
      before: existing ? { role: existing.role, status: existing.status, state: existing.state, facilityName: existing.facilityName, program: existing.program, tenantScope: existing.tenantScope } : null,
      after: { role: payload.role, status: payload.status, state: payload.state, facilityName: payload.facilityName, program: payload.program, tenantScope: payload.tenantScope }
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
      details: `Removed user profile ${target?.email || uid}`,
      before: target ? { email: target.email, role: target.role, facilityName: target.facilityName } : null
    }, actor);
  }
}

export async function listUsers(actor) {
  const constraints = buildScopeConstraints(actor);
  if (constraints === null) return [];
  const q = query(collection(db, "users"), ...constraints, limit(600));
  const snap = await getDocs(q);
  const rows = snap.docs
    .map((d) => {
      const data = d.data();
      return {
        uid: d.id,
        tenantScope: data.role === "HQ" ? (data.tenantScope || "ALL") : (data.tenantScope || "PROGRAM"),
        disciplines: Array.isArray(data.disciplines) ? data.disciplines : [],
        ...data
      };
    })
    .filter((u) => inProgramScope(u, actor));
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
  const rows = snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((r) => inProgramScope(r, actor));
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
    const snap = await getDocs(query(collection(db, "facilities"), limit(800)));
    const custom = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    facilitiesCache = mergeFacilities(custom);
    facilitiesCacheAt = Date.now();
    return facilitiesCache;
  } catch {
    return mergeFacilities([]);
  }
}

export async function saveFacility(facData, actor, options = {}) {
  const all = await listFacilities();
  const prev = facData.id ? all.find((f) => f.id === facData.id) : null;
  const id = facData.id || `fac-${slugify(facData.code || facData.name)}-${Date.now().toString(36)}`;
  const ts = nowIso();
  const typeVal = sanitizeText(facData.type || prev?.type || "Major Specialist Hospital", 80);
  const payload = {
    id,
    code: sanitizeText(facData.code || prev?.code || slugify(facData.name).toUpperCase().slice(0, 10), 20).toUpperCase(),
    name: sanitizeText(facData.name, 160),
    type: typeVal,
    kpiType: sanitizeText(facData.kpiType || prev?.kpiType || inferKpiFacilityType(typeVal), 40),
    state: sanitizeText(facData.state, 80),
    zone: sanitizeText(facData.zone || prev?.zone || "", 80),
    program: sanitizeText(facData.program || prev?.program || "Medical Programme", 100),
    pkdId: sanitizeText(facData.pkdId ?? prev?.pkdId ?? "", 80),
    lat: Number.isFinite(Number(facData.lat)) ? Number(facData.lat) : (prev?.lat ?? null),
    lng: Number.isFinite(Number(facData.lng)) ? Number(facData.lng) : (prev?.lng ?? null),
    active: facData.active !== false,
    updatedAt: ts,
    updatedBy: actor?.uid || ""
  };
  await setDoc(doc(db, "facilities", id), payload, { merge: true });
  facilitiesCache = null;

  if (options.cascadeRename !== false && prev && prev.name && prev.name !== payload.name && isSuperAdmin(actor)) {
    await cascadeRenameFacility(id, prev.name, payload.name, actor);
  }

  if (actor && !options.silentAudit) {
    await writeAuditLog({
      action: prev ? "FACILITY_UPDATE" : "FACILITY_CREATE",
      module: "ADMIN",
      recordId: id,
      state: payload.state,
      facilityId: id,
      facilityName: payload.name,
      details: `${payload.code} — ${payload.name} (${payload.type} · ${payload.kpiType})`,
      before: prev ? { name: prev.name, type: prev.type, kpiType: prev.kpiType, state: prev.state, active: prev.active } : null,
      after: { name: payload.name, type: payload.type, kpiType: payload.kpiType, state: payload.state, active: payload.active }
    }, actor);
  }
  return payload;
}

export async function cascadeRenameFacility(facId, oldName, newName, actor) {
  let updatedUsers = 0;
  let updatedRecords = 0;
  let updatedKpis = 0;
  try {
    const uSnap = await getDocs(query(collection(db, "users"), where("facilityId", "==", facId), limit(400)));
    for (const d of uSnap.docs) {
      await updateDoc(doc(db, "users", d.id), { facilityName: newName, updatedAt: nowIso() });
      updatedUsers++;
    }
    const rSnap = await getDocs(query(collection(db, "records"), where("facilityId", "==", facId), limit(500)));
    for (const d of rSnap.docs) {
      await updateDoc(doc(db, "records", d.id), { facilityName: newName, updatedAt: nowIso() });
      updatedRecords++;
    }
    const kSnap = await getDocs(query(collection(db, "kpi_entries"), where("facilityId", "==", facId), limit(500)));
    for (const d of kSnap.docs) {
      await updateDoc(doc(db, "kpi_entries", d.id), { facilityName: newName, updatedAt: nowIso() });
      updatedKpis++;
    }
    if (actor) {
      await writeAuditLog({
        action: "FACILITY_CASCADE_RENAME",
        module: "ADMIN",
        recordId: facId,
        facilityId: facId,
        facilityName: newName,
        details: `Renamed "${oldName}" → "${newName}" (${updatedUsers} users, ${updatedRecords} records, ${updatedKpis} KPI entries)`
      }, actor);
    }
  } catch {
    void 0;
  }
  return { updatedUsers, updatedRecords, updatedKpis };
}

export async function bulkSaveFacilities(rows = [], actor) {
  const existing = await listFacilities(true);
  const byName = new Map(existing.map((f) => [f.name.toLowerCase(), f]));
  const byCode = new Map(existing.map((f) => [f.code.toLowerCase(), f]));
  let created = 0;
  let updated = 0;

  for (const r of rows) {
    const cleanName = sanitizeText(r.name || "", 160);
    if (!cleanName || !r.state) continue;
    const match = (r.code && byCode.get(String(r.code).toLowerCase())) || byName.get(cleanName.toLowerCase());
    await saveFacility({
      id: match?.id || undefined,
      code: r.code || match?.code || slugify(cleanName).toUpperCase().slice(0, 10),
      name: cleanName,
      type: r.type || match?.type || "Major Specialist Hospital",
      kpiType: r.kpiType || match?.kpiType || inferKpiFacilityType(r.type || match?.type),
      state: r.state,
      zone: r.zone || match?.zone || "",
      program: r.program || match?.program || "Medical Programme",
      pkdId: r.pkdId ?? match?.pkdId ?? "",
      lat: r.lat ?? match?.lat,
      lng: r.lng ?? match?.lng,
      active: r.active !== false
    }, actor, { silentAudit: true, cascadeRename: false });
    if (match) updated++;
    else created++;
  }

  facilitiesCache = null;
  if (actor) {
    await writeAuditLog({
      action: "FACILITY_BULK_IMPORT",
      module: "ADMIN",
      details: `Bulk facilities import: ${created} created, ${updated} updated`
    }, actor);
  }
  return { created, updated };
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

export async function listSurveillanceCatalog(forceRefresh = false) {
  if (!forceRefresh && catalogCache && Date.now() - catalogCacheAt < CACHE_TTL_MS) {
    return catalogCache;
  }
  const map = new Map();
  DEFAULT_SURVEILLANCE_CATALOG.forEach((m) => map.set(m.id, { ...m }));

  try {
    const [catSnap, formSnap] = await Promise.all([
      getDocs(collection(db, "surveillance_catalog")),
      getDocs(query(collection(db, "form_definitions"), limit(200)))
    ]);

    catSnap.docs.forEach((d) => {
      const data = d.data();
      const base = map.get(d.id) || {};
      map.set(d.id, { ...base, ...data, id: d.id });
    });

    formSnap.docs.forEach((d) => {
      const f = { id: d.id, ...d.data() };
      const catId = `form-mod-${f.id}`;
      const existing = map.get(catId) || {};
      map.set(catId, {
        id: catId,
        moduleKey: "CUSTOM",
        customFormId: f.id,
        name: existing.name || f.name,
        shortName: existing.shortName || f.name,
        subtitle: existing.subtitle || f.description || "Published surveillance instrument",
        category: existing.category || f.category || "Published Surveillances",
        kind: "CUSTOM",
        applicablePrograms: Array.isArray(existing.applicablePrograms) && existing.applicablePrograms.length
          ? existing.applicablePrograms
          : [f.program || "ALL"],
        program: f.program || existing.program || "Medical Programme",
        order: Number.isFinite(Number(existing.order)) ? Number(existing.order) : 100,
        active: existing.active !== undefined ? existing.active : f.active !== false,
        isPublic: !!f.isPublic,
        icon: existing.icon || "form",
        color: existing.color || "accent",
        version: f.version || "1.0"
      });
    });
  } catch {
    void 0;
  }

  const list = Array.from(map.values()).sort((a, b) => (Number(a.order) || 999) - (Number(b.order) || 999) || String(a.name).localeCompare(String(b.name)));
  catalogCache = list;
  catalogCacheAt = Date.now();
  return list;
}

export function filterCatalogForUser(catalog = [], user = null, activeProgramOverride = "") {
  const isSuper = isSuperAdmin(user);
  const targetProg = activeProgramOverride && activeProgramOverride !== "ALL"
    ? activeProgramOverride
    : (isSuper ? "ALL" : (user?.program || "ALL"));

  return (catalog || []).filter((item) => {
    if (item.active === false) return false;
    if (targetProg === "ALL") return true;
    const progs = Array.isArray(item.applicablePrograms) && item.applicablePrograms.length
      ? item.applicablePrograms
      : [item.program || "ALL"];
    return progs.includes("ALL") || progs.includes(targetProg);
  });
}

export async function saveCatalogModule(modObj, actor) {
  const id = modObj.id || `mod-${slugify(modObj.name)}-${Date.now().toString(36)}`;
  const ts = nowIso();
  const progs = Array.isArray(modObj.applicablePrograms) && modObj.applicablePrograms.length
    ? modObj.applicablePrograms
    : [modObj.program || "ALL"];
  const payload = {
    ...modObj,
    id,
    name: sanitizeText(modObj.name, 160),
    shortName: sanitizeText(modObj.shortName || modObj.name, 60),
    subtitle: sanitizeText(modObj.subtitle || "", 260),
    category: sanitizeText(modObj.category || "Clinical Surveillance", 80),
    applicablePrograms: progs,
    program: progs.includes("ALL") ? "ALL" : progs[0],
    order: Number.isFinite(Number(modObj.order)) ? Number(modObj.order) : 50,
    active: modObj.active !== false,
    updatedAt: ts,
    updatedBy: actor?.uid || ""
  };
  await setDoc(doc(db, "surveillance_catalog", id), payload, { merge: true });
  catalogCache = null;
  if (actor) {
    await writeAuditLog({
      action: "CMS_CATALOG_SAVE",
      module: "FORM_ENGINE",
      recordId: id,
      details: `Updated CMS module "${payload.name}" (Order: ${payload.order}, Active: ${payload.active})`
    }, actor);
  }
  return payload;
}

export async function deleteCatalogModule(modId, actor) {
  await deleteDoc(doc(db, "surveillance_catalog", modId));
  catalogCache = null;
  if (actor) {
    await writeAuditLog({
      action: "CMS_CATALOG_DELETE",
      module: "FORM_ENGINE",
      recordId: modId,
      details: `Removed catalog entry ${modId}`
    }, actor);
  }
}

export function getTaxonomyDocId(moduleKey, program = "Medical Programme") {
  const pSlug = program && program !== "ALL" ? slugify(program) : "default";
  return `${pSlug}__${String(moduleKey || "IR").toUpperCase()}`;
}

export async function getTaxonomy(moduleKey, program = "Medical Programme", forceRefresh = false) {
  const mod = String(moduleKey || "IR").toUpperCase();
  const prog = program && program !== "ALL" ? program : "Medical Programme";
  const cacheKey = `${prog}::${mod}`;
  if (!forceRefresh && taxonomyCache.has(cacheKey)) {
    const cached = taxonomyCache.get(cacheKey);
    if (Date.now() - cached.at < CACHE_TTL_MS) return cached.data;
  }

  const fallback = getDefaultTaxonomy(mod, prog);
  try {
    const docId = getTaxonomyDocId(mod, prog);
    const snap = await getDoc(doc(db, "taxonomies", docId));
    if (snap.exists()) {
      const merged = {
        ...fallback,
        ...snap.data(),
        lists: { ...(fallback.lists || {}), ...(snap.data().lists || {}) },
        extraFields: Array.isArray(snap.data().extraFields) ? snap.data().extraFields : []
      };
      taxonomyCache.set(cacheKey, { data: merged, at: Date.now() });
      return merged;
    }
    const defSnap = await getDoc(doc(db, "taxonomies", getTaxonomyDocId(mod, "ALL")));
    if (defSnap.exists()) {
      const merged = {
        ...fallback,
        ...defSnap.data(),
        lists: { ...(fallback.lists || {}), ...(defSnap.data().lists || {}) },
        extraFields: Array.isArray(defSnap.data().extraFields) ? defSnap.data().extraFields : []
      };
      taxonomyCache.set(cacheKey, { data: merged, at: Date.now() });
      return merged;
    }
  } catch {
    void 0;
  }
  taxonomyCache.set(cacheKey, { data: fallback, at: Date.now() });
  return fallback;
}

export async function saveTaxonomy(moduleKey, program, taxonomyData, actor) {
  const mod = String(moduleKey || "IR").toUpperCase();
  const prog = program && program !== "ALL" ? program : "ALL";
  const docId = getTaxonomyDocId(mod, prog);
  const ts = nowIso();
  const payload = {
    id: docId,
    moduleKey: mod,
    program: prog,
    lists: taxonomyData.lists || {},
    extraFields: Array.isArray(taxonomyData.extraFields) ? taxonomyData.extraFields : [],
    hiddenSections: Array.isArray(taxonomyData.hiddenSections) ? taxonomyData.hiddenSections : [],
    updatedAt: ts,
    updatedBy: actor?.uid || ""
  };
  await setDoc(doc(db, "taxonomies", docId), payload, { merge: true });
  taxonomyCache.clear();
  if (actor) {
    await writeAuditLog({
      action: "TAXONOMY_SAVE",
      module: "FORM_ENGINE",
      recordId: docId,
      details: `Updated clinical taxonomy for ${mod} (${prog})`
    }, actor);
  }
  return payload;
}

export async function listFlagRules(forceRefresh = false) {
  if (!forceRefresh && rulesCache && Date.now() - rulesCacheAt < CACHE_TTL_MS) {
    return rulesCache;
  }
  const map = new Map();
  DEFAULT_FLAG_RULES.forEach((r) => map.set(r.id, { ...r }));
  try {
    const snap = await getDocs(collection(db, "flag_rules"));
    snap.docs.forEach((d) => {
      map.set(d.id, { ...(map.get(d.id) || {}), ...d.data(), id: d.id });
    });
  } catch {
    void 0;
  }
  const list = Array.from(map.values()).sort((a, b) => (Number(a.priority) || 99) - (Number(b.priority) || 99));
  rulesCache = list;
  rulesCacheAt = Date.now();
  return list;
}

export async function saveFlagRule(ruleObj, actor) {
  const id = ruleObj.id || `rule-${slugify(ruleObj.name)}-${Date.now().toString(36)}`;
  const ts = nowIso();
  const payload = {
    id,
    name: sanitizeText(ruleObj.name, 120),
    module: sanitizeText(ruleObj.module || "ALL", 40),
    program: sanitizeText(ruleObj.program || "ALL", 100),
    priority: Math.max(1, Math.min(99, parseInt(ruleObj.priority, 10) || 10)),
    active: ruleObj.active !== false,
    conditions: ruleObj.conditions || { logic: "AND", rules: [] },
    updatedAt: ts,
    updatedBy: actor?.uid || ""
  };
  await setDoc(doc(db, "flag_rules", id), payload, { merge: true });
  rulesCache = null;
  if (actor) {
    await writeAuditLog({
      action: "FLAG_RULE_SAVE",
      module: "FORM_ENGINE",
      recordId: id,
      details: `Saved flag rule "${payload.name}" (${payload.module} · Active: ${payload.active})`
    }, actor);
  }
  return payload;
}

export async function deleteFlagRule(ruleId, actor) {
  await deleteDoc(doc(db, "flag_rules", ruleId));
  rulesCache = null;
  if (actor) {
    await writeAuditLog({
      action: "FLAG_RULE_DELETE",
      module: "FORM_ENGINE",
      recordId: ruleId,
      details: `Deleted flag rule ${ruleId}`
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
  const settings = await getSystemSettings();
  const directList = (settings.directHqFacilities || DIRECT_HQ_FACILITIES).map((x) => String(x).toLowerCase());
  const facNameLower = String(facilityObj?.name || "").toLowerCase();
  const isDirectHq = facNameLower && directList.some((d) => facNameLower === d || facNameLower.includes(d));

  let baseStages;
  if (Array.isArray(customStages) && customStages.length) {
    baseStages = [...customStages];
  } else {
    const wfs = await listWorkflows();
    const wf = wfs[moduleId] || DEFAULT_WORKFLOWS[moduleId] || DEFAULT_WORKFLOWS.CUSTOM;
    const isPrimary = facilityObj ? isPrimaryCareType(facilityObj.type) : false;
    baseStages = isPrimary
      ? [...(wf.primaryCareStages || ["FACILITY_APPROVER", "PKD", "JKN", "HQ"])]
      : [...(wf.hospitalStages || ["FACILITY_APPROVER", "JKN", "HQ"])];
  }

  if (isDirectHq) {
    const filtered = baseStages.filter((s) => s !== "PKD" && s !== "JKN");
    return filtered.length ? filtered : ["FACILITY_APPROVER", "HQ"];
  }
  return baseStages;
}

export async function getRecord(recordId) {
  const snap = await getDoc(doc(db, "records", recordId));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function listRecords(actor, filters = {}) {
  const constraints = buildScopeConstraints(actor);
  if (constraints === null) return [];
  const q = query(collection(db, "records"), ...constraints, limit(800));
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
  if (filters.program && filters.program !== "ALL") {
    rows = rows.filter((r) => r.program === filters.program);
  }
  return sortDescBy(rows, "createdAt");
}

export function subscribeRecords(actor, onData, onError = null) {
  const constraints = buildScopeConstraints(actor);
  if (constraints === null) {
    onData([]);
    return () => {};
  }
  const q = query(collection(db, "records"), ...constraints, limit(800));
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
  const initStatus = recordInput.status || "ACTIVE";
  const initAudit = Array.isArray(recordInput.audit) && recordInput.audit.length
    ? recordInput.audit
    : [{
      at: ts,
      by: actor?.name || actor?.email || "Staff",
      byUid: uid,
      role: actor?.role || "",
      action: initStatus === "DRAFT" ? `Saved ${recordInput.module} Draft` : `Submitted ${recordInput.module}`,
      remarks: recordInput.initialRemarks || (initStatus === "DRAFT" ? "Saved in cloud for progressive entry" : `Routed to ${TIER_LABEL[stages[0]] || stages[0]}`)
    }];

  const baseDoc = {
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
    status: initStatus,
    slaDueAt: recordInput.slaDueAt || "",
    linkedRef: recordInput.linkedRef || "",
    woundUid: recordInput.woundUid || "",
    rejectionReason: "",
    data: recordInput.data || {},
    signatures: recordInput.signatures || {},
    audit: initAudit,
    createdAt: ts,
    updatedAt: ts,
    createdBy: uid,
    createdByName: actor?.name || actor?.email || "Staff"
  };

  const activeRules = await listFlagRules();
  const flagEval = evaluateRulesForRecord(baseDoc, activeRules);
  const docObj = {
    ...baseDoc,
    isFlagged: flagEval.isFlagged,
    flagReasons: flagEval.flagReasons
  };

  await setDoc(doc(db, "records", id), docObj);
  await writeAuditLog({
    action: initStatus === "DRAFT" ? "RECORD_DRAFT_CREATE" : "RECORD_CREATE",
    module: docObj.module,
    recordId: id,
    ref: docObj.ref,
    state: docObj.state,
    facilityId: docObj.facilityId,
    facilityName: docObj.facilityName,
    pkdId: docObj.pkdId,
    details: `${initStatus === "DRAFT" ? "Saved draft" : "Created"} ${docObj.module} ${docObj.ref}${docObj.isFlagged ? ` [Flagged: ${docObj.flagReasons.join(", ")}]` : ""}`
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
  const mergedForFlags = {
    ...current,
    ...patch,
    data: patch.data ? patch.data : current.data
  };
  const activeRules = await listFlagRules();
  const flagEval = evaluateRulesForRecord(mergedForFlags, activeRules);

  const safePatch = {
    ...patch,
    id: current.id,
    createdBy: current.createdBy,
    state: current.state,
    facilityId: current.facilityId,
    isFlagged: flagEval.isFlagged,
    flagReasons: flagEval.flagReasons,
    audit: auditList,
    updatedAt: ts
  };
  await updateDoc(doc(db, "records", recordId), safePatch);

  const diffBefore = { status: current.status, stageIdx: current.stageIdx, ref: current.ref };
  const diffAfter = { status: safePatch.status ?? current.status, stageIdx: safePatch.stageIdx ?? current.stageIdx, ref: safePatch.ref ?? current.ref };

  await writeAuditLog({
    action: auditAction.toUpperCase().replace(/[^A-Z0-9_]+/g, "_"),
    module: current.module,
    recordId,
    ref: current.ref,
    state: current.state,
    facilityId: current.facilityId,
    facilityName: current.facilityName,
    pkdId: current.pkdId,
    details: remarks || `${auditAction} on ${current.ref}`,
    before: diffBefore,
    after: diffAfter
  }, actor);
  return { ...current, ...safePatch };
}

export async function submitDraftRecord(recordId, actor, extraPatch = {}) {
  const rec = await getRecord(recordId);
  if (!rec) throw new Error("Record not found.");
  if (!canEditRecord(rec, actor)) {
    throw new Error("You are not authorized to submit this record.");
  }
  return updateRecord(
    recordId,
    {
      ...extraPatch,
      status: "ACTIVE",
      stageIdx: 0,
      rejectionReason: ""
    },
    actor,
    "Submitted for Verification",
    `Routed to ${TIER_LABEL[rec.stages?.[0]] || rec.stages?.[0] || "Approver"}`
  );
}

export async function batchSubmitDrafts(recordIds = [], actor) {
  let submitted = 0;
  let skipped = 0;
  for (const id of recordIds) {
    try {
      const rec = await getRecord(id);
      if (!rec || !["DRAFT", "REJECTED", "UNLOCKED"].includes(rec.status) || !canEditRecord(rec, actor)) {
        skipped++;
        continue;
      }
      await submitDraftRecord(id, actor);
      submitted++;
    } catch {
      skipped++;
    }
  }
  return { submitted, skipped };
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
  const extraPatch = {};
  if (decision === "APPROVE") {
    actionLabel = `Approved (${TIER_LABEL[actor.role] || actor.role})`;
    extraPatch.rejectionReason = "";
    if (nextStageIdx + 1 >= (rec.stages || []).length) {
      nextStatus = "FINAL";
      nextStageIdx = (rec.stages || []).length;
    } else {
      nextStageIdx += 1;
      nextStatus = "ACTIVE";
    }
  } else {
    actionLabel = `Returned (${TIER_LABEL[actor.role] || actor.role})`;
    nextStageIdx = 0;
    nextStatus = "REJECTED";
    extraPatch.rejectionReason = cleanRemarks;
    extraPatch.rejectedBy = actor.name || actor.email || "";
    extraPatch.rejectedAt = nowIso();
  }
  return updateRecord(
    recordId,
    { stageIdx: nextStageIdx, status: nextStatus, ...extraPatch },
    actor,
    actionLabel,
    cleanRemarks || (decision === "APPROVE" ? `Advanced to ${TIER_LABEL[getCurrentStage({ ...rec, stageIdx: nextStageIdx, status: nextStatus })]}` : "")
  );
}

export async function batchAdvanceWorkflow(recordIds = [], decision, remarks, actor) {
  let processed = 0;
  let skipped = 0;
  for (const id of recordIds) {
    try {
      await advanceWorkflow(id, decision, remarks || `Batch ${decision}`, actor);
      processed++;
    } catch {
      skipped++;
    }
  }
  return { processed, skipped };
}

export async function unlockRecord(recordId, remarks, actor) {
  const rec = await getRecord(recordId);
  if (!rec) throw new Error("Record not found.");
  if (actor.role !== "HQ" && actor.role !== "JKN" && actor.role !== "FACILITY_APPROVER") {
    throw new Error("Insufficient authority to unlock record.");
  }
  const cleanRemarks = sanitizeText(remarks || "Reopened for progressive amendment", 400);
  return updateRecord(
    recordId,
    {
      status: "UNLOCKED",
      stageIdx: 0,
      unlockedBy: actor.name || actor.email || "",
      unlockedAt: nowIso()
    },
    actor,
    "Unlocked for Amendment",
    cleanRemarks
  );
}

export async function reevaluateAllRecordFlags(actor, onProgress = null) {
  const [recs, rules] = await Promise.all([
    listRecords(actor),
    listFlagRules(true)
  ]);
  let processed = 0;
  let flagged = 0;
  for (const r of recs) {
    const res = evaluateRulesForRecord(r, rules);
    if (res.isFlagged) flagged++;
    const sameFlag = !!r.isFlagged === res.isFlagged && JSON.stringify(r.flagReasons || []) === JSON.stringify(res.flagReasons);
    if (!sameFlag) {
      await updateDoc(doc(db, "records", r.id), {
        isFlagged: res.isFlagged,
        flagReasons: res.flagReasons
      });
    }
    processed++;
    if (typeof onProgress === "function" && (processed % 10 === 0 || processed === recs.length)) {
      onProgress({ processed, total: recs.length, flagged });
    }
  }
  await writeAuditLog({
    action: "FLAG_RULES_REEVALUATE",
    module: "FORM_ENGINE",
    details: `Re-evaluated ${processed} records; ${flagged} flagged priority`
  }, actor);
  return { processed, flagged };
}

export async function deleteRecord(recordId, actor) {
  const current = await getRecord(recordId);
  if (current && !canDeleteRecord(current, actor)) {
    throw new Error("You are not authorized to delete this record.");
  }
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

export async function listKpiIndicators(actor, year = null, includeInactive = false) {
  const q = year
    ? query(collection(db, "kpi_indicators"), where("year", "==", Number(year)), limit(500))
    : query(collection(db, "kpi_indicators"), limit(600));
  const snap = await getDocs(q);
  let rows = snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((i) => inProgramScope(i, actor));
  if (!includeInactive) {
    rows = rows.filter((i) => (i.status || "Active") === "Active");
  }
  return rows.sort((a, b) => String(a.code || "").localeCompare(String(b.code || "")));
}

export async function saveKpiIndicator(indObj, actor) {
  const yr = Number(indObj.year) || new Date().getFullYear();
  const code = sanitizeText(indObj.code, 40).toUpperCase();
  const id = indObj.id || `kpi-${yr}-${slugify(code)}`;
  const ts = nowIso();
  const payload = {
    id,
    code,
    year: yr,
    programType: sanitizeText(indObj.programType || "HPIA", 40),
    program: sanitizeText(indObj.program || actor?.program || "Medical Programme", 100),
    discipline: sanitizeText(indObj.discipline || "HPIA", 100),
    title: sanitizeText(indObj.title, 500),
    standard: sanitizeText(indObj.standard || "", 120),
    numLabel: sanitizeText(indObj.numLabel || "Numerator", 260),
    denLabel: sanitizeText(indObj.denLabel || "Denominator", 260),
    formula: sanitizeText(indObj.formula || "(N/D)*100", 80),
    target: sanitizeText(indObj.target || "90", 60),
    description: sanitizeText(indObj.description || "", 600),
    perfDirection: indObj.perfDirection === "Lower" ? "Lower" : "Higher",
    xMin: Number.isFinite(Number(indObj.xMin)) ? Number(indObj.xMin) : 0,
    xMax: Number.isFinite(Number(indObj.xMax)) ? Number(indObj.xMax) : 100,
    indexCap: indObj.indexCap === "No" ? "No" : "Yes",
    status: indObj.status === "Inactive" ? "Inactive" : "Active",
    updatedAt: ts,
    updatedBy: actor?.uid || ""
  };
  await setDoc(doc(db, "kpi_indicators", id), payload, { merge: true });
  if (actor) {
    await writeAuditLog({
      action: "KPI_INDICATOR_SAVE",
      module: "KPI",
      recordId: id,
      details: `${payload.code} (${yr} · ${payload.discipline} · ${payload.status})`
    }, actor);
  }
  return payload;
}

export async function deleteKpiIndicator(indId, actor) {
  await deleteDoc(doc(db, "kpi_indicators", indId));
  if (actor) {
    await writeAuditLog({
      action: "KPI_INDICATOR_DELETE",
      module: "KPI",
      recordId: indId,
      details: `Deleted KPI indicator ${indId}`
    }, actor);
  }
}

export async function bulkSaveKpiIndicators(rows = [], actor) {
  let count = 0;
  for (const r of rows) {
    if (!r.code || !r.title) continue;
    await saveKpiIndicator(r, null);
    count++;
  }
  if (actor) {
    await writeAuditLog({
      action: "KPI_INDICATOR_BULK_IMPORT",
      module: "KPI",
      details: `Bulk uploaded ${count} KPI indicator(s)`
    }, actor);
  }
  return count;
}

export async function seedSampleKpiIndicators(actor, year = new Date().getFullYear()) {
  let count = 0;
  for (const s of KPI_DATA.SAMPLE_INDICATORS) {
    await saveKpiIndicator({ ...s, year }, null);
    count++;
  }
  if (actor) {
    await writeAuditLog({
      action: "KPI_SEED_SAMPLES",
      module: "KPI",
      details: `Seeded ${count} starter KPI indicators for ${year}`
    }, actor);
  }
  return count;
}

export async function listKpiEntries(actor, filters = {}) {
  const constraints = buildScopeConstraints(actor);
  if (constraints === null) return [];
  const q = query(collection(db, "kpi_entries"), ...constraints, limit(1000));
  const snap = await getDocs(q);
  let rows = snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((r) => canViewRecord(r, actor));
  if (filters.year) rows = rows.filter((r) => Number(r.year) === Number(filters.year));
  if (filters.period && filters.period !== "ALL") rows = rows.filter((r) => r.period === filters.period);
  if (filters.state && filters.state !== "ALL") rows = rows.filter((r) => r.state === filters.state);
  if (filters.facilityId && filters.facilityId !== "ALL") rows = rows.filter((r) => r.facilityId === filters.facilityId);
  return rows;
}

export async function listApprovedKpiEntriesForBenchmark(actor, year, period) {
  const q = query(
    collection(db, "kpi_entries"),
    where("status", "==", "APPROVED"),
    limit(1500)
  );
  const snap = await getDocs(q);
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((r) =>
      inProgramScope(r, actor) &&
      Number(r.year) === Number(year) &&
      (!period || period === "ALL" || r.period === period)
    );
}

export async function saveKpiEntry(entryInput, actor) {
  const yr = Number(entryInput.year) || new Date().getFullYear();
  const period = sanitizeText(entryInput.period || "Yearly", 30);
  const facId = sanitizeText(entryInput.facilityId || actor?.facilityId || "fac-unknown", 80);
  const indId = sanitizeText(entryInput.indicatorId, 100);
  const id = entryInput.id || `${yr}_${slugify(period)}_${facId}_${slugify(indId)}`;
  const existingSnap = await getDoc(doc(db, "kpi_entries", id));
  const existing = existingSnap.exists() ? existingSnap.data() : null;
  const ts = nowIso();
  const sig = `${actor?.name || actor?.email || "Staff"} (${actor?.email || ""})`;

  const payload = {
    id,
    indicatorId: indId,
    indicatorCode: sanitizeText(entryInput.indicatorCode || "", 40),
    discipline: sanitizeText(entryInput.discipline || "", 100),
    programType: sanitizeText(entryInput.programType || "HPIA", 40),
    program: sanitizeText(entryInput.program || actor?.program || "Medical Programme", 100),
    year: yr,
    period,
    state: sanitizeText(entryInput.state || actor?.state || "", 80),
    pkdId: sanitizeText(entryInput.pkdId || actor?.pkdId || "", 80),
    facilityId: facId,
    facilityName: sanitizeText(entryInput.facilityName || actor?.facilityName || "", 160),
    kpiType: sanitizeText(entryInput.kpiType || "Unassigned", 40),
    numerator: entryInput.numerator ?? "",
    denominator: entryInput.denominator ?? "",
    performance: entryInput.performance ?? "-",
    appliedTarget: entryInput.appliedTarget ?? null,
    siqLink: existing?.isSiqLocked ? existing.siqLink : sanitizeText(entryInput.siqLink || existing?.siqLink || "", 500),
    isSiqLocked: !!existing?.isSiqLocked,
    status: entryInput.asDraft ? "DRAFT" : "PENDING_FACILITY",
    rejectRemarks: "",
    preparedBy: sig,
    preparedAt: ts,
    facilityVerifiedBy: "",
    facilityVerifiedAt: "",
    jknVerifiedBy: "",
    jknVerifiedAt: "",
    hqApprovedBy: "",
    hqApprovedAt: "",
    updatedAt: ts,
    createdAt: existing?.createdAt || ts,
    createdBy: existing?.createdBy || actor?.uid || ""
  };

  await setDoc(doc(db, "kpi_entries", id), payload, { merge: true });
  await writeAuditLog({
    action: entryInput.asDraft ? "KPI_DRAFT_SAVE" : "KPI_ENTRY_SUBMIT",
    module: "KPI",
    recordId: id,
    ref: payload.indicatorCode,
    state: payload.state,
    facilityId: payload.facilityId,
    facilityName: payload.facilityName,
    details: `${payload.indicatorCode} (${yr} ${period}): N=${payload.numerator}, D=${payload.denominator}, Score=${payload.performance}`
  }, actor);
  return payload;
}

export async function saveKpiSiqLink(entryId, siqLink, actor) {
  const snap = await getDoc(doc(db, "kpi_entries", entryId));
  if (!snap.exists()) throw new Error("Submit performance data first before saving an SIQ link.");
  const cur = snap.data();
  if (cur.isSiqLocked) throw new Error("This SIQ link is permanently locked.");
  const cleanUrl = sanitizeText(siqLink, 500);
  await updateDoc(doc(db, "kpi_entries", entryId), { siqLink: cleanUrl, updatedAt: nowIso() });
  await writeAuditLog({
    action: "KPI_SIQ_UPDATE",
    module: "KPI",
    recordId: entryId,
    ref: cur.indicatorCode,
    state: cur.state,
    facilityId: cur.facilityId,
    facilityName: cur.facilityName,
    details: `Updated decoupled SIQ link for ${cur.indicatorCode}`
  }, actor);
  return { ...cur, siqLink: cleanUrl };
}

export async function lockKpiSiqLink(entryId, actor) {
  const snap = await getDoc(doc(db, "kpi_entries", entryId));
  if (!snap.exists()) throw new Error("KPI entry not found.");
  const cur = snap.data();
  await updateDoc(doc(db, "kpi_entries", entryId), { isSiqLocked: true, updatedAt: nowIso() });
  await writeAuditLog({
    action: "KPI_SIQ_LOCK",
    module: "KPI",
    recordId: entryId,
    ref: cur.indicatorCode,
    state: cur.state,
    facilityId: cur.facilityId,
    facilityName: cur.facilityName,
    details: `Permanently locked SIQ link for ${cur.indicatorCode}`
  }, actor);
  return { ...cur, isSiqLocked: true };
}

export async function advanceKpiEntry(entryId, decision, remarks, actor) {
  const snap = await getDoc(doc(db, "kpi_entries", entryId));
  if (!snap.exists()) throw new Error("KPI entry not found.");
  const cur = snap.data();
  const ts = nowIso();
  const sig = `${actor?.name || actor?.email || "Officer"} (${actor?.email || ""})`;
  const cleanRemarks = sanitizeText(remarks, 500);

  if (decision === "REJECT") {
    if (!cleanRemarks) throw new Error("Rejection remarks are required.");
    const patch = { status: "REJECTED", rejectRemarks: cleanRemarks, updatedAt: ts };
    await updateDoc(doc(db, "kpi_entries", entryId), patch);
    await writeAuditLog({
      action: "KPI_REJECT",
      module: "KPI",
      recordId: entryId,
      ref: cur.indicatorCode,
      state: cur.state,
      facilityId: cur.facilityId,
      facilityName: cur.facilityName,
      details: cleanRemarks
    }, actor);
    return { ...cur, ...patch };
  }

  const settings = await getSystemSettings();
  const directList = (settings.directHqFacilities || DIRECT_HQ_FACILITIES).map((x) => x.toLowerCase());
  const isDirectHq = directList.some((d) => String(cur.facilityName || "").toLowerCase().includes(d));
  const patch = { updatedAt: ts, rejectRemarks: "" };

  if (actor.role === "FACILITY_APPROVER" && cur.status === "PENDING_FACILITY") {
    patch.status = isDirectHq ? "VERIFIED" : "PENDING_JKN";
    patch.facilityVerifiedBy = sig;
    patch.facilityVerifiedAt = ts;
  } else if (actor.role === "PKD" && cur.status === "PENDING_FACILITY") {
    patch.status = "PENDING_JKN";
    patch.facilityVerifiedBy = sig;
    patch.facilityVerifiedAt = ts;
  } else if (actor.role === "JKN" && (cur.status === "PENDING_JKN" || (cur.status === "PENDING_FACILITY" && cur.facilityId === actor.facilityId))) {
    patch.status = "VERIFIED";
    if (!cur.facilityVerifiedBy) {
      patch.facilityVerifiedBy = sig;
      patch.facilityVerifiedAt = ts;
    }
    patch.jknVerifiedBy = sig;
    patch.jknVerifiedAt = ts;
  } else if (actor.role === "HQ" && ["VERIFIED", "PENDING_JKN", "PENDING_FACILITY"].includes(cur.status)) {
    patch.status = "APPROVED";
    patch.hqApprovedBy = sig;
    patch.hqApprovedAt = ts;
  } else {
    throw new Error(`Cannot approve KPI entry in status "${cur.status}" with role ${actor.role}.`);
  }

  await updateDoc(doc(db, "kpi_entries", entryId), patch);
  await writeAuditLog({
    action: `KPI_${patch.status}`,
    module: "KPI",
    recordId: entryId,
    ref: cur.indicatorCode,
    state: cur.state,
    facilityId: cur.facilityId,
    facilityName: cur.facilityName,
    details: `${cur.indicatorCode} moved to ${patch.status}`
  }, actor);
  return { ...cur, ...patch };
}

export async function batchAdvanceKpiEntries(entryIds = [], decision, remarks, actor) {
  let processed = 0;
  let skipped = 0;
  for (const id of entryIds) {
    try {
      await advanceKpiEntry(id, decision, remarks || `Batch ${decision}`, actor);
      processed++;
    } catch {
      skipped++;
    }
  }
  return { processed, skipped };
}

export async function unlockKpiEntry(entryId, remarks, actor) {
  if (actor.role !== "HQ") throw new Error("Only HQ Administrators can unlock approved KPI entries.");
  const snap = await getDoc(doc(db, "kpi_entries", entryId));
  if (!snap.exists()) throw new Error("KPI entry not found.");
  const cur = snap.data();
  const patch = {
    status: "VERIFIED",
    hqApprovedBy: "",
    hqApprovedAt: "",
    updatedAt: nowIso()
  };
  await updateDoc(doc(db, "kpi_entries", entryId), patch);
  await writeAuditLog({
    action: "KPI_UNLOCK",
    module: "KPI",
    recordId: entryId,
    ref: cur.indicatorCode,
    state: cur.state,
    facilityId: cur.facilityId,
    facilityName: cur.facilityName,
    details: sanitizeText(remarks || "Unlocked approved KPI entry back to VERIFIED", 300)
  }, actor);
  return { ...cur, ...patch };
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
    program: sanitizeText(defObj.program || actor?.program || "Medical Programme", 100),
    category: sanitizeText(defObj.category || "Published Surveillances", 80),
    version: sanitizeText(defObj.version || "1.0", 20),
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

  const catId = `form-mod-${id}`;
  await setDoc(doc(db, "surveillance_catalog", catId), {
    id: catId,
    moduleKey: "CUSTOM",
    customFormId: id,
    name: payload.name,
    shortName: payload.name,
    subtitle: payload.description || "Published surveillance instrument",
    category: payload.category,
    kind: "CUSTOM",
    applicablePrograms: [payload.program || "ALL"],
    program: payload.program || "ALL",
    active: payload.active,
    isPublic: payload.isPublic,
    version: payload.version,
    order: Number.isFinite(Number(defObj.catalogOrder)) ? Number(defObj.catalogOrder) : 100,
    updatedAt: ts,
    updatedBy: actor?.uid || ""
  }, { merge: true });
  catalogCache = null;

  if (actor) {
    await writeAuditLog({
      action: defObj.id ? "FORM_ENGINE_UPDATE" : "FORM_ENGINE_PUBLISH",
      module: "FORM_ENGINE",
      recordId: id,
      details: `${payload.name} v${payload.version} (${payload.fields.length} elements · ${payload.isPublic ? "Public" : "Internal"})`
    }, actor);
  }
  return payload;
}

export async function cloneFormDefinition(formId, newVersion, actor) {
  const src = await getFormDefinition(formId);
  if (!src) throw new Error("Source form not found.");
  const clone = {
    ...src,
    id: "",
    name: `${src.name} (v${newVersion || "2.0"})`,
    version: sanitizeText(newVersion || "2.0", 20),
    createdAt: ""
  };
  return saveFormDefinition(clone, actor);
}

export async function deleteFormDefinition(formId, actor) {
  await deleteDoc(doc(db, "form_definitions", formId));
  try {
    await deleteDoc(doc(db, "surveillance_catalog", `form-mod-${formId}`));
  } catch {
    void 0;
  }
  catalogCache = null;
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
  const diff = (entry.before || entry.after) ? buildJsonDiff(entry.before, entry.after) : [];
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
    program: sanitizeText(entry.program || actor?.program || "", 100),
    details: sanitizeText(entry.details || "", 500),
    before: entry.before || null,
    after: entry.after || null,
    diff,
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

export async function listAuditLogs(actor, maxCount = 250) {
  const constraints = buildScopeConstraints(actor);
  if (constraints === null) return [];
  const q = query(collection(db, "audit_logs"), ...constraints, limit(maxCount));
  const snap = await getDocs(q);
  const rows = snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((l) => inProgramScope(l, actor));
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

export async function executeOfflineQueueItem(item, actor) {
  const kind = item.kind || "RECORD_CREATE";
  const p = item.payloadData || {};
  if (kind === "RECORD_CREATE") {
    return createRecord(p, actor);
  }
  if (kind === "RECORD_UPDATE") {
    return updateRecord(p.recordId, p.patch || {}, actor, p.auditAction || "OFFLINE_SYNC_UPDATE", p.remarks || "Synced from offline device queue");
  }
  if (kind === "KPI_ENTRY_SAVE") {
    return saveKpiEntry(p, actor);
  }
  if (kind === "MDRO_DENOM_SAVE") {
    return saveMdroDenominator(p, actor);
  }
  throw new Error(`Unsupported offline action kind: ${kind}`);
}
