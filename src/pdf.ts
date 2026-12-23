// The "legacy" build also runs in the web views of older macOS and iPadOS.
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { layOut, type Line } from "./cleanup";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export const EXTRACTOR = `pdf.js ${pdfjs.version}`;
export type { PDFDocumentProxy };

export function openPdf(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  return pdfjs.getDocument({
    // PDF.js takes ownership of the buffer it is given.
    data: bytes.slice(),
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    wasmUrl: "/pdfjs/wasm/",
  }).promise;
}

export async function extractPages(pdf: PDFDocumentProxy): Promise<string[]> {
  const pages: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const lines: Line[] = [];
    let text = "";
    let y: number | null = null;
    let height = 0;
    const endLine = () => {
      if (text.trim()) lines.push({ text, y: y ?? 0, height });
      text = "";
      y = null;
      height = 0;
    };
    for (const item of (await page.getTextContent()).items) {
      if (!("str" in item)) continue;
      text += item.str;
      if (item.str.trim()) {
        y ??= item.transform[5] as number;
        height = Math.max(height, item.height);
      }
      if (item.hasEOL) endLine();
    }
    endLine();
    pages.push(layOut(lines));
  }
  return pages;
}

export async function renderPage(pdf: PDFDocumentProxy, n: number, canvas: HTMLCanvasElement, width: number) {
  const page = await pdf.getPage(n);
  const scale = (width / page.getViewport({ scale: 1 }).width) * window.devicePixelRatio;
  const viewport = page.getViewport({ scale });
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  return page.render({ canvas, viewport });
}
