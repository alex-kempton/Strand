// Finds where the stored text of a page is on the page itself.
//
// Positions of codings and readings count in the stored text. The page shows the
// same words with other line breaks, with hyphens at line ends, and with headers
// that the stored text leaves out. A later PDF.js may also read a page slightly
// differently. So the two are lined up each time, by their letters.

import { segments, type Span } from "./offsets";

/** The letters of a text without spaces and accents' composition, and where each came from. */
function letters(text: string): { units: string[]; at: number[] } {
  const units: string[] = [];
  const at: number[] = [];
  for (let i = 0; i < text.length; ) {
    const char = String.fromCodePoint(text.codePointAt(i)!);
    for (const unit of char.normalize("NFD")) {
      if (/[\s\p{Cc}\ufeff]/u.test(unit)) continue;
      units.push(unit);
      at.push(i);
    }
    i += char.length;
  }
  return { units, at };
}

/** So many letters in a row must agree before a new place is trusted. */
const SURE = 16;
/** How far to look for the text to continue, such as after a header. */
const FAR = 1500;

/**
 * For each UTF-16 unit of `shown`, its place in `stored`, or -1 if it isn't there.
 * Places never go backwards.
 */
export function align(stored: string, shown: string): Int32Array {
  const a = letters(stored);
  const b = letters(shown);
  const map = new Int32Array(shown.length).fill(-1);
  /** A word divided over two lines on the page, but whole in the stored text. */
  const isJoined = (i: number, j: number) => a.units[i] !== b.units[j] && /\p{Pd}|\u00ad/u.test(b.units[j] ?? "");
  const agree = (i: number, j: number, length: number) => {
    for (let k = 0; k < length; k++) {
      if (isJoined(i + k, j + k)) j++;
      if (a.units[i + k] !== b.units[j + k]) return false;
    }
    return true;
  };
  let i = 0;
  let j = 0;
  // The start is a new place too: a page may begin with a header.
  let sure = false;
  while (i < a.units.length && j < b.units.length) {
    if (sure && isJoined(i, j)) j++;
    if (sure && a.units[i] === b.units[j]) {
      map[b.at[j++]!] = a.at[i++]!;
      continue;
    }
    sure = false;
    search: for (let far = 0; far <= FAR; far++) {
      // Rather leave out something shown than something stored.
      for (let skip = 0; skip <= far; skip++) {
        const [i2, j2] = [i + skip, j + far - skip];
        const length = Math.min(SURE, a.units.length - i2);
        if (length > 0 && a.units[i2] === b.units[j2] && agree(i2, j2, length)) {
          [i, j, sure] = [i2, j2, true];
          break search;
        }
      }
    }
    if (!sure) break;
  }
  return map;
}

/** A page as it is shown, with the place in the source's text of all it says. */
export interface Aligned {
  shown: string;
  /** Places in the text of the whole source, or -1. */
  map: Int32Array;
}

export function alignPage(text: string, start: number, end: number, shown: string): Aligned {
  return { shown, map: align(text.slice(start, end), shown).map((at) => (at < 0 ? at : at + start)) };
}

/** Whether enough of the page was found to rely on what is marked there. */
export function isFound(page: Aligned, text: string, start: number, end: number): boolean {
  const count = (s: string) => s.replace(/\s/g, "").length;
  const found = page.map.reduce((n, at) => n + Number(at >= 0), 0);
  return found >= count(text.slice(start, end)) * 0.9;
}

/** The passage of the source that a selection on some pages covers. */
export function passageOf(
  text: string,
  selected: { page: Aligned; from: number; to: number }[],
): { start: number; end: number } | null {
  let start = -1;
  let end = -1;
  for (const { page, from, to } of selected) {
    for (let i = from; i < to; i++) {
      const at = page.map[i]!;
      if (at < 0) continue;
      if (start < 0) start = at;
      end = at + (text.codePointAt(at)! > 0xffff ? 2 : 1);
    }
  }
  // Keep an accent with its letter.
  while (end >= 0 && end < text.length && /\p{M}/u.test(text[end]!)) end++;
  return start < 0 ? null : { start, end };
}

/** A stretch of a page on which the same things are marked. */
export interface Run<T> {
  start: number;
  end: number;
  /** Where this begins in the source's text. */
  at: number;
  items: T[];
}

/** Bring things marked in the text to the page. */
export function runsOn<T>(page: Aligned, length: number, spans: Span<T>[]): Run<T>[] {
  const pieces = segments(length, spans);
  const runs: Run<T>[] = [];
  let piece = 0;
  let open: Run<T> | null = null;
  let openPiece = -1;
  for (let i = 0; i < page.map.length; i++) {
    const at = page.map[i]!;
    // Spaces and hyphens in between are filled in once the piece goes on.
    if (at < 0) continue;
    while (piece < pieces.length - 1 && pieces[piece]!.end <= at) piece++;
    const { items } = pieces[piece]!;
    // An emoji takes two units, and an accent may follow its letter.
    const end = i + /^.\p{M}*/su.exec(page.shown.slice(i, i + 20))![0].length;
    if (open && openPiece === piece) open.end = end;
    else if (items.length) runs.push((open = { start: i, end, at: pieces[piece]!.start, items }));
    else open = null;
    openPiece = piece;
  }
  return runs;
}

/** Everywhere `wanted` occurs, whatever its capitals, accents, spaces and line breaks. */
export function findAll(text: string, wanted: string): { start: number; end: number }[] {
  const fold = (s: string) => {
    const { units, at } = letters(s);
    const kept = { text: "", at: [] as number[] };
    units.forEach((unit, i) => {
      if (/[\p{M}\p{Pd}\u00ad]/u.test(unit)) return;
      const lower = unit.toLowerCase();
      kept.text += lower;
      for (let k = 0; k < lower.length; k++) kept.at.push(at[i]!);
    });
    return kept;
  };
  const needle = fold(wanted).text;
  const hay = fold(text);
  const found = [];
  if (!needle) return [];
  for (let i = hay.text.indexOf(needle); i >= 0; i = hay.text.indexOf(needle, i + needle.length)) {
    const last = hay.at[i + needle.length - 1]!;
    found.push({ start: hay.at[i]!, end: last + (text.codePointAt(last)! > 0xffff ? 2 : 1) });
  }
  return found;
}
