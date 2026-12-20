import {
  listKpiIndicators,
  saveKpiIndicator,
  deleteKpiIndicator,
  bulkSaveKpiIndicators,
  seedSampleKpiIndicators,
  listKpiEntries,
  listApprovedKpiEntriesForBenchmark,
  saveKpiEntry,
  saveKpiSiqLink,
  lockKpiSiqLink,
  advanceKpiEntry,
  batchAdvanceKpiEntries,
  unlockKpiEntry,
  listUsers,
  saveUserProfile,
  getSystemSettings,
  getTaxonomy
} from "../api/db.js";
import {
  isOnline,
  queueOfflineAction
} from "../api/offline.js";
import {
  esc,
  sanitizeText,
  evaluateKpiFormula,
  checkKpiStandard,
  calcKpiPerfIndex,
  isSuperAdmin,
  TIER_LABEL
} from "../api/security.js";
import {
  downloadKpiIndicatorTemplate,
  parseAndValidateKpiIndicatorExcel,
  downloadKpiEntryTemplate,
  parseKpiEntryUpload,
  exportKpiEntriesWorkbook
} from "../api/integrations.js";
import {
  STATES,
  PROGRAMS,
  KPI_FACILITY_TYPES,
  KPI_DATA,
  inferKpiFacilityType
} from "./master-data.js";
import {
  showToast,
  showConfirm,
  openModal,
  closeModal,
  printHtmlSheet,
  formatDateTime,
  getActiveProgramFilter,
  refreshOfflineBar,
  rememberContext,
  recallContext
} from "./auth-guard.js";

const KPI_STATUS_LABEL = {
  UNFILLED: "Unfilled",
  DRAFT: "Draft",
  PENDING_FACILITY: "Pending Facility Verification",
  PENDING_JKN: "Pending JKN",
  VERIFIED: "Verified",
  APPROVED: "Approved",
  REJECTED: "Rejected"
};

let ctx = null;
let selectedYear = new Date().getFullYear();
let selectedPeriod = "Yearly";
let indicators = [];
let allIndicatorsYear = [];
let myEntries = [];
let allScopedEntries = [];
let benchmarkApprovedEntries = [];
let scopedUsers = [];
let sysSettings = { serviceMenuEnabled: true };
let activeTaxonomy = null;
let activeSubTab = "dashboard";
let activeModalInd = null;
let activeModalEntry = null;
let activeReviewEntry = null;
let activePvfPayload = null;
let editingIndId = null;
let dashQuickStatus = "ALL";
let verifierQuickFilter = "ALL";
const selectedDashIds = new Set();
const selectedVerIds = new Set();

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

function fmtVal(v) {
  return v !== null && v !== undefined && v !== "" ? String(v) : "-";
}

function resolveActiveProgram() {
  const topProg = getActiveProgramFilter();
  if (topProg && topProg !== "ALL") return topProg;
  return ctx?.user?.program || "Medical Programme";
}

function getActiveDisciplinesList() {
  const src = activeTaxonomy?.lists?.disciplines;
  if (!Array.isArray(src) || !src.length) return [...KPI_DATA.DISCIPLINES];
  const out = src
    .filter((x) => typeof x === "string" || x.active !== false)
    .map((x) => (typeof x === "string" ? x : x.label))
    .filter(Boolean);
  return out.length ? out : [...KPI_DATA.DISCIPLINES];
}

function getActiveProgramTypesList() {
  const src = activeTaxonomy?.lists?.programTypes;
  if (!Array.isArray(src) || !src.length) return [...KPI_DATA.PROGRAM_TYPES];
  const out = src
    .filter((x) => typeof x === "string" || x.active !== false)
    .map((x) => (typeof x === "string" ? x : x.label))
    .filter(Boolean);
  return out.length ? out : [...KPI_DATA.PROGRAM_TYPES];
}

function getUserFacilityObj() {
  return (ctx.facilities || []).find((f) => f.id === ctx.user.facilityId || f.name === ctx.user.facilityName) || null;
}

function getUserKpiType() {
  const f = getUserFacilityObj();
  return f?.kpiType || inferKpiFacilityType(f?.type) || "Unassigned";
}

function getUserDisciplines() {
  const d = Array.isArray(ctx.user?.disciplines) && ctx.user.disciplines.length ? ctx.user.disciplines : ["HPIA"];
  return d;
}

function statusTagClass(st) {
  if (st === "APPROVED" || st === "VERIFIED") return "tag-emerald";
  if (st === "REJECTED") return "tag-crimson";
  if (st === "PENDING_FACILITY" || st === "PENDING_JKN") return "tag-brass";
  if (st === "DRAFT") return "tag-violet";
  return "tag-neutral";
}

function formatIndexHtml(idxStr) {
  if (idxStr === "NA" || idxStr === "ND" || idxStr === null || idxStr === undefined || idxStr === "") {
    return `<span style="color:var(--dim);font-weight:700;">${esc(idxStr || "NA")}</span>`;
  }
  const v = parseFloat(idxStr);
  if (!Number.isFinite(v)) return `<span style="color:var(--dim);">NA</span>`;
  const col = v < 1 ? "var(--crimson)" : "var(--emerald)";
  return `<span class="font-mono" style="font-weight:800;color:${col};">${v.toFixed(4)}</span>`;
}

function canUserActOnKpiEntry(entry) {
  if (!entry) return false;
  const r = ctx.user.role;
  if (r === "FACILITY_APPROVER" || r === "PKD") return entry.status === "PENDING_FACILITY";
  if (r === "JKN") return entry.status === "PENDING_JKN" || (entry.status === "PENDING_FACILITY" && entry.facilityId === ctx.user.facilityId);
  if (r === "HQ") return ["VERIFIED", "PENDING_JKN", "PENDING_FACILITY"].includes(entry.status);
  return false;
}

function buildShellHtml() {
  const isVerifier = ["FACILITY_APPROVER", "PKD", "JKN", "HQ", "COMMITTEE"].includes(ctx.user.role);
  const isHq = ctx.user.role === "HQ";

  return `
    <div class="page-head">
      <div>
        <div class="page-eyebrow" style="color:var(--emerald);">National Quality Indicators · HPIA &amp; CliSQi</div>
        <h1 class="page-title">MyMedical KPI Management</h1>
        <p class="page-desc">Inline &amp; split-target KPI reporting, decoupled SIQ evidence locking, comparative benchmarking Report Card, Tracking Matrix, and official A4 PVF (Ver. 2025) printouts.</p>
      </div>
      <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
        <div class="card-sub" style="display:inline-flex;align-items:center;gap:0.2rem;padding:0.18rem 0.35rem;">
          <button type="button" id="kpi-yr-prev" class="btn btn-xs btn-ghost">◀</button>
          <span id="kpi-yr-disp" class="font-mono" style="font-size:0.82rem;font-weight:800;padding:0 0.45rem;">${selectedYear}</span>
          <button type="button" id="kpi-yr-next" class="btn btn-xs btn-ghost">▶</button>
        </div>
        <select id="kpi-period-sel" class="inp" style="width:auto;padding:0.36rem 0.65rem;font-size:0.8rem;font-weight:700;">
          <option value="1st Half" ${selectedPeriod === "1st Half" ? "selected" : ""}>Jan – Jun (1st Half)</option>
          <option value="Yearly" ${selectedPeriod === "Yearly" ? "selected" : ""}>Yearly (Jan – Dec)</option>
        </select>
        <div class="seg-tabs">
          <button type="button" class="seg-tab active" data-kpi-tab="dashboard">KPI Dashboard</button>
          <button type="button" class="seg-tab" data-kpi-tab="report">Report Card</button>
          ${isVerifier ? `<button type="button" class="seg-tab" data-kpi-tab="verifier">Verifier &amp; Tracker</button>` : ""}
          ${isHq ? `<button type="button" class="seg-tab" data-kpi-tab="catalog">Indicator Catalog</button>` : ""}
        </div>
      </div>
    </div>

    <div id="kpi-pane-dashboard" class="view-pane active" style="display:flex;flex-direction:column;gap:0.9rem;">
      <div id="kpi-dash-kpis" class="kpi-grid"></div>

      <div class="card card-pad" style="display:flex;flex-direction:column;gap:0.75rem;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.65rem;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
            <span class="card-title" style="color:var(--emerald);">Facility KPI Performance Sheet</span>
            <span id="kpi-fac-pill" class="tag tag-accent">${esc(ctx.user.facilityName || "Facility")}</span>
          </div>
          <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;">
            <button type="button" id="kpi-btn-my-services" class="btn btn-sm hidden">My Disciplines</button>
            <button type="button" id="kpi-btn-dl-entry-tpl" class="btn btn-sm">Template .xlsx</button>
            <label class="btn btn-sm" style="cursor:pointer;">
              Bulk Upload .xlsx
              <input type="file" id="kpi-entry-upload" accept=".xlsx,.xls,.csv" class="hidden">
            </label>
            <button type="button" id="kpi-btn-export-dash" class="btn btn-ok btn-sm">Export .xlsx</button>
          </div>
        </div>

        <div class="form-grid cols-3" style="gap:0.6rem;">
          <div>
            <label class="lbl" for="kpi-dash-status">Status Filter</label>
            <select id="kpi-dash-status" class="inp">
              <option value="ALL">All Statuses</option>
              <option value="UNFILLED">Unfilled</option>
              <option value="DRAFT">Draft</option>
              <option value="PENDING">Pending Verification (Any)</option>
              <option value="PENDING_FACILITY">Pending Facility Verification</option>
              <option value="PENDING_JKN">Pending JKN</option>
              <option value="FINALIZED">Finalized (Verified / Approved)</option>
              <option value="REJECTED">Rejected</option>
            </select>
          </div>
          <div>
            <label class="lbl" for="kpi-dash-disc">Service / Discipline</label>
            <select id="kpi-dash-disc" class="inp"><option value="ALL">All Assigned Disciplines</option></select>
          </div>
          <div>
            <label class="lbl" for="kpi-dash-search">Search Code / Indicator</label>
            <input type="text" id="kpi-dash-search" class="inp" placeholder="Type code or keyword...">
          </div>
        </div>

        <div class="tbl-wrap">
          <table class="tbl">
            <thead>
              <tr>
                <th style="width:2.2rem;" class="text-center"><input type="checkbox" id="kpi-dash-chk-all" title="Select pending entries to verify"></th>
                <th>Indicator</th>
                <th>Standard</th>
                <th style="width:12.5rem;">Numerator / Denominator</th>
                <th>Score</th>
                <th>Index</th>
                <th>Status</th>
                <th class="text-right">Action</th>
              </tr>
            </thead>
            <tbody id="kpi-dash-tbody"></tbody>
          </table>
        </div>
      </div>

      <div id="kpi-dash-batch-bar" class="batch-bar hidden">
        <div style="font-size:0.82rem;font-weight:700;"><span id="kpi-dash-batch-cnt">0</span> pending KPI entry(s) selected</div>
        <div style="display:flex;gap:0.45rem;">
          <button type="button" id="kpi-dash-batch-clear" class="btn btn-sm">Clear</button>
          <button type="button" id="kpi-dash-batch-verify" class="btn btn-ok btn-sm">Verify Selected</button>
        </div>
      </div>
    </div>

    <div id="kpi-pane-report" class="view-pane" style="display:flex;flex-direction:column;gap:0.9rem;">
      <div class="card card-pad" style="display:flex;flex-direction:column;gap:0.8rem;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.65rem;flex-wrap:wrap;">
          <div>
            <div class="card-title" style="color:var(--accent);">Facility Comparative Benchmarking Report Card</div>
            <div class="hint">Normalized Performance Index (0.0000 – 1.0000) comparing Approved KPI scores against Facility Type, State, and National averages.</div>
          </div>
          <button type="button" id="kpi-rc-print" class="btn btn-primary btn-sm">Print Report Card (PDF)</button>
        </div>

        <div class="form-grid cols-4" style="gap:0.6rem;align-items:end;">
          <div>
            <label class="lbl" for="kpi-rc-prog">Program Type</label>
            <select id="kpi-rc-prog" class="inp"><option value="ALL">All Program Types</option></select>
          </div>
          <div>
            <label class="lbl" for="kpi-rc-disc">Discipline</label>
            <select id="kpi-rc-disc" class="inp"><option value="ALL">All Disciplines</option></select>
          </div>
          <div>
            <label class="lbl" for="kpi-rc-state">Compare State</label>
            <select id="kpi-rc-state" class="inp"></select>
          </div>
          <div>
            <label class="lbl" for="kpi-rc-type">Compare Facility Type</label>
            <select id="kpi-rc-type" class="inp"></select>
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.5rem;">
          <label class="check-opt">
            <input type="checkbox" id="kpi-rc-excl-sat" checked>
            <span>Exclude HPIA-Satellite indicators from achievement percentage</span>
          </label>
          <div style="display:flex;gap:0.65rem;font-size:0.74rem;font-weight:700;flex-wrap:wrap;">
            <span style="color:#3b82f6;">■ Facility</span>
            <span style="color:#1fb8c4;">■ Type Avg</span>
            <span style="color:#e0ad48;">■ State Avg</span>
            <span style="color:#a855f7;">■ National Avg</span>
          </div>
        </div>
      </div>

      <div id="kpi-rc-summary" class="rc-summary-grid"></div>
      <div id="kpi-rc-body"></div>
    </div>

    ${isVerifier ? `
    <div id="kpi-pane-verifier" class="view-pane" style="display:flex;flex-direction:column;gap:0.9rem;">
      <div class="card card-pad" style="display:flex;flex-direction:column;gap:0.75rem;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.65rem;flex-wrap:wrap;">
          <div>
            <div class="card-title" style="color:var(--accent);">Reporting Progress Tracker (${selectedYear} · ${esc(selectedPeriod)})</div>
            <div class="hint">Cross-references active facility disciplines against expected indicator submissions.</div>
          </div>
          <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">
            <button type="button" id="kpi-btn-tracking-matrix" class="btn btn-primary btn-sm">Open 2-Column Tracking Matrix</button>
            <button type="button" id="kpi-btn-export-ver" class="btn btn-ok btn-sm">Export Filtered .xlsx</button>
          </div>
        </div>
        <div style="display:flex;align-items:baseline;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;">
          <div>
            <span id="kpi-tr-sub" class="font-display" style="font-size:1.75rem;font-weight:800;">0</span>
            <span style="color:var(--muted);font-size:0.85rem;"> / <span id="kpi-tr-exp">0</span> Expected Entries</span>
          </div>
          <div id="kpi-tr-pct" class="font-display" style="font-size:1.75rem;font-weight:800;color:var(--emerald);">0%</div>
        </div>
        <div class="rc-progress-track">
          <div id="kpi-tr-bar" class="rc-progress-fill" style="width:0%;"></div>
        </div>
      </div>

      <div id="kpi-ver-kpis" class="kpi-grid"></div>

      <div class="card card-pad" style="display:flex;flex-direction:column;gap:0.75rem;">
        <div class="form-grid cols-4" style="gap:0.6rem;">
          <div>
            <label class="lbl" for="kpi-vf-state">State</label>
            <select id="kpi-vf-state" class="inp"><option value="ALL">All States</option></select>
          </div>
          <div>
            <label class="lbl" for="kpi-vf-type">Facility Type</label>
            <select id="kpi-vf-type" class="inp"><option value="ALL">All Types</option></select>
          </div>
          <div>
            <label class="lbl" for="kpi-vf-fac">Facility</label>
            <select id="kpi-vf-fac" class="inp"><option value="ALL">All Facilities</option></select>
          </div>
          <div>
            <label class="lbl" for="kpi-vf-status">Status</label>
            <select id="kpi-vf-status" class="inp">
              <option value="ALL">All Statuses</option>
              <option value="ACTION">Pending My Action</option>
              <option value="PENDING_FACILITY">Pending Fac. Ver.</option>
              <option value="PENDING_JKN">Pending JKN</option>
              <option value="VERIFIED">Verified</option>
              <option value="APPROVED">Approved</option>
              <option value="REJECTED">Rejected</option>
            </select>
          </div>
        </div>
        <div class="form-grid cols-2" style="gap:0.6rem;">
          <div>
            <label class="lbl" for="kpi-vf-disc">Discipline</label>
            <select id="kpi-vf-disc" class="inp"><option value="ALL">All Disciplines</option></select>
          </div>
          <div>
            <label class="lbl" for="kpi-vf-search">Search Code / Title / Facility</label>
            <input type="text" id="kpi-vf-search" class="inp" placeholder="Type indicator code, title, or hospital...">
          </div>
        </div>

        <div class="tbl-wrap">
          <table class="tbl">
            <thead>
              <tr>
                <th style="width:2.2rem;" class="text-center"><input type="checkbox" id="kpi-ver-chk-all"></th>
                <th>Facility &amp; Type</th>
                <th>Indicator</th>
                <th>Standard / Target</th>
                <th>N / D</th>
                <th>Score</th>
                <th>Index</th>
                <th>Status</th>
                <th class="text-right">Action</th>
              </tr>
            </thead>
            <tbody id="kpi-ver-tbody"></tbody>
          </table>
        </div>
      </div>

      <div id="kpi-ver-batch-bar" class="batch-bar hidden">
        <div style="font-size:0.82rem;font-weight:700;"><span id="kpi-ver-batch-cnt">0</span> entry(s) selected</div>
        <div style="display:flex;gap:0.45rem;flex-wrap:wrap;">
          <button type="button" id="kpi-ver-batch-clear" class="btn btn-sm">Clear</button>
          <button type="button" id="kpi-ver-batch-approve" class="btn btn-ok btn-sm">Approve / Verify Selected</button>
          <button type="button" id="kpi-ver-batch-reject" class="btn btn-danger btn-sm">Reject Selected</button>
        </div>
      </div>
    </div>` : ""}

    ${isHq ? `
    <div id="kpi-pane-catalog" class="view-pane" style="display:flex;flex-direction:column;gap:0.9rem;">
      <div class="card card-pad" style="display:flex;flex-direction:column;gap:0.75rem;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.65rem;flex-wrap:wrap;">
          <div>
            <div class="card-title" style="color:var(--brass);">HQ Indicator Catalog (${selectedYear})</div>
            <div class="hint">Configure formulas (N, D, T), split targets (e.g. "360 | 240"), benchmarking bounds (Xmin/Xmax), and Smart Disable status.</div>
          </div>
          <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">
            <button type="button" id="kpi-cat-seed" class="btn btn-sm">Seed Starter KPIs</button>
            <button type="button" id="kpi-cat-dl-tpl" class="btn btn-sm">Template .xlsx</button>
            <label class="btn btn-sm" style="cursor:pointer;">
              Bulk Upload .xlsx
              <input type="file" id="kpi-cat-upload" accept=".xlsx,.xls,.csv" class="hidden">
            </label>
            <button type="button" id="kpi-cat-add" class="btn btn-primary btn-sm">+ Add Indicator</button>
          </div>
        </div>

        <div class="form-grid cols-4" style="gap:0.6rem;">
          <div><label class="lbl" for="kpi-cf-prog">Program Type</label><select id="kpi-cf-prog" class="inp"><option value="ALL">All Types</option></select></div>
          <div><label class="lbl" for="kpi-cf-disc">Discipline</label><select id="kpi-cf-disc" class="inp"><option value="ALL">All Disciplines</option></select></div>
          <div>
            <label class="lbl" for="kpi-cf-status">Status</label>
            <select id="kpi-cf-status" class="inp">
              <option value="ALL">All</option>
              <option value="Active">Active</option>
              <option value="Inactive">Inactive (Smart Disabled)</option>
            </select>
          </div>
          <div><label class="lbl" for="kpi-cf-search">Search</label><input type="text" id="kpi-cf-search" class="inp" placeholder="Code or title..."></div>
        </div>

        <div class="tbl-wrap">
          <table class="tbl">
            <thead>
              <tr>
                <th>Code</th>
                <th>Title &amp; Formula</th>
                <th>Type</th>
                <th>Discipline</th>
                <th>Standard / Target</th>
                <th>Benchmark</th>
                <th>Status</th>
                <th class="text-right">Action</th>
              </tr>
            </thead>
            <tbody id="kpi-cat-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>` : ""}

    <div id="modal-kpi-entry" class="modal-bg">
      <div class="modal-box">
        <div class="modal-head">
          <div>
            <span id="km-code-tag" class="tag tag-accent font-mono">CODE</span>
            <h3 id="km-title" class="font-display" style="font-size:1rem;font-weight:800;margin-top:0.25rem;"></h3>
          </div>
          <button type="button" class="btn btn-xs" data-kpi-close="modal-kpi-entry">✕</button>
        </div>
        <p id="km-desc" class="hint" style="margin:0 0 0.75rem;"></p>

        <div id="km-rej-alert" class="alert danger hidden" style="margin-bottom:0.75rem;"></div>

        <form id="form-kpi-entry" style="display:flex;flex-direction:column;gap:0.75rem;">
          <div id="km-split-wrap" class="card-sub hidden" style="padding:0.7rem;border-left:3px solid var(--brass);">
            <label class="lbl req" for="km-split-target">Select Applicable Target (Split Benchmark)</label>
            <select id="km-split-target" class="inp"></select>
            <div class="hint">Select the target applicable to your facility status (e.g. BOR level).</div>
          </div>

          <div>
            <label class="lbl req" id="km-num-lbl" for="km-num">Numerator</label>
            <input type="text" id="km-num" class="inp font-mono" placeholder="Enter numeric value, NA, or ND" required>
          </div>
          <div>
            <label class="lbl req" id="km-den-lbl" for="km-den">Denominator</label>
            <input type="text" id="km-den" class="inp font-mono" placeholder="Enter numeric value, NA, or ND" required>
          </div>

          <div class="card-sub" style="padding:0.75rem;text-align:center;border-left:4px solid var(--emerald);">
            <div class="lbl" style="margin:0;">Calculated Performance (Standard: <span id="km-std-disp">—</span>)</div>
            <div id="km-perf-disp" class="font-display" style="font-size:1.75rem;font-weight:800;color:var(--emerald);margin-top:0.15rem;">0.00</div>
          </div>

          <div class="card-sub" style="padding:0.75rem;border-left:3px solid var(--accent);">
            <label class="lbl" for="km-siq-url" style="color:var(--accent);">SIQ Evidence Link (Decoupled — Editable Until Locked)</label>
            <div style="display:flex;gap:0.35rem;flex-wrap:wrap;">
              <input type="url" id="km-siq-url" class="inp" style="flex:1;min-width:12rem;" placeholder="https://drive.google.com/...">
              <button type="button" id="km-btn-save-siq" class="btn btn-primary btn-xs">Save Link</button>
              <button type="button" id="km-btn-lock-siq" class="btn btn-danger btn-xs" title="Permanently Lock SIQ Link">🔒 Lock</button>
            </div>
            <div id="km-siq-info" class="hint" style="margin-top:0.3rem;"></div>
          </div>

          <div class="modal-foot" style="justify-content:space-between;">
            <button type="button" id="km-btn-save-draft" class="btn btn-sm">Save Draft</button>
            <div style="display:flex;gap:0.4rem;">
              <button type="button" class="btn btn-sm" data-kpi-close="modal-kpi-entry">Close</button>
              <button type="submit" id="km-btn-submit" class="btn btn-primary btn-sm">Submit for Verification</button>
            </div>
          </div>
        </form>
      </div>
    </div>

    <div id="modal-kpi-review" class="modal-bg">
      <div class="modal-box">
        <div class="modal-head">
          <h3 class="font-display" style="font-size:1rem;font-weight:800;">KPI Audit Review</h3>
          <button type="button" class="btn btn-xs" data-kpi-close="modal-kpi-review">✕</button>
        </div>
        <div class="card-sub" style="padding:0.85rem;margin-bottom:0.85rem;">
          <div id="kr-fac" class="hint" style="margin:0;font-weight:700;"></div>
          <div id="kr-title" style="font-weight:800;margin-top:0.2rem;"></div>
          <div style="display:flex;justify-content:space-between;margin-top:0.5rem;font-size:0.78rem;color:var(--muted);">
            <span>Standard: <strong id="kr-std">—</strong></span>
            <span>N / D: <strong id="kr-nd" class="font-mono">—</strong></span>
          </div>
          <div id="kr-applied-target" class="tag tag-brass hidden" style="margin-top:0.4rem;"></div>
          <div class="divider"></div>
          <div style="display:flex;align-items:baseline;justify-content:space-around;text-align:center;">
            <div>
              <div class="lbl" style="margin:0;">Score</div>
              <div id="kr-perf" class="font-display" style="font-size:1.6rem;font-weight:800;color:var(--accent);">—</div>
            </div>
            <div>
              <div class="lbl" style="margin:0;">Index</div>
              <div id="kr-idx" class="font-display" style="font-size:1.3rem;font-weight:800;">—</div>
            </div>
          </div>
          <a id="kr-siq-btn" href="#" target="_blank" rel="noopener" class="btn btn-sm btn-block hidden" style="margin-top:0.6rem;">Open SIQ Evidence Link ↗</a>
        </div>
        <div id="kr-remarks-wrap">
          <label class="lbl" for="kr-remarks">Review Remarks (Mandatory if rejecting)</label>
          <textarea id="kr-remarks" class="inp" rows="2" placeholder="Enter verification notes or rejection reason..."></textarea>
        </div>
        <div class="modal-foot" style="justify-content:space-between;">
          <button type="button" id="kr-btn-unlock" class="btn btn-brass btn-sm hidden">HQ Unlock</button>
          <div style="display:flex;gap:0.4rem;margin-left:auto;">
            <button type="button" id="kr-btn-reject" class="btn btn-danger btn-sm hidden">Reject</button>
            <button type="button" id="kr-btn-approve" class="btn btn-ok btn-sm hidden">Verify / Approve</button>
            <button type="button" class="btn btn-sm" data-kpi-close="modal-kpi-review">Close</button>
          </div>
        </div>
      </div>
    </div>

    <div id="modal-kpi-pvf" class="modal-bg">
      <div class="modal-box sm">
        <div class="modal-head">
          <h3 class="font-display" style="font-size:1rem;font-weight:800;">PVF.CPSU Ver. 2025 Confirmation</h3>
          <button type="button" class="btn btn-xs" data-kpi-close="modal-kpi-pvf">✕</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:0.55rem;">
          <label class="check-opt"><input type="checkbox" id="pvf-chk-needed"><span>Is SIQ Needed?</span></label>
          <label class="check-opt"><input type="checkbox" id="pvf-chk-sub"><span>SIQ Form Submitted?</span></label>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-sm" data-kpi-close="modal-kpi-pvf">Cancel</button>
          <button type="button" id="pvf-btn-print" class="btn btn-primary btn-sm">Generate &amp; Print PVF</button>
        </div>
      </div>
    </div>

    <div id="modal-kpi-matrix" class="modal-bg">
      <div class="modal-box xl">
        <div class="modal-head">
          <div>
            <h3 class="font-display" style="font-size:1.05rem;font-weight:800;">2-Column Facility Submission Tracking Matrix</h3>
            <div id="tm-subtitle" class="hint" style="margin:0.15rem 0 0;"></div>
          </div>
          <button type="button" class="btn btn-xs" data-kpi-close="modal-kpi-matrix">✕</button>
        </div>
        <div id="tm-grid-body" class="tm-grid" style="max-height:68vh;overflow-y:auto;padding-right:0.2rem;"></div>
      </div>
    </div>

    <div id="modal-kpi-services" class="modal-bg">
      <div class="modal-box">
        <div class="modal-head">
          <h3 class="font-display" style="font-size:1rem;font-weight:800;">My Assigned KPI Disciplines</h3>
          <button type="button" class="btn btn-xs" data-kpi-close="modal-kpi-services">✕</button>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;">
          <span class="hint" style="margin:0;">Select the clinical services / disciplines you report KPIs for:</span>
          <button type="button" id="kpi-svc-toggle-all" class="btn btn-xs">Toggle All</button>
        </div>
        <div id="kpi-svc-list" class="check-grid card-sub" style="padding:0.75rem;max-height:18rem;overflow-y:auto;"></div>
        <div class="modal-foot">
          <button type="button" class="btn btn-sm" data-kpi-close="modal-kpi-services">Cancel</button>
          <button type="button" id="kpi-svc-save" class="btn btn-primary btn-sm">Save Disciplines</button>
        </div>
      </div>
    </div>

    <div id="modal-kpi-indicator" class="modal-bg">
      <div class="modal-box wide">
        <div class="modal-head">
          <h3 id="ki-modal-title" class="font-display" style="font-size:1.05rem;font-weight:800;">Configure KPI Indicator</h3>
          <button type="button" class="btn btn-xs" data-kpi-close="modal-kpi-indicator">✕</button>
        </div>
        <form id="form-kpi-ind" style="display:flex;flex-direction:column;gap:0.75rem;">
          <div class="form-grid cols-4">
            <div><label class="lbl req" for="ki-code">Indicator Code</label><input type="text" id="ki-code" class="inp font-mono" style="text-transform:uppercase;" placeholder="e.g. HPIA-01" required></div>
            <div><label class="lbl req" for="ki-year">Year</label><input type="number" id="ki-year" class="inp font-mono" required></div>
            <div><label class="lbl req" for="ki-progtype">Program Type</label><select id="ki-progtype" class="inp"></select></div>
            <div><label class="lbl req" for="ki-program">MoH Programme</label><select id="ki-program" class="inp"></select></div>
          </div>
          <div class="form-grid cols-2">
            <div><label class="lbl req" for="ki-disc">Discipline / Service</label><input type="text" id="ki-disc" class="inp" list="ki-disc-datalist" required><datalist id="ki-disc-datalist"></datalist></div>
            <div><label class="lbl" for="ki-std">Standard Text</label><input type="text" id="ki-std" class="inp" placeholder="e.g. ≥ 90% or ≤ 2.0%"></div>
          </div>
          <div><label class="lbl req" for="ki-title">Indicator Title</label><textarea id="ki-title" class="inp" rows="2" required></textarea></div>
          <div class="form-grid cols-2">
            <div><label class="lbl" for="ki-nlab">Numerator Label</label><input type="text" id="ki-nlab" class="inp" placeholder="Numerator definition"></div>
            <div><label class="lbl" for="ki-dlab">Denominator Label</label><input type="text" id="ki-dlab" class="inp" placeholder="Denominator definition"></div>
          </div>
          <div class="form-grid cols-3">
            <div><label class="lbl req" for="ki-form">Formula (N, D, T)</label><input type="text" id="ki-form" class="inp font-mono" value="(N/D)*100" required></div>
            <div><label class="lbl req" for="ki-target">Target (Use | for Split)</label><input type="text" id="ki-target" class="inp font-mono" placeholder="e.g. 90 or 360 | 240" required></div>
            <div>
              <label class="lbl" for="ki-status">Smart Disable Status</label>
              <select id="ki-status" class="inp">
                <option value="Active">Active</option>
                <option value="Inactive">Inactive (Keep Historical Only)</option>
              </select>
            </div>
          </div>
          <div><label class="lbl" for="ki-desc">Technical Notes / Description</label><textarea id="ki-desc" class="inp" rows="2"></textarea></div>
          <div class="card-sub" style="padding:0.75rem;">
            <div class="lbl" style="color:var(--brass);margin-bottom:0.45rem;">Benchmarking Index Calibration</div>
            <div class="form-grid cols-4">
              <div><label class="lbl" for="ki-dir">Direction</label><select id="ki-dir" class="inp"><option value="Higher">Higher is Better</option><option value="Lower">Lower is Better</option></select></div>
              <div><label class="lbl" for="ki-xmin">Xmin</label><input type="number" step="any" id="ki-xmin" class="inp font-mono" value="0"></div>
              <div><label class="lbl" for="ki-xmax">Xmax</label><input type="number" step="any" id="ki-xmax" class="inp font-mono" value="100"></div>
              <div><label class="lbl" for="ki-cap">Cap Index at 1.0?</label><select id="ki-cap" class="inp"><option value="Yes">Yes</option><option value="No">No</option></select></div>
            </div>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn btn-sm" data-kpi-close="modal-kpi-indicator">Cancel</button>
            <button type="submit" id="ki-btn-save" class="btn btn-primary btn-sm">Save Indicator</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function setKpiSubTab(tab) {
  activeSubTab = tab;
  document.querySelectorAll("[data-kpi-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.kpiTab === tab);
  });
  ["dashboard", "report", "verifier", "catalog"].forEach((k) => {
    getEl(`kpi-pane-${k}`)?.classList.toggle("active", k === tab);
  });
  if (tab === "dashboard") renderDashboard();
  if (tab === "report") loadAndRenderReportCard();
  if (tab === "verifier") renderVerifierView();
  if (tab === "catalog") renderCatalogTable();
}

async function loadKpiTermData() {
  rememberContext("kpi_year", selectedYear);
  rememberContext("kpi_period", selectedPeriod);
  getEl("kpi-yr-disp").textContent = String(selectedYear);

  const [allInds, entries, settings, tax] = await Promise.all([
    listKpiIndicators(ctx.user, selectedYear, true),
    listKpiEntries(ctx.user, { year: selectedYear, period: selectedPeriod }),
    getSystemSettings(),
    getTaxonomy("KPI", resolveActiveProgram())
  ]);

  sysSettings = settings;
  activeTaxonomy = tax;
  const activeProg = getActiveProgramFilter();
  allIndicatorsYear = activeProg !== "ALL"
    ? allInds.filter((i) => !i.program || i.program === "ALL" || i.program === activeProg)
    : allInds;

  allScopedEntries = entries;
  const ownFacId = ctx.user.facilityId;
  myEntries = entries.filter((e) => e.facilityId === ownFacId || e.facilityName === ctx.user.facilityName);
  const myEntryIndIds = new Set(myEntries.map((e) => e.indicatorId));

  const userDiscs = getUserDisciplines();
  indicators = allIndicatorsYear.filter((ind) => {
    const isActiveOrAnswered = (ind.status || "Active") === "Active" || myEntryIndIds.has(ind.id);
    if (!isActiveOrAnswered) return false;
    if (ctx.user.role === "HQ" || ctx.user.role === "COMMITTEE") return true;
    return ind.discipline === "All" || userDiscs.includes(ind.discipline);
  });

  const svcBtn = getEl("kpi-btn-my-services");
  if (svcBtn) {
    svcBtn.classList.toggle("hidden", !(sysSettings.serviceMenuEnabled || isSuperAdmin(ctx.user)));
  }

  if (["FACILITY_APPROVER", "PKD", "JKN", "HQ", "COMMITTEE"].includes(ctx.user.role)) {
    scopedUsers = await listUsers(ctx.user).catch(() => []);
  }

  populateDashFilters();
  if (activeSubTab === "dashboard") renderDashboard();
  else if (activeSubTab === "report") await loadAndRenderReportCard();
  else if (activeSubTab === "verifier") renderVerifierView();
  else if (activeSubTab === "catalog") renderCatalogTable();
}

function populateDashFilters() {
  const discs = [...new Set(indicators.map((i) => i.discipline).filter(Boolean))].sort();
  const sel = getEl("kpi-dash-disc");
  const cur = sel.value;
  sel.innerHTML = `<option value="ALL">All Assigned Disciplines</option>` + discs.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join("");
  if (cur && discs.includes(cur)) sel.value = cur;
}

function buildDashboardRows() {
  const entryMap = new Map(myEntries.map((e) => [e.indicatorId, e]));
  return indicators.map((ind) => {
    const sub = entryMap.get(ind.id) || null;
    const status = sub ? sub.status : "UNFILLED";
    const perf = sub ? sub.performance : "-";
    const actualTarget = sub?.appliedTarget || ind.target;
    const idx = calcKpiPerfIndex(perf, actualTarget, ind.perfDirection, ind.xMin, ind.xMax, ind.indexCap);
    return { ind, sub, status, perf, idx };
  });
}

function updateDashBatchBar() {
  const cnt = selectedDashIds.size;
  getEl("kpi-dash-batch-cnt").textContent = String(cnt);
  getEl("kpi-dash-batch-bar").classList.toggle("hidden", cnt === 0);
}

function renderDashboard() {
  const allRows = buildDashboardRows();
  const cntFinal = allRows.filter((r) => r.status === "VERIFIED" || r.status === "APPROVED").length;
  const cntPend = allRows.filter((r) => r.status === "PENDING_FACILITY" || r.status === "PENDING_JKN").length;
  const cntRej = allRows.filter((r) => r.status === "REJECTED").length;
  const cntUnf = allRows.filter((r) => r.status === "UNFILLED" || r.status === "DRAFT").length;

  const strip = getEl("kpi-dash-kpis");
  strip.innerHTML = [
    ["FINALIZED", "Finalized", cntFinal, "Verified / Approved", "emerald"],
    ["PENDING", "Under Review", cntPend, "Pending verification", "brass"],
    ["REJECTED", "Rejected", cntRej, "Action required", "crimson"],
    ["UNFILLED", "Unfilled / Draft", cntUnf, `${allRows.length} assigned KPIs`, ""]
  ].map(([k, lbl, val, sub, cls]) => `
    <div class="kpi-card clickable ${cls} ${dashQuickStatus === k ? "active-filter" : ""}" data-kd-qf="${k}">
      <div class="kpi-label">${esc(lbl)}</div>
      <div class="kpi-val">${val}</div>
      <div class="kpi-sub">${esc(sub)}</div>
    </div>`).join("");

  strip.querySelectorAll("[data-kd-qf]").forEach((card) => {
    card.addEventListener("click", () => {
      const k = card.dataset.kdQf;
      dashQuickStatus = dashQuickStatus === k ? "ALL" : k;
      setVal("kpi-dash-status", dashQuickStatus);
      renderDashboard();
    });
  });

  const fSt = gv("kpi-dash-status") || "ALL";
  const fDisc = gv("kpi-dash-disc") || "ALL";
  const q = gv("kpi-dash-search").toLowerCase();

  const rows = allRows.filter((r) => {
    let okSt = true;
    if (fSt === "PENDING") okSt = r.status === "PENDING_FACILITY" || r.status === "PENDING_JKN";
    else if (fSt === "FINALIZED") okSt = r.status === "VERIFIED" || r.status === "APPROVED";
    else if (fSt === "UNFILLED") okSt = r.status === "UNFILLED" || r.status === "DRAFT";
    else if (fSt !== "ALL") okSt = r.status === fSt;

    const okDisc = fDisc === "ALL" || r.ind.discipline === fDisc;
    const okQ = !q || `${r.ind.code} ${r.ind.title} ${r.ind.discipline}`.toLowerCase().includes(q);
    return okSt && okDisc && okQ;
  });

  const tbody = getEl("kpi-dash-tbody");
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-state">${allIndicatorsYear.length === 0 ? `No KPI indicators configured for ${selectedYear}. HQ can add or seed indicators in the Indicator Catalog tab.` : "No indicators match your active filter."}</td></tr>`;
    return;
  }

  const canSelfVerify = ctx.user.role === "FACILITY_APPROVER" || ctx.user.role === "JKN" || ctx.user.role === "PKD";

  tbody.innerHTML = rows.map((r) => {
    const isLocked = ["PENDING_JKN", "VERIFIED", "APPROVED"].includes(r.status);
    const hasSplit = String(r.ind.target || "").includes("|");
    const nDisp = fmtVal(r.sub?.numerator);
    const dDisp = fmtVal(r.sub?.denominator);
    const metStd = checkKpiStandard(r.perf, r.ind.standard, r.sub?.appliedTarget);
    const perfHtml = r.perf !== "-" && r.perf !== "NA" && r.perf !== "ND" && !metStd
      ? `<span class="flag-pulse-dot" title="Shortfall against standard"></span>${esc(r.perf)}`
      : esc(r.perf);
    const canBatchVerify = canSelfVerify && r.sub && r.status === "PENDING_FACILITY";
    const rowId = r.ind.id;

    return `
      <tr data-kpi-ind="${esc(rowId)}">
        <td class="text-center">${canBatchVerify ? `<input type="checkbox" class="kpi-dash-chk" value="${esc(r.sub.id)}" ${selectedDashIds.has(r.sub.id) ? "checked" : ""}>` : ""}</td>
        <td>
          <div style="font-weight:700;font-size:0.82rem;"><span class="font-mono" style="color:var(--accent);">${esc(r.ind.code)}</span> — ${esc(r.ind.title)}</div>
          <div style="display:flex;gap:0.3rem;margin-top:0.2rem;flex-wrap:wrap;">
            <span class="tag tag-neutral">${esc(r.ind.discipline)}</span>
            <span class="tag tag-accent">${esc(r.ind.programType || "HPIA")}</span>
            ${r.sub?.siqLink ? `<span class="tag ${r.sub.isSiqLocked ? "tag-emerald" : "tag-violet"}">${r.sub.isSiqLocked ? "🔒 SIQ Locked" : "SIQ Linked"}</span>` : ""}
          </div>
        </td>
        <td>
          <div>${esc(r.ind.standard || "—")}</div>
          ${r.sub?.appliedTarget ? `<div style="font-size:0.7rem;color:var(--brass);font-weight:700;">Applied: ${esc(r.sub.appliedTarget)}</div>` : ""}
        </td>
        <td class="font-mono" id="kd-nd-${esc(rowId)}">${esc(nDisp)} / ${esc(dDisp)}</td>
        <td class="font-mono" style="font-weight:800;color:var(--accent);" id="kd-p-${esc(rowId)}">${perfHtml}</td>
        <td>${formatIndexHtml(r.idx)}</td>
        <td>
          <span class="tag ${statusTagClass(r.status)}">${esc(KPI_STATUS_LABEL[r.status] || r.status)}</span>
          ${r.status === "REJECTED" && r.sub?.rejectRemarks ? `<button type="button" class="btn btn-xs btn-ghost" style="color:var(--crimson);" data-kpi-rejmsg="${esc(r.sub.rejectRemarks)}" title="View rejection reason">ⓘ</button>` : ""}
        </td>
        <td class="text-right" style="white-space:nowrap;">
          ${!isLocked && !hasSplit ? `
            <button type="button" class="btn btn-xs btn-primary" data-kd-inline="${esc(rowId)}">${r.status === "UNFILLED" ? "Report" : "Edit"}</button>
            <button type="button" class="btn btn-xs btn-ok hidden" data-kd-save="${esc(rowId)}">Save</button>
            <button type="button" class="btn btn-xs btn-danger hidden" data-kd-cancel="${esc(rowId)}">✕</button>
          ` : `
            <button type="button" class="btn btn-xs ${!isLocked ? "btn-primary" : ""}" data-kd-modal="${esc(rowId)}">${!isLocked ? (r.status === "UNFILLED" ? "Report" : "Edit") : "Details / SIQ"}</button>
          `}
          ${!hasSplit ? `<button type="button" class="btn btn-xs" data-kd-modal="${esc(rowId)}" title="Full Details & SIQ">◫</button>` : ""}
          ${canBatchVerify ? `<button type="button" class="btn btn-ok btn-xs" data-kd-verify="${esc(r.sub.id)}">Verify</button>` : ""}
          ${r.sub ? `<button type="button" class="btn btn-xs" data-kd-pvf="${esc(rowId)}" title="Print PVF">PVF</button>` : ""}
        </td>
      </tr>`;
  }).join("");

  tbody.querySelectorAll(".kpi-dash-chk").forEach((chk) => {
    chk.addEventListener("change", () => {
      if (chk.checked) selectedDashIds.add(chk.value);
      else selectedDashIds.delete(chk.value);
      updateDashBatchBar();
    });
  });

  tbody.querySelectorAll("[data-kpi-rejmsg]").forEach((b) => {
    b.addEventListener("click", () => showToast(`Rejection Reason: ${b.dataset.kpiRejmsg}`, "err", 6500));
  });

  tbody.querySelectorAll("[data-kd-inline]").forEach((b) => {
    b.addEventListener("click", () => enableInlineRow(b.dataset.kdInline));
  });
  tbody.querySelectorAll("[data-kd-save]").forEach((b) => {
    b.addEventListener("click", () => saveInlineRow(b.dataset.kdSave));
  });
  tbody.querySelectorAll("[data-kd-cancel]").forEach((b) => {
    b.addEventListener("click", () => renderDashboard());
  });
  tbody.querySelectorAll("[data-kd-modal]").forEach((b) => {
    b.addEventListener("click", () => openEntryModal(b.dataset.kdModal));
  });
  tbody.querySelectorAll("[data-kd-verify]").forEach((b) => {
    b.addEventListener("click", () => verifySingleKpi(b.dataset.kdVerify));
  });
  tbody.querySelectorAll("[data-kd-pvf]").forEach((b) => {
    b.addEventListener("click", () => {
      const ind = indicators.find((x) => x.id === b.dataset.kdPvf);
      const sub = myEntries.find((e) => e.indicatorId === b.dataset.kdPvf);
      if (ind && sub) openPvfModal(ind, sub);
    });
  });
}

function enableInlineRow(indId) {
  const ind = indicators.find((x) => x.id === indId);
  const sub = myEntries.find((e) => e.indicatorId === indId);
  if (!ind) return;
  const ndCell = getEl(`kd-nd-${indId}`);
  const pCell = getEl(`kd-p-${indId}`);
  const nVal = sub && sub.numerator !== undefined && sub.numerator !== null ? sub.numerator : "";
  const dVal = sub && sub.denominator !== undefined && sub.denominator !== null ? sub.denominator : "";

  ndCell.innerHTML = `<input type="text" class="kpi-inline-inp" id="ki-in-n-${esc(indId)}" value="${esc(nVal)}" placeholder="N / NA"> / <input type="text" class="kpi-inline-inp" id="ki-in-d-${esc(indId)}" value="${esc(dVal)}" placeholder="D / NA">`;

  const recalc = () => {
    const score = evaluateKpiFormula(ind.formula, gv(`ki-in-n-${indId}`), gv(`ki-in-d-${indId}`), ind.target);
    pCell.textContent = score;
  };
  getEl(`ki-in-n-${indId}`).addEventListener("input", recalc);
  getEl(`ki-in-d-${indId}`).addEventListener("input", recalc);

  const tr = ndCell.closest("tr");
  tr.querySelector(`[data-kd-inline="${CSS.escape(indId)}"]`)?.classList.add("hidden");
  tr.querySelector(`[data-kd-save="${CSS.escape(indId)}"]`)?.classList.remove("hidden");
  tr.querySelector(`[data-kd-cancel="${CSS.escape(indId)}"]`)?.classList.remove("hidden");
  getEl(`ki-in-n-${indId}`).focus();
}

async function saveInlineRow(indId) {
  const ind = indicators.find((x) => x.id === indId);
  if (!ind) return;
  const rawN = gv(`ki-in-n-${indId}`).trim().toUpperCase();
  const rawD = gv(`ki-in-d-${indId}`).trim().toUpperCase();
  const perf = evaluateKpiFormula(ind.formula, rawN, rawD, ind.target);
  const payload = {
    indicatorId: ind.id,
    indicatorCode: ind.code,
    discipline: ind.discipline,
    programType: ind.programType || "HPIA",
    program: ind.program || resolveActiveProgram(),
    year: selectedYear,
    period: selectedPeriod,
    state: ctx.user.state || "",
    pkdId: ctx.user.pkdId || "",
    facilityId: ctx.user.facilityId || "",
    facilityName: ctx.user.facilityName || "",
    kpiType: getUserKpiType(),
    numerator: rawN,
    denominator: rawD,
    performance: perf,
    appliedTarget: null
  };

  try {
    if (!isOnline()) {
      await queueOfflineAction({
        kind: "KPI_ENTRY_SAVE",
        module: "KPI",
        label: `KPI ${ind.code} (${selectedYear} ${selectedPeriod})`,
        ownerUid: ctx.user.uid,
        payload
      });
      await refreshOfflineBar();
      showToast(`Offline: KPI ${ind.code} queued encrypted for sync.`, "warn");
      renderDashboard();
      return;
    }
    await saveKpiEntry(payload, ctx.user);
    await loadKpiTermData();
    showToast(`Saved ${ind.code} (Score: ${perf}).`, "ok");
  } catch (err) {
    showToast(err?.message || "Failed to save KPI entry.", "err");
  }
}

async function verifySingleKpi(entryId) {
  const ok = await showConfirm({
    title: "Verify KPI Entry?",
    message: "Verify this performance entry and forward it to the next oversight level?",
    confirmText: "Verify Entry",
    variant: "ok"
  });
  if (!ok) return;
  try {
    await advanceKpiEntry(entryId, "APPROVE", "Facility Verification", ctx.user);
    await loadKpiTermData();
    showToast("KPI entry verified.", "ok");
  } catch (err) {
    showToast(err?.message || "Verification failed.", "err");
  }
}

function openEntryModal(indId) {
  const ind = indicators.find((x) => x.id === indId);
  if (!ind) return;
  const sub = myEntries.find((e) => e.indicatorId === indId) || null;
  activeModalInd = ind;
  activeModalEntry = sub;

  getEl("km-code-tag").textContent = ind.code;
  getEl("km-title").textContent = ind.title;
  getEl("km-desc").textContent = ind.description || "";
  getEl("km-num-lbl").textContent = ind.numLabel || "Numerator";
  getEl("km-den-lbl").textContent = ind.denLabel || "Denominator";
  getEl("km-std-disp").textContent = ind.standard || "—";

  setVal("km-num", sub && sub.numerator !== undefined && sub.numerator !== null ? sub.numerator : "");
  setVal("km-den", sub && sub.denominator !== undefined && sub.denominator !== null ? sub.denominator : "");
  setVal("km-siq-url", sub?.siqLink || "");

  const rejEl = getEl("km-rej-alert");
  if (sub?.status === "REJECTED" && sub.rejectRemarks) {
    rejEl.classList.remove("hidden");
    rejEl.innerHTML = `<div><strong>Rejected by Verifier:</strong> ${esc(sub.rejectRemarks)}</div>`;
  } else {
    rejEl.classList.add("hidden");
  }

  const targetStr = String(ind.target || "");
  const splitWrap = getEl("km-split-wrap");
  const splitSel = getEl("km-split-target");
  if (targetStr.includes("|")) {
    splitWrap.classList.remove("hidden");
    const parts = targetStr.split("|").map((s) => s.trim()).filter(Boolean);
    splitSel.innerHTML = parts.map((p) => `<option value="${esc(p)}">Target Base: ${esc(p)}</option>`).join("");
    if (sub?.appliedTarget) {
      let safe = String(sub.appliedTarget).trim();
      if (!Number.isNaN(Number(safe))) safe = String(parseFloat(safe));
      splitSel.value = safe;
      if (splitSel.selectedIndex === -1 && splitSel.options.length) splitSel.selectedIndex = 0;
    }
  } else {
    splitWrap.classList.add("hidden");
    splitSel.innerHTML = "";
  }

  const isLocked = sub && ["PENDING_JKN", "VERIFIED", "APPROVED"].includes(sub.status);
  getEl("km-num").readOnly = !!isLocked;
  getEl("km-den").readOnly = !!isLocked;
  splitSel.disabled = !!isLocked;
  getEl("km-btn-submit").classList.toggle("hidden", !!isLocked);
  getEl("km-btn-save-draft").classList.toggle("hidden", !!isLocked);

  const isSiqLocked = !!sub?.isSiqLocked;
  const siqInp = getEl("km-siq-url");
  const btnSaveSiq = getEl("km-btn-save-siq");
  const btnLockSiq = getEl("km-btn-lock-siq");
  const infoSiq = getEl("km-siq-info");

  if (!sub) {
    siqInp.readOnly = false;
    btnSaveSiq.disabled = true;
    btnLockSiq.disabled = true;
    btnSaveSiq.classList.remove("hidden");
    btnLockSiq.classList.remove("hidden");
    infoSiq.textContent = "Submit performance data first (or include link with submission) to enable independent SIQ updates.";
  } else if (isSiqLocked) {
    siqInp.readOnly = true;
    btnSaveSiq.classList.add("hidden");
    btnLockSiq.classList.add("hidden");
    infoSiq.innerHTML = `<span style="color:var(--emerald);font-weight:700;">🔒 SIQ Link is permanently locked.</span>`;
  } else {
    siqInp.readOnly = false;
    btnSaveSiq.disabled = false;
    btnLockSiq.disabled = false;
    btnSaveSiq.classList.remove("hidden");
    btnLockSiq.classList.remove("hidden");
    infoSiq.textContent = "You may update this SIQ link independently even after performance data is verified, until you lock it.";
  }

  recalcEntryModal();
  openModal("modal-kpi-entry");
}

function recalcEntryModal() {
  if (!activeModalInd) return;
  const hasSplit = String(activeModalInd.target || "").includes("|");
  const t = hasSplit ? gv("km-split-target") : activeModalInd.target;
  const score = evaluateKpiFormula(activeModalInd.formula, gv("km-num"), gv("km-den"), t);
  const el = getEl("km-perf-disp");
  el.textContent = score;
  const met = checkKpiStandard(score, activeModalInd.standard, hasSplit ? t : null);
  el.style.color = score === "NA" || score === "ND" || score === "-" ? "var(--muted)" : met ? "var(--emerald)" : "var(--crimson)";
}

async function persistModalEntry(asDraft = false) {
  if (!activeModalInd) return;
  const hasSplit = String(activeModalInd.target || "").includes("|");
  const appliedTarget = hasSplit ? gv("km-split-target") : null;
  const rawN = gv("km-num").trim().toUpperCase();
  const rawD = gv("km-den").trim().toUpperCase();
  const perf = evaluateKpiFormula(activeModalInd.formula, rawN, rawD, appliedTarget || activeModalInd.target);

  const payload = {
    id: activeModalEntry?.id || undefined,
    indicatorId: activeModalInd.id,
    indicatorCode: activeModalInd.code,
    discipline: activeModalInd.discipline,
    programType: activeModalInd.programType || "HPIA",
    program: activeModalInd.program || resolveActiveProgram(),
    year: selectedYear,
    period: selectedPeriod,
    state: ctx.user.state || "",
    pkdId: ctx.user.pkdId || "",
    facilityId: ctx.user.facilityId || "",
    facilityName: ctx.user.facilityName || "",
    kpiType: getUserKpiType(),
    numerator: rawN,
    denominator: rawD,
    performance: perf,
    appliedTarget,
    siqLink: gv("km-siq-url").trim(),
    asDraft
  };

  try {
    if (!isOnline()) {
      await queueOfflineAction({
        kind: "KPI_ENTRY_SAVE",
        module: "KPI",
        label: `KPI ${activeModalInd.code} (${selectedYear} ${selectedPeriod})`,
        ownerUid: ctx.user.uid,
        payload
      });
      closeModal("modal-kpi-entry");
      await refreshOfflineBar();
      showToast(`Offline: KPI ${activeModalInd.code} queued encrypted for sync.`, "warn");
      return;
    }
    await saveKpiEntry(payload, ctx.user);
    closeModal("modal-kpi-entry");
    await loadKpiTermData();
    showToast(asDraft ? `Saved ${activeModalInd.code} as Draft.` : `Submitted ${activeModalInd.code} for verification.`, "ok");
  } catch (err) {
    showToast(err?.message || "Failed to save KPI entry.", "err");
  }
}

async function loadAndRenderReportCard() {
  benchmarkApprovedEntries = await listApprovedKpiEntriesForBenchmark(ctx.user, selectedYear, selectedPeriod).catch(() => []);

  const stateSel = getEl("kpi-rc-state");
  if (stateSel && stateSel.options.length === 0) {
    stateSel.innerHTML = STATES.map((s) => `<option value="${esc(s)}" ${s === ctx.user.state ? "selected" : ""}>${esc(s)}</option>`).join("");
  }
  const typeSel = getEl("kpi-rc-type");
  if (typeSel && typeSel.options.length === 0) {
    const myType = getUserKpiType();
    typeSel.innerHTML = KPI_FACILITY_TYPES.map((t) => `<option value="${esc(t)}" ${t === myType ? "selected" : ""}>${esc(t)}</option>`).join("");
  }

  const progTypes = [...new Set(allIndicatorsYear.map((i) => i.programType || "HPIA"))].sort();
  const pSel = getEl("kpi-rc-prog");
  const curP = pSel.value;
  pSel.innerHTML = `<option value="ALL">All Program Types</option>` + progTypes.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
  if (curP && progTypes.includes(curP)) pSel.value = curP;

  const discs = [...new Set(allIndicatorsYear.map((i) => i.discipline).filter(Boolean))].sort();
  const dSel = getEl("kpi-rc-disc");
  const curD = dSel.value;
  dSel.innerHTML = `<option value="ALL">All Disciplines</option>` + discs.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join("");
  if (curD && discs.includes(curD)) dSel.value = curD;

  renderReportCardView();
}

function computeReportCardRows() {
  const targetState = gv("kpi-rc-state") || ctx.user.state || "";
  const targetType = gv("kpi-rc-type") || getUserKpiType();
  const fProg = gv("kpi-rc-prog") || "ALL";
  const fDisc = gv("kpi-rc-disc") || "ALL";
  const exclSat = !!getEl("kpi-rc-excl-sat")?.checked;
  const indMap = new Map(allIndicatorsYear.map((i) => [i.id, i]));
  const buckets = new Map();

  benchmarkApprovedEntries.forEach((e) => {
    const ind = indMap.get(e.indicatorId);
    if (!ind) return;
    if (ctx.user.role === "FACILITY_PIC" && !getUserDisciplines().includes(ind.discipline) && ind.discipline !== "All") return;
    const disc = ind.discipline || "General";
    if (exclSat && disc.toLowerCase().includes("satellite")) return;
    if (fProg !== "ALL" && (ind.programType || "HPIA") !== fProg) return;
    if (fDisc !== "ALL" && disc !== fDisc) return;

    const actualTarget = e.appliedTarget || ind.target;
    const idxStr = calcKpiPerfIndex(e.performance, actualTarget, ind.perfDirection, ind.xMin, ind.xMax, ind.indexCap);
    if (idxStr === "NA" || idxStr === "ND") return;
    const val = parseFloat(idxStr);
    if (!Number.isFinite(val)) return;

    if (!buckets.has(ind.id)) {
      buckets.set(ind.id, {
        ind,
        facScore: null,
        typeVals: [],
        stateVals: [],
        natVals: []
      });
    }
    const b = buckets.get(ind.id);
    b.natVals.push(val);
    if (e.state === targetState) b.stateVals.push(val);
    if ((e.kpiType || "Unassigned") === targetType) b.typeVals.push(val);
    if (e.facilityId === ctx.user.facilityId || e.facilityName === ctx.user.facilityName) b.facScore = val;
  });

  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
  return Array.from(buckets.values())
    .map((b) => ({
      code: b.ind.code,
      title: b.ind.title,
      standard: b.ind.standard,
      discipline: b.ind.discipline,
      programType: b.ind.programType || "HPIA",
      facScore: b.facScore,
      typeAvg: avg(b.typeVals),
      stateAvg: avg(b.stateVals),
      natAvg: avg(b.natVals)
    }))
    .sort((a, b) => a.code.localeCompare(b.code));
}

function renderReportCardView() {
  const rows = computeReportCardRows();
  const sumEl = getEl("kpi-rc-summary");
  const bodyEl = getEl("kpi-rc-body");

  if (!rows.length) {
    sumEl.innerHTML = "";
    bodyEl.innerHTML = `<div class="card card-pad empty-state">No Approved KPI entries found for ${selectedYear} (${selectedPeriod}) to compute benchmarking averages.</div>`;
    return;
  }

  let scoreKey = "facScore";
  let ctxLbl = "Facility";
  if (ctx.user.role === "JKN") { scoreKey = "stateAvg"; ctxLbl = "State"; }
  else if (ctx.user.role === "HQ" || ctx.user.role === "COMMITTEE") { scoreKey = "natAvg"; ctxLbl = "National"; }

  let tot = 0, ach = 0, hpiaTot = 0, hpiaAch = 0, clisqiTot = 0, clisqiAch = 0;
  rows.forEach((r) => {
    const v = r[scoreKey];
    if (v === null || !Number.isFinite(v)) return;
    tot++;
    const perfect = v >= 1.0;
    if (perfect) ach++;
    if ((r.programType || "").toUpperCase().includes("HPIA")) {
      hpiaTot++;
      if (perfect) hpiaAch++;
    } else if ((r.programType || "").toUpperCase().includes("CLISQI")) {
      clisqiTot++;
      if (perfect) clisqiAch++;
    }
  });

  const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);
  sumEl.innerHTML = `
    <div class="rc-summary-card overall">
      <div style="font-size:0.72rem;font-weight:800;text-transform:uppercase;opacity:0.85;">${esc(ctxLbl)} Overall Achievement Index 1.00</div>
      <div style="display:flex;align-items:baseline;justify-content:space-between;">
        <span class="font-display" style="font-size:2rem;font-weight:800;">${pct(ach, tot)}%</span>
        <span style="font-size:0.82rem;opacity:0.9;">${ach} / ${tot} KPI</span>
      </div>
    </div>
    <div class="rc-summary-card hpia">
      <div style="font-size:0.72rem;font-weight:800;text-transform:uppercase;opacity:0.85;">${esc(ctxLbl)} % HPIA Index 1.00</div>
      <div style="display:flex;align-items:baseline;justify-content:space-between;">
        <span class="font-display" style="font-size:2rem;font-weight:800;">${pct(hpiaAch, hpiaTot)}%</span>
        <span style="font-size:0.82rem;opacity:0.9;">${hpiaAch} / ${hpiaTot} KPI</span>
      </div>
    </div>
    <div class="rc-summary-card clisqi">
      <div style="font-size:0.72rem;font-weight:800;text-transform:uppercase;opacity:0.85;">${esc(ctxLbl)} % CliSQi Index 1.00</div>
      <div style="display:flex;align-items:baseline;justify-content:space-between;">
        <span class="font-display" style="font-size:2rem;font-weight:800;">${pct(clisqiAch, clisqiTot)}%</span>
        <span style="font-size:0.82rem;opacity:0.9;">${clisqiAch} / ${clisqiTot} KPI</span>
      </div>
    </div>`;

  const grouped = new Map();
  rows.forEach((r) => {
    const d = r.discipline || "General";
    if (!grouped.has(d)) grouped.set(d, []);
    grouped.get(d).push(r);
  });

  let html = "";
  grouped.forEach((items, disc) => {
    html += `<div class="section-band emerald" style="margin:0.85rem 0 0.55rem;"><h3>${esc(disc)}</h3><span class="tag tag-emerald">${items.length} KPI</span></div>`;
    items.forEach((r) => {
      const bar = (lbl, val, cls) => {
        const txt = val !== null ? val.toFixed(4) : "N/A";
        const w = val !== null ? Math.min(100, Math.max(0, val * 100)).toFixed(1) : "0";
        return `
          <div class="rc-bar-row">
            <span style="font-weight:700;color:var(--muted);">${lbl}</span>
            <div class="rc-bar-track"><div class="rc-bar-fill ${cls}" style="width:${w}%;"></div></div>
            <span class="font-mono text-right" style="font-weight:800;">${txt}</span>
          </div>`;
      };
      html += `
        <div class="rc-ind-card">
          <div style="font-weight:800;font-size:0.86rem;"><span class="font-mono" style="color:var(--accent);">${esc(r.code)}</span> — ${esc(r.title)}</div>
          <div class="hint" style="margin:0.15rem 0 0.5rem;">Standard: ${esc(r.standard || "—")} · ${esc(r.programType)}</div>
          ${bar("Facility", r.facScore, "rc-fac")}
          ${bar("Type Avg", r.typeAvg, "rc-type")}
          ${bar("State Avg", r.stateAvg, "rc-state")}
          ${bar("National Avg", r.natAvg, "rc-nat")}
        </div>`;
    });
  });
  bodyEl.innerHTML = html;
}

function printReportCard() {
  const sumHtml = getEl("kpi-rc-summary").innerHTML;
  const bodyHtml = getEl("kpi-rc-body").innerHTML;
  const html = `
    <div style="border-bottom:2px solid #000;padding-bottom:8px;margin-bottom:12px;">
      <h2 style="text-align:center;margin:0 0 6px;">PERFORMANCE BENCHMARKING REPORT CARD</h2>
      <div style="display:flex;justify-content:space-between;font-size:9.5pt;">
        <span><strong>Facility:</strong> ${esc(ctx.user.facilityName || "National")} (${esc(getUserKpiType())})</span>
        <span><strong>Term:</strong> ${selectedYear} · ${esc(selectedPeriod)}</span>
      </div>
      <div style="display:flex;justify-content:space-between;font-size:9.5pt;margin-top:3px;">
        <span><strong>State Benchmark:</strong> ${esc(gv("kpi-rc-state"))}</span>
        <span><strong>Type Benchmark:</strong> ${esc(gv("kpi-rc-type"))}</span>
      </div>
    </div>
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:14px;">${sumHtml}</div>
    ${bodyHtml}`;
  printHtmlSheet(html);
}

function computeTrackingData(stateFilter = "ALL") {
  const activeInds = allIndicatorsYear.filter((i) => (i.status || "Active") === "Active");
  const facDiscMap = new Map();

  scopedUsers
    .filter((u) => u.status === "ACTIVE" && (u.role === "FACILITY_PIC" || u.role === "FACILITY_APPROVER"))
    .filter((u) => stateFilter === "ALL" || u.state === stateFilter)
    .forEach((u) => {
      const fName = u.facilityName || "Unknown Facility";
      if (!facDiscMap.has(fName)) {
        facDiscMap.set(fName, { facility: fName, state: u.state || "", disciplines: new Set(["All"]) });
      }
      (Array.isArray(u.disciplines) && u.disciplines.length ? u.disciplines : ["HPIA"]).forEach((d) => {
        facDiscMap.get(fName).disciplines.add(d);
      });
    });

  const entryLookup = new Map();
  allScopedEntries
    .filter((e) => stateFilter === "ALL" || e.state === stateFilter)
    .forEach((e) => {
      entryLookup.set(`${e.facilityName}__${e.indicatorId}`, e.status);
    });

  let expected = 0;
  let submitted = 0;
  const matrix = [];

  Array.from(facDiscMap.values())
    .sort((a, b) => a.state.localeCompare(b.state) || a.facility.localeCompare(b.facility))
    .forEach((fac) => {
      const facInds = [];
      allIndicatorsYear.forEach((ind) => {
        if (fac.disciplines.has(ind.discipline) || ind.discipline === "All") {
          const st = entryLookup.get(`${fac.facility}__${ind.id}`);
          if ((ind.status || "Active") === "Inactive" && !st) return;
          if ((ind.status || "Active") === "Active") expected++;
          if (st && st !== "DRAFT") submitted++;
          facInds.push({ code: ind.code, title: ind.title, status: st || "UNFILLED" });
        }
      });
      if (facInds.length) {
        matrix.push({ facility: fac.facility, state: fac.state, indicators: facInds });
      }
    });

  const pct = expected > 0 ? Math.min(100, Math.round((submitted / expected) * 1000) / 10) : 0;
  return { expected, submitted, pct, matrix, activeCount: activeInds.length };
}

function updateVerBatchBar() {
  const cnt = selectedVerIds.size;
  getEl("kpi-ver-batch-cnt").textContent = String(cnt);
  getEl("kpi-ver-batch-bar").classList.toggle("hidden", cnt === 0);
}

function renderVerifierView() {
  if (!getEl("kpi-ver-tbody")) return;
  const indMap = new Map(allIndicatorsYear.map((i) => [i.id, i]));

  const stSel = getEl("kpi-vf-state");
  const curSt = stSel.value || "ALL";
  const statesAvail = [...new Set(allScopedEntries.map((e) => e.state).filter(Boolean))].sort();
  stSel.innerHTML = `<option value="ALL">All States</option>` + statesAvail.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  if (curSt !== "ALL" && statesAvail.includes(curSt)) stSel.value = curSt;

  const tySel = getEl("kpi-vf-type");
  const curTy = tySel.value || "ALL";
  const typesAvail = [...new Set(allScopedEntries.map((e) => e.kpiType || "Unassigned"))].sort();
  tySel.innerHTML = `<option value="ALL">All Types</option>` + typesAvail.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("");
  if (curTy !== "ALL" && typesAvail.includes(curTy)) tySel.value = curTy;

  const facSel = getEl("kpi-vf-fac");
  const curFac = facSel.value || "ALL";
  const facsAvail = [...new Set(allScopedEntries.map((e) => e.facilityName).filter(Boolean))].sort();
  facSel.innerHTML = `<option value="ALL">All Facilities</option>` + facsAvail.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join("");
  if (curFac !== "ALL" && facsAvail.includes(curFac)) facSel.value = curFac;

  const discSel = getEl("kpi-vf-disc");
  const curDisc = discSel.value || "ALL";
  const discsAvail = [...new Set(allScopedEntries.map((e) => e.discipline).filter(Boolean))].sort();
  discSel.innerHTML = `<option value="ALL">All Disciplines</option>` + discsAvail.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join("");
  if (curDisc !== "ALL" && discsAvail.includes(curDisc)) discSel.value = curDisc;

  const fState = gv("kpi-vf-state") || "ALL";
  const fType = gv("kpi-vf-type") || "ALL";
  const fFac = gv("kpi-vf-fac") || "ALL";
  const fStatus = gv("kpi-vf-status") || "ALL";
  const fDisc = gv("kpi-vf-disc") || "ALL";
  const q = gv("kpi-vf-search").toLowerCase();

  const tracker = computeTrackingData(fState);
  getEl("kpi-tr-sub").textContent = String(tracker.submitted);
  getEl("kpi-tr-exp").textContent = String(tracker.expected);
  getEl("kpi-tr-pct").textContent = `${tracker.pct}%`;
  getEl("kpi-tr-bar").style.width = `${tracker.pct}%`;

  const actionCnt = allScopedEntries.filter(canUserActOnKpiEntry).length;
  const approvedCnt = allScopedEntries.filter((e) => e.status === "APPROVED").length;
  const verKpis = getEl("kpi-ver-kpis");
  verKpis.innerHTML = [
    ["ACTION", "Pending My Action", actionCnt, `Role: ${TIER_LABEL[ctx.user.role] || ctx.user.role}`, "brass"],
    ["ALL", "Total Submitted Entries", allScopedEntries.length, `${approvedCnt} HQ Approved`, ""]
  ].map(([k, lbl, val, sub, cls]) => `
    <div class="kpi-card clickable ${cls} ${verifierQuickFilter === k ? "active-filter" : ""}" data-kv-qf="${k}">
      <div class="kpi-label">${esc(lbl)}</div>
      <div class="kpi-val">${val}</div>
      <div class="kpi-sub">${esc(sub)}</div>
    </div>`).join("");

  verKpis.querySelectorAll("[data-kv-qf]").forEach((c) => {
    c.addEventListener("click", () => {
      verifierQuickFilter = verifierQuickFilter === c.dataset.kvQf ? "ALL" : c.dataset.kvQf;
      setVal("kpi-vf-status", verifierQuickFilter);
      renderVerifierView();
    });
  });

  const filtered = allScopedEntries.filter((e) => {
    const ind = indMap.get(e.indicatorId) || {};
    let okSt = true;
    if (fStatus === "ACTION") okSt = canUserActOnKpiEntry(e);
    else if (fStatus !== "ALL") okSt = e.status === fStatus;

    return okSt &&
      (fState === "ALL" || e.state === fState) &&
      (fType === "ALL" || (e.kpiType || "Unassigned") === fType) &&
      (fFac === "ALL" || e.facilityName === fFac) &&
      (fDisc === "ALL" || e.discipline === fDisc) &&
      (!q || `${e.indicatorCode} ${ind.title || ""} ${e.facilityName} ${e.state}`.toLowerCase().includes(q));
  });

  const tbody = getEl("kpi-ver-tbody");
  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="9" class="empty-state">No KPI entries match the active verification filter.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map((e) => {
    const ind = indMap.get(e.indicatorId) || { title: e.indicatorCode, standard: "—", target: "", perfDirection: "Higher", xMin: 0, xMax: 100, indexCap: "Yes" };
    const actionable = canUserActOnKpiEntry(e);
    const actualTarget = e.appliedTarget || ind.target;
    const idx = calcKpiPerfIndex(e.performance, actualTarget, ind.perfDirection, ind.xMin, ind.xMax, ind.indexCap);

    return `
      <tr>
        <td class="text-center">${actionable ? `<input type="checkbox" class="kpi-ver-chk" value="${esc(e.id)}" ${selectedVerIds.has(e.id) ? "checked" : ""}>` : ""}</td>
        <td>
          <div style="font-weight:700;">${esc(e.facilityName)}</div>
          <div style="font-size:0.7rem;color:var(--muted);">${esc(e.state)} · <span class="tag tag-neutral">${esc(e.kpiType || "Unassigned")}</span></div>
        </td>
        <td style="max-width:16rem;">
          <div style="font-weight:700;font-size:0.8rem;"><span class="font-mono" style="color:var(--accent);">${esc(e.indicatorCode)}</span> — ${esc(ind.title)}</div>
          <div style="font-size:0.7rem;color:var(--muted);">${esc(e.discipline)}</div>
        </td>
        <td>
          <div>${esc(ind.standard || "—")}</div>
          ${e.appliedTarget ? `<div style="font-size:0.7rem;color:var(--brass);font-weight:700;">Applied: ${esc(e.appliedTarget)}</div>` : ""}
        </td>
        <td class="font-mono">${esc(fmtVal(e.numerator))} / ${esc(fmtVal(e.denominator))}</td>
        <td class="font-mono" style="font-weight:800;color:var(--accent);">${esc(fmtVal(e.performance))}</td>
        <td>${formatIndexHtml(idx)}</td>
        <td><span class="tag ${statusTagClass(e.status)}">${esc(KPI_STATUS_LABEL[e.status] || e.status)}</span></td>
        <td class="text-right" style="white-space:nowrap;">
          <button type="button" class="btn btn-xs" data-kv-pvf="${esc(e.id)}">PVF</button>
          <button type="button" class="btn btn-xs ${actionable ? "btn-primary" : ""}" data-kv-rev="${esc(e.id)}">${actionable ? "Review" : "View"}</button>
        </td>
      </tr>`;
  }).join("");

  tbody.querySelectorAll(".kpi-ver-chk").forEach((chk) => {
    chk.addEventListener("change", () => {
      if (chk.checked) selectedVerIds.add(chk.value);
      else selectedVerIds.delete(chk.value);
      updateVerBatchBar();
    });
  });

  tbody.querySelectorAll("[data-kv-rev]").forEach((b) => {
    b.addEventListener("click", () => openReviewModal(b.dataset.kvRev));
  });
  tbody.querySelectorAll("[data-kv-pvf]").forEach((b) => {
    b.addEventListener("click", () => {
      const e = allScopedEntries.find((x) => x.id === b.dataset.kvPvf);
      const ind = e ? indMap.get(e.indicatorId) : null;
      if (e && ind) openPvfModal(ind, e);
    });
  });
}

function openReviewModal(entryId) {
  const e = allScopedEntries.find((x) => x.id === entryId);
  if (!e) return;
  const ind = allIndicatorsYear.find((i) => i.id === e.indicatorId) || { title: e.indicatorCode, standard: "—", target: "", perfDirection: "Higher", xMin: 0, xMax: 100, indexCap: "Yes" };
  activeReviewEntry = e;

  const actualTarget = e.appliedTarget || ind.target;
  const idx = calcKpiPerfIndex(e.performance, actualTarget, ind.perfDirection, ind.xMin, ind.xMax, ind.indexCap);

  getEl("kr-fac").textContent = `${e.facilityName} (${e.state} · ${e.kpiType || "Unassigned"})`;
  getEl("kr-title").textContent = `${e.indicatorCode} — ${ind.title}`;
  getEl("kr-std").textContent = ind.standard || "—";
  getEl("kr-nd").textContent = `${fmtVal(e.numerator)} / ${fmtVal(e.denominator)}`;
  getEl("kr-perf").textContent = fmtVal(e.performance);
  getEl("kr-idx").innerHTML = formatIndexHtml(idx);

  const tgtEl = getEl("kr-applied-target");
  if (e.appliedTarget) {
    tgtEl.textContent = `Applied Target: ${e.appliedTarget}`;
    tgtEl.classList.remove("hidden");
  } else {
    tgtEl.classList.add("hidden");
  }

  const siqBtn = getEl("kr-siq-btn");
  if (e.siqLink) {
    siqBtn.href = e.siqLink;
    siqBtn.classList.remove("hidden");
  } else {
    siqBtn.classList.add("hidden");
  }

  const actionable = canUserActOnKpiEntry(e);
  getEl("kr-remarks-wrap").classList.toggle("hidden", !actionable);
  getEl("kr-btn-approve").classList.toggle("hidden", !actionable);
  getEl("kr-btn-reject").classList.toggle("hidden", !actionable);
  getEl("kr-btn-unlock").classList.toggle("hidden", !(ctx.user.role === "HQ" && e.status === "APPROVED"));
  setVal("kr-remarks", "");
  openModal("modal-kpi-review");
}

function openTrackingMatrixModal() {
  const fState = gv("kpi-vf-state") || "ALL";
  const tr = computeTrackingData(fState);
  getEl("tm-subtitle").textContent = `${fState === "ALL" ? "All Scoped States" : fState} · ${selectedYear} ${selectedPeriod} · ${tr.submitted} / ${tr.expected} Submitted (${tr.pct}%)`;

  const body = getEl("tm-grid-body");
  if (!tr.matrix.length) {
    body.innerHTML = `<div class="empty-state span-full">No registered facility accounts with KPI disciplines found in this scope.</div>`;
  } else {
    body.innerHTML = tr.matrix.map((fac) => {
      const doneCnt = fac.indicators.filter((i) => i.status !== "UNFILLED" && i.status !== "DRAFT").length;
      return `
        <div class="tm-card">
          <div class="tm-card-head">
            <span>${esc(fac.facility)} <span style="color:var(--muted);font-weight:500;">(${esc(fac.state)})</span></span>
            <span class="tag ${doneCnt === fac.indicators.length ? "tag-emerald" : "tag-brass"}">${doneCnt}/${fac.indicators.length}</span>
          </div>
          <div class="tm-card-body">
            <table class="tbl">
              <tbody>
                ${fac.indicators.map((i) => `
                  <tr>
                    <td style="font-weight:700;" title="${esc(i.title)}">${esc(i.code)}</td>
                    <td class="text-right"><span class="tag ${statusTagClass(i.status)}">${esc(KPI_STATUS_LABEL[i.status] || i.status)}</span></td>
                  </tr>`).join("")}
              </tbody>
            </table>
          </div>
        </div>`;
    }).join("");
  }
  openModal("modal-kpi-matrix");
}

function openPvfModal(ind, entry) {
  activePvfPayload = { ind, entry };
  const metStd = checkKpiStandard(entry.performance, ind.standard, entry.appliedTarget);
  getEl("pvf-chk-needed").checked = !metStd;
  getEl("pvf-chk-sub").checked = !!(entry.siqLink && entry.siqLink.length > 5);
  openModal("modal-kpi-pvf");
}

function generateAndPrintPvf() {
  if (!activePvfPayload) return;
  const { ind, entry } = activePvfPayload;
  const isHpia = (ind.programType || "").toUpperCase().includes("HPIA") || (ind.code || "").toUpperCase().includes("HPIA");
  const isFirstHalf = entry.period === "1st Half";
  const siqNeeded = !!getEl("pvf-chk-needed").checked;
  const siqSub = !!getEl("pvf-chk-sub").checked;
  const chk = (yes) => `<span class="pvf-chk ${yes ? "checked" : ""}"></span>`;

  const stdText = `${ind.standard || "-"}${entry.appliedTarget ? `\n[Target Applied: ${entry.appliedTarget}]` : ""}`;
  const prepSig = `${entry.preparedBy || ""}${entry.preparedAt ? `\n(${formatDateTime(entry.preparedAt)})` : ""}\nPerson In Charge`;
  const facSig = entry.facilityVerifiedBy ? `${entry.facilityVerifiedBy}${entry.facilityVerifiedAt ? `\n(${formatDateTime(entry.facilityVerifiedAt)})` : ""}\n(Digitally Verified)` : "";
  const jknSig = (entry.status === "VERIFIED" || entry.status === "APPROVED") ? `${entry.jknVerifiedBy || "Digitally Verified by JKN"}${entry.jknVerifiedAt ? `\n(${formatDateTime(entry.jknVerifiedAt)})` : ""}\n(System Record)` : "";
  const hqSig = entry.status === "APPROVED" ? `${entry.hqApprovedBy || "Accepted by HQ"}${entry.hqApprovedAt ? `\n(${formatDateTime(entry.hqApprovedAt)})` : ""}\n(System Record)` : "";

  const html = `
    <div class="pvf-sheet">
      <div class="pvf-header">
        <div style="font-size:15pt;font-weight:800;">PERFORMANCE VERIFICATION FORM</div>
        <div style="width:2px;height:24px;background:#000;"></div>
        <div style="font-size:12pt;font-weight:800;">PVF.CPSU <span style="font-size:9.5pt;">Ver. 2025</span></div>
      </div>

      <table class="pvf-tbl">
        <tr>
          <td class="pvf-lbl-cell" style="width:22%;">FACILITY</td>
          <td colspan="5" style="font-weight:800;font-size:10.5pt;">${esc(entry.facilityName)} (${esc(entry.state)})</td>
        </tr>
        <tr>
          <td colspan="6">
            <div style="font-weight:700;margin-bottom:4px;">KPI: <span style="font-weight:400;font-size:8.5pt;">(Please ☑ the option)</span></div>
            <div style="display:flex;gap:18px;font-weight:700;">
              <span>${chk(!isHpia)} CliSQI</span>
              <span>${chk(isHpia)} HPIA</span>
              <span>${chk(false)} OTHERS: __________________</span>
            </div>
          </td>
        </tr>
        <tr>
          <td colspan="4">
            <div style="font-weight:700;margin-bottom:4px;">PERIOD OF PERFORMANCE:</div>
            <div style="display:flex;gap:16px;font-weight:700;">
              <span>${chk(isFirstHalf)} JAN – JUN</span>
              <span>${chk(!isFirstHalf)} JAN – DEC</span>
              <span>${chk(false)} OTHERS</span>
            </div>
          </td>
          <td colspan="2" style="text-align:center;">
            <div style="font-weight:800;">YEAR</div>
            <div style="font-size:13pt;font-weight:800;border:1px solid #000;display:inline-block;padding:2px 12px;margin-top:3px;letter-spacing:2px;">${esc(entry.year)}</div>
          </td>
        </tr>
        <tr>
          <td class="pvf-lbl-cell" style="width:16%;">INDICATOR</td>
          <td colspan="3" style="font-weight:700;min-height:42px;">${esc(ind.code)} — ${esc(ind.title)}</td>
          <td class="pvf-lbl-cell" style="width:16%;">STANDARD</td>
          <td style="white-space:pre-wrap;font-weight:700;">${esc(stdText)}</td>
        </tr>
        <tr>
          <td class="pvf-lbl-cell">NUMERATOR</td>
          <td style="text-align:center;font-size:12pt;font-weight:800;">${esc(fmtVal(entry.numerator))}</td>
          <td class="pvf-lbl-cell" style="width:18%;">DENOMINATOR</td>
          <td style="text-align:center;font-size:12pt;font-weight:800;">${esc(fmtVal(entry.denominator))}</td>
          <td class="pvf-lbl-cell">PERFORMANCE<br>ACHIEVED</td>
          <td style="text-align:center;font-size:13pt;font-weight:800;">${esc(fmtVal(entry.performance))}</td>
        </tr>
        <tr>
          <td colspan="6">
            <div style="display:flex;gap:22px;margin-bottom:4px;">
              <strong style="width:180px;">SIQ</strong>
              <span>${chk(siqNeeded)} Yes</span>
              <span>${chk(!siqNeeded)} No</span>
            </div>
            <div style="display:flex;gap:22px;">
              <strong style="width:180px;">IF Yes, SIQ FORM SUBMITTED</strong>
              <span>${chk(siqSub)} Yes</span>
              <span>${chk(!siqSub)} No</span>
              <span>${chk(false)} In progress</span>
            </div>
          </td>
        </tr>
      </table>

      <div style="font-size:8.5pt;font-style:italic;margin:8px 0 10px;">
        <strong>NOTE:</strong> This form needs to be filled by the Officer in charge of the indicator at the facility.
      </div>

      <div style="font-weight:800;text-decoration:underline;margin-bottom:6px;">PERFORMANCE VERIFICATION:</div>
      <table class="pvf-tbl">
        <tr>
          <td style="width:50%;height:110px;">
            <div style="font-weight:800;margin-bottom:4px;">Person in charge of the indicator</div>
            <div style="white-space:pre-wrap;font-family:monospace;font-size:8.5pt;min-height:62px;">${esc(prepSig)}</div>
            <div style="font-size:8pt;font-style:italic;">(Name / Signature / Designation / Stamp)</div>
          </td>
          <td style="width:50%;height:110px;">
            <div style="font-weight:800;margin-bottom:4px;">Head of Unit / Department / Facility Verifier</div>
            <div style="white-space:pre-wrap;font-family:monospace;font-size:8.5pt;min-height:62px;">${esc(facSig)}</div>
            <div style="font-size:8pt;font-style:italic;">(Name / Signature / Designation / Stamp)</div>
          </td>
        </tr>
        <tr>
          <td colspan="2" style="text-align:center;height:98px;">
            <div style="font-weight:800;margin-bottom:4px;">Head of Facility / Hospital Director / State Director (JKN)</div>
            <div style="white-space:pre-wrap;font-family:monospace;font-size:8.5pt;min-height:52px;">${esc(jknSig)}</div>
            <div style="font-size:8pt;font-style:italic;">(Name / Signature / Designation / Stamp)</div>
          </td>
        </tr>
      </table>

      <hr class="pvf-dashed">
      <div style="font-weight:800;margin-bottom:4px;">FOR THE USE OF QUALITY / KPI UNIT ONLY</div>
      <div style="font-weight:800;text-decoration:underline;margin-bottom:6px;">PERFORMANCE CONFIRMATION:</div>
      <div style="margin-bottom:4px;">${chk(entry.status === "APPROVED")} The above performance data is verified by the appropriate officers.</div>
      <table class="pvf-tbl" style="margin-top:6px;">
        <tr>
          <td style="height:88px;">
            <div style="font-weight:800;margin-bottom:4px;">Person in charge (HQ / Quality Unit)</div>
            <div style="white-space:pre-wrap;font-family:monospace;font-size:8.5pt;min-height:46px;">${esc(hqSig)}</div>
            <div style="font-size:8pt;font-style:italic;">(Name / Signature / Designation / Stamp)</div>
          </td>
        </tr>
      </table>
    </div>`;

  closeModal("modal-kpi-pvf");
  printHtmlSheet(html);
}

function renderCatalogTable() {
  if (!getEl("kpi-cat-tbody")) return;
  const pTypes = [...new Set(allIndicatorsYear.map((i) => i.programType || "HPIA"))].sort();
  const discs = [...new Set(allIndicatorsYear.map((i) => i.discipline).filter(Boolean))].sort();

  const pSel = getEl("kpi-cf-prog");
  const curP = pSel.value || "ALL";
  pSel.innerHTML = `<option value="ALL">All Types</option>` + pTypes.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
  if (curP !== "ALL" && pTypes.includes(curP)) pSel.value = curP;

  const dSel = getEl("kpi-cf-disc");
  const curD = dSel.value || "ALL";
  dSel.innerHTML = `<option value="ALL">All Disciplines</option>` + discs.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join("");
  if (curD !== "ALL" && discs.includes(curD)) dSel.value = curD;

  const fP = gv("kpi-cf-prog") || "ALL";
  const fD = gv("kpi-cf-disc") || "ALL";
  const fS = gv("kpi-cf-status") || "ALL";
  const q = gv("kpi-cf-search").toLowerCase();

  const list = allIndicatorsYear.filter((i) =>
    (fP === "ALL" || (i.programType || "HPIA") === fP) &&
    (fD === "ALL" || i.discipline === fD) &&
    (fS === "ALL" || (i.status || "Active") === fS) &&
    (!q || `${i.code} ${i.title} ${i.discipline}`.toLowerCase().includes(q))
  );

  const tbody = getEl("kpi-cat-tbody");
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-state">No indicators found for ${selectedYear}. Click "+ Add Indicator" or "Seed Starter KPIs".</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map((i) => `
    <tr>
      <td class="font-mono" style="font-weight:700;color:var(--accent);">${esc(i.code)}</td>
      <td style="max-width:18rem;">
        <div style="font-weight:700;font-size:0.8rem;">${esc(i.title)}</div>
        <div class="font-mono" style="font-size:0.7rem;color:var(--muted);">Formula: ${esc(i.formula)}</div>
      </td>
      <td><span class="tag tag-accent">${esc(i.programType || "HPIA")}</span></td>
      <td>${esc(i.discipline)}</td>
      <td>
        <div>${esc(i.standard || "—")}</div>
        <div class="font-mono" style="font-size:0.7rem;color:var(--brass);">Target: ${esc(i.target)}</div>
      </td>
      <td class="font-mono" style="font-size:0.72rem;">${esc(i.perfDirection)} · [${i.xMin}..${i.xMax}]</td>
      <td><span class="tag ${(i.status || "Active") === "Active" ? "tag-emerald" : "tag-crimson"}">${esc(i.status || "Active")}</span></td>
      <td class="text-right" style="white-space:nowrap;">
        <button type="button" class="btn btn-xs" data-ki-edit="${esc(i.id)}">Edit</button>
        <button type="button" class="btn btn-danger btn-xs" data-ki-del="${esc(i.id)}">Delete</button>
      </td>
    </tr>`).join("");

  tbody.querySelectorAll("[data-ki-edit]").forEach((b) => {
    b.addEventListener("click", () => openIndicatorModal(b.dataset.kiEdit));
  });
  tbody.querySelectorAll("[data-ki-del]").forEach((b) => {
    b.addEventListener("click", async () => {
      const target = allIndicatorsYear.find((x) => x.id === b.dataset.kiDel);
      const ok = await showConfirm({
        title: "Delete Indicator?",
        message: `Permanently delete ${target?.code || b.dataset.kiDel}? (Tip: Use Smart Disable "Inactive" instead if historical entries exist.)`,
        confirmText: "Delete",
        variant: "danger"
      });
      if (!ok) return;
      await deleteKpiIndicator(b.dataset.kiDel, ctx.user);
      await loadKpiTermData();
      showToast("Indicator deleted.", "ok");
    });
  });
}

function openIndicatorModal(indId = null) {
  editingIndId = indId;
  const ind = indId ? allIndicatorsYear.find((x) => x.id === indId) : null;

  getEl("ki-progtype").innerHTML = getActiveProgramTypesList().map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
  getEl("ki-program").innerHTML = PROGRAMS.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
  getEl("ki-disc-datalist").innerHTML = getActiveDisciplinesList().map((d) => `<option value="${esc(d)}"></option>`).join("");

  getEl("ki-modal-title").textContent = ind ? `Edit Indicator — ${ind.code}` : "Add New KPI Indicator";
  setVal("ki-code", ind?.code || "");
  setVal("ki-year", ind?.year || selectedYear);
  setVal("ki-progtype", ind?.programType || "HPIA");
  setVal("ki-program", ind?.program || resolveActiveProgram());
  setVal("ki-disc", ind?.discipline || "HPIA");
  setVal("ki-std", ind?.standard || "");
  setVal("ki-title", ind?.title || "");
  setVal("ki-nlab", ind?.numLabel || "");
  setVal("ki-dlab", ind?.denLabel || "");
  setVal("ki-form", ind?.formula || "(N/D)*100");
  setVal("ki-target", ind?.target || "90");
  setVal("ki-status", ind?.status || "Active");
  setVal("ki-desc", ind?.description || "");
  setVal("ki-dir", ind?.perfDirection || "Higher");
  setVal("ki-xmin", ind?.xMin ?? 0);
  setVal("ki-xmax", ind?.xMax ?? 100);
  setVal("ki-cap", ind?.indexCap || "Yes");

  openModal("modal-kpi-indicator");
}

function openMyServicesModal() {
  const allDiscs = getActiveDisciplinesList();
  const mine = new Set(getUserDisciplines());
  getEl("kpi-svc-list").innerHTML = allDiscs.map((d) => `
    <label class="check-opt">
      <input type="checkbox" class="kpi-svc-cb" value="${esc(d)}" ${mine.has(d) ? "checked" : ""}>
      <span style="font-size:0.78rem;">${esc(d)}</span>
    </label>`).join("");
  openModal("modal-kpi-services");
}

export async function renderKpiAll() {
  if (!ctx) return;
  await loadKpiTermData();
}

export async function initKpiModule(context) {
  ctx = context;
  selectedYear = Number(recallContext("kpi_year", new Date().getFullYear())) || new Date().getFullYear();
  selectedPeriod = recallContext("kpi_period", "Yearly") || "Yearly";
  ctx.container.innerHTML = buildShellHtml();

  ctx.container.querySelectorAll("[data-kpi-tab]").forEach((btn) => {
    btn.addEventListener("click", () => setKpiSubTab(btn.dataset.kpiTab));
  });
  ctx.container.querySelectorAll("[data-kpi-close]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.kpiClose));
  });

  getEl("kpi-yr-prev").addEventListener("click", () => {
    selectedYear -= 1;
    loadKpiTermData();
  });
  getEl("kpi-yr-next").addEventListener("click", () => {
    selectedYear += 1;
    loadKpiTermData();
  });
  getEl("kpi-period-sel").addEventListener("change", (e) => {
    selectedPeriod = e.target.value;
    loadKpiTermData();
  });

  ["kpi-dash-status", "kpi-dash-disc", "kpi-dash-search"].forEach((id) => {
    getEl(id).addEventListener("input", renderDashboard);
    getEl(id).addEventListener("change", renderDashboard);
  });

  getEl("kpi-dash-chk-all").addEventListener("change", (e) => {
    document.querySelectorAll("#kpi-dash-tbody .kpi-dash-chk").forEach((c) => {
      c.checked = e.target.checked;
      if (e.target.checked) selectedDashIds.add(c.value);
      else selectedDashIds.delete(c.value);
    });
    updateDashBatchBar();
  });
  getEl("kpi-dash-batch-clear").addEventListener("click", () => {
    selectedDashIds.clear();
    getEl("kpi-dash-chk-all").checked = false;
    document.querySelectorAll("#kpi-dash-tbody .kpi-dash-chk").forEach((c) => { c.checked = false; });
    updateDashBatchBar();
  });
  getEl("kpi-dash-batch-verify").addEventListener("click", async () => {
    const ids = Array.from(selectedDashIds);
    if (!ids.length) return;
    const ok = await showConfirm({
      title: "Batch Verify KPI Entries?",
      message: `Verify ${ids.length} selected pending KPI entry(s)?`,
      confirmText: `Verify ${ids.length}`,
      variant: "ok"
    });
    if (!ok) return;
    const res = await batchAdvanceKpiEntries(ids, "APPROVE", "Batch Dashboard Verification", ctx.user);
    selectedDashIds.clear();
    updateDashBatchBar();
    await loadKpiTermData();
    showToast(`Verified ${res.processed} KPI entry(s)${res.skipped ? ` (${res.skipped} skipped)` : ""}.`, "ok");
  });

  getEl("kpi-btn-my-services").addEventListener("click", openMyServicesModal);
  getEl("kpi-svc-toggle-all").addEventListener("click", () => {
    const cbs = Array.from(document.querySelectorAll("#kpi-svc-list .kpi-svc-cb"));
    const allChecked = cbs.every((c) => c.checked);
    cbs.forEach((c) => { c.checked = !allChecked; });
  });
  getEl("kpi-svc-save").addEventListener("click", async () => {
    const selected = Array.from(document.querySelectorAll("#kpi-svc-list .kpi-svc-cb:checked")).map((c) => c.value);
    if (!selected.length) return showToast("Select at least one discipline.", "warn");
    try {
      await saveUserProfile(ctx.user.uid, { disciplines: selected }, ctx.user);
      ctx.user.disciplines = selected;
      closeModal("modal-kpi-services");
      await loadKpiTermData();
      showToast(`Updated your assigned KPI disciplines (${selected.length}).`, "ok");
    } catch (err) {
      showToast(err?.message || "Failed to save disciplines.", "err");
    }
  });

  getEl("kpi-btn-dl-entry-tpl").addEventListener("click", () => {
    const map = Object.fromEntries(myEntries.map((e) => [e.indicatorId, e]));
    downloadKpiEntryTemplate(indicators, map, selectedYear, selectedPeriod);
    showToast("KPI entry template downloaded.", "ok");
  });

  getEl("kpi-entry-upload").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const map = Object.fromEntries(myEntries.map((x) => [x.indicatorId, x]));
      const parsed = await parseKpiEntryUpload(file, indicators, map);
      const valid = parsed.filter((r) => r.valid);
      if (!valid.length) {
        showToast("No valid/unlocked rows found in uploaded file.", "warn");
        return;
      }
      for (const row of valid) {
        const ind = row.indicator;
        await saveKpiEntry({
          indicatorId: ind.id,
          indicatorCode: ind.code,
          discipline: ind.discipline,
          programType: ind.programType || "HPIA",
          program: ind.program || resolveActiveProgram(),
          year: selectedYear,
          period: selectedPeriod,
          state: ctx.user.state || "",
          pkdId: ctx.user.pkdId || "",
          facilityId: ctx.user.facilityId || "",
          facilityName: ctx.user.facilityName || "",
          kpiType: getUserKpiType(),
          numerator: row.normalized.numerator,
          denominator: row.normalized.denominator,
          performance: row.normalized.performance,
          appliedTarget: row.normalized.appliedTarget,
          siqLink: row.normalized.siqLink
        }, ctx.user);
      }
      await loadKpiTermData();
      showToast(`Bulk uploaded ${valid.length} KPI entry(s) (${parsed.length - valid.length} skipped).`, "ok");
    } catch (err) {
      showToast(err?.message || "KPI bulk upload failed.", "err");
    } finally {
      e.target.value = "";
    }
  });

  getEl("kpi-btn-export-dash").addEventListener("click", () => {
    const indMap = Object.fromEntries(allIndicatorsYear.map((i) => [i.id, i]));
    exportKpiEntriesWorkbook(myEntries, indMap, `${ctx.user.facilityName || "Facility"}_${selectedYear}`);
    showToast("Facility KPI workbook exported.", "ok");
  });

  ["km-num", "km-den", "km-split-target"].forEach((id) => {
    getEl(id).addEventListener("input", recalcEntryModal);
    getEl(id).addEventListener("change", recalcEntryModal);
  });
  getEl("km-btn-save-draft").addEventListener("click", () => persistModalEntry(true));
  getEl("form-kpi-entry").addEventListener("submit", (e) => {
    e.preventDefault();
    persistModalEntry(false);
  });
  getEl("km-btn-save-siq").addEventListener("click", async () => {
    if (!activeModalEntry) return;
    try {
      await saveKpiSiqLink(activeModalEntry.id, gv("km-siq-url"), ctx.user);
      await loadKpiTermData();
      showToast("SIQ evidence link saved independently.", "ok");
    } catch (err) {
      showToast(err?.message || "Failed to save SIQ link.", "err");
    }
  });
  getEl("km-btn-lock-siq").addEventListener("click", async () => {
    if (!activeModalEntry) return;
    const ok = await showConfirm({
      title: "Permanently Lock SIQ Link?",
      message: "Once locked, this SIQ link can never be edited again. Proceed only if finalized.",
      confirmText: "Lock Permanently",
      variant: "danger"
    });
    if (!ok) return;
    try {
      await lockKpiSiqLink(activeModalEntry.id, ctx.user);
      closeModal("modal-kpi-entry");
      await loadKpiTermData();
      showToast("SIQ link permanently locked.", "ok");
    } catch (err) {
      showToast(err?.message || "Failed to lock SIQ link.", "err");
    }
  });

  ["kpi-rc-prog", "kpi-rc-disc", "kpi-rc-state", "kpi-rc-type", "kpi-rc-excl-sat"].forEach((id) => {
    getEl(id).addEventListener("change", renderReportCardView);
  });
  getEl("kpi-rc-print").addEventListener("click", printReportCard);

  getEl("pvf-btn-print").addEventListener("click", generateAndPrintPvf);

  if (getEl("kpi-ver-tbody")) {
    ["kpi-vf-state", "kpi-vf-type", "kpi-vf-fac", "kpi-vf-status", "kpi-vf-disc", "kpi-vf-search"].forEach((id) => {
      getEl(id).addEventListener("input", renderVerifierView);
      getEl(id).addEventListener("change", renderVerifierView);
    });
    getEl("kpi-btn-tracking-matrix").addEventListener("click", openTrackingMatrixModal);
    getEl("kpi-btn-export-ver").addEventListener("click", () => {
      const indMap = Object.fromEntries(allIndicatorsYear.map((i) => [i.id, i]));
      exportKpiEntriesWorkbook(allScopedEntries, indMap, `Verifier_${selectedYear}_${selectedPeriod}`);
      showToast("Verifier KPI workbook exported.", "ok");
    });

    getEl("kpi-ver-chk-all").addEventListener("change", (e) => {
      document.querySelectorAll("#kpi-ver-tbody .kpi-ver-chk").forEach((c) => {
        c.checked = e.target.checked;
        if (e.target.checked) selectedVerIds.add(c.value);
        else selectedVerIds.delete(c.value);
      });
      updateVerBatchBar();
    });
    getEl("kpi-ver-batch-clear").addEventListener("click", () => {
      selectedVerIds.clear();
      getEl("kpi-ver-chk-all").checked = false;
      document.querySelectorAll("#kpi-ver-tbody .kpi-ver-chk").forEach((c) => { c.checked = false; });
      updateVerBatchBar();
    });
    getEl("kpi-ver-batch-approve").addEventListener("click", async () => {
      const ids = Array.from(selectedVerIds);
      if (!ids.length) return;
      const ok = await showConfirm({
        title: "Batch Approve / Verify KPI Entries?",
        message: `Approve ${ids.length} selected KPI entry(s)?`,
        confirmText: `Approve ${ids.length}`,
        variant: "ok"
      });
      if (!ok) return;
      const res = await batchAdvanceKpiEntries(ids, "APPROVE", "Batch KPI Verification", ctx.user);
      selectedVerIds.clear();
      updateVerBatchBar();
      await loadKpiTermData();
      showToast(`Processed ${res.processed} KPI entry(s)${res.skipped ? ` (${res.skipped} skipped)` : ""}.`, "ok");
    });
    getEl("kpi-ver-batch-reject").addEventListener("click", async () => {
      const ids = Array.from(selectedVerIds);
      if (!ids.length) return;
      const ok = await showConfirm({
        title: "Batch Reject KPI Entries?",
        message: `Return ${ids.length} selected KPI entry(s) to facilities for revision?`,
        confirmText: `Reject ${ids.length}`,
        variant: "danger"
      });
      if (!ok) return;
      const res = await batchAdvanceKpiEntries(ids, "REJECT", "Returned in batch review for correction", ctx.user);
      selectedVerIds.clear();
      updateVerBatchBar();
      await loadKpiTermData();
      showToast(`Rejected ${res.processed} KPI entry(s).`, "warn");
    });
  }

  getEl("kr-btn-approve").addEventListener("click", async () => {
    if (!activeReviewEntry) return;
    try {
      await advanceKpiEntry(activeReviewEntry.id, "APPROVE", gv("kr-remarks"), ctx.user);
      closeModal("modal-kpi-review");
      await loadKpiTermData();
      showToast("KPI entry approved.", "ok");
    } catch (err) {
      showToast(err?.message || "Approval failed.", "err");
    }
  });
  getEl("kr-btn-reject").addEventListener("click", async () => {
    if (!activeReviewEntry) return;
    const rem = gv("kr-remarks").trim();
    if (!rem) return showToast("Enter rejection remarks so the facility knows what to fix.", "warn");
    try {
      await advanceKpiEntry(activeReviewEntry.id, "REJECT", rem, ctx.user);
      closeModal("modal-kpi-review");
      await loadKpiTermData();
      showToast("KPI entry rejected and returned to facility.", "warn");
    } catch (err) {
      showToast(err?.message || "Rejection failed.", "err");
    }
  });
  getEl("kr-btn-unlock").addEventListener("click", async () => {
    if (!activeReviewEntry) return;
    const ok = await showConfirm({
      title: "Unlock Approved KPI?",
      message: "Revert this Approved KPI back to Verified status for review?",
      confirmText: "Unlock Entry",
      variant: "brass"
    });
    if (!ok) return;
    try {
      await unlockKpiEntry(activeReviewEntry.id, "HQ unlocked KPI entry", ctx.user);
      closeModal("modal-kpi-review");
      await loadKpiTermData();
      showToast("KPI entry unlocked back to Verified.", "ok");
    } catch (err) {
      showToast(err?.message || "Unlock failed.", "err");
    }
  });

  if (getEl("kpi-cat-tbody")) {
    ["kpi-cf-prog", "kpi-cf-disc", "kpi-cf-status", "kpi-cf-search"].forEach((id) => {
      getEl(id).addEventListener("input", renderCatalogTable);
      getEl(id).addEventListener("change", renderCatalogTable);
    });
    getEl("kpi-cat-add").addEventListener("click", () => openIndicatorModal(null));
    getEl("kpi-cat-seed").addEventListener("click", async () => {
      const ok = await showConfirm({
        title: `Seed Starter KPIs for ${selectedYear}?`,
        message: "Populate sample HPIA & CliSQi indicators (including a split-target example) for this year?",
        confirmText: "Seed Indicators",
        variant: "primary"
      });
      if (!ok) return;
      const cnt = await seedSampleKpiIndicators(ctx.user, selectedYear);
      await loadKpiTermData();
      showToast(`Seeded ${cnt} starter KPI indicators for ${selectedYear}.`, "ok");
    });
    getEl("kpi-cat-dl-tpl").addEventListener("click", () => {
      downloadKpiIndicatorTemplate(allIndicatorsYear, selectedYear);
      showToast("2-sheet KPI indicator template downloaded.", "ok");
    });
    getEl("kpi-cat-upload").addEventListener("change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const parsed = await parseAndValidateKpiIndicatorExcel(file, resolveActiveProgram());
        const valid = parsed.filter((r) => r.valid).map((r) => r.normalized);
        const invalid = parsed.filter((r) => !r.valid);
        if (invalid.length) {
          showToast(`Found ${invalid.length} invalid row(s), e.g. Row ${invalid[0].rowNum}: ${invalid[0].errors.join(", ")}`, "warn", 6000);
        }
        if (valid.length) {
          const cnt = await bulkSaveKpiIndicators(valid, ctx.user);
          await loadKpiTermData();
          showToast(`Imported ${cnt} KPI indicator(s) successfully.`, "ok");
        }
      } catch (err) {
        showToast(err?.message || "Indicator upload failed.", "err");
      } finally {
        e.target.value = "";
      }
    });
    getEl("form-kpi-ind").addEventListener("submit", async (e) => {
      e.preventDefault();
      const formula = gv("ki-form").trim();
      if (!/^[\d\s\+\-\*\/\(\)\.NnDdTt]+$/.test(formula)) {
        return showToast("Invalid formula: only N, D, T, numbers, and + - * / ( ) are allowed.", "err");
      }
      try {
        await saveKpiIndicator({
          id: editingIndId || undefined,
          code: gv("ki-code").trim().toUpperCase(),
          year: parseInt(gv("ki-year"), 10) || selectedYear,
          programType: gv("ki-progtype"),
          program: gv("ki-program"),
          discipline: gv("ki-disc").trim(),
          title: gv("ki-title").trim(),
          standard: gv("ki-std").trim(),
          numLabel: gv("ki-nlab").trim(),
          denLabel: gv("ki-dlab").trim(),
          formula,
          target: gv("ki-target").trim(),
          status: gv("ki-status"),
          description: gv("ki-desc").trim(),
          perfDirection: gv("ki-dir"),
          xMin: parseFloat(gv("ki-xmin")) || 0,
          xMax: parseFloat(gv("ki-xmax")) || 100,
          indexCap: gv("ki-cap")
        }, ctx.user);
        closeModal("modal-kpi-indicator");
        await loadKpiTermData();
        showToast("KPI indicator saved.", "ok");
      } catch (err) {
        showToast(err?.message || "Failed to save indicator.", "err");
      }
    });
  }

  await loadKpiTermData();
}
