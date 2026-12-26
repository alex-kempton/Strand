import { invoke } from "@tauri-apps/api/core";

export interface Coder {
  id: string;
  name: string;
}
export interface Source {
  id: string;
  title: string;
  pdf: string;
  sha256: string;
  length: number;
  pages: number[];
  added_by: string;
  added_at: string;
}
export type Field =
  | "name" | "definition" | "colour" | "parent"
  | "title" | "text"
  | "statement" | "status"
  | "answer";
/** The current versions of each field. Editing sends back which ones were seen. */
export type Heads = Partial<Record<Field, string[]>>;
/** Why something a colleague deleted is still here. */
export interface KeptDespite {
  deleted_by: string[];
  in_use: boolean;
}
export interface CodeEdit {
  name: string;
  definition: string;
  colour: string;
  parent: string | null;
}
export interface Code extends CodeEdit {
  id: string;
  heads: Heads;
  kept: KeptDespite | null;
}
export interface Coding {
  id: string;
  code: string;
  source: string;
  coder: string;
  start: number;
  end: number;
  quote: string;
  created_at: string;
}
/** What someone made of a passage at one moment. */
export interface Reading {
  id: string;
  source: string;
  coder: string;
  start: number;
  end: number;
  quote: string;
  text: string;
  created_at: string;
}
export interface Memo {
  id: string;
  title: string;
  created_by: string;
  created_at: string;
  text: string;
  heads: Heads;
  kept: KeptDespite | null;
}
export interface ExplanationEdit {
  statement: string;
  /** `considering`, `holding` or `rejected`, and on the lines below it why. */
  status: string;
}
/** What someone thinks is going on. Always provisional. */
export interface Explanation extends ExplanationEdit {
  id: string;
  created_by: string;
  created_at: string;
  heads: Heads;
  kept: KeptDespite | null;
}
/** Two explanations of the same thing. */
export interface Rival {
  id: string;
  explanations: [string, string];
  coder: string;
}
export type Bearing = "supports" | "challenges" | "unsure";
/** A passage that bears on an explanation. */
export interface Evidence {
  id: string;
  explanation: string;
  source: string;
  coder: string;
  start: number;
  end: number;
  quote: string;
  bearing: Bearing;
  why: string;
  created_at: string;
}
/** A passage that doesn't fit what someone expected. */
export interface Puzzle {
  id: string;
  source: string;
  coder: string;
  start: number;
  end: number;
  quote: string;
  text: string;
  created_at: string;
  /** `null` while it is open. See `standing`. */
  answer: string | null;
  heads: Heads;
}
/** What someone had in front of them when they started editing. */
export type MemoBefore = Pick<Memo, "title" | "text" | "heads">;
/** People changed the same thing without seeing each other's change. */
export interface Decision {
  item: string;
  field: Field;
  subject: string;
  versions: Version[];
  /** For the text of memos: all versions in one. */
  all: string | null;
}
export interface Version {
  ids: string[];
  value: string | null;
  by: string[];
  at: string;
  /** This is itself a decision between earlier versions. */
  decided: boolean;
}
export interface Snapshot {
  path: string;
  /** Higher for a newer snapshot. */
  revision: number;
  id: string;
  name: string;
  me: string | null;
  coders: Coder[];
  sources: Source[];
  codes: Code[];
  codings: Coding[];
  memos: Memo[];
  readings: Reading[];
  explanations: Explanation[];
  rivals: Rival[];
  evidence: Evidence[];
  puzzles: Puzzle[];
  decisions: Decision[];
  notices: { item: string; text: string }[];
  /** Memos that exist only on this computer. */
  private: string[];
  /** Sources and memos that were never shared, so they can still be taken back. */
  unsent: string[];
  /** Sources whose PDF isn't on this computer yet. */
  without_pdf: string[];
  folder: string | null;
  unshared: number;
  messages: string[];
  can_share_again: boolean;
  fingerprint: string;
}
export interface Kept {
  path: string;
  name: string;
  unshared: number;
  private_memos: number;
  has_folder: boolean;
  /** Made with an earlier version of Strand. */
  old: boolean;
}
export interface Home {
  projects: Kept[];
  can_share: boolean;
  /** Backups that can be restored without choosing a file, on iPad. */
  backups: string[];
}
export interface HistoryEntry {
  author: string;
  message: string;
  at: string;
}

export function problem(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String(e.message);
  return String(e);
}

export const api = {
  home: () => invoke<Home>("home"),
  removeProject: (path: string) => invoke<void>("remove_project", { path }),
  createProject: (name: string, coder: string) => invoke<Snapshot>("create_project", { name, coder }),
  openProject: (path: string) => invoke<Snapshot>("open_project", { path }),
  joinProject: (folder: string) => invoke<Snapshot>("join_project", { folder }),
  restoreBackup: (path: string) => invoke<Snapshot>("restore_backup", { path }),
  /** Without a path, Strand chooses the place. Returns the file's name. */
  backUp: (path: string | null) => invoke<string>("back_up", { path }),
  closeProject: () => invoke<void>("close_project"),
  joinAsNew: (name: string) => invoke<Snapshot>("join_as_new", { name }),
  joinAsExisting: (id: string) => invoke<Snapshot>("join_as_existing", { id }),
  sourceText: (id: string) => invoke<string>("source_text", { id }),
  sourcePdf: async (id: string) => new Uint8Array(await invoke<ArrayBuffer>("source_pdf", { id })),
  /** The file that `addSource` will add. */
  holdPdf: (bytes: Uint8Array) => invoke<void>("hold_pdf", bytes),
  addSource: (source: { title: string; pages: string[]; extractor: string }) =>
    invoke<[string, Snapshot]>("add_source", { source }),
  removeSource: (id: string) => invoke<Snapshot>("remove_source", { id }),
  addCode: (name: string, colour: string, parent: string | null) =>
    invoke<[string, Snapshot]>("add_code", { name, colour, parent }),
  updateCode: (id: string, edit: CodeEdit, before: CodeEdit, heads: Heads) =>
    invoke<Snapshot>("update_code", { id, edit, before, heads }),
  deleteCode: (id: string) => invoke<Snapshot>("delete_code", { id }),
  /** Keep a code, memo or explanation that a colleague deleted. */
  keep: (id: string) => invoke<Snapshot>("keep", { id }),
  decide: (d: Decision, value: string | null) =>
    invoke<Snapshot>("decide", {
      item: d.item,
      field: d.field,
      seen: d.versions.flatMap((v) => v.ids),
      value,
    }),
  addCoding: (source: string, code: string, start: number, end: number, quote: string) =>
    invoke<Snapshot>("add_coding", { source, code, start, end, quote }),
  removeCoding: (id: string) => invoke<Snapshot>("remove_coding", { id }),
  addReading: (source: string, start: number, end: number, quote: string, text: string) =>
    invoke<Snapshot>("add_reading", { source, start, end, quote, text }),
  removeReading: (id: string) => invoke<Snapshot>("remove_reading", { id }),
  addExplanation: (statement: string, rivalOf: string | null) =>
    invoke<[string, Snapshot]>("add_explanation", { statement, rivalOf }),
  updateExplanation: (id: string, edit: ExplanationEdit, before: ExplanationEdit, heads: Heads) =>
    invoke<Snapshot>("update_explanation", { id, edit, before, heads }),
  deleteExplanation: (id: string) => invoke<Snapshot>("delete_explanation", { id }),
  addRival: (one: string, other: string) => invoke<Snapshot>("add_rival", { one, other }),
  removeRival: (id: string) => invoke<Snapshot>("remove_rival", { id }),
  addEvidence: (
    explanation: string, source: string, start: number, end: number, quote: string, bearing: Bearing, why: string,
  ) => invoke<Snapshot>("add_evidence", { explanation, source, start, end, quote, bearing, why }),
  removeEvidence: (id: string) => invoke<Snapshot>("remove_evidence", { id }),
  addPuzzle: (source: string, start: number, end: number, quote: string, text: string) =>
    invoke<Snapshot>("add_puzzle", { source, start, end, quote, text }),
  /** Close a puzzle, or open it again with `null`. */
  answerPuzzle: (id: string, answer: string | null, heads: Heads) =>
    invoke<Snapshot>("answer_puzzle", { id, answer, heads }),
  removePuzzle: (id: string) => invoke<Snapshot>("remove_puzzle", { id }),
  addMemo: (title: string, text: string) => invoke<[string, Snapshot]>("add_memo", { title, text }),
  /** Also returns the versions that now hold exactly what was typed. */
  updateMemo: (id: string, title: string, text: string, before: MemoBefore) =>
    invoke<[Heads, Snapshot]>("update_memo", { id, title, text, before }),
  setPrivate: (id: string, isPrivate: boolean) =>
    invoke<Snapshot>("set_private", { id, private: isPrivate }),
  deleteMemo: (id: string) => invoke<Snapshot>("delete_memo", { id }),
  history: (item: string | null) => invoke<HistoryEntry[]>("history", { item }),
  connect: (folder: string) => invoke<Snapshot>("connect", { folder }),
  share: (note: string) => invoke<[number, Snapshot]>("share", { note }),
  shareAgain: () => invoke<[number, Snapshot]>("share_again"),
  /** `null` if nothing changed. */
  receive: () => invoke<Snapshot | null>("receive"),
};
