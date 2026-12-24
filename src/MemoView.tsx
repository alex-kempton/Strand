import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { HistoryList, type Run } from "./App";
import { api, type HistoryEntry, type Memo, type MemoBefore, type Snapshot } from "./api";
import { DecisionCard, decisionOn, KeptCard, shownVersion, whose } from "./Decisions";
import { readFile, TEXT_FILES } from "./files";
import { mentionedIn, type Target } from "./links";
import { MemoEditor, type Insert } from "./MemoEditor";
import { MentionedIn } from "./MentionedIn";
import { Dialog, when } from "./ui";

/** Files end with a newline, which would look like an empty line here. */
const shown = (text: string) => text.replace(/\n$/, "");
/** The same text, apart from that newline? Then leave what is typed alone. */
const same = (typed: string, stored: string) => typed === stored || `${typed}\n` === stored;
const textHeads = (m: MemoBefore) => m.heads.text ?? [];

/**
 * Memos save themselves: shortly after typing stops, and before anything else
 * happens. `flush` lets the rest of the app wait for that.
 */
export function MemoView(props: {
  memo: Memo;
  snap: Snapshot;
  run: Run;
  flush: RefObject<(() => Promise<boolean>) | null>;
  insert: RefObject<Insert | null>;
  onSnap: (snap: Snapshot) => void;
  onDeleted: () => void;
  onOpen: (target: Target) => void;
}) {
  const { memo, snap, run, flush, onSnap } = props;
  const [start] = useState(() => {
    const now = shownVersion(memo, snap);
    return { ...now, text: shown(now.text) };
  });
  const [title, setTitle] = useState(start.title);
  const [text, setText] = useState(start.text);
  const [saved, setSaved] = useState(true);
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [deleting, setDeleting] = useState(false);

  // What is on screen, and what the screen was last known to match when saved.
  const now = useRef({ title: start.title, text: start.text });
  const base = useRef<MemoBefore>(start);
  const latest = useRef(snap);
  const saving = useRef<Promise<boolean>>(Promise.resolve(true));
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  /** Put a stored version on screen, unless that only changes the last newline. */
  const load = useCallback((version: MemoBefore) => {
    const text = same(now.current.text, version.text) ? now.current.text : shown(version.text);
    now.current = { title: version.title, text };
    base.current = { ...version, text };
    setTitle(version.title);
    setText(text);
    setSaved(true);
  }, []);

  /** Do something once everything typed so far has been saved. */
  const then = useCallback((work: () => Promise<Snapshot | undefined>): Promise<boolean> => {
    clearTimeout(timer.current);
    // One at a time, each starting from what the previous one saved.
    saving.current = saving.current.then(async () => {
      const mine = { title: now.current.title.trim() || base.current.title, text: now.current.text };
      const before = base.current;
      if (mine.title !== before.title || mine.text !== before.text) {
        const done = await run(() => api.updateMemo(memo.id, mine.title, mine.text, before));
        if (!done) return false;
        const [heads, next] = done;
        latest.current = next;
        base.current = { ...mine, heads };
        const stored = next.memos.find((m) => m.id === memo.id);
        const idle = now.current.text === mine.text && now.current.title.trim() === mine.title;
        // Nothing typed meanwhile, so show what is stored: a colleague's work may be in it.
        if (stored && idle) load(shownVersion(stored, next, heads.text));
        onSnap(next);
      }
      const after = await work();
      if (after) {
        latest.current = after;
        const stored = after.memos.find((m) => m.id === memo.id);
        if (stored) {
          const version = shownVersion(stored, after, textHeads(base.current));
          const typed = now.current.text !== base.current.text || now.current.title !== base.current.title;
          if (typed) base.current = { ...base.current, heads: version.heads };
          else load(version);
        }
        onSnap(after);
      }
      return true;
    });
    return saving.current;
  }, [load, memo.id, onSnap, run]);
  const save = useCallback(() => then(async () => undefined), [then]);

  useEffect(() => {
    flush.current = save;
    return () => {
      flush.current = null;
      void save();
    };
  }, [flush, save]);

  // A colleague's work arrived while nothing was being typed.
  useEffect(() => {
    if (snap.revision < latest.current.revision) return;
    latest.current = snap;
    const { title: t, text: x } = now.current;
    if (t !== base.current.title || x !== base.current.text) return;
    load(shownVersion(memo, snap, textHeads(base.current)));
  }, [load, memo, snap]);

  const isPrivate = snap.private.includes(memo.id);
  const canChoose = isPrivate || snap.unsent.includes(memo.id);
  const decision = decisionOn(snap, memo.id, "text");
  const titles = decisionOn(snap, memo.id, "title");
  const current = shownVersion(memo, snap, textHeads(base.current)).heads.text?.[0];
  /** Settle the texts, after saving what was being typed in one of them. */
  const settle = (value: (now: NonNullable<typeof decision>) => string | null) =>
    then(() =>
      run(async () => {
        const now = decisionOn(latest.current, memo.id, "text");
        if (!now) throw new Error("That has been settled in the meantime.");
        return api.decide(now, value(now));
      }),
    );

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
      {memo.kept && <KeptCard id={memo.id} what="memo" kept={memo.kept} snap={snap} run={run} onSnap={onSnap} />}
      {titles && <DecisionCard decision={titles} snap={snap} onSnap={onSnap} />}
      <div className="row">
        <input
          className="code-name"
          aria-label="Title"
          disabled={titles !== undefined}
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
        {when(memo.created_at)}.
      </p>
      <div className="privacy">
        {canChoose && (
          <label className="check">
            <input
              id="private"
              type="checkbox"
              checked={isPrivate}
              onChange={(e) => {
                const { checked } = e.target;
                void then(() => run(() => api.setPrivate(memo.id, checked)));
              }}
            />
            <span>Private</span>
          </label>
        )}
        <span className="hint">
          {isPrivate
            ? "Only on this computer, and never shared. Back up the project to keep a copy."
            : canChoose
              ? "Everyone in the project can read and edit this memo once you share. After that it can't be made private."
              : "Everyone in the project can read and edit this memo. It has been shared, so it can't be made private again."}
        </span>
      </div>
      {decision && (
        <section className="conflict" id="versions">
          <p>
            <strong>There are {decision.versions.length} versions of this memo.</strong> You can keep
            writing in the one you see, and settle it now or later. All of them stay in the history.
          </p>
          <div className="tabs" role="tablist">
            {decision.versions.map((v) => (
              <button
                key={v.ids[0]}
                role="tab"
                aria-selected={v.ids[0] === current}
                onClick={() =>
                  then(async () => {
                    base.current = { ...base.current, heads: { ...base.current.heads, text: v.ids } };
                    now.current = { ...now.current, text: base.current.text };
                    return latest.current;
                  })
                }
              >
                {whose(snap, v)}
              </button>
            ))}
          </div>
          <div className="row">
            <button id="keep-this" onClick={() => settle(() => now.current.text)}>
              Keep only this version
            </button>
            {decision.all !== null && (
              <button id="keep-all" onClick={() => settle((d) => d.all)}>
                Keep all, one after the other where they differ
              </button>
            )}
          </div>
        </section>
      )}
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
          <p>
            {isPrivate
              ? "It is only on this computer, so it will be gone for good, apart from your backups."
              : canChoose
                ? "It was never shared, but its text stays in the project's history, which is shared."
                : "It disappears for everyone once you share. Its text stays in the project's history."}
          </p>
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
