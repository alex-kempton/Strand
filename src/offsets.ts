// JavaScript counts UTF-16 units; project files count Unicode code points.
// They differ whenever the text contains emoji or rare characters.

export function toCodePoints(text: string, utf16: number): number {
  let count = 0;
  for (let i = 0; i < utf16; count++) i += text.codePointAt(i)! > 0xffff ? 2 : 1;
  return count;
}

/** Convert many code point offsets to UTF-16 in one pass. */
export function toUtf16(text: string, offsets: number[]): Map<number, number> {
  const wanted = [...new Set(offsets)].sort((a, b) => a - b);
  const found = new Map<number, number>();
  let point = 0;
  let unit = 0;
  for (const offset of wanted) {
    while (point < offset && unit < text.length) {
      unit += text.codePointAt(unit)! > 0xffff ? 2 : 1;
      point++;
    }
    found.set(offset, unit);
  }
  return found;
}

export interface Span<T> {
  start: number;
  end: number;
  item: T;
}

export interface Segment<T> {
  start: number;
  end: number;
  items: T[];
}

/** Cut `0..length` into pieces within which the same spans apply. */
export function segments<T>(length: number, spans: Span<T>[]): Segment<T>[] {
  const cuts = new Set([0, length]);
  for (const s of spans) cuts.add(s.start).add(s.end);
  const points = [...cuts].sort((a, b) => a - b);
  const starts = [...spans].sort((a, b) => a.start - b.start);
  let next = 0;
  let active: Span<T>[] = [];
  return points.slice(0, -1).map((start, i) => {
    active = active.filter((s) => s.end > start);
    while (next < starts.length && starts[next]!.start <= start) active.push(starts[next++]!);
    return { start, end: points[i + 1]!, items: active.map((s) => s.item) };
  });
}
