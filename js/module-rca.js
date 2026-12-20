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
  TIER_LABEL,
  LIFECYCLE_LABEL,
  hashRcaRowPassword
} from "../api/security.js";
import {
  STATES,
  IR_DATA,
  RCA_DATA
} from "./master-data.js";
import {
  showToast,
  showConfirm,
  openModal,
  closeModal,
  createSignaturePad,
  printHtmlSheet,
  buildOfficialPrintHeader,
  formatDateTime,
  getActiveProgramFilter,
  refreshOfflineBar
} from "./auth-guard.js";

const RCA_PII_DEFS = [{ key: "patientRN", kind: "id" }];

let ctx = null;
let activeRecord = null;
let activeDeviceDraftId = null;
let activeTaxonomy = null;
let activePiiRevealed = false;
let revealedPatientRn = "";
let inheritedEncryptedRn = null;
let leadSigPad = null;
let verifySigPad = null;
let seqCounter = 0;
let causCounter = 0;
let actCounter = 0;
let lockTargetRowId = null;
let quickFilter = "ALL";
const selectedDraftIds = new Set();

let rcaState = {
  stage: 0,
  rowLockHash: null,
  signatures: {}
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

function resolveActiveProgram(explicitProgram = "") {
  if (explicitProgram && explicitProgram !== "ALL") return explicitProgram;
  if (activeRecord?.program && activeRecord.program !== "ALL") return activeRecord.program;
  const facId = gv("rca-facility");
  const facObj = (ctx?.facilities || []).find((f) => f.id === facId);
  const topProg = getActiveProgramFilter();
  if (topProg && topProg !== "ALL") return topProg;
  return facObj?.program || ctx?.user?.program || "Medical Programme";
}

function getActiveCategories() {
  const src = activeTaxonomy?.lists?.categories;
  if (!Array.isArray(src) || !src.length) {
    return RCA_DATA.CF_CATEGORIES.map((c) => ({
      ...c,
      items: c.items.map((label) => ({ label, active: true }))
    }));
  }
  return RCA_DATA.CF_CATEGORIES.map((defCat) => {
    const match = src.find((c) => Number(c.id) === Number(defCat.id));
    if (!match) {
      return { ...defCat, items: defCat.items.map((label) => ({ label, active: true })) };
    }
    const normItems = (Array.isArray(match.items) ? match.items : defCat.items)
      .map((it) => (typeof it === "string" ? { label: it, active: true } : { label: it.label || "", active: it.active !== false }))
      .filter((it) => it.label && it.active !== false);
    return {
      ...defCat,
      name: match.name || defCat.name,
      short: match.short || defCat.short,
      color: match.color || defCat.color,
      bg: match.bg || defCat.bg,
      items: normItems
    };
  });
}

function buildShellHtml() {
  return `
    <div class="page-head">
      <div>
        <div class="page-eyebrow" style="color:var(--brass);">Patient Safety · London Protocol Investigation</div>
        <h1 class="page-title">Root Cause Analysis &amp; Action (RCA²)</h1>
        <p class="page-desc">Structured systemic investigation with editable CMS London Protocol factors, progressive cloud &amp; offline drafts, live Fishbone Diagram, 5 Rules of Causation, and SHA-256 progress locks.</p>
      </div>
      <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
        <div class="seg-tabs">
          <button type="button" class="seg-tab active" data-rca-tab="list">RCA² Register</button>
          <button type="button" class="seg-tab" data-rca-tab="form">+ New RCA² Report</button>
        </div>
      </div>
    </div>

    <div id="rca-pane-list" class="view-pane active" style="display:flex;flex-direction:column;gap:0.9rem;">
      <div id="rca-summary-strip" class="kpi-grid"></div>

      <div class="card">
        <div class="card-header">
          <span class="card-title" style="color:var(--brass);">RCA² Investigation Register</span>
          <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
            <input type="text" id="rca-search" class="inp" placeholder="Search RCA ref, IR ref, facility..." style="width:14rem;padding:0.34rem 0.6rem;font-size:0.78rem;">
            <select id="rca-filter-status" class="inp" style="width:auto;padding:0.34rem 0.6rem;font-size:0.78rem;">
              <option value="">All Lifecycle States</option>
              <option value="DRAFT">Draft (Editable)</option>
              <option value="REJECTED">Returned</option>
              <option value="UNLOCKED">Unlocked</option>
              <option value="ACTIVE">In Review</option>
              <option value="FINAL">Finalized</option>
            </select>
          </div>
        </div>
        <div class="tbl-wrap">
          <table class="tbl">
            <thead>
              <tr>
                <th style="width:2.2rem;" class="text-center"><input type="checkbox" id="rca-chk-all" title="Select editable drafts"></th>
                <th>RCA Ref No.</th>
                <th>Linked IR Ref</th>
                <th>Facility &amp; State</th>
                <th>Incident Type</th>
                <th>Action Plan</th>
                <th>Stage / Status</th>
                <th class="text-right">Actions</th>
              </tr>
            </thead>
            <tbody id="rca-register-tbody"></tbody>
          </table>
        </div>
      </div>

      <div id="rca-batch-bar" class="batch-bar hidden">
        <div style="font-size:0.82rem;font-weight:700;"><span id="rca-batch-count">0</span> editable RCA² draft(s) selected</div>
        <div style="display:flex;gap:0.45rem;">
          <button type="button" id="rca-btn-batch-clear" class="btn btn-sm">Clear</button>
          <button type="button" id="rca-btn-batch-submit" class="btn btn-ok btn-sm">Submit Selected to Approval Queue</button>
        </div>
      </div>
    </div>

    <div id="rca-pane-form" class="view-pane">
      <div id="rca-form-root" style="display:flex;flex-direction:column;gap:0.85rem;">
        <div class="card card-pad" style="border-top:3px solid var(--brass);display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap;">
          <div>
            <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
              <span class="tag tag-brass">CONFIDENTIAL · RCA² REPORT</span>
              <span id="rca-mode-tag" class="tag tag-accent">New Investigation</span>
              <span id="rca-prog-tag" class="tag tag-violet">Medical Programme</span>
              <span class="font-mono" style="font-size:0.78rem;font-weight:700;color:var(--brass);" id="rca-hdr-ref">Ref: —</span>
              <span class="font-mono" style="font-size:0.76rem;color:var(--muted);" id="rca-hdr-ir">IR: —</span>
            </div>
            <h2 class="font-display" style="font-size:1.15rem;font-weight:800;margin-top:0.35rem;">Root Cause Analysis &amp; Action Report (RCA²)</h2>
          </div>
          <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;">
            <button type="button" id="rca-btn-save-device" class="btn btn-sm">Save on Device</button>
            <button type="button" id="rca-btn-save-draft" class="btn btn-ok btn-sm">Save Cloud Draft</button>
            <button type="button" id="rca-btn-save-progress" class="btn btn-ok btn-sm hidden">Save Action Progress</button>
            <button type="button" id="rca-btn-unlock" class="btn btn-brass btn-sm hidden">Unlock for Amendment</button>
            <button type="button" id="rca-btn-reveal-pii" class="btn btn-brass btn-sm hidden">Reveal Patient RN</button>
            <button type="button" id="rca-btn-delete" class="btn btn-danger btn-sm hidden">Delete</button>
            <button type="button" id="rca-btn-print" class="btn btn-sm">Print A4 PDF</button>
            <button type="button" id="rca-btn-reset" class="btn btn-sm">New / Reset</button>
          </div>
        </div>

        <div id="rca-rejection-banner" class="alert danger hidden"></div>
        <div id="rca-flag-banner" class="alert warn hidden"></div>

        <div class="progress-steps">
          <div class="prog-step active" id="rca-prog-1"><span class="sn">1</span>Cover</div>
          <div class="prog-step" id="rca-prog-2"><span class="sn">2</span>Summary</div>
          <div class="prog-step" id="rca-prog-3"><span class="sn">3</span>Sequence</div>
          <div class="prog-step" id="rca-prog-4"><span class="sn">4</span>Fishbone</div>
          <div class="prog-step" id="rca-prog-5"><span class="sn">5</span>Factors</div>
          <div class="prog-step" id="rca-prog-6"><span class="sn">6</span>Root Cause</div>
          <div class="prog-step" id="rca-prog-7"><span class="sn">7</span>Action Plan</div>
          <div class="prog-step" id="rca-prog-8"><span class="sn">✓</span>Finalized</div>
        </div>

        <div class="section-band brass">
          <h2>Sections 1–4 — Cover Page &amp; Investigation Team</h2>
          <span class="tag tag-brass">COVER</span>
        </div>

        <div class="card card-pad" id="rca-card-cover">
          <div class="form-grid cols-3">
            <div>
              <label class="lbl req" for="rca-state">State</label>
              <select id="rca-state" class="inp" required></select>
            </div>
            <div>
              <label class="lbl req" for="rca-facility">Hospital / Facility</label>
              <select id="rca-facility" class="inp" required></select>
            </div>
            <div>
              <label class="lbl req" for="rca-ref-no">RCA Reference No.</label>
              <input type="text" id="rca-ref-no" class="inp font-mono" placeholder="e.g. RCA-HSB-122026-001">
            </div>
          </div>
          <div class="form-grid cols-4" style="margin-top:0.85rem;">
            <div>
              <label class="lbl" for="rca-ir-ref">Linked IR Reference No.</label>
              <input type="text" id="rca-ir-ref" class="inp font-mono" placeholder="e.g. HSB-122026-001">
            </div>
            <div>
              <label class="lbl" for="rca-patient-rn">Patient RN (Encrypted PII)</label>
              <input type="text" id="rca-patient-rn" class="inp font-mono" placeholder="e.g. RN-884120">
            </div>
            <div>
              <label class="lbl req" for="rca-incident-date">Date of Incident</label>
              <input type="date" id="rca-incident-date" class="inp">
            </div>
            <div>
              <label class="lbl" for="rca-start-date">Date RCA Initiated</label>
              <input type="date" id="rca-start-date" class="inp">
            </div>
          </div>
          <div style="margin-top:0.85rem;">
            <label class="lbl req" for="rca-incident-type">Incident Type / Category</label>
            <input type="text" id="rca-incident-type" class="inp" placeholder="e.g. Patient fall in the facility; Medication error">
          </div>
        </div>

        <div id="rca-extra-fields-card" class="card card-pad hidden">
          <div class="lbl" style="color:var(--violet);margin-bottom:0.6rem;">Programme-Specific Additional Fields (Configured in CMS)</div>
          <div id="rca-extra-fields-grid" class="form-grid cols-2"></div>
        </div>

        <div class="card card-pad" id="rca-card-team">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.6rem;">
            <span class="lbl" style="margin:0;color:var(--brass);">Investigation Team</span>
            <button type="button" id="rca-btn-add-team" class="btn btn-xs">+ Add Member</button>
          </div>
          <div class="tbl-wrap">
            <table class="edit-tbl">
              <thead>
                <tr>
                  <th style="width:45%;">Name</th>
                  <th>Designation / Role</th>
                  <th style="width:2.5rem;"></th>
                </tr>
              </thead>
              <tbody id="rca-team-tbody"></tbody>
            </table>
          </div>
        </div>

        <div class="section-band brass">
          <h2>Section 5 — Summary of the Incident</h2>
          <span class="tag tag-brass">STEP 1</span>
        </div>
        <div class="card card-pad" id="rca-card-summary">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.35rem;">
            <label class="lbl req" for="rca-summary" style="margin:0;">Concise Factual Incident Summary</label>
            <span id="rca-summary-wc" class="font-mono" style="font-size:0.72rem;color:var(--dim);">0 words (recommended ≥ 30)</span>
          </div>
          <textarea id="rca-summary" class="inp" rows="5" placeholder="Provide a concise factual clinical summary of the incident and outcome..."></textarea>
        </div>

        <div class="section-band brass">
          <h2>Section 6 — Sequence of Events</h2>
          <span class="tag tag-brass">STEP 2</span>
        </div>
        <div class="card card-pad" id="rca-card-sequence">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.6rem;">
            <span class="hint" style="margin:0;">Record critical chronological steps leading to the incident.</span>
            <button type="button" id="rca-btn-add-seq" class="btn btn-xs">+ Add Event Row</button>
          </div>
          <div class="tbl-wrap">
            <table class="edit-tbl">
              <thead>
                <tr>
                  <th style="width:2rem;">#</th>
                  <th style="width:8.2rem;">Date</th>
                  <th style="width:6.2rem;">Time</th>
                  <th style="width:8.5rem;">Location</th>
                  <th>Event Description</th>
                  <th style="width:8.5rem;">Key Person</th>
                  <th style="width:10rem;">What Went Wrong?</th>
                  <th style="width:2.2rem;"></th>
                </tr>
              </thead>
              <tbody id="rca-seq-tbody"></tbody>
            </table>
          </div>
        </div>

        <div class="section-band violet">
          <h2>Section 7 — Live Fishbone Diagram (London Protocol)</h2>
          <span class="tag tag-violet">AUTO-UPDATED</span>
        </div>
        <div class="card card-pad" id="rca-card-fishbone">
          <div class="fishbone-wrap">
            <svg id="rca-fishbone-svg" class="fishbone-svg" xmlns="http://www.w3.org/2000/svg"></svg>
          </div>
          <div id="rca-fishbone-chips" class="fishbone-chips"></div>
        </div>

        <div class="section-band brass">
          <h2>Section 8 — Contributing Factors (CMS Editable London Protocol)</h2>
          <span class="tag tag-brass">STEP 3</span>
        </div>
        <div id="rca-cf-root"></div>

        <div class="section-band">
          <h2>Section 9 — Root Cause Chain (5 Rules of Causation)</h2>
          <span class="tag tag-accent">CAUSATION</span>
        </div>
        <div class="card card-pad" id="rca-card-causation">
          <div class="alert" style="margin-bottom:0.75rem;font-size:0.74rem;">
            <div>
              <strong>5 Rules of Causation:</strong> (1) Show clear cause-and-effect · (2) Avoid vague labels ("carelessness") · (3) Never stop at human error — find systemic reasons · (4) Never stop at procedural violations — identify why · (5) Failure to act is causal only with a pre-existing duty to act.
            </div>
          </div>
          <div style="display:flex;justify-content:flex-end;margin-bottom:0.5rem;">
            <button type="button" id="rca-btn-add-caus" class="btn btn-xs">+ Add Causation Chain</button>
          </div>
          <div class="tbl-wrap">
            <table class="edit-tbl">
              <thead>
                <tr>
                  <th style="width:2rem;">#</th>
                  <th style="width:30%;">Cause / Root Cause</th>
                  <th class="chain-arrow-cell">→</th>
                  <th style="width:30%;">Immediate Effect</th>
                  <th class="chain-arrow-cell">→</th>
                  <th>Resulting Event / Incident</th>
                  <th style="width:2.2rem;"></th>
                </tr>
              </thead>
              <tbody id="rca-caus-tbody"></tbody>
            </table>
          </div>
        </div>

        <div class="section-band">
          <h2>Section 10 — Root Cause Summary (Optional)</h2>
          <span class="tag tag-neutral">OPTIONAL</span>
        </div>
        <div class="card card-pad" id="rca-card-rc-opt">
          <div class="rc-summary-box">
            <label class="lbl" for="rca-rc-1">Factor 1 — Root Cause Statement</label>
            <textarea id="rca-rc-1" class="inp" rows="2" placeholder="Concise root cause statement 1..."></textarea>
          </div>
          <div class="rc-summary-box">
            <label class="lbl" for="rca-rc-2">Factor 2 — Root Cause Statement</label>
            <textarea id="rca-rc-2" class="inp" rows="2" placeholder="Concise root cause statement 2..."></textarea>
          </div>
          <div class="rc-summary-box" style="margin-bottom:0;">
            <label class="lbl" for="rca-rc-3">Factor 3 — Root Cause Statement</label>
            <textarea id="rca-rc-3" class="inp" rows="2" placeholder="Concise root cause statement 3..."></textarea>
          </div>
        </div>

        <div class="section-band emerald">
          <h2>Section 11 — Action Plan &amp; Hierarchy of Effectiveness</h2>
          <span class="tag tag-emerald">MANDATORY ≥ 1 STRONG / INTERMEDIATE</span>
        </div>
        <div class="card card-pad" id="rca-card-action">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.75rem;flex-wrap:wrap;margin-bottom:0.65rem;">
            <div style="font-size:0.76rem;color:var(--muted);">
              <strong style="color:var(--emerald);">Strong</strong> (eliminates hazard) ·
              <strong style="color:var(--accent);">Intermediate</strong> (reduces likelihood) ·
              <strong style="color:var(--brass);">Weak</strong> (supports stronger actions). Use row lock (🔒) to protect verified Evidence &amp; Status.
            </div>
            <button type="button" id="rca-btn-add-act" class="btn btn-xs">+ Add Action Row</button>
          </div>
          <div class="tbl-wrap">
            <table class="edit-tbl">
              <thead>
                <tr>
                  <th style="width:2rem;">#</th>
                  <th style="width:17%;">Root Cause Addressed</th>
                  <th style="width:20%;">Action Plan Description</th>
                  <th style="width:7.2rem;">Hierarchy</th>
                  <th style="width:14%;">Person Responsible</th>
                  <th style="width:16%;">Evidence / Progress</th>
                  <th style="width:7.6rem;">Target Date</th>
                  <th style="width:7.2rem;">Status</th>
                  <th style="width:4.4rem;text-align:center;">Lock</th>
                </tr>
              </thead>
              <tbody id="rca-act-tbody"></tbody>
            </table>
          </div>
        </div>

        <div class="section-band brass">
          <h2>Section 12 — Digital Signatures &amp; Verification</h2>
          <span class="tag tag-brass">SIGN-OFF</span>
        </div>
        <div class="card card-pad" id="rca-card-signatures">
          <div class="form-grid cols-2">
            <div>
              <label class="lbl" style="color:var(--brass);">Reported By — RCA² Team Leader / Coordinator</label>
              <div id="rca-lead-cta">
                <p class="hint" style="margin-bottom:0.6rem;">Save progressively as a Cloud Draft or offline Device Draft anytime. Ensure at least one Strong or Intermediate action is recorded before signing.</p>
                <button type="button" id="rca-btn-open-lead-sign" class="btn btn-brass btn-block">Sign &amp; Submit as Team Leader</button>
              </div>
              <div id="rca-lead-sig-display" class="sig-verified hidden">
                <strong>Signed by Team Leader</strong>
                <div id="rca-lead-sig-info" style="margin-top:0.25rem;"></div>
                <img id="rca-lead-sig-img" alt="Team Leader signature" class="hidden">
              </div>
            </div>

            <div id="rca-verify-col" class="hidden">
              <label class="lbl" style="color:var(--accent);">Verified By — Quality Manager / Hospital Director</label>
              <div id="rca-verify-cta">
                <p class="hint" style="margin-bottom:0.6rem;">Verify clinical completeness and action strength before advancing to State / HQ review.</p>
                <button type="button" id="rca-btn-open-verify-sign" class="btn btn-primary btn-block">Verify &amp; Advance RCA² Report</button>
              </div>
              <div id="rca-verify-sig-display" class="sig-verified hidden">
                <strong>Verified by Quality Manager / Director</strong>
                <div id="rca-verify-sig-info" style="margin-top:0.25rem;"></div>
                <img id="rca-verify-sig-img" alt="Verifier signature" class="hidden">
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div id="modal-rca-row-lock" class="modal-bg">
      <div class="modal-box" style="max-width:25rem;">
        <div class="modal-head">
          <h3 id="rca-rl-title" class="font-display" style="font-size:1rem;font-weight:800;">Lock Action Row</h3>
          <button type="button" class="btn btn-xs" data-rca-close="modal-rca-row-lock">✕</button>
        </div>
        <p id="rca-rl-desc" class="page-desc" style="margin-bottom:0.8rem;"></p>
        <div>
          <label class="lbl req" id="rca-rl-lbl" for="rca-rl-pw">Row-Lock Password</label>
          <input type="password" id="rca-rl-pw" class="inp" placeholder="Enter password">
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-sm" data-rca-close="modal-rca-row-lock">Cancel</button>
          <button type="button" id="rca-rl-confirm" class="btn btn-brass btn-sm">Confirm</button>
        </div>
      </div>
    </div>

    <div id="modal-rca-lead-sign" class="modal-bg">
      <div class="modal-box">
        <div class="modal-head">
          <h3 class="font-display" style="font-size:1rem;font-weight:800;">Team Leader Signature — RCA²</h3>
          <button type="button" class="btn btn-xs" data-rca-close="modal-rca-lead-sign">✕</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:0.8rem;">
          <div>
            <label class="lbl req" for="rca-sign-lead-name">Full Name</label>
            <input type="text" id="rca-sign-lead-name" class="inp" placeholder="Team Leader full name">
          </div>
          <div>
            <label class="lbl req" for="rca-sign-lead-desig">Designation</label>
            <input type="text" id="rca-sign-lead-desig" class="inp" placeholder="e.g. Specialist, Medical Department">
          </div>
          <div>
            <label class="lbl req">Draw Signature</label>
            <div class="sig-box">
              <div class="sig-canvas-wrap"><canvas id="rca-lead-canvas" class="sig-canvas"></canvas></div>
              <div style="margin-top:0.45rem;display:flex;justify-content:flex-end;">
                <button type="button" id="rca-lead-clear" class="btn btn-xs">Clear</button>
              </div>
            </div>
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-sm" data-rca-close="modal-rca-lead-sign">Cancel</button>
          <button type="button" id="rca-lead-confirm" class="btn btn-brass btn-sm">Sign &amp; Submit RCA²</button>
        </div>
      </div>
    </div>

    <div id="modal-rca-verify-sign" class="modal-bg">
      <div class="modal-box">
        <div class="modal-head">
          <h3 class="font-display" style="font-size:1rem;font-weight:800;">Quality Manager / Director Verification</h3>
          <button type="button" class="btn btn-xs" data-rca-close="modal-rca-verify-sign">✕</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:0.8rem;">
          <div>
            <label class="lbl req" for="rca-sign-ver-name">Full Name</label>
            <input type="text" id="rca-sign-ver-name" class="inp" placeholder="Verifier full name">
          </div>
          <div>
            <label class="lbl req" for="rca-sign-ver-desig">Designation</label>
            <input type="text" id="rca-sign-ver-desig" class="inp" placeholder="e.g. Quality Manager / Hospital Director">
          </div>
          <div>
            <label class="lbl req">Draw Signature</label>
            <div class="sig-box">
              <div class="sig-canvas-wrap"><canvas id="rca-verify-canvas" class="sig-canvas"></canvas></div>
              <div style="margin-top:0.45rem;display:flex;justify-content:flex-end;">
                <button type="button" id="rca-verify-clear" class="btn btn-xs">Clear</button>
              </div>
            </div>
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-sm" data-rca-close="modal-rca-verify-sign">Cancel</button>
          <button type="button" id="rca-verify-confirm" class="btn btn-primary btn-sm">Verify &amp; Finalize</button>
        </div>
      </div>
    </div>
  `;
}

async function loadAndRenderTaxonomy(programName) {
  const prog = resolveActiveProgram(programName);
  activeTaxonomy = await getTaxonomy("RCA", prog);
  const tagEl = getEl("rca-prog-tag");
  if (tagEl) tagEl.textContent = prog;

  buildContributingFactorsUi();

  const extraFields = Array.isArray(activeTaxonomy?.extraFields) ? activeTaxonomy.extraFields : [];
  const extraCard = getEl("rca-extra-fields-card");
  const extraGrid = getEl("rca-extra-fields-grid");
  if (!extraFields.length) {
    extraCard.classList.add("hidden");
    extraGrid.innerHTML = "";
  } else {
    extraCard.classList.remove("hidden");
    extraGrid.innerHTML = extraFields.map((ef) => {
      const k = esc(ef.key);
      const lbl = esc(ef.label || ef.key);
      if (ef.type === "select") {
        const opts = (Array.isArray(ef.options) ? ef.options : String(ef.options || "").split(",")).map((s) => s.trim()).filter(Boolean);
        return `<div><label class="lbl ${ef.required ? "req" : ""}" for="rca-ef-${k}">${lbl}</label><select id="rca-ef-${k}" class="inp rca-extra-inp" data-ef-key="${k}"><option value="">Select...</option>${opts.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}</select></div>`;
      }
      if (ef.type === "textarea") {
        return `<div class="span-2"><label class="lbl ${ef.required ? "req" : ""}" for="rca-ef-${k}">${lbl}</label><textarea id="rca-ef-${k}" class="inp rca-extra-inp" data-ef-key="${k}" rows="2"></textarea></div>`;
      }
      const itype = ef.type === "number" ? "number" : ef.type === "date" ? "date" : "text";
      return `<div><label class="lbl ${ef.required ? "req" : ""}" for="rca-ef-${k}">${lbl}</label><input type="${itype}" id="rca-ef-${k}" class="inp rca-extra-inp" data-ef-key="${k}" placeholder="${esc(ef.placeholder || "")}"></div>`;
    }).join("");
  }
}

function populateFacilitySelectors(selectedState = "", selectedFacId = "") {
  const scoped = getScopedFacilities();
  const stateSet = [...new Set(scoped.map((f) => f.state))];
  const statesToShow = stateSet.length ? STATES.filter((s) => stateSet.includes(s)) : STATES;
  const stSel = getEl("rca-state");
  stSel.innerHTML = statesToShow.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  if (selectedState && statesToShow.includes(selectedState)) {
    stSel.value = selectedState;
  } else if (ctx.user.state && statesToShow.includes(ctx.user.state)) {
    stSel.value = ctx.user.state;
  }
  filterRcaFacilities(selectedFacId);
}

function filterRcaFacilities(preferredFacId = "") {
  const st = gv("rca-state");
  const scoped = getScopedFacilities().filter((f) => f.state === st);
  const list = scoped.length ? scoped : getScopedFacilities();
  const facSel = getEl("rca-facility");
  facSel.innerHTML = list.map((f) => `<option value="${esc(f.id)}">${esc(f.name)} (${esc(f.type)})</option>`).join("");
  if (preferredFacId && list.some((f) => f.id === preferredFacId)) {
    facSel.value = preferredFacId;
  } else if (ctx.user.facilityId && list.some((f) => f.id === ctx.user.facilityId)) {
    facSel.value = ctx.user.facilityId;
  }
}

function buildContributingFactorsUi() {
  const root = getEl("rca-cf-root");
  const cats = getActiveCategories();
  root.innerHTML = cats.map((cat) => {
    if (cat.id === 7) {
      return `
        <div class="cf-acc" id="rca-cf-cat-7">
          <div class="cf-acc-head" data-cf-toggle="7">
            <div class="cf-acc-title">
              <span class="cf-num-badge" style="background:${cat.bg};color:${cat.color};">7</span>
              <span>${esc(cat.name)}</span>
              <span class="tag tag-brass hidden" id="rca-cf-cnt-7">0</span>
            </div>
            <span style="font-size:0.76rem;color:var(--dim);">▼</span>
          </div>
          <div class="cf-acc-body" id="rca-cf-body-7">
            <div id="rca-ext-groups" style="display:flex;flex-direction:column;gap:0.55rem;"></div>
            <button type="button" id="rca-btn-add-ext" class="btn btn-xs" style="margin-top:0.55rem;">+ Add External Factor Group</button>
          </div>
        </div>`;
    }
    return `
      <div class="cf-acc" id="rca-cf-cat-${cat.id}">
        <div class="cf-acc-head" data-cf-toggle="${cat.id}">
          <div class="cf-acc-title">
            <span class="cf-num-badge" style="background:${cat.bg};color:${cat.color};">${cat.id}</span>
            <span>${esc(cat.name)}</span>
            <span class="tag tag-brass hidden" id="rca-cf-cnt-${cat.id}">0</span>
          </div>
          <span style="font-size:0.76rem;color:var(--dim);">▼</span>
        </div>
        <div class="cf-acc-body" id="rca-cf-body-${cat.id}">
          <div style="margin-bottom:0.65rem;">
            <label class="lbl" for="rca-cf-desc-${cat.id}">Overall Description</label>
            <textarea id="rca-cf-desc-${cat.id}" class="inp" rows="2" placeholder="Describe ${esc(cat.name.toLowerCase())}s..."></textarea>
          </div>
          <div style="display:flex;flex-direction:column;gap:0.25rem;">
            ${cat.items.map((it) => `
              <div class="cf-item-row">
                <label class="check-opt">
                  <input type="checkbox" class="rca-cf-cb" data-cat="${cat.id}" data-label="${esc(it.label)}">
                  <span>${esc(it.label)}</span>
                </label>
                <div class="cf-item-extra">
                  <textarea class="inp rca-cf-item-desc" rows="2" placeholder="Explain how this factor contributed..."></textarea>
                  <label class="rc-star-toggle">
                    <input type="checkbox" class="rca-cf-rc-cb">
                    <span>★ Mark as Root Cause</span>
                  </label>
                </div>
              </div>
            `).join("")}
            <div class="cf-item-row">
              <label class="check-opt">
                <input type="checkbox" class="rca-cf-cb" data-cat="${cat.id}" data-label="Others">
                <span>Others (specify below)</span>
              </label>
              <div class="cf-item-extra" id="rca-cf-others-${cat.id}">
                <input type="text" id="rca-cf-others-name-${cat.id}" class="inp" placeholder="Specify factor not listed above..." style="margin-bottom:0.4rem;">
                <textarea id="rca-cf-others-desc-${cat.id}" class="inp" rows="2" placeholder="Describe how this factor contributed..."></textarea>
              </div>
            </div>
          </div>
        </div>
      </div>`;
  }).join("");

  root.querySelectorAll("[data-cf-toggle]").forEach((hdr) => {
    hdr.addEventListener("click", () => {
      const id = hdr.dataset.cfToggle;
      getEl(`rca-cf-body-${id}`)?.classList.toggle("open");
    });
  });

  root.querySelectorAll(".rca-cf-cb").forEach((cb) => {
    cb.addEventListener("change", () => {
      const cat = Number(cb.dataset.cat);
      const isOthers = cb.dataset.label === "Others";
      if (isOthers) {
        getEl(`rca-cf-others-${cat}`)?.classList.toggle("open", cb.checked);
      } else {
        const extra = cb.closest(".cf-item-row")?.querySelector(".cf-item-extra");
        if (extra) {
          extra.classList.toggle("open", cb.checked);
          if (!cb.checked) {
            const rcCb = extra.querySelector(".rca-cf-rc-cb");
            if (rcCb) rcCb.checked = false;
          }
        }
      }
      updateCfCount(cat);
      renderFishbone();
    });
  });

  root.querySelectorAll(".rca-cf-rc-cb").forEach((rc) => {
    rc.addEventListener("change", renderFishbone);
  });

  for (let i = 1; i <= 6; i++) {
    getEl(`rca-cf-others-name-${i}`)?.addEventListener("input", renderFishbone);
  }

  getEl("rca-btn-add-ext")?.addEventListener("click", () => addExtGroup("", ""));
  resetExtGroups();
}

function resetExtGroups() {
  const wrap = getEl("rca-ext-groups");
  if (!wrap) return;
  wrap.innerHTML = "";
  addExtGroup("", "", true);
}

function addExtGroup(groupVal = "", descVal = "", isFirst = false) {
  const wrap = getEl("rca-ext-groups");
  if (!wrap) return;
  const div = document.createElement("div");
  div.className = "card-sub";
  div.style.padding = "0.65rem";
  div.innerHTML = `
    <input type="text" class="inp rca-ext-name" value="${esc(groupVal)}" placeholder="External factor group (e.g. Regulatory, National Policy, Vendor Supply...)" style="margin-bottom:0.4rem;">
    <textarea class="inp rca-ext-desc" rows="2" placeholder="Describe how this external factor contributed...">${esc(descVal)}</textarea>
    ${isFirst ? "" : `<div style="margin-top:0.35rem;text-align:right;"><button type="button" class="btn btn-danger btn-xs rca-ext-del">Remove</button></div>`}
  `;
  div.querySelector(".rca-ext-name").addEventListener("input", () => {
    updateCfCount(7);
    renderFishbone();
  });
  div.querySelector(".rca-ext-del")?.addEventListener("click", () => {
    div.remove();
    updateCfCount(7);
    renderFishbone();
  });
  wrap.appendChild(div);
}

function updateCfCount(catId) {
  let cnt = 0;
  if (catId === 7) {
    document.querySelectorAll("#rca-ext-groups .rca-ext-name").forEach((inp) => {
      if (inp.value.trim()) cnt++;
    });
  } else {
    cnt = document.querySelectorAll(`#rca-cf-root .rca-cf-cb[data-cat="${catId}"]:checked`).length;
  }
  const badge = getEl(`rca-cf-cnt-${catId}`);
  if (badge) {
    badge.textContent = String(cnt);
    badge.classList.toggle("hidden", cnt === 0);
  }
}

function gatherCategoryItems(catId) {
  const items = [];
  if (catId === 7) {
    document.querySelectorAll("#rca-ext-groups .rca-ext-name").forEach((inp) => {
      const v = inp.value.trim();
      if (v) items.push({ label: v, isRoot: false });
    });
    return items;
  }
  document.querySelectorAll(`#rca-cf-root .rca-cf-cb[data-cat="${catId}"]:checked`).forEach((cb) => {
    const lbl = cb.dataset.label || "";
    if (lbl === "Others") {
      const oName = gv(`rca-cf-others-name-${catId}`).trim();
      if (oName) items.push({ label: `Other: ${oName}`, isRoot: false });
    } else {
      const isRoot = !!cb.closest(".cf-item-row")?.querySelector(".rca-cf-rc-cb")?.checked;
      items.push({ label: lbl, isRoot });
    }
  });
  return items;
}

function shorten(s, max = 24) {
  const clean = String(s || "").replace(/\s*\([^)]*\)\s*/g, " ").trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1) + "…";
}

function buildFishboneSvgMarkup(allData, printMode = false) {
  const cats = getActiveCategories();
  const topCats = [1, 2, 3];
  const botCats = [4, 5, 6, 7];
  const COL_W = 185;
  const SUB_H = 22;
  const HEAD_W = 152;
  const PAD = 28;
  const W = PAD + 4 * COL_W + HEAD_W + PAD;

  let maxTop = 0;
  let maxBot = 0;
  topCats.forEach((c) => { maxTop = Math.max(maxTop, (allData[c] || []).length); });
  botCats.forEach((c) => { maxBot = Math.max(maxBot, (allData[c] || []).length); });

  const topH = Math.max(115, 58 + maxTop * SUB_H);
  const botH = Math.max(115, 58 + maxBot * SUB_H);
  const H = topH + botH + 56;
  const sy = topH + 28;
  const spineStart = PAD;
  const spineEnd = W - HEAD_W - PAD;
  const textCol = printMode ? "#0f172a" : "var(--text)";
  const boxFill = printMode ? "#ffffff" : "var(--surface)";

  let inner = `
    <defs>
      <marker id="fb-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M2 1 L9 5 L2 9" fill="none" stroke="#ef5a68" stroke-width="1.6" stroke-linecap="round"/>
      </marker>
    </defs>
    <line x1="${spineStart}" y1="${sy}" x2="${spineEnd}" y2="${sy}" stroke="#ef5a68" stroke-width="4" stroke-linecap="round" marker-end="url(#fb-arr)"/>
    <rect x="${spineEnd + 6}" y="${sy - 30}" width="${HEAD_W - 10}" height="60" rx="10" fill="#0B242B" stroke="#1FB8C4" stroke-width="2"/>
    <text x="${spineEnd + 6 + (HEAD_W - 10) / 2}" y="${sy - 4}" text-anchor="middle" fill="#ffffff" font-size="13" font-weight="800" font-family="Plus Jakarta Sans,sans-serif">INCIDENT</text>
    <text x="${spineEnd + 6 + (HEAD_W - 10) / 2}" y="${sy + 14}" text-anchor="middle" fill="#e0ad48" font-size="9.5" font-weight="700" font-family="DM Sans,sans-serif">London Protocol</text>
  `;

  const drawCat = (catId, idx, side) => {
    const meta = cats[catId - 1] || RCA_DATA.CF_CATEGORIES[catId - 1];
    const items = allData[catId] || [];
    const active = items.length > 0;
    const x1 = spineStart + idx * COL_W + 22;
    const x2 = x1 + COL_W - 34;
    const y2 = side === "top" ? sy - topH + 28 : sy + botH - 28;
    const lw = 128;
    const lh = 28;
    const lx = x2 - lw / 2;
    const ly = side === "top" ? y2 - lh - 4 : y2 + 4;

    inner += `
      <line x1="${x1}" y1="${sy}" x2="${x2}" y2="${y2}" stroke="${meta.color}" stroke-width="${active ? 3 : 1.7}" opacity="${active ? 1 : 0.55}" stroke-linecap="round"/>
      <g data-fb-cat="${catId}" style="cursor:pointer;">
        <rect x="${lx}" y="${ly}" width="${lw}" height="${lh}" rx="6" fill="${active ? meta.color : boxFill}" stroke="${meta.color}" stroke-width="1.6"/>
        <text x="${x2}" y="${ly + 18}" text-anchor="middle" fill="${active ? "#0b1116" : meta.color}" font-size="11" font-weight="800" font-family="DM Sans,sans-serif">${esc(meta.short)}${items.length ? ` (${items.length})` : ""}</text>
      </g>`;

    items.forEach((it, i) => {
      const t = items.length === 1 ? 0.5 : 0.16 + (i / (items.length - 1)) * 0.68;
      const bx = x1 + (x2 - x1) * t;
      const by = sy + (y2 - sy) * t;
      const sx2 = bx - 68;
      const ty = side === "top" ? by - 4 : by + 12;
      inner += `
        <line x1="${bx}" y1="${by}" x2="${sx2}" y2="${by}" stroke="${meta.color}" stroke-width="${it.isRoot ? 2.4 : 1.4}" stroke-linecap="round"/>
        <text x="${sx2 + 3}" y="${ty}" fill="${it.isRoot ? "#ef5a68" : textCol}" font-size="9.5" font-weight="${it.isRoot ? 800 : 600}" font-family="DM Sans,sans-serif">${it.isRoot ? "★ " : ""}${esc(shorten(it.label, 22))}</text>`;
    });
  };

  topCats.forEach((c, i) => drawCat(c, i, "top"));
  botCats.forEach((c, i) => drawCat(c, i, "bot"));

  return { viewBox: `0 0 ${W} ${H}`, inner };
}

function renderFishbone() {
  const svg = getEl("rca-fishbone-svg");
  if (!svg) return;
  const cats = getActiveCategories();
  const allData = {};
  let totalItems = 0;
  let totalRoots = 0;
  for (let i = 1; i <= 7; i++) {
    allData[i] = gatherCategoryItems(i);
    totalItems += allData[i].length;
    totalRoots += allData[i].filter((x) => x.isRoot).length;
  }

  const fb = buildFishboneSvgMarkup(allData, false);
  svg.setAttribute("viewBox", fb.viewBox);
  svg.innerHTML = fb.inner;
  svg.querySelectorAll("[data-fb-cat]").forEach((g) => {
    g.addEventListener("click", () => jumpToFactor(g.dataset.fbCat));
  });

  const chipsEl = getEl("rca-fishbone-chips");
  if (!totalItems) {
    chipsEl.innerHTML = `<span class="hint">Select contributing factors in Section 8 below to populate the Fishbone Diagram automatically.</span>`;
    return;
  }
  const chips = cats.map((cat) => {
    const items = allData[cat.id];
    if (!items.length) return "";
    const roots = items.filter((x) => x.isRoot).length;
    return `<button type="button" class="tag" data-chip-cat="${cat.id}" style="cursor:pointer;background:${cat.bg};color:${cat.color};border:1px solid ${cat.color};">${esc(cat.short)} (${items.length})${roots ? ` · ★${roots}` : ""}</button>`;
  }).join("");

  chipsEl.innerHTML = `<span class="tag tag-neutral">${totalItems} factor(s) · ★ ${totalRoots} root cause(s)</span>${chips}`;
  chipsEl.querySelectorAll("[data-chip-cat]").forEach((btn) => {
    btn.addEventListener("click", () => jumpToFactor(btn.dataset.chipCat));
  });
}

function jumpToFactor(catId) {
  const body = getEl(`rca-cf-body-${catId}`);
  if (body && !body.classList.contains("open")) body.classList.add("open");
  getEl(`rca-cf-cat-${catId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
}

function renumberTable(tbodyId) {
  document.querySelectorAll(`#${tbodyId} tr`).forEach((tr, idx) => {
    const td = tr.querySelector("td");
    if (td) td.textContent = String(idx + 1);
  });
}

function initTeamTable(leadName = "", leadDesig = "", members = []) {
  const tb = getEl("rca-team-tbody");
  tb.innerHTML = `
    <tr style="background:var(--brass-soft);">
      <td><input type="text" id="rca-team-lead-name" value="${esc(leadName)}" placeholder="Team Leader / Coordinator name"></td>
      <td><input type="text" id="rca-team-lead-desig" value="${esc(leadDesig)}" placeholder="Team Leader designation"></td>
      <td class="text-center font-mono" style="font-size:0.68rem;color:var(--brass);font-weight:800;">LEAD</td>
    </tr>`;
  const list = members.length ? members : [{}, {}, {}];
  list.forEach((m) => addTeamRow(m.name || "", m.designation || ""));
}

function addTeamRow(name = "", desig = "") {
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td><input type="text" class="rca-tm-name" value="${esc(name)}" placeholder="Team member name"></td>
    <td><input type="text" class="rca-tm-desig" value="${esc(desig)}" placeholder="Designation / Department"></td>
    <td class="text-center"><button type="button" class="btn btn-xs btn-ghost rca-del-row" style="color:var(--crimson);">✕</button></td>`;
  tr.querySelector(".rca-del-row").addEventListener("click", () => tr.remove());
  getEl("rca-team-tbody").appendChild(tr);
}

function addSeqRow(row = {}) {
  seqCounter++;
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td class="text-center font-mono" style="color:var(--dim);"></td>
    <td><input type="date" class="rca-seq-date" value="${esc(row.date || "")}"></td>
    <td><input type="time" class="rca-seq-time" value="${esc(row.time || "")}"></td>
    <td><input type="text" class="rca-seq-loc" value="${esc(row.location || "")}" placeholder="Ward / Clinic"></td>
    <td><textarea class="rca-seq-evt" rows="2" placeholder="Describe critical event...">${esc(row.event || "")}</textarea></td>
    <td><input type="text" class="rca-seq-per" value="${esc(row.person || "")}" placeholder="Role / Initials"></td>
    <td><textarea class="rca-seq-wrong" rows="2" placeholder="What went wrong?">${esc(row.wrong || "")}</textarea></td>
    <td class="text-center"><button type="button" class="btn btn-xs btn-ghost rca-del-row" style="color:var(--crimson);">✕</button></td>`;
  tr.querySelector(".rca-del-row").addEventListener("click", () => {
    tr.remove();
    renumberTable("rca-seq-tbody");
  });
  getEl("rca-seq-tbody").appendChild(tr);
  renumberTable("rca-seq-tbody");
}

function addCausationRow(row = {}) {
  causCounter++;
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td class="text-center font-mono" style="color:var(--dim);"></td>
    <td><textarea class="rca-c-cause" rows="2" placeholder="Specific systemic root cause...">${esc(row.cause || "")}</textarea></td>
    <td class="chain-arrow-cell">→</td>
    <td><textarea class="rca-c-effect" rows="2" placeholder="Immediate effect on care/process...">${esc(row.effect || "")}</textarea></td>
    <td class="chain-arrow-cell">→</td>
    <td><textarea class="rca-c-event" rows="2" placeholder="Resulting clinical event/incident...">${esc(row.event || "")}</textarea></td>
    <td class="text-center"><button type="button" class="btn btn-xs btn-ghost rca-del-row" style="color:var(--crimson);">✕</button></td>`;
  tr.querySelector(".rca-del-row").addEventListener("click", () => {
    tr.remove();
    renumberTable("rca-caus-tbody");
  });
  getEl("rca-caus-tbody").appendChild(tr);
  renumberTable("rca-caus-tbody");
}

function updateHierarchyBadge(sel, badgeEl) {
  const v = sel.value;
  if (!v) {
    badgeEl.className = "hier-badge hidden";
    badgeEl.textContent = "";
    return;
  }
  badgeEl.className = `hier-badge hier-${v.toLowerCase()}`;
  badgeEl.textContent = v;
}

function addActionRow(row = {}) {
  actCounter++;
  const rowId = `rca-act-row-${actCounter}`;
  const tr = document.createElement("tr");
  tr.id = rowId;
  tr.innerHTML = `
    <td class="text-center font-mono" style="color:var(--dim);"></td>
    <td><textarea class="rca-a-factor" rows="2" placeholder="Root cause addressed...">${esc(row.factor || "")}</textarea></td>
    <td><textarea class="rca-a-action" rows="2" placeholder="Specific systemic action...">${esc(row.action || "")}</textarea></td>
    <td>
      <select class="rca-a-hier">
        <option value="">Select...</option>
        ${RCA_DATA.HIERARCHIES.map((h) => `<option value="${h}" ${row.hierarchy === h ? "selected" : ""}>${h}</option>`).join("")}
      </select>
      <span class="hier-badge hidden"></span>
    </td>
    <td><textarea class="rca-a-person" rows="2" placeholder="Name &amp; role...">${esc(row.person || "")}</textarea></td>
    <td><textarea class="rca-a-evidence lockable-field" rows="2" placeholder="Evidence of completion...">${esc(row.evidence || "")}</textarea></td>
    <td><input type="date" class="rca-a-date" value="${esc(row.date || "")}"></td>
    <td>
      <select class="rca-a-status lockable-field">
        <option value="">Status...</option>
        ${RCA_DATA.ACTION_STATUSES.map((s) => `<option value="${s}" ${row.status === s ? "selected" : ""}>${s}</option>`).join("")}
      </select>
    </td>
    <td class="text-center">
      <div style="display:flex;flex-direction:column;gap:0.25rem;align-items:center;">
        <button type="button" class="btn btn-xs keep-active rca-a-lock-btn" title="Lock/Unlock Evidence & Status">🔒</button>
        <button type="button" class="btn btn-xs btn-ghost rca-del-row" style="color:var(--crimson);">✕</button>
      </div>
    </td>`;

  const sel = tr.querySelector(".rca-a-hier");
  const badge = tr.querySelector(".hier-badge");
  updateHierarchyBadge(sel, badge);
  sel.addEventListener("change", () => updateHierarchyBadge(sel, badge));

  tr.querySelector(".rca-a-lock-btn").addEventListener("click", () => openRowLockModal(rowId));
  tr.querySelector(".rca-del-row").addEventListener("click", () => {
    tr.remove();
    renumberTable("rca-act-tbody");
  });

  getEl("rca-act-tbody").appendChild(tr);
  if (row.rowLocked) setActionRowLockState(tr, true);
  renumberTable("rca-act-tbody");
}

function setActionRowLockState(tr, locked) {
  tr.classList.toggle("row-locked", locked);
  const btn = tr.querySelector(".rca-a-lock-btn");
  if (btn) {
    btn.textContent = locked ? "🔓" : "🔒";
    btn.classList.toggle("btn-ok", locked);
  }
  const ev = tr.querySelector(".rca-a-evidence");
  const st = tr.querySelector(".rca-a-status");
  if (ev) ev.readOnly = locked;
  if (st) st.disabled = locked;
}

function openRowLockModal(rowId) {
  const tr = getEl(rowId);
  if (!tr) return;
  lockTargetRowId = rowId;
  const isLocked = tr.classList.contains("row-locked");
  setVal("rca-rl-pw", "");
  if (isLocked) {
    getEl("rca-rl-title").textContent = "Unlock Action Row";
    getEl("rca-rl-desc").textContent = rcaState.rowLockHash
      ? "Enter the report row-lock password to unlock Evidence & Status for editing."
      : "Enter a password to unlock this row.";
    getEl("rca-rl-lbl").textContent = "Password";
    getEl("rca-rl-confirm").textContent = "Unlock Row";
  } else {
    getEl("rca-rl-title").textContent = "Lock Action Row";
    getEl("rca-rl-desc").textContent = rcaState.rowLockHash
      ? "Confirm with this report's row-lock password to protect Evidence & Status."
      : "Set a row-lock password for this RCA² report. Its SHA-256 hash is persisted securely with the record.";
    getEl("rca-rl-lbl").textContent = rcaState.rowLockHash ? "Confirm Password" : "Set Row-Lock Password";
    getEl("rca-rl-confirm").textContent = "Lock Row";
  }
  openModal("modal-rca-row-lock");
}

async function confirmRowLock() {
  const tr = getEl(lockTargetRowId);
  const pw = gv("rca-rl-pw");
  if (!tr || !pw) {
    showToast("Password is required.", "warn");
    return;
  }
  const hash = await hashRcaRowPassword(pw);
  const isLocked = tr.classList.contains("row-locked");
  if (rcaState.rowLockHash && hash !== rcaState.rowLockHash) {
    showToast("Incorrect row-lock password.", "err");
    return;
  }
  if (!rcaState.rowLockHash) rcaState.rowLockHash = hash;
  setActionRowLockState(tr, !isLocked);
  closeModal("modal-rca-row-lock");
  lockTargetRowId = null;
  showToast(isLocked ? "Action row unlocked." : "Action row locked.", "ok");
}

function updateSummaryWordCount() {
  const txt = gv("rca-summary").trim();
  const words = txt ? txt.split(/\s+/).length : 0;
  const el = getEl("rca-summary-wc");
  if (!el) return;
  el.textContent = `${words} word${words !== 1 ? "s" : ""} (recommended ≥ 30)`;
  el.style.color = words >= 30 ? "var(--emerald)" : "var(--brass)";
}

function applyStageLockUi(stage) {
  const structuralCards = [
    "rca-card-cover", "rca-extra-fields-card", "rca-card-team", "rca-card-summary",
    "rca-card-sequence", "rca-card-causation", "rca-card-rc-opt"
  ];
  const editableLifecycle = !activeRecord || canEditRecord(activeRecord, ctx.user);
  const lockStruct = stage >= 2 && !editableLifecycle;

  structuralCards.forEach((id) => {
    const card = getEl(id);
    if (!card) return;
    card.classList.toggle("locked-card", lockStruct);
    card.querySelectorAll("input,select,button").forEach((el) => { el.disabled = lockStruct; });
    card.querySelectorAll("textarea").forEach((ta) => { ta.readOnly = lockStruct; });
  });

  const cfRoot = getEl("rca-cf-root");
  if (cfRoot) {
    cfRoot.querySelectorAll("input,button").forEach((el) => { el.disabled = lockStruct; });
    cfRoot.querySelectorAll("textarea").forEach((ta) => { ta.readOnly = lockStruct; });
  }

  const addActBtn = getEl("rca-btn-add-act");
  if (addActBtn) addActBtn.disabled = lockStruct;
  document.querySelectorAll("#rca-act-tbody tr").forEach((tr) => {
    tr.querySelectorAll(".rca-a-factor,.rca-a-action,.rca-a-person").forEach((ta) => { ta.readOnly = lockStruct; });
    tr.querySelectorAll(".rca-a-hier,.rca-a-date").forEach((el) => { el.disabled = lockStruct; });
    const delBtn = tr.querySelector(".rca-del-row");
    if (delBtn) delBtn.classList.toggle("hidden", lockStruct);
    setActionRowLockState(tr, tr.classList.contains("row-locked"));
  });

  const leadSig = rcaState.signatures?.lead;
  const verSig = rcaState.signatures?.verify;
  const lockLead = stage >= 1 && !editableLifecycle;

  if (lockLead) {
    getEl("rca-lead-cta").classList.add("hidden");
    getEl("rca-lead-sig-display").classList.remove("hidden");
    getEl("rca-lead-sig-info").textContent = leadSig
      ? `${leadSig.name || ""} (${leadSig.designation || ""}) · ${leadSig.datetime || ""}`
      : "Signed";
    const img = getEl("rca-lead-sig-img");
    if (leadSig?.sigData && leadSig.sigData !== "[stripped]") {
      img.src = leadSig.sigData;
      img.classList.remove("hidden");
    } else {
      img.classList.add("hidden");
    }
    getEl("rca-verify-col").classList.remove("hidden");
  } else {
    getEl("rca-lead-cta").classList.remove("hidden");
    getEl("rca-lead-sig-display").classList.toggle("hidden", !leadSig);
    if (leadSig) {
      getEl("rca-lead-sig-info").textContent = `${leadSig.name || ""} · Previously signed ${leadSig.datetime || ""} (Editable)`;
    }
    getEl("rca-verify-col").classList.toggle("hidden", stage < 1);
  }

  const canVerify = ctx.user.role === "FACILITY_APPROVER" || ctx.user.role === "JKN" || ctx.user.role === "HQ";
  if (stage >= 2 && activeRecord?.status !== "UNLOCKED" && activeRecord?.status !== "REJECTED") {
    getEl("rca-verify-cta").classList.add("hidden");
    getEl("rca-verify-sig-display").classList.remove("hidden");
    getEl("rca-verify-sig-info").textContent = verSig
      ? `${verSig.name || ""} (${verSig.designation || ""}) · ${verSig.datetime || ""}`
      : "Verified";
    const img = getEl("rca-verify-sig-img");
    if (verSig?.sigData && verSig.sigData !== "[stripped]") {
      img.src = verSig.sigData;
      img.classList.remove("hidden");
    } else {
      img.classList.add("hidden");
    }
  } else {
    getEl("rca-verify-cta").classList.toggle("hidden", !canVerify);
    getEl("rca-verify-sig-display").classList.add("hidden");
  }

  const progTarget = lockStruct ? 8 : lockLead ? 7 : 1;
  for (let i = 1; i <= 8; i++) {
    const el = getEl(`rca-prog-${i}`);
    if (!el) continue;
    el.classList.remove("active", "done");
    if (i < progTarget || (lockStruct && i === 8)) el.classList.add("done");
    else if (i === progTarget) el.classList.add("active");
  }
}

function collectRcaData() {
  const members = Array.from(document.querySelectorAll("#rca-team-tbody .rca-tm-name")).map((el, idx) => ({
    name: sanitizeText(el.value, 120),
    designation: sanitizeText(document.querySelectorAll("#rca-team-tbody .rca-tm-desig")[idx]?.value || "", 120)
  })).filter((m) => m.name || m.designation);

  const sequenceOfEvents = Array.from(document.querySelectorAll("#rca-seq-tbody tr")).map((tr) => ({
    date: tr.querySelector(".rca-seq-date")?.value || "",
    time: tr.querySelector(".rca-seq-time")?.value || "",
    location: sanitizeText(tr.querySelector(".rca-seq-loc")?.value || "", 120),
    event: sanitizeText(tr.querySelector(".rca-seq-evt")?.value || "", 1000),
    person: sanitizeText(tr.querySelector(".rca-seq-per")?.value || "", 120),
    wrong: sanitizeText(tr.querySelector(".rca-seq-wrong")?.value || "", 600)
  })).filter((r) => r.date || r.event || r.wrong);

  const contributingFactors = {};
  for (let i = 1; i <= 7; i++) {
    if (i === 7) {
      const extGroups = Array.from(document.querySelectorAll("#rca-ext-groups .rca-ext-name")).map((el, idx) => ({
        group: sanitizeText(el.value, 160),
        desc: sanitizeText(document.querySelectorAll("#rca-ext-groups .rca-ext-desc")[idx]?.value || "", 600)
      })).filter((g) => g.group || g.desc);
      contributingFactors[7] = { items: [], desc: "", othersChecked: false, othersName: "", othersDesc: "", extGroups };
    } else {
      const items = [];
      document.querySelectorAll(`#rca-cf-root .rca-cf-cb[data-cat="${i}"]:checked`).forEach((cb) => {
        if (cb.dataset.label === "Others") return;
        const row = cb.closest(".cf-item-row");
        items.push({
          label: cb.dataset.label,
          desc: sanitizeText(row?.querySelector(".rca-cf-item-desc")?.value || "", 600),
          isRoot: !!row?.querySelector(".rca-cf-rc-cb")?.checked
        });
      });
      const oCb = document.querySelector(`#rca-cf-root .rca-cf-cb[data-cat="${i}"][data-label="Others"]`);
      contributingFactors[i] = {
        items,
        desc: sanitizeText(gv(`rca-cf-desc-${i}`), 1000),
        othersChecked: !!oCb?.checked,
        othersName: sanitizeText(gv(`rca-cf-others-name-${i}`), 160),
        othersDesc: sanitizeText(gv(`rca-cf-others-desc-${i}`), 600),
        extGroups: []
      };
    }
  }

  const causationChain = Array.from(document.querySelectorAll("#rca-caus-tbody tr")).map((tr) => ({
    cause: sanitizeText(tr.querySelector(".rca-c-cause")?.value || "", 800),
    effect: sanitizeText(tr.querySelector(".rca-c-effect")?.value || "", 800),
    event: sanitizeText(tr.querySelector(".rca-c-event")?.value || "", 800)
  })).filter((r) => r.cause || r.effect || r.event);

  const actionPlan = Array.from(document.querySelectorAll("#rca-act-tbody tr")).map((tr) => ({
    factor: sanitizeText(tr.querySelector(".rca-a-factor")?.value || "", 500),
    action: sanitizeText(tr.querySelector(".rca-a-action")?.value || "", 800),
    hierarchy: tr.querySelector(".rca-a-hier")?.value || "",
    person: sanitizeText(tr.querySelector(".rca-a-person")?.value || "", 200),
    evidence: sanitizeText(tr.querySelector(".rca-a-evidence")?.value || "", 800),
    date: tr.querySelector(".rca-a-date")?.value || "",
    status: tr.querySelector(".rca-a-status")?.value || "",
    rowLocked: tr.classList.contains("row-locked")
  })).filter((r) => r.factor || r.action || r.evidence);

  const extraFields = {};
  document.querySelectorAll("#rca-extra-fields-grid .rca-extra-inp").forEach((el) => {
    extraFields[el.dataset.efKey] = sanitizeText(el.value, 1000);
  });

  return {
    hospitalRefNo: sanitizeText(gv("rca-ref-no"), 60),
    irRefNo: sanitizeText(gv("rca-ir-ref"), 60),
    patientRN: sanitizeText(gv("rca-patient-rn"), 60),
    incidentType: sanitizeText(gv("rca-incident-type"), 240),
    incidentDate: gv("rca-incident-date"),
    rcaStartDate: gv("rca-start-date"),
    extraFields,
    team: {
      leadName: sanitizeText(gv("rca-team-lead-name"), 140),
      leadDesig: sanitizeText(gv("rca-team-lead-desig"), 140),
      members
    },
    summary: sanitizeText(gv("rca-summary"), 4000),
    sequenceOfEvents,
    contributingFactors,
    causationChain,
    rootCauses: {
      factor1: sanitizeText(gv("rca-rc-1"), 800),
      factor2: sanitizeText(gv("rca-rc-2"), 800),
      factor3: sanitizeText(gv("rca-rc-3"), 800)
    },
    actionPlan,
    rowLockHash: rcaState.rowLockHash,
    formStage: rcaState.stage
  };
}

async function prepareEncryptedRcaData(raw) {
  if (inheritedEncryptedRn && raw.patientRN === getMaskedField(inheritedEncryptedRn, "id")) {
    return { ...raw, patientRN: inheritedEncryptedRn };
  }
  if (activeRecord && !activePiiRevealed) {
    const prevRn = activeRecord.data?.patientRN;
    if (prevRn && raw.patientRN === getMaskedField(prevRn, "id")) {
      return { ...raw, patientRN: prevRn };
    }
  }
  return encryptPIIFields(raw, RCA_PII_DEFS);
}

function validateBeforeLeadSign() {
  if (!gv("rca-facility")) return "Select Hospital / Facility.";
  if (!gv("rca-ref-no").trim()) return "RCA Reference No. is required.";
  if (!gv("rca-incident-type").trim()) return "Incident Type is required.";
  if (!gv("rca-summary").trim()) return "Section 5 Incident Summary is required.";
  const actions = collectRcaData().actionPlan;
  const hasStrongOrInt = actions.some((a) => a.action && (a.hierarchy === "Strong" || a.hierarchy === "Intermediate"));
  if (!hasStrongOrInt) {
    return "Section 11 Action Plan must include at least 1 Strong or Intermediate action before signing.";
  }
  return null;
}

async function saveRcaDeviceDraft() {
  const raw = collectRcaData();
  const saved = await saveDeviceDraft({
    id: activeDeviceDraftId || undefined,
    module: "RCA",
    ref: raw.hospitalRefNo || "RCA-DRAFT",
    title: `RCA² Draft — ${raw.hospitalRefNo || "New"} (${raw.incidentDate || ""})`,
    ownerUid: ctx.user.uid,
    program: resolveActiveProgram(),
    data: {
      state: gv("rca-state"),
      facilityId: gv("rca-facility"),
      program: resolveActiveProgram(),
      raw,
      rowLockHash: rcaState.rowLockHash,
      signatures: rcaState.signatures
    }
  });
  activeDeviceDraftId = saved.id;
  await refreshOfflineBar();
  showToast("RCA² draft saved securely on this device (AES-GCM encrypted).", "ok");
}

async function saveRcaCloudDraft() {
  if (!isOnline()) {
    await saveRcaDeviceDraft();
    showToast("Offline detected — saved as encrypted Device Draft instead.", "warn");
    return;
  }
  const facId = gv("rca-facility");
  const facObj = (ctx.facilities || []).find((f) => f.id === facId);
  if (!facId) return showToast("Select a Facility before saving draft.", "warn");

  const btn = getEl("rca-btn-save-draft");
  btn.disabled = true;
  btn.textContent = "Saving...";

  try {
    const raw = collectRcaData();
    raw.formStage = 0;
    const encryptedData = await prepareEncryptedRcaData(raw);
    const prog = resolveActiveProgram();
    const refNo = raw.hospitalRefNo || `RCA-DRF-${Date.now().toString().slice(-5)}`;

    if (activeRecord) {
      activeRecord = await updateRecord(
        activeRecord.id,
        {
          ref: refNo,
          linkedRef: raw.irRefNo,
          date: raw.incidentDate || new Date().toISOString().slice(0, 10),
          data: encryptedData,
          signatures: rcaState.signatures
        },
        ctx.user,
        "Saved RCA² Progressive Draft",
        "Updated editable RCA² draft"
      );
    } else {
      const stages = await resolveStagesForFacility("RCA", facObj);
      activeRecord = await createRecord({
        module: "RCA",
        ref: refNo,
        linkedRef: raw.irRefNo,
        date: raw.incidentDate || new Date().toISOString().slice(0, 10),
        state: facObj?.state || gv("rca-state"),
        pkdId: facObj?.pkdId || "",
        facilityId: facObj?.id || facId,
        facilityName: facObj?.name || "",
        program: prog,
        stages,
        stageIdx: 0,
        status: "DRAFT",
        data: encryptedData,
        signatures: rcaState.signatures
      }, ctx.user);
    }

    if (activeDeviceDraftId) {
      await deleteDeviceDraft(activeDeviceDraftId);
      activeDeviceDraftId = null;
      await refreshOfflineBar();
    }

    await ctx.refreshRecords();
    updateToolbar();
    showToast(`RCA² ${activeRecord.ref} saved to cloud as editable Draft.`, "ok");
  } catch (err) {
    showToast(err?.message || "Failed to save cloud draft.", "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Save Cloud Draft";
  }
}

async function submitLeadSignature() {
  const name = sanitizeText(gv("rca-sign-lead-name"), 140);
  const desig = sanitizeText(gv("rca-sign-lead-desig"), 140);
  const sigData = leadSigPad?.toDataURL();
  if (!name || !desig || !sigData) {
    showToast("Enter Team Leader name, designation, and signature.", "warn");
    return;
  }

  const btn = getEl("rca-lead-confirm");
  btn.disabled = true;
  btn.textContent = "Submitting...";

  try {
    const facId = gv("rca-facility");
    const facObj = (ctx.facilities || []).find((f) => f.id === facId);
    const raw = collectRcaData();
    raw.formStage = 1;
    const encryptedData = await prepareEncryptedRcaData(raw);
    const prog = resolveActiveProgram();
    const stages = await resolveStagesForFacility("RCA", facObj);
    const wfs = await listWorkflows();
    const slaDays = wfs.RCA?.slaDays || 45;
    const slaDue = new Date(Date.now() + slaDays * 86400000).toISOString();

    rcaState.stage = 1;
    rcaState.signatures.lead = {
      name,
      designation: desig,
      sigData,
      datetime: formatDateTime(new Date().toISOString())
    };

    if (!isOnline()) {
      await queueOfflineAction({
        kind: activeRecord ? "RECORD_UPDATE" : "RECORD_CREATE",
        module: "RCA",
        label: `RCA² ${raw.hospitalRefNo} (${facObj?.name || ""})`,
        ownerUid: ctx.user.uid,
        payload: activeRecord
          ? {
              recordId: activeRecord.id,
              patch: {
                ref: raw.hospitalRefNo,
                linkedRef: raw.irRefNo,
                status: "ACTIVE",
                stageIdx: 0,
                rejectionReason: "",
                slaDueAt: slaDue,
                data: encryptedData,
                signatures: rcaState.signatures
              },
              auditAction: "Team Leader Signed RCA² (Offline Queue)",
              remarks: `Signed by ${name} (${desig})`
            }
          : {
              module: "RCA",
              ref: raw.hospitalRefNo,
              linkedRef: raw.irRefNo,
              date: raw.incidentDate || new Date().toISOString().slice(0, 10),
              state: facObj?.state || gv("rca-state"),
              pkdId: facObj?.pkdId || "",
              facilityId: facObj?.id || facId,
              facilityName: facObj?.name || "",
              program: prog,
              stages,
              stageIdx: 0,
              status: "ACTIVE",
              slaDueAt: slaDue,
              data: encryptedData,
              signatures: rcaState.signatures,
              initialRemarks: `RCA² signed offline by ${name}`
            }
      });
      if (activeDeviceDraftId) {
        await deleteDeviceDraft(activeDeviceDraftId);
        activeDeviceDraftId = null;
      }
      closeModal("modal-rca-lead-sign");
      await refreshOfflineBar();
      showToast(`Offline: RCA² ${raw.hospitalRefNo} queued encrypted for automatic cloud sync.`, "warn");
      await resetRcaForm();
      setRcaSubTab("list");
      return;
    }

    if (activeRecord) {
      activeRecord = await updateRecord(
        activeRecord.id,
        {
          ref: raw.hospitalRefNo,
          linkedRef: raw.irRefNo,
          status: "ACTIVE",
          stageIdx: 0,
          rejectionReason: "",
          slaDueAt: slaDue,
          data: encryptedData,
          signatures: rcaState.signatures
        },
        ctx.user,
        "Team Leader Signed RCA²",
        `Signed by ${name} (${desig})`
      );
    } else {
      activeRecord = await createRecord({
        module: "RCA",
        ref: raw.hospitalRefNo,
        linkedRef: raw.irRefNo,
        date: raw.incidentDate || new Date().toISOString().slice(0, 10),
        state: facObj?.state || gv("rca-state"),
        pkdId: facObj?.pkdId || "",
        facilityId: facObj?.id || facId,
        facilityName: facObj?.name || "",
        program: prog,
        stages,
        stageIdx: 0,
        status: "ACTIVE",
        slaDueAt: slaDue,
        data: encryptedData,
        signatures: rcaState.signatures,
        initialRemarks: `RCA² submitted by Team Leader ${name} (${raw.actionPlan.length} actions)`
      }, ctx.user);
    }

    if (activeDeviceDraftId) {
      await deleteDeviceDraft(activeDeviceDraftId);
      activeDeviceDraftId = null;
      await refreshOfflineBar();
    }

    closeModal("modal-rca-lead-sign");
    applyStageLockUi(1);
    updateToolbar();
    await ctx.refreshRecords();
    showToast(`RCA² ${activeRecord.ref} signed and routed for Quality Manager verification.`, "ok");
  } catch (err) {
    showToast(err?.message || "Failed to save RCA² report.", "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Sign & Submit RCA²";
  }
}

async function submitVerifySignature() {
  if (!activeRecord) return;
  const name = sanitizeText(gv("rca-sign-ver-name"), 140);
  const desig = sanitizeText(gv("rca-sign-ver-desig"), 140);
  const sigData = verifySigPad?.toDataURL();
  if (!name || !desig || !sigData) {
    showToast("Enter Verifier name, designation, and signature.", "warn");
    return;
  }

  const btn = getEl("rca-verify-confirm");
  btn.disabled = true;
  btn.textContent = "Verifying...";

  try {
    const raw = collectRcaData();
    raw.formStage = 2;
    const nextData = {
      ...(activeRecord.data || {}),
      ...raw,
      patientRN: activeRecord.data?.patientRN || raw.patientRN,
      rowLockHash: rcaState.rowLockHash
    };

    rcaState.stage = 2;
    rcaState.signatures.verify = {
      name,
      designation: desig,
      sigData,
      datetime: formatDateTime(new Date().toISOString())
    };

    let nextIdx = activeRecord.stageIdx ?? 0;
    let nextStatus = activeRecord.status || "ACTIVE";
    if (getCurrentStage(activeRecord) === "FACILITY_APPROVER") {
      if (nextIdx + 1 >= (activeRecord.stages || []).length) {
        nextStatus = "FINAL";
        nextIdx = (activeRecord.stages || []).length;
      } else {
        nextIdx += 1;
        nextStatus = "ACTIVE";
      }
    }

    activeRecord = await updateRecord(
      activeRecord.id,
      {
        data: nextData,
        signatures: rcaState.signatures,
        stageIdx: nextIdx,
        status: nextStatus
      },
      ctx.user,
      "Verified by Quality Manager / Director",
      `Verified by ${name} (${desig})`
    );

    closeModal("modal-rca-verify-sign");
    applyStageLockUi(2);
    updateToolbar();
    await ctx.refreshRecords();
    showToast(`RCA² ${activeRecord.ref} verified and advanced.`, "ok");
  } catch (err) {
    showToast(err?.message || "Verification failed.", "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Verify & Finalize";
  }
}

async function saveActionProgressOnly() {
  if (!activeRecord) return;
  const raw = collectRcaData();
  const nextData = {
    ...(activeRecord.data || {}),
    actionPlan: raw.actionPlan,
    rowLockHash: rcaState.rowLockHash
  };
  try {
    activeRecord = await updateRecord(
      activeRecord.id,
      { data: nextData },
      ctx.user,
      "Action Plan Progress Updated",
      `Updated ${raw.actionPlan.length} action plan row(s)`
    );
    await ctx.refreshRecords();
    showToast("Action Plan progress and row lock states saved.", "ok");
  } catch (err) {
    showToast(err?.message || "Failed to update action progress.", "err");
  }
}

async function resetRcaForm(programOverride = "") {
  activeRecord = null;
  activeDeviceDraftId = null;
  activePiiRevealed = false;
  revealedPatientRn = "";
  inheritedEncryptedRn = null;
  rcaState = { stage: 0, rowLockHash: null, signatures: {} };

  populateFacilitySelectors();
  await loadAndRenderTaxonomy(programOverride || resolveActiveProgram());

  const today = new Date().toISOString().slice(0, 10);
  const facObj = (ctx.facilities || []).find((f) => f.id === gv("rca-facility"));
  const nextSeq = String((ctx.getRecords() || []).filter((r) => r.module === "RCA").length + 1).padStart(3, "0");
  const autoRef = `RCA-${facObj?.code || "MOH"}-${today.slice(5, 7)}${today.slice(0, 4)}-${nextSeq}`;

  setVal("rca-ref-no", autoRef);
  setVal("rca-ir-ref", "");
  setVal("rca-patient-rn", "");
  setVal("rca-incident-type", "");
  setVal("rca-incident-date", today);
  setVal("rca-start-date", today);
  setVal("rca-summary", "");
  setVal("rca-rc-1", "");
  setVal("rca-rc-2", "");
  setVal("rca-rc-3", "");

  getEl("rca-hdr-ref").textContent = `Ref: ${autoRef}`;
  getEl("rca-hdr-ir").textContent = "IR: —";
  getEl("rca-rejection-banner").classList.add("hidden");
  getEl("rca-flag-banner").classList.add("hidden");

  initTeamTable(ctx.user.name || "", ctx.user.designation || "");
  getEl("rca-seq-tbody").innerHTML = "";
  seqCounter = 0;
  addSeqRow();
  addSeqRow();

  getEl("rca-caus-tbody").innerHTML = "";
  causCounter = 0;
  addCausationRow();
  addCausationRow();

  getEl("rca-act-tbody").innerHTML = "";
  actCounter = 0;
  addActionRow();
  addActionRow();

  leadSigPad?.clear();
  verifySigPad?.clear();
  setVal("rca-sign-lead-name", ctx.user.name || "");
  setVal("rca-sign-lead-desig", ctx.user.designation || "");
  setVal("rca-sign-ver-name", ctx.user.name || "");
  setVal("rca-sign-ver-desig", "Quality Manager");

  applyStageLockUi(0);
  updateSummaryWordCount();
  renderFishbone();
  updateToolbar();
}

function updateToolbar() {
  const modeTag = getEl("rca-mode-tag");
  const revealBtn = getEl("rca-btn-reveal-pii");
  const saveProgBtn = getEl("rca-btn-save-progress");
  const saveDraftBtn = getEl("rca-btn-save-draft");
  const unlockBtn = getEl("rca-btn-unlock");
  const delBtn = getEl("rca-btn-delete");
  const rejBanner = getEl("rca-rejection-banner");
  const flagBanner = getEl("rca-flag-banner");

  if (!activeRecord) {
    modeTag.textContent = activeDeviceDraftId ? "Device Draft (Offline)" : "New Investigation";
    revealBtn.classList.add("hidden");
    saveProgBtn.classList.add("hidden");
    saveDraftBtn.classList.remove("hidden");
    unlockBtn.classList.add("hidden");
    delBtn.classList.add("hidden");
    rejBanner.classList.add("hidden");
    flagBanner.classList.add("hidden");
    return;
  }

  const stageLabel = ["DRAFT", "REJECTED", "UNLOCKED"].includes(activeRecord.status)
    ? LIFECYCLE_LABEL[activeRecord.status]
    : (TIER_LABEL[getCurrentStage(activeRecord)] || activeRecord.status);
  modeTag.textContent = stageLabel;

  const editable = canEditRecord(activeRecord, ctx.user);
  saveDraftBtn.classList.toggle("hidden", !editable);
  saveProgBtn.classList.toggle("hidden", rcaState.stage < 1);
  delBtn.classList.toggle("hidden", !canDeleteRecord(activeRecord, ctx.user));

  const canUnlock = !editable && ["HQ", "JKN", "FACILITY_APPROVER"].includes(ctx.user.role) && (activeRecord.status === "ACTIVE" || activeRecord.status === "FINAL");
  unlockBtn.classList.toggle("hidden", !canUnlock);
  revealBtn.classList.toggle("hidden", !(canViewUnmaskedPII(ctx.user) && !activePiiRevealed));

  if (activeRecord.status === "REJECTED" && activeRecord.rejectionReason) {
    rejBanner.classList.remove("hidden");
    rejBanner.innerHTML = `<div><strong>Returned for Correction:</strong> ${esc(activeRecord.rejectionReason)} <span style="opacity:0.8;">(${esc(activeRecord.rejectedBy || "Reviewer")} · ${esc(formatDateTime(activeRecord.rejectedAt))})</span></div>`;
  } else {
    rejBanner.classList.add("hidden");
  }

  if (activeRecord.isFlagged && (activeRecord.flagReasons || []).length) {
    flagBanner.classList.remove("hidden");
    flagBanner.innerHTML = `<div><strong>Priority Alert Flagged:</strong> ${esc(activeRecord.flagReasons.join(" · "))}</div>`;
  } else {
    flagBanner.classList.add("hidden");
  }
}

function hydrateRcaDataIntoForm(d = {}, recMeta = null) {
  setVal("rca-ref-no", recMeta?.ref || d.hospitalRefNo || "");
  setVal("rca-ir-ref", d.irRefNo || recMeta?.linkedRef || "");
  setVal("rca-patient-rn", recMeta ? getMaskedField(d.patientRN, "id") : (d.patientRN || ""));
  setVal("rca-incident-type", d.incidentType || "");
  setVal("rca-incident-date", d.incidentDate || recMeta?.date || "");
  setVal("rca-start-date", d.rcaStartDate || recMeta?.date || "");
  getEl("rca-hdr-ref").textContent = `Ref: ${recMeta?.ref || d.hospitalRefNo || "—"}`;
  getEl("rca-hdr-ir").textContent = `IR: ${d.irRefNo || recMeta?.linkedRef || "—"}`;

  Object.entries(d.extraFields || {}).forEach(([k, v]) => {
    setVal(`rca-ef-${k}`, v);
  });

  initTeamTable(d.team?.leadName || "", d.team?.leadDesig || "", d.team?.members || []);
  setVal("rca-summary", d.summary || "");
  updateSummaryWordCount();

  getEl("rca-seq-tbody").innerHTML = "";
  seqCounter = 0;
  const seqList = Array.isArray(d.sequenceOfEvents) && d.sequenceOfEvents.length ? d.sequenceOfEvents : [{}];
  seqList.forEach((row) => addSeqRow(row));

  const cf = d.contributingFactors || {};
  for (let i = 1; i <= 7; i++) {
    const entry = cf[i] || {};
    if (i <= 6) {
      setVal(`rca-cf-desc-${i}`, entry.desc || "");
      const items = Array.isArray(entry.items) ? entry.items : [];
      document.querySelectorAll(`#rca-cf-root .rca-cf-cb[data-cat="${i}"]`).forEach((cb) => {
        const match = items.find((it) => it.label === cb.dataset.label);
        if (match) {
          cb.checked = true;
          const row = cb.closest(".cf-item-row");
          row?.querySelector(".cf-item-extra")?.classList.add("open");
          const ta = row?.querySelector(".rca-cf-item-desc");
          if (ta) ta.value = match.desc || "";
          const rcCb = row?.querySelector(".rca-cf-rc-cb");
          if (rcCb && match.isRoot) rcCb.checked = true;
        }
      });
      if (entry.othersChecked || entry.othersName || entry.othersDesc) {
        const oCb = document.querySelector(`#rca-cf-root .rca-cf-cb[data-cat="${i}"][data-label="Others"]`);
        if (oCb) oCb.checked = true;
        getEl(`rca-cf-others-${i}`)?.classList.add("open");
        setVal(`rca-cf-others-name-${i}`, entry.othersName || "");
        setVal(`rca-cf-others-desc-${i}`, entry.othersDesc || "");
      }
    } else if (Array.isArray(entry.extGroups) && entry.extGroups.length) {
      const wrap = getEl("rca-ext-groups");
      wrap.innerHTML = "";
      entry.extGroups.forEach((g, idx) => addExtGroup(g.group || "", g.desc || "", idx === 0));
    }
    updateCfCount(i);
  }
  renderFishbone();

  getEl("rca-caus-tbody").innerHTML = "";
  causCounter = 0;
  const causList = Array.isArray(d.causationChain) && d.causationChain.length ? d.causationChain : [{}];
  causList.forEach((row) => addCausationRow(row));

  setVal("rca-rc-1", d.rootCauses?.factor1 || "");
  setVal("rca-rc-2", d.rootCauses?.factor2 || "");
  setVal("rca-rc-3", d.rootCauses?.factor3 || "");

  getEl("rca-act-tbody").innerHTML = "";
  actCounter = 0;
  const actList = Array.isArray(d.actionPlan) && d.actionPlan.length ? d.actionPlan : [{}];
  actList.forEach((row) => addActionRow(row));
}

export async function startRcaFromIr(irRec) {
  if (!irRec) return;
  await resetRcaForm(irRec.program);
  const d = irRec.data || {};
  populateFacilitySelectors(irRec.state, irRec.facilityId);
  await loadAndRenderTaxonomy(irRec.program);
  const rcaRef = `RCA-${irRec.ref}`;
  setVal("rca-ref-no", rcaRef);
  setVal("rca-ir-ref", irRec.ref);
  getEl("rca-hdr-ref").textContent = `Ref: ${rcaRef}`;
  getEl("rca-hdr-ir").textContent = `IR: ${irRec.ref}`;

  if (d.patientRN && typeof d.patientRN === "object") {
    inheritedEncryptedRn = d.patientRN;
    setVal("rca-patient-rn", getMaskedField(d.patientRN, "id"));
  } else {
    setVal("rca-patient-rn", d.patientRN || "");
  }

  const cats = Array.isArray(d.categoryLabels) && d.categoryLabels.length
    ? d.categoryLabels
    : IR_DATA.CATEGORIES
      .filter((c) => d.categories?.[c.key])
      .map((c) => (c.key === "xiv" && d.categories?.xivText ? d.categories.xivText : c.label));
  setVal("rca-incident-type", cats.join("; ") || d.incidentType || "");
  setVal("rca-incident-date", d.dateIncident || irRec.date || new Date().toISOString().slice(0, 10));
  if (d.description) {
    setVal("rca-summary", d.description);
    updateSummaryWordCount();
  }
  setRcaSubTab("form");
  showToast(`RCA² pre-filled from IR ${irRec.ref}.`, "ok");
}

export async function openRcaDetail(recordId) {
  const rec = (ctx.getRecords() || []).find((r) => r.id === recordId && r.module === "RCA");
  if (!rec) {
    showToast("RCA² record not found in your scope.", "err");
    return;
  }

  await resetRcaForm(rec.program);
  activeRecord = rec;
  activePiiRevealed = false;
  const d = rec.data || {};
  rcaState = {
    stage: rec.status === "DRAFT" ? 0 : (d.formStage || (rec.status === "FINAL" ? 2 : 1)),
    rowLockHash: d.rowLockHash || null,
    signatures: rec.signatures || {}
  };

  populateFacilitySelectors(rec.state, rec.facilityId);
  await loadAndRenderTaxonomy(rec.program);
  hydrateRcaDataIntoForm(d, rec);
  applyStageLockUi(rcaState.stage);
  updateToolbar();
  setRcaSubTab("form");
}

export async function resumeRcaDeviceDraft(draftId) {
  const item = await getDeviceDraft(draftId);
  if (!item || item.module !== "RCA") return;
  const payload = item.data || {};
  await resetRcaForm(payload.program || "");
  activeDeviceDraftId = item.id;
  populateFacilitySelectors(payload.state || "", payload.facilityId || "");
  await loadAndRenderTaxonomy(payload.program || "");
  rcaState.rowLockHash = payload.rowLockHash || null;
  rcaState.signatures = payload.signatures || {};
  hydrateRcaDataIntoForm(payload.raw || {}, null);
  updateToolbar();
  setRcaSubTab("form");
  showToast("Resumed encrypted RCA² draft from this device.", "info");
}

async function handleUnlockCurrent() {
  if (!activeRecord) return;
  const ok = await showConfirm({
    title: "Unlock RCA² for Amendment?",
    message: `Reopen ${activeRecord.ref} for controlled amendment? All changes will be logged in the immutable audit ledger.`,
    confirmText: "Unlock Report",
    variant: "brass"
  });
  if (!ok) return;
  try {
    activeRecord = await unlockRecord(activeRecord.id, "Reopened RCA² for amendment", ctx.user);
    await ctx.refreshRecords();
    applyStageLockUi(0);
    updateToolbar();
    showToast(`RCA² ${activeRecord.ref} unlocked for progressive editing.`, "ok");
  } catch (err) {
    showToast(err?.message || "Unlock failed.", "err");
  }
}

async function handleDeleteCurrent() {
  if (!activeRecord) return;
  const ok = await showConfirm({
    title: "Delete RCA² Report?",
    message: `Permanently delete ${activeRecord.ref}?`,
    confirmText: "Delete",
    variant: "danger"
  });
  if (!ok) return;
  try {
    await deleteRecord(activeRecord.id, ctx.user);
    await ctx.refreshRecords();
    await resetRcaForm();
    setRcaSubTab("list");
    showToast("RCA² report deleted.", "ok");
  } catch (err) {
    showToast(err?.message || "Delete failed.", "err");
  }
}

async function revealActivePii() {
  if (!activeRecord || !canViewUnmaskedPII(ctx.user)) return;
  const dec = await decryptPIIFields(activeRecord.data || {}, ["patientRN"]);
  revealedPatientRn = dec.patientRN || "";
  setVal("rca-patient-rn", revealedPatientRn || "—");
  activePiiRevealed = true;
  await logPiiReveal(activeRecord, ["patientRN"], ctx.user);
  updateToolbar();
  showToast("Protected Patient RN decrypted and logged in audit trail.", "warn");
}

export function printRcaRecord(rec, unmaskedRn = null) {
  const d = rec.data || {};
  const cf = d.contributingFactors || {};
  const allData = {};
  for (let i = 1; i <= 7; i++) {
    const entry = cf[i] || {};
    if (i === 7) {
      allData[7] = (entry.extGroups || []).filter((g) => g.group).map((g) => ({ label: g.group, isRoot: false }));
    } else {
      const list = (entry.items || []).map((it) => ({ label: it.label, isRoot: !!it.isRoot }));
      if (entry.othersChecked && entry.othersName) list.push({ label: `Other: ${entry.othersName}`, isRoot: false });
      allData[i] = list;
    }
  }
  const fb = buildFishboneSvgMarkup(allData, true);
  const svgHtml = `<svg viewBox="${fb.viewBox}" style="width:100%;height:auto;" xmlns="http://www.w3.org/2000/svg">${fb.inner}</svg>`;
  const rnText = unmaskedRn !== null ? unmaskedRn : getMaskedField(d.patientRN, "id");

  const header = buildOfficialPrintHeader(
    "RCA² — ROOT CAUSE ANALYSIS & ACTION REPORT",
    `Confidential · ${rec.program || "Medical Programme"} · Ministry of Health Malaysia`,
    [
      ["RCA Ref", rec.ref],
      ["Linked IR", d.irRefNo || rec.linkedRef || "—"],
      ["Facility", `${rec.facilityName} (${rec.state})`],
      ["Stage", TIER_LABEL[getCurrentStage(rec)] || rec.status]
    ]
  );

  const actRows = (d.actionPlan || []).map((a, i) => `
    <tr>
      <td style="padding:5px;border:1px solid #cbd5e1;">${i + 1}</td>
      <td style="padding:5px;border:1px solid #cbd5e1;">${esc(a.factor || "—")}</td>
      <td style="padding:5px;border:1px solid #cbd5e1;">${esc(a.action || "—")}</td>
      <td style="padding:5px;border:1px solid #cbd5e1;font-weight:700;">${esc(a.hierarchy || "—")}</td>
      <td style="padding:5px;border:1px solid #cbd5e1;">${esc(a.person || "—")}</td>
      <td style="padding:5px;border:1px solid #cbd5e1;">${esc(a.date || "—")}</td>
      <td style="padding:5px;border:1px solid #cbd5e1;">${esc(a.status || "—")}</td>
    </tr>`).join("");

  const causRows = (d.causationChain || []).map((c, i) => `
    <tr>
      <td style="padding:5px;border:1px solid #cbd5e1;">${i + 1}</td>
      <td style="padding:5px;border:1px solid #cbd5e1;">${esc(c.cause || "—")}</td>
      <td style="padding:5px;border:1px solid #cbd5e1;">${esc(c.effect || "—")}</td>
      <td style="padding:5px;border:1px solid #cbd5e1;">${esc(c.event || "—")}</td>
    </tr>`).join("");

  const html = `
    ${header}
    <table style="width:100%;border-collapse:collapse;font-size:9pt;margin-bottom:10px;">
      <tr><td style="padding:5px;border:1px solid #cbd5e1;font-weight:700;background:#f8fafc;width:25%;">Patient RN (PII)</td><td style="padding:5px;border:1px solid #cbd5e1;">${esc(rnText)}</td><td style="padding:5px;border:1px solid #cbd5e1;font-weight:700;background:#f8fafc;width:25%;">Incident Date</td><td style="padding:5px;border:1px solid #cbd5e1;">${esc(d.incidentDate || rec.date)}</td></tr>
      <tr><td style="padding:5px;border:1px solid #cbd5e1;font-weight:700;background:#f8fafc;">Incident Type</td><td colspan="3" style="padding:5px;border:1px solid #cbd5e1;">${esc(d.incidentType || "—")}</td></tr>
      <tr><td style="padding:5px;border:1px solid #cbd5e1;font-weight:700;background:#f8fafc;">Team Leader</td><td colspan="3" style="padding:5px;border:1px solid #cbd5e1;">${esc(d.team?.leadName || "—")} (${esc(d.team?.leadDesig || "—")})</td></tr>
    </table>
    <div style="font-size:10pt;font-weight:800;margin:8px 0 4px;">INCIDENT SUMMARY</div>
    <div style="font-size:9pt;border:1px solid #cbd5e1;padding:6px;margin-bottom:10px;white-space:pre-wrap;">${esc(d.summary || "—")}</div>
    <div style="font-size:10pt;font-weight:800;margin:8px 0 4px;">FISHBONE DIAGRAM (LONDON PROTOCOL)</div>
    <div style="border:1px solid #cbd5e1;padding:6px;margin-bottom:10px;">${svgHtml}</div>
    <div style="font-size:10pt;font-weight:800;margin:8px 0 4px;">CAUSATION CHAIN</div>
    <table style="width:100%;border-collapse:collapse;font-size:8.5pt;margin-bottom:10px;">
      <thead><tr style="background:#f1f5f9;"><th style="padding:5px;border:1px solid #cbd5e1;">#</th><th style="padding:5px;border:1px solid #cbd5e1;">Cause / Root Cause</th><th style="padding:5px;border:1px solid #cbd5e1;">Effect</th><th style="padding:5px;border:1px solid #cbd5e1;">Event</th></tr></thead>
      <tbody>${causRows || '<tr><td colspan="4" style="padding:6px;border:1px solid #cbd5e1;">—</td></tr>'}</tbody>
    </table>
    <div style="font-size:10pt;font-weight:800;margin:8px 0 4px;">ACTION PLAN TABLE</div>
    <table style="width:100%;border-collapse:collapse;font-size:8.5pt;margin-bottom:10px;">
      <thead><tr style="background:#f1f5f9;"><th style="padding:5px;border:1px solid #cbd5e1;">#</th><th style="padding:5px;border:1px solid #cbd5e1;">Root Cause</th><th style="padding:5px;border:1px solid #cbd5e1;">Action</th><th style="padding:5px;border:1px solid #cbd5e1;">Strength</th><th style="padding:5px;border:1px solid #cbd5e1;">Owner</th><th style="padding:5px;border:1px solid #cbd5e1;">Target</th><th style="padding:5px;border:1px solid #cbd5e1;">Status</th></tr></thead>
      <tbody>${actRows || '<tr><td colspan="7" style="padding:6px;border:1px solid #cbd5e1;">—</td></tr>'}</tbody>
    </table>
    <div style="font-size:9pt;margin-top:8px;">
      <strong>Team Leader Sign-Off:</strong> ${esc(rec.signatures?.lead ? `${rec.signatures.lead.name} (${rec.signatures.lead.datetime})` : "Pending")} &nbsp;|&nbsp;
      <strong>Verifier Sign-Off:</strong> ${esc(rec.signatures?.verify ? `${rec.signatures.verify.name} (${rec.signatures.verify.datetime})` : "Pending")}
    </div>`;
  printHtmlSheet(html);
}

function setRcaSubTab(tab) {
  document.querySelectorAll("[data-rca-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.rcaTab === tab);
  });
  getEl("rca-pane-list").classList.toggle("active", tab === "list");
  getEl("rca-pane-form").classList.toggle("active", tab === "form");
}

function updateRcaBatchBar() {
  const cnt = selectedDraftIds.size;
  getEl("rca-batch-count").textContent = String(cnt);
  getEl("rca-batch-bar").classList.toggle("hidden", cnt === 0);
}

export function renderRcaList() {
  if (!ctx) return;
  const search = (gv("rca-search") || "").toLowerCase();
  const fStatus = gv("rca-filter-status");
  const baseRcas = (ctx.getRecords() || []).filter((r) => r.module === "RCA");

  const strip = getEl("rca-summary-strip");
  if (strip) {
    const cntDraft = baseRcas.filter((r) => r.status === "DRAFT").length;
    const cntRej = baseRcas.filter((r) => r.status === "REJECTED").length;
    const cntFinal = baseRcas.filter((r) => r.status === "FINAL").length;
    strip.innerHTML = [
      ["ALL", "Total RCA² Reports", baseRcas.length, "All scoped investigations", "brass"],
      ["DRAFT", "Editable Drafts", cntDraft, "In-progress cloud drafts", "violet"],
      ["REJECTED", "Returned", cntRej, "Needs revision", "crimson"],
      ["FINAL", "Finalized", cntFinal, "Completed & verified", "emerald"]
    ].map(([key, lbl, val, sub, cls]) => `
      <div class="kpi-card clickable ${cls} ${quickFilter === key ? "active-filter" : ""}" data-rca-qflt="${key}">
        <div class="kpi-label">${esc(lbl)}</div>
        <div class="kpi-val">${val}</div>
        <div class="kpi-sub">${esc(sub)}</div>
      </div>`).join("");

    strip.querySelectorAll("[data-rca-qflt]").forEach((card) => {
      card.addEventListener("click", () => {
        quickFilter = quickFilter === card.dataset.rcaQflt ? "ALL" : card.dataset.rcaQflt;
        renderRcaList();
      });
    });
  }

  let rcas = [...baseRcas];
  if (quickFilter !== "ALL") rcas = rcas.filter((r) => r.status === quickFilter);
  if (fStatus) rcas = rcas.filter((r) => r.status === fStatus);
  if (search) {
    rcas = rcas.filter((r) => {
      const hay = `${r.ref} ${r.data?.irRefNo || r.linkedRef || ""} ${r.facilityName} ${r.state} ${r.data?.incidentType || ""}`.toLowerCase();
      return hay.includes(search);
    });
  }

  const tbody = getEl("rca-register-tbody");
  if (!tbody) return;
  if (!rcas.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-state">No RCA² reports found. Start a new investigation or link directly from a Severe/Death IR.</td></tr>`;
    return;
  }

  tbody.innerHTML = rcas.map((r) => {
    const d = r.data || {};
    const ap = Array.isArray(d.actionPlan) ? d.actionPlan : [];
    const strong = ap.filter((a) => a.hierarchy === "Strong").length;
    const inter = ap.filter((a) => a.hierarchy === "Intermediate").length;
    const done = ap.filter((a) => a.status === "Completed").length;
    const stageLbl = ["DRAFT", "REJECTED", "UNLOCKED"].includes(r.status)
      ? LIFECYCLE_LABEL[r.status]
      : (TIER_LABEL[getCurrentStage(r)] || r.status);
    const stTag = r.status === "FINAL" ? "tag-emerald" : r.status === "REJECTED" ? "tag-crimson" : r.status === "DRAFT" ? "tag-violet" : "tag-brass";
    const canBatch = ["DRAFT", "REJECTED", "UNLOCKED"].includes(r.status) && canEditRecord(r, ctx.user);

    return `
      <tr>
        <td class="text-center">${canBatch ? `<input type="checkbox" class="rca-row-chk" value="${esc(r.id)}" ${selectedDraftIds.has(r.id) ? "checked" : ""}>` : ""}</td>
        <td class="font-mono" style="font-weight:700;">${esc(r.ref)}</td>
        <td class="font-mono" style="color:var(--accent);">${esc(d.irRefNo || r.linkedRef || "—")}</td>
        <td>
          <div style="font-weight:700;">${esc(r.facilityName)}</div>
          <div style="font-size:0.72rem;color:var(--muted);">${esc(r.state)}</div>
        </td>
        <td style="max-width:14rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(d.incidentType || "—")}</td>
        <td style="font-size:0.74rem;">
          <span class="tag tag-emerald">${strong}S / ${inter}I</span>
          <span style="color:var(--muted);margin-left:0.25rem;">${done}/${ap.length} done</span>
        </td>
        <td><span class="tag ${stTag}">${esc(stageLbl)}</span></td>
        <td class="text-right" style="white-space:nowrap;">
          <button type="button" class="btn btn-xs ${canBatch ? "btn-primary" : ""}" data-rca-open="${esc(r.id)}">${canBatch ? "Edit" : "Open"}</button>
          <button type="button" class="btn btn-xs" data-rca-wf="${esc(r.id)}">Workflow</button>
        </td>
      </tr>`;
  }).join("");

  tbody.querySelectorAll(".rca-row-chk").forEach((chk) => {
    chk.addEventListener("change", () => {
      if (chk.checked) selectedDraftIds.add(chk.value);
      else selectedDraftIds.delete(chk.value);
      updateRcaBatchBar();
    });
  });
  tbody.querySelectorAll("[data-rca-open]").forEach((b) => {
    b.addEventListener("click", () => openRcaDetail(b.dataset.rcaOpen));
  });
  tbody.querySelectorAll("[data-rca-wf]").forEach((b) => {
    b.addEventListener("click", () => ctx.onOpenWorkflowModal?.(b.dataset.rcaWf));
  });
}

export async function initRcaModule(context) {
  ctx = context;
  ctx.container.innerHTML = buildShellHtml();

  leadSigPad = createSignaturePad("rca-lead-canvas");
  verifySigPad = createSignaturePad("rca-verify-canvas");

  ctx.container.querySelectorAll("[data-rca-tab]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tab = btn.dataset.rcaTab;
      if (tab === "form" && !activeRecord && !activeDeviceDraftId) await resetRcaForm();
      setRcaSubTab(tab);
    });
  });

  ctx.container.querySelectorAll("[data-rca-close]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.rcaClose));
  });

  getEl("rca-search").addEventListener("input", renderRcaList);
  getEl("rca-filter-status").addEventListener("change", renderRcaList);

  getEl("rca-chk-all").addEventListener("change", (e) => {
    document.querySelectorAll("#rca-register-tbody .rca-row-chk").forEach((chk) => {
      chk.checked = e.target.checked;
      if (e.target.checked) selectedDraftIds.add(chk.value);
      else selectedDraftIds.delete(chk.value);
    });
    updateRcaBatchBar();
  });

  getEl("rca-btn-batch-clear").addEventListener("click", () => {
    selectedDraftIds.clear();
    getEl("rca-chk-all").checked = false;
    document.querySelectorAll("#rca-register-tbody .rca-row-chk").forEach((c) => { c.checked = false; });
    updateRcaBatchBar();
  });

  getEl("rca-btn-batch-submit").addEventListener("click", async () => {
    const ids = Array.from(selectedDraftIds);
    if (!ids.length) return;
    const ok = await showConfirm({
      title: "Batch Submit RCA² Drafts?",
      message: `Submit ${ids.length} selected RCA² draft(s) to the Approval Queue?`,
      confirmText: `Submit ${ids.length} Report(s)`,
      variant: "ok"
    });
    if (!ok) return;
    const res = await batchSubmitDrafts(ids, ctx.user);
    selectedDraftIds.clear();
    updateRcaBatchBar();
    await ctx.refreshRecords();
    showToast(`Submitted ${res.submitted} RCA² report(s)${res.skipped ? ` (${res.skipped} skipped)` : ""}.`, "ok");
  });

  getEl("rca-state").addEventListener("change", async () => {
    filterRcaFacilities();
    if (!activeRecord) await loadAndRenderTaxonomy();
  });
  getEl("rca-facility").addEventListener("change", async () => {
    const facObj = (ctx.facilities || []).find((f) => f.id === gv("rca-facility"));
    if (facObj && !activeRecord) await loadAndRenderTaxonomy(facObj.program);
  });
  getEl("rca-ref-no").addEventListener("input", () => {
    getEl("rca-hdr-ref").textContent = `Ref: ${gv("rca-ref-no") || "—"}`;
  });
  getEl("rca-ir-ref").addEventListener("input", () => {
    getEl("rca-hdr-ir").textContent = `IR: ${gv("rca-ir-ref") || "—"}`;
  });
  getEl("rca-summary").addEventListener("input", updateSummaryWordCount);

  getEl("rca-btn-add-team").addEventListener("click", () => addTeamRow());
  getEl("rca-btn-add-seq").addEventListener("click", () => addSeqRow());
  getEl("rca-btn-add-caus").addEventListener("click", () => addCausationRow());
  getEl("rca-btn-add-act").addEventListener("click", () => addActionRow());

  getEl("rca-rl-confirm").addEventListener("click", confirmRowLock);
  getEl("rca-btn-save-device").addEventListener("click", saveRcaDeviceDraft);
  getEl("rca-btn-save-draft").addEventListener("click", saveRcaCloudDraft);
  getEl("rca-btn-save-progress").addEventListener("click", saveActionProgressOnly);
  getEl("rca-btn-unlock").addEventListener("click", handleUnlockCurrent);
  getEl("rca-btn-reveal-pii").addEventListener("click", revealActivePii);
  getEl("rca-btn-delete").addEventListener("click", handleDeleteCurrent);
  getEl("rca-btn-reset").addEventListener("click", async () => {
    await resetRcaForm();
    showToast("RCA² form reset for new investigation.", "info");
  });
  getEl("rca-btn-print").addEventListener("click", () => {
    if (activeRecord) {
      printRcaRecord(activeRecord, activePiiRevealed ? revealedPatientRn : null);
    } else {
      const draft = {
        ref: gv("rca-ref-no") || "DRAFT",
        linkedRef: gv("rca-ir-ref"),
        date: gv("rca-incident-date"),
        state: gv("rca-state"),
        facilityName: getEl("rca-facility")?.selectedOptions[0]?.textContent || "",
        program: resolveActiveProgram(),
        status: "DRAFT",
        stages: [],
        data: collectRcaData(),
        signatures: rcaState.signatures
      };
      printRcaRecord(draft, gv("rca-patient-rn"));
    }
  });

  getEl("rca-btn-open-lead-sign").addEventListener("click", () => {
    const err = validateBeforeLeadSign();
    if (err) {
      showToast(err, "warn");
      return;
    }
    openModal("modal-rca-lead-sign");
    setTimeout(() => leadSigPad?.resize(), 50);
  });
  getEl("rca-lead-clear").addEventListener("click", () => leadSigPad?.clear());
  getEl("rca-lead-confirm").addEventListener("click", submitLeadSignature);

  getEl("rca-btn-open-verify-sign").addEventListener("click", () => {
    openModal("modal-rca-verify-sign");
    setTimeout(() => verifySigPad?.resize(), 50);
  });
  getEl("rca-verify-clear").addEventListener("click", () => verifySigPad?.clear());
  getEl("rca-verify-confirm").addEventListener("click", submitVerifySignature);

  await resetRcaForm();
  renderRcaList();
}
