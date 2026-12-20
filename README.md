# MyQ-Core v2

**National Healthcare Quality & Risk Surveillance CMS Platform · Ministry of Health Malaysia**

## Overview

**MyQ-Core v2** is a modular, multi-programme, offline-capable web platform designed to unify healthcare quality monitoring, patient safety reporting, infection prevention surveillance, clinical registries, national KPI benchmarking, and public patient satisfaction feedback across the Ministry of Health Malaysia.

Built as a lightweight, zero-build ES module architecture backed by **Firebase Authentication**, **Cloud Firestore**, and an **Offline Service Worker + AES-GCM IndexedDB Vault**, MyQ-Core v2 supports all **6 Ministry of Health Programmes** (*Medical, Public Health, Oral Health, Pharmaceutical Services, Food Safety & Quality, and Research & Technical Support*) under a single multi-tenant codebase. Server-side Role-Based Access Control (RBAC), geographic & programme Row-Level Security (RLS), client-side PII cryptography, and immutable Before/After JSON audit trails are enforced across every tier—from clinics and hospitals through PKD, JKN, Programme HQ, Platform Superadmin, and National Committees.

---

## Core Modules & Capabilities

### 1. Unified Operational Workspace & Approval Queue (`index.html`)
* **Unified CMS Sidebar & Programme Switcher:** Built-in clinical modules and published custom surveillances appear seamlessly together, dynamically filtered by the active officer's programme (with a topbar **Programme Switcher** for Platform Superadmins).
* **Tabbed Approval Queue:** Dedicated tabs for *All Scoped*, *Pending My Action*, *Upstream Backlog*, *Drafts & Returned*, and *Finalized*, with **flag-first priority sorting**, queue age indicators, SLA countdowns, **Batch Approve**, and a slide-over **Clinical Quick-View Review Drawer**.
* **Progressive Record Lifecycle:** Full support for **Encrypted Device Drafts** (offline), **Cloud Drafts**, **Batch Draft Submission**, **Returned (Rejected)** with mandatory correction remarks, **Finalized**, and controlled **Unlock for Amendment**.
* **Live Action Alert Bell & Offline Sync Drawer:** Topbar reminders for returned cases, pending verifications, stale drafts ($> 7\text{ days}$), pending registrations, and queued offline submissions.

### 2. Patient Safety Incident Reporting — IR 3.0 (`js/module-ir.js`)
* Programme-tailored departments, incident categories, designations, patient types, and CMS extra fields (with presets for Medical, Public Health, Oral Health, and Pharmaceutical Services).
* Two-stage medico-legal workflow (**Section A Reporter Entry** and **Section B Quality / Risk Manager Verification**) with canvas digital signatures, auto-generated reference numbers (`ACRONYM-MMYYYY-NNN`), and 5-working-day SLA tracking.
* Automatic **Malaysian MyKad** parsing (auto-fills Age & Gender), **Duplicate as Draft** (clears PII while retaining unit/category context), batch draft submission, A4 PDF printing, and automatic **mandatory RCA²** triggers for Severe and Death outcomes.

### 3. Root Cause Analysis & Action — RCA² (`js/module-rca.js`)
* Structured **London Protocol** investigation workspace pre-filled directly from linked Severe/Death IR 3.0 records with customizable CMS contributing factor categories.
* Live interactive 7-category **SVG Fishbone Diagram** (clickable to jump to factor sections and embedded directly in A4 PDF printouts).
* Chronological Sequence of Events, **5 Rules of Causation** chain table, and Action Plan tracker requiring at least one **Strong** or **Intermediate** systemic action before Team Leader sign-off.
* Persistent **SHA-256 per-row password locks** to protect verified Action Plan evidence and status updates across sessions.

### 4. MDRO 2.0 Active Surveillance (`js/module-mdro.js`)
* Implements the **Ministry of Health MDRO Surveillance Manual (3rd Edition, 2022)** (`MDRO/MOH/2022/1–6`).
* Automated **inclusion & exclusion checks** (flagging Emergency/Outpatient cases, routine non-contact screening swabs, and contaminant isolates) and live **Appendix 2 HCAI auto-classification** (48-hour admission threshold, 30-day non-implant / 90-day implant surgical windows, prior 12-month MOH/non-MOH exposure, and CA-MRSA device checks).
* **Zero-Wipe Rapid Grid Spreadsheet Editor** for rapid side-by-side draft editing/entry without overwriting existing clinical diagnoses or multi-row **Antibiotic Exposure History** logs.
* **Automated Statistical Cluster & Outbreak Spike Watchlist** flagging monthly organism surges exceeding baseline ($> \mu + 2\sigma$ or $\ge 2\times$ monthly mean), clickable **Department $\times$ Organism Cluster Heatmap**, persistent monthly denominators (admissions & patient-days), auto-compiled **HA-MDRO Bacteraemia** registries with 1-month mortality tracking, visual 48-hour timeline dossiers, and 2-sheet validated `.xlsx` import/export.

### 5. MyMedical KPI — HPIA & CliSQi (`js/module-kpi.js`)
* Unified indicator reporting for **HPIA**, **CliSQi**, and programme-specific KPIs across **1st Half (Jan–Jun)** and **Yearly (Jan–Dec)** cycles.
* Fast inline Numerator/Denominator entry for single-target KPIs plus a full modal for **Split-Target KPIs** (e.g. `360 | 240`), cleanly distinguishing numeric `0` from `NA` and `ND`, with pulsing alert indicators for standard shortfalls.
* **Decoupled SIQ Evidence Link** management allowing facilities to update SIQ links independently even after performance verification until permanently locked.
* **Facility Comparative Benchmarking Report Card** normalizing approved scores onto a $0.0000 - 1.0000$ Performance Index across *Facility vs. Facility Type (Type 1–5 / Standalone) vs. State vs. National* averages.
* **Reporting Progress Tracker**, **2-Column Facility Submission Tracking Matrix**, official printable A4 **Performance Verification Form (`PVF.CPSU Ver. 2025`)**, and **HQ Indicator Catalog** with Smart Disable (`Inactive`) and bulk Excel import/export.

### 6. KKM Woundcare Registry (`js/module-woundcare.js`)
* Longitudinal multi-visit wound episode tracking via auto-generated **Wound Episode UIDs** (`Kes Baru` and one-click **`+ Follow-Up` / `Kes Ulangan`** inheriting episode metadata and encrypted PII).
* Automatic **terminal episode locking** upon `Healed` or `Died` outcomes to preserve clinical closure integrity.
* Malaysian MyKad auto-fill, wound dimensions ($L \times W \times D$) with automatic area ($\text{cm}^2$) calculation, and grouped **Modern vs. Conventional** cleansing solutions and primary/secondary dressings.
* Zero-wipe **Rapid Grid Editor**, encrypted offline drafts for clinic/outreach visits, validated bulk `.xlsx` import, and official **PER.1 & PER.2** multi-sheet Excel exports.

### 7. Surveillance CMS Studio (`form-engine.html`, `js/module-form-engine.js`)
A 4-tab no-code governance studio for JKN and HQ Administrators:
1. **Form Builder (with Versioning & Starters):** Build surveillance instruments with 13 element types (Section, Text, Narrative, Number, Date, Time, Dropdown, Radio, Multi-Select, **Scored Matrix/Likert Grids**, **Dynamic Repeating Tables with auto-sums**, Encrypted PII, and Digital Signature Pads), conditional visibility logic, a safe KPI formula engine, Skip-Level workflow toggles, Interactive Testbed, and optional Public/QR publishing.
2. **Unified Surveillance Catalog Organizer:** Reorder, categorize, clone versions, and control per-programme visibility (`ALL` vs. programme-specific) for both built-in clinical modules and published custom forms.
3. **Per-Programme Clinical Taxonomies & Extra Fields:** Customize dropdowns, categories, London Protocol factors, MDRO dictionaries, and Woundcare materials per programme while preserving **Protected System Keys** for national analytics, plus attach extra custom fields to core forms.
4. **Priority Flagging Rule Engine:** Construct multi-condition `AND`/`OR` alert rules across modules, test against real Firestore records via **Live Database Impact Preview**, and trigger batch re-evaluation.

### 8. Analytics, Interactive Malaysia Map & Executive BI (`analytics.html`, `js/module-analytics.js`)
* **Customizable 12-Column Executive Overview:** 22 built-in widgets spanning IR 3.0, RCA², MDRO 2.0 (rates & spike watchlist), MyMedical KPI achievement, Woundcare material trends, and MyPSQ satisfaction radar—with per-user layout persistence in Firestore.
* **Interactive National Map (Malaysia):** Powered by **Leaflet 1.9.4** with **15 State Bubbles**, **Facility Pins**, **3 keyless basemaps** (*Esri Street, Esri Minimal Gray, OpenStreetMap*), **4 quick-zoom regions** (*All Malaysia, Peninsular, Klang Valley, Sabah & Sarawak*), metric filters, and click-to-filter cross-linking.
* **Self-Service BI Chart Builder:** Query any clinical module or published CMS form, aggregate by Count/Sum/Average, choose visualization types, and pin custom charts directly to the Executive Overview.
* **Audited Cross-Module Explorer & Exports:** One-click exports for IR CSV, RCA² & Action Plans CSV, MDRO Full/Core `.xlsx`, KPI `.xlsx`, Woundcare PER.1/PER.2 `.xlsx`, MyPSQ CSV, Explorer CSV, and A4 Executive PDF.

### 9. Administration & Governance Portal (`admin.html`, `js/module-admin.js`)
* **Delegated RBAC & 3-Sheet Batch User Onboarding:** Approve staff/facility registrations strictly within authority scope, provision single accounts via an isolated secondary Auth client, or batch-import/update users via `.xlsx`/`.csv` with live progress tracking.
* **Master Facilities, KPI Types & Cascading Rename:** Maintain hospitals, clinics, PKDs, and JKNs with **KPI Benchmark Types (`Type 1–5 / Standalone`)** and map coordinates (`Lat`/`Lng`), batch-upload via 2-sheet Excel, and run Superadmin **Cascading Facility Renames** across linked Users, Records, and KPI Entries.
* **Skip-Level Workflow & SLA Console:** Toggle approval nodes per module for Hospital vs. Primary Care pipelines and manage **Direct-to-HQ Facility Overrides** (e.g., HKL, IKN, PDN).
* **Integrations Console:** Cloud Firestore health monitor, **HL7 FHIR R4** (`DiagnosticReport` / `Bundle`) LIS/EMR ingestion directly into MDRO 2.0, and outbound HTTPS Webhooks.
* **Global System Settings & Health Diagnostics (Superadmin):** Emergency **Maintenance Mode** lock, Public Self-Registration toggle, Self-Service KPI Discipline Menu toggle, and live diagnostics verifying Firestore, AES-GCM vault, Service Worker, KPI catalog, and active Flag Rules.
* **Immutable Audit Ledger with Before/After JSON Diff Viewer:** Searchable, exportable security ledger displaying side-by-side field-level changes for administrative and record mutations.

### 10. Public Feedback Portal (MyPSQ) & A4 QR Poster Studio (`public-form.html`, `poster-generator.html`)
* **5-Language MyPSQ Survey:** Public zero-login patient satisfaction survey supporting **English, Bahasa Malaysia, Mandarin, Tamil, and Bahasa Iban** with URL-parameter prefill & locking (`state`, `hospital`, `service`, `treatment`, `treatmentText`, `language`), live 500-response quota counter, anti-bot challenge, cooldown timer, and dynamic rendering of public CMS forms.
* **A4 QR Poster Generator:** Live-scaled A4 poster studio featuring `./images/jata-negara.png` crest integration (plus custom logo override), Malay/English headings, instant direct QR generation (plus optional short-URL override), and vector A4 PDF download via `jsPDF`.

---

## Security & Offline-First Architecture

| Security / Resilience Layer | Implementation |
| --- | --- |
| **Authentication & Sessions** | Firebase Email/Password authentication, configurable persistence, Emergency Maintenance Mode gate, and automatic **30-minute inactivity sign-out**. |
| **Server-Side Multi-Programme RLS** | Enforced in `firestore.rules` matching caller `role`, `status`, `tenantScope`, `program`, `state`, `pkdId`, and `facilityId`. |
| **Anti-IDOR Protection** | Cryptographic `UUIDv4` record IDs and immutable ownership metadata (`createdBy`, `state`, `facilityId`). |
| **Client-Side PII Cryptography** | Patient Name, MyKad/IC, and MRN/RN are encrypted in-browser using Web Crypto **PBKDF2 (100,000 iterations) + AES-256-GCM** before cloud storage, masked automatically in lists/exports, and require an **audited `PII_REVEAL` action** to decrypt. |
| **Offline-First PWA & Sync Outbox** | Service Worker (`sw.js`) caches the application shell; `api/offline.js` stores **AES-GCM encrypted Device Drafts** and **Queued Outbox Submissions** in IndexedDB and auto-syncs upon reconnection. |
| **Action Plan Integrity** | RCA² Action Plan evidence/status rows support persistent **SHA-256** password-hash row locking; MyMedical KPI supports permanent SIQ link locking. |
| **XSS, CSV & Formula Safety** | Strict HTML escaping across all views, CSV macro/formula injection neutralization, and a custom recursive-descent arithmetic parser for KPI & Form Engine formulas (zero `eval()`). |
| **Immutable Audit Ledger** | Firestore rules permanently prohibit `update` and `delete` on `audit_logs`, capturing Before/After JSON diffs for critical mutations. |
| **Public Write Isolation** | `public_submissions` is write-only for unauthenticated callers with strict schema validation; public users cannot read or alter submitted surveys. |

---

## Role-Based Access Control (RBAC) Hierarchy

| Role Code | Label | Scope | Key Capabilities |
| --- | --- | --- | --- |
| `FACILITY_PIC` | Facility PIC | Assigned Facility & Programme | Create/save cloud & offline drafts, Rapid Grid, Excel upload, submit IR/RCA²/MDRO/KPI/Woundcare/CMS forms, reveal own-facility PII (audited), generate QR posters. |
| `FACILITY_APPROVER` | Facility Approver / QM | Assigned Facility & Programme | Verify IR Section B & RCA², Batch Approve Approval Queue & KPIs, unlock records for amendment, approve Facility PIC registrations, print official PVF. |
| `PKD` | District Health Office (PKD) | Assigned District & Programme | Review Health Clinic (KK) and Dental Clinic (KP) submissions, manage district facility staff registrations, track district KPIs & analytics. |
| `JKN` | State Health Dept (JKN) | Assigned State & Programme | Verify state submissions, use Surveillance CMS Studio, manage state facilities & staff (up to JKN tier), inspect State KPI Tracking Matrix, Audit Ledger & Map. |
| `HQ` (`tenantScope: PROGRAM`) | Programme HQ Admin | National (All 15 States · 1 Programme) | Manage programme taxonomies, KPI Indicator Catalog, Workflows & SLAs, Flagging Rules, programme users, and national programme analytics. |
| `HQ` (`tenantScope: ALL`) | Platform Superadmin | National (All 15 States · All 6 Programmes) | Full cross-programme oversight via Programme Switcher, Unified Catalog visibility, Global System Gates (Maintenance Mode, Registration, Direct-to-HQ), Cascading Facility Rename, FHIR R4, Webhooks, and Health Diagnostics. |
| `COMMITTEE` | National Committee | National (All 15 States) | Final oversight sign-off stage (e.g. Severe IR / RCA²) and cross-state executive analytics. |

---

## Technology Stack

* **Frontend:** Vanilla HTML5, CSS3 Custom Properties (Dark/Light themes, A4 Print Media), ES6 Modules, Service Worker PWA
* **Backend & Security:** Firebase v13.5.1 (Authentication, Cloud Firestore, Analytics), Web Crypto API (`AES-256-GCM`, `PBKDF2`, `SHA-256`), IndexedDB
* **Visualization & Reporting:** Leaflet 1.9.4 (Interactive Malaysia Map), Chart.js 4.4.1, SheetJS (`xlsx` 0.18.5), QRCode.js 1.0.0, jsPDF 2.5.1
* **Clinical & Interoperability Standards:** HL7 FHIR R4 (`DiagnosticReport` / `Bundle`), London Protocol (RCA²), MoH MDRO Surveillance Manual 3rd Edition (2022), HPIA & CliSQi (`PVF.CPSU Ver. 2025`), KKM Woundcare (`PER.1` / `PER.2`), Simplified PSQ-18 (MyPSQ)
