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
  /** For a field note that was written in Strand. */
  note: { date: string; place: string } | null;
}
export type Field =
  | "name" | "definition" | "colour" | "parent"
  | "order" | "title" | "text" | "status";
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
export type Order = "first" | "second";
export interface InterpretationEdit {
  /** What something means to the people studied, or what someone thinks is going on. */
  order: Order;
  title: string;
  text: string;
  /** See `readStatus`. */
  status: string;
}
/** Always provisional. */
export interface Interpretation extends InterpretationEdit {
  id: string;
  created_by: string;
  created_at: string;
  heads: Heads;
  kept: KeptDespite | null;
}
/** Two interpretations of the same thing. */
export interface Rival {
  id: string;
  interpretations: [string, string];
  coder: string;
}
export type Bearing = "supports" | "challenges" | "unsure";
/** A passage that bears on an interpretation. */
export interface Evidence {
  id: string;
  interpretation: string;
  source: string;
  coder: string;
  start: number;
  end: number;
  quote: string;
  bearing: Bearing;
  why: string;
  created_at: string;
}
export interface NoteText {
  title: string;
  /** `2027-01-08`, or empty. */
  date: string;
  place: string;
  text: string;
}
/** A field note that is still being written. Only on this computer. */
export interface Draft extends NoteText {
  id: string;
}
/** People changed the same thing without seeing each other's change. */
export interface Decision {
  item: string;
  field: Field;
  subject: string;
  versions: Version[];
  /** For the text of interpretations: all versions in one. */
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
  interpretations: Interpretation[];
  rivals: Rival[];
  evidence: Evidence[];
  decisions: Decision[];
  notices: { item: string; text: string }[];
  /** The latest first. */
  drafts: Draft[];
  /** Interpretations that exist only on this computer. */
  private: string[];
  /** Sources and interpretations that were never shared, so they can still be taken back. */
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
  /** Private interpretations and unfinished field notes. */
  private: number;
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
  /** Keep a code or interpretation that a colleague deleted. */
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
  addInterpretation: (order: Order, title: string, text: string, isPrivate: boolean, rivalOf: string | null) =>
    invoke<[string, Snapshot]>("add_interpretation", { order, title, text, private: isPrivate, rivalOf }),
  /** Also returns the versions that now hold exactly what was typed. */
  updateInterpretation: (id: string, edit: InterpretationEdit, before: InterpretationEdit, heads: Heads) =>
    invoke<[Heads, Snapshot]>("update_interpretation", { id, edit, before, heads }),
  setPrivate: (id: string, isPrivate: boolean) =>
    invoke<Snapshot>("set_private", { id, private: isPrivate }),
  deleteInterpretation: (id: string) => invoke<Snapshot>("delete_interpretation", { id }),
  addRival: (one: string, other: string) => invoke<Snapshot>("add_rival", { one, other }),
  removeRival: (id: string) => invoke<Snapshot>("remove_rival", { id }),
  addEvidence: (
    interpretation: string, source: string, start: number, end: number, quote: string, bearing: Bearing, why: string,
  ) => invoke<Snapshot>("add_evidence", { interpretation, source, start, end, quote, bearing, why }),
  removeEvidence: (id: string) => invoke<Snapshot>("remove_evidence", { id }),
  addNote: (note: NoteText) => invoke<[string, Snapshot]>("add_note", { note }),
  updateNote: (id: string, note: NoteText) => invoke<Snapshot>("update_note", { id, note }),
  deleteNote: (id: string) => invoke<Snapshot>("delete_note", { id }),
  /** Make a field note into a PDF. Returns the source it became. */
  finishNote: (id: string) => invoke<[string, Snapshot]>("finish_note", { id }),
  reopenNote: (source: string) => invoke<[string, Snapshot]>("reopen_note", { source }),
  history: (item: string | null) => invoke<HistoryEntry[]>("history", { item }),
  connect: (folder: string) => invoke<Snapshot>("connect", { folder }),
  share: (note: string) => invoke<[number, Snapshot]>("share", { note }),
  shareAgain: () => invoke<[number, Snapshot]>("share_again"),
  /** `null` if nothing changed. */
  receive: () => invoke<Snapshot | null>("receive"),
};
