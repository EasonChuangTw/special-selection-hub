/**
 * 管理員專用：CSV 拖曳批次匯入簡章（public.brochures）與交叉查榜（public.cross_admissions）
 * 依 AGENTS.md 規範：
 * - 僅 role = 'admin' 可執行寫入（並受 Supabase RLS 強制保護）。
 * - 預設 is_official = false，需管理員明確勾選核實才標記官方資料。
 * - cross_admissions 僅允許匯入公開遮罩姓名與榜單資訊，嚴禁寫入私密個資。
 */

const csvImporterState = {
    target: "brochures",
    fileName: "",
    parsedRows: [],
    validPayloads: [],
    invalidCount: 0
};

function parseCsvText(rawText) {
    const text = String(rawText || "").replace(/^\uFEFF/, "");
    const rows = [];
    let currentRow = [];
    let field = "";
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        const next = text[i + 1];

        if (inQuotes) {
            if (ch === '"' && next === '"') {
                field += '"';
                i++;
            } else if (ch === '"') {
                inQuotes = false;
            } else {
                field += ch;
            }
        } else {
            if (ch === '"') {
                inQuotes = true;
            } else if (ch === ",") {
                currentRow.push(field.trim());
                field = "";
            } else if (ch === "\r" && next === "\n") {
                currentRow.push(field.trim());
                if (currentRow.some(cell => cell !== "")) rows.push(currentRow);
                currentRow = [];
                field = "";
                i++;
            } else if (ch === "\n" || ch === "\r") {
                currentRow.push(field.trim());
                if (currentRow.some(cell => cell !== "")) rows.push(currentRow);
                currentRow = [];
                field = "";
            } else {
                field += ch;
            }
        }
    }
    currentRow.push(field.trim());
    if (currentRow.some(cell => cell !== "")) rows.push(currentRow);
    return rows;
}

function getCsvField(rowObj, aliases) {
    for (const key of aliases) {
        if (rowObj[key] !== undefined && String(rowObj[key]).trim() !== "") {
            return String(rowObj[key]).trim();
        }
    }
    return "";
}

function setCsvImportTarget(target) {
    csvImporterState.target = target === "cross_admissions" ? "cross_admissions" : "brochures";
    csvImporterState.fileName = "";
    csvImporterState.parsedRows = [];
    csvImporterState.validPayloads = [];
    csvImporterState.invalidCount = 0;

    const fileInput = document.getElementById("csv-import-file");
    if (fileInput) fileInput.value = "";
    renderCsvImportPreview();
}

function downloadCsvTemplate() {
    const isBrochures = csvImporterState.target === "brochures";
    const content = isBrochures
        ? [
            "學年度,招生管道,學群類別,學校名稱,科系名稱,招生名額,甄審項目與標準,資格標籤,官方簡章網址,報考資格詳細說明,歷年備註",
            "116,四技二專聯合招生,資訊與資管類,國立臺灣科技大學,資訊管理系,4,書面審查 45% + 面試 55%,全國技藝競賽前3名|乙級技術士證照|APCS 5級分以上,https://www.jctv.ntut.edu.tw/enter42/s42/,請填寫正式簡章原文重點,請填寫歷年參考重點"
        ].join("\r\n") + "\r\n"
        : [
            "學年度,遮罩姓名,准考證號,錄取學校,錄取科系,正備取類型,名次標示,名次序號,官方來源網址",
            "116,陳○宇,4201089,國立臺灣科技大學,資訊管理系,正取,正取第 1 名,1,https://www.jctv.ntut.edu.tw/enter42/s42/"
        ].join("\r\n") + "\r\n";

    const blob = new Blob(["\uFEFF" + content], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = isBrochures ? "brochures_template.csv" : "cross_admissions_template.csv";
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已下載 ${a.download}（UTF-8 with BOM，Excel 可直接開啟編輯）`, "success");
}

function handleCsvDragOver(event) {
    event.preventDefault();
    const zone = document.getElementById("csv-dropzone");
    if (zone) zone.classList.add("border-[#8C6A4A]", "bg-[#F3EBE0]");
}

function handleCsvDragLeave(event) {
    event.preventDefault();
    const zone = document.getElementById("csv-dropzone");
    if (zone) zone.classList.remove("border-[#8C6A4A]", "bg-[#F3EBE0]");
}

function handleCsvDrop(event) {
    event.preventDefault();
    handleCsvDragLeave(event);
    const file = event.dataTransfer?.files?.[0];
    if (file) processCsvFile(file);
}

function handleCsvFileSelect(event) {
    const file = event.target?.files?.[0];
    if (file) processCsvFile(file);
}

function processCsvFile(file) {
    if (!file.name.toLowerCase().endsWith(".csv")) {
        showToast("請上傳 .csv 格式檔案。", "warning");
        return;
    }
    if (file.size > 5 * 1024 * 1024) {
        showToast("CSV 檔案大小請勿超過 5 MB。", "warning");
        return;
    }

    const reader = new FileReader();
    reader.onload = function () {
        const matrix = parseCsvText(reader.result);
        if (matrix.length < 2) {
            showToast("CSV 檔案內沒有足夠的標題列與資料列。", "warning");
            return;
        }

        const headers = matrix[0].map(h => h.trim());
        const isOfficial = Boolean(document.getElementById("csv-import-official")?.checked);
        const parsedRows = [];
        const validPayloads = [];
        let invalidCount = 0;

        for (let i = 1; i < matrix.length; i++) {
            const cells = matrix[i];
            const rowObj = {};
            for (let c = 0; c < headers.length; c++) {
                rowObj[headers[c]] = cells[c] ?? "";
            }

            if (csvImporterState.target === "brochures") {
                const year = Number(getCsvField(rowObj, ["學年度", "academic_year", "year"]));
                const channel = getCsvField(rowObj, ["招生管道", "channel"]) || "四技二專聯合招生";
                const category = getCsvField(rowObj, ["學群類別", "學群", "category"]) || "資訊與資管類";
                const school = getCsvField(rowObj, ["學校名稱", "學校", "school_name", "school"]);
                const dept = getCsvField(rowObj, ["科系名稱", "科系", "department_name", "department"]);
                const quotaRaw = getCsvField(rowObj, ["招生名額", "名額", "quota"]);
                const quota = quotaRaw === "" ? 0 : Number(quotaRaw);
                const minStandard = getCsvField(rowObj, ["甄審項目與標準", "最低錄取標準", "min_standard"]);
                const tagsRaw = getCsvField(rowObj, ["資格標籤", "qualification_tags", "tags"]);
                const tags = tagsRaw ? tagsRaw.split(/[|｜;；、]/).map(t => t.trim()).filter(Boolean) : [];
                const officialUrl = getCsvField(rowObj, ["官方簡章網址", "official_url", "url"]) || null;
                const detail = getCsvField(rowObj, ["報考資格詳細說明", "requirements_detail"]) || null;
                const notes = getCsvField(rowObj, ["歷年備註", "historical_notes"]) || null;

                const errors = [];
                if (!Number.isInteger(year) || year < 100 || year > 200) errors.push("學年度格式錯誤");
                if (!school) errors.push("缺少學校名稱");
                if (!dept) errors.push("缺少科系名稱");
                if (Number.isNaN(quota) || quota < 0) errors.push("名額需為非負整數");

                const payload = {
                    academic_year: year,
                    channel,
                    category,
                    school_name: school,
                    department_name: dept,
                    quota,
                    min_standard: minStandard || null,
                    qualification_tags: tags,
                    official_url: officialUrl,
                    requirements_detail: detail,
                    historical_notes: notes,
                    is_official: isOfficial
                };

                if (errors.length === 0) {
                    validPayloads.push(payload);
                    parsedRows.push({ line: i + 1, valid: true, summary: `${year} · ${school} ${dept}（名額 ${quota}）`, extra: `${channel} / ${category}`, errors: [] });
                } else {
                    invalidCount++;
                    parsedRows.push({ line: i + 1, valid: false, summary: `${school || "(空校名)"} ${dept || "(空科系)"}`, extra: errors.join("、"), errors });
                }
            } else {
                const year = Number(getCsvField(rowObj, ["學年度", "academic_year", "year"]));
                const maskedName = getCsvField(rowObj, ["遮罩姓名", "masked_name", "name"]);
                const examNumber = getCsvField(rowObj, ["准考證號", "exam_number"]);
                const school = getCsvField(rowObj, ["錄取學校", "學校名稱", "school_name", "school"]);
                const dept = getCsvField(rowObj, ["錄取科系", "科系名稱", "department_name", "department"]);
                const admissionType = getCsvField(rowObj, ["正備取類型", "admission_type"]) || "正取";
                const rankLabel = getCsvField(rowObj, ["名次標示", "rank_label"]) || admissionType;
                const rankOrderRaw = getCsvField(rowObj, ["名次序號", "rank_order"]);
                const rankOrder = rankOrderRaw === "" ? null : Number(rankOrderRaw);
                const sourceUrl = getCsvField(rowObj, ["官方來源網址", "source_url", "url"]) || null;

                const errors = [];
                if (!Number.isInteger(year) || year < 100 || year > 200) errors.push("學年度錯誤");
                if (!maskedName) errors.push("缺少遮罩姓名");
                if (!examNumber) errors.push("缺少准考證號");
                if (!school || !dept) errors.push("缺少錄取校系");
                if (!["正取", "備取"].includes(admissionType)) errors.push("正備取類型僅限「正取」或「備取」");

                const payload = {
                    academic_year: year,
                    masked_name: maskedName,
                    exam_number: examNumber,
                    school_name: school,
                    department_name: dept,
                    admission_type: admissionType,
                    rank_label: rankLabel,
                    rank_order: Number.isNaN(rankOrder) ? null : rankOrder,
                    source_url: sourceUrl,
                    is_official: isOfficial
                };

                if (errors.length === 0) {
                    validPayloads.push(payload);
                    parsedRows.push({ line: i + 1, valid: true, summary: `${year} · ${maskedName}（${examNumber}）→ ${school} ${dept}`, extra: rankLabel, errors: [] });
                } else {
                    invalidCount++;
                    parsedRows.push({ line: i + 1, valid: false, summary: `${maskedName || "(空姓名)"} ${examNumber || ""}`, extra: errors.join("、"), errors });
                }
            }
        }

        csvImporterState.fileName = file.name;
        csvImporterState.parsedRows = parsedRows;
        csvImporterState.validPayloads = validPayloads;
        csvImporterState.invalidCount = invalidCount;
        renderCsvImportPreview();
        showToast(`已解析 ${file.name}：有效 ${validPayloads.length} 筆，異常 ${invalidCount} 筆。`, invalidCount > 0 ? "warning" : "success");
    };
    reader.readAsText(file, "utf-8");
}

function syncCsvOfficialFlag() {
    const isOfficial = Boolean(document.getElementById("csv-import-official")?.checked);
    for (const p of csvImporterState.validPayloads) {
        p.is_official = isOfficial;
    }
}

function renderCsvImportPreview() {
    const previewBox = document.getElementById("csv-import-preview");
    const runBtn = document.getElementById("csv-import-submit-btn");
    const statusText = document.getElementById("csv-import-filename");

    if (statusText) {
        statusText.textContent = csvImporterState.fileName
            ? `已載入檔案：${csvImporterState.fileName}（共 ${csvImporterState.parsedRows.length} 列）`
            : "拖曳 CSV 檔案到此處，或點擊選擇檔案（UTF-8 / Excel CSV）";
    }

    if (!previewBox || !runBtn) return;

    if (csvImporterState.parsedRows.length === 0) {
        previewBox.classList.add("hidden");
        previewBox.innerHTML = "";
        runBtn.disabled = true;
        return;
    }

    runBtn.disabled = csvImporterState.validPayloads.length === 0;
    previewBox.classList.remove("hidden");
    previewBox.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs mb-2">
            <div class="flex items-center gap-2">
                <span class="px-2.5 py-0.5 rounded-full bg-[#EBF1EC] text-[#3E5343] border border-[#C5D4C8] font-semibold">有效 ${csvImporterState.validPayloads.length} 筆</span>
                ${csvImporterState.invalidCount > 0
                    ? `<span class="px-2.5 py-0.5 rounded-full bg-[#F9ECE9] text-[#A24A3C] border border-[#E4C4BC] font-semibold">略過異常 ${csvImporterState.invalidCount} 筆</span>`
                    : `<span class="text-[#786B61]">全部資料格式驗證通過</span>`}
            </div>
            <span class="text-[#786B61] tabular-nums">預覽前 ${Math.min(20, csvImporterState.parsedRows.length)} 列</span>
        </div>
        <div class="max-h-52 overflow-y-auto rounded-xl border border-[#E3DAC9] divide-y divide-[#E3DAC9] text-xs thin-scroll">
            ${csvImporterState.parsedRows.slice(0, 20).map(r => `
                <div class="px-3 py-2 flex items-center justify-between gap-3 ${r.valid ? "bg-[#FCF9F2]" : "bg-[#F9ECE9]/70"}">
                    <div class="min-w-0">
                        <span class="font-mono text-[11px] text-[#786B61] mr-1.5">L${r.line}</span>
                        <span class="font-medium ${r.valid ? "text-[#3B312B]" : "text-[#A24A3C]"}">${escapeHtml(r.summary)}</span>
                    </div>
                    <span class="shrink-0 text-[11px] ${r.valid ? "text-[#3E5343]" : "text-[#A24A3C] font-semibold"}">${escapeHtml(r.extra)}</span>
                </div>
            `).join("")}
        </div>
    `;
}

async function executeCsvBatchImport() {
    if (!appState.supabase || !isAdmin()) {
        showToast("僅管理員帳號可執行批次匯入。", "warning");
        return;
    }
    if (csvImporterState.validPayloads.length === 0) {
        showToast("目前沒有可匯入的有效資料列。", "warning");
        return;
    }

    syncCsvOfficialFlag();
    const btn = document.getElementById("csv-import-submit-btn");
    btn.disabled = true;
    btn.textContent = "批次寫入中...";

    try {
        const chunkSize = 50;
        let importedCount = 0;
        for (let i = 0; i < csvImporterState.validPayloads.length; i += chunkSize) {
            const batch = csvImporterState.validPayloads.slice(i, i + chunkSize);
            let res;
            if (csvImporterState.target === "brochures") {
                res = await appState.supabase
                    .from("brochures")
                    .upsert(batch, { onConflict: "academic_year,channel,school_name,department_name" });
            } else {
                res = await appState.supabase
                    .from("cross_admissions")
                    .insert(batch);
            }
            if (res.error) {
                showToast(`第 ${i + 1} 筆起匯入失敗：${res.error.message}`, "warning");
                return;
            }
            importedCount += batch.length;
        }

        if (csvImporterState.target === "brochures") {
            await loadBrochuresFromDb();
        } else if (canAccessCrossLookup()) {
            await loadCrossAdmissions();
        }

        showToast(`批次匯入成功！共寫入 ${importedCount} 筆至 public.${csvImporterState.target}。`, "success");
        setCsvImportTarget(csvImporterState.target);
    } finally {
        btn.disabled = false;
        btn.textContent = "確認批次寫入 Supabase";
    }
}
