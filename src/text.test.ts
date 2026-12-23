import { expect, test } from "vitest";
import { joinLines, layOut, removeRepeated, replaceAll } from "./cleanup";
import { segments, toCodePoints, toUtf16 } from "./offsets";

test("bigger gaps become paragraph breaks", () => {
  const line = (text: string, y: number) => ({ text, y, height: 10 });
  expect(layOut([line("a", 100), line("b", 88), line("c", 60), line("d", 48)])).toBe("a\nb\n\nc\nd");
});

test("wrapped lines join; words split by hyphens heal", () => {
  expect(joinLines("The inter-\nview went on\nfor hours.\n\nNext para")).toBe(
    "The interview went on for hours.\n\nNext para",
  );
});

test("speaker turns stay on their own lines", () => {
  expect(joinLines("Interviewer: How did that\nfeel?\nP1: Bad.")).toBe(
    "Interviewer: How did that feel?\nP1: Bad.",
  );
});

test("running headers and page numbers go, body text stays", () => {
  const pages = ["J. Health 2020\nOne\nbody\n1", "J. Health 2020\nTwo\nbody b\n2", "J. Health 2020\nThree\nbody c\n3"];
  const { pages: cleaned, removed } = removeRepeated(pages);
  expect(cleaned).toEqual(["One\nbody", "Two\nbody b", "Three\nbody c"]);
  expect(removed).toHaveLength(6);
});

test("short documents only lose page numbers", () => {
  expect(removeRepeated(["Yes.\nPage 1 of 2", "Yes.\nPage 2 of 2"]).pages).toEqual(["Yes.", "Yes."]);
});

test("names are replaced as whole words, across line breaks", () => {
  const { pages, count } = replaceAll(["Ann\nLee met Anna. ann lee's dog"], "Ann Lee", "[P1]");
  expect(pages).toEqual(["[P1] met Anna. [P1]'s dog"]);
  expect(count).toBe(2);
});

test("replacement text is literal and special characters are safe", () => {
  expect(replaceAll(["Dr. X (Bob)"], "Dr. X", "$&").pages).toEqual(["$& (Bob)"]);
});

test("offsets convert both ways around emoji", () => {
  const text = "a😀b";
  expect(toCodePoints(text, 3)).toBe(2);
  expect(toUtf16(text, [3, 0, 2])).toEqual(new Map([[0, 0], [2, 3], [3, 4]]));
});

test("overlapping spans are cut into segments", () => {
  const spans = [
    { start: 1, end: 5, item: "x" },
    { start: 3, end: 7, item: "y" },
  ];
  expect(segments(8, spans).map((s) => [s.start, s.end, s.items.join("")])).toEqual([
    [0, 1, ""],
    [1, 3, "x"],
    [3, 5, "xy"],
    [5, 7, "y"],
    [7, 8, ""],
  ]);
});
