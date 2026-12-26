// The "legacy" build also runs in the web views of older macOS and iPadOS.
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { joinLines, layOut, removeRepeated, type Line } from "./cleanup";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export const EXTRACTOR = `pdf.js ${pdfjs.version}`;
export type { PDFDocumentProxy, PDFPageProxy };

/** Hands `bytes` over to PDF.js. They may come from a colleague, so nothing in them is trusted. */
export async function openPdf(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  try {
    return await pdfjs.getDocument({
      data: bytes,
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/pdfjs/standard_fonts/",
      wasmUrl: "/pdfjs/wasm/",
      enableXfa: false,
      // In pixels: a large scan at 600 dpi, but not something made to exhaust memory.
      maxImageSize: 150_000_000,
    }).promise;
  } catch (e) {
    throw new Error(
      e instanceof Error && e.name === "PasswordException"
        ? "This PDF is protected with a password. Save a copy without one first."
        : "This PDF can't be read. It may be damaged.",
    );
  }
}

export interface Read {
  /** The text of each page, tidied up for quoting. */
  pages: string[];
  /** Headers and page numbers that the text leaves out. */
  removed: string[];
  /** Everything each page says, as it is shown. */
  shown: string[];
  /** What the file says besides its pages: properties, bookmarks, comments, forms, attachments. */
  hidden: string[];
}

export async function readPdf(pdf: PDFDocumentProxy): Promise<Read> {
  const pages: string[] = [];
  const shown: string[] = [];
  const hidden: string[] = [];
  const { info } = await pdf.getMetadata().catch(() => ({ info: {} }));
  for (const [name, value] of Object.entries(info)) {
    if (["Title", "Author", "Subject", "Keywords"].includes(name) && typeof value === "string" && value.trim()) {
      hidden.push(`${name}: ${value.trim()}`);
    }
  }
  type Bookmarks = Awaited<ReturnType<PDFDocumentProxy["getOutline"]>>;
  const list = (bookmarks: Bookmarks | null) => {
    for (const b of bookmarks ?? []) {
      if (b.title.trim()) hidden.push(`Bookmark: ${b.title.trim()}`);
      list(b.items);
    }
  };
  list(await pdf.getOutline().catch(() => null));
  const attached: unknown = await pdf.getAttachments().catch(() => null);
  const names = attached instanceof Map ? attached.keys() : Object.keys(attached ?? {});
  for (const name of names) hidden.push(`Attached file, which isn't searched: ${name}`);
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const lines: Line[] = [];
    let all = "";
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
      all += item.str;
      text += item.str;
      if (item.str.trim()) {
        y ??= item.transform[5] as number;
        height = Math.max(height, item.height);
      }
      if (item.hasEOL) endLine();
    }
    endLine();
    pages.push(layOut(lines));
    shown.push(all);
    for (const note of await page.getAnnotations().catch(() => [])) {
      const words = [note.titleObj?.str, note.contentsObj?.str].filter(Boolean).join(": ");
      if (words) hidden.push(`Comment on page ${n}: ${words}`);
      if (typeof note.fieldValue === "string" && note.fieldValue.trim()) {
        hidden.push(`Form on page ${n}: ${note.fieldValue.trim()}`);
      }
    }
  }
  const tidy = removeRepeated(pages);
  return { pages: tidy.pages.map(joinLines), removed: tidy.removed, shown, hidden };
}
