## Overview

**MyQ-Core** is a modular, multi-programme web platform designed to unify healthcare quality monitoring, patient safety reporting, infection prevention surveillance, and public patient satisfaction feedback across the Ministry of Health Malaysia.

Built as a lightweight, zero-build ES module architecture backed by **Firebase Authentication** and **Cloud Firestore**, the platform enforces server-side Role-Based Access Control (RBAC), Row-Level Security (RLS), client-side cryptographic protection for patient identifiers, and immutable audit trails across every operational tier—from individual clinics and hospitals through District Health Offices (PKD), State Health Departments (JKN), Ministry Headquarters (HQ), and National Committees.

## Core Modules & Capabilities

### 1. Approval Queue & Unified Workspace (`index.html`)

* Real-time case inbox scoped automatically to the signed-in officer's authorized facility, district, state, or national tier.

* Configurable **Skip-Level** approval routing (Facility PIC → Facility Approver → PKD/PKPD → JKN → MoH HQ → National Committee) with live SLA tracking and overdue indicators.

* Built-in audit history viewer and audited reveal controls for protected patient identifiers.

### 2. Patient Safety Incident Reporting — IR 3.0 (`js/module-ir.js`)

* Full two-stage reporting workflow separating **Section A (Reporter Entry)** and **Section B (Quality / Risk Manager Verification)** with canvas digital signatures that lock each stage upon sign-off.

* Auto-generated Reference Numbers (`ACRONYM-MMYYYY-NNN`), Actual vs. Near Miss branching, all 14 official incident categories (`i–xiv`), 6-tier outcome severity grid, and 5-working-day SLA tracking.

* Automatic **mandatory RCA² trigger** for Severe and Death outcomes.

* Native import/export compatibility with encrypted `.ir` files and official A4 PDF printing.

### 3. Root Cause Analysis & Action — RCA² (`js/module-rca.js`)

* Structured **London Protocol** investigation workspace pre-filled directly from linked Severe/Death IR records or uploaded `.ir` files.

* Interactive 7-category **SVG Fishbone Diagram** updated live as contributing factors and root causes (★) are recorded.

* Chronological Sequence of Events table, **5 Rules of Causation** chain table, and Action Plan tracker enforcing at least one **Strong** or **Intermediate** action before submission.

* Persistent **SHA-256 per-row locking** to protect verified Action Plan evidence and status fields across sessions, dual digital signatures, encrypted `.rca` import/export, and A4 PDF printing.

### 4. MDRO 2.0 Active Surveillance (`js/module-mdro.js`)

* Implements the **Ministry of Health MDRO Surveillance Manual (3rd Edition, 2022)** (`MDRO/MOH/2022/1–6`).

* Automated **inclusion and exclusion checks** (flagging Emergency/Outpatient cases, routine non-contact screening swabs, and contaminant isolates).

* Live **Appendix 2 HCAI auto-classifier** evaluating the 48-hour admission threshold, 30-day non-implant and 90-day implant surgical windows, prior 12-month MOH/non-MOH facility exposure, and Community-Associated MRSA criteria.

* Persistent monthly inpatient denominators (admissions & patient-days), zero-error incidence rates per 100 admissions and per 1,000 patient-days, Jan–Dec annual trends, automatic **HA-MDRO Bacteraemia** registries with 1-month mortality tracking, ward × organism cluster heatmaps, 48-hour visual case dossiers, and validated `.xlsx` bulk upload/export.

### 5. No-Code Form Engine Studio (`form-engine.html`, `js/module-form-engine.js`)

* Build and publish new surveillance instruments across Medical, Public Health, Oral Health, Pharmaceutical Services, and Food Safety programmes without writing code.

* Supported elements include Section Headers, Text, Narrative, Number, Date, Time, Dropdown, Radio, Multi-Select Checkbox, **Matrix / Likert Grids** (with numeric scoring), **Dynamic Repeating Tables** (with live column sums), Encrypted PII fields, and Digital Signature Pads.

* Includes conditional visibility logic, a safe arithmetic **KPI Formula Engine** (zero `eval()`), Skip-Level workflow toggles, an interactive testbed, optional public/QR publishing, and automatic `.xlsx` templates.

### 6. Analytics & Executive Dashboard (`analytics.html`, `js/module-analytics.js`)

* Customizable **12-column widget grid** supporting add, remove, reorder, and width resizing—saved per user profile in Cloud Firestore.

* Cross-module global filters (Date Range, State, Facility) covering IR 3.0, RCA², MDRO 2.0, MyPSQ satisfaction radar and infrastructure tags, and custom Form Engine instruments.

* **Self-Service BI Chart Builder** to aggregate and visualize any module or custom field and pin charts directly to the Executive Overview.

* Local ad-hoc overlay support for offline `.ir`, `.rca`, and `.psbatch` files, plus one-click CSV, multi-sheet `.xlsx`, `.psbatch`, and A4 Executive PDF exports.

### 7. Governance & Administration Portal (`admin.html`, `js/module-admin.js`)

* **Delegated RBAC User Management:** Approve staff registration requests strictly within equal/lower authority tiers, adjust roles and assigned initiatives, suspend accounts, or provision new accounts via an isolated secondary Auth client (keeping the active admin signed in).

* **Workflow & SLA Console:** Toggle Skip-Level approval nodes and SLA deadlines per module.

* **Integrations Console:** Live Cloud Firestore health monitoring, **HL7 FHIR R4** (`DiagnosticReport` / `Bundle`) laboratory ingestion directly into MDRO 2.0, encrypted `.ir`/`.rca`/`.psbatch` cloud import, and outbound HTTPS webhook configuration.

* **Facility Hierarchy Directory:** Searchable master registry spanning MoH Headquarters, State Health Departments (JKN), District Health Offices (PKD/PKPD), hospitals, special medical institutions, and health/dental clinics.

* **Immutable Audit Ledger:** Searchable, exportable log of logins, record mutations, approvals, rejections, PII reveals, exports, and administrative actions.

### 8. Public Feedback Portal & A4 QR Poster Generator (`public-form.html`, `poster-generator.html`)

* **Multilingual MyPSQ Survey:** Public-facing patient satisfaction questionnaire supporting **English**, **Bahasa Malaysia**, **Mandarin (中文)**, **Tamil (தமிழ்)**, and **Bahasa Iban**. Supports URL-parameter prefill and locking (`state`, `hospital`, `service`, `treatment`, `treatmentText`, `language`), live submission quota tracking, anti-bot verification, post-submit cooldown, and dynamic rendering of any public Form Engine instrument.

* **A4 QR Poster Generator:** Live-scaled A4 poster studio with `./images/jata-negara.png` crest integration (plus custom logo override), Malay/English headings, direct GitHub Pages QR generation (with optional short-URL override), and vector A4 PDF download via `jsPDF`.

## Security & Data Protection Architecture

| Security Layer | Implementation | 
| ----- | ----- | 
| **Authentication & Sessions** | Firebase Email/Password authentication, configurable persistence, and automatic **30-minute inactivity sign-out**. | 
| **Server-Side Authorization** | Enforced in `firestore.rules` with Role-Based Access Control (RBAC) and Row-Level Security (RLS) matching caller scope (`state`, `pkdId`, `facilityId`). | 
| **Anti-IDOR Protection** | Records use cryptographic `UUIDv4` identifiers and immutable ownership metadata (`createdBy`, `state`, `facilityId`). | 
| **PII Cryptography & Masking** | Patient Name, IC/Passport, and RN/MRN are encrypted with Web Crypto **AES-GCM 256-bit** before cloud storage, masked automatically in tables/exports, and require an **audited PII reveal** action to decrypt. | 
| **Action Plan Integrity** | RCA² Action Plan evidence/status rows support persistent **SHA-256** password-hash row locking. | 
| **XSS & Formula Safety** | Strict HTML output escaping across all views and a custom recursive-descent arithmetic parser for Form Engine KPI formulas (no `eval()` or `new Function()`). | 
| **Immutable Audit Trail** | Firestore rules permanently prohibit `update` and `delete` operations on `audit_logs`. | 
| **Public Write Isolation** | `public_submissions` is write-only for unauthenticated users with strict field validation; public callers cannot read or modify submitted responses. | 

## Role-Based Access Control (RBAC) Hierarchy

| Role Code | Label | Data Scope | Key Permissions | 
| ----- | ----- | ----- | ----- | 
| `FACILITY_PIC` | Facility PIC | Assigned Facility | Create/submit clinical entries, view facility records, generate QR posters, view facility analytics. | 
| `FACILITY_APPROVER` | Facility Approver / QM | Assigned Facility | Verify IR Section B & RCA², approve facility submissions, approve Facility PIC registrations, update MDRO outcomes. | 
| `PKD` | District Health Office (PKD) | Assigned District / State | Review primary care (Health & Dental Clinic) submissions within assigned district scope and oversee local analytics. | 
| `JKN` | State Health Dept (JKN) | Assigned State | Review all state facility submissions, use Form Engine Studio, manage state facilities, approve state/facility users. | 
| `HQ` | MoH Headquarters (HQ) | National (All States) | Full operational, governance, workflow/SLA, integration, user, facility, and audit-ledger administration. | 
| `COMMITTEE` | National Committee | National (All States) | National review, final sign-off stage where configured, and cross-state executive analytics. | 

## Technology Stack

* **Frontend:** Vanilla HTML5, CSS3 Custom Properties (Dark/Light themes, A4 Print Media), ES6 Modules

* **Backend & Security:** Firebase v13.5.1 (Authentication, Cloud Firestore, Analytics)

* **Visualization & Reporting:** Chart.js 4.4.1, SheetJS (`xlsx` 0.18.5), QRCode.js 1.0.0, jsPDF 2.5.1

* **Clinical & Interoperability Standards:** HL7 FHIR R4 (`DiagnosticReport` / `Bundle`), London Protocol (RCA²), MoH MDRO Surveillance Manual 3rd Edition (2022), Simplified PSQ-18 (MyPSQ)
