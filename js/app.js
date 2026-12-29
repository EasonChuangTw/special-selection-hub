/**
 * 特殊選才資訊與交叉查榜平台 - 主互動邏輯（Supabase 串接 + 完整升學工具）
 *
 * 安全原則（AGENTS.md）：
 * 1. 不寫死任何金鑰或連線字串，統一從 /api/config 讀取公開之 SUPABASE_URL 與 SUPABASE_ANON_KEY。
 * 2. 模擬假資料絕不標示為正式榜單或官方簡章。
 * 3. 未通過人工審核（verification_status !== 'approved'）的帳號嚴禁查詢交叉查榜資料（前後端 RLS 雙重檢查）。
 */

const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

const appState = {
    currentTab: "brochures",
    configLoaded: false,
    supabaseConfigured: false,
    studentIdBucket: "student-id-verifications",
    supabase: null,
    user: null,
    profile: null,
    brochures: [],
    officialFileBrochures: [],
    officialBrochuresMeta: null,
    brochurePage: 1,
    brochurePageSize: 24,
    matcherLimit: 30,
    publicLinks: [],
    publicLinksSource: "none",
    publicLinksUpdatedAt: "",
    publicLinksFilter: "all",
    publicLinksSearch: "",
    crossAdmissions: [],
    myVerifications: [],
    adminQueue: []
};

function escapeHtml(text) {
    return String(text ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function formatDateTime(isoString) {
    if (!isoString) return "—";
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return String(isoString);
    return date.toLocaleString("zh-TW", { hour12: false });
}

function translateAuthError(rawMessage) {
    const msg = String(rawMessage || "");
    const lower = msg.toLowerCase();
    if (lower.includes("invalid login credentials")) {
        return "信箱或密碼不正確。如果你是第一次使用，請先切換到「首次使用・註冊新帳號」建立帳號再登入！";
    }
    if (lower.includes("email not confirmed")) {
        return "此信箱尚未完成驗證！請先去信箱點驗證連結；若本機測試不想收驗證信，可在 Supabase → Authentication → Sign In / Providers → Email 關閉「Confirm email」。";
    }
    if (lower.includes("provider is not enabled") || lower.includes("unsupported provider")) {
        return "Supabase 尚未啟用 Google 登入。請先到 Supabase Dashboard → Authentication → Sign In / Providers → 開啟 Google 並填入 Google OAuth Client ID / Secret。";
    }
    if (lower.includes("user already registered")) {
        return "此電子信箱已經註冊過了，請直接切換到「已有帳號登入」。";
    }
    if (lower.includes("rate limit")) {
        return "短時間內請求次數過多（Supabase 寄信限制），請稍候再試，或於 Supabase 關閉 Confirm email 方便本機測試。";
    }
    return msg || "發生未知錯誤，請稍後再試。";
}

function showAuthFeedback(message, type = "info") {
    const box = document.getElementById("auth-feedback-box");
    if (!box) return;
    if (!message) {
        box.classList.add("hidden");
        box.textContent = "";
        return;
    }
    const styles = {
        error: "bg-rose-50 border-rose-200 text-rose-800",
        warning: "bg-amber-50 border-amber-200 text-amber-900",
        success: "bg-emerald-50 border-emerald-200 text-emerald-900",
        info: "bg-sky-50 border-sky-200 text-sky-900"
    };
    box.className = `rounded-xl p-3.5 text-xs leading-relaxed border ${styles[type] || styles.info}`;
    box.textContent = message;
    box.classList.remove("hidden");
}

function isAdmin() {
    return Boolean(appState.profile && appState.profile.role === "admin");
}

function canAccessCrossLookup() {
    if (!appState.user || !appState.profile) {
        return false;
    }
    return appState.profile.role === "admin" || appState.profile.verification_status === "approved";
}

function getActiveBrochures() {
    if (appState.brochures.length > 0) {
        return { rows: appState.brochures, isDemoFallback: false, sourceType: "supabase" };
    }
    if (appState.officialFileBrochures.length > 0) {
        return { rows: appState.officialFileBrochures, isDemoFallback: false, sourceType: "official_json" };
    }
    const toggle = document.getElementById("toggle-demo-brochures");
    if (toggle && toggle.checked) {
        return {
            rows: window.DEMO_BROCHURES.map(item => ({
                id: `demo-${item.id}`,
                academic_year: Number(item.year),
                channel: item.channel,
                category: item.category,
                school_name: item.school,
                department_name: item.department,
                quota: item.quota,
                min_standard: item.minStandard,
                qualification_tags: item.tags,
                requirements_detail: item.requirementsDetail,
                historical_notes: item.historicalNotes,
                official_url: null,
                is_official: false,
                is_demo: true
            })),
            isDemoFallback: true,
            sourceType: "demo"
        };
    }
    return { rows: [], isDemoFallback: false, sourceType: "empty" };
}

async function loadOfficialBrochuresJson() {
    try {
        const res = await fetch("./data/brochures_official.json", { cache: "no-store" });
        if (!res.ok) return;
        const json = await res.json();
        if (json && Array.isArray(json.rows) && json.rows.length > 0) {
            appState.officialFileBrochures = json.rows.map((r, idx) => ({
                id: `jctv-${r.academic_year}-${idx + 1}`,
                ...r,
                is_official: true,
                is_demo: false
            }));
            appState.officialBrochuresMeta = {
                source: json.source || "技專校院聯招會",
                scrapedAt: json.scrapedAt || "",
                count: json.rows.length
            };
        }
    } catch (_err) {
        // 尚無靜態官方簡章 JSON 時略過
    }
}

// =====================================================================
// 全域初始化、快捷鍵（Esc / '/'）與回頂部按鈕
// =====================================================================
window.addEventListener("DOMContentLoaded", async function () {
    switchTab("brochures");
    updateMatcherCount();
    await initSupabase();
});

window.addEventListener("keydown", function (event) {
    if (event.key === "Escape") {
        closeAuthModal();
        closeBrochureModal();
        closeIdPreviewModal();
    } else if (
        event.key === "/" &&
        appState.currentTab === "brochures" &&
        !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName || "")
    ) {
        event.preventDefault();
        const input = document.getElementById("brochure-search");
        if (input) input.focus();
    }
});

window.addEventListener("scroll", function () {
    const btn = document.getElementById("back-to-top-btn");
    if (!btn) return;
    if (window.scrollY > 320) {
        btn.classList.remove("hidden");
    } else {
        btn.classList.add("hidden");
    }
});

async function initSupabase() {
    const connBadge = document.getElementById("supabase-conn-badge");
    try {
        const res = await fetch("/api/config", { cache: "no-store" });
        if (!res.ok) {
            // 靜態託管環境（如 GitHub Pages）：自動切為免金鑰靜態預覽模式，載入官方 2,692 筆簡章與公開連結
            appState.supabaseConfigured = false;
            appState.staticMode = true;
            connBadge.className = "inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-teal-500/20 text-teal-100 font-semibold border border-teal-400/30 shrink-0";
            connBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-teal-300"></span> 官方簡章靜態版`;
            await Promise.all([loadOfficialBrochuresJson(), loadPublicLinks()]);
            renderBrochures();
            if (typeof renderInsightsTab === "function") renderInsightsTab();
            updateAuthUI();
            updateCrossAccessControl();
            updateAdminAccessControl();
            return;
        }
        const cfg = await res.json();
        appState.configLoaded = true;
        appState.studentIdBucket = cfg.studentIdBucket || "student-id-verifications";

        if (!cfg.configured || !window.supabase) {
            appState.supabaseConfigured = false;
            connBadge.className = "inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-200 font-semibold border border-amber-500/30 shrink-0";
            connBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-amber-400"></span> 未設定 .env`;
            await Promise.all([loadOfficialBrochuresJson(), loadPublicLinks()]);
            renderBrochures();
            if (typeof renderInsightsTab === "function") renderInsightsTab();
            updateAuthUI();
            updateCrossAccessControl();
            updateAdminAccessControl();
            return;
        }

        appState.supabaseConfigured = true;
        appState.supabase = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);

        connBadge.className = "inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-200 font-semibold border border-emerald-400/30 shrink-0";
        connBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span> 已連線 Supabase`;

        appState.supabase.auth.onAuthStateChange(async (_event, session) => {
            appState.user = session ? session.user : null;
            await syncCurrentUserState();
        });

        const { data: sessionData } = await appState.supabase.auth.getSession();
        appState.user = sessionData && sessionData.session ? sessionData.session.user : null;

        await Promise.all([
            loadBrochuresFromDb(),
            loadOfficialBrochuresJson(),
            loadPublicLinks(),
            syncCurrentUserState()
        ]);
        renderBrochures();
        if (typeof renderInsightsTab === "function") renderInsightsTab();
    } catch (err) {
        appState.supabaseConfigured = false;
        connBadge.className = "inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-500/20 text-rose-300 font-semibold border border-rose-500/30";
        connBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-rose-400"></span> 無法載入 /api/config`;
        console.error("initSupabase failed:", err);
        renderBrochures();
        updateAuthUI();
        updateCrossAccessControl();
        updateAdminAccessControl();
    }
}

async function refreshAllData() {
    if (!appState.supabaseConfigured) {
        showToast("尚未連線 Supabase，請確認根目錄 .env 與 node web/dev-server.mjs。", "warning");
        return;
    }
    showToast("正在重新同步 Supabase 狀態與資料...", "info");
    const { data: sessionData } = await appState.supabase.auth.getSession();
    appState.user = sessionData && sessionData.session ? sessionData.session.user : null;
    await Promise.all([
        loadBrochuresFromDb(),
        loadPublicLinks(),
        syncCurrentUserState()
    ]);
    showToast("已完成狀態同步。", "success");
}

async function syncCurrentUserState() {
    if (!appState.supabase || !appState.user) {
        appState.profile = null;
        appState.myVerifications = [];
        appState.crossAdmissions = [];
        appState.adminQueue = [];
        updateAuthUI();
        updateCrossAccessControl();
        updateAdminAccessControl();
        return;
    }

    const { data: profile, error } = await appState.supabase
        .from("profiles")
        .select("id, role, full_name, email, high_school, department, student_number, verification_status, reviewed_at, rejection_reason")
        .eq("id", appState.user.id)
        .maybeSingle();

    if (error) {
        console.error("load profile error:", error);
        showToast(`讀取會員資料失敗：${error.message}`, "warning");
    }

    const metaName = appState.user.user_metadata?.full_name || appState.user.user_metadata?.name || "";
    appState.profile = profile || {
        id: appState.user.id,
        role: "student",
        full_name: metaName,
        email: appState.user.email || "",
        verification_status: "pending",
        rejection_reason: null
    };
    if (!appState.profile.full_name && metaName) {
        appState.profile.full_name = metaName;
    }

    updateAuthUI();
    await loadMyVerifications();
    updateCrossAccessControl();
    updateAdminAccessControl();

    if (canAccessCrossLookup()) {
        await loadCrossAdmissions();
    }
    if (isAdmin()) {
        await loadAdminQueue();
    }
}

// =====================================================================
// 分頁與頂部帳號 UI
// =====================================================================
function switchTab(tabId) {
    appState.currentTab = tabId;

    document.querySelectorAll(".tab-section").forEach(sec => sec.classList.add("hidden"));
    const targetSec = document.getElementById(`tab-${tabId}`);
    if (targetSec) {
        targetSec.classList.remove("hidden");
    }

    document.querySelectorAll(".nav-tab").forEach(btn => {
        btn.classList.remove("bg-white", "text-indigo-700", "font-semibold", "shadow-xs");
        btn.classList.add("text-slate-600", "hover:text-slate-900");
        btn.removeAttribute("aria-current");
    });
    const activeNav = document.getElementById(`nav-${tabId}`);
    if (activeNav) {
        activeNav.classList.add("bg-white", "text-indigo-700", "font-semibold", "shadow-xs");
        activeNav.classList.remove("text-slate-600", "hover:text-slate-900");
        activeNav.setAttribute("aria-current", "page");
    }

    document.querySelectorAll(".m-bottom-tab").forEach(btn => {
        btn.classList.remove("active-mobile-tab");
        btn.removeAttribute("aria-current");
    });
    const activeMNav = document.getElementById(`m-nav-${tabId}`);
    if (activeMNav && activeMNav.classList.contains("m-bottom-tab")) {
        activeMNav.classList.add("active-mobile-tab");
        activeMNav.setAttribute("aria-current", "page");
    }

    if (tabId === "planner" && typeof renderPlannerTab === "function") {
        renderPlannerTab();
    } else if (tabId === "insights" && typeof renderInsightsTab === "function") {
        renderInsightsTab();
    } else if (tabId === "cross") {
        updateCrossAccessControl();
        if (canAccessCrossLookup()) {
            loadCrossAdmissions();
        }
    } else if (tabId === "admin") {
        updateAdminAccessControl();
        if (isAdmin()) {
            loadAdminQueue();
        }
    }
    if (window.scrollY > 120) {
        window.scrollTo({ top: 0, behavior: "smooth" });
    }
}

function updateAuthUI() {
    const statusBadge = document.getElementById("user-status-badge");
    const actionBtn = document.getElementById("auth-action-btn");
    const topSummary = document.getElementById("top-account-summary");
    const topLogoutBtn = document.getElementById("top-logout-btn");
    const loggedOutView = document.getElementById("auth-logged-out-view");
    const loggedInView = document.getElementById("auth-logged-in-view");
    const modalTitle = document.getElementById("auth-modal-title");

    if (!appState.user || !appState.profile) {
        statusBadge.className = "hidden xl:flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-slate-100 text-slate-600 border border-slate-200";
        statusBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-slate-400"></span><span>訪客模式</span>`;
        actionBtn.innerHTML = `<i class="ph-bold ph-user-circle text-base"></i><span>登入 / 註冊</span>`;
        topSummary.textContent = "尚未登入（支援 Google 或任意 Email 登入）";
        topLogoutBtn.classList.add("hidden");
        loggedOutView.classList.remove("hidden");
        loggedInView.classList.add("hidden");
        modalTitle.textContent = "帳號登入與註冊";
        return;
    }

    const p = appState.profile;
    const provider = appState.user.app_metadata?.provider || "email";
    const displayName = escapeHtml(p.full_name || p.email || "會員");
    const safeEmail = escapeHtml(p.email || appState.user.email || "");
    topLogoutBtn.classList.remove("hidden");
    loggedOutView.classList.add("hidden");
    loggedInView.classList.remove("hidden");
    modalTitle.textContent = "我的帳號與學生證驗證";

    if (p.role === "admin") {
        statusBadge.className = "hidden xl:flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-indigo-50 text-indigo-700 border border-indigo-200";
        statusBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-indigo-600"></span><span>${displayName} · Admin</span>`;
        actionBtn.innerHTML = `<i class="ph-bold ph-shield-check text-base"></i><span>管理員帳號</span>`;
        topSummary.textContent = `已登入：${p.email}（role: admin）`;
    } else if (p.verification_status === "approved") {
        statusBadge.className = "hidden xl:flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200";
        statusBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span><span>${displayName} · 已認證</span>`;
        actionBtn.innerHTML = `<i class="ph-bold ph-seal-check text-base"></i><span>已認證帳號</span>`;
        topSummary.textContent = `已登入：${p.email}（status: approved，已解鎖交叉查榜）`;
    } else if (p.verification_status === "rejected") {
        statusBadge.className = "hidden xl:flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-rose-50 text-rose-700 border border-rose-200";
        statusBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-rose-500"></span><span>${displayName} · 需補件</span>`;
        actionBtn.innerHTML = `<i class="ph-bold ph-warning-circle text-base"></i><span>學生證補件</span>`;
        topSummary.textContent = `已登入：${p.email}（status: rejected，查榜已鎖定）`;
    } else {
        statusBadge.className = "hidden xl:flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-amber-50 text-amber-700 border border-amber-200";
        statusBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-500 animate-pulse"></span><span>${displayName} · 一般會員</span>`;
        actionBtn.innerHTML = `<i class="ph-bold ph-identification-card text-base"></i><span>帳號 / 學生驗證</span>`;
        topSummary.textContent = `已登入：${p.email}（status: pending，一般功能已開放）`;
    }

    const statusLabelMap = {
        pending: '<span class="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold">尚未通過學生驗證 (pending)</span>',
        approved: '<span class="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold">已通過學生驗證 (approved)</span>',
        rejected: '<span class="px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-800 font-bold">驗證退回需補件 (rejected)</span>'
    };

    const profileCard = document.getElementById("account-profile-card");
    profileCard.innerHTML = `
        <div class="flex items-start justify-between gap-2 flex-wrap">
            <div>
                <div class="font-bold text-slate-900 text-sm">${displayName}</div>
                <div class="text-slate-500">${safeEmail}</div>
            </div>
            ${statusLabelMap[p.verification_status] || escapeHtml(p.verification_status)}
        </div>
        <div class="text-slate-600 pt-1 flex flex-wrap items-center gap-2">
            <span class="px-2 py-0.5 rounded-md bg-white border border-slate-200">登入方式：${escapeHtml(provider === "google" ? "Google" : "Email")}</span>
            <span class="px-2 py-0.5 rounded-md bg-white border border-slate-200">角色：${escapeHtml(p.role)}</span>
            ${p.high_school ? `<span class="px-2 py-0.5 rounded-md bg-white border border-slate-200">${escapeHtml(p.high_school)} ${escapeHtml(p.department || "")}</span>` : ""}
        </div>
        ${p.verification_status === "rejected" && p.rejection_reason
            ? `<div class="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700"><strong>退回原因：</strong>${escapeHtml(p.rejection_reason)}</div>`
            : ""
        }
    `;

    const schoolInput = document.getElementById("verif-school");
    const deptInput = document.getElementById("verif-dept");
    const numInput = document.getElementById("verif-student-number");
    if (schoolInput && !schoolInput.value && p.high_school) schoolInput.value = p.high_school;
    if (deptInput && !deptInput.value && p.department) deptInput.value = p.department;
    if (numInput && !numInput.value && p.student_number) numInput.value = p.student_number;
}

// =====================================================================
// 模組 1: 公開招生連結（附快速分類與搜尋）+ 歷年簡章查詢（附排序與收藏）
// =====================================================================
async function loadPublicLinks() {
    let links = [];
    let sourceLabel = "none";
    let updatedAt = "";

    if (appState.supabase) {
        const { data, error } = await appState.supabase
            .from("public_links")
            .select("title, url, scraped_at")
            .order("scraped_at", { ascending: false })
            .limit(50);

        if (!error && Array.isArray(data) && data.length > 0) {
            links = data.map(item => ({ title: item.title, href: item.url }));
            sourceLabel = "Supabase public_links";
            updatedAt = data[0].scraped_at ? formatDateTime(data[0].scraped_at) : "";
        }
    }

    if (links.length === 0) {
        try {
            const [csvRes, metaRes] = await Promise.all([
                fetch("./data/special_links.csv", { cache: "no-store" }),
                fetch("./data/links-meta.json", { cache: "no-store" }).catch(() => null)
            ]);
            if (csvRes.ok) {
                const rawText = (await csvRes.text()).replace(/^\uFEFF/, "");
                const lines = rawText.split(/\r?\n/).filter(line => line.trim() !== "");
                for (let i = 1; i < lines.length; i++) {
                    const commaIndex = lines[i].lastIndexOf(",");
                    if (commaIndex === -1) continue;
                    const title = lines[i].slice(0, commaIndex).replace(/^"|"$/g, "").trim();
                    const href = lines[i].slice(commaIndex + 1).replace(/^"|"$/g, "").trim();
                    if (title && /^https?:\/\//i.test(href)) {
                        links.push({ title, href });
                    }
                }
                if (links.length > 0) {
                    sourceLabel = "爬蟲輸出 data/special_links.csv";
                }
            }
            if (metaRes && metaRes.ok) {
                const meta = await metaRes.json();
                if (meta && meta.updatedAt) {
                    updatedAt = formatDateTime(meta.updatedAt);
                }
            }
        } catch (_err) {
            // 無本機 CSV 時略過
        }
    }

    appState.publicLinks = links;
    appState.publicLinksSource = sourceLabel;
    appState.publicLinksUpdatedAt = updatedAt;
    document.getElementById("stat-links-count").textContent = String(links.length);
    renderPublicLinks();
}

function setPublicLinksFilter(filterKey) {
    appState.publicLinksFilter = filterKey;
    renderPublicLinks();
}

function handlePublicLinksSearch(val) {
    appState.publicLinksSearch = val.trim().toLowerCase();
    renderPublicLinks();
}

function renderPublicLinks() {
    const container = document.getElementById("scraped-links-container");
    if (!container) return;

    const links = appState.publicLinks;
    if (links.length === 0) {
        container.innerHTML = `
            <div class="flex items-center gap-2 text-slate-500">
                <i class="ph ph-info text-base"></i>
                <span>目前尚無公開招生連結，請先執行 <code>python scraper/scraper.py</code> 產生 <code>data/special_links.csv</code>。</span>
            </div>
        `;
        return;
    }

    const filterKey = appState.publicLinksFilter;
    const search = appState.publicLinksSearch;
    const filtered = links.filter(item => {
        const t = item.title;
        const matchTag =
            filterKey === "all" ||
            (filterKey === "簡章" && t.includes("簡章")) ||
            (filterKey === "報名" && (t.includes("報名") || t.includes("志願"))) ||
            (filterKey === "系統" && t.includes("系統"));
        const matchSearch = !search || t.toLowerCase().includes(search);
        return matchTag && matchSearch;
    });

    const filterBtns = [
        { key: "all", label: "全部公告" },
        { key: "簡章", label: "簡章下載" },
        { key: "報名", label: "報名與志願" },
        { key: "系統", label: "作業系統" }
    ];

    const existingDetails = container.querySelector("details");
    const shouldOpen = existingDetails
        ? existingDetails.open
        : (window.innerWidth >= 1024 || filterKey !== "all" || Boolean(search));

    container.innerHTML = `
        <details ${shouldOpen ? "open" : ""}>
            <summary class="px-4 sm:px-5 py-3.5 cursor-pointer list-none flex items-center justify-between gap-3 hover:bg-[#faf9f5] transition select-none">
                <div class="flex items-center gap-2.5 min-w-0">
                    <span class="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200/70 flex items-center justify-center shrink-0">
                        <i class="ph-bold ph-link-simple text-base"></i>
                    </span>
                    <div class="min-w-0">
                        <div class="text-sm font-bold text-slate-900 flex items-center gap-2 flex-wrap">
                            <span>最新官方公開招生連結</span>
                            <span class="px-2 py-0.5 rounded-full bg-[#f1efe9] text-slate-700 text-[11px] font-semibold tabular-nums">${filtered.length} / ${links.length} 筆</span>
                        </div>
                        <div class="text-[11px] text-slate-500 truncate">
                            來源：${escapeHtml(appState.publicLinksSource)}${appState.publicLinksUpdatedAt ? ` · 最後抓取：${escapeHtml(appState.publicLinksUpdatedAt)}` : ""}
                        </div>
                    </div>
                </div>
                <span class="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 shrink-0">
                    <span class="hidden sm:inline">展開／收合</span>
                    <i class="ph-bold ph-caret-down text-sm details-chevron"></i>
                </span>
            </summary>

            <div class="px-4 sm:px-5 pb-4 sm:pb-5 pt-3 border-t border-[#e6e3da] space-y-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-1.5">
                        ${filterBtns.map(b => `
                            <button onclick="setPublicLinksFilter('${b.key}')" class="px-2.5 py-1 rounded-lg text-[11px] font-semibold transition ${
                                filterKey === b.key
                                    ? "bg-teal-700 text-white"
                                    : "bg-[#f1efe9] hover:bg-[#e6e3da] text-slate-700"
                            }">${b.label}</button>
                        `).join("")}
                    </div>
                    <input type="text" value="${escapeHtml(appState.publicLinksSearch)}" oninput="handlePublicLinksSearch(this.value)" placeholder="篩選公告關鍵字..."
                        class="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/25 w-full sm:w-44">
                </div>

                ${filtered.length === 0
                    ? `<div class="p-4 rounded-xl bg-slate-50 text-center text-xs text-slate-500">找不到符合篩選條件的官方連結。</div>`
                    : `<div class="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-52 overflow-y-auto pr-1 thin-scroll">
                        ${filtered.map(item => `
                            <a href="${escapeHtml(item.href)}" target="_blank" rel="noopener noreferrer"
                               class="group flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-[#faf9f5] hover:bg-[#edf7f5] border border-[#e6e3da] hover:border-[#6ab9ac] text-xs text-slate-700 hover:text-teal-800 transition">
                                <span class="truncate font-medium">${escapeHtml(item.title)}</span>
                                <i class="ph-bold ph-arrow-square-out shrink-0 text-slate-400 group-hover:text-teal-700"></i>
                            </a>
                        `).join("")}
                    </div>`
                }
            </div>
        </details>
    `;
}

async function loadBrochuresFromDb() {
    if (!appState.supabase) return;
    const { data, error } = await appState.supabase
        .from("brochures")
        .select("id, academic_year, channel, category, school_name, department_name, quota, min_standard, qualification_tags, requirements_detail, historical_notes, official_url, is_official")
        .order("academic_year", { ascending: false })
        .order("id", { ascending: true });

    if (error) {
        console.error("loadBrochuresFromDb error:", error);
        showToast(`讀取簡章資料表失敗：${error.message}`, "warning");
        return;
    }
    appState.brochures = Array.isArray(data) ? data : [];
    renderBrochures();
}

function resetBrochureFilters() {
    document.getElementById("brochure-search").value = "";
    document.getElementById("filter-year").value = "all";
    document.getElementById("filter-channel").value = "all";
    document.getElementById("filter-category").value = "all";
    document.getElementById("filter-sort").value = "year_desc";
    appState.brochurePage = 1;
    renderBrochures();
}

function onBrochureFilterChange() {
    appState.brochurePage = 1;
    renderBrochures();
}

function setBrochureYearPill(yearVal) {
    const sel = document.getElementById("filter-year");
    if (sel) sel.value = yearVal;
    appState.brochurePage = 1;
    renderBrochures();
}

function goToBrochurePage(pageNum) {
    appState.brochurePage = Math.max(1, Number(pageNum) || 1);
    renderBrochures();
    const listTop = document.getElementById("brochure-list-container");
    if (listTop) {
        listTop.scrollIntoView({ behavior: "smooth", block: "start" });
    }
}

function enableDemoBrochuresPreview() {
    const toggle = document.getElementById("toggle-demo-brochures");
    if (toggle) {
        toggle.checked = true;
        appState.brochurePage = 1;
        renderBrochures();
    }
}

const SEARCH_ALIAS_RULES = [
    ["臺科大", "臺灣科技大學"],
    ["臺科", "臺灣科技大學"],
    ["北科大", "臺北科技大學"],
    ["北科", "臺北科技大學"],
    ["北商大", "臺北商業大學"],
    ["北商", "臺北商業大學"],
    ["雲科大", "雲林科技大學"],
    ["雲科", "雲林科技大學"],
    ["高科大", "高雄科技大學"],
    ["高科", "高雄科技大學"],
    ["中科大", "臺中科技大學"],
    ["中科", "臺中科技大學"],
    ["清大", "清華大學"],
    ["陽明交大", "陽明交通大學"],
    ["交大", "交通大學"],
    ["成大", "成功大學"],
    ["資管", "資訊管理"],
    ["資工", "資訊工程"],
    ["電機", "電機工程"],
    ["企管", "企業管理"]
];

function normalizeSearchText(str) {
    return String(str ?? "")
        .replace(/台/g, "臺")
        .toLowerCase()
        .replace(/\s+/g, "");
}

function expandSearchKeywords(rawKeyword) {
    const base = normalizeSearchText(rawKeyword);
    if (!base) return [];
    const variants = new Set([base]);
    for (const [alias, full] of SEARCH_ALIAS_RULES) {
        const normAlias = normalizeSearchText(alias);
        const normFull = normalizeSearchText(full);
        if (base.includes(normAlias)) {
            variants.add(base.replace(normAlias, normFull));
        }
    }
    return Array.from(variants);
}

function matchesSmartSearch(haystackParts, rawKeyword) {
    const variants = expandSearchKeywords(rawKeyword);
    if (variants.length === 0) return true;
    const normalizedHaystack = normalizeSearchText(haystackParts.join(" "));
    return variants.some(v => normalizedHaystack.includes(v));
}

function syncDynamicFilterOptions(sourceRows) {
    const yearSelect = document.getElementById("filter-year");
    const channelSelect = document.getElementById("filter-channel");
    const categorySelect = document.getElementById("filter-category");
    if (!yearSelect || !channelSelect || !categorySelect) return;

    const syncSelect = (selectEl, defaultValues, dynamicValues, labelFn) => {
        const currentVal = selectEl.value;
        const merged = Array.from(new Set([...defaultValues, ...dynamicValues].filter(Boolean)));
        if (selectEl.id === "filter-year") {
            merged.sort((a, b) => Number(b) - Number(a));
        }
        const firstOption = selectEl.options[0];
        const firstVal = firstOption ? firstOption.value : "all";
        const firstText = firstOption ? firstOption.textContent : "全部";

        selectEl.innerHTML = `<option value="${escapeHtml(firstVal)}">${escapeHtml(firstText)}</option>` +
            merged.map(v => `<option value="${escapeHtml(v)}">${escapeHtml(labelFn ? labelFn(v) : v)}</option>`).join("");

        if (currentVal && (currentVal === firstVal || merged.includes(currentVal))) {
            selectEl.value = currentVal;
        }
    };

    syncSelect(
        yearSelect,
        ["116", "115", "114", "113"],
        sourceRows.map(r => String(r.academic_year || "")),
        v => `${v} 學年度`
    );
    syncSelect(
        channelSelect,
        ["四技二專聯合招生", "大學單獨招生"],
        sourceRows.map(r => r.channel)
    );
    syncSelect(
        categorySelect,
        ["資訊與資管類", "商管類", "電機電子類"],
        sourceRows.map(r => r.category)
    );
}

function renderBrochures() {
    const { rows: sourceRows, isDemoFallback, sourceType } = getActiveBrochures();
    syncDynamicFilterOptions(sourceRows);

    const keyword = document.getElementById("brochure-search").value.trim();
    const yearFilter = document.getElementById("filter-year").value;
    const channelFilter = document.getElementById("filter-channel").value;
    const categoryFilter = document.getElementById("filter-category").value;
    const sortMode = document.getElementById("filter-sort").value;

    document.querySelectorAll(".year-pill").forEach(btn => {
        const active = btn.dataset.yearPill === yearFilter;
        btn.className = active
            ? "year-pill px-3 py-1.5 rounded-full text-xs font-semibold bg-teal-700 text-white shrink-0 shadow-xs transition"
            : "year-pill px-3 py-1.5 rounded-full text-xs font-semibold bg-[#f1efe9] text-slate-600 hover:bg-[#e6e3da] shrink-0 transition";
    });

    const demoWrap = document.getElementById("demo-toggle-wrapper");
    if (demoWrap) {
        demoWrap.classList.toggle("hidden", sourceType === "supabase" || sourceType === "official_json");
    }

    const modeEl = document.getElementById("stat-data-mode");
    const pillEl = document.getElementById("brochure-source-pill");
    if (isDemoFallback) {
        modeEl.textContent = "模擬樣本";
        modeEl.className = "text-xs sm:text-sm font-bold text-amber-200 mt-1.5 sm:mt-2 truncate";
        pillEl.className = "inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-400/20 text-amber-100 border border-amber-300/30 text-xs font-semibold backdrop-blur-sm";
        pillEl.innerHTML = `<i class="ph-fill ph-flask"></i> 目前顯示介面預覽模擬樣本（非官方簡章）`;
    } else if (sourceType === "official_json") {
        modeEl.textContent = "JCTV 官方";
        modeEl.className = "text-xs sm:text-sm font-bold text-emerald-200 mt-1.5 sm:mt-2 truncate";
        pillEl.className = "inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-400/20 text-emerald-100 border border-emerald-300/30 text-xs font-semibold backdrop-blur-sm";
        pillEl.innerHTML = `<i class="ph-fill ph-seal-check text-emerald-300"></i> 已核實官方簡章 · JCTV 113～116 學年度（共 ${sourceRows.length.toLocaleString()} 筆）`;
    } else {
        modeEl.textContent = appState.supabaseConfigured ? "Supabase" : "待載入";
        modeEl.className = "text-xs sm:text-sm font-bold text-emerald-200 mt-1.5 sm:mt-2 truncate";
        pillEl.className = "inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/12 text-teal-50 border border-white/15 text-xs font-semibold backdrop-blur-sm";
        pillEl.innerHTML = `<i class="ph-fill ph-database"></i> 資料庫即時查詢（public.brochures）`;
    }

    const filtered = sourceRows.filter(item => {
        const tags = Array.isArray(item.qualification_tags) ? item.qualification_tags : [];
        const matchKeyword = matchesSmartSearch(
            [item.school_name, item.department_name, item.category, item.channel, item.requirements_detail || "", ...tags],
            keyword
        );
        const matchYear = yearFilter === "all" || String(item.academic_year) === yearFilter;
        const matchChannel = channelFilter === "all" || item.channel === channelFilter;
        const matchCategory = categoryFilter === "all" || item.category === categoryFilter;
        return matchKeyword && matchYear && matchChannel && matchCategory;
    });

    if (sortMode === "quota_desc") {
        filtered.sort((a, b) => (b.quota || 0) - (a.quota || 0));
    } else if (sortMode === "school_asc") {
        filtered.sort((a, b) => a.school_name.localeCompare(b.school_name, "zh-Hant"));
    } else {
        filtered.sort((a, b) => (b.academic_year || 0) - (a.academic_year || 0));
    }

    document.getElementById("stat-dept-count").textContent = filtered.length.toLocaleString();
    const container = document.getElementById("brochure-list-container");
    const pager = document.getElementById("brochure-pagination-bar");

    if (sourceRows.length === 0) {
        if (pager) pager.classList.add("hidden");
        container.innerHTML = `
            <div class="bg-white rounded-3xl p-10 border border-slate-200/90 shadow-xs text-center space-y-4">
                <div class="w-14 h-14 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                    <i class="ph-duotone ph-database text-3xl"></i>
                </div>
                <div class="space-y-1.5">
                    <h3 class="font-bold text-slate-800 text-base">目前尚未載入正式簡章</h3>
                    <p class="text-xs text-slate-500 max-w-lg mx-auto leading-relaxed">
                        為確保資訊真實，本平台不會把假資料偽裝成官方簡章。你可以點上方官方連結查閱，或先開啟模擬樣本體驗介面。
                    </p>
                </div>
                <button onclick="enableDemoBrochuresPreview()" class="px-4 py-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-semibold transition inline-flex items-center gap-1.5">
                    <i class="ph-bold ph-flask"></i> 先載入介面預覽模擬樣本（非官方）
                </button>
            </div>
        `;
        return;
    }

    if (filtered.length === 0) {
        if (pager) pager.classList.add("hidden");
        container.innerHTML = `
            <div class="bg-white rounded-3xl p-10 border border-slate-200/90 text-center space-y-2">
                <i class="ph-duotone ph-magnifying-glass text-4xl text-slate-300"></i>
                <h3 class="font-bold text-slate-700">找不到符合條件的簡章</h3>
                <p class="text-xs text-slate-500">請嘗試放寬學年度、學群或搜尋關鍵字。</p>
            </div>
        `;
        return;
    }

    const totalPages = Math.max(1, Math.ceil(filtered.length / appState.brochurePageSize));
    if (appState.brochurePage > totalPages) appState.brochurePage = totalPages;
    const startIdx = (appState.brochurePage - 1) * appState.brochurePageSize;
    const pageRows = filtered.slice(startIdx, startIdx + appState.brochurePageSize);

    container.innerHTML = pageRows.map(item => {
        const tags = Array.isArray(item.qualification_tags) ? item.qualification_tags : [];
        const saved = typeof isBookmarked === "function" && isBookmarked(item.id);
        const badgeHtml = item.is_demo
            ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 text-[11px] font-semibold">模擬樣本（非官方）</span>`
            : item.is_official
                ? `<span class="inline-flex items-center gap-1 text-emerald-700 font-semibold"><i class="ph-fill ph-seal-check text-xs"></i>官方</span>`
                : `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-200 text-slate-700 text-[11px] font-semibold">草稿</span>`;

        return `
            <article class="card-hover bg-white rounded-2xl p-4 sm:p-5 border border-slate-200/90 hover:border-teal-600/45 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3.5 sm:gap-5">
                <div class="space-y-2 flex-grow min-w-0">
                    <div class="flex items-start justify-between gap-3">
                        <div class="min-w-0">
                            <h3 class="text-[16px] sm:text-[17px] font-extrabold text-slate-900 leading-snug tracking-tight">
                                ${escapeHtml(item.school_name)} <span class="text-teal-700">${escapeHtml(item.department_name)}</span>
                            </h3>
                            <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 mt-1">
                                <span class="font-semibold text-teal-800 tabular-nums">${escapeHtml(item.academic_year)} 學年度</span>
                                <span aria-hidden="true" class="text-slate-300">·</span>
                                <span class="font-medium text-slate-700">${escapeHtml(item.category)}</span>
                                <span aria-hidden="true" class="text-slate-300">·</span>
                                <span>${escapeHtml(item.channel)}</span>
                                <span aria-hidden="true" class="text-slate-300">·</span>
                                ${badgeHtml}
                            </div>
                        </div>
                        <div class="shrink-0 px-2.5 py-1 rounded-xl bg-[#fef7ec] border border-amber-200/80 text-right">
                            <div class="text-[10px] text-amber-800/80 leading-none">名額</div>
                            <div class="text-sm font-extrabold text-amber-900 tabular-nums leading-tight mt-0.5">${escapeHtml(item.quota)} 名</div>
                        </div>
                    </div>

                    <p class="text-xs sm:text-sm text-slate-600 leading-relaxed max-w-[70ch]">
                        <span class="font-semibold text-slate-700">甄審項目：</span>${escapeHtml(item.min_standard || "詳見官方簡章")}
                    </p>

                    ${tags.length > 0 ? `
                        <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
                            ${tags.slice(0, 5).map(tag => `
                                <span class="inline-flex items-center px-2.5 py-0.5 rounded-lg text-[11px] font-medium bg-[#f6f5f0] text-slate-700 border border-[#e6e3da]">
                                    ${escapeHtml(tag)}
                                </span>
                            `).join("")}
                        </div>
                    ` : ""}
                </div>

                <div class="grid grid-cols-2 lg:flex lg:flex-col items-stretch lg:items-end justify-end gap-2 shrink-0 border-t lg:border-t-0 pt-3 lg:pt-0 border-[#e6e3da]">
                    <button onclick="toggleBookmarkById('${escapeHtml(String(item.id))}')" class="min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold border transition flex items-center justify-center gap-1.5 ${
                        saved
                            ? "bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100"
                            : "bg-white border-slate-200 text-slate-700 hover:border-amber-300 hover:text-amber-800"
                    }">
                        <i class="${saved ? "ph-fill text-amber-500" : "ph"} ph-star text-sm"></i>
                        <span>${saved ? "已收藏志願" : "加入志願"}</span>
                    </button>
                    <button onclick="openBrochureModal('${escapeHtml(String(item.id))}')" class="min-h-[40px] px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold shadow-xs transition flex items-center justify-center gap-1.5">
                        <i class="ph-bold ph-file-text text-base"></i> 檢視簡章
                    </button>
                </div>
            </article>
        `;
    }).join("");

    if (pager) {
        if (totalPages > 1) {
            const endIdx = Math.min(startIdx + appState.brochurePageSize, filtered.length);
            pager.classList.remove("hidden");
            pager.innerHTML = `
                <div class="text-slate-500 font-medium">
                    顯示第 <strong>${startIdx + 1}–${endIdx}</strong> 筆，共 <strong>${filtered.length.toLocaleString()}</strong> 筆（第 ${appState.brochurePage} / ${totalPages} 頁）
                </div>
                <div class="flex items-center gap-1.5">
                    <button ${appState.brochurePage <= 1 ? "disabled" : ""} onclick="goToBrochurePage(${appState.brochurePage - 1})"
                        class="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed font-semibold text-slate-700 transition">
                        上一頁
                    </button>
                    <button ${appState.brochurePage >= totalPages ? "disabled" : ""} onclick="goToBrochurePage(${appState.brochurePage + 1})"
                        class="px-3 py-1.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-40 disabled:cursor-not-allowed font-semibold text-white transition">
                        下一頁
                    </button>
                </div>
            `;
        } else {
            pager.classList.add("hidden");
        }
    }
}

function openBrochureModal(idStr) {
    const { rows } = getActiveBrochures();
    const item = rows.find(d => String(d.id) === String(idStr));
    if (!item) return;

    const saved = typeof isBookmarked === "function" && isBookmarked(item.id);
    document.getElementById("modal-dept-year").textContent = `${item.is_demo ? "模擬樣本 · " : ""}${item.academic_year} 學年度 · ${item.channel}`;
    document.getElementById("modal-dept-title").textContent = `${item.school_name} ${item.department_name}`;
    document.getElementById("modal-dept-body").innerHTML = `
        ${item.is_demo || !item.is_official ? `
            <div class="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
                <strong>注意：</strong>此筆資料尚未標記為官方核實簡章（${item.is_demo ? "介面預覽模擬樣本" : "資料庫草稿"}），實際規定請以各校正式簡章為準。
            </div>
        ` : ""}
        <div class="grid grid-cols-2 gap-3">
            <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                <div class="text-xs text-slate-500">招生名額</div>
                <div class="text-lg font-bold text-indigo-600 mt-0.5">${escapeHtml(item.quota)} 名</div>
            </div>
            <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                <div class="text-xs text-slate-500">所屬學群</div>
                <div class="text-base font-bold text-slate-800 mt-1">${escapeHtml(item.category)}</div>
            </div>
        </div>
        <div class="space-y-1.5">
            <h4 class="font-bold text-slate-800">甄審項目與錄取標準</h4>
            <div class="p-3.5 rounded-xl bg-indigo-50/60 border border-indigo-100 text-slate-700 leading-relaxed">${escapeHtml(item.min_standard || "尚未填寫")}</div>
        </div>
        <div class="space-y-1.5">
            <h4 class="font-bold text-slate-800">報考資格條件</h4>
            <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 whitespace-pre-line leading-relaxed">${escapeHtml(item.requirements_detail || "尚未填寫")}</div>
        </div>
        <div class="space-y-1.5">
            <h4 class="font-bold text-slate-800">歷年備註</h4>
            <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-600 leading-relaxed">${escapeHtml(item.historical_notes || "無")}</div>
        </div>
        <div class="pt-1 flex flex-wrap justify-end gap-2">
            <button onclick="toggleBookmarkById('${escapeHtml(String(item.id))}'); openBrochureModal('${escapeHtml(String(item.id))}');" class="px-4 py-2 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 ${
                saved ? "bg-amber-50 border-amber-300 text-amber-800" : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
            }">
                <i class="${saved ? "ph-fill text-amber-500" : "ph"} ph-star"></i> ${saved ? "已收藏於志願清單" : "加入目標志願"}
            </button>
            ${item.official_url ? `
                <a href="${escapeHtml(item.official_url)}" target="_blank" rel="noopener noreferrer" class="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold inline-flex items-center gap-1.5">
                    前往官方簡章連結 <i class="ph-bold ph-arrow-square-out"></i>
                </a>
            ` : ""}
        </div>
    `;
    document.getElementById("brochure-detail-modal").classList.remove("hidden");
}

function closeBrochureModal() {
    document.getElementById("brochure-detail-modal").classList.add("hidden");
}

// =====================================================================
// 模組 2: 智慧資格比對（快速背景範本 + 缺口分析 + 進度條 + 收藏）
// =====================================================================
function applyMatcherPreset(presetKey) {
    const presets = {
        tech_coder: ["全國技藝競賽前3名", "乙級技術士證照", "開源或系統作品集"],
        biz_cert: ["全國技藝競賽優勝", "乙級技術士證照", "多益 TOEIC 750分以上", "全國專題實作競賽"],
        apcs_student: ["APCS 5級分以上", "資訊安全或程式競賽", "開源或系統作品集"]
    };
    const values = presets[presetKey] || [];
    document.querySelectorAll('input[name="qual"]').forEach(cb => {
        cb.checked = values.includes(cb.value);
    });
    updateMatcherCount();
    runEligibilityMatch();
}

function updateMatcherCount() {
    const count = document.querySelectorAll('input[name="qual"]:checked').length;
    const label = document.getElementById("matcher-submit-label");
    if (label) {
        label.textContent = count > 0 ? `開始比對符合的校系（已勾選 ${count} 項）` : "開始比對符合的校系";
    }
}

function resetMatcher() {
    document.querySelectorAll('input[name="qual"]').forEach(cb => {
        cb.checked = false;
    });
    updateMatcherCount();
    document.getElementById("matcher-result-area").innerHTML = `
        <div class="bg-white rounded-2xl p-10 border border-slate-200/90 shadow-xs text-center space-y-3">
            <div class="w-16 h-16 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto">
                <i class="ph-duotone ph-list-checks text-3xl"></i>
            </div>
            <h3 class="text-lg font-bold text-slate-900">已清除條件</h3>
            <p class="text-sm text-slate-500">請重新勾選競賽、證照或檢定條件。</p>
        </div>
    `;
}

function runEligibilityMatch() {
    const checkedValues = Array.from(document.querySelectorAll('input[name="qual"]:checked')).map(cb => cb.value);
    if (checkedValues.length === 0) {
        showToast("請至少勾選一項資格條件再進行比對。", "warning");
        return;
    }

    const { rows: sourceRows, isDemoFallback } = getActiveBrochures();
    const resultArea = document.getElementById("matcher-result-area");

    if (sourceRows.length === 0) {
        resultArea.innerHTML = `
            <div class="bg-white rounded-2xl p-10 border border-slate-200/90 shadow-xs text-center space-y-4">
                <i class="ph-duotone ph-database text-4xl text-slate-300"></i>
                <h3 class="text-lg font-bold text-slate-900">目前資料庫尚無簡章可供比對</h3>
                <p class="text-sm text-slate-500 max-w-md mx-auto">你可以先開啟介面預覽模擬樣本測試資格比對、缺口分析與志願收藏流程。</p>
                <button onclick="enableDemoBrochuresPreview(); runEligibilityMatch();" class="px-4 py-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-semibold transition inline-flex items-center gap-1.5">
                    <i class="ph-bold ph-flask"></i> 用模擬樣本預覽比對結果（非官方）
                </button>
            </div>
        `;
        return;
    }

    const scoredDepts = sourceRows.map(dept => {
        const tags = Array.isArray(dept.qualification_tags) ? dept.qualification_tags : [];
        const matchedTags = tags.filter(tag => checkedValues.includes(tag));
        if (
            checkedValues.includes("全國技藝競賽前3名") &&
            tags.includes("全國技藝競賽優勝") &&
            !matchedTags.includes("全國技藝競賽優勝")
        ) {
            matchedTags.push("全國技藝競賽優勝");
        }
        const missingTags = tags.filter(tag => !matchedTags.includes(tag));
        const matchScore = matchedTags.length > 0
            ? Math.min(100, Math.round(55 + (matchedTags.length / Math.max(tags.length, 1)) * 45))
            : 0;
        return { ...dept, matchedTags, missingTags, matchScore };
    })
        .filter(d => d.matchedTags.length > 0)
        .sort((a, b) => b.matchScore - a.matchScore);

    if (scoredDepts.length === 0) {
        resultArea.innerHTML = `
            <div class="bg-white rounded-2xl p-10 border border-slate-200/90 shadow-xs text-center space-y-3">
                <i class="ph-duotone ph-warning-circle text-4xl text-amber-500"></i>
                <h3 class="text-lg font-bold text-slate-900">未命中符合之校系條件</h3>
                <p class="text-sm text-slate-500">建議補充勾選專題競賽、技術士證照或作品集項目再試。</p>
            </div>
        `;
        return;
    }

    const visibleScored = scoredDepts.slice(0, appState.matcherLimit);
    resultArea.innerHTML = `
        <div class="${isDemoFallback ? "bg-amber-50 border-amber-200 text-amber-900" : "bg-emerald-50 border-emerald-200 text-emerald-900"} border rounded-2xl p-4 text-xs flex items-center justify-between gap-2 flex-wrap">
            <div class="flex items-center gap-2">
                <i class="ph-fill ${isDemoFallback ? "ph-warning text-amber-600" : "ph-check-circle text-emerald-600"} text-base shrink-0"></i>
                <span>${isDemoFallback
                    ? `以下為<strong>開發模擬樣本</strong>比對結果（共 ${scoredDepts.length} 筆），僅供介面預覽。`
                    : `比對完成，共命中 <strong>${scoredDepts.length.toLocaleString()}</strong> 個官方校系（目前顯示前 ${visibleScored.length} 筆最高契合度）。`
                }</span>
            </div>
        </div>
        <div class="space-y-3.5">
            ${visibleScored.map(dept => {
                const saved = typeof isBookmarked === "function" && isBookmarked(dept.id);
                return `
                <div class="card-hover bg-white rounded-2xl p-5 border border-slate-200/90 hover:border-indigo-300 shadow-xs space-y-3.5">
                    <div class="flex items-start justify-between gap-3">
                        <div>
                            <div class="flex flex-wrap items-center gap-2">
                                <span class="px-2.5 py-0.5 rounded-full text-xs font-bold ${dept.is_demo ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-700"}">
                                    ${dept.is_demo ? "模擬樣本（非官方）" : "資料庫簡章"}
                                </span>
                                <span class="text-xs text-slate-500">${escapeHtml(dept.academic_year)}學年度 · 名額 ${escapeHtml(dept.quota)} 名</span>
                            </div>
                            <h4 class="text-lg font-bold text-slate-900 mt-1.5">
                                ${escapeHtml(dept.school_name)} <span class="text-indigo-600">${escapeHtml(dept.department_name)}</span>
                            </h4>
                        </div>
                        <div class="text-right shrink-0">
                            <div class="text-[11px] text-slate-400">條件契合度</div>
                            <div class="text-xl font-extrabold text-indigo-600">${dept.matchScore}%</div>
                        </div>
                    </div>

                    <div class="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div class="h-full bg-gradient-to-r from-indigo-500 to-emerald-500 rounded-full" style="width: ${dept.matchScore}%"></div>
                    </div>

                    <div class="space-y-2 text-xs">
                        <div class="flex flex-wrap items-center gap-1.5">
                            <span class="font-semibold text-emerald-700 mr-1">已符合：</span>
                            ${dept.matchedTags.map(t => `
                                <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-emerald-100/80 text-emerald-800 font-semibold">
                                    <i class="ph-bold ph-check"></i> ${escapeHtml(t)}
                                </span>
                            `).join("")}
                        </div>
                        ${dept.missingTags.length > 0 ? `
                            <div class="flex flex-wrap items-center gap-1.5">
                                <span class="font-semibold text-slate-500 mr-1">可補強加分：</span>
                                ${dept.missingTags.map(t => `
                                    <span class="inline-flex items-center px-2 py-0.5 rounded-lg bg-slate-100 text-slate-600">
                                        + ${escapeHtml(t)}
                                    </span>
                                `).join("")}
                            </div>
                        ` : ""}
                    </div>

                    <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                        <span class="text-xs text-slate-500">${escapeHtml(dept.min_standard || "")}</span>
                        <div class="flex items-center gap-2">
                            <button onclick="toggleBookmarkById('${escapeHtml(String(dept.id))}'); runEligibilityMatch();" class="px-3 py-1.5 rounded-lg border text-xs font-semibold transition flex items-center gap-1 ${
                                saved ? "bg-amber-50 border-amber-300 text-amber-800" : "bg-white border-slate-200 text-slate-700 hover:border-amber-300"
                            }">
                                <i class="${saved ? "ph-fill text-amber-500" : "ph"} ph-star"></i> ${saved ? "已收藏" : "加入志願"}
                            </button>
                            <button onclick="openBrochureModal('${escapeHtml(String(dept.id))}')" class="text-xs font-semibold text-indigo-600 hover:text-indigo-800 px-2 py-1.5">
                                檢視詳情 →
                            </button>
                        </div>
                    </div>
                </div>
            `;
            }).join("")}
        </div>
    `;
}

// =====================================================================
// 模組 3: 交叉查榜（嚴格受 Supabase RLS 保護 + 重榜統計摘要）
// =====================================================================
function updateCrossStepper(stage) {
    const s1 = document.getElementById("step-card-1");
    const s2 = document.getElementById("step-card-2");
    const s3 = document.getElementById("step-card-3");
    if (!s1 || !s2 || !s3) return;

    const base = "p-4 rounded-2xl border space-y-1 transition ";
    const doneStyle = base + "border-emerald-200 bg-emerald-50/70";
    const activeStyle = base + "border-indigo-300 bg-indigo-50/70 ring-1 ring-indigo-200";
    const warnStyle = base + "border-rose-200 bg-rose-50/70";
    const idleStyle = base + "border-slate-200 bg-slate-50/70";

    if (stage === "guest") {
        s1.className = activeStyle;
        s2.className = idleStyle;
        s3.className = idleStyle;
    } else if (stage === "need_upload") {
        s1.className = doneStyle;
        s2.className = activeStyle;
        s3.className = idleStyle;
    } else if (stage === "pending_review") {
        s1.className = doneStyle;
        s2.className = doneStyle;
        s3.className = activeStyle;
    } else if (stage === "rejected") {
        s1.className = doneStyle;
        s2.className = warnStyle;
        s3.className = idleStyle;
    }
}

function updateCrossAccessControl() {
    const lockGate = document.getElementById("cross-lock-gate");
    const unlockedContent = document.getElementById("cross-unlocked-content");
    const lockBadge = document.getElementById("cross-lock-badge");
    const lockReason = document.getElementById("cross-lock-reason");
    const rejectionBox = document.getElementById("cross-rejection-box");
    const actionBtn = document.getElementById("cross-lock-action-btn");
    const grid = document.getElementById("cross-results-grid");

    if (canAccessCrossLookup()) {
        lockGate.classList.add("hidden");
        unlockedContent.classList.remove("hidden");
        renderCrossResults();
        return;
    }

    lockGate.classList.remove("hidden");
    unlockedContent.classList.add("hidden");
    if (grid) grid.innerHTML = "";
    rejectionBox.classList.add("hidden");

    if (!appState.user || !appState.profile) {
        lockBadge.textContent = "目前狀態：未登入（guest）";
        lockReason.textContent = "請先使用 Google 或任意個人電子信箱登入，再上傳學生證完成人工審核即可解鎖交叉查榜。";
        actionBtn.innerHTML = `<i class="ph-bold ph-sign-in text-base"></i><span>立即登入 / 註冊帳號</span>`;
        updateCrossStepper("guest");
    } else if (appState.profile.verification_status === "pending") {
        const hasSubmitted = appState.myVerifications.length > 0;
        lockBadge.textContent = hasSubmitted ? "目前狀態：pending（等待管理員審核）" : "目前狀態：已登入（尚未上傳學生證）";
        lockReason.textContent = hasSubmitted
            ? "你已送出學生證驗證申請，目前正等待管理員人工核對。審核通過後即可立即解鎖交叉查榜。"
            : "你已完成帳號登入！再補交一張學生證照片並通過人工審核，即可解鎖交叉查榜功能。";
        actionBtn.innerHTML = `<i class="ph-bold ph-identification-card text-base"></i><span>${hasSubmitted ? "查看送審紀錄 / 重新上傳" : "前往上傳學生證驗證"}</span>`;
        updateCrossStepper(hasSubmitted ? "pending_review" : "need_upload");
    } else if (appState.profile.verification_status === "rejected") {
        lockBadge.textContent = "目前狀態：rejected（驗證未通過，需補件）";
        lockReason.textContent = "你的學生證驗證申請已被退回，請重新上傳清晰的學生證照片送審。";
        actionBtn.innerHTML = `<i class="ph-bold ph-upload-simple text-base"></i><span>重新補交學生證</span>`;
        if (appState.profile.rejection_reason) {
            rejectionBox.textContent = `管理員退回原因：${appState.profile.rejection_reason}`;
            rejectionBox.classList.remove("hidden");
        }
        updateCrossStepper("rejected");
    }
}

async function loadCrossAdmissions() {
    if (!appState.supabase || !canAccessCrossLookup()) {
        appState.crossAdmissions = [];
        renderCrossResults();
        return;
    }

    const { data, error } = await appState.supabase
        .from("cross_admissions")
        .select("id, academic_year, masked_name, exam_number, school_name, department_name, admission_type, rank_label, rank_order, is_official")
        .order("academic_year", { ascending: false })
        .order("masked_name", { ascending: true })
        .order("rank_order", { ascending: true });

    if (error) {
        console.error("loadCrossAdmissions error:", error);
        showToast(`查詢交叉查榜失敗：${error.message}`, "warning");
        appState.crossAdmissions = [];
        renderCrossResults();
        return;
    }

    appState.crossAdmissions = Array.isArray(data) ? data : [];
    renderCrossResults();
}

function renderCrossResults() {
    const grid = document.getElementById("cross-results-grid");
    if (!grid) return;

    if (!canAccessCrossLookup()) {
        grid.innerHTML = "";
        return;
    }

    const query = document.getElementById("cross-search-input").value.trim().toLowerCase();
    const yearFilter = document.getElementById("cross-year-filter").value;

    const groupedMap = new Map();
    for (const row of appState.crossAdmissions) {
        if (yearFilter !== "all" && String(row.academic_year) !== yearFilter) {
            continue;
        }
        const key = `${row.academic_year}::${row.masked_name}::${row.exam_number || ""}`;
        if (!groupedMap.has(key)) {
            groupedMap.set(key, {
                academic_year: row.academic_year,
                masked_name: row.masked_name,
                exam_number: row.exam_number || "",
                is_official: Boolean(row.is_official),
                admissions: []
            });
        }
        const entry = groupedMap.get(key);
        if (!row.is_official) entry.is_official = false;
        entry.admissions.push(row);
    }

    const grouped = Array.from(groupedMap.values()).filter(person => {
        if (!query) return true;
        return (
            person.masked_name.toLowerCase().includes(query) ||
            person.exam_number.toLowerCase().includes(query) ||
            person.admissions.some(
                a => a.school_name.toLowerCase().includes(query) || a.department_name.toLowerCase().includes(query)
            )
        );
    });

    // 更新統計摘要條
    let acceptedCount = 0;
    let waitlistCount = 0;
    let multiCount = 0;
    for (const person of grouped) {
        if (person.admissions.length >= 2) multiCount += 1;
        for (const adm of person.admissions) {
            if (adm.admission_type === "正取") acceptedCount += 1;
            else waitlistCount += 1;
        }
    }
    const statPeople = document.getElementById("cross-stat-people");
    const statAcc = document.getElementById("cross-stat-accepted");
    const statWait = document.getElementById("cross-stat-waitlist");
    const statMulti = document.getElementById("cross-stat-multi");
    if (statPeople) statPeople.textContent = String(grouped.length);
    if (statAcc) statAcc.textContent = String(acceptedCount);
    if (statWait) statWait.textContent = String(waitlistCount);
    if (statMulti) statMulti.textContent = String(multiCount);

    if (appState.crossAdmissions.length === 0) {
        grid.innerHTML = `
            <div class="col-span-full bg-white rounded-3xl p-10 border border-slate-200/90 text-center space-y-2.5">
                <i class="ph-duotone ph-seal-check text-4xl text-emerald-500"></i>
                <h3 class="font-bold text-slate-800">權限驗證通過（Supabase RLS 已解鎖），目前尚無正式榜單資料</h3>
                <p class="text-xs text-slate-500 max-w-lg mx-auto">
                    系統不會將模擬假名單冒充正式榜單顯示。待正式榜單匯入 <code>public.cross_admissions</code> 後，此處即會顯示交叉查榜結果。
                </p>
            </div>
        `;
        return;
    }

    if (grouped.length === 0) {
        grid.innerHTML = `
            <div class="col-span-full bg-white rounded-3xl p-10 border border-slate-200/90 text-center space-y-2">
                <i class="ph-duotone ph-user-circle-minus text-4xl text-slate-300"></i>
                <h3 class="font-bold text-slate-700">查無符合關鍵字的榜單紀錄</h3>
                <p class="text-xs text-slate-500">請嘗試更換遮罩姓名或校系關鍵字。</p>
            </div>
        `;
        return;
    }

    grid.innerHTML = grouped.map(person => `
        <div class="card-hover bg-white rounded-2xl p-5 border border-slate-200/90 shadow-xs space-y-4">
            <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2.5">
                    <div class="w-10 h-10 rounded-full bg-indigo-100 text-indigo-700 font-bold flex items-center justify-center text-sm">
                        ${escapeHtml(person.masked_name.charAt(0) || "考")}
                    </div>
                    <div>
                        <div class="flex items-center gap-2 flex-wrap">
                            <h3 class="font-bold text-slate-900 text-base">${escapeHtml(person.masked_name)}</h3>
                            ${person.exam_number ? `<span class="text-[11px] px-2 py-0.5 rounded bg-slate-100 text-slate-500 font-mono">准考證：${escapeHtml(person.exam_number)}</span>` : ""}
                        </div>
                        <div class="text-xs text-slate-500">${escapeHtml(person.academic_year)} 學年度 · 共 ${person.admissions.length} 筆錄取紀錄</div>
                    </div>
                </div>
                <span class="text-[11px] px-2 py-0.5 rounded-full font-semibold ${person.is_official ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}">
                    ${person.is_official ? "正式榜單" : "非正式／待核實"}
                </span>
            </div>

            <div class="space-y-2">
                ${person.admissions.map(adm => `
                    <div class="flex items-center justify-between p-2.5 rounded-xl border ${adm.admission_type === "正取" ? "bg-emerald-50/50 border-emerald-200" : "bg-slate-50 border-slate-200"}">
                        <div class="text-xs sm:text-sm font-semibold text-slate-800">
                            ${escapeHtml(adm.school_name)} <span class="text-indigo-600">${escapeHtml(adm.department_name)}</span>
                        </div>
                        <span class="px-2.5 py-1 rounded-lg text-xs font-bold shrink-0 ${adm.admission_type === "正取" ? "bg-emerald-600 text-white" : "bg-amber-100 text-amber-800"}">
                            ${escapeHtml(adm.rank_label)}
                        </span>
                    </div>
                `).join("")}
            </div>
        </div>
    `).join("");
}

// =====================================================================
// 模組 4: Supabase Auth（Google OAuth / 任意 Email 註冊登入）+ 學生證上傳
// =====================================================================
function openAuthModal() {
    showAuthFeedback("");
    document.getElementById("auth-modal").classList.remove("hidden");
    updateAuthUI();
    if (appState.user) {
        loadMyVerifications();
    }
}

function closeAuthModal() {
    document.getElementById("auth-modal").classList.add("hidden");
}

function switchAuthTab(tab) {
    showAuthFeedback("");
    const regForm = document.getElementById("register-form");
    const loginForm = document.getElementById("login-form");
    const regBtn = document.getElementById("auth-tab-register");
    const loginBtn = document.getElementById("auth-tab-login");

    if (tab === "register") {
        regForm.classList.remove("hidden");
        loginForm.classList.add("hidden");
        regBtn.className = "py-2 rounded-lg bg-white text-indigo-600 shadow-xs transition";
        loginBtn.className = "py-2 rounded-lg text-slate-600 hover:text-slate-900 transition";
    } else {
        regForm.classList.add("hidden");
        loginForm.classList.remove("hidden");
        loginBtn.className = "py-2 rounded-lg bg-white text-indigo-600 shadow-xs transition";
        regBtn.className = "py-2 rounded-lg text-slate-600 hover:text-slate-900 transition";
    }
}

async function handleGoogleLogin() {
    if (!appState.supabase) {
        showAuthFeedback("尚未連線 Supabase，請確認根目錄 .env 已設定完成。", "warning");
        return;
    }

    showAuthFeedback("");
    const btn = document.getElementById("google-login-btn");
    btn.disabled = true;

    try {
        const { error } = await appState.supabase.auth.signInWithOAuth({
            provider: "google",
            options: {
                redirectTo: window.location.origin
            }
        });
        if (error) {
            const friendly = translateAuthError(error.message);
            showAuthFeedback(friendly, "warning");
            showToast(friendly, "warning");
        }
    } finally {
        btn.disabled = false;
    }
}

async function handleSupabaseLogin(event) {
    event.preventDefault();
    if (!appState.supabase) {
        showAuthFeedback("尚未連線 Supabase，請檢查 .env 設定。", "warning");
        return;
    }

    showAuthFeedback("");
    const email = document.getElementById("login-email").value.trim();
    const password = document.getElementById("login-password").value;
    const btn = document.getElementById("login-submit-btn");
    btn.disabled = true;
    btn.textContent = "登入中...";

    try {
        const { data, error } = await appState.supabase.auth.signInWithPassword({ email, password });
        if (error) {
            const friendly = translateAuthError(error.message);
            showAuthFeedback(friendly, "error");
            showToast("登入未成功，請查看視窗內提示說明。", "warning");
            return;
        }
        appState.user = data.user;
        await syncCurrentUserState();
        showToast("登入成功！", "success");
        closeAuthModal();
    } finally {
        btn.disabled = false;
        btn.textContent = "Email 登入";
    }
}

async function handleSupabaseRegister(event) {
    event.preventDefault();
    if (!appState.supabase) {
        showAuthFeedback("尚未連線 Supabase，請檢查 .env 設定。", "warning");
        return;
    }

    showAuthFeedback("");
    const fullName = document.getElementById("reg-name").value.trim();
    const email = document.getElementById("reg-email").value.trim();
    const password = document.getElementById("reg-password").value;
    const btn = document.getElementById("register-submit-btn");
    btn.disabled = true;
    btn.textContent = "建立帳號中...";

    try {
        const { data, error } = await appState.supabase.auth.signUp({
            email,
            password,
            options: {
                data: { full_name: fullName }
            }
        });
        if (error) {
            const friendly = translateAuthError(error.message);
            showAuthFeedback(friendly, "error");
            return;
        }
        if (data.session) {
            appState.user = data.user;
            await syncCurrentUserState();
            showAuthFeedback("帳號建立並登入成功！一般功能已可直接使用；若要解鎖交叉查榜，可在下方補交學生證。", "success");
            showToast("註冊並登入成功！", "success");
        } else {
            switchAuthTab("login");
            showAuthFeedback("註冊成功！Supabase 已寄出驗證信，請先到信箱點擊驗證連結後再登入（本機測試也可到 Supabase → Authentication → Sign In / Providers → Email 關閉 Confirm email）。", "info");
            showToast("註冊成功，請先驗證信箱或關閉 Confirm email。", "info");
        }
    } finally {
        btn.disabled = false;
        btn.textContent = "建立新帳號";
    }
}

async function handleLogout() {
    if (!appState.supabase) return;
    await appState.supabase.auth.signOut();
    appState.user = null;
    appState.profile = null;
    appState.crossAdmissions = [];
    appState.adminQueue = [];
    appState.myVerifications = [];
    updateAuthUI();
    updateCrossAccessControl();
    updateAdminAccessControl();
    closeAuthModal();
    showToast("已安全登出。", "info");
}

function handleFileSelect(event) {
    const file = event.target.files[0];
    const label = document.getElementById("upload-filename");
    if (!file) {
        label.textContent = "點擊選擇學生證照片";
        return;
    }
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
        showToast("僅支援 JPG、PNG 或 WebP 格式圖片。", "warning");
        event.target.value = "";
        label.textContent = "點擊選擇學生證照片";
        return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
        showToast("圖片大小不可超過 5MB。", "warning");
        event.target.value = "";
        label.textContent = "點擊選擇學生證照片";
        return;
    }
    label.innerHTML = `<span class="text-emerald-700 font-semibold"><i class="ph-bold ph-check-circle"></i> 已選擇：${escapeHtml(file.name)}（${(file.size / 1024 / 1024).toFixed(2)} MB）</span>`;
}

async function handleVerificationSubmit(event) {
    event.preventDefault();
    if (!appState.supabase || !appState.user) {
        showToast("請先登入後再上傳學生證。", "warning");
        return;
    }

    const schoolName = document.getElementById("verif-school").value.trim();
    const deptName = document.getElementById("verif-dept").value.trim();
    const studentNumber = document.getElementById("verif-student-number").value.trim();
    const fileInput = document.getElementById("verif-file-input");
    const file = fileInput.files[0];

    if (!file) {
        showToast("請選擇學生證圖片檔案。", "warning");
        return;
    }
    if (!ALLOWED_IMAGE_TYPES.includes(file.type) || file.size > MAX_UPLOAD_BYTES) {
        showToast("請選擇 5MB 以下的 JPG / PNG / WebP 圖片。", "warning");
        return;
    }

    const extMap = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
    const ext = extMap[file.type] || "jpg";
    const randomPart = Math.random().toString(36).slice(2, 10);
    const storagePath = `${appState.user.id}/${Date.now()}_${randomPart}.${ext}`;

    const btn = document.getElementById("verif-submit-btn");
    btn.disabled = true;
    btn.textContent = "上傳與送審中...";

    try {
        const { error: uploadError } = await appState.supabase.storage
            .from(appState.studentIdBucket)
            .upload(storagePath, file, { contentType: file.type, upsert: false });

        if (uploadError) {
            showAuthFeedback(`學生證上傳失敗：${uploadError.message}`, "error");
            return;
        }

        const { error: insertError } = await appState.supabase
            .from("student_verifications")
            .insert({
                user_id: appState.user.id,
                student_id_storage_path: storagePath,
                school_name: schoolName,
                department_name: deptName,
                student_number: studentNumber,
                status: "pending"
            });

        if (insertError) {
            showAuthFeedback(`寫入審核申請失敗：${insertError.message}`, "error");
            return;
        }

        fileInput.value = "";
        document.getElementById("upload-filename").textContent = "點擊選擇學生證照片";
        await syncCurrentUserState();
        showAuthFeedback("學生證已安全上傳至私有空間並送出人工審核（status = pending）！", "success");
        showToast("已送出學生證人工審核！", "success");
    } finally {
        btn.disabled = false;
        btn.textContent = "上傳學生證並送出人工審核";
    }
}

async function loadMyVerifications() {
    const container = document.getElementById("my-verification-history");
    if (!container || !appState.supabase || !appState.user) return;

    const { data, error } = await appState.supabase
        .from("student_verifications")
        .select("id, school_name, department_name, student_number, status, reviewer_note, created_at")
        .eq("user_id", appState.user.id)
        .order("created_at", { ascending: false })
        .limit(5);

    if (error) {
        container.innerHTML = `<div class="text-rose-600">讀取送審紀錄失敗：${escapeHtml(error.message)}</div>`;
        return;
    }

    appState.myVerifications = data || [];
    if (appState.myVerifications.length === 0) {
        container.innerHTML = `<div class="text-slate-400">尚未提交過學生證驗證申請。</div>`;
        return;
    }

    container.innerHTML = `
        <div class="font-bold text-slate-700">最近提交紀錄（最多顯示 5 筆）：</div>
        <div class="space-y-1.5">
            ${appState.myVerifications.map(item => `
                <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                    <div>
                        <div class="font-semibold text-slate-800">${escapeHtml(item.school_name)} · ${escapeHtml(item.department_name)}</div>
                        <div class="text-[11px] text-slate-500">學號 ${escapeHtml(item.student_number)} · ${escapeHtml(formatDateTime(item.created_at))}</div>
                        ${item.reviewer_note ? `<div class="text-[11px] text-slate-600 mt-0.5">備註：${escapeHtml(item.reviewer_note)}</div>` : ""}
                    </div>
                    <span class="px-2 py-0.5 rounded-full text-[11px] font-bold shrink-0 ${
                        item.status === "approved"
                            ? "bg-emerald-100 text-emerald-800"
                            : item.status === "rejected"
                                ? "bg-rose-100 text-rose-800"
                                : "bg-amber-100 text-amber-800"
                    }">${escapeHtml(item.status)}</span>
                </div>
            `).join("")}
        </div>
    `;
}

// =====================================================================
// 模組 5: 管理員人工審核後台 + 新增簡章維護工具
// =====================================================================
function updateAdminAccessControl() {
    const lockGate = document.getElementById("admin-lock-gate");
    const unlocked = document.getElementById("admin-unlocked-content");
    const badge = document.getElementById("admin-badge");

    if (isAdmin()) {
        lockGate.classList.add("hidden");
        unlocked.classList.remove("hidden");
        badge.classList.remove("hidden");
    } else {
        lockGate.classList.remove("hidden");
        unlocked.classList.add("hidden");
        badge.classList.add("hidden");
    }
}

async function loadAdminQueue() {
    if (!appState.supabase || !isAdmin()) return;

    const { data: verifications, error } = await appState.supabase
        .from("student_verifications")
        .select("id, user_id, student_id_storage_path, school_name, department_name, student_number, status, reviewed_at, reviewer_note, created_at")
        .order("created_at", { ascending: false });

    if (error) {
        showToast(`讀取審核佇列失敗：${error.message}`, "warning");
        return;
    }

    const rows = verifications || [];
    const userIds = Array.from(new Set(rows.map(r => r.user_id)));
    const profileMap = new Map();

    if (userIds.length > 0) {
        const { data: profiles } = await appState.supabase
            .from("profiles")
            .select("id, full_name, email, verification_status")
            .in("id", userIds);

        for (const p of profiles || []) {
            profileMap.set(p.id, p);
        }
    }

    appState.adminQueue = rows.map(row => {
        const p = profileMap.get(row.user_id) || {};
        return {
            ...row,
            full_name: p.full_name || "（未填姓名）",
            email: p.email || ""
        };
    });

    renderAdminQueue();
}

function renderAdminQueue() {
    const tbody = document.getElementById("admin-verification-tbody");
    if (!tbody) return;

    const total = appState.adminQueue.length;
    const pendingCount = appState.adminQueue.filter(s => s.status === "pending").length;
    const approvedCount = appState.adminQueue.filter(s => s.status === "approved").length;
    const rejectedCount = appState.adminQueue.filter(s => s.status === "rejected").length;

    document.getElementById("admin-stat-total").textContent = String(total);
    document.getElementById("admin-stat-pending").textContent = String(pendingCount);
    document.getElementById("admin-stat-approved").textContent = String(approvedCount);
    document.getElementById("admin-stat-rejected").textContent = String(rejectedCount);
    document.getElementById("admin-badge").textContent = String(pendingCount);

    const filter = document.getElementById("admin-status-filter").value;
    const filtered = appState.adminQueue.filter(item => filter === "all" || item.status === filter);

    if (filtered.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="5" class="py-10 px-4 text-center text-xs text-slate-500">
                    目前沒有符合條件的學生證驗證申請。
                </td>
            </tr>
        `;
        const mobileCards = document.getElementById("admin-verification-cards");
        if (mobileCards) {
            mobileCards.innerHTML = `<div class="py-8 px-4 text-center text-xs text-slate-500">目前沒有符合條件的學生證驗證申請。</div>`;
        }
        return;
    }

    const mobileCards = document.getElementById("admin-verification-cards");
    if (mobileCards) {
        mobileCards.innerHTML = filtered.map(item => {
            const statusPill = item.status === "approved"
                ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">approved</span>'
                : item.status === "rejected"
                    ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800">rejected</span>'
                    : '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800">pending</span>';
            return `
                <div class="p-4 space-y-2.5 text-xs">
                    <div class="flex items-start justify-between gap-2">
                        <div>
                            <div class="font-bold text-slate-900 text-sm">${escapeHtml(item.full_name)}</div>
                            <div class="text-slate-500">${escapeHtml(item.email)}</div>
                        </div>
                        ${statusPill}
                    </div>
                    <div class="text-slate-700">${escapeHtml(item.school_name)} · ${escapeHtml(item.department_name)}（學號 ${escapeHtml(item.student_number)}）</div>
                    <div class="flex flex-wrap items-center gap-1.5 pt-1">
                        <button onclick="openIdPreviewModal(${item.id})" class="px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-medium border border-slate-200">檢視學生證</button>
                        <button onclick="adminChangeStatus(${item.id}, 'approved')" class="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold">核准</button>
                        <button onclick="adminChangeStatus(${item.id}, 'pending')" class="px-2.5 py-1.5 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 font-semibold">待審</button>
                        <button onclick="adminChangeStatus(${item.id}, 'rejected')" class="px-2.5 py-1.5 rounded-lg bg-white text-rose-600 border border-rose-200 font-semibold">退回</button>
                    </div>
                </div>
            `;
        }).join("");
    }

    tbody.innerHTML = filtered.map(item => {
        let statusHtml = "";
        if (item.status === "pending") {
            statusHtml = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800"><span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span>pending</span>`;
        } else if (item.status === "approved") {
            statusHtml = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800"><i class="ph-bold ph-check"></i>approved</span>`;
        } else {
            statusHtml = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-100 text-rose-800"><i class="ph-bold ph-x"></i>rejected</span>`;
        }

        return `
            <tr class="hover:bg-slate-50/80 transition">
                <td class="py-3.5 px-4">
                    <div class="font-bold text-slate-900">${escapeHtml(item.full_name)}</div>
                    <div class="text-xs text-slate-500">${escapeHtml(item.email)}</div>
                    <div class="text-[11px] text-slate-400">${escapeHtml(formatDateTime(item.created_at))}</div>
                </td>
                <td class="py-3.5 px-4">
                    <div class="font-medium text-slate-800 text-xs sm:text-sm">${escapeHtml(item.school_name)}</div>
                    <div class="text-xs text-slate-500">${escapeHtml(item.department_name)} · 學號 ${escapeHtml(item.student_number)}</div>
                    ${item.reviewer_note ? `<div class="text-[11px] text-slate-500 mt-0.5">備註：${escapeHtml(item.reviewer_note)}</div>` : ""}
                </td>
                <td class="py-3.5 px-4">
                    <button onclick="openIdPreviewModal(${item.id})" class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-slate-700 text-xs font-medium border border-slate-200 transition">
                        <i class="ph-bold ph-image"></i> 檢視學生證
                    </button>
                </td>
                <td class="py-3.5 px-4">${statusHtml}</td>
                <td class="py-3.5 px-4 text-right space-x-1 whitespace-nowrap">
                    <button onclick="adminChangeStatus(${item.id}, 'approved')" class="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-xs transition">
                        核准
                    </button>
                    <button onclick="adminChangeStatus(${item.id}, 'pending')" class="px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-semibold transition">
                        待審
                    </button>
                    <button onclick="adminChangeStatus(${item.id}, 'rejected')" class="px-2.5 py-1.5 rounded-lg bg-white hover:bg-rose-50 text-rose-600 border border-rose-200 text-xs font-semibold transition">
                        退回
                    </button>
                </td>
            </tr>
        `;
    }).join("");
}

async function adminChangeStatus(verificationId, newStatus, customNote = null) {
    if (!appState.supabase || !isAdmin()) {
        showToast("僅管理員可執行審核狀態切換。", "warning");
        return;
    }

    let note = customNote;
    if (note === null && newStatus === "rejected") {
        note = "學生證資料不符或照片模糊，請重新上傳。";
    }

    const { error } = await appState.supabase.rpc("admin_set_verification_status", {
        p_verification_id: verificationId,
        p_status: newStatus,
        p_note: note
    });

    if (error) {
        showToast(`更新狀態失敗：${error.message}`, "warning");
        return;
    }

    await Promise.all([loadAdminQueue(), syncCurrentUserState()]);
    showToast(`已將申請 #${verificationId} 狀態切換為 ${newStatus}。`, newStatus === "approved" ? "success" : "warning");
}

async function handleAdminAddBrochure(event) {
    event.preventDefault();
    if (!appState.supabase || !isAdmin()) {
        showToast("僅管理員可新增簡章資料。", "warning");
        return;
    }

    const tagsRaw = document.getElementById("adm-b-tags").value.trim();
    const tags = tagsRaw
        ? tagsRaw.split(/[,，、]/).map(s => s.trim()).filter(Boolean)
        : [];

    const payload = {
        academic_year: Number(document.getElementById("adm-b-year").value),
        channel: document.getElementById("adm-b-channel").value,
        category: document.getElementById("adm-b-category").value,
        quota: Number(document.getElementById("adm-b-quota").value),
        school_name: document.getElementById("adm-b-school").value.trim(),
        department_name: document.getElementById("adm-b-dept").value.trim(),
        min_standard: document.getElementById("adm-b-standard").value.trim() || null,
        qualification_tags: tags,
        official_url: document.getElementById("adm-b-url").value.trim() || null,
        requirements_detail: document.getElementById("adm-b-detail").value.trim() || null,
        is_official: document.getElementById("adm-b-official").checked
    };

    const btn = document.getElementById("adm-b-submit");
    btn.disabled = true;
    btn.textContent = "寫入中...";

    try {
        const { error } = await appState.supabase
            .from("brochures")
            .upsert(payload, { onConflict: "academic_year,channel,school_name,department_name" });

        if (error) {
            showToast(`寫入簡章失敗：${error.message}`, "warning");
            return;
        }

        event.target.reset();
        await loadBrochuresFromDb();
        showToast(`已儲存「${payload.school_name} ${payload.department_name}」至 Supabase！`, "success");
    } finally {
        btn.disabled = false;
        btn.textContent = "寫入 Supabase 簡章資料表";
    }
}

async function openIdPreviewModal(verificationId) {
    const item = appState.adminQueue.find(s => s.id === verificationId);
    if (!item || !appState.supabase) return;

    const body = document.getElementById("id-preview-body");
    body.innerHTML = `<div class="py-8 text-center text-xs text-slate-500">正在產生 60 秒私密 Signed URL...</div>`;
    document.getElementById("id-preview-modal").classList.remove("hidden");

    const { data, error } = await appState.supabase.storage
        .from(appState.studentIdBucket)
        .createSignedUrl(item.student_id_storage_path, 60);

    const imageBlock = error || !data?.signedUrl
        ? `<div class="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">無法載入學生證圖片：${escapeHtml(error ? error.message : "Signed URL 產生失敗")}</div>`
        : `<img src="${escapeHtml(data.signedUrl)}" alt="學生證圖片" class="w-full max-h-80 object-contain rounded-xl border border-slate-200 bg-slate-50">`;

    body.innerHTML = `
        ${imageBlock}
        <div class="text-xs text-slate-700 bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-1">
            <div><strong>申請人：</strong>${escapeHtml(item.full_name)}（${escapeHtml(item.email)}）</div>
            <div><strong>學校／科別：</strong>${escapeHtml(item.school_name)} · ${escapeHtml(item.department_name)}</div>
            <div><strong>學號：</strong>${escapeHtml(item.student_number)}</div>
            <div><strong>目前狀態：</strong><code>${escapeHtml(item.status)}</code></div>
        </div>
        <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1">審核備註／退回原因（選填）</label>
            <input type="text" id="modal-reviewer-note" value="${escapeHtml(item.reviewer_note || "")}" placeholder="例如：註冊章清晰核對無誤 / 照片模糊請補件"
                class="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:ring-2 focus:ring-indigo-500/40 focus:outline-none">
        </div>
        <div class="flex justify-end gap-2 pt-1">
            <button onclick="submitModalReview(${item.id}, 'rejected')" class="px-3.5 py-2 rounded-xl border border-rose-200 text-rose-600 hover:bg-rose-50 text-xs font-semibold">
                退回 (rejected)
            </button>
            <button onclick="submitModalReview(${item.id}, 'pending')" class="px-3.5 py-2 rounded-xl border border-amber-200 text-amber-800 hover:bg-amber-50 text-xs font-semibold">
                待審 (pending)
            </button>
            <button onclick="submitModalReview(${item.id}, 'approved')" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold">
                核准 (approved)
            </button>
        </div>
    `;
}

async function submitModalReview(verificationId, status) {
    const noteInput = document.getElementById("modal-reviewer-note");
    const note = noteInput ? noteInput.value.trim() || null : null;
    await adminChangeStatus(verificationId, status, note);
    closeIdPreviewModal();
}

function closeIdPreviewModal() {
    document.getElementById("id-preview-modal").classList.add("hidden");
}

async function handleForgotPassword() {
    if (!appState.supabase) {
        showAuthFeedback("尚未連線 Supabase，無法寄送重設密碼信。", "error");
        return;
    }
    const email = (document.getElementById("login-email")?.value || "").trim();
    if (!email) {
        showAuthFeedback("請先在上方「電子信箱」欄位輸入你註冊的信箱，再點「忘記密碼？」。", "info");
        document.getElementById("login-email")?.focus();
        return;
    }
    const { error } = await appState.supabase.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin
    });
    if (error) {
        showAuthFeedback(`無法寄送重設信：${translateAuthError(error.message)}`, "error");
        return;
    }
    showAuthFeedback(`已寄送重設密碼連結至 ${email}，請前往信箱收信並依指示設定新密碼。`, "success");
    showToast("已寄出重設密碼信！", "success");
}

// =====================================================================
// Toast 通知元件
// =====================================================================
function showToast(message, type = "info") {
    const container = document.getElementById("toast-container");
    const toast = document.createElement("div");
    const colors = {
        success: "bg-slate-900 text-white border-emerald-500",
        warning: "bg-slate-900 text-white border-amber-500",
        info: "bg-slate-900 text-white border-indigo-500"
    };
    const icons = {
        success: '<i class="ph-fill ph-check-circle text-emerald-400 text-lg"></i>',
        warning: '<i class="ph-fill ph-warning text-amber-400 text-lg"></i>',
        info: '<i class="ph-fill ph-info text-indigo-400 text-lg"></i>'
    };

    toast.className = `pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-xl shadow-lg border-l-4 text-xs sm:text-sm font-medium fade-in ${colors[type] || colors.info}`;
    toast.innerHTML = `${icons[type] || icons.info}<span>${escapeHtml(message)}</span>`;
    container.appendChild(toast);

    setTimeout(() => {
        toast.style.opacity = "0";
        toast.style.transition = "opacity 0.3s ease";
        setTimeout(() => toast.remove(), 300);
    }, 3800);
}
