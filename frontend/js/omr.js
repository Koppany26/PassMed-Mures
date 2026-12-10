// PassMed - Papíralapú válaszlap generálás és OMR képelemzés (HTML5 Canvas)

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

function escapeHtml(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * Nyomtatható papíralapú válaszlap + kérdéssor megnyitása külön ablakban.
 * A négy sarokban található fekete illesztőjel segíti a fotó alapú OMR kiértékelést.
 */
export function openPrintableAnswerSheet({ sheet, test, questions, studentName = '' }) {
    const maxCols = Math.max(4, ...questions.map(q => Math.min(LETTERS.length, (q.options || []).length)));
    const cols = LETTERS.slice(0, maxCols);

    const bubbleRowsHtml = questions.map((q, idx) => {
        const optCount = (q.options || []).length;
        const cells = cols.map((letter, colIdx) => {
            if (colIdx >= optCount) return '<td class="bubble-cell empty"></td>';
            return `<td class="bubble-cell"><span class="bubble">${letter}</span></td>`;
        }).join('');
        return `<tr><td class="q-num">${idx + 1}.</td>${cells}</tr>`;
    }).join('');

    const questionTextHtml = questions.map((q, idx) => {
        const optsHtml = (q.options || []).map((opt, oi) =>
            `<li><strong>${LETTERS[oi] || (oi + 1)})</strong> ${escapeHtml(opt.optionText)}</li>`
        ).join('');
        return `
            <div class="print-question">
                <p><strong>${idx + 1}. ${escapeHtml(q.questionText)}</strong></p>
                <ul>${optsHtml}</ul>
            </div>
        `;
    }).join('');

    const html = `<!DOCTYPE html>
<html lang="hu">
<head>
<meta charset="UTF-8">
<title>PassMed Válaszlap - ${escapeHtml(test.title)}</title>
<style>
    * { box-sizing: border-box; font-family: "Segoe UI", Arial, sans-serif; }
    body { margin: 0; padding: 20px; background: #f4f5f7; color: #111; }
    .toolbar { max-width: 780px; margin: 0 auto 16px; display: flex; gap: 12px; align-items: center; justify-content: space-between; }
    .toolbar button { padding: 10px 18px; border: 0; border-radius: 8px; background: #667eea; color: #fff; font-weight: 700; cursor: pointer; }
    .sheet-page {
        position: relative;
        max-width: 780px;
        margin: 0 auto 24px;
        background: #fff;
        padding: 36px 42px;
        border: 2px solid #222;
    }
    .fiducial {
        position: absolute;
        width: 22px;
        height: 22px;
        background: #000;
    }
    .fid-tl { top: 10px; left: 10px; }
    .fid-tr { top: 10px; right: 10px; }
    .fid-bl { bottom: 10px; left: 10px; }
    .fid-br { bottom: 10px; right: 10px; }
    .sheet-header {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        border-bottom: 2px solid #111;
        padding-bottom: 10px;
        margin-bottom: 14px;
    }
    .sheet-code {
        font-family: monospace;
        font-size: 16px;
        font-weight: 700;
        border: 2px solid #111;
        padding: 4px 10px;
    }
    .instructions { font-size: 13px; margin: 0 0 14px; color: #333; }
    table.omr-grid {
        width: 100%;
        border-collapse: collapse;
        border: 2px solid #111;
    }
    table.omr-grid th, table.omr-grid td {
        border: 1px solid #bbb;
        padding: 6px 8px;
        text-align: center;
    }
    table.omr-grid th { background: #eee; font-size: 13px; }
    .q-num { font-weight: 700; width: 48px; }
    .bubble {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 24px;
        border: 2px solid #111;
        border-radius: 50%;
        font-size: 12px;
        font-weight: 700;
    }
    .questions-page {
        max-width: 780px;
        margin: 0 auto;
        background: #fff;
        padding: 32px 38px;
        border: 1px solid #ddd;
        page-break-before: always;
    }
    .print-question { margin-bottom: 14px; font-size: 14px; }
    .print-question ul { list-style: none; padding-left: 14px; margin: 6px 0 0; }
    .print-question li { margin-bottom: 3px; }
    @media print {
        body { background: #fff; padding: 0; }
        .no-print { display: none !important; }
        .sheet-page, .questions-page { border-color: #000; margin: 0; max-width: none; }
    }
</style>
</head>
<body>
    <div class="toolbar no-print">
        <span><strong>Válaszlap kód:</strong> ${escapeHtml(sheet.sheetCode)} — Nyomtasd ki, satírozd be a válaszokat, majd töltsd fel a fotót a javításhoz!</span>
        <button onclick="window.print()">Nyomtatás / Mentés PDF-be</button>
    </div>

    <section class="sheet-page">
        <div class="fiducial fid-tl"></div>
        <div class="fiducial fid-tr"></div>
        <div class="fiducial fid-bl"></div>
        <div class="fiducial fid-br"></div>

        <div class="sheet-header">
            <div>
                <h2 style="margin:0 0 4px;">PassMed — Papíralapú Válaszlap</h2>
                <div><strong>Teszt:</strong> ${escapeHtml(test.title)}</div>
                <div><strong>Név:</strong> ${escapeHtml(studentName || '____________________________________')} &nbsp; <strong>Dátum:</strong> ______________</div>
            </div>
            <div class="sheet-code">${escapeHtml(sheet.sheetCode)}</div>
        </div>
        <p class="instructions">Satírozd be sötét tollal vagy ceruzával a helyes válasz(ok) körét! Fotózáskor a 4 fekete sarokjel látszódjon a képen.</p>

        <table class="omr-grid">
            <thead>
                <tr>
                    <th>#</th>
                    ${cols.map(letter => `<th>${letter}</th>`).join('')}
                </tr>
            </thead>
            <tbody>
                ${bubbleRowsHtml}
            </tbody>
        </table>
    </section>

    <section class="questions-page">
        <h2 style="margin-top:0;">Kérdéssor — ${escapeHtml(test.title)}</h2>
        ${questionTextHtml}
    </section>
</body>
</html>`;

    const popup = window.open('', '_blank', 'width=900,height=950');
    if (!popup) {
        throw new Error('A böngésző blokkolta a nyomtatható ablakot. Engedélyezd a felugró ablakokat ezen az oldalon.');
    }
    popup.document.open();
    popup.document.write(html);
    popup.document.close();
}

/**
 * Kliensoldali OMR képelemzés (HTML5 Canvas):
 * Megkeresi a válaszlap rácsának tartományát, majd minden kérdés sorában és opció oszlopában
 * megméri a sötét pixelek arányát a papír háttérhez képest.
 * Visszaadja a felismert optionIds tömböt és megbízhatósági (confidence) értéket kérdésenként.
 */
export async function analyzeAnswerSheetImage(file, questions) {
    const imgUrl = URL.createObjectURL(file);
    try {
        const img = await new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = () => reject(new Error('A kép nem olvasható be.'));
            image.src = imgUrl;
        });

        const maxDim = 1000;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const width = Math.max(60, Math.round(img.width * scale));
        const height = Math.max(60, Math.round(img.height * scale));

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, width, height);

        const { data } = ctx.getImageData(0, 0, width, height);
        const gray = new Uint8Array(width * height);
        let lumaSum = 0;
        for (let i = 0, p = 0; i < data.length; i += 4, p++) {
            const l = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
            gray[p] = l;
            lumaSum += l;
        }
        const meanLuma = lumaSum / gray.length;
        const darkThreshold = Math.min(145, Math.max(60, meanLuma * 0.68));

        // 1. Megkeressük a sötét tartalom (sarokjelek / táblázat) befoglaló keretét
        let minX = width, maxX = 0, minY = height, maxY = 0;
        for (let y = Math.floor(height * 0.02); y < Math.floor(height * 0.98); y++) {
            for (let x = Math.floor(width * 0.02); x < Math.floor(width * 0.98); x++) {
                if (gray[y * width + x] < darkThreshold) {
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                    if (y < minY) minY = y;
                    if (y > maxY) maxY = y;
                }
            }
        }

        if (maxX - minX < width * 0.25 || maxY - minY < height * 0.25) {
            minX = Math.floor(width * 0.08);
            maxX = Math.floor(width * 0.92);
            minY = Math.floor(height * 0.18);
            maxY = Math.floor(height * 0.92);
        }

        // A válaszrács a kereten belül a fejléc alatt kezdődik (~24%-tól ~94%-ig)
        const boxW = maxX - minX;
        const boxH = maxY - minY;
        const gridTop = minY + boxH * 0.25;
        const gridBottom = minY + boxH * 0.94;
        const gridLeft = minX + boxW * 0.14; // első oszlop a sorszám (#)
        const gridRight = minX + boxW * 0.96;

        const maxCols = Math.max(4, ...questions.map(q => Math.min(LETTERS.length, (q.options || []).length)));
        const rowCount = Math.max(1, questions.length);
        const rowH = (gridBottom - gridTop) / rowCount;
        const colW = (gridRight - gridLeft) / maxCols;

        const results = [];
        for (let r = 0; r < questions.length; r++) {
            const q = questions[r];
            const opts = q.options || [];
            const cellScores = [];

            for (let c = 0; c < opts.length && c < maxCols; c++) {
                const cx = gridLeft + (c + 0.5) * colW;
                const cy = gridTop + (r + 0.5) * rowH;
                const rx = Math.max(3, Math.floor(colW * 0.24));
                const ry = Math.max(3, Math.floor(rowH * 0.28));

                let darkPixels = 0;
                let totalPixels = 0;
                for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(height - 1, Math.ceil(cy + ry)); y++) {
                    for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(width - 1, Math.ceil(cx + rx)); x++) {
                        totalPixels++;
                        if (gray[y * width + x] < darkThreshold) darkPixels++;
                    }
                }
                const fillRatio = totalPixels > 0 ? darkPixels / totalPixels : 0;
                cellScores.push({ optionId: opts[c].id, fillRatio });
            }

            if (cellScores.length === 0) {
                results.push({ questionId: q.id, optionIds: [], confidence: 0, needsReview: true });
                continue;
            }

            // Relatív sötétség alapú felismerés: az üres körnek van egy alap kontúr-sötétsége (pl. 0.08–0.18),
            // a besatírozott kör ennél jelentősen sötétebb (+0.16 vagy >= 0.34)
            const sorted = [...cellScores].sort((a, b) => a.fillRatio - b.fillRatio);
            const baseline = sorted[0].fillRatio;
            const marked = cellScores.filter(c => c.fillRatio >= Math.max(0.32, baseline + 0.16));

            let selectedIds = [];
            let confidence = 0.45;
            if (q.answerType === 'SINGLE' && marked.length > 1) {
                const strongest = [...marked].sort((a, b) => b.fillRatio - a.fillRatio);
                selectedIds = [strongest[0].optionId];
                const gap = strongest[0].fillRatio - strongest[1].fillRatio;
                confidence = Math.min(0.92, Math.max(0.4, 0.5 + gap * 2));
            } else if (marked.length > 0) {
                selectedIds = marked.map(m => m.optionId);
                const minMarked = Math.min(...marked.map(m => m.fillRatio));
                const margin = minMarked - baseline;
                confidence = Math.min(0.96, Math.max(0.5, 0.55 + margin * 1.4));
            } else {
                confidence = 0.4;
            }

            results.push({
                questionId: q.id,
                optionIds: selectedIds,
                confidence: Number(confidence.toFixed(2)),
                needsReview: confidence < 0.78 || marked.length === 0,
            });
        }

        return results;
    } finally {
        URL.revokeObjectURL(imgUrl);
    }
}
