import {
  auth,
  APP_CONFIG,
  onAuthStateChanged,
  signOut,
  checkFirebaseHealth
} from "../api/firebase-config.js";
import {
  getUserProfile,
  writeAuditLog,
  listFormDefinitions,
  listPendingRegistrations
} from "../api/db.js";
import {
  esc,
  TIER_RANK,
  TIER_LABEL
} from "../api/security.js";

const THEME_KEY = "myq_theme";
const FONT_KEY = "myq_fs";
let toastTimer = null;
let inactivityTimer = null;
let currentProfile = null;
let sessionBound = false;

export const CREST_FALLBACK_SVG = `<svg viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:100%"><rect width="36" height="36" rx="8" fill="#0B242B"/><path d="M18 5L7 10.5V19C7 25.4 11.7 30.8 18 32.5C24.3 30.8 29 25.4 29 19V10.5L18 5Z" stroke="#E0AD48" stroke-width="2" fill="#123944"/><path d="M18 11V25M11 18H25" stroke="#1FB8C4" stroke-width="2.6" stroke-linecap="round"/></svg>`;

const CREST_FALLBACK_DATA_URI = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(CREST_FALLBACK_SVG)}`;

export function getCrestMarkup(alt = "Ministry of Health Malaysia") {
  return `<img src="${APP_CONFIG.crestPath}" alt="${esc(alt)}" class="crest-img" onerror="this.onerror=null;this.src='${CREST_FALLBACK_DATA_URI}'">`;
}

export function applyPreferences() {
  const savedTheme = localStorage.getItem(THEME_KEY) || "dark";
  document.documentElement.setAttribute("data-theme", savedTheme);
  document.body.setAttribute("data-theme", savedTheme);
  const savedFs = parseInt(localStorage.getItem(FONT_KEY) || "16", 10);
  const clamped = Number.isFinite(savedFs) ? Math.max(14, Math.min(20, savedFs)) : 16;
  document.documentElement.style.setProperty("--fs", `${clamped}px`);
  updatePreferenceControls(savedTheme, clamped);
}

function updatePreferenceControls(theme, fs) {
  document.querySelectorAll("[data-fs-readout]").forEach((el) => {
    el.textContent = `${fs}px`;
  });
  document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
    btn.textContent = theme === "light" ? "Dark" : "Light";
  });
}

export function toggleTheme() {
  const cur = document.documentElement.getAttribute("data-theme") || "dark";
  const next = cur === "light" ? "dark" : "light";
  localStorage.setItem(THEME_KEY, next);
  document.documentElement.setAttribute("data-theme", next);
  document.body.setAttribute("data-theme", next);
  const fs = parseInt(localStorage.getItem(FONT_KEY) || "16", 10);
  updatePreferenceControls(next, fs);
  window.dispatchEvent(new CustomEvent("myq:theme-change", { detail: { theme: next } }));
}

export function changeFontSize(delta) {
  const cur = parseInt(localStorage.getItem(FONT_KEY) || "16", 10) || 16;
  const next = Math.max(14, Math.min(20, cur + delta));
  localStorage.setItem(FONT_KEY, String(next));
  document.documentElement.style.setProperty("--fs", `${next}px`);
  const theme = document.documentElement.getAttribute("data-theme") || "dark";
  updatePreferenceControls(theme, next);
}

export function showToast(message, type = "info", duration = 3600) {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove("show");
  }, duration);
}

export function formatDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString("en-MY", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true
  });
}

export function formatDate(iso) {
  if (!iso) return "—";
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toISOString().slice(0, 10);
}

export function getScopeDescription(user) {
  if (!user) return "";
  if (user.role === "HQ" || user.role === "COMMITTEE") return "National Scope (All States)";
  if (user.role === "JKN") return `State Scope: ${user.state || "Assigned State"}`;
  if (user.role === "PKD") return `District Scope: ${user.facilityName || user.state || "PKD"}`;
  return user.facilityName || user.state || "Assigned Facility";
}

export function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add("open");
}

export function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove("open");
}

export function openDrawer(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add("open");
}

export function closeDrawer(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove("open");
}

export function toggleSidebar(force = null) {
  const sb = document.getElementById("app-sidebar");
  const bd = document.getElementById("sidebar-backdrop");
  if (!sb) return;
  const shouldOpen = force === null ? !sb.classList.contains("open") : !!force;
  sb.classList.toggle("open", shouldOpen);
  if (bd) bd.classList.toggle("open", shouldOpen);
}

export function getCurrentUserProfile() {
  return currentProfile;
}

export async function performSignOut(reason = "") {
  try {
    if (currentProfile) {
      await writeAuditLog({
        action: reason === "timeout" ? "SESSION_TIMEOUT" : "USER_LOGOUT",
        module: "AUTH",
        details: reason === "timeout" ? "Signed out due to 30-minute inactivity timeout" : "User signed out"
      }, currentProfile);
    }
  } catch {
    void 0;
  }
  clearTimeout(inactivityTimer);
  try {
    await signOut(auth);
  } catch {
    void 0;
  }
  const qs = reason ? `?reason=${encodeURIComponent(reason)}` : "";
  window.location.href = `./login.html${qs}`;
}

function startInactivityWatcher() {
  if (sessionBound) return;
  sessionBound = true;
  const timeoutMs = (APP_CONFIG.sessionTimeoutMinutes || 30) * 60 * 1000;
  const reset = () => {
    clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(() => {
      performSignOut("timeout");
    }, timeoutMs);
  };
  ["mousemove", "keydown", "click", "touchstart", "scroll"].forEach((evt) => {
    window.addEventListener(evt, reset, { passive: true });
  });
  reset();
}

export function createSignaturePad(canvasId) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;
  const ctx = canvas.getContext("2d");
  const state = { canvas, ctx, drawing: false, hasData: false, lx: 0, ly: 0 };

  const ensureSize = () => {
    if (state.hasData) return;
    const w = canvas.offsetWidth || 440;
    const h = canvas.offsetHeight || 115;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
  };
  ensureSize();

  const getPos = (e) => {
    const r = canvas.getBoundingClientRect();
    const src = e.touches ? e.touches[0] : e;
    return {
      x: (src.clientX - r.left) * (canvas.width / (r.width || 1)),
      y: (src.clientY - r.top) * (canvas.height / (r.height || 1))
    };
  };

  const onStart = (e) => {
    e.preventDefault();
    ensureSize();
    state.drawing = true;
    const p = getPos(e);
    state.lx = p.x;
    state.ly = p.y;
    state.hasData = true;
  };

  const onMove = (e) => {
    if (!state.drawing) return;
    e.preventDefault();
    const p = getPos(e);
    ctx.beginPath();
    ctx.moveTo(state.lx, state.ly);
    ctx.lineTo(p.x, p.y);
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();
    state.lx = p.x;
    state.ly = p.y;
  };

  const onEnd = () => {
    state.drawing = false;
  };

  canvas.addEventListener("mousedown", onStart);
  canvas.addEventListener("mousemove", onMove);
  canvas.addEventListener("mouseup", onEnd);
  canvas.addEventListener("mouseleave", onEnd);
  canvas.addEventListener("touchstart", onStart, { passive: false });
  canvas.addEventListener("touchmove", onMove, { passive: false });
  canvas.addEventListener("touchend", onEnd);

  return {
    resize: ensureSize,
    clear() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      state.hasData = false;
    },
    hasSignature() {
      return state.hasData;
    },
    toDataURL() {
      return state.hasData ? canvas.toDataURL("image/png") : null;
    }
  };
}

let printMirrors = [];
function expandTextareasForPrint() {
  printMirrors = [];
  document.querySelectorAll("textarea").forEach((ta) => {
    const div = document.createElement("div");
    div.className = "print-mirror";
    div.textContent = ta.value || "";
    ta.parentNode?.insertBefore(div, ta.nextSibling);
    ta.classList.add("print-hidden-ta");
    printMirrors.push({ ta, div });
  });
}

function restoreTextareasAfterPrint() {
  printMirrors.forEach(({ ta, div }) => {
    if (div?.parentNode) div.parentNode.removeChild(div);
    ta.classList.remove("print-hidden-ta");
  });
  printMirrors = [];
}

window.addEventListener("beforeprint", () => {
  if (!document.body.classList.contains("print-sheet-mode")) {
    expandTextareasForPrint();
  }
});

window.addEventListener("afterprint", () => {
  document.body.classList.remove("print-sheet-mode");
  restoreTextareasAfterPrint();
});

export function printHtmlSheet(innerHtml) {
  let sheet = document.getElementById("print-sheet");
  if (!sheet) {
    sheet = document.createElement("div");
    sheet.id = "print-sheet";
    document.body.prepend(sheet);
  }
  sheet.innerHTML = innerHtml;
  document.body.classList.add("print-sheet-mode");
  setTimeout(() => {
    window.print();
  }, 60);
}

export function buildOfficialPrintHeader(title, subtitle = "", metaPairs = []) {
  const metaHtml = metaPairs
    .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "")
    .map(([k, v]) => `<span style="margin-right:14px;"><strong>${esc(k)}:</strong> ${esc(v)}</span>`)
    .join("");
  return `
    <div style="display:flex;align-items:center;gap:14px;border-bottom:2.5pt solid #0B242B;padding-bottom:10px;margin-bottom:14px;">
      <div style="width:54px;height:54px;flex-shrink:0;">${getCrestMarkup("Ministry of Health Malaysia")}</div>
      <div style="flex:1;">
        <div style="font-size:9pt;font-weight:700;color:#0D8590;letter-spacing:0.06em;text-transform:uppercase;">${esc(APP_CONFIG.organization)} · ${esc(APP_CONFIG.name)}</div>
        <h1 style="font-size:15pt;font-weight:800;margin:2px 0 3px;color:#0F172A;">${esc(title)}</h1>
        ${subtitle ? `<div style="font-size:9.5pt;color:#475569;">${esc(subtitle)}</div>` : ""}
        ${metaHtml ? `<div style="font-size:8.5pt;color:#334155;margin-top:4px;">${metaHtml}</div>` : ""}
      </div>
    </div>`;
}

export function setTopbarTitle(title, subtitle = "") {
  const tEl = document.getElementById("topbar-title");
  const sEl = document.getElementById("topbar-sub");
  if (tEl) tEl.textContent = title;
  if (sEl) sEl.textContent = subtitle;
}

export function updateNavBadges({ workflowCount = null, adminCount = null } = {}) {
  if (workflowCount !== null) {
    const el = document.getElementById("nav-wf-count");
    if (el) {
      el.textContent = String(workflowCount);
      el.style.display = workflowCount > 0 ? "inline-block" : "none";
    }
  }
  if (adminCount !== null) {
    const el = document.getElementById("nav-admin-count");
    if (el) {
      el.textContent = String(adminCount);
      el.style.display = adminCount > 0 ? "inline-block" : "none";
    }
  }
}

export function renderSidebarCustomForms(forms = [], activeCustomId = "", onSelectCustom = null) {
  const container = document.getElementById("sidebar-custom-forms");
  if (!container) return;
  const activeForms = (forms || []).filter((f) => f.active !== false);
  if (!activeForms.length) {
    container.innerHTML = "";
    return;
  }
  container.innerHTML = activeForms.map((f) => {
    const isAct = activeCustomId && activeCustomId === f.id;
    const href = `./index.html#custom:${encodeURIComponent(f.id)}`;
    return `<a href="${href}" class="nav-item ${isAct ? "active" : ""}" data-custom-nav="${esc(f.id)}" style="padding-left:1.35rem;font-size:0.76rem;">
      <span style="width:6px;height:6px;border-radius:999px;background:#e0ad48;flex-shrink:0;"></span>
      <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(f.name)}</span>
    </a>`;
  }).join("");

  if (typeof onSelectCustom === "function") {
    container.querySelectorAll("[data-custom-nav]").forEach((a) => {
      a.addEventListener("click", (e) => {
        e.preventDefault();
        onSelectCustom(a.dataset.customNav);
      });
    });
  }
}

function renderSharedShell(user, { pageKey = "workspace", pageTitle = "MyQ-Core", pageSubtitle = "" }) {
  const sidebar = document.getElementById("app-sidebar");
  const topbar = document.getElementById("app-topbar");
  const rank = TIER_RANK[user.role] ?? 0;

  if (sidebar) {
    const isIndex = pageKey === "workspace";
    const mkLink = (href, viewAttr, label, iconSvg, isActive, badgeId = "") => `
      <a href="${href}" class="nav-item ${isActive ? "active" : ""}" ${viewAttr ? `data-nav-view="${viewAttr}"` : ""}>
        ${iconSvg}
        <span>${label}</span>
        ${badgeId ? `<span id="${badgeId}" class="nav-badge" style="display:none;">0</span>` : ""}
      </a>`;

    sidebar.innerHTML = `
      <div class="sidebar-top">
        <div class="sidebar-brand">
          <div class="brand-crest-wrap">${getCrestMarkup("Ministry of Health Malaysia")}</div>
          <div style="min-width:0;flex:1;">
            <div class="brand-title">${esc(APP_CONFIG.name)}</div>
            <div class="brand-sub">${esc(APP_CONFIG.organization)}</div>
          </div>
          <button type="button" class="btn btn-xs btn-ghost mobile-only" id="btn-close-sidebar" style="color:#fff;">✕</button>
        </div>

        <div class="sidebar-user-card">
          <div class="sidebar-user-top">
            <span style="font-size:0.62rem;font-weight:800;text-transform:uppercase;letter-spacing:0.06em;color:#9ec0c9;">Active Session</span>
            <span class="sidebar-role-pill">${esc(TIER_LABEL[user.role] || user.role)}</span>
          </div>
          <div class="sidebar-user-name">${esc(user.name || user.email)}</div>
          <div class="sidebar-user-scope">${esc(getScopeDescription(user))}</div>
        </div>

        <nav>
          <div class="nav-group">Core Operations</div>
          ${mkLink("./index.html#workflow", isIndex ? "workflow" : "", "Approval Queue", `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>`, false, "nav-wf-count")}
          ${mkLink("./analytics.html", "", "Analytics & Dashboard", `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>`, pageKey === "analytics")}

          <div class="nav-group">Clinical Surveillance</div>
          ${mkLink("./index.html#ir", isIndex ? "ir" : "", "Incident Reporting (IR 3.0)", `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>`, false)}
          ${mkLink("./index.html#rca", isIndex ? "rca" : "", "Root Cause Analysis (RCA²)", `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>`, false)}
          ${mkLink("./index.html#mdro", isIndex ? "mdro" : "", "MDRO 2.0 Surveillance", `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"/><path d="M12 2v3M12 19v3M4.93 4.93l2.12 2.12M16.95 16.95l2.12 2.12M2 12h3M19 12h3M4.93 19.07l2.12-2.12M16.95 7.05l2.12-2.12"/></svg>`, false)}

          <div class="nav-group">Surveillance Builder & Public</div>
          ${rank >= 4 ? mkLink("./form-engine.html", "", "Form Engine Studio", `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 21V9"/></svg>`, pageKey === "form-engine") : ""}
          <div id="sidebar-custom-forms"></div>
          <a href="./poster-generator.html" class="nav-item ${pageKey === "poster" ? "active" : ""}">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM18 18h3v3h-3zM14 19h2"/></svg>
            <span>QR Poster Generator</span>
          </a>
          <a href="./public-form.html" target="_blank" rel="noopener" class="nav-item">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
            <span>Public Survey (MyPSQ)</span>
          </a>

          ${rank >= 2 ? `
          <div class="nav-group">Governance & ICT</div>
          ${mkLink("./admin.html", "", "Administration Portal", `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`, pageKey === "admin", "nav-admin-count")}
          ` : ""}
        </nav>
      </div>

      <div class="sidebar-footer">
        <div class="sidebar-status" id="sidebar-db-status">
          <span class="status-dot"></span>
          <span>Connecting Cloud...</span>
        </div>
        <button type="button" id="btn-sign-out" class="btn btn-danger btn-sm btn-block">Sign Out</button>
      </div>
    `;

    document.getElementById("btn-close-sidebar")?.addEventListener("click", () => toggleSidebar(false));
    document.getElementById("btn-sign-out")?.addEventListener("click", () => performSignOut("manual"));
  }

  if (topbar) {
    topbar.innerHTML = `
      <div class="topbar-left">
        <button type="button" class="btn btn-sm mobile-only" id="btn-open-sidebar">Menu</button>
        <div style="min-width:0;">
          <div class="topbar-title" id="topbar-title">${esc(pageTitle)}</div>
          ${pageSubtitle ? `<div class="topbar-sub" id="topbar-sub">${esc(pageSubtitle)}</div>` : `<div class="topbar-sub" id="topbar-sub"></div>`}
        </div>
      </div>
      <div class="topbar-right">
        <div class="card-sub" style="display:inline-flex;align-items:center;gap:0.2rem;padding:0.18rem 0.35rem;">
          <button type="button" class="btn btn-xs btn-ghost" data-fs-dec>A−</button>
          <span class="font-mono" data-fs-readout style="font-size:0.72rem;font-weight:700;padding:0 0.25rem;">16px</span>
          <button type="button" class="btn btn-xs btn-ghost" data-fs-inc>A+</button>
        </div>
        <button type="button" class="btn btn-sm" data-theme-toggle>Light</button>
      </div>
    `;

    document.getElementById("btn-open-sidebar")?.addEventListener("click", () => toggleSidebar(true));
    topbar.querySelector("[data-fs-dec]")?.addEventListener("click", () => changeFontSize(-1));
    topbar.querySelector("[data-fs-inc]")?.addEventListener("click", () => changeFontSize(1));
    topbar.querySelector("[data-theme-toggle]")?.addEventListener("click", toggleTheme);
    applyPreferences();
  }

  document.getElementById("sidebar-backdrop")?.addEventListener("click", () => toggleSidebar(false));

  checkFirebaseHealth().then((health) => {
    const el = document.getElementById("sidebar-db-status");
    if (!el) return;
    if (health.connected) {
      el.innerHTML = `<span class="status-dot"></span><span>Cloud Sync Active (${health.latencyMs}ms)</span>`;
    } else {
      el.innerHTML = `<span class="status-dot err"></span><span>Database Offline</span>`;
    }
  });

  if (rank >= 2) {
    listPendingRegistrations(user).then((regs) => {
      const pending = regs.filter((r) => r.status === "PENDING").length;
      updateNavBadges({ adminCount: pending });
    }).catch(() => {
      void 0;
    });
  }
}

export function requireAuth(options = {}) {
  const {
    minRank = 1,
    allowedRoles = null,
    pageKey = "workspace",
    pageTitle = APP_CONFIG.name,
    pageSubtitle = "",
    onReady = null,
    onSelectCustomForm = null
  } = options;

  applyPreferences();

  return new Promise((resolve) => {
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      unsubscribe();
      if (!fbUser) {
        const nextUrl = encodeURIComponent(window.location.pathname + window.location.search + window.location.hash);
        window.location.href = `./login.html?next=${nextUrl}`;
        resolve(null);
        return;
      }

      let profile = null;
      try {
        profile = await getUserProfile(fbUser.uid);
      } catch {
        profile = null;
      }

      if (!profile) {
        await signOut(auth);
        window.location.href = "./login.html?reason=no-profile";
        resolve(null);
        return;
      }

      if (profile.status === "PENDING") {
        await signOut(auth);
        window.location.href = "./login.html?reason=pending";
        resolve(null);
        return;
      }

      if (profile.status !== "ACTIVE") {
        await signOut(auth);
        window.location.href = "./login.html?reason=suspended";
        resolve(null);
        return;
      }

      currentProfile = profile;
      startInactivityWatcher();
      renderSharedShell(profile, { pageKey, pageTitle, pageSubtitle });

      const userRank = TIER_RANK[profile.role] ?? 0;
      const roleDenied = (allowedRoles && !allowedRoles.includes(profile.role)) || userRank < minRank;

      if (roleDenied) {
        const body = document.getElementById("page-body");
        if (body) {
          body.innerHTML = `
            <div class="card card-pad" style="max-width:36rem;margin:3rem auto;text-align:center;">
              <div class="tag tag-crimson" style="margin-bottom:0.75rem;">Access Restricted</div>
              <h2 class="font-display" style="font-size:1.3rem;">Insufficient Authorization Tier</h2>
              <p class="page-desc" style="margin:0.65rem 0 1.25rem;">Your active role (<strong>${esc(TIER_LABEL[profile.role] || profile.role)}</strong>) does not have permission to access this module.</p>
              <a href="./index.html" class="btn btn-primary">Return to Main Workspace</a>
            </div>`;
        }
        resolve(null);
        return;
      }

      listFormDefinitions(false).then((forms) => {
        renderSidebarCustomForms(forms, "", onSelectCustomForm);
      }).catch(() => {
        void 0;
      });

      if (typeof onReady === "function") {
        try {
          await onReady(profile, fbUser);
        } catch (err) {
          showToast(err?.message || "Failed to initialize module.", "err");
        }
      }
      resolve(profile);
    });
  });
}
