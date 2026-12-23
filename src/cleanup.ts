// Turning what a PDF contains into readable text. Every function here is
// pure, and the user sees and can undo the result before anything is frozen.

export interface Line {
  text: string;
  /** Distance from the bottom of the page. */
  y: number;
  height: number;
}

/** Join a page's lines, with a blank line wherever the gap is unusually big. */
export function layOut(lines: Line[]): string {
  const gaps = lines
    .slice(1)
    .map((line, i) => lines[i]!.y - line.y)
    .filter((gap) => gap > 0)
    .sort((a, b) => a - b);
  // The lower quartile is normal line spacing even on pages of short paragraphs.
  const usual = gaps[Math.floor(gaps.length / 4)] ?? 0;
  let out = "";
  lines.forEach((line, i) => {
    if (i > 0) {
      const gap = lines[i - 1]!.y - line.y;
      out += usual > 0 && gap > usual * 1.35 ? "\n\n" : "\n";
    }
    out += line.text.trimEnd();
  });
  return out.trim();
}

const SPEAKER = /^\p{Lu}[\p{L}\p{N}.' -]{0,30}:(\s|$)/u;
const BULLET = /^([•◦▪‣–-]|\(?\d{1,2}[.)])\s/u;

/** Undo the PDF's line wrapping, keeping paragraphs and speaker turns apart. */
export function joinLines(page: string): string {
  return page
    .split(/\n[ \t]*\n+/)
    .map((paragraph) => {
      const lines = paragraph.split("\n").map((line) => line.trim());
      const widest = Math.max(...lines.map((line) => line.length));
      let out = lines[0] ?? "";
      for (let i = 1; i < lines.length; i++) {
        const before = lines[i - 1]!;
        const line = lines[i]!;
        const endsParagraph = before.length < widest * 0.6 && /[.?!…]["”’)]?$/u.test(before);
        if (SPEAKER.test(line) || BULLET.test(line) || endsParagraph) out += "\n" + line;
        else if (/\p{L}-$/u.test(out) && /^\p{Ll}/u.test(line)) out = out.slice(0, -1) + line;
        else out += (out && line ? " " : "") + line;
      }
      return out;
    })
    .join("\n\n");
}

const shape = (line: string) => line.trim().replace(/\d+/g, "#");
const PAGE_NUMBER = /^(page )?#( ?(of|\/) ?#)?$/i;

/** Remove page numbers and headers or footers repeated on most pages. */
export function removeRepeated(pages: string[]): { pages: string[]; removed: string[] } {
  const edges = (lines: string[]) => {
    const filled = lines.flatMap((line, i) => (line.trim() ? [i] : []));
    return new Set([...filled.slice(0, 2), ...filled.slice(-2)]);
  };
  const counts = new Map<string, number>();
  for (const page of pages) {
    const lines = page.split("\n");
    for (const s of new Set([...edges(lines)].map((i) => shape(lines[i]!)))) {
      counts.set(s, (counts.get(s) ?? 0) + 1);
    }
  }
  const repeated = (line: string) =>
    PAGE_NUMBER.test(shape(line)) ||
    (pages.length >= 3 && (counts.get(shape(line)) ?? 0) > pages.length / 2);

  const removed: string[] = [];
  const cleaned = pages.map((page) => {
    const lines = page.split("\n");
    const drop = [...edges(lines)].filter((i) => repeated(lines[i]!));
    removed.push(...drop.map((i) => lines[i]!.trim()));
    return lines
      .filter((_, i) => !drop.includes(i))
      .join("\n")
      .trim();
  });
  return { pages: cleaned, removed };
}

/** Replace whole words, ignoring case and allowing line breaks inside names. */
export function replaceAll(
  pages: string[],
  find: string,
  replacement: string,
): { pages: string[]; count: number } {
  const words = find.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { pages, count: 0 };
  const pattern = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  const regex = new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, "giu");
  let count = 0;
  const replaced = pages.map((page) =>
    page.replace(regex, () => {
      count++;
      return replacement;
    }),
  );
  return { pages: replaced, count };
}
