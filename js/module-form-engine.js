import {
  listFormDefinitions,
  saveFormDefinition,
  cloneFormDefinition,
  deleteFormDefinition,
  listSurveillanceCatalog,
  saveCatalogModule,
  getTaxonomy,
  saveTaxonomy,
  listFlagRules,
  saveFlagRule,
  deleteFlagRule,
  reevaluateAllRecordFlags,
  listRecords,
  listFacilities
} from "../api/db.js";
import {
  esc,
  sanitizeText,
  slugify,
  evaluateFormula,
  evaluateFlagRule,
  isSuperAdmin,
  inProgramScope,
  TIER_LABEL
} from "../api/security.js";
import { downloadCustomFormTemplate } from "../api/integrations.js";
import {
  PROGRAMS,
  IR_DATA,
  MDRO_DATA,
  WOUNDCARE_DATA,
  getDefaultTaxonomy
} from "./master-data.js";
import {
  showToast,
  showConfirm,
  openModal,
  closeModal,
  renderUnifiedSidebarCatalog,
  createSignaturePad,
  formatDateTime
} from "./auth-guard.js";

const PALETTE_ITEMS = [
  { type: "section", icon: "H", label: "Section Header", group: "Layout" },
  { type: "text", icon: "Aa", label: "Short Text", group: "Basic" },
  { type: "textarea", icon: "¶", label: "Paragraph / Narrative", group: "Basic" },
  { type: "number", icon: "#", label: "Number / Metric", group: "Basic" },
  { type: "date", icon: "📅", label: "Date Picker", group: "Basic" },
  { type: "time", icon: "⏱", label: "Time Picker", group: "Basic" },
  { type: "select", icon: "▾", label: "Dropdown Select", group: "Choices" },
  { type: "radio", icon: "◉", label: "Single Choice (Radio)", group: "Choices" },
  { type: "checkbox", icon: "☑", label: "Multi-Select Checkbox", group: "Choices" },
  { type: "matrix", icon: "⊞", label: "Matrix / Likert Grid", group: "Advanced" },
  { type: "table", icon: "▤", label: "Dynamic Repeating Table", group: "Advanced" },
  { type: "pii", icon: "🔒", label: "Protected PII Field", group: "Governance" },
  { type: "signature", icon: "✍", label: "Digital Signature Pad", group: "Governance" }
];

const WORKFLOW_NODES = [
  { code: "FACILITY_APPROVER", label: "Facility Approver", locked: false },
  { code: "PKD", label: "PKD / District", locked: false },
  { code: "JKN", label: "JKN / State", locked: false },
  { code: "HQ", label: "MoH HQ", locked: true },
  { code: "COMMITTEE", label: "National Committee", locked: false }
];

const TAXONOMY_LIST_LABELS = {
  IR: {
    departments: "Departments / Clinical Units",
    categories: "Incident Categories (i–xiv+)",
    designations: "Reporter Designations",
    patientTypes: "Patient Types",
    immediateActions: "Immediate Actions",
    ethnicities: "Patient Ethnicities"
  },
  MDRO: {
    organisms: "Organisms Isolated",
    departments: "Origin Departments",
    specimens: "Specimen Types",
    infectionTypes: "Types of Infection",
    hcaiStatuses: "HCAI Classifications",
    antibioticGroups: "Antibiotic Groups"
  },
  WOUNDCARE: {
    disciplines: "Clinical Disciplines",
    woundTypes: "Wound Types / Diagnoses",
    generalSites: "Anatomical General Sites",
    durations: "Duration Before Referral",
    solutionsModern: "Modern Cleansing Solutions",
    solutionsConventional: "Conventional Solutions",
    dressingsModern: "Modern Dressings",
    dressingsConventional: "Conventional Dressings"
  },
  KPI: {
    disciplines: "KPI Disciplines / Services",
    programTypes: "KPI Program Types"
  }
};

const RULE_FIELDS_BY_MODULE = {
  IR: {
    outcome: { label: "Patient Outcome", options: IR_DATA.OUTCOMES.map((o) => o.value) },
    incidentType: { label: "Incident Type", options: ["Actual", "Near Miss"] },
    patientType: { label: "Patient Type", options: IR_DATA.PATIENT_TYPES },
    patientStatus: { label: "Patient Status", options: ["Alive", "Deceased"] },
    locationWard: { label: "Ward / Location", options: [] },
    reporterDesignation: { label: "Reporter Designation", options: IR_DATA.REPORTER_DESIGNATIONS }
  },
  RCA: {
    incidentType: { label: "Incident Type", options: [] },
    irRefNo: { label: "Linked IR Ref", options: [] }
  },
  MDRO: {
    organism: { label: "Organism Isolated", options: MDRO_DATA.ORGANISMS },
    specimen: { label: "Specimen Type", options: MDRO_DATA.SPECIMENS },
    isolateStatus: { label: "Isolate Status", options: MDRO_DATA.ISOLATE_STATUSES },
    infectionType: { label: "Type of Infection", options: MDRO_DATA.INFECTION_TYPES },
    hcai: { label: "HCAI Classification", options: MDRO_DATA.HCAI_STATUSES },
    department: { label: "Department", options: MDRO_DATA.DEPARTMENTS },
    outcome: { label: "1-Month Outcome", options: MDRO_DATA.OUTCOMES },
    age: { label: "Patient Age (Numeric)", options: [] }
  },
  WOUNDCARE: {
    outcome: { label: "Clinical Outcome", options: WOUNDCARE_DATA.OUTCOMES },
    woundType: { label: "Wound Type", options: WOUNDCARE_DATA.WOUND_TYPES },
    visitStatus: { label: "Visit Status", options: WOUNDCARE_DATA.VISIT_STATUSES },
    patientType: { label: "Patient Type", options: WOUNDCARE_DATA.PATIENT_TYPES },
    diabeticStatus: { label: "Diabetic Status", options: WOUNDCARE_DATA.DIABETIC_STATUSES },
    discipline: { label: "Discipline", options: WOUNDCARE_DATA.DISCIPLINES },
    areaCm2: { label: "Wound Area cm² (Numeric)", options: [] }
  },
  CUSTOM: {
    state: { label: "State", options: [] },
    facilityName: { label: "Facility Name", options: [] },
    program: { label: "Programme", options: PROGRAMS }
  },
  ALL: {
    module: { label: "Module Code", options: ["IR", "RCA", "MDRO", "WOUNDCARE", "CUSTOM"] },
    outcome: { label: "Outcome", options: ["Severe", "Death", "Dead", "Died", "Amputation"] },
    state: { label: "State", options: [] }
  }
};

const PRESETS = {
  ipc_audit: {
    name: "Ward IPC & Hand Hygiene Compliance Audit",
    description: "Structured monthly ward audit combining Likert readiness scoring, repeating observation log, and automated compliance rate KPI.",
    program: "Medical Programme",
    category: "Infection Control",
    version: "1.0",
    isPublic: false,
    stages: ["FACILITY_APPROVER", "JKN", "HQ"],
    fields: [
      { key: "audit_section", label: "1. Audit Metadata & Ward Readiness", type: "section", helpText: "Record ward unit and baseline IPC infrastructure status." },
      { key: "ward_unit", label: "Ward / Clinical Unit", type: "text", required: true, placeholder: "e.g. Medical Ward 6B / ICU 1" },
      { key: "audit_cycle", label: "Audit Period", type: "select", required: true, options: ["Q1 (Jan–Mar)", "Q2 (Apr–Jun)", "Q3 (Jul–Sep)", "Q4 (Oct–Dec)"] },
      {
        key: "ipc_readiness_matrix",
        label: "2. Ward IPC Readiness Matrix (1 = Poor to 5 = Excellent)",
        type: "matrix",
        required: true,
        multiSelect: false,
        rows: [
          "Alcohol-based hand rub availability at point of care",
          "PPE stock adequacy and proper donning/doffing signage",
          "Isolation room negative-pressure / barrier compliance",
          "Clinical waste segregation and sharps disposal safety"
        ],
        columns: ["1 - Critical Gap", "2 - Suboptimal", "3 - Adequate", "4 - Good", "5 - Exemplary"],
        scores: [1, 2, 3, 4, 5]
      },
      { key: "obs_section", label: "3. Direct Observation Log (WHO 5 Moments)", type: "section", helpText: "Add one row per staff category observed during the audit session." },
      {
        key: "hand_hygiene_log",
        label: "Staff Group Observation Table",
        type: "table",
        required: true,
        columns: [
          { key: "category", label: "Staff Group", type: "select", options: ["Medical Officer", "Specialist", "Nurse", "Allied Health", "Housekeeping"] },
          { key: "opportunities", label: "Opportunities", type: "number", sum: true },
          { key: "compliant", label: "Compliant Actions", type: "number", sum: true },
          { key: "notes", label: "Observed Barriers", type: "text" }
        ]
      },
      { key: "corrective_needed", label: "Immediate Corrective Action Required?", type: "radio", required: true, options: ["No", "Yes"] },
      {
        key: "corrective_plan",
        label: "Immediate Corrective Action Plan",
        type: "textarea",
        required: true,
        placeholder: "Detail corrective measures and responsible ward supervisor...",
        condition: { fieldKey: "corrective_needed", operator: "equals", value: "Yes" }
      },
      { key: "auditor_sig", label: "Lead Auditor Digital Signature", type: "signature", required: true }
    ],
    formulas: [
      { label: "Hand Hygiene Compliance (%)", expr: "([hand_hygiene_log_compliant_sum]/[hand_hygiene_log_opportunities_sum])*100", benchmark: "≥ 85%" },
      { label: "Mean Ward Readiness Score (/5)", expr: "[ipc_readiness_matrix_avg]", benchmark: "≥ 4.00" }
    ]
  },
  dental_audit: {
    name: "Dental Clinic Sterilization & Safety Audit",
    description: "Primary care oral health surveillance routed through PKD/PKPD and JKN verification.",
    program: "Oral Health Programme",
    category: "Oral Health",
    version: "1.0",
    isPublic: false,
    stages: ["FACILITY_APPROVER", "PKD", "JKN", "HQ"],
    fields: [
      { key: "clinic_code", label: "Dental Chair / Unit Code", type: "text", required: true, placeholder: "e.g. KP-PJ-Chair02" },
      { key: "audit_date", label: "Inspection Date", type: "date", required: true },
      {
        key: "sterilization_matrix",
        label: "Sterilization & Instrument Safety Checklist",
        type: "matrix",
        required: true,
        multiSelect: false,
        rows: [
          "Autoclave biological spore indicator log verified",
          "Chemical indicator strips verified per cycle",
          "Pouches sealed, dated, and intact in dry storage",
          "Dental unit waterline flushing recorded daily"
        ],
        columns: ["Non-Compliant", "Partially Compliant", "Fully Compliant"],
        scores: [0, 1, 2]
      },
      { key: "items_passed", label: "Audit Criteria Passed", type: "number", required: true },
      { key: "items_total", label: "Total Criteria Assessed", type: "number", required: true },
      { key: "major_findings", label: "Key Audit Findings", type: "checkbox", options: ["Autoclave Log Gap", "PPE Issue", "Sharps Container Overfill", "Waterline Protocol", "No Non-Conformity"] }
    ],
    formulas: [
      { label: "Overall Compliance Rate (%)", expr: "([items_passed]/[items_total])*100", benchmark: "≥ 90%" }
    ]
  },
  public_health_audit: {
    name: "Primary Care Cold-Chain & Immunization Audit",
    description: "Klinik Kesihatan vaccine refrigerator monitoring and immunization safety surveillance.",
    program: "Public Health Programme",
    category: "Public Health",
    version: "1.0",
    isPublic: false,
    stages: ["FACILITY_APPROVER", "PKD", "JKN", "HQ"],
    fields: [
      { key: "unit_name", label: "MCH / Immunization Room", type: "text", required: true, placeholder: "e.g. Bilik Vaksin KK Shah Alam" },
      { key: "temp_ok", label: "Twice-Daily Temperature Within 2°C – 8°C?", type: "radio", required: true, options: ["Yes", "No"] },
      {
        key: "excursion_action",
        label: "Cold-Chain Excursion Action Taken",
        type: "textarea",
        required: true,
        condition: { fieldKey: "temp_ok", operator: "equals", value: "No" }
      },
      { key: "batches_checked", label: "Vaccine Batches Checked", type: "number", required: true },
      { key: "batches_compliant", label: "Batches Fully Compliant", type: "number", required: true }
    ],
    formulas: [
      { label: "Cold-Chain Compliance (%)", expr: "([batches_compliant]/[batches_checked])*100", benchmark: "100%" }
    ]
  }
};

let user = null;
let allFacilities = [];
let publishedForms = [];
let catalogItems = [];
let flagRules = [];
let draft = null;
let selectedIndex = -1;
let editingCatalogMod = null;
let previewSigPads = {};

let taxState = {
  moduleKey: "IR",
  program: "Medical Programme",
  data: null,
  activeListKey: "departments",
  activeRcaCatId: 1
};

let ruleEditorState = {
  id: ""
};

function getEl(id) {
  return document.getElementById(id);
}

function gv(id) {
  return getEl(id)?.value || "";
}

function setVal(id, v) {
  const el = getEl(id);
  if (el && v !== undefined && v !== null) el.value = v;
}

function createEmptyDraft() {
  return {
    id: "",
    name: "",
    description: "",
    program: isSuperAdmin(user) ? PROGRAMS[0] : (user?.program || PROGRAMS[0]),
    category: "Published Surveillances",
    version: "1.0",
    isPublic: false,
    active: true,
    stages: ["FACILITY_APPROVER", "JKN", "HQ"],
    fields: [],
    formulas: []
  };
}

function uniqueFieldKey(baseLabel, skipIdx = -1) {
  const base = slugify(baseLabel || "field").replace(/-/g, "_");
  const existing = new Set(draft.fields.filter((_, idx) => idx !== skipIdx).map((f) => f.key));
  if (!existing.has(base)) return base;
  let n = 2;
  while (existing.has(`${base}_${n}`)) n++;
  return `${base}_${n}`;
}

function createFieldTemplate(type) {
  const count = draft.fields.length + 1;
  const base = {
    key: uniqueFieldKey(`${type}_${count}`),
    label: "",
    type,
    required: type !== "section",
    placeholder: "",
    helpText: "",
    condition: null
  };
  if (type === "section") return { ...base, label: `Section ${count}`, required: false, helpText: "Group related questions under this section." };
  if (type === "text") return { ...base, label: `Text Question ${count}`, placeholder: "Enter response..." };
  if (type === "textarea") return { ...base, label: `Narrative Response ${count}`, placeholder: "Provide detailed explanation..." };
  if (type === "number") return { ...base, label: `Numeric Metric ${count}`, placeholder: "0" };
  if (type === "date") return { ...base, label: `Date Field ${count}` };
  if (type === "time") return { ...base, label: `Time Field ${count}` };
  if (type === "pii") return { ...base, label: `Patient Identifier ${count}`, placeholder: "Encrypted automatically (AES-GCM)" };
  if (type === "signature") return { ...base, label: `Authorized Signature ${count}` };
  if (type === "select") return { ...base, label: `Dropdown Selection ${count}`, options: ["Option 1", "Option 2", "Option 3"] };
  if (type === "radio") return { ...base, label: `Single Choice ${count}`, options: ["Yes", "No", "Not Applicable"] };
  if (type === "checkbox") return { ...base, label: `Multiple Selection ${count}`, options: ["Criteria A", "Criteria B", "Criteria C"] };
  if (type === "matrix") {
    return {
      ...base,
      label: `Likert / Matrix Assessment ${count}`,
      multiSelect: false,
      rows: ["Item Statement 1", "Item Statement 2", "Item Statement 3"],
      columns: ["Strongly Disagree", "Disagree", "Neutral", "Agree", "Strongly Agree"],
      scores: [1, 2, 3, 4, 5]
    };
  }
  if (type === "table") {
    return {
      ...base,
      label: `Repeating Data Table ${count}`,
      columns: [
        { key: "item", label: "Item / Category", type: "text" },
        { key: "count", label: "Count", type: "number", sum: true },
        { key: "status", label: "Status", type: "select", options: ["Compliant", "Non-Compliant", "Pending"] }
      ]
    };
  }
  return base;
}

function getFormulaVariableTokens() {
  const tokens = [];
  (draft.fields || []).forEach((f) => {
    if (f.type === "number") {
      tokens.push({ token: `[${f.key}]`, label: f.label });
    } else if (f.type === "matrix" && !f.multiSelect) {
      tokens.push({ token: `[${f.key}]`, label: `${f.label} (Sum)` });
      tokens.push({ token: `[${f.key}_avg]`, label: `${f.label} (Avg)` });
    } else if (f.type === "table") {
      tokens.push({ token: `[${f.key}_rows]`, label: `${f.label} (Row Count)` });
      (f.columns || []).forEach((col, cIdx) => {
        if (col.type === "number") {
          const ck = col.key || `c${cIdx}`;
          tokens.push({ token: `[${f.key}_${ck}_sum]`, label: `${f.label} · ${col.label} (Sum)` });
        }
      });
    }
  });
  return tokens;
}

function syncMetaInputsFromDraft() {
  setVal("fe-name", draft.name || "");
  setVal("fe-desc", draft.description || "");
  setVal("fe-program", draft.program || PROGRAMS[0]);
  setVal("fe-category", draft.category || "Published Surveillances");
  setVal("fe-version", draft.version || "1.0");
  getEl("fe-public").checked = !!draft.isPublic;
  getEl("fe-active").checked = draft.active !== false;
  getEl("fe-editing-tag").textContent = draft.id ? `Editing: ${draft.id} (v${draft.version || "1.0"})` : "New Unsaved Draft";
  renderWorkflowTrack();
  renderFormulasEditor();
}

function renderPalette() {
  const root = getEl("fe-palette-list");
  if (!root) return;
  const groups = ["Layout", "Basic", "Choices", "Advanced", "Governance"];
  root.innerHTML = groups.map((grp) => {
    const items = PALETTE_ITEMS.filter((p) => p.group === grp);
    return `
      <div style="margin-bottom:0.55rem;">
        <div class="lbl" style="font-size:0.62rem;margin-bottom:0.25rem;color:var(--dim);">${grp}</div>
        <div class="fe-palette-list">
          ${items.map((p) => `
            <button type="button" class="fe-palette-btn" data-add-type="${p.type}">
              <span class="fe-palette-icon">${p.icon}</span>
              <span>${esc(p.label)}</span>
            </button>`).join("")}
        </div>
      </div>`;
  }).join("");

  root.querySelectorAll("[data-add-type]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const f = createFieldTemplate(btn.dataset.addType);
      draft.fields.push(f);
      selectedIndex = draft.fields.length - 1;
      renderCanvas();
      renderInspector();
      renderFormulasEditor();
    });
  });
}

function renderWorkflowTrack() {
  const root = getEl("fe-wf-track");
  if (!root) return;
  const activeStages = new Set(draft.stages || ["FACILITY_APPROVER", "JKN", "HQ"]);
  activeStages.add("HQ");

  root.innerHTML = WORKFLOW_NODES.map((node, idx) => {
    const on = activeStages.has(node.code);
    const cls = node.locked ? "wf-node locked" : on ? "wf-node enabled" : "wf-node";
    return `
      <button type="button" class="${cls}" data-wf-node="${node.code}" ${node.locked ? "disabled" : ""}>
        <span>${on ? "✓" : "+"}</span><span>${esc(node.label)}</span>
      </button>
      ${idx < WORKFLOW_NODES.length - 1 ? `<span class="wf-arrow">→</span>` : ""}`;
  }).join("");

  root.querySelectorAll("[data-wf-node]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const code = btn.dataset.wfNode;
      if (code === "HQ") return;
      const set = new Set(draft.stages || []);
      if (set.has(code)) set.delete(code);
      else set.add(code);
      set.add("HQ");
      draft.stages = WORKFLOW_NODES.map((n) => n.code).filter((c) => set.has(c));
      renderWorkflowTrack();
    });
  });
}

function renderFieldPreviewSnippet(f) {
  if (f.type === "section") return `<div class="hint" style="margin:0;">${esc(f.helpText || "Section divider")}</div>`;
  if (f.type === "matrix") {
    const rows = (f.rows || []).slice(0, 3);
    const cols = f.columns || [];
    return `
      <div class="matrix-wrap" style="margin-top:0.35rem;pointer-events:none;opacity:0.9;">
        <table class="matrix-tbl" style="font-size:0.7rem;">
          <thead><tr><th>Statement</th>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
          <tbody>
            ${rows.map((r) => `<tr><td>${esc(r)}</td>${cols.map(() => `<td><input type="${f.multiSelect ? "checkbox" : "radio"}" disabled></td>`).join("")}</tr>`).join("")}
            ${(f.rows || []).length > 3 ? `<tr><td colspan="${cols.length + 1}" style="text-align:center;color:var(--dim);">+${f.rows.length - 3} more row(s)</td></tr>` : ""}
          </tbody>
        </table>
      </div>`;
  }
  if (f.type === "table") {
    const cols = f.columns || [];
    return `
      <div class="dyn-table-wrap" style="margin-top:0.35rem;pointer-events:none;opacity:0.9;">
        <table class="edit-tbl" style="font-size:0.7rem;">
          <thead><tr>${cols.map((c) => `<th>${esc(c.label || c.key)}${c.sum ? " (Σ)" : ""}</th>`).join("")}</tr></thead>
          <tbody><tr>${cols.map((c) => `<td style="color:var(--dim);">${esc(c.type || "text")}</td>`).join("")}</tr></tbody>
        </table>
      </div>`;
  }
  if (f.type === "select" || f.type === "radio" || f.type === "checkbox") {
    const opts = f.options || [];
    return `<div style="display:flex;flex-wrap:wrap;gap:0.3rem;margin-top:0.3rem;">${opts.slice(0, 6).map((o) => `<span class="tag tag-neutral">${esc(o)}</span>`).join("")}${opts.length > 6 ? `<span class="tag tag-neutral">+${opts.length - 6}</span>` : ""}</div>`;
  }
  if (f.type === "signature") return `<div class="card-sub" style="padding:0.5rem;margin-top:0.3rem;font-size:0.72rem;color:var(--dim);text-align:center;border-style:dashed;">Digital Signature Canvas</div>`;
  return `<div class="hint" style="margin-top:0.2rem;">${esc(f.placeholder || f.helpText || `Input (${f.type})`)}</div>`;
}

function renderCanvas() {
  const root = getEl("fe-canvas");
  if (!root) return;
  getEl("fe-field-count").textContent = `${draft.fields.length} Element${draft.fields.length !== 1 ? "s" : ""}`;

  if (!draft.fields.length) {
    root.innerHTML = `<div class="empty-state card-sub" style="border-style:dashed;padding:3rem 1.5rem;">Form Canvas is empty. Click any element on the left palette or load a clinical template above.</div>`;
    return;
  }

  root.innerHTML = draft.fields.map((f, idx) => {
    const isSel = idx === selectedIndex;
    const condBadge = f.condition?.fieldKey
      ? `<span class="tag tag-violet">If [${esc(f.condition.fieldKey)}] ${esc(f.condition.operator)} "${esc(f.condition.value)}"</span>`
      : "";
    const typeTag = f.type === "pii" ? "tag-crimson" : f.type === "matrix" || f.type === "table" ? "tag-brass" : "tag-accent";

    return `
      <div class="fe-field-card ${isSel ? "selected" : ""} ${f.type === "section" ? "is-section" : ""}" data-select-idx="${idx}">
        <div class="fe-field-head">
          <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;min-width:0;">
            <span class="font-mono" style="font-size:0.68rem;color:var(--dim);">#${idx + 1}</span>
            <span class="tag ${typeTag}">${esc(f.type.toUpperCase())}</span>
            <span style="font-weight:800;font-size:0.86rem;">${esc(f.label)}${f.required ? ' <span style="color:var(--crimson);">*</span>' : ""}</span>
            <span class="font-mono" style="font-size:0.68rem;color:var(--dim);">[${esc(f.key)}]</span>
            ${condBadge}
          </div>
          <div class="fe-field-tools">
            <button type="button" class="btn btn-xs btn-ghost" data-move-up="${idx}" ${idx === 0 ? "disabled" : ""}>↑</button>
            <button type="button" class="btn btn-xs btn-ghost" data-move-down="${idx}" ${idx === draft.fields.length - 1 ? "disabled" : ""}>↓</button>
            <button type="button" class="btn btn-xs btn-ghost" data-dup-idx="${idx}">⧉</button>
            <button type="button" class="btn btn-xs btn-ghost" data-del-idx="${idx}" style="color:var(--crimson);">✕</button>
          </div>
        </div>
        ${renderFieldPreviewSnippet(f)}
      </div>`;
  }).join("");

  root.querySelectorAll("[data-select-idx]").forEach((card) => {
    card.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      selectedIndex = Number(card.dataset.selectIdx);
      renderCanvas();
      renderInspector();
    });
  });
  root.querySelectorAll("[data-move-up]").forEach((b) => {
    b.addEventListener("click", () => {
      const i = Number(b.dataset.moveUp);
      if (i <= 0) return;
      [draft.fields[i - 1], draft.fields[i]] = [draft.fields[i], draft.fields[i - 1]];
      selectedIndex = i - 1;
      renderCanvas();
      renderInspector();
    });
  });
  root.querySelectorAll("[data-move-down]").forEach((b) => {
    b.addEventListener("click", () => {
      const i = Number(b.dataset.moveDown);
      if (i >= draft.fields.length - 1) return;
      [draft.fields[i + 1], draft.fields[i]] = [draft.fields[i], draft.fields[i + 1]];
      selectedIndex = i + 1;
      renderCanvas();
      renderInspector();
    });
  });
  root.querySelectorAll("[data-dup-idx]").forEach((b) => {
    b.addEventListener("click", () => {
      const i = Number(b.dataset.dupIdx);
      const clone = JSON.parse(JSON.stringify(draft.fields[i]));
      clone.label = `${clone.label} (Copy)`;
      clone.key = uniqueFieldKey(clone.key);
      draft.fields.splice(i + 1, 0, clone);
      selectedIndex = i + 1;
      renderCanvas();
      renderInspector();
      renderFormulasEditor();
    });
  });
  root.querySelectorAll("[data-del-idx]").forEach((b) => {
    b.addEventListener("click", () => {
      const i = Number(b.dataset.delIdx);
      draft.fields.splice(i, 1);
      if (selectedIndex >= draft.fields.length) selectedIndex = draft.fields.length - 1;
      renderCanvas();
      renderInspector();
      renderFormulasEditor();
    });
  });
}

function renderInspector() {
  const root = getEl("fe-inspector");
  if (!root) return;
  const f = draft.fields[selectedIndex];
  if (!f) {
    root.innerHTML = `<div class="empty-state" style="padding:2rem 0.75rem;">Select any element on the canvas to configure its properties, choices, Matrix rows, Repeating Table columns, or conditional logic.</div>`;
    return;
  }

  const otherFields = draft.fields.filter((x, idx) => idx !== selectedIndex && !["section", "signature", "table", "matrix"].includes(x.type));
  let specificHtml = "";

  if (["select", "radio", "checkbox"].includes(f.type)) {
    specificHtml = `<div><label class="lbl" for="ins-options">Choice Options (One per line)</label><textarea id="ins-options" class="inp" rows="4">${esc((f.options || []).join("\n"))}</textarea></div>`;
  } else if (f.type === "matrix") {
    specificHtml = `
      <div class="card-sub" style="padding:0.7rem;display:flex;flex-direction:column;gap:0.65rem;">
        <div class="lbl" style="margin:0;color:var(--brass);">Matrix / Likert Configuration</div>
        <div><label class="lbl" for="ins-m-rows">Row Statements (One per line)</label><textarea id="ins-m-rows" class="inp" rows="4">${esc((f.rows || []).join("\n"))}</textarea></div>
        <div><label class="lbl" for="ins-m-cols">Column Labels (One per line)</label><textarea id="ins-m-cols" class="inp" rows="4">${esc((f.columns || []).join("\n"))}</textarea></div>
        <div><label class="lbl" for="ins-m-scores">Numeric Column Scores (Comma-separated)</label><input type="text" id="ins-m-scores" class="inp font-mono" value="${esc((f.scores || []).join(", "))}"></div>
        <label class="check-opt"><input type="checkbox" id="ins-m-multi" ${f.multiSelect ? "checked" : ""}><span>Allow multiple checkboxes per row</span></label>
      </div>`;
  } else if (f.type === "table") {
    const cols = f.columns || [];
    specificHtml = `
      <div class="card-sub" style="padding:0.7rem;display:flex;flex-direction:column;gap:0.6rem;">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span class="lbl" style="margin:0;color:var(--brass);">Repeating Table Columns</span>
          <button type="button" id="ins-t-add-col" class="btn btn-xs">+ Column</button>
        </div>
        <div id="ins-t-cols" style="display:flex;flex-direction:column;gap:0.5rem;">
          ${cols.map((col, cIdx) => `
            <div class="card" style="padding:0.55rem;display:flex;flex-direction:column;gap:0.4rem;" data-tcol-idx="${cIdx}">
              <div style="display:flex;gap:0.35rem;align-items:center;">
                <input type="text" class="inp ins-tc-label" value="${esc(col.label || "")}" placeholder="Column label" style="padding:0.3rem 0.45rem;font-size:0.76rem;">
                <button type="button" class="btn btn-xs btn-ghost ins-tc-del" style="color:var(--crimson);">✕</button>
              </div>
              <div class="form-grid cols-2" style="gap:0.35rem;">
                <input type="text" class="inp font-mono ins-tc-key" value="${esc(col.key || `col_${cIdx + 1}`)}" style="padding:0.28rem 0.45rem;font-size:0.72rem;">
                <select class="inp ins-tc-type" style="padding:0.28rem 0.45rem;font-size:0.74rem;">
                  <option value="text" ${col.type === "text" ? "selected" : ""}>Text</option>
                  <option value="number" ${col.type === "number" ? "selected" : ""}>Number</option>
                  <option value="date" ${col.type === "date" ? "selected" : ""}>Date</option>
                  <option value="select" ${col.type === "select" ? "selected" : ""}>Dropdown</option>
                </select>
              </div>
              ${col.type === "select" ? `<input type="text" class="inp ins-tc-opts" value="${esc(Array.isArray(col.options) ? col.options.join(", ") : col.options || "")}" placeholder="Comma-separated options" style="padding:0.28rem 0.45rem;font-size:0.72rem;">` : ""}
              ${col.type === "number" ? `<label class="check-opt" style="font-size:0.72rem;"><input type="checkbox" class="ins-tc-sum" ${col.sum ? "checked" : ""}><span>Auto-Sum Column (Σ)</span></label>` : ""}
            </div>`).join("")}
        </div>
      </div>`;
  } else if (f.type !== "section" && f.type !== "signature") {
    specificHtml = `<div><label class="lbl" for="ins-placeholder">Placeholder Text</label><input type="text" id="ins-placeholder" class="inp" value="${esc(f.placeholder || "")}"></div>`;
  }

  root.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:0.75rem;">
      <div style="display:flex;align-items:center;justify-content:space-between;">
        <span class="tag tag-accent">${esc(f.type.toUpperCase())}</span>
        <span class="font-mono" style="font-size:0.7rem;color:var(--dim);">Element #${selectedIndex + 1}</span>
      </div>
      <div><label class="lbl req" for="ins-label">Question / Element Label</label><input type="text" id="ins-label" class="inp" value="${esc(f.label)}"></div>
      <div><label class="lbl req" for="ins-key">Variable Key</label><input type="text" id="ins-key" class="inp font-mono" value="${esc(f.key)}"></div>
      <div><label class="lbl" for="ins-help">Helper Instructions</label><input type="text" id="ins-help" class="inp" value="${esc(f.helpText || "")}"></div>
      ${f.type !== "section" ? `<label class="check-opt"><input type="checkbox" id="ins-req" ${f.required ? "checked" : ""}><span>Mandatory Field</span></label>` : ""}
      ${specificHtml}
      <div class="card-sub" style="padding:0.7rem;display:flex;flex-direction:column;gap:0.5rem;">
        <div class="lbl" style="margin:0;color:var(--violet);">Conditional Visibility Logic</div>
        <select id="ins-cond-key" class="inp" style="font-size:0.76rem;">
          <option value="">Always Visible</option>
          ${otherFields.map((of) => `<option value="${esc(of.key)}" ${f.condition?.fieldKey === of.key ? "selected" : ""}>Show when [${esc(of.key)}] (${esc(of.label.slice(0, 24))})</option>`).join("")}
        </select>
        <div id="ins-cond-details" class="form-grid cols-2 ${f.condition?.fieldKey ? "" : "hidden"}" style="gap:0.4rem;">
          <select id="ins-cond-op" class="inp" style="font-size:0.76rem;">
            <option value="equals" ${f.condition?.operator === "equals" ? "selected" : ""}>Equals</option>
            <option value="notEquals" ${f.condition?.operator === "notEquals" ? "selected" : ""}>Not Equals</option>
            <option value="contains" ${f.condition?.operator === "contains" ? "selected" : ""}>Contains</option>
            <option value="gt" ${f.condition?.operator === "gt" ? "selected" : ""}>Greater Than</option>
            <option value="lt" ${f.condition?.operator === "lt" ? "selected" : ""}>Less Than</option>
          </select>
          <input type="text" id="ins-cond-val" class="inp" value="${esc(f.condition?.value ?? "")}" placeholder="Target value" style="font-size:0.76rem;">
        </div>
      </div>
    </div>`;

  getEl("ins-label").addEventListener("input", (e) => { f.label = e.target.value; renderCanvas(); renderFormulasEditor(); });
  getEl("ins-key").addEventListener("change", (e) => { f.key = uniqueFieldKey(e.target.value || "field", selectedIndex); e.target.value = f.key; renderCanvas(); renderFormulasEditor(); });
  getEl("ins-help").addEventListener("input", (e) => { f.helpText = e.target.value; renderCanvas(); });
  getEl("ins-req")?.addEventListener("change", (e) => { f.required = e.target.checked; renderCanvas(); });
  getEl("ins-placeholder")?.addEventListener("input", (e) => { f.placeholder = e.target.value; renderCanvas(); });
  getEl("ins-options")?.addEventListener("input", (e) => { f.options = e.target.value.split("\n").map((s) => s.trim()).filter(Boolean); renderCanvas(); });
  getEl("ins-m-rows")?.addEventListener("input", (e) => { f.rows = e.target.value.split("\n").map((s) => s.trim()).filter(Boolean); renderCanvas(); });
  getEl("ins-m-cols")?.addEventListener("input", (e) => { f.columns = e.target.value.split("\n").map((s) => s.trim()).filter(Boolean); renderCanvas(); });
  getEl("ins-m-scores")?.addEventListener("input", (e) => { f.scores = e.target.value.split(",").map((s) => parseFloat(s.trim())).filter((n) => Number.isFinite(n)); });
  getEl("ins-m-multi")?.addEventListener("change", (e) => { f.multiSelect = e.target.checked; renderCanvas(); renderFormulasEditor(); });

  getEl("ins-t-add-col")?.addEventListener("click", () => {
    f.columns = f.columns || [];
    const n = f.columns.length + 1;
    f.columns.push({ key: `col_${n}`, label: `Column ${n}`, type: "text", sum: false, options: [] });
    renderCanvas();
    renderInspector();
    renderFormulasEditor();
  });

  root.querySelectorAll("[data-tcol-idx]").forEach((card) => {
    const cIdx = Number(card.dataset.tcolIdx);
    const col = f.columns[cIdx];
    card.querySelector(".ins-tc-label")?.addEventListener("input", (e) => { col.label = e.target.value; renderCanvas(); renderFormulasEditor(); });
    card.querySelector(".ins-tc-key")?.addEventListener("change", (e) => { col.key = slugify(e.target.value || `col_${cIdx + 1}`).replace(/-/g, "_"); e.target.value = col.key; renderCanvas(); renderFormulasEditor(); });
    card.querySelector(".ins-tc-type")?.addEventListener("change", (e) => {
      col.type = e.target.value;
      if (col.type === "select" && (!col.options || !col.options.length)) col.options = ["Option A", "Option B"];
      if (col.type === "number" && col.sum === undefined) col.sum = true;
      renderCanvas();
      renderInspector();
      renderFormulasEditor();
    });
    card.querySelector(".ins-tc-opts")?.addEventListener("input", (e) => { col.options = e.target.value.split(",").map((s) => s.trim()).filter(Boolean); });
    card.querySelector(".ins-tc-sum")?.addEventListener("change", (e) => { col.sum = e.target.checked; renderCanvas(); renderFormulasEditor(); });
    card.querySelector(".ins-tc-del")?.addEventListener("click", () => { f.columns.splice(cIdx, 1); renderCanvas(); renderInspector(); renderFormulasEditor(); });
  });

  const syncCond = () => {
    const ck = gv("ins-cond-key");
    getEl("ins-cond-details").classList.toggle("hidden", !ck);
    f.condition = ck ? { fieldKey: ck, operator: gv("ins-cond-op") || "equals", value: gv("ins-cond-val") || "" } : null;
    renderCanvas();
  };
  getEl("ins-cond-key").addEventListener("change", syncCond);
  getEl("ins-cond-op").addEventListener("change", syncCond);
  getEl("ins-cond-val").addEventListener("input", syncCond);
}

function renderFormulasEditor() {
  const root = getEl("fe-formulas-list");
  const chipsRoot = getEl("fe-formula-tokens");
  if (!root || !chipsRoot) return;
  const tokens = getFormulaVariableTokens();
  chipsRoot.innerHTML = tokens.length
    ? tokens.map((t) => `<button type="button" class="tag tag-accent font-mono" style="cursor:pointer;border:none;" data-insert-token="${esc(t.token)}" title="${esc(t.label)}">${esc(t.token)}</button>`).join("")
    : `<span class="hint">Add Number, Matrix, or Numeric Table columns to unlock formula variables.</span>`;

  chipsRoot.querySelectorAll("[data-insert-token]").forEach((chip) => {
    chip.addEventListener("click", () => {
      const inputs = root.querySelectorAll(".fe-fm-expr");
      const target = inputs[inputs.length - 1];
      if (!target) {
        draft.formulas.push({ label: "Computed KPI", expr: chip.dataset.insertToken, benchmark: "" });
        renderFormulasEditor();
        return;
      }
      target.value = (target.value || "") + chip.dataset.insertToken;
      target.dispatchEvent(new Event("input"));
      target.focus();
    });
  });

  if (!draft.formulas.length) {
    root.innerHTML = `<div class="hint">No KPI formulas configured yet. Click "+ Add KPI Formula" to compute rates or averages.</div>`;
    return;
  }

  root.innerHTML = draft.formulas.map((fm, idx) => `
    <div class="card-sub" style="padding:0.65rem;display:grid;grid-template-columns:1fr 1.4fr 0.7fr auto;gap:0.45rem;align-items:end;" data-fm-idx="${idx}">
      <div><label class="lbl">KPI Label</label><input type="text" class="inp fe-fm-lbl" value="${esc(fm.label || "")}"></div>
      <div><label class="lbl">Arithmetic Expression</label><input type="text" class="inp font-mono fe-fm-expr" value="${esc(fm.expr || "")}"></div>
      <div><label class="lbl">Benchmark</label><input type="text" class="inp fe-fm-std" value="${esc(fm.benchmark || "")}"></div>
      <button type="button" class="btn btn-danger btn-xs fe-fm-del" style="height:2.1rem;">✕</button>
    </div>`).join("");

  root.querySelectorAll("[data-fm-idx]").forEach((row) => {
    const idx = Number(row.dataset.fmIdx);
    row.querySelector(".fe-fm-lbl").addEventListener("input", (e) => { draft.formulas[idx].label = e.target.value; });
    row.querySelector(".fe-fm-expr").addEventListener("input", (e) => { draft.formulas[idx].expr = e.target.value; });
    row.querySelector(".fe-fm-std").addEventListener("input", (e) => { draft.formulas[idx].benchmark = e.target.value; });
    row.querySelector(".fe-fm-del").addEventListener("click", () => { draft.formulas.splice(idx, 1); renderFormulasEditor(); });
  });
}

function openLiveTestbed() {
  if (!draft.fields.length) return showToast("Add at least one element to test the form.", "warn");
  previewSigPads = {};
  getEl("fe-preview-title").textContent = `${draft.name || "Untitled Form"} (v${draft.version || "1.0"})`;
  const body = getEl("fe-preview-body");
  body.innerHTML = "";

  draft.fields.forEach((f, idx) => {
    const wrap = document.createElement("div");
    wrap.dataset.pvWrap = f.key;
    if (f.condition?.fieldKey) {
      wrap.dataset.condKey = f.condition.fieldKey;
      wrap.dataset.condOp = f.condition.operator || "equals";
      wrap.dataset.condVal = f.condition.value ?? "";
    }
    if (f.type === "section") {
      wrap.innerHTML = `<div class="section-band" style="margin:0.25rem 0;"><h3>${esc(f.label)}</h3></div>`;
      body.appendChild(wrap);
      return;
    }
    const req = f.required ? "req" : "";
    if (f.type === "matrix") {
      const inpType = f.multiSelect ? "checkbox" : "radio";
      wrap.innerHTML = `
        <label class="lbl ${req}">${esc(f.label)}</label>
        <div class="matrix-wrap"><table class="matrix-tbl">
          <thead><tr><th>Statement</th>${(f.columns || []).map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
          <tbody>${(f.rows || []).map((rLbl, rIdx) => `<tr><td>${esc(rLbl)}</td>${(f.columns || []).map((cLbl, cIdx) => `<td><input type="${inpType}" class="pv-m-inp" name="pvm_${esc(f.key)}_${rIdx}" data-score="${esc(f.scores?.[cIdx] ?? "")}" value="${esc(cLbl)}"></td>`).join("")}</tr>`).join("")}</tbody>
        </table></div>`;
      body.appendChild(wrap);
      return;
    }
    if (f.type === "table") {
      const cols = f.columns || [];
      wrap.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.35rem;">
          <label class="lbl ${req}" style="margin:0;">${esc(f.label)}</label>
          <button type="button" class="btn btn-xs pv-dt-add">+ Row</button>
        </div>
        <div class="dyn-table-wrap"><table class="edit-tbl">
          <thead><tr>${cols.map((c) => `<th>${esc(c.label || c.key)}</th>`).join("")}<th style="width:2rem;"></th></tr></thead>
          <tbody class="pv-dt-body" data-key="${esc(f.key)}"></tbody>
          <tfoot class="dyn-table-foot hidden"></tfoot>
        </table></div>`;
      const tb = wrap.querySelector(".pv-dt-body");
      const addRow = () => {
        const tr = document.createElement("tr");
        tr.innerHTML = cols.map((c, ci) => {
          const ck = c.key || `c${ci}`;
          if (c.type === "select") {
            const opts = Array.isArray(c.options) ? c.options : String(c.options || "").split(",").map((s) => s.trim()).filter(Boolean);
            return `<td><select class="pv-dt-cell" data-col="${esc(ck)}">${opts.map((o) => `<option>${esc(o)}</option>`).join("")}</select></td>`;
          }
          return `<td><input type="${c.type === "number" ? "number" : c.type === "date" ? "date" : "text"}" step="any" class="pv-dt-cell" data-col="${esc(ck)}"></td>`;
        }).join("") + `<td class="text-center"><button type="button" class="btn btn-xs btn-ghost pv-dt-del" style="color:var(--crimson);">✕</button></td>`;
        tr.querySelector(".pv-dt-del").addEventListener("click", () => { tr.remove(); evalPreview(); });
        tr.querySelectorAll(".pv-dt-cell").forEach((el) => el.addEventListener("input", evalPreview));
        tb.appendChild(tr);
        evalPreview();
      };
      wrap.querySelector(".pv-dt-add").addEventListener("click", addRow);
      addRow();
      body.appendChild(wrap);
      return;
    }
    if (f.type === "signature") {
      const cid = `pv-sig-${idx}`;
      wrap.innerHTML = `<label class="lbl ${req}">${esc(f.label)}</label><div class="sig-box"><div class="sig-canvas-wrap"><canvas id="${cid}" class="sig-canvas"></canvas></div></div>`;
      body.appendChild(wrap);
      previewSigPads[cid] = createSignaturePad(cid);
      return;
    }
    if (f.type === "textarea") wrap.innerHTML = `<label class="lbl ${req}">${esc(f.label)}</label><textarea class="inp pv-inp" data-key="${esc(f.key)}" rows="2"></textarea>`;
    else if (f.type === "select") wrap.innerHTML = `<label class="lbl ${req}">${esc(f.label)}</label><select class="inp pv-inp" data-key="${esc(f.key)}"><option value="">— Select —</option>${(f.options || []).map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}</select>`;
    else if (f.type === "radio") wrap.innerHTML = `<label class="lbl ${req}">${esc(f.label)}</label><div class="radio-inline">${(f.options || []).map((o) => `<label class="radio-opt"><input type="radio" class="pv-rad" name="pvr_${esc(f.key)}" value="${esc(o)}"> <span>${esc(o)}</span></label>`).join("")}</div>`;
    else if (f.type === "checkbox") wrap.innerHTML = `<label class="lbl ${req}">${esc(f.label)}</label><div class="check-grid">${(f.options || []).map((o) => `<label class="check-opt"><input type="checkbox" class="pv-chk" value="${esc(o)}"> <span>${esc(o)}</span></label>`).join("")}</div>`;
    else wrap.innerHTML = `<label class="lbl ${req}">${esc(f.label)}</label><input type="${["number", "date", "time"].includes(f.type) ? f.type : "text"}" step="any" class="inp pv-inp" data-key="${esc(f.key)}">`;
    body.appendChild(wrap);
  });

  body.querySelectorAll("input,select,textarea").forEach((el) => {
    el.addEventListener("input", evalPreview);
    el.addEventListener("change", evalPreview);
  });

  openModal("modal-fe-preview");
  setTimeout(() => {
    Object.values(previewSigPads).forEach((p) => p?.resize());
    evalPreview();
  }, 50);
}

function evalPreview() {
  const vals = {};
  const nums = {};
  const body = getEl("fe-preview-body");
  draft.fields.forEach((f) => {
    if (f.type === "section" || f.type === "signature") return;
    const wrap = body.querySelector(`[data-pv-wrap="${CSS.escape(f.key)}"]`);
    if (!wrap) return;
    if (f.type === "matrix") {
      let sum = 0, cnt = 0;
      wrap.querySelectorAll(".pv-m-inp:checked").forEach((c) => {
        const s = parseFloat(c.dataset.score);
        if (Number.isFinite(s)) { sum += s; cnt++; }
      });
      nums[f.key] = cnt ? sum : 0;
      nums[`${f.key}_avg`] = cnt ? sum / cnt : 0;
    } else if (f.type === "table") {
      const tb = wrap.querySelector(".pv-dt-body");
      const tf = wrap.querySelector("tfoot");
      const cols = f.columns || [];
      const sums = {};
      const rows = tb ? tb.querySelectorAll("tr") : [];
      rows.forEach((tr) => {
        tr.querySelectorAll(".pv-dt-cell").forEach((cell) => {
          const n = parseFloat(cell.value);
          if (Number.isFinite(n)) sums[cell.dataset.col] = (sums[cell.dataset.col] || 0) + n;
        });
      });
      nums[`${f.key}_rows`] = rows.length;
      Object.entries(sums).forEach(([ck, tot]) => { nums[`${f.key}_${ck}_sum`] = tot; });
      if (tf) {
        const hasSum = cols.some((c) => c.type === "number" && c.sum);
        tf.classList.toggle("hidden", !hasSum);
        if (hasSum) tf.innerHTML = `<tr>${cols.map((c, ci) => c.type === "number" && c.sum ? `<td class="font-mono" style="padding:0.4rem;">Σ ${(sums[c.key || `c${ci}`] || 0).toFixed(2).replace(/\.00$/, "")}</td>` : `<td style="padding:0.4rem;">${ci === 0 ? "TOTAL" : ""}</td>`).join("")}<td></td></tr>`;
      }
    } else if (f.type === "radio") {
      vals[f.key] = body.querySelector(`input[name="pvr_${CSS.escape(f.key)}"]:checked`)?.value || "";
    } else if (f.type === "checkbox") {
      vals[f.key] = Array.from(wrap.querySelectorAll(".pv-chk:checked")).map((c) => c.value).join(",");
    } else {
      const v = wrap.querySelector(".pv-inp")?.value || "";
      vals[f.key] = v;
      if (f.type === "number") {
        const n = parseFloat(v);
        nums[f.key] = Number.isFinite(n) ? n : 0;
      }
    }
  });

  body.querySelectorAll("[data-cond-key]").forEach((wrap) => {
    const tv = vals[wrap.dataset.condKey] ?? "";
    const op = wrap.dataset.condOp || "equals";
    const ev = wrap.dataset.condVal || "";
    let show = true;
    if (op === "equals") show = String(tv) === ev;
    else if (op === "notEquals") show = String(tv) !== ev;
    else if (op === "contains") show = String(tv).toLowerCase().includes(ev.toLowerCase());
    else if (op === "gt") show = Number(tv) > Number(ev);
    else if (op === "lt") show = Number(tv) < Number(ev);
    wrap.classList.toggle("hidden", !show);
  });

  const fmOut = getEl("fe-preview-formulas");
  if (!draft.formulas.length) {
    fmOut.classList.add("hidden");
    return;
  }
  fmOut.classList.remove("hidden");
  fmOut.innerHTML = draft.formulas.map((fm) => {
    const res = evaluateFormula(fm.expr, nums);
    return `<div class="alert warn" style="justify-content:space-between;align-items:center;"><span><strong>${esc(fm.label || "KPI")}:</strong> <span class="font-mono" style="font-weight:800;">${res === null ? "—" : res.toFixed(2)}</span></span>${fm.benchmark ? `<span class="tag tag-brass">Target: ${esc(fm.benchmark)}</span>` : ""}</div>`;
  }).join("");
}

async function handlePublishForm() {
  draft.name = sanitizeText(gv("fe-name"), 160);
  draft.description = sanitizeText(gv("fe-desc"), 600);
  draft.program = isSuperAdmin(user) ? gv("fe-program") : (user.program || gv("fe-program"));
  draft.category = sanitizeText(gv("fe-category") || "Published Surveillances", 80);
  draft.version = sanitizeText(gv("fe-version") || "1.0", 20);
  draft.isPublic = !!getEl("fe-public").checked;
  draft.active = !!getEl("fe-active").checked;

  if (!draft.name) return showToast("Enter a surveillance name before publishing.", "warn");
  if (!draft.fields.length) return showToast("Add at least one form element before publishing.", "warn");

  const btn = getEl("fe-btn-publish");
  btn.disabled = true;
  btn.textContent = "Publishing...";
  try {
    const saved = await saveFormDefinition(draft, user);
    draft = JSON.parse(JSON.stringify(saved));
    await refreshCmsData();
    syncMetaInputsFromDraft();
    showToast(`Published "${saved.name}" (v${saved.version}) into the unified Surveillance Catalog.`, "ok");
  } catch (err) {
    showToast(err?.message || "Publish failed.", "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Publish to CMS";
  }
}

function renderCatalogOrganizer() {
  const root = getEl("cms-catalog-list");
  if (!root) return;
  const scoped = catalogItems.filter((m) => isSuperAdmin(user) || inProgramScope(m, user));
  getEl("cms-catalog-count").textContent = `${scoped.length} Module${scoped.length !== 1 ? "s" : ""}`;

  if (!scoped.length) {
    root.innerHTML = `<div class="empty-state">No surveillance modules configured in your programme scope.</div>`;
    return;
  }

  root.innerHTML = scoped.map((m, idx) => {
    const isCustom = m.kind === "CUSTOM";
    const progs = Array.isArray(m.applicablePrograms) && m.applicablePrograms.length ? m.applicablePrograms : [m.program || "ALL"];
    const formObj = isCustom ? publishedForms.find((f) => f.id === m.customFormId) : null;

    return `
      <div class="cms-mod-row ${m.active === false ? "inactive" : ""}">
        <div style="display:flex;align-items:center;gap:0.65rem;flex:1;min-width:16rem;">
          <span class="font-mono tag tag-neutral">#${m.order ?? (idx + 1) * 10}</span>
          <div>
            <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;">
              <strong style="font-size:0.88rem;">${esc(m.name)}</strong>
              <span class="tag ${isCustom ? "tag-emerald" : "tag-accent"}">${isCustom ? `Published v${esc(m.version || formObj?.version || "1.0")}` : "Built-In Core"}</span>
              <span class="tag tag-neutral">${esc(m.category || "General")}</span>
              ${m.isPublic ? `<span class="tag tag-brass">Public QR</span>` : ""}
              ${m.active === false ? `<span class="tag tag-crimson">Hidden</span>` : ""}
            </div>
            <div class="hint" style="margin:0.18rem 0 0;">
              ${esc(m.subtitle || "")} · Programmes: <strong>${esc(progs.join(", "))}</strong>
            </div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:0.3rem;flex-wrap:wrap;">
          <button type="button" class="btn btn-xs" data-cat-up="${esc(m.id)}" ${idx === 0 ? "disabled" : ""}>↑</button>
          <button type="button" class="btn btn-xs" data-cat-down="${esc(m.id)}" ${idx === scoped.length - 1 ? "disabled" : ""}>↓</button>
          <button type="button" class="btn btn-xs btn-primary" data-cat-cfg="${esc(m.id)}">Configure</button>
          ${isCustom && formObj ? `
            <button type="button" class="btn btn-xs" data-cat-edit-form="${esc(formObj.id)}">Builder</button>
            <button type="button" class="btn btn-xs btn-brass" data-cat-clone="${esc(formObj.id)}">Clone v+</button>
            <button type="button" class="btn btn-xs" data-cat-tpl="${esc(formObj.id)}">.xlsx</button>
            ${user.role === "HQ" ? `<button type="button" class="btn btn-danger btn-xs" data-cat-del="${esc(formObj.id)}">Delete</button>` : ""}
          ` : `
            <button type="button" class="btn btn-xs" data-cat-tax="${esc(m.moduleKey)}">Taxonomies</button>
          `}
        </div>
      </div>`;
  }).join("");

  root.querySelectorAll("[data-cat-up]").forEach((b) => {
    b.addEventListener("click", () => reorderCatalog(b.dataset.catUp, -1));
  });
  root.querySelectorAll("[data-cat-down]").forEach((b) => {
    b.addEventListener("click", () => reorderCatalog(b.dataset.catDown, 1));
  });
  root.querySelectorAll("[data-cat-cfg]").forEach((b) => {
    b.addEventListener("click", () => openCatalogModuleModal(b.dataset.catCfg));
  });
  root.querySelectorAll("[data-cat-tax]").forEach((b) => {
    b.addEventListener("click", () => {
      taxState.moduleKey = b.dataset.catTax;
      setVal("tax-module", taxState.moduleKey);
      setCmsTab("taxonomies");
      loadTaxonomyEditor();
    });
  });
  root.querySelectorAll("[data-cat-edit-form]").forEach((b) => {
    b.addEventListener("click", () => {
      const target = publishedForms.find((f) => f.id === b.dataset.catEditForm);
      if (!target) return;
      draft = JSON.parse(JSON.stringify(target));
      if (!Array.isArray(draft.formulas)) draft.formulas = [];
      selectedIndex = draft.fields.length ? 0 : -1;
      syncMetaInputsFromDraft();
      renderCanvas();
      renderInspector();
      setCmsTab("studio");
      showToast(`Loaded "${target.name}" into Form Studio.`, "info");
    });
  });
  root.querySelectorAll("[data-cat-clone]").forEach((b) => {
    b.addEventListener("click", async () => {
      const src = publishedForms.find((f) => f.id === b.dataset.catClone);
      if (!src) return;
      const curVer = parseFloat(src.version || "1.0") || 1.0;
      const nextVer = (curVer + 1).toFixed(1);
      const ok = await showConfirm({
        title: `Clone "${src.name}" as v${nextVer}?`,
        message: `Creates an editable v${nextVer} copy with all fields, matrix grids, tables, and formulas preserved.`,
        confirmText: `Clone as v${nextVer}`,
        variant: "primary"
      });
      if (!ok) return;
      await cloneFormDefinition(src.id, nextVer, user);
      await refreshCmsData();
      showToast(`Cloned "${src.name}" as v${nextVer}.`, "ok");
    });
  });
  root.querySelectorAll("[data-cat-tpl]").forEach((b) => {
    b.addEventListener("click", () => {
      const target = publishedForms.find((f) => f.id === b.dataset.catTpl);
      if (target) {
        downloadCustomFormTemplate(target, allFacilities);
        showToast("2-sheet Excel template downloaded.", "ok");
      }
    });
  });
  root.querySelectorAll("[data-cat-del]").forEach((b) => {
    b.addEventListener("click", async () => {
      const target = publishedForms.find((f) => f.id === b.dataset.catDel);
      if (!target) return;
      const ok = await showConfirm({
        title: "Delete Surveillance Form?",
        message: `Remove "${target.name}" from the Surveillance CMS? Existing historical records remain safe in Firestore.`,
        confirmText: "Delete Form",
        variant: "danger"
      });
      if (!ok) return;
      await deleteFormDefinition(target.id, user);
      if (draft.id === target.id) {
        draft = createEmptyDraft();
        selectedIndex = -1;
        syncMetaInputsFromDraft();
        renderCanvas();
        renderInspector();
      }
      await refreshCmsData();
      showToast("Surveillance form deleted.", "ok");
    });
  });
}

async function reorderCatalog(modId, delta) {
  const list = [...catalogItems];
  const idx = list.findIndex((m) => m.id === modId);
  const swap = idx + delta;
  if (idx < 0 || swap < 0 || swap >= list.length) return;
  [list[idx], list[swap]] = [list[swap], list[idx]];
  for (let i = 0; i < list.length; i++) {
    const nextOrder = (i + 1) * 10;
    if (list[i].order !== nextOrder) {
      list[i].order = nextOrder;
      await saveCatalogModule(list[i], user);
    }
  }
  await refreshCmsData();
  showToast("Sidebar module order updated.", "ok");
}

function openCatalogModuleModal(modId) {
  const m = catalogItems.find((x) => x.id === modId);
  if (!m) return;
  editingCatalogMod = JSON.parse(JSON.stringify(m));
  setVal("cm-name", m.name || "");
  setVal("cm-short", m.shortName || m.name || "");
  setVal("cm-sub", m.subtitle || "");
  setVal("cm-cat", m.category || "Clinical Surveillance");
  setVal("cm-color", m.color || "accent");
  setVal("cm-order", m.order ?? 50);
  getEl("cm-active").checked = m.active !== false;

  const progs = Array.isArray(m.applicablePrograms) && m.applicablePrograms.length ? m.applicablePrograms : [m.program || "ALL"];
  const isAll = progs.includes("ALL");
  const wrap = getEl("cm-progs-wrap");
  wrap.innerHTML = `
    <label class="check-opt card-sub" style="padding:0.4rem 0.6rem;">
      <input type="checkbox" class="cm-prog-cb" value="ALL" ${isAll ? "checked" : ""}>
      <span style="font-weight:700;">All Programmes (Shared)</span>
    </label>` + PROGRAMS.map((p) => `
    <label class="check-opt card-sub" style="padding:0.4rem 0.6rem;">
      <input type="checkbox" class="cm-prog-cb" value="${esc(p)}" ${!isAll && progs.includes(p) ? "checked" : ""}>
      <span style="font-size:0.76rem;">${esc(p)}</span>
    </label>`).join("");

  if (!isSuperAdmin(user)) {
    wrap.querySelectorAll(".cm-prog-cb").forEach((c) => { c.disabled = true; });
  }
  openModal("modal-cms-mod");
}

async function handleSaveCatalogModal(e) {
  e.preventDefault();
  if (!editingCatalogMod) return;
  const checkedProgs = Array.from(document.querySelectorAll("#cm-progs-wrap .cm-prog-cb:checked")).map((c) => c.value);
  const applicablePrograms = checkedProgs.includes("ALL") || !checkedProgs.length ? ["ALL"] : checkedProgs;

  try {
    await saveCatalogModule({
      ...editingCatalogMod,
      name: sanitizeText(gv("cm-name"), 160),
      shortName: sanitizeText(gv("cm-short") || gv("cm-name"), 60),
      subtitle: sanitizeText(gv("cm-sub"), 260),
      category: sanitizeText(gv("cm-cat") || "Clinical Surveillance", 80),
      color: gv("cm-color") || "accent",
      order: parseInt(gv("cm-order"), 10) || 50,
      active: !!getEl("cm-active").checked,
      applicablePrograms
    }, user);
    closeModal("modal-cms-mod");
    await refreshCmsData();
    showToast("Module configuration saved and sidebar synchronized.", "ok");
  } catch (err) {
    showToast(err?.message || "Failed to update module.", "err");
  }
}

async function loadTaxonomyEditor() {
  taxState.moduleKey = gv("tax-module") || "IR";
  taxState.program = isSuperAdmin(user) ? (gv("tax-program") || "Medical Programme") : (user.program || "Medical Programme");
  taxState.data = JSON.parse(JSON.stringify(await getTaxonomy(taxState.moduleKey, taxState.program, true)));
  if (taxState.moduleKey === "RCA") {
    taxState.activeRcaCatId = 1;
  } else {
    const keys = Object.keys(TAXONOMY_LIST_LABELS[taxState.moduleKey] || {});
    taxState.activeListKey = keys[0] || "";
  }
  renderTaxonomyEditor();
}

function renderTaxonomyEditor() {
  const nav = getEl("tax-list-nav");
  const body = getEl("tax-items-body");
  if (!nav || !body || !taxState.data) return;

  if (taxState.moduleKey === "RCA") {
    const cats = taxState.data.lists?.categories || [];
    nav.innerHTML = cats.map((c) => `
      <button type="button" class="fe-palette-btn ${Number(c.id) === Number(taxState.activeRcaCatId) ? "btn-primary" : ""}" data-tax-rcacat="${c.id}">
        <span class="fe-palette-icon" style="color:${c.color};">${c.id}</span>
        <span>${esc(c.short || c.name)} (${(c.items || []).length})</span>
      </button>`).join("");

    nav.querySelectorAll("[data-tax-rcacat]").forEach((b) => {
      b.addEventListener("click", () => {
        taxState.activeRcaCatId = Number(b.dataset.taxRcacat);
        renderTaxonomyEditor();
      });
    });

    const activeCat = cats.find((c) => Number(c.id) === Number(taxState.activeRcaCatId));
    getEl("tax-active-title").textContent = activeCat ? `RCA² Factor Group ${activeCat.id}: ${activeCat.name}` : "RCA² Factors";
    const items = activeCat?.items || [];
    renderTaxonomyItemsRows(items, (nextItems) => {
      if (activeCat) activeCat.items = nextItems;
    });
  } else {
    const metaMap = TAXONOMY_LIST_LABELS[taxState.moduleKey] || {};
    nav.innerHTML = Object.entries(metaMap).map(([k, lbl]) => {
      const cnt = (taxState.data.lists?.[k] || []).length;
      return `
        <button type="button" class="fe-palette-btn ${k === taxState.activeListKey ? "btn-primary" : ""}" data-tax-key="${esc(k)}">
          <span class="fe-palette-icon">≡</span>
          <span style="flex:1;">${esc(lbl)}</span>
          <span class="tag tag-neutral">${cnt}</span>
        </button>`;
    }).join("");

    nav.querySelectorAll("[data-tax-key]").forEach((b) => {
      b.addEventListener("click", () => {
        taxState.activeListKey = b.dataset.taxKey;
        renderTaxonomyEditor();
      });
    });

    getEl("tax-active-title").textContent = `${taxState.moduleKey} (${taxState.program}) — ${metaMap[taxState.activeListKey] || taxState.activeListKey}`;
    const items = taxState.data.lists?.[taxState.activeListKey] || [];
    renderTaxonomyItemsRows(items, (nextItems) => {
      taxState.data.lists[taxState.activeListKey] = nextItems;
    });
  }

  renderExtraFieldsPanel();
}

function renderTaxonomyItemsRows(rawItems, onMutate) {
  const body = getEl("tax-items-body");
  const items = rawItems.map((it) => (typeof it === "string" ? { key: it, label: it, active: true } : { ...it, active: it.active !== false }));

  if (!items.length) {
    body.innerHTML = `<div class="empty-state" style="padding:1.5rem;">No items in this list yet. Add an item above.</div>`;
    return;
  }

  body.innerHTML = items.map((it, idx) => `
    <div class="tax-item-row ${it.active === false ? "hidden-item" : ""}" data-ti-idx="${idx}">
      <div style="display:flex;align-items:center;gap:0.5rem;flex:1;min-width:0;">
        <span class="font-mono" style="font-size:0.7rem;color:var(--dim);">#${idx + 1}</span>
        <input type="text" class="inp ti-label-inp" value="${esc(it.label)}" style="padding:0.28rem 0.5rem;font-size:0.8rem;" ${it.protected ? "readonly" : ""}>
        ${it.protected ? `<span class="tag tag-accent" title="Protected system key linked to analytics/rules">🔒 System</span>` : ""}
        ${it.active === false ? `<span class="tag tag-crimson">Hidden</span>` : ""}
      </div>
      <div style="display:flex;gap:0.25rem;">
        <button type="button" class="btn btn-xs btn-ghost ti-up" ${idx === 0 ? "disabled" : ""}>↑</button>
        <button type="button" class="btn btn-xs btn-ghost ti-dn" ${idx === items.length - 1 ? "disabled" : ""}>↓</button>
        <button type="button" class="btn btn-xs ${it.active === false ? "btn-ok" : "btn-brass"} ti-tog" ${it.protected ? "disabled" : ""}>${it.active === false ? "Show" : "Hide"}</button>
        ${it.protected ? "" : `<button type="button" class="btn btn-danger btn-xs ti-del">✕</button>`}
      </div>
    </div>`).join("");

  body.querySelectorAll("[data-ti-idx]").forEach((row) => {
    const idx = Number(row.dataset.tiIdx);
    row.querySelector(".ti-label-inp")?.addEventListener("input", (e) => {
      items[idx].label = e.target.value;
      if (!items[idx].protected && !items[idx].num) items[idx].key = e.target.value;
      onMutate(items);
    });
    row.querySelector(".ti-up")?.addEventListener("click", () => {
      if (idx <= 0) return;
      [items[idx - 1], items[idx]] = [items[idx], items[idx - 1]];
      onMutate(items);
      renderTaxonomyEditor();
    });
    row.querySelector(".ti-dn")?.addEventListener("click", () => {
      if (idx >= items.length - 1) return;
      [items[idx + 1], items[idx]] = [items[idx], items[idx + 1]];
      onMutate(items);
      renderTaxonomyEditor();
    });
    row.querySelector(".ti-tog")?.addEventListener("click", () => {
      items[idx].active = items[idx].active === false;
      onMutate(items);
      renderTaxonomyEditor();
    });
    row.querySelector(".ti-del")?.addEventListener("click", () => {
      items.splice(idx, 1);
      onMutate(items);
      renderTaxonomyEditor();
    });
  });
}

function addTaxonomyItem() {
  const txt = sanitizeText(gv("tax-new-item"), 200);
  if (!txt || !taxState.data) return;

  if (taxState.moduleKey === "RCA") {
    const cat = (taxState.data.lists?.categories || []).find((c) => Number(c.id) === Number(taxState.activeRcaCatId));
    if (cat) {
      cat.items = cat.items || [];
      cat.items.push({ label: txt, active: true });
    }
  } else {
    const list = taxState.data.lists[taxState.activeListKey] || [];
    if (taxState.moduleKey === "IR" && taxState.activeListKey === "categories") {
      list.push({ key: slugify(txt).replace(/-/g, "_"), num: `${list.length + 1}.`, label: txt, active: true });
    } else if (taxState.moduleKey === "IR" && taxState.activeListKey === "departments") {
      list.push({ key: slugify(txt).replace(/-/g, "_"), label: txt, active: true });
    } else {
      list.push({ key: txt, label: txt, active: true });
    }
    taxState.data.lists[taxState.activeListKey] = list;
  }

  setVal("tax-new-item", "");
  renderTaxonomyEditor();
}

function renderExtraFieldsPanel() {
  const wrap = getEl("tax-extra-list");
  if (!wrap || !taxState.data) return;
  const fields = Array.isArray(taxState.data.extraFields) ? taxState.data.extraFields : [];

  if (!fields.length) {
    wrap.innerHTML = `<div class="hint" style="margin:0;">No extra programme-specific fields attached to ${esc(taxState.moduleKey)} (${esc(taxState.program)}).</div>`;
    return;
  }

  wrap.innerHTML = fields.map((ef, idx) => `
    <div class="card-sub" style="padding:0.6rem;display:grid;grid-template-columns:1.2fr 0.8fr 1.2fr auto;gap:0.4rem;align-items:center;" data-tef-idx="${idx}">
      <input type="text" class="inp tef-lbl" value="${esc(ef.label || "")}" placeholder="Field Label">
      <select class="inp tef-type">
        <option value="text" ${ef.type === "text" ? "selected" : ""}>Text</option>
        <option value="textarea" ${ef.type === "textarea" ? "selected" : ""}>Narrative</option>
        <option value="number" ${ef.type === "number" ? "selected" : ""}>Number</option>
        <option value="date" ${ef.type === "date" ? "selected" : ""}>Date</option>
        <option value="select" ${ef.type === "select" ? "selected" : ""}>Dropdown</option>
      </select>
      <input type="text" class="inp tef-opts" value="${esc(Array.isArray(ef.options) ? ef.options.join(", ") : ef.options || "")}" placeholder="${ef.type === "select" ? "Option 1, Option 2..." : "Placeholder text"}">
      <button type="button" class="btn btn-danger btn-xs tef-del">✕</button>
    </div>`).join("");

  wrap.querySelectorAll("[data-tef-idx]").forEach((row) => {
    const idx = Number(row.dataset.tefIdx);
    row.querySelector(".tef-lbl").addEventListener("input", (e) => {
      fields[idx].label = e.target.value;
      fields[idx].key = slugify(e.target.value || `extra_${idx + 1}`).replace(/-/g, "_");
    });
    row.querySelector(".tef-type").addEventListener("change", (e) => {
      fields[idx].type = e.target.value;
      renderExtraFieldsPanel();
    });
    row.querySelector(".tef-opts").addEventListener("input", (e) => {
      if (fields[idx].type === "select") fields[idx].options = e.target.value.split(",").map((s) => s.trim()).filter(Boolean);
      else fields[idx].placeholder = e.target.value;
    });
    row.querySelector(".tef-del").addEventListener("click", () => {
      fields.splice(idx, 1);
      taxState.data.extraFields = fields;
      renderExtraFieldsPanel();
    });
  });
}

function renderRulesList() {
  const tbody = getEl("re-rules-tbody");
  if (!tbody) return;
  const scoped = flagRules.filter((r) => isSuperAdmin(user) || inProgramScope(r, user));
  getEl("re-rules-count").textContent = `${scoped.length} Rule${scoped.length !== 1 ? "s" : ""}`;

  if (!scoped.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="empty-state">No priority flagging rules configured yet.</td></tr>`;
    return;
  }

  const opSym = { equals: "=", not_equals: "≠", contains: "contains", greater: ">", less: "<" };
  tbody.innerHTML = scoped.map((r) => {
    const conds = r.conditions?.rules || [];
    const pills = conds.map((c) => `<span class="tag tag-neutral">${esc(c.field)} ${opSym[c.operator] || c.operator} ${esc(c.value)}</span>`).join(" ");
    return `
      <tr style="${r.active === false ? "opacity:0.55;" : ""}">
        <td class="font-mono"><span class="tag tag-brass">P${r.priority ?? 10}</span></td>
        <td>
          <div style="font-weight:800;font-size:0.82rem;">${esc(r.name)}</div>
          <div style="display:flex;gap:0.25rem;flex-wrap:wrap;margin-top:0.25rem;">
            <span class="tag tag-accent">${esc(r.module || "ALL")}</span>
            <span class="tag tag-violet">${esc(r.conditions?.logic || "AND")}</span>
            ${pills}
          </div>
        </td>
        <td class="text-center">
          <input type="checkbox" class="re-tog-chk" data-rid="${esc(r.id)}" ${r.active !== false ? "checked" : ""}>
        </td>
        <td class="text-right" style="white-space:nowrap;">
          <button type="button" class="btn btn-xs" data-re-edit="${esc(r.id)}">Edit</button>
          <button type="button" class="btn btn-danger btn-xs" data-re-del="${esc(r.id)}">✕</button>
        </td>
      </tr>`;
  }).join("");

  tbody.querySelectorAll(".re-tog-chk").forEach((chk) => {
    chk.addEventListener("change", async () => {
      const target = flagRules.find((x) => x.id === chk.dataset.rid);
      if (!target) return;
      await saveFlagRule({ ...target, active: chk.checked }, user);
      await refreshCmsData();
      showToast(`Rule "${target.name}" ${chk.checked ? "enabled" : "disabled"}.`, "info");
    });
  });

  tbody.querySelectorAll("[data-re-edit]").forEach((b) => {
    b.addEventListener("click", () => loadRuleIntoEditor(b.dataset.reEdit));
  });

  tbody.querySelectorAll("[data-re-del]").forEach((b) => {
    b.addEventListener("click", async () => {
      const target = flagRules.find((x) => x.id === b.dataset.reDel);
      const ok = await showConfirm({
        title: "Delete Flagging Rule?",
        message: `Permanently remove rule "${target?.name || b.dataset.reDel}"?`,
        confirmText: "Delete Rule",
        variant: "danger"
      });
      if (!ok) return;
      await deleteFlagRule(b.dataset.reDel, user);
      if (ruleEditorState.id === b.dataset.reDel) resetRuleEditor();
      await refreshCmsData();
      showToast("Flag rule removed.", "ok");
    });
  });
}

function getRuleFieldsForModule(mod) {
  return RULE_FIELDS_BY_MODULE[mod] || RULE_FIELDS_BY_MODULE.ALL;
}

function addRuleConditionRow(cond = null) {
  const mod = gv("re-module") || "IR";
  const fieldsMap = getRuleFieldsForModule(mod);
  const fKeys = Object.keys(fieldsMap);
  const curField = cond?.field || fKeys[0] || "outcome";

  const row = document.createElement("div");
  row.className = "rule-cond-row";
  row.innerHTML = `
    <select class="inp rc-field" style="padding:0.32rem 0.5rem;font-size:0.76rem;">
      ${Object.entries(fieldsMap).map(([k, meta]) => `<option value="${esc(k)}" ${k === curField ? "selected" : ""}>${esc(meta.label)}</option>`).join("")}
    </select>
    <select class="inp rc-op" style="padding:0.32rem 0.5rem;font-size:0.76rem;">
      <option value="equals" ${cond?.operator === "equals" ? "selected" : ""}>= Equals</option>
      <option value="not_equals" ${cond?.operator === "not_equals" ? "selected" : ""}>≠ Not Equal</option>
      <option value="contains" ${cond?.operator === "contains" ? "selected" : ""}>Contains</option>
      <option value="greater" ${cond?.operator === "greater" ? "selected" : ""}>&gt; Greater</option>
      <option value="less" ${cond?.operator === "less" ? "selected" : ""}>&lt; Less</option>
    </select>
    <div class="rc-val-wrap"></div>
    <button type="button" class="btn btn-xs btn-ghost rc-del" style="color:var(--crimson);">✕</button>`;

  const renderValInput = (selectedVal = "") => {
    const fKey = row.querySelector(".rc-field").value;
    const opts = fieldsMap[fKey]?.options || [];
    const wrap = row.querySelector(".rc-val-wrap");
    if (opts.length) {
      wrap.innerHTML = `<select class="inp rc-val" style="padding:0.32rem 0.5rem;font-size:0.76rem;"><option value="">— Select —</option>${opts.map((o) => `<option value="${esc(o)}" ${String(o).toLowerCase() === String(selectedVal).toLowerCase() ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
    } else {
      wrap.innerHTML = `<input type="text" class="inp rc-val" value="${esc(selectedVal)}" placeholder="Value..." style="padding:0.32rem 0.5rem;font-size:0.76rem;">`;
    }
  };

  renderValInput(cond?.value ?? "");
  row.querySelector(".rc-field").addEventListener("change", () => renderValInput(""));
  row.querySelector(".rc-del").addEventListener("click", () => row.remove());
  getEl("re-conds-wrap").appendChild(row);
}

function resetRuleEditor() {
  ruleEditorState.id = "";
  setVal("re-name", "");
  setVal("re-module", "IR");
  setVal("re-program", isSuperAdmin(user) ? "ALL" : (user.program || "Medical Programme"));
  setVal("re-priority", "10");
  setVal("re-logic", "AND");
  getEl("re-conds-wrap").innerHTML = "";
  addRuleConditionRow();
  getEl("re-impact-box").classList.add("hidden");
  getEl("re-editor-title").textContent = "Create New Priority Flag Rule";
}

function loadRuleIntoEditor(ruleId) {
  const r = flagRules.find((x) => x.id === ruleId);
  if (!r) return;
  ruleEditorState.id = r.id;
  setVal("re-name", r.name || "");
  setVal("re-module", r.module || "ALL");
  setVal("re-program", r.program || "ALL");
  setVal("re-priority", String(r.priority ?? 10));
  setVal("re-logic", r.conditions?.logic || "AND");
  getEl("re-conds-wrap").innerHTML = "";
  const list = r.conditions?.rules || [];
  if (list.length) list.forEach((c) => addRuleConditionRow(c));
  else addRuleConditionRow();
  getEl("re-impact-box").classList.add("hidden");
  getEl("re-editor-title").textContent = `Edit Rule: ${r.name}`;
}

function compileRuleEditor() {
  const name = sanitizeText(gv("re-name"), 120);
  const mod = gv("re-module") || "ALL";
  const prog = isSuperAdmin(user) ? (gv("re-program") || "ALL") : (user.program || "Medical Programme");
  const priority = Math.max(1, Math.min(99, parseInt(gv("re-priority"), 10) || 10));
  const logic = gv("re-logic") || "AND";
  const rules = [];

  document.querySelectorAll("#re-conds-wrap .rule-cond-row").forEach((row) => {
    const field = row.querySelector(".rc-field")?.value || "";
    const operator = row.querySelector(".rc-op")?.value || "equals";
    const value = String(row.querySelector(".rc-val")?.value ?? "").trim();
    if (field && value !== "") rules.push({ field, operator, value });
  });

  if (!rules.length) {
    showToast("Add at least one complete condition row.", "warn");
    return null;
  }
  return { id: ruleEditorState.id || undefined, name, module: mod, program: prog, priority, active: true, conditions: { logic, rules } };
}

async function runRuleImpactPreview() {
  const compiled = compileRuleEditor();
  if (!compiled) return;
  const btn = getEl("re-btn-impact");
  btn.disabled = true;
  btn.textContent = "Scanning...";
  try {
    const recs = await listRecords(user);
    const pool = recs.filter((r) =>
      (compiled.module === "ALL" || r.module === compiled.module) &&
      (compiled.program === "ALL" || !r.program || r.program === compiled.program)
    );
    const matched = pool.filter((r) => {
      const flat = { module: r.module, state: r.state, facilityName: r.facilityName, program: r.program, status: r.status, ...(r.data || {}) };
      return evaluateFlagRule(compiled.conditions, flat);
    });
    const pct = pool.length ? ((matched.length / pool.length) * 100).toFixed(1) : "0.0";
    getEl("re-impact-summary").textContent = `Matched ${matched.length} of ${pool.length} live case(s) (${pct}%)`;
    getEl("re-impact-tbody").innerHTML = matched.slice(0, 15).map((r) => `
      <tr>
        <td class="font-mono" style="font-weight:700;">${esc(r.ref)}</td>
        <td><span class="tag tag-accent">${esc(r.module)}</span></td>
        <td>${esc(r.facilityName)}</td>
        <td class="font-mono">${esc(r.date)}</td>
        <td><span class="tag tag-neutral">${esc(r.status)}</span></td>
      </tr>`).join("") || `<tr><td colspan="5" class="empty-state" style="padding:1rem;">No live cases currently match these conditions.</td></tr>`;
    getEl("re-impact-box").classList.remove("hidden");
  } catch (err) {
    showToast(err?.message || "Impact preview failed.", "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Test Against Real Cases";
  }
}

function setCmsTab(tab) {
  document.querySelectorAll("[data-fe-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.feTab === tab);
  });
  ["studio", "catalog", "taxonomies", "rules"].forEach((k) => {
    getEl(`fe-pane-${k}`)?.classList.toggle("active", k === tab);
  });
  if (tab === "catalog") renderCatalogOrganizer();
  if (tab === "taxonomies" && !taxState.data) loadTaxonomyEditor();
  if (tab === "rules") renderRulesList();
}

function loadPreset(key) {
  const src = PRESETS[key];
  if (!src) return;
  draft = JSON.parse(JSON.stringify({ ...createEmptyDraft(), ...src }));
  if (!isSuperAdmin(user) && user.program) draft.program = user.program;
  selectedIndex = draft.fields.length ? 0 : -1;
  syncMetaInputsFromDraft();
  renderCanvas();
  renderInspector();
  showToast(`Loaded template: ${draft.name}`, "ok");
}

function setWorkflowPreset(mode) {
  if (mode === "hospital") draft.stages = ["FACILITY_APPROVER", "JKN", "HQ"];
  else if (mode === "primary") draft.stages = ["FACILITY_APPROVER", "PKD", "JKN", "HQ"];
  else if (mode === "national") draft.stages = ["FACILITY_APPROVER", "JKN", "HQ", "COMMITTEE"];
  else draft.stages = ["HQ"];
  renderWorkflowTrack();
}

async function refreshCmsData() {
  const [forms, cat, rules] = await Promise.all([
    listFormDefinitions(false),
    listSurveillanceCatalog(true),
    listFlagRules(true)
  ]);
  publishedForms = forms;
  catalogItems = cat;
  flagRules = rules;
  renderUnifiedSidebarCatalog(catalogItems);
  renderCatalogOrganizer();
  renderRulesList();
}

export async function initFormEngine(activeUser) {
  user = activeUser;
  allFacilities = await listFacilities();
  draft = createEmptyDraft();

  const isSuper = isSuperAdmin(user);
  const progOpts = (isSuper ? PROGRAMS : [user.program || PROGRAMS[0]]).map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
  getEl("fe-program").innerHTML = progOpts;
  getEl("tax-program").innerHTML = progOpts;
  getEl("re-program").innerHTML = (isSuper ? `<option value="ALL">All Programmes</option>` : "") + progOpts;

  document.querySelectorAll("[data-fe-tab]").forEach((b) => {
    b.addEventListener("click", () => setCmsTab(b.dataset.feTab));
  });
  document.querySelectorAll("[data-fe-preset]").forEach((b) => {
    b.addEventListener("click", () => loadPreset(b.dataset.fePreset));
  });
  document.querySelectorAll("[data-wf-preset]").forEach((b) => {
    b.addEventListener("click", () => setWorkflowPreset(b.dataset.wfPreset));
  });

  getEl("fe-name").addEventListener("input", (e) => { draft.name = e.target.value; });
  getEl("fe-desc").addEventListener("input", (e) => { draft.description = e.target.value; });
  getEl("fe-program").addEventListener("change", (e) => { draft.program = e.target.value; });
  getEl("fe-category").addEventListener("input", (e) => { draft.category = e.target.value; });
  getEl("fe-version").addEventListener("input", (e) => { draft.version = e.target.value; });
  getEl("fe-public").addEventListener("change", (e) => { draft.isPublic = e.target.checked; });
  getEl("fe-active").addEventListener("change", (e) => { draft.active = e.target.checked; });

  getEl("fe-btn-add-formula").addEventListener("click", () => {
    draft.formulas.push({ label: "Computed KPI", expr: "", benchmark: "" });
    renderFormulasEditor();
  });
  getEl("fe-btn-new").addEventListener("click", () => {
    draft = createEmptyDraft();
    selectedIndex = -1;
    syncMetaInputsFromDraft();
    renderCanvas();
    renderInspector();
    showToast("Started a new blank surveillance form.", "info");
  });
  getEl("fe-btn-preview").addEventListener("click", openLiveTestbed);
  getEl("fe-btn-publish").addEventListener("click", handlePublishForm);

  getEl("fe-btn-close-preview").addEventListener("click", () => closeModal("modal-fe-preview"));
  getEl("fe-btn-done-preview").addEventListener("click", () => closeModal("modal-fe-preview"));
  getEl("modal-fe-preview").addEventListener("click", (e) => {
    if (e.target.id === "modal-fe-preview") closeModal("modal-fe-preview");
  });

  getEl("form-cms-mod").addEventListener("submit", handleSaveCatalogModal);
  getEl("cm-btn-close").addEventListener("click", () => closeModal("modal-cms-mod"));
  getEl("cm-btn-cancel").addEventListener("click", () => closeModal("modal-cms-mod"));

  getEl("tax-module").addEventListener("change", loadTaxonomyEditor);
  getEl("tax-program").addEventListener("change", loadTaxonomyEditor);
  getEl("tax-btn-add-item").addEventListener("click", addTaxonomyItem);
  getEl("tax-new-item").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); addTaxonomyItem(); }
  });
  getEl("tax-btn-add-extra").addEventListener("click", () => {
    if (!taxState.data) return;
    taxState.data.extraFields = taxState.data.extraFields || [];
    const n = taxState.data.extraFields.length + 1;
    taxState.data.extraFields.push({ key: `custom_${n}`, label: `Programme Field ${n}`, type: "text", options: [], placeholder: "" });
    renderExtraFieldsPanel();
  });
  getEl("tax-btn-reset-preset").addEventListener("click", async () => {
    const ok = await showConfirm({
      title: "Reset Taxonomy to Default Preset?",
      message: `Load default clinical options for ${taxState.moduleKey} (${taxState.program})? Click Save Taxonomy afterward to publish.`,
      confirmText: "Load Preset",
      variant: "brass"
    });
    if (!ok) return;
    taxState.data = getDefaultTaxonomy(taxState.moduleKey, taxState.program);
    renderTaxonomyEditor();
    showToast("Loaded programme preset. Click Save Taxonomy to persist.", "info");
  });
  getEl("tax-btn-save").addEventListener("click", async () => {
    if (!taxState.data) return;
    const btn = getEl("tax-btn-save");
    btn.disabled = true;
    try {
      await saveTaxonomy(taxState.moduleKey, taxState.program, taxState.data, user);
      showToast(`Saved clinical taxonomy for ${taxState.moduleKey} (${taxState.program}).`, "ok");
    } catch (err) {
      showToast(err?.message || "Failed to save taxonomy.", "err");
    } finally {
      btn.disabled = false;
    }
  });

  getEl("re-module").addEventListener("change", () => {
    getEl("re-conds-wrap").innerHTML = "";
    addRuleConditionRow();
  });
  getEl("re-btn-new").addEventListener("click", resetRuleEditor);
  getEl("re-btn-add-cond").addEventListener("click", () => addRuleConditionRow());
  getEl("re-btn-impact").addEventListener("click", runRuleImpactPreview);
  getEl("re-btn-save").addEventListener("click", async () => {
    const compiled = compileRuleEditor();
    if (!compiled) return;
    if (!compiled.name) return showToast("Enter a Rule Name / Alert Label.", "warn");
    try {
      await saveFlagRule(compiled, user);
      await refreshCmsData();
      resetRuleEditor();
      showToast(`Flag rule "${compiled.name}" saved. Click "Re-Evaluate All Cases" to update existing records.`, "ok");
    } catch (err) {
      showToast(err?.message || "Failed to save flag rule.", "err");
    }
  });
  getEl("re-btn-reeval").addEventListener("click", async () => {
    const ok = await showConfirm({
      title: "Re-Evaluate All Priority Flags?",
      message: "Scan all active records in your scope against currently enabled flagging rules?",
      confirmText: "Run Re-Evaluation",
      variant: "brass"
    });
    if (!ok) return;
    const btn = getEl("re-btn-reeval");
    btn.disabled = true;
    btn.textContent = "Scanning...";
    try {
      const res = await reevaluateAllRecordFlags(user, ({ processed, total }) => {
        btn.textContent = `Scanning ${processed}/${total}...`;
      });
      showToast(`Re-evaluated ${res.processed} record(s); ${res.flagged} flagged priority.`, "ok");
    } catch (err) {
      showToast(err?.message || "Re-evaluation failed.", "err");
    } finally {
      btn.disabled = false;
      btn.textContent = "Re-Evaluate All Cases";
    }
  });

  renderPalette();
  loadPreset("ipc_audit");
  resetRuleEditor();
  await refreshCmsData();
}
