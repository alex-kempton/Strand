import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Run } from "./App";
import { api, type Draft, type NoteText, type Snapshot } from "./api";
import { FromFile } from "./FromFile";
import { Dialog } from "./ui";

/** A field note being written. It saves itself, on this computer only. */
export function NoteView(props: {
  draft: Draft;
  /** Lets the rest of the app save what has been typed first. */
  flush: RefObject<(() => Promise<boolean>) | null>;
  shares: boolean;
  run: Run;
  onSnap: (snap: Snapshot) => void;
  onDeleted: () => void;
  onFinished: (source: string) => void;
}) {
  const { flush, run, onSnap } = props;
  const { id, ...start } = props.draft;
  const [note, setNote] = useState<NoteText>(start);
  const [saved, setSaved] = useState(true);
  const [asking, setAsking] = useState<"finish" | "delete" | null>(null);
  const [busy, setBusy] = useState(false);
  const now = useRef(note);
  const stored = useRef(note);
  const saving = useRef<Promise<boolean>>(Promise.resolve(true));
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const save = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current);
    // One at a time, so that the latest is what stays.
    saving.current = saving.current.then(async () => {
      const mine = now.current;
      if (mine === stored.current) return true;
      const next = await run(() => api.updateNote(id, mine));
      if (!next) return false;
      stored.current = mine;
      setSaved(now.current === mine);
      onSnap(next);
      return true;
    });
    return saving.current;
  }, [id, onSnap, run]);

  useEffect(() => {
    flush.current = save;
    return () => {
      flush.current = null;
      void save();
    };
  }, [flush, save]);

  const edit = (change: Partial<NoteText>) => {
    now.current = { ...now.current, ...change };
    setNote(now.current);
    setSaved(false);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 1500);
  };
  const complete = note.title.trim() && note.date && note.text.trim();

  return (
    <div className="writing note-view">
      <div className="row">
        <h2>Field note</h2>
        <span className="hint" role="status">
          {saved ? "Saved" : "Saving…"}
        </span>
      </div>
      <p className="hint">
        A draft, on this computer only. Once you finish it, it becomes a PDF that you can code, quote and link
        like any other source.
      </p>
      <label className="field">
        Title
        <input
          id="note-title"
          className="code-name"
          value={note.title}
          onChange={(e) => edit({ title: e.target.value })}
          onBlur={() => void save()}
        />
      </label>
      <div className="row when-where">
        <label className="field">
          Date
          <input id="note-date" type="date" value={note.date} onChange={(e) => edit({ date: e.target.value })} />
        </label>
        <label className="field">
          Place (optional)
          <input
            id="note-place"
            value={note.place}
            onChange={(e) => edit({ place: e.target.value })}
            onBlur={() => void save()}
          />
        </label>
      </div>
      <textarea
        id="note-text"
        aria-label="Text"
        placeholder="What did you see, hear and notice? What was your own part in it?"
        value={note.text}
        onChange={(e) => edit({ text: e.target.value })}
        onBlur={() => void save()}
      />
      <div className="row">
        <button className="primary" id="finish-note" disabled={!complete} onClick={() => setAsking("finish")}>
          Finish…
        </button>
        {!complete && <span className="hint">It needs a title, a date and some text first.</span>}
        <span className="spacer" />
        {note.text === "" && <FromFile run={run} onText={(text) => (edit({ text }), void save())} />}
        <button id="delete-note" onClick={() => setAsking("delete")}>
          Delete…
        </button>
      </div>
      {asking === "finish" && (
        <Dialog title="Finish this field note?" onClose={() => setAsking(null)}>
          <p>
            It becomes a PDF with its title, date and place, and a source in this project.
            {props.shares
              ? " Until you share, you can still go on writing. After that it stays as it is, and you can write a new one."
              : " You can still go on writing in it later."}
          </p>
          {props.shares && (
            <p>
              Everyone in the project gets it when you share. Are all names and other identifying details gone, or
              are you allowed to share them?
            </p>
          )}
          <div className="actions">
            <button onClick={() => setAsking(null)}>Keep writing</button>
            <button
              className="primary"
              id="finish-now"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const done = (await save()) && (await run(() => api.finishNote(id)));
                setBusy(false);
                setAsking(null);
                if (!done) return;
                onSnap(done[1]);
                props.onFinished(done[0]);
              }}
            >
              Finish it
            </button>
          </div>
        </Dialog>
      )}
      {asking === "delete" && (
        <Dialog title="Delete this field note?" onClose={() => setAsking(null)}>
          <p>It is only on this computer, so it will be gone for good, apart from your backups.</p>
          <div className="actions">
            <button onClick={() => setAsking(null)}>Keep it</button>
            <button
              className="danger"
              onClick={() =>
                run(async () => {
                  // Finish saving first, so nothing tries to save it afterwards.
                  await save();
                  const next = await api.deleteNote(id);
                  props.onDeleted();
                  onSnap(next);
                })
              }
            >
              Delete field note
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
