import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { HistoryList, type Run } from "./App";
import { api, type HistoryEntry, type Memo, type Snapshot } from "./api";
import { readFile, TEXT_FILES } from "./files";
import { mentionedIn, type Target } from "./links";
import { MemoEditor, type Insert } from "./MemoEditor";
import { MentionedIn } from "./MentionedIn";
import { Dialog, when } from "./ui";

/** Files end with a newline, which would look like an empty line here. */
const shown = (text: string) => text.replace(/\n$/, "");
/** The same text, apart from that newline? Then leave what is typed alone. */
const same = (typed: string, stored: string) => typed === stored || `${typed}\n` === stored;

/**
 * Memos save themselves: shortly after typing stops, and before anything else
 * happens. `flush` lets the rest of the app wait for that.
 */
export function MemoView(props: {
  memo: Memo;
  snap: Snapshot;
  run: Run;
  flush: RefObject<(() => Promise<void>) | null>;
  insert: RefObject<Insert | null>;
  onSnap: (snap: Snapshot) => void;
  onDeleted: () => void;
  onOpen: (target: Target) => void;
}) {
  const { memo, snap, run, flush, onSnap } = props;
  const [title, setTitle] = useState(memo.title);
  const [text, setText] = useState(shown(memo.text));
  const [saved, setSaved] = useState(true);
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [deleting, setDeleting] = useState(false);

  // What is on screen, and what the screen was last known to match on disk.
  const now = useRef({ title: memo.title, text: shown(memo.text) });
  const base = useRef({ title: memo.title, text: shown(memo.text) });
  const saving = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const save = useCallback((): Promise<void> => {
    clearTimeout(timer.current);
    // One at a time, each starting from what the previous one saved.
    saving.current = saving.current.then(async () => {
      const mine = { ...now.current, title: now.current.title.trim() || base.current.title };
      const before = base.current;
      if (mine.title === before.title && mine.text === before.text) return;
      const next = await run(() => api.updateMemo(memo.id, mine.title, mine.text, before.text));
      const stored = next?.memos.find((m) => m.id === memo.id);
      if (!next || !stored) return;
      if (now.current.text === mine.text) {
        // Nothing typed meanwhile, so show what was stored: a sync may have added to it.
        if (!same(mine.text, stored.text)) now.current.text = shown(stored.text);
        setText(now.current.text);
        base.current = { title: stored.title, text: now.current.text };
        setSaved(true);
      } else {
        base.current = { title: stored.title, text: mine.text };
      }
      onSnap(next);
    });
    return saving.current;
  }, [memo.id, onSnap, run]);

  useEffect(() => {
    flush.current = save;
    return () => {
      flush.current = null;
      void save();
    };
  }, [flush, save]);

  // A sync brought changes while nothing was being typed.
  useEffect(() => {
    const { title: t, text: x } = now.current;
    if (t !== base.current.title || x !== base.current.text) return;
    now.current = { title: memo.title, text: same(x, memo.text) ? x : shown(memo.text) };
    base.current = { ...now.current };
    setTitle(memo.title);
    setText(now.current.text);
  }, [memo.title, memo.text]);

  const edit = (change: { title?: string; text?: string }) => {
    now.current = { ...now.current, ...change };
    if (change.title !== undefined) setTitle(change.title);
    if (change.text !== undefined) setText(change.text);
    setSaved(false);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 1500);
  };

  return (
    <div className="memo-view">
      <div className="row">
        <input
          className="code-name"
          aria-label="Title"
          value={title}
          onChange={(e) => edit({ title: e.target.value })}
          onBlur={() => void save()}
        />
        <span className="hint" role="status">
          {saved ? "Saved" : "Saving…"}
        </span>
      </div>
      <p className="hint">
        Started by {snap.coders.find((c) => c.id === memo.created_by)?.name ?? "someone"},{" "}
        {when(memo.created_at)}. Everyone in the project can read and edit it.
      </p>
      <MemoEditor
        insert={props.insert}
        text={text}
        names={snap}
        onChange={(text) => edit({ text })}
        onBlur={() => void save()}
        onOpen={props.onOpen}
      />
      <MentionedIn
        memos={mentionedIn(snap.memos, "memo", memo.id)}
        onOpen={(id) => props.onOpen({ kind: "memo", id })}
      />
      <div className="row">
        {text === "" && (
          <label className="file-button">
            Start from a text file…
            <input
              type="file"
              accept={TEXT_FILES}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                void run(async () => {
                  const read = readFile(new Uint8Array(await file.arrayBuffer()));
                  if (read.kind === "pdf") throw new Error("Memos are text. Add PDFs as sources.");
                  if (read.kind === "unsupported") throw new Error(read.why);
                  edit({ text: read.text.replace(/\r\n?/g, "\n") });
                  await save();
                });
              }}
            />
          </label>
        )}
        <button
          onClick={() =>
            history
              ? setHistory(null)
              : run(async () => {
                  await save();
                  setHistory(await api.history(memo.id));
                })
          }
        >
          {history ? "Hide history" : "Show history"}
        </button>
        <button onClick={() => setDeleting(true)}>Delete memo…</button>
      </div>
      {history && <HistoryList entries={history} />}
      {deleting && (
        <Dialog title={`Delete “${memo.title}”?`} onClose={() => setDeleting(false)}>
          <p>It disappears for everyone at the next sync. Its text stays in the project's history.</p>
          <div className="actions">
            <button onClick={() => setDeleting(false)}>Keep it</button>
            <button
              className="danger"
              onClick={() =>
                run(async () => {
                  // Finish saving first, so nothing tries to save it afterwards.
                  await save();
                  const next = await api.deleteMemo(memo.id);
                  props.onDeleted();
                  onSnap(next);
                })
              }
            >
              Delete memo
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
