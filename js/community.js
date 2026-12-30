/**
 * 特殊選才資訊與交叉查榜平台 - 歷年名額趨勢圖（落點分析）與學長姐面試考古題分享牆
 * 依 AGENTS.md 規範：所有展示樣本明確標示為「介面展示範例（非官方統計／非真實投稿）」。
 */

const COMMUNITY_STORAGE_KEY = "sshub_interview_posts_v1";

// 介面展示用歷年趨勢範例（當資料庫尚未匯入多年度官方簡章時顯示，明確標示非官方統計）
const DEMO_TREND_SERIES = [
    { year: "113", totalQuota: 148, infoQuota: 54, bizQuota: 46, eeQuota: 48, avgReviewWeight: 48, note: "【範例】實作專題與乙級證照權重平穩" },
    { year: "114", totalQuota: 162, infoQuota: 62, bizQuota: 50, eeQuota: 50, avgReviewWeight: 46, note: "【範例】資管／資工名額小幅成長，面試實作比重提高" },
    { year: "115", totalQuota: 176, infoQuota: 70, bizQuota: 52, eeQuota: 54, avgReviewWeight: 45, note: "【範例】APCS 與開源作品集採計校系增加" },
    { year: "116", totalQuota: 188, infoQuota: 76, bizQuota: 55, eeQuota: 57, avgReviewWeight: 44, note: "【範例】聯招改為每人最多選報 6 校系，志願分散度預期提升" }
];

const DEMO_INTERVIEW_POSTS = [
    {
        id: "demo-exp-1",
        year: "115",
        category: "資訊與資管類",
        school: "國立臺灣科技大學",
        department: "資訊管理系",
        resultTag: "正取經驗範例",
        questions: [
            "請用 3 分鐘介紹你最得意的一個實作專案，以及你在團隊中負責的核心模組？",
            "如果系統同時有 500 位同學查榜，你會怎麼設計資料庫索引與權限控管？",
            "備審裡提到參加全國技藝競賽，當時遇到最棘手的 bug 是怎麼解決的？"
        ],
        tips: "【展示範例】面試官很重視作品是否真的是自己寫的，建議把 GitHub 專案整理好架構圖，現場能流暢講解遇到的問題與改進方法。",
        isDemo: true,
        createdAt: "2026-12-20"
    },
    {
        id: "demo-exp-2",
        year: "115",
        category: "資訊與資管類",
        school: "國立臺北科技大學",
        department: "資訊工程系",
        resultTag: "面試範例",
        questions: [
            "現場白板／口頭追問：時間複雜度 O(n log n) 與 O(n^2) 在實務資料量下的差異？",
            "請說明你在資安或程式競賽中印象最深的一題解題思路。",
            "進來資工系後，大一最想修的課程或想加入哪個實驗室？"
        ],
        tips: "【展示範例】APCS 與競賽題目容易被深入追問細節，考前記得重看自己得獎作品的程式碼，避免一問三不知。",
        isDemo: true,
        createdAt: "2026-12-18"
    },
    {
        id: "demo-exp-3",
        year: "114",
        category: "商管類",
        school: "國立臺北商業大學",
        department: "資訊管理系",
        resultTag: "書審與口試範例",
        questions: [
            "為什麼選擇特殊選才而不是統測甄選？你認為自己最大的專長是什麼？",
            "商業簡報競賽中，如何把複雜的市場數據轉化成評審一眼看懂的圖表？",
            "英文自我介紹 1 分鐘，並回答多益備考過程。"
        ],
        tips: "【展示範例】商管與資管跨領域校系很看重表達邏輯與簡報力，備審目錄頁建議放一頁「個人能力與佐證一覽表」。",
        isDemo: true,
        createdAt: "2026-12-15"
    },
    {
        id: "demo-exp-4",
        year: "115",
        category: "電機電子類",
        school: "國立臺北科技大學",
        department: "電機工程系",
        resultTag: "實作口試範例",
        questions: [
            "請講解你作品中感測器與微控制器的接線方式及除錯經驗。",
            "數位電子乙級術科檢定準備過程中，最難克服的關卡是什麼？"
        ],
        tips: "【展示範例】電機電子類強烈建議把實習電路板或機器人運作短片放進雲端 QR Code 貼在備審資料中。",
        isDemo: true,
        createdAt: "2026-12-12"
    }
];

const communityState = {
    userPosts: [],
    categoryFilter: "all",
    searchKeyword: "",
    placementScore: 2
};

function loadCommunityStorage() {
    try {
        const raw = localStorage.getItem(COMMUNITY_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        communityState.userPosts = Array.isArray(parsed) ? parsed : [];
    } catch {
        communityState.userPosts = [];
    }
}

function saveCommunityStorage() {
    try {
        localStorage.setItem(COMMUNITY_STORAGE_KEY, JSON.stringify(communityState.userPosts));
    } catch {}
}

function setPlacementLevel(score) {
    communityState.placementScore = Number(score) || 1;
    renderTrendsAndPlacement();
}

function renderTrendsAndPlacement() {
    const chartContainer = document.getElementById("insights-trend-chart");
    const placementContainer = document.getElementById("insights-placement-grid");
    const modeLabel = document.getElementById("insights-trend-badge");
    if (!chartContainer || !placementContainer) return;

    // 優先使用 Supabase 或官方 JSON（2,692 筆 JCTV 113-116 正式簡章）
    const activeInfo = typeof getActiveBrochures === "function" ? getActiveBrochures() : { rows: [], isDemoFallback: true };
    const officialRows = !activeInfo.isDemoFallback && Array.isArray(activeInfo.rows) ? activeInfo.rows : [];
    const hasOfficialMultiYear = officialRows.length >= 20;

    let series = DEMO_TREND_SERIES;
    if (hasOfficialMultiYear) {
        const byYear = new Map();
        for (const b of officialRows) {
            const y = String(b.academic_year || "未標註");
            const cur = byYear.get(y) || { year: y, deptCount: 0, totalQuota: 0, infoQuota: 0, bizQuota: 0, eeQuota: 0, reviewSum: 0, reviewCnt: 0 };
            const q = Number(b.quota) || 0;
            cur.deptCount += 1;
            cur.totalQuota += q;
            const cat = String(b.category || "");
            if (cat.includes("資")) cur.infoQuota += q;
            else if (cat.includes("商")) cur.bizQuota += q;
            else cur.eeQuota += q;

            const m = String(b.min_standard || "").match(/(?:備審|書面|體驗學習)[^\d]{0,12}(\d{1,3})\s*%/);
            if (m) {
                cur.reviewSum += Number(m[1]);
                cur.reviewCnt += 1;
            }
            byYear.set(y, cur);
        }
        series = Array.from(byYear.values())
            .sort((a, b) => Number(a.year) - Number(b.year))
            .map(s => ({
                ...s,
                avgReviewWeight: s.reviewCnt > 0 ? Math.round(s.reviewSum / s.reviewCnt) : 50,
                note: `官方收錄 ${s.deptCount} 個招生校系組別（資管資工 ${s.infoQuota} 名、商管 ${s.bizQuota} 名、其他學群 ${s.eeQuota} 名）`
            }));
        if (modeLabel) {
            modeLabel.className = "inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#EBF1EC] text-[#3E5343] border border-[#C5D4C8] text-xs font-medium shrink-0 self-start";
            modeLabel.innerHTML = `<i class="ph ph-seal-check text-[#5A7260]"></i> 真實官方統計 · JCTV 113～116 學年度（共 ${officialRows.length.toLocaleString()} 個校系組別）`;
        }
    } else if (modeLabel) {
        modeLabel.className = "inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#F9F0DE] text-[#7A561E] border border-[#E5CFA4] text-xs font-medium shrink-0 self-start";
        modeLabel.innerHTML = `<i class="ph ph-flask"></i> 介面趨勢模擬範例（非官方統計，待載入歷年簡章後自動切換）`;
    }

    const maxQuota = Math.max(...series.map(s => s.totalQuota), 1);

    chartContainer.innerHTML = `
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-end">
            <div class="lg:col-span-7 space-y-3">
                <div class="grid gap-3 items-end h-56 pt-4 px-4 bg-[#F7F3EB] rounded-xl border border-[#E3DAC9]" style="grid-template-columns: repeat(${Math.min(4, series.length)}, minmax(0, 1fr))">
                    ${series.map(s => {
                        const totalH = Math.max(22, Math.round((s.totalQuota / maxQuota) * 145));
                        const infoPct = s.totalQuota ? Math.round((s.infoQuota / s.totalQuota) * 100) : 33;
                        const bizPct = s.totalQuota ? Math.round((s.bizQuota / s.totalQuota) * 100) : 33;
                        const eePct = Math.max(0, 100 - infoPct - bizPct);
                        return `
                            <div class="flex flex-col items-center justify-end gap-1.5 h-full pb-2 group">
                                <div class="text-[11px] sm:text-xs font-bold text-[#735438] tabular-nums whitespace-nowrap">${s.totalQuota.toLocaleString()} 名</div>
                                <div class="w-10 sm:w-14 rounded-lg overflow-hidden group-hover:opacity-90 transition-opacity flex flex-col justify-end border border-[#FCF9F2]" style="height: ${totalH}px" title="${escapeHtml(s.year)}學年度 總名額 ${s.totalQuota} 名">
                                    <div style="height: ${eePct}%" class="bg-[#D4A359]"></div>
                                    <div style="height: ${bizPct}%" class="bg-[#5A7260]"></div>
                                    <div style="height: ${infoPct}%" class="bg-[#8C6A4A]"></div>
                                </div>
                                <div class="text-[11px] sm:text-xs font-semibold text-[#554840] tabular-nums whitespace-nowrap">${escapeHtml(s.year)} 年</div>
                            </div>
                        `;
                    }).join("")}
                </div>
                <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#786B61] px-1">
                    <div class="flex items-center gap-3.5">
                        <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-xs bg-[#8C6A4A]"></span> 資訊資管</span>
                        <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-xs bg-[#5A7260]"></span> 商管財經</span>
                        <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-xs bg-[#D4A359]"></span> 電機工程與其他</span>
                    </div>
                    <span>柱狀高度依各年度總招生名額繪製</span>
                </div>
            </div>

            <div class="lg:col-span-5 space-y-2.5">
                ${series.map(s => `
                    <div class="p-3.5 rounded-xl bg-[#F7F3EB] border border-[#E3DAC9] text-xs flex items-start justify-between gap-3">
                        <div>
                            <div class="font-semibold text-[#3B312B] tabular-nums">${escapeHtml(s.year)} 學年度 · 共 ${s.totalQuota.toLocaleString()} 名</div>
                            <div class="text-[#554840] mt-0.5 leading-relaxed">${escapeHtml(s.note)}</div>
                        </div>
                        <span class="shrink-0 px-2 py-0.5 rounded bg-[#FCF9F2] border border-[#E3DAC9] font-mono text-[11px] text-[#735438] font-medium tabular-nums">書審均 ${s.avgReviewWeight}%</span>
                    </div>
                `).join("")}
            </div>
        </div>
    `;

    // 落點區間參考（優先篩選最新 116 學年度技職特才正式簡章）
    const latest116 = officialRows.filter(r => String(r.academic_year) === "116" && !String(r.channel).includes("青年儲蓄"));
    const sampleRows = latest116.length > 0
        ? latest116
        : officialRows.length > 0
            ? officialRows.slice(0, 60)
            : (window.DEMO_BROCHURES || []).map(b => ({
                id: `demo-${b.id}`,
                academic_year: b.year,
                school_name: b.school,
                department_name: b.department,
                quota: b.quota,
                qualification_tags: b.tags || [],
                min_standard: b.minStandard,
                is_demo: true
            }));

    const score = communityState.placementScore;
    const buckets = { dream: [], target: [], safe: [] };

    sampleRows.forEach(item => {
        const tagCount = (item.qualification_tags || []).length;
        const quota = Number(item.quota) || 2;
        const isTopNational = /臺灣科技大學|臺北科技大學|雲林科技大學|高雄科技大學|臺北商業大學|臺灣大學|清華大學|陽明交通大學|成功大學|政治大學|中央大學/.test(item.school_name || "");
        const difficulty = (isTopNational ? 2 : 1) + (quota <= 2 ? 1 : 0) + (tagCount >= 3 ? 0 : 0);
        if (score < difficulty) buckets.dream.push(item);
        else if (score === difficulty) buckets.target.push(item);
        else buckets.safe.push(item);
    });

    const renderBucket = (title, badgeCls, icon, desc, items) => `
        <div class="rounded-xl border border-[#E3DAC9] bg-[#FCF9F2] p-4 space-y-3">
            <div class="flex items-center justify-between gap-2">
                <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold border ${badgeCls}">
                    <i class="ph ${icon} text-sm"></i> ${title}
                </span>
                <span class="text-xs font-semibold text-[#786B61] tabular-nums">${items.length} 校系</span>
            </div>
            <p class="text-[11px] text-[#786B61] leading-relaxed">${desc}</p>
            <div class="space-y-2 max-h-60 overflow-y-auto thin-scroll pr-1">
                ${items.length === 0
                    ? `<div class="p-3 rounded-lg bg-[#F7F3EB] text-center text-xs text-[#786B61]">目前強度條件下無此區間校系</div>`
                    : items.slice(0, 15).map(it => `
                        <div class="p-2.5 rounded-lg bg-[#F7F3EB] border border-[#E3DAC9] text-xs flex items-center justify-between gap-2">
                            <div class="min-w-0">
                                <div class="font-semibold text-[#3B312B] truncate">${escapeHtml(it.school_name)} <span class="text-[#735438]">${escapeHtml(it.department_name)}</span></div>
                                <div class="text-[11px] text-[#786B61] mt-0.5 tabular-nums">${escapeHtml(it.academic_year)} 年 · 名額 ${escapeHtml(it.quota)} 名 ${it.is_demo ? "· 模擬樣本" : "· 官方"}</div>
                            </div>
                            <button onclick="openBrochureModal('${escapeHtml(String(it.id))}')" class="shrink-0 text-[11px] font-medium text-[#735438] hover:underline">詳情</button>
                        </div>
                    `).join("")
                }
                ${items.length > 15 ? `<div class="text-center text-[11px] text-[#786B61] pt-1">僅列出前 15 所，完整共 ${items.length} 校系</div>` : ""}
            </div>
        </div>
    `;

    placementContainer.innerHTML = `
        ${renderBucket("夢幻衝刺", "bg-[#F9ECE9] text-[#A24A3C] border-[#E4C4BC]", "ph-flame", "頂尖國立或名額極少（≤2 名），建議搭配亮眼競賽／作品集衝刺。", buckets.dream)}
        ${renderBucket("目標校系", "bg-[#F3EBE0] text-[#735438] border-[#D9C7B0]", "ph-target", "條件契合度佳，適合作為主要備審與面試重點準備。", buckets.target)}
        ${renderBucket("安全保底", "bg-[#EBF1EC] text-[#3E5343] border-[#C5D4C8]", "ph-shield-check", "條件具明顯優勢或名額較充裕，建議配置 1～2 所降低落榜風險。", buckets.safe)}
    `;

    document.querySelectorAll(".placement-lvl-btn").forEach(btn => {
        const active = Number(btn.dataset.lvl) === score;
        btn.className = active
            ? "placement-lvl-btn px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#8C6A4A] text-[#FCF9F2] transition"
            : "placement-lvl-btn px-3 py-1.5 rounded-lg text-xs font-medium bg-[#F2ECE0] hover:bg-[#E9DEC9] text-[#554840] transition";
    });
}

function setInterviewCategoryFilter(cat) {
    communityState.categoryFilter = cat;
    renderInterviewWall();
}

function handleInterviewSearch(val) {
    communityState.searchKeyword = val.trim();
    renderInterviewWall();
}

function handleInterviewSubmit(event) {
    event.preventDefault();
    const school = document.getElementById("exp-school").value.trim();
    const dept = document.getElementById("exp-dept").value.trim();
    const year = document.getElementById("exp-year").value;
    const category = document.getElementById("exp-category").value;
    const resultTag = document.getElementById("exp-result").value.trim() || "匿名分享";
    const questionsRaw = document.getElementById("exp-questions").value.trim();
    const tips = document.getElementById("exp-tips").value.trim();

    if (!school || !dept || !questionsRaw) {
        showToast("請填寫學校、科系與至少一題面試題目。", "warning");
        return;
    }

    const questions = questionsRaw.split(/\r?\n/).map(q => q.trim()).filter(Boolean);
    const now = new Date();
    const pad = n => String(n).padStart(2, "0");
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

    communityState.userPosts.unshift({
        id: `user-exp-${Date.now()}`,
        year,
        category,
        school,
        department: dept,
        resultTag,
        questions,
        tips,
        isDemo: false,
        isLocalUser: true,
        createdAt: today
    });
    saveCommunityStorage();
    event.target.reset();
    renderInterviewWall();
    showToast("已新增你的匿名面試經驗（暫存於本機，並可複製提交給管理員審核上架）！", "success");
}

function deleteUserInterviewPost(id) {
    communityState.userPosts = communityState.userPosts.filter(p => p.id !== id);
    saveCommunityStorage();
    renderInterviewWall();
    showToast("已刪除該筆本機投稿。", "info");
}

async function copyInterviewPost(id) {
    const all = [...communityState.userPosts, ...DEMO_INTERVIEW_POSTS];
    const post = all.find(p => p.id === id);
    if (!post) return;
    const text = [
        `【特殊選才面試考古題分享】${post.year}學年度 ${post.school} ${post.department}（${post.resultTag}）`,
        "面試題目：",
        ...post.questions.map((q, i) => `${i + 1}. ${q}`),
        post.tips ? `備審與面試建議：${post.tips}` : ""
    ].filter(Boolean).join("\n");
    try {
        await navigator.clipboard.writeText(text);
        showToast("已複製面試題庫內容！", "success");
    } catch {
        showToast("瀏覽器不支援自動複製，請手動選取文字。", "warning");
    }
}

function renderInterviewWall() {
    const container = document.getElementById("interview-wall-list");
    if (!container) return;

    const allPosts = [...communityState.userPosts, ...DEMO_INTERVIEW_POSTS];
    const filtered = allPosts.filter(p => {
        const matchCat = communityState.categoryFilter === "all" || p.category === communityState.categoryFilter;
        const matchKw = !communityState.searchKeyword || (
            typeof matchesSmartSearch === "function"
                ? matchesSmartSearch([p.school, p.department, p.category, p.tips, ...(p.questions || [])], communityState.searchKeyword)
                : `${p.school} ${p.department} ${p.tips}`.toLowerCase().includes(communityState.searchKeyword.toLowerCase())
        );
        return matchCat && matchKw;
    });

    document.querySelectorAll(".exp-cat-btn").forEach(btn => {
        const active = btn.dataset.cat === communityState.categoryFilter;
        btn.className = active
            ? "exp-cat-btn px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#8C6A4A] text-[#FCF9F2] transition"
            : "exp-cat-btn px-3 py-1.5 rounded-lg text-xs font-medium bg-[#F2ECE0] hover:bg-[#E9DEC9] text-[#554840] transition";
    });

    if (filtered.length === 0) {
        container.innerHTML = `<div class="md:col-span-2 p-8 rounded-xl border border-[#E3DAC9] bg-[#FCF9F2] text-center text-xs text-[#786B61]">找不到符合條件的面試考古題或經驗分享。</div>`;
        return;
    }

    container.innerHTML = filtered.map(post => `
        <article class="paper-card card-hover ${post.isLocalUser ? "border-[#8C6A4A]" : ""} p-5 sm:p-6 flex flex-col justify-between gap-4">
            <div class="space-y-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-1.5">
                        <span class="px-2.5 py-0.5 rounded text-[11px] font-semibold bg-[#F3EBE0] text-[#735438] border border-[#D9C7B0] tabular-nums">${escapeHtml(post.year)} 學年度</span>
                        <span class="px-2.5 py-0.5 rounded text-[11px] font-medium bg-[#F2ECE0] text-[#554840]">${escapeHtml(post.category)}</span>
                        ${post.isDemo
                            ? `<span class="px-2 py-0.5 rounded text-[10px] font-medium bg-[#F9F0DE] text-[#7A561E] border border-[#E5CFA4]">展示範例</span>`
                            : `<span class="px-2 py-0.5 rounded text-[10px] font-medium bg-[#EBF1EC] text-[#3E5343] border border-[#C5D4C8]">我的匿名投稿</span>`
                        }
                    </div>
                    <span class="text-[11px] text-[#786B61] font-mono tabular-nums">${escapeHtml(post.createdAt)}</span>
                </div>

                <div>
                    <h4 class="font-bold text-[#3B312B] text-base font-serif">${escapeHtml(post.school)} <span class="text-[#735438]">${escapeHtml(post.department)}</span></h4>
                    <div class="text-xs text-[#3E5343] font-medium mt-0.5">${escapeHtml(post.resultTag)}</div>
                </div>

                <div class="p-4 rounded-xl bg-[#F7F3EB] border border-[#E3DAC9] space-y-1.5">
                    <div class="text-[11px] font-semibold text-[#554840] flex items-center gap-1.5">
                        <i class="ph ph-chats-circle text-[#8C6A4A] text-sm"></i> 面試考古題紀錄
                    </div>
                    <ol class="list-decimal list-inside space-y-1.5 text-xs text-[#554840] leading-relaxed">
                        ${(post.questions || []).map(q => `<li>${escapeHtml(q)}</li>`).join("")}
                    </ol>
                </div>

                ${post.tips ? `<p class="text-xs text-[#554840] leading-relaxed"><strong class="text-[#3B312B]">備審與準備心得：</strong>${escapeHtml(post.tips)}</p>` : ""}
            </div>

            <div class="flex items-center justify-between gap-2 pt-3 border-t border-[#E3DAC9] text-xs">
                <button onclick="copyInterviewPost('${escapeHtml(post.id)}')" class="text-[#735438] hover:underline font-medium inline-flex items-center gap-1">
                    <i class="ph ph-copy"></i> 複製題目與心得
                </button>
                ${post.isLocalUser ? `
                    <button onclick="deleteUserInterviewPost('${escapeHtml(post.id)}')" class="text-[#786B61] hover:text-[#A24A3C] inline-flex items-center gap-1">
                        <i class="ph ph-trash"></i> 刪除
                    </button>
                ` : ""}
            </div>
        </article>
    `).join("");
}

function renderInsightsTab() {
    renderTrendsAndPlacement();
    renderInterviewWall();
}

window.addEventListener("DOMContentLoaded", function () {
    loadCommunityStorage();
    renderInsightsTab();
});
