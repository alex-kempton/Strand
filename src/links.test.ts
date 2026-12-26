import { expect, test } from "vitest";
import type { Interpretation, Source } from "./api";
import { addBlock, describe as describeTarget, findLinks, insertBlock, mentionedIn, quoteBlock, quotedPassages, withoutLinks, writeLink } from "./links";

const A = "1".repeat(64);
const B = "2".repeat(64);
const source = { id: A, title: "Interview [1]", length: 100, pages: [0, 40] } as Source;
const writing = (text: string) => ({ id: B, title: "M", text }) as Interpretation;

test("links survive being written and read, whatever the name", () => {
  const text = `See ${writeLink("a [b]\nc", { kind: "code", id: A })} there`;
  const [link] = findLinks(text);
  expect(link).toMatchObject({ label: "a (b) c", target: { kind: "code", id: A } });
  expect(text.slice(link!.to)).toBe(" there");
  expect(withoutLinks(text)).toBe("See a (b) c there");
});

test("a link to an interpretation never holds its title", () => {
  expect(writeLink("Doubts about Ben", { kind: "interpretation", id: B })).toBe(
    `[interpretation](strand:interpretation/${B})`,
  );
});

test("only links to things in the project count", () => {
  expect(findLinks(`[x](https://evil.example) [x](strand:code/../../etc) [x](strand:run/${A})`)).toEqual([]);
});

test("a quote is added as a block with a link back", () => {
  const text = addBlock("Idea\n", quoteBlock("two\nlines", source, 45, 54));
  expect(text).toBe(`Idea\n\n> two\n> lines\n> [Interview (1), p. 2](strand:passage/${A}/45-54)\n\n`);
  expect(quotedPassages([writing(text)], source)).toMatchObject([{ start: 45, end: 54 }]);
  expect(mentionedIn([writing(text)], "source", A)).toHaveLength(1);
  expect(mentionedIn([writing(text)], "code", A)).toHaveLength(0);
});

test("links to missing things, or outside the text, are recognised", () => {
  const names = { codes: [], sources: [source], interpretations: [] };
  expect(describeTarget({ kind: "code", id: A }, names)).toBeNull();
  expect(describeTarget({ kind: "passage", id: A, start: 90, end: 101 }, names)).toBeNull();
  expect(describeTarget({ kind: "passage", id: A, start: 3, end: 5 }, names)?.label).toBe("Interview [1], p. 1");
});

test("a quote lands after the paragraph being written, and writing continues below it", () => {
  const put = (text: string) => {
    const { from, insert, cursor } = insertBlock(text.replace("|", ""), text.indexOf("|"), "> Q");
    const next = text.replace("|", "").slice(0, from) + insert + text.replace("|", "").slice(from);
    return `${next.slice(0, cursor)}|${next.slice(cursor)}`;
  };
  expect(put("|")).toBe("> Q\n\n|");
  expect(put("on|e")).toBe("one\n\n> Q\n\n|");
  expect(put("one\n|")).toBe("one\n\n> Q\n\n|");
  expect(put("one\n\n|")).toBe("one\n\n> Q\n\n|");
  expect(put("o|ne\n\ntwo")).toBe("one\n\n> Q\n\n|\n\ntwo");
  expect(put("o|ne\ntwo")).toBe("one\n\n> Q\n\n|\n\ntwo");
  expect(put("> a|\n> b\n\ntwo")).toBe("> a\n> b\n\n> Q\n\n|\n\ntwo");
});
