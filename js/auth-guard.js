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
  listPendingRegistrations,
  getSystemSettings,
  listSurveillanceCatalog,
  filterCatalogForUser,
  listRecords,
  executeOfflineQueueItem
} from "../api/db.js";
import {
  isOnline,
  getOfflineSummary,
  listDeviceDrafts,
  deleteDeviceDraft,
  listOfflineQueue,
  removeOfflineQueueItem,
  syncOfflineQueue,
  registerOfflineListeners,
  registerServiceWorker
} from "../api/offline.js";
import {
  esc,
  TIER_RANK,
  TIER_LABEL,
  isSuperAdmin,
  canActOnRecord
} from "../api/security.js";
import { PROGRAMS } from "./master-data.js";

const THEME_KEY = "myq_theme";
const FONT_KEY = "myq_fs";
const PROG_FILTER_KEY = "myq_active_program";
const CTX_PREFIX = "myq_ctx_";

let toastTimer = null;
let inactivityTimer = null;
let currentProfile = null;
let sessionBound = false;
let cachedCatalog = [];
let activeModuleSelectCb = null;
let activePageKey = "workspace";
let offlineListenerBound = false;

export const CREST_FALLBACK_SVG = `<svg viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:100%"><rect width="36" height="36" rx="8" fill="#0B242B"/><path d="M18 5L7 10.5V19C7 25.4 11.7 30.8 18 32.5C24.3 30.8 29 25.4 29 19V10.5L18 5Z" stroke="#E0AD48" stroke-width="2" fill="#123944"/><path d="M18 11V25M11 18H25" stroke="#1FB8C4" stroke-width="2.6" stroke-linecap="round"/></svg>`;

const CREST_FALLBACK_DATA_URI = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(CREST_FALLBACK_SVG)}`;

const MODULE_COLORS = {
  crimson: "#ef5a68",
  brass: "#e0ad48",
  accent: "#1fb8c4",
  emerald: "#2cc788",
  violet: "#9b7bf7"
};

export function getCrestMarkup(alt = "Ministry of Health Malaysia") {
  return `<img src="${APP_CONFIG.crestPath}" alt="${esc(alt)}" class="crest-img" onerror="this.onerror=null;this.src='${CREST_FALLBACK_DATA_URI}'">`;
}

export function rememberContext(key, value) {
  try {
    localStorage.setItem(`${CTX_PREFIX}${key}`, JSON.stringify(value));
  } catch {
    void 0;
  }
}

export function recallContext(key, fallback = null) {
  try {
    const raw = localStorage.getItem(`${CTX_PREFIX}${key}`);
    return raw !== null ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function getActiveProgramFilter() {
  if (!currentProfile) return "ALL";
  if (!isSuperAdmin(currentProfile)) return currentProfile.program || "ALL";
  try {
    return sessionStorage.getItem(PROG_FILTER_KEY) || "ALL";
  } catch {
    return "ALL";
  }
}

export function setActiveProgramFilter(program) {
  const val = program || "ALL";
  try {
    sessionStorage.setItem(PROG_FILTER_KEY, val);
  } catch {
    void 0;
  }
  const sel = document.getElementById("topbar-program-switcher");
  if (sel && sel.value !== val) sel.value = val;
  renderUnifiedSidebarCatalog(cachedCatalog, "", "", activeModuleSelectCb);
  window.dispatchEvent(new CustomEvent("myq:program-change", { detail: { program: val } }));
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

export function showToast(message, type = "info", duration = 3800) {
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

export function showConfirm({
  title = "Confirm Action",
  message = "Are you sure you want to proceed?",
  confirmText = "Confirm",
  cancelText = "Cancel",
  variant = "primary"
} = {}) {
  return new Promise((resolve) => {
    let modal = document.getElementById("myq-global-confirm");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "myq-global-confirm";
      modal.className = "modal-bg";
      modal.innerHTML = `
        <div class="modal-box sm">
          <div class="modal-head">
            <h3 id="myq-cf-title" class="font-display" style="font-size:1rem;font-weight:800;"></h3>
            <button type="button" class="btn btn-xs" id="myq-cf-x">✕</button>
          </div>
          <p id="myq-cf-msg" class="page-desc" style="margin:0;color:var(--text);font-size:0.84rem;line-height:1.55;"></p>
          <div class="modal-foot">
            <button type="button" class="btn btn-sm" id="myq-cf-cancel"></button>
            <button type="button" class="btn btn-sm" id="myq-cf-ok"></button>
          </div>
        </div>`;
      document.body.appendChild(modal);
    }

    const btnCls = variant === "danger" ? "btn-danger" : variant === "brass" ? "btn-brass" : variant === "ok" ? "btn-ok" : "btn-primary";
    document.getElementById("myq-cf-title").textContent = title;
    document.getElementById("myq-cf-msg").textContent = message;
    const cancelBtn = document.getElementById("myq-cf-cancel");
    const okBtn = document.getElementById("myq-cf-ok");
    const xBtn = document.getElementById("myq-cf-x");
    cancelBtn.textContent = cancelText;
    okBtn.textContent = confirmText;
    okBtn.className = `btn btn-sm ${btnCls}`;

    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      modal.classList.remove("open");
      cancelBtn.onclick = null;
      okBtn.onclick = null;
      xBtn.onclick = null;
      modal.onclick = null;
      resolve(val);
    };

    cancelBtn.onclick = () => finish(false);
    xBtn.onclick = () => finish(false);
    okBtn.onclick = () => finish(true);
    modal.onclick = (e) => {
      if (e.target === modal) finish(false);
    };
    modal.classList.add("open");
  });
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
  if (isSuperAdmin(user)) return "Platform Superadmin · All Programmes";
  if (user.role === "HQ") return `HQ Admin · ${user.program || "Programme Scope"}`;
  if (user.role === "COMMITTEE") return `National Committee · ${user.program || "All"}`;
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
    if (currentProfile && isOnline()) {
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

export function renderUnifiedSidebarCatalog(catalog = [], activeViewKey = "", activeCustomId = "", onSelectModule = null) {
  cachedCatalog = Array.isArray(catalog) && catalog.length ? catalog : cachedCatalog;
  if (typeof onSelectModule === "function") activeModuleSelectCb = onSelectModule;

  const container = document.getElementById("sidebar-surveillances");
  if (!container) return;

  const visible = filterCatalogForUser(cachedCatalog, currentProfile, getActiveProgramFilter());
  if (!visible.length) {
    container.innerHTML = `<div style="padding:0.4rem 0.7rem;font-size:0.72rem;color:rgba(237,242,244,0.5);">No active surveillances for this programme.</div>`;
    return;
  }

  const grouped = new Map();
  visible.forEach((item) => {
    const cat = item.category || "Clinical Surveillance";
    if (!grouped.has(cat)) grouped.set(cat, []);
    grouped.get(cat).push(item);
  });

  const isWorkspace = activePageKey === "workspace";
  let html = "";

  grouped.forEach((items, category) => {
    html += `<div class="sidebar-cat-label">${esc(category)}</div>`;
    items.forEach((item) => {
      const isCustom = item.kind === "CUSTOM" || item.moduleKey === "CUSTOM";
      const viewTarget = isCustom ? "custom" : String(item.moduleKey || "").toLowerCase();
      const href = isCustom
        ? `./index.html#custom:${encodeURIComponent(item.customFormId || item.id)}`
        : `./index.html#${encodeURIComponent(viewTarget)}`;
      const isAct = isWorkspace && (
        isCustom
          ? (activeViewKey === "custom" && activeCustomId === item.customFormId)
          : (activeViewKey === viewTarget && !activeCustomId)
      );
      const dotColor = MODULE_COLORS[item.color] || "#1fb8c4";

      html += `
        <a href="${href}" class="nav-item ${isAct ? "active" : ""}"
           data-cms-view="${esc(viewTarget)}"
           data-cms-custom="${esc(item.customFormId || "")}">
          <span class="nav-dot" style="background:${dotColor};"></span>
          <span class="nav-item-text">${esc(item.shortName || item.name)}</span>
        </a>`;
    });
  });

  container.innerHTML = html;

  if (isWorkspace && typeof activeModuleSelectCb === "function") {
    container.querySelectorAll("[data-cms-view]").forEach((a) => {
      a.addEventListener("click", (e) => {
        e.preventDefault();
        activeModuleSelectCb(a.dataset.cmsView, a.dataset.cmsCustom || null);
      });
    });
  }
}

export function renderSidebarCustomForms(_forms = [], activeCustomId = "", onSelectCustom = null) {
  listSurveillanceCatalog(false).then((cat) => {
    renderUnifiedSidebarCatalog(
      cat,
      activeCustomId ? "custom" : "",
      activeCustomId,
      onSelectCustom ? (v, cid) => {
        if (v === "custom" && cid) onSelectCustom(cid);
        else window.location.href = `./index.html#${v}`;
      } : activeModuleSelectCb
    );
  }).catch(() => {
    void 0;
  });
}

function ensureOfflineDrawerDom() {
  if (document.getElementById("drawer-myq-offline")) return;
  const div = document.createElement("div");
  div.id = "drawer-myq-offline";
  div.className = "drawer-bg";
  div.innerHTML = `
    <div class="drawer-panel narrow">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;padding-bottom:0.85rem;margin-bottom:1rem;border-bottom:1px solid var(--border);">
        <div>
          <span id="off-net-tag" class="tag tag-emerald">ONLINE</span>
          <h3 class="font-display" style="font-size:1.05rem;font-weight:800;margin-top:0.25rem;">Device Drafts &amp; Offline Sync</h3>
        </div>
        <button type="button" id="off-btn-close" class="btn btn-xs">✕</button>
      </div>
      <p class="hint" style="margin:0 0 0.9rem;">All offline drafts and queued submissions are AES-GCM encrypted locally on this device and sync automatically when internet returns.</p>

      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.5rem;">
        <span class="lbl" style="margin:0;color:var(--brass);">Sync Outbox Queue</span>
        <button type="button" id="off-btn-sync-now" class="btn btn-ok btn-xs">Sync Now</button>
      </div>
      <div id="off-queue-list" style="display:flex;flex-direction:column;gap:0.5rem;margin-bottom:1.15rem;"></div>

      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.5rem;">
        <span class="lbl" style="margin:0;color:var(--accent);">Saved Device Drafts</span>
        <span id="off-draft-count" class="tag tag-neutral">0</span>
      </div>
      <div id="off-draft-list" style="display:flex;flex-direction:column;gap:0.5rem;"></div>
    </div>`;
  document.body.appendChild(div);

  document.getElementById("off-btn-close")?.addEventListener("click", () => closeDrawer("drawer-myq-offline"));
  div.addEventListener("click", (e) => {
    if (e.target === div) closeDrawer("drawer-myq-offline");
  });
  document.getElementById("off-btn-sync-now")?.addEventListener("click", triggerOfflineSyncNow);
}

export async function triggerOfflineSyncNow() {
  if (!currentProfile) return;
  if (!isOnline()) {
    showToast("Device is currently offline. Items will sync automatically when connected.", "warn");
    return;
  }
  const btn = document.getElementById("off-btn-sync-now");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Syncing...";
  }
  try {
    const res = await syncOfflineQueue(currentProfile.uid, (item) => executeOfflineQueueItem(item, currentProfile));
    await refreshOfflineBar();
    await renderOfflineDrawerContents();
    if (res.synced > 0) {
      showToast(`Synced ${res.synced} queued item(s) to cloud${res.failed ? ` (${res.failed} failed)` : ""}.`, res.failed ? "warn" : "ok");
      window.dispatchEvent(new CustomEvent("myq:offline-synced", { detail: res }));
    } else if (res.failed > 0) {
      showToast(`${res.failed} queued item(s) failed to sync. Check details in Sync Drawer.`, "err");
    } else {
      showToast("All queued submissions are already synced.", "info");
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Sync Now";
    }
  }
}

async function renderOfflineDrawerContents() {
  if (!currentProfile) return;
  ensureOfflineDrawerDom();
  const online = isOnline();
  const netTag = document.getElementById("off-net-tag");
  if (netTag) {
    netTag.textContent = online ? "ONLINE" : "OFFLINE MODE";
    netTag.className = `tag ${online ? "tag-emerald" : "tag-crimson"}`;
  }

  const [queue, drafts] = await Promise.all([
    listOfflineQueue(currentProfile.uid),
    listDeviceDrafts(currentProfile.uid)
  ]);

  const qEl = document.getElementById("off-queue-list");
  if (qEl) {
    qEl.innerHTML = queue.length
      ? queue.map((item) => `
          <div class="offline-item-card ${item.lastError ? "error" : "outbox"}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem;">
              <span class="tag tag-brass">${esc(item.module)}</span>
              <span class="font-mono" style="font-size:0.68rem;color:var(--dim);">${esc(formatDateTime(item.createdAt))}</span>
            </div>
            <div style="font-weight:700;font-size:0.8rem;">${esc(item.label)}</div>
            ${item.lastError ? `<div style="font-size:0.72rem;color:var(--crimson);">Error: ${esc(item.lastError)}</div>` : ""}
            <div style="display:flex;justify-content:flex-end;gap:0.35rem;">
              <button type="button" class="btn btn-danger btn-xs" data-off-qdel="${esc(item.id)}">Discard</button>
            </div>
          </div>`).join("")
      : `<div class="hint" style="margin:0;padding:0.5rem 0;">No pending items in offline outbox.</div>`;

    qEl.querySelectorAll("[data-off-qdel]").forEach((b) => {
      b.addEventListener("click", async () => {
        const ok = await showConfirm({
          title: "Discard Queued Submission?",
          message: "This queued item has not been synced to cloud yet. Discard it permanently?",
          confirmText: "Discard",
          variant: "danger"
        });
        if (!ok) return;
        await removeOfflineQueueItem(b.dataset.offQdel);
        await refreshOfflineBar();
        await renderOfflineDrawerContents();
      });
    });
  }

  const dCnt = document.getElementById("off-draft-count");
  if (dCnt) dCnt.textContent = String(drafts.length);
  const dEl = document.getElementById("off-draft-list");
  if (dEl) {
    dEl.innerHTML = drafts.length
      ? drafts.map((d) => `
          <div class="offline-item-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem;">
              <span class="tag tag-accent">${esc(d.module)}</span>
              <span class="font-mono" style="font-size:0.68rem;color:var(--dim);">${esc(formatDateTime(d.updatedAt))}</span>
            </div>
            <div style="font-weight:700;font-size:0.8rem;">${esc(d.title || d.ref || "Device Draft")}</div>
            <div style="display:flex;justify-content:flex-end;gap:0.35rem;">
              <button type="button" class="btn btn-primary btn-xs" data-off-dopen="${esc(d.id)}" data-off-dmod="${esc(d.module)}" data-off-dform="${esc(d.customFormId || "")}">Resume</button>
              <button type="button" class="btn btn-danger btn-xs" data-off-ddel="${esc(d.id)}">Delete</button>
            </div>
          </div>`).join("")
      : `<div class="hint" style="margin:0;padding:0.5rem 0;">No drafts saved on this device.</div>`;

    dEl.querySelectorAll("[data-off-dopen]").forEach((b) => {
      b.addEventListener("click", () => {
        closeDrawer("drawer-myq-offline");
        const draftId = b.dataset.offDopen;
        const mod = (b.dataset.offDmod || "").toLowerCase();
        const formId = b.dataset.offDform || "";
        if (activePageKey !== "workspace") {
          const targetHash = mod === "custom" && formId ? `#custom:${encodeURIComponent(formId)}` : `#${mod || "workflow"}`;
          rememberContext("resume_device_draft", { draftId, module: b.dataset.offDmod, customFormId: formId });
          window.location.href = `./index.html${targetHash}`;
          return;
        }
        window.dispatchEvent(new CustomEvent("myq:resume-device-draft", {
          detail: { draftId, module: b.dataset.offDmod, customFormId: formId }
        }));
      });
    });

    dEl.querySelectorAll("[data-off-ddel]").forEach((b) => {
      b.addEventListener("click", async () => {
        const ok = await showConfirm({
          title: "Delete Device Draft?",
          message: "Permanently remove this saved offline draft from this device?",
          confirmText: "Delete",
          variant: "danger"
        });
        if (!ok) return;
        await deleteDeviceDraft(b.dataset.offDdel);
        await refreshOfflineBar();
        await renderOfflineDrawerContents();
      });
    });
  }
}

export async function openOfflineDrawer() {
  ensureOfflineDrawerDom();
  await renderOfflineDrawerContents();
  openDrawer("drawer-myq-offline");
}

export async function refreshOfflineBar() {
  const btn = document.getElementById("topbar-offline-btn");
  if (!btn || !currentProfile) return;
  const sum = await getOfflineSummary(currentProfile.uid);
  const dotCls = !sum.online ? "err" : sum.queueCount > 0 ? "warn" : "";
  const label = !sum.online
    ? `Offline${sum.totalLocal ? ` · ${sum.totalLocal}` : ""}`
    : sum.queueCount > 0
      ? `Sync (${sum.queueCount})`
      : sum.draftCount > 0
        ? `Drafts (${sum.draftCount})`
        : "Online";
  btn.className = `topbar-icon-btn offline-pill ${!sum.online ? "offline" : sum.queueCount > 0 ? "queued" : ""}`;
  btn.innerHTML = `<span class="status-dot ${dotCls}"></span><span>${esc(label)}</span>`;
}

export async function refreshActionAlerts(user = currentProfile, preloadedRecords = null, preloadedRegs = null) {
  if (!user) return;
  const badgeEl = document.getElementById("topbar-alert-badge");
  const listEl = document.getElementById("topbar-alert-list");
  const cntEl = document.getElementById("topbar-alert-count");
  if (!listEl) return;

  const items = [];
  const rank = TIER_RANK[user.role] ?? 0;

  try {
    const records = Array.isArray(preloadedRecords) ? preloadedRecords : await listRecords(user);
    const sevenDaysMs = 7 * 86400000;
    const now = Date.now();

    const rejected = records.filter((r) => r.status === "REJECTED");
    const flaggedDrafts = records.filter((r) => r.status === "DRAFT" && r.isFlagged);
    const staleDrafts = records.filter((r) => r.status === "DRAFT" && r.updatedAt && (now - new Date(r.updatedAt).getTime()) > sevenDaysMs);
    const pendingMyAct = records.filter((r) => canActOnRecord(r, user));
    const pendingFlagged = pendingMyAct.filter((r) => r.isFlagged);

    if (rejected.length > 0) {
      items.push({
        title: `${rejected.length} Returned Case${rejected.length > 1 ? "s" : ""}`,
        sub: "Requires correction and resubmission",
        href: "./index.html#workflow",
        sev: "crimson",
        icon: "!"
      });
    }
    if (pendingMyAct.length > 0 && rank >= 2) {
      items.push({
        title: `${pendingMyAct.length} Case${pendingMyAct.length > 1 ? "s" : ""} Awaiting Verification`,
        sub: pendingFlagged.length ? `Includes ${pendingFlagged.length} priority flagged case(s)` : "In your Approval Queue",
        href: "./index.html#workflow",
        sev: pendingFlagged.length ? "crimson" : "brass",
        icon: "✓"
      });
    }
    if (flaggedDrafts.length > 0) {
      items.push({
        title: `${flaggedDrafts.length} Flagged Priority Draft${flaggedDrafts.length > 1 ? "s" : ""}`,
        sub: "High-priority cases not yet submitted",
        href: "./index.html#workflow",
        sev: "brass",
        icon: "⚑"
      });
    }
    if (staleDrafts.length > 0) {
      items.push({
        title: `${staleDrafts.length} Overdue Draft${staleDrafts.length > 1 ? "s" : ""} (>7d)`,
        sub: "Cloud drafts open for over 7 days",
        href: "./index.html#workflow",
        sev: "accent",
        icon: "⏱"
      });
    }

    if (rank >= 2) {
      const regs = Array.isArray(preloadedRegs) ? preloadedRegs : await listPendingRegistrations(user).catch(() => []);
      const pendingUsers = regs.filter((r) => r.status === "PENDING").length;
      if (pendingUsers > 0) {
        items.push({
          title: `${pendingUsers} Registration Approval${pendingUsers > 1 ? "s" : ""}`,
          sub: "Staff or facility requests pending in Admin Portal",
          href: "./admin.html",
          sev: "violet",
          icon: "👤"
        });
      }
      updateNavBadges({ adminCount: pendingUsers });
    }

    const offSum = await getOfflineSummary(user.uid);
    if (offSum.queueCount > 0) {
      items.push({
        title: `${offSum.queueCount} Queued Offline Submission${offSum.queueCount > 1 ? "s" : ""}`,
        sub: offSum.online ? "Ready to sync to cloud" : "Will sync automatically once online",
        action: "offline",
        sev: "brass",
        icon: "↑"
      });
    }

    const totalCount = rejected.length + (rank >= 2 ? pendingMyAct.length : 0) + offSum.queueCount + (items.find((x) => x.href === "./admin.html") ? 1 : 0);
    const hasUrgent = items.some((x) => x.sev === "crimson");

    if (badgeEl) {
      badgeEl.textContent = totalCount > 99 ? "99+" : String(totalCount);
      badgeEl.className = `bell-badge ${hasUrgent ? "urgent" : ""}`;
      badgeEl.style.display = totalCount > 0 ? "inline-flex" : "none";
    }
    if (cntEl) cntEl.textContent = `${items.length} alert${items.length !== 1 ? "s" : ""}`;

    if (!items.length) {
      listEl.innerHTML = `<div class="empty-state" style="padding:1.5rem 1rem;">All caught up! No pending actions or alerts right now.</div>`;
    } else {
      listEl.innerHTML = items.map((it) => `
        <a ${it.href ? `href="${it.href}"` : `href="#" data-alert-act="${esc(it.action || "")}"`} class="alert-item">
          <div class="alert-item-icon tag-${it.sev}">${esc(it.icon)}</div>
          <div style="flex:1;min-width:0;">
            <div style="font-size:0.8rem;font-weight:700;">${esc(it.title)}</div>
            <div style="font-size:0.72rem;color:var(--muted);margin-top:0.1rem;">${esc(it.sub)}</div>
          </div>
        </a>`).join("");

      listEl.querySelectorAll("[data-alert-act]").forEach((a) => {
        a.addEventListener("click", (e) => {
          e.preventDefault();
          document.getElementById("topbar-alert-dd")?.classList.remove("open");
          if (a.dataset.alertAct === "offline") openOfflineDrawer();
        });
      });
    }
  } catch {
    void 0;
  }
}

function renderMaintenanceBanner(isMaint, user) {
  let banner = document.getElementById("myq-maint-banner");
  if (!isMaint || !isSuperAdmin(user)) {
    if (banner) banner.remove();
    return;
  }
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "myq-maint-banner";
    banner.className = "maint-banner no-print";
    document.body.prepend(banner);
  }
  banner.innerHTML = `<span>MAINTENANCE MODE ACTIVE — Non-Superadmin users are currently locked out.</span><a href="./admin.html#settings">Manage Settings →</a>`;
}

function renderSharedShell(user, { pageKey = "workspace", pageTitle = "MyQ-Core", pageSubtitle = "" }) {
  activePageKey = pageKey;
  const sidebar = document.getElementById("app-sidebar");
  const topbar = document.getElementById("app-topbar");
  const rank = TIER_RANK[user.role] ?? 0;
  const isSuper = isSuperAdmin(user);

  if (sidebar) {
    const isIndex = pageKey === "workspace";
    const mkLink = (href, viewAttr, label, iconSvg, isActive, badgeId = "") => `
      <a href="${href}" class="nav-item ${isActive ? "active" : ""}" ${viewAttr ? `data-nav-view="${viewAttr}"` : ""}>
        ${iconSvg}
        <span class="nav-item-text">${label}</span>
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
            <span class="sidebar-role-pill">${esc(isSuper ? "Superadmin" : (TIER_LABEL[user.role] || user.role))}</span>
          </div>
          <div class="sidebar-user-name">${esc(user.name || user.email)}</div>
          <div class="sidebar-user-scope">${esc(getScopeDescription(user))}</div>
          ${user.program ? `<span class="sidebar-prog-pill">${esc(isSuper ? "All Programmes" : user.program)}</span>` : ""}
        </div>

        <nav>
          <div class="nav-group">Core Operations</div>
          ${mkLink("./index.html#workflow", isIndex ? "workflow" : "", "Approval Queue", `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>`, false, "nav-wf-count")}
          ${mkLink("./analytics.html", "", "Analytics & Map BI", `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>`, pageKey === "analytics")}

          <div class="nav-group">Surveillances</div>
          <div id="sidebar-surveillances"></div>

          <div class="nav-group">CMS &amp; Public Tools</div>
          ${rank >= 4 ? mkLink("./form-engine.html", "", "Surveillance CMS Studio", `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 21V9"/></svg>`, pageKey === "form-engine") : ""}
          <a href="./poster-generator.html" class="nav-item ${pageKey === "poster" ? "active" : ""}">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM18 18h3v3h-3zM14 19h2"/></svg>
            <span class="nav-item-text">QR Poster Generator</span>
          </a>
          <a href="./public-form.html" target="_blank" rel="noopener" class="nav-item">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
            <span class="nav-item-text">Public Survey (MyPSQ)</span>
          </a>

          ${rank >= 2 ? `
          <div class="nav-group">Governance &amp; ICT</div>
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
    const activeProg = getActiveProgramFilter();
    const progSelectHtml = isSuper ? `
      <select id="topbar-program-switcher" class="program-switcher" title="Programme Workspace Scope">
        <option value="ALL" ${activeProg === "ALL" ? "selected" : ""}>All Programmes</option>
        ${PROGRAMS.map((p) => `<option value="${esc(p)}" ${activeProg === p ? "selected" : ""}>${esc(p)}</option>`).join("")}
      </select>` : "";

    topbar.innerHTML = `
      <div class="topbar-left">
        <button type="button" class="btn btn-sm mobile-only" id="btn-open-sidebar">Menu</button>
        <div style="min-width:0;">
          <div class="topbar-title" id="topbar-title">${esc(pageTitle)}</div>
          <div class="topbar-sub" id="topbar-sub">${esc(pageSubtitle)}</div>
        </div>
      </div>
      <div class="topbar-right">
        ${progSelectHtml}
        <button type="button" id="topbar-offline-btn" class="topbar-icon-btn offline-pill" title="Device Drafts & Offline Sync Outbox">
          <span class="status-dot"></span><span>Online</span>
        </button>
        <div class="alert-pop-wrap">
          <button type="button" id="topbar-alert-btn" class="topbar-icon-btn" title="Action Reminders">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
            <span id="topbar-alert-badge" class="bell-badge" style="display:none;">0</span>
          </button>
          <div id="topbar-alert-dd" class="alert-dropdown">
            <div class="alert-dropdown-head">
              <span>Action Reminders</span>
              <span id="topbar-alert-count" class="tag tag-accent">0 alerts</span>
            </div>
            <div id="topbar-alert-list" class="alert-dropdown-list">
              <div class="empty-state" style="padding:1.25rem;">Checking reminders...</div>
            </div>
          </div>
        </div>
        <div class="card-sub" style="display:inline-flex;align-items:center;gap:0.2rem;padding:0.18rem 0.35rem;">
          <button type="button" class="btn btn-xs btn-ghost" data-fs-dec>A−</button>
          <span class="font-mono" data-fs-readout style="font-size:0.72rem;font-weight:700;padding:0 0.25rem;">16px</span>
          <button type="button" class="btn btn-xs btn-ghost" data-fs-inc>A+</button>
        </div>
        <button type="button" class="btn btn-sm" data-theme-toggle>Light</button>
      </div>
    `;

    document.getElementById("btn-open-sidebar")?.addEventListener("click", () => toggleSidebar(true));
    document.getElementById("topbar-offline-btn")?.addEventListener("click", openOfflineDrawer);
    document.getElementById("topbar-program-switcher")?.addEventListener("change", (e) => {
      setActiveProgramFilter(e.target.value);
    });

    const alertBtn = document.getElementById("topbar-alert-btn");
    const alertDd = document.getElementById("topbar-alert-dd");
    alertBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      alertDd?.classList.toggle("open");
    });
    document.addEventListener("click", (e) => {
      if (alertDd && !alertDd.contains(e.target) && e.target !== alertBtn) {
        alertDd.classList.remove("open");
      }
    });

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
      el.innerHTML = `<span class="status-dot err"></span><span>Offline / Device Mode</span>`;
    }
  });

  if (!offlineListenerBound) {
    offlineListenerBound = true;
    registerOfflineListeners(async (online) => {
      await refreshOfflineBar();
      if (online && currentProfile) {
        const sum = await getOfflineSummary(currentProfile.uid);
        if (sum.queueCount > 0) {
          showToast(`Connection restored — syncing ${sum.queueCount} queued submission(s)...`, "info");
          await triggerOfflineSyncNow();
        }
      } else if (!online) {
        showToast("Connection lost — forms can still be saved as encrypted Device Drafts.", "warn");
      }
    });
    window.addEventListener("myq:offline-change", () => {
      refreshOfflineBar();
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
    onSelectModule = null,
    onSelectCustomForm = null
  } = options;

  applyPreferences();
  registerServiceWorker();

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

      const settings = await getSystemSettings();
      if (settings.maintenanceMode && !isSuperAdmin(profile)) {
        await signOut(auth);
        window.location.href = "./login.html?reason=maintenance";
        resolve(null);
        return;
      }

      currentProfile = profile;
      startInactivityWatcher();
      renderMaintenanceBanner(settings.maintenanceMode, profile);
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

      const moduleHandler = onSelectModule || (onSelectCustomForm ? (v, cid) => {
        if (v === "custom" && cid) onSelectCustomForm(cid);
        else window.location.href = `./index.html#${v}`;
      } : null);

      listSurveillanceCatalog(false).then((cat) => {
        renderUnifiedSidebarCatalog(cat, "", "", moduleHandler);
      }).catch(() => {
        void 0;
      });

      refreshOfflineBar();
      refreshActionAlerts(profile);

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
