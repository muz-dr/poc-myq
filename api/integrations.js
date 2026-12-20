import {
  uuid,
  sanitizeText,
  escapeCsvCell,
  encryptPIIFields,
  validateUploadFile,
  getMaskedField,
  parseMyKad,
  evaluateKpiFormula,
  calcKpiPerfIndex,
  TIER_LABEL
} from "./security.js";
import {
  listFacilities,
  resolveStagesForFacility,
  createRecord
} from "./db.js";
import {
  STATES,
  PROGRAMS,
  FACILITY_TYPES,
  KPI_FACILITY_TYPES,
  inferKpiFacilityType,
  MDRO_DATA,
  IR_DATA,
  RCA_DATA,
  KPI_DATA,
  WOUNDCARE_DATA
} from "../js/master-data.js";

const MDRO_PII_FIELDS = [
  { key: "patientName", kind: "name" },
  { key: "mrn", kind: "id" },
  { key: "icPassport", kind: "id" }
];

const WOUND_PII_FIELDS = [
  { key: "patientName", kind: "name" },
  { key: "patientIc", kind: "id" }
];

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function toCsv(headers, rowArrays) {
  const escCell = (v) => {
    const safe = escapeCsvCell(String(v ?? "").replace(/\r?\n/g, " "));
    return safe.includes(",") || safe.includes('"') ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [
    headers.map(escCell).join(","),
    ...rowArrays.map((r) => r.map(escCell).join(","))
  ].join("\n");
}

export function downloadCsv(csvText, filename) {
  downloadBlob(new Blob(["\uFEFF" + csvText], { type: "text/csv;charset=utf-8;" }), filename);
}

function normKey(str) {
  return String(str || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function pickField(normRow, aliases = []) {
  for (const a of aliases) {
    const k = normKey(a);
    if (normRow[k] !== undefined && String(normRow[k]).trim() !== "") {
      return normRow[k];
    }
  }
  return "";
}

export function cleanExcelDate(raw) {
  if (raw === null || raw === undefined || raw === "") return "";
  if (typeof raw === "number" && raw > 20000 && raw < 90000) {
    const d = new Date(Math.round((raw - 25569) * 86400 * 1000));
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  const s = String(raw).trim();
  if (!s || s === "-" || s.toUpperCase() === "NA") return "";
  const isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2].padStart(2, "0")}-${isoMatch[3].padStart(2, "0")}`;
  }
  const myMatch = s.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})$/);
  if (myMatch) {
    return `${myMatch[3]}-${myMatch[2].padStart(2, "0")}-${myMatch[1].padStart(2, "0")}`;
  }
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    const yr = parsed.getFullYear();
    if (yr >= 1900 && yr <= 2100) return parsed.toISOString().slice(0, 10);
  }
  return "";
}

function ensureXlsx() {
  if (typeof window === "undefined" || typeof window.XLSX === "undefined") {
    throw new Error("Excel library (SheetJS) is not loaded.");
  }
  return window.XLSX;
}

export async function readSpreadsheetFile(file) {
  const XLSX = ensureXlsx();
  const check = validateUploadFile(file, [".xlsx", ".xls", ".csv"], 12);
  if (!check.ok) throw new Error(check.error);

  const buf = await file.arrayBuffer();
  const wb = XLSX.read(new Uint8Array(buf), { type: "array", raw: true });
  const sheetName = wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" });
  if (!aoa || aoa.length < 2) {
    return { sheetName, headers: [], rows: [] };
  }

  let headerIdx = 0;
  if (String(aoa[0]?.[0] || "").trim().startsWith("#")) {
    headerIdx = 1;
  }
  const headers = (aoa[headerIdx] || []).map((h) => String(h || "").trim());
  const rows = [];

  for (let i = headerIdx + 1; i < aoa.length; i++) {
    const arr = aoa[i];
    if (!arr || arr.every((c) => String(c ?? "").trim() === "")) continue;
    const raw = {};
    const norm = {};
    headers.forEach((h, colIdx) => {
      if (!h) return;
      const val = arr[colIdx] === undefined || arr[colIdx] === null ? "" : arr[colIdx];
      raw[h] = val;
      norm[normKey(h)] = val;
    });
    rows.push({ rowNum: i + 1, raw, norm });
  }
  return { sheetName, headers, rows };
}

function setColWidths(ws, headers, minW = 14, maxW = 36) {
  ws["!cols"] = headers.map((h) => ({ wch: Math.max(minW, Math.min(maxW, String(h || "").length + 4)) }));
}

function buildReferenceSheet(XLSX, guideLines = [], dictMap = {}) {
  const aoa = [
    ["MyQ-Core IMPORT REFERENCE GUIDE"],
    ...guideLines.map((line) => [line]),
    [],
    ["VALID REFERENCE LISTS"]
  ];
  Object.entries(dictMap).forEach(([name, values]) => {
    aoa.push([name, ...(values || [])]);
  });
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!cols"] = [{ wch: 28 }, { wch: 28 }, { wch: 26 }, { wch: 26 }, { wch: 26 }];
  return ws;
}

function normalizeGender(raw) {
  const g = String(raw || "").trim().toLowerCase();
  if (["m", "male", "lelaki", "l"].includes(g)) return "Male";
  if (["f", "female", "perempuan", "p"].includes(g)) return "Female";
  return "";
}

function normalizeOrganism(raw, allowedList = MDRO_DATA.ORGANISMS) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  if (s.includes("mrsa") || s.includes("methicillin")) return "MRSA";
  if (s.includes("baumannii") || s.includes("acinetobacter") || s === "ab" || s === "mdr-ab") return "A. baumannii";
  if (s.includes("cre") || s.includes("carbapenem")) return "CRE";
  if (s.includes("vre") || s.includes("vancomycin")) return "VRE";
  if (s.includes("kleb")) return "ESBL : Kleb Pneumo";
  if (s.includes("coli")) return "ESBL : E. coli";
  const exact = allowedList.find((o) => String(o).toLowerCase() === s);
  return exact || "";
}

function normalizeSpecimen(raw, allowedList = MDRO_DATA.SPECIMENS) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "Blood";
  if (s.includes("blood")) return "Blood";
  if (s.includes("urine")) return "Urine";
  if (s.includes("sputum")) return "Sputum";
  if (s.includes("tr") || s.includes("aspirate")) return "Tr.asp";
  if (s.includes("bal")) return "BAL";
  if (s.includes("csf")) return "CSF";
  if (s.includes("rectal")) return "Rectal sw";
  if (s.includes("wound")) return "Wound sw";
  if (s.includes("tissue")) return "Tissue";
  if (s.includes("pd")) return "PD fluid";
  const exact = allowedList.find((x) => String(x).toLowerCase() === s);
  return exact || "Others";
}

function matchFacilityByName(facilities, name, fallbackState = "") {
  const target = String(name || "").trim().toLowerCase();
  if (target) {
    const exact = facilities.find((f) => f.name.toLowerCase() === target || f.code.toLowerCase() === target);
    if (exact) return exact;
    const partial = facilities.find((f) => f.name.toLowerCase().includes(target) || target.includes(f.name.toLowerCase()));
    if (partial) return partial;
  }
  if (fallbackState) {
    const inState = facilities.find((f) => f.state.toLowerCase() === String(fallbackState).toLowerCase());
    if (inState) return inState;
  }
  return null;
}

export function getSampleFhirPayload(facilityName = "Hospital Sungai Buloh", state = "Selangor") {
  const today = new Date();
  const specDate = today.toISOString().slice(0, 10);
  const doaDate = new Date(today.getTime() - 6 * 86400000).toISOString().slice(0, 10);
  return {
    resourceType: "DiagnosticReport",
    id: `lis-micro-${Date.now().toString().slice(-6)}`,
    status: "final",
    category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0074", code: "MB", display: "Microbiology" }] }],
    code: { text: "Blood Culture & Sensitivity" },
    subject: {
      display: "Ahmad bin Abdullah",
      identifier: { system: "urn:moh:mrn", value: `MRN-${Math.floor(100000 + Math.random() * 899999)}` },
      extension: [
        { url: "urn:moh:gender", valueString: "Male" },
        { url: "urn:moh:age", valueInteger: 64 }
      ]
    },
    encounter: {
      period: { start: doaDate },
      location: "ICU 1",
      department: "ICU",
      facility: facilityName,
      state
    },
    effectiveDateTime: specDate,
    issued: today.toISOString(),
    specimen: [{ display: "Blood" }],
    conclusionCode: [{ coding: [{ system: "http://snomed.info/sct", code: "713245005", display: "CRE" }] }],
    conclusion: "Carbapenem-resistant Enterobacterales isolated from blood culture (BSI)"
  };
}

export async function parseFhirDiagnosticReport(fhirInput, actor) {
  const payload = typeof fhirInput === "string" ? JSON.parse(fhirInput) : fhirInput;
  const reports = payload?.resourceType === "Bundle" && Array.isArray(payload.entry)
    ? payload.entry.map((e) => e.resource).filter((r) => r && r.resourceType === "DiagnosticReport")
    : payload?.resourceType === "DiagnosticReport"
      ? [payload]
      : [];
  if (!reports.length) {
    throw new Error("Invalid HL7 FHIR R4 payload. Expected DiagnosticReport or Bundle.");
  }

  const facilities = await listFacilities();
  const mapped = [];

  for (const rep of reports) {
    const facName = rep.encounter?.facility || actor?.facilityName || "Hospital Sungai Buloh";
    const stateHint = rep.encounter?.state || actor?.state || "Selangor";
    const facObj = matchFacilityByName(facilities, facName, stateHint) || facilities[0] || null;
    const doa = String(rep.encounter?.period?.start || "").slice(0, 10);
    const specDate = String(rep.effectiveDateTime || new Date().toISOString()).slice(0, 10);
    const reportDate = String(rep.issued || specDate).slice(0, 10);
    const diffDays = doa && specDate ? Math.round((new Date(specDate) - new Date(doa)) / 86400000) : 0;

    const rawOrg = rep.conclusionCode?.[0]?.coding?.[0]?.display || rep.conclusion || "";
    const organism = normalizeOrganism(rawOrg) || "Others";
    const rawSpec = rep.specimen?.[0]?.display || rep.code?.text || "Blood";
    const specimen = normalizeSpecimen(rawSpec);
    const isBlood = specimen === "Blood";
    const hcai = diffDays >= 2 ? "HA, Own Facility" : "Not Healthcare Associated MDRO";
    const extGender = rep.subject?.extension?.find((x) => String(x.url || "").includes("gender"))?.valueString || "Male";
    const extAge = rep.subject?.extension?.find((x) => String(x.url || "").includes("age"))?.valueInteger || "";

    const rawData = {
      patientName: sanitizeText(rep.subject?.display || "Unknown Patient", 120),
      mrn: sanitizeText(rep.subject?.identifier?.value || `MRN-${Date.now().toString().slice(-6)}`, 60),
      icPassport: "",
      age: String(extAge),
      gender: extGender,
      doa,
      wardAdmission: sanitizeText(rep.encounter?.location || "General Ward", 80),
      department: MDRO_DATA.DEPARTMENTS.includes(rep.encounter?.department) ? rep.encounter.department : "ICU",
      diagnosisAdmission: sanitizeText(rep.conclusion || "Suspected Sepsis", 200),
      previousEncounter: "NO",
      previousFacilityName: "",
      previousDischargeDate: "",
      diagnosisSpecimen: sanitizeText(rep.code?.text || "Positive Culture", 200),
      specDate,
      month: MDRO_DATA.MONTHS[new Date(specDate).getMonth()] || "Jan",
      specimen,
      reportDate,
      wardSpecimen: sanitizeText(rep.encounter?.location || "ICU", 80),
      organism,
      organismOther: organism === "Others" ? sanitizeText(rawOrg, 100) : "",
      isolateStatus: "Infection",
      infectionType: isBlood ? "BSI" : "Others",
      bsiSource: isBlood ? "Primary" : "",
      hcai,
      antibiotic1: "Carbapenems",
      antibiotic2: "None",
      abxHistory: [{ agent: "Meropenem", group: "Carbapenems", startDate: doa, durationDays: 5 }],
      outcome: isBlood ? "Alive" : "NA",
      deathRelated: "NO",
      surgicalHistory: "None",
      contactScreening: false,
      outbreakFlag: organism === "CRE" || organism === "VRE",
      fhirResourceId: sanitizeText(rep.id || "", 80)
    };

    const encryptedData = await encryptPIIFields(rawData, MDRO_PII_FIELDS);
    const stages = await resolveStagesForFacility("MDRO", facObj);
    const ref = `MDRO-${facObj?.code || "LIS"}-${specDate.slice(0, 4)}-${String(Math.floor(100 + Math.random() * 900))}`;

    mapped.push({
      id: uuid(),
      module: "MDRO",
      ref,
      date: specDate,
      state: facObj?.state || stateHint,
      pkdId: facObj?.pkdId || "",
      facilityId: facObj?.id || actor?.facilityId || "",
      facilityName: facObj?.name || facName,
      program: facObj?.program || "Medical Programme",
      stages,
      stageIdx: 0,
      status: "ACTIVE",
      data: encryptedData,
      initialRemarks: `Ingested via HL7 FHIR R4 DiagnosticReport (${rep.id || "LIS"})`
    });
  }

  return mapped;
}

export async function ingestFhirToMdro(fhirInput, actor) {
  const prepared = await parseFhirDiagnosticReport(fhirInput, actor);
  const created = [];
  for (const item of prepared) {
    const rec = await createRecord(item, actor);
    created.push(rec);
  }
  return created;
}

export function downloadMdroExcelTemplate(facilityName = "Hospital Sungai Buloh", state = "Selangor", taxonomyLists = {}) {
  const XLSX = ensureXlsx();
  const orgs = (taxonomyLists.organisms || MDRO_DATA.ORGANISMS).map((x) => (typeof x === "string" ? x : x.label));
  const depts = (taxonomyLists.departments || MDRO_DATA.DEPARTMENTS).map((x) => (typeof x === "string" ? x : x.label));
  const specs = (taxonomyLists.specimens || MDRO_DATA.SPECIMENS).map((x) => (typeof x === "string" ? x : x.label));
  const infs = (taxonomyLists.infectionTypes || MDRO_DATA.INFECTION_TYPES).map((x) => (typeof x === "string" ? x : x.label));
  const hcais = (taxonomyLists.hcaiStatuses || MDRO_DATA.HCAI_STATUSES).map((x) => (typeof x === "string" ? x : x.label));
  const abxs = (taxonomyLists.antibioticGroups || MDRO_DATA.ANTIBIOTIC_GROUPS).map((x) => (typeof x === "string" ? x : x.label));

  const headers = [
    "State", "Facility", "PatientName", "RN", "ICPassport", "Age", "Gender",
    "DateOfAdmission", "WardOnAdmission", "Department", "DiagnosisOnAdmission",
    "PreviousEncounter", "PreviousFacility", "PreviousDischargeDate", "DiagnosisOnSample",
    "SpecimenDate", "SpecimenType", "ReportDate", "WardSpecimenTaken", "Organism",
    "IsolateStatus", "InfectionType", "BSISource", "HCAIStatus",
    "Antibiotic1", "Antibiotic2", "Outcome1Month", "DeathRelated"
  ];
  const sample = [[
    state, facilityName, "Patient Sample", "MRN-880101", "620101-10-5123", "", "",
    "2026-12-01", "ICU 1", depts[0] || "ICU", "Septic Shock",
    "NO", "", "", "Bacteraemia",
    "2026-12-06", "Blood", "2026-12-07", "ICU 1", "CRE",
    "Infection", "BSI", "Primary", "HA, Own Facility",
    "Carbapenems", "Cephalosporins", "Alive", "NO"
  ]];

  const wsMain = XLSX.utils.aoa_to_sheet([headers, ...sample]);
  setColWidths(wsMain, headers);

  const wsRef = buildReferenceSheet(XLSX, [
    "1. Enter MDRO inpatient cases starting at Row 2 on the MDRO_Import sheet.",
    "2. Mandatory fields: Facility, DateOfAdmission, SpecimenDate, Organism.",
    "3. Tip: If ICPassport is a valid 12-digit Malaysian MyKad, Age and Gender auto-fill if left blank.",
    "4. Excluded under MDRO Manual 2022: Contaminants and Emergency/Outpatient cases."
  ], {
    Organisms: orgs,
    Specimens: specs,
    Departments: depts,
    IsolateStatus: MDRO_DATA.ISOLATE_STATUSES,
    InfectionTypes: infs,
    HCAIStatus: hcais,
    AntibioticGroups: abxs,
    Outcomes: MDRO_DATA.OUTCOMES
  });

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsMain, "MDRO_Import");
  XLSX.utils.book_append_sheet(wb, wsRef, "Reference_Lists");
  XLSX.writeFile(wb, `MyQCore_MDRO_Template_${new Date().getFullYear()}.xlsx`);
}

export async function parseAndValidateMdroExcel(file, facilities = [], taxonomyLists = {}) {
  const { rows } = await readSpreadsheetFile(file);
  const orgList = (taxonomyLists.organisms || MDRO_DATA.ORGANISMS).map((x) => (typeof x === "string" ? x : x.label));
  const deptList = (taxonomyLists.departments || MDRO_DATA.DEPARTMENTS).map((x) => (typeof x === "string" ? x : x.label));
  const specList = (taxonomyLists.specimens || MDRO_DATA.SPECIMENS).map((x) => (typeof x === "string" ? x : x.label));

  return rows.map(({ rowNum, norm }) => {
    const errors = [];
    const warnings = [];
    const facName = sanitizeText(pickField(norm, ["Facility", "Hospital", "FacilityName", "Name"]), 160);
    const stName = sanitizeText(pickField(norm, ["State", "Negeri"]), 80);
    const facObj = matchFacilityByName(facilities, facName, stName);
    const orgRaw = pickField(norm, ["Organism", "OrganismIsolated", "IsolatedOrganism", "OrganismCode"]);
    const organism = normalizeOrganism(orgRaw, orgList);
    const specDate = cleanExcelDate(pickField(norm, ["SpecimenDate", "DateOfSpecimen", "DateOfPositiveReport", "PositiveDate"]));
    const doa = cleanExcelDate(pickField(norm, ["DateOfAdmission", "AdmissionDate", "DOA"]));
    const repDate = cleanExcelDate(pickField(norm, ["ReportDate", "DateOfPositiveReport"])) || specDate;
    const isoStatus = sanitizeText(pickField(norm, ["IsolateStatus", "InfectionStatus"]) || "Infection", 40);
    const infType = sanitizeText(pickField(norm, ["InfectionType", "TypeOfInfection"]) || (isoStatus === "Coloniser" ? "NA" : "BSI"), 40);
    const dept = sanitizeText(pickField(norm, ["Department", "Dept"]) || "Medical", 60);
    const icPassport = sanitizeText(pickField(norm, ["ICPassport", "ICNumber", "IC", "MyKad"]), 40);
    let age = sanitizeText(pickField(norm, ["Age", "AgeAtDiagnosis"]), 20);
    let gender = normalizeGender(pickField(norm, ["Gender", "Sex"]));

    if ((!age || !gender) && icPassport) {
      const mk = parseMyKad(icPassport, specDate || doa || null);
      if (mk.valid) {
        if (!age) age = String(mk.age);
        if (!gender) gender = mk.gender;
      }
    }
    if (!gender) gender = "Male";

    if (!facName) errors.push("Missing facility name");
    if (!organism) errors.push(`Invalid organism (${orgRaw || "empty"})`);
    if (!specDate) errors.push("Missing or invalid specimen date");
    if (isoStatus.toLowerCase() === "contaminant") errors.push("Excluded: Contaminant isolate");
    if (dept.toLowerCase().includes("emergency") || dept.toLowerCase().includes("outpatient") || dept.toLowerCase().includes("clinic")) {
      errors.push("Excluded: Emergency/Outpatient case");
    }
    if (doa && specDate && new Date(specDate) < new Date(doa)) {
      warnings.push("Specimen date precedes admission date");
    }

    const diffDays = doa && specDate ? Math.round((new Date(specDate) - new Date(doa)) / 86400000) : 0;
    const hcaiRaw = sanitizeText(pickField(norm, ["HCAIStatus", "HCAIClassification"]), 60);
    const hcai = MDRO_DATA.HCAI_STATUSES.includes(hcaiRaw)
      ? hcaiRaw
      : (diffDays >= 2 ? "HA, Own Facility" : "Not Healthcare Associated MDRO");

    return {
      rowNum,
      valid: errors.length === 0,
      errors,
      warnings,
      normalized: {
        facilityObj: facObj,
        state: facObj?.state || stName || "Selangor",
        facilityName: facObj?.name || facName,
        patientName: sanitizeText(pickField(norm, ["PatientName", "FullPatientName"]), 120),
        mrn: sanitizeText(pickField(norm, ["RN", "MRN", "PatientRN"]), 60),
        icPassport,
        age,
        gender,
        doa,
        wardAdmission: sanitizeText(pickField(norm, ["WardOnAdmission", "WardAdmission", "Ward"]), 80),
        department: deptList.includes(dept) ? dept : (dept || "Medical"),
        diagnosisAdmission: sanitizeText(pickField(norm, ["DiagnosisOnAdmission", "DiagnosisAdmission"]), 200),
        previousEncounter: String(pickField(norm, ["PreviousEncounter"]) || "NO").toUpperCase() === "YES" ? "YES" : "NO",
        previousFacilityName: sanitizeText(pickField(norm, ["PreviousFacility", "PreviousFacilityName"]), 120),
        previousDischargeDate: cleanExcelDate(pickField(norm, ["PreviousDischargeDate"])),
        diagnosisSpecimen: sanitizeText(pickField(norm, ["DiagnosisOnSample", "DiagnosisSpecimen"]), 200),
        specDate,
        month: specDate ? (MDRO_DATA.MONTHS[new Date(specDate).getMonth()] || "Jan") : "Jan",
        specimen: normalizeSpecimen(pickField(norm, ["SpecimenType", "Specimen"]) || "Blood", specList),
        reportDate: repDate,
        wardSpecimen: sanitizeText(pickField(norm, ["WardSpecimenTaken", "WardSpecimen", "WardOnAdmission"]), 80),
        organism: organism || "Others",
        isolateStatus: MDRO_DATA.ISOLATE_STATUSES.includes(isoStatus) ? isoStatus : "Infection",
        infectionType: MDRO_DATA.INFECTION_TYPES.includes(infType) ? infType : "Others",
        bsiSource: sanitizeText(pickField(norm, ["BSISource"]) || (infType === "BSI" ? "Primary" : ""), 20),
        hcai,
        antibiotic1: sanitizeText(pickField(norm, ["Antibiotic1"]) || "None", 60),
        antibiotic2: sanitizeText(pickField(norm, ["Antibiotic2"]) || "None", 60),
        abxHistory: [],
        outcome: MDRO_DATA.OUTCOMES.includes(String(pickField(norm, ["Outcome1Month", "Outcome"]))) ? String(pickField(norm, ["Outcome1Month", "Outcome"])) : "NA",
        deathRelated: String(pickField(norm, ["DeathRelated"]) || "NO").toUpperCase() === "YES" ? "YES" : "NO",
        outbreakFlag: false
      }
    };
  });
}

export function exportMdroWorkbook(mdroRecords = [], totalAdmissions = 0, totalPatientDays = 0, label = "National", mode = "full") {
  const XLSX = ensureXlsx();
  const adm = Math.max(0, Number(totalAdmissions) || 0);
  const days = Math.max(0, Number(totalPatientDays) || 0);

  const lineListing = mdroRecords.map((r, idx) => {
    const d = r.data || {};
    const base = {
      No: idx + 1,
      RefNo: r.ref,
      State: r.state,
      Hospital: r.facilityName,
      RN_Masked: getMaskedField(d.mrn, "id"),
      Age: d.age || "",
      Gender: d.gender || "",
      DateOfAdmission: d.doa || "",
      Department: d.department || "",
      SpecimenDate: d.specDate || r.date,
      SpecimenType: d.specimen || "",
      Organism: d.organism || "",
      IsolateStatus: d.isolateStatus || "",
      InfectionType: d.infectionType || "",
      HCAIStatus: d.hcai || "",
      Outcome1Month: d.outcome || "NA",
      Flagged: r.isFlagged ? (r.flagReasons || []).join("; ") : "NO",
      WorkflowStatus: r.status
    };
    if (mode === "core") return base;
    return {
      ...base,
      WardAdmission: d.wardAdmission || "",
      WardSpecimen: d.wardSpecimen || "",
      PreviousEncounter: d.previousEncounter || "NO",
      BSISource: d.bsiSource || "",
      Antibiotic1: d.antibiotic1 || "",
      Antibiotic2: d.antibiotic2 || "",
      AntibioticLogCount: Array.isArray(d.abxHistory) ? d.abxHistory.length : 0,
      DeathRelated: d.deathRelated || "NO"
    };
  });

  const bacteraemia = lineListing.filter(
    (x) => x.IsolateStatus === "Infection" && x.InfectionType === "BSI" && String(x.HCAIStatus || "").startsWith("HA")
  );

  const haRecords = mdroRecords.filter((r) => (r.data?.hcai || "").startsWith("HA") && r.data?.isolateStatus !== "Contaminant");
  const rateSummary = MDRO_DATA.CORE_ORGANISMS.map((org) => {
    const list = haRecords.filter((r) => r.data?.organism === org);
    const inf = list.filter((r) => r.data?.isolateStatus === "Infection").length;
    const col = list.filter((r) => r.data?.isolateStatus === "Coloniser").length;
    const tot = inf + col;
    const bsi = list.filter((r) => r.data?.isolateStatus === "Infection" && r.data?.infectionType === "BSI").length;
    const died = list.filter((r) => r.data?.infectionType === "BSI" && r.data?.outcome === "Dead").length;
    return {
      Organism: org,
      Infections: inf,
      Colonisers: col,
      TotalIsolates: tot,
      RatePer100Admissions: adm > 0 ? Number(((tot / adm) * 100).toFixed(4)) : 0,
      RatePer1000PatientDays: days > 0 ? Number(((tot / days) * 1000).toFixed(4)) : 0,
      HABSI_Cases: bsi,
      HABSI_RatePer100Adm: adm > 0 ? Number(((bsi / adm) * 100).toFixed(4)) : 0,
      HABSI_Deaths: died,
      AllCauseMortalityPct: bsi > 0 ? Number(((died / bsi) * 100).toFixed(2)) : 0
    };
  });

  const metaRows = [
    ["MyQ-Core MDRO 2.0 Export Summary"],
    ["Export Mode", mode === "core" ? "Core Summary" : "Full Clinical Dataset"],
    ["Scope Label", label],
    ["Generated At", new Date().toLocaleString("en-MY")],
    ["Total Cases", mdroRecords.length],
    ["Total HA-MDRO", haRecords.length],
    ["Total HA-BSI", bacteraemia.length],
    ["Admissions Denominator", adm],
    ["Patient-Days Denominator", days]
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(lineListing.length ? lineListing : [{ Info: "No records" }]), "L.Listing Main");
  if (mode !== "core") {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(bacteraemia.length ? bacteraemia : [{ Info: "No HA-BSI records" }]), "L.Listing Bacteraemia");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rateSummary), "Rate Summary");
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(metaRows), "Export_Summary");
  const dateStr = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `MyQCore_MDRO_${mode}_${label.replace(/[^a-z0-9]/gi, "_")}_${dateStr}.xlsx`);
}

export function downloadWoundcareExcelTemplate(facilityName = "Hospital Sungai Buloh", state = "Selangor", taxonomyLists = {}) {
  const XLSX = ensureXlsx();
  const headers = [
    "State", "Facility", "WoundUID", "VisitStatus", "ConsultationDate", "PatientName", "PatientIC",
    "Age", "Gender", "DiabeticStatus", "PatientType", "Discipline", "ReferringDept",
    "WoundType", "DurationBeforeReferral", "GeneralSite", "SpecificSite",
    "LengthCm", "WidthCm", "DepthCm", "Solution", "Dressing1", "Dressing2",
    "Outcome", "DischargeDate", "CauseOfDeath", "Notes"
  ];
  const sample = [[
    state, facilityName, "", "Kes Baru", new Date().toISOString().slice(0, 10),
    "Patient Sample", "680512-10-5123", "", "", "Yes", "Outpatient",
    "Orthopaedic", "Ortho Clinic", "Diabetic Foot Ulcer (DFU)", "2-4 WEEKS",
    "Foot / Toes", "Right plantar hallux", 3.5, 2.0, 0.5,
    "Super-Oxidised Solution (Dermacyn/Microdacyn)", "Hydrofiber (Aquacel / Aquacel Ag)", "Foam Dressing (Allevyn / Mepilex)",
    "Active", "", "", "Granulating wound bed"
  ]];

  const listOf = (k, def) => (taxonomyLists[k] || def).map((x) => (typeof x === "string" ? x : x.label));
  const wsMain = XLSX.utils.aoa_to_sheet([headers, ...sample]);
  setColWidths(wsMain, headers);

  const wsRef = buildReferenceSheet(XLSX, [
    "1. Leave WoundUID blank for new episodes (Kes Baru) — MyQ-Core auto-generates a unique Wound UID.",
    "2. Provide an existing WoundUID for follow-up visits (Kes Ulangan).",
    "3. Valid 12-digit Malaysian MyKad auto-fills Age and Gender if left blank."
  ], {
    VisitStatus: WOUNDCARE_DATA.VISIT_STATUSES,
    PatientType: WOUNDCARE_DATA.PATIENT_TYPES,
    Disciplines: listOf("disciplines", WOUNDCARE_DATA.DISCIPLINES),
    WoundTypes: listOf("woundTypes", WOUNDCARE_DATA.WOUND_TYPES),
    GeneralSites: listOf("generalSites", WOUNDCARE_DATA.GENERAL_SITES),
    SolutionsModern: listOf("solutionsModern", WOUNDCARE_DATA.SOLUTIONS_MODERN),
    SolutionsConventional: listOf("solutionsConventional", WOUNDCARE_DATA.SOLUTIONS_CONVENTIONAL),
    DressingsModern: listOf("dressingsModern", WOUNDCARE_DATA.DRESSINGS_MODERN),
    DressingsConventional: listOf("dressingsConventional", WOUNDCARE_DATA.DRESSINGS_CONVENTIONAL),
    Outcomes: WOUNDCARE_DATA.OUTCOMES
  });

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsMain, "Woundcare_Import");
  XLSX.utils.book_append_sheet(wb, wsRef, "Reference_Lists");
  XLSX.writeFile(wb, `MyQCore_Woundcare_Template_${new Date().getFullYear()}.xlsx`);
}

export async function parseAndValidateWoundcareExcel(file, facilities = [], taxonomyLists = {}) {
  const { rows } = await readSpreadsheetFile(file);
  const modernSols = new Set((taxonomyLists.solutionsModern || WOUNDCARE_DATA.SOLUTIONS_MODERN).map((x) => String(typeof x === "string" ? x : x.label).toLowerCase()));
  const modernDress = new Set((taxonomyLists.dressingsModern || WOUNDCARE_DATA.DRESSINGS_MODERN).map((x) => String(typeof x === "string" ? x : x.label).toLowerCase()));

  return rows.map(({ rowNum, norm }) => {
    const errors = [];
    const facName = sanitizeText(pickField(norm, ["Facility", "FacilityName", "Hospital"]), 160);
    const stName = sanitizeText(pickField(norm, ["State", "Negeri"]), 80);
    const facObj = matchFacilityByName(facilities, facName, stName);
    const patientName = sanitizeText(pickField(norm, ["PatientName", "Name"]), 140);
    const patientIc = sanitizeText(pickField(norm, ["PatientIC", "ICNumber", "IC", "MyKad"]), 40);
    const consultDate = cleanExcelDate(pickField(norm, ["ConsultationDate", "Date", "DateConsultation"]));
    const woundType = sanitizeText(pickField(norm, ["WoundType", "TypeOfWound", "TypesOfWound"]), 120);
    const outcome = sanitizeText(pickField(norm, ["Outcome"]) || "Active", 40);
    const visitStatus = sanitizeText(pickField(norm, ["VisitStatus", "Status"]) || "Kes Baru", 40);

    let age = sanitizeText(pickField(norm, ["Age", "PatientAge"]), 12);
    let gender = normalizeGender(pickField(norm, ["Gender", "Sex"]));
    if ((!age || !gender) && patientIc) {
      const mk = parseMyKad(patientIc, consultDate || null);
      if (mk.valid) {
        if (!age) age = String(mk.age);
        if (!gender) gender = mk.gender;
      }
    }

    if (!patientName) errors.push("Missing Patient Name");
    if (!consultDate) errors.push("Missing Consultation Date");
    if (!woundType) errors.push("Missing Wound Type");

    const len = parseFloat(pickField(norm, ["LengthCm", "Length", "L"])) || 0;
    const wid = parseFloat(pickField(norm, ["WidthCm", "Width", "W"])) || 0;
    const dep = parseFloat(pickField(norm, ["DepthCm", "Depth", "D"])) || 0;
    const solution = sanitizeText(pickField(norm, ["Solution", "TypeOfSolution"]), 140);
    const dressing1 = sanitizeText(pickField(norm, ["Dressing1"]), 140);
    const dressing2 = sanitizeText(pickField(norm, ["Dressing2"]), 140);

    return {
      rowNum,
      valid: errors.length === 0,
      errors,
      normalized: {
        facilityObj: facObj,
        state: facObj?.state || stName || "Selangor",
        facilityName: facObj?.name || facName,
        woundUid: sanitizeText(pickField(norm, ["WoundUID", "WoundID"]), 60),
        visitStatus: visitStatus === "Kes Ulangan" ? "Kes Ulangan" : "Kes Baru",
        consultationDate: consultDate,
        patientName,
        patientIc,
        age,
        gender: gender || "Unknown",
        diabeticStatus: sanitizeText(pickField(norm, ["DiabeticStatus", "Diabetic"]) || "Unknown", 20),
        patientType: sanitizeText(pickField(norm, ["PatientType"]) || "Outpatient", 30),
        discipline: sanitizeText(pickField(norm, ["Discipline"]) || "Wound Care Unit", 80),
        referringDept: sanitizeText(pickField(norm, ["ReferringDept"]), 100),
        woundType,
        durationBeforeReferral: sanitizeText(pickField(norm, ["DurationBeforeReferral", "Duration"]) || "<1 WEEK", 40),
        generalSite: sanitizeText(pickField(norm, ["GeneralSite", "Site"]), 80),
        specificSite: sanitizeText(pickField(norm, ["SpecificSite"]), 120),
        lengthCm: len || "",
        widthCm: wid || "",
        depthCm: dep || "",
        areaCm2: len > 0 && wid > 0 ? Number((len * wid).toFixed(2)) : "",
        solution,
        solutionCategory: solution ? (modernSols.has(solution.toLowerCase()) ? "Modern" : "Conventional") : "",
        dressing1,
        dressing1Category: dressing1 ? (modernDress.has(dressing1.toLowerCase()) ? "Modern" : "Conventional") : "",
        dressing2,
        dressing2Category: dressing2 ? (modernDress.has(dressing2.toLowerCase()) ? "Modern" : "Conventional") : "",
        outcome: WOUNDCARE_DATA.OUTCOMES.includes(outcome) ? outcome : "Active",
        dischargeDate: cleanExcelDate(pickField(norm, ["DischargeDate", "DateOfDischarge"])),
        causeOfDeath: sanitizeText(pickField(norm, ["CauseOfDeath"]), 200),
        notes: sanitizeText(pickField(norm, ["Notes", "Catatan"]), 1000)
      }
    };
  });
}

export function exportWoundcarePerReport(woundRecords = [], label = "National") {
  const XLSX = ensureXlsx();
  const discMap = {};
  const woundTypeMap = {};
  const outcomeMap = {};
  const matUsage = {};
  let opCount = 0;
  let ipCount = 0;
  let modernSol = 0;
  let convSol = 0;
  let modernDress = 0;
  let convDress = 0;
  const uniquePatients = new Set();
  const uniqueWounds = new Set();

  woundRecords.forEach((r) => {
    const d = r.data || {};
    const disc = d.discipline || "Unspecified";
    if (!discMap[disc]) discMap[disc] = { Discipline: disc, TotalVisits: 0, KesBaru: 0, KesUlangan: 0, Outpatient: 0, Inpatient: 0 };
    discMap[disc].TotalVisits++;
    if (d.visitStatus === "Kes Baru") discMap[disc].KesBaru++;
    else discMap[disc].KesUlangan++;
    if (d.patientType === "Inpatient") {
      discMap[disc].Inpatient++;
      ipCount++;
    } else {
      discMap[disc].Outpatient++;
      opCount++;
    }

    const wt = d.woundType || "Unspecified";
    woundTypeMap[wt] = (woundTypeMap[wt] || 0) + 1;
    const oc = d.outcome || "Active";
    outcomeMap[oc] = (outcomeMap[oc] || 0) + 1;

    if (d.solution) {
      matUsage[d.solution] = (matUsage[d.solution] || 0) + 1;
      if (d.solutionCategory === "Modern") modernSol++;
      else convSol++;
    }
    if (d.dressing1) {
      matUsage[d.dressing1] = (matUsage[d.dressing1] || 0) + 1;
      if (d.dressing1Category === "Modern") modernDress++;
      else convDress++;
    }
    if (d.dressing2) {
      matUsage[d.dressing2] = (matUsage[d.dressing2] || 0) + 1;
      if (d.dressing2Category === "Modern") modernDress++;
      else convDress++;
    }
    uniquePatients.add(getMaskedField(d.patientIc, "id") + "|" + getMaskedField(d.patientName, "name"));
    uniqueWounds.add(r.woundUid || d.woundUid || r.ref);
  });

  const per1Summary = [
    { Metric: "Total Dressings / Visits", Value: woundRecords.length },
    { Metric: "Unique Patients (Estimated)", Value: uniquePatients.size },
    { Metric: "Unique Wound Episodes", Value: uniqueWounds.size },
    { Metric: "Outpatient Visits", Value: opCount },
    { Metric: "Inpatient Visits", Value: ipCount },
    ...Object.entries(outcomeMap).map(([k, v]) => ({ Metric: `Outcome — ${k}`, Value: v }))
  ];

  const per2Materials = [
    { Category: "Modern Solutions", Count: modernSol },
    { Category: "Conventional Solutions", Count: convSol },
    { Category: "Modern Dressings", Count: modernDress },
    { Category: "Conventional Dressings", Count: convDress },
    { Category: "--- Top Materials ---", Count: "" },
    ...Object.entries(matUsage).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ Category: k, Count: v }))
  ];

  const lineListing = woundRecords.map((r, i) => {
    const d = r.data || {};
    return {
      No: i + 1,
      WoundUID: r.woundUid || d.woundUid || r.ref,
      RefNo: r.ref,
      State: r.state,
      Facility: r.facilityName,
      VisitStatus: d.visitStatus || "",
      ConsultationDate: d.consultationDate || r.date,
      PatientIC_Masked: getMaskedField(d.patientIc, "id"),
      Age: d.age || "",
      PatientType: d.patientType || "",
      Discipline: d.discipline || "",
      WoundType: d.woundType || "",
      GeneralSite: d.generalSite || "",
      AreaCm2: d.areaCm2 || "",
      Solution: d.solution || "",
      Dressing1: d.dressing1 || "",
      Dressing2: d.dressing2 || "",
      Outcome: d.outcome || "Active",
      WorkflowStatus: r.status
    };
  });

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(per1Summary), "PER.1 Summary");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(Object.values(discMap).length ? Object.values(discMap) : [{ Info: "No data" }]), "PER.1 By Discipline");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(Object.entries(woundTypeMap).map(([WoundType, Count]) => ({ WoundType, Count }))), "PER.1 By Wound Type");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(per2Materials), "PER.2 Dressings & Sol");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(lineListing.length ? lineListing : [{ Info: "No records" }]), "Visit Line-Listing");

  const dt = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `MyQCore_Woundcare_PER1_PER2_${label.replace(/[^a-z0-9]/gi, "_")}_${dt}.xlsx`);
}

export function downloadKpiIndicatorTemplate(indicators = [], year = new Date().getFullYear()) {
  const XLSX = ensureXlsx();
  const headers = [
    "IndicatorID", "Year", "ProgramType", "Program", "Discipline", "IndicatorTitle", "Standard",
    "NumeratorLabel", "DenominatorLabel", "FormulaType", "TargetValue", "Description",
    "PerfDirection", "XMin", "XMax", "IndexCap", "Status"
  ];
  const rows = (indicators.length ? indicators : KPI_DATA.SAMPLE_INDICATORS).map((i) => [
    i.code, i.year || year, i.programType || "HPIA", i.program || "Medical Programme", i.discipline || "HPIA",
    i.title, i.standard || "", i.numLabel || "Numerator", i.denLabel || "Denominator",
    i.formula || "(N/D)*100", i.target || "90", i.description || "",
    i.perfDirection || "Higher", i.xMin ?? 0, i.xMax ?? 100, i.indexCap || "Yes", i.status || "Active"
  ]);
  const wsMain = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  setColWidths(wsMain, headers);

  const wsRef = buildReferenceSheet(XLSX, [
    "1. IndicatorID + Year uniquely identifies each indicator (re-uploading updates existing rows).",
    "2. FormulaType supports N (Numerator), D (Denominator), T (Target), and arithmetic operators + - * / ( ).",
    "3. Split targets use pipe syntax, e.g. '360 | 240'.",
    "4. Set Status to 'Inactive' for Smart Disable (hides from new entries while keeping historical data)."
  ], {
    ProgramTypes: KPI_DATA.PROGRAM_TYPES,
    Programs: PROGRAMS,
    Disciplines: KPI_DATA.DISCIPLINES,
    PerfDirection: ["Higher", "Lower"],
    IndexCap: ["Yes", "No"],
    Status: ["Active", "Inactive"]
  });

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsMain, "Indicators_Import");
  XLSX.utils.book_append_sheet(wb, wsRef, "Reference_Lists");
  XLSX.writeFile(wb, `MyQCore_KPI_Indicators_${year}.xlsx`);
}

export async function parseAndValidateKpiIndicatorExcel(file, defaultProgram = "Medical Programme") {
  const { rows } = await readSpreadsheetFile(file);
  const seen = new Set();
  return rows.map(({ rowNum, norm }) => {
    const errors = [];
    const code = sanitizeText(pickField(norm, ["IndicatorID", "Code", "IndicatorCode"]), 40).toUpperCase();
    const year = parseInt(pickField(norm, ["Year"]), 10) || new Date().getFullYear();
    const title = sanitizeText(pickField(norm, ["IndicatorTitle", "Title"]), 500);
    const formula = sanitizeText(pickField(norm, ["FormulaType", "Formula"]) || "(N/D)*100", 80);

    if (!code) errors.push("Missing IndicatorID");
    if (!title) errors.push("Missing IndicatorTitle");
    if (!/^[\d\s\+\-\*\/\(\)\.NnDdTt]+$/.test(formula)) {
      errors.push("Invalid formula syntax (only N, D, T, numbers & math ops)");
    }
    const key = `${code}_${year}`;
    if (code && seen.has(key)) errors.push(`Duplicate IndicatorID (${code}) for ${year}`);
    if (code) seen.add(key);

    const statusRaw = String(pickField(norm, ["Status"]) || "Active").trim().toLowerCase();
    const status = statusRaw === "inactive" ? "Inactive" : "Active";
    const dirRaw = String(pickField(norm, ["PerfDirection", "Direction"]) || "Higher").trim().toLowerCase();
    const perfDirection = dirRaw === "lower" ? "Lower" : "Higher";
    const capRaw = String(pickField(norm, ["IndexCap", "Cap"]) || "Yes").trim().toLowerCase();
    const indexCap = capRaw === "no" ? "No" : "Yes";

    return {
      rowNum,
      valid: errors.length === 0,
      errors,
      normalized: {
        code,
        year,
        programType: sanitizeText(pickField(norm, ["ProgramType", "Type"]) || "HPIA", 40),
        program: sanitizeText(pickField(norm, ["Program"]) || defaultProgram, 100),
        discipline: sanitizeText(pickField(norm, ["Discipline"]) || "HPIA", 100),
        title,
        standard: sanitizeText(pickField(norm, ["Standard"]), 120),
        numLabel: sanitizeText(pickField(norm, ["NumeratorLabel", "NumLabel"]) || "Numerator", 260),
        denLabel: sanitizeText(pickField(norm, ["DenominatorLabel", "DenLabel"]) || "Denominator", 260),
        formula,
        target: sanitizeText(pickField(norm, ["TargetValue", "Target"]) || "90", 60),
        description: sanitizeText(pickField(norm, ["Description"]), 600),
        perfDirection,
        xMin: Number.isFinite(Number(pickField(norm, ["XMin", "Min"]))) ? Number(pickField(norm, ["XMin", "Min"])) : 0,
        xMax: Number.isFinite(Number(pickField(norm, ["XMax", "Max"]))) ? Number(pickField(norm, ["XMax", "Max"])) : 100,
        indexCap,
        status
      }
    };
  });
}

export function downloadKpiEntryTemplate(indicators = [], entriesByIndId = {}, year = new Date().getFullYear(), period = "Yearly") {
  const XLSX = ensureXlsx();
  const headers = ["IndicatorID", "Numerator", "Denominator", "AppliedTarget", "SIQLink", "Discipline", "Standard", "Title"];
  const rows = indicators.map((ind) => {
    const e = entriesByIndId[ind.id] || {};
    const numVal = e.numerator !== undefined && e.numerator !== null ? e.numerator : "";
    const denVal = e.denominator !== undefined && e.denominator !== null ? e.denominator : "";
    return [
      ind.code,
      numVal,
      denVal,
      e.appliedTarget || (String(ind.target || "").includes("|") ? String(ind.target).split("|")[0].trim() : ""),
      e.siqLink || "",
      ind.discipline || "",
      ind.standard || "",
      ind.title || ""
    ];
  });
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  setColWidths(ws, headers);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "KPI_DataEntry");
  XLSX.writeFile(wb, `MyQCore_KPI_EntryTemplate_${year}_${period.replace(/\s+/g, "")}.xlsx`);
}

export async function parseKpiEntryUpload(file, indicators = [], entriesByIndId = {}) {
  const { rows } = await readSpreadsheetFile(file);
  const byCode = new Map(indicators.map((i) => [String(i.code).toUpperCase(), i]));

  return rows.map(({ rowNum, norm }) => {
    const errors = [];
    const code = sanitizeText(pickField(norm, ["IndicatorID", "Code"]), 40).toUpperCase();
    const numRaw = String(pickField(norm, ["Numerator", "N"])).trim();
    const denRaw = String(pickField(norm, ["Denominator", "D"])).trim();
    const ind = byCode.get(code);

    if (!code) errors.push("Missing IndicatorID");
    if (!ind) errors.push(`Indicator '${code}' not found in your active catalog`);
    if (numRaw === "" && denRaw === "") errors.push("Skipped (blank Numerator & Denominator)");

    const existing = ind ? entriesByIndId[ind.id] : null;
    if (existing && ["PENDING_JKN", "VERIFIED", "APPROVED"].includes(existing.status)) {
      errors.push(`Locked (${existing.status})`);
    }

    const appliedTargetRaw = sanitizeText(pickField(norm, ["AppliedTarget", "Target"]), 40);
    const appliedTarget = ind && String(ind.target || "").includes("|")
      ? (appliedTargetRaw || String(ind.target).split("|")[0].trim())
      : null;

    const perf = ind ? evaluateKpiFormula(ind.formula, numRaw, denRaw, appliedTarget || ind.target) : "-";
    return {
      rowNum,
      valid: errors.length === 0,
      errors,
      indicator: ind || null,
      normalized: {
        indicatorId: ind?.id || "",
        indicatorCode: code,
        numerator: numRaw.toUpperCase() === "NA" ? "NA" : numRaw.toUpperCase() === "ND" ? "ND" : numRaw,
        denominator: denRaw.toUpperCase() === "NA" ? "NA" : denRaw.toUpperCase() === "ND" ? "ND" : denRaw,
        performance: perf,
        appliedTarget,
        siqLink: sanitizeText(pickField(norm, ["SIQLink"]), 500)
      }
    };
  });
}

export function exportKpiEntriesWorkbook(entries = [], indicatorsMap = {}, label = "KPI") {
  const XLSX = ensureXlsx();
  const rows = entries.map((e) => {
    const ind = indicatorsMap[e.indicatorId] || {};
    const actualTarget = e.appliedTarget || ind.target || "";
    const perfIndex = calcKpiPerfIndex(e.performance, actualTarget, ind.perfDirection || "Higher", ind.xMin ?? 0, ind.xMax ?? 100, ind.indexCap || "Yes");
    return {
      Year: e.year,
      Period: e.period,
      State: e.state,
      Facility: e.facilityName,
      FacilityType: e.kpiType || "Unassigned",
      IndicatorCode: e.indicatorCode,
      Discipline: e.discipline || ind.discipline || "",
      Title: ind.title || "",
      Standard: ind.standard || "",
      AppliedTarget: e.appliedTarget || "",
      Numerator: e.numerator,
      Denominator: e.denominator,
      Performance: e.performance,
      PerformanceIndex: perfIndex,
      Status: e.status,
      PreparedBy: e.preparedBy || "",
      PreparedAt: e.preparedAt || "",
      FacilityVerifiedBy: e.facilityVerifiedBy || "",
      JKNVerifiedBy: e.jknVerifiedBy || "",
      HQApprovedBy: e.hqApprovedBy || "",
      SIQLink: e.siqLink || "",
      SIQLocked: e.isSiqLocked ? "Yes" : "No"
    };
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.length ? rows : [{ Info: "No KPI entries" }]), "KPI_Entries");
  XLSX.writeFile(wb, `MyQCore_KPI_Export_${label.replace(/[^a-z0-9]/gi, "_")}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

export function downloadFacilityTemplate(facilities = []) {
  const XLSX = ensureXlsx();
  const headers = ["FacilityCode", "FacilityName", "State", "Category", "KpiFacilityType", "Program", "Status", "Lat", "Lng"];
  const rows = (facilities.length ? facilities : []).map((f) => [
    f.code || "",
    f.name || "",
    f.state || "",
    f.type || "Major Specialist Hospital",
    f.kpiType || inferKpiFacilityType(f.type),
    f.program || "Medical Programme",
    f.active === false ? "Inactive" : "Active",
    f.lat ?? "",
    f.lng ?? ""
  ]);
  if (!rows.length) {
    rows.push(["HSB", "Hospital Sungai Buloh", "Selangor", "Major Specialist Hospital", "Type 2", "Medical Programme", "Active", 3.2199, 101.5831]);
  }
  const wsMain = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  setColWidths(wsMain, headers);
  const wsRef = buildReferenceSheet(XLSX, [
    "1. Existing facilities are matched by FacilityCode or FacilityName and updated automatically.",
    "2. KpiFacilityType drives MyMedical KPI Report Card peer benchmarking (Type 1–5 / Standalone).",
    "3. Optional Lat / Lng coordinates position the facility pin on the Interactive National Map."
  ], {
    States: STATES,
    Categories: FACILITY_TYPES,
    KpiFacilityTypes: KPI_FACILITY_TYPES,
    Programs: PROGRAMS,
    Status: ["Active", "Inactive"]
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsMain, "Facilities_Import");
  XLSX.utils.book_append_sheet(wb, wsRef, "Reference_Lists");
  XLSX.writeFile(wb, `MyQCore_Facilities_Template_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

export async function parseAndValidateFacilityExcel(file) {
  const { rows } = await readSpreadsheetFile(file);
  const seen = new Set();
  return rows.map(({ rowNum, norm }) => {
    const errors = [];
    const name = sanitizeText(pickField(norm, ["FacilityName", "Name", "Hospital"]), 160);
    const code = sanitizeText(pickField(norm, ["FacilityCode", "Code"]), 20).toUpperCase();
    const state = sanitizeText(pickField(norm, ["State", "Negeri"]), 80);
    const type = sanitizeText(pickField(norm, ["Category", "Type", "FacilityCategory"]) || "Major Specialist Hospital", 80);
    const kpiTypeRaw = sanitizeText(pickField(norm, ["KpiFacilityType", "FacilityType", "KpiType"]), 40);
    const kpiType = KPI_FACILITY_TYPES.includes(kpiTypeRaw) ? kpiTypeRaw : inferKpiFacilityType(type);
    const program = sanitizeText(pickField(norm, ["Program", "Programme"]) || "Medical Programme", 100);
    const statusRaw = String(pickField(norm, ["Status"]) || "Active").trim().toLowerCase();
    const active = statusRaw !== "inactive";
    const latRaw = pickField(norm, ["Lat", "Latitude"]);
    const lngRaw = pickField(norm, ["Lng", "Longitude", "Lon"]);

    if (!name) errors.push("Missing FacilityName");
    if (!state) errors.push("Missing State");
    const dedupKey = name.toLowerCase();
    if (name && seen.has(dedupKey)) errors.push(`Duplicate FacilityName (${name})`);
    if (name) seen.add(dedupKey);

    return {
      rowNum,
      valid: errors.length === 0,
      errors,
      normalized: {
        code,
        name,
        state,
        type,
        kpiType,
        program,
        active,
        lat: latRaw !== "" && Number.isFinite(Number(latRaw)) ? Number(latRaw) : undefined,
        lng: lngRaw !== "" && Number.isFinite(Number(lngRaw)) ? Number(lngRaw) : undefined
      }
    };
  });
}

export function downloadUserTemplate(facilities = [], allowedRoles = [], userState = "") {
  const XLSX = ensureXlsx();
  const headers = ["Email", "FullName", "Password", "Designation", "Phone", "Role", "TenantScope", "Program", "State", "FacilityName", "Disciplines", "Status"];
  const scopedFacs = userState ? facilities.filter((f) => f.state === userState) : facilities;
  const sampleFac = scopedFacs[0] || { name: "Hospital Sungai Buloh", state: "Selangor" };
  const sample = [[
    "dr.ahmad@moh.gov.my",
    "Dr. Ahmad bin Ali",
    "",
    "Medical Officer UD12",
    "012-3456789",
    "FACILITY_PIC",
    "PROGRAM",
    "Medical Programme",
    sampleFac.state,
    sampleFac.name,
    "HPIA, Internal Medicine",
    "ACTIVE"
  ]];

  const wsMain = XLSX.utils.aoa_to_sheet([headers, ...sample]);
  setColWidths(wsMain, headers);

  const facRows = [["State", "Valid Facility Name", "Code", "KPI Type"], ...scopedFacs.map((f) => [f.state, f.name, f.code, f.kpiType || ""])];
  const wsFacs = XLSX.utils.aoa_to_sheet(facRows);
  wsFacs["!cols"] = [{ wch: 24 }, { wch: 42 }, { wch: 12 }, { wch: 14 }];

  const wsRef = buildReferenceSheet(XLSX, [
    "1. Leave Password blank to apply the default temporary password entered in the Import modal.",
    "2. Role codes: FACILITY_PIC, FACILITY_APPROVER, PKD, JKN, HQ, COMMITTEE.",
    "3. TenantScope applies to HQ accounts: 'ALL' (Platform Superadmin) or 'PROGRAM' (Programme HQ Admin).",
    "4. Disciplines is comma-separated (used to filter assigned MyMedical KPI indicators)."
  ], {
    AllowedRoles: allowedRoles.length ? allowedRoles : Object.keys(TIER_LABEL).filter((k) => k !== "PUBLIC" && k !== "FINAL"),
    TenantScope: ["PROGRAM", "ALL"],
    Programs: PROGRAMS,
    Status: ["ACTIVE", "PENDING", "SUSPENDED"],
    KpiDisciplines: KPI_DATA.DISCIPLINES
  });

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsMain, "Users_Import");
  XLSX.utils.book_append_sheet(wb, wsFacs, "Valid_Facilities");
  XLSX.utils.book_append_sheet(wb, wsRef, "Reference_Lists");
  XLSX.writeFile(wb, `MyQCore_Bulk_Users_Template_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

function normalizeRoleInput(raw) {
  const s = String(raw || "").trim().toUpperCase().replace(/[\s\-]+/g, "_");
  if (s === "FACILITY_USER" || s === "FACILITY_PIC" || s === "PIC") return "FACILITY_PIC";
  if (s === "FACILITY_VERIFIER" || s === "FACILITY_APPROVER" || s === "QM" || s === "APPROVER") return "FACILITY_APPROVER";
  if (s === "PKD" || s === "DISTRICT") return "PKD";
  if (s === "JKN" || s === "JKN_OFFICER" || s === "STATE") return "JKN";
  if (s === "HQ" || s === "HQ_ADMIN" || s === "HQ_SUPER_ADMIN" || s === "SUPERADMIN") return "HQ";
  if (s === "COMMITTEE" || s === "NATIONAL_COMMITTEE") return "COMMITTEE";
  return s || "FACILITY_PIC";
}

export async function parseAndValidateUserExcel(file, facilities = [], allowedRoles = [], actor = null) {
  const { rows } = await readSpreadsheetFile(file);
  const seenEmails = new Set();

  return rows.map(({ rowNum, norm }) => {
    const errors = [];
    const email = sanitizeText(pickField(norm, ["Email", "OfficialEmail"]), 160).toLowerCase();
    const name = sanitizeText(pickField(norm, ["FullName", "Name"]), 140);
    const password = sanitizeText(pickField(norm, ["Password"]), 80);
    const designation = sanitizeText(pickField(norm, ["Designation", "Grade"]), 120);
    const phone = sanitizeText(pickField(norm, ["Phone", "Contact"]), 40);
    const role = normalizeRoleInput(pickField(norm, ["Role", "AccessTier"]));
    const tenantScopeRaw = sanitizeText(pickField(norm, ["TenantScope", "Scope"]), 20).toUpperCase();
    const tenantScope = role === "HQ" ? (tenantScopeRaw === "ALL" ? "ALL" : "PROGRAM") : "PROGRAM";
    const program = sanitizeText(pickField(norm, ["Program", "Programme"]) || actor?.program || "Medical Programme", 100);
    const stateRaw = sanitizeText(pickField(norm, ["State", "Negeri"]) || actor?.state || "", 80);
    const facRaw = sanitizeText(pickField(norm, ["FacilityName", "Facility", "Hospital"]), 160);
    const discRaw = sanitizeText(pickField(norm, ["Disciplines", "ServiceType", "Services"]), 600);
    const disciplines = discRaw ? discRaw.split(",").map((s) => s.trim()).filter(Boolean) : ["HPIA"];
    const statusRaw = String(pickField(norm, ["Status"]) || "ACTIVE").trim().toUpperCase();
    const status = ["ACTIVE", "PENDING", "SUSPENDED"].includes(statusRaw) ? statusRaw : "ACTIVE";

    const facObj = matchFacilityByName(facilities, facRaw, stateRaw);

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push("Invalid or missing email");
    if (!name) errors.push("Missing FullName");
    if (email && seenEmails.has(email)) errors.push(`Duplicate email (${email}) in file`);
    if (email) seenEmails.add(email);
    if (password && password.length < 8) errors.push("Password must be >= 8 chars");
    if (allowedRoles.length && !allowedRoles.includes(role)) errors.push(`Role '${role}' exceeds your authority`);
    if ((role === "FACILITY_PIC" || role === "FACILITY_APPROVER") && !facObj) {
      errors.push(`Facility '${facRaw || "blank"}' not found in directory`);
    }

    return {
      rowNum,
      valid: errors.length === 0,
      errors,
      normalized: {
        email,
        name,
        password,
        designation,
        phone,
        role,
        tenantScope,
        program,
        state: facObj?.state || stateRaw || "WP Kuala Lumpur & Putrajaya",
        facilityId: facObj?.id || (role === "HQ" ? "fac-ipkkm" : ""),
        facilityName: facObj?.name || (role === "HQ" ? "Ministry of Health Headquarters (IPKKM Putrajaya)" : facRaw),
        pkdId: facObj?.pkdId || (facObj?.type === "District Health Office (PKD)" ? facObj.id : ""),
        disciplines,
        status
      }
    };
  });
}

export function exportUsersDatabaseCsv(users = []) {
  const headers = ["Email", "FullName", "Designation", "Phone", "Role", "TenantScope", "Program", "State", "FacilityName", "Disciplines", "Status"];
  const rows = users.map((u) => [
    u.email || "",
    u.name || "",
    u.designation || "",
    u.phone || "",
    u.role || "",
    u.tenantScope || "PROGRAM",
    u.program || "",
    u.state || "",
    u.facilityName || "",
    Array.isArray(u.disciplines) ? u.disciplines.join(", ") : "",
    u.status || ""
  ]);
  downloadCsv(toCsv(headers, rows), `MyQCore_Users_DB_${new Date().toISOString().slice(0, 10)}.csv`);
}

export function downloadCustomFormTemplate(formDef, facilities = []) {
  const XLSX = ensureXlsx();
  const sample = { State: "Selangor", Facility: "Hospital Sungai Buloh" };
  const refDicts = {};
  (formDef.fields || []).forEach((f) => {
    if (f.type === "section" || f.type === "signature") return;
    if (f.type === "matrix") {
      (f.rows || []).forEach((_, idx) => {
        sample[`${f.key}_R${idx + 1}`] = (f.columns && f.columns[0]) || "3";
      });
    } else if (f.type === "table") {
      sample[f.key] = JSON.stringify([Object.fromEntries((f.columns || []).map((c) => [c.key || c.label, ""]))]);
    } else if (f.type === "number") {
      sample[f.key] = 10;
    } else if (f.type === "date") {
      sample[f.key] = new Date().toISOString().slice(0, 10);
    } else if (f.type === "select" || f.type === "radio" || f.type === "checkbox") {
      const opts = (Array.isArray(f.options) ? f.options : String(f.options || "").split(",")).map((s) => s.trim()).filter(Boolean);
      sample[f.key] = opts[0] || "Option 1";
      refDicts[f.label || f.key] = opts;
    } else {
      sample[f.key] = "Sample";
    }
  });
  const wb = XLSX.utils.book_new();
  const wsMain = XLSX.utils.json_to_sheet([sample]);
  setColWidths(wsMain, Object.keys(sample));
  XLSX.utils.book_append_sheet(wb, wsMain, "Template");
  const wsRef = buildReferenceSheet(XLSX, [
    `Template for ${formDef.name || "Custom Surveillance"} (v${formDef.version || "1.0"})`,
    "Fill rows starting at Row 2 on the Template sheet."
  ], {
    States: STATES,
    ...refDicts,
    SampleFacilities: facilities.slice(0, 20).map((f) => f.name)
  });
  XLSX.utils.book_append_sheet(wb, wsRef, "Reference_Lists");
  XLSX.writeFile(wb, `${(formDef.name || "Surveillance").replace(/[^a-z0-9]/gi, "_")}_Template.xlsx`);
}

export async function parseCustomFormExcel(file, formDef, facilities = []) {
  const { rows } = await readSpreadsheetFile(file);
  return rows.map(({ raw }) => {
    const facObj = matchFacilityByName(facilities, raw.Facility || "", raw.State || "");
    const data = {};
    (formDef.fields || []).forEach((f) => {
      if (f.type === "section" || f.type === "signature") return;
      if (f.type === "matrix") {
        const m = {};
        (f.rows || []).forEach((rowLabel, idx) => {
          m[rowLabel] = raw[`${f.key}_R${idx + 1}`] ?? "";
        });
        data[f.key] = m;
      } else if (f.type === "table") {
        try {
          data[f.key] = typeof raw[f.key] === "string" && raw[f.key].trim().startsWith("[")
            ? JSON.parse(raw[f.key])
            : [];
        } catch {
          data[f.key] = [];
        }
      } else if (f.type === "date") {
        data[f.key] = cleanExcelDate(raw[f.key]);
      } else {
        data[f.key] = raw[f.key] ?? "";
      }
    });
    return {
      state: facObj?.state || raw.State || "Selangor",
      facilityId: facObj?.id || "",
      facilityName: facObj?.name || raw.Facility || "",
      pkdId: facObj?.pkdId || "",
      data
    };
  });
}

export function buildIrSummaryRows(irRecords = []) {
  return irRecords.map((r) => {
    const d = r.data || {};
    const cats = d.categories || {};
    const depts = d.departments || {};
    const activeCats = IR_DATA.CATEGORIES
      .filter((c) => cats[c.key])
      .map((c) => (c.key === "xiv" && cats.xivText ? cats.xivText : c.label));
    const activeDepts = IR_DATA.DEPARTMENTS
      .filter((dp) => depts[dp.key])
      .map((dp) => (dp.key === "others" && depts.othersText ? depts.othersText : dp.label));

    return {
      RefNo: r.ref,
      Program: r.program || "Medical Programme",
      DateReporting: d.dateReporting || "",
      DateIncident: d.dateIncident || r.date,
      State: r.state,
      Facility: r.facilityName,
      PatientRN_Masked: getMaskedField(d.patientRN, "id"),
      PatientAge: d.patientAge || "",
      Gender: d.gender || "",
      Ethnicity: d.patientEthnic || "",
      PatientType: d.patientType || "",
      LocationWard: d.locationWard || "",
      Departments: activeDepts.join("; "),
      IncidentType: d.incidentType || "",
      Categories: activeCats.join("; "),
      Outcome: d.outcome || "",
      ReporterDesignation: d.reporterDesignation || "",
      QM_RCA_Mandated: d.sectionB?.actionRCA ? "Yes" : "No",
      Flagged: r.isFlagged ? (r.flagReasons || []).join("; ") : "NO",
      WorkflowStatus: r.status
    };
  });
}

export function buildRcaSummaryRows(rcaRecords = []) {
  return rcaRecords.map((r) => {
    const d = r.data || {};
    const cf = d.contributingFactors || {};
    const ap = Array.isArray(d.actionPlan) ? d.actionPlan : [];
    const activeCfs = RCA_DATA.CF_CATEGORIES
      .filter((c) => {
        const entry = cf[c.id] || {};
        if (c.id === 7) return (entry.extGroups || []).some((g) => g.group || g.desc);
        return (entry.items || []).length > 0 || (entry.othersChecked && entry.othersName) || (entry.desc || "").trim();
      })
      .map((c) => c.short);

    return {
      RcaRefNo: r.ref,
      LinkedIrRef: d.irRefNo || r.linkedRef || "",
      Program: r.program || "Medical Programme",
      IncidentDate: d.incidentDate || r.date,
      State: r.state,
      Facility: r.facilityName,
      IncidentType: d.incidentType || "",
      TeamLeader: d.team?.leadName || "",
      ContributingCategories: activeCfs.join("; "),
      CausationRows: (d.causationChain || []).filter((x) => x.cause || x.effect || x.event).length,
      ActionTotal: ap.filter((a) => a.action || a.factor).length,
      StrongActions: ap.filter((a) => a.hierarchy === "Strong").length,
      IntermediateActions: ap.filter((a) => a.hierarchy === "Intermediate").length,
      WeakActions: ap.filter((a) => a.hierarchy === "Weak").length,
      CompletedActions: ap.filter((a) => a.status === "Completed").length,
      OverdueActions: ap.filter((a) => a.status === "Overdue").length,
      WorkflowStatus: r.status
    };
  });
}

export function buildRcaActionRows(rcaRecords = []) {
  const rows = [];
  rcaRecords.forEach((r) => {
    const d = r.data || {};
    (d.actionPlan || []).forEach((a, idx) => {
      if (!a.action && !a.factor) return;
      rows.push({
        RcaRefNo: r.ref,
        LinkedIrRef: d.irRefNo || r.linkedRef || "",
        State: r.state,
        Facility: r.facilityName,
        ActionNo: idx + 1,
        RootCauseFactor: a.factor || "",
        ActionDescription: a.action || "",
        Hierarchy: a.hierarchy || "",
        PersonResponsible: a.person || "",
        Evidence: a.evidence || "",
        ExpectedDate: a.date || "",
        Status: a.status || ""
      });
    });
  });
  return rows;
}

export async function dispatchWebhook(endpointUrl, eventName, summaryPayload = {}) {
  if (!endpointUrl || !/^https:\/\//i.test(endpointUrl.trim())) {
    return { ok: false, error: "Webhook URL must use HTTPS." };
  }
  try {
    const res = await fetch(endpointUrl.trim(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: "MyQ-Core",
        event: eventName,
        timestamp: new Date().toISOString(),
        data: summaryPayload
      })
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err?.message || "Network error" };
  }
}
