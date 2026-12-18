import {
  createRecord,
  updateRecord,
  resolveStagesForFacility,
  logPiiReveal,
  listWorkflows
} from "../api/db.js";
import {
  esc,
  sanitizeText,
  encryptPIIFields,
  decryptPIIFields,
  getMaskedField,
  canViewUnmaskedPII,
  getCurrentStage,
  TIER_LABEL
} from "../api/security.js";
import {
  parseLegacyUpload,
  exportRecordAsLegacyFile
} from "../api/integrations.js";
import {
  STATES,
  IR_DATA
} from "./master-data.js";
import {
  showToast,
  openModal,
  closeModal,
  createSignaturePad,
  printHtmlSheet,
  buildOfficialPrintHeader,
  formatDateTime
} from "./auth-guard.js";

const IR_PII_DEFS = [
  { key: "patientName", kind: "name" },
  { key: "patientRN", kind: "id" }
];

let ctx = null;
let activeRecord = null;
let activePiiRevealed = false;
let revealedPiiValues = { patientName: "", patientRN: "" };
let reporterSigPad = null;
let qmSigPad = null;
let currentFormState = {
  stage: 0,
  refNo: "",
  signatures: {}
};

function getEl(id) {
  return document.getElementById(id);
}

function gv(id) {
  return getEl(id)?.value || "";
}

function gc(id) {
  return !!getEl(id)?.checked;
}

function gr(name) {
  return document.querySelector(`#ir-form-root input[name="${name}"]:checked`)?.value || "";
}

function setVal(id, val) {
  const el = getEl(id);
  if (el && val !== undefined && val !== null) el.value = val;
}

function setChk(id, val) {
  const el = getEl(id);
  if (el) el.checked = !!val;
}

function setRadio(name, val) {
  if (!val) return;
  const el = document.querySelector(`#ir-form-root input[name="${name}"][value="${CSS.escape(String(val))}"]`);
  if (el) el.checked = true;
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

function buildShellHtml() {
  return `
    <div class="page-head">
      <div>
        <div class="page-eyebrow" style="color:var(--crimson);">Patient Safety Unit · Risk Management</div>
        <h1 class="page-title">Incident Reporting System (IR 3.0)</h1>
        <p class="page-desc">Structured two-stage incident notification with digital signatures, encrypted patient identifiers, and automatic RCA² linkage.</p>
      </div>
      <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
        <div class="seg-tabs">
          <button type="button" class="seg-tab active" data-ir-tab="list">Incident Register</button>
          <button type="button" class="seg-tab" data-ir-tab="form">+ New IR 3.0 Form</button>
        </div>
        <label class="btn btn-sm" style="cursor:pointer;">
          Import .ir File
          <input type="file" id="ir-import-input" accept=".ir,.json" class="hidden">
        </label>
      </div>
    </div>

    <div id="ir-pane-list" class="view-pane active">
      <div class="card">
        <div class="card-header">
          <div style="display:flex;align-items:center;gap:0.6rem;flex-wrap:wrap;">
            <span class="card-title" style="color:var(--crimson);">Patient Safety Incident Register</span>
            <span id="ir-pii-policy-tag" class="tag tag-accent"></span>
          </div>
          <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
            <input type="text" id="ir-search" class="inp" placeholder="Search ref, facility, category..." style="width:14rem;padding:0.34rem 0.6rem;font-size:0.78rem;">
            <select id="ir-filter-outcome" class="inp" style="width:auto;padding:0.34rem 0.6rem;font-size:0.78rem;">
              <option value="">All Outcomes</option>
              ${IR_DATA.OUTCOMES.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join("")}
            </select>
            <select id="ir-filter-type" class="inp" style="width:auto;padding:0.34rem 0.6rem;font-size:0.78rem;">
              <option value="">All Types</option>
              <option value="Actual">Actual Incident</option>
              <option value="Near Miss">Near Miss</option>
            </select>
          </div>
        </div>
        <div class="tbl-wrap">
          <table class="tbl">
            <thead>
              <tr>
                <th>Ref No.</th>
                <th>Incident Date</th>
                <th>Facility &amp; State</th>
                <th>Patient RN (PII)</th>
                <th>Category &amp; Dept</th>
                <th>Outcome</th>
                <th>Stage / Status</th>
                <th class="text-right">Actions</th>
              </tr>
            </thead>
            <tbody id="ir-register-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>

    <div id="ir-pane-form" class="view-pane">
      <div id="ir-form-root" style="display:flex;flex-direction:column;gap:0.85rem;">
        <div class="card card-pad" style="border-top:3px solid var(--crimson);display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap;">
          <div>
            <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
              <span class="tag tag-crimson">CONFIDENTIAL · MEDICO-LEGAL</span>
              <span id="ir-form-mode-tag" class="tag tag-accent">New Incident Entry</span>
              <span class="font-mono" style="font-size:0.78rem;font-weight:700;color:var(--brass);" id="ir-hdr-ref">Ref: —</span>
            </div>
            <h2 class="font-display" style="font-size:1.15rem;font-weight:800;margin-top:0.35rem;">Patient Safety Incident Reporting Form (IR 3.0)</h2>
          </div>
          <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;">
            <button type="button" id="ir-btn-reveal-pii" class="btn btn-brass btn-sm hidden">Reveal Protected PII</button>
            <button type="button" id="ir-btn-launch-rca" class="btn btn-brass btn-sm hidden">Initiate Linked RCA²</button>
            <button type="button" id="ir-btn-export-file" class="btn btn-sm hidden">Export .ir</button>
            <button type="button" id="ir-btn-print" class="btn btn-sm">Print A4 PDF</button>
            <button type="button" id="ir-btn-reset" class="btn btn-danger btn-sm">New / Reset</button>
          </div>
        </div>

        <div class="progress-steps">
          <div class="prog-step active" id="ir-prog-1"><span class="sn">A</span>Reporter Entry</div>
          <div class="prog-step" id="ir-prog-2"><span class="sn">B</span>Quality Manager Review</div>
          <div class="prog-step" id="ir-prog-3"><span class="sn">✓</span>Finalized &amp; Routed</div>
        </div>

        <div class="section-band crimson">
          <h2>Section A — To Be Completed by the Reporter</h2>
          <span class="tag tag-crimson">REPORTER</span>
        </div>

        <div class="card card-pad" id="ir-card-a1">
          <div class="form-grid cols-3">
            <div>
              <label class="lbl req" for="ir-date-reporting">Date of Reporting</label>
              <input type="date" id="ir-date-reporting" class="inp" required>
            </div>
            <div>
              <label class="lbl req" for="ir-state">State</label>
              <select id="ir-state" class="inp" required></select>
            </div>
            <div>
              <label class="lbl req" for="ir-facility">Facility / Institution</label>
              <select id="ir-facility" class="inp" required></select>
            </div>
          </div>

          <div class="form-grid cols-4" style="margin-top:0.85rem;">
            <div class="span-2">
              <label class="lbl" for="ir-patient-name">Patient's Name (Encrypted PII)</label>
              <input type="text" id="ir-patient-name" class="inp" placeholder="Full name as per identification">
              <div class="hint">Encrypted with AES-GCM 256-bit prior to cloud persistence.</div>
            </div>
            <div>
              <label class="lbl req" for="ir-ref-acronym">Facility Acronym</label>
              <input type="text" id="ir-ref-acronym" class="inp font-mono" style="text-transform:uppercase;" maxlength="14" placeholder="e.g. HSB">
            </div>
            <div>
              <label class="lbl req" for="ir-ref-seq">Report No. (This Month)</label>
              <input type="number" id="ir-ref-seq" class="inp font-mono" min="1" placeholder="e.g. 1">
            </div>
          </div>

          <div class="form-grid cols-3" style="margin-top:0.85rem;">
            <div class="span-2">
              <label class="lbl" for="ir-ref-display">Reference No. (Auto-Generated)</label>
              <input type="text" id="ir-ref-display" class="inp font-mono" readonly placeholder="ACRONYM-MMYYYY-NNN">
            </div>
            <div>
              <label class="lbl" for="ir-date-reported">Date of Report</label>
              <input type="date" id="ir-date-reported" class="inp" readonly>
            </div>
          </div>
        </div>

        <div class="card card-pad" id="ir-card-a2">
          <div class="lbl" style="color:var(--accent);margin-bottom:0.6rem;">Incident Date &amp; Time</div>
          <div class="form-grid cols-4">
            <div><label class="lbl req" for="ir-date-incident">Date of Incident</label><input type="date" id="ir-date-incident" class="inp" required></div>
            <div><label class="lbl" for="ir-date-approx">If Uncertain — Approx. Date</label><input type="date" id="ir-date-approx" class="inp"></div>
            <div><label class="lbl req" for="ir-time-incident">Time of Incident</label><input type="time" id="ir-time-incident" class="inp"></div>
            <div><label class="lbl" for="ir-time-approx">If Uncertain — Approx. Time</label><input type="time" id="ir-time-approx" class="inp"></div>
          </div>
        </div>

        <div class="card card-pad" id="ir-card-a3">
          <div class="lbl" style="color:var(--accent);margin-bottom:0.6rem;">Patient Information</div>
          <div class="form-grid cols-3">
            <div>
              <label class="lbl" for="ir-patient-rn">RN / Identification No. (Encrypted PII)</label>
              <input type="text" id="ir-patient-rn" class="inp font-mono" placeholder="e.g. RN-884120">
            </div>
            <div>
              <label class="lbl" for="ir-patient-age">Age (Years)</label>
              <input type="number" id="ir-patient-age" class="inp" min="0" max="125" placeholder="Years">
            </div>
            <div>
              <label class="lbl" for="ir-patient-ethnic">Ethnicity</label>
              <select id="ir-patient-ethnic" class="inp">
                <option value="">Select...</option>
                ${IR_DATA.ETHNICITIES.map((e) => `<option value="${esc(e)}">${esc(e)}</option>`).join("")}
              </select>
            </div>
          </div>

          <div class="form-grid cols-3" style="margin-top:0.85rem;">
            <div>
              <label class="lbl req">Gender</label>
              <div class="radio-inline">
                <label class="radio-opt"><input type="radio" name="ir-gender" value="Male"> Male</label>
                <label class="radio-opt"><input type="radio" name="ir-gender" value="Female"> Female</label>
                <label class="radio-opt"><input type="radio" name="ir-gender" value="Unknown"> Unknown</label>
              </div>
            </div>
            <div>
              <label class="lbl req">Patient Status</label>
              <div class="radio-inline">
                <label class="radio-opt"><input type="radio" name="ir-pstatus" value="Alive"> Alive</label>
                <label class="radio-opt"><input type="radio" name="ir-pstatus" value="Deceased"> Deceased</label>
              </div>
            </div>
            <div>
              <label class="lbl">Language Barrier</label>
              <div class="radio-inline">
                <label class="radio-opt"><input type="radio" name="ir-lang" value="Yes"> Yes</label>
                <label class="radio-opt"><input type="radio" name="ir-lang" value="No"> No</label>
              </div>
            </div>
          </div>

          <div style="margin-top:0.85rem;">
            <label class="lbl" for="ir-diagnosis">Primary Diagnosis</label>
            <input type="text" id="ir-diagnosis" class="inp" placeholder="Primary clinical diagnosis at time of incident">
          </div>
        </div>

        <div class="card card-pad" id="ir-card-a4">
          <div class="lbl" style="color:var(--accent);margin-bottom:0.6rem;">Patient Type, Location &amp; Department(s) Involved</div>
          <div class="form-grid cols-2">
            <div>
              <label class="lbl req">Type of Patient</label>
              <div class="radio-inline">
                ${IR_DATA.PATIENT_TYPES.map((pt) => `<label class="radio-opt"><input type="radio" name="ir-ptype" value="${esc(pt)}"> ${esc(pt)}</label>`).join("")}
              </div>
            </div>
            <div>
              <label class="lbl" for="ir-ward">Location / Ward / Clinic</label>
              <input type="text" id="ir-ward" class="inp" placeholder="e.g. Ward 6B, Surgical, ICU">
            </div>
          </div>

          <div class="divider"></div>
          <label class="lbl">Department(s) Involved (Select all that apply)</label>
          <div class="check-grid" style="margin-top:0.35rem;">
            ${IR_DATA.DEPARTMENTS.map((d) => `<label class="check-opt"><input type="checkbox" id="ir-dept-${d.key}" value="${esc(d.label)}"> <span>${esc(d.label)}</span></label>`).join("")}
          </div>
          <div id="ir-dept-others-wrap" class="hidden" style="margin-top:0.6rem;">
            <label class="lbl" for="ir-dept-others-text">Specify Other Department(s)</label>
            <input type="text" id="ir-dept-others-text" class="inp" placeholder="Specify department...">
          </div>
        </div>

        <div class="card card-pad" id="ir-card-a5">
          <div class="lbl req" style="color:var(--accent);margin-bottom:0.55rem;">Type of Incident</div>
          <div class="choice-cards-2">
            <label class="incident-card" id="ir-itc-actual">
              <input type="radio" name="ir-itype" value="Actual" id="ir-itr-actual">
              <div>
                <div class="incident-card-title">Actual Incident</div>
                <div class="incident-card-desc">The incident reached the patient and may have caused harm.</div>
              </div>
            </label>
            <label class="incident-card near-miss" id="ir-itc-nearmiss">
              <input type="radio" name="ir-itype" value="Near Miss" id="ir-itr-nearmiss">
              <div>
                <div class="incident-card-title">Near Miss</div>
                <div class="incident-card-desc">An incident that did not reach the patient due to chance or timely intervention.</div>
              </div>
            </label>
          </div>
        </div>

        <div class="card card-pad" id="ir-card-a6">
          <div class="lbl" style="color:var(--accent);margin-bottom:0.45rem;">Incident Category (Select all applicable)</div>
          <ul class="ir-cat-list">
            ${IR_DATA.CATEGORIES.map((c) => `
              <li>
                <span class="ir-cat-num">${esc(c.num)}</span>
                <div style="flex:1;">
                  <label class="check-opt"><input type="checkbox" id="ir-cat-${c.key}"> <span>${esc(c.label)}</span></label>
                  ${c.key === "xiv" ? `<input type="text" id="ir-cat-xiv-text" class="inp hidden" placeholder="Please specify other incident type..." style="margin-top:0.4rem;">` : ""}
                </div>
              </li>
            `).join("")}
          </ul>
        </div>

        <div class="card card-pad" id="ir-card-a7">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;margin-bottom:0.35rem;">
            <label class="lbl req" for="ir-description" style="margin:0;">Brief Description of What Happened</label>
            <span id="ir-desc-wc" class="font-mono" style="font-size:0.72rem;color:var(--dim);">0 words (recommended ≥ 30)</span>
          </div>
          <textarea id="ir-description" class="inp" rows="5" placeholder="Describe what occurred prior to and during the incident, including relevant clinical context..."></textarea>
        </div>

        <div id="ir-outcome-section" class="hidden">
          <div class="card card-pad" id="ir-card-a8">
            <div id="ir-severe-alert" class="alert danger hidden" style="margin-bottom:0.85rem;">
              <div><strong>Mandatory RCA² Required:</strong> Severe harm or death requires a mandatory Root Cause Analysis (RCA²) and immediate notification to the Hospital Director, State Health Department (JKN), and Patient Safety Unit.</div>
            </div>
            <label class="lbl req">Patient Outcome (Actual Incidents Only)</label>
            <div class="outcome-grid" style="margin-top:0.4rem;">
              ${IR_DATA.OUTCOMES.map((o) => {
                const cls = o.value === "Cannot be determined" ? "oc-unknown" : `oc-${o.value.toLowerCase()}`;
                return `
                  <label class="outcome-tile ${cls}">
                    <input type="radio" name="ir-outcome" value="${esc(o.value)}">
                    <div class="outcome-dot" style="background:${o.color};"></div>
                    <span class="outcome-label">${esc(o.label)}</span>
                  </label>`;
              }).join("")}
            </div>
            <div class="divider"></div>
            <label class="lbl">Immediate Action Following Incident</label>
            <div class="check-grid" style="margin-top:0.35rem;">
              ${IR_DATA.IMMEDIATE_ACTIONS.map((a) => `<label class="check-opt"><input type="checkbox" id="ir-ia-${a.key}"> <span>${esc(a.label)}</span></label>`).join("")}
            </div>
            <input type="text" id="ir-ia-other-text" class="inp hidden" placeholder="Specify other immediate action..." style="margin-top:0.55rem;">
          </div>
        </div>

        <div class="card card-pad" id="ir-card-a9">
          <div class="form-grid cols-2">
            <div>
              <label class="lbl req" for="ir-rep-desig">Reporter Designation</label>
              <select id="ir-rep-desig" class="inp">
                <option value="">Select...</option>
                ${IR_DATA.REPORTER_DESIGNATIONS.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join("")}
              </select>
            </div>
            <div id="ir-rep-other-wrap" class="hidden">
              <label class="lbl" for="ir-rep-other">Specify Designation</label>
              <input type="text" id="ir-rep-other" class="inp" placeholder="e.g. Physiotherapist">
            </div>
          </div>

          <div class="divider"></div>
          <div id="ir-rep-sign-cta">
            <div class="alert" style="margin-bottom:0.75rem;font-size:0.76rem;">
              Notify your Head of Department immediately as part of clinical governance. Signing locks Section A and routes the incident to the Facility Quality Manager.
            </div>
            <button type="button" id="ir-btn-open-rep-sign" class="btn btn-brass btn-block" style="padding:0.65rem;">
              Sign &amp; Lock Section A — Submit to Quality Manager
            </button>
          </div>
          <div id="ir-rep-sig-display" class="sig-verified hidden">
            <strong>Section A Signed &amp; Locked</strong>
            <div id="ir-rep-sig-info" style="margin-top:0.25rem;"></div>
            <img id="ir-rep-sig-img" alt="Reporter signature" class="hidden">
          </div>
        </div>

        <div id="ir-section-b" class="hidden">
          <div class="section-band">
            <h2>Section B — To Be Completed by Risk / Quality Manager</h2>
            <span class="tag tag-accent">QUALITY MANAGER</span>
          </div>
          <div class="card card-pad" id="ir-card-b">
            <div class="alert" style="margin-bottom:0.8rem;font-size:0.76rem;">
              Mandatory RCA² applies to Severe or Death outcomes, QM-directed cases, or directives from State Health Department / MoH Headquarters. Submit within 5 working days of incident date.
            </div>
            <div id="ir-qm-mandatory-rca" class="alert warn hidden" style="margin-bottom:0.8rem;font-size:0.76rem;">
              <strong>Mandatory RCA² Triggered:</strong> Ensure an RCA² investigation is initiated and linked to this reference number.
            </div>

            <label class="lbl">1. Action Taken</label>
            <div class="pill-toggle-group" style="margin-top:0.35rem;margin-bottom:0.85rem;">
              ${IR_DATA.QM_ACTIONS.map((a) => `
                <label class="pill-toggle">
                  <input type="checkbox" id="ir-qb-${a.key}">
                  <span>${esc(a.label)}</span>
                </label>`).join("")}
            </div>

            <div style="margin-bottom:0.85rem;">
              <label class="lbl" for="ir-qb-comments">Additional Comments / Directive</label>
              <textarea id="ir-qb-comments" class="inp" rows="3" placeholder="Quality/Risk Manager review comments..."></textarea>
            </div>

            <div class="form-grid cols-2" style="margin-bottom:0.85rem;">
              <div>
                <label class="lbl" for="ir-qb-eir-date">Date of National e-IR Recording</label>
                <input type="date" id="ir-qb-eir-date" class="inp">
              </div>
              <div>
                <label class="lbl" for="ir-qb-eir-ref">National Reference No. (if applicable)</label>
                <input type="text" id="ir-qb-eir-ref" class="inp font-mono" placeholder="Auto or manual reference">
              </div>
            </div>

            <div class="divider"></div>
            <div id="ir-qm-sign-cta">
              <button type="button" id="ir-btn-open-qm-sign" class="btn btn-primary btn-block" style="padding:0.65rem;">
                Sign Section B — Verify &amp; Advance Workflow
              </button>
            </div>
            <div id="ir-qm-sig-display" class="sig-verified hidden">
              <strong>Section B Verified by Quality / Risk Manager</strong>
              <div id="ir-qm-sig-info" style="margin-top:0.25rem;"></div>
              <img id="ir-qm-sig-img" alt="Quality Manager signature" class="hidden">
            </div>
          </div>
        </div>
      </div>
    </div>

    <div id="modal-ir-rep-sign" class="modal-bg">
      <div class="modal-box">
        <div class="modal-head">
          <h3 class="font-display" style="font-size:1rem;font-weight:800;">Reporter Digital Signature — Section A</h3>
          <button type="button" class="btn btn-xs" data-close-modal="modal-ir-rep-sign">✕</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:0.8rem;">
          <div>
            <label class="lbl req" for="ir-sign-rep-name">Full Name</label>
            <input type="text" id="ir-sign-rep-name" class="inp" placeholder="Full name as per identification">
          </div>
          <div>
            <label class="lbl req">Draw Signature</label>
            <div class="sig-box">
              <div class="sig-canvas-wrap"><canvas id="ir-rep-canvas" class="sig-canvas"></canvas></div>
              <div style="margin-top:0.45rem;display:flex;justify-content:flex-end;">
                <button type="button" id="ir-rep-clear-sig" class="btn btn-xs">Clear</button>
              </div>
            </div>
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-sm" data-close-modal="modal-ir-rep-sign">Cancel</button>
          <button type="button" id="ir-rep-confirm-sign" class="btn btn-brass btn-sm">Sign &amp; Submit Section A</button>
        </div>
      </div>
    </div>

    <div id="modal-ir-qm-sign" class="modal-bg">
      <div class="modal-box">
        <div class="modal-head">
          <h3 class="font-display" style="font-size:1rem;font-weight:800;">Quality / Risk Manager Signature — Section B</h3>
          <button type="button" class="btn btn-xs" data-close-modal="modal-ir-qm-sign">✕</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:0.8rem;">
          <div>
            <label class="lbl req" for="ir-sign-qm-name">Full Name</label>
            <input type="text" id="ir-sign-qm-name" class="inp" placeholder="Quality Manager full name">
          </div>
          <div>
            <label class="lbl req" for="ir-sign-qm-desig">Designation</label>
            <input type="text" id="ir-sign-qm-desig" class="inp" placeholder="e.g. Quality Manager / Hospital Director">
          </div>
          <div>
            <label class="lbl req">Draw Signature</label>
            <div class="sig-box">
              <div class="sig-canvas-wrap"><canvas id="ir-qm-canvas" class="sig-canvas"></canvas></div>
              <div style="margin-top:0.45rem;display:flex;justify-content:flex-end;">
                <button type="button" id="ir-qm-clear-sig" class="btn btn-xs">Clear</button>
              </div>
            </div>
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-sm" data-close-modal="modal-ir-qm-sign">Cancel</button>
          <button type="button" id="ir-qm-confirm-sign" class="btn btn-primary btn-sm">Sign &amp; Finalize Section B</button>
        </div>
      </div>
    </div>
  `;
}

function populateFacilitySelectors(selectedState = "", selectedFacId = "") {
  const scoped = getScopedFacilities();
  const stateSet = [...new Set(scoped.map((f) => f.state))];
  const statesToShow = stateSet.length ? STATES.filter((s) => stateSet.includes(s)) : STATES;
  const stSel = getEl("ir-state");
  stSel.innerHTML = statesToShow.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  if (selectedState && statesToShow.includes(selectedState)) {
    stSel.value = selectedState;
  } else if (ctx.user.state && statesToShow.includes(ctx.user.state)) {
    stSel.value = ctx.user.state;
  }
  filterIrFacilities(selectedFacId);
}

function filterIrFacilities(preferredFacId = "") {
  const st = gv("ir-state");
  const scoped = getScopedFacilities().filter((f) => f.state === st);
  const list = scoped.length ? scoped : getScopedFacilities();
  const facSel = getEl("ir-facility");
  facSel.innerHTML = list.map((f) => `<option value="${esc(f.id)}">${esc(f.name)} (${esc(f.type)})</option>`).join("");
  if (preferredFacId && list.some((f) => f.id === preferredFacId)) {
    facSel.value = preferredFacId;
  } else if (ctx.user.facilityId && list.some((f) => f.id === ctx.user.facilityId)) {
    facSel.value = ctx.user.facilityId;
  }
  const facObj = list.find((f) => f.id === facSel.value);
  if (facObj && !activeRecord) {
    setVal("ir-ref-acronym", facObj.code || "");
    buildRefNo();
  }
}

function buildRefNo() {
  const acr = gv("ir-ref-acronym").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const seqNum = parseInt(gv("ir-ref-seq"), 10);
  const seq = Number.isFinite(seqNum) && seqNum > 0 ? String(seqNum).padStart(3, "0") : "";
  const repDate = gv("ir-date-reporting");
  let yr, mo;
  if (/^\d{4}-\d{2}-\d{2}$/.test(repDate)) {
    [yr, mo] = repDate.split("-");
  } else {
    const d = new Date();
    yr = String(d.getFullYear());
    mo = String(d.getMonth() + 1).padStart(2, "0");
  }
  currentFormState.refNo = acr && seq ? `${acr}-${mo}${yr}-${seq}` : "";
  setVal("ir-ref-display", currentFormState.refNo);
  const hdr = getEl("ir-hdr-ref");
  if (hdr) hdr.textContent = `Ref: ${currentFormState.refNo || "—"}`;
}

function updateWordCount() {
  const txt = gv("ir-description").trim();
  const words = txt ? txt.split(/\s+/).length : 0;
  const el = getEl("ir-desc-wc");
  if (!el) return;
  el.textContent = `${words} word${words !== 1 ? "s" : ""} (recommended ≥ 30)`;
  el.style.color = words >= 30 ? "var(--emerald)" : "var(--crimson)";
}

function handleIncidentTypeChange() {
  const itype = gr("ir-itype");
  getEl("ir-outcome-section").classList.toggle("hidden", itype !== "Actual");
  handleOutcomeChange(false);
}

function handleOutcomeChange(autoTickRca = true) {
  const itype = gr("ir-itype");
  const outcome = gr("ir-outcome");
  const isSevere = itype === "Actual" && (outcome === "Severe" || outcome === "Death");
  getEl("ir-severe-alert").classList.toggle("hidden", !isSevere);
  getEl("ir-qm-mandatory-rca").classList.toggle("hidden", !isSevere);
  if (autoTickRca && isSevere) {
    const qb = getEl("ir-qb-actionRCA");
    if (qb && !qb.disabled) qb.checked = true;
  }
}

function setSectionLock(cardIds, locked) {
  cardIds.forEach((id) => {
    const card = getEl(id);
    if (!card) return;
    card.classList.toggle("locked-card", locked);
    card.querySelectorAll("input,select,button").forEach((el) => {
      if (!el.classList.contains("keep-active")) el.disabled = locked;
    });
    card.querySelectorAll("textarea").forEach((ta) => {
      ta.readOnly = locked;
    });
  });
}

function updateProgressSteps(stage) {
  [1, 2, 3].forEach((n) => {
    const el = getEl(`ir-prog-${n}`);
    if (!el) return;
    el.classList.remove("active", "done");
    if (n <= stage) el.classList.add("done");
    else if (n === stage + 1) el.classList.add("active");
  });
}

function applyStageUi(stage) {
  const aCards = [
    "ir-card-a1", "ir-card-a2", "ir-card-a3", "ir-card-a4",
    "ir-card-a5", "ir-card-a6", "ir-card-a7", "ir-card-a8", "ir-card-a9"
  ];
  const repSig = currentFormState.signatures?.reporter;
  const qmSig = currentFormState.signatures?.qm;

  if (stage >= 1) {
    setSectionLock(aCards, true);
    getEl("ir-rep-sign-cta").classList.add("hidden");
    getEl("ir-rep-sig-display").classList.remove("hidden");
    getEl("ir-rep-sig-info").textContent = repSig
      ? `${repSig.name || "Reporter"} · Signed ${repSig.datetime || ""}`
      : "Signed";
    const img = getEl("ir-rep-sig-img");
    if (repSig?.sigData && repSig.sigData !== "[stripped]") {
      img.src = repSig.sigData;
      img.classList.remove("hidden");
    } else {
      img.classList.add("hidden");
    }
    getEl("ir-section-b").classList.remove("hidden");
  } else {
    setSectionLock(aCards, false);
    getEl("ir-rep-sign-cta").classList.remove("hidden");
    getEl("ir-rep-sig-display").classList.add("hidden");
    getEl("ir-section-b").classList.add("hidden");
  }

  const canSignSectionB = ctx.user.role === "FACILITY_APPROVER" || ctx.user.role === "JKN" || ctx.user.role === "HQ";
  if (stage >= 2) {
    setSectionLock(["ir-card-b"], true);
    getEl("ir-qm-sign-cta").classList.add("hidden");
    getEl("ir-qm-sig-display").classList.remove("hidden");
    getEl("ir-qm-sig-info").textContent = qmSig
      ? `${qmSig.name || "Quality Manager"} (${qmSig.designation || ""}) · Signed ${qmSig.datetime || ""}`
      : "Verified";
    const img = getEl("ir-qm-sig-img");
    if (qmSig?.sigData && qmSig.sigData !== "[stripped]") {
      img.src = qmSig.sigData;
      img.classList.remove("hidden");
    } else {
      img.classList.add("hidden");
    }
  } else {
    setSectionLock(["ir-card-b"], !canSignSectionB);
    getEl("ir-qm-sign-cta").classList.toggle("hidden", !canSignSectionB);
    getEl("ir-qm-sig-display").classList.add("hidden");
  }

  updateProgressSteps(stage);
}

function collectIrFormData() {
  const departments = {};
  IR_DATA.DEPARTMENTS.forEach((d) => {
    departments[d.key] = gc(`ir-dept-${d.key}`);
  });
  departments.othersText = sanitizeText(gv("ir-dept-others-text"), 160);

  const categories = {};
  IR_DATA.CATEGORIES.forEach((c) => {
    categories[c.key] = gc(`ir-cat-${c.key}`);
  });
  categories.xivText = sanitizeText(gv("ir-cat-xiv-text"), 200);

  const immediateAction = {};
  IR_DATA.IMMEDIATE_ACTIONS.forEach((a) => {
    immediateAction[a.key] = gc(`ir-ia-${a.key}`);
  });
  immediateAction.otherText = sanitizeText(gv("ir-ia-other-text"), 200);

  const incidentType = gr("ir-itype") || "Actual";
  const outcome = incidentType === "Actual" ? (gr("ir-outcome") || "None") : "None";

  return {
    dateReporting: gv("ir-date-reporting"),
    dateReported: gv("ir-date-reported") || gv("ir-date-reporting"),
    refAcronym: sanitizeText(gv("ir-ref-acronym"), 14).toUpperCase(),
    refSeq: gv("ir-ref-seq"),
    dateIncident: gv("ir-date-incident"),
    dateIncidentApprox: gv("ir-date-approx"),
    timeIncident: gv("ir-time-incident"),
    timeIncidentApprox: gv("ir-time-approx"),
    patientName: sanitizeText(gv("ir-patient-name"), 140),
    patientRN: sanitizeText(gv("ir-patient-rn"), 60),
    patientAge: gv("ir-patient-age"),
    patientEthnic: gv("ir-patient-ethnic"),
    gender: gr("ir-gender"),
    patientStatus: gr("ir-pstatus"),
    langBarrier: gr("ir-lang"),
    diagnosis: sanitizeText(gv("ir-diagnosis"), 240),
    patientType: gr("ir-ptype"),
    locationWard: sanitizeText(gv("ir-ward"), 120),
    departments,
    incidentType,
    categories,
    description: sanitizeText(gv("ir-description"), 3500),
    outcome,
    immediateAction,
    reporterDesignation: gv("ir-rep-desig"),
    reporterDesignationOther: sanitizeText(gv("ir-rep-other"), 100),
    sectionB: {
      actionPrescription: gc("ir-qb-actionPrescription"),
      actionMonitor: gc("ir-qb-actionMonitor"),
      actionRCA: gc("ir-qb-actionRCA"),
      actionMIRCA: gc("ir-qb-actionMIRCA"),
      comments: sanitizeText(gv("ir-qb-comments"), 1500),
      eirDate: gv("ir-qb-eir-date"),
      eirRefNo: sanitizeText(gv("ir-qb-eir-ref"), 80)
    },
    formStage: currentFormState.stage
  };
}

function validateSectionA() {
  if (!gv("ir-date-reporting")) return "Date of Reporting is required.";
  if (!gv("ir-facility")) return "Facility is required.";
  if (!currentFormState.refNo) return "Enter Facility Acronym and Monthly Report No. to generate Reference No.";
  if (!gv("ir-date-incident")) return "Date of Incident is required.";
  if (!gr("ir-gender")) return "Patient Gender is required.";
  if (!gr("ir-pstatus")) return "Patient Status is required.";
  if (!gr("ir-ptype")) return "Type of Patient is required.";
  if (!gr("ir-itype")) return "Select Actual Incident or Near Miss.";
  if (!gv("ir-description").trim()) return "Brief description of what happened is required.";
  if (gr("ir-itype") === "Actual" && !gr("ir-outcome")) return "Select Patient Outcome for actual incidents.";
  if (!gv("ir-rep-desig")) return "Reporter Designation is required.";
  return null;
}

async function submitReporterSignature() {
  const name = sanitizeText(gv("ir-sign-rep-name"), 140);
  const sigData = reporterSigPad?.toDataURL();
  if (!name || !sigData) {
    showToast("Enter your full name and draw your signature.", "warn");
    return;
  }

  const btn = getEl("ir-rep-confirm-sign");
  btn.disabled = true;
  btn.textContent = "Submitting...";

  try {
    const facId = gv("ir-facility");
    const facObj = (ctx.facilities || []).find((f) => f.id === facId);
    const raw = collectIrFormData();
    raw.formStage = 1;
    const encryptedData = await encryptPIIFields(raw, IR_PII_DEFS);
    const stages = await resolveStagesForFacility("IR", facObj);
    const wfs = await listWorkflows();
    const slaDays = wfs.IR?.slaDays || 5;
    const slaDue = new Date(Date.now() + slaDays * 86400000).toISOString();

    currentFormState.stage = 1;
    currentFormState.signatures.reporter = {
      name,
      designation: raw.reporterDesignation,
      sigData,
      datetime: formatDateTime(new Date().toISOString())
    };

    const rec = await createRecord({
      module: "IR",
      ref: currentFormState.refNo,
      date: raw.dateIncident,
      state: facObj?.state || gv("ir-state"),
      pkdId: facObj?.pkdId || "",
      facilityId: facObj?.id || facId,
      facilityName: facObj?.name || "",
      program: facObj?.program || "Medical Programme",
      stages,
      stageIdx: 0,
      status: "ACTIVE",
      slaDueAt: slaDue,
      data: encryptedData,
      signatures: currentFormState.signatures,
      initialRemarks: `Section A signed by ${name} (${raw.incidentType} · ${raw.outcome})`
    }, ctx.user);

    activeRecord = rec;
    activePiiRevealed = true;
    revealedPiiValues = { patientName: raw.patientName, patientRN: raw.patientRN };
    closeModal("modal-ir-rep-sign");
    applyStageUi(1);
    updateFormToolbar();
    await ctx.refreshRecords();
    showToast(`IR ${rec.ref} submitted and locked for Quality Manager review.`, "ok");
  } catch (err) {
    showToast(err?.message || "Failed to save IR record.", "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Sign & Submit Section A";
  }
}

async function submitQmSignature() {
  if (!activeRecord) return;
  const name = sanitizeText(gv("ir-sign-qm-name"), 140);
  const desig = sanitizeText(gv("ir-sign-qm-desig"), 140);
  const sigData = qmSigPad?.toDataURL();
  if (!name || !desig || !sigData) {
    showToast("Enter name, designation, and draw your signature.", "warn");
    return;
  }

  const btn = getEl("ir-qm-confirm-sign");
  btn.disabled = true;
  btn.textContent = "Verifying...";

  try {
    currentFormState.stage = 2;
    currentFormState.signatures.qm = {
      name,
      designation: desig,
      sigData,
      datetime: formatDateTime(new Date().toISOString())
    };

    const nextData = {
      ...(activeRecord.data || {}),
      sectionB: {
        actionPrescription: gc("ir-qb-actionPrescription"),
        actionMonitor: gc("ir-qb-actionMonitor"),
        actionRCA: gc("ir-qb-actionRCA"),
        actionMIRCA: gc("ir-qb-actionMIRCA"),
        comments: sanitizeText(gv("ir-qb-comments"), 1500),
        eirDate: gv("ir-qb-eir-date"),
        eirRefNo: sanitizeText(gv("ir-qb-eir-ref"), 80)
      },
      formStage: 2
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
        signatures: currentFormState.signatures,
        stageIdx: nextIdx,
        status: nextStatus
      },
      ctx.user,
      "Section B Verified (Quality Manager)",
      nextData.sectionB.comments || `Verified by ${name} (${desig})`
    );

    closeModal("modal-ir-qm-sign");
    applyStageUi(2);
    updateFormToolbar();
    await ctx.refreshRecords();
    showToast(`IR ${activeRecord.ref} verified and advanced.`, "ok");
  } catch (err) {
    showToast(err?.message || "Failed to finalize Section B.", "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Sign & Finalize Section B";
  }
}

function resetIrForm() {
  activeRecord = null;
  activePiiRevealed = false;
  revealedPiiValues = { patientName: "", patientRN: "" };
  currentFormState = { stage: 0, refNo: "", signatures: {} };

  applyStageUi(0);
  const root = getEl("ir-form-root");
  root.querySelectorAll('input[type="text"],input[type="number"],input[type="date"],input[type="time"],select,textarea').forEach((el) => {
    el.value = "";
  });
  root.querySelectorAll('input[type="checkbox"],input[type="radio"]').forEach((el) => {
    el.checked = false;
  });

  const today = new Date().toISOString().slice(0, 10);
  setVal("ir-date-reporting", today);
  setVal("ir-date-reported", today);
  setVal("ir-date-incident", today);
  setVal("ir-qb-eir-date", today);

  populateFacilitySelectors();
  const nextSeq = (ctx.getRecords() || []).filter((r) => r.module === "IR").length + 1;
  setVal("ir-ref-seq", String(nextSeq));
  buildRefNo();

  getEl("ir-outcome-section").classList.add("hidden");
  getEl("ir-dept-others-wrap").classList.add("hidden");
  getEl("ir-cat-xiv-text").classList.add("hidden");
  getEl("ir-ia-other-text").classList.add("hidden");
  getEl("ir-rep-other-wrap").classList.add("hidden");
  getEl("ir-severe-alert").classList.add("hidden");
  getEl("ir-qm-mandatory-rca").classList.add("hidden");

  reporterSigPad?.clear();
  qmSigPad?.clear();
  setVal("ir-sign-rep-name", ctx.user.name || "");
  setVal("ir-sign-qm-name", ctx.user.name || "");
  setVal("ir-sign-qm-desig", ctx.user.designation || "Quality Manager");

  updateWordCount();
  updateFormToolbar();
}

function updateFormToolbar() {
  const modeTag = getEl("ir-form-mode-tag");
  const revealBtn = getEl("ir-btn-reveal-pii");
  const rcaBtn = getEl("ir-btn-launch-rca");
  const expBtn = getEl("ir-btn-export-file");

  if (!activeRecord) {
    modeTag.textContent = "New Incident Entry";
    revealBtn.classList.add("hidden");
    rcaBtn.classList.add("hidden");
    expBtn.classList.add("hidden");
    return;
  }

  modeTag.textContent = `Record · ${TIER_LABEL[getCurrentStage(activeRecord)] || activeRecord.status}`;
  expBtn.classList.remove("hidden");

  const canReveal = canViewUnmaskedPII(ctx.user) && !activePiiRevealed;
  revealBtn.classList.toggle("hidden", !canReveal);

  const outcome = activeRecord.data?.outcome;
  const isSevere = outcome === "Severe" || outcome === "Death" || activeRecord.data?.sectionB?.actionRCA;
  rcaBtn.classList.toggle("hidden", !isSevere);
}

export function openIrDetail(recordId) {
  const rec = (ctx.getRecords() || []).find((r) => r.id === recordId && r.module === "IR");
  if (!rec) {
    showToast("IR record not found in your scope.", "err");
    return;
  }

  resetIrForm();
  activeRecord = rec;
  activePiiRevealed = false;
  const d = rec.data || {};
  currentFormState = {
    stage: d.formStage || (rec.status === "FINAL" ? 2 : 1),
    refNo: rec.ref,
    signatures: rec.signatures || {}
  };

  setVal("ir-date-reporting", d.dateReporting || rec.date);
  setVal("ir-date-reported", d.dateReported || d.dateReporting || rec.date);
  populateFacilitySelectors(rec.state, rec.facilityId);
  setVal("ir-ref-acronym", d.refAcronym || rec.ref.split("-")[0] || "");
  setVal("ir-ref-seq", d.refSeq || "");
  setVal("ir-ref-display", rec.ref);
  getEl("ir-hdr-ref").textContent = `Ref: ${rec.ref}`;

  setVal("ir-patient-name", getMaskedField(d.patientName, "name"));
  setVal("ir-patient-rn", getMaskedField(d.patientRN, "id"));
  setVal("ir-date-incident", d.dateIncident || rec.date);
  setVal("ir-date-approx", d.dateIncidentApprox || "");
  setVal("ir-time-incident", d.timeIncident || "");
  setVal("ir-time-approx", d.timeIncidentApprox || "");
  setVal("ir-patient-age", d.patientAge || "");
  setVal("ir-patient-ethnic", d.patientEthnic || "");
  setRadio("ir-gender", d.gender);
  setRadio("ir-pstatus", d.patientStatus);
  setRadio("ir-lang", d.langBarrier);
  setVal("ir-diagnosis", d.diagnosis || "");
  setRadio("ir-ptype", d.patientType);
  setVal("ir-ward", d.locationWard || "");

  const depts = d.departments || {};
  IR_DATA.DEPARTMENTS.forEach((dp) => setChk(`ir-dept-${dp.key}`, depts[dp.key]));
  setVal("ir-dept-others-text", depts.othersText || "");
  getEl("ir-dept-others-wrap").classList.toggle("hidden", !depts.others);

  setRadio("ir-itype", d.incidentType || "Actual");
  handleIncidentTypeChange();

  const cats = d.categories || {};
  IR_DATA.CATEGORIES.forEach((c) => setChk(`ir-cat-${c.key}`, cats[c.key]));
  setVal("ir-cat-xiv-text", cats.xivText || "");
  getEl("ir-cat-xiv-text").classList.toggle("hidden", !cats.xiv);

  setVal("ir-description", d.description || "");
  updateWordCount();
  if (d.outcome) {
    setRadio("ir-outcome", d.outcome);
    handleOutcomeChange(false);
  }

  const ia = d.immediateAction || {};
  IR_DATA.IMMEDIATE_ACTIONS.forEach((a) => setChk(`ir-ia-${a.key}`, ia[a.key]));
  setVal("ir-ia-other-text", ia.otherText || "");
  getEl("ir-ia-other-text").classList.toggle("hidden", !ia.other);

  setVal("ir-rep-desig", d.reporterDesignation || "");
  setVal("ir-rep-other", d.reporterDesignationOther || "");
  getEl("ir-rep-other-wrap").classList.toggle("hidden", d.reporterDesignation !== "Others");

  const b = d.sectionB || {};
  IR_DATA.QM_ACTIONS.forEach((a) => setChk(`ir-qb-${a.key}`, b[a.key]));
  setVal("ir-qb-comments", b.comments || "");
  setVal("ir-qb-eir-date", b.eirDate || new Date().toISOString().slice(0, 10));
  setVal("ir-qb-eir-ref", b.eirRefNo || rec.ref);

  applyStageUi(currentFormState.stage);
  updateFormToolbar();
  setIrSubTab("form");
}

async function revealActivePii() {
  if (!activeRecord || !canViewUnmaskedPII(ctx.user)) return;
  const dec = await decryptPIIFields(activeRecord.data || {}, ["patientName", "patientRN"]);
  revealedPiiValues = { patientName: dec.patientName || "", patientRN: dec.patientRN || "" };
  setVal("ir-patient-name", revealedPiiValues.patientName || "—");
  setVal("ir-patient-rn", revealedPiiValues.patientRN || "—");
  activePiiRevealed = true;
  await logPiiReveal(activeRecord, ["patientName", "patientRN"], ctx.user);
  updateFormToolbar();
  showToast("Protected PII decrypted. Access recorded in immutable audit ledger.", "warn");
}

export function printIrRecord(rec, unmasked = null) {
  const d = rec.data || {};
  const cats = IR_DATA.CATEGORIES
    .filter((c) => d.categories?.[c.key])
    .map((c) => (c.key === "xiv" && d.categories?.xivText ? `${c.label}: ${d.categories.xivText}` : c.label));
  const depts = IR_DATA.DEPARTMENTS
    .filter((dp) => d.departments?.[dp.key])
    .map((dp) => (dp.key === "others" && d.departments?.othersText ? d.departments.othersText : dp.label));

  const pName = unmasked ? unmasked.patientName : getMaskedField(d.patientName, "name");
  const pRn = unmasked ? unmasked.patientRN : getMaskedField(d.patientRN, "id");

  const header = buildOfficialPrintHeader(
    "PATIENT SAFETY INCIDENT REPORT (IR 3.0)",
    "Confidential · Medical Care Quality Section · Ministry of Health Malaysia",
    [
      ["Ref No", rec.ref],
      ["Facility", `${rec.facilityName} (${rec.state})`],
      ["Workflow Stage", TIER_LABEL[getCurrentStage(rec)] || rec.status]
    ]
  );

  const row = (k, v) => `<tr><td style="padding:6px;border:1px solid #cbd5e1;font-weight:700;background:#f8fafc;width:30%;">${esc(k)}</td><td style="padding:6px;border:1px solid #cbd5e1;">${esc(v || "—")}</td></tr>`;

  const html = `
    ${header}
    <h3 style="font-size:11pt;margin:10px 0 6px;border-left:3px solid #0B242B;padding-left:8px;">SECTION A — INCIDENT DETAILS</h3>
    <table style="width:100%;border-collapse:collapse;font-size:9.5pt;margin-bottom:12px;">
      ${row("Date of Reporting / Incident", `${d.dateReporting || "—"} / ${d.dateIncident || rec.date} ${d.timeIncident || ""}`)}
      ${row("Patient Name / RN (PII)", `${pName || "—"} · ${pRn || "—"}`)}
      ${row("Age / Gender / Ethnicity", `${d.patientAge || "—"} yrs · ${d.gender || "—"} · ${d.patientEthnic || "—"}`)}
      ${row("Patient Status / Diagnosis", `${d.patientStatus || "—"} · ${d.diagnosis || "—"}`)}
      ${row("Patient Type / Ward", `${d.patientType || "—"} · ${d.locationWard || "—"}`)}
      ${row("Department(s) Involved", depts.join(", ") || "—")}
      ${row("Incident Type / Outcome", `${d.incidentType || "—"} · ${d.outcome || "—"}`)}
      ${row("Incident Categories", cats.join("; ") || "—")}
      ${row("Brief Description", d.description || "—")}
      ${row("Reporter Designation", d.reporterDesignation === "Others" ? d.reporterDesignationOther : d.reporterDesignation)}
    </table>
    <h3 style="font-size:11pt;margin:10px 0 6px;border-left:3px solid #0D8590;padding-left:8px;">SECTION B — QUALITY / RISK MANAGER REVIEW</h3>
    <table style="width:100%;border-collapse:collapse;font-size:9.5pt;margin-bottom:12px;">
      ${row("QM Action Taken", IR_DATA.QM_ACTIONS.filter((a) => d.sectionB?.[a.key]).map((a) => a.label).join(", ") || "Pending")}
      ${row("QM Comments", d.sectionB?.comments || "—")}
      ${row("e-IR Date / Ref", `${d.sectionB?.eirDate || "—"} · ${d.sectionB?.eirRefNo || "—"}`)}
      ${row("Reporter Signature", rec.signatures?.reporter ? `${rec.signatures.reporter.name} (${rec.signatures.reporter.datetime})` : "—")}
      ${row("QM Verification", rec.signatures?.qm ? `${rec.signatures.qm.name} — ${rec.signatures.qm.designation} (${rec.signatures.qm.datetime})` : "Pending")}
    </table>
    <div style="font-size:9pt;font-weight:700;margin-bottom:4px;">AUDIT TRAIL</div>
    <ul style="font-size:8.5pt;padding-left:18px;line-height:1.5;">
      ${(rec.audit || []).map((a) => `<li><strong>${esc(formatDateTime(a.at))}</strong> · ${esc(a.by)} — ${esc(a.action)} (${esc(a.remarks)})</li>`).join("")}
    </ul>`;
  printHtmlSheet(html);
}

function setIrSubTab(tab) {
  document.querySelectorAll("[data-ir-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.irTab === tab);
  });
  getEl("ir-pane-list").classList.toggle("active", tab === "list");
  getEl("ir-pane-form").classList.toggle("active", tab === "form");
}

export function renderIrList() {
  if (!ctx) return;
  const search = (gv("ir-search") || "").toLowerCase();
  const fOutcome = gv("ir-filter-outcome");
  const fType = gv("ir-filter-type");

  const piiTag = getEl("ir-pii-policy-tag");
  if (piiTag) {
    piiTag.textContent = canViewUnmaskedPII(ctx.user)
      ? "PII Masked by Default · Audited Reveal Authorized"
      : "PII Automatically Masked (RLS Policy)";
  }

  const allRecs = ctx.getRecords() || [];
  const rcaIrRefs = new Set(allRecs.filter((r) => r.module === "RCA").map((r) => r.data?.irRefNo || r.linkedRef).filter(Boolean));
  let irs = allRecs.filter((r) => r.module === "IR");

  if (fOutcome) irs = irs.filter((r) => (r.data?.outcome || "") === fOutcome);
  if (fType) irs = irs.filter((r) => (r.data?.incidentType || "") === fType);
  if (search) {
    irs = irs.filter((r) => {
      const d = r.data || {};
      const cats = IR_DATA.CATEGORIES.filter((c) => d.categories?.[c.key]).map((c) => c.label).join(" ");
      const hay = `${r.ref} ${r.facilityName} ${r.state} ${cats} ${d.locationWard || ""} ${d.outcome || ""}`.toLowerCase();
      return hay.includes(search);
    });
  }

  const tbody = getEl("ir-register-tbody");
  if (!tbody) return;
  if (!irs.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-state">No incident reports match the active filter. Click "+ New IR 3.0 Form" or import an encrypted .ir file.</td></tr>`;
    return;
  }

  tbody.innerHTML = irs.map((r) => {
    const d = r.data || {};
    const oc = d.outcome || "None";
    const ocTag = oc === "Death" || oc === "Severe" ? "tag-crimson" : oc === "Moderate" ? "tag-brass" : "tag-emerald";
    const cats = IR_DATA.CATEGORIES.filter((c) => d.categories?.[c.key]).map((c) => c.label);
    const depts = IR_DATA.DEPARTMENTS.filter((dp) => d.departments?.[dp.key]).map((dp) => dp.label);
    const needsRca = (oc === "Severe" || oc === "Death" || d.sectionB?.actionRCA) && !rcaIrRefs.has(r.ref);
    const stageLbl = TIER_LABEL[getCurrentStage(r)] || r.status;

    return `
      <tr>
        <td class="font-mono" style="font-weight:700;">${esc(r.ref)}</td>
        <td>${esc(d.dateIncident || r.date)}</td>
        <td>
          <div style="font-weight:700;">${esc(r.facilityName)}</div>
          <div style="font-size:0.72rem;color:var(--muted);">${esc(r.state)}</div>
        </td>
        <td class="font-mono">${esc(getMaskedField(d.patientRN, "id"))}</td>
        <td style="max-width:16rem;">
          <div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(cats[0] || d.incidentType || "Incident")}</div>
          <div style="font-size:0.72rem;color:var(--muted);">${esc(d.incidentType || "Actual")} · ${esc(depts.slice(0, 2).join(", ") || d.locationWard || "—")}</div>
        </td>
        <td><span class="tag ${ocTag}">${esc(oc)}</span></td>
        <td><span class="tag ${r.status === "FINAL" ? "tag-emerald" : r.status === "REJECTED" ? "tag-crimson" : "tag-accent"}">${esc(stageLbl)}</span></td>
        <td class="text-right" style="white-space:nowrap;">
          ${needsRca ? `<button type="button" class="btn btn-brass btn-xs" data-ir-rca="${esc(r.id)}">Start RCA²</button>` : ""}
          <button type="button" class="btn btn-xs" data-ir-open="${esc(r.id)}">Open</button>
          <button type="button" class="btn btn-xs" data-ir-wf="${esc(r.id)}">Workflow</button>
        </td>
      </tr>`;
  }).join("");

  tbody.querySelectorAll("[data-ir-open]").forEach((b) => {
    b.addEventListener("click", () => openIrDetail(b.dataset.irOpen));
  });
  tbody.querySelectorAll("[data-ir-wf]").forEach((b) => {
    b.addEventListener("click", () => ctx.onOpenWorkflowModal?.(b.dataset.irWf));
  });
  tbody.querySelectorAll("[data-ir-rca]").forEach((b) => {
    b.addEventListener("click", () => {
      const rec = allRecs.find((x) => x.id === b.dataset.irRca);
      if (rec) ctx.onOpenRcaForIr?.(rec);
    });
  });
}

async function handleLegacyImport(file) {
  if (!file) return;
  try {
    const parsed = await parseLegacyUpload(file, ctx.user);
    const irRecs = parsed.records.filter((r) => r.module === "IR");
    if (!irRecs.length) {
      showToast("The selected file does not contain an IR 3.0 record.", "warn");
      return;
    }
    for (const item of irRecs) {
      await createRecord(item, ctx.user);
    }
    await ctx.refreshRecords();
    showToast(`Imported ${irRecs.length} encrypted IR record(s) into workspace.`, "ok");
  } catch (err) {
    showToast(err?.message || "Failed to import .ir file.", "err");
  } finally {
    getEl("ir-import-input").value = "";
  }
}

export function initIrModule(context) {
  ctx = context;
  ctx.container.innerHTML = buildShellHtml();

  reporterSigPad = createSignaturePad("ir-rep-canvas");
  qmSigPad = createSignaturePad("ir-qm-canvas");

  ctx.container.querySelectorAll("[data-ir-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.irTab;
      if (tab === "form" && !activeRecord) resetIrForm();
      setIrSubTab(tab);
    });
  });

  ctx.container.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
  });

  getEl("ir-import-input").addEventListener("change", (e) => handleLegacyImport(e.target.files[0]));
  getEl("ir-search").addEventListener("input", renderIrList);
  getEl("ir-filter-outcome").addEventListener("change", renderIrList);
  getEl("ir-filter-type").addEventListener("change", renderIrList);

  getEl("ir-date-reporting").addEventListener("change", () => {
    setVal("ir-date-reported", gv("ir-date-reporting"));
    buildRefNo();
  });
  getEl("ir-state").addEventListener("change", () => filterIrFacilities());
  getEl("ir-facility").addEventListener("change", () => {
    const facObj = (ctx.facilities || []).find((f) => f.id === gv("ir-facility"));
    if (facObj && !activeRecord) {
      setVal("ir-ref-acronym", facObj.code || "");
      buildRefNo();
    }
  });
  getEl("ir-ref-acronym").addEventListener("input", buildRefNo);
  getEl("ir-ref-seq").addEventListener("input", buildRefNo);
  getEl("ir-description").addEventListener("input", updateWordCount);

  getEl("ir-dept-others").addEventListener("change", (e) => {
    getEl("ir-dept-others-wrap").classList.toggle("hidden", !e.target.checked);
  });
  getEl("ir-cat-xiv").addEventListener("change", (e) => {
    getEl("ir-cat-xiv-text").classList.toggle("hidden", !e.target.checked);
  });
  getEl("ir-ia-other").addEventListener("change", (e) => {
    getEl("ir-ia-other-text").classList.toggle("hidden", !e.target.checked);
  });
  getEl("ir-rep-desig").addEventListener("change", (e) => {
    getEl("ir-rep-other-wrap").classList.toggle("hidden", e.target.value !== "Others");
  });

  ctx.container.querySelectorAll('input[name="ir-itype"]').forEach((r) => {
    r.addEventListener("change", handleIncidentTypeChange);
  });
  ctx.container.querySelectorAll('input[name="ir-outcome"]').forEach((r) => {
    r.addEventListener("change", () => handleOutcomeChange(true));
  });

  getEl("ir-btn-reset").addEventListener("click", () => {
    resetIrForm();
    showToast("IR 3.0 form reset for new entry.", "info");
  });

  getEl("ir-btn-reveal-pii").addEventListener("click", revealActivePii);
  getEl("ir-btn-launch-rca").addEventListener("click", () => {
    if (activeRecord) ctx.onOpenRcaForIr?.(activeRecord);
  });
  getEl("ir-btn-export-file").addEventListener("click", async () => {
    if (!activeRecord) return;
    await exportRecordAsLegacyFile(activeRecord, activePiiRevealed);
    showToast("Encrypted .ir file downloaded.", "ok");
  });
  getEl("ir-btn-print").addEventListener("click", () => {
    if (activeRecord) {
      printIrRecord(activeRecord, activePiiRevealed ? revealedPiiValues : null);
    } else {
      const draft = {
        ref: currentFormState.refNo || "DRAFT",
        date: gv("ir-date-incident"),
        state: gv("ir-state"),
        facilityName: getEl("ir-facility")?.selectedOptions[0]?.textContent || "",
        status: "DRAFT",
        stages: [],
        data: collectIrFormData(),
        signatures: currentFormState.signatures,
        audit: []
      };
      printIrRecord(draft, { patientName: gv("ir-patient-name"), patientRN: gv("ir-patient-rn") });
    }
  });

  getEl("ir-btn-open-rep-sign").addEventListener("click", () => {
    const err = validateSectionA();
    if (err) {
      showToast(err, "warn");
      return;
    }
    openModal("modal-ir-rep-sign");
    setTimeout(() => reporterSigPad?.resize(), 50);
  });
  getEl("ir-rep-clear-sig").addEventListener("click", () => reporterSigPad?.clear());
  getEl("ir-rep-confirm-sign").addEventListener("click", submitReporterSignature);

  getEl("ir-btn-open-qm-sign").addEventListener("click", () => {
    openModal("modal-ir-qm-sign");
    setTimeout(() => qmSigPad?.resize(), 50);
  });
  getEl("ir-qm-clear-sig").addEventListener("click", () => qmSigPad?.clear());
  getEl("ir-qm-confirm-sign").addEventListener("click", submitQmSignature);

  resetIrForm();
  renderIrList();
}
