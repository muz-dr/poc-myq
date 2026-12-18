import {
  listRecords,
  listPublicSubmissions,
  listMdroDenominators,
  listFormDefinitions,
  listFacilities,
  getUserDashboardLayout,
  saveUserDashboardLayout,
  writeAuditLog
} from "../api/db.js";
import {
  esc,
  getCurrentStage,
  TIER_LABEL,
  getMaskedField
} from "../api/security.js";
import {
  toCsv,
  downloadCsv,
  buildIrSummaryRows,
  buildRcaSummaryRows,
  buildRcaActionRows,
  exportMdroWorkbook,
  exportPsBatchBundle,
  parseLegacyUpload
} from "../api/integrations.js";
import {
  STATES,
  IR_DATA,
  RCA_DATA,
  MDRO_DATA
} from "./master-data.js";
import {
  showToast,
  openModal,
  closeModal,
  printHtmlSheet,
  buildOfficialPrintHeader,
  formatDateTime
} from "./auth-guard.js";

const PALETTE = [
  "#1fb8c4", "#ef5a68", "#e0ad48", "#2cc788", "#9b7bf7",
  "#38bdf8", "#fb923c", "#f472b6", "#34d399", "#a3e635"
];

const WIDGET_CATALOG = [
  { id: "ir_outcome", title: "IR 3.0 — Outcome Severity", group: "IR & RCA²", defaultSpan: 6, kind: "chart" },
  { id: "ir_category", title: "IR 3.0 — Top Incident Categories", group: "IR & RCA²", defaultSpan: 6, kind: "chart" },
  { id: "ir_trend", title: "IR 3.0 — Monthly Incident Trend", group: "IR & RCA²", defaultSpan: 8, kind: "chart" },
  { id: "ir_type", title: "IR 3.0 — Actual vs Near Miss", group: "IR & RCA²", defaultSpan: 4, kind: "chart" },
  { id: "ir_dept", title: "IR 3.0 — Incidents by Department", group: "IR & RCA²", defaultSpan: 6, kind: "chart" },
  { id: "ir_state", title: "IR 3.0 — Incidents by State", group: "IR & RCA²", defaultSpan: 6, kind: "chart" },
  { id: "rca_cf", title: "RCA² — Contributing Factors (London Protocol)", group: "IR & RCA²", defaultSpan: 6, kind: "chart" },
  { id: "rca_root", title: "RCA² — Identified Root Causes by Category", group: "IR & RCA²", defaultSpan: 6, kind: "chart" },
  { id: "rca_action_hier", title: "RCA² — Action Plan Hierarchy", group: "IR & RCA²", defaultSpan: 4, kind: "chart" },
  { id: "rca_action_status", title: "RCA² — Action Plan Status Tracker", group: "IR & RCA²", defaultSpan: 8, kind: "chart" },
  { id: "mdro_rates", title: "MDRO 2.0 — HA Rate per 100 Admissions", group: "MDRO 2.0", defaultSpan: 6, kind: "chart" },
  { id: "mdro_trend", title: "MDRO 2.0 — Monthly HA-MDRO Trend", group: "MDRO 2.0", defaultSpan: 6, kind: "chart" },
  { id: "mdro_bsi_mortality", title: "MDRO 2.0 — HA-BSI 1-Month Outcomes", group: "MDRO 2.0", defaultSpan: 6, kind: "chart" },
  { id: "mdro_heatmap", title: "MDRO 2.0 — Department × Organism Heatmap", group: "MDRO 2.0", defaultSpan: 6, kind: "html" },
  { id: "mypsq_radar", title: "MyPSQ — Patient Satisfaction Radar (Q1–Q7)", group: "MyPSQ Public", defaultSpan: 6, kind: "chart" },
  { id: "mypsq_infra", title: "MyPSQ — Infrastructure Feedback Tags", group: "MyPSQ Public", defaultSpan: 6, kind: "chart" }
];

const DEFAULT_WIDGETS = [
  { uid: "w-ir-outcome", type: "ir_outcome", span: 6 },
  { uid: "w-mdro-rates", type: "mdro_rates", span: 6 },
  { uid: "w-ir-trend", type: "ir_trend", span: 8 },
  { uid: "w-rca-hier", type: "rca_action_hier", span: 4 },
  { uid: "w-mypsq-radar", type: "mypsq_radar", span: 6 },
  { uid: "w-mdro-hm", type: "mdro_heatmap", span: 6 }
];

const state = {
  user: null,
  facilities: [],
  records: [],
  overlayRecords: [],
  publicSubs: [],
  denominators: [],
  forms: [],
  widgets: JSON.parse(JSON.stringify(DEFAULT_WIDGETS)),
  charts: {},
  filteredExplorer: [],
  filters: {
    dateFrom: "",
    dateTo: "",
    state: "",
    facilityId: ""
  }
};

function getEl(id) {
  return document.getElementById(id);
}

function gv(id) {
  return getEl(id)?.value || "";
}

function getAllRecords() {
  return [...state.records, ...state.overlayRecords];
}

function inDateRange(dateStr) {
  const dt = String(dateStr || "").slice(0, 10);
  if (!dt) return !state.filters.dateFrom && !state.filters.dateTo;
  if (state.filters.dateFrom && dt < state.filters.dateFrom) return false;
  if (state.filters.dateTo && dt > state.filters.dateTo) return false;
  return true;
}

function getFilteredRecords() {
  return getAllRecords().filter((r) => {
    if (state.filters.state && r.state !== state.filters.state) return false;
    if (state.filters.facilityId && r.facilityId !== state.filters.facilityId) return false;
    if (!inDateRange(r.date || r.createdAt)) return false;
    return true;
  });
}

function getFilteredPublicSubs() {
  return state.publicSubs.filter((s) => {
    if (state.filters.state && s.state !== state.filters.state) return false;
    if (state.filters.facilityId && s.facilityId !== state.filters.facilityId) return false;
    if (!inDateRange(s.submittedAt)) return false;
    return true;
  });
}

function getFilteredDenominators() {
  return state.denominators.filter((d) => {
    if (state.filters.state && d.state !== state.filters.state) return false;
    if (state.filters.facilityId && d.facilityId !== state.filters.facilityId) return false;
    if (state.filters.dateFrom) {
      const ym = `${d.year}-${String(d.month).padStart(2, "0")}`;
      if (ym < state.filters.dateFrom.slice(0, 7)) return false;
    }
    if (state.filters.dateTo) {
      const ym = `${d.year}-${String(d.month).padStart(2, "0")}`;
      if (ym > state.filters.dateTo.slice(0, 7)) return false;
    }
    return true;
  });
}

function getThemeColors() {
  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  return {
    text: isLight ? "#334155" : "#a6bac9",
    grid: isLight ? "rgba(148,163,184,0.35)" : "rgba(55,81,102,0.45)",
    tooltipBg: isLight ? "#ffffff" : "#121c24",
    tooltipTitle: isLight ? "#0f172a" : "#f1f5f9",
    tooltipBorder: isLight ? "#cbd5e1" : "#375166"
  };
}

function destroyChart(id) {
  if (state.charts[id]) {
    state.charts[id].destroy();
    delete state.charts[id];
  }
}

function destroyAllCharts() {
  Object.keys(state.charts).forEach(destroyChart);
}

function renderChart(canvasId, type, labels, datasets, extraOpts = {}) {
  destroyChart(canvasId);
  if (typeof window.Chart === "undefined") return;
  const ctx = getEl(canvasId)?.getContext("2d");
  if (!ctx) return;
  const tc = getThemeColors();
  const isRadial = type === "doughnut" || type === "pie" || type === "polarArea";
  const isRadar = type === "radar";

  const baseScales = isRadial
    ? {}
    : isRadar
      ? {
          r: {
            beginAtZero: true,
            min: 0,
            max: 5,
            ticks: { stepSize: 1, color: tc.text, backdropColor: "transparent", font: { size: 10 } },
            grid: { color: tc.grid },
            angleLines: { color: tc.grid },
            pointLabels: { color: tc.text, font: { size: 11, weight: "700" } }
          }
        }
      : {
          x: {
            stacked: !!extraOpts.stacked,
            ticks: { color: tc.text, font: { size: 10 } },
            grid: { color: tc.grid }
          },
          y: {
            stacked: !!extraOpts.stacked,
            beginAtZero: true,
            ticks: { color: tc.text, font: { size: 10 }, precision: extraOpts.floatY ? 2 : 0 },
            grid: { color: tc.grid }
          }
        };

  state.charts[canvasId] = new window.Chart(ctx, {
    type,
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis: extraOpts.indexAxis || "x",
      cutout: type === "doughnut" ? "58%" : undefined,
      plugins: {
        legend: {
          display: extraOpts.showLegend !== undefined ? extraOpts.showLegend : (isRadial || datasets.length > 1),
          position: isRadial ? "right" : "top",
          labels: { color: tc.text, font: { size: 11, family: "DM Sans" }, boxWidth: 12, padding: 10 }
        },
        tooltip: {
          backgroundColor: tc.tooltipBg,
          titleColor: tc.tooltipTitle,
          bodyColor: tc.text,
          borderColor: tc.tooltipBorder,
          borderWidth: 1,
          padding: 10,
          cornerRadius: 6
        }
      },
      scales: baseScales
    }
  });
}

function computeAnalyticsSnapshot() {
  const recs = getFilteredRecords();
  const subs = getFilteredPublicSubs();
  const denoms = getFilteredDenominators();

  const irs = recs.filter((r) => r.module === "IR");
  const rcas = recs.filter((r) => r.module === "RCA");
  const mdros = recs.filter((r) => r.module === "MDRO");
  const customs = recs.filter((r) => r.module === "CUSTOM");
  const mypsq = subs.filter((s) => s.formType === "MYPSQ");

  const irRefs = new Set(irs.map((r) => r.ref).filter(Boolean));
  const rcaIrRefs = new Set(rcas.map((r) => r.data?.irRefNo || r.linkedRef).filter(Boolean));
  const linkedCount = rcas.filter((r) => {
    const ref = r.data?.irRefNo || r.linkedRef;
    return ref && irRefs.has(ref);
  }).length;
  const severeIrs = irs.filter((r) => r.data?.outcome === "Severe" || r.data?.outcome === "Death");
  const pendingRca = severeIrs.filter((r) => !rcaIrRefs.has(r.ref)).length;
  const nearMiss = irs.filter((r) => r.data?.incidentType === "Near Miss").length;

  const haMdro = mdros.filter((r) => (r.data?.hcai || "").startsWith("HA") && r.data?.isolateStatus !== "Contaminant");
  const haBsi = haMdro.filter((r) => r.data?.isolateStatus === "Infection" && r.data?.infectionType === "BSI");
  const totalAdm = denoms.reduce((s, d) => s + (Number(d.admissions) || 0), 0);
  const totalPtDays = denoms.reduce((s, d) => s + (Number(d.patientDays) || 0), 0);
  const haRate100 = totalAdm > 0 ? ((haMdro.length / totalAdm) * 100).toFixed(2) : "0.00";
  const haRate1000 = totalPtDays > 0 ? ((haMdro.length / totalPtDays) * 1000).toFixed(2) : "0.00";

  let psqTotal = 0;
  let psqCount = 0;
  const psqMeans = [0, 0, 0, 0, 0, 0, 0];
  const psqCounts = [0, 0, 0, 0, 0, 0, 0];
  mypsq.forEach((s) => {
    const p = s.payload || {};
    for (let i = 1; i <= 7; i++) {
      const v = Number(p[`q${i}`]);
      if (v >= 1 && v <= 5) {
        psqMeans[i - 1] += v;
        psqCounts[i - 1] += 1;
        psqTotal += v;
        psqCount += 1;
      }
    }
  });
  const psqAvg = psqCount > 0 ? (psqTotal / psqCount).toFixed(2) : "0.00";
  const psqPct = psqCount > 0 ? Math.round((psqTotal / (psqCount * 5)) * 100) : 0;

  return {
    recs, subs, denoms, irs, rcas, mdros, customs, mypsq,
    irRefs, rcaIrRefs, linkedCount, severeIrs, pendingRca, nearMiss,
    haMdro, haBsi, totalAdm, totalPtDays, haRate100, haRate1000,
    psqAvg, psqPct,
    psqDomainMeans: psqMeans.map((sum, i) => (psqCounts[i] ? Number((sum / psqCounts[i]).toFixed(2)) : 0))
  };
}

function renderKpiStrip(snap) {
  const root = getEl("an-kpi-grid");
  if (!root) return;
  root.innerHTML = [
    ["Incident Reports (IR 3.0)", snap.irs.length, `${snap.severeIrs.length} Severe/Death · ${snap.nearMiss} Near Miss`, "crimson"],
    ["RCA² Investigations", snap.rcas.length, `${snap.linkedCount} linked · ${snap.pendingRca} Severe pending RCA`, "brass"],
    ["HA-MDRO Surveillance", snap.haMdro.length, `${snap.haRate100}/100 Adm · ${snap.haBsi.length} HA-BSI`, ""],
    ["MyPSQ Patient Satisfaction", `${snap.psqPct}%`, `Mean ${snap.psqAvg}/5.00 (${snap.mypsq.length} surveys)`, "emerald"],
    ["Custom Instruments", snap.customs.length, `${state.forms.length} published form(s)`, "violet"],
    ["Total Scoped Submissions", snap.recs.length + snap.subs.length, state.overlayRecords.length ? `Includes ${state.overlayRecords.length} local batch file(s)` : "Live cloud sync", ""]
  ].map(([lbl, val, sub, cls]) => `
    <div class="kpi-card ${cls}">
      <div class="kpi-label">${esc(lbl)}</div>
      <div class="kpi-val">${esc(val)}</div>
      <div class="kpi-sub">${esc(sub)}</div>
    </div>`).join("");
}

function getWidgetTitle(w) {
  if (w.type === "custom_bi") return w.title || "Custom BI Chart";
  return WIDGET_CATALOG.find((c) => c.id === w.type)?.title || w.type;
}

function getWidgetKind(w) {
  if (w.type === "custom_bi") return "chart";
  return WIDGET_CATALOG.find((c) => c.id === w.type)?.kind || "chart";
}

function renderWidgetsGrid(snap) {
  destroyAllCharts();
  const grid = getEl("an-widget-grid");
  if (!grid) return;

  if (!state.widgets.length) {
    grid.innerHTML = `
      <div class="card card-pad w-span-12 empty-state">
        No widgets pinned to your dashboard. Click <strong>"+ Add Widget"</strong> or build a chart in <strong>Self-Service BI</strong>.
      </div>`;
    return;
  }

  grid.innerHTML = state.widgets.map((w, idx) => {
    const span = [4, 6, 8, 12].includes(w.span) ? w.span : 6;
    const kind = getWidgetKind(w);
    const bodyHtml = kind === "html"
      ? `<div id="wb-${esc(w.uid)}" class="tbl-wrap"></div>`
      : `<div class="chart-box"><canvas id="wc-${esc(w.uid)}"></canvas></div>`;

    return `
      <div class="widget-card w-span-${span}" data-w-idx="${idx}">
        <div class="widget-head">
          <span class="widget-title">${esc(getWidgetTitle(w))}</span>
          <div class="widget-tools">
            <button type="button" class="btn btn-xs btn-ghost" data-w-left="${idx}" ${idx === 0 ? "disabled" : ""} title="Move Left">←</button>
            <button type="button" class="btn btn-xs btn-ghost" data-w-right="${idx}" ${idx === state.widgets.length - 1 ? "disabled" : ""} title="Move Right">→</button>
            <button type="button" class="btn btn-xs btn-ghost" data-w-resize="${idx}" title="Cycle Width">${span === 12 ? "Full" : span === 8 ? "2/3" : span === 6 ? "1/2" : "1/3"}</button>
            <button type="button" class="btn btn-xs btn-ghost" data-w-del="${idx}" style="color:var(--crimson);" title="Remove Widget">✕</button>
          </div>
        </div>
        <div class="widget-body">${bodyHtml}</div>
      </div>`;
  }).join("");

  grid.querySelectorAll("[data-w-left]").forEach((b) => {
    b.addEventListener("click", () => {
      const i = Number(b.dataset.wLeft);
      if (i <= 0) return;
      [state.widgets[i - 1], state.widgets[i]] = [state.widgets[i], state.widgets[i - 1]];
      renderWidgetsGrid(computeAnalyticsSnapshot());
    });
  });

  grid.querySelectorAll("[data-w-right]").forEach((b) => {
    b.addEventListener("click", () => {
      const i = Number(b.dataset.wRight);
      if (i >= state.widgets.length - 1) return;
      [state.widgets[i + 1], state.widgets[i]] = [state.widgets[i], state.widgets[i + 1]];
      renderWidgetsGrid(computeAnalyticsSnapshot());
    });
  });

  grid.querySelectorAll("[data-w-resize]").forEach((b) => {
    b.addEventListener("click", () => {
      const i = Number(b.dataset.wResize);
      const sizes = [4, 6, 8, 12];
      const next = sizes[(sizes.indexOf(state.widgets[i].span) + 1) % sizes.length];
      state.widgets[i].span = next;
      renderWidgetsGrid(computeAnalyticsSnapshot());
    });
  });

  grid.querySelectorAll("[data-w-del]").forEach((b) => {
    b.addEventListener("click", () => {
      state.widgets.splice(Number(b.dataset.wDel), 1);
      renderWidgetsGrid(computeAnalyticsSnapshot());
    });
  });

  state.widgets.forEach((w) => {
    populateWidgetContent(w, snap);
  });
}

function populateWidgetContent(w, snap) {
  const cid = `wc-${w.uid}`;

  if (w.type === "ir_outcome") {
    const map = { None: 0, Mild: 0, Moderate: 0, Severe: 0, Death: 0, "Cannot be determined": 0 };
    snap.irs.forEach((r) => {
      const oc = r.data?.outcome || "None";
      if (map[oc] !== undefined) map[oc]++;
    });
    const labels = Object.keys(map);
    const colors = ["#2cc788", "#38bdf8", "#e0ad48", "#ef5a68", "#991b1b", "#9b7bf7"];
    renderChart(cid, "doughnut", labels, [{ data: labels.map((l) => map[l]), backgroundColor: colors, borderWidth: 0 }]);
    return;
  }

  if (w.type === "ir_category") {
    const counts = {};
    snap.irs.forEach((r) => {
      const cats = r.data?.categories || {};
      IR_DATA.CATEGORIES.forEach((c) => {
        if (cats[c.key]) {
          const lbl = c.key === "xiv" && cats.xivText ? cats.xivText : c.label;
          const short = lbl.length > 34 ? lbl.slice(0, 32) + "…" : lbl;
          counts[short] = (counts[short] || 0) + 1;
        }
      });
    });
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8);
    renderChart(cid, "bar", sorted.length ? sorted.map(([k]) => k) : ["No data"], [{
      label: "Cases",
      data: sorted.length ? sorted.map(([, v]) => v) : [0],
      backgroundColor: "#1fb8c4cc",
      borderRadius: 4
    }], { indexAxis: "y", showLegend: false });
    return;
  }

  if (w.type === "ir_dept") {
    const counts = {};
    snap.irs.forEach((r) => {
      const depts = r.data?.departments || {};
      IR_DATA.DEPARTMENTS.forEach((dp) => {
        if (depts[dp.key]) counts[dp.label] = (counts[dp.label] || 0) + 1;
      });
    });
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 10);
    renderChart(cid, "bar", sorted.length ? sorted.map(([k]) => k) : ["No data"], [{
      label: "Incidents",
      data: sorted.length ? sorted.map(([, v]) => v) : [0],
      backgroundColor: "#9b7bf7cc",
      borderRadius: 4
    }], { showLegend: false });
    return;
  }

  if (w.type === "ir_trend") {
    const byMonth = {};
    snap.irs.forEach((r) => {
      const ym = String(r.data?.dateIncident || r.date || "").slice(0, 7);
      if (ym) byMonth[ym] = (byMonth[ym] || 0) + 1;
    });
    const months = Object.keys(byMonth).sort();
    renderChart(cid, "line", months.length ? months : ["No data"], [{
      label: "IR 3.0 Incidents",
      data: months.length ? months.map((m) => byMonth[m]) : [0],
      borderColor: "#ef5a68",
      backgroundColor: "rgba(239,90,104,0.18)",
      fill: true,
      tension: 0.3,
      pointRadius: 4
    }], { showLegend: false });
    return;
  }

  if (w.type === "ir_state") {
    const counts = {};
    snap.irs.forEach((r) => {
      if (r.state) counts[r.state] = (counts[r.state] || 0) + 1;
    });
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    renderChart(cid, "bar", sorted.length ? sorted.map(([k]) => k) : ["No data"], [{
      label: "Incidents",
      data: sorted.length ? sorted.map(([, v]) => v) : [0],
      backgroundColor: "#1fb8c4cc",
      borderRadius: 4
    }], { showLegend: false });
    return;
  }

  if (w.type === "ir_type") {
    const actual = snap.irs.filter((r) => r.data?.incidentType !== "Near Miss").length;
    const nm = snap.irs.filter((r) => r.data?.incidentType === "Near Miss").length;
    renderChart(cid, "doughnut", ["Actual Incident", "Near Miss"], [{
      data: [actual, nm],
      backgroundColor: ["#ef5a68", "#e0ad48"],
      borderWidth: 0
    }]);
    return;
  }

  if (w.type === "rca_cf" || w.type === "rca_root") {
    const labels = RCA_DATA.CF_CATEGORIES.map((c) => c.short);
    const colors = RCA_DATA.CF_CATEGORIES.map((c) => c.color);
    const counts = Array(7).fill(0);
    snap.rcas.forEach((r) => {
      const cf = r.data?.contributingFactors || {};
      for (let i = 1; i <= 7; i++) {
        const entry = cf[i] || {};
        if (w.type === "rca_cf") {
          counts[i - 1] += i === 7
            ? (entry.extGroups || []).filter((g) => g.group || g.desc).length
            : (entry.items || []).length + (entry.othersChecked && entry.othersName ? 1 : 0);
        } else if ((entry.items || []).some((it) => it && it.isRoot)) {
          counts[i - 1] += 1;
        }
      }
    });
    renderChart(cid, "bar", labels, [{
      label: w.type === "rca_cf" ? "Factor Mentions" : "Root Cause Citations",
      data: counts,
      backgroundColor: colors,
      borderRadius: 4
    }], { indexAxis: w.type === "rca_root" ? "y" : "x", showLegend: false });
    return;
  }

  if (w.type === "rca_action_hier") {
    const h = { Strong: 0, Intermediate: 0, Weak: 0 };
    snap.rcas.forEach((r) => {
      (r.data?.actionPlan || []).forEach((a) => {
        if (h[a.hierarchy] !== undefined) h[a.hierarchy]++;
      });
    });
    renderChart(cid, "doughnut", Object.keys(h), [{
      data: Object.values(h),
      backgroundColor: ["#2cc788", "#1fb8c4", "#e0ad48"],
      borderWidth: 0
    }]);
    return;
  }

  if (w.type === "rca_action_status") {
    const s = Object.fromEntries(RCA_DATA.ACTION_STATUSES.map((k) => [k, 0]));
    snap.rcas.forEach((r) => {
      (r.data?.actionPlan || []).forEach((a) => {
        if (s[a.status] !== undefined) s[a.status]++;
      });
    });
    const labels = Object.keys(s);
    renderChart(cid, "bar", labels, [{
      label: "Actions",
      data: labels.map((l) => s[l]),
      backgroundColor: ["#9b7bf7", "#1fb8c4", "#2cc788", "#ef5a68", "#64748b"],
      borderRadius: 4
    }], { showLegend: false });
    return;
  }

  if (w.type === "mdro_rates") {
    const denom = snap.totalAdm;
    const vals = MDRO_DATA.CORE_ORGANISMS.map((org) => {
      const n = snap.haMdro.filter((r) => r.data?.organism === org).length;
      return denom > 0 ? Number(((n / denom) * 100).toFixed(3)) : n;
    });
    renderChart(cid, "bar", MDRO_DATA.CORE_ORGANISMS, [{
      label: denom > 0 ? "Rate / 100 Admissions" : "HA Case Count (No Denominator)",
      data: vals,
      backgroundColor: PALETTE.slice(0, 6),
      borderRadius: 4
    }], { floatY: denom > 0, showLegend: false });
    return;
  }

  if (w.type === "mdro_trend") {
    const byMonth = {};
    snap.haMdro.forEach((r) => {
      const ym = String(r.data?.specDate || r.date || "").slice(0, 7);
      if (ym) byMonth[ym] = (byMonth[ym] || 0) + 1;
    });
    const months = Object.keys(byMonth).sort();
    renderChart(cid, "line", months.length ? months : ["No data"], [{
      label: "HA-MDRO Cases",
      data: months.length ? months.map((m) => byMonth[m]) : [0],
      borderColor: "#1fb8c4",
      backgroundColor: "rgba(31,184,196,0.18)",
      fill: true,
      tension: 0.3,
      pointRadius: 4
    }], { showLegend: false });
    return;
  }

  if (w.type === "mdro_bsi_mortality") {
    const alive = MDRO_DATA.CORE_ORGANISMS.map((o) => snap.haBsi.filter((r) => r.data?.organism === o && r.data?.outcome === "Alive").length);
    const dead = MDRO_DATA.CORE_ORGANISMS.map((o) => snap.haBsi.filter((r) => r.data?.organism === o && r.data?.outcome === "Dead").length);
    renderChart(cid, "bar", MDRO_DATA.CORE_ORGANISMS, [
      { label: "Alive (1 Mo)", data: alive, backgroundColor: "#2cc788", borderRadius: 4 },
      { label: "Died (1 Mo)", data: dead, backgroundColor: "#ef5a68", borderRadius: 4 }
    ], { stacked: true, showLegend: true });
    return;
  }

  if (w.type === "mdro_heatmap") {
    const box = getEl(`wb-${w.uid}`);
    if (!box) return;
    const depts = [...new Set(snap.mdros.map((r) => r.data?.department).filter(Boolean))].sort();
    if (!depts.length) {
      box.innerHTML = `<div class="empty-state" style="padding:2rem;">No MDRO cases in the active filter scope.</div>`;
      return;
    }
    box.innerHTML = `
      <table class="hm-tbl">
        <thead>
          <tr>
            <th style="text-align:left;color:var(--muted);font-size:0.66rem;text-transform:uppercase;">Dept</th>
            ${MDRO_DATA.CORE_ORGANISMS.map((o) => `<th style="text-align:center;color:var(--muted);font-size:0.64rem;text-transform:uppercase;">${esc(o.replace("ESBL : ", ""))}</th>`).join("")}
          </tr>
        </thead>
        <tbody>
          ${depts.map((d) => `
            <tr>
              <td style="font-weight:700;white-space:nowrap;">${esc(d)}</td>
              ${MDRO_DATA.CORE_ORGANISMS.map((o) => {
                const c = snap.mdros.filter((r) => r.data?.department === d && r.data?.organism === o).length;
                const bg = c === 0 ? "var(--surface2)" : c === 1 ? "var(--accent-soft)" : "var(--crimson-soft)";
                const col = c === 0 ? "var(--dim)" : c === 1 ? "var(--accent)" : "var(--crimson)";
                return `<td><div class="hm-cell" style="background:${bg};color:${col};">${c || "·"}</div></td>`;
              }).join("")}
            </tr>`).join("")}
        </tbody>
      </table>`;
    return;
  }

  if (w.type === "mypsq_radar") {
    const labels = [
      "Q1 Medical Quality", "Q2 Competence", "Q3 Respect & Care",
      "Q4 Communication", "Q5 Cost", "Q6 Time Spent", "Q7 Access & Wait"
    ];
    renderChart(cid, "radar", labels, [{
      label: `Mean Score (n=${snap.mypsq.length})`,
      data: snap.psqDomainMeans,
      backgroundColor: "rgba(31,184,196,0.22)",
      borderColor: "#1fb8c4",
      pointBackgroundColor: "#e0ad48",
      borderWidth: 2
    }], { showLegend: true });
    return;
  }

  if (w.type === "mypsq_infra") {
    const counts = {};
    snap.mypsq.forEach((s) => {
      const tags = String(s.payload?.tagFasiliti || "").split(",").map((x) => x.trim()).filter(Boolean);
      tags.forEach((t) => { counts[t] = (counts[t] || 0) + 1; });
    });
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8);
    renderChart(cid, "bar", sorted.length ? sorted.map(([k]) => k) : ["No tags yet"], [{
      label: "Mentions",
      data: sorted.length ? sorted.map(([, v]) => v) : [0],
      backgroundColor: "#e0ad48cc",
      borderRadius: 4
    }], { indexAxis: "y", showLegend: false });
    return;
  }

  if (w.type === "custom_bi" && w.config) {
    const biData = computeSelfServiceSeries(w.config);
    renderChart(cid, w.config.chartType || "bar", biData.labels, [{
      label: biData.metricLabel,
      data: biData.values,
      backgroundColor: biData.labels.map((_, i) => PALETTE[i % PALETTE.length]),
      borderColor: w.config.chartType === "line" ? "#1fb8c4" : undefined,
      fill: w.config.chartType === "line",
      tension: 0.3,
      borderRadius: 4
    }], {
      indexAxis: w.config.horizontal ? "y" : "x",
      floatY: w.config.agg === "avg",
      showLegend: w.config.chartType === "doughnut" || w.config.chartType === "pie"
    });
  }
}

function getBiDimensionsForSource(src) {
  if (src === "IR") {
    return [
      ["outcome", "Outcome Severity"],
      ["incidentType", "Actual vs Near Miss"],
      ["state", "State"],
      ["facilityName", "Facility"],
      ["patientType", "Patient Type"],
      ["reporterDesignation", "Reporter Designation"],
      ["month", "Month (YYYY-MM)"]
    ];
  }
  if (src === "RCA") {
    return [
      ["state", "State"],
      ["facilityName", "Facility"],
      ["status", "Workflow Status"],
      ["incidentType", "Incident Type"],
      ["month", "Month (YYYY-MM)"]
    ];
  }
  if (src === "MDRO") {
    return [
      ["organism", "Organism Isolated"],
      ["hcai", "HCAI Classification"],
      ["department", "Department"],
      ["infectionType", "Infection Type"],
      ["isolateStatus", "Isolate Status"],
      ["specimen", "Specimen Type"],
      ["outcome", "1-Month Outcome"],
      ["state", "State"],
      ["facilityName", "Facility"],
      ["month", "Month (YYYY-MM)"]
    ];
  }
  if (src === "MYPSQ") {
    return [
      ["facilityName", "Facility"],
      ["state", "State"],
      ["treatmentType", "Inpatient vs Outpatient"],
      ["jabatan", "Clinical Service"],
      ["language", "Survey Language"],
      ["jantina", "Gender"],
      ["umur", "Age Group"]
    ];
  }
  if (src.startsWith("CS:")) {
    const fid = src.slice(3);
    const fDef = state.forms.find((x) => x.id === fid);
    const base = [["facilityName", "Facility"], ["state", "State"], ["status", "Workflow Status"], ["month", "Month (YYYY-MM)"]];
    const dyn = (fDef?.fields || [])
      .filter((f) => ["select", "radio", "text", "date"].includes(f.type))
      .map((f) => [f.key, f.label]);
    return [...base, ...dyn];
  }
  return [["state", "State"], ["facilityName", "Facility"]];
}

function getBiNumericFieldsForSource(src) {
  if (src === "MYPSQ") {
    return [
      ["__count", "Record Count"],
      ["q1", "Q1 Medical Quality (1–5)"],
      ["q2", "Q2 Staff Competence (1–5)"],
      ["q3", "Q3 Respect & Care (1–5)"],
      ["q4", "Q4 Communication (1–5)"],
      ["q5", "Q5 Cost Reasonableness (1–5)"],
      ["q6", "Q6 Time Spent (1–5)"],
      ["q7", "Q7 Access & Waiting (1–5)"],
      ["skorFasiliti", "Infrastructure Score (1–5)"]
    ];
  }
  if (src.startsWith("CS:")) {
    const fid = src.slice(3);
    const fDef = state.forms.find((x) => x.id === fid);
    const nums = (fDef?.fields || []).filter((f) => f.type === "number").map((f) => [f.key, f.label]);
    const fms = (fDef?.formulas || []).map((fm) => [`__fm:${fm.label}`, `KPI: ${fm.label}`]);
    return [["__count", "Record Count"], ...nums, ...fms];
  }
  return [["__count", "Record Count"]];
}

function computeSelfServiceSeries(cfg) {
  const { source, dimension, metric, agg } = cfg;
  let rows = [];
  if (source === "MYPSQ") {
    rows = getFilteredPublicSubs().filter((s) => s.formType === "MYPSQ").map((s) => ({
      state: s.state,
      facilityName: s.facilityName,
      treatmentType: s.treatmentType,
      language: s.language,
      month: String(s.submittedAt || "").slice(0, 7),
      ...(s.payload || {})
    }));
  } else if (source.startsWith("CS:")) {
    const fid = source.slice(3);
    rows = getFilteredRecords().filter((r) => r.module === "CUSTOM" && r.customFormId === fid).map((r) => ({
      state: r.state,
      facilityName: r.facilityName,
      status: r.status,
      month: String(r.date || "").slice(0, 7),
      ...(r.data || {})
    }));
  } else {
    rows = getFilteredRecords().filter((r) => r.module === source).map((r) => ({
      state: r.state,
      facilityName: r.facilityName,
      status: r.status,
      month: String(r.date || "").slice(0, 7),
      ...(r.data || {})
    }));
  }

  const buckets = {};
  rows.forEach((row) => {
    const key = String(row[dimension] || "Unspecified");
    if (!buckets[key]) buckets[key] = { count: 0, sum: 0, numCount: 0 };
    buckets[key].count += 1;
    if (metric && metric !== "__count") {
      let rawVal;
      if (metric.startsWith("__fm:")) rawVal = row.__formulas?.[metric.slice(5)];
      else rawVal = row[metric];
      const n = Number(rawVal);
      if (Number.isFinite(n)) {
        buckets[key].sum += n;
        buckets[key].numCount += 1;
      }
    }
  });

  const entries = Object.entries(buckets).map(([k, b]) => {
    let val = b.count;
    if (metric && metric !== "__count") {
      val = agg === "sum" ? Number(b.sum.toFixed(2)) : b.numCount ? Number((b.sum / b.numCount).toFixed(2)) : 0;
    }
    return [k, val];
  });

  if (dimension === "month") entries.sort((a, b) => a[0].localeCompare(b[0]));
  else entries.sort((a, b) => b[1] - a[1]);

  const top = entries.slice(0, 14);
  return {
    labels: top.length ? top.map(([k]) => k) : ["No data"],
    values: top.length ? top.map(([, v]) => v) : [0],
    metricLabel: metric === "__count" ? "Count" : `${agg === "sum" ? "Sum" : "Average"} (${metric.replace("__fm:", "")})`
  };
}

function populateBiControls() {
  const srcSel = getEl("bi-source");
  if (!srcSel) return;
  const prev = srcSel.value;
  const opts = [
    ["IR", "Incident Reporting (IR 3.0)"],
    ["RCA", "Root Cause Analysis (RCA²)"],
    ["MDRO", "MDRO 2.0 Surveillance"],
    ["MYPSQ", "MyPSQ Patient Satisfaction"],
    ...state.forms.map((f) => [`CS:${f.id}`, `[Form Engine] ${f.name}`])
  ];
  srcSel.innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
  if (prev && opts.some(([v]) => v === prev)) srcSel.value = prev;
  updateBiDimensionAndMetricSelects();
}

function updateBiDimensionAndMetricSelects() {
  const src = gv("bi-source");
  const dims = getBiDimensionsForSource(src);
  const nums = getBiNumericFieldsForSource(src);
  getEl("bi-dimension").innerHTML = dims.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
  getEl("bi-metric").innerHTML = nums.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
  renderBiPreviewChart();
}

function getCurrentBiConfig() {
  const chartRaw = gv("bi-chart-type") || "bar";
  return {
    source: gv("bi-source") || "IR",
    dimension: gv("bi-dimension") || "outcome",
    metric: gv("bi-metric") || "__count",
    agg: gv("bi-agg") || "avg",
    chartType: chartRaw === "hbar" ? "bar" : chartRaw,
    horizontal: chartRaw === "hbar",
    title: gv("bi-custom-title").trim() || `${getEl("bi-source")?.selectedOptions[0]?.textContent || "BI"} — ${getEl("bi-dimension")?.selectedOptions[0]?.textContent || ""}`
  };
}

function renderBiPreviewChart() {
  const cfg = getCurrentBiConfig();
  const series = computeSelfServiceSeries(cfg);
  renderChart("chart-bi-workbench", cfg.chartType, series.labels, [{
    label: series.metricLabel,
    data: series.values,
    backgroundColor: series.labels.map((_, i) => PALETTE[i % PALETTE.length]),
    borderColor: cfg.chartType === "line" ? "#1fb8c4" : undefined,
    fill: cfg.chartType === "line",
    tension: 0.3,
    borderRadius: 5
  }], {
    indexAxis: cfg.horizontal ? "y" : "x",
    floatY: cfg.metric !== "__count" && cfg.agg === "avg",
    showLegend: cfg.chartType === "doughnut" || cfg.chartType === "pie" || cfg.chartType === "polarArea"
  });
}

function renderExplorerTable(snap) {
  const q = gv("exp-search").toLowerCase();
  const fMod = gv("exp-mod");
  const fOutcome = gv("exp-outcome");

  let rows = [...snap.recs];
  if (fMod && fMod !== "ALL") rows = rows.filter((r) => r.module === fMod);
  if (fOutcome) rows = rows.filter((r) => (r.data?.outcome || "") === fOutcome);
  if (q) {
    rows = rows.filter((r) => {
      const hay = `${r.ref} ${r.facilityName} ${r.state} ${r.module} ${r.data?.organism || ""} ${r.data?.incidentType || ""} ${r.data?.outcome || ""} ${r.customFormName || ""}`.toLowerCase();
      return hay.includes(q);
    });
  }

  state.filteredExplorer = rows;
  getEl("exp-count").textContent = `${rows.length} Record${rows.length !== 1 ? "s" : ""}`;

  const tbody = getEl("exp-tbody");
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-state">No records match the current explorer criteria.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.slice(0, 200).map((r) => {
    const d = r.data || {};
    const linked = r.module === "IR"
      ? (snap.rcaIrRefs.has(r.ref) ? `<span class="tag tag-brass">RCA² ✓</span>` : "—")
      : r.module === "RCA"
        ? ((d.irRefNo || r.linkedRef) && snap.irRefs.has(d.irRefNo || r.linkedRef) ? `<span class="tag tag-crimson">IR ✓</span>` : "—")
        : "—";

    const detail = r.module === "IR"
      ? `${d.incidentType || "Actual"} · ${d.outcome || "None"}`
      : r.module === "RCA"
        ? `${d.incidentType || "RCA²"} (${(d.actionPlan || []).length} actions)`
        : r.module === "MDRO"
          ? `${d.organism || "MDRO"} · ${d.infectionType || d.isolateStatus || ""} (${d.hcai || ""})`
          : r.customFormName || r.program;

    const modCls = r.module === "IR" ? "tag-crimson" : r.module === "RCA" ? "tag-brass" : r.module === "MDRO" ? "tag-accent" : "tag-violet";
    const isOverlay = !!r.__localOverlay;

    return `
      <tr>
        <td><span class="tag ${modCls}">${esc(r.module)}</span>${isOverlay ? ` <span class="tag tag-neutral">Local</span>` : ""}</td>
        <td class="font-mono" style="font-weight:700;">${esc(r.ref)}</td>
        <td>${esc(r.date || "—")}</td>
        <td><div style="font-weight:700;">${esc(r.facilityName)}</div><div style="font-size:0.72rem;color:var(--muted);">${esc(r.state)}</div></td>
        <td style="max-width:16rem;font-size:0.78rem;">${esc(detail)}</td>
        <td>${linked}</td>
        <td><span class="tag ${r.status === "FINAL" ? "tag-emerald" : "tag-accent"}">${esc(TIER_LABEL[getCurrentStage(r)] || r.status)}</span></td>
        <td class="text-right">
          ${isOverlay ? `<span class="hint" style="margin:0;">Read-Only</span>` : `<a href="./index.html#open:${encodeURIComponent(r.id)}" class="btn btn-xs">Open</a>`}
        </td>
      </tr>`;
  }).join("");
}

function renderAllViews() {
  const snap = computeAnalyticsSnapshot();
  renderKpiStrip(snap);
  renderWidgetsGrid(snap);
  renderExplorerTable(snap);
  renderBiPreviewChart();
}

function populateGlobalFilters() {
  const u = state.user;
  const scopedFacs = u.role === "HQ" || u.role === "COMMITTEE"
    ? state.facilities
    : u.role === "JKN" || u.role === "PKD"
      ? state.facilities.filter((f) => f.state === u.state)
      : state.facilities.filter((f) => f.id === u.facilityId || f.name === u.facilityName);

  const statesAvail = [...new Set(scopedFacs.map((f) => f.state))].sort();
  const stSel = getEl("flt-state");
  stSel.innerHTML = `<option value="">All Authorized States</option>` + statesAvail.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  if (statesAvail.length === 1) stSel.value = statesAvail[0];

  const updateFacOpts = () => {
    const st = stSel.value;
    const list = st ? scopedFacs.filter((f) => f.state === st) : scopedFacs;
    const fSel = getEl("flt-facility");
    fSel.innerHTML = `<option value="">All Authorized Facilities</option>` + list.map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join("");
    if (list.length === 1) fSel.value = list[0].id;
    state.filters.state = stSel.value;
    state.filters.facilityId = fSel.value;
  };

  updateFacOpts();
  stSel.addEventListener("change", () => {
    updateFacOpts();
    renderAllViews();
  });
  getEl("flt-facility").addEventListener("change", (e) => {
    state.filters.facilityId = e.target.value;
    renderAllViews();
  });
  getEl("flt-from").addEventListener("change", (e) => {
    state.filters.dateFrom = e.target.value;
    renderAllViews();
  });
  getEl("flt-to").addEventListener("change", (e) => {
    state.filters.dateTo = e.target.value;
    renderAllViews();
  });
  getEl("flt-reset").addEventListener("click", () => {
    getEl("flt-from").value = "";
    getEl("flt-to").value = "";
    if (statesAvail.length > 1) stSel.value = "";
    updateFacOpts();
    state.filters.dateFrom = "";
    state.filters.dateTo = "";
    renderAllViews();
  });
}

function openAddWidgetModal() {
  const root = getEl("an-widget-catalog");
  const groups = ["IR & RCA²", "MDRO 2.0", "MyPSQ Public"];
  root.innerHTML = groups.map((grp) => `
    <div style="margin-bottom:0.85rem;">
      <div class="lbl" style="color:var(--accent);margin-bottom:0.4rem;">${grp}</div>
      <div class="form-grid cols-2" style="gap:0.45rem;">
        ${WIDGET_CATALOG.filter((w) => w.group === grp).map((w) => `
          <button type="button" class="card-sub" style="padding:0.65rem 0.8rem;text-align:left;cursor:pointer;border:1px solid var(--border-strong);color:var(--text);" data-add-w="${w.id}">
            <div style="font-weight:700;font-size:0.8rem;">${esc(w.title)}</div>
            <div class="hint" style="margin:0.15rem 0 0;">Default width: ${w.defaultSpan}/12 cols</div>
          </button>`).join("")}
      </div>
    </div>`).join("");

  root.querySelectorAll("[data-add-w]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const meta = WIDGET_CATALOG.find((x) => x.id === btn.dataset.addW);
      if (!meta) return;
      state.widgets.push({ uid: `w-${Date.now().toString(36)}`, type: meta.id, span: meta.defaultSpan });
      closeModal("modal-add-widget");
      renderWidgetsGrid(computeAnalyticsSnapshot());
      showToast(`Added "${meta.title}" to your dashboard. Click "Save Layout" to persist.`, "ok");
    });
  });

  openModal("modal-add-widget");
}

function handleExports(mode) {
  const snap = computeAnalyticsSnapshot();
  const dt = new Date().toISOString().slice(0, 10);

  if (mode === "ir_csv") {
    if (!snap.irs.length) return showToast("No IR 3.0 records in active filter.", "warn");
    const rows = buildIrSummaryRows(snap.irs);
    downloadCsv(toCsv(Object.keys(rows[0]), rows.map((r) => Object.values(r))), `MyQCore_IR_Summary_${dt}.csv`);
  } else if (mode === "rca_csv") {
    if (!snap.rcas.length) return showToast("No RCA² records in active filter.", "warn");
    const rows = buildRcaSummaryRows(snap.rcas);
    downloadCsv(toCsv(Object.keys(rows[0]), rows.map((r) => Object.values(r))), `MyQCore_RCA_Summary_${dt}.csv`);
  } else if (mode === "rca_actions_csv") {
    const rows = buildRcaActionRows(snap.rcas);
    if (!rows.length) return showToast("No RCA² action plan items in active filter.", "warn");
    downloadCsv(toCsv(Object.keys(rows[0]), rows.map((r) => Object.values(r))), `MyQCore_RCA_ActionPlan_${dt}.csv`);
  } else if (mode === "mdro_xlsx") {
    if (!snap.mdros.length) return showToast("No MDRO records in active filter.", "warn");
    exportMdroWorkbook(snap.mdros, snap.totalAdm, snap.totalPtDays, state.filters.state || "Scoped");
  } else if (mode === "mypsq_csv") {
    if (!snap.mypsq.length) return showToast("No MyPSQ submissions in active filter.", "warn");
    const headers = ["SubmittedAt", "State", "Facility", "TreatmentType", "Service", "Language", "Q1", "Q2", "Q3", "Q4", "Q5", "Q6", "Q7", "InfraScore", "InfraTags", "Comments"];
    const rows = snap.mypsq.map((s) => {
      const p = s.payload || {};
      return [s.submittedAt, s.state, s.facilityName, s.treatmentType, p.jabatan || "", s.language, p.q1 || "", p.q2 || "", p.q3 || "", p.q4 || "", p.q5 || "", p.q6 || "", p.q7 || "", p.skorFasiliti || "", p.tagFasiliti || "", p.komen || ""];
    });
    downloadCsv(toCsv(headers, rows), `MyQCore_MyPSQ_${dt}.csv`);
  } else if (mode === "explorer_csv") {
    if (!state.filteredExplorer.length) return showToast("No filtered explorer rows to export.", "warn");
    const headers = ["Module", "RefNo", "Date", "State", "Facility", "Status", "MaskedIdentifier"];
    const rows = state.filteredExplorer.map((r) => [
      r.module, r.ref, r.date, r.state, r.facilityName, r.status,
      getMaskedField(r.data?.patientRN || r.data?.mrn || "", "id")
    ]);
    downloadCsv(toCsv(headers, rows), `MyQCore_Explorer_${dt}.csv`);
  } else if (mode === "psbatch") {
    if (!snap.irs.length && !snap.rcas.length) return showToast("No IR or RCA² records available for .psbatch export.", "warn");
    exportPsBatchBundle(snap.irs, snap.rcas);
  } else if (mode === "pdf") {
    printExecutiveReport(snap);
  }

  writeAuditLog({
    action: "ANALYTICS_EXPORT",
    module: "ANALYTICS",
    details: `Exported ${mode} (${snap.recs.length} clinical records, ${snap.mypsq.length} MyPSQ responses)`
  }, state.user);
  if (mode !== "pdf") showToast(`Export completed (${mode}).`, "ok");
}

function printExecutiveReport(snap) {
  const header = buildOfficialPrintHeader(
    "EXECUTIVE QUALITY & RISK SURVEILLANCE REPORT",
    "Consolidated Multi-Module Analytics · Ministry of Health Malaysia",
    [
      ["Scope", state.filters.state || state.user.facilityName || "All Authorized Scope"],
      ["Period", `${state.filters.dateFrom || "Start"} to ${state.filters.dateTo || "Present"}`],
      ["Generated", formatDateTime(new Date().toISOString())]
    ]
  );

  const mdroRows = MDRO_DATA.CORE_ORGANISMS.map((org) => {
    const tot = snap.haMdro.filter((r) => r.data?.organism === org).length;
    const bsi = snap.haBsi.filter((r) => r.data?.organism === org).length;
    const rate = snap.totalAdm > 0 ? ((tot / snap.totalAdm) * 100).toFixed(3) : "—";
    return `<tr><td style="padding:5px;border:1px solid #cbd5e1;font-weight:700;">${esc(org)}</td><td style="padding:5px;border:1px solid #cbd5e1;text-align:center;">${tot}</td><td style="padding:5px;border:1px solid #cbd5e1;text-align:center;">${rate}</td><td style="padding:5px;border:1px solid #cbd5e1;text-align:center;">${bsi}</td></tr>`;
  }).join("");

  const html = `
    ${header}
    <table style="width:100%;border-collapse:collapse;font-size:9.5pt;margin-bottom:14px;">
      <tr style="background:#f1f5f9;">
        <th style="padding:7px;border:1px solid #cbd5e1;">IR 3.0 Incidents</th>
        <th style="padding:7px;border:1px solid #cbd5e1;">Severe / Death</th>
        <th style="padding:7px;border:1px solid #cbd5e1;">RCA² Completed / Linked</th>
        <th style="padding:7px;border:1px solid #cbd5e1;">HA-MDRO Cases (Rate/100 Adm)</th>
        <th style="padding:7px;border:1px solid #cbd5e1;">MyPSQ Satisfaction</th>
      </tr>
      <tr>
        <td style="padding:8px;border:1px solid #cbd5e1;text-align:center;font-weight:800;font-size:12pt;">${snap.irs.length}</td>
        <td style="padding:8px;border:1px solid #cbd5e1;text-align:center;font-weight:800;font-size:12pt;color:#cc2938;">${snap.severeIrs.length}</td>
        <td style="padding:8px;border:1px solid #cbd5e1;text-align:center;font-weight:800;font-size:12pt;">${snap.rcas.length} (${snap.linkedCount} linked)</td>
        <td style="padding:8px;border:1px solid #cbd5e1;text-align:center;font-weight:800;font-size:12pt;">${snap.haMdro.length} (${snap.haRate100})</td>
        <td style="padding:8px;border:1px solid #cbd5e1;text-align:center;font-weight:800;font-size:12pt;color:#138a5a;">${snap.psqPct}% (n=${snap.mypsq.length})</td>
      </tr>
    </table>
    <div style="font-size:10pt;font-weight:800;margin-bottom:6px;">MDRO 2.0 ORGANISM BREAKDOWN (Admissions: ${snap.totalAdm.toLocaleString()} · Patient-Days: ${snap.totalPtDays.toLocaleString()})</div>
    <table style="width:100%;border-collapse:collapse;font-size:9pt;margin-bottom:14px;">
      <thead><tr style="background:#f8fafc;"><th style="padding:5px;border:1px solid #cbd5e1;text-align:left;">Organism</th><th style="padding:5px;border:1px solid #cbd5e1;">HA Isolates</th><th style="padding:5px;border:1px solid #cbd5e1;">Rate / 100 Adm</th><th style="padding:5px;border:1px solid #cbd5e1;">HA-BSI</th></tr></thead>
      <tbody>${mdroRows}</tbody>
    </table>
    <div style="font-size:10pt;font-weight:800;margin-bottom:6px;">RECENT SCOPED SURVEILLANCE RECORDS (TOP 25)</div>
    <table style="width:100%;border-collapse:collapse;font-size:8.5pt;">
      <thead><tr style="background:#f8fafc;"><th style="padding:5px;border:1px solid #cbd5e1;text-align:left;">Module</th><th style="padding:5px;border:1px solid #cbd5e1;text-align:left;">Ref No</th><th style="padding:5px;border:1px solid #cbd5e1;text-align:left;">Date</th><th style="padding:5px;border:1px solid #cbd5e1;text-align:left;">Facility</th><th style="padding:5px;border:1px solid #cbd5e1;text-align:left;">Stage</th></tr></thead>
      <tbody>
        ${snap.recs.slice(0, 25).map((r) => `<tr><td style="padding:4px 5px;border:1px solid #cbd5e1;">${esc(r.module)}</td><td style="padding:4px 5px;border:1px solid #cbd5e1;">${esc(r.ref)}</td><td style="padding:4px 5px;border:1px solid #cbd5e1;">${esc(r.date)}</td><td style="padding:4px 5px;border:1px solid #cbd5e1;">${esc(r.facilityName)}</td><td style="padding:4px 5px;border:1px solid #cbd5e1;">${esc(TIER_LABEL[getCurrentStage(r)] || r.status)}</td></tr>`).join("")}
      </tbody>
    </table>`;
  printHtmlSheet(html);
}

async function handleOverlayUpload(files) {
  const arr = Array.from(files || []);
  if (!arr.length) return;
  let added = 0;
  for (const file of arr) {
    try {
      const parsed = await parseLegacyUpload(file, state.user);
      parsed.records.forEach((rec) => {
        if (!state.overlayRecords.some((x) => x.ref === rec.ref && x.module === rec.module)) {
          state.overlayRecords.push({ ...rec, __localOverlay: true });
          added++;
        }
      });
    } catch (err) {
      showToast(`${file.name}: ${err?.message || "Invalid file"}`, "err");
    }
  }
  getEl("an-overlay-input").value = "";
  const pill = getEl("an-overlay-pill");
  if (state.overlayRecords.length) {
    pill.textContent = `+${state.overlayRecords.length} Local Batch Overlay`;
    pill.classList.remove("hidden");
    getEl("an-btn-clear-overlay").classList.remove("hidden");
  }
  if (added) {
    renderAllViews();
    showToast(`Loaded ${added} record(s) into local analytics overlay (not persisted to cloud).`, "ok");
  }
}

function setAnalyticsTab(tab) {
  document.querySelectorAll("[data-an-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.anTab === tab);
  });
  ["overview", "bi", "explorer", "exports"].forEach((k) => {
    getEl(`an-pane-${k}`)?.classList.toggle("active", k === tab);
  });
  if (tab === "bi") renderBiPreviewChart();
}

export async function initAnalytics(profile) {
  state.user = profile;

  const [facilities, records, publicSubs, denominators, forms, savedLayout] = await Promise.all([
    listFacilities(),
    listRecords(profile),
    listPublicSubmissions(profile),
    listMdroDenominators(profile),
    listFormDefinitions(false),
    getUserDashboardLayout(profile.uid)
  ]);

  state.facilities = facilities;
  state.records = records;
  state.publicSubs = publicSubs;
  state.denominators = denominators;
  state.forms = forms;

  if (savedLayout && Array.isArray(savedLayout.widgets) && savedLayout.widgets.length) {
    state.widgets = savedLayout.widgets;
  }

  getEl("an-loading").classList.add("hidden");
  getEl("an-content").classList.remove("hidden");

  document.querySelectorAll("[data-an-tab]").forEach((b) => {
    b.addEventListener("click", () => setAnalyticsTab(b.dataset.anTab));
  });

  getEl("an-btn-add-widget").addEventListener("click", openAddWidgetModal);
  getEl("an-btn-close-wmodal").addEventListener("click", () => closeModal("modal-add-widget"));
  getEl("modal-add-widget").addEventListener("click", (e) => {
    if (e.target.id === "modal-add-widget") closeModal("modal-add-widget");
  });

  getEl("an-btn-save-layout").addEventListener("click", async () => {
    try {
      await saveUserDashboardLayout(state.user.uid, { widgets: state.widgets });
      showToast("Custom dashboard layout saved to your profile.", "ok");
    } catch (err) {
      showToast(err?.message || "Failed to save layout.", "err");
    }
  });

  getEl("an-btn-reset-layout").addEventListener("click", async () => {
    state.widgets = JSON.parse(JSON.stringify(DEFAULT_WIDGETS));
    renderWidgetsGrid(computeAnalyticsSnapshot());
    try {
      await saveUserDashboardLayout(state.user.uid, { widgets: state.widgets });
    } catch {
      void 0;
    }
    showToast("Dashboard layout restored to default.", "info");
  });

  getEl("an-overlay-input").addEventListener("change", (e) => handleOverlayUpload(e.target.files));
  getEl("an-btn-clear-overlay").addEventListener("click", () => {
    state.overlayRecords = [];
    getEl("an-overlay-pill").classList.add("hidden");
    getEl("an-btn-clear-overlay").classList.add("hidden");
    renderAllViews();
    showToast("Local batch overlay cleared.", "info");
  });

  getEl("bi-source").addEventListener("change", updateBiDimensionAndMetricSelects);
  ["bi-dimension", "bi-metric", "bi-agg", "bi-chart-type"].forEach((id) => {
    getEl(id).addEventListener("change", renderBiPreviewChart);
  });
  getEl("bi-btn-pin").addEventListener("click", () => {
    const cfg = getCurrentBiConfig();
    state.widgets.unshift({
      uid: `w-bi-${Date.now().toString(36)}`,
      type: "custom_bi",
      title: cfg.title,
      span: 6,
      config: cfg
    });
    setAnalyticsTab("overview");
    renderWidgetsGrid(computeAnalyticsSnapshot());
    showToast(`Pinned "${cfg.title}" to Executive Overview. Click "Save Layout" to keep it.`, "ok");
  });

  ["exp-search", "exp-mod", "exp-outcome"].forEach((id) => {
    getEl(id).addEventListener("input", () => renderExplorerTable(computeAnalyticsSnapshot()));
    getEl(id).addEventListener("change", () => renderExplorerTable(computeAnalyticsSnapshot()));
  });

  document.querySelectorAll("[data-export-mode]").forEach((btn) => {
    btn.addEventListener("click", () => handleExports(btn.dataset.exportMode));
  });

  window.addEventListener("myq:theme-change", () => {
    renderWidgetsGrid(computeAnalyticsSnapshot());
    renderBiPreviewChart();
  });

  populateGlobalFilters();
  populateBiControls();
  renderAllViews();
}
