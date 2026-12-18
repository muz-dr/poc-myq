import {
  uuid,
  sanitizeText,
  encryptPIIFields,
  decryptPIIFields,
  encryptLegacyFile,
  decryptLegacyFile,
  validateUploadFile,
  getMaskedField
} from "./security.js";
import {
  listFacilities,
  resolveStagesForFacility,
  createRecord
} from "./db.js";
import {
  MDRO_DATA,
  IR_DATA,
  RCA_DATA
} from "../js/master-data.js";

const MDRO_PII_FIELDS = [
  { key: "patientName", kind: "name" },
  { key: "mrn", kind: "id" },
  { key: "icPassport", kind: "id" }
];

const IR_PII_FIELDS = [
  { key: "patientName", kind: "name" },
  { key: "patientRN", kind: "id" }
];

const RCA_PII_FIELDS = [
  { key: "patientRN", kind: "id" }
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
    const s = String(v ?? "").replace(/\r?\n/g, " ");
    return s.includes(",") || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [
    headers.map(escCell).join(","),
    ...rowArrays.map((r) => r.map(escCell).join(","))
  ].join("\n");
}

export function downloadCsv(csvText, filename) {
  downloadBlob(new Blob(["\uFEFF" + csvText], { type: "text/csv;charset=utf-8;" }), filename);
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

function normalizeOrganism(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  if (s.includes("mrsa") || s.includes("methicillin")) return "MRSA";
  if (s.includes("baumannii") || s.includes("acinetobacter")) return "A. baumannii";
  if (s.includes("cre") || s.includes("carbapenem")) return "CRE";
  if (s.includes("vre") || s.includes("vancomycin")) return "VRE";
  if (s.includes("kleb")) return "ESBL : Kleb Pneumo";
  if (s.includes("coli")) return "ESBL : E. coli";
  const exact = MDRO_DATA.ORGANISMS.find((o) => o.toLowerCase() === s);
  return exact || "";
}

function normalizeSpecimen(raw) {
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
  return "Others";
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
    const inState = facilities.find((f) => f.state === fallbackState);
    if (inState) return inState;
  }
  return facilities[0] || null;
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
    const facObj = matchFacilityByName(facilities, facName, stateHint);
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

export async function parseLegacyUpload(file, actor) {
  const check = validateUploadFile(file, [".ir", ".rca", ".psbatch", ".json"], 12);
  if (!check.ok) throw new Error(check.error);

  const text = await file.text();
  const parsed = JSON.parse(text);
  const facilities = await listFacilities();

  if (parsed?.meta?.format === "psbatch") {
    const results = [];
    for (const entry of parsed.ir || []) {
      if (entry?.data) results.push(await normalizeLegacyIr(entry.data, facilities, actor));
    }
    for (const entry of parsed.rca || []) {
      if (entry?.data) results.push(await normalizeLegacyRca(entry.data, facilities, actor));
    }
    return { kind: "PSBATCH", records: results };
  }

  const preferred = file.name.toLowerCase().endsWith(".rca") ? "RCA" : "IR";
  const decrypted = parsed.v === 1 && parsed.iv && parsed.data
    ? await decryptLegacyFile(parsed, preferred)
    : parsed;

  if (decrypted?.sectionA || decrypted?.meta?.form === "IR2.0" || decrypted?.meta?.form === "IR" || decrypted?.meta?.form === "IR3.0") {
    const rec = await normalizeLegacyIr(decrypted, facilities, actor);
    return { kind: "IR", records: [rec] };
  }
  if (decrypted?.meta?.form === "RCA2" || decrypted?.contributingFactors || decrypted?.causationChain) {
    const rec = await normalizeLegacyRca(decrypted, facilities, actor);
    return { kind: "RCA", records: [rec] };
  }
  throw new Error("Unrecognized clinical file schema.");
}

async function normalizeLegacyIr(src, facilities, actor) {
  const a = src.sectionA || {};
  const b = src.sectionB || {};
  const facObj = matchFacilityByName(facilities, a.facilityName || actor?.facilityName, a.facilityState || actor?.state);
  const stages = await resolveStagesForFacility("IR", facObj);
  const ref = src.meta?.refNo || `IR-${facObj?.code || "MOH"}-${Date.now().toString().slice(-5)}`;
  const rawData = {
    dateReporting: a.dateReporting || new Date().toISOString().slice(0, 10),
    dateIncident: a.dateIncident || a.dateReporting || new Date().toISOString().slice(0, 10),
    dateIncidentApprox: a.dateIncidentApprox || "",
    timeIncident: a.timeIncident || "",
    timeIncidentApprox: a.timeIncidentApprox || "",
    patientName: a.patientName || "",
    patientRN: a.patientRN || "",
    patientAge: a.patientAge || "",
    patientEthnic: a.patientEthnic || "",
    gender: a.gender || "",
    patientStatus: a.status || "",
    langBarrier: a.langBarrier || "",
    diagnosis: a.diagnosis || "",
    patientType: a.patientType || "",
    locationWard: a.locationWard || "",
    departments: a.departments || {},
    incidentType: a.incidentType || "Actual",
    categories: a.categories || {},
    description: a.description || "",
    outcome: a.outcome || (a.incidentType === "Near Miss" ? "None" : ""),
    immediateAction: a.immediateAction || {},
    reporterDesignation: a.reporterDesignation || "",
    reporterDesignationOther: a.reporterDesignationOther || "",
    dateReported: a.dateReported || a.dateReporting || "",
    sectionB: {
      actionPrescription: !!b.actionPrescription,
      actionMonitor: !!b.actionMonitor,
      actionRCA: !!b.actionRCA,
      actionMIRCA: !!b.actionMIRCA,
      comments: b.comments || "",
      eirDate: b.eirDate || "",
      eirRefNo: b.eirRefNo || ""
    },
    formStage: src.meta?.stage || 0
  };

  const encryptedData = await encryptPIIFields(rawData, IR_PII_FIELDS);
  const stageIdx = (src.meta?.stage || 0) >= 2 ? 1 : 0;

  return {
    id: uuid(),
    module: "IR",
    ref,
    date: rawData.dateIncident,
    state: facObj?.state || a.facilityState || actor?.state || "",
    pkdId: facObj?.pkdId || "",
    facilityId: facObj?.id || actor?.facilityId || "",
    facilityName: facObj?.name || a.facilityName || actor?.facilityName || "",
    program: facObj?.program || "Medical Programme",
    stages,
    stageIdx,
    status: "ACTIVE",
    data: encryptedData,
    signatures: src.signatures || {},
    initialRemarks: "Imported from encrypted .ir file"
  };
}

async function normalizeLegacyRca(src, facilities, actor) {
  const cov = src.cover || {};
  const facObj = matchFacilityByName(facilities, cov.hospitalName || actor?.facilityName, cov.facilityState || actor?.state);
  const stages = await resolveStagesForFacility("RCA", facObj);
  const ref = cov.hospitalRefNo || src.meta?.refNo || `RCA-${facObj?.code || "MOH"}-${Date.now().toString().slice(-5)}`;
  const rawData = {
    irRefNo: cov.irRefNo || "",
    hospitalRefNo: cov.hospitalRefNo || ref,
    patientRN: cov.patientRN || "",
    incidentType: cov.incidentType || "",
    incidentDate: cov.incidentDate || new Date().toISOString().slice(0, 10),
    rcaStartDate: cov.rcaStartDate || new Date().toISOString().slice(0, 10),
    team: src.team || { leadName: "", leadDesig: "", members: [] },
    summary: src.summary || "",
    sequenceOfEvents: src.sequenceOfEvents || [],
    contributingFactors: src.contributingFactors || {},
    causationChain: src.causationChain || [],
    rootCauses: src.rootCauses || { factor1: "", factor2: "", factor3: "" },
    actionPlan: src.actionPlan || [],
    rowLockHash: src.meta?.rowLockHash || null,
    formStage: src.meta?.stage || 0
  };

  const encryptedData = await encryptPIIFields(rawData, RCA_PII_FIELDS);
  const stageIdx = (src.meta?.stage || 0) >= 2 ? 1 : 0;

  return {
    id: uuid(),
    module: "RCA",
    ref,
    linkedRef: cov.irRefNo || "",
    date: rawData.incidentDate,
    state: facObj?.state || cov.facilityState || actor?.state || "",
    pkdId: facObj?.pkdId || "",
    facilityId: facObj?.id || actor?.facilityId || "",
    facilityName: facObj?.name || cov.hospitalName || actor?.facilityName || "",
    program: facObj?.program || "Medical Programme",
    stages,
    stageIdx,
    status: "ACTIVE",
    data: encryptedData,
    signatures: src.signatures || {},
    initialRemarks: "Imported from encrypted .rca file"
  };
}

export async function exportRecordAsLegacyFile(record, allowUnmasked = false) {
  const data = allowUnmasked
    ? await decryptPIIFields(record.data || {}, ["patientName", "patientRN", "mrn", "icPassport"])
    : { ...(record.data || {}) };

  if (!allowUnmasked) {
    if (data.patientName) data.patientName = getMaskedField(data.patientName, "name");
    if (data.patientRN) data.patientRN = getMaskedField(data.patientRN, "id");
  }

  if (record.module === "IR") {
    const legacy = {
      meta: {
        refNo: record.ref,
        stage: data.formStage || (record.status === "FINAL" ? 2 : 1),
        savedAt: new Date().toISOString(),
        form: "IR2.0"
      },
      sectionA: {
        dateReporting: data.dateReporting || record.date,
        facilityState: record.state,
        facilityName: record.facilityName,
        patientName: data.patientName || "",
        dateIncident: data.dateIncident || record.date,
        dateIncidentApprox: data.dateIncidentApprox || "",
        timeIncident: data.timeIncident || "",
        timeIncidentApprox: data.timeIncidentApprox || "",
        patientRN: data.patientRN || "",
        patientAge: data.patientAge || "",
        patientEthnic: data.patientEthnic || "",
        gender: data.gender || "",
        status: data.patientStatus || "",
        langBarrier: data.langBarrier || "",
        diagnosis: data.diagnosis || "",
        patientType: data.patientType || "",
        locationWard: data.locationWard || "",
        departments: data.departments || {},
        incidentType: data.incidentType || "Actual",
        categories: data.categories || {},
        description: data.description || "",
        outcome: data.outcome || "",
        immediateAction: data.immediateAction || {},
        reporterDesignation: data.reporterDesignation || "",
        reporterDesignationOther: data.reporterDesignationOther || "",
        dateReported: data.dateReported || record.date
      },
      sectionB: data.sectionB || {},
      signatures: record.signatures || {}
    };
    const encrypted = await encryptLegacyFile(legacy, "IR");
    downloadBlob(
      new Blob([encrypted], { type: "application/octet-stream" }),
      `${record.ref.replace(/[^a-z0-9\-]/gi, "_")}.ir`
    );
    return;
  }

  if (record.module === "RCA") {
    const legacy = {
      meta: {
        form: "RCA2",
        stage: data.formStage || (record.status === "FINAL" ? 2 : 1),
        savedAt: new Date().toISOString(),
        refNo: record.ref,
        rowLockHash: data.rowLockHash || null
      },
      cover: {
        hospitalName: record.facilityName,
        facilityState: record.state,
        hospitalRefNo: record.ref,
        patientRN: data.patientRN || "",
        incidentType: data.incidentType || "",
        irRefNo: data.irRefNo || record.linkedRef || "",
        incidentDate: data.incidentDate || record.date,
        rcaStartDate: data.rcaStartDate || record.date
      },
      team: data.team || { leadName: "", leadDesig: "", members: [] },
      summary: data.summary || "",
      sequenceOfEvents: data.sequenceOfEvents || [],
      contributingFactors: data.contributingFactors || {},
      causationChain: data.causationChain || [],
      rootCauses: data.rootCauses || { factor1: "", factor2: "", factor3: "" },
      actionPlan: data.actionPlan || [],
      signatures: record.signatures || {}
    };
    const encrypted = await encryptLegacyFile(legacy, "RCA");
    downloadBlob(
      new Blob([encrypted], { type: "application/octet-stream" }),
      `${record.ref.replace(/[^a-z0-9\-]/gi, "_")}.rca`
    );
  }
}

export function exportPsBatchBundle(irRecords = [], rcaRecords = []) {
  const stripSigs = (sigs) => {
    const out = {};
    Object.entries(sigs || {}).forEach(([k, v]) => {
      out[k] = { ...(v || {}), sigData: v?.sigData ? "[stripped]" : "" };
    });
    return out;
  };
  const batch = {
    meta: {
      format: "psbatch",
      version: 1,
      exportedAt: new Date().toISOString(),
      exportedBy: "MyQ-Core",
      totalIR: irRecords.length,
      totalRCA: rcaRecords.length
    },
    ir: irRecords.map((r) => ({
      filename: `${r.ref}.ir`,
      data: {
        meta: { refNo: r.ref, stage: r.data?.formStage || 1, savedAt: r.updatedAt, form: "IR2.0" },
        sectionA: {
          ...(r.data || {}),
          facilityState: r.state,
          facilityName: r.facilityName,
          patientName: getMaskedField(r.data?.patientName, "name"),
          patientRN: getMaskedField(r.data?.patientRN, "id")
        },
        sectionB: r.data?.sectionB || {},
        signatures: stripSigs(r.signatures)
      }
    })),
    rca: rcaRecords.map((r) => ({
      filename: `${r.ref}.rca`,
      data: {
        meta: { form: "RCA2", stage: r.data?.formStage || 1, savedAt: r.updatedAt, refNo: r.ref },
        cover: {
          hospitalName: r.facilityName,
          facilityState: r.state,
          hospitalRefNo: r.ref,
          patientRN: getMaskedField(r.data?.patientRN, "id"),
          incidentType: r.data?.incidentType || "",
          irRefNo: r.data?.irRefNo || r.linkedRef || "",
          incidentDate: r.data?.incidentDate || r.date,
          rcaStartDate: r.data?.rcaStartDate || r.date
        },
        team: r.data?.team || {},
        summary: r.data?.summary || "",
        sequenceOfEvents: r.data?.sequenceOfEvents || [],
        contributingFactors: r.data?.contributingFactors || {},
        causationChain: r.data?.causationChain || [],
        rootCauses: r.data?.rootCauses || {},
        actionPlan: r.data?.actionPlan || [],
        signatures: stripSigs(r.signatures)
      }
    }))
  };
  const dateStr = new Date().toISOString().slice(0, 10);
  downloadBlob(
    new Blob([JSON.stringify(batch, null, 2)], { type: "application/json" }),
    `MyQCore_PSBatch_${dateStr}.psbatch`
  );
}

export function downloadMdroExcelTemplate(facilityName = "Hospital Sungai Buloh", state = "Selangor") {
  if (typeof window.XLSX === "undefined") {
    throw new Error("Excel library (SheetJS) is not loaded.");
  }
  const rows = [
    {
      State: state,
      Facility: facilityName,
      PatientName: "Patient A",
      RN: "MRN-880101",
      ICPassport: "620101-10-5123",
      Age: 64,
      Gender: "Male",
      DateOfAdmission: "2026-12-01",
      WardOnAdmission: "ICU 1",
      Department: "ICU",
      DiagnosisOnAdmission: "Septic Shock",
      PreviousEncounter: "NO",
      PreviousFacility: "",
      PreviousDischargeDate: "",
      DiagnosisOnSample: "Bacteraemia",
      SpecimenDate: "2026-12-06",
      SpecimenType: "Blood",
      ReportDate: "2026-12-07",
      WardSpecimenTaken: "ICU 1",
      Organism: "CRE",
      IsolateStatus: "Infection",
      InfectionType: "BSI",
      BSISource: "Primary",
      HCAIStatus: "HA, Own Facility",
      Antibiotic1: "Carbapenems",
      Antibiotic2: "Cephalosporins",
      Outcome1Month: "Alive",
      DeathRelated: "NO"
    }
  ];
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(rows), "MDRO_LineListing");
  window.XLSX.writeFile(wb, `MyQCore_MDRO_Template_${new Date().getFullYear()}.xlsx`);
}

export async function parseAndValidateMdroExcel(file, facilities = []) {
  if (typeof window.XLSX === "undefined") {
    throw new Error("Excel library (SheetJS) is not loaded.");
  }
  const check = validateUploadFile(file, [".xlsx", ".xls", ".csv"], 10);
  if (!check.ok) throw new Error(check.error);

  const buf = await file.arrayBuffer();
  const wb = window.XLSX.read(new Uint8Array(buf), { type: "array" });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rawRows = window.XLSX.utils.sheet_to_json(sheet, { defval: "" });

  return rawRows.map((row, idx) => {
    const errors = [];
    const warnings = [];
    const facName = sanitizeText(row.Facility || row.Hospital || row.NAME || "", 160);
    const stName = sanitizeText(row.State || "", 80);
    const facObj = matchFacilityByName(facilities, facName, stName);
    const orgRaw = row.Organism || row["ISOLATED ORGANISM"] || "";
    const organism = normalizeOrganism(orgRaw);
    const specDate = sanitizeText(row.SpecimenDate || row.DateOfSpecimen || "", 20);
    const doa = sanitizeText(row.DateOfAdmission || row.DOA || "", 20);
    const isoStatus = sanitizeText(row.IsolateStatus || "Infection", 40);
    const infType = sanitizeText(row.InfectionType || (isoStatus === "Coloniser" ? "NA" : "BSI"), 40);
    const dept = sanitizeText(row.Department || "Medical", 40);

    if (!facName) errors.push("Missing facility name");
    if (!organism) errors.push(`Invalid organism (${orgRaw || "empty"})`);
    if (!specDate) errors.push("Missing specimen date");
    if (isoStatus.toLowerCase() === "contaminant") errors.push("Excluded: Contaminant isolate");
    if (dept.toLowerCase().includes("emergency") || dept.toLowerCase().includes("outpatient") || dept.toLowerCase().includes("clinic")) {
      errors.push("Excluded: Emergency/Outpatient case");
    }
    if (doa && specDate && new Date(specDate) < new Date(doa)) {
      warnings.push("Specimen date precedes admission date");
    }

    return {
      rowNum: idx + 2,
      valid: errors.length === 0,
      errors,
      warnings,
      normalized: {
        facilityObj: facObj,
        state: facObj?.state || stName || "Selangor",
        facilityName: facObj?.name || facName,
        patientName: sanitizeText(row.PatientName || "", 120),
        mrn: sanitizeText(row.RN || row.MRN || "", 60),
        icPassport: sanitizeText(row.ICPassport || "", 40),
        age: sanitizeText(row.Age || "", 20),
        gender: sanitizeText(row.Gender || "Male", 20),
        doa,
        wardAdmission: sanitizeText(row.WardOnAdmission || "", 80),
        department: MDRO_DATA.DEPARTMENTS.includes(dept) ? dept : "Medical",
        diagnosisAdmission: sanitizeText(row.DiagnosisOnAdmission || "", 200),
        previousEncounter: String(row.PreviousEncounter || "NO").toUpperCase() === "YES" ? "YES" : "NO",
        previousFacilityName: sanitizeText(row.PreviousFacility || "", 120),
        previousDischargeDate: sanitizeText(row.PreviousDischargeDate || "", 20),
        diagnosisSpecimen: sanitizeText(row.DiagnosisOnSample || "", 200),
        specDate,
        month: specDate ? (MDRO_DATA.MONTHS[new Date(specDate).getMonth()] || "Jan") : "Jan",
        specimen: normalizeSpecimen(row.SpecimenType || "Blood"),
        reportDate: sanitizeText(row.ReportDate || specDate, 20),
        wardSpecimen: sanitizeText(row.WardSpecimenTaken || row.WardOnAdmission || "", 80),
        organism: organism || "Others",
        isolateStatus: MDRO_DATA.ISOLATE_STATUSES.includes(isoStatus) ? isoStatus : "Infection",
        infectionType: MDRO_DATA.INFECTION_TYPES.includes(infType) ? infType : "Others",
        bsiSource: sanitizeText(row.BSISource || (infType === "BSI" ? "Primary" : ""), 20),
        hcai: MDRO_DATA.HCAI_STATUSES.includes(row.HCAIStatus) ? row.HCAIStatus : "HA, Own Facility",
        antibiotic1: sanitizeText(row.Antibiotic1 || "None", 60),
        antibiotic2: sanitizeText(row.Antibiotic2 || "None", 60),
        outcome: MDRO_DATA.OUTCOMES.includes(row.Outcome1Month) ? row.Outcome1Month : "NA",
        deathRelated: String(row.DeathRelated || "NO").toUpperCase() === "YES" ? "YES" : "NO",
        outbreakFlag: false
      }
    };
  });
}

export function exportMdroWorkbook(mdroRecords = [], totalAdmissions = 0, totalPatientDays = 0, label = "National") {
  if (typeof window.XLSX === "undefined") {
    throw new Error("Excel library (SheetJS) is not loaded.");
  }
  const adm = Math.max(0, Number(totalAdmissions) || 0);
  const days = Math.max(0, Number(totalPatientDays) || 0);

  const lineListing = mdroRecords.map((r, idx) => {
    const d = r.data || {};
    return {
      No: idx + 1,
      RefNo: r.ref,
      State: r.state,
      Hospital: r.facilityName,
      RN_Masked: getMaskedField(d.mrn, "id"),
      Age: d.age || "",
      Gender: d.gender || "",
      DateOfAdmission: d.doa || "",
      WardAdmission: d.wardAdmission || "",
      Department: d.department || "",
      PreviousEncounter: d.previousEncounter || "NO",
      SpecimenDate: d.specDate || r.date,
      Month: d.month || "",
      SpecimenType: d.specimen || "",
      Organism: d.organism || "",
      IsolateStatus: d.isolateStatus || "",
      InfectionType: d.infectionType || "",
      BSISource: d.bsiSource || "",
      HCAIStatus: d.hcai || "",
      Antibiotic1: d.antibiotic1 || "",
      Antibiotic2: d.antibiotic2 || "",
      Outcome1Month: d.outcome || "NA",
      DeathRelated: d.deathRelated || "NO",
      WorkflowStatus: r.status
    };
  });

  const bacteraemia = lineListing.filter(
    (x) => x.IsolateStatus === "Infection" && x.InfectionType === "BSI" && x.HCAIStatus.startsWith("HA")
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

  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(lineListing.length ? lineListing : [{ Info: "No records" }]), "L.Listing Main");
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(bacteraemia.length ? bacteraemia : [{ Info: "No HA-BSI records" }]), "L.Listing Bacteraemia");
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(rateSummary), "Rate Summary");
  const dateStr = new Date().toISOString().slice(0, 10);
  window.XLSX.writeFile(wb, `MyQCore_MDRO_Report_${label.replace(/[^a-z0-9]/gi, "_")}_${dateStr}.xlsx`);
}

export function downloadCustomFormTemplate(formDef) {
  if (typeof window.XLSX === "undefined") {
    throw new Error("Excel library (SheetJS) is not loaded.");
  }
  const sample = { State: "Selangor", Facility: "Hospital Sungai Buloh" };
  (formDef.fields || []).forEach((f) => {
    if (f.type === "section" || f.type === "signature") return;
    if (f.type === "matrix") {
      (f.rows || []).forEach((rowLabel, idx) => {
        sample[`${f.key}_R${idx + 1}`] = (f.columns && f.columns[0]) || "3";
      });
    } else if (f.type === "table") {
      sample[f.key] = JSON.stringify([Object.fromEntries((f.columns || []).map((c) => [c.key || c.label, ""]))]);
    } else if (f.type === "number") {
      sample[f.key] = 10;
    } else if (f.type === "date") {
      sample[f.key] = new Date().toISOString().slice(0, 10);
    } else if (f.type === "select" || f.type === "radio") {
      const opts = Array.isArray(f.options) ? f.options : String(f.options || "").split(",");
      sample[f.key] = (opts[0] || "Option 1").trim();
    } else {
      sample[f.key] = "Sample";
    }
  });
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet([sample]), "Template");
  window.XLSX.writeFile(wb, `${(formDef.name || "Surveillance").replace(/[^a-z0-9]/gi, "_")}_Template.xlsx`);
}

export async function parseCustomFormExcel(file, formDef, facilities = []) {
  if (typeof window.XLSX === "undefined") {
    throw new Error("Excel library (SheetJS) is not loaded.");
  }
  const check = validateUploadFile(file, [".xlsx", ".xls", ".csv"], 10);
  if (!check.ok) throw new Error(check.error);

  const buf = await file.arrayBuffer();
  const wb = window.XLSX.read(new Uint8Array(buf), { type: "array" });
  const rawRows = window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "" });

  return rawRows.map((row) => {
    const facObj = matchFacilityByName(facilities, row.Facility || "", row.State || "");
    const data = {};
    (formDef.fields || []).forEach((f) => {
      if (f.type === "section" || f.type === "signature") return;
      if (f.type === "matrix") {
        const m = {};
        (f.rows || []).forEach((rowLabel, idx) => {
          m[rowLabel] = row[`${f.key}_R${idx + 1}`] ?? "";
        });
        data[f.key] = m;
      } else if (f.type === "table") {
        try {
          data[f.key] = typeof row[f.key] === "string" && row[f.key].trim().startsWith("[")
            ? JSON.parse(row[f.key])
            : [];
        } catch {
          data[f.key] = [];
        }
      } else {
        data[f.key] = row[f.key] ?? "";
      }
    });
    return {
      state: facObj?.state || row.State || "Selangor",
      facilityId: facObj?.id || "",
      facilityName: facObj?.name || row.Facility || "",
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
