import { invoke } from "@tauri-apps/api/core";

export interface Coder {
  id: string;
  name: string;
}
export interface Source {
  id: string;
  title: string;
  sha256: string;
  length: number;
  pages: number[];
  added_by: string;
  added_at: string;
}
export interface Code {
  id: string;
  name: string;
  definition: string;
  colour: string;
  parent: string | null;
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
}
export interface Snapshot {
  path: string;
  project: { id: string; name: string };
  me: string | null;
  coders: Coder[];
  sources: Source[];
  codes: Code[];
  codings: Coding[];
  memos: Memo[];
  readings: Reading[];
  remote: string | null;
  unsynced: number;
}
/** A project that Strand keeps itself, on iPad. */
export interface Kept {
  path: string;
  name: string;
  unshared: boolean;
}
export interface HistoryEntry {
  author: string;
  message: string;
  time: number;
}
export interface Conflict {
  path: string;
  field: string | null;
  subject: string;
  mine: unknown;
  theirs: unknown;
  their_name: string;
  can_keep_both: boolean;
}
export type Resolution = Pick<Conflict, "path" | "field" | "mine" | "theirs"> & {
  take: "mine" | "theirs" | "both";
};
export type SyncOutcome =
  | { status: "done"; received: number; sent: number; notices: string[] }
  | { status: "conflicts"; conflicts: Conflict[] };
export interface Credentials {
  username: string;
  password: string;
}
export interface Failure {
  kind: "auth" | "error";
  message: string;
}

export function asFailure(e: unknown): Failure {
  if (e && typeof e === "object" && "kind" in e && "message" in e) return e as Failure;
  return { kind: "error", message: e instanceof Error ? e.message : String(e) };
}

export const api = {
  /** `null` where people choose folders themselves. */
  keptProjects: () => invoke<Kept[] | null>("kept_projects"),
  removeKeptProject: (path: string) => invoke<void>("remove_kept_project", { path }),
  createProject: (path: string, name: string, coder: string) =>
    invoke<Snapshot>("create_project", { path, name, coder }),
  openProject: (path: string) => invoke<Snapshot>("open_project", { path }),
  cloneProject: (url: string, path: string, creds: Credentials | null) =>
    invoke<Snapshot>("clone_project", { url, path, creds }),
  closeProject: () => invoke<void>("close_project"),
  joinAsNew: (name: string) => invoke<Snapshot>("join_as_new", { name }),
  joinAsExisting: (id: string) => invoke<Snapshot>("join_as_existing", { id }),
  sourceText: (id: string) => invoke<string>("source_text", { id }),
  restoreSources: () => invoke<void>("restore_sources"),
  holdOriginal: (bytes: Uint8Array) => invoke<void>("hold_original", bytes),
  freezeSource: (source: { title: string; pages: string[]; extractor: string }) =>
    invoke<[string, Snapshot]>("freeze_source", { source }),
  addCode: (name: string, colour: string, parent: string | null) =>
    invoke<[string, Snapshot]>("add_code", { name, colour, parent }),
  updateCode: (code: Code) => invoke<Snapshot>("update_code", { code }),
  deleteCode: (id: string) => invoke<Snapshot>("delete_code", { id }),
  addCoding: (source: string, code: string, start: number, end: number, quote: string) =>
    invoke<Snapshot>("add_coding", { source, code, start, end, quote }),
  removeCoding: (source: string, id: string) =>
    invoke<Snapshot>("remove_coding", { source, id }),
  addReading: (source: string, start: number, end: number, quote: string, text: string) =>
    invoke<Snapshot>("add_reading", { source, start, end, quote, text }),
  removeReading: (source: string, id: string) =>
    invoke<Snapshot>("remove_reading", { source, id }),
  addMemo: (title: string, text: string) => invoke<[string, Snapshot]>("add_memo", { title, text }),
  updateMemo: (id: string, title: string, text: string, before: string) =>
    invoke<Snapshot>("update_memo", { id, title, text, before }),
  deleteMemo: (id: string) => invoke<Snapshot>("delete_memo", { id }),
  history: (item: string | null) => invoke<HistoryEntry[]>("history", { item }),
  connect: (target: string) => invoke<Snapshot>("connect", { target }),
  sync: (creds: Credentials | null, resolutions: Resolution[]) =>
    invoke<[SyncOutcome, Snapshot]>("sync", { creds, resolutions }),
};
