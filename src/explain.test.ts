import { expect, test } from "vitest";
import type { Explanation, Puzzle } from "./api";
import { explainedBy, readStatus, standing, writeStatus } from "./explain";
import { describe as describeTarget, findLinks, writeLink } from "./links";

const A = "1".repeat(64);
const explanation = (status: string) => ({ id: A, statement: "Trust needs\ntime", status }) as Explanation;

test("a status keeps its reason", () => {
  expect(readStatus(writeStatus("rejected", " Too\nearly "))).toEqual({ status: "rejected", why: "Too\nearly" });
  expect(writeStatus("holding", " \n")).toBe("holding");
  expect(readStatus("considering")).toEqual({ status: "considering", why: "" });
});

test("a puzzle opens again when its explanation is rejected", () => {
  expect(standing(null, [])).toEqual({ open: true });
  expect(standing("She meant May", [])).toEqual({ open: false, why: "She meant May" });
  expect(standing(explainedBy(A), [explanation("holding")])).toMatchObject({ open: false, by: { id: A } });
  expect(standing(explainedBy(A), [explanation("rejected\nno")])).toMatchObject({ open: true, by: { id: A } });
  expect(standing(explainedBy(A), []).open).toBe(true);
});

test("memos can link to explanations and puzzles", () => {
  const names = {
    codes: [], sources: [], memos: [],
    explanations: [explanation("holding")],
    puzzles: [{ id: A, text: "Not once?" } as Puzzle],
  };
  for (const [kind, label] of [["explanation", "Trust needs"], ["puzzle", "Not once?"]] as const) {
    const [link] = findLinks(writeLink(label, { kind, id: A }));
    expect(link).toMatchObject({ label, target: { kind, id: A } });
    expect(describeTarget(link!.target, names)?.label).toBe(label);
  }
});
