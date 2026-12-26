// How interpretations are written down, and how they are shown.

import type { Bearing, Interpretation, InterpretationEdit, Order } from "./api";

export type Status = "question" | "considering" | "holding" | "rejected";

export const ORDERS: Record<Order, { name: string; asks: string; hint: string }> = {
  first: {
    name: "First order",
    asks: "What does this mean to them?",
    hint: "What something means to the people you study, as you understand it.",
  },
  second: {
    name: "Second order",
    asks: "What do you think is going on?",
    hint: "Your own understanding of it, drawing on passages, field notes and first-order interpretations.",
  },
};
export const STATUSES: Record<Status, string> = {
  question: "Open question",
  considering: "Considering",
  holding: "Holding for now",
  rejected: "Rejected",
};
export const BEARINGS: Record<Bearing, string> = {
  supports: "Supports",
  challenges: "Challenges",
  unsure: "Unsure",
};
export const BEARING_COLOURS: Record<Bearing, string> = {
  supports: "#2f7f79",
  challenges: "#b3402a",
  unsure: "#7d8784",
};

/** A status is stored with the reason for it on the lines below. */
export function readStatus(text: string): { status: Status; why: string } {
  const [status, ...why] = text.split("\n");
  return { status: status as Status, why: why.join("\n") };
}
export const writeStatus = (status: Status, why: string) => (why.trim() ? `${status}\n${why.trim()}` : status);
export const isRejected = (i: Interpretation) => readStatus(i.status).status === "rejected";

/** Just what can be edited. */
export const editable = ({ order, title, text, status }: InterpretationEdit): InterpretationEdit => ({
  order, title, text, status,
});

const LONGEST_TITLE = 120;

/** The first line is what an interpretation is called. If that is a long one, its beginning is. */
export function titled(written: string): { title: string; text: string } {
  const all = written.trim();
  const [first = "", ...rest] = all.split("\n");
  if (first.length <= LONGEST_TITLE) return { title: first.trim(), text: rest.join("\n").trim() };
  const cut = first.slice(0, LONGEST_TITLE);
  const space = cut.lastIndexOf(" ");
  // Never half of an emoji.
  const beginning = space > 0 ? cut.slice(0, space) : cut.replace(/[\ud800-\udbff]$/, "");
  return { title: `${beginning}…`, text: all };
}
