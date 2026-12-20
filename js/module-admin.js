import {
  provisionAuthAccount,
  checkFirebaseHealth,
  firebaseConfig
} from "../api/firebase-config.js";
import {
  listUsers,
  saveUserProfile,
  deleteUserProfile,
  listPendingRegistrations,
  updatePendingRegistration,
  listFacilities,
  saveFacility,
  bulkSaveFacilities,
  deleteFacility,
  listWorkflows,
  saveWorkflow,
  initializeDefaultWorkflows,
  listIntegrations,
  saveIntegration,
  listAuditLogs,
  writeAuditLog,
  getSystemSettings,
  saveSystemSettings,
  listRecords,
  listFormDefinitions,
  listFlagRules,
  listKpiIndicators
} from "../api/db.js";
import {
  esc,
  sanitizeText,
  canManageUserTarget,
  isSuperAdmin,
  isProgrammeHQ,
  TIER_LABEL
} from "../api/security.js";
import {
  getSampleFhirPayload,
  ingestFhirToMdro,
  dispatchWebhook,
  toCsv,
  downloadCsv,
  downloadFacilityTemplate,
  parseAndValidateFacilityExcel,
  downloadUserTemplate,
  parseAndValidateUserExcel,
  exportUsersDatabaseCsv
} from "../api/integrations.js";
import {
  STATES,
  STATE_ZONES,
  PROGRAMS,
  FACILITY_TYPES,
  KPI_FACILITY_TYPES,
  inferKpiFacilityType,
  INITIATIVES,
  KPI_DATA,
  DEFAULT_WORKFLOWS,
  DIRECT_HQ_FACILITIES
} from "./master-data.js";
import {
  showToast,
  showConfirm,
  openModal,
  closeModal,
  updateNavBadges,
  formatDateTime
} from "./auth-guard.js";

const WORKFLOW_STAGES = [
  { code: "FACILITY_APPROVER", label: "Facility Approver", locked: false },
  { code: "PKD", label: "PKD / District", locked: false },
  { code: "JKN", label: "JKN / State", locked: false },
  { code: "HQ", label: "MoH HQ", locked: true },
  { code: "COMMITTEE", label: "Committee", locked: false }
];

const adm = {
  user: null,
  users: [],
  pending: [],
  facilities: [],
  workflows: {},
  integrations: [],
  auditLogs: [],
  settings: null,
  editingUserUid: null,
  editingFacId: null,
  bulkUserRows: [],
  bulkFacRows: []
};

function getEl(id) {
  return document.getElementById(id);
}

function gv(id) {
  return getEl(id)?.value ?? "";
}

function setVal(id, val) {
  const el = getEl(id);
  if (el && val !== undefined && val !== null) el.value = val;
}

function isSuper() {
  return isSuperAdmin(adm.user);
}

function isHqAny() {
  return adm.user?.role === "HQ";
}

function getManageableRoles() {
  if (isSuper()) {
    return ["FACILITY_PIC", "FACILITY_APPROVER", "PKD", "JKN", "HQ", "COMMITTEE"];
  }
  if (isProgrammeHQ(adm.user)) {
    return ["FACILITY_PIC", "FACILITY_APPROVER", "PKD", "JKN", "HQ", "COMMITTEE"];
  }
  if (adm.user?.role === "JKN") {
    return ["FACILITY_PIC", "FACILITY_APPROVER", "PKD", "JKN"];
  }
  if (adm.user?.role === "PKD") {
    return ["FACILITY_PIC", "FACILITY_APPROVER"];
  }
  return ["FACILITY_PIC"];
}

function getScopedFacilities() {
  if (isHqAny()) return adm.facilities;
  if (adm.user.role === "JKN" || adm.user.role === "PKD") {
    const st = adm.facilities.filter((f) => f.state === adm.user.state);
    return st.length ? st : adm.facilities;
  }
  const own = adm.facilities.filter((f) => f.id === adm.user.facilityId || f.name === adm.user.facilityName);
  return own.length ? own : adm.facilities;
}

function renderAdminKpis() {
  const pendingCount = adm.pending.filter((p) => p.status === "PENDING").length;
  const activeUsers = adm.users.filter((u) => u.status === "ACTIVE").length;
  const pkdCount = adm.facilities.filter((f) => f.type === "District Health Office (PKD)" || f.type === "District Dental Office (PKPD)").length;
  const jknCount = adm.facilities.filter((f) => f.type === "State Health Department (JKN)").length;
  const regOpen = adm.settings?.registrationOpen !== false;
  const maintOn = !!adm.settings?.maintenanceMode;

  updateNavBadges({ adminCount: pendingCount });

  getEl("adm-kpi-grid").innerHTML = [
    ["Pending Approvals", pendingCount, "Staff & facility requests awaiting action", pendingCount ? "crimson" : "emerald"],
    ["Active Authorized Staff", activeUsers, `${adm.users.length} total profiles in scope`, ""],
    ["Registered Facilities", adm.facilities.length, `${jknCount} JKN · ${pkdCount} PKD · Hospitals & Clinics`, "brass"],
    ["Platform Gate Status", maintOn ? "MAINTENANCE" : (regOpen ? "LIVE · REG OPEN" : "LIVE · REG CLOSED"), `${adm.auditLogs.length} audit events loaded`, maintOn ? "crimson" : "violet"]
  ].map(([lbl, val, sub, cls]) => `
    <div class="kpi-card ${cls}">
      <div class="kpi-label">${esc(lbl)}</div>
      <div class="kpi-val" style="${typeof val === "string" && val.length > 8 ? "font-size:1.15rem;margin-top:0.55rem;" : ""}">${esc(val)}</div>
      <div class="kpi-sub">${esc(sub)}</div>
    </div>`).join("");
}

function renderPendingQueue() {
  const root = getEl("adm-pending-list");
  const pendingRows = adm.pending.filter((p) => p.status === "PENDING");
  getEl("adm-pending-pill").textContent = `${pendingRows.length} Pending`;

  if (!pendingRows.length) {
    root.innerHTML = `<div class="empty-state" style="padding:1.5rem;">No pending staff or facility registration requests in your scope.</div>`;
    return;
  }

  root.innerHTML = pendingRows.map((p) => {
    const isFac = p.type === "FACILITY";
    const allowed = isFac
      ? (isHqAny() || (adm.user.role === "JKN" && p.state === adm.user.state))
      : canManageUserTarget(adm.user, p);

    return `
      <div class="card-sub" style="padding:0.85rem;display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;">
        <div style="min-width:0;flex:1;">
          <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;">
            <span class="tag ${isFac ? "tag-brass" : "tag-accent"}">${isFac ? "FACILITY REQUEST" : "STAFF ACCOUNT"}</span>
            <strong style="font-size:0.86rem;">${esc(p.name)}</strong>
            ${isFac
              ? `<span class="tag tag-neutral font-mono">${esc(p.code)}</span>`
              : `<span class="tag tag-violet">${esc(TIER_LABEL[p.role] || p.role)}</span>`}
            ${p.program ? `<span class="tag tag-neutral">${esc(p.program)}</span>` : ""}
          </div>
          <div class="hint" style="margin-top:0.25rem;">
            ${isFac
              ? `${esc(p.facilityType)} (${esc(p.kpiType || inferKpiFacilityType(p.facilityType))}) · ${esc(p.state)} · Requested by ${esc(p.requesterName || "")} (${esc(p.requesterEmail || "")})`
              : `${esc(p.email)} · ${esc(p.designation || "")} · ${esc(p.facilityName || "")} (${esc(p.state || "")})`}
          </div>
          ${!isFac && Array.isArray(p.initiatives) && p.initiatives.length
            ? `<div style="margin-top:0.25rem;font-size:0.7rem;color:var(--muted);">Initiatives: ${esc(p.initiatives.join(", "))}</div>`
            : ""}
        </div>
        <div style="display:flex;gap:0.35rem;align-items:center;">
          ${allowed ? `
            <button type="button" class="btn btn-ok btn-xs" data-reg-approve="${esc(p.id)}">Approve</button>
            <button type="button" class="btn btn-danger btn-xs" data-reg-reject="${esc(p.id)}">Reject</button>
          ` : `<span class="tag tag-crimson">Outside Authority Tier</span>`}
        </div>
      </div>`;
  }).join("");

  root.querySelectorAll("[data-reg-approve]").forEach((btn) => {
    btn.addEventListener("click", () => processRegistration(btn.dataset.regApprove, "APPROVED"));
  });
  root.querySelectorAll("[data-reg-reject]").forEach((btn) => {
    btn.addEventListener("click", () => processRegistration(btn.dataset.regReject, "REJECTED"));
  });
}

async function processRegistration(regId, decision) {
  const reg = adm.pending.find((p) => p.id === regId);
  if (!reg) return;

  try {
    if (decision === "APPROVED") {
      if (reg.type === "FACILITY") {
        await saveFacility({
          code: reg.code,
          name: reg.name,
          type: reg.facilityType || "Health Clinic (KK)",
          kpiType: reg.kpiType || inferKpiFacilityType(reg.facilityType),
          state: reg.state,
          zone: reg.zone || STATE_ZONES[reg.state] || "Central Zone Hospital",
          program: reg.program || "Public Health Programme",
          pkdId: reg.pkdId || "",
          active: true
        }, adm.user);
      } else if (reg.targetUid) {
        await saveUserProfile(reg.targetUid, {
          name: reg.name,
          email: reg.email,
          designation: reg.designation || "",
          phone: reg.phone || "",
          role: reg.role,
          tenantScope: reg.role === "HQ" ? (reg.tenantScope || "PROGRAM") : "PROGRAM",
          status: "ACTIVE",
          state: reg.state,
          pkdId: reg.pkdId || "",
          facilityId: reg.facilityId || "",
          facilityName: reg.facilityName || "",
          program: reg.program || "Medical Programme",
          disciplines: Array.isArray(reg.disciplines) && reg.disciplines.length ? reg.disciplines : ["HPIA"],
          initiatives: reg.initiatives || ["IR 3.0 & RCA²"]
        }, adm.user);
      }
    } else if (reg.type === "USER" && reg.targetUid) {
      await saveUserProfile(reg.targetUid, { status: "REJECTED" }, adm.user);
    }

    await updatePendingRegistration(regId, {
      status: decision,
      state: reg.state || "",
      facilityId: reg.facilityId || "",
      facilityName: reg.facilityName || reg.name || "",
      remarks: `${decision} by ${adm.user.name}`
    }, adm.user);

    await refreshAllAdminData();
    showToast(
      decision === "APPROVED"
        ? `Approved ${reg.type === "FACILITY" ? "facility" : "staff account"}: ${reg.name}`
        : `Rejected request: ${reg.name}`,
      decision === "APPROVED" ? "ok" : "warn"
    );
  } catch (err) {
    showToast(err?.message || "Failed to process registration.", "err");
  }
}

function renderUsersTable() {
  const q = gv("adm-user-search").toLowerCase();
  const fState = gv("adm-user-state-flt");
  const fProg = gv("adm-user-prog-flt");
  const fRole = gv("adm-user-role-flt");
  const fStatus = gv("adm-user-status-flt");

  let rows = [...adm.users];
  if (fState) rows = rows.filter((u) => u.state === fState);
  if (fProg) rows = rows.filter((u) => u.program === fProg);
  if (fRole) rows = rows.filter((u) => u.role === fRole);
  if (fStatus) rows = rows.filter((u) => u.status === fStatus);
  if (q) {
    rows = rows.filter((u) => {
      const hay = `${u.name || ""} ${u.email || ""} ${u.facilityName || ""} ${u.state || ""} ${u.designation || ""} ${(u.disciplines || []).join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }

  getEl("adm-users-pill").textContent = `${rows.length} User${rows.length !== 1 ? "s" : ""}`;
  const tbody = getEl("adm-users-tbody");

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">No user profiles match the current filter.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.map((u) => {
    const canEdit = canManageUserTarget(adm.user, u) && u.uid !== adm.user.uid;
    const stCls = u.status === "ACTIVE" ? "tag-emerald" : u.status === "PENDING" ? "tag-brass" : "tag-crimson";
    const isSuperTarget = u.role === "HQ" && (u.tenantScope || "ALL") === "ALL";
    const roleDisp = isSuperTarget ? "Superadmin (HQ)" : (TIER_LABEL[u.role] || u.role);

    return `
      <tr>
        <td>
          <div style="font-weight:700;">${esc(u.name || "—")}${u.uid === adm.user.uid ? ` <span class="tag tag-accent">You</span>` : ""}</div>
          <div class="font-mono" style="font-size:0.7rem;color:var(--muted);">${esc(u.email || "—")}</div>
          <div style="font-size:0.7rem;color:var(--dim);">${esc(u.designation || "")}</div>
        </td>
        <td>
          <span class="tag ${isSuperTarget ? "tag-crimson" : "tag-violet"}">${esc(roleDisp)}</span>
          <div style="font-size:0.68rem;color:var(--muted);margin-top:0.2rem;">${esc(isSuperTarget ? "All Programmes" : (u.program || "Medical Programme"))}</div>
        </td>
        <td>
          <div style="font-weight:600;font-size:0.78rem;">${esc(u.facilityName || "—")}</div>
          <div style="font-size:0.72rem;color:var(--muted);">${esc(u.state || "National")}</div>
        </td>
        <td style="max-width:14rem;font-size:0.7rem;color:var(--muted);">
          <div><strong>KPI:</strong> ${esc((u.disciplines || []).slice(0, 4).join(", ") || "HPIA")}${(u.disciplines || []).length > 4 ? ` +${u.disciplines.length - 4}` : ""}</div>
          <div>${esc((u.initiatives || []).slice(0, 3).join(", ") || "—")}</div>
        </td>
        <td><span class="tag ${stCls}">${esc(u.status || "PENDING")}</span></td>
        <td class="text-right" style="white-space:nowrap;">
          ${canEdit ? `<button type="button" class="btn btn-xs" data-u-edit="${esc(u.uid)}">Manage</button>` : `<span class="hint" style="margin:0;">Read-Only</span>`}
          ${isHqAny() && canEdit ? `<button type="button" class="btn btn-danger btn-xs" data-u-del="${esc(u.uid)}">Remove</button>` : ""}
        </td>
      </tr>`;
  }).join("");

  tbody.querySelectorAll("[data-u-edit]").forEach((btn) => {
    btn.addEventListener("click", () => openUserModal(btn.dataset.uEdit));
  });
  tbody.querySelectorAll("[data-u-del]").forEach((btn) => {
    btn.addEventListener("click", () => handleDeleteUser(btn.dataset.uDel));
  });
}

function populateUserModalControls(targetUser = null) {
  const roles = getManageableRoles();
  const roleSel = getEl("um-role");
  roleSel.innerHTML = roles.map((r) => `<option value="${r}">${esc(TIER_LABEL[r] || r)}</option>`).join("");

  const scoped = getScopedFacilities();
  const statesAvail = isHqAny() ? STATES : [...new Set(scoped.map((f) => f.state))];
  const stSel = getEl("um-state");
  stSel.innerHTML = statesAvail.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");

  const progsAvail = isSuper() ? PROGRAMS : [adm.user.program || PROGRAMS[0]];
  getEl("um-program").innerHTML = progsAvail.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");

  const initSet = new Set(targetUser?.initiatives || ["IR 3.0 & RCA²", "MDRO 2.0 Surveillance", "MyMedical KPI (HPIA & CliSQi)"]);
  getEl("um-initiatives").innerHTML = INITIATIVES.map((init) => `
    <label class="check-opt card-sub" style="padding:0.36rem 0.55rem;">
      <input type="checkbox" class="um-init-cb" value="${esc(init)}" ${initSet.has(init) ? "checked" : ""}>
      <span style="font-size:0.72rem;">${esc(init)}</span>
    </label>`).join("");

  if (targetUser) {
    if (roles.includes(targetUser.role)) roleSel.value = targetUser.role;
    if (statesAvail.includes(targetUser.state)) stSel.value = targetUser.state;
    setVal("um-program", targetUser.program || progsAvail[0]);
    setVal("um-tenant-scope", targetUser.tenantScope || (targetUser.role === "HQ" ? "ALL" : "PROGRAM"));
    setVal("um-disciplines", Array.isArray(targetUser.disciplines) ? targetUser.disciplines.join(", ") : "HPIA");
  } else {
    if (statesAvail.includes(adm.user.state)) stSel.value = adm.user.state;
    setVal("um-tenant-scope", "PROGRAM");
    setVal("um-disciplines", "HPIA");
  }

  syncTenantScopeField();
  filterUserModalFacilities(targetUser?.facilityId || "");
}

function syncTenantScopeField() {
  const showScope = isSuper() && gv("um-role") === "HQ";
  getEl("um-tenant-wrap").classList.toggle("hidden", !showScope);
  if (!showScope) setVal("um-tenant-scope", "PROGRAM");
}

function filterUserModalFacilities(selectedFacId = "") {
  const st = gv("um-state");
  const scoped = getScopedFacilities().filter((f) => !st || f.state === st);
  const list = scoped.length ? scoped : getScopedFacilities();
  const sel = getEl("um-facility");
  sel.innerHTML = list.map((f) => `<option value="${esc(f.id)}">${esc(f.name)} (${esc(f.type)})</option>`).join("");
  if (selectedFacId && list.some((f) => f.id === selectedFacId)) sel.value = selectedFacId;
}

function openUserModal(uid = null) {
  adm.editingUserUid = uid;
  const target = uid ? adm.users.find((u) => u.uid === uid) : null;
  getEl("um-title").textContent = target ? `Manage User — ${target.name}` : "Provision New Staff Account";
  getEl("um-password-wrap").classList.toggle("hidden", !!target);
  getEl("um-email").disabled = !!target;
  getEl("um-status-wrap").classList.toggle("hidden", !target);

  setVal("um-name", target?.name || "");
  setVal("um-email", target?.email || "");
  setVal("um-password", "");
  setVal("um-desig", target?.designation || "");
  setVal("um-phone", target?.phone || "");
  setVal("um-status", target?.status || "ACTIVE");

  populateUserModalControls(target);
  openModal("modal-user-editor");
}

async function handleSaveUserModal(e) {
  e.preventDefault();
  const btn = getEl("um-btn-save");
  const name = sanitizeText(gv("um-name"), 140);
  const email = sanitizeText(gv("um-email"), 160).toLowerCase();
  const password = gv("um-password");
  const designation = sanitizeText(gv("um-desig"), 120);
  const phone = sanitizeText(gv("um-phone"), 40);
  const role = gv("um-role");
  const tenantScope = isSuper() && role === "HQ" ? (gv("um-tenant-scope") || "PROGRAM") : "PROGRAM";
  const state = gv("um-state");
  const program = isSuper() ? gv("um-program") : (adm.user.program || gv("um-program"));
  const status = adm.editingUserUid ? gv("um-status") : "ACTIVE";
  const facId = gv("um-facility");
  const facObj = adm.facilities.find((f) => f.id === facId);
  const disciplines = gv("um-disciplines").split(",").map((s) => s.trim()).filter(Boolean);
  const initiatives = Array.from(document.querySelectorAll(".um-init-cb:checked")).map((c) => c.value);

  if (!name || !email || !facObj) {
    showToast("Complete all required user fields.", "warn");
    return;
  }

  btn.disabled = true;
  btn.textContent = "Saving...";

  try {
    let targetUid = adm.editingUserUid;
    if (!targetUid) {
      if (!password || password.length < 8) {
        showToast("Initial password must be at least 8 characters.", "warn");
        return;
      }
      const prov = await provisionAuthAccount(email, password);
      if (!prov.ok) {
        showToast(prov.message || "Failed to provision Firebase Auth account.", "err");
        return;
      }
      targetUid = prov.uid;
    }

    await saveUserProfile(targetUid, {
      name,
      email,
      designation,
      phone,
      role,
      tenantScope,
      status,
      state: role === "HQ" || role === "COMMITTEE" ? "WP Kuala Lumpur & Putrajaya" : state,
      pkdId: facObj.pkdId || (facObj.type === "District Health Office (PKD)" ? facObj.id : ""),
      facilityId: facObj.id,
      facilityName: facObj.name,
      program,
      disciplines: disciplines.length ? disciplines : ["HPIA"],
      initiatives: initiatives.length ? initiatives : ["IR 3.0 & RCA²"]
    }, adm.user);

    closeModal("modal-user-editor");
    await refreshAllAdminData();
    showToast(adm.editingUserUid ? `Updated profile for ${name}.` : `Provisioned active account for ${name}.`, "ok");
  } catch (err) {
    showToast(err?.message || "Failed to save user profile.", "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Save User Profile";
  }
}

async function handleDeleteUser(uid) {
  if (!isHqAny()) return;
  const target = adm.users.find((u) => u.uid === uid);
  if (!target) return;
  const ok = await showConfirm({
    title: "Remove User Profile?",
    message: `Remove RBAC access profile for ${target.name} (${target.email})? They will immediately lose system access.`,
    confirmText: "Remove Profile",
    variant: "danger"
  });
  if (!ok) return;
  try {
    await deleteUserProfile(uid, adm.user);
    await refreshAllAdminData();
    showToast(`Removed user profile for ${target.email}.`, "ok");
  } catch (err) {
    showToast(err?.message || "Delete failed.", "err");
  }
}

function openBulkUserModal() {
  adm.bulkUserRows = [];
  getEl("bu-file").value = "";
  getEl("bu-preview-wrap").classList.add("hidden");
  getEl("bu-result-box").classList.add("hidden");
  getEl("bu-progress-wrap").classList.add("hidden");
  openModal("modal-bulk-users");
}

async function handleBulkUserFile(file) {
  if (!file) return;
  try {
    adm.bulkUserRows = await parseAndValidateUserExcel(file, getScopedFacilities(), getManageableRoles(), adm.user);
    const valid = adm.bulkUserRows.filter((r) => r.valid);
    const invalid = adm.bulkUserRows.length - valid.length;
    getEl("bu-preview-wrap").classList.remove("hidden");
    getEl("bu-result-box").classList.add("hidden");
    getEl("bu-summary").innerHTML = `<span style="color:var(--emerald);">${valid.length} valid</span> · <span style="color:var(--crimson);">${invalid} invalid</span> (Existing emails update profile; new emails provision Auth accounts)`;
    getEl("bu-btn-commit").disabled = valid.length === 0;
    getEl("bu-tbody").innerHTML = adm.bulkUserRows.slice(0, 80).map((b) => {
      const n = b.normalized;
      return `
        <tr>
          <td class="font-mono">${b.rowNum}</td>
          <td><span class="tag ${b.valid ? "tag-emerald" : "tag-crimson"}">${b.valid ? "READY" : "ERROR"}</span></td>
          <td><div style="font-weight:700;">${esc(n.name || "—")}</div><div class="font-mono" style="font-size:0.7rem;color:var(--muted);">${esc(n.email)}</div></td>
          <td><span class="tag tag-violet">${esc(n.role)}</span><div style="font-size:0.68rem;color:var(--muted);">${esc(n.program)}</div></td>
          <td style="font-size:0.74rem;">${esc(n.facilityName || n.state)}</td>
          <td style="font-size:0.72rem;color:${b.valid ? "var(--emerald)" : "var(--crimson)"};">${b.valid ? "Validated" : esc(b.errors.join("; "))}</td>
        </tr>`;
    }).join("");
  } catch (err) {
    showToast(err?.message || "Failed to parse user spreadsheet.", "err");
  } finally {
    getEl("bu-file").value = "";
  }
}

async function commitBulkUsers() {
  const valid = adm.bulkUserRows.filter((r) => r.valid);
  if (!valid.length) return;
  const defPass = gv("bu-default-pass").trim();
  if (defPass.length < 8) {
    return showToast("Default temporary password must be at least 8 characters.", "warn");
  }

  const btn = getEl("bu-btn-commit");
  btn.disabled = true;
  getEl("bu-progress-wrap").classList.remove("hidden");

  const existingByEmail = new Map(adm.users.map((u) => [String(u.email || "").toLowerCase(), u]));
  let created = 0;
  let updated = 0;
  let failed = 0;
  const errNotes = [];

  for (let i = 0; i < valid.length; i++) {
    const n = valid[i].normalized;
    const pct = Math.round(((i + 1) / valid.length) * 100);
    getEl("bu-progress-bar").style.width = `${pct}%`;
    getEl("bu-progress-txt").textContent = `Processing ${i + 1} / ${valid.length} (${n.email})...`;

    try {
      const existing = existingByEmail.get(n.email);
      let targetUid = existing?.uid || "";

      if (!targetUid) {
        const prov = await provisionAuthAccount(n.email, n.password || defPass);
        if (!prov.ok) {
          failed++;
          errNotes.push(`Row ${valid[i].rowNum} (${n.email}): ${prov.message}`);
          continue;
        }
        targetUid = prov.uid;
        created++;
      } else {
        updated++;
      }

      const tenantScope = isSuper() && n.role === "HQ" ? n.tenantScope : "PROGRAM";
      await saveUserProfile(targetUid, {
        name: n.name,
        email: n.email,
        designation: n.designation,
        phone: n.phone,
        role: n.role,
        tenantScope,
        status: n.status,
        state: n.role === "HQ" || n.role === "COMMITTEE" ? "WP Kuala Lumpur & Putrajaya" : n.state,
        pkdId: n.pkdId,
        facilityId: n.facilityId,
        facilityName: n.facilityName,
        program: isSuper() ? n.program : (adm.user.program || n.program),
        disciplines: n.disciplines,
        initiatives: existing?.initiatives || ["IR 3.0 & RCA²", "MyMedical KPI (HPIA & CliSQi)"]
      }, null);
    } catch (err) {
      failed++;
      errNotes.push(`Row ${valid[i].rowNum} (${n.email}): ${err?.message || "Write error"}`);
    }
  }

  await writeAuditLog({
    action: "USER_BULK_IMPORT",
    module: "ADMIN",
    details: `Bulk user import: ${created} created, ${updated} updated, ${failed} failed`
  }, adm.user);

  btn.disabled = false;
  await refreshAllAdminData();

  const resBox = getEl("bu-result-box");
  resBox.className = `alert ${failed ? "warn" : "ok"}`;
  resBox.innerHTML = `<div><strong>Import Finished:</strong> ${created} new account(s) provisioned, ${updated} existing profile(s) updated, ${failed} failed.${errNotes.length ? `<div class="hint" style="margin-top:0.35rem;max-height:6rem;overflow-y:auto;">${errNotes.slice(0, 15).map(esc).join("<br>")}</div>` : ""}</div>`;
  showToast(`Bulk user import complete (${created} new, ${updated} updated).`, failed ? "warn" : "ok");
}

function renderWorkflowsPanel() {
  const root = getEl("adm-wf-grid");
  const canEdit = isHqAny();
  const keys = Object.keys(DEFAULT_WORKFLOWS);

  root.innerHTML = keys.map((modId) => {
    const wf = adm.workflows[modId] || DEFAULT_WORKFLOWS[modId];
    const hSet = new Set(wf.hospitalStages || []);
    hSet.add("HQ");
    const pSet = new Set(wf.primaryCareStages || []);
    pSet.add("HQ");

    const buildTrack = (kind, activeSet) => WORKFLOW_STAGES.map((node, idx) => {
      const on = activeSet.has(node.code);
      const cls = node.locked ? "wf-node locked" : on ? "wf-node enabled" : "wf-node";
      return `
        <button type="button" class="${cls}" data-wf-mod="${modId}" data-wf-kind="${kind}" data-wf-code="${node.code}" ${node.locked || !canEdit ? "disabled" : ""}>
          <span>${on ? "✓" : "+"}</span><span>${esc(node.label)}</span>
        </button>
        ${idx < WORKFLOW_STAGES.length - 1 ? `<span class="wf-arrow">→</span>` : ""}`;
    }).join("");

    return `
      <div class="card card-pad" style="display:flex;flex-direction:column;gap:0.75rem;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;border-bottom:1px solid var(--border);padding-bottom:0.65rem;">
          <div>
            <span class="tag tag-accent font-mono">${esc(modId)}</span>
            <h3 class="font-display" style="font-size:1rem;font-weight:800;margin-top:0.25rem;">${esc(wf.label || modId)}</h3>
          </div>
          <div style="display:flex;align-items:center;gap:0.45rem;">
            <label class="lbl" style="margin:0;">SLA (Days)</label>
            <input type="number" class="inp font-mono" data-wf-sla="${modId}" value="${esc(wf.slaDays ?? 7)}" min="1" max="180" style="width:4.5rem;padding:0.3rem 0.45rem;" ${!canEdit ? "disabled" : ""}>
            ${canEdit ? `<button type="button" class="btn btn-primary btn-xs" data-wf-save="${modId}">Save Rules</button>` : ""}
          </div>
        </div>
        <div>
          <div class="lbl" style="color:var(--accent);">Hospital Pipeline (Skip-Level Toggles)</div>
          <div class="wf-track">${buildTrack("hospitalStages", hSet)}</div>
        </div>
        <div>
          <div class="lbl" style="color:var(--brass);">Primary Care Pipeline (Health &amp; Dental Clinics)</div>
          <div class="wf-track">${buildTrack("primaryCareStages", pSet)}</div>
        </div>
      </div>`;
  }).join("");

  root.querySelectorAll("[data-wf-code]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!canEdit) return;
      const mod = btn.dataset.wfMod;
      const kind = btn.dataset.wfKind;
      const code = btn.dataset.wfCode;
      if (code === "HQ") return;
      const wf = adm.workflows[mod] || { ...DEFAULT_WORKFLOWS[mod] };
      const set = new Set(wf[kind] || []);
      if (set.has(code)) set.delete(code);
      else set.add(code);
      set.add("HQ");
      wf[kind] = WORKFLOW_STAGES.map((n) => n.code).filter((c) => set.has(c));
      adm.workflows[mod] = wf;
      renderWorkflowsPanel();
    });
  });

  root.querySelectorAll("[data-wf-save]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const mod = btn.dataset.wfSave;
      const wf = adm.workflows[mod] || { ...DEFAULT_WORKFLOWS[mod] };
      const slaInput = root.querySelector(`[data-wf-sla="${mod}"]`);
      wf.slaDays = Math.max(1, parseInt(slaInput?.value, 10) || 7);
      btn.disabled = true;
      try {
        await saveWorkflow(mod, wf, adm.user);
        showToast(`Workflow rules saved for ${mod}.`, "ok");
      } catch (err) {
        showToast(err?.message || "Failed to save workflow.", "err");
      } finally {
        btn.disabled = false;
      }
    });
  });
}

async function renderIntegrationsPanel() {
  const health = await checkFirebaseHealth();
  getEl("int-fb-status").innerHTML = `
    <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
      <span class="status-dot ${health.connected ? "" : "err"}"></span>
      <strong>${health.connected ? "Connected to Cloud Firestore" : "Disconnected"}</strong>
      <span class="tag tag-neutral font-mono">${esc(firebaseConfig.projectId)}</span>
      <span class="tag tag-accent font-mono">${health.latencyMs}ms</span>
    </div>
    <div class="hint" style="margin-top:0.35rem;">Auth Domain: <span class="font-mono">${esc(firebaseConfig.authDomain)}</span> · Multi-Programme RLS + Offline AES-GCM Sync Active</div>`;

  if (!gv("int-fhir-json").trim()) {
    const sample = getSampleFhirPayload(adm.user.facilityName || "Hospital Sungai Buloh", adm.user.state || "Selangor");
    setVal("int-fhir-json", JSON.stringify(sample, null, 2));
  }

  const whDoc = adm.integrations.find((x) => x.id === "webhook");
  setVal("int-wh-url", whDoc?.endpointUrl || "");
  getEl("int-wh-enabled").checked = !!whDoc?.enabled;
  getEl("int-wh-save").disabled = !isSuper();
}

function renderFacilitiesTable() {
  const q = gv("adm-fac-search").toLowerCase();
  const fState = gv("adm-fac-state-flt");
  const fType = gv("adm-fac-type-flt");
  const fKpiType = gv("adm-fac-kpitype-flt");

  let rows = [...adm.facilities];
  if (!isHqAny()) rows = rows.filter((f) => f.state === adm.user.state);
  if (fState) rows = rows.filter((f) => f.state === fState);
  if (fType) rows = rows.filter((f) => f.type === fType);
  if (fKpiType) rows = rows.filter((f) => (f.kpiType || inferKpiFacilityType(f.type)) === fKpiType);
  if (q) {
    rows = rows.filter((f) => {
      const hay = `${f.code} ${f.name} ${f.type} ${f.kpiType || ""} ${f.state} ${f.program || ""}`.toLowerCase();
      return hay.includes(q);
    });
  }

  getEl("adm-fac-pill").textContent = `${rows.length} Facilit${rows.length === 1 ? "y" : "ies"}`;
  const tbody = getEl("adm-fac-tbody");

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-state">No facilities match the active filter.</td></tr>`;
    return;
  }

  const canManageFac = isHqAny() || adm.user.role === "JKN";

  tbody.innerHTML = rows.map((f) => {
    const pkdObj = f.pkdId ? adm.facilities.find((x) => x.id === f.pkdId) : null;
    const typeCls = f.type.includes("HQ") ? "tag-crimson" : f.type.includes("JKN") ? "tag-violet" : f.type.includes("PKD") ? "tag-brass" : "tag-accent";
    const kType = f.kpiType || inferKpiFacilityType(f.type);
    return `
      <tr>
        <td class="font-mono" style="font-weight:700;color:var(--brass);">${esc(f.code)}</td>
        <td>
          <div style="font-weight:700;">${esc(f.name)}</div>
          ${pkdObj ? `<div style="font-size:0.7rem;color:var(--muted);">Under: ${esc(pkdObj.name)}</div>` : ""}
        </td>
        <td><span class="tag ${typeCls}">${esc(f.type)}</span></td>
        <td><span class="tag tag-emerald">${esc(kType)}</span></td>
        <td>${esc(f.state)}</td>
        <td style="font-size:0.74rem;color:var(--muted);">${esc(f.program || "—")}</td>
        <td><span class="tag ${f.active !== false ? "tag-emerald" : "tag-neutral"}">${f.active !== false ? "Active" : "Inactive"}</span></td>
        <td class="text-right" style="white-space:nowrap;">
          ${canManageFac ? `<button type="button" class="btn btn-xs" data-f-edit="${esc(f.id)}">Edit</button>` : ""}
          ${isSuper() && !f.builtIn ? `<button type="button" class="btn btn-danger btn-xs" data-f-del="${esc(f.id)}">Delete</button>` : ""}
        </td>
      </tr>`;
  }).join("");

  tbody.querySelectorAll("[data-f-edit]").forEach((b) => {
    b.addEventListener("click", () => openFacilityModal(b.dataset.fEdit));
  });
  tbody.querySelectorAll("[data-f-del]").forEach((b) => {
    b.addEventListener("click", () => handleDeleteFacility(b.dataset.fDel));
  });
}

function openFacilityModal(facId = null) {
  adm.editingFacId = facId;
  const target = facId ? adm.facilities.find((f) => f.id === facId) : null;
  getEl("fm-title").textContent = target ? `Edit Facility — ${target.code}` : "Register New Facility / Office";

  const statesAvail = isHqAny() ? STATES : [adm.user.state];
  getEl("fm-state").innerHTML = statesAvail.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  getEl("fm-type").innerHTML = FACILITY_TYPES.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("");
  getEl("fm-kpi-type").innerHTML = KPI_FACILITY_TYPES.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("");
  getEl("fm-program").innerHTML = PROGRAMS.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");

  setVal("fm-code", target?.code || "");
  setVal("fm-name", target?.name || "");
  setVal("fm-type", target?.type || "Major Specialist Hospital");
  setVal("fm-kpi-type", target?.kpiType || inferKpiFacilityType(target?.type || "Major Specialist Hospital"));
  setVal("fm-state", target?.state || statesAvail[0]);
  setVal("fm-program", target?.program || PROGRAMS[0]);
  setVal("fm-lat", target?.lat ?? "");
  setVal("fm-lng", target?.lng ?? "");
  getEl("fm-active").checked = target ? target.active !== false : true;
  getEl("fm-rename-note").classList.toggle("hidden", !target || !isSuper());

  updateFacilityModalPkdList(target?.pkdId || "");
  openModal("modal-facility-editor");
}

function updateFacilityModalPkdList(selectedPkdId = "") {
  const st = gv("fm-state");
  const pkds = adm.facilities.filter((f) =>
    f.state === st && (f.type === "District Health Office (PKD)" || f.type === "District Dental Office (PKPD)")
  );
  const sel = getEl("fm-pkd");
  sel.innerHTML = `<option value="">— None / Direct to JKN —</option>` + pkds.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("");
  if (selectedPkdId) sel.value = selectedPkdId;
}

async function handleSaveFacilityModal(e) {
  e.preventDefault();
  const btn = getEl("fm-btn-save");
  const code = sanitizeText(gv("fm-code"), 20).toUpperCase();
  const name = sanitizeText(gv("fm-name"), 160);
  const type = gv("fm-type");
  const kpiType = gv("fm-kpi-type");
  const state = gv("fm-state");
  const program = gv("fm-program");
  const pkdId = gv("fm-pkd");
  const lat = gv("fm-lat") !== "" ? Number(gv("fm-lat")) : undefined;
  const lng = gv("fm-lng") !== "" ? Number(gv("fm-lng")) : undefined;
  const active = !!getEl("fm-active").checked;

  if (!code || !name) return showToast("Facility Code and Name are required.", "warn");

  btn.disabled = true;
  btn.textContent = "Saving...";
  try {
    await saveFacility({
      id: adm.editingFacId || undefined,
      code,
      name,
      type,
      kpiType,
      state,
      zone: STATE_ZONES[state] || "Central Zone Hospital",
      program,
      pkdId,
      lat,
      lng,
      active
    }, adm.user);
    closeModal("modal-facility-editor");
    await refreshAllAdminData();
    showToast(`Facility "${name}" (${code} · ${kpiType}) saved to master directory.`, "ok");
  } catch (err) {
    showToast(err?.message || "Failed to save facility.", "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Save Facility";
  }
}

async function handleDeleteFacility(facId) {
  const target = adm.facilities.find((f) => f.id === facId);
  if (!target) return;
  const ok = await showConfirm({
    title: "Delete Custom Facility?",
    message: `Delete "${target.name}" (${target.code}) from Firestore? Existing records referencing this facility remain intact.`,
    confirmText: "Delete Facility",
    variant: "danger"
  });
  if (!ok) return;
  try {
    await deleteFacility(facId, adm.user);
    await refreshAllAdminData();
    showToast(`Deleted facility ${target.name}.`, "ok");
  } catch (err) {
    showToast(err?.message || "Delete failed.", "err");
  }
}

function openBulkFacModal() {
  adm.bulkFacRows = [];
  getEl("bf-file").value = "";
  getEl("bf-preview-wrap").classList.add("hidden");
  openModal("modal-bulk-facs");
}

async function handleBulkFacFile(file) {
  if (!file) return;
  try {
    adm.bulkFacRows = await parseAndValidateFacilityExcel(file);
    const valid = adm.bulkFacRows.filter((r) => r.valid);
    const invalid = adm.bulkFacRows.length - valid.length;
    getEl("bf-preview-wrap").classList.remove("hidden");
    getEl("bf-summary").innerHTML = `<span style="color:var(--emerald);">${valid.length} valid</span> · <span style="color:var(--crimson);">${invalid} invalid</span>`;
    getEl("bf-btn-commit").disabled = valid.length === 0;
    getEl("bf-tbody").innerHTML = adm.bulkFacRows.slice(0, 100).map((b) => {
      const n = b.normalized;
      return `
        <tr>
          <td class="font-mono">${b.rowNum}</td>
          <td><span class="tag ${b.valid ? "tag-emerald" : "tag-crimson"}">${b.valid ? "READY" : "ERROR"}</span></td>
          <td class="font-mono">${esc(n.code || "AUTO")}</td>
          <td style="font-weight:700;">${esc(n.name || "—")}</td>
          <td>${esc(n.state)}</td>
          <td><span class="tag tag-emerald">${esc(n.kpiType)}</span></td>
          <td style="font-size:0.72rem;color:${b.valid ? "var(--emerald)" : "var(--crimson)"};">${b.valid ? esc(n.type) : esc(b.errors.join("; "))}</td>
        </tr>`;
    }).join("");
  } catch (err) {
    showToast(err?.message || "Failed to parse facility spreadsheet.", "err");
  } finally {
    getEl("bf-file").value = "";
  }
}

async function commitBulkFacilities() {
  const valid = adm.bulkFacRows.filter((r) => r.valid).map((r) => r.normalized);
  if (!valid.length) return;
  const btn = getEl("bf-btn-commit");
  btn.disabled = true;
  btn.textContent = `Importing ${valid.length}...`;
  try {
    const res = await bulkSaveFacilities(valid, adm.user);
    closeModal("modal-bulk-facs");
    await refreshAllAdminData();
    showToast(`Facilities updated: ${res.created} created, ${res.updated} updated.`, "ok");
  } catch (err) {
    showToast(err?.message || "Bulk facility import failed.", "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Import Valid Facilities";
  }
}

function renderSettingsPanel() {
  const s = adm.settings || { registrationOpen: true, maintenanceMode: false, serviceMenuEnabled: true, directHqFacilities: DIRECT_HQ_FACILITIES };
  const canEdit = isSuper();

  getEl("set-reg-open").checked = s.registrationOpen !== false;
  getEl("set-reg-open").disabled = !canEdit;
  getEl("set-maint-mode").checked = !!s.maintenanceMode;
  getEl("set-maint-mode").disabled = !canEdit;
  getEl("set-svc-menu").checked = s.serviceMenuEnabled !== false;
  getEl("set-svc-menu").disabled = !canEdit;
  setVal("set-direct-hq", (s.directHqFacilities || DIRECT_HQ_FACILITIES).join("\n"));
  getEl("set-direct-hq").disabled = !canEdit;
  getEl("set-btn-save-direct").disabled = !canEdit;
}

async function runHealthDiagnostics() {
  const listEl = getEl("set-health-list");
  const btn = getEl("set-btn-run-health");
  btn.disabled = true;
  btn.textContent = "Scanning...";
  listEl.innerHTML = `<div class="empty-state" style="padding:1rem;">Running platform diagnostics...</div>`;

  try {
    const [fb, recs, forms, rules, kpiInds] = await Promise.all([
      checkFirebaseHealth(),
      listRecords(adm.user).catch(() => []),
      listFormDefinitions(false).catch(() => []),
      listFlagRules(true).catch(() => []),
      listKpiIndicators(adm.user, new Date().getFullYear(), true).catch(() => [])
    ]);

    const swReady = "serviceWorker" in navigator && !!navigator.serviceWorker.controller;
    const cryptoReady = !!(window.crypto && window.crypto.subtle);
    const activeRules = rules.filter((r) => r.active !== false).length;
    const pendingUsers = adm.pending.filter((p) => p.status === "PENDING").length;

    const checks = [
      ["Cloud Firestore Engine", fb.connected ? "OK" : "FAIL", fb.connected ? `Connected (${fb.projectId} · ${fb.latencyMs}ms)` : (fb.error || "Disconnected")],
      ["Web Crypto AES-GCM PII & Offline Vault", cryptoReady ? "OK" : "FAIL", cryptoReady ? "AES-256-GCM active" : "Web Crypto unavailable"],
      ["Offline Service Worker Shell", swReady ? "OK" : "WARN", swReady ? "Active & caching app shell" : "Not yet active (reload page on HTTPS)"],
      ["Surveillance Repository", "OK", `${recs.length} scoped clinical record(s) · ${forms.length} published CMS form(s)`],
      ["MyMedical KPI Catalog", kpiInds.length > 0 ? "OK" : "WARN", `${kpiInds.length} indicator(s) configured for ${new Date().getFullYear()}`],
      ["Priority Flagging Rule Engine", activeRules > 0 ? "OK" : "WARN", `${activeRules} active alert rule(s)`],
      ["User Governance Queue", pendingUsers > 0 ? "WARN" : "OK", `${adm.users.length} staff profiles · ${pendingUsers} pending approval`],
      ["Emergency Maintenance Lock", adm.settings?.maintenanceMode ? "WARN" : "OK", adm.settings?.maintenanceMode ? "ACTIVE (Non-Superadmin locked out)" : "Off (Portal Live)"]
    ];

    listEl.innerHTML = checks.map(([name, status, detail]) => {
      const cls = status === "OK" ? "tag-emerald" : status === "WARN" ? "tag-brass" : "tag-crimson";
      return `
        <div class="card-sub" style="padding:0.65rem 0.85rem;display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;">
          <strong style="font-size:0.82rem;">${esc(name)}</strong>
          <div style="display:flex;align-items:center;gap:0.65rem;">
            <span style="font-size:0.76rem;color:var(--muted);">${esc(detail)}</span>
            <span class="tag ${cls}">${esc(status)}</span>
          </div>
        </div>`;
    }).join("");
  } catch (err) {
    listEl.innerHTML = `<div class="alert danger">${esc(err?.message || "Health check failed")}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = "Run Diagnostics";
  }
}

function renderAuditLogsTable() {
  const q = gv("adm-audit-search").toLowerCase();
  const fMod = gv("adm-audit-mod");

  let rows = [...adm.auditLogs];
  if (fMod && fMod !== "ALL") rows = rows.filter((l) => l.module === fMod);
  if (q) {
    rows = rows.filter((l) => {
      const hay = `${l.action} ${l.module} ${l.actorName} ${l.ref} ${l.facilityName} ${l.details}`.toLowerCase();
      return hay.includes(q);
    });
  }

  getEl("adm-audit-pill").textContent = `${rows.length} Event${rows.length !== 1 ? "s" : ""}`;
  const tbody = getEl("adm-audit-tbody");
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-state">No audit events match the current filter.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.slice(0, 200).map((l) => {
    const isSensitive = l.action === "PII_REVEAL" || l.action.includes("DELETE") || l.action.includes("REJECT");
    const hasDiff = !!(l.before || l.after || (Array.isArray(l.diff) && l.diff.length));
    return `
      <tr>
        <td class="font-mono" style="font-size:0.72rem;white-space:nowrap;">${esc(formatDateTime(l.timestamp))}</td>
        <td><span class="tag ${isSensitive ? "tag-crimson" : "tag-accent"} font-mono">${esc(l.action)}</span></td>
        <td><span class="tag tag-neutral">${esc(l.module)}</span></td>
        <td>
          <div style="font-weight:700;font-size:0.78rem;">${esc(l.actorName)}</div>
          <div style="font-size:0.68rem;color:var(--muted);">${esc(TIER_LABEL[l.actorRole] || l.actorRole || "—")}</div>
        </td>
        <td style="font-size:0.74rem;">${esc(l.facilityName || l.state || "—")}</td>
        <td style="font-size:0.76rem;max-width:18rem;">${esc(l.details || l.ref || "—")}</td>
        <td class="text-right">
          ${hasDiff ? `<button type="button" class="btn btn-xs btn-primary" data-audit-diff="${esc(l.id)}">Diff</button>` : `<span style="color:var(--dim);font-size:0.72rem;">—</span>`}
        </td>
      </tr>`;
  }).join("");

  tbody.querySelectorAll("[data-audit-diff]").forEach((b) => {
    b.addEventListener("click", () => openAuditDiffModal(b.dataset.auditDiff));
  });
}

function openAuditDiffModal(logId) {
  const l = adm.auditLogs.find((x) => x.id === logId);
  if (!l) return;
  getEl("ad-meta").textContent = `${l.action} · ${l.module} · ${l.actorName} · ${formatDateTime(l.timestamp)}`;

  const diffRows = Array.isArray(l.diff) ? l.diff : [];
  const tblWrap = getEl("ad-diff-table-wrap");
  if (diffRows.length) {
    tblWrap.classList.remove("hidden");
    getEl("ad-diff-tbody").innerHTML = diffRows.map((d) => `
      <tr>
        <td class="font-mono" style="font-weight:700;">${esc(d.field)}</td>
        <td style="color:var(--crimson);word-break:break-word;">${esc(d.before)}</td>
        <td style="color:var(--emerald);word-break:break-word;">${esc(d.after)}</td>
      </tr>`).join("");
  } else {
    tblWrap.classList.add("hidden");
  }

  getEl("ad-before-pre").textContent = l.before ? JSON.stringify(l.before, null, 2) : "// None";
  getEl("ad-after-pre").textContent = l.after ? JSON.stringify(l.after, null, 2) : "// None";
  openModal("modal-audit-diff");
}

function setAdminTab(tab) {
  document.querySelectorAll("[data-adm-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.admTab === tab);
  });
  ["users", "workflows", "integrations", "facilities", "settings", "audit"].forEach((k) => {
    getEl(`adm-pane-${k}`)?.classList.toggle("active", k === tab);
  });
  if (tab === "integrations") renderIntegrationsPanel();
  if (tab === "settings") {
    renderSettingsPanel();
    runHealthDiagnostics();
  }
}

async function refreshAllAdminData() {
  const [users, pending, facilities, workflows, integrations, auditLogs, settings] = await Promise.all([
    listUsers(adm.user),
    listPendingRegistrations(adm.user),
    listFacilities(true),
    listWorkflows(true),
    listIntegrations(),
    listAuditLogs(adm.user, 250),
    getSystemSettings(true)
  ]);

  adm.users = users;
  adm.pending = pending;
  adm.facilities = facilities;
  adm.workflows = workflows;
  adm.integrations = integrations;
  adm.auditLogs = auditLogs;
  adm.settings = settings;

  renderAdminKpis();
  renderPendingQueue();
  renderUsersTable();
  renderWorkflowsPanel();
  renderFacilitiesTable();
  renderSettingsPanel();
  renderAuditLogsTable();
}

export async function initAdmin(profile) {
  adm.user = profile;

  const canManageFac = isHqAny() || profile.role === "JKN";
  getEl("adm-btn-add-fac").classList.toggle("hidden", !canManageFac);
  getEl("adm-btn-bulk-fac").classList.toggle("hidden", !isSuper());
  getEl("adm-btn-init-wf").classList.toggle("hidden", !isHqAny());
  getEl("adm-tab-settings").classList.toggle("hidden", !isSuper());
  getEl("adm-btn-export-users").classList.toggle("hidden", !isHqAny());

  const facStates = isHqAny() ? STATES : [profile.state];
  const stateOpts = `<option value="">All States</option>` + facStates.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  getEl("adm-fac-state-flt").innerHTML = stateOpts;
  getEl("adm-user-state-flt").innerHTML = stateOpts;
  getEl("adm-user-prog-flt").innerHTML = `<option value="">All Programmes</option>` + PROGRAMS.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
  getEl("adm-fac-type-flt").innerHTML = `<option value="">All Categories</option>` + FACILITY_TYPES.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("");
  getEl("adm-fac-kpitype-flt").innerHTML = `<option value="">All KPI Types</option>` + KPI_FACILITY_TYPES.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("");

  const discRefEl = getEl("um-disc-ref");
  if (discRefEl) discRefEl.textContent = KPI_DATA.DISCIPLINES.join(", ");

  document.querySelectorAll("[data-adm-tab]").forEach((b) => {
    b.addEventListener("click", () => setAdminTab(b.dataset.admTab));
  });

  ["adm-user-search", "adm-user-state-flt", "adm-user-prog-flt", "adm-user-role-flt", "adm-user-status-flt"].forEach((id) => {
    getEl(id).addEventListener("input", renderUsersTable);
    getEl(id).addEventListener("change", renderUsersTable);
  });

  ["adm-fac-search", "adm-fac-state-flt", "adm-fac-type-flt", "adm-fac-kpitype-flt"].forEach((id) => {
    getEl(id).addEventListener("input", renderFacilitiesTable);
    getEl(id).addEventListener("change", renderFacilitiesTable);
  });

  ["adm-audit-search", "adm-audit-mod"].forEach((id) => {
    getEl(id).addEventListener("input", renderAuditLogsTable);
    getEl(id).addEventListener("change", renderAuditLogsTable);
  });

  getEl("adm-btn-provision-user").addEventListener("click", () => openUserModal(null));
  getEl("adm-btn-bulk-users").addEventListener("click", openBulkUserModal);
  getEl("adm-btn-export-users").addEventListener("click", () => {
    exportUsersDatabaseCsv(adm.users);
    writeAuditLog({ action: "USER_DB_EXPORT", module: "ADMIN", details: `Exported ${adm.users.length} user profiles` }, adm.user);
    showToast("User directory exported to CSV.", "ok");
  });

  getEl("um-state").addEventListener("change", () => filterUserModalFacilities());
  getEl("um-role").addEventListener("change", syncTenantScopeField);
  getEl("form-user-editor").addEventListener("submit", handleSaveUserModal);
  getEl("um-btn-close").addEventListener("click", () => closeModal("modal-user-editor"));
  getEl("um-btn-cancel").addEventListener("click", () => closeModal("modal-user-editor"));

  getEl("bu-btn-close").addEventListener("click", () => closeModal("modal-bulk-users"));
  getEl("bu-btn-dl-tpl").addEventListener("click", () => {
    downloadUserTemplate(getScopedFacilities(), getManageableRoles(), isHqAny() ? "" : adm.user.state);
    showToast("3-sheet Bulk Users Excel template downloaded.", "ok");
  });
  getEl("bu-file").addEventListener("change", (e) => handleBulkUserFile(e.target.files[0]));
  getEl("bu-btn-commit").addEventListener("click", commitBulkUsers);

  getEl("adm-btn-add-fac").addEventListener("click", () => openFacilityModal(null));
  getEl("adm-btn-bulk-fac").addEventListener("click", openBulkFacModal);
  getEl("fm-state").addEventListener("change", () => updateFacilityModalPkdList());
  getEl("fm-type").addEventListener("change", (e) => {
    setVal("fm-kpi-type", inferKpiFacilityType(e.target.value));
  });
  getEl("form-facility-editor").addEventListener("submit", handleSaveFacilityModal);
  getEl("fm-btn-close").addEventListener("click", () => closeModal("modal-facility-editor"));
  getEl("fm-btn-cancel").addEventListener("click", () => closeModal("modal-facility-editor"));

  getEl("bf-btn-close").addEventListener("click", () => closeModal("modal-bulk-facs"));
  getEl("bf-btn-dl-tpl").addEventListener("click", () => {
    downloadFacilityTemplate(adm.facilities);
    showToast("2-sheet Facilities Excel template downloaded (includes current master list).", "ok");
  });
  getEl("bf-file").addEventListener("change", (e) => handleBulkFacFile(e.target.files[0]));
  getEl("bf-btn-commit").addEventListener("click", commitBulkFacilities);

  getEl("adm-btn-init-wf").addEventListener("click", async () => {
    try {
      await initializeDefaultWorkflows(adm.user);
      await refreshAllAdminData();
      showToast("Default national workflows synchronized.", "ok");
    } catch (err) {
      showToast(err?.message || "Workflow initialization failed.", "err");
    }
  });

  getEl("int-btn-sample-fhir").addEventListener("click", () => {
    const sample = getSampleFhirPayload(adm.user.facilityName || "Hospital Sungai Buloh", adm.user.state || "Selangor");
    setVal("int-fhir-json", JSON.stringify(sample, null, 2));
    showToast("Generated sample HL7 FHIR R4 Microbiology DiagnosticReport.", "info");
  });

  getEl("int-btn-ingest-fhir").addEventListener("click", async () => {
    const raw = gv("int-fhir-json").trim();
    if (!raw) return showToast("Paste a valid HL7 FHIR R4 JSON payload.", "warn");
    const btn = getEl("int-btn-ingest-fhir");
    btn.disabled = true;
    btn.textContent = "Ingesting...";
    try {
      const created = await ingestFhirToMdro(raw, adm.user);
      await refreshAllAdminData();
      showToast(`Ingested ${created.length} MDRO case(s) via HL7 FHIR R4 (${created[0]?.ref || ""}).`, "ok");
    } catch (err) {
      showToast(err?.message || "FHIR ingestion failed.", "err");
    } finally {
      btn.disabled = false;
      btn.textContent = "Ingest FHIR → MDRO 2.0";
    }
  });

  getEl("int-wh-save").addEventListener("click", async () => {
    const url = sanitizeText(gv("int-wh-url"), 500);
    const enabled = !!getEl("int-wh-enabled").checked;
    if (enabled && !/^https:\/\//i.test(url)) {
      return showToast("Webhook URL must start with https://", "warn");
    }
    try {
      await saveIntegration("webhook", { endpointUrl: url, enabled }, adm.user);
      await refreshAllAdminData();
      showToast("Outbound webhook configuration saved.", "ok");
    } catch (err) {
      showToast(err?.message || "Failed to save webhook.", "err");
    }
  });

  getEl("int-wh-test").addEventListener("click", async () => {
    const url = sanitizeText(gv("int-wh-url"), 500);
    const res = await dispatchWebhook(url, "HEALTH_PING", { actor: adm.user.email, project: firebaseConfig.projectId });
    if (res.ok) showToast(`Webhook endpoint responded HTTP ${res.status}.`, "ok");
    else showToast(`Webhook dispatch failed: ${res.error || `HTTP ${res.status}`}`, "err");
  });

  getEl("set-reg-open").addEventListener("change", async (e) => {
    try {
      adm.settings = await saveSystemSettings({ registrationOpen: e.target.checked }, adm.user);
      renderAdminKpis();
      showToast(e.target.checked ? "Public Self-Registration OPENED." : "Public Self-Registration CLOSED.", "ok");
    } catch (err) {
      e.target.checked = !e.target.checked;
      showToast(err?.message || "Failed to update registration setting.", "err");
    }
  });

  getEl("set-svc-menu").addEventListener("change", async (e) => {
    try {
      adm.settings = await saveSystemSettings({ serviceMenuEnabled: e.target.checked }, adm.user);
      showToast(e.target.checked ? "Self-Service KPI Discipline Menu ENABLED." : "Self-Service KPI Discipline Menu LOCKED.", "ok");
    } catch (err) {
      e.target.checked = !e.target.checked;
      showToast(err?.message || "Failed to update setting.", "err");
    }
  });

  getEl("set-maint-mode").addEventListener("change", async (e) => {
    const nextVal = e.target.checked;
    const ok = await showConfirm({
      title: nextVal ? "Activate Emergency Maintenance Mode?" : "Deactivate Maintenance Mode?",
      message: nextVal
        ? "All non-Superadmin users will be locked out immediately and public registration will pause."
        : "Restore normal login and operational access for all authorized MoH staff?",
      confirmText: nextVal ? "Lock System Now" : "Restore Live Access",
      variant: nextVal ? "danger" : "ok"
    });
    if (!ok) {
      e.target.checked = !nextVal;
      return;
    }
    try {
      adm.settings = await saveSystemSettings({ maintenanceMode: nextVal }, adm.user);
      renderAdminKpis();
      runHealthDiagnostics();
      showToast(nextVal ? "Maintenance Mode ACTIVATED." : "Maintenance Mode deactivated. Portal is LIVE.", nextVal ? "warn" : "ok");
    } catch (err) {
      e.target.checked = !nextVal;
      showToast(err?.message || "Failed to toggle maintenance mode.", "err");
    }
  });

  getEl("set-btn-save-direct").addEventListener("click", async () => {
    const list = gv("set-direct-hq").split("\n").map((s) => s.trim()).filter(Boolean);
    try {
      adm.settings = await saveSystemSettings({ directHqFacilities: list }, adm.user);
      showToast(`Saved ${list.length} Direct-to-HQ facility override(s).`, "ok");
    } catch (err) {
      showToast(err?.message || "Failed to save Direct-to-HQ list.", "err");
    }
  });

  getEl("set-btn-run-health").addEventListener("click", runHealthDiagnostics);

  getEl("ad-btn-close").addEventListener("click", () => closeModal("modal-audit-diff"));
  getEl("modal-audit-diff").addEventListener("click", (e) => {
    if (e.target.id === "modal-audit-diff") closeModal("modal-audit-diff");
  });

  getEl("adm-btn-export-audit").addEventListener("click", () => {
    if (!adm.auditLogs.length) return showToast("No audit records to export.", "warn");
    const headers = ["Timestamp", "Action", "Module", "ActorName", "ActorRole", "State", "Facility", "Reference", "Details"];
    const rows = adm.auditLogs.map((l) => [l.timestamp, l.action, l.module, l.actorName, l.actorRole, l.state, l.facilityName, l.ref, l.details]);
    downloadCsv(toCsv(headers, rows), `MyQCore_AuditLedger_${new Date().toISOString().slice(0, 10)}.csv`);
    writeAuditLog({ action: "AUDIT_LEDGER_EXPORT", module: "ADMIN", details: `Exported ${adm.auditLogs.length} audit rows` }, adm.user);
    showToast("Audit ledger exported to CSV.", "ok");
  });

  await refreshAllAdminData();
  getEl("adm-loading").classList.add("hidden");
  getEl("adm-content").classList.remove("hidden");

  if (window.location.hash === "#settings" && isSuper()) {
    setAdminTab("settings");
  }
}
