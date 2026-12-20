import {
  listRecords,
  listPublicSubmissions,
  listMdroDenominators,
  listFormDefinitions,
  listFacilities,
  listKpiIndicators,
  listKpiEntries,
  getUserDashboardLayout,
  saveUserDashboardLayout,
  writeAuditLog
} from "../api/db.js";
import {
  esc,
  getCurrentStage,
  TIER_LABEL,
  LIFECYCLE_LABEL,
  getMaskedField,
  calcKpiPerfIndex
} from "../api/security.js";
import {
  toCsv,
  downloadCsv,
  buildIrSummaryRows,
  buildRcaSummaryRows,
  buildRcaActionRows,
  exportMdroWorkbook,
  exportWoundcarePerReport,
  exportKpiEntriesWorkbook
} from "../api/integrations.js";
import {
  STATES,
  STATE_COORDS,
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
  formatDateTime,
  getActiveProgramFilter
} from "./auth-guard.js";

const PALETTE = [
  "#1fb8c4", "#ef5a68", "#e0ad48", "#2cc788", "#9b7bf7",
  "#38bdf8", "#fb923c", "#f472b6", "#34d399", "#a3e635"
];

const BASEMAP_DEFS = {
  esri_street: {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
    attribution: "Tiles &copy; Esri &mdash; Source: Esri, HERE, Garmin, OpenStreetMap contributors",
    maxZoom: 18
  },
  esri_gray: {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    attribution: "Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ",
    maxZoom: 16
  },
  osm: {
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 19
  }
};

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
  { id: "mdro_spikes", title: "MDRO 2.0 — Cluster & Spike Watchlist", group: "MDRO 2.0", defaultSpan: 6, kind: "html" },
  { id: "kpi_achievement", title: "MyMedical KPI — Index 1.00 Achievement by Type", group: "KPI & Woundcare", defaultSpan: 6, kind: "chart" },
  { id: "kpi_status", title: "MyMedical KPI — Verification Pipeline Status", group: "KPI & Woundcare", defaultSpan: 6, kind: "chart" },
  { id: "wound_disc", title: "Woundcare — Visits by Clinical Discipline", group: "KPI & Woundcare", defaultSpan: 6, kind: "chart" },
  { id: "wound_usage", title: "Woundcare — Modern vs Conventional Materials", group: "KPI & Woundcare", defaultSpan: 6, kind: "chart" },
  { id: "wound_top_materials", title: "Woundcare — Top 10 Materials & Solutions", group: "KPI & Woundcare", defaultSpan: 6, kind: "html" },
  { id: "mypsq_radar", title: "MyPSQ — Patient Satisfaction Radar (Q1–Q7)", group: "MyPSQ Public", defaultSpan: 6, kind: "chart" },
  { id: "mypsq_infra", title: "MyPSQ — Infrastructure Feedback Tags", group: "MyPSQ Public", defaultSpan: 6, kind: "chart" }
];

const DEFAULT_WIDGETS = [
  { uid: "w-ir-outcome", type: "ir_outcome", span: 6 },
  { uid: "w-mdro-rates", type: "mdro_rates", span: 6 },
  { uid: "w-kpi-ach", type: "kpi_achievement", span: 6 },
  { uid: "w-wound-usage", type: "wound_usage", span: 6 },
  { uid: "w-ir-trend", type: "ir_trend", span: 8 },
  { uid: "w-rca-hier", type: "rca_action_hier", span: 4 },
  { uid: "w-mypsq-radar", type: "mypsq_radar", span: 6 },
  { uid: "w-mdro-spikes", type: "mdro_spikes", span: 6 }
];

const isWebHost = typeof window !== "undefined" && (window.location.protocol === "https:" || window.location.protocol === "http:") && window.self === window.top;

const state = {
  user: null,
  facilities: [],
  records: [],
  publicSubs: [],
  denominators: [],
  forms: [],
  kpiIndicators: [],
  kpiEntries: [],
  widgets: JSON.parse(JSON.stringify(DEFAULT_WIDGETS)),
  charts: {},
  filteredExplorer: [],
  map: null,
  tileLayer: null,
  markerGroup: null,
  mapLayerMode: "states",
  mapBasemapKey: isWebHost ? "osm" : "esri_street",
  mapMetric: "ALL",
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

function inDateRange(dateStr) {
  const dt = String(dateStr || "").slice(0, 10);
  if (!dt) return !state.filters.dateFrom && !state.filters.dateTo;
  if (state.filters.dateFrom && dt < state.filters.dateFrom) return false;
  if (state.filters.dateTo && dt > state.filters.dateTo) return false;
  return true;
}

function matchesActiveProgram(item) {
  const prog = getActiveProgramFilter();
  if (!prog || prog === "ALL") return true;
  if (!item?.program || item.program === "ALL") return true;
  return item.program === prog;
}

function getFilteredRecords() {
  return state.records.filter((r) => {
    if (!matchesActiveProgram(r)) return false;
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

function getFilteredKpiEntries() {
  return state.kpiEntries.filter((e) => {
    if (!matchesActiveProgram(e)) return false;
    if (state.filters.state && e.state !== state.filters.state) return false;
    if (state.filters.facilityId && e.facilityId !== state.filters.facilityId) return false;
    if (state.filters.dateFrom && Number(e.year) < Number(state.filters.dateFrom.slice(0, 4))) return false;
    if (state.filters.dateTo && Number(e.year) > Number(state.filters.dateTo.slice(0, 4))) return false;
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

function computeMdroSpikes(mdroRecs) {
  const series = {};
  mdroRecs.forEach((r) => {
    const dt = String(r.data?.specDate || r.date || "");
    const mIdx = /^\d{4}-\d{2}/.test(dt) ? Math.max(0, Math.min(11, parseInt(dt.slice(5, 7), 10) - 1)) : 0;
    const loc = r.facilityName || "Facility";
    const org = r.data?.organism || "MDRO";
    const key = `${loc}||${org}`;
    if (!series[key]) series[key] = Array(12).fill(0);
    series[key][mIdx]++;
  });

  const signals = [];
  Object.entries(series).forEach(([key, arr]) => {
    const [location, organism] = key.split("||");
    let peakM = 0;
    let obs = 0;
    arr.forEach((v, i) => {
      if (v > obs || (v === obs && i > peakM)) {
        obs = v;
        peakM = i;
      }
    });
    if (obs < 2) return;
    const rest = arr.filter((_, i) => i !== peakM);
    const mean = rest.reduce((a, b) => a + b, 0) / rest.length;
    const sd = Math.sqrt(rest.reduce((acc, v) => acc + (v - mean) ** 2, 0) / rest.length);
    const ratio = mean > 0.01 ? Number((obs / mean).toFixed(1)) : obs;
    let severity = null;
    if (obs >= 3 && (obs > mean + 2 * sd || ratio >= 2.0)) severity = "HIGH";
    else if (obs >= 2 && (obs > mean + sd || ratio >= 1.5)) severity = "WATCH";
    if (severity) {
      signals.push({ location, organism, month: MDRO_DATA.MONTHS[peakM], observed: obs, avg: mean.toFixed(2), ratio, severity });
    }
  });

  return signals.sort((a, b) => (a.severity !== b.severity ? (a.severity === "HIGH" ? -1 : 1) : b.observed - a.observed)).slice(0, 8);
}

function computeAnalyticsSnapshot() {
  const recs = getFilteredRecords();
  const subs = getFilteredPublicSubs();
  const denoms = getFilteredDenominators();
  const kpiEntries = getFilteredKpiEntries();
  const indMap = new Map(state.kpiIndicators.map((i) => [i.id, i]));

  const irs = recs.filter((r) => r.module === "IR");
  const rcas = recs.filter((r) => r.module === "RCA");
  const mdros = recs.filter((r) => r.module === "MDRO");
  const wounds = recs.filter((r) => r.module === "WOUNDCARE");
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
  const mdroSpikes = computeMdroSpikes(mdros);

  const uniqueWounds = new Set(wounds.map((r) => r.woundUid || r.data?.woundUid || r.ref));
  const activeWounds = wounds.filter((r) => (r.data?.outcome || "Active") === "Active").length;

  const approvedKpis = kpiEntries.filter((e) => e.status === "APPROVED");
  let kpiEvalTot = 0;
  let kpiAch100 = 0;
  approvedKpis.forEach((e) => {
    const ind = indMap.get(e.indicatorId);
    if (!ind) return;
    const idx = calcKpiPerfIndex(e.performance, e.appliedTarget || ind.target, ind.perfDirection, ind.xMin, ind.xMax, ind.indexCap);
    if (idx !== "NA" && idx !== "ND") {
      kpiEvalTot++;
      if (parseFloat(idx) >= 1.0) kpiAch100++;
    }
  });
  const kpiAchPct = kpiEvalTot > 0 ? Math.round((kpiAch100 / kpiEvalTot) * 100) : 0;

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
    recs, subs, denoms, kpiEntries, indMap, irs, rcas, mdros, wounds, customs, mypsq,
    irRefs, rcaIrRefs, linkedCount, severeIrs, pendingRca, nearMiss,
    haMdro, haBsi, totalAdm, totalPtDays, haRate100, haRate1000, mdroSpikes,
    uniqueWoundsCount: uniqueWounds.size, activeWounds,
    approvedKpis, kpiEvalTot, kpiAch100, kpiAchPct,
    psqAvg, psqPct,
    psqDomainMeans: psqMeans.map((sum, i) => (psqCounts[i] ? Number((sum / psqCounts[i]).toFixed(2)) : 0))
  };
}

function renderKpiStrip(snap) {
  const root = getEl("an-kpi-grid");
  if (!root) return;
  root.innerHTML = [
    ["IR 3.0 & RCA²", snap.irs.length, `${snap.severeIrs.length} Severe/Death · ${snap.rcas.length} RCA² (${snap.pendingRca} pending)`, "crimson"],
    ["MDRO 2.0 Surveillance", snap.haMdro.length, `${snap.haRate100}/100 Adm · ${snap.haBsi.length} HA-BSI · ${snap.mdroSpikes.length} spike(s)`, ""],
    ["MyMedical KPI (Index 1.00)", `${snap.kpiAchPct}%`, `${snap.kpiAch100}/${snap.kpiEvalTot} Approved KPIs met target`, "emerald"],
    ["KKM Woundcare Registry", snap.wounds.length, `${snap.uniqueWoundsCount} episodes · ${snap.activeWounds} active`, "violet"],
    ["MyPSQ Patient Satisfaction", `${snap.psqPct}%`, `Mean ${snap.psqAvg}/5.00 (${snap.mypsq.length} surveys)`, "brass"],
    ["Published CMS Forms", snap.customs.length, `${state.forms.length} published instrument(s)`, ""]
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
    grid.innerHTML = `<div class="card card-pad w-span-12 empty-state">No widgets pinned to your dashboard. Click <strong>"+ Add Widget"</strong> or build a chart in <strong>Self-Service BI</strong>.</div>`;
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
      state.widgets[i].span = sizes[(sizes.indexOf(state.widgets[i].span) + 1) % sizes.length];
      renderWidgetsGrid(computeAnalyticsSnapshot());
    });
  });
  grid.querySelectorAll("[data-w-del]").forEach((b) => {
    b.addEventListener("click", () => {
      state.widgets.splice(Number(b.dataset.wDel), 1);
      renderWidgetsGrid(computeAnalyticsSnapshot());
    });
  });

  state.widgets.forEach((w) => populateWidgetContent(w, snap));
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
    renderChart(cid, "doughnut", labels, [{
      data: labels.map((l) => map[l]),
      backgroundColor: ["#2cc788", "#38bdf8", "#e0ad48", "#ef5a68", "#991b1b", "#9b7bf7"],
      borderWidth: 0
    }]);
    return;
  }

  if (w.type === "ir_category") {
    const counts = {};
    snap.irs.forEach((r) => {
      const list = Array.isArray(r.data?.categoryLabels) && r.data.categoryLabels.length
        ? r.data.categoryLabels
        : IR_DATA.CATEGORIES.filter((c) => r.data?.categories?.[c.key]).map((c) => c.label);
      list.forEach((lbl) => {
        const short = lbl.length > 34 ? lbl.slice(0, 32) + "…" : lbl;
        counts[short] = (counts[short] || 0) + 1;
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
      Object.entries(r.data?.departments || {}).forEach(([k, v]) => {
        if (k !== "othersText" && v === true) counts[k] = (counts[k] || 0) + 1;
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
    snap.irs.forEach((r) => { if (r.state) counts[r.state] = (counts[r.state] || 0) + 1; });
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
    snap.rcas.forEach((r) => (r.data?.actionPlan || []).forEach((a) => { if (h[a.hierarchy] !== undefined) h[a.hierarchy]++; }));
    renderChart(cid, "doughnut", Object.keys(h), [{
      data: Object.values(h),
      backgroundColor: ["#2cc788", "#1fb8c4", "#e0ad48"],
      borderWidth: 0
    }]);
    return;
  }

  if (w.type === "rca_action_status") {
    const s = Object.fromEntries(RCA_DATA.ACTION_STATUSES.map((k) => [k, 0]));
    snap.rcas.forEach((r) => (r.data?.actionPlan || []).forEach((a) => { if (s[a.status] !== undefined) s[a.status]++; }));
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
      label: denom > 0 ? "Rate / 100 Admissions" : "HA Case Count",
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

  if (w.type === "mdro_spikes") {
    const box = getEl(`wb-${w.uid}`);
    if (!box) return;
    if (!snap.mdroSpikes.length) {
      box.innerHTML = `<div class="empty-state" style="padding:2rem;">All monthly MDRO counts are within expected statistical baseline limits (&le; &mu; + 2&sigma;).</div>`;
      return;
    }
    box.innerHTML = `
      <table class="tbl">
        <thead><tr><th>Level</th><th>Facility</th><th>Organism</th><th>Peak</th><th class="text-center">Obs / Avg</th></tr></thead>
        <tbody>
          ${snap.mdroSpikes.map((s) => `
            <tr>
              <td><span class="tag ${s.severity === "HIGH" ? "tag-crimson" : "tag-brass"}">${s.severity}</span></td>
              <td style="font-weight:700;font-size:0.74rem;">${esc(s.location)}</td>
              <td><span class="tag tag-accent">${esc(s.organism)}</span></td>
              <td class="font-mono" style="font-size:0.72rem;">${esc(s.month)}</td>
              <td class="text-center font-mono" style="font-weight:800;color:var(--crimson);">${s.observed} / ${s.avg} (${s.ratio}×)</td>
            </tr>`).join("")}
        </tbody>
      </table>`;
    return;
  }

  if (w.type === "kpi_achievement") {
    const byType = {};
    snap.approvedKpis.forEach((e) => {
      const ind = snap.indMap.get(e.indicatorId);
      if (!ind) return;
      const pt = ind.programType || "HPIA";
      const idx = calcKpiPerfIndex(e.performance, e.appliedTarget || ind.target, ind.perfDirection, ind.xMin, ind.xMax, ind.indexCap);
      if (idx === "NA" || idx === "ND") return;
      if (!byType[pt]) byType[pt] = { ach: 0, tot: 0 };
      byType[pt].tot++;
      if (parseFloat(idx) >= 1.0) byType[pt].ach++;
    });
    const labels = Object.keys(byType);
    const pcts = labels.map((l) => (byType[l].tot ? Math.round((byType[l].ach / byType[l].tot) * 100) : 0));
    renderChart(cid, "bar", labels.length ? labels : ["No Approved KPI"], [{
      label: "% Index 1.00 Achieved",
      data: labels.length ? pcts : [0],
      backgroundColor: ["#2cc788", "#1fb8c4", "#e0ad48", "#9b7bf7"],
      borderRadius: 4
    }], { showLegend: false });
    return;
  }

  if (w.type === "kpi_status") {
    const map = { DRAFT: 0, PENDING_FACILITY: 0, PENDING_JKN: 0, VERIFIED: 0, APPROVED: 0, REJECTED: 0 };
    snap.kpiEntries.forEach((e) => { if (map[e.status] !== undefined) map[e.status]++; });
    renderChart(cid, "doughnut", ["Draft", "Pending Fac.", "Pending JKN", "Verified", "Approved", "Rejected"], [{
      data: Object.values(map),
      backgroundColor: ["#9b7bf7", "#e0ad48", "#fb923c", "#1fb8c4", "#2cc788", "#ef5a68"],
      borderWidth: 0
    }]);
    return;
  }

  if (w.type === "wound_disc") {
    const counts = {};
    snap.wounds.forEach((r) => {
      const d = r.data?.discipline || "Unspecified";
      counts[d] = (counts[d] || 0) + 1;
    });
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 10);
    renderChart(cid, "bar", sorted.length ? sorted.map(([k]) => k) : ["No data"], [{
      label: "Visits",
      data: sorted.length ? sorted.map(([, v]) => v) : [0],
      backgroundColor: "#9b7bf7cc",
      borderRadius: 4
    }], { showLegend: false });
    return;
  }

  if (w.type === "wound_usage") {
    let md = 0, cd = 0, ms = 0, cs = 0;
    snap.wounds.forEach((r) => {
      const d = r.data || {};
      if (d.solution) { if (d.solutionCategory === "Modern") ms++; else cs++; }
      if (d.dressing1) { if (d.dressing1Category === "Modern") md++; else cd++; }
      if (d.dressing2) { if (d.dressing2Category === "Modern") md++; else cd++; }
    });
    renderChart(cid, "doughnut", ["Modern Dressing", "Conv. Dressing", "Modern Solution", "Conv. Solution"], [{
      data: [md, cd, ms, cs],
      backgroundColor: ["#2cc788", "#e0ad48", "#1fb8c4", "#ef5a68"],
      borderWidth: 0
    }]);
    return;
  }

  if (w.type === "wound_top_materials") {
    const box = getEl(`wb-${w.uid}`);
    if (!box) return;
    const mat = {};
    snap.wounds.forEach((r) => {
      const d = r.data || {};
      [d.solution, d.dressing1, d.dressing2].filter(Boolean).forEach((m) => { mat[m] = (mat[m] || 0) + 1; });
    });
    const top = Object.entries(mat).sort((a, b) => b[1] - a[1]).slice(0, 10);
    box.innerHTML = top.length
      ? `<div style="display:flex;flex-wrap:wrap;gap:0.45rem;">${top.map(([k, v]) => `<span class="tag tag-violet" style="padding:0.35rem 0.65rem;font-size:0.74rem;">${esc(k)} <strong class="font-mono" style="margin-left:0.25rem;">(${v})</strong></span>`).join("")}</div>`
      : `<div class="empty-state" style="padding:2rem;">No Woundcare dressing or solution records in active filter.</div>`;
    return;
  }

  if (w.type === "mypsq_radar") {
    const labels = ["Q1 Quality", "Q2 Competence", "Q3 Respect", "Q4 Comm.", "Q5 Cost", "Q6 Time", "Q7 Access"];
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
      String(s.payload?.tagFasiliti || "").split(",").map((x) => x.trim()).filter(Boolean).forEach((t) => {
        counts[t] = (counts[t] || 0) + 1;
      });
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

function computeGeoSummary(snap) {
  const byState = {};
  STATES.forEach((st) => {
    byState[st] = { state: st, ir: 0, severe: 0, mdro: 0, habsi: 0, wound: 0, kpiApp: 0, mypsq: 0, custom: 0, total: 0, facilities: 0 };
  });
  state.facilities.forEach((f) => {
    if (byState[f.state]) byState[f.state].facilities++;
  });

  const byFac = new Map();
  state.facilities.forEach((f) => {
    byFac.set(f.id, { fac: f, ir: 0, severe: 0, mdro: 0, habsi: 0, wound: 0, kpiApp: 0, mypsq: 0, custom: 0, total: 0 });
  });

  const bump = (st, fid, fn) => {
    if (byState[st]) fn(byState[st]);
    if (fid && byFac.has(fid)) fn(byFac.get(fid));
  };

  snap.irs.forEach((r) => bump(r.state, r.facilityId, (o) => {
    o.ir++;
    o.total++;
    if (r.data?.outcome === "Severe" || r.data?.outcome === "Death") o.severe++;
  }));
  snap.mdros.forEach((r) => bump(r.state, r.facilityId, (o) => {
    o.mdro++;
    o.total++;
    if ((r.data?.hcai || "").startsWith("HA") && r.data?.infectionType === "BSI") o.habsi++;
  }));
  snap.wounds.forEach((r) => bump(r.state, r.facilityId, (o) => {
    o.wound++;
    o.total++;
  }));
  snap.customs.forEach((r) => bump(r.state, r.facilityId, (o) => {
    o.custom++;
    o.total++;
  }));
  snap.approvedKpis.forEach((e) => bump(e.state, e.facilityId, (o) => {
    o.kpiApp++;
    o.total++;
  }));
  snap.mypsq.forEach((s) => bump(s.state, s.facilityId, (o) => {
    o.mypsq++;
    o.total++;
  }));

  return { byState, byFac };
}

function metricValueFromStat(s, metric) {
  if (metric === "IR") return s.ir;
  if (metric === "SEVERE") return s.severe;
  if (metric === "MDRO") return s.mdro;
  if (metric === "WOUND") return s.wound;
  if (metric === "KPI") return s.kpiApp;
  if (metric === "MYPSQ") return s.mypsq;
  return s.total;
}

function initNationalMapIfNeeded() {
  if (state.map || typeof window.L === "undefined") return;
  const el = getEl("an-malaysia-map");
  if (!el) return;

  state.map = window.L.map(el, {
    center: [4.2, 108.9],
    zoom: 6,
    minZoom: 5,
    maxZoom: 18,
    zoomControl: true
  });
  state.markerGroup = window.L.layerGroup().addTo(state.map);
  applyMapBasemap(state.mapBasemapKey);
  renderNationalMap(computeAnalyticsSnapshot());
}

function applyMapBasemap(key) {
  if (!state.map || !BASEMAP_DEFS[key]) return;
  if (state.tileLayer) state.map.removeLayer(state.tileLayer);
  const def = BASEMAP_DEFS[key];
  let errCount = 0;

  state.tileLayer = window.L.tileLayer(def.url, {
    attribution: def.attribution,
    maxZoom: def.maxZoom
  });
  if (key === "osm") {
    state.tileLayer.on("tileerror", () => {
      errCount++;
      if (errCount === 2 && state.mapBasemapKey === "osm") {
        state.mapBasemapKey = "esri_street";
        updateMapControlButtons();
        applyMapBasemap("esri_street");
        showToast("Switched basemap to keyless Esri Street Map.", "info");
      }
    });
  }
  state.tileLayer.addTo(state.map);
}

function updateMapControlButtons() {
  document.querySelectorAll("[data-map-layer]").forEach((b) => {
    b.classList.toggle("active", b.dataset.mapLayer === state.mapLayerMode);
  });
  document.querySelectorAll("[data-map-style]").forEach((b) => {
    b.classList.toggle("active", b.dataset.mapStyle === state.mapBasemapKey);
  });
}

function zoomMapRegion(region) {
  if (!state.map) return;
  if (region === "all") state.map.flyTo([4.2, 108.9], 6, { duration: 0.7 });
  else if (region === "peninsular") state.map.flyTo([4.1, 102.2], 7, { duration: 0.7 });
  else if (region === "klang") state.map.flyTo([3.12, 101.65], 11, { duration: 0.7 });
  else if (region === "borneo") state.map.flyTo([3.9, 114.6], 7, { duration: 0.7 });
}

function applyMapFilterAndJump(stateName = "", facId = "") {
  const stSel = getEl("flt-state");
  const fSel = getEl("flt-facility");
  if (stateName && Array.from(stSel.options).some((o) => o.value === stateName)) {
    stSel.value = stateName;
    stSel.dispatchEvent(new Event("change"));
  }
  if (facId && Array.from(fSel.options).some((o) => o.value === facId)) {
    fSel.value = facId;
    fSel.dispatchEvent(new Event("change"));
  }
  setAnalyticsTab("overview");
  showToast(`Dashboard filtered to ${facId ? (fSel.selectedOptions[0]?.textContent || stateName) : stateName}.`, "info");
}

function renderNationalMap(snap) {
  const { byState, byFac } = computeGeoSummary(snap);
  const metric = state.mapMetric || "ALL";

  const tbody = getEl("an-map-state-tbody");
  if (tbody) {
    const sorted = Object.values(byState).sort((a, b) => b.total - a.total || a.state.localeCompare(b.state));
    tbody.innerHTML = sorted.map((s) => `
      <tr style="cursor:pointer;" data-mstate-row="${esc(s.state)}">
        <td style="font-weight:700;">${esc(s.state)}</td>
        <td class="text-center font-mono">${s.ir}${s.severe ? ` <span class="tag tag-crimson">${s.severe}</span>` : ""}</td>
        <td class="text-center font-mono">${s.mdro}</td>
        <td class="text-center font-mono">${s.wound}</td>
        <td class="text-center font-mono">${s.kpiApp}</td>
        <td class="text-center font-mono">${s.mypsq}</td>
        <td class="text-right font-mono" style="font-weight:800;color:var(--accent);">${s.total}</td>
      </tr>`).join("");

    tbody.querySelectorAll("[data-mstate-row]").forEach((tr) => {
      tr.addEventListener("click", () => applyMapFilterAndJump(tr.dataset.mstateRow, ""));
    });
  }

  if (!state.map || !state.markerGroup || typeof window.L === "undefined") return;
  state.markerGroup.clearLayers();
  const legend = getEl("an-map-legend");

  if (state.mapLayerMode === "states") {
    STATES.forEach((st) => {
      const coords = STATE_COORDS[st];
      if (!coords) return;
      const s = byState[st];
      const val = metricValueFromStat(s, metric);
      const color = s.severe > 0 || s.habsi > 0 ? "#ef5a68" : val > 0 ? "#0d8590" : "#64748b";
      const size = Math.round(Math.min(44, Math.max(22, 20 + Math.sqrt(val) * 4.5)));
      const fontSize = size >= 30 ? "11px" : "9.5px";

      const icon = window.L.divIcon({
        html: `<div class="myq-map-marker" style="width:${size}px;height:${size}px;background:${color};opacity:${val > 0 ? "0.94" : "0.68"};font-size:${fontSize};">${val > 0 ? val : ""}</div>`,
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
        popupAnchor: [0, -(size / 2 + 4)],
        className: ""
      });

      const marker = window.L.marker(coords, { icon, title: `${st} (${val})` });
      marker.bindPopup(`
        <div style="min-width:195px;color:#0f172a;">
          <div style="font-size:13px;font-weight:800;color:#0b242b;margin-bottom:4px;">${esc(st)}</div>
          <div style="font-size:11px;line-height:1.6;">
            IR 3.0 Incidents: <strong>${s.ir}</strong> (Severe/Death: <strong style="color:#cc2938;">${s.severe}</strong>)<br>
            MDRO 2.0 Cases: <strong>${s.mdro}</strong> (HA-BSI: <strong>${s.habsi}</strong>)<br>
            Woundcare Visits: <strong>${s.wound}</strong><br>
            Approved KPIs: <strong>${s.kpiApp}</strong> · MyPSQ: <strong>${s.mypsq}</strong>
          </div>
          <button type="button" class="myq-popup-filter-btn" data-pop-state="${esc(st)}"
            style="margin-top:8px;width:100%;padding:6px 10px;border-radius:8px;border:none;background:#0e7c86;color:#fff;font-size:11px;font-weight:700;cursor:pointer;">
            Filter Analytics to ${esc(st)} →
          </button>
        </div>`);

      marker.on("popupopen", (ev) => {
        const btn = ev.popup.getElement()?.querySelector(".myq-popup-filter-btn");
        if (btn) btn.addEventListener("click", () => applyMapFilterAndJump(btn.dataset.popState, ""));
      });
      state.markerGroup.addLayer(marker);
    });

    if (legend) {
      legend.innerHTML = `
        <div style="font-weight:800;margin-bottom:0.15rem;">State Coverage (${esc(metric)})</div>
        <div><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:#ef5a68;margin-right:5px;"></span>Severe IR / HA-BSI Alert</div>
        <div><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:#0d8590;margin-right:5px;"></span>Active Surveillance Volume</div>
        <div><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:#64748b;margin-right:5px;"></span>No Records in Scope</div>`;
    }
  } else {
    byFac.forEach((s) => {
      const f = s.fac;
      if (!Number.isFinite(Number(f.lat)) || !Number.isFinite(Number(f.lng))) return;
      const val = metricValueFromStat(s, metric);
      if (val === 0 && f.type.includes("Non-Specialist")) return;
      const color = s.severe > 0 || s.habsi > 0 ? "#ef5a68" : f.type.includes("Clinic") ? "#9b7bf7" : val > 0 ? "#0d8590" : "#64748b";
      const size = val > 0 ? Math.min(28, 16 + Math.round(Math.sqrt(val) * 2.5)) : 13;

      const icon = window.L.divIcon({
        html: `<div class="myq-map-marker" style="width:${size}px;height:${size}px;background:${color};font-size:9px;">${val > 0 && size >= 18 ? val : ""}</div>`,
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
        popupAnchor: [0, -(size / 2 + 4)],
        className: ""
      });

      const marker = window.L.marker([Number(f.lat), Number(f.lng)], { icon, title: `${f.name} (${val})` });
      marker.bindPopup(`
        <div style="min-width:210px;color:#0f172a;">
          <div style="font-size:10px;font-weight:800;color:#0e7c86;text-transform:uppercase;">${esc(f.type)} · ${esc(f.kpiType || "")}</div>
          <div style="font-size:12.5px;font-weight:800;margin-top:2px;">${esc(f.name)}</div>
          <div style="font-size:11px;color:#475569;margin-bottom:5px;">${esc(f.state)}</div>
          <div style="font-size:11px;line-height:1.55;">
            IR: <strong>${s.ir}</strong> · MDRO: <strong>${s.mdro}</strong> · Wound: <strong>${s.wound}</strong><br>
            KPI Approved: <strong>${s.kpiApp}</strong> · MyPSQ: <strong>${s.mypsq}</strong>
          </div>
          <button type="button" class="myq-popup-fac-btn" data-pop-state="${esc(f.state)}" data-pop-fac="${esc(f.id)}"
            style="margin-top:8px;width:100%;padding:6px 10px;border-radius:8px;border:none;background:#0e7c86;color:#fff;font-size:11px;font-weight:700;cursor:pointer;">
            Filter to This Facility →
          </button>
        </div>`);

      marker.on("popupopen", (ev) => {
        const btn = ev.popup.getElement()?.querySelector(".myq-popup-fac-btn");
        if (btn) btn.addEventListener("click", () => applyMapFilterAndJump(btn.dataset.popState, btn.dataset.popFac));
      });
      state.markerGroup.addLayer(marker);
    });

    if (legend) {
      legend.innerHTML = `
        <div style="font-weight:800;margin-bottom:0.15rem;">Facility Pins</div>
        <div><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:#ef5a68;margin-right:5px;"></span>Severe IR / HA-BSI Alert</div>
        <div><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:#0d8590;margin-right:5px;"></span>Active Hospital</div>
        <div><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:#9b7bf7;margin-right:5px;"></span>Health / Dental Clinic</div>`;
    }
  }
}

function getBiDimensionsForSource(src) {
  if (src === "IR") return [["outcome", "Outcome Severity"], ["incidentType", "Actual vs Near Miss"], ["state", "State"], ["facilityName", "Facility"], ["program", "Programme"], ["patientType", "Patient Type"], ["month", "Month (YYYY-MM)"]];
  if (src === "RCA") return [["state", "State"], ["facilityName", "Facility"], ["status", "Workflow Status"], ["incidentType", "Incident Type"], ["month", "Month (YYYY-MM)"]];
  if (src === "MDRO") return [["organism", "Organism Isolated"], ["hcai", "HCAI Classification"], ["department", "Department"], ["infectionType", "Infection Type"], ["isolateStatus", "Isolate Status"], ["specimen", "Specimen Type"], ["outcome", "1-Month Outcome"], ["state", "State"], ["facilityName", "Facility"], ["month", "Month (YYYY-MM)"]];
  if (src === "WOUNDCARE") return [["woundType", "Wound Type"], ["discipline", "Clinical Discipline"], ["outcome", "Clinical Outcome"], ["visitStatus", "Kes Baru vs Ulangan"], ["patientType", "Outpatient vs Inpatient"], ["solutionCategory", "Solution (Modern/Conv)"], ["dressing1Category", "Dressing 1 (Modern/Conv)"], ["state", "State"], ["facilityName", "Facility"], ["month", "Month (YYYY-MM)"]];
  if (src === "KPI") return [["discipline", "Discipline"], ["programType", "Program Type"], ["kpiType", "Facility Benchmark Type"], ["status", "Verification Status"], ["state", "State"], ["facilityName", "Facility"]];
  if (src === "MYPSQ") return [["facilityName", "Facility"], ["state", "State"], ["treatmentType", "Inpatient vs Outpatient"], ["jabatan", "Clinical Service"], ["language", "Survey Language"]];
  if (src.startsWith("CS:")) {
    const fDef = state.forms.find((x) => x.id === src.slice(3));
    const base = [["facilityName", "Facility"], ["state", "State"], ["status", "Workflow Status"], ["month", "Month (YYYY-MM)"]];
    const dyn = (fDef?.fields || []).filter((f) => ["select", "radio", "text", "date"].includes(f.type)).map((f) => [f.key, f.label]);
    return [...base, ...dyn];
  }
  return [["state", "State"], ["facilityName", "Facility"]];
}

function getBiNumericFieldsForSource(src) {
  if (src === "KPI") return [["__count", "Entry Count"], ["performance", "Performance Score"], ["perfIndex", "Benchmark Index (0–1)"]];
  if (src === "WOUNDCARE") return [["__count", "Visit Count"], ["areaCm2", "Wound Area (cm²)"], ["age", "Patient Age"]];
  if (src === "MYPSQ") return [["__count", "Record Count"], ["q1", "Q1 Quality"], ["q2", "Q2 Competence"], ["q3", "Q3 Respect"], ["q4", "Q4 Communication"], ["q5", "Q5 Cost"], ["q6", "Q6 Time"], ["q7", "Q7 Access"], ["skorFasiliti", "Infra Score"]];
  if (src.startsWith("CS:")) {
    const fDef = state.forms.find((x) => x.id === src.slice(3));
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
      state: s.state, facilityName: s.facilityName, treatmentType: s.treatmentType, language: s.language, month: String(s.submittedAt || "").slice(0, 7), ...(s.payload || {})
    }));
  } else if (source === "KPI") {
    const indMap = new Map(state.kpiIndicators.map((i) => [i.id, i]));
    rows = getFilteredKpiEntries().map((e) => {
      const ind = indMap.get(e.indicatorId) || {};
      const idx = calcKpiPerfIndex(e.performance, e.appliedTarget || ind.target, ind.perfDirection, ind.xMin, ind.xMax, ind.indexCap);
      return { ...e, perfIndex: idx === "NA" || idx === "ND" ? "" : Number(idx) };
    });
  } else if (source.startsWith("CS:")) {
    const fid = source.slice(3);
    rows = getFilteredRecords().filter((r) => r.module === "CUSTOM" && r.customFormId === fid).map((r) => ({
      state: r.state, facilityName: r.facilityName, status: r.status, program: r.program, month: String(r.date || "").slice(0, 7), ...(r.data || {})
    }));
  } else {
    rows = getFilteredRecords().filter((r) => r.module === source).map((r) => ({
      state: r.state, facilityName: r.facilityName, status: r.status, program: r.program, month: String(r.date || "").slice(0, 7), ...(r.data || {})
    }));
  }

  const buckets = {};
  rows.forEach((row) => {
    const key = String(row[dimension] || "Unspecified");
    if (!buckets[key]) buckets[key] = { count: 0, sum: 0, numCount: 0 };
    buckets[key].count += 1;
    if (metric && metric !== "__count") {
      const rawVal = metric.startsWith("__fm:") ? row.__formulas?.[metric.slice(5)] : row[metric];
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
      val = agg === "sum" ? Number(b.sum.toFixed(2)) : b.numCount ? Number((b.sum / b.numCount).toFixed(3)) : 0;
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
    ["KPI", "MyMedical KPI (HPIA & CliSQi)"],
    ["WOUNDCARE", "KKM Woundcare Registry"],
    ["MYPSQ", "MyPSQ Patient Satisfaction"],
    ...state.forms.map((f) => [`CS:${f.id}`, `[CMS Form] ${f.name}`])
  ];
  srcSel.innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
  if (prev && opts.some(([v]) => v === prev)) srcSel.value = prev;
  updateBiDimensionAndMetricSelects();
}

function updateBiDimensionAndMetricSelects() {
  const src = gv("bi-source");
  getEl("bi-dimension").innerHTML = getBiDimensionsForSource(src).map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
  getEl("bi-metric").innerHTML = getBiNumericFieldsForSource(src).map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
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
  const fFlag = gv("exp-flag");

  let rows = [...snap.recs];
  if (fMod && fMod !== "ALL") rows = rows.filter((r) => r.module === fMod);
  if (fFlag === "FLAGGED") rows = rows.filter((r) => r.isFlagged);
  if (q) {
    rows = rows.filter((r) => {
      const hay = `${r.ref} ${r.woundUid || ""} ${r.facilityName} ${r.state} ${r.module} ${r.data?.organism || ""} ${r.data?.woundType || ""} ${r.data?.outcome || ""} ${r.customFormName || ""}`.toLowerCase();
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

  const modClsMap = { IR: "tag-crimson", RCA: "tag-brass", MDRO: "tag-accent", WOUNDCARE: "tag-violet", CUSTOM: "tag-emerald" };

  tbody.innerHTML = rows.slice(0, 250).map((r) => {
    const d = r.data || {};
    const detail = r.module === "IR"
      ? `${d.incidentType || "Actual"} · ${d.outcome || "None"}`
      : r.module === "RCA"
        ? `${d.incidentType || "RCA²"} (${(d.actionPlan || []).length} actions)`
        : r.module === "MDRO"
          ? `${d.organism || "MDRO"} · ${d.infectionType || d.isolateStatus || ""} (${d.hcai || ""})`
          : r.module === "WOUNDCARE"
            ? `${d.visitStatus || "Visit"} · ${d.woundType || "Wound"} · ${d.outcome || "Active"}`
            : r.customFormName || r.program;
    const stageLbl = ["DRAFT", "REJECTED", "UNLOCKED"].includes(r.status) ? LIFECYCLE_LABEL[r.status] : (TIER_LABEL[getCurrentStage(r)] || r.status);

    return `
      <tr>
        <td><span class="tag ${modClsMap[r.module] || "tag-accent"}">${esc(r.module)}</span></td>
        <td class="font-mono" style="font-weight:700;">${esc(r.ref)}${r.isFlagged ? ` <span class="tag tag-crimson">⚑</span>` : ""}</td>
        <td>${esc(r.date || "—")}</td>
        <td><div style="font-weight:700;">${esc(r.facilityName)}</div><div style="font-size:0.72rem;color:var(--muted);">${esc(r.state)}</div></td>
        <td style="max-width:16rem;font-size:0.78rem;">${esc(detail)}</td>
        <td style="font-size:0.72rem;color:var(--muted);">${esc(r.program || "—")}</td>
        <td><span class="tag ${r.status === "FINAL" ? "tag-emerald" : r.status === "REJECTED" ? "tag-crimson" : "tag-accent"}">${esc(stageLbl)}</span></td>
        <td class="text-right"><a href="./index.html#open:${encodeURIComponent(r.id)}" class="btn btn-xs">Open</a></td>
      </tr>`;
  }).join("");
}

function renderAllViews() {
  const snap = computeAnalyticsSnapshot();
  renderKpiStrip(snap);
  renderWidgetsGrid(snap);
  renderNationalMap(snap);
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
  const groups = ["IR & RCA²", "MDRO 2.0", "KPI & Woundcare", "MyPSQ Public"];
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
      showToast(`Added "${meta.title}". Click "Save Layout" to persist.`, "ok");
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
  } else if (mode === "mdro_xlsx" || mode === "mdro_core_xlsx") {
    if (!snap.mdros.length) return showToast("No MDRO records in active filter.", "warn");
    exportMdroWorkbook(snap.mdros, snap.totalAdm, snap.totalPtDays, state.filters.state || "Scoped", mode === "mdro_core_xlsx" ? "core" : "full");
  } else if (mode === "wound_per_xlsx") {
    if (!snap.wounds.length) return showToast("No Woundcare records in active filter.", "warn");
    exportWoundcarePerReport(snap.wounds, state.filters.state || "Scoped");
  } else if (mode === "kpi_xlsx") {
    if (!snap.kpiEntries.length) return showToast("No KPI entries in active filter.", "warn");
    const indObjMap = Object.fromEntries(state.kpiIndicators.map((i) => [i.id, i]));
    exportKpiEntriesWorkbook(snap.kpiEntries, indObjMap, state.filters.state || "Scoped");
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
    const headers = ["Module", "RefNo", "Date", "Program", "State", "Facility", "Status", "Flagged", "MaskedIdentifier"];
    const rows = state.filteredExplorer.map((r) => [
      r.module, r.ref, r.date, r.program || "", r.state, r.facilityName, r.status,
      r.isFlagged ? (r.flagReasons || []).join("; ") : "NO",
      getMaskedField(r.data?.patientRN || r.data?.mrn || r.data?.patientIc || "", "id")
    ]);
    downloadCsv(toCsv(headers, rows), `MyQCore_Explorer_${dt}.csv`);
  } else if (mode === "pdf") {
    printExecutiveReport(snap);
  }

  writeAuditLog({
    action: "ANALYTICS_EXPORT",
    module: "ANALYTICS",
    details: `Exported ${mode} (${snap.recs.length} clinical records, ${snap.kpiEntries.length} KPI entries)`
  }, state.user);
  if (mode !== "pdf") showToast(`Export completed (${mode}).`, "ok");
}

function printExecutiveReport(snap) {
  const header = buildOfficialPrintHeader(
    "EXECUTIVE QUALITY & RISK SURVEILLANCE REPORT",
    "Consolidated Multi-Programme Analytics · Ministry of Health Malaysia",
    [
      ["Programme", getActiveProgramFilter()],
      ["Scope", state.filters.state || state.user.facilityName || "All Authorized Scope"],
      ["Period", `${state.filters.dateFrom || "Start"} to ${state.filters.dateTo || "Present"}`],
      ["Generated", formatDateTime(new Date().toISOString())]
    ]
  );

  const html = `
    ${header}
    <table style="width:100%;border-collapse:collapse;font-size:9pt;margin-bottom:14px;">
      <tr style="background:#f1f5f9;">
        <th style="padding:7px;border:1px solid #cbd5e1;">IR 3.0 (Severe)</th>
        <th style="padding:7px;border:1px solid #cbd5e1;">RCA² (Linked)</th>
        <th style="padding:7px;border:1px solid #cbd5e1;">HA-MDRO (HA-BSI)</th>
        <th style="padding:7px;border:1px solid #cbd5e1;">KPI Index 1.00</th>
        <th style="padding:7px;border:1px solid #cbd5e1;">Woundcare Visits</th>
        <th style="padding:7px;border:1px solid #cbd5e1;">MyPSQ Score</th>
      </tr>
      <tr>
        <td style="padding:8px;border:1px solid #cbd5e1;text-align:center;font-weight:800;">${snap.irs.length} (${snap.severeIrs.length})</td>
        <td style="padding:8px;border:1px solid #cbd5e1;text-align:center;font-weight:800;">${snap.rcas.length} (${snap.linkedCount})</td>
        <td style="padding:8px;border:1px solid #cbd5e1;text-align:center;font-weight:800;">${snap.haMdro.length} (${snap.haBsi.length})</td>
        <td style="padding:8px;border:1px solid #cbd5e1;text-align:center;font-weight:800;color:#138a5a;">${snap.kpiAchPct}%</td>
        <td style="padding:8px;border:1px solid #cbd5e1;text-align:center;font-weight:800;">${snap.wounds.length} (${snap.uniqueWoundsCount} ep)</td>
        <td style="padding:8px;border:1px solid #cbd5e1;text-align:center;font-weight:800;">${snap.psqPct}% (n=${snap.mypsq.length})</td>
      </tr>
    </table>
    <div style="font-size:10pt;font-weight:800;margin-bottom:6px;">RECENT SCOPED SURVEILLANCE RECORDS (TOP 30)</div>
    <table style="width:100%;border-collapse:collapse;font-size:8.5pt;">
      <thead><tr style="background:#f8fafc;"><th style="padding:5px;border:1px solid #cbd5e1;text-align:left;">Module</th><th style="padding:5px;border:1px solid #cbd5e1;text-align:left;">Ref No</th><th style="padding:5px;border:1px solid #cbd5e1;text-align:left;">Date</th><th style="padding:5px;border:1px solid #cbd5e1;text-align:left;">Facility</th><th style="padding:5px;border:1px solid #cbd5e1;text-align:left;">Status</th></tr></thead>
      <tbody>
        ${snap.recs.slice(0, 30).map((r) => `<tr><td style="padding:4px 5px;border:1px solid #cbd5e1;">${esc(r.module)}</td><td style="padding:4px 5px;border:1px solid #cbd5e1;">${esc(r.ref)}</td><td style="padding:4px 5px;border:1px solid #cbd5e1;">${esc(r.date)}</td><td style="padding:4px 5px;border:1px solid #cbd5e1;">${esc(r.facilityName)}</td><td style="padding:4px 5px;border:1px solid #cbd5e1;">${esc(TIER_LABEL[getCurrentStage(r)] || r.status)}</td></tr>`).join("")}
      </tbody>
    </table>`;
  printHtmlSheet(html);
}

function setAnalyticsTab(tab) {
  document.querySelectorAll("[data-an-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.anTab === tab);
  });
  ["overview", "map", "bi", "explorer", "exports"].forEach((k) => {
    getEl(`an-pane-${k}`)?.classList.toggle("active", k === tab);
  });
  if (tab === "map") {
    setTimeout(() => {
      initNationalMapIfNeeded();
      if (state.map) state.map.invalidateSize();
    }, 100);
  }
  if (tab === "bi") renderBiPreviewChart();
}

export async function initAnalytics(profile) {
  state.user = profile;

  const [facilities, records, publicSubs, denominators, forms, kpiInds, kpiEntries, savedLayout] = await Promise.all([
    listFacilities(),
    listRecords(profile),
    listPublicSubmissions(profile),
    listMdroDenominators(profile),
    listFormDefinitions(false),
    listKpiIndicators(profile, null, true).catch(() => []),
    listKpiEntries(profile).catch(() => []),
    getUserDashboardLayout(profile.uid)
  ]);

  state.facilities = facilities;
  state.records = records;
  state.publicSubs = publicSubs;
  state.denominators = denominators;
  state.forms = forms;
  state.kpiIndicators = kpiInds;
  state.kpiEntries = kpiEntries;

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

  document.querySelectorAll("[data-map-layer]").forEach((b) => {
    b.addEventListener("click", () => {
      state.mapLayerMode = b.dataset.mapLayer;
      updateMapControlButtons();
      renderNationalMap(computeAnalyticsSnapshot());
    });
  });
  document.querySelectorAll("[data-map-style]").forEach((b) => {
    b.addEventListener("click", () => {
      state.mapBasemapKey = b.dataset.mapStyle;
      updateMapControlButtons();
      if (state.map) applyMapBasemap(state.mapBasemapKey);
    });
  });
  document.querySelectorAll("[data-map-zoom]").forEach((b) => {
    b.addEventListener("click", () => zoomMapRegion(b.dataset.mapZoom));
  });
  getEl("an-map-metric")?.addEventListener("change", (e) => {
    state.mapMetric = e.target.value;
    renderNationalMap(computeAnalyticsSnapshot());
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

  ["exp-search", "exp-mod", "exp-flag"].forEach((id) => {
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
  window.addEventListener("myq:program-change", () => {
    renderAllViews();
  });

  updateMapControlButtons();
  populateGlobalFilters();
  populateBiControls();
  renderAllViews();
}
