import {
  createRecord,
  updateRecord,
  deleteRecord,
  batchSubmitDrafts,
  advanceWorkflow,
  unlockRecord,
  resolveStagesForFacility,
  logPiiReveal,
  listWorkflows,
  listMdroDenominators,
  saveMdroDenominator,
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
  canActOnRecord,
  canEditRecord,
  canDeleteRecord,
  getCurrentStage,
  parseMyKad,
  TIER_LABEL,
  LIFECYCLE_LABEL
} from "../api/security.js";
import {
  downloadMdroExcelTemplate,
  parseAndValidateMdroExcel,
  exportMdroWorkbook
} from "../api/integrations.js";
import {
  STATES,
  MDRO_DATA
} from "./master-data.js";
import {
  showToast,
  showConfirm,
  openDrawer,
  closeDrawer,
  printHtmlSheet,
  buildOfficialPrintHeader,
  formatDateTime,
  getActiveProgramFilter,
  refreshOfflineBar
} from "./auth-guard.js";

const MDRO_PII_DEFS = [
  { key: "patientName", kind: "name" },
  { key: "mrn", kind: "id" },
  { key: "icPassport", kind: "id" }
];

let ctx = null;
let denominators = [];
let activeTaxonomy = null;
let bulkValidatedRows = [];
let editingRecord = null;
let editingPiiRevealed = false;
let activeDeviceDraftId = null;
let activeDrawerId = null;
let drawerPiiRevealed = false;
let drawerUnmasked = { patientName: "", mrn: "", icPassport: "" };
let clusterDeptFilter = "";
let quickStatusFilter = "ALL";
let selectedYear = new Date().getFullYear();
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

function getMdroRecords() {
  return (ctx?.getRecords() || []).filter((r) => r.module === "MDRO");
}

function getRecordYear(r) {
  const dt = r.data?.specDate || r.date || "";
  const yr = parseInt(dt.slice(0, 4), 10);
  return Number.isFinite(yr) ? yr : selectedYear;
}

function getRecordMonthIdx(r) {
  const dt = r.data?.specDate || r.date || "";
  if (/^\d{4}-\d{2}-\d{2}/.test(dt)) {
    const m = parseInt(dt.slice(5, 7), 10) - 1;
    if (m >= 0 && m <= 11) return m;
  }
  const idx = MDRO_DATA.MONTHS.indexOf(r.data?.month || "");
  return idx >= 0 ? idx : 0;
}

function computeDiffDays(doa, specDate) {
  if (!doa || !specDate) return 0;
  const diff = Math.round((new Date(specDate) - new Date(doa)) / 86400000);
  return Number.isFinite(diff) ? Math.max(0, diff) : 0;
}

function isHaRecord(r) {
  const hcai = r.data?.hcai || "";
  return hcai.startsWith("HA") && r.data?.isolateStatus !== "Contaminant";
}

function isHaBsiRecord(r) {
  return isHaRecord(r) && r.data?.isolateStatus === "Infection" && r.data?.infectionType === "BSI";
}

function getAggregatedDenominators(year = selectedYear, monthFilter = 0) {
  let rows = denominators.filter((d) => Number(d.year) === Number(year));
  if (monthFilter > 0) rows = rows.filter((d) => Number(d.month) === Number(monthFilter));
  const admissions = rows.reduce((sum, d) => sum + (Number(d.admissions) || 0), 0);
  const patientDays = rows.reduce((sum, d) => sum + (Number(d.patientDays) || 0), 0);
  const beds = rows.length ? Math.round(rows.reduce((sum, d) => sum + (Number(d.beds) || 0), 0) / rows.length) : 0;
  return { admissions, patientDays, beds, rowCount: rows.length };
}

function safeRate(num, denom, multiplier) {
  if (!denom || denom <= 0) return "0.000";
  return ((num / denom) * multiplier).toFixed(3);
}

function computeClusterSpikes(yearRecs) {
  const isFacilityScope = ctx.user.role === "FACILITY_PIC" || ctx.user.role === "FACILITY_APPROVER";
  const seriesMap = {};
  const flagMap = {};
  let maxMonth = 0;

  yearRecs.forEach((r) => {
    const mIdx = getRecordMonthIdx(r);
    if (mIdx > maxMonth) maxMonth = mIdx;
    const loc = isFacilityScope ? (r.data?.department || "Unspecified Dept") : (r.facilityName || "Unknown Facility");
    const org = r.data?.organism || "MDRO";
    const key = `${loc}||${org}`;
    if (!seriesMap[key]) {
      seriesMap[key] = Array(12).fill(0);
      flagMap[key] = Array(12).fill(0);
    }
    seriesMap[key][mIdx]++;
    if (r.isFlagged || r.data?.outbreakFlag) flagMap[key][mIdx]++;
  });

  const evalMonths = Math.max(6, maxMonth + 1);
  const signals = [];

  Object.entries(seriesMap).forEach(([key, counts]) => {
    const [location, organism] = key.split("||");
    let peakMonth = 0;
    let obs = 0;
    counts.forEach((c, idx) => {
      if (c > obs || (c === obs && idx > peakMonth)) {
        obs = c;
        peakMonth = idx;
      }
    });
    if (obs < 2) return;

    const baseVals = [];
    for (let i = 0; i < evalMonths; i++) {
      if (i !== peakMonth) baseVals.push(counts[i]);
    }
    const nBase = baseVals.length || 1;
    const mean = baseVals.reduce((a, b) => a + b, 0) / nBase;
    const variance = baseVals.reduce((acc, v) => acc + (v - mean) ** 2, 0) / nBase;
    const sd = Math.sqrt(variance);
    const ratio = mean > 0.01 ? Number((obs / mean).toFixed(1)) : obs;
    const zScore = sd > 0.01 ? Number(((obs - mean) / sd).toFixed(1)) : (obs >= 3 ? 3.0 : 1.8);

    let severity = null;
    if (obs >= 3 && (obs > mean + 2 * sd || ratio >= 2.0)) severity = "HIGH";
    else if (obs >= 2 && (obs > mean + sd || ratio >= 1.5)) severity = "WATCH";

    if (severity) {
      signals.push({
        location,
        organism,
        monthLabel: `${MDRO_DATA.MONTHS[peakMonth]} ${selectedYear}`,
        observed: obs,
        flagged: flagMap[key][peakMonth] || 0,
        baselineAvg: mean.toFixed(2),
        ratio,
        zScore,
        severity
      });
    }
  });

  signals.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "HIGH" ? -1 : 1;
    if (b.observed !== a.observed) return b.observed - a.observed;
    return b.zScore - a.zScore;
  });

  return { scopeLabel: isFacilityScope ? "Department / Unit" : "Healthcare Facility", signals: signals.slice(0, 10) };
}

function buildShellHtml() {
  const curYr = new Date().getFullYear();
  const yrOpts = [curYr + 1, curYr, curYr - 1, curYr - 2]
    .map((y) => `<option value="${y}" ${y === curYr ? "selected" : ""}>${y}</option>`)
    .join("");
  const curMo = new Date().getMonth() + 1;

  return `
    <div class="page-head">
      <div>
        <div class="page-eyebrow">Infection Prevention &amp; Control (IPC)</div>
        <h1 class="page-title">MDRO 2.0 Active Surveillance</h1>
        <p class="page-desc">Laboratory-based inpatient surveillance (MDRO/MOH/2022/1–6) with CMS editable dictionaries, MyKad auto-fill, Rapid Grid editor, progressive drafts, cluster spike detection, and HA-Bacteraemia tracking.</p>
      </div>
      <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
        <select id="mdro-year-filter" class="inp font-mono" style="width:auto;padding:0.36rem 0.65rem;font-size:0.8rem;font-weight:700;">
          ${yrOpts}
        </select>
        <div class="seg-tabs">
          <button type="button" class="seg-tab active" data-mdro-tab="visual">Surveillance &amp; Clusters</button>
          <button type="button" class="seg-tab" data-mdro-tab="rapid">Rapid Grid</button>
          <button type="button" class="seg-tab" data-mdro-tab="rates">Rates &amp; Line-Listing</button>
          <button type="button" class="seg-tab" data-mdro-tab="bac">HA-Bacteraemia</button>
          <button type="button" class="seg-tab" data-mdro-tab="form">+ New Case</button>
          <button type="button" class="seg-tab" data-mdro-tab="bulk">Bulk Upload .xlsx</button>
        </div>
      </div>
    </div>

    <div id="mdro-pane-visual" class="view-pane active" style="display:flex;flex-direction:column;gap:1rem;">
      <div id="mdro-status-strip" class="kpi-grid"></div>

      <div class="card">
        <div class="card-header">
          <div>
            <span class="card-title" style="color:var(--crimson);">Automated Cluster &amp; Outbreak Spike Watchlist</span>
            <div class="hint" style="margin:0.15rem 0 0;">Statistical scan flagging monthly spikes exceeding baseline (&gt; μ + 2σ or ≥ 2× monthly average).</div>
          </div>
          <span id="mdro-spike-badge" class="tag tag-emerald">No Spikes</span>
        </div>
        <div class="tbl-wrap">
          <table class="tbl">
            <thead>
              <tr>
                <th>Alert Level</th>
                <th id="mdro-spike-loc-th">Location</th>
                <th>Organism</th>
                <th>Peak Month</th>
                <th class="text-center">Observed</th>
                <th class="text-center">Baseline / Mo</th>
                <th class="text-center">Surge Ratio</th>
              </tr>
            </thead>
            <tbody id="mdro-spike-tbody"></tbody>
          </table>
        </div>
      </div>

      <div class="form-grid cols-2">
        <div class="card card-pad">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;margin-bottom:0.65rem;flex-wrap:wrap;">
            <div>
              <div class="card-title" style="color:var(--accent);">Ward / Department × Organism Cluster Heatmap</div>
              <div class="hint">Click any populated cell to filter cases within that cluster. Highlighted red cells indicate ≥ 2 cases.</div>
            </div>
            <button type="button" id="mdro-btn-clear-cluster" class="btn btn-xs">Show All</button>
          </div>
          <div id="mdro-heatmap" class="tbl-wrap"></div>
        </div>

        <div class="card card-pad">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;margin-bottom:0.65rem;flex-wrap:wrap;">
            <div class="card-title" style="color:var(--brass);">Monthly Denominator &amp; Epidemiology</div>
            <span id="mdro-denom-summary-tag" class="tag tag-brass">0 Admissions</span>
          </div>
          <div class="form-grid cols-4" style="gap:0.55rem;align-items:end;">
            <div>
              <label class="lbl" for="mdro-dn-month">Month</label>
              <select id="mdro-dn-month" class="inp" style="padding:0.38rem 0.5rem;font-size:0.78rem;">
                ${MDRO_DATA.MONTHS.map((m, i) => `<option value="${i + 1}" ${i + 1 === curMo ? "selected" : ""}>${m}</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="lbl" for="mdro-dn-adm">Admissions</label>
              <input type="number" id="mdro-dn-adm" class="inp font-mono" min="0" placeholder="e.g. 4250" style="padding:0.38rem 0.5rem;font-size:0.8rem;">
            </div>
            <div>
              <label class="lbl" for="mdro-dn-days">Patient-Days</label>
              <input type="number" id="mdro-dn-days" class="inp font-mono" min="0" placeholder="e.g. 18600" style="padding:0.38rem 0.5rem;font-size:0.8rem;">
            </div>
            <div>
              <button type="button" id="mdro-btn-save-denom" class="btn btn-brass btn-sm btn-block">Save Month</button>
            </div>
          </div>
          <div class="form-grid cols-3" style="margin-top:0.8rem;gap:0.55rem;">
            <div class="card-sub" style="padding:0.65rem;text-align:center;">
              <div class="lbl" style="margin:0;">HA-MDRO Cases</div>
              <div id="mdro-kpi-ha" class="font-display" style="font-size:1.45rem;font-weight:800;color:var(--accent);margin-top:0.15rem;">0</div>
            </div>
            <div class="card-sub" style="padding:0.65rem;text-align:center;">
              <div class="lbl" style="margin:0;">Rate / 100 Adm</div>
              <div id="mdro-kpi-r100" class="font-display" style="font-size:1.45rem;font-weight:800;color:var(--emerald);margin-top:0.15rem;">0.000</div>
            </div>
            <div class="card-sub" style="padding:0.65rem;text-align:center;">
              <div class="lbl" style="margin:0;">Rate / 1,000 Pt-D</div>
              <div id="mdro-kpi-r1000" class="font-display" style="font-size:1.45rem;font-weight:800;color:var(--brass);margin-top:0.15rem;">0.000</div>
            </div>
          </div>
          <div class="form-grid cols-2" style="margin-top:0.55rem;gap:0.55rem;font-size:0.78rem;">
            <div class="card-sub" style="padding:0.55rem 0.75rem;display:flex;justify-content:space-between;align-items:center;">
              <span style="color:var(--muted);">HA-BSI Bacteraemia</span>
              <strong id="mdro-kpi-bsi" style="color:var(--crimson);font-size:0.95rem;">0</strong>
            </div>
            <div class="card-sub" style="padding:0.55rem 0.75rem;display:flex;justify-content:space-between;align-items:center;">
              <span style="color:var(--muted);">Flagged / Outbreak</span>
              <strong id="mdro-kpi-outbreak" style="color:var(--brass);font-size:0.95rem;">0</strong>
            </div>
          </div>
        </div>
      </div>

      <div class="card card-pad">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;margin-bottom:0.85rem;">
          <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
            <span class="card-title">MDRO Case Visual Cards</span>
            <span id="mdro-cluster-pill" class="tag tag-accent hidden"></span>
          </div>
          <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
            <select id="mdro-filter-org" class="inp" style="width:auto;padding:0.32rem 0.6rem;font-size:0.78rem;"></select>
            <select id="mdro-filter-hcai" class="inp" style="width:auto;padding:0.32rem 0.6rem;font-size:0.78rem;"></select>
            <input type="text" id="mdro-search" class="inp" placeholder="Search ref, facility, ward..." style="width:12.5rem;padding:0.32rem 0.6rem;font-size:0.78rem;">
          </div>
        </div>
        <div id="mdro-cards-grid" class="mdro-cards-grid"></div>
      </div>

      <div id="mdro-batch-bar" class="batch-bar hidden">
        <div style="font-size:0.82rem;font-weight:700;"><span id="mdro-batch-count">0</span> editable MDRO draft(s) selected</div>
        <div style="display:flex;gap:0.45rem;">
          <button type="button" id="mdro-btn-batch-clear" class="btn btn-sm">Clear</button>
          <button type="button" id="mdro-btn-batch-submit" class="btn btn-ok btn-sm">Submit Selected to Approval Queue</button>
        </div>
      </div>
    </div>

    <div id="mdro-pane-rapid" class="view-pane">
      <div class="card card-pad" style="display:flex;flex-direction:column;gap:0.8rem;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;">
          <div>
            <div class="card-title" style="color:var(--emerald);">Rapid Grid Spreadsheet Editor (Zero-Wipe Safe)</div>
            <div class="hint">Edit Draft, Returned, or Unlocked MDRO cases side-by-side or add rows rapidly. Preserves existing diagnoses and antibiotic exposure logs. Press Enter to jump down.</div>
          </div>
          <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
            <span id="mdro-rapid-dirty-badge" class="tag tag-brass hidden">0 unsaved</span>
            <button type="button" id="mdro-rapid-add" class="btn btn-sm">+ Add Row</button>
            <button type="button" id="mdro-rapid-save-draft" class="btn btn-ok btn-sm">Save Draft Changes</button>
            <button type="button" id="mdro-rapid-save-submit" class="btn btn-primary btn-sm">Save &amp; Submit Edited</button>
          </div>
        </div>
        <div class="rapid-grid-wrap">
          <table class="rapid-grid-tbl" id="mdro-rapid-tbl">
            <thead>
              <tr>
                <th class="rapid-sticky">Ref ID</th>
                <th>Patient Name *</th>
                <th>MRN / RN</th>
                <th>MyKad / IC</th>
                <th>Age</th>
                <th>Gender</th>
                <th>DOA *</th>
                <th>Specimen Date *</th>
                <th>Department</th>
                <th>Specimen</th>
                <th>Organism *</th>
                <th>Isolate Status</th>
                <th>Infection Type</th>
                <th>HCAI Status</th>
                <th>1-Mo Outcome</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody id="mdro-rapid-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>

    <div id="mdro-pane-rates" class="view-pane">
      <div style="display:flex;flex-direction:column;gap:1rem;">
        <div class="card">
          <div class="card-header">
            <span class="card-title" style="color:var(--accent);">Incidence Rate Summary by Organism (MDRO/MOH/2022/4)</span>
            <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;">
              <select id="mdro-export-mode" class="inp" style="width:auto;padding:0.3rem 0.55rem;font-size:0.76rem;">
                <option value="full">Full Clinical Workbook</option>
                <option value="core">Core Summary Only</option>
              </select>
              <button type="button" id="mdro-btn-export-xlsx" class="btn btn-ok btn-sm">Export Excel (.xlsx)</button>
            </div>
          </div>
          <div class="tbl-wrap">
            <table class="tbl">
              <thead>
                <tr>
                  <th>Organism</th>
                  <th class="text-center">Infections</th>
                  <th class="text-center">Colonisers</th>
                  <th class="text-center">Total Isolates</th>
                  <th class="text-center">Inf Rate / 100 Adm</th>
                  <th class="text-center">Inf Rate / 1,000 Pt-D</th>
                  <th class="text-center">Total Rate / 100 Adm</th>
                  <th class="text-center">Total Rate / 1,000 Pt-D</th>
                  <th class="text-center">HA-BSI</th>
                </tr>
              </thead>
              <tbody id="mdro-rate-tbody"></tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <span class="card-title" style="color:var(--brass);">Annual Jan–Dec Monthly Trend Matrix (MDRO/MOH/2022/5)</span>
            <span class="hint" style="margin:0;">Auto-compiled from monthly HA-MDRO cases and saved monthly admissions</span>
          </div>
          <div class="tbl-wrap">
            <table class="tbl">
              <thead>
                <tr>
                  <th>Month</th>
                  <th class="text-center">Admissions</th>
                  <th class="text-center">Pt-Days</th>
                  ${MDRO_DATA.CORE_ORGANISMS.map((o) => `<th class="text-center">${esc(o.replace("ESBL : ", "ESBL "))}</th>`).join("")}
                  <th class="text-center">Total HA</th>
                </tr>
              </thead>
              <tbody id="mdro-annual-tbody"></tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <span class="card-title">MDRO Surveillance Line-Listing (MDRO/MOH/2022/2)</span>
          </div>
          <div class="tbl-wrap">
            <table class="tbl">
              <thead>
                <tr>
                  <th>Ref No.</th>
                  <th>Facility &amp; State</th>
                  <th>MRN (PII)</th>
                  <th>DOA → Spec</th>
                  <th>Dept</th>
                  <th>Organism</th>
                  <th>Status &amp; Site</th>
                  <th>HCAI Classification</th>
                  <th>Stage</th>
                  <th class="text-right">Action</th>
                </tr>
              </thead>
              <tbody id="mdro-ll-tbody"></tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <div id="mdro-pane-bac" class="view-pane">
      <div style="display:flex;flex-direction:column;gap:1rem;">
        <div class="card">
          <div class="card-header">
            <div>
              <div class="card-title" style="color:var(--crimson);">HA-MDRO Bacteraemia Mortality &amp; Incidence Summary (MDRO BACTERAEMIA/MOH/2022/6)</div>
              <div class="hint">Automatically populated from HA-MDRO Infection + BSI cases (zero manual transcription).</div>
            </div>
            <span id="mdro-bac-pill" class="tag tag-crimson">0 HA-BSI Cases</span>
          </div>
          <div class="tbl-wrap">
            <table class="tbl">
              <thead>
                <tr>
                  <th>MDRO Bacteraemia Type</th>
                  <th class="text-center">BSI Cases</th>
                  <th class="text-center">Rate / 100 Adm</th>
                  <th class="text-center">Rate / 1,000 Pt-D</th>
                  <th class="text-center">Alive (1 Mo)</th>
                  <th class="text-center">Died (1 Mo)</th>
                  <th class="text-center">Attributable Deaths</th>
                  <th class="text-center">All-Cause Mortality %</th>
                </tr>
              </thead>
              <tbody id="mdro-bac-summary-tbody"></tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <span class="card-title">HA-MDRO Bacteraemia Line-Listing (MDRO BACTERAEMIA/MOH/2022/3)</span>
          </div>
          <div class="tbl-wrap">
            <table class="tbl">
              <thead>
                <tr>
                  <th>Ref No.</th>
                  <th>Facility</th>
                  <th>Specimen Date</th>
                  <th>Organism</th>
                  <th>BSI Source</th>
                  <th>HCAI Status</th>
                  <th>1-Month Outcome</th>
                  <th>Attributable</th>
                  <th class="text-right">Action</th>
                </tr>
              </thead>
              <tbody id="mdro-bac-ll-tbody"></tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <div id="mdro-pane-form" class="view-pane">
      <form id="mdro-case-form" class="card card-pad" style="display:flex;flex-direction:column;gap:0.9rem;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;border-bottom:1px solid var(--border);padding-bottom:0.75rem;">
          <div>
            <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
              <span class="card-title" style="color:var(--accent);">MDRO Surveillance Form (MDRO/MOH/2022/1)</span>
              <span id="mf-mode-tag" class="tag tag-accent">New Case</span>
            </div>
            <div class="hint">Guided by MDRO Manual 3rd Ed. 2022 with CMS editable dictionaries, MyKad auto-fill, progressive drafts, and offline sync.</div>
          </div>
          <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;">
            <button type="button" id="mf-btn-save-device" class="btn btn-sm">Save on Device</button>
            <button type="button" id="mf-btn-save-draft" class="btn btn-ok btn-sm">Save Cloud Draft</button>
            <button type="button" id="mf-btn-dup" class="btn btn-sm hidden">Duplicate as Draft</button>
            <button type="button" id="mf-btn-delete" class="btn btn-danger btn-sm hidden">Delete</button>
            <button type="button" id="mf-btn-reset" class="btn btn-sm">New / Reset</button>
          </div>
        </div>

        <div id="mf-rejection-banner" class="alert danger hidden"></div>
        <div id="mf-flag-banner" class="alert warn hidden"></div>
        <div id="mdro-exclusion-banner" class="alert danger hidden"></div>
        <div id="mdro-classifier-banner" class="alert">
          Enter Admission Date (DOA), Specimen Date, and Prior Healthcare / Surgical History for automatic Appendix 2 HCAI classification.
        </div>

        <div class="section-band" style="margin:0.25rem 0;">
          <h3>Section A — Patient &amp; Admission Demographics</h3>
          <span class="tag tag-accent">INPATIENTS ONLY</span>
        </div>

        <div class="form-grid cols-3">
          <div><label class="lbl req" for="mf-state">State</label><select id="mf-state" class="inp" required></select></div>
          <div><label class="lbl req" for="mf-facility">Hospital / Facility</label><select id="mf-facility" class="inp" required></select></div>
          <div>
            <label class="lbl req" for="mf-setting">Patient Care Setting</label>
            <select id="mf-setting" class="inp">
              <option value="Inpatient">Inpatient (Eligible)</option>
              <option value="Outpatient">Emergency Dept / Outpatient Clinic (Excluded)</option>
            </select>
          </div>
        </div>

        <div class="form-grid cols-4">
          <div><label class="lbl req" for="mf-name">Patient Name (Encrypted PII)</label><input type="text" id="mf-name" class="inp" placeholder="Full name" required></div>
          <div><label class="lbl req" for="mf-mrn">RN / MRN (Encrypted PII)</label><input type="text" id="mf-mrn" class="inp font-mono" placeholder="e.g. MRN-771209" required></div>
          <div>
            <label class="lbl" for="mf-ic">IC / MyKad (Encrypted PII) <span id="mf-mykad-badge" class="tag tag-emerald hidden">Auto-Filled</span></label>
            <input type="text" id="mf-ic" class="inp font-mono" placeholder="YYMMDD-PB-NNNN">
          </div>
          <div class="form-grid cols-2" style="gap:0.45rem;">
            <div><label class="lbl" for="mf-age">Age (Yrs)</label><input type="text" id="mf-age" class="inp" placeholder="e.g. 64"></div>
            <div>
              <label class="lbl" for="mf-gender">Gender</label>
              <select id="mf-gender" class="inp"><option>Male</option><option>Female</option></select>
            </div>
          </div>
        </div>

        <div class="form-grid cols-4">
          <div><label class="lbl req" for="mf-doa">Date of Admission (DOA)</label><input type="date" id="mf-doa" class="inp" required></div>
          <div><label class="lbl req" for="mf-ward-adm">Ward on Admission</label><input type="text" id="mf-ward-adm" class="inp" placeholder="e.g. ICU 1 / Ward 5A" required></div>
          <div>
            <label class="lbl req" for="mf-dept">Department (Origin of MDRO)</label>
            <select id="mf-dept" class="inp"></select>
          </div>
          <div><label class="lbl" for="mf-diag-adm">Diagnosis on Admission</label><input type="text" id="mf-diag-adm" class="inp" placeholder="Admission diagnosis"></div>
        </div>

        <div class="form-grid cols-4">
          <div>
            <label class="lbl" for="mf-prev">Previous Healthcare Encounter (&lt;12 Mo)</label>
            <select id="mf-prev" class="inp">
              <option value="NO">No Prior Healthcare Exposure</option>
              <option value="OWN">Yes — Own Hospital (&lt;48h discharge / procedure)</option>
              <option value="MOH">Yes — Other MOH Facility</option>
              <option value="NON_MOH">Yes — Non-MOH / LTCF / Dialysis</option>
            </select>
          </div>
          <div>
            <label class="lbl" for="mf-surg">Surgical Intervention History</label>
            <select id="mf-surg" class="inp">
              <option value="None">None</option>
              <option value="NoImplant30">Surgery without implant (≤ 30 days)</option>
              <option value="WithImplant90">Surgery with implant (≤ 90 days)</option>
            </select>
          </div>
          <div><label class="lbl" for="mf-prev-fac">Previous Facility Name (if Yes)</label><input type="text" id="mf-prev-fac" class="inp" placeholder="Hospital / Nursing Home / Dialysis"></div>
          <div><label class="lbl" for="mf-prev-dod">Date of Previous Discharge / Visit</label><input type="date" id="mf-prev-dod" class="inp"></div>
        </div>

        <div class="form-grid cols-2">
          <label class="check-opt card-sub" style="padding:0.55rem 0.75rem;">
            <input type="checkbox" id="mf-noncontact-screen">
            <span>Routine non-contact screening swab (e.g. pre-ICU / pre-transfer swab — NOT contact of index case)</span>
          </label>
          <label class="check-opt card-sub" style="padding:0.55rem 0.75rem;">
            <input type="checkbox" id="mf-indwelling">
            <span>Indwelling catheter / medical device present (Foley, IV line, tracheostomy, feeding tube)</span>
          </label>
        </div>

        <div class="section-band" style="margin:0.25rem 0;">
          <h3>Sections B–F — Positive Culture, Organism &amp; HCAI Classification</h3>
          <span class="tag tag-accent">MICROBIOLOGY</span>
        </div>

        <div class="form-grid cols-4">
          <div><label class="lbl req" for="mf-spec-date">Date of Specimen Taken</label><input type="date" id="mf-spec-date" class="inp" required></div>
          <div><label class="lbl" for="mf-rep-date">Date of Positive Report</label><input type="date" id="mf-rep-date" class="inp"></div>
          <div>
            <label class="lbl req" for="mf-specimen">Specimen Type</label>
            <select id="mf-specimen" class="inp"></select>
          </div>
          <div><label class="lbl" for="mf-ward-spec">Ward (Specimen Taken)</label><input type="text" id="mf-ward-spec" class="inp" placeholder="e.g. ICU 1"></div>
        </div>

        <div class="form-grid cols-4">
          <div>
            <label class="lbl req" for="mf-org">Organism Isolated</label>
            <select id="mf-org" class="inp"></select>
          </div>
          <div id="mf-org-other-wrap" class="hidden">
            <label class="lbl" for="mf-org-other">Specify Other Organism</label>
            <input type="text" id="mf-org-other" class="inp" placeholder="Specify organism">
          </div>
          <div>
            <label class="lbl req" for="mf-iso">Isolate Status</label>
            <select id="mf-iso" class="inp">${MDRO_DATA.ISOLATE_STATUSES.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("")}</select>
          </div>
          <div id="mf-inf-wrap">
            <label class="lbl req" for="mf-inf">Type of Infection</label>
            <select id="mf-inf" class="inp"></select>
          </div>
          <div id="mf-bsi-wrap">
            <label class="lbl" for="mf-bsi-src">If BSI: Primary / Secondary</label>
            <select id="mf-bsi-src" class="inp">
              <option value="Primary">Primary BSI</option>
              <option value="Secondary">Secondary BSI (Always Reportable)</option>
            </select>
          </div>
        </div>

        <div class="form-grid cols-2">
          <div>
            <label class="lbl" for="mf-diag-spec">Diagnosis on Sample Taken</label>
            <input type="text" id="mf-diag-spec" class="inp" placeholder="Clinical diagnosis when culture collected">
          </div>
          <div>
            <label class="lbl req" for="mf-hcai">Culture Positive Status (HCAI Classification)</label>
            <select id="mf-hcai" class="inp"></select>
          </div>
        </div>

        <div id="mf-extra-fields-card" class="card-sub hidden" style="padding:0.85rem;">
          <div class="lbl" style="color:var(--violet);margin-bottom:0.55rem;">Additional CMS Surveillance Fields</div>
          <div id="mf-extra-fields-grid" class="form-grid cols-2"></div>
        </div>

        <div class="section-band brass" style="margin:0.25rem 0;">
          <h3>Sections G–I — Antibiotic Exposure &amp; 1-Month Outcome (HA-MDRO Bacteraemia)</h3>
          <span class="tag tag-brass">ANTIBIOTICS &amp; OUTCOME</span>
        </div>

        <div class="form-grid cols-4">
          <div>
            <label class="lbl" for="mf-abx1">Primary Antibiotic Group (Last 3 Mo)</label>
            <select id="mf-abx1" class="inp"></select>
          </div>
          <div>
            <label class="lbl" for="mf-abx2">Secondary Antibiotic Group (Last 3 Mo)</label>
            <select id="mf-abx2" class="inp"></select>
          </div>
          <div>
            <label class="lbl" for="mf-outcome">1-Month Outcome (HA-BSI)</label>
            <select id="mf-outcome" class="inp">${MDRO_DATA.OUTCOMES.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}</select>
          </div>
          <div>
            <label class="lbl" for="mf-death-rel">Death Related to HA-MDRO BSI?</label>
            <select id="mf-death-rel" class="inp"><option value="NO">No / NA</option><option value="YES">Yes — Attributable</option></select>
          </div>
        </div>

        <div class="card-sub" style="padding:0.75rem;">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.5rem;">
            <span class="lbl" style="margin:0;color:var(--brass);">Detailed Antibiotic Exposure History (Last 3 Months)</span>
            <button type="button" id="mf-btn-add-abx" class="btn btn-xs">+ Add Antibiotic Agent</button>
          </div>
          <div class="tbl-wrap">
            <table class="edit-tbl">
              <thead>
                <tr>
                  <th>Antibiotic Agent</th>
                  <th>Drug Group</th>
                  <th style="width:9rem;">Date Commenced</th>
                  <th style="width:6.5rem;">Duration (Days)</th>
                  <th style="width:2.2rem;"></th>
                </tr>
              </thead>
              <tbody id="mf-abx-tbody"></tbody>
            </table>
          </div>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;flex-wrap:wrap;padding-top:0.75rem;border-top:1px solid var(--border);">
          <label class="check-opt">
            <input type="checkbox" id="mf-outbreak">
            <span style="color:var(--crimson);font-weight:700;">Flag case for Cluster / Outbreak Investigation</span>
          </label>
          <div style="display:flex;gap:0.5rem;">
            <button type="button" id="mf-btn-cancel" class="btn">Cancel</button>
            <button type="submit" id="mf-btn-submit" class="btn btn-primary">Finalize &amp; Submit to Approval Queue</button>
          </div>
        </div>
      </form>
    </div>

    <div id="mdro-pane-bulk" class="view-pane">
      <div class="card card-pad" style="display:flex;flex-direction:column;gap:0.9rem;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;">
          <div>
            <div class="card-title">2-Sheet Excel Bulk Import (.xlsx / .csv) with Pre-Save Validator</div>
            <div class="hint">Supports MyKad Age/Gender auto-fill, validates organism nomenclature and Manual 2022 exclusions, and encrypts PII prior to Firestore upload.</div>
          </div>
          <button type="button" id="mdro-btn-dl-template" class="btn btn-sm">Download 2-Sheet Template (.xlsx)</button>
        </div>

        <label class="dropzone" id="mdro-bulk-dropzone" for="mdro-bulk-file">
          <input type="file" id="mdro-bulk-file" accept=".xlsx,.xls,.csv" class="hidden">
          <div style="font-weight:800;font-size:0.92rem;">Click to select or drag &amp; drop MDRO Excel (.xlsx / .csv)</div>
          <div class="hint" style="margin-top:0.3rem;">Sheet 1: MDRO_Import · Sheet 2: Valid Reference Lists</div>
        </label>

        <div id="mdro-bulk-preview" class="hidden" style="display:flex;flex-direction:column;gap:0.75rem;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;">
            <div id="mdro-bulk-summary" style="font-size:0.82rem;font-weight:700;"></div>
            <div style="display:flex;gap:0.4rem;">
              <select id="mdro-bulk-status" class="inp" style="width:auto;padding:0.3rem 0.55rem;font-size:0.76rem;">
                <option value="DRAFT">Import as Editable Drafts</option>
                <option value="ACTIVE">Import &amp; Submit to Approval Queue</option>
              </select>
              <button type="button" id="mdro-btn-commit-bulk" class="btn btn-ok btn-sm">Import Valid Rows to Cloud</button>
            </div>
          </div>
          <div class="tbl-wrap card-sub" style="max-height:18rem;">
            <table class="tbl">
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Status</th>
                  <th>Facility</th>
                  <th>Organism</th>
                  <th>Specimen Date</th>
                  <th>Validation Notes</th>
                </tr>
              </thead>
              <tbody id="mdro-bulk-tbody"></tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    <div id="drawer-mdro-dossier" class="drawer-bg">
      <div class="drawer-panel">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:0.75rem;border-bottom:1px solid var(--border);padding-bottom:0.85rem;margin-bottom:1rem;">
          <div>
            <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
              <span id="md-ref" class="font-mono" style="font-weight:800;color:var(--accent);font-size:0.88rem;"></span>
              <span id="md-stage-tag" class="tag tag-accent"></span>
              <span id="md-outbreak-tag" class="tag tag-crimson hidden">CLUSTER / OUTBREAK</span>
            </div>
            <h2 id="md-title" class="font-display" style="font-size:1.25rem;font-weight:800;margin-top:0.3rem;"></h2>
            <div id="md-sub" class="hint"></div>
          </div>
          <button type="button" id="md-btn-close" class="btn btn-sm">Close ✕</button>
        </div>

        <div id="md-flag-alert" class="alert warn hidden" style="margin-bottom:0.85rem;"></div>
        <div id="md-rej-alert" class="alert danger hidden" style="margin-bottom:0.85rem;"></div>

        <div class="card-sub" style="padding:0.9rem;margin-bottom:1rem;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;margin-bottom:0.5rem;">
            <span class="lbl" style="margin:0;color:var(--accent);">Appendix 2 — 48-Hour HCAI Timeline</span>
            <span id="md-days-badge" class="tag tag-brass"></span>
          </div>
          <div id="md-timeline-svg" class="tbl-wrap"></div>
          <div id="md-class-note" class="hint" style="margin-top:0.45rem;"></div>
        </div>

        <div id="md-clinical-grid" class="form-grid cols-3" style="gap:0.55rem;margin-bottom:1rem;"></div>
        <div id="md-abx-box" class="card-sub hidden" style="padding:0.75rem;margin-bottom:1rem;"></div>

        <div class="card card-pad" style="margin-bottom:1rem;">
          <div class="card-title" style="color:var(--brass);margin-bottom:0.65rem;">Clinical Follow-Up &amp; Case Actions</div>
          <div class="form-grid cols-3" style="gap:0.55rem;align-items:end;">
            <div>
              <label class="lbl" for="md-edit-outcome">1-Month Outcome</label>
              <select id="md-edit-outcome" class="inp">
                ${MDRO_DATA.OUTCOMES.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="lbl" for="md-edit-death-rel">MDRO Attributable Death</label>
              <select id="md-edit-death-rel" class="inp">
                <option value="NO">No / NA</option>
                <option value="YES">Yes</option>
              </select>
            </div>
            <button type="button" id="md-btn-save-outcome" class="btn btn-primary btn-sm">Update Outcome</button>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:0.45rem;margin-top:0.8rem;padding-top:0.75rem;border-top:1px solid var(--border);">
            <button type="button" id="md-btn-edit-full" class="btn btn-primary btn-sm hidden">Edit in Full Form</button>
            <button type="button" id="md-btn-unlock" class="btn btn-brass btn-sm hidden">Unlock for Amendment</button>
            <button type="button" id="md-btn-reveal-pii" class="btn btn-brass btn-sm hidden">Reveal Patient PII</button>
            <button type="button" id="md-btn-toggle-outbreak" class="btn btn-sm"></button>
            <button type="button" id="md-btn-print" class="btn btn-sm">Print MDRO/MOH/2022/1 (PDF)</button>
            <button type="button" id="md-btn-delete" class="btn btn-danger btn-sm hidden">Delete</button>
          </div>
        </div>

        <div id="md-wf-box" class="card card-pad hidden" style="border-left:4px solid var(--emerald);margin-bottom:1rem;">
          <div class="card-title" style="color:var(--emerald);margin-bottom:0.55rem;">Workflow Verification Decision</div>
          <label class="lbl" for="md-wf-remarks">Review Remarks (Mandatory if returning)</label>
          <textarea id="md-wf-remarks" class="inp" rows="2" placeholder="Enter clinical verification notes or return reason..."></textarea>
          <div style="display:flex;justify-content:flex-end;gap:0.45rem;margin-top:0.65rem;">
            <button type="button" id="md-btn-wf-reject" class="btn btn-danger btn-sm">Return for Revision</button>
            <button type="button" id="md-btn-wf-approve" class="btn btn-ok btn-sm">Approve &amp; Advance</button>
          </div>
        </div>

        <div class="card-sub" style="padding:0.85rem;">
          <div class="lbl" style="margin-bottom:0.45rem;">Immutable Case Audit Trail</div>
          <div id="md-audit-list" style="display:flex;flex-direction:column;gap:0.4rem;font-size:0.76rem;"></div>
        </div>
      </div>
    </div>
  `;
}

async function loadMdroTaxonomy() {
  activeTaxonomy = await getTaxonomy("MDRO", resolveActiveProgram());
  const orgs = getActiveList("organisms", MDRO_DATA.ORGANISMS);
  const depts = getActiveList("departments", MDRO_DATA.DEPARTMENTS);
  const specs = getActiveList("specimens", MDRO_DATA.SPECIMENS);
  const infs = getActiveList("infectionTypes", MDRO_DATA.INFECTION_TYPES);
  const hcais = getActiveList("hcaiStatuses", MDRO_DATA.HCAI_STATUSES);
  const abxs = getActiveList("antibioticGroups", MDRO_DATA.ANTIBIOTIC_GROUPS);

  getEl("mdro-filter-org").innerHTML = `<option value="">All Organisms</option>` + orgs.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("");
  getEl("mdro-filter-hcai").innerHTML = `<option value="">All HCAI Classifications</option>` + hcais.map((h) => `<option value="${esc(h)}">${esc(h)}</option>`).join("");

  getEl("mf-dept").innerHTML = depts.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join("");
  getEl("mf-specimen").innerHTML = specs.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  getEl("mf-org").innerHTML = orgs.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("");
  getEl("mf-inf").innerHTML = infs.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("");
  getEl("mf-hcai").innerHTML = hcais.map((h) => `<option value="${esc(h)}">${esc(h)}</option>`).join("");
  getEl("mf-abx1").innerHTML = abxs.map((a) => `<option value="${esc(a)}">${esc(a)}</option>`).join("");
  getEl("mf-abx2").innerHTML = `<option value="None">None</option>` + abxs.filter((a) => a !== "None").map((a) => `<option value="${esc(a)}">${esc(a)}</option>`).join("");

  const extraFields = Array.isArray(activeTaxonomy?.extraFields) ? activeTaxonomy.extraFields : [];
  const card = getEl("mf-extra-fields-card");
  const grid = getEl("mf-extra-fields-grid");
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
        return `<div><label class="lbl ${ef.required ? "req" : ""}" for="mf-ef-${k}">${lbl}</label><select id="mf-ef-${k}" class="inp mf-extra-inp" data-ef-key="${k}"><option value="">Select...</option>${opts.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}</select></div>`;
      }
      if (ef.type === "textarea") {
        return `<div class="span-2"><label class="lbl ${ef.required ? "req" : ""}" for="mf-ef-${k}">${lbl}</label><textarea id="mf-ef-${k}" class="inp mf-extra-inp" data-ef-key="${k}" rows="2"></textarea></div>`;
      }
      const itype = ef.type === "number" ? "number" : ef.type === "date" ? "date" : "text";
      return `<div><label class="lbl ${ef.required ? "req" : ""}" for="mf-ef-${k}">${lbl}</label><input type="${itype}" id="mf-ef-${k}" class="inp mf-extra-inp" data-ef-key="${k}"></div>`;
    }).join("");
  }
}

function addAbxRow(row = {}) {
  const abxs = getActiveList("antibioticGroups", MDRO_DATA.ANTIBIOTIC_GROUPS);
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td><input type="text" class="mf-abx-agent" value="${esc(row.agent || "")}" placeholder="e.g. Meropenem"></td>
    <td><select class="mf-abx-grp"><option value="">Select Group</option>${abxs.map((g) => `<option value="${esc(g)}" ${row.group === g ? "selected" : ""}>${esc(g)}</option>`).join("")}</select></td>
    <td><input type="date" class="mf-abx-date" value="${esc(row.startDate || "")}"></td>
    <td><input type="number" class="mf-abx-dur" min="0" value="${esc(row.durationDays ?? "")}" placeholder="Days"></td>
    <td class="text-center"><button type="button" class="btn btn-xs btn-ghost mf-abx-del" style="color:var(--crimson);">✕</button></td>`;
  tr.querySelector(".mf-abx-del").addEventListener("click", () => tr.remove());
  getEl("mf-abx-tbody").appendChild(tr);
}

function collectAbxHistory() {
  return Array.from(document.querySelectorAll("#mf-abx-tbody tr")).map((tr) => ({
    agent: sanitizeText(tr.querySelector(".mf-abx-agent")?.value || "", 120),
    group: tr.querySelector(".mf-abx-grp")?.value || "",
    startDate: tr.querySelector(".mf-abx-date")?.value || "",
    durationDays: tr.querySelector(".mf-abx-dur")?.value || ""
  })).filter((a) => a.agent || a.group || a.startDate || a.durationDays);
}

function populateFormFacilities(selectedState = "", selectedFacId = "") {
  const scoped = getScopedFacilities();
  const stateSet = [...new Set(scoped.map((f) => f.state))];
  const statesToShow = stateSet.length ? STATES.filter((s) => stateSet.includes(s)) : STATES;
  const stSel = getEl("mf-state");
  stSel.innerHTML = statesToShow.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  if (selectedState && statesToShow.includes(selectedState)) stSel.value = selectedState;
  else if (ctx.user.state && statesToShow.includes(ctx.user.state)) stSel.value = ctx.user.state;
  filterMdroFormFacilities(selectedFacId);
}

function filterMdroFormFacilities(preferredFacId = "") {
  const st = gv("mf-state");
  const scoped = getScopedFacilities().filter((f) => f.state === st);
  const list = scoped.length ? scoped : getScopedFacilities();
  const facSel = getEl("mf-facility");
  facSel.innerHTML = list.map((f) => `<option value="${esc(f.id)}">${esc(f.name)} (${esc(f.type)})</option>`).join("");
  if (preferredFacId && list.some((f) => f.id === preferredFacId)) facSel.value = preferredFacId;
  else if (ctx.user.facilityId && list.some((f) => f.id === ctx.user.facilityId)) facSel.value = ctx.user.facilityId;
}

function evaluateMdroRules(autoSetHcai = true) {
  const setting = gv("mf-setting");
  const nonContact = !!getEl("mf-noncontact-screen")?.checked;
  const indwelling = !!getEl("mf-indwelling")?.checked;
  const iso = gv("mf-iso");
  const inf = gv("mf-inf");
  const org = gv("mf-org");
  const doa = gv("mf-doa");
  const specDate = gv("mf-spec-date");
  const prev = gv("mf-prev");
  const surg = gv("mf-surg");

  getEl("mf-org-other-wrap").classList.toggle("hidden", org !== "Others");
  const isContam = iso === "Contaminant";
  const isCol = iso === "Coloniser";
  getEl("mf-inf-wrap").classList.toggle("hidden", isContam || isCol);
  getEl("mf-bsi-wrap").classList.toggle("hidden", isContam || isCol || inf !== "BSI");
  if (isCol) setVal("mf-inf", "NA");

  const exclReasons = [];
  if (setting === "Outpatient") exclReasons.push("Cases from Emergency Department, Outpatient Clinics, or Daycare are excluded (Inpatients only).");
  if (nonContact) exclReasons.push("Routine screening cultures NOT conducted for contacts of an index MDRO patient are excluded.");
  if (isContam) exclReasons.push("Contaminant isolates are excluded from MDRO incidence rates (Manual 2022 Section D).");

  const exclEl = getEl("mdro-exclusion-banner");
  if (exclReasons.length) {
    exclEl.classList.remove("hidden");
    exclEl.innerHTML = `<div><strong>MDRO Manual 2022 Exclusion Alert:</strong> ${exclReasons.map(esc).join(" ")}</div>`;
  } else {
    exclEl.classList.add("hidden");
  }

  const banner = getEl("mdro-classifier-banner");
  if (!doa || !specDate) {
    banner.className = "alert";
    banner.innerHTML = "Enter Admission Date (DOA), Specimen Date, and Prior History for automatic Appendix 2 HCAI classification.";
    return;
  }

  const diffDays = computeDiffDays(doa, specDate);
  let suggested = "Not Healthcare Associated MDRO";
  let note = "";

  if (diffDays >= 2) {
    suggested = "HA, Own Facility";
    note = `<strong>Appendix 2 Auto-Classification (≥ 48 hours):</strong> Specimen collected ${diffDays} day(s) after admission → <strong>HA, Own Facility</strong>.`;
  } else if (surg === "NoImplant30") {
    suggested = "HA, Own Facility";
    note = `<strong>Appendix 2 Auto-Classification (Post-Surgery ≤ 30 days):</strong> → <strong>HA, Own Facility</strong>.`;
  } else if (surg === "WithImplant90") {
    suggested = "HA, Own Facility";
    note = `<strong>Appendix 2 Auto-Classification (Post-Implant ≤ 90 days):</strong> → <strong>HA, Own Facility</strong>.`;
  } else if (prev === "OWN") {
    suggested = "HA, Own Facility";
    note = `<strong>Appendix 2 Auto-Classification (&lt;48h Readmission / Own Procedure):</strong> → <strong>HA, Own Facility</strong>.`;
  } else if (prev === "MOH") {
    suggested = "HA, other MOH Facility";
    note = `<strong>Appendix 2 Auto-Classification (&lt;48h + Other MOH Facility within 12 mo):</strong> → <strong>HA, other MOH Facility</strong>.`;
  } else if (prev === "NON_MOH") {
    suggested = "HA, non MOH Facility";
    note = `<strong>Appendix 2 Auto-Classification (&lt;48h + Non-MOH / LTCF / Dialysis within 12 mo):</strong> → <strong>HA, non MOH Facility</strong>.`;
  } else if (org === "MRSA" && indwelling) {
    suggested = "HA, Own Facility";
    note = `<strong>Appendix 2 CA-MRSA Check:</strong> Indwelling medical device excludes Community-Associated MRSA → <strong>Healthcare Associated</strong>.`;
  } else {
    suggested = "Not Healthcare Associated MDRO";
    note = `<strong>Appendix 2 Auto-Classification (&lt;48h, No Prior Exposure):</strong> → <strong>Not Healthcare Associated MDRO (Community)</strong>.`;
  }

  if (autoSetHcai) setVal("mf-hcai", suggested);
  banner.className = suggested.startsWith("HA") ? "alert warn" : "alert ok";
  banner.innerHTML = note;
}

function setMdroSubTab(tab) {
  document.querySelectorAll("[data-mdro-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mdroTab === tab);
  });
  ["visual", "rapid", "rates", "bac", "form", "bulk"].forEach((k) => {
    const p = getEl(`mdro-pane-${k}`);
    if (p) p.classList.toggle("active", k === tab);
  });
  if (tab === "visual" || tab === "rates" || tab === "bac") renderMdroAll();
  if (tab === "rapid") renderRapidGrid();
}

function loadMonthDenominatorIntoInputs() {
  const mo = parseInt(gv("mdro-dn-month"), 10) || (new Date().getMonth() + 1);
  const facId = ctx.user.facilityId || "";
  const match = denominators.find((d) =>
    Number(d.year) === Number(selectedYear) &&
    Number(d.month) === mo &&
    (!facId || d.facilityId === facId)
  );
  setVal("mdro-dn-adm", match ? String(match.admissions) : "");
  setVal("mdro-dn-days", match ? String(match.patientDays) : "");
}

async function handleSaveDenominator() {
  const mo = parseInt(gv("mdro-dn-month"), 10) || (new Date().getMonth() + 1);
  const adm = parseInt(gv("mdro-dn-adm"), 10) || 0;
  const days = parseInt(gv("mdro-dn-days"), 10) || 0;
  if (adm <= 0 && days <= 0) {
    showToast("Enter valid monthly Admissions and Patient-Days.", "warn");
    return;
  }
  const btn = getEl("mdro-btn-save-denom");
  btn.disabled = true;
  try {
    const payload = {
      facilityId: ctx.user.facilityId || "fac-ipkkm",
      facilityName: ctx.user.facilityName || "Facility",
      state: ctx.user.state || "Selangor",
      pkdId: ctx.user.pkdId || "",
      year: selectedYear,
      month: mo,
      admissions: adm,
      patientDays: days
    };
    if (!isOnline()) {
      await queueOfflineAction({
        kind: "MDRO_DENOM_SAVE",
        module: "MDRO",
        label: `MDRO Denominator ${MDRO_DATA.MONTHS[mo - 1]} ${selectedYear}`,
        ownerUid: ctx.user.uid,
        payload
      });
      await refreshOfflineBar();
      showToast("Offline: monthly denominator queued for cloud sync.", "warn");
      return;
    }
    const saved = await saveMdroDenominator(payload, ctx.user);
    const idx = denominators.findIndex((d) => d.id === saved.id);
    if (idx >= 0) denominators[idx] = saved;
    else denominators.push(saved);
    renderMdroAll();
    showToast(`Saved ${MDRO_DATA.MONTHS[mo - 1]} ${selectedYear} denominator (${adm} adm / ${days} pt-days).`, "ok");
  } catch (err) {
    showToast(err?.message || "Failed to save denominator.", "err");
  } finally {
    btn.disabled = false;
  }
}

function updateMdroBatchBar() {
  const cnt = selectedDraftIds.size;
  getEl("mdro-batch-count").textContent = String(cnt);
  getEl("mdro-batch-bar").classList.toggle("hidden", cnt === 0);
}

export function renderMdroAll() {
  if (!ctx) return;
  const yearRecs = getMdroRecords().filter((r) => getRecordYear(r) === Number(selectedYear));
  const haRecs = yearRecs.filter(isHaRecord);
  const bsiRecs = yearRecs.filter(isHaBsiRecord);
  const flaggedRecs = yearRecs.filter((r) => r.isFlagged || r.data?.outbreakFlag);
  const denom = getAggregatedDenominators(selectedYear, 0);

  const strip = getEl("mdro-status-strip");
  if (strip) {
    const cntDraft = yearRecs.filter((r) => r.status === "DRAFT").length;
    const cntRej = yearRecs.filter((r) => r.status === "REJECTED").length;
    strip.innerHTML = [
      ["ALL", `Total MDRO (${selectedYear})`, yearRecs.length, `${haRecs.length} HA-MDRO`, ""],
      ["DRAFT", "Editable Drafts", cntDraft, "In-progress cloud drafts", "violet"],
      ["REJECTED", "Returned", cntRej, "Action needed", "crimson"],
      ["FLAGGED", "Priority / Outbreak", flaggedRecs.length, `${bsiRecs.length} HA-BSI`, "brass"]
    ].map(([key, lbl, val, sub, cls]) => `
      <div class="kpi-card clickable ${cls} ${quickStatusFilter === key ? "active-filter" : ""}" data-mdro-qflt="${key}">
        <div class="kpi-label">${esc(lbl)}</div>
        <div class="kpi-val">${val}</div>
        <div class="kpi-sub">${esc(sub)}</div>
      </div>`).join("");

    strip.querySelectorAll("[data-mdro-qflt]").forEach((card) => {
      card.addEventListener("click", () => {
        quickStatusFilter = quickStatusFilter === card.dataset.mdroQflt ? "ALL" : card.dataset.mdroQflt;
        renderMdroAll();
      });
    });
  }

  renderSpikeWatchlist(yearRecs);

  getEl("mdro-denom-summary-tag").textContent = `${denom.admissions.toLocaleString()} Adm · ${denom.patientDays.toLocaleString()} Pt-Days (${selectedYear})`;
  getEl("mdro-kpi-ha").textContent = String(haRecs.length);
  getEl("mdro-kpi-r100").textContent = safeRate(haRecs.length, denom.admissions, 100);
  getEl("mdro-kpi-r1000").textContent = safeRate(haRecs.length, denom.patientDays, 1000);
  getEl("mdro-kpi-bsi").textContent = String(bsiRecs.length);
  getEl("mdro-kpi-outbreak").textContent = String(flaggedRecs.length);

  renderHeatmap(yearRecs);
  renderVisualCards(yearRecs);
  renderRateTables(yearRecs, haRecs, denom);
  renderBacteraemiaTables(bsiRecs, denom);
}

function renderSpikeWatchlist(yearRecs) {
  const { scopeLabel, signals } = computeClusterSpikes(yearRecs);
  getEl("mdro-spike-loc-th").textContent = scopeLabel;
  const badge = getEl("mdro-spike-badge");
  const tbody = getEl("mdro-spike-tbody");

  if (!signals.length) {
    badge.className = "tag tag-emerald";
    badge.textContent = "No Abnormal Spikes";
    tbody.innerHTML = `<tr><td colspan="7" class="empty-state" style="padding:1.1rem;">All monthly organism counts are within expected statistical baseline limits for ${selectedYear}.</td></tr>`;
    return;
  }

  const highCnt = signals.filter((s) => s.severity === "HIGH").length;
  badge.className = highCnt ? "tag tag-crimson" : "tag tag-brass";
  badge.textContent = `${signals.length} Signal(s) · ${highCnt} High Spike`;

  tbody.innerHTML = signals.map((s) => `
    <tr>
      <td><span class="tag ${s.severity === "HIGH" ? "tag-crimson" : "tag-brass"}">${s.severity === "HIGH" ? "HIGH SPIKE" : "CLUSTER WATCH"}</span></td>
      <td style="font-weight:700;">${esc(s.location)}</td>
      <td><span class="tag tag-accent">${esc(s.organism)}</span></td>
      <td class="font-mono">${esc(s.monthLabel)}</td>
      <td class="text-center" style="font-weight:800;">${s.observed}${s.flagged ? ` <span class="tag tag-crimson">⚑ ${s.flagged}</span>` : ""}</td>
      <td class="text-center font-mono" style="color:var(--muted);">${esc(s.baselineAvg)}</td>
      <td class="text-center font-mono" style="font-weight:800;color:var(--crimson);">${s.ratio}× (z=${s.zScore})</td>
    </tr>`).join("");
}

function renderHeatmap(recs) {
  const hmEl = getEl("mdro-heatmap");
  const depts = [...new Set(recs.map((r) => r.data?.department).filter(Boolean))].sort();
  if (!depts.length) {
    hmEl.innerHTML = `<div class="empty-state" style="padding:1.5rem;">No MDRO cases recorded for ${selectedYear} in your scope.</div>`;
    return;
  }
  hmEl.innerHTML = `
    <table class="hm-tbl">
      <thead>
        <tr>
          <th style="text-align:left;color:var(--muted);font-size:0.68rem;text-transform:uppercase;">Department</th>
          ${MDRO_DATA.CORE_ORGANISMS.map((o) => `<th style="text-align:center;color:var(--muted);font-size:0.66rem;text-transform:uppercase;">${esc(o.replace("ESBL : ", ""))}</th>`).join("")}
        </tr>
      </thead>
      <tbody>
        ${depts.map((dept) => `
          <tr>
            <td style="font-weight:700;white-space:nowrap;padding-right:0.5rem;">${esc(dept)}</td>
            ${MDRO_DATA.CORE_ORGANISMS.map((org) => {
              const cnt = recs.filter((r) => r.data?.department === dept && r.data?.organism === org).length;
              const bg = cnt === 0 ? "var(--surface2)" : cnt === 1 ? "var(--accent-soft)" : "var(--crimson-soft)";
              const col = cnt === 0 ? "var(--dim)" : cnt === 1 ? "var(--accent)" : "var(--crimson)";
              const bdr = cnt >= 2 ? "1px solid var(--crimson)" : "1px solid var(--border)";
              return `<td><div class="hm-cell ${cnt ? "clickable" : ""}" data-hm-dept="${esc(dept)}" data-hm-org="${esc(org)}" style="background:${bg};color:${col};border:${bdr};">${cnt || "·"}</div></td>`;
            }).join("")}
          </tr>`).join("")}
      </tbody>
    </table>`;

  hmEl.querySelectorAll(".hm-cell.clickable").forEach((cell) => {
    cell.addEventListener("click", () => {
      clusterDeptFilter = cell.dataset.hmDept;
      setVal("mdro-filter-org", cell.dataset.hmOrg);
      renderVisualCards(getMdroRecords().filter((r) => getRecordYear(r) === Number(selectedYear)));
      showToast(`Filtered cluster: ${cell.dataset.hmOrg} in ${cell.dataset.hmDept}`, "info");
    });
  });
}

function renderVisualCards(yearRecs) {
  const fOrg = gv("mdro-filter-org");
  const fHcai = gv("mdro-filter-hcai");
  const q = gv("mdro-search").toLowerCase();
  let list = [...yearRecs];
  if (quickStatusFilter === "DRAFT") list = list.filter((r) => r.status === "DRAFT");
  else if (quickStatusFilter === "REJECTED") list = list.filter((r) => r.status === "REJECTED");
  else if (quickStatusFilter === "FLAGGED") list = list.filter((r) => r.isFlagged || r.data?.outbreakFlag);

  if (clusterDeptFilter) list = list.filter((r) => r.data?.department === clusterDeptFilter);
  if (fOrg) list = list.filter((r) => r.data?.organism === fOrg);
  if (fHcai) list = list.filter((r) => r.data?.hcai === fHcai);
  if (q) {
    list = list.filter((r) => {
      const hay = `${r.ref} ${r.facilityName} ${r.state} ${r.data?.department || ""} ${r.data?.wardSpecimen || ""} ${r.data?.organism || ""}`.toLowerCase();
      return hay.includes(q);
    });
  }

  const pill = getEl("mdro-cluster-pill");
  if (clusterDeptFilter || fOrg || fHcai || quickStatusFilter !== "ALL") {
    pill.textContent = `Filter: ${[quickStatusFilter !== "ALL" ? quickStatusFilter : "", clusterDeptFilter, fOrg, fHcai].filter(Boolean).join(" · ")} (${list.length})`;
    pill.classList.remove("hidden");
  } else {
    pill.classList.add("hidden");
  }

  const grid = getEl("mdro-cards-grid");
  if (!list.length) {
    grid.innerHTML = `<div class="empty-state span-full">No MDRO cases match the active filter. Click "+ New Case", "Rapid Grid", or "Bulk Upload .xlsx".</div>`;
    return;
  }

  grid.innerHTML = list.map((r) => {
    const d = r.data || {};
    const diff = computeDiffDays(d.doa, d.specDate || r.date);
    const isBsi = isHaBsiRecord(r);
    const actionable = canActOnRecord(r, ctx.user);
    const canEdit = canEditRecord(r, ctx.user);
    const canBatch = ["DRAFT", "REJECTED", "UNLOCKED"].includes(r.status) && canEdit;
    const barPct = Math.min(100, Math.max(12, Math.round((diff / 10) * 100)));
    const cls = r.status === "DRAFT" ? "draft-card" : (d.outbreakFlag || r.isFlagged) ? "outbreak" : isBsi ? "bsi" : "";
    const stageLbl = ["DRAFT", "REJECTED", "UNLOCKED"].includes(r.status) ? LIFECYCLE_LABEL[r.status] : (TIER_LABEL[getCurrentStage(r)] || r.status);

    return `
      <div class="mdro-card ${cls}">
        <div style="display:flex;flex-direction:column;gap:0.55rem;">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:0.5rem;">
            <div style="display:flex;align-items:flex-start;gap:0.45rem;">
              ${canBatch ? `<input type="checkbox" class="mdro-card-chk" value="${esc(r.id)}" ${selectedDraftIds.has(r.id) ? "checked" : ""} style="margin-top:0.2rem;">` : ""}
              <div>
                <div class="font-mono" style="font-size:0.72rem;color:var(--muted);font-weight:700;">${esc(r.ref)}</div>
                <div class="font-display" style="font-size:1rem;font-weight:800;margin-top:0.15rem;">${esc(d.organism || "MDRO")}</div>
              </div>
            </div>
            <div style="display:flex;flex-direction:column;align-items:flex-end;gap:0.25rem;">
              ${r.isFlagged || d.outbreakFlag ? `<span class="tag tag-crimson" title="${esc((r.flagReasons || ["Cluster"]).join(", "))}">⚑ ALERT</span>` : ""}
              ${isBsi ? `<span class="tag tag-brass">HA-BSI</span>` : `<span class="tag tag-accent">${esc(d.infectionType || d.isolateStatus)}</span>`}
            </div>
          </div>

          <div style="font-size:0.78rem;color:var(--muted);">
            <strong style="color:var(--text);">${esc(r.facilityName)}</strong> · ${esc(d.department || "—")} · ${esc(r.state)}
          </div>

          <div class="timeline-meter">
            <div style="display:flex;justify-content:space-between;font-size:0.7rem;" class="font-mono">
              <span style="color:var(--muted);">DOA: ${esc(d.doa || "—")}</span>
              <strong style="color:${diff >= 2 ? "var(--crimson)" : "var(--emerald)"};">+${diff}d (${diff >= 2 ? "≥48h" : "<48h"})</strong>
            </div>
            <div class="timeline-track">
              <div class="timeline-fill" style="width:${barPct}%;background:${diff >= 2 ? "var(--crimson)" : "var(--emerald)"};"></div>
            </div>
            <div style="display:flex;justify-content:space-between;font-size:0.7rem;">
              <span style="font-weight:700;">${esc(d.hcai || "—")}</span>
              <span class="font-mono" style="color:var(--dim);">MRN: ${esc(getMaskedField(d.mrn, "id"))}</span>
            </div>
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;padding-top:0.55rem;border-top:1px solid var(--border);">
          <span class="tag ${r.status === "FINAL" ? "tag-emerald" : r.status === "REJECTED" ? "tag-crimson" : r.status === "DRAFT" ? "tag-violet" : actionable ? "tag-brass" : "tag-neutral"}">${esc(stageLbl)}</span>
          <div style="display:flex;gap:0.35rem;">
            ${canEdit && ["DRAFT", "REJECTED", "UNLOCKED"].includes(r.status) ? `<button type="button" class="btn btn-primary btn-xs" data-mdro-edit="${esc(r.id)}">Edit</button>` : ""}
            <button type="button" class="btn btn-xs ${actionable ? "btn-primary" : ""}" data-mdro-open="${esc(r.id)}">${actionable ? "Inspect & Act" : "Dossier"}</button>
            <button type="button" class="btn btn-xs" data-mdro-print="${esc(r.id)}">PDF</button>
          </div>
        </div>
      </div>`;
  }).join("");

  grid.querySelectorAll(".mdro-card-chk").forEach((chk) => {
    chk.addEventListener("change", () => {
      if (chk.checked) selectedDraftIds.add(chk.value);
      else selectedDraftIds.delete(chk.value);
      updateMdroBatchBar();
    });
  });
  grid.querySelectorAll("[data-mdro-edit]").forEach((b) => {
    b.addEventListener("click", () => openMdroEditForm(b.dataset.mdroEdit));
  });
  grid.querySelectorAll("[data-mdro-open]").forEach((b) => {
    b.addEventListener("click", () => openMdroDossier(b.dataset.mdroOpen));
  });
  grid.querySelectorAll("[data-mdro-print]").forEach((b) => {
    b.addEventListener("click", () => {
      const rec = getMdroRecords().find((x) => x.id === b.dataset.mdroPrint);
      if (rec) printMdroRecord(rec);
    });
  });
}

function buildRapidRowHtml(r = null, key = "") {
  const isNew = !r;
  const d = r?.data || {};
  const rowKey = key || r?.id || `new_${++rapidNewSeq}`;
  const today = new Date().toISOString().slice(0, 10);
  const depts = getActiveList("departments", MDRO_DATA.DEPARTMENTS);
  const specs = getActiveList("specimens", MDRO_DATA.SPECIMENS);
  const orgs = getActiveList("organisms", MDRO_DATA.ORGANISMS);
  const infs = getActiveList("infectionTypes", MDRO_DATA.INFECTION_TYPES);
  const hcais = getActiveList("hcaiStatuses", MDRO_DATA.HCAI_STATUSES);

  const optList = (arr, cur) => arr.map((x) => `<option value="${esc(x)}" ${String(x) === String(cur) ? "selected" : ""}>${esc(x)}</option>`).join("");

  return `
    <tr data-rg-key="${esc(rowKey)}" class="${isNew ? "row-new row-dirty" : ""}">
      <td class="rapid-sticky">
        ${isNew
          ? `<span class="tag tag-emerald">NEW</span> <button type="button" class="btn btn-xs btn-ghost rg-rem-new" style="color:var(--crimson);">✕</button>`
          : `<span class="font-mono" style="font-weight:700;font-size:0.74rem;">${esc(r.ref)}</span>`}
      </td>
      <td><input type="text" class="rapid-inp" data-k="patientName" value="${esc(isNew ? "" : getMaskedField(d.patientName, "name"))}" placeholder="Patient Name"></td>
      <td><input type="text" class="rapid-inp font-mono" data-k="mrn" value="${esc(isNew ? "" : getMaskedField(d.mrn, "id"))}" placeholder="MRN"></td>
      <td><input type="text" class="rapid-inp font-mono rg-ic" data-k="icPassport" value="${esc(isNew ? "" : getMaskedField(d.icPassport, "id"))}" placeholder="MyKad"></td>
      <td><input type="text" class="rapid-inp" data-k="age" value="${esc(d.age || "")}" style="min-width:4rem;"></td>
      <td><select class="rapid-sel" data-k="gender">${optList(["Male", "Female"], d.gender || "Male")}</select></td>
      <td><input type="date" class="rapid-inp" data-k="doa" value="${esc(d.doa || today)}"></td>
      <td><input type="date" class="rapid-inp" data-k="specDate" value="${esc(d.specDate || r?.date || today)}"></td>
      <td><select class="rapid-sel" data-k="department">${optList(depts, d.department || depts[0])}</select></td>
      <td><select class="rapid-sel" data-k="specimen">${optList(specs, d.specimen || "Blood")}</select></td>
      <td><select class="rapid-sel" data-k="organism">${optList(orgs, d.organism || "MRSA")}</select></td>
      <td><select class="rapid-sel" data-k="isolateStatus">${optList(MDRO_DATA.ISOLATE_STATUSES, d.isolateStatus || "Infection")}</select></td>
      <td><select class="rapid-sel" data-k="infectionType">${optList(infs, d.infectionType || "BSI")}</select></td>
      <td><select class="rapid-sel" data-k="hcai">${optList(hcais, d.hcai || "HA, Own Facility")}</select></td>
      <td><select class="rapid-sel" data-k="outcome">${optList(MDRO_DATA.OUTCOMES, d.outcome || "NA")}</select></td>
      <td class="rapid-pad"><span class="tag ${r?.status === "REJECTED" ? "tag-crimson" : "tag-violet"}">${esc(isNew ? "NEW" : r.status)}</span></td>
    </tr>`;
}

function updateRapidDirtyCount() {
  const cnt = document.querySelectorAll("#mdro-rapid-tbody tr.row-dirty, #mdro-rapid-tbody tr.row-new").length;
  const badge = getEl("mdro-rapid-dirty-badge");
  if (!badge) return;
  badge.textContent = `${cnt} unsaved row${cnt !== 1 ? "s" : ""}`;
  badge.classList.toggle("hidden", cnt === 0);
}

function renderRapidGrid() {
  const tbody = getEl("mdro-rapid-tbody");
  if (!tbody) return;
  const editableRows = getMdroRecords()
    .filter((r) => getRecordYear(r) === Number(selectedYear) && ["DRAFT", "REJECTED", "UNLOCKED"].includes(r.status) && canEditRecord(r, ctx.user))
    .slice(0, 80);

  if (!editableRows.length) {
    tbody.innerHTML = `<tr id="mdro-rapid-empty"><td colspan="16" class="empty-state">No editable Draft / Returned / Unlocked MDRO cases for ${selectedYear}. Click "+ Add Row" to enter cases rapidly.</td></tr>`;
  } else {
    tbody.innerHTML = editableRows.map((r) => buildRapidRowHtml(r)).join("");
  }
  updateRapidDirtyCount();
}

async function saveRapidGridRows(submitToQueue = false) {
  const dirtyTrs = Array.from(document.querySelectorAll("#mdro-rapid-tbody tr.row-dirty, #mdro-rapid-tbody tr.row-new"));
  if (!dirtyTrs.length) {
    showToast("No modified or new rows to save.", "info");
    return;
  }

  let invalid = 0;
  const items = [];
  dirtyTrs.forEach((tr) => {
    const key = tr.dataset.rgKey;
    const isNew = key.startsWith("new_");
    const getCell = (k) => tr.querySelector(`[data-k="${k}"]`)?.value || "";
    const name = getCell("patientName").trim();
    const specDate = getCell("specDate").trim();
    const doa = getCell("doa").trim() || specDate;
    const org = getCell("organism");
    if ((isNew && !name) || !specDate || !org) {
      tr.classList.add("row-invalid");
      invalid++;
      return;
    }
    items.push({
      key,
      isNew,
      patientName: name,
      mrn: getCell("mrn").trim(),
      icPassport: getCell("icPassport").trim(),
      age: getCell("age").trim(),
      gender: getCell("gender"),
      doa,
      specDate,
      department: getCell("department"),
      specimen: getCell("specimen"),
      organism: org,
      isolateStatus: getCell("isolateStatus"),
      infectionType: getCell("infectionType"),
      hcai: getCell("hcai"),
      outcome: getCell("outcome")
    });
  });

  if (invalid > 0) {
    showToast(`${invalid} row(s) missing Patient Name, Specimen Date, or Organism.`, "warn");
    return;
  }

  const ok = await showConfirm({
    title: submitToQueue ? "Save & Submit Rapid Grid?" : "Save Rapid Grid Drafts?",
    message: submitToQueue
      ? `Save and submit ${items.length} edited/new MDRO row(s) to the Approval Queue?`
      : `Save ${items.length} edited/new MDRO row(s) as Draft? Existing clinical diagnoses and antibiotic logs remain untouched.`,
    confirmText: submitToQueue ? "Save & Submit" : "Save Drafts",
    variant: submitToQueue ? "primary" : "ok"
  });
  if (!ok) return;

  const btn = getEl(submitToQueue ? "mdro-rapid-save-submit" : "mdro-rapid-save-draft");
  btn.disabled = true;
  let createdCnt = 0;
  let updatedCnt = 0;

  try {
    const facObj = (ctx.facilities || []).find((f) => f.id === ctx.user.facilityId) || getScopedFacilities()[0];
    const stages = await resolveStagesForFacility("MDRO", facObj);
    const wfs = await listWorkflows();
    const slaDue = new Date(Date.now() + (wfs.MDRO?.slaDays || 10) * 86400000).toISOString();

    for (const item of items) {
      if (item.isNew) {
        const raw = {
          patientName: sanitizeText(item.patientName, 140),
          mrn: sanitizeText(item.mrn || `MRN-${Date.now().toString().slice(-5)}`, 60),
          icPassport: sanitizeText(item.icPassport, 40),
          age: sanitizeText(item.age, 20),
          gender: item.gender,
          doa: item.doa,
          wardAdmission: item.department,
          department: item.department,
          specDate: item.specDate,
          month: MDRO_DATA.MONTHS[new Date(item.specDate).getMonth()] || "Jan",
          specimen: item.specimen,
          reportDate: item.specDate,
          wardSpecimen: item.department,
          organism: item.organism,
          isolateStatus: item.isolateStatus,
          infectionType: item.isolateStatus === "Coloniser" ? "NA" : item.infectionType,
          hcai: item.hcai,
          antibiotic1: "None",
          antibiotic2: "None",
          abxHistory: [],
          outcome: item.outcome,
          deathRelated: "NO",
          outbreakFlag: false
        };
        const enc = await encryptPIIFields(raw, MDRO_PII_DEFS);
        const ref = `MDRO-${facObj?.code || "GRD"}-${item.specDate.slice(0, 4)}-${String(Date.now()).slice(-4)}${createdCnt + 1}`;
        await createRecord({
          module: "MDRO",
          ref,
          date: item.specDate,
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
          initialRemarks: "Created via MDRO Rapid Grid Editor"
        }, ctx.user);
        createdCnt++;
      } else {
        const cur = getMdroRecords().find((r) => r.id === item.key);
        if (!cur) continue;
        const prevD = cur.data || {};
        const nextRaw = {
          ...prevD,
          age: sanitizeText(item.age, 20),
          gender: item.gender,
          doa: item.doa,
          specDate: item.specDate,
          month: MDRO_DATA.MONTHS[new Date(item.specDate).getMonth()] || prevD.month || "Jan",
          department: item.department,
          specimen: item.specimen,
          organism: item.organism,
          isolateStatus: item.isolateStatus,
          infectionType: item.isolateStatus === "Coloniser" ? "NA" : item.infectionType,
          hcai: item.hcai,
          outcome: item.outcome
        };
        if (item.patientName && item.patientName !== getMaskedField(prevD.patientName, "name")) nextRaw.patientName = item.patientName;
        if (item.mrn && item.mrn !== getMaskedField(prevD.mrn, "id")) nextRaw.mrn = item.mrn;
        if (item.icPassport && item.icPassport !== getMaskedField(prevD.icPassport, "id")) nextRaw.icPassport = item.icPassport;
        const enc = await encryptPIIFields(nextRaw, MDRO_PII_DEFS);
        await updateRecord(
          cur.id,
          {
            date: item.specDate,
            status: submitToQueue ? "ACTIVE" : cur.status,
            stageIdx: submitToQueue ? 0 : cur.stageIdx,
            rejectionReason: submitToQueue ? "" : (cur.rejectionReason || ""),
            data: enc
          },
          ctx.user,
          submitToQueue ? "Submitted via MDRO Rapid Grid" : "Updated via MDRO Rapid Grid",
          "Zero-wipe partial grid update"
        );
        updatedCnt++;
      }
    }

    await ctx.refreshRecords();
    renderRapidGrid();
    showToast(`Rapid Grid saved: ${createdCnt} new, ${updatedCnt} updated${submitToQueue ? " & submitted" : ""}.`, "ok");
  } catch (err) {
    showToast(err?.message || "Rapid Grid save failed.", "err");
  } finally {
    btn.disabled = false;
  }
}

function renderRateTables(yearRecs, haRecs, denom) {
  const orgs = getActiveList("organisms", MDRO_DATA.ORGANISMS);
  const rateBody = getEl("mdro-rate-tbody");
  rateBody.innerHTML = orgs.map((org) => {
    const list = haRecs.filter((r) => r.data?.organism === org);
    const inf = list.filter((r) => r.data?.isolateStatus === "Infection").length;
    const col = list.filter((r) => r.data?.isolateStatus === "Coloniser").length;
    const tot = inf + col;
    const bsi = list.filter(isHaBsiRecord).length;
    return `
      <tr>
        <td style="font-weight:700;">${esc(org)}</td>
        <td class="text-center">${inf}</td>
        <td class="text-center">${col}</td>
        <td class="text-center" style="font-weight:800;color:var(--accent);">${tot}</td>
        <td class="text-center font-mono">${safeRate(inf, denom.admissions, 100)}</td>
        <td class="text-center font-mono">${safeRate(inf, denom.patientDays, 1000)}</td>
        <td class="text-center font-mono">${safeRate(tot, denom.admissions, 100)}</td>
        <td class="text-center font-mono">${safeRate(tot, denom.patientDays, 1000)}</td>
        <td class="text-center" style="font-weight:700;color:${bsi ? "var(--crimson)" : "var(--dim)"};">${bsi}</td>
      </tr>`;
  }).join("");

  const annBody = getEl("mdro-annual-tbody");
  let totAdm = 0;
  let totDays = 0;
  const orgTotals = Object.fromEntries(MDRO_DATA.CORE_ORGANISMS.map((o) => [o, 0]));
  let grandHa = 0;

  const monthRows = MDRO_DATA.MONTHS.map((mName, mIdx) => {
    const md = getAggregatedDenominators(selectedYear, mIdx + 1);
    totAdm += md.admissions;
    totDays += md.patientDays;
    const mHa = haRecs.filter((r) => getRecordMonthIdx(r) === mIdx);
    grandHa += mHa.length;
    const cells = MDRO_DATA.CORE_ORGANISMS.map((org) => {
      const c = mHa.filter((r) => r.data?.organism === org).length;
      orgTotals[org] += c;
      return `<td class="text-center font-mono" style="color:${c ? "var(--text)" : "var(--dim)"};">${c}</td>`;
    }).join("");
    return `
      <tr>
        <td style="font-weight:700;">${mName}</td>
        <td class="text-center font-mono">${md.admissions}</td>
        <td class="text-center font-mono">${md.patientDays}</td>
        ${cells}
        <td class="text-center font-mono" style="font-weight:800;color:var(--accent);">${mHa.length}</td>
      </tr>`;
  }).join("");

  annBody.innerHTML = monthRows + `
    <tr style="background:var(--surface2);font-weight:800;">
      <td>TOTAL (${selectedYear})</td>
      <td class="text-center font-mono">${totAdm}</td>
      <td class="text-center font-mono">${totDays}</td>
      ${MDRO_DATA.CORE_ORGANISMS.map((o) => `<td class="text-center font-mono" style="color:var(--brass);">${orgTotals[o]}</td>`).join("")}
      <td class="text-center font-mono" style="color:var(--emerald);">${grandHa}</td>
    </tr>`;

  const llBody = getEl("mdro-ll-tbody");
  if (!yearRecs.length) {
    llBody.innerHTML = `<tr><td colspan="10" class="empty-state">No MDRO line-listing records for ${selectedYear}.</td></tr>`;
    return;
  }
  llBody.innerHTML = yearRecs.map((r) => {
    const d = r.data || {};
    const stageLbl = ["DRAFT", "REJECTED", "UNLOCKED"].includes(r.status) ? LIFECYCLE_LABEL[r.status] : (TIER_LABEL[getCurrentStage(r)] || r.status);
    return `
      <tr>
        <td class="font-mono" style="font-weight:700;">${esc(r.ref)}${r.isFlagged ? ` <span class="tag tag-crimson">⚑</span>` : ""}</td>
        <td><div style="font-weight:700;">${esc(r.facilityName)}</div><div style="font-size:0.72rem;color:var(--muted);">${esc(r.state)}</div></td>
        <td class="font-mono">${esc(getMaskedField(d.mrn, "id"))}</td>
        <td class="font-mono" style="font-size:0.74rem;">${esc(d.doa || "—")} → ${esc(d.specDate || r.date)}</td>
        <td>${esc(d.department || "—")}</td>
        <td style="font-weight:700;color:var(--accent);">${esc(d.organism || "—")}</td>
        <td>${esc(d.isolateStatus || "—")} · ${esc(d.infectionType || "—")}</td>
        <td><span class="tag ${(d.hcai || "").startsWith("HA") ? "tag-brass" : "tag-neutral"}">${esc(d.hcai || "—")}</span></td>
        <td><span class="tag tag-accent">${esc(stageLbl)}</span></td>
        <td class="text-right"><button type="button" class="btn btn-xs" data-ll-open="${esc(r.id)}">Dossier</button></td>
      </tr>`;
  }).join("");

  llBody.querySelectorAll("[data-ll-open]").forEach((b) => {
    b.addEventListener("click", () => openMdroDossier(b.dataset.llOpen));
  });
}

function renderBacteraemiaTables(bsiRecs, denom) {
  getEl("mdro-bac-pill").textContent = `${bsiRecs.length} HA-BSI Case${bsiRecs.length !== 1 ? "s" : ""}`;
  const sumBody = getEl("mdro-bac-summary-tbody");
  let totCases = 0;
  let totAlive = 0;
  let totDied = 0;
  let totAttr = 0;

  const rows = MDRO_DATA.CORE_ORGANISMS.map((org) => {
    const list = bsiRecs.filter((r) => r.data?.organism === org);
    const n = list.length;
    const alive = list.filter((r) => r.data?.outcome === "Alive").length;
    const died = list.filter((r) => r.data?.outcome === "Dead").length;
    const attr = list.filter((r) => r.data?.outcome === "Dead" && r.data?.deathRelated === "YES").length;
    const mort = n > 0 ? ((died / n) * 100).toFixed(1) : "0.0";
    totCases += n;
    totAlive += alive;
    totDied += died;
    totAttr += attr;
    return `
      <tr>
        <td style="font-weight:700;">HA-${esc(org)} Bacteraemia</td>
        <td class="text-center" style="font-weight:800;color:${n ? "var(--crimson)" : "var(--dim)"};">${n}</td>
        <td class="text-center font-mono">${safeRate(n, denom.admissions, 100)}</td>
        <td class="text-center font-mono">${safeRate(n, denom.patientDays, 1000)}</td>
        <td class="text-center">${alive}</td>
        <td class="text-center" style="color:${died ? "var(--crimson)" : "inherit"};font-weight:${died ? 800 : 400};">${died}</td>
        <td class="text-center">${attr}</td>
        <td class="text-center font-mono">${mort}%</td>
      </tr>`;
  }).join("");

  const overallMort = totCases > 0 ? ((totDied / totCases) * 100).toFixed(1) : "0.0";
  sumBody.innerHTML = rows + `
    <tr style="background:var(--surface2);font-weight:800;">
      <td>OVERALL HA-MDRO BACTERAEMIA</td>
      <td class="text-center" style="color:var(--crimson);">${totCases}</td>
      <td class="text-center font-mono">${safeRate(totCases, denom.admissions, 100)}</td>
      <td class="text-center font-mono">${safeRate(totCases, denom.patientDays, 1000)}</td>
      <td class="text-center">${totAlive}</td>
      <td class="text-center" style="color:var(--crimson);">${totDied}</td>
      <td class="text-center">${totAttr}</td>
      <td class="text-center font-mono">${overallMort}%</td>
    </tr>`;

  const llBody = getEl("mdro-bac-ll-tbody");
  if (!bsiRecs.length) {
    llBody.innerHTML = `<tr><td colspan="9" class="empty-state">No Healthcare-Associated MDRO Bacteraemia cases recorded for ${selectedYear}.</td></tr>`;
    return;
  }
  llBody.innerHTML = bsiRecs.map((r) => {
    const d = r.data || {};
    return `
      <tr>
        <td class="font-mono" style="font-weight:700;">${esc(r.ref)}</td>
        <td>${esc(r.facilityName)}</td>
        <td>${esc(d.specDate || r.date)}</td>
        <td style="font-weight:700;color:var(--crimson);">${esc(d.organism)}</td>
        <td>${esc(d.bsiSource || "Primary")}</td>
        <td>${esc(d.hcai)}</td>
        <td><span class="tag ${d.outcome === "Dead" ? "tag-crimson" : d.outcome === "Alive" ? "tag-emerald" : "tag-neutral"}">${esc(d.outcome || "NA")}</span></td>
        <td>${esc(d.deathRelated || "NO")}</td>
        <td class="text-right"><button type="button" class="btn btn-xs" data-bac-open="${esc(r.id)}">Update / Dossier</button></td>
      </tr>`;
  }).join("");

  llBody.querySelectorAll("[data-bac-open]").forEach((b) => {
    b.addEventListener("click", () => openMdroDossier(b.dataset.bacOpen));
  });
}

function collectMdroFormData() {
  const specDate = gv("mf-spec-date");
  const isoStatus = gv("mf-iso");
  const infType = isoStatus === "Coloniser" ? "NA" : gv("mf-inf");
  const org = gv("mf-org");
  const extraFields = {};
  document.querySelectorAll("#mf-extra-fields-grid .mf-extra-inp").forEach((el) => {
    extraFields[el.dataset.efKey] = sanitizeText(el.value, 1000);
  });

  return {
    patientName: sanitizeText(gv("mf-name"), 140),
    mrn: sanitizeText(gv("mf-mrn"), 60),
    icPassport: sanitizeText(gv("mf-ic"), 40),
    age: sanitizeText(gv("mf-age"), 20),
    gender: gv("mf-gender"),
    doa: gv("mf-doa"),
    wardAdmission: sanitizeText(gv("mf-ward-adm"), 80),
    department: gv("mf-dept"),
    diagnosisAdmission: sanitizeText(gv("mf-diag-adm"), 200),
    previousEncounter: gv("mf-prev") === "NO" ? "NO" : "YES",
    previousEncounterType: gv("mf-prev"),
    previousFacilityName: sanitizeText(gv("mf-prev-fac"), 140),
    previousDischargeDate: gv("mf-prev-dod"),
    surgicalHistory: gv("mf-surg"),
    indwellingDevice: !!getEl("mf-indwelling").checked,
    diagnosisSpecimen: sanitizeText(gv("mf-diag-spec"), 200),
    specDate,
    month: specDate ? (MDRO_DATA.MONTHS[new Date(specDate).getMonth()] || "Jan") : "Jan",
    specimen: gv("mf-specimen"),
    reportDate: gv("mf-rep-date") || specDate,
    wardSpecimen: sanitizeText(gv("mf-ward-spec") || gv("mf-ward-adm"), 80),
    organism: org,
    organismOther: org === "Others" ? sanitizeText(gv("mf-org-other"), 100) : "",
    isolateStatus: isoStatus,
    infectionType: infType,
    bsiSource: infType === "BSI" ? gv("mf-bsi-src") : "",
    hcai: gv("mf-hcai"),
    antibiotic1: gv("mf-abx1"),
    antibiotic2: gv("mf-abx2"),
    abxHistory: collectAbxHistory(),
    extraFields,
    outcome: infType === "BSI" ? gv("mf-outcome") : "NA",
    deathRelated: infType === "BSI" && gv("mf-outcome") === "Dead" ? gv("mf-death-rel") : "NO",
    outbreakFlag: !!getEl("mf-outbreak").checked
  };
}

async function prepareEncryptedMdroData(raw) {
  const out = { ...raw };
  if (editingRecord && !editingPiiRevealed) {
    const prev = editingRecord.data || {};
    if (prev.patientName && out.patientName === getMaskedField(prev.patientName, "name")) out.patientName = prev.patientName;
    if (prev.mrn && out.mrn === getMaskedField(prev.mrn, "id")) out.mrn = prev.mrn;
    if (prev.icPassport && out.icPassport === getMaskedField(prev.icPassport, "id")) out.icPassport = prev.icPassport;
  }
  return encryptPIIFields(out, MDRO_PII_DEFS);
}

function resetMdroForm() {
  editingRecord = null;
  editingPiiRevealed = false;
  activeDeviceDraftId = null;
  getEl("mdro-case-form").reset();
  const today = new Date().toISOString().slice(0, 10);
  setVal("mf-spec-date", today);
  setVal("mf-rep-date", today);
  populateFormFacilities();
  getEl("mf-abx-tbody").innerHTML = "";
  addAbxRow();
  getEl("mf-mykad-badge").classList.add("hidden");
  getEl("mf-rejection-banner").classList.add("hidden");
  getEl("mf-flag-banner").classList.add("hidden");
  getEl("mf-mode-tag").textContent = "New Case";
  getEl("mf-btn-dup").classList.add("hidden");
  getEl("mf-btn-delete").classList.add("hidden");
  evaluateMdroRules(false);
}

function hydrateMdroForm(d = {}, recMeta = null) {
  setVal("mf-name", recMeta ? getMaskedField(d.patientName, "name") : (d.patientName || ""));
  setVal("mf-mrn", recMeta ? getMaskedField(d.mrn, "id") : (d.mrn || ""));
  setVal("mf-ic", recMeta ? getMaskedField(d.icPassport, "id") : (d.icPassport || ""));
  setVal("mf-age", d.age || "");
  setVal("mf-gender", d.gender || "Male");
  setVal("mf-doa", d.doa || "");
  setVal("mf-ward-adm", d.wardAdmission || "");
  setVal("mf-dept", d.department || "Medical");
  setVal("mf-diag-adm", d.diagnosisAdmission || "");
  setVal("mf-prev", d.previousEncounterType || (d.previousEncounter === "YES" ? "OWN" : "NO"));
  setVal("mf-surg", d.surgicalHistory || "None");
  setVal("mf-prev-fac", d.previousFacilityName || "");
  setVal("mf-prev-dod", d.previousDischargeDate || "");
  getEl("mf-indwelling").checked = !!d.indwellingDevice;
  setVal("mf-spec-date", d.specDate || recMeta?.date || "");
  setVal("mf-rep-date", d.reportDate || d.specDate || "");
  setVal("mf-specimen", d.specimen || "Blood");
  setVal("mf-ward-spec", d.wardSpecimen || "");
  setVal("mf-org", d.organism || "MRSA");
  setVal("mf-org-other", d.organismOther || "");
  setVal("mf-iso", d.isolateStatus || "Infection");
  setVal("mf-inf", d.infectionType || "BSI");
  setVal("mf-bsi-src", d.bsiSource || "Primary");
  setVal("mf-diag-spec", d.diagnosisSpecimen || "");
  setVal("mf-hcai", d.hcai || "HA, Own Facility");
  setVal("mf-abx1", d.antibiotic1 || "None");
  setVal("mf-abx2", d.antibiotic2 || "None");
  setVal("mf-outcome", d.outcome || "NA");
  setVal("mf-death-rel", d.deathRelated || "NO");
  getEl("mf-outbreak").checked = !!d.outbreakFlag;

  Object.entries(d.extraFields || {}).forEach(([k, v]) => setVal(`mf-ef-${k}`, v));

  getEl("mf-abx-tbody").innerHTML = "";
  const abx = Array.isArray(d.abxHistory) && d.abxHistory.length ? d.abxHistory : [{}];
  abx.forEach((row) => addAbxRow(row));
  evaluateMdroRules(false);
}

function openMdroEditForm(recordId) {
  const rec = getMdroRecords().find((r) => r.id === recordId);
  if (!rec) return;
  resetMdroForm();
  editingRecord = rec;
  populateFormFacilities(rec.state, rec.facilityId);
  hydrateMdroForm(rec.data || {}, rec);
  getEl("mf-mode-tag").textContent = `${rec.ref} · ${LIFECYCLE_LABEL[rec.status] || rec.status}`;
  getEl("mf-btn-dup").classList.remove("hidden");
  getEl("mf-btn-delete").classList.toggle("hidden", !canDeleteRecord(rec, ctx.user));

  const rejEl = getEl("mf-rejection-banner");
  if (rec.status === "REJECTED" && rec.rejectionReason) {
    rejEl.classList.remove("hidden");
    rejEl.innerHTML = `<div><strong>Returned for Correction:</strong> ${esc(rec.rejectionReason)}</div>`;
  }
  const flgEl = getEl("mf-flag-banner");
  if (rec.isFlagged && (rec.flagReasons || []).length) {
    flgEl.classList.remove("hidden");
    flgEl.innerHTML = `<div><strong>Priority Flag Triggered:</strong> ${esc(rec.flagReasons.join(" · "))}</div>`;
  }
  closeDrawer("drawer-mdro-dossier");
  setMdroSubTab("form");
}

export async function resumeMdroDeviceDraft(draftId) {
  const item = await getDeviceDraft(draftId);
  if (!item || item.module !== "MDRO") return;
  const p = item.data || {};
  resetMdroForm();
  activeDeviceDraftId = item.id;
  populateFormFacilities(p.state || "", p.facilityId || "");
  hydrateMdroForm(p.raw || {}, null);
  getEl("mf-mode-tag").textContent = "Device Draft (Offline)";
  setMdroSubTab("form");
  showToast("Resumed encrypted MDRO draft from this device.", "info");
}

async function saveMdroDeviceDraft() {
  const raw = collectMdroFormData();
  const saved = await saveDeviceDraft({
    id: activeDeviceDraftId || undefined,
    module: "MDRO",
    ref: editingRecord?.ref || "MDRO-DRAFT",
    title: `MDRO Draft — ${raw.organism || "Case"} (${raw.specDate || ""})`,
    ownerUid: ctx.user.uid,
    program: resolveActiveProgram(),
    data: {
      state: gv("mf-state"),
      facilityId: gv("mf-facility"),
      raw
    }
  });
  activeDeviceDraftId = saved.id;
  await refreshOfflineBar();
  showToast("MDRO draft saved securely on this device (AES-GCM encrypted).", "ok");
}

async function persistMdroCase(asDraft = false) {
  if (!asDraft) {
    if (gv("mf-setting") === "Outpatient") return showToast("Excluded under MDRO Manual 2022: Emergency/Outpatient cases are not reportable.", "err");
    if (getEl("mf-noncontact-screen").checked) return showToast("Excluded under MDRO Manual 2022: Non-contact routine screening swabs are not reportable.", "err");
    if (gv("mf-iso") === "Contaminant") return showToast("Excluded under MDRO Manual 2022: Contaminant isolates are excluded.", "err");
  }

  const raw = collectMdroFormData();
  if (!raw.patientName || !raw.specDate) {
    return showToast("Patient Name and Specimen Date are required.", "warn");
  }

  if (!isOnline() && asDraft) {
    await saveMdroDeviceDraft();
    showToast("Offline detected — saved as encrypted Device Draft instead.", "warn");
    return;
  }

  const btn = getEl(asDraft ? "mf-btn-save-draft" : "mf-btn-submit");
  btn.disabled = true;

  try {
    const facId = gv("mf-facility");
    const facObj = (ctx.facilities || []).find((f) => f.id === facId);
    const encrypted = await prepareEncryptedMdroData(raw);
    const stages = await resolveStagesForFacility("MDRO", facObj);
    const wfs = await listWorkflows();
    const slaDue = new Date(Date.now() + (wfs.MDRO?.slaDays || 10) * 86400000).toISOString();
    const ref = editingRecord?.ref || `MDRO-${facObj?.code || "MOH"}-${raw.specDate.slice(0, 4)}-${String(getMdroRecords().length + 1).padStart(3, "0")}`;

    if (!isOnline()) {
      await queueOfflineAction({
        kind: editingRecord ? "RECORD_UPDATE" : "RECORD_CREATE",
        module: "MDRO",
        label: `MDRO ${ref} (${raw.organism})`,
        ownerUid: ctx.user.uid,
        payload: editingRecord
          ? {
              recordId: editingRecord.id,
              patch: { date: raw.specDate, status: "ACTIVE", stageIdx: 0, rejectionReason: "", data: encrypted },
              auditAction: "MDRO Submitted (Offline Queue)",
              remarks: `${raw.organism} (${raw.hcai})`
            }
          : {
              module: "MDRO",
              ref,
              date: raw.specDate,
              state: facObj?.state || gv("mf-state"),
              pkdId: facObj?.pkdId || "",
              facilityId: facObj?.id || facId,
              facilityName: facObj?.name || "",
              program: facObj?.program || resolveActiveProgram(),
              stages,
              stageIdx: 0,
              status: "ACTIVE",
              slaDueAt: slaDue,
              data: encrypted,
              initialRemarks: "Submitted offline to MDRO queue"
            }
      });
      if (activeDeviceDraftId) {
        await deleteDeviceDraft(activeDeviceDraftId);
        activeDeviceDraftId = null;
      }
      await refreshOfflineBar();
      resetMdroForm();
      setMdroSubTab("visual");
      showToast(`Offline: MDRO ${ref} queued encrypted for automatic sync.`, "warn");
      return;
    }

    let saved;
    if (editingRecord) {
      saved = await updateRecord(
        editingRecord.id,
        {
          date: raw.specDate,
          status: asDraft ? (editingRecord.status === "REJECTED" ? "REJECTED" : "DRAFT") : "ACTIVE",
          stageIdx: 0,
          rejectionReason: asDraft ? (editingRecord.rejectionReason || "") : "",
          slaDueAt: slaDue,
          data: encrypted
        },
        ctx.user,
        asDraft ? "Saved MDRO Draft" : "MDRO Case Submitted",
        `${raw.organism} (${raw.isolateStatus} · ${raw.infectionType})`
      );
    } else {
      saved = await createRecord({
        module: "MDRO",
        ref,
        date: raw.specDate,
        state: facObj?.state || gv("mf-state"),
        pkdId: facObj?.pkdId || "",
        facilityId: facObj?.id || facId,
        facilityName: facObj?.name || "",
        program: facObj?.program || resolveActiveProgram(),
        stages,
        stageIdx: 0,
        status: asDraft ? "DRAFT" : "ACTIVE",
        slaDueAt: slaDue,
        data: encrypted,
        initialRemarks: `${raw.organism} (${raw.isolateStatus} · ${raw.infectionType}) classified as ${raw.hcai}`
      }, ctx.user);
    }

    if (activeDeviceDraftId) {
      await deleteDeviceDraft(activeDeviceDraftId);
      activeDeviceDraftId = null;
      await refreshOfflineBar();
    }

    await ctx.refreshRecords();
    resetMdroForm();
    setMdroSubTab("visual");
    if (!asDraft) openMdroDossier(saved.id);
    showToast(asDraft ? `MDRO ${saved.ref} saved as editable Draft.` : `MDRO ${saved.ref} submitted for verification.`, "ok");
  } catch (err) {
    showToast(err?.message || "Failed to save MDRO case.", "err");
  } finally {
    btn.disabled = false;
  }
}

export function openMdroDossier(recordId) {
  const r = getMdroRecords().find((x) => x.id === recordId);
  if (!r) {
    showToast("MDRO case not found in your scope.", "err");
    return;
  }
  activeDrawerId = recordId;
  drawerPiiRevealed = false;
  drawerUnmasked = { patientName: "", mrn: "", icPassport: "" };
  renderDossierContent(r);
  openDrawer("drawer-mdro-dossier");
}

function renderDossierContent(r) {
  const d = r.data || {};
  const diff = computeDiffDays(d.doa, d.specDate || r.date);

  getEl("md-ref").textContent = r.ref;
  getEl("md-stage-tag").textContent = ["DRAFT", "REJECTED", "UNLOCKED"].includes(r.status) ? LIFECYCLE_LABEL[r.status] : (TIER_LABEL[getCurrentStage(r)] || r.status);
  getEl("md-outbreak-tag").classList.toggle("hidden", !d.outbreakFlag);
  getEl("md-title").textContent = `${d.organism || "MDRO"} — ${d.isolateStatus || ""} (${d.infectionType || "NA"})`;
  getEl("md-sub").textContent = `${r.facilityName} · ${d.department || "—"} (${d.wardSpecimen || d.wardAdmission || "—"}) · ${r.state}`;
  getEl("md-days-badge").textContent = `Interval: ${diff} Day${diff !== 1 ? "s" : ""} (${diff * 24}h)`;

  const flgEl = getEl("md-flag-alert");
  if (r.isFlagged && (r.flagReasons || []).length) {
    flgEl.classList.remove("hidden");
    flgEl.innerHTML = `<div><strong>Priority Flag Alert:</strong> ${esc(r.flagReasons.join(" · "))}</div>`;
  } else {
    flgEl.classList.add("hidden");
  }

  const rejEl = getEl("md-rej-alert");
  if (r.status === "REJECTED" && r.rejectionReason) {
    rejEl.classList.remove("hidden");
    rejEl.innerHTML = `<div><strong>Returned for Correction:</strong> ${esc(r.rejectionReason)}</div>`;
  } else {
    rejEl.classList.add("hidden");
  }

  const specX = diff === 0 ? 115 : diff === 1 ? 185 : Math.min(485, 255 + (diff - 2) * 30);
  getEl("md-timeline-svg").innerHTML = `
    <svg viewBox="0 0 540 100" style="width:100%;min-width:420px;height:auto;" xmlns="http://www.w3.org/2000/svg">
      <line x1="40" y1="54" x2="505" y2="54" stroke="#375166" stroke-width="4" stroke-linecap="round"/>
      <line x1="225" y1="20" x2="225" y2="86" stroke="#e0ad48" stroke-width="2" stroke-dasharray="4 3"/>
      <rect x="172" y="4" width="106" height="18" rx="4" fill="#e0ad48"/>
      <text x="225" y="16" text-anchor="middle" fill="#0b1116" font-size="9.5" font-weight="800">48H THRESHOLD</text>
      <circle cx="70" cy="54" r="7" fill="#1fb8c4"/>
      <text x="70" y="39" text-anchor="middle" fill="var(--text)" font-size="10" font-weight="800">DOA</text>
      <text x="70" y="76" text-anchor="middle" fill="var(--muted)" font-size="9" font-family="IBM Plex Mono">${esc(d.doa || "—")}</text>
      <line x1="77" y1="54" x2="${specX - 8}" y2="54" stroke="${diff >= 2 ? "#ef5a68" : "#2cc788"}" stroke-width="5"/>
      <circle cx="${specX}" cy="54" r="9" fill="${diff >= 2 ? "#ef5a68" : "#2cc788"}"/>
      <text x="${specX}" y="38" text-anchor="middle" fill="${diff >= 2 ? "#ef5a68" : "#2cc788"}" font-size="10" font-weight="800">SPECIMEN (+${diff}d)</text>
      <text x="${specX}" y="76" text-anchor="middle" fill="var(--muted)" font-size="9" font-family="IBM Plex Mono">${esc(d.specDate || r.date)}</text>
    </svg>`;

  getEl("md-class-note").innerHTML = `Classification: <strong style="color:var(--text);">${esc(d.hcai || "—")}</strong> · Specimen: <strong>${esc(d.specimen || "—")}</strong> · Prior Abx (3m): <strong>${esc([d.antibiotic1, d.antibiotic2].filter((x) => x && x !== "None").join(", ") || "None")}</strong>`;

  const pName = drawerPiiRevealed ? drawerUnmasked.patientName : getMaskedField(d.patientName, "name");
  const pMrn = drawerPiiRevealed ? drawerUnmasked.mrn : getMaskedField(d.mrn, "id");
  const pIc = drawerPiiRevealed ? drawerUnmasked.icPassport : getMaskedField(d.icPassport, "id");

  const pairs = [
    ["Patient Name (PII)", pName],
    ["MRN / RN (PII)", pMrn],
    ["IC / Passport (PII)", pIc],
    ["Age / Gender", `${d.age || "—"} yrs · ${d.gender || "—"}`],
    ["Organism", d.organism === "Others" ? (d.organismOther || "Others") : d.organism],
    ["Isolate & Infection", `${d.isolateStatus || "—"} · ${d.infectionType || "—"}${d.infectionType === "BSI" && d.bsiSource ? ` (${d.bsiSource})` : ""}`],
    ["Prior Encounter", `${d.previousEncounter || "NO"}${d.previousFacilityName ? ` (${d.previousFacilityName})` : ""}`],
    ["Surgical History", d.surgicalHistory || "None"],
    ["1-Month Outcome", `${d.outcome || "NA"}${d.outcome === "Dead" ? ` (Attr: ${d.deathRelated || "NO"})` : ""}`]
  ];

  getEl("md-clinical-grid").innerHTML = pairs.map(([k, v]) => `
    <div class="card-sub" style="padding:0.55rem 0.65rem;">
      <div class="lbl" style="margin:0;font-size:0.64rem;">${esc(k)}</div>
      <div style="font-size:0.8rem;font-weight:700;margin-top:0.15rem;word-break:break-word;">${esc(v || "—")}</div>
    </div>`).join("");

  const abxBox = getEl("md-abx-box");
  if (Array.isArray(d.abxHistory) && d.abxHistory.length) {
    abxBox.classList.remove("hidden");
    abxBox.innerHTML = `
      <div class="lbl" style="margin-bottom:0.4rem;color:var(--brass);">Antibiotic Exposure History (Last 3 Months)</div>
      <table class="tbl">
        <thead><tr><th>Agent</th><th>Group</th><th>Start Date</th><th>Days</th></tr></thead>
        <tbody>${d.abxHistory.map((a) => `<tr><td>${esc(a.agent || "—")}</td><td>${esc(a.group || "—")}</td><td class="font-mono">${esc(a.startDate || "—")}</td><td class="font-mono">${esc(a.durationDays || "—")}</td></tr>`).join("")}</tbody>
      </table>`;
  } else {
    abxBox.classList.add("hidden");
  }

  setVal("md-edit-outcome", d.outcome || "NA");
  setVal("md-edit-death-rel", d.deathRelated || "NO");

  const editable = canEditRecord(r, ctx.user);
  getEl("md-btn-edit-full").classList.toggle("hidden", !editable);
  const canUnlock = !editable && ["HQ", "JKN", "FACILITY_APPROVER"].includes(ctx.user.role) && (r.status === "ACTIVE" || r.status === "FINAL");
  getEl("md-btn-unlock").classList.toggle("hidden", !canUnlock);
  getEl("md-btn-delete").classList.toggle("hidden", !canDeleteRecord(r, ctx.user));
  getEl("md-btn-reveal-pii").classList.toggle("hidden", !(canViewUnmaskedPII(ctx.user) && !drawerPiiRevealed));

  const obBtn = getEl("md-btn-toggle-outbreak");
  obBtn.textContent = d.outbreakFlag ? "Clear Cluster Flag" : "Flag Cluster / Outbreak";
  obBtn.className = d.outbreakFlag ? "btn btn-sm" : "btn btn-danger btn-sm";

  const actionable = canActOnRecord(r, ctx.user);
  getEl("md-wf-box").classList.toggle("hidden", !actionable);
  setVal("md-wf-remarks", "");

  getEl("md-audit-list").innerHTML = (r.audit || []).map((a) => `
    <div class="card" style="padding:0.45rem 0.65rem;">
      <span class="font-mono" style="color:var(--dim);font-size:0.7rem;">${esc(formatDateTime(a.at))}</span> ·
      <strong>${esc(a.by)}</strong> — ${esc(a.action)}
      <span style="color:var(--muted);">(${esc(a.remarks || "—")})</span>
    </div>`).join("");
}

async function handleDrawerRevealPii() {
  const r = getMdroRecords().find((x) => x.id === activeDrawerId);
  if (!r || !canViewUnmaskedPII(ctx.user)) return;
  const dec = await decryptPIIFields(r.data || {}, ["patientName", "mrn", "icPassport"]);
  drawerUnmasked = {
    patientName: dec.patientName || "—",
    mrn: dec.mrn || "—",
    icPassport: dec.icPassport || "—"
  };
  drawerPiiRevealed = true;
  await logPiiReveal(r, ["patientName", "mrn", "icPassport"], ctx.user);
  renderDossierContent(r);
  showToast("Protected patient identifiers decrypted and recorded in audit trail.", "warn");
}

async function handleDrawerSaveOutcome() {
  const r = getMdroRecords().find((x) => x.id === activeDrawerId);
  if (!r) return;
  const outcome = gv("md-edit-outcome");
  const deathRelated = outcome === "Dead" ? gv("md-edit-death-rel") : "NO";
  try {
    const updated = await updateRecord(
      r.id,
      { data: { ...(r.data || {}), outcome, deathRelated } },
      ctx.user,
      "Updated 1-Month Outcome",
      `Outcome: ${outcome}${outcome === "Dead" ? ` · Attributable: ${deathRelated}` : ""}`
    );
    await ctx.refreshRecords();
    renderDossierContent(updated);
    showToast(`Updated 1-month outcome for ${r.ref}.`, "ok");
  } catch (err) {
    showToast(err?.message || "Failed to update outcome.", "err");
  }
}

async function handleDrawerToggleOutbreak() {
  const r = getMdroRecords().find((x) => x.id === activeDrawerId);
  if (!r) return;
  const nextFlag = !r.data?.outbreakFlag;
  try {
    const updated = await updateRecord(
      r.id,
      { data: { ...(r.data || {}), outbreakFlag: nextFlag } },
      ctx.user,
      nextFlag ? "Cluster / Outbreak Flagged" : "Cluster Flag Cleared",
      `${r.data?.organism || "MDRO"} in ${r.data?.department || "Ward"}`
    );
    await ctx.refreshRecords();
    renderDossierContent(updated);
    showToast(nextFlag ? "Case flagged for cluster investigation." : "Cluster flag cleared.", nextFlag ? "warn" : "ok");
  } catch (err) {
    showToast(err?.message || "Failed to update cluster flag.", "err");
  }
}

async function handleDrawerUnlock() {
  const r = getMdroRecords().find((x) => x.id === activeDrawerId);
  if (!r) return;
  const ok = await showConfirm({
    title: "Unlock MDRO Case?",
    message: `Reopen ${r.ref} for progressive amendment?`,
    confirmText: "Unlock Case",
    variant: "brass"
  });
  if (!ok) return;
  try {
    const updated = await unlockRecord(r.id, "Unlocked MDRO case for amendment", ctx.user);
    await ctx.refreshRecords();
    renderDossierContent(updated);
    showToast(`Case ${r.ref} unlocked for editing.`, "ok");
  } catch (err) {
    showToast(err?.message || "Unlock failed.", "err");
  }
}

async function handleDrawerDelete() {
  const r = getMdroRecords().find((x) => x.id === activeDrawerId);
  if (!r) return;
  const ok = await showConfirm({
    title: "Delete MDRO Case?",
    message: `Permanently delete ${r.ref}?`,
    confirmText: "Delete",
    variant: "danger"
  });
  if (!ok) return;
  try {
    await deleteRecord(r.id, ctx.user);
    closeDrawer("drawer-mdro-dossier");
    await ctx.refreshRecords();
    showToast(`Deleted ${r.ref}.`, "ok");
  } catch (err) {
    showToast(err?.message || "Delete failed.", "err");
  }
}

async function handleDrawerWorkflow(decision) {
  const r = getMdroRecords().find((x) => x.id === activeDrawerId);
  if (!r) return;
  try {
    const updated = await advanceWorkflow(r.id, decision, gv("md-wf-remarks").trim(), ctx.user);
    await ctx.refreshRecords();
    renderDossierContent(updated);
    showToast(decision === "APPROVE" ? `Case ${r.ref} approved and advanced.` : `Case ${r.ref} returned for revision.`, decision === "APPROVE" ? "ok" : "warn");
  } catch (err) {
    showToast(err?.message || "Workflow action failed.", "err");
  }
}

export function printMdroRecord(r, unmasked = null) {
  const d = r.data || {};
  const diff = computeDiffDays(d.doa, d.specDate || r.date);
  const pName = unmasked ? unmasked.patientName : getMaskedField(d.patientName, "name");
  const pMrn = unmasked ? unmasked.mrn : getMaskedField(d.mrn, "id");
  const pIc = unmasked ? unmasked.icPassport : getMaskedField(d.icPassport, "id");

  const header = buildOfficialPrintHeader(
    "MDRO SURVEILLANCE FORM (MDRO/MOH/2022/1)",
    "Infection Control Unit · Medical Development Division · Ministry of Health Malaysia",
    [
      ["Ref No", r.ref],
      ["Facility", `${r.facilityName} (${r.state})`],
      ["Workflow Stage", TIER_LABEL[getCurrentStage(r)] || r.status]
    ]
  );

  const row = (k, v) => `<tr><td style="padding:6px;border:1px solid #cbd5e1;font-weight:700;background:#f8fafc;width:34%;">${esc(k)}</td><td style="padding:6px;border:1px solid #cbd5e1;">${esc(v || "—")}</td></tr>`;

  const abxRows = Array.isArray(d.abxHistory) && d.abxHistory.length
    ? `<div style="font-size:9pt;font-weight:800;margin:8px 0 4px;">ANTIBIOTIC EXPOSURE HISTORY</div>
       <table style="width:100%;border-collapse:collapse;font-size:8.5pt;margin-bottom:10px;">
         <thead><tr style="background:#f1f5f9;"><th style="padding:5px;border:1px solid #cbd5e1;">Agent</th><th style="padding:5px;border:1px solid #cbd5e1;">Group</th><th style="padding:5px;border:1px solid #cbd5e1;">Start</th><th style="padding:5px;border:1px solid #cbd5e1;">Days</th></tr></thead>
         <tbody>${d.abxHistory.map((a) => `<tr><td style="padding:5px;border:1px solid #cbd5e1;">${esc(a.agent || "—")}</td><td style="padding:5px;border:1px solid #cbd5e1;">${esc(a.group || "—")}</td><td style="padding:5px;border:1px solid #cbd5e1;">${esc(a.startDate || "—")}</td><td style="padding:5px;border:1px solid #cbd5e1;">${esc(a.durationDays || "—")}</td></tr>`).join("")}</tbody>
       </table>`
    : "";

  const html = `
    ${header}
    <table style="width:100%;border-collapse:collapse;font-size:9.5pt;margin-bottom:12px;">
      ${row("A. Patient Name / MRN / IC (PII)", `${pName} · ${pMrn} · ${pIc}`)}
      ${row("Age / Gender", `${d.age || "—"} yrs · ${d.gender || "—"}`)}
      ${row("Date of Admission / Ward / Dept", `${d.doa || "—"} · ${d.wardAdmission || "—"} · ${d.department || "—"}`)}
      ${row("Diagnosis on Admission", d.diagnosisAdmission)}
      ${row("Previous Encounter (<12 Mo)", `${d.previousEncounter || "NO"}${d.previousFacilityName ? ` — ${d.previousFacilityName} (${d.previousDischargeDate || "—"})` : ""}`)}
      ${row("B. Specimen Date / Report Date / Interval", `${d.specDate || r.date} · Report: ${d.reportDate || "—"} (${diff} days post-DOA)`)}
      ${row("Specimen Type / Ward Taken", `${d.specimen || "—"} · ${d.wardSpecimen || "—"}`)}
      ${row("C. Organism Isolated", d.organism === "Others" ? (d.organismOther || "Others") : d.organism)}
      ${row("D–E. Isolate Status & Infection Type", `${d.isolateStatus || "—"} · ${d.infectionType || "—"}${d.infectionType === "BSI" ? ` (${d.bsiSource || "Primary"})` : ""}`)}
      ${row("F. HCAI Classification (Appendix 2)", d.hcai)}
      ${row("G. Antibiotic Exposure (Last 3 Mo)", [d.antibiotic1, d.antibiotic2].filter((x) => x && x !== "None").join(", ") || "None")}
      ${row("I. 1-Month Outcome (HA-MDRO BSI)", `${d.outcome || "NA"} · Attributable Death: ${d.deathRelated || "NO"}`)}
    </table>
    ${abxRows}
    <div style="font-size:9pt;font-weight:800;margin-bottom:4px;">AUDIT TRAIL &amp; VERIFICATION</div>
    <ul style="font-size:8.5pt;padding-left:18px;line-height:1.5;">
      ${(r.audit || []).map((a) => `<li><strong>${esc(formatDateTime(a.at))}</strong> · ${esc(a.by)} — ${esc(a.action)} (${esc(a.remarks || "—")})</li>`).join("")}
    </ul>`;
  printHtmlSheet(html);
}

async function handleBulkFileSelect(file) {
  if (!file) return;
  try {
    bulkValidatedRows = await parseAndValidateMdroExcel(file, ctx.facilities || [], activeTaxonomy?.lists || {});
    const okCount = bulkValidatedRows.filter((r) => r.valid).length;
    const errCount = bulkValidatedRows.length - okCount;
    getEl("mdro-bulk-preview").classList.remove("hidden");
    getEl("mdro-bulk-summary").innerHTML = `<span style="color:var(--emerald);">${okCount} valid row(s)</span> · <span style="color:var(--crimson);">${errCount} invalid/excluded row(s)</span>`;
    getEl("mdro-btn-commit-bulk").disabled = okCount === 0;
    getEl("mdro-bulk-tbody").innerHTML = bulkValidatedRows.map((b) => `
      <tr>
        <td class="font-mono">${b.rowNum}</td>
        <td><span class="tag ${b.valid ? "tag-emerald" : "tag-crimson"}">${b.valid ? "VALID" : "EXCLUDED"}</span></td>
        <td>${esc(b.normalized.facilityName || "—")}</td>
        <td style="font-weight:700;">${esc(b.normalized.organism)}</td>
        <td class="font-mono">${esc(b.normalized.specDate || "—")}</td>
        <td style="color:${b.valid ? "var(--emerald)" : "var(--crimson)"};">${b.valid ? (b.warnings.length ? esc(b.warnings.join("; ")) : "Ready for cloud import") : esc(b.errors.join("; "))}</td>
      </tr>`).join("");
  } catch (err) {
    showToast(err?.message || "Failed to parse Excel file.", "err");
  } finally {
    getEl("mdro-bulk-file").value = "";
  }
}

async function commitBulkRows() {
  const valid = bulkValidatedRows.filter((b) => b.valid);
  if (!valid.length) return;
  const targetStatus = gv("mdro-bulk-status") || "DRAFT";
  const btn = getEl("mdro-btn-commit-bulk");
  btn.disabled = true;
  btn.textContent = `Importing ${valid.length}...`;

  let imported = 0;
  try {
    for (const item of valid) {
      const n = item.normalized;
      const facObj = n.facilityObj;
      const stages = await resolveStagesForFacility("MDRO", facObj);
      const ref = `MDRO-${facObj?.code || "XLS"}-${(n.specDate || String(selectedYear)).slice(0, 4)}-${String(Date.now()).slice(-4)}${imported + 1}`;
      const { facilityObj: _unused, ...cleanData } = n;
      const encrypted = await encryptPIIFields(cleanData, MDRO_PII_DEFS);
      await createRecord({
        module: "MDRO",
        ref,
        date: n.specDate || new Date().toISOString().slice(0, 10),
        state: facObj?.state || n.state,
        pkdId: facObj?.pkdId || "",
        facilityId: facObj?.id || ctx.user.facilityId || "",
        facilityName: facObj?.name || n.facilityName,
        program: facObj?.program || resolveActiveProgram(),
        stages,
        stageIdx: 0,
        status: targetStatus,
        data: encrypted,
        initialRemarks: "Bulk imported via validated Excel line-listing"
      }, ctx.user);
      imported++;
    }
    bulkValidatedRows = [];
    getEl("mdro-bulk-preview").classList.add("hidden");
    await ctx.refreshRecords();
    setMdroSubTab("visual");
    showToast(`Imported ${imported} MDRO case(s) as ${targetStatus}.`, "ok");
  } catch (err) {
    showToast(err?.message || `Imported ${imported} row(s) before an error occurred.`, "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Import Valid Rows to Cloud";
  }
}

export async function initMdroModule(context) {
  ctx = context;
  ctx.container.innerHTML = buildShellHtml();

  await loadMdroTaxonomy();
  try {
    denominators = await listMdroDenominators(ctx.user);
  } catch {
    denominators = [];
  }

  ctx.container.querySelectorAll("[data-mdro-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.mdroTab === "form" && !editingRecord && !activeDeviceDraftId) resetMdroForm();
      setMdroSubTab(btn.dataset.mdroTab);
    });
  });

  getEl("mdro-year-filter").addEventListener("change", (e) => {
    selectedYear = parseInt(e.target.value, 10) || new Date().getFullYear();
    loadMonthDenominatorIntoInputs();
    renderMdroAll();
    renderRapidGrid();
  });

  getEl("mdro-dn-month").addEventListener("change", loadMonthDenominatorIntoInputs);
  getEl("mdro-btn-save-denom").addEventListener("click", handleSaveDenominator);
  getEl("mdro-btn-clear-cluster").addEventListener("click", () => {
    clusterDeptFilter = "";
    quickStatusFilter = "ALL";
    setVal("mdro-filter-org", "");
    setVal("mdro-filter-hcai", "");
    setVal("mdro-search", "");
    renderMdroAll();
  });

  ["mdro-filter-org", "mdro-filter-hcai", "mdro-search"].forEach((id) => {
    getEl(id).addEventListener("input", () => {
      renderVisualCards(getMdroRecords().filter((r) => getRecordYear(r) === Number(selectedYear)));
    });
  });

  getEl("mdro-btn-batch-clear").addEventListener("click", () => {
    selectedDraftIds.clear();
    document.querySelectorAll("#mdro-cards-grid .mdro-card-chk").forEach((c) => { c.checked = false; });
    updateMdroBatchBar();
  });
  getEl("mdro-btn-batch-submit").addEventListener("click", async () => {
    const ids = Array.from(selectedDraftIds);
    if (!ids.length) return;
    const ok = await showConfirm({
      title: "Batch Submit MDRO Drafts?",
      message: `Submit ${ids.length} selected MDRO draft(s) to the Approval Queue?`,
      confirmText: `Submit ${ids.length} Case(s)`,
      variant: "ok"
    });
    if (!ok) return;
    const res = await batchSubmitDrafts(ids, ctx.user);
    selectedDraftIds.clear();
    updateMdroBatchBar();
    await ctx.refreshRecords();
    showToast(`Submitted ${res.submitted} MDRO case(s)${res.skipped ? ` (${res.skipped} skipped)` : ""}.`, "ok");
  });

  const rapidBody = getEl("mdro-rapid-tbody");
  rapidBody.addEventListener("input", (e) => {
    const tr = e.target.closest("tr");
    if (tr) {
      tr.classList.add("row-dirty");
      tr.classList.remove("row-invalid");
      updateRapidDirtyCount();
    }
  });
  rapidBody.addEventListener("change", (e) => {
    const tr = e.target.closest("tr");
    if (!tr) return;
    tr.classList.add("row-dirty");
    if (e.target.classList.contains("rg-ic")) {
      const refD = tr.querySelector('[data-k="specDate"]')?.value || tr.querySelector('[data-k="doa"]')?.value || null;
      const mk = parseMyKad(e.target.value, refD);
      if (mk.valid) {
        const ageEl = tr.querySelector('[data-k="age"]');
        const genEl = tr.querySelector('[data-k="gender"]');
        if (ageEl) ageEl.value = String(mk.age);
        if (genEl) genEl.value = mk.gender;
      }
    }
    updateRapidDirtyCount();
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
    if (e.target.closest(".rg-rem-new")) {
      e.target.closest("tr")?.remove();
      updateRapidDirtyCount();
    }
  });

  getEl("mdro-rapid-add").addEventListener("click", () => {
    getEl("mdro-rapid-empty")?.remove();
    rapidBody.insertAdjacentHTML("afterbegin", buildRapidRowHtml(null));
    rapidBody.querySelector("tr input")?.focus();
    updateRapidDirtyCount();
  });
  getEl("mdro-rapid-save-draft").addEventListener("click", () => saveRapidGridRows(false));
  getEl("mdro-rapid-save-submit").addEventListener("click", () => saveRapidGridRows(true));

  getEl("mdro-btn-export-xlsx").addEventListener("click", () => {
    const yearRecs = getMdroRecords().filter((r) => getRecordYear(r) === Number(selectedYear));
    const denom = getAggregatedDenominators(selectedYear, 0);
    const mode = gv("mdro-export-mode") || "full";
    try {
      exportMdroWorkbook(yearRecs, denom.admissions, denom.patientDays, `${ctx.user.facilityName || ctx.user.state || "National"}_${selectedYear}`, mode);
      showToast(`MDRO Excel workbook (${mode}) exported.`, "ok");
    } catch (err) {
      showToast(err?.message || "Export failed.", "err");
    }
  });

  getEl("mf-state").addEventListener("change", () => filterMdroFormFacilities());
  getEl("mf-ic").addEventListener("blur", () => {
    const mk = parseMyKad(gv("mf-ic"), gv("mf-spec-date") || gv("mf-doa") || null);
    getEl("mf-mykad-badge").classList.toggle("hidden", !mk.valid);
    if (mk.valid) {
      setVal("mf-age", String(mk.age));
      setVal("mf-gender", mk.gender);
    }
  });
  ["mf-setting", "mf-noncontact-screen", "mf-indwelling", "mf-doa", "mf-spec-date", "mf-prev", "mf-surg", "mf-org", "mf-iso", "mf-inf"].forEach((id) => {
    getEl(id).addEventListener("change", () => evaluateMdroRules(true));
  });
  getEl("mf-btn-add-abx").addEventListener("click", () => addAbxRow());
  getEl("mf-btn-save-device").addEventListener("click", saveMdroDeviceDraft);
  getEl("mf-btn-save-draft").addEventListener("click", () => persistMdroCase(true));
  getEl("mf-btn-reset").addEventListener("click", () => {
    resetMdroForm();
    showToast("MDRO form reset for new case.", "info");
  });
  getEl("mf-btn-dup").addEventListener("click", () => {
    if (!editingRecord) return;
    const d = { ...(editingRecord.data || {}), patientName: "", mrn: "", icPassport: "", age: "" };
    const st = editingRecord.state;
    const fid = editingRecord.facilityId;
    resetMdroForm();
    populateFormFacilities(st, fid);
    hydrateMdroForm(d, null);
    showToast("Duplicated case context as new draft (patient PII cleared).", "info");
  });
  getEl("mf-btn-delete").addEventListener("click", async () => {
    if (!editingRecord) return;
    const ok = await showConfirm({
      title: "Delete MDRO Case?",
      message: `Permanently delete ${editingRecord.ref}?`,
      confirmText: "Delete",
      variant: "danger"
    });
    if (!ok) return;
    await deleteRecord(editingRecord.id, ctx.user);
    await ctx.refreshRecords();
    resetMdroForm();
    setMdroSubTab("visual");
    showToast("MDRO case deleted.", "ok");
  });
  getEl("mf-btn-cancel").addEventListener("click", () => setMdroSubTab("visual"));
  getEl("mdro-case-form").addEventListener("submit", (e) => {
    e.preventDefault();
    persistMdroCase(false);
  });

  getEl("mdro-btn-dl-template").addEventListener("click", () => {
    try {
      downloadMdroExcelTemplate(ctx.user.facilityName || "Hospital Sungai Buloh", ctx.user.state || "Selangor", activeTaxonomy?.lists || {});
      showToast("Official 2-sheet MDRO Excel template downloaded.", "ok");
    } catch (err) {
      showToast(err?.message || "Download failed.", "err");
    }
  });
  const dz = getEl("mdro-bulk-dropzone");
  ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("dragover"); }));
  ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("dragover"); }));
  dz.addEventListener("drop", (e) => {
    if (e.dataTransfer.files[0]) handleBulkFileSelect(e.dataTransfer.files[0]);
  });
  getEl("mdro-bulk-file").addEventListener("change", (e) => handleBulkFileSelect(e.target.files[0]));
  getEl("mdro-btn-commit-bulk").addEventListener("click", commitBulkRows);

  getEl("md-btn-close").addEventListener("click", () => closeDrawer("drawer-mdro-dossier"));
  getEl("drawer-mdro-dossier").addEventListener("click", (e) => {
    if (e.target.id === "drawer-mdro-dossier") closeDrawer("drawer-mdro-dossier");
  });
  getEl("md-btn-edit-full").addEventListener("click", () => openMdroEditForm(activeDrawerId));
  getEl("md-btn-unlock").addEventListener("click", handleDrawerUnlock);
  getEl("md-btn-delete").addEventListener("click", handleDrawerDelete);
  getEl("md-btn-reveal-pii").addEventListener("click", handleDrawerRevealPii);
  getEl("md-btn-save-outcome").addEventListener("click", handleDrawerSaveOutcome);
  getEl("md-btn-toggle-outbreak").addEventListener("click", handleDrawerToggleOutbreak);
  getEl("md-btn-wf-approve").addEventListener("click", () => handleDrawerWorkflow("APPROVE"));
  getEl("md-btn-wf-reject").addEventListener("click", () => handleDrawerWorkflow("REJECT"));
  getEl("md-btn-print").addEventListener("click", () => {
    const r = getMdroRecords().find((x) => x.id === activeDrawerId);
    if (r) printMdroRecord(r, drawerPiiRevealed ? drawerUnmasked : null);
  });

  resetMdroForm();
  loadMonthDenominatorIntoInputs();
  renderMdroAll();
}
