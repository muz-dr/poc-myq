import {
  listFormDefinitions,
  saveFormDefinition,
  deleteFormDefinition
} from "../api/db.js";
import {
  esc,
  sanitizeText,
  slugify,
  evaluateFormula,
  TIER_LABEL
} from "../api/security.js";
import {
  downloadCustomFormTemplate
} from "../api/integrations.js";
import {
  PROGRAMS
} from "./master-data.js";
import {
  showToast,
  openModal,
  closeModal,
  renderSidebarCustomForms,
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

const PRESETS = {
  ipc_audit: {
    name: "Ward IPC & Hand Hygiene Compliance Audit",
    description: "Structured monthly ward audit combining Likert readiness scoring, repeating observation log, and automated compliance rate KPI.",
    program: "Medical Programme",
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
  hpia_kpi: {
    name: "HPIA — Clinical Performance Indicator Return",
    description: "Standardized Hospital Performance Indicator for Accountability (HPIA / CLISQI) return with shortfall justification.",
    program: "Medical Programme",
    isPublic: false,
    stages: ["FACILITY_APPROVER", "JKN", "HQ"],
    fields: [
      { key: "indicator_code", label: "Indicator Reference", type: "select", required: true, options: ["HPIA-01: Outpatient Waiting Time ≤60 min", "HPIA-08: Unplanned Readmission ≤72h", "HPIA-14: Emergency Red Zone Triage", "CLISQI-MED: Stroke Thrombolysis Door-to-Needle"] },
      { key: "reporting_half", label: "Reporting Cycle", type: "select", required: true, options: ["Jan–Jun (Half-Year)", "Jul–Dec (Annual)"] },
      { key: "numerator", label: "Numerator", type: "number", required: true },
      { key: "denominator", label: "Denominator", type: "number", required: true },
      { key: "target_met", label: "Did Facility Meet National Standard?", type: "radio", required: true, options: ["Yes", "No"] },
      {
        key: "shortfall_reason",
        label: "Shortfall Analysis & Remedial Plan",
        type: "textarea",
        required: true,
        placeholder: "Provide root causes for missed standard and remedial timeline...",
        condition: { fieldKey: "target_met", operator: "equals", value: "No" }
      }
    ],
    formulas: [
      { label: "Indicator Performance (%)", expr: "([numerator]/[denominator])*100", benchmark: "≥ 85%" }
    ]
  }
};

let user = null;
let publishedForms = [];
let draft = null;
let selectedIndex = -1;
let pendingDeleteId = null;
let previewSigPads = {};

function getEl(id) {
  return document.getElementById(id);
}

function createEmptyDraft() {
  return {
    id: "",
    name: "",
    description: "",
    program: PROGRAMS[0],
    isPublic: false,
    active: true,
    stages: ["FACILITY_APPROVER", "JKN", "HQ"],
    fields: [],
    formulas: []
  };
}

function uniqueFieldKey(baseLabel, skipIdx = -1) {
  const base = slugify(baseLabel || "field").replace(/-/g, "_");
  const existing = new Set(
    draft.fields.filter((_, idx) => idx !== skipIdx).map((f) => f.key)
  );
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

  if (type === "section") {
    return { ...base, label: `Section ${count}`, required: false, helpText: "Group related questions under this section." };
  }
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
  getEl("fe-name").value = draft.name || "";
  getEl("fe-desc").value = draft.description || "";
  getEl("fe-program").value = draft.program || PROGRAMS[0];
  getEl("fe-public").checked = !!draft.isPublic;
  getEl("fe-active").checked = draft.active !== false;
  getEl("fe-editing-tag").textContent = draft.id ? `Editing: ${draft.id}` : "New Unsaved Draft";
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
        <span>${on ? "✓" : "+"}</span>
        <span>${esc(node.label)}</span>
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
  if (f.type === "section") {
    return `<div class="hint" style="margin:0;">${esc(f.helpText || "Section divider")}</div>`;
  }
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
  if (f.type === "signature") {
    return `<div class="card-sub" style="padding:0.5rem;margin-top:0.3rem;font-size:0.72rem;color:var(--dim);text-align:center;border-style:dashed;">Digital Signature Canvas</div>`;
  }
  return `<div class="hint" style="margin-top:0.2rem;">${esc(f.placeholder || f.helpText || `Input (${f.type})`)}</div>`;
}

function renderCanvas() {
  const root = getEl("fe-canvas");
  if (!root) return;
  getEl("fe-field-count").textContent = `${draft.fields.length} Element${draft.fields.length !== 1 ? "s" : ""}`;

  if (!draft.fields.length) {
    root.innerHTML = `
      <div class="empty-state card-sub" style="border-style:dashed;padding:3rem 1.5rem;">
        <div style="font-weight:800;font-size:0.95rem;color:var(--text);">Form Canvas is Empty</div>
        <div class="hint" style="margin-top:0.35rem;">Click any field type on the left palette (including Matrix/Likert Grids or Dynamic Repeating Tables), or load a clinical preset above.</div>
      </div>`;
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
            <button type="button" class="btn btn-xs btn-ghost" data-move-up="${idx}" ${idx === 0 ? "disabled" : ""} title="Move Up">↑</button>
            <button type="button" class="btn btn-xs btn-ghost" data-move-down="${idx}" ${idx === draft.fields.length - 1 ? "disabled" : ""} title="Move Down">↓</button>
            <button type="button" class="btn btn-xs btn-ghost" data-dup-idx="${idx}" title="Duplicate">⧉</button>
            <button type="button" class="btn btn-xs btn-ghost" data-del-idx="${idx}" style="color:var(--crimson);" title="Remove">✕</button>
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
    root.innerHTML = `<div class="empty-state" style="padding:2rem 0.75rem;">Select any element on the canvas to configure its properties, Matrix rows/columns, Repeating Table columns, or conditional visibility logic.</div>`;
    return;
  }

  const otherFields = draft.fields.filter((x, idx) => idx !== selectedIndex && x.type !== "section" && x.type !== "signature" && x.type !== "table" && x.type !== "matrix");
  let specificHtml = "";

  if (f.type === "select" || f.type === "radio" || f.type === "checkbox") {
    specificHtml = `
      <div>
        <label class="lbl" for="ins-options">Choice Options (One per line)</label>
        <textarea id="ins-options" class="inp" rows="4">${esc((f.options || []).join("\n"))}</textarea>
      </div>`;
  } else if (f.type === "matrix") {
    specificHtml = `
      <div class="card-sub" style="padding:0.7rem;display:flex;flex-direction:column;gap:0.65rem;">
        <div class="lbl" style="margin:0;color:var(--brass);">Matrix / Likert Configuration</div>
        <div>
          <label class="lbl" for="ins-m-rows">Row Statements (One per line)</label>
          <textarea id="ins-m-rows" class="inp" rows="4">${esc((f.rows || []).join("\n"))}</textarea>
        </div>
        <div>
          <label class="lbl" for="ins-m-cols">Column Labels (One per line)</label>
          <textarea id="ins-m-cols" class="inp" rows="4">${esc((f.columns || []).join("\n"))}</textarea>
        </div>
        <div>
          <label class="lbl" for="ins-m-scores">Numeric Column Scores (Comma-separated, optional)</label>
          <input type="text" id="ins-m-scores" class="inp font-mono" value="${esc((f.scores || []).join(", "))}" placeholder="e.g. 1, 2, 3, 4, 5">
        </div>
        <label class="check-opt">
          <input type="checkbox" id="ins-m-multi" ${f.multiSelect ? "checked" : ""}>
          <span>Allow multiple checkboxes per row (disable numeric scoring)</span>
        </label>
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
                <input type="text" class="inp font-mono ins-tc-key" value="${esc(col.key || `col_${cIdx + 1}`)}" placeholder="key" style="padding:0.28rem 0.45rem;font-size:0.72rem;">
                <select class="inp ins-tc-type" style="padding:0.28rem 0.45rem;font-size:0.74rem;">
                  <option value="text" ${col.type === "text" ? "selected" : ""}>Text</option>
                  <option value="number" ${col.type === "number" ? "selected" : ""}>Number</option>
                  <option value="date" ${col.type === "date" ? "selected" : ""}>Date</option>
                  <option value="select" ${col.type === "select" ? "selected" : ""}>Dropdown</option>
                </select>
              </div>
              ${col.type === "select" ? `<input type="text" class="inp ins-tc-opts" value="${esc(Array.isArray(col.options) ? col.options.join(", ") : col.options || "")}" placeholder="Dropdown options (comma separated)" style="padding:0.28rem 0.45rem;font-size:0.72rem;">` : ""}
              ${col.type === "number" ? `<label class="check-opt" style="font-size:0.72rem;"><input type="checkbox" class="ins-tc-sum" ${col.sum ? "checked" : ""}> <span>Auto-Sum Column (Σ) &amp; expose to KPI Formulas</span></label>` : ""}
            </div>`).join("")}
        </div>
      </div>`;
  } else if (f.type !== "section" && f.type !== "signature") {
    specificHtml = `
      <div>
        <label class="lbl" for="ins-placeholder">Placeholder Text</label>
        <input type="text" id="ins-placeholder" class="inp" value="${esc(f.placeholder || "")}" placeholder="Optional input hint...">
      </div>`;
  }

  root.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:0.75rem;">
      <div style="display:flex;align-items:center;justify-content:space-between;">
        <span class="tag tag-accent">${esc(f.type.toUpperCase())}</span>
        <span class="font-mono" style="font-size:0.7rem;color:var(--dim);">Element #${selectedIndex + 1}</span>
      </div>

      <div>
        <label class="lbl req" for="ins-label">Question / Element Label</label>
        <input type="text" id="ins-label" class="inp" value="${esc(f.label)}">
      </div>

      <div>
        <label class="lbl req" for="ins-key">Variable Key (Used in Formulas &amp; Exports)</label>
        <input type="text" id="ins-key" class="inp font-mono" value="${esc(f.key)}">
      </div>

      <div>
        <label class="lbl" for="ins-help">Helper Instructions (Optional)</label>
        <input type="text" id="ins-help" class="inp" value="${esc(f.helpText || "")}" placeholder="Guidance shown below field">
      </div>

      ${f.type !== "section" ? `
        <label class="check-opt">
          <input type="checkbox" id="ins-req" ${f.required ? "checked" : ""}>
          <span>Mandatory Field (Required before submission)</span>
        </label>` : ""}

      ${specificHtml}

      <div class="card-sub" style="padding:0.7rem;display:flex;flex-direction:column;gap:0.5rem;">
        <div class="lbl" style="margin:0;color:var(--violet);">Conditional Visibility Logic</div>
        <select id="ins-cond-key" class="inp" style="font-size:0.76rem;">
          <option value="">Always Visible (No Condition)</option>
          ${otherFields.map((of) => `<option value="${esc(of.key)}" ${f.condition?.fieldKey === of.key ? "selected" : ""}>Show when [${esc(of.key)}] (${esc(of.label.slice(0, 26))})</option>`).join("")}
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

  getEl("ins-label").addEventListener("input", (e) => {
    f.label = e.target.value;
    renderCanvas();
    renderFormulasEditor();
  });

  getEl("ins-key").addEventListener("change", (e) => {
    f.key = uniqueFieldKey(e.target.value || "field", selectedIndex);
    e.target.value = f.key;
    renderCanvas();
    renderFormulasEditor();
  });

  getEl("ins-help").addEventListener("input", (e) => {
    f.helpText = e.target.value;
    renderCanvas();
  });

  getEl("ins-req")?.addEventListener("change", (e) => {
    f.required = e.target.checked;
    renderCanvas();
  });

  getEl("ins-placeholder")?.addEventListener("input", (e) => {
    f.placeholder = e.target.value;
    renderCanvas();
  });

  getEl("ins-options")?.addEventListener("input", (e) => {
    f.options = e.target.value.split("\n").map((s) => s.trim()).filter(Boolean);
    renderCanvas();
  });

  getEl("ins-m-rows")?.addEventListener("input", (e) => {
    f.rows = e.target.value.split("\n").map((s) => s.trim()).filter(Boolean);
    renderCanvas();
  });

  getEl("ins-m-cols")?.addEventListener("input", (e) => {
    f.columns = e.target.value.split("\n").map((s) => s.trim()).filter(Boolean);
    renderCanvas();
  });

  getEl("ins-m-scores")?.addEventListener("input", (e) => {
    const arr = e.target.value.split(",").map((s) => parseFloat(s.trim())).filter((n) => Number.isFinite(n));
    f.scores = arr;
  });

  getEl("ins-m-multi")?.addEventListener("change", (e) => {
    f.multiSelect = e.target.checked;
    renderCanvas();
    renderFormulasEditor();
  });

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
    card.querySelector(".ins-tc-label")?.addEventListener("input", (e) => {
      col.label = e.target.value;
      renderCanvas();
      renderFormulasEditor();
    });
    card.querySelector(".ins-tc-key")?.addEventListener("change", (e) => {
      col.key = slugify(e.target.value || `col_${cIdx + 1}`).replace(/-/g, "_");
      e.target.value = col.key;
      renderCanvas();
      renderFormulasEditor();
    });
    card.querySelector(".ins-tc-type")?.addEventListener("change", (e) => {
      col.type = e.target.value;
      if (col.type === "select" && (!col.options || !col.options.length)) col.options = ["Option A", "Option B"];
      if (col.type === "number" && col.sum === undefined) col.sum = true;
      renderCanvas();
      renderInspector();
      renderFormulasEditor();
    });
    card.querySelector(".ins-tc-opts")?.addEventListener("input", (e) => {
      col.options = e.target.value.split(",").map((s) => s.trim()).filter(Boolean);
    });
    card.querySelector(".ins-tc-sum")?.addEventListener("change", (e) => {
      col.sum = e.target.checked;
      renderCanvas();
      renderFormulasEditor();
    });
    card.querySelector(".ins-tc-del")?.addEventListener("click", () => {
      f.columns.splice(cIdx, 1);
      renderCanvas();
      renderInspector();
      renderFormulasEditor();
    });
  });

  const syncCondition = () => {
    const ck = getEl("ins-cond-key").value;
    getEl("ins-cond-details").classList.toggle("hidden", !ck);
    if (!ck) {
      f.condition = null;
    } else {
      f.condition = {
        fieldKey: ck,
        operator: getEl("ins-cond-op").value || "equals",
        value: getEl("ins-cond-val").value || ""
      };
    }
    renderCanvas();
  };

  getEl("ins-cond-key").addEventListener("change", syncCondition);
  getEl("ins-cond-op").addEventListener("change", syncCondition);
  getEl("ins-cond-val").addEventListener("input", syncCondition);
}

function renderFormulasEditor() {
  const root = getEl("fe-formulas-list");
  const chipsRoot = getEl("fe-formula-tokens");
  if (!root || !chipsRoot) return;

  const tokens = getFormulaVariableTokens();
  chipsRoot.innerHTML = tokens.length
    ? tokens.map((t) => `<button type="button" class="tag tag-accent font-mono" style="cursor:pointer;border:none;" data-insert-token="${esc(t.token)}" title="${esc(t.label)}">${esc(t.token)}</button>`).join("")
    : `<span class="hint">Add Number, Likert Matrix, or Numeric Table columns to unlock formula variables.</span>`;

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
    root.innerHTML = `<div class="hint">No KPI formulas configured. Click "+ Add KPI Formula" to compute percentages, rates, or averages automatically.</div>`;
    return;
  }

  root.innerHTML = draft.formulas.map((fm, idx) => `
    <div class="card-sub" style="padding:0.65rem;display:grid;grid-template-columns:1fr 1.4fr 0.7fr auto;gap:0.45rem;align-items:end;" data-fm-idx="${idx}">
      <div>
        <label class="lbl">KPI Label</label>
        <input type="text" class="inp fe-fm-lbl" value="${esc(fm.label || "")}" placeholder="e.g. Compliance Rate (%)">
      </div>
      <div>
        <label class="lbl">Safe Arithmetic Expression</label>
        <input type="text" class="inp font-mono fe-fm-expr" value="${esc(fm.expr || "")}" placeholder="([numerator]/[denominator])*100">
      </div>
      <div>
        <label class="lbl">Benchmark</label>
        <input type="text" class="inp fe-fm-std" value="${esc(fm.benchmark || "")}" placeholder="e.g. ≥ 85%">
      </div>
      <button type="button" class="btn btn-danger btn-xs fe-fm-del" style="height:2.1rem;">✕</button>
    </div>`).join("");

  root.querySelectorAll("[data-fm-idx]").forEach((row) => {
    const idx = Number(row.dataset.fmIdx);
    row.querySelector(".fe-fm-lbl").addEventListener("input", (e) => { draft.formulas[idx].label = e.target.value; });
    row.querySelector(".fe-fm-expr").addEventListener("input", (e) => { draft.formulas[idx].expr = e.target.value; });
    row.querySelector(".fe-fm-std").addEventListener("input", (e) => { draft.formulas[idx].benchmark = e.target.value; });
    row.querySelector(".fe-fm-del").addEventListener("click", () => {
      draft.formulas.splice(idx, 1);
      renderFormulasEditor();
    });
  });
}

function openLiveTestbed() {
  if (!draft.fields.length) {
    showToast("Add at least one element to test the form.", "warn");
    return;
  }
  previewSigPads = {};
  getEl("fe-preview-title").textContent = draft.name || "Untitled Surveillance Form";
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
        <div class="matrix-wrap">
          <table class="matrix-tbl">
            <thead><tr><th>Statement</th>${(f.columns || []).map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
            <tbody>
              ${(f.rows || []).map((rLbl, rIdx) => `
                <tr>
                  <td>${esc(rLbl)}</td>
                  ${(f.columns || []).map((cLbl, cIdx) => {
                    const sc = Array.isArray(f.scores) && f.scores[cIdx] !== undefined ? f.scores[cIdx] : "";
                    return `<td><input type="${inpType}" class="pv-m-inp" name="pvm_${esc(f.key)}_${rIdx}" data-key="${esc(f.key)}" data-score="${esc(sc)}" value="${esc(cLbl)}"></td>`;
                  }).join("")}
                </tr>`).join("")}
            </tbody>
          </table>
        </div>`;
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
        <div class="dyn-table-wrap">
          <table class="edit-tbl">
            <thead><tr>${cols.map((c) => `<th>${esc(c.label || c.key)}</th>`).join("")}<th style="width:2rem;"></th></tr></thead>
            <tbody class="pv-dt-body" data-key="${esc(f.key)}"></tbody>
            <tfoot class="dyn-table-foot hidden"></tfoot>
          </table>
        </div>`;
      const tb = wrap.querySelector(".pv-dt-body");
      const tf = wrap.querySelector("tfoot");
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

    if (f.type === "textarea") {
      wrap.innerHTML = `<label class="lbl ${req}">${esc(f.label)}</label><textarea class="inp pv-inp" data-key="${esc(f.key)}" rows="2" placeholder="${esc(f.placeholder || "")}"></textarea>`;
    } else if (f.type === "select") {
      wrap.innerHTML = `<label class="lbl ${req}">${esc(f.label)}</label><select class="inp pv-inp" data-key="${esc(f.key)}"><option value="">— Select —</option>${(f.options || []).map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}</select>`;
    } else if (f.type === "radio") {
      wrap.innerHTML = `<label class="lbl ${req}">${esc(f.label)}</label><div class="radio-inline">${(f.options || []).map((o) => `<label class="radio-opt"><input type="radio" class="pv-rad" name="pvr_${esc(f.key)}" data-key="${esc(f.key)}" value="${esc(o)}"> <span>${esc(o)}</span></label>`).join("")}</div>`;
    } else if (f.type === "checkbox") {
      wrap.innerHTML = `<label class="lbl ${req}">${esc(f.label)}</label><div class="check-grid">${(f.options || []).map((o) => `<label class="check-opt"><input type="checkbox" class="pv-chk" data-key="${esc(f.key)}" value="${esc(o)}"> <span>${esc(o)}</span></label>`).join("")}</div>`;
    } else {
      const itype = f.type === "number" ? "number" : f.type === "date" ? "date" : f.type === "time" ? "time" : "text";
      wrap.innerHTML = `<label class="lbl ${req}">${esc(f.label)}</label><input type="${itype}" step="any" class="inp pv-inp" data-key="${esc(f.key)}" placeholder="${esc(f.placeholder || "")}">`;
    }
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
      let sum = 0;
      let cnt = 0;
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
        if (hasSum) {
          tf.innerHTML = `<tr>${cols.map((c, ci) => c.type === "number" && c.sum ? `<td class="font-mono" style="padding:0.4rem;">Σ ${(sums[c.key || `c${ci}`] || 0).toFixed(2).replace(/\.00$/, "")}</td>` : `<td style="padding:0.4rem;">${ci === 0 ? "TOTAL" : ""}</td>`).join("")}<td></td></tr>`;
        }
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
    return `
      <div class="alert warn" style="justify-content:space-between;align-items:center;">
        <span><strong>${esc(fm.label || "KPI")}:</strong> <span class="font-mono" style="font-weight:800;font-size:1rem;">${res === null ? "—" : res.toFixed(2)}</span></span>
        ${fm.benchmark ? `<span class="tag tag-brass">Target: ${esc(fm.benchmark)}</span>` : ""}
      </div>`;
  }).join("");
}

async function handlePublishForm() {
  draft.name = sanitizeText(getEl("fe-name").value, 160);
  draft.description = sanitizeText(getEl("fe-desc").value, 600);
  draft.program = getEl("fe-program").value;
  draft.isPublic = !!getEl("fe-public").checked;
  draft.active = !!getEl("fe-active").checked;

  if (!draft.name) {
    showToast("Enter an instrument name before publishing.", "warn");
    return;
  }
  if (!draft.fields.length) {
    showToast("Add at least one form element before publishing.", "warn");
    return;
  }

  const btn = getEl("fe-btn-publish");
  btn.disabled = true;
  btn.textContent = "Publishing...";

  try {
    const saved = await saveFormDefinition(draft, user);
    draft = JSON.parse(JSON.stringify(saved));
    await refreshPublishedForms();
    syncMetaInputsFromDraft();
    showToast(`Instrument "${saved.name}" published to cloud successfully.`, "ok");
  } catch (err) {
    showToast(err?.message || "Failed to publish form definition.", "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Publish Instrument";
  }
}

async function refreshPublishedForms() {
  publishedForms = await listFormDefinitions(false);
  renderSidebarCustomForms(publishedForms);
  renderPublishedLibrary();
}

function renderPublishedLibrary() {
  const tbody = getEl("fe-lib-tbody");
  const pill = getEl("fe-lib-count");
  if (pill) pill.textContent = `${publishedForms.length} Published`;
  if (!tbody) return;

  if (!publishedForms.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">No custom surveillance instruments published yet. Use the Studio tab to build and publish one.</td></tr>`;
    return;
  }

  tbody.innerHTML = publishedForms.map((f) => {
    const hasMatrix = (f.fields || []).some((x) => x.type === "matrix");
    const hasTable = (f.fields || []).some((x) => x.type === "table");
    return `
      <tr>
        <td>
          <div style="font-weight:800;">${esc(f.name)}</div>
          <div class="hint" style="margin:0;">${esc(f.description || f.id)}</div>
        </td>
        <td>
          <div style="font-weight:600;font-size:0.78rem;">${esc(f.program)}</div>
          <div style="display:flex;gap:0.25rem;flex-wrap:wrap;margin-top:0.2rem;">
            <span class="tag tag-neutral">${(f.fields || []).length} fields</span>
            ${hasMatrix ? `<span class="tag tag-brass">Matrix</span>` : ""}
            ${hasTable ? `<span class="tag tag-violet">Table</span>` : ""}
            ${f.isPublic ? `<span class="tag tag-emerald">Public</span>` : ""}
          </div>
        </td>
        <td style="font-size:0.74rem;">${(f.stages || []).map((s) => TIER_LABEL[s] || s).join(" → ")}</td>
        <td><span class="tag ${f.active !== false ? "tag-emerald" : "tag-neutral"}">${f.active !== false ? "Active" : "Archived"}</span></td>
        <td style="font-size:0.74rem;color:var(--muted);">${esc(formatDateTime(f.updatedAt))}</td>
        <td class="text-right" style="white-space:nowrap;">
          <a href="./index.html#custom:${encodeURIComponent(f.id)}" class="btn btn-primary btn-xs">Open Form</a>
          ${f.isPublic ? `<a href="./public-form.html?formId=${encodeURIComponent(f.id)}" target="_blank" rel="noopener" class="btn btn-ok btn-xs">Public ↗</a>` : ""}
          <button type="button" class="btn btn-xs" data-lib-edit="${esc(f.id)}">Edit</button>
          <button type="button" class="btn btn-xs" data-lib-tpl="${esc(f.id)}">.xlsx</button>
          ${user.role === "HQ" ? `<button type="button" class="btn btn-danger btn-xs" data-lib-del="${esc(f.id)}">Delete</button>` : ""}
        </td>
      </tr>`;
  }).join("");

  tbody.querySelectorAll("[data-lib-edit]").forEach((b) => {
    b.addEventListener("click", () => {
      const target = publishedForms.find((x) => x.id === b.dataset.libEdit);
      if (!target) return;
      draft = JSON.parse(JSON.stringify(target));
      if (!Array.isArray(draft.formulas)) draft.formulas = [];
      selectedIndex = draft.fields.length ? 0 : -1;
      syncMetaInputsFromDraft();
      renderCanvas();
      renderInspector();
      setStudioTab("studio");
      showToast(`Loaded "${target.name}" into studio.`, "info");
    });
  });

  tbody.querySelectorAll("[data-lib-tpl]").forEach((b) => {
    b.addEventListener("click", () => {
      const target = publishedForms.find((x) => x.id === b.dataset.libTpl);
      if (!target) return;
      try {
        downloadCustomFormTemplate(target);
        showToast("Excel template downloaded.", "ok");
      } catch (err) {
        showToast(err?.message || "Template download failed.", "err");
      }
    });
  });

  tbody.querySelectorAll("[data-lib-del]").forEach((b) => {
    b.addEventListener("click", () => {
      pendingDeleteId = b.dataset.libDel;
      const target = publishedForms.find((x) => x.id === pendingDeleteId);
      getEl("fe-del-name").textContent = target?.name || pendingDeleteId;
      openModal("modal-fe-delete");
    });
  });
}

function setStudioTab(tab) {
  document.querySelectorAll("[data-fe-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.feTab === tab);
  });
  getEl("fe-pane-studio").classList.toggle("active", tab === "studio");
  getEl("fe-pane-library").classList.toggle("active", tab === "library");
}

function loadPreset(key) {
  const src = PRESETS[key];
  if (!src) return;
  draft = JSON.parse(JSON.stringify({ ...createEmptyDraft(), ...src }));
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

export async function initFormEngine(activeUser) {
  user = activeUser;
  draft = createEmptyDraft();

  getEl("fe-program").innerHTML = PROGRAMS.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");

  document.querySelectorAll("[data-fe-tab]").forEach((b) => {
    b.addEventListener("click", () => setStudioTab(b.dataset.feTab));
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
    showToast("Started a new blank form.", "info");
  });

  getEl("fe-btn-preview").addEventListener("click", openLiveTestbed);
  getEl("fe-btn-publish").addEventListener("click", handlePublishForm);

  getEl("fe-btn-close-preview").addEventListener("click", () => closeModal("modal-fe-preview"));
  getEl("fe-btn-done-preview").addEventListener("click", () => closeModal("modal-fe-preview"));
  getEl("modal-fe-preview").addEventListener("click", (e) => {
    if (e.target.id === "modal-fe-preview") closeModal("modal-fe-preview");
  });

  getEl("fe-btn-cancel-del").addEventListener("click", () => closeModal("modal-fe-delete"));
  getEl("fe-btn-close-del").addEventListener("click", () => closeModal("modal-fe-delete"));
  getEl("fe-btn-confirm-del").addEventListener("click", async () => {
    if (!pendingDeleteId) return;
    try {
      await deleteFormDefinition(pendingDeleteId, user);
      if (draft.id === pendingDeleteId) {
        draft = createEmptyDraft();
        selectedIndex = -1;
        syncMetaInputsFromDraft();
        renderCanvas();
        renderInspector();
      }
      pendingDeleteId = null;
      closeModal("modal-fe-delete");
      await refreshPublishedForms();
      showToast("Form definition deleted.", "ok");
    } catch (err) {
      showToast(err?.message || "Delete failed.", "err");
    }
  });

  renderPalette();
  loadPreset("ipc_audit");
  await refreshPublishedForms();
}
