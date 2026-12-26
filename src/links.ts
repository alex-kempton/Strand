// Links between memos and everything else. They live in a memo's text as
// ordinary Markdown links, so nothing else has to be stored or merged. Links to
// memos never hold a title, because the memo may be private:
//   [Trust](strand:code/<id>)
//   [memo](strand:memo/<id>)
//   [Trust needs time](strand:explanation/<id>), and the same for puzzles
//   [Interview 1, p. 2](strand:passage/<source>/<start>-<end>)

import type { Memo, Snapshot, Source } from "./api";
import { heading } from "./explain";

/** Everything with a name that a memo can link to. */
export type Named = "code" | "source" | "memo" | "explanation" | "puzzle";
export type Target =
  | { kind: Named; id: string }
  | { kind: "passage"; id: string; start: number; end: number };

export interface Link {
  /** Where the whole link is in the memo's text, in UTF-16 units. */
  from: number;
  to: number;
  label: string;
  target: Target;
}

const ID = "[0-9a-f]{64}";
const LINK = new RegExp(
  `\\[([^\\[\\]\\n]*)\\]\\(strand:(?:(code|source|memo|explanation|puzzle)/(${ID})|passage/(${ID})/(\\d{1,9})-(\\d{1,9}))\\)`,
  "g",
);

export function findLinks(text: string): Link[] {
  return [...text.matchAll(LINK)].map((m) => ({
    from: m.index,
    to: m.index + m[0].length,
    label: m[1]!,
    target: m[2]
      ? { kind: m[2] as Named, id: m[3]! }
      : { kind: "passage", id: m[4]!, start: Number(m[5]), end: Number(m[6]) },
  }));
}

export function writeLink(label: string, target: Target): string {
  const where =
    target.kind === "passage"
      ? `passage/${target.id}/${target.start}-${target.end}`
      : `${target.kind}/${target.id}`;
  // Brackets would end the link early.
  const safe = (target.kind === "memo" ? "memo" : label).replace(/\[/g, "(").replace(/\]/g, ")").replace(/\s+/g, " ").trim();
  return `[${safe}](strand:${where})`;
}

/** Text with links as just their names, for places that only show it. */
export function withoutLinks(text: string): string {
  return text.replace(LINK, "$1");
}

/** "Interview 1, p. 2", or just the title for sources without pages. */
export function placeName(source: Source, start: number): string {
  if (source.pages.length < 2) return source.title;
  return `${source.title}, p. ${source.pages.filter((p) => p <= start).length}`;
}

/** A passage as a block of its own, with a link back to it. */
export function quoteBlock(
  quote: string,
  source: Source,
  start: number,
  end: number,
): string {
  const lines = quote.split("\n").map((line) => `> ${line}`.trimEnd());
  const link = writeLink(placeName(source, start), { kind: "passage", id: source.id, start, end });
  return `${lines.join("\n")}\n> ${link}`;
}

/** Add a block to the end of a memo. */
export function addBlock(memo: string, block: string): string {
  const before = memo.trimEnd();
  return `${before}${before ? "\n\n" : ""}${block}\n\n`;
}

/**
 * How to put a block after the paragraph or quote around `at`, with an empty
 * line on either side. `cursor` is where to continue writing.
 */
export function insertBlock(text: string, at: number, block: string) {
  const lineEnd = (from: number) => {
    const end = text.indexOf("\n", from);
    return end < 0 ? text.length : end;
  };
  let from = lineEnd(at);
  // Never in the middle of another quote.
  if (text[text.lastIndexOf("\n", at - 1) + 1] === ">") {
    while (text[from + 1] === ">") from = lineEnd(from + 1);
  }
  const before = text.slice(0, from);
  const after = text.slice(from);
  const lead = !before || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const tail = after.trim()
    ? // A line of its own to write on, or words would run into what follows.
      after.startsWith("\n\n") ? "\n\n" : "\n\n\n"
    : after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
  const insert = lead + block + tail;
  return { from, insert, cursor: from + lead.length + block.length + 2 };
}

export type Names = Pick<Snapshot, "codes" | "sources" | "memos" | "explanations" | "puzzles">;

/** What a link points at now, or `null` if it isn't here. */
export function describe(target: Target, names: Names): { label: string; colour?: string } | null {
  switch (target.kind) {
    case "code": {
      const code = names.codes.find((c) => c.id === target.id);
      return code ? { label: code.name, colour: code.colour } : null;
    }
    case "memo": {
      const memo = names.memos.find((m) => m.id === target.id);
      return memo ? { label: memo.title } : null;
    }
    case "explanation": {
      const explanation = names.explanations.find((e) => e.id === target.id);
      return explanation ? { label: heading(explanation.statement) } : null;
    }
    case "puzzle": {
      const puzzle = names.puzzles.find((p) => p.id === target.id);
      return puzzle ? { label: heading(puzzle.text) } : null;
    }
    case "source": {
      const source = names.sources.find((s) => s.id === target.id);
      return source ? { label: source.title } : null;
    }
    case "passage": {
      const source = names.sources.find((s) => s.id === target.id);
      const valid = source && target.start < target.end && target.end <= source.length;
      return valid ? { label: placeName(source, target.start) } : null;
    }
  }
}

/** Memos that link to something. Quoting a passage mentions its source too. */
export function mentionedIn(memos: Memo[], kind: Named, id: string): Memo[] {
  return memos.filter((memo) =>
    findLinks(memo.text).some(
      ({ target: t }) => t.id === id && (t.kind === kind || (kind === "source" && t.kind === "passage")),
    ),
  );
}

export interface Quoted {
  memo: Memo;
  start: number;
  end: number;
}

/** Passages of a source that memos quote. */
export function quotedPassages(memos: Memo[], source: Source): Quoted[] {
  return memos.flatMap((memo) =>
    findLinks(memo.text).flatMap(({ target: t }) =>
      t.kind === "passage" && t.id === source.id && t.start < t.end && t.end <= source.length
        ? [{ memo, start: t.start, end: t.end }]
        : [],
    ),
  );
}
