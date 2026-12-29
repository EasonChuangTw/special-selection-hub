/**
 * 特殊選才資訊與交叉查榜平台 - 志願收藏、撞期與6校系防呆、重要日程倒數(.ics)、備審檢核表與 Q&A 模組
 * 所有個人收藏、日程與檢核進度皆安全儲存在瀏覽器本機 localStorage，免登入即可使用。
 */

const STORAGE_KEYS = {
    bookmarks: "sshub_bookmarks_v1",
    checklist: "sshub_checklist_v1",
    schedule: "sshub_schedule_v1"
};

// 來源：data/special_links.csv（技專校院招生委員會聯合會 116 學年度官方公開公告）
const OFFICIAL_116_SCHEDULE = [
    {
        id: "jctv-116-brochure",
        title: "116 學年度四技二專特殊選才聯合招生簡章公告下載",
        date: "2026-11-19",
        endDate: "",
        source: "JCTV 官方公告",
        note: "自 115.11.19(四) 起公告並開放於技專校院聯招會網站下載。",
        official: true
    },
    {
        id: "jctv-116-practice",
        title: "網路報名／備審上傳／登記志願序系統「練習版」開放",
        date: "2026-12-07",
        endDate: "",
        source: "JCTV 官方公告",
        note: "115.12.7(一) 10:00 起開放，建議考前先熟悉備審上傳與志願操作流程。",
        official: true
    },
    {
        id: "jctv-116-register",
        title: "116 學年度四技二專特殊選才聯合招生「網路報名」",
        date: "2026-12-14",
        endDate: "2026-12-18",
        source: "JCTV 官方公告",
        note: "開放時間：115.12.14(一) 10:00 至 115.12.18(五) 17:00 止（116 學年度起至多選報 6 校系）。",
        official: true
    }
];

const plannerState = {
    bookmarks: [],
    checklist: [],
    customSchedules: []
};

function loadPlannerStorage() {
    try {
        const rawBookmarks = localStorage.getItem(STORAGE_KEYS.bookmarks);
        plannerState.bookmarks = rawBookmarks ? JSON.parse(rawBookmarks) : [];
        if (!Array.isArray(plannerState.bookmarks)) plannerState.bookmarks = [];
    } catch (_e) {
        plannerState.bookmarks = [];
    }

    try {
        const rawChecklist = localStorage.getItem(STORAGE_KEYS.checklist);
        if (rawChecklist) {
            const parsed = JSON.parse(rawChecklist);
            plannerState.checklist = Array.isArray(parsed) && parsed.length > 0
                ? parsed
                : window.DEFAULT_CHECKLIST_ITEMS.map(item => ({ ...item }));
        } else {
            plannerState.checklist = window.DEFAULT_CHECKLIST_ITEMS.map(item => ({ ...item }));
        }
    } catch (_e) {
        plannerState.checklist = window.DEFAULT_CHECKLIST_ITEMS.map(item => ({ ...item }));
    }

    try {
        const rawSched = localStorage.getItem(STORAGE_KEYS.schedule);
        const parsed = rawSched ? JSON.parse(rawSched) : [];
        plannerState.customSchedules = Array.isArray(parsed) ? parsed : [];
    } catch (_e) {
        plannerState.customSchedules = [];
    }
}

function saveBookmarks() {
    try {
        localStorage.setItem(STORAGE_KEYS.bookmarks, JSON.stringify(plannerState.bookmarks));
    } catch (_e) {}
}

function saveChecklist() {
    try {
        localStorage.setItem(STORAGE_KEYS.checklist, JSON.stringify(plannerState.checklist));
    } catch (_e) {}
}

function saveCustomSchedules() {
    try {
        localStorage.setItem(STORAGE_KEYS.schedule, JSON.stringify(plannerState.customSchedules));
    } catch (_e) {}
}

function isBookmarked(idStr) {
    return plannerState.bookmarks.some(item => String(item.id) === String(idStr));
}

function toggleBookmarkById(idStr) {
    const existingIndex = plannerState.bookmarks.findIndex(item => String(item.id) === String(idStr));
    if (existingIndex >= 0) {
        const removed = plannerState.bookmarks[existingIndex];
        plannerState.bookmarks.splice(existingIndex, 1);
        saveBookmarks();
        updatePlannerBadges();
        renderPlannerTab();
        if (typeof renderBrochures === "function") renderBrochures();
        showToast(`已從目標志願移除「${removed.school_name} ${removed.department_name}」。`, "info");
        return;
    }

    const { rows } = getActiveBrochures();
    const target = rows.find(d => String(d.id) === String(idStr));
    if (!target) {
        showToast("找不到該筆校系資料。", "warning");
        return;
    }

    plannerState.bookmarks.push({
        id: String(target.id),
        academic_year: target.academic_year,
        channel: target.channel,
        category: target.category,
        school_name: target.school_name,
        department_name: target.department_name,
        quota: target.quota,
        min_standard: target.min_standard || "",
        qualification_tags: Array.isArray(target.qualification_tags) ? target.qualification_tags : [],
        historical_notes: target.historical_notes || "",
        is_official: Boolean(target.is_official),
        is_demo: Boolean(target.is_demo),
        interview_date: "",
        fee: "",
        personal_note: ""
    });
    saveBookmarks();
    updatePlannerBadges();
    renderPlannerTab();
    if (typeof renderBrochures === "function") renderBrochures();
    showToast(`已收藏「${target.school_name} ${target.department_name}」至我的志願清單！`, "success");
}

function updateBookmarkMeta(idStr, field, value) {
    const target = plannerState.bookmarks.find(item => String(item.id) === String(idStr));
    if (!target) return;
    target[field] = value;
    saveBookmarks();
    renderBookmarkGuards();
    renderBookmarkCompareTable();
    renderScheduleSection();
}

function clearAllBookmarks() {
    if (plannerState.bookmarks.length === 0) return;
    plannerState.bookmarks = [];
    saveBookmarks();
    updatePlannerBadges();
    renderPlannerTab();
    if (typeof renderBrochures === "function") renderBrochures();
    showToast("已清空目標志願清單。", "info");
}

async function copyBookmarksSummary() {
    if (plannerState.bookmarks.length === 0) {
        showToast("目前志願清單為空，請先從簡章查詢或資格比對收藏校系。", "warning");
        return;
    }

    const lines = ["【特殊選才目標志願整理】"];
    let totalFee = 0;
    plannerState.bookmarks.forEach((b, idx) => {
        const tagNote = b.is_demo ? "（介面模擬樣本，非官方簡章）" : b.is_official ? "（已核實官方簡章）" : "（待核實）";
        const feeNum = Number(b.fee) || 0;
        totalFee += feeNum;
        lines.push(
            `${idx + 1}. [${b.academic_year}學年度] ${b.school_name} ${b.department_name} ${tagNote}`,
            `   管道：${b.channel}｜名額：${b.quota} 名${b.interview_date ? `｜面試日：${b.interview_date}` : ""}${feeNum > 0 ? `｜報名費：NT$${feeNum}` : ""}`,
            `   標準：${b.min_standard || "未填寫"}`,
            `   採計資格：${(b.qualification_tags || []).join("、") || "無"}`
        );
        if (b.personal_note) {
            lines.push(`   個人備忘：${b.personal_note}`);
        }
    });
    if (totalFee > 0) {
        lines.push("", `預估報名費總計：NT$${totalFee.toLocaleString()}`);
    }
    const text = lines.join("\n");

    try {
        await navigator.clipboard.writeText(text);
        showToast("已複製目標志願清單文字，可直接貼給老師或家長討論！", "success");
    } catch (_err) {
        showToast("瀏覽器不支援自動複製，請手動檢視下方比較表。", "warning");
    }
}

// =====================================================================
// 志願防呆檢查：116 學年度聯招 6 校系上限 + 面試日期撞期偵測 + 報名費試算
// =====================================================================
function getBookmarkGuardSummary() {
    const jointItems = plannerState.bookmarks.filter(b => String(b.channel || "").includes("四技二專"));
    const dateMap = new Map();
    let totalFee = 0;

    plannerState.bookmarks.forEach(b => {
        const feeNum = Number(b.fee) || 0;
        if (feeNum > 0) totalFee += feeNum;
        if (b.interview_date) {
            const list = dateMap.get(b.interview_date) || [];
            list.push(`${b.school_name} ${b.department_name}`);
            dateMap.set(b.interview_date, list);
        }
    });

    const conflicts = [];
    for (const [dateStr, names] of dateMap.entries()) {
        if (names.length >= 2) {
            conflicts.push({ date: dateStr, schools: names });
        }
    }
    return { jointCount: jointItems.length, conflicts, totalFee };
}

function renderBookmarkGuards() {
    const box = document.getElementById("planner-guard-banner");
    if (!box) return;
    if (plannerState.bookmarks.length === 0) {
        box.classList.add("hidden");
        box.innerHTML = "";
        return;
    }

    const { jointCount, conflicts, totalFee } = getBookmarkGuardSummary();
    const alerts = [];

    // 1. 116 學年度四技二專聯招最多 6 校系上限檢查
    const limitClass = jointCount > 6
        ? "bg-rose-50 border-rose-300 text-rose-800"
        : jointCount >= 5
            ? "bg-amber-50 border-amber-300 text-amber-800"
            : "bg-slate-50 border-slate-200 text-slate-700";
    const limitIcon = jointCount > 6 ? "ph-warning-octagon text-rose-600" : "ph-info text-indigo-600";
    const limitMsg = jointCount > 6
        ? `<strong>已超過 116 學年度聯招上限！</strong>目前收藏 ${jointCount} 個四技二專聯招校系（新規每人至多選報 6 校系），請先精簡志願。`
        : `116 學年度四技二專聯招志願額度：<strong>${jointCount} / 6 校系</strong>${totalFee > 0 ? ` · 預估報名費總計 <strong>NT$${totalFee.toLocaleString()}</strong>` : ""}`;

    alerts.push(`
        <div class="px-4 py-3 rounded-2xl border text-xs flex items-center gap-2.5 ${limitClass}">
            <i class="ph-fill ${limitIcon} text-base shrink-0"></i>
            <span>${limitMsg}</span>
        </div>
    `);

    // 2. 面試撞期偵測
    if (conflicts.length > 0) {
        conflicts.forEach(c => {
            alerts.push(`
                <div class="px-4 py-3 rounded-2xl border bg-rose-50 border-rose-300 text-rose-800 text-xs flex items-start gap-2.5">
                    <i class="ph-fill ph-calendar-x text-rose-600 text-base mt-0.5 shrink-0"></i>
                    <span>
                        <strong>面試日期撞期警示（${escapeHtml(c.date)}）：</strong>
                        ${c.schools.map(s => escapeHtml(s)).join("、")} 排在同一天，請確認甄試時段是否衝突！
                    </span>
                </div>
            `);
        });
    }

    box.classList.remove("hidden");
    box.innerHTML = alerts.join("");
}

// =====================================================================
// 重要日程倒數計時器與 .ics 行事曆匯出
// =====================================================================
function getAllScheduleEvents() {
    const bookmarkInterviewEvents = plannerState.bookmarks
        .filter(b => b.interview_date)
        .map(b => ({
            id: `bm-interview-${b.id}`,
            title: `面試：${b.school_name} ${b.department_name}`,
            date: b.interview_date,
            endDate: "",
            source: "我的志願清單",
            note: b.personal_note || "來自收藏校系面試日程",
            official: false,
            fromBookmark: true
        }));

    return [
        ...OFFICIAL_116_SCHEDULE,
        ...bookmarkInterviewEvents,
        ...plannerState.customSchedules
    ].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

function getCountdownInfo(startStr, endStr) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const parseYmd = s => {
        const [y, m, d] = String(s).split("-").map(Number);
        return new Date(y, (m || 1) - 1, d || 1);
    };
    const start = parseYmd(startStr);
    const end = endStr ? parseYmd(endStr) : start;
    const msPerDay = 24 * 60 * 60 * 1000;

    if (today > end) {
        const passed = Math.round((today - end) / msPerDay);
        return { state: "past", label: `已結束 ${passed} 天`, badgeClass: "bg-slate-100 text-slate-500 border-slate-200" };
    }
    if (today >= start && today <= end) {
        const left = Math.round((end - today) / msPerDay);
        return {
            state: "active",
            label: left === 0 ? "今日截止！" : `進行中・剩 ${left} 天`,
            badgeClass: "bg-rose-100 text-rose-700 border-rose-200"
        };
    }
    const diff = Math.round((start - today) / msPerDay);
    return {
        state: "upcoming",
        label: `倒數 ${diff} 天`,
        badgeClass: diff <= 14 ? "bg-amber-100 text-amber-800 border-amber-200" : "bg-indigo-50 text-indigo-700 border-indigo-200"
    };
}

function formatIcsDate(ymd) {
    return String(ymd || "").replace(/-/g, "");
}

function addOneDayYmd(ymd) {
    const [y, m, d] = String(ymd).split("-").map(Number);
    const dt = new Date(y, (m || 1) - 1, (d || 1) + 1);
    const pad = n => String(n).padStart(2, "0");
    return `${dt.getFullYear()}${pad(dt.getMonth() + 1)}${pad(dt.getDate())}`;
}

function escapeIcsText(str) {
    return String(str || "")
        .replace(/\\/g, "\\\\")
        .replace(/\n/g, "\\n")
        .replace(/,/g, "\\,")
        .replace(/;/g, "\\;");
}

function buildIcsContent(events) {
    const stamp = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
    const lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Special Selection Hub//Schedule//ZH-TW",
        "CALSCALE:GREGORIAN"
    ];
    events.forEach(ev => {
        if (!ev.date) return;
        const dtStart = formatIcsDate(ev.date);
        const dtEnd = addOneDayYmd(ev.endDate || ev.date);
        lines.push(
            "BEGIN:VEVENT",
            `UID:${ev.id}@special-selection-hub`,
            `DTSTAMP:${stamp}`,
            `DTSTART;VALUE=DATE:${dtStart}`,
            `DTEND;VALUE=DATE:${dtEnd}`,
            `SUMMARY:${escapeIcsText(ev.title)}`,
            `DESCRIPTION:${escapeIcsText((ev.source ? `[${ev.source}] ` : "") + (ev.note || ""))}`,
            "END:VEVENT"
        );
    });
    lines.push("END:VCALENDAR");
    return lines.join("\r\n") + "\r\n";
}

function downloadIcsFile(filename, events) {
    const content = buildIcsContent(events);
    const blob = new Blob([content], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
}

function exportSingleScheduleIcs(eventId) {
    const target = getAllScheduleEvents().find(e => e.id === eventId);
    if (!target) return;
    downloadIcsFile(`special-selection-${target.date}.ics`, [target]);
    showToast(`已匯出「${target.title}」行事曆檔案（.ics）！`, "success");
}

function exportAllScheduleIcs() {
    const all = getAllScheduleEvents();
    if (all.length === 0) {
        showToast("目前沒有可匯出的日程項目。", "warning");
        return;
    }
    downloadIcsFile("special-selection-116-schedule.ics", all);
    showToast(`已匯出全部 ${all.length} 筆日程至 .ics 行事曆檔！`, "success");
}

function addCustomScheduleEvent(event) {
    event.preventDefault();
    const titleEl = document.getElementById("schedule-title-input");
    const dateEl = document.getElementById("schedule-date-input");
    const noteEl = document.getElementById("schedule-note-input");
    const title = titleEl.value.trim();
    const date = dateEl.value;
    const note = noteEl.value.trim();
    if (!title || !date) return;

    plannerState.customSchedules.push({
        id: `custom-sched-${Date.now()}`,
        title,
        date,
        endDate: "",
        source: "個人自訂日程",
        note,
        official: false
    });
    saveCustomSchedules();
    titleEl.value = "";
    dateEl.value = "";
    noteEl.value = "";
    renderScheduleSection();
    showToast(`已新增自訂日程「${title}」！`, "success");
}

function deleteCustomScheduleEvent(eventId) {
    plannerState.customSchedules = plannerState.customSchedules.filter(e => e.id !== eventId);
    saveCustomSchedules();
    renderScheduleSection();
    showToast("已刪除自訂日程。", "info");
}

function renderScheduleSection() {
    const listEl = document.getElementById("planner-schedule-list");
    const homeBanner = document.getElementById("home-schedule-banner");
    const events = getAllScheduleEvents();

    if (homeBanner) {
        const nextEvent = events.find(e => getCountdownInfo(e.date, e.endDate).state !== "past") || events[events.length - 1];
        if (nextEvent) {
            const cd = getCountdownInfo(nextEvent.date, nextEvent.endDate);
            homeBanner.classList.remove("hidden");
            homeBanner.innerHTML = `
                <div class="flex items-start sm:items-center gap-2.5 min-w-0">
                    <span class="px-2.5 py-1 rounded-md text-[11px] font-semibold border shrink-0 whitespace-nowrap ${cd.badgeClass}">${escapeHtml(cd.label)}</span>
                    <div class="min-w-0">
                        <div class="text-xs sm:text-sm font-semibold text-[#1a1d1f] leading-snug">${escapeHtml(nextEvent.title)}</div>
                        <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[#646b72] tabular-nums mt-0.5">
                            <span class="whitespace-nowrap">${escapeHtml(nextEvent.date)}${nextEvent.endDate ? ` ～ ${escapeHtml(nextEvent.endDate)}` : ""}</span>
                            <span aria-hidden="true" class="text-[#d4d4ce]">·</span>
                            <span class="whitespace-nowrap">${escapeHtml(nextEvent.source)}</span>
                        </div>
                    </div>
                </div>
                <div class="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto shrink-0">
                    <button onclick="exportSingleScheduleIcs('${escapeHtml(nextEvent.id)}')" class="px-3 py-2 sm:py-1.5 rounded-lg bg-[#eff4f8] hover:bg-[#e3ecf4] text-[#1e3a5f] border border-[#d3e0ec] text-xs font-medium transition whitespace-nowrap text-center">
                        加入行事曆 (.ics)
                    </button>
                    <button onclick="switchTab('planner')" class="px-3 py-2 sm:py-1.5 rounded-lg bg-[#f2f2ee] hover:bg-[#e5e5e0] text-[#4a5056] text-xs font-medium transition whitespace-nowrap text-center">
                        管理全部日程
                    </button>
                </div>
            `;
        }
    }

    if (!listEl) return;
    listEl.innerHTML = events.map(ev => {
        const cd = getCountdownInfo(ev.date, ev.endDate);
        const dateRange = ev.endDate ? `${ev.date} ～ ${ev.endDate}` : ev.date;
        return `
            <div class="p-4 rounded-2xl border ${cd.state === "past" ? "bg-slate-50/70 border-slate-200/80 opacity-80" : "bg-white border-slate-200 hover:border-sky-300"} flex flex-col justify-between gap-2.5 transition">
                <div class="space-y-1.5">
                    <div class="flex items-center justify-between gap-2 flex-wrap">
                        <span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${cd.badgeClass}">${escapeHtml(cd.label)}</span>
                        <span class="text-[11px] font-medium px-2 py-0.5 rounded ${ev.official ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}">${escapeHtml(ev.source)}</span>
                    </div>
                    <div class="font-bold text-sm text-slate-900">${escapeHtml(ev.title)}</div>
                    <div class="text-xs font-mono text-indigo-700 font-semibold">${escapeHtml(dateRange)}</div>
                    ${ev.note ? `<p class="text-xs text-slate-500 leading-relaxed">${escapeHtml(ev.note)}</p>` : ""}
                </div>
                <div class="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                    <button onclick="exportSingleScheduleIcs('${escapeHtml(ev.id)}')" class="text-xs font-semibold text-sky-700 hover:text-sky-800 inline-flex items-center gap-1">
                        <i class="ph-bold ph-calendar-plus"></i> 下載 .ics
                    </button>
                    ${!ev.official && !ev.fromBookmark ? `
                        <button onclick="deleteCustomScheduleEvent('${escapeHtml(ev.id)}')" class="text-xs text-slate-400 hover:text-rose-600 inline-flex items-center gap-1">
                            <i class="ph ph-trash"></i> 刪除
                        </button>
                    ` : ""}
                </div>
            </div>
        `;
    }).join("");
}

function toggleChecklistItem(itemId) {
    const item = plannerState.checklist.find(c => c.id === itemId);
    if (!item) return;
    item.done = !item.done;
    saveChecklist();
    renderChecklistSection();
}

function addCustomChecklistItem(event) {
    event.preventDefault();
    const input = document.getElementById("custom-checklist-input");
    const catSelect = document.getElementById("custom-checklist-category");
    const title = input.value.trim();
    if (!title) return;

    plannerState.checklist.push({
        id: `custom-${Date.now()}`,
        category: catSelect ? catSelect.value : "自訂待辦",
        title,
        done: false,
        custom: true
    });
    input.value = "";
    saveChecklist();
    renderChecklistSection();
    showToast("已新增自訂備審待辦事項。", "success");
}

function deleteChecklistItem(itemId) {
    plannerState.checklist = plannerState.checklist.filter(c => c.id !== itemId);
    saveChecklist();
    renderChecklistSection();
}

function resetChecklist() {
    plannerState.checklist = window.DEFAULT_CHECKLIST_ITEMS.map(item => ({ ...item }));
    saveChecklist();
    renderChecklistSection();
    showToast("已重設為預設備審檢核表。", "info");
}

function updatePlannerBadges() {
    const count = plannerState.bookmarks.length;
    const desktopBadge = document.getElementById("planner-badge");
    const mobileBadge = document.getElementById("m-planner-badge");
    if (desktopBadge) {
        desktopBadge.textContent = String(count);
        desktopBadge.classList.toggle("hidden", count === 0);
    }
    if (mobileBadge) {
        mobileBadge.textContent = String(count);
        mobileBadge.classList.toggle("hidden", count === 0);
    }
}

function renderPlannerTab() {
    renderBookmarksSection();
    renderScheduleSection();
    renderChecklistSection();
    renderFaqSection();
}

function renderBookmarkCompareTable() {
    const compareBox = document.getElementById("planner-compare-container");
    if (!compareBox) return;

    if (plannerState.bookmarks.length >= 2) {
        const items = plannerState.bookmarks.slice(0, 4);
        compareBox.classList.remove("hidden");
        compareBox.innerHTML = `
            <div class="space-y-2.5 pt-2">
                <div class="flex items-center justify-between">
                    <h4 class="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                        <i class="ph-fill ph-columns text-indigo-600"></i> 目標校系並排比較表（顯示前 ${items.length} 個志願）
                    </h4>
                    <span class="text-[11px] text-slate-400">左右滑動可檢視完整欄位</span>
                </div>
                <div class="overflow-x-auto rounded-2xl border border-slate-200">
                    <table class="w-full text-left border-collapse text-xs">
                        <thead>
                            <tr class="bg-slate-50 border-b border-slate-200">
                                <th class="py-3 px-4 font-bold text-slate-500 w-28">比較項目</th>
                                ${items.map(b => `
                                    <th class="py-3 px-4 font-bold text-slate-900 min-w-[180px]">
                                        ${escapeHtml(b.school_name)}<br>
                                        <span class="text-indigo-600 font-semibold">${escapeHtml(b.department_name)}</span>
                                    </th>
                                `).join("")}
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-100 bg-white">
                            <tr>
                                <td class="py-3 px-4 font-semibold text-slate-500 bg-slate-50/50">資料標記</td>
                                ${items.map(b => `<td class="py-3 px-4">${b.is_demo ? '<span class="px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">模擬樣本（非官方）</span>' : b.is_official ? '<span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold">已核實官方</span>' : '<span class="px-2 py-0.5 rounded bg-slate-100 text-slate-600">未核實</span>'}</td>`).join("")}
                            </tr>
                            <tr>
                                <td class="py-3 px-4 font-semibold text-slate-500 bg-slate-50/50">學年度 / 管道</td>
                                ${items.map(b => `<td class="py-3 px-4 text-slate-700">${escapeHtml(b.academic_year)} 學年度<br><span class="text-slate-500">${escapeHtml(b.channel)}</span></td>`).join("")}
                            </tr>
                            <tr>
                                <td class="py-3 px-4 font-semibold text-slate-500 bg-slate-50/50">招生名額</td>
                                ${items.map(b => `<td class="py-3 px-4 font-bold text-indigo-700">${escapeHtml(b.quota)} 名</td>`).join("")}
                            </tr>
                            <tr>
                                <td class="py-3 px-4 font-semibold text-slate-500 bg-slate-50/50">面試日期 / 費用</td>
                                ${items.map(b => `<td class="py-3 px-4 text-slate-700">${b.interview_date ? `<span class="font-mono font-semibold text-indigo-700">${escapeHtml(b.interview_date)}</span>` : '<span class="text-slate-400">未填</span>'}${Number(b.fee) > 0 ? `<br><span class="text-slate-500">NT$${Number(b.fee).toLocaleString()}</span>` : ""}</td>`).join("")}
                            </tr>
                            <tr>
                                <td class="py-3 px-4 font-semibold text-slate-500 bg-slate-50/50">甄審標準</td>
                                ${items.map(b => `<td class="py-3 px-4 text-slate-700 leading-relaxed">${escapeHtml(b.min_standard || "未填寫")}</td>`).join("")}
                            </tr>
                            <tr>
                                <td class="py-3 px-4 font-semibold text-slate-500 bg-slate-50/50">採計資格</td>
                                ${items.map(b => `
                                    <td class="py-3 px-4">
                                        <div class="flex flex-wrap gap-1">
                                            ${(b.qualification_tags || []).map(t => `<span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">${escapeHtml(t)}</span>`).join("")}
                                        </div>
                                    </td>
                                `).join("")}
                            </tr>
                            <tr>
                                <td class="py-3 px-4 font-semibold text-slate-500 bg-slate-50/50">個人備忘</td>
                                ${items.map(b => `<td class="py-3 px-4 text-slate-600">${escapeHtml(b.personal_note || "—")}</td>`).join("")}
                            </tr>
                        </tbody>
                    </table>
                </div>
            </div>
        `;
    } else {
        compareBox.classList.add("hidden");
        compareBox.innerHTML = "";
    }
}

function renderBookmarksSection() {
    const container = document.getElementById("planner-bookmarks-container");
    const countEl = document.getElementById("planner-bookmark-count");
    if (!container) return;

    if (countEl) countEl.textContent = String(plannerState.bookmarks.length);
    renderBookmarkGuards();

    if (plannerState.bookmarks.length === 0) {
        container.innerHTML = `
            <div class="p-8 rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 text-center space-y-3">
                <i class="ph-duotone ph-star text-4xl text-amber-400"></i>
                <div class="font-bold text-slate-800 text-sm">尚未收藏任何目標校系</div>
                <p class="text-xs text-slate-500 max-w-md mx-auto">
                    在「歷年簡章查詢」或「智慧資格比對」點擊校系卡片上的「加入志願 ★」，即可在此管理、檢查 6 校系上限、偵測面試撞期並並排比較。
                </p>
                <div class="flex items-center justify-center gap-2 pt-1">
                    <button onclick="switchTab('brochures')" class="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition">
                        前往瀏覽簡章
                    </button>
                    <button onclick="switchTab('matcher')" class="px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-semibold transition">
                        前往資格比對
                    </button>
                </div>
            </div>
        `;
        renderBookmarkCompareTable();
        return;
    }

    container.innerHTML = `
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
            ${plannerState.bookmarks.map(item => `
                <div class="p-4 rounded-2xl bg-slate-50/80 border border-slate-200 flex flex-col justify-between gap-3">
                    <div class="space-y-1.5">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-[11px] font-bold px-2 py-0.5 rounded-md ${item.is_demo ? "bg-amber-100 text-amber-800" : "bg-indigo-100 text-indigo-700"}">
                                ${item.is_demo ? "模擬樣本 · " : ""}${escapeHtml(item.academic_year)} 學年度
                            </span>
                            <button onclick="toggleBookmarkById('${escapeHtml(item.id)}')" title="移除收藏" class="text-slate-400 hover:text-rose-600 p-1 rounded-lg transition">
                                <i class="ph-bold ph-trash text-sm"></i>
                            </button>
                        </div>
                        <div class="font-bold text-slate-900 text-sm">
                            ${escapeHtml(item.school_name)} <span class="text-indigo-600">${escapeHtml(item.department_name)}</span>
                        </div>
                        <div class="text-xs text-slate-500">${escapeHtml(item.channel)} · 名額 ${escapeHtml(item.quota)} 名</div>
                    </div>

                    <div class="flex flex-wrap gap-1">
                        ${(item.qualification_tags || []).slice(0, 3).map(t => `
                            <span class="px-2 py-0.5 rounded-full bg-white border border-slate-200 text-[11px] text-slate-600">${escapeHtml(t)}</span>
                        `).join("")}
                    </div>

                    <!-- 面試日期（撞期偵測）、報名費與個人備忘 -->
                    <div class="pt-2.5 border-t border-slate-200/70 space-y-2 text-[11px]">
                        <div class="grid grid-cols-2 gap-2">
                            <label class="block">
                                <span class="text-slate-500 font-medium">面試日期（撞期檢查）</span>
                                <input type="date" value="${escapeHtml(item.interview_date || "")}"
                                    onchange="updateBookmarkMeta('${escapeHtml(item.id)}', 'interview_date', this.value)"
                                    class="mt-0.5 w-full px-2 py-1 rounded-lg border border-slate-200 bg-white text-slate-700 text-[11px] focus:outline-none focus:ring-2 focus:ring-indigo-500/30">
                            </label>
                            <label class="block">
                                <span class="text-slate-500 font-medium">預估報名費 (NT$)</span>
                                <input type="number" min="0" step="50" placeholder="例：800" value="${escapeHtml(item.fee || "")}"
                                    onchange="updateBookmarkMeta('${escapeHtml(item.id)}', 'fee', this.value)"
                                    class="mt-0.5 w-full px-2 py-1 rounded-lg border border-slate-200 bg-white text-slate-700 text-[11px] focus:outline-none focus:ring-2 focus:ring-indigo-500/30">
                            </label>
                        </div>
                        <input type="text" placeholder="個人備忘（例：推薦信已寄、GitHub 連結）" value="${escapeHtml(item.personal_note || "")}"
                            onchange="updateBookmarkMeta('${escapeHtml(item.id)}', 'personal_note', this.value)"
                            class="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 text-[11px] focus:outline-none focus:ring-2 focus:ring-indigo-500/30">
                    </div>
                </div>
            `).join("")}
        </div>
    `;

    renderBookmarkCompareTable();
}

function renderChecklistSection() {
    const listEl = document.getElementById("planner-checklist-list");
    const barEl = document.getElementById("planner-progress-bar");
    const textEl = document.getElementById("planner-progress-text");
    if (!listEl) return;

    const total = plannerState.checklist.length;
    const done = plannerState.checklist.filter(i => i.done).length;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;

    if (barEl) barEl.style.width = `${pct}%`;
    if (textEl) textEl.textContent = `已完成 ${done} / ${total} 項（${pct}%）`;

    listEl.innerHTML = plannerState.checklist.map(item => `
        <div class="flex items-center justify-between gap-3 p-3 rounded-xl border ${item.done ? "bg-emerald-50/50 border-emerald-200/80" : "bg-white border-slate-200 hover:border-indigo-300"} transition">
            <label class="flex items-start gap-3 cursor-pointer flex-grow">
                <input type="checkbox" ${item.done ? "checked" : ""} onchange="toggleChecklistItem('${escapeHtml(item.id)}')" class="mt-0.5 rounded text-emerald-600 focus:ring-emerald-500 w-4 h-4">
                <div class="space-y-0.5">
                    <span class="inline-block text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 mr-1">${escapeHtml(item.category)}</span>
                    <span class="text-xs sm:text-sm font-medium ${item.done ? "line-through text-slate-400" : "text-slate-800"}">${escapeHtml(item.title)}</span>
                </div>
            </label>
            ${item.custom ? `
                <button onclick="deleteChecklistItem('${escapeHtml(item.id)}')" title="刪除此項目" class="text-slate-400 hover:text-rose-600 p-1 rounded-lg transition shrink-0">
                    <i class="ph-bold ph-x text-sm"></i>
                </button>
            ` : ""}
        </div>
    `).join("");
}

function renderFaqSection() {
    const faqEl = document.getElementById("planner-faq-list");
    if (!faqEl || !Array.isArray(window.SPECIAL_SELECTION_FAQS)) return;

    faqEl.innerHTML = window.SPECIAL_SELECTION_FAQS.map((item, idx) => `
        <details class="group rounded-2xl border border-slate-200 bg-white overflow-hidden" ${idx === 0 ? "open" : ""}>
            <summary class="flex items-center justify-between gap-3 p-4 cursor-pointer list-none font-bold text-sm text-slate-900 hover:bg-slate-50 transition">
                <span class="flex items-center gap-2">
                    <span class="w-6 h-6 rounded-lg bg-indigo-50 text-indigo-600 text-xs font-extrabold flex items-center justify-center shrink-0">Q${idx + 1}</span>
                    <span>${escapeHtml(item.q)}</span>
                </span>
                <i class="ph-bold ph-caret-down text-slate-400 group-open:rotate-180 transition-transform shrink-0"></i>
            </summary>
            <div class="px-4 pb-4 pt-1 text-xs sm:text-sm text-slate-600 leading-relaxed border-t border-slate-100 bg-slate-50/50">
                ${escapeHtml(item.a)}
            </div>
        </details>
    `).join("");
}

window.addEventListener("DOMContentLoaded", function () {
    loadPlannerStorage();
    updatePlannerBadges();
    renderPlannerTab();
});
