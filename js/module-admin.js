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
  deleteFacility,
  listWorkflows,
  saveWorkflow,
  initializeDefaultWorkflows,
  listIntegrations,
  saveIntegration,
  listAuditLogs,
  createRecord,
  writeAuditLog
} from "../api/db.js";
import {
  esc,
  sanitizeText,
  canManageUserTarget,
  TIER_LABEL,
  TIER_RANK
} from "../api/security.js";
import {
  getSampleFhirPayload,
  ingestFhirToMdro,
  parseLegacyUpload,
  dispatchWebhook,
  toCsv,
  downloadCsv
} from "../api/integrations.js";
import {
  STATES,
  STATE_ZONES,
  PROGRAMS,
  FACILITY_TYPES,
  INITIATIVES,
  DEFAULT_WORKFLOWS
} from "./master-data.js";
import {
  showToast,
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
  editingUserUid: null,
  editingFacId: null
};

function getEl(id) {
  return document.getElementById(id);
}

function gv(id) {
  return getEl(id)?.value || "";
}

function setVal(id, val) {
  const el = getEl(id);
  if (el && val !== undefined && val !== null) el.value = val;
}

function isHq() {
  return adm.user?.role === "HQ";
}

function getManageableRoles() {
  const r = adm.user?.role;
  if (r === "HQ") {
    return ["FACILITY_PIC", "FACILITY_APPROVER", "PKD", "JKN", "HQ", "COMMITTEE"];
  }
  if (r === "JKN") {
    return ["FACILITY_PIC", "FACILITY_APPROVER", "PKD", "JKN"];
  }
  if (r === "PKD") {
    return ["FACILITY_PIC", "FACILITY_APPROVER"];
  }
  return ["FACILITY_PIC"];
}

function getScopedFacilities() {
  if (isHq()) return adm.facilities;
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

  updateNavBadges({ adminCount: pendingCount });

  getEl("adm-kpi-grid").innerHTML = [
    ["Pending Approvals", pendingCount, "Staff & facility requests awaiting action", pendingCount ? "crimson" : "emerald"],
    ["Active Authorized Staff", activeUsers, `${adm.users.length} total profiles in scope`, ""],
    ["Registered Facilities", adm.facilities.length, `${jknCount} JKN · ${pkdCount} PKD · Hospitals & Clinics`, "brass"],
    ["Audit Ledger Events", adm.auditLogs.length, "Immutable cloud security records", "violet"]
  ].map(([lbl, val, sub, cls]) => `
    <div class="kpi-card ${cls}">
      <div class="kpi-label">${esc(lbl)}</div>
      <div class="kpi-val">${val}</div>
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
      ? (isHq() || (adm.user.role === "JKN" && p.state === adm.user.state))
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
          </div>
          <div class="hint" style="margin-top:0.25rem;">
            ${isFac
              ? `${esc(p.facilityType)} · ${esc(p.state)} · ${esc(p.program)} · Requested by ${esc(p.requesterName || "")} (${esc(p.requesterEmail || "")})`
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
          status: "ACTIVE",
          state: reg.state,
          pkdId: reg.pkdId || "",
          facilityId: reg.facilityId || "",
          facilityName: reg.facilityName || "",
          program: reg.program || "Medical Programme",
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
  const fRole = gv("adm-user-role-flt");
  const fStatus = gv("adm-user-status-flt");

  let rows = [...adm.users];
  if (fRole) rows = rows.filter((u) => u.role === fRole);
  if (fStatus) rows = rows.filter((u) => u.status === fStatus);
  if (q) {
    rows = rows.filter((u) => {
      const hay = `${u.name || ""} ${u.email || ""} ${u.facilityName || ""} ${u.state || ""} ${u.designation || ""}`.toLowerCase();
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
    return `
      <tr>
        <td>
          <div style="font-weight:700;">${esc(u.name || "—")}${u.uid === adm.user.uid ? ` <span class="tag tag-accent">You</span>` : ""}</div>
          <div class="font-mono" style="font-size:0.7rem;color:var(--muted);">${esc(u.email || "—")}</div>
          <div style="font-size:0.7rem;color:var(--dim);">${esc(u.designation || "")}</div>
        </td>
        <td><span class="tag tag-violet">${esc(TIER_LABEL[u.role] || u.role)}</span></td>
        <td>
          <div style="font-weight:600;font-size:0.78rem;">${esc(u.facilityName || "—")}</div>
          <div style="font-size:0.72rem;color:var(--muted);">${esc(u.state || "National")}</div>
        </td>
        <td style="max-width:14rem;font-size:0.72rem;color:var(--muted);">${esc((u.initiatives || []).join(", ") || "—")}</td>
        <td><span class="tag ${stCls}">${esc(u.status || "PENDING")}</span></td>
        <td class="text-right" style="white-space:nowrap;">
          ${canEdit ? `<button type="button" class="btn btn-xs" data-u-edit="${esc(u.uid)}">Manage</button>` : `<span class="hint" style="margin:0;">Read-Only</span>`}
          ${isHq() && u.uid !== adm.user.uid ? `<button type="button" class="btn btn-danger btn-xs" data-u-del="${esc(u.uid)}">Remove</button>` : ""}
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
  const statesAvail = isHq() ? STATES : [...new Set(scoped.map((f) => f.state))];
  const stSel = getEl("um-state");
  stSel.innerHTML = statesAvail.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");

  getEl("um-program").innerHTML = PROGRAMS.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");

  const initSet = new Set(targetUser?.initiatives || ["IR 3.0 & RCA²", "MDRO 2.0 Surveillance"]);
  getEl("um-initiatives").innerHTML = INITIATIVES.map((init) => `
    <label class="check-opt card-sub" style="padding:0.38rem 0.55rem;">
      <input type="checkbox" class="um-init-cb" value="${esc(init)}" ${initSet.has(init) ? "checked" : ""}>
      <span style="font-size:0.74rem;">${esc(init)}</span>
    </label>`).join("");

  if (targetUser) {
    if (roles.includes(targetUser.role)) roleSel.value = targetUser.role;
    if (statesAvail.includes(targetUser.state)) stSel.value = targetUser.state;
    setVal("um-program", targetUser.program || PROGRAMS[0]);
  } else if (statesAvail.includes(adm.user.state)) {
    stSel.value = adm.user.state;
  }

  filterUserModalFacilities(targetUser?.facilityId || "");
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
  const state = gv("um-state");
  const program = gv("um-program");
  const status = adm.editingUserUid ? gv("um-status") : "ACTIVE";
  const facId = gv("um-facility");
  const facObj = adm.facilities.find((f) => f.id === facId);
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
      status,
      state: role === "HQ" || role === "COMMITTEE" ? "WP Kuala Lumpur & Putrajaya" : state,
      pkdId: facObj.pkdId || (facObj.type === "District Health Office (PKD)" ? facObj.id : ""),
      facilityId: facObj.id,
      facilityName: facObj.name,
      program,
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
  if (!isHq()) return;
  const target = adm.users.find((u) => u.uid === uid);
  if (!target) return;
  getEl("del-confirm-title").textContent = "Remove User Profile";
  getEl("del-confirm-msg").textContent = `Remove RBAC access profile for ${target.name} (${target.email})? They will immediately lose system access.`;
  getEl("del-confirm-btn").onclick = async () => {
    try {
      await deleteUserProfile(uid, adm.user);
      closeModal("modal-admin-confirm");
      await refreshAllAdminData();
      showToast(`Removed user profile for ${target.email}.`, "ok");
    } catch (err) {
      showToast(err?.message || "Delete failed.", "err");
    }
  };
  openModal("modal-admin-confirm");
}

function renderWorkflowsPanel() {
  const root = getEl("adm-wf-grid");
  const canEdit = isHq();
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
    <div style="display:flex;align-items:center;gap:0.5rem;">
      <span class="status-dot ${health.connected ? "" : "err"}"></span>
      <strong>${health.connected ? "Connected to Cloud Firestore" : "Disconnected"}</strong>
      <span class="tag tag-neutral font-mono">${esc(firebaseConfig.projectId)}</span>
      <span class="tag tag-accent font-mono">${health.latencyMs}ms</span>
    </div>
    <div class="hint" style="margin-top:0.35rem;">Auth Domain: <span class="font-mono">${esc(firebaseConfig.authDomain)}</span> · Server-Side Rules Active (RLS + Anti-IDOR + Immutable Audit)</div>`;

  if (!gv("int-fhir-json").trim()) {
    const sample = getSampleFhirPayload(adm.user.facilityName || "Hospital Sungai Buloh", adm.user.state || "Selangor");
    setVal("int-fhir-json", JSON.stringify(sample, null, 2));
  }

  const whDoc = adm.integrations.find((x) => x.id === "webhook");
  setVal("int-wh-url", whDoc?.endpointUrl || "");
  getEl("int-wh-enabled").checked = !!whDoc?.enabled;
  getEl("int-wh-save").disabled = !isHq();
}

function renderFacilitiesTable() {
  const q = gv("adm-fac-search").toLowerCase();
  const fState = gv("adm-fac-state-flt");
  const fType = gv("adm-fac-type-flt");

  let rows = [...adm.facilities];
  if (!isHq()) {
    rows = rows.filter((f) => f.state === adm.user.state);
  }
  if (fState) rows = rows.filter((f) => f.state === fState);
  if (fType) rows = rows.filter((f) => f.type === fType);
  if (q) {
    rows = rows.filter((f) => {
      const hay = `${f.code} ${f.name} ${f.type} ${f.state} ${f.zone || ""} ${f.program || ""}`.toLowerCase();
      return hay.includes(q);
    });
  }

  getEl("adm-fac-pill").textContent = `${rows.length} Facilit${rows.length === 1 ? "y" : "ies"}`;
  const tbody = getEl("adm-fac-tbody");

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-state">No facilities match the active filter.</td></tr>`;
    return;
  }

  const canManageFac = isHq() || adm.user.role === "JKN";

  tbody.innerHTML = rows.map((f) => {
    const pkdObj = f.pkdId ? adm.facilities.find((x) => x.id === f.pkdId) : null;
    const typeCls = f.type.includes("HQ") ? "tag-crimson" : f.type.includes("JKN") ? "tag-violet" : f.type.includes("PKD") ? "tag-brass" : "tag-accent";
    return `
      <tr>
        <td class="font-mono" style="font-weight:700;color:var(--brass);">${esc(f.code)}</td>
        <td>
          <div style="font-weight:700;">${esc(f.name)}</div>
          ${pkdObj ? `<div style="font-size:0.7rem;color:var(--muted);">Under: ${esc(pkdObj.name)}</div>` : ""}
        </td>
        <td><span class="tag ${typeCls}">${esc(f.type)}</span></td>
        <td>${esc(f.state)}</td>
        <td style="font-size:0.74rem;color:var(--muted);">${esc(f.program || "—")}</td>
        <td><span class="tag ${f.active !== false ? "tag-emerald" : "tag-neutral"}">${f.active !== false ? "Active" : "Inactive"}</span></td>
        <td class="text-right" style="white-space:nowrap;">
          ${canManageFac ? `<button type="button" class="btn btn-xs" data-f-edit="${esc(f.id)}">Edit</button>` : ""}
          ${isHq() && !f.builtIn ? `<button type="button" class="btn btn-danger btn-xs" data-f-del="${esc(f.id)}">Delete</button>` : ""}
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

  const statesAvail = isHq() ? STATES : [adm.user.state];
  getEl("fm-state").innerHTML = statesAvail.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  getEl("fm-type").innerHTML = FACILITY_TYPES.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("");
  getEl("fm-program").innerHTML = PROGRAMS.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");

  setVal("fm-code", target?.code || "");
  setVal("fm-name", target?.name || "");
  setVal("fm-type", target?.type || "Major Specialist Hospital");
  setVal("fm-state", target?.state || statesAvail[0]);
  setVal("fm-program", target?.program || PROGRAMS[0]);
  getEl("fm-active").checked = target ? target.active !== false : true;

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
  const state = gv("fm-state");
  const program = gv("fm-program");
  const pkdId = gv("fm-pkd");
  const active = !!getEl("fm-active").checked;

  if (!code || !name) {
    showToast("Facility Code and Name are required.", "warn");
    return;
  }

  btn.disabled = true;
  btn.textContent = "Saving...";
  try {
    await saveFacility({
      id: adm.editingFacId || undefined,
      code,
      name,
      type,
      state,
      zone: STATE_ZONES[state] || "Central Zone Hospital",
      program,
      pkdId,
      active
    }, adm.user);
    closeModal("modal-facility-editor");
    await refreshAllAdminData();
    showToast(`Facility "${name}" (${code}) saved to master directory.`, "ok");
  } catch (err) {
    showToast(err?.message || "Failed to save facility.", "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Save Facility";
  }
}

function handleDeleteFacility(facId) {
  const target = adm.facilities.find((f) => f.id === facId);
  if (!target) return;
  getEl("del-confirm-title").textContent = "Delete Custom Facility";
  getEl("del-confirm-msg").textContent = `Delete "${target.name}" (${target.code}) from Firestore? Existing records referencing this facility will remain intact.`;
  getEl("del-confirm-btn").onclick = async () => {
    try {
      await deleteFacility(facId, adm.user);
      closeModal("modal-admin-confirm");
      await refreshAllAdminData();
      showToast(`Deleted facility ${target.name}.`, "ok");
    } catch (err) {
      showToast(err?.message || "Delete failed.", "err");
    }
  };
  openModal("modal-admin-confirm");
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
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">No audit events match the current filter.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.slice(0, 200).map((l) => {
    const isSensitive = l.action === "PII_REVEAL" || l.action.includes("DELETE") || l.action.includes("REJECT");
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
        <td style="font-size:0.76rem;max-width:20rem;">${esc(l.details || l.ref || "—")}</td>
      </tr>`;
  }).join("");
}

function setAdminTab(tab) {
  document.querySelectorAll("[data-adm-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.admTab === tab);
  });
  ["users", "workflows", "integrations", "facilities", "audit"].forEach((k) => {
    getEl(`adm-pane-${k}`)?.classList.toggle("active", k === tab);
  });
  if (tab === "integrations") renderIntegrationsPanel();
}

async function refreshAllAdminData() {
  const [users, pending, facilities, workflows, integrations, auditLogs] = await Promise.all([
    listUsers(adm.user),
    listPendingRegistrations(adm.user),
    listFacilities(true),
    listWorkflows(true),
    listIntegrations(),
    listAuditLogs(adm.user, 250)
  ]);

  adm.users = users;
  adm.pending = pending;
  adm.facilities = facilities;
  adm.workflows = workflows;
  adm.integrations = integrations;
  adm.auditLogs = auditLogs;

  renderAdminKpis();
  renderPendingQueue();
  renderUsersTable();
  renderWorkflowsPanel();
  renderFacilitiesTable();
  renderAuditLogsTable();
}

export async function initAdmin(profile) {
  adm.user = profile;

  const canManageFac = isHq() || profile.role === "JKN";
  getEl("adm-btn-add-fac").classList.toggle("hidden", !canManageFac);
  getEl("adm-btn-init-wf").classList.toggle("hidden", !isHq());

  const facStates = isHq() ? STATES : [profile.state];
  getEl("adm-fac-state-flt").innerHTML = `<option value="">All States</option>` + facStates.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  getEl("adm-fac-type-flt").innerHTML = `<option value="">All Facility Types</option>` + FACILITY_TYPES.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("");

  document.querySelectorAll("[data-adm-tab]").forEach((b) => {
    b.addEventListener("click", () => setAdminTab(b.dataset.admTab));
  });

  ["adm-user-search", "adm-user-role-flt", "adm-user-status-flt"].forEach((id) => {
    getEl(id).addEventListener("input", renderUsersTable);
    getEl(id).addEventListener("change", renderUsersTable);
  });

  ["adm-fac-search", "adm-fac-state-flt", "adm-fac-type-flt"].forEach((id) => {
    getEl(id).addEventListener("input", renderFacilitiesTable);
    getEl(id).addEventListener("change", renderFacilitiesTable);
  });

  ["adm-audit-search", "adm-audit-mod"].forEach((id) => {
    getEl(id).addEventListener("input", renderAuditLogsTable);
    getEl(id).addEventListener("change", renderAuditLogsTable);
  });

  getEl("adm-btn-provision-user").addEventListener("click", () => openUserModal(null));
  getEl("um-state").addEventListener("change", () => filterUserModalFacilities());
  getEl("form-user-editor").addEventListener("submit", handleSaveUserModal);
  getEl("um-btn-close").addEventListener("click", () => closeModal("modal-user-editor"));
  getEl("um-btn-cancel").addEventListener("click", () => closeModal("modal-user-editor"));

  getEl("adm-btn-add-fac").addEventListener("click", () => openFacilityModal(null));
  getEl("fm-state").addEventListener("change", () => updateFacilityModalPkdList());
  getEl("form-facility-editor").addEventListener("submit", handleSaveFacilityModal);
  getEl("fm-btn-close").addEventListener("click", () => closeModal("modal-facility-editor"));
  getEl("fm-btn-cancel").addEventListener("click", () => closeModal("modal-facility-editor"));

  getEl("del-confirm-close").addEventListener("click", () => closeModal("modal-admin-confirm"));
  getEl("del-confirm-cancel").addEventListener("click", () => closeModal("modal-admin-confirm"));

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

  getEl("int-legacy-upload").addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    let total = 0;
    for (const f of files) {
      try {
        const parsed = await parseLegacyUpload(f, adm.user);
        for (const rec of parsed.records) {
          await createRecord(rec, adm.user);
          total++;
        }
      } catch (err) {
        showToast(`${f.name}: ${err?.message || "Import error"}`, "err");
      }
    }
    e.target.value = "";
    if (total > 0) {
      await refreshAllAdminData();
      showToast(`Imported ${total} encrypted clinical record(s) into Cloud Firestore.`, "ok");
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
}
