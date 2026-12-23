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

// Places the user has agreed to share with, per project folder. A project
// folder received from someone else may already point somewhere.
const APPROVED = "approved-locations";
const approved = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(APPROVED) ?? "{}");
  } catch {
    return {};
  }
};
export const isApproved = (path: string, remote: string) => approved()[path] === remote;
export function approve(path: string, remote: string) {
  localStorage.setItem(APPROVED, JSON.stringify({ ...approved(), [path]: remote }));
}

export function when(time: number | string): string {
  const date = new Date(typeof time === "number" ? time * 1000 : time);
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
