import { expect, test } from "vitest";
import type { Interpretation } from "./api";
import { readStatus, titled, writeStatus } from "./interpret";
import { describe as describeTarget, findLinks, writeLink } from "./links";

const A = "1".repeat(64);

test("a status keeps its reason", () => {
  expect(readStatus(writeStatus("rejected", " Too\nearly "))).toEqual({ status: "rejected", why: "Too\nearly" });
  expect(writeStatus("holding", " \n")).toBe("holding");
  expect(readStatus("question")).toEqual({ status: "question", why: "" });
});

test("the first line is the title, and nothing written is lost", () => {
  expect(titled("  Waiting is a test\n\nThey say so.\nTwice. ")).toEqual({
    title: "Waiting is a test", text: "They say so.\nTwice.",
  });
  expect(titled("One line")).toEqual({ title: "One line", text: "" });
  const long = `${"word ".repeat(40)}end\nmore`;
  expect(titled(long)).toEqual({ title: `${"word ".repeat(23)}word…`, text: long });
  expect(titled("😀".repeat(100)).title).toBe(`${"😀".repeat(60)}…`);
  expect(titled(`x${"😀".repeat(100)}`).title).toBe(`x${"😀".repeat(59)}…`);
});

test("links to interpretations show their title, but never hold it", () => {
  const interpretations = [{ id: A, title: "Waiting is a test" } as Interpretation];
  const [link] = findLinks(writeLink("Waiting is a test", { kind: "interpretation", id: A }));
  expect(link).toMatchObject({ label: "interpretation", target: { kind: "interpretation", id: A } });
  expect(describeTarget(link!.target, { codes: [], sources: [], interpretations })?.label).toBe("Waiting is a test");
});
