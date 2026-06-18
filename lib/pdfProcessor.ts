import type { PageRender, PdfAnchor, ProcessedWorkbook, ProcessingProgress, QuizCard, Workbook } from "./types";

type ProgressCallback = (progress: ProcessingProgress) => void;

const SCALE = 2;
const MARGIN = 18;

type RawTextItem = {
  pageIndex: number;
  raw: string;
  normalized: string;
  x: number;
  y: number;
  width: number;
  height: number;
  column: 0 | 1;
};

export async function processPdfFile(file: File, onProgress: ProgressCallback): Promise<ProcessedWorkbook> {
  onProgress({ phase: "loading", current: 0, total: 1, message: "PDF를 여는 중" });
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.mjs",
    import.meta.url
  ).toString();

  const buffer = await file.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data: buffer }).promise;
  const pages: PageRender[] = [];
  const rawItems: RawTextItem[] = [];
  const pageTexts: string[] = [];

  for (let index = 0; index < pdf.numPages; index += 1) {
    onProgress({ phase: "rendering", current: index + 1, total: pdf.numPages, message: "페이지를 이미지로 변환 중" });
    const page = await pdf.getPage(index + 1);
    const viewport = page.getViewport({ scale: SCALE });
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas를 초기화할 수 없습니다.");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await page.render({ canvasContext: context, viewport }).promise;
    pages.push({ pageNumber: index + 1, width: canvas.width, height: canvas.height, dataUrl: canvas.toDataURL("image/png") });

    onProgress({ phase: "detecting", current: index + 1, total: pdf.numPages, message: "문제 번호와 해설 번호를 찾는 중" });
    const text = await page.getTextContent();
    const pageRawText: string[] = [];
    text.items.forEach((item) => {
      if (!("str" in item) || !("transform" in item)) return;
      const raw = String(item.str).trim();
      if (!raw) return;
      pageRawText.push(raw);
      const normalized = raw.replace(/\s+/g, "");
      const tx = item.transform as number[];
      const [x, y] = viewport.convertToViewportPoint(tx[4], tx[5]);
      const width = Math.max(24, ("width" in item ? Number(item.width) * SCALE : 32));
      const height = Math.max(24, Math.abs(tx[3]) * SCALE);
      rawItems.push({
        pageIndex: index,
        raw,
        normalized,
        x,
        y: y - height,
        width,
        height,
        column: x < canvas.width / 2 ? 0 : 1
      });
    });
    pageTexts[index] = pageRawText.join(" ");
  }

  const solutionStartPageIndex = detectSolutionStartPage(pageTexts);
  const anchors = classifyAnchors(rawItems, solutionStartPageIndex);
  onProgress({ phase: "cropping", current: 0, total: anchors.length, message: "카드 이미지를 자르는 중" });
  const problemAnchors = uniqueAnchors(anchors.filter((anchor) => anchor.kind === "problem"));
  const solutionAnchors = uniqueAnchors(anchors.filter((anchor) => anchor.kind === "solution"));
  const problemMap = await cropAnchors(pages, problemAnchors);
  const solutionMap = await cropAnchors(pages, solutionAnchors);
  const now = Date.now();
  const numbers = [...problemMap.keys()].sort((a, b) => a - b);

  const cards: QuizCard[] = numbers.map((number) => ({
    id: crypto.randomUUID(),
    workbookId: "",
    number,
    problemImage: problemMap.get(number) ?? "",
    solutionImage: solutionMap.get(number),
    difficulty: 3,
    attempts: 0,
    correct: 0,
    wrong: 0,
    totalTimeMs: 0,
    lastQuality: "unseen",
    createdAt: now,
    updatedAt: now
  }));

  const workbookId = crypto.randomUUID();
  cards.forEach((card) => {
    card.workbookId = workbookId;
  });

  const unmatchedProblems = numbers.filter((number) => !solutionMap.has(number));
  const unmatchedSolutions = [...solutionMap.keys()].filter((number) => !problemMap.has(number));
  const workbook: Workbook = {
    id: workbookId,
    title: file.name.replace(/\.pdf$/i, ""),
    sourceName: file.name,
    pageCount: pdf.numPages,
    cardCount: cards.length,
    unmatchedProblems,
    unmatchedSolutions,
    createdAt: now,
    updatedAt: now
  };

  onProgress({ phase: "done", current: cards.length, total: cards.length, message: `${cards.length}개 카드를 생성했습니다.` });
  return { workbook, cards };
}

function detectSolutionStartPage(pageTexts: string[]) {
  const index = pageTexts.findIndex((text) => {
    const bracketCount = (text.match(/[【\[]\s*\d{1,4}\s*[】\]]/g) ?? []).length;
    return bracketCount >= 3 && /(정답|sol\)|solution|풀이)/i.test(text);
  });
  return index >= 0 ? index : Math.floor(pageTexts.length / 2);
}

function classifyAnchors(items: RawTextItem[], solutionStartPageIndex: number) {
  const anchors: PdfAnchor[] = detectSplitSolutionAnchors(items, solutionStartPageIndex);
  const splitSolutionKeys = new Set(anchors.map((anchor) => `${anchor.pageIndex}:${anchor.column}:${anchor.number}`));

  items.forEach((item) => {
    const solutionMatch =
      item.pageIndex >= solutionStartPageIndex
        ? item.normalized.match(/[【\[](\d{1,4})[】\]]/)
        : null;
    if (solutionMatch && !splitSolutionKeys.has(`${item.pageIndex}:${item.column}:${Number(solutionMatch[1])}`)) {
      anchors.push(toAnchor(item, "solution", Number(solutionMatch[1])));
      return;
    }

    if (item.pageIndex >= solutionStartPageIndex) return;

    const dottedProblemMatch = item.normalized.match(/^(\d{1,4})[.)]$/);
    if (dottedProblemMatch) {
      anchors.push(toAnchor(item, "problem", Number(dottedProblemMatch[1])));
      return;
    }

    const plainProblemMatch = item.normalized.match(/^(\d{1,4})$/);
    if (plainProblemMatch && item.height >= 28 && item.y > 40) {
      anchors.push(toAnchor(item, "problem", Number(plainProblemMatch[1])));
    }
  });

  return anchors.filter((anchor) => Number.isFinite(anchor.number) && anchor.number > 0);
}

function detectSplitSolutionAnchors(items: RawTextItem[], solutionStartPageIndex: number) {
  const anchors: PdfAnchor[] = [];
  const solutionItems = items
    .filter((item) => item.pageIndex >= solutionStartPageIndex)
    .sort((a, b) => a.pageIndex - b.pageIndex || a.column - b.column || a.y - b.y || a.x - b.x);

  for (let index = 0; index < solutionItems.length; index += 1) {
    const open = solutionItems[index];
    if (open.normalized !== "【" && open.normalized !== "[") continue;

    const nearby = solutionItems.slice(index + 1, index + 8).filter((item) => {
      return item.pageIndex === open.pageIndex && item.column === open.column && Math.abs(item.y - open.y) < 28;
    });
    const numberItem = nearby.find((item) => /^\d{1,4}$/.test(item.normalized));
    if (!numberItem) continue;

    const close = nearby.find((item) => item.x > numberItem.x && (item.normalized === "】" || item.normalized === "]"));
    if (!close) continue;

    anchors.push({
      ...toAnchor(open, "solution", Number(numberItem.normalized)),
      width: Math.max(close.x + close.width - open.x, open.width)
    });
  }

  return anchors;
}

function toAnchor(item: RawTextItem, kind: "problem" | "solution", number: number): PdfAnchor {
  return {
    kind,
    number,
    pageIndex: item.pageIndex,
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
    column: item.column
  };
}

function uniqueAnchors(anchors: PdfAnchor[]) {
  const best = new Map<number, PdfAnchor>();
  anchors
    .sort((a, b) => a.pageIndex - b.pageIndex || a.y - b.y || a.x - b.x)
    .forEach((anchor) => {
      const existing = best.get(anchor.number);
      if (!existing || anchor.height > existing.height || anchor.pageIndex < existing.pageIndex) {
        best.set(anchor.number, anchor);
      }
    });
  return [...best.values()].sort((a, b) => a.number - b.number);
}

async function cropAnchors(pages: PageRender[], anchors: PdfAnchor[]) {
  const result = new Map<number, string>();
  const sorted = anchors.sort((a, b) => a.pageIndex - b.pageIndex || a.column - b.column || a.y - b.y);
  for (let index = 0; index < sorted.length; index += 1) {
    const anchor = sorted[index];
    const next = sorted.find(
      (candidate, candidateIndex) =>
        candidateIndex > index &&
        candidate.pageIndex >= anchor.pageIndex &&
        candidate.column === anchor.column
    );
    result.set(anchor.number, await cropRegion(pages, anchor, next));
  }
  return result;
}

async function cropRegion(pages: PageRender[], anchor: PdfAnchor, next?: PdfAnchor) {
  const page = pages[anchor.pageIndex];
  const columnWidth = page.width / 2;
  const sx = Math.max(0, anchor.column * columnWidth - MARGIN);
  const sw = Math.min(columnWidth + MARGIN * 2, page.width - sx);
  const startY = Math.max(0, anchor.y - MARGIN);
  const samePageNext = next && next.pageIndex === anchor.pageIndex ? next : undefined;
  const endY = samePageNext ? Math.max(startY + 80, samePageNext.y - MARGIN) : page.height;
  const chunks: HTMLCanvasElement[] = [];

  for (let pageIndex = anchor.pageIndex; pageIndex <= (next?.pageIndex ?? anchor.pageIndex); pageIndex += 1) {
    const currentPage = pages[pageIndex];
    const chunkStartY = pageIndex === anchor.pageIndex ? startY : 0;
    const chunkEndY = pageIndex === next?.pageIndex ? Math.max(chunkStartY + 80, next.y - MARGIN) : endY;
    if (chunkEndY <= chunkStartY) continue;
    chunks.push(await cropPage(currentPage.dataUrl, sx, chunkStartY, sw, Math.min(currentPage.height - chunkStartY, chunkEndY - chunkStartY)));
    if (next?.pageIndex === pageIndex) break;
  }

  const totalHeight = chunks.reduce((sum, canvas) => sum + canvas.height, 0);
  const output = document.createElement("canvas");
  output.width = Math.round(sw);
  output.height = Math.max(120, totalHeight);
  const ctx = output.getContext("2d");
  if (!ctx) throw new Error("Canvas를 초기화할 수 없습니다.");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, output.width, output.height);
  let y = 0;
  chunks.forEach((chunk) => {
    ctx.drawImage(chunk, 0, y);
    y += chunk.height;
  });
  return output.toDataURL("image/png");
}

async function cropPage(dataUrl: string, sx: number, sy: number, sw: number, sh: number) {
  const image = await loadImage(dataUrl);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(sw);
  canvas.height = Math.round(sh);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas를 초기화할 수 없습니다.");
  ctx.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
  return canvas;
}

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("이미지를 읽을 수 없습니다."));
    image.src = src;
  });
}
