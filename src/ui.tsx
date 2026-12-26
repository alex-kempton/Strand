import { open, save } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, type ReactNode } from "react";

export function Dialog(props: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!ref.current!.open) ref.current!.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={props.title}
      onCancel={(e) => {
        e.preventDefault();
        props.onClose();
      }}
    >
      <h2>{props.title}</h2>
      {props.children}
    </dialog>
  );
}

const BACKUPS = [{ name: "Strand backup", extensions: ["strandbackup"] }];

/** A place on this computer, typed or chosen. */
export function PathField(props: {
  id: string;
  label: string;
  hint?: string;
  choose: "folder" | "backup" | { newBackup: string };
  value: string;
  onChange: (path: string) => void;
}) {
  const { choose } = props;
  return (
    <label className="field">
      {props.label}
      <span className="row">
        <input id={props.id} value={props.value} onChange={(e) => props.onChange(e.target.value)} required />
        <button
          type="button"
          onClick={async () => {
            const path =
              typeof choose === "object"
                ? await save({ defaultPath: `${choose.newBackup}.strandbackup`, filters: BACKUPS })
                : await open(choose === "folder" ? { directory: true } : { filters: BACKUPS });
            if (typeof path === "string") props.onChange(path);
          }}
        >
          Browse…
        </button>
      </span>
      {props.hint && <small>{props.hint}</small>}
    </label>
  );
}

// Folders the user has agreed to share a project in. Kept here rather than
// with the project, so that a restored backup asks again.
const APPROVED = "approved-folders";
const approved = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(APPROVED) ?? "{}");
  } catch {
    return {};
  }
};
export const isApproved = (project: string, folder: string) => approved()[project] === folder;
export function approve(project: string, folder: string) {
  localStorage.setItem(APPROVED, JSON.stringify({ ...approved(), [project]: folder }));
}

export const changes = (n: number) => (n === 1 ? "1 change" : `${n} changes`);

export function when(time: string): string {
  return new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** A date without a time, as `2027-01-08`. */
export const day = (date: string) => new Date(`${date}T12:00`).toLocaleDateString(undefined, { dateStyle: "medium" });

/** Today here, as `2027-01-08`. */
export function today(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}
