import {
  createRecord,
  updateRecord,
  deleteRecord,
  batchSubmitDrafts,
  unlockRecord,
  resolveStagesForFacility,
  logPiiReveal,
  listWorkflows,
  getTaxonomy
} from "../api/db.js";
import {
  isOnline,
  saveDeviceDraft,
  getDeviceDraft,
  deleteDeviceDraft,
  queueOfflineAction
} from "../api/offline.js";
import {
  esc,
  sanitizeText,
  encryptPIIFields,
  decryptPIIFields,
  getMaskedField,
  canViewUnmaskedPII,
  canEditRecord,
  canDeleteRecord,
  getCurrentStage,
  parseMyKad,
  TIER_LABEL,
  LIFECYCLE_LABEL
} from "../api/security.js";
import {
  downloadWoundcareExcelTemplate,
  parseAndValidateWoundcareExcel,
  exportWoundcarePerReport
} from "../api/integrations.js";
import {
  STATES,
  WOUNDCARE_DATA
} from "./master-data.js";
import {
  showToast,
  showConfirm,
  printHtmlSheet,
  buildOfficialPrintHeader,
  formatDateTime,
  getActiveProgramFilter,
  refreshOfflineBar
} from "./auth-guard.js";

const WOUND_PII_DEFS = [
  { key: "patientName", kind: "name" },
  { key: "patientIc", kind: "id" }
];

let ctx = null;
let activeTaxonomy = null;
let editingRecord = null;
let editingPiiRevealed = false;
let revealedPii = { patientName: "", patientIc: "" };
let inheritedPii = { patientName: null, patientIc: null };
let activeDeviceDraftId = null;
let bulkValidatedRows = [];
let quickFilter = "ALL";
let rapidNewSeq = 0;
const selectedDraftIds = new Set();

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

function getScopedFacilities() {
  const u = ctx.user;
  const all = ctx.facilities || [];
  if (u.role === "HQ" || u.role === "COMMITTEE") return all;
  if (u.role === "JKN" || u.role === "PKD") {
    const st = all.filter((f) => f.state === u.state);
    return st.length ? st : all;
  }
  const own = all.filter((f) => f.id === u.facilityId || f.name === u.facilityName);
  return own.length ? own : all;
}

function resolveActiveProgram(explicit = "") {
  if (explicit && explicit !== "ALL") return explicit;
  if (editingRecord?.program && editingRecord.program !== "ALL") return editingRecord.program;
  const topProg = getActiveProgramFilter();
  if (topProg && topProg !== "ALL") return topProg;
  return ctx?.user?.program || "Medical Programme";
}

function getActiveList(key, fallback) {
  const src = activeTaxonomy?.lists?.[key];
  if (!Array.isArray(src) || !src.length) return [...fallback];
  const out = src
    .filter((item) => typeof item === "string" || item.active !== false)
    .map((item) => (typeof item === "string" ? item : item.label))
    .filter(Boolean);
  return out.length ? out : [...fallback];
}

function getWoundRecords() {
  return (ctx?.getRecords() || []).filter((r) => r.module === "WOUNDCARE");
}

function getTerminalEpisodeSet(records = []) {
  const closed = new Set();
  records.forEach((r) => {
    const oc = r.data?.outcome || "";
    const wUid = r.woundUid || r.data?.woundUid || "";
    if (wUid && (oc === "Healed" || oc === "Died")) {
      closed.add(wUid);
    }
  });
  return closed;
}

function buildGroupedOptions(modernList, convList, placeholder) {
  return `<option value="">${esc(placeholder)}</option>` +
    `<optgroup label="Modern">${modernList.map((x) => `<option value="${esc(x)}">${esc(x)}</option>`).join("")}</optgroup>` +
    `<optgroup label="Conventional">${convList.map((x) => `<option value="${esc(x)}">${esc(x)}</option>`).join("")}</optgroup>`;
}

function classifyMaterial(val, modernList) {
  if (!val) return "";
  const clean = String(val).toLowerCase();
  if (clean.startsWith("others")) return "Modern";
  return modernList.some((m) => String(m).toLowerCase() === clean) ? "Modern" : "Conventional";
}

function buildShellHtml() {
  const curYr = new Date().getFullYear();
  const yrOpts = [curYr + 1, curYr, curYr - 1, curYr - 2]
    .map((y) => `<option value="${y}">${y}</option>`)
    .join("");

  return `
    <div class="page-head">
      <div>
        <div class="page-eyebrow" style="color:var(--violet);">National Wound Care Committee · Clinical Registry</div>
        <h1 class="page-title">KKM Woundcare Registry</h1>
        <p class="page-desc">Longitudinal multi-visit wound tracking (Kes Baru &amp; Kes Ulangan), automatic terminal episode locks, Modern vs. Conventional material analytics, Rapid Grid editor, and PER.1 / PER.2 exports.</p>
      </div>
      <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
        <button type="button" id="wc-btn-export-per" class="btn btn-ok btn-sm">Export PER.1 &amp; PER.2 (.xlsx)</button>
        <div class="seg-tabs">
          <button type="button" class="seg-tab active" data-wc-tab="list">Wound Registry</button>
          <button type="button" class="seg-tab" data-wc-tab="rapid">Rapid Grid</button>
          <button type="button" class="seg-tab" data-wc-tab="form">+ New Visit</button>
          <button type="button" class="seg-tab" data-wc-tab="bulk">Bulk Upload .xlsx</button>
        </div>
      </div>
    </div>

    <div id="wc-pane-list" class="view-pane active" style="display:flex;flex-direction:column;gap:0.9rem;">
      <div id="wc-kpi-strip" class="kpi-grid"></div>

      <div class="card">
        <div class="card-header">
          <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
            <span class="card-title" style="color:var(--violet);">Longitudinal Wound Visit Register</span>
            <span id="wc-count-pill" class="tag tag-violet">0 Visits</span>
          </div>
          <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;">
            <input type="text" id="wc-search" class="inp" placeholder="Search Wound ID, facility, type..." style="width:12.5rem;padding:0.32rem 0.6rem;font-size:0.78rem;">
            <select id="wc-flt-year" class="inp" style="width:auto;padding:0.32rem 0.55rem;font-size:0.78rem;">
              <option value="ALL">All Years</option>
              ${yrOpts}
            </select>
            <select id="wc-flt-type" class="inp" style="width:auto;padding:0.32rem 0.55rem;font-size:0.78rem;"><option value="">All Wound Types</option></select>
            <select id="wc-flt-outcome" class="inp" style="width:auto;padding:0.32rem 0.55rem;font-size:0.78rem;">
              <option value="">All Outcomes</option>
              ${WOUNDCARE_DATA.OUTCOMES.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}
            </select>
            <select id="wc-flt-status" class="inp" style="width:auto;padding:0.32rem 0.55rem;font-size:0.78rem;">
              <option value="">All Lifecycle</option>
              <option value="DRAFT">Draft</option>
              <option value="REJECTED">Returned</option>
              <option value="ACTIVE">In Review</option>
              <option value="FINAL">Finalized</option>
            </select>
          </div>
        </div>
        <div class="tbl-wrap">
          <table class="tbl">
            <thead>
              <tr>
                <th style="width:2.2rem;" class="text-center"><input type="checkbox" id="wc-chk-all" title="Select editable drafts"></th>
                <th>Wound Episode ID</th>
                <th>Visit &amp; Date</th>
                <th>Facility &amp; Discipline</th>
                <th>Patient (Masked PII)</th>
                <th>Wound Type &amp; Size</th>
                <th>Management</th>
                <th>Outcome</th>
                <th>Stage</th>
                <th class="text-right">Actions</th>
              </tr>
            </thead>
            <tbody id="wc-tbody"></tbody>
          </table>
        </div>
      </div>

      <div id="wc-batch-bar" class="batch-bar hidden">
        <div style="font-size:0.82rem;font-weight:700;"><span id="wc-batch-cnt">0</span> editable wound visit draft(s) selected</div>
        <div style="display:flex;gap:0.45rem;">
          <button type="button" id="wc-batch-clear" class="btn btn-sm">Clear</button>
          <button type="button" id="wc-batch-submit" class="btn btn-ok btn-sm">Submit Selected to Approval Queue</button>
        </div>
      </div>
    </div>

    <div id="wc-pane-rapid" class="view-pane">
      <div class="card card-pad" style="display:flex;flex-direction:column;gap:0.8rem;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;">
          <div>
            <div class="card-title" style="color:var(--emerald);">Woundcare Rapid Grid Editor</div>
            <div class="hint">Fast spreadsheet editing for editable wound visits. Terminal episodes (Healed / Died) are automatically locked. Press Enter to jump down.</div>
          </div>
          <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;">
            <span id="wc-rapid-dirty" class="tag tag-brass hidden">0 unsaved</span>
            <button type="button" id="wc-rapid-add" class="btn btn-sm">+ Add Visit Row</button>
            <button type="button" id="wc-rapid-save-draft" class="btn btn-ok btn-sm">Save Drafts</button>
            <button type="button" id="wc-rapid-save-submit" class="btn btn-primary btn-sm">Save &amp; Submit</button>
          </div>
        </div>
        <div class="rapid-grid-wrap">
          <table class="rapid-grid-tbl">
            <thead>
              <tr>
                <th class="rapid-sticky">Wound UID</th>
                <th>Visit Status</th>
                <th>Patient Name *</th>
                <th>MyKad / IC</th>
                <th>Age</th>
                <th>Pt Type</th>
                <th>Discipline</th>
                <th>Consult Date *</th>
                <th>Wound Type *</th>
                <th>Outcome</th>
                <th>Notes</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody id="wc-rapid-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>

    <div id="wc-pane-form" class="view-pane">
      <form id="wc-form" class="card card-pad" style="display:flex;flex-direction:column;gap:0.9rem;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;border-bottom:1px solid var(--border);padding-bottom:0.75rem;">
          <div>
            <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
              <span class="card-title" style="color:var(--violet);">Woundcare Visit Entry</span>
              <span id="wf-mode-tag" class="tag tag-violet">New Episode (Kes Baru)</span>
              <span id="wf-wuid-tag" class="tag tag-accent font-mono">Auto Wound UID</span>
            </div>
            <div class="hint">Complete clinical wound assessment, dressings, and outcome. Supports progressive cloud drafts and encrypted offline device drafts.</div>
          </div>
          <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;">
            <button type="button" id="wf-btn-save-device" class="btn btn-sm">Save on Device</button>
            <button type="button" id="wf-btn-save-draft" class="btn btn-ok btn-sm">Save Cloud Draft</button>
            <button type="button" id="wf-btn-followup" class="btn btn-primary btn-sm hidden">+ Add Follow-Up</button>
            <button type="button" id="wf-btn-unlock" class="btn btn-brass btn-sm hidden">Unlock</button>
            <button type="button" id="wf-btn-reveal" class="btn btn-brass btn-sm hidden">Reveal PII</button>
            <button type="button" id="wf-btn-print" class="btn btn-sm">Print PDF</button>
            <button type="button" id="wf-btn-delete" class="btn btn-danger btn-sm hidden">Delete</button>
            <button type="button" id="wf-btn-reset" class="btn btn-sm">New / Reset</button>
          </div>
        </div>

        <div id="wf-rej-banner" class="alert danger hidden"></div>
        <div id="wf-flag-banner" class="alert warn hidden"></div>
        <div id="wf-terminal-banner" class="alert ok hidden"></div>

        <div class="section-band violet" style="margin:0.2rem 0;">
          <h3>Section A — Patient &amp; Consultation Metadata</h3>
          <span class="tag tag-violet">DEMOGRAPHICS</span>
        </div>

        <div class="form-grid cols-4">
          <div><label class="lbl req" for="wf-state">State</label><select id="wf-state" class="inp" required></select></div>
          <div class="span-2"><label class="lbl req" for="wf-facility">Facility / Hospital / Clinic</label><select id="wf-facility" class="inp" required></select></div>
          <div>
            <label class="lbl" for="wf-wuid">Wound Episode UID</label>
            <input type="text" id="wf-wuid" class="inp font-mono" placeholder="Auto-generated for Kes Baru">
          </div>
        </div>

        <div class="form-grid cols-4">
          <div><label class="lbl req" for="wf-name">Patient Name (Encrypted PII)</label><input type="text" id="wf-name" class="inp" required placeholder="Full name"></div>
          <div>
            <label class="lbl req" for="wf-ic">MyKad / IC (Encrypted PII) <span id="wf-mykad-badge" class="tag tag-emerald hidden">Auto-Filled</span></label>
            <input type="text" id="wf-ic" class="inp font-mono" required placeholder="YYMMDD-PB-NNNN">
          </div>
          <div class="form-grid cols-2" style="gap:0.45rem;">
            <div><label class="lbl" for="wf-age">Age (Yrs)</label><input type="number" id="wf-age" class="inp" min="0" max="125"></div>
            <div>
              <label class="lbl" for="wf-gender">Gender</label>
              <select id="wf-gender" class="inp"><option>Male</option><option>Female</option><option>Unknown</option></select>
            </div>
          </div>
          <div>
            <label class="lbl" for="wf-diabetic">Diabetic Status</label>
            <select id="wf-diabetic" class="inp">${WOUNDCARE_DATA.DIABETIC_STATUSES.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("")}</select>
          </div>
        </div>

        <div class="form-grid cols-4">
          <div>
            <label class="lbl req" for="wf-vstatus">Visit Status</label>
            <select id="wf-vstatus" class="inp" required>${WOUNDCARE_DATA.VISIT_STATUSES.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("")}</select>
          </div>
          <div><label class="lbl req" for="wf-date">Date of Consultation</label><input type="date" id="wf-date" class="inp" required></div>
          <div>
            <label class="lbl" for="wf-ptype">Patient Type</label>
            <select id="wf-ptype" class="inp">${WOUNDCARE_DATA.PATIENT_TYPES.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("")}</select>
          </div>
          <div>
            <label class="lbl" for="wf-ref-dept">Referring Department / Clinic</label>
            <input type="text" id="wf-ref-dept" class="inp" placeholder="e.g. Ortho Clinic / KK">
          </div>
        </div>

        <div class="form-grid cols-2">
          <div>
            <label class="lbl req" for="wf-disc">Clinical Discipline</label>
            <select id="wf-disc" class="inp" required></select>
            <input type="text" id="wf-disc-other" class="inp hidden" placeholder="Specify other discipline..." style="margin-top:0.4rem;">
          </div>
          <div>
            <label class="lbl" for="wf-duration">Duration Before Referral</label>
            <select id="wf-duration" class="inp"></select>
          </div>
        </div>

        <div class="section-band" style="margin:0.2rem 0;">
          <h3>Section B — Clinical Wound Assessment &amp; Dimensions</h3>
          <span class="tag tag-accent">ASSESSMENT</span>
        </div>

        <div class="form-grid cols-3">
          <div><label class="lbl req" for="wf-wtype">Type of Wound</label><select id="wf-wtype" class="inp" required></select></div>
          <div><label class="lbl" for="wf-gsite">General Anatomical Site</label><select id="wf-gsite" class="inp"></select></div>
          <div><label class="lbl" for="wf-ssite">Specific Site / Location</label><input type="text" id="wf-ssite" class="inp" placeholder="e.g. Right plantar hallux"></div>
        </div>

        <div class="form-grid cols-4">
          <div><label class="lbl" for="wf-len">Length (cm)</label><input type="number" step="0.01" min="0" id="wf-len" class="inp font-mono" placeholder="L"></div>
          <div><label class="lbl" for="wf-wid">Width (cm)</label><input type="number" step="0.01" min="0" id="wf-wid" class="inp font-mono" placeholder="W"></div>
          <div><label class="lbl" for="wf-dep">Depth (cm)</label><input type="number" step="0.01" min="0" id="wf-dep" class="inp font-mono" placeholder="D"></div>
          <div>
            <label class="lbl" for="wf-area">Estimated Area (cm²)</label>
            <input type="text" id="wf-area" class="inp font-mono" readonly placeholder="L × W">
          </div>
        </div>

        <div class="section-band emerald" style="margin:0.2rem 0;">
          <h3>Section C — Dressing Management (Modern vs. Conventional) &amp; Outcome</h3>
          <span class="tag tag-emerald">PER.1 &amp; PER.2</span>
        </div>

        <div class="form-grid cols-3">
          <div>
            <label class="lbl" for="wf-sol">Cleansing Solution</label>
            <select id="wf-sol" class="inp"></select>
            <input type="text" id="wf-sol-other" class="inp hidden" placeholder="Specify other solution..." style="margin-top:0.4rem;">
          </div>
          <div>
            <label class="lbl" for="wf-d1">Primary Dressing (Dressing 1)</label>
            <select id="wf-d1" class="inp"></select>
            <input type="text" id="wf-d1-other" class="inp hidden" placeholder="Specify other dressing 1..." style="margin-top:0.4rem;">
          </div>
          <div>
            <label class="lbl" for="wf-d2">Secondary Dressing (Dressing 2)</label>
            <select id="wf-d2" class="inp"></select>
            <input type="text" id="wf-d2-other" class="inp hidden" placeholder="Specify other dressing 2..." style="margin-top:0.4rem;">
          </div>
        </div>

        <div class="form-grid cols-3">
          <div>
            <label class="lbl req" for="wf-outcome">Clinical Outcome</label>
            <select id="wf-outcome" class="inp" required>${WOUNDCARE_DATA.OUTCOMES.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}</select>
          </div>
          <div><label class="lbl" for="wf-discharge">Date of Discharge / Closure</label><input type="date" id="wf-discharge" class="inp"></div>
          <div id="wf-death-wrap" class="hidden">
            <label class="lbl req" for="wf-death-cause" style="color:var(--crimson);">Cause of Death</label>
            <input type="text" id="wf-death-cause" class="inp" placeholder="Specify primary cause of death">
          </div>
        </div>

        <div id="wf-extra-card" class="card-sub hidden" style="padding:0.85rem;">
          <div class="lbl" style="color:var(--violet);margin-bottom:0.55rem;">Additional CMS Woundcare Fields</div>
          <div id="wf-extra-grid" class="form-grid cols-2"></div>
        </div>

        <div>
          <label class="lbl" for="wf-notes">Catatan / Clinical Progress Notes</label>
          <textarea id="wf-notes" class="inp" rows="3" placeholder="Document wound bed status (TIME), exudate, surrounding skin, patient education..."></textarea>
        </div>

        <div style="display:flex;justify-content:flex-end;gap:0.5rem;padding-top:0.75rem;border-top:1px solid var(--border);">
          <button type="button" id="wf-btn-cancel" class="btn">Cancel</button>
          <button type="submit" id="wf-btn-submit" class="btn btn-primary">Finalize &amp; Submit Visit</button>
        </div>
      </form>
    </div>

    <div id="wc-pane-bulk" class="view-pane">
      <div class="card card-pad" style="display:flex;flex-direction:column;gap:0.9rem;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;">
          <div>
            <div class="card-title" style="color:var(--violet);">Woundcare Bulk Upload (.xlsx / .csv)</div>
            <div class="hint">Upload multiple wound visits at once with MyKad Age/Gender auto-fill, automatic Wound UID generation for new episodes, and encrypted PII storage.</div>
          </div>
          <button type="button" id="wc-btn-dl-tpl" class="btn btn-sm">Download 2-Sheet Template (.xlsx)</button>
        </div>

        <label class="dropzone" id="wc-bulk-dz" for="wc-bulk-file">
          <input type="file" id="wc-bulk-file" accept=".xlsx,.xls,.csv" class="hidden">
          <div style="font-weight:800;font-size:0.92rem;">Click to browse or drag &amp; drop Woundcare Excel (.xlsx / .csv)</div>
          <div class="hint" style="margin-top:0.25rem;">Sheet 1: Woundcare_Import · Sheet 2: Reference_Lists</div>
        </label>

        <div id="wc-bulk-preview" class="hidden" style="display:flex;flex-direction:column;gap:0.75rem;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;">
            <div id="wc-bulk-summary" style="font-size:0.82rem;font-weight:700;"></div>
            <div style="display:flex;gap:0.4rem;">
              <select id="wc-bulk-status" class="inp" style="width:auto;padding:0.3rem 0.55rem;font-size:0.76rem;">
                <option value="DRAFT">Import as Editable Drafts</option>
                <option value="ACTIVE">Import &amp; Submit to Queue</option>
              </select>
              <button type="button" id="wc-btn-commit-bulk" class="btn btn-ok btn-sm">Import Valid Visits</button>
            </div>
          </div>
          <div class="tbl-wrap card-sub" style="max-height:18rem;">
            <table class="tbl">
              <thead>
                <tr><th>Row</th><th>Status</th><th>Facility</th><th>Patient</th><th>Date</th><th>Wound Type &amp; Outcome</th><th>Validation</th></tr>
              </thead>
              <tbody id="wc-bulk-tbody"></tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;
}

async function loadWoundcareTaxonomy() {
  activeTaxonomy = await getTaxonomy("WOUNDCARE", resolveActiveProgram());
  const discs = getActiveList("disciplines", WOUNDCARE_DATA.DISCIPLINES);
  const wTypes = getActiveList("woundTypes", WOUNDCARE_DATA.WOUND_TYPES);
  const gSites = getActiveList("generalSites", WOUNDCARE_DATA.GENERAL_SITES);
  const durs = getActiveList("durations", WOUNDCARE_DATA.DURATIONS);
  const solM = getActiveList("solutionsModern", WOUNDCARE_DATA.SOLUTIONS_MODERN);
  const solC = getActiveList("solutionsConventional", WOUNDCARE_DATA.SOLUTIONS_CONVENTIONAL);
  const drM = getActiveList("dressingsModern", WOUNDCARE_DATA.DRESSINGS_MODERN);
  const drC = getActiveList("dressingsConventional", WOUNDCARE_DATA.DRESSINGS_CONVENTIONAL);

  getEl("wc-flt-type").innerHTML = `<option value="">All Wound Types</option>` + wTypes.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("");
  getEl("wf-disc").innerHTML = `<option value="">Select Discipline...</option>` + discs.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join("");
  getEl("wf-wtype").innerHTML = `<option value="">Select Wound Type...</option>` + wTypes.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("");
  getEl("wf-gsite").innerHTML = `<option value="">Select General Site...</option>` + gSites.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  getEl("wf-duration").innerHTML = durs.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join("");
  getEl("wf-sol").innerHTML = buildGroupedOptions(solM, solC, "Select Solution...");
  getEl("wf-d1").innerHTML = buildGroupedOptions(drM, drC, "Select Primary Dressing...");
  getEl("wf-d2").innerHTML = buildGroupedOptions(drM, drC, "Select Secondary Dressing (Optional)...");

  const extraFields = Array.isArray(activeTaxonomy?.extraFields) ? activeTaxonomy.extraFields : [];
  const card = getEl("wf-extra-card");
  const grid = getEl("wf-extra-grid");
  if (!extraFields.length) {
    card.classList.add("hidden");
    grid.innerHTML = "";
  } else {
    card.classList.remove("hidden");
    grid.innerHTML = extraFields.map((ef) => {
      const k = esc(ef.key);
      const lbl = esc(ef.label || ef.key);
      if (ef.type === "select") {
        const opts = (Array.isArray(ef.options) ? ef.options : String(ef.options || "").split(",")).map((s) => s.trim()).filter(Boolean);
        return `<div><label class="lbl ${ef.required ? "req" : ""}" for="wf-ef-${k}">${lbl}</label><select id="wf-ef-${k}" class="inp wf-extra-inp" data-ef-key="${k}"><option value="">Select...</option>${opts.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}</select></div>`;
      }
      if (ef.type === "textarea") {
        return `<div class="span-2"><label class="lbl ${ef.required ? "req" : ""}" for="wf-ef-${k}">${lbl}</label><textarea id="wf-ef-${k}" class="inp wf-extra-inp" data-ef-key="${k}" rows="2"></textarea></div>`;
      }
      const itype = ef.type === "number" ? "number" : ef.type === "date" ? "date" : "text";
      return `<div><label class="lbl ${ef.required ? "req" : ""}" for="wf-ef-${k}">${lbl}</label><input type="${itype}" id="wf-ef-${k}" class="inp wf-extra-inp" data-ef-key="${k}"></div>`;
    }).join("");
  }
}

function populateFormFacilities(selectedState = "", selectedFacId = "") {
  const scoped = getScopedFacilities();
  const stSet = [...new Set(scoped.map((f) => f.state))];
  const statesToShow = stSet.length ? STATES.filter((s) => stSet.includes(s)) : STATES;
  const stSel = getEl("wf-state");
  stSel.innerHTML = statesToShow.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  if (selectedState && statesToShow.includes(selectedState)) stSel.value = selectedState;
  else if (ctx.user.state && statesToShow.includes(ctx.user.state)) stSel.value = ctx.user.state;
  filterWoundFacilities(selectedFacId);
}

function filterWoundFacilities(preferredFacId = "") {
  const st = gv("wf-state");
  const scoped = getScopedFacilities().filter((f) => f.state === st);
  const list = scoped.length ? scoped : getScopedFacilities();
  const facSel = getEl("wf-facility");
  facSel.innerHTML = list.map((f) => `<option value="${esc(f.id)}">${esc(f.name)} (${esc(f.type)})</option>`).join("");
  if (preferredFacId && list.some((f) => f.id === preferredFacId)) facSel.value = preferredFacId;
  else if (ctx.user.facilityId && list.some((f) => f.id === ctx.user.facilityId)) facSel.value = ctx.user.facilityId;
}

function toggleOtherField(selId, othId) {
  const isOth = gv(selId).toUpperCase() === "OTHERS";
  getEl(othId)?.classList.toggle("hidden", !isOth);
}

function setDropdownWithOther(selId, othId, dbVal) {
  const sel = getEl(selId);
  const oth = getEl(othId);
  if (!sel) return;
  if (!dbVal) {
    sel.value = "";
    oth?.classList.add("hidden");
    return;
  }
  const hasOpt = Array.from(sel.options).some((o) => o.value === dbVal);
  if (hasOpt) {
    sel.value = dbVal;
    oth?.classList.add("hidden");
  } else {
    sel.value = "Others";
    if (oth) {
      oth.classList.remove("hidden");
      oth.value = String(dbVal).startsWith("Others - ") ? String(dbVal).slice(9) : dbVal;
    }
  }
}

function getDropdownWithOther(selId, othId) {
  const v = gv(selId);
  if (v.toUpperCase() === "OTHERS") {
    const extra = sanitizeText(gv(othId), 120);
    return extra ? `Others - ${extra}` : "Others";
  }
  return v;
}

function updateAreaCalc() {
  const l = parseFloat(gv("wf-len"));
  const w = parseFloat(gv("wf-wid"));
  setVal("wf-area", Number.isFinite(l) && Number.isFinite(w) && l > 0 && w > 0 ? (l * w).toFixed(2) : "");
}

function syncDeathVisibility() {
  const isDead = gv("wf-outcome") === "Died";
  getEl("wf-death-wrap").classList.toggle("hidden", !isDead);
  getEl("wf-death-cause").required = isDead;
}

function setWcSubTab(tab) {
  document.querySelectorAll("[data-wc-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.wcTab === tab);
  });
  ["list", "rapid", "form", "bulk"].forEach((k) => {
    getEl(`wc-pane-${k}`)?.classList.toggle("active", k === tab);
  });
  if (tab === "list") renderWoundcareList();
  if (tab === "rapid") renderRapidGrid();
}

function updateWcBatchBar() {
  const cnt = selectedDraftIds.size;
  getEl("wc-batch-cnt").textContent = String(cnt);
  getEl("wc-batch-bar").classList.toggle("hidden", cnt === 0);
}

export function renderWoundcareList() {
  if (!ctx) return;
  const allVisits = getWoundRecords();
  const closedEpisodes = getTerminalEpisodeSet(allVisits);

  const uniqueWounds = new Set(allVisits.map((r) => r.woundUid || r.data?.woundUid || r.ref));
  const uniquePatients = new Set(allVisits.map((r) => getMaskedField(r.data?.patientIc, "id") + "|" + getMaskedField(r.data?.patientName, "name")));
  const opCnt = allVisits.filter((r) => (r.data?.patientType || "Outpatient") !== "Inpatient").length;
  const ipCnt = allVisits.length - opCnt;
  const activeCnt = allVisits.filter((r) => (r.data?.outcome || "Active") === "Active").length;
  const healedCnt = allVisits.filter((r) => r.data?.outcome === "Healed").length;

  const strip = getEl("wc-kpi-strip");
  if (strip) {
    strip.innerHTML = [
      ["ALL", "Total Dressings / Visits", allVisits.length, `${opCnt} OP / ${ipCnt} IP`, "violet"],
      ["ACTIVE", "Active Wounds", activeCnt, `${uniqueWounds.size} unique episodes`, ""],
      ["HEALED", "Healed Episodes", healedCnt, `${uniquePatients.size} unique patients`, "emerald"],
      ["DRAFT", "Editable Drafts", allVisits.filter((r) => r.status === "DRAFT" || r.status === "REJECTED").length, "Draft / Returned visits", "brass"]
    ].map(([k, lbl, val, sub, cls]) => `
      <div class="kpi-card clickable ${cls} ${quickFilter === k ? "active-filter" : ""}" data-wc-qf="${k}">
        <div class="kpi-label">${esc(lbl)}</div>
        <div class="kpi-val">${val}</div>
        <div class="kpi-sub">${esc(sub)}</div>
      </div>`).join("");

    strip.querySelectorAll("[data-wc-qf]").forEach((c) => {
      c.addEventListener("click", () => {
        quickFilter = quickFilter === c.dataset.wcQf ? "ALL" : c.dataset.wcQf;
        renderWoundcareList();
      });
    });
  }

  const q = gv("wc-search").toLowerCase();
  const fYr = gv("wc-flt-year") || "ALL";
  const fTy = gv("wc-flt-type");
  const fOc = gv("wc-flt-outcome");
  const fSt = gv("wc-flt-status");

  let rows = [...allVisits];
  if (quickFilter === "ACTIVE") rows = rows.filter((r) => (r.data?.outcome || "Active") === "Active");
  else if (quickFilter === "HEALED") rows = rows.filter((r) => r.data?.outcome === "Healed");
  else if (quickFilter === "DRAFT") rows = rows.filter((r) => r.status === "DRAFT" || r.status === "REJECTED");

  if (fYr !== "ALL") rows = rows.filter((r) => String(r.data?.consultationDate || r.date || "").startsWith(fYr));
  if (fTy) rows = rows.filter((r) => r.data?.woundType === fTy);
  if (fOc) rows = rows.filter((r) => (r.data?.outcome || "Active") === fOc);
  if (fSt) rows = rows.filter((r) => r.status === fSt);
  if (q) {
    rows = rows.filter((r) => {
      const d = r.data || {};
      const hay = `${r.woundUid || ""} ${r.ref} ${r.facilityName} ${r.state} ${d.woundType || ""} ${d.discipline || ""} ${d.solution || ""} ${d.dressing1 || ""}`.toLowerCase();
      return hay.includes(q);
    });
  }

  getEl("wc-count-pill").textContent = `${rows.length} Visit${rows.length !== 1 ? "s" : ""}`;
  const tbody = getEl("wc-tbody");
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="empty-state">No wound visits match the active filter. Click "+ New Visit" or "Rapid Grid" to log a case.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.map((r) => {
    const d = r.data || {};
    const wUid = r.woundUid || d.woundUid || r.ref;
    const oc = d.outcome || "Active";
    const isTerminal = oc === "Healed" || oc === "Died" || closedEpisodes.has(wUid);
    const ocCls = oc === "Healed" ? "tag-emerald" : oc === "Died" || oc === "Amputation" ? "tag-crimson" : "tag-brass";
    const canEdit = canEditRecord(r, ctx.user);
    const canBatch = ["DRAFT", "REJECTED", "UNLOCKED"].includes(r.status) && canEdit;
    const stageLbl = ["DRAFT", "REJECTED", "UNLOCKED"].includes(r.status) ? LIFECYCLE_LABEL[r.status] : (TIER_LABEL[getCurrentStage(r)] || r.status);
    const areaTxt = d.areaCm2 ? `${d.areaCm2} cm²` : (d.lengthCm && d.widthCm ? `${(d.lengthCm * d.widthCm).toFixed(1)} cm²` : "—");

    return `
      <tr>
        <td class="text-center">${canBatch ? `<input type="checkbox" class="wc-row-chk" value="${esc(r.id)}" ${selectedDraftIds.has(r.id) ? "checked" : ""}>` : ""}</td>
        <td>
          <div class="font-mono" style="font-weight:800;color:var(--accent);">${esc(wUid)}</div>
          <div class="font-mono" style="font-size:0.68rem;color:var(--dim);">${esc(r.ref)}${isTerminal ? " 🔒" : ""}</div>
        </td>
        <td>
          <span class="tag ${d.visitStatus === "Kes Baru" ? "tag-accent" : "tag-neutral"}">${esc(d.visitStatus || "Kes Baru")}</span>
          <div class="font-mono" style="font-size:0.72rem;margin-top:0.2rem;">${esc(d.consultationDate || r.date)}</div>
        </td>
        <td>
          <div style="font-weight:700;font-size:0.78rem;">${esc(r.facilityName)}</div>
          <div style="font-size:0.7rem;color:var(--muted);">${esc(d.discipline || "—")} · ${esc(d.patientType || "Outpatient")}</div>
        </td>
        <td>
          <div style="font-weight:700;font-size:0.78rem;">${esc(getMaskedField(d.patientName, "name"))}</div>
          <div class="font-mono" style="font-size:0.7rem;color:var(--muted);">${esc(getMaskedField(d.patientIc, "id"))} · ${esc(d.age || "—")}y</div>
        </td>
        <td>
          <div style="font-weight:700;font-size:0.78rem;">${esc(d.woundType || "—")}</div>
          <div style="font-size:0.7rem;color:var(--muted);">${esc(d.generalSite || "—")} · ${esc(areaTxt)}</div>
        </td>
        <td style="max-width:12rem;font-size:0.72rem;color:var(--muted);">
          <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(d.solution || "—")}</div>
          <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text);">${esc(d.dressing1 || "—")}</div>
        </td>
        <td><span class="tag ${ocCls}">${esc(oc)}</span></td>
        <td><span class="tag ${r.status === "FINAL" ? "tag-emerald" : r.status === "REJECTED" ? "tag-crimson" : r.status === "DRAFT" ? "tag-violet" : "tag-accent"}">${esc(stageLbl)}</span></td>
        <td class="text-right" style="white-space:nowrap;">
          ${!isTerminal ? `<button type="button" class="btn btn-ok btn-xs" data-wc-fu="${esc(r.id)}" title="Add Follow-Up Visit (Kes Ulangan)">+ Follow-Up</button>` : ""}
          <button type="button" class="btn btn-xs ${canEdit ? "btn-primary" : ""}" data-wc-open="${esc(r.id)}">${canEdit ? "Edit" : "View"}</button>
          <button type="button" class="btn btn-xs" data-wc-wf="${esc(r.id)}">WF</button>
        </td>
      </tr>`;
  }).join("");

  tbody.querySelectorAll(".wc-row-chk").forEach((chk) => {
    chk.addEventListener("change", () => {
      if (chk.checked) selectedDraftIds.add(chk.value);
      else selectedDraftIds.delete(chk.value);
      updateWcBatchBar();
    });
  });
  tbody.querySelectorAll("[data-wc-fu]").forEach((b) => {
    b.addEventListener("click", () => startFollowUpFromRecord(b.dataset.wcFu));
  });
  tbody.querySelectorAll("[data-wc-open]").forEach((b) => {
    b.addEventListener("click", () => openWoundcareDetail(b.dataset.wcOpen));
  });
  tbody.querySelectorAll("[data-wc-wf]").forEach((b) => {
    b.addEventListener("click", () => ctx.onOpenWorkflowModal?.(b.dataset.wcWf));
  });
}

function buildRapidWoundRowHtml(r = null) {
  const isNew = !r;
  const d = r?.data || {};
  const rowKey = r?.id || `new_${++rapidNewSeq}`;
  const today = new Date().toISOString().slice(0, 10);
  const discs = getActiveList("disciplines", WOUNDCARE_DATA.DISCIPLINES);
  const wTypes = getActiveList("woundTypes", WOUNDCARE_DATA.WOUND_TYPES);
  const isTerminal = !isNew && (d.outcome === "Healed" || d.outcome === "Died");
  const optList = (arr, cur) => arr.map((x) => `<option value="${esc(x)}" ${String(x) === String(cur) ? "selected" : ""}>${esc(x)}</option>`).join("");
  const disAttr = isTerminal ? "disabled" : "";

  return `
    <tr data-wrg-key="${esc(rowKey)}" class="${isNew ? "row-new row-dirty" : ""} ${isTerminal ? "row-terminal" : ""}">
      <td class="rapid-sticky">
        ${isNew
          ? `<span class="tag tag-emerald">NEW</span> <button type="button" class="btn btn-xs btn-ghost wrg-rem-new" style="color:var(--crimson);">✕</button>`
          : `<span class="font-mono" style="font-weight:700;font-size:0.74rem;">${esc(r.woundUid || d.woundUid || r.ref)}${isTerminal ? " 🔒" : ""}</span>`}
      </td>
      <td><select class="rapid-sel" data-k="visitStatus" ${disAttr}>${optList(WOUNDCARE_DATA.VISIT_STATUSES, d.visitStatus || "Kes Baru")}</select></td>
      <td><input type="text" class="rapid-inp" data-k="patientName" value="${esc(isNew ? "" : getMaskedField(d.patientName, "name"))}" placeholder="Patient Name" ${disAttr}></td>
      <td><input type="text" class="rapid-inp font-mono wrg-ic" data-k="patientIc" value="${esc(isNew ? "" : getMaskedField(d.patientIc, "id"))}" placeholder="MyKad / IC" ${disAttr}></td>
      <td><input type="number" class="rapid-inp" data-k="age" value="${esc(d.age || "")}" style="min-width:4rem;" ${disAttr}></td>
      <td><select class="rapid-sel" data-k="patientType" ${disAttr}>${optList(WOUNDCARE_DATA.PATIENT_TYPES, d.patientType || "Outpatient")}</select></td>
      <td><select class="rapid-sel" data-k="discipline" ${disAttr}>${optList(discs, d.discipline || discs[0])}</select></td>
      <td><input type="date" class="rapid-inp" data-k="consultationDate" value="${esc(d.consultationDate || r?.date || today)}" ${disAttr}></td>
      <td><select class="rapid-sel" data-k="woundType" ${disAttr}>${optList(wTypes, d.woundType || wTypes[0])}</select></td>
      <td><select class="rapid-sel" data-k="outcome" ${disAttr}>${optList(WOUNDCARE_DATA.OUTCOMES, d.outcome || "Active")}</select></td>
      <td><input type="text" class="rapid-inp" data-k="notes" value="${esc(d.notes || "")}" placeholder="Notes..." ${disAttr}></td>
      <td class="rapid-pad"><span class="tag ${r?.status === "REJECTED" ? "tag-crimson" : "tag-violet"}">${esc(isNew ? "NEW" : r.status)}</span></td>
    </tr>`;
}

function updateWcRapidDirty() {
  const cnt = document.querySelectorAll("#wc-rapid-tbody tr.row-dirty, #wc-rapid-tbody tr.row-new").length;
  const badge = getEl("wc-rapid-dirty");
  if (!badge) return;
  badge.textContent = `${cnt} unsaved row${cnt !== 1 ? "s" : ""}`;
  badge.classList.toggle("hidden", cnt === 0);
}

function renderRapidGrid() {
  const tbody = getEl("wc-rapid-tbody");
  if (!tbody) return;
  const editable = getWoundRecords()
    .filter((r) => ["DRAFT", "REJECTED", "UNLOCKED"].includes(r.status) && canEditRecord(r, ctx.user))
    .slice(0, 100);
  if (!editable.length) {
    tbody.innerHTML = `<tr id="wc-rapid-empty"><td colspan="12" class="empty-state">No editable Woundcare drafts found. Click "+ Add Visit Row" to enter visits rapidly.</td></tr>`;
  } else {
    tbody.innerHTML = editable.map((r) => buildRapidWoundRowHtml(r)).join("");
  }
  updateWcRapidDirty();
}

async function saveRapidWoundRows(submitToQueue = false) {
  const dirtyTrs = Array.from(document.querySelectorAll("#wc-rapid-tbody tr.row-dirty, #wc-rapid-tbody tr.row-new"));
  if (!dirtyTrs.length) return showToast("No modified rows to save.", "info");

  let invalid = 0;
  const items = [];
  dirtyTrs.forEach((tr) => {
    const key = tr.dataset.wrgKey;
    const isNew = key.startsWith("new_");
    const gc = (k) => tr.querySelector(`[data-k="${k}"]`)?.value || "";
    const patientName = gc("patientName").trim();
    const consultationDate = gc("consultationDate").trim();
    const woundType = gc("woundType");
    if ((isNew && !patientName) || !consultationDate || !woundType) {
      tr.classList.add("row-invalid");
      invalid++;
      return;
    }
    items.push({
      key,
      isNew,
      visitStatus: gc("visitStatus"),
      patientName,
      patientIc: gc("patientIc").trim(),
      age: gc("age").trim(),
      patientType: gc("patientType"),
      discipline: gc("discipline"),
      consultationDate,
      woundType,
      outcome: gc("outcome"),
      notes: gc("notes").trim()
    });
  });

  if (invalid > 0) return showToast(`${invalid} row(s) missing Patient Name, Date, or Wound Type.`, "warn");

  const ok = await showConfirm({
    title: submitToQueue ? "Save & Submit Wound Visits?" : "Save Rapid Grid Drafts?",
    message: `${submitToQueue ? "Save and submit" : "Save as Draft"} ${items.length} wound visit row(s)?`,
    confirmText: submitToQueue ? "Save & Submit" : "Save Drafts",
    variant: submitToQueue ? "primary" : "ok"
  });
  if (!ok) return;

  const btn = getEl(submitToQueue ? "wc-rapid-save-submit" : "wc-rapid-save-draft");
  btn.disabled = true;
  let created = 0;
  let updated = 0;

  try {
    const facObj = (ctx.facilities || []).find((f) => f.id === ctx.user.facilityId) || getScopedFacilities()[0];
    const stages = await resolveStagesForFacility("WOUNDCARE", facObj);
    const wfs = await listWorkflows();
    const slaDue = new Date(Date.now() + (wfs.WOUNDCARE?.slaDays || 14) * 86400000).toISOString();

    for (const item of items) {
      if (item.isNew) {
        const wUid = `WC-${facObj?.code || "MOH"}-${item.consultationDate.slice(0, 4)}-${String(Date.now()).slice(-4)}${created + 1}`;
        const raw = {
          woundUid: wUid,
          visitStatus: item.visitStatus,
          consultationDate: item.consultationDate,
          patientName: sanitizeText(item.patientName, 140),
          patientIc: sanitizeText(item.patientIc, 40),
          age: sanitizeText(item.age, 12),
          gender: parseMyKad(item.patientIc).gender || "Unknown",
          diabeticStatus: "Unknown",
          patientType: item.patientType,
          discipline: item.discipline,
          woundType: item.woundType,
          outcome: item.outcome,
          notes: sanitizeText(item.notes, 1000)
        };
        const enc = await encryptPIIFields(raw, WOUND_PII_DEFS);
        await createRecord({
          module: "WOUNDCARE",
          ref: `${wUid}-V1`,
          woundUid: wUid,
          date: item.consultationDate,
          state: facObj?.state || ctx.user.state || "Selangor",
          pkdId: facObj?.pkdId || "",
          facilityId: facObj?.id || ctx.user.facilityId || "",
          facilityName: facObj?.name || ctx.user.facilityName || "",
          program: facObj?.program || resolveActiveProgram(),
          stages,
          stageIdx: 0,
          status: submitToQueue ? "ACTIVE" : "DRAFT",
          slaDueAt: slaDue,
          data: enc,
          initialRemarks: "Created via Woundcare Rapid Grid"
        }, ctx.user);
        created++;
      } else {
        const cur = getWoundRecords().find((r) => r.id === item.key);
        if (!cur) continue;
        const prevD = cur.data || {};
        const nextRaw = {
          ...prevD,
          visitStatus: item.visitStatus,
          age: sanitizeText(item.age, 12),
          patientType: item.patientType,
          discipline: item.discipline,
          consultationDate: item.consultationDate,
          woundType: item.woundType,
          outcome: item.outcome,
          notes: sanitizeText(item.notes, 1000)
        };
        if (item.patientName && item.patientName !== getMaskedField(prevD.patientName, "name")) nextRaw.patientName = item.patientName;
        if (item.patientIc && item.patientIc !== getMaskedField(prevD.patientIc, "id")) nextRaw.patientIc = item.patientIc;
        const enc = await encryptPIIFields(nextRaw, WOUND_PII_DEFS);
        await updateRecord(
          cur.id,
          {
            date: item.consultationDate,
            status: submitToQueue ? "ACTIVE" : cur.status,
            stageIdx: submitToQueue ? 0 : cur.stageIdx,
            rejectionReason: submitToQueue ? "" : (cur.rejectionReason || ""),
            data: enc
          },
          ctx.user,
          submitToQueue ? "Submitted via Woundcare Rapid Grid" : "Updated via Woundcare Rapid Grid",
          "Zero-wipe rapid grid edit"
        );
        updated++;
      }
    }

    await ctx.refreshRecords();
    renderRapidGrid();
    showToast(`Saved ${created} new and ${updated} updated wound visit(s).`, "ok");
  } catch (err) {
    showToast(err?.message || "Rapid Grid save failed.", "err");
  } finally {
    btn.disabled = false;
  }
}

function collectWoundFormData() {
  const solM = getActiveList("solutionsModern", WOUNDCARE_DATA.SOLUTIONS_MODERN);
  const drM = getActiveList("dressingsModern", WOUNDCARE_DATA.DRESSINGS_MODERN);
  const sol = getDropdownWithOther("wf-sol", "wf-sol-other");
  const d1 = getDropdownWithOther("wf-d1", "wf-d1-other");
  const d2 = getDropdownWithOther("wf-d2", "wf-d2-other");
  const len = parseFloat(gv("wf-len"));
  const wid = parseFloat(gv("wf-wid"));
  const dep = parseFloat(gv("wf-dep"));
  const extraFields = {};
  document.querySelectorAll("#wf-extra-grid .wf-extra-inp").forEach((el) => {
    extraFields[el.dataset.efKey] = sanitizeText(el.value, 1000);
  });

  return {
    woundUid: sanitizeText(gv("wf-wuid"), 60),
    visitStatus: gv("wf-vstatus") || "Kes Baru",
    consultationDate: gv("wf-date"),
    patientName: sanitizeText(gv("wf-name"), 140),
    patientIc: sanitizeText(gv("wf-ic"), 40),
    age: sanitizeText(gv("wf-age"), 12),
    gender: gv("wf-gender") || "Unknown",
    diabeticStatus: gv("wf-diabetic") || "Unknown",
    patientType: gv("wf-ptype") || "Outpatient",
    discipline: getDropdownWithOther("wf-disc", "wf-disc-other"),
    referringDept: sanitizeText(gv("wf-ref-dept"), 120),
    woundType: gv("wf-wtype"),
    durationBeforeReferral: gv("wf-duration"),
    generalSite: gv("wf-gsite"),
    specificSite: sanitizeText(gv("wf-ssite"), 140),
    lengthCm: Number.isFinite(len) ? len : "",
    widthCm: Number.isFinite(wid) ? wid : "",
    depthCm: Number.isFinite(dep) ? dep : "",
    areaCm2: Number.isFinite(len) && Number.isFinite(wid) && len > 0 && wid > 0 ? Number((len * wid).toFixed(2)) : "",
    solution: sol,
    solutionCategory: classifyMaterial(sol, solM),
    dressing1: d1,
    dressing1Category: classifyMaterial(d1, drM),
    dressing2: d2,
    dressing2Category: classifyMaterial(d2, drM),
    outcome: gv("wf-outcome") || "Active",
    dischargeDate: gv("wf-discharge"),
    causeOfDeath: gv("wf-outcome") === "Died" ? sanitizeText(gv("wf-death-cause"), 200) : "",
    notes: sanitizeText(gv("wf-notes"), 1500),
    extraFields
  };
}

async function prepareEncryptedWoundData(raw) {
  const out = { ...raw };
  if (inheritedPii.patientName && out.patientName === getMaskedField(inheritedPii.patientName, "name")) {
    out.patientName = inheritedPii.patientName;
  }
  if (inheritedPii.patientIc && out.patientIc === getMaskedField(inheritedPii.patientIc, "id")) {
    out.patientIc = inheritedPii.patientIc;
  }
  if (editingRecord && !editingPiiRevealed) {
    const prev = editingRecord.data || {};
    if (prev.patientName && out.patientName === getMaskedField(prev.patientName, "name")) out.patientName = prev.patientName;
    if (prev.patientIc && out.patientIc === getMaskedField(prev.patientIc, "id")) out.patientIc = prev.patientIc;
  }
  return encryptPIIFields(out, WOUND_PII_DEFS);
}

function resetWoundForm() {
  editingRecord = null;
  editingPiiRevealed = false;
  revealedPii = { patientName: "", patientIc: "" };
  inheritedPii = { patientName: null, patientIc: null };
  activeDeviceDraftId = null;

  const form = getEl("wc-form");
  form.reset();
  form.querySelectorAll("input,select,textarea").forEach((el) => {
    el.disabled = false;
    el.readOnly = el.id === "wf-area";
  });

  setVal("wf-date", new Date().toISOString().slice(0, 10));
  setVal("wf-vstatus", "Kes Baru");
  setVal("wf-outcome", "Active");
  populateFormFacilities();

  ["wf-disc-other", "wf-sol-other", "wf-d1-other", "wf-d2-other", "wf-death-wrap", "wf-mykad-badge", "wf-rej-banner", "wf-flag-banner", "wf-terminal-banner"].forEach((id) => {
    getEl(id)?.classList.add("hidden");
  });
  getEl("wf-death-cause").required = false;
  getEl("wf-mode-tag").textContent = "New Episode (Kes Baru)";
  getEl("wf-wuid-tag").textContent = "Auto Wound UID";
  getEl("wf-btn-save-draft").classList.remove("hidden");
  getEl("wf-btn-submit").classList.remove("hidden");
  getEl("wf-btn-followup").classList.add("hidden");
  getEl("wf-btn-unlock").classList.add("hidden");
  getEl("wf-btn-reveal").classList.add("hidden");
  getEl("wf-btn-delete").classList.add("hidden");
}

function hydrateWoundForm(d = {}, recMeta = null) {
  setVal("wf-wuid", recMeta?.woundUid || d.woundUid || "");
  setVal("wf-vstatus", d.visitStatus || "Kes Baru");
  setVal("wf-date", d.consultationDate || recMeta?.date || new Date().toISOString().slice(0, 10));
  setVal("wf-name", recMeta ? getMaskedField(d.patientName, "name") : (d.patientName || ""));
  setVal("wf-ic", recMeta ? getMaskedField(d.patientIc, "id") : (d.patientIc || ""));
  setVal("wf-age", d.age || "");
  setVal("wf-gender", d.gender || "Unknown");
  setVal("wf-diabetic", d.diabeticStatus || "Unknown");
  setVal("wf-ptype", d.patientType || "Outpatient");
  setVal("wf-ref-dept", d.referringDept || "");
  setDropdownWithOther("wf-disc", "wf-disc-other", d.discipline || "");
  setVal("wf-duration", d.durationBeforeReferral || WOUNDCARE_DATA.DURATIONS[0]);
  setVal("wf-wtype", d.woundType || "");
  setVal("wf-gsite", d.generalSite || "");
  setVal("wf-ssite", d.specificSite || "");
  setVal("wf-len", d.lengthCm ?? "");
  setVal("wf-wid", d.widthCm ?? "");
  setVal("wf-dep", d.depthCm ?? "");
  updateAreaCalc();
  setDropdownWithOther("wf-sol", "wf-sol-other", d.solution || "");
  setDropdownWithOther("wf-d1", "wf-d1-other", d.dressing1 || "");
  setDropdownWithOther("wf-d2", "wf-d2-other", d.dressing2 || "");
  setVal("wf-outcome", d.outcome || "Active");
  setVal("wf-discharge", d.dischargeDate || "");
  setVal("wf-death-cause", d.causeOfDeath || "");
  setVal("wf-notes", d.notes || "");
  syncDeathVisibility();

  Object.entries(d.extraFields || {}).forEach(([k, v]) => setVal(`wf-ef-${k}`, v));
}

export function openWoundcareDetail(recordId) {
  const rec = getWoundRecords().find((r) => r.id === recordId);
  if (!rec) return showToast("Woundcare record not found in your scope.", "err");
  resetWoundForm();
  editingRecord = rec;
  const d = rec.data || {};
  const wUid = rec.woundUid || d.woundUid || rec.ref;
  const closed = getTerminalEpisodeSet(getWoundRecords());
  const isTerminal = d.outcome === "Healed" || d.outcome === "Died" || closed.has(wUid);
  const editable = canEditRecord(rec, ctx.user);

  populateFormFacilities(rec.state, rec.facilityId);
  hydrateWoundForm(d, rec);

  getEl("wf-mode-tag").textContent = `${d.visitStatus || "Visit"} · ${LIFECYCLE_LABEL[rec.status] || rec.status}`;
  getEl("wf-wuid-tag").textContent = wUid;

  if (!editable) {
    getEl("wc-form").querySelectorAll("input,select,textarea").forEach((el) => {
      el.disabled = true;
    });
  }
  getEl("wf-btn-save-draft").classList.toggle("hidden", !editable);
  getEl("wf-btn-submit").classList.toggle("hidden", !editable);
  getEl("wf-btn-followup").classList.toggle("hidden", isTerminal);
  const canUnlock = !editable && ["HQ", "JKN", "FACILITY_APPROVER"].includes(ctx.user.role) && (rec.status === "ACTIVE" || rec.status === "FINAL");
  getEl("wf-btn-unlock").classList.toggle("hidden", !canUnlock);
  getEl("wf-btn-reveal").classList.toggle("hidden", !canViewUnmaskedPII(ctx.user));
  getEl("wf-btn-delete").classList.toggle("hidden", !canDeleteRecord(rec, ctx.user));

  if (rec.status === "REJECTED" && rec.rejectionReason) {
    getEl("wf-rej-banner").classList.remove("hidden");
    getEl("wf-rej-banner").innerHTML = `<div><strong>Returned for Correction:</strong> ${esc(rec.rejectionReason)}</div>`;
  }
  if (rec.isFlagged && (rec.flagReasons || []).length) {
    getEl("wf-flag-banner").classList.remove("hidden");
    getEl("wf-flag-banner").innerHTML = `<div><strong>Priority Flag Alert:</strong> ${esc(rec.flagReasons.join(" · "))}</div>`;
  }
  if (isTerminal) {
    getEl("wf-terminal-banner").classList.remove("hidden");
    getEl("wf-terminal-banner").innerHTML = `<div><strong>Episode Closed (${esc(d.outcome)}):</strong> Follow-up visits are locked for episode ${esc(wUid)}.</div>`;
  }

  setWcSubTab("form");
}

function startFollowUpFromRecord(recordId) {
  const src = getWoundRecords().find((r) => r.id === recordId);
  if (!src) return;
  const d = src.data || {};
  const wUid = src.woundUid || d.woundUid || src.ref;
  resetWoundForm();
  inheritedPii = {
    patientName: d.patientName || null,
    patientIc: d.patientIc || null
  };
  populateFormFacilities(src.state, src.facilityId);
  hydrateWoundForm({
    ...d,
    woundUid: wUid,
    visitStatus: "Kes Ulangan",
    consultationDate: new Date().toISOString().slice(0, 10),
    outcome: "Active",
    dischargeDate: "",
    causeOfDeath: "",
    notes: ""
  }, src);
  getEl("wf-mode-tag").textContent = "Follow-Up Visit (Kes Ulangan)";
  getEl("wf-wuid-tag").textContent = wUid;
  setWcSubTab("form");
  showToast(`Pre-filled follow-up (Kes Ulangan) for episode ${wUid}.`, "info");
}

export async function resumeWoundcareDeviceDraft(draftId) {
  const item = await getDeviceDraft(draftId);
  if (!item || item.module !== "WOUNDCARE") return;
  const p = item.data || {};
  resetWoundForm();
  activeDeviceDraftId = item.id;
  populateFormFacilities(p.state || "", p.facilityId || "");
  hydrateWoundForm(p.raw || {}, null);
  getEl("wf-mode-tag").textContent = "Device Draft (Offline)";
  setWcSubTab("form");
  showToast("Resumed encrypted Woundcare draft from this device.", "info");
}

async function saveWoundDeviceDraft() {
  const raw = collectWoundFormData();
  const saved = await saveDeviceDraft({
    id: activeDeviceDraftId || undefined,
    module: "WOUNDCARE",
    ref: raw.woundUid || "WC-DRAFT",
    title: `Woundcare Draft — ${raw.woundType || "Visit"} (${raw.consultationDate || ""})`,
    ownerUid: ctx.user.uid,
    program: resolveActiveProgram(),
    data: {
      state: gv("wf-state"),
      facilityId: gv("wf-facility"),
      raw
    }
  });
  activeDeviceDraftId = saved.id;
  await refreshOfflineBar();
  showToast("Woundcare draft saved securely on this device (AES-GCM encrypted).", "ok");
}

async function persistWoundVisit(asDraft = false) {
  const raw = collectWoundFormData();
  if (!raw.patientName || !raw.consultationDate || !raw.woundType) {
    return showToast("Patient Name, Consultation Date, and Wound Type are required.", "warn");
  }
  if (!asDraft && raw.outcome === "Died" && !raw.causeOfDeath) {
    return showToast("Cause of Death is required when Outcome is Died.", "warn");
  }

  if (!isOnline() && asDraft) {
    await saveWoundDeviceDraft();
    showToast("Offline detected — saved as encrypted Device Draft instead.", "warn");
    return;
  }

  const btn = getEl(asDraft ? "wf-btn-save-draft" : "wf-btn-submit");
  btn.disabled = true;

  try {
    const facId = gv("wf-facility");
    const facObj = (ctx.facilities || []).find((f) => f.id === facId);
    const existingAll = getWoundRecords();
    const wUid = raw.woundUid || `WC-${facObj?.code || "MOH"}-${raw.consultationDate.slice(0, 4)}-${String(existingAll.length + 1).padStart(3, "0")}`;
    raw.woundUid = wUid;

    const visitCount = existingAll.filter((r) => (r.woundUid || r.data?.woundUid) === wUid).length;
    const ref = editingRecord?.ref || `${wUid}-V${visitCount + 1}`;
    const encrypted = await prepareEncryptedWoundData(raw);
    const stages = await resolveStagesForFacility("WOUNDCARE", facObj);
    const wfs = await listWorkflows();
    const slaDue = new Date(Date.now() + (wfs.WOUNDCARE?.slaDays || 14) * 86400000).toISOString();

    if (!isOnline()) {
      await queueOfflineAction({
        kind: editingRecord ? "RECORD_UPDATE" : "RECORD_CREATE",
        module: "WOUNDCARE",
        label: `Woundcare ${ref} (${raw.woundType})`,
        ownerUid: ctx.user.uid,
        payload: editingRecord
          ? {
              recordId: editingRecord.id,
              patch: { date: raw.consultationDate, woundUid: wUid, status: "ACTIVE", stageIdx: 0, rejectionReason: "", data: encrypted },
              auditAction: "Woundcare Submitted (Offline Queue)",
              remarks: `${raw.visitStatus} · ${raw.woundType}`
            }
          : {
              module: "WOUNDCARE",
              ref,
              woundUid: wUid,
              date: raw.consultationDate,
              state: facObj?.state || gv("wf-state"),
              pkdId: facObj?.pkdId || "",
              facilityId: facObj?.id || facId,
              facilityName: facObj?.name || "",
              program: facObj?.program || resolveActiveProgram(),
              stages,
              stageIdx: 0,
              status: "ACTIVE",
              slaDueAt: slaDue,
              data: encrypted,
              initialRemarks: "Submitted offline to Woundcare queue"
            }
      });
      if (activeDeviceDraftId) {
        await deleteDeviceDraft(activeDeviceDraftId);
        activeDeviceDraftId = null;
      }
      await refreshOfflineBar();
      resetWoundForm();
      setWcSubTab("list");
      showToast(`Offline: Woundcare visit ${ref} queued encrypted for sync.`, "warn");
      return;
    }

    if (editingRecord) {
      await updateRecord(
        editingRecord.id,
        {
          date: raw.consultationDate,
          woundUid: wUid,
          status: asDraft ? (editingRecord.status === "REJECTED" ? "REJECTED" : "DRAFT") : "ACTIVE",
          stageIdx: 0,
          rejectionReason: asDraft ? (editingRecord.rejectionReason || "") : "",
          slaDueAt: slaDue,
          data: encrypted
        },
        ctx.user,
        asDraft ? "Saved Woundcare Draft" : "Woundcare Visit Submitted",
        `${raw.visitStatus} · ${raw.woundType} · Outcome: ${raw.outcome}`
      );
    } else {
      await createRecord({
        module: "WOUNDCARE",
        ref,
        woundUid: wUid,
        date: raw.consultationDate,
        state: facObj?.state || gv("wf-state"),
        pkdId: facObj?.pkdId || "",
        facilityId: facObj?.id || facId,
        facilityName: facObj?.name || "",
        program: facObj?.program || resolveActiveProgram(),
        stages,
        stageIdx: 0,
        status: asDraft ? "DRAFT" : "ACTIVE",
        slaDueAt: slaDue,
        data: encrypted,
        initialRemarks: `${raw.visitStatus} (${raw.woundType} · ${raw.outcome})`
      }, ctx.user);
    }

    if (activeDeviceDraftId) {
      await deleteDeviceDraft(activeDeviceDraftId);
      activeDeviceDraftId = null;
      await refreshOfflineBar();
    }

    await ctx.refreshRecords();
    resetWoundForm();
    setWcSubTab("list");
    showToast(asDraft ? `Saved Woundcare visit ${ref} as Draft.` : `Submitted Woundcare visit ${ref}.`, "ok");
  } catch (err) {
    showToast(err?.message || "Failed to save Woundcare visit.", "err");
  } finally {
    btn.disabled = false;
  }
}

export function printWoundcareRecord(rec, unmasked = null) {
  const d = rec.data || {};
  const pName = unmasked ? unmasked.patientName : getMaskedField(d.patientName, "name");
  const pIc = unmasked ? unmasked.patientIc : getMaskedField(d.patientIc, "id");
  const header = buildOfficialPrintHeader(
    "KKM WOUNDCARE CLINICAL VISIT SUMMARY",
    "National Wound Care Registry · Ministry of Health Malaysia",
    [
      ["Wound UID", rec.woundUid || d.woundUid || rec.ref],
      ["Visit Ref", rec.ref],
      ["Facility", `${rec.facilityName} (${rec.state})`]
    ]
  );
  const row = (k, v) => `<tr><td style="padding:6px;border:1px solid #cbd5e1;font-weight:700;background:#f8fafc;width:32%;">${esc(k)}</td><td style="padding:6px;border:1px solid #cbd5e1;">${esc(v || "—")}</td></tr>`;

  const html = `
    ${header}
    <table style="width:100%;border-collapse:collapse;font-size:9.5pt;margin-bottom:12px;">
      ${row("Patient Name / IC (PII)", `${pName} · ${pIc}`)}
      ${row("Age / Gender / Diabetic", `${d.age || "—"} yrs · ${d.gender || "—"} · Diabetic: ${d.diabeticStatus || "—"}`)}
      ${row("Visit Status / Consultation Date", `${d.visitStatus || "—"} · ${d.consultationDate || rec.date}`)}
      ${row("Patient Type / Discipline / Referring", `${d.patientType || "—"} · ${d.discipline || "—"} · ${d.referringDept || "—"}`)}
      ${row("Wound Type / Duration", `${d.woundType || "—"} · ${d.durationBeforeReferral || "—"}`)}
      ${row("Anatomical Site (General / Specific)", `${d.generalSite || "—"} · ${d.specificSite || "—"}`)}
      ${row("Dimensions (L × W × D / Area)", `${d.lengthCm || "—"} × ${d.widthCm || "—"} × ${d.depthCm || "—"} cm (Area: ${d.areaCm2 || "—"} cm²)`)}
      ${row("Cleansing Solution", `${d.solution || "—"} ${d.solutionCategory ? `(${d.solutionCategory})` : ""}`)}
      ${row("Dressing 1 / Dressing 2", `${d.dressing1 || "—"} / ${d.dressing2 || "—"}`)}
      ${row("Outcome / Discharge Date", `${d.outcome || "Active"} · ${d.dischargeDate || "—"}${d.causeOfDeath ? ` · COD: ${d.causeOfDeath}` : ""}`)}
      ${row("Clinical Notes", d.notes || "—")}
    </table>
    <div style="font-size:9pt;font-weight:800;margin-bottom:4px;">AUDIT TRAIL</div>
    <ul style="font-size:8.5pt;padding-left:18px;line-height:1.5;">
      ${(rec.audit || []).map((a) => `<li><strong>${esc(formatDateTime(a.at))}</strong> · ${esc(a.by)} — ${esc(a.action)} (${esc(a.remarks || "—")})</li>`).join("")}
    </ul>`;
  printHtmlSheet(html);
}

async function handleBulkFile(file) {
  if (!file) return;
  try {
    bulkValidatedRows = await parseAndValidateWoundcareExcel(file, ctx.facilities || [], activeTaxonomy?.lists || {});
    const okCnt = bulkValidatedRows.filter((r) => r.valid).length;
    const errCnt = bulkValidatedRows.length - okCnt;
    getEl("wc-bulk-preview").classList.remove("hidden");
    getEl("wc-bulk-summary").innerHTML = `<span style="color:var(--emerald);">${okCnt} valid row(s)</span> · <span style="color:var(--crimson);">${errCnt} invalid row(s)</span>`;
    getEl("wc-btn-commit-bulk").disabled = okCnt === 0;
    getEl("wc-bulk-tbody").innerHTML = bulkValidatedRows.map((b) => `
      <tr>
        <td class="font-mono">${b.rowNum}</td>
        <td><span class="tag ${b.valid ? "tag-emerald" : "tag-crimson"}">${b.valid ? "VALID" : "ERROR"}</span></td>
        <td>${esc(b.normalized.facilityName || "—")}</td>
        <td>${esc(b.normalized.patientName || "—")}</td>
        <td class="font-mono">${esc(b.normalized.consultationDate || "—")}</td>
        <td>${esc(b.normalized.woundType || "—")} · ${esc(b.normalized.outcome)}</td>
        <td style="color:${b.valid ? "var(--emerald)" : "var(--crimson)"};">${b.valid ? "Ready" : esc(b.errors.join("; "))}</td>
      </tr>`).join("");
  } catch (err) {
    showToast(err?.message || "Failed to parse Woundcare file.", "err");
  } finally {
    getEl("wc-bulk-file").value = "";
  }
}

async function commitBulkVisits() {
  const valid = bulkValidatedRows.filter((b) => b.valid);
  if (!valid.length) return;
  const targetStatus = gv("wc-bulk-status") || "DRAFT";
  const btn = getEl("wc-btn-commit-bulk");
  btn.disabled = true;
  btn.textContent = `Importing ${valid.length}...`;

  let imported = 0;
  try {
    for (const item of valid) {
      const n = item.normalized;
      const facObj = n.facilityObj;
      const stages = await resolveStagesForFacility("WOUNDCARE", facObj);
      const wUid = n.woundUid || `WC-${facObj?.code || "XLS"}-${(n.consultationDate || "2026").slice(0, 4)}-${String(Date.now()).slice(-4)}${imported + 1}`;
      const { facilityObj: _unused, ...cleanData } = n;
      cleanData.woundUid = wUid;
      const enc = await encryptPIIFields(cleanData, WOUND_PII_DEFS);
      await createRecord({
        module: "WOUNDCARE",
        ref: `${wUid}-V${imported + 1}`,
        woundUid: wUid,
        date: n.consultationDate || new Date().toISOString().slice(0, 10),
        state: facObj?.state || n.state,
        pkdId: facObj?.pkdId || "",
        facilityId: facObj?.id || ctx.user.facilityId || "",
        facilityName: facObj?.name || n.facilityName,
        program: facObj?.program || resolveActiveProgram(),
        stages,
        stageIdx: 0,
        status: targetStatus,
        data: enc,
        initialRemarks: "Bulk imported via Woundcare Excel"
      }, ctx.user);
      imported++;
    }
    bulkValidatedRows = [];
    getEl("wc-bulk-preview").classList.add("hidden");
    await ctx.refreshRecords();
    setWcSubTab("list");
    showToast(`Imported ${imported} Woundcare visit(s) as ${targetStatus}.`, "ok");
  } catch (err) {
    showToast(err?.message || "Bulk import interrupted.", "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Import Valid Visits";
  }
}

export async function initWoundcareModule(context) {
  ctx = context;
  ctx.container.innerHTML = buildShellHtml();
  await loadWoundcareTaxonomy();

  ctx.container.querySelectorAll("[data-wc-tab]").forEach((b) => {
    b.addEventListener("click", () => {
      if (b.dataset.wcTab === "form" && !editingRecord && !activeDeviceDraftId) resetWoundForm();
      setWcSubTab(b.dataset.wcTab);
    });
  });

  ["wc-search", "wc-flt-year", "wc-flt-type", "wc-flt-outcome", "wc-flt-status"].forEach((id) => {
    getEl(id).addEventListener("input", renderWoundcareList);
    getEl(id).addEventListener("change", renderWoundcareList);
  });

  getEl("wc-btn-export-per").addEventListener("click", () => {
    const visits = getWoundRecords();
    if (!visits.length) return showToast("No woundcare visits to export.", "warn");
    exportWoundcarePerReport(visits, ctx.user.facilityName || ctx.user.state || "National");
    showToast("Exported PER.1 & PER.2 Woundcare workbook.", "ok");
  });

  getEl("wc-chk-all").addEventListener("change", (e) => {
    document.querySelectorAll("#wc-tbody .wc-row-chk").forEach((c) => {
      c.checked = e.target.checked;
      if (e.target.checked) selectedDraftIds.add(c.value);
      else selectedDraftIds.delete(c.value);
    });
    updateWcBatchBar();
  });
  getEl("wc-batch-clear").addEventListener("click", () => {
    selectedDraftIds.clear();
    getEl("wc-chk-all").checked = false;
    document.querySelectorAll("#wc-tbody .wc-row-chk").forEach((c) => { c.checked = false; });
    updateWcBatchBar();
  });
  getEl("wc-batch-submit").addEventListener("click", async () => {
    const ids = Array.from(selectedDraftIds);
    if (!ids.length) return;
    const ok = await showConfirm({
      title: "Batch Submit Woundcare Drafts?",
      message: `Submit ${ids.length} selected wound visit draft(s) to the Approval Queue?`,
      confirmText: `Submit ${ids.length}`,
      variant: "ok"
    });
    if (!ok) return;
    const res = await batchSubmitDrafts(ids, ctx.user);
    selectedDraftIds.clear();
    updateWcBatchBar();
    await ctx.refreshRecords();
    showToast(`Submitted ${res.submitted} wound visit(s).`, "ok");
  });

  const rapidBody = getEl("wc-rapid-tbody");
  rapidBody.addEventListener("input", (e) => {
    const tr = e.target.closest("tr");
    if (tr) {
      tr.classList.add("row-dirty");
      tr.classList.remove("row-invalid");
      updateWcRapidDirty();
    }
  });
  rapidBody.addEventListener("change", (e) => {
    const tr = e.target.closest("tr");
    if (!tr) return;
    tr.classList.add("row-dirty");
    if (e.target.classList.contains("wrg-ic")) {
      const refD = tr.querySelector('[data-k="consultationDate"]')?.value || null;
      const mk = parseMyKad(e.target.value, refD);
      if (mk.valid) {
        const ageEl = tr.querySelector('[data-k="age"]');
        if (ageEl) ageEl.value = String(mk.age);
      }
    }
    updateWcRapidDirty();
  });
  rapidBody.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const td = e.target.closest("td");
      const tr = td?.closest("tr");
      const nextTr = tr?.nextElementSibling;
      if (td && nextTr) {
        const idx = Array.from(tr.children).indexOf(td);
        nextTr.children[idx]?.querySelector("input,select")?.focus();
      }
    }
  });
  rapidBody.addEventListener("click", (e) => {
    if (e.target.closest(".wrg-rem-new")) {
      e.target.closest("tr")?.remove();
      updateWcRapidDirty();
    }
  });
  getEl("wc-rapid-add").addEventListener("click", () => {
    getEl("wc-rapid-empty")?.remove();
    rapidBody.insertAdjacentHTML("afterbegin", buildRapidWoundRowHtml(null));
    rapidBody.querySelector("tr input")?.focus();
    updateWcRapidDirty();
  });
  getEl("wc-rapid-save-draft").addEventListener("click", () => saveRapidWoundRows(false));
  getEl("wc-rapid-save-submit").addEventListener("click", () => saveRapidWoundRows(true));

  getEl("wf-state").addEventListener("change", () => filterWoundFacilities());
  getEl("wf-ic").addEventListener("blur", () => {
    const mk = parseMyKad(gv("wf-ic"), gv("wf-date") || null);
    getEl("wf-mykad-badge").classList.toggle("hidden", !mk.valid);
    if (mk.valid) {
      setVal("wf-age", String(mk.age));
      setVal("wf-gender", mk.gender);
    }
  });
  getEl("wf-disc").addEventListener("change", () => toggleOtherField("wf-disc", "wf-disc-other"));
  getEl("wf-sol").addEventListener("change", () => toggleOtherField("wf-sol", "wf-sol-other"));
  getEl("wf-d1").addEventListener("change", () => toggleOtherField("wf-d1", "wf-d1-other"));
  getEl("wf-d2").addEventListener("change", () => toggleOtherField("wf-d2", "wf-d2-other"));
  getEl("wf-len").addEventListener("input", updateAreaCalc);
  getEl("wf-wid").addEventListener("input", updateAreaCalc);
  getEl("wf-outcome").addEventListener("change", syncDeathVisibility);

  getEl("wf-btn-save-device").addEventListener("click", saveWoundDeviceDraft);
  getEl("wf-btn-save-draft").addEventListener("click", () => persistWoundVisit(true));
  getEl("wf-btn-followup").addEventListener("click", () => {
    if (editingRecord) startFollowUpFromRecord(editingRecord.id);
  });
  getEl("wf-btn-unlock").addEventListener("click", async () => {
    if (!editingRecord) return;
    const ok = await showConfirm({
      title: "Unlock Wound Visit?",
      message: `Reopen ${editingRecord.ref} for progressive amendment?`,
      confirmText: "Unlock Visit",
      variant: "brass"
    });
    if (!ok) return;
    await unlockRecord(editingRecord.id, "Unlocked wound visit for amendment", ctx.user);
    await ctx.refreshRecords();
    openWoundcareDetail(editingRecord.id);
    showToast("Wound visit unlocked.", "ok");
  });
  getEl("wf-btn-reveal").addEventListener("click", async () => {
    if (!editingRecord || !canViewUnmaskedPII(ctx.user)) return;
    const dec = await decryptPIIFields(editingRecord.data || {}, ["patientName", "patientIc"]);
    revealedPii = { patientName: dec.patientName || "", patientIc: dec.patientIc || "" };
    setVal("wf-name", revealedPii.patientName || "—");
    setVal("wf-ic", revealedPii.patientIc || "—");
    editingPiiRevealed = true;
    await logPiiReveal(editingRecord, ["patientName", "patientIc"], ctx.user);
    getEl("wf-btn-reveal").classList.add("hidden");
    showToast("Protected patient PII decrypted and logged in audit trail.", "warn");
  });
  getEl("wf-btn-print").addEventListener("click", () => {
    if (editingRecord) {
      printWoundcareRecord(editingRecord, editingPiiRevealed ? revealedPii : null);
    } else {
      const raw = collectWoundFormData();
      printWoundcareRecord({
        ref: "DRAFT",
        woundUid: raw.woundUid || "NEW",
        date: raw.consultationDate,
        state: gv("wf-state"),
        facilityName: getEl("wf-facility")?.selectedOptions[0]?.textContent || "",
        data: raw,
        audit: []
      }, { patientName: raw.patientName, patientIc: raw.patientIc });
    }
  });
  getEl("wf-btn-delete").addEventListener("click", async () => {
    if (!editingRecord) return;
    const ok = await showConfirm({
      title: "Delete Wound Visit?",
      message: `Permanently delete ${editingRecord.ref}?`,
      confirmText: "Delete",
      variant: "danger"
    });
    if (!ok) return;
    await deleteRecord(editingRecord.id, ctx.user);
    await ctx.refreshRecords();
    resetWoundForm();
    setWcSubTab("list");
    showToast("Wound visit deleted.", "ok");
  });
  getEl("wf-btn-reset").addEventListener("click", () => {
    resetWoundForm();
    showToast("Woundcare form reset for new episode.", "info");
  });
  getEl("wf-btn-cancel").addEventListener("click", () => setWcSubTab("list"));
  getEl("wc-form").addEventListener("submit", (e) => {
    e.preventDefault();
    persistWoundVisit(false);
  });

  getEl("wc-btn-dl-tpl").addEventListener("click", () => {
    downloadWoundcareExcelTemplate(ctx.user.facilityName || "Hospital Sungai Buloh", ctx.user.state || "Selangor", activeTaxonomy?.lists || {});
    showToast("2-sheet Woundcare template downloaded.", "ok");
  });
  const dz = getEl("wc-bulk-dz");
  ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("dragover"); }));
  ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("dragover"); }));
  dz.addEventListener("drop", (e) => {
    if (e.dataTransfer.files[0]) handleBulkFile(e.dataTransfer.files[0]);
  });
  getEl("wc-bulk-file").addEventListener("change", (e) => handleBulkFile(e.target.files[0]));
  getEl("wc-btn-commit-bulk").addEventListener("click", commitBulkVisits);

  resetWoundForm();
  renderWoundcareList();
}
