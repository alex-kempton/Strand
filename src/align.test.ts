import { expect, test } from "vitest";
import { align, alignPage, findAll, isFound, passageOf, runsOn } from "./align";

/** What the stored text says at the places found for some shown words. */
const at = (stored: string, shown: string, words: string) => {
  const from = shown.indexOf(words);
  const page = alignPage(stored, 0, stored.length, shown);
  const found = passageOf(stored, [{ page, from, to: from + words.length }]);
  return found && stored.slice(found.start, found.end);
};

test("line breaks and hyphens on the page don't matter", () => {
  const stored = "kind, but nobody explained what would happen.";
  const shown = "kind, but nobody ex-plained what wouldhappen.";
  expect(at(stored, shown, "nobody ex-plained what")).toBe("nobody explained what");
  expect(at(stored, shown, "happen")).toBe("happen");
});

test("headers and footers are on the page but not in the text", () => {
  const stored = "Interviewer: And later on, how did you feel?";
  const shown = `In my own words 2020${stored}17`;
  expect(at(stored, shown, "Interviewer: And")).toBe("Interviewer: And");
  expect(at(stored, shown, "In my own words")).toBeNull();
  expect(at(stored, shown, "17")).toBeNull();
  expect(at(stored, shown, "2020Interviewer")).toBe("Interviewer");
});

test("accents match however they are written, and emoji stay whole", () => {
  const stored = "Caf\u00e9 \ud83d\ude00 closed";
  expect(at(stored, "Cafe\u0301 \ud83d\ude00 closed", "Cafe\u0301 \ud83d\ude00")).toBe("Caf\u00e9 \ud83d\ude00");
});

test("a page that is read differently later is still mostly found", () => {
  const start = "The first part of the page is here, and it is long enough to be most of it. ".repeat(3);
  const stored = `${start}Then something odd. And the last part of the page follows.`;
  const shown = `${start}Then s0meth1ng else. And the last part of the page follows.`;
  expect(at(stored, shown, "last part")).toBe("last part");
  const page = alignPage(stored, 0, stored.length, shown);
  expect(isFound(page, stored, 0, stored.length)).toBe(true);
  expect(isFound(alignPage(stored, 0, stored.length, "Nothing alike"), stored, 0, stored.length)).toBe(false);
});

test("places never go backwards", () => {
  const map = [...align("a b a b a b c a b", "a b x a b a b c a b")].filter((n) => n >= 0);
  expect(map).toEqual([...map].sort((x, y) => x - y));
});

test("a page's places count from the start of the source", () => {
  const text = "Page one.\nPage two says more.";
  const page = alignPage(text, 10, text.length, "Page two says more.");
  expect(passageOf(text, [{ page, from: 5, to: 8 }])).toEqual({ start: 15, end: 18 });
});

test("marks cover the spaces and hyphens inside them, and split where they overlap", () => {
  const text = "nobody explained what";
  const page = alignPage(text, 0, text.length, "nobody ex-plained what");
  const spans = [
    { start: 0, end: 16, item: "x" },
    { start: 7, end: 21, item: "y" },
  ];
  expect(runsOn(page, text.length, spans).map((r) => [page.shown.slice(r.start, r.end), r.items.join("")])).toEqual([
    ["nobody", "x"],
    ["ex-plained", "xy"],
    ["what", "y"],
  ]);
});

test("a mark ends after a whole emoji or accented letter", () => {
  const text = "so \ud83d\ude00 Caf\u00e9 closed";
  const page = alignPage(text, 0, text.length, "so \ud83d\ude00 Cafe\u0301 closed");
  const marked = (start: number, end: number) =>
    runsOn(page, text.length, [{ start, end, item: 1 }]).map((r) => page.shown.slice(r.start, r.end));
  expect(marked(0, 5)).toEqual(["so \ud83d\ude00"]);
  expect(marked(6, 10)).toEqual(["Cafe\u0301"]);
});

test("names are found across line breaks, capitals and accents", () => {
  const text = "MARIA L\u00f3-pez met maria Lopez. Mario left.";
  const found = findAll(text, "Maria L\u00f3pez").map((f) => text.slice(f.start, f.end));
  expect(found).toEqual(["MARIA L\u00f3-pez", "maria Lopez"]);
  expect(findAll(text, "  ")).toEqual([]);
});
