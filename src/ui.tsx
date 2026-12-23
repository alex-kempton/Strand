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

// Places the user has agreed to share with, per project. A project
// folder received from someone else may already point somewhere. Keyed by id,
// because on iPad the path changes whenever the app is updated.
const APPROVED = "approved-locations";
const approved = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(APPROVED) ?? "{}");
  } catch {
    return {};
  }
};
export const isApproved = (id: string, remote: string) => approved()[id] === remote;
export function approve(id: string, remote: string) {
  localStorage.setItem(APPROVED, JSON.stringify({ ...approved(), [id]: remote }));
}

export function when(time: number | string): string {
  const date = new Date(typeof time === "number" ? time * 1000 : time);
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
