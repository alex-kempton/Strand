// How explanations and puzzles are written down, and how they are shown.

import type { Bearing, Explanation, Puzzle } from "./api";

export type Status = "considering" | "holding" | "rejected";

export const STATUSES: Record<Status, string> = {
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
export const isRejected = (e: Explanation) => readStatus(e.status).status === "rejected";

/** The first line of a text, to recognise it by. */
export const heading = (text: string) => text.split("\n", 1)[0]!;

const EXPLAINED_BY = "strand:explanation/";
export const explainedBy = (explanation: string) => EXPLAINED_BY + explanation;

export interface Standing {
  open: boolean;
  /** The explanation that accounts for it, or did until that was rejected. */
  by?: Explanation;
  /** Why it no longer puzzles. */
  why?: string;
}

/** Where a puzzle stands. It is open again once its explanation is rejected. */
export function standing(answer: Puzzle["answer"], explanations: Explanation[]): Standing {
  if (answer === null) return { open: true };
  if (!answer.startsWith(EXPLAINED_BY)) return { open: false, why: answer };
  const by = explanations.find((e) => explainedBy(e.id) === answer);
  return { open: !by || isRejected(by), by };
}
