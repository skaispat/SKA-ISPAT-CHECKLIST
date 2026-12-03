import { parseImageUrls } from "./taskImages"

// ---- Tunables -------------------------------------------------------------
const IMAGE_MAX_PX = 1000         // longest side of embedded image (sharp at print size, keeps PDF reasonable)
const IMAGE_JPEG_QUALITY = 0.75
const IMAGE_FETCH_TIMEOUT_MS = 20000
const IMAGE_CONCURRENCY = 4
const THUMB_MM = 60               // square box each image is fitted into (images get a full-width row)
const THUMB_GAP_MM = 3
const IMAGE_LABEL_MM = 5          // height of the "Before images" / "Uploaded images" caption
const CELL_PAD_MM = 1.5
const TEXT_MAX_CHARS = 400
const BODY_FONT_PT = 7

export class ExportCancelledError extends Error {
    constructor() {
        super("Export cancelled")
        this.name = "ExportCancelledError"
    }
}

// ---- Formatting helpers (IST) ----------------------------------------------
const formatDateIST = (value, withTime) => {
    if (!value) return "-"
    const raw = String(value).trim()
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        const [y, m, d] = raw.split("-").map(Number)
        return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", {
            timeZone: "UTC", day: "2-digit", month: "short", year: "numeric"
        })
    }
    const hasTz = /([zZ]|[+-]\d{2}(:?\d{2})?)$/.test(raw)
    const parsed = new Date(hasTz ? raw : raw.replace(" ", "T") + "Z")
    if (isNaN(parsed.getTime())) return raw
    return parsed.toLocaleString("en-GB", {
        timeZone: "Asia/Kolkata",
        day: "2-digit", month: "short", year: "numeric",
        ...(withTime ? { hour: "2-digit", minute: "2-digit", hour12: true } : {})
    })
}

const clip = (text, max = TEXT_MAX_CHARS) => {
    const s = text == null ? "" : String(text).trim()
    return s.length > max ? s.slice(0, max - 1) + "…" : s
}

const formatList = (value) => {
    if (Array.isArray(value)) return value.filter(Boolean).join(", ")
    return value ? String(value) : ""
}

// ---- Image loading ---------------------------------------------------------
const looksLikeHeic = async (url, blob) => {
    const clean = url.toLowerCase().split("?")[0]
    if (clean.endsWith(".heic") || clean.endsWith(".heif")) return true
    const mime = (blob.type || "").toLowerCase()
    if (mime.includes("heic") || mime.includes("heif")) return true
    if (blob.size < 16) return false
    try {
        const head = new TextDecoder("ascii").decode(await blob.slice(0, 64).arrayBuffer())
        return head.includes("ftyp") &&
            ["heic", "heix", "hevc", "hevx", "mif1", "msf1", "heif", "heim", "heis"].some(b => head.includes(b))
    } catch {
        return false
    }
}

const convertHeic = async (blob) => {
    try {
        const { heicTo } = await import("heic-to")
        return await heicTo({ blob, type: "image/jpeg", quality: 0.85 })
    } catch {
        const mod = await import("heic2any")
        const heic2any = mod.default || mod
        const typed = blob.type ? blob : new Blob([blob], { type: "image/heic" })
        const res = await heic2any({ blob: typed, toType: "image/jpeg", quality: 0.85 })
        return Array.isArray(res) ? res[0] : res
    }
}

const blobToScaledJpeg = async (blob) => {
    const objectUrl = URL.createObjectURL(blob)
    try {
        const img = new Image()
        img.decoding = "async"
        img.src = objectUrl
        await img.decode()
        const w = img.naturalWidth, h = img.naturalHeight
        if (!w || !h) throw new Error("Empty image")
        const scale = Math.min(1, IMAGE_MAX_PX / Math.max(w, h))
        const cw = Math.max(1, Math.round(w * scale))
        const ch = Math.max(1, Math.round(h * scale))
        const canvas = document.createElement("canvas")
        canvas.width = cw
        canvas.height = ch
        const ctx = canvas.getContext("2d")
        ctx.fillStyle = "#ffffff" // flatten transparency (PNG) onto white
        ctx.fillRect(0, 0, cw, ch)
        ctx.drawImage(img, 0, 0, cw, ch)
        const dataUrl = canvas.toDataURL("image/jpeg", IMAGE_JPEG_QUALITY)
        canvas.width = canvas.height = 0 // release memory early
        return { dataUrl, width: cw, height: ch }
    } finally {
        URL.revokeObjectURL(objectUrl)
    }
}

const loadImageForPdf = async (url, isCancelled) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS)
    try {
        const res = await fetch(url, { signal: controller.signal })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        let blob = await res.blob()
        if (isCancelled()) throw new ExportCancelledError()
        if ((blob.type || "").includes("pdf") || url.toLowerCase().split("?")[0].endsWith(".pdf")) {
            return { kind: "file", label: "PDF" }
        }
        if (await looksLikeHeic(url, blob)) blob = await convertHeic(blob)
        return { kind: "image", ...(await blobToScaledJpeg(blob)) }
    } finally {
        clearTimeout(timer)
    }
}

const loadAllImages = async (urls, { isCancelled, onProgress }) => {
    const unique = [...new Set(urls)]
    const results = new Map()
    let next = 0, done = 0
    onProgress?.(0, unique.length)

    const worker = async () => {
        while (next < unique.length) {
            if (isCancelled()) throw new ExportCancelledError()
            const url = unique[next++]
            try {
                results.set(url, await loadImageForPdf(url, isCancelled))
            } catch (err) {
                if (err instanceof ExportCancelledError) throw err
                console.warn("PDF export: could not load image", url, err)
                results.set(url, { kind: "error" })
            }
            done++
            onProgress?.(done, unique.length)
        }
    }

    await Promise.all(Array.from({ length: Math.min(IMAGE_CONCURRENCY, unique.length) }, worker))
    return results
}

// ---- Unicode text (Hindi etc.) ------------------------------------------------
// jsPDF's built-in fonts only cover Latin (WinAnsi) and it cannot shape complex scripts
// like Devanagari (matras / conjuncts). Text containing such characters is rendered by the
// browser onto a high-resolution canvas (correct shaping, system Hindi fonts) and embedded
// as a transparent PNG instead.
const WIN_ANSI_SAFE = /^[\t\n\r\u0020-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC]*$/
const needsCanvasText = (text) => !!text && !WIN_ANSI_SAFE.test(String(text))

const CANVAS_PX_PER_MM = 12 // ~300 dpi
const PT_TO_MM = 0.3528
const CANVAS_FONT_STACK = '"Noto Sans Devanagari", "Nirmala UI", "Mangal", "Kohinoor Devanagari", "Noto Sans", Arial, Helvetica, sans-serif'
const CANVAS_LINE_FACTOR = 1.45 // extra room for Devanagari vowel signs above/below

const wrapCanvasText = (ctx, text, maxWidthPx) => {
    const lines = []
    String(text).split("\n").forEach(paragraph => {
        const words = paragraph.split(/(\s+)/).filter(w => w.length)
        let line = ""
        const pushLongWord = (word) => {
            // Break a single word that is wider than the cell, by characters (grapheme-safe)
            const chars = typeof Intl !== "undefined" && Intl.Segmenter
                ? [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(word)].map(s => s.segment)
                : [...word]
            let part = ""
            chars.forEach(ch => {
                if (ctx.measureText(part + ch).width > maxWidthPx && part) {
                    lines.push(part)
                    part = ch
                } else {
                    part += ch
                }
            })
            return part
        }
        words.forEach(word => {
            const candidate = line + word
            if (ctx.measureText(candidate).width <= maxWidthPx) {
                line = candidate
            } else if (/^\s+$/.test(word)) {
                // whitespace that overflows: wrap here
                if (line) lines.push(line.trimEnd())
                line = ""
            } else {
                if (line.trim()) lines.push(line.trimEnd())
                line = ctx.measureText(word).width > maxWidthPx ? pushLongWord(word) : word
            }
        })
        lines.push(line.trimEnd())
    })
    return lines
}

/**
 * Render text to a transparent PNG that fits widthMm.
 * @returns {{ dataUrl: string, widthMm: number, heightMm: number } | null}
 */
const renderTextImage = (text, { widthMm, fontSizePt, color = [20, 20, 20], bold = false }) => {
    if (typeof document === "undefined") return null
    try {
        const fontPx = fontSizePt * PT_TO_MM * CANVAS_PX_PER_MM
        const font = `${bold ? "bold " : ""}${fontPx}px ${CANVAS_FONT_STACK}`
        const maxWidthPx = Math.floor(widthMm * CANVAS_PX_PER_MM)

        const measureCanvas = document.createElement("canvas")
        const mctx = measureCanvas.getContext("2d")
        mctx.font = font
        const lines = wrapCanvasText(mctx, text, maxWidthPx)

        const lineHeightPx = fontPx * CANVAS_LINE_FACTOR
        const canvas = document.createElement("canvas")
        canvas.width = maxWidthPx
        canvas.height = Math.max(1, Math.ceil(lines.length * lineHeightPx))
        const ctx = canvas.getContext("2d")
        ctx.font = font
        ctx.fillStyle = `rgb(${color[0]}, ${color[1]}, ${color[2]})`
        ctx.textBaseline = "middle"
        lines.forEach((ln, i) => ctx.fillText(ln, 0, i * lineHeightPx + lineHeightPx / 2))

        const dataUrl = canvas.toDataURL("image/png")
        const result = { dataUrl, widthMm: canvas.width / CANVAS_PX_PER_MM, heightMm: canvas.height / CANVAS_PX_PER_MM }
        canvas.width = canvas.height = 0
        return result
    } catch (err) {
        console.warn("PDF export: could not render text image", err)
        return null
    }
}

// ---- Drawing ---------------------------------------------------------------
const thumbsPerRow = (cellWidth) =>
    Math.max(1, Math.floor((cellWidth - 2 * CELL_PAD_MM + THUMB_GAP_MM) / (THUMB_MM + THUMB_GAP_MM)))

const chunk = (arr, size) => {
    const out = []
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
    return out
}

// Draws one line of images (plus optional caption) inside a full-width cell
const drawImageLine = (doc, cell, { label, urls }, imageMap) => {
    let top = cell.y + CELL_PAD_MM
    if (label) {
        doc.setFont("helvetica", "bold")
        doc.setFontSize(7.5)
        doc.setTextColor(153, 27, 27)
        doc.text(label, cell.x + CELL_PAD_MM, top + 3)
        top += IMAGE_LABEL_MM
    }
    urls.forEach((url, i) => {
        const boxX = cell.x + CELL_PAD_MM + i * (THUMB_MM + THUMB_GAP_MM)
        const boxY = top
        const entry = imageMap.get(url)

        if (entry?.kind === "image") {
            const ratio = Math.min(THUMB_MM / entry.width, THUMB_MM / entry.height)
            const w = entry.width * ratio, h = entry.height * ratio
            const x = boxX + (THUMB_MM - w) / 2, y = boxY + (THUMB_MM - h) / 2
            try {
                doc.addImage(entry.dataUrl, "JPEG", x, y, w, h, undefined, "FAST")
            } catch (err) {
                console.warn("PDF export: addImage failed", url, err)
            }
            doc.setDrawColor(220, 220, 220)
            doc.rect(x, y, w, h)
        } else {
            doc.setFillColor(243, 244, 246)
            doc.setDrawColor(209, 213, 219)
            doc.rect(boxX, boxY, THUMB_MM, THUMB_MM, "FD")
            doc.setFont("helvetica", "normal")
            doc.setFontSize(8)
            doc.setTextColor(107, 114, 128)
            const text = entry?.kind === "file" ? entry.label : "Image not available"
            doc.text(text, boxX + THUMB_MM / 2, boxY + THUMB_MM / 2, { align: "center", baseline: "middle" })
        }
        // Clicking an image opens the full-size original
        doc.link(boxX, boxY, THUMB_MM, THUMB_MM, { url })
    })
}

// ---- Main export -----------------------------------------------------------
/**
 * Build and download the Admin Approval PDF.
 * @param {object} opts
 * @param {Array}  opts.tasks      master_tasks rows
 * @param {string} opts.title      report title
 * @param {Array<[string,string]>} opts.meta  key/value lines under the title
 * @param {string} opts.fileName
 * @param {() => boolean} opts.isCancelled
 * @param {(stage: string, done?: number, total?: number) => void} opts.onProgress
 * @param {(task: object) => string} [opts.getStatus]  when given, adds a Status column
 * @param {string} [opts.startDateLabel]
 */
export const exportApprovalPdf = async ({ tasks, title, meta = [], fileName, isCancelled = () => false, onProgress, getStatus, startDateLabel = "Start Date", includeTargetDate = false }) => {
    onProgress?.("Loading PDF engine…")
    const [{ jsPDF }, { default: autoTable }] = await Promise.all([
        import("jspdf"),
        import("jspdf-autotable")
    ])
    if (isCancelled()) throw new ExportCancelledError()

    const rows = tasks.map(t => ({
        task: t,
        proof: parseImageUrls(t.uploaded_image),
        before: parseImageUrls(t.before_image)
    }))
    const hasBefore = rows.some(r => r.before.length > 0)

    const allUrls = rows.flatMap(r => [...r.proof, ...r.before])
    const imageMap = allUrls.length
        ? await loadAllImages(allUrls, {
            isCancelled,
            onProgress: (done, total) => onProgress?.("Loading images", done, total)
        })
        : new Map()
    if (isCancelled()) throw new ExportCancelledError()

    onProgress?.("Building PDF…")
    const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4", compress: true })
    const pageWidth = doc.internal.pageSize.getWidth()
    const pageHeight = doc.internal.pageSize.getHeight()
    const margin = 10

    // Header
    doc.setFont("helvetica", "bold")
    doc.setFontSize(15)
    doc.setTextColor(153, 27, 27)
    doc.text(title, margin, 15)
    doc.setFont("helvetica", "normal")
    doc.setFontSize(9)
    doc.setTextColor(75, 85, 99)
    let metaY = 21
    meta.forEach(([k, v]) => {
        const line = `${k}: ${v}`
        const img = needsCanvasText(line)
            ? renderTextImage(line, { widthMm: pageWidth - 2 * margin, fontSizePt: 9, color: [75, 85, 99] })
            : null
        if (img) {
            doc.addImage(img.dataUrl, "PNG", margin, metaY - 3.2, img.widthMm, img.heightMm, undefined, "FAST")
            metaY += Math.max(4.5, img.heightMm + 0.8)
        } else {
            doc.text(line, margin, metaY)
            metaY += 4.5
        }
    })

    // Column layout (landscape A4 usable width = 277mm). Images get their own full-width row below each task.
    const hasStatus = typeof getStatus === "function"
    const hasTarget = includeTargetDate || rows.some(r => !!r.task?.target_date)
    const taskWidth = (hasStatus ? 84 : 102) - (hasTarget ? 12 : 0)
    const remarksWidth = 63 - (hasTarget ? 8 : 0)
    const columns = [
        { key: "idx", header: "#", width: 8 },
        { key: "task", header: "Task", width: taskWidth },
        { key: "user", header: "User / Doer", width: 28 },
        { key: "dept", header: "Department / Area", width: 30 },
        ...(hasStatus ? [{ key: "status", header: "Status", width: 18 }] : []),
        { key: "start", header: startDateLabel, width: 20 },
        ...(hasTarget ? [{ key: "target", header: "Target Date", width: 20 }] : []),
        { key: "submitted", header: "Submitted", width: 26 },
        { key: "remarks", header: "Remarks", width: remarksWidth }
    ]
    const tableWidth = columns.reduce((sum, c) => sum + c.width, 0)
    const perLine = thumbsPerRow(tableWidth)

    const taskBlocks = rows.map((r, i) => {
        const t = r.task
        const remarks = [
            t.remarks ? `User: ${clip(t.remarks, 200)}` : "",
            t.admin_remark ? `Admin: ${clip(t.admin_remark, 200)}` : ""
        ].filter(Boolean).join("\n") || "-"
        const doers = formatList(t.doers_name)
        const location = formatList(t.location)
        const cells = {
            idx: String(i + 1),
            task: [clip(t.task_title, 150), clip(t.task_description)].filter(Boolean).join("\n") || "-",
            user: [t.name, doers && doers !== t.name ? `Doer: ${doers}` : ""].filter(Boolean).join("\n") || "-",
            dept: [t.department, location ? `Area: ${location}` : ""].filter(Boolean).join("\n") || "-",
            status: hasStatus ? (getStatus(t) || "-") : "",
            start: formatDateIST(t.task_start_date, false),
            target: formatDateIST(t.target_date, false),
            submitted: formatDateIST(t.actual, true),
            remarks
        }
        const taskRow = columns.map(c => {
            const text = cells[c.key]
            if (!needsCanvasText(text)) return text
            const img = renderTextImage(text, { widthMm: c.width - 2 * CELL_PAD_MM, fontSizePt: BODY_FONT_PT })
            if (!img) return text
            return { content: "", textImage: img, styles: { minCellHeight: img.heightMm + 2 * CELL_PAD_MM } }
        })

        // Image rows: one table row per line of images so a row never exceeds a page
        const imageRows = []
        const groups = [
            { label: "Before images", urls: r.before },
            { label: hasBefore ? "Uploaded images" : "Proof images", urls: r.proof }
        ]
        groups.forEach(g => {
            chunk(g.urls, perLine).forEach((urls, lineIdx) => {
                const line = { label: lineIdx === 0 ? `${g.label} (${g.urls.length})` : "", urls }
                imageRows.push([{
                    content: "",
                    colSpan: columns.length,
                    imageLine: line,
                    styles: {
                        fillColor: [255, 255, 255],
                        minCellHeight: (line.label ? IMAGE_LABEL_MM : 0) + THUMB_MM + 2 * CELL_PAD_MM
                    }
                }])
            })
        })
        return [taskRow, ...imageRows]
    })

    // One small table per task so a task row is never separated from its first line of images.
    // If the task row (~estimated) plus its first image line won't fit, start a new page first.
    const bottomMargin = 14
    const firstImageLineMm = IMAGE_LABEL_MM + THUMB_MM + 2 * CELL_PAD_MM
    const estimatedTaskRowMm = 22
    let cursorY = metaY + 2
    taskBlocks.forEach((body, i) => {
        const needed = estimatedTaskRowMm + (body.length > 1 ? firstImageLineMm : 0)
        let showHead = i === 0
        if (i > 0 && cursorY + needed > pageHeight - bottomMargin) {
            doc.addPage()
            cursorY = margin
            showHead = true
        }
        drawTaskTable(body, cursorY, showHead)
        cursorY = doc.lastAutoTable.finalY
    })

    function drawTaskTable(body, startY, showHead) {
        autoTable(doc, {
            startY,
            showHead: showHead ? "firstPage" : "never",
            margin: { left: margin, right: margin, top: margin, bottom: bottomMargin },
            head: [columns.map(c => c.header)],
            body,
            theme: "grid",
            styles: { font: "helvetica", fontSize: BODY_FONT_PT, cellPadding: CELL_PAD_MM, valign: "top", overflow: "linebreak", lineColor: [229, 231, 235], lineWidth: 0.1 },
            headStyles: { fillColor: [153, 27, 27], textColor: 255, fontStyle: "bold", fontSize: 7.5 },
            bodyStyles: { fillColor: [249, 250, 251] },
            columnStyles: Object.fromEntries(columns.map((c, i) => [i, { cellWidth: c.width }])),
            rowPageBreak: "avoid",
            didDrawCell: (data) => {
                if (data.section !== "body") return
                const raw = data.cell.raw
                if (raw?.imageLine) drawImageLine(doc, data.cell, raw.imageLine, imageMap)
                if (raw?.textImage) {
                    const img = raw.textImage
                    try {
                        doc.addImage(img.dataUrl, "PNG", data.cell.x + CELL_PAD_MM, data.cell.y + CELL_PAD_MM, img.widthMm, img.heightMm, undefined, "FAST")
                    } catch (err) {
                        console.warn("PDF export: could not draw text image", err)
                    }
                }
            }
        })
    }

    // Footer on every page
    const generated = formatDateIST(new Date().toISOString(), true)
    const pageCount = doc.getNumberOfPages()
    for (let p = 1; p <= pageCount; p++) {
        doc.setPage(p)
        doc.setFont("helvetica", "normal")
        doc.setFontSize(7)
        doc.setTextColor(156, 163, 175)
        doc.text(`Generated ${generated} IST`, margin, pageHeight - 6)
        doc.text(`Page ${p} of ${pageCount}`, pageWidth - margin, pageHeight - 6, { align: "right" })
    }

    if (isCancelled()) throw new ExportCancelledError()
    doc.save(fileName)

    const failedImages = [...imageMap.values()].filter(v => v.kind === "error").length
    return { taskCount: rows.length, imageCount: imageMap.size, failedImages }
}
