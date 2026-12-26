import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { HistoryList, type Run } from "./App";
import {
  api,
  type Bearing,
  type Evidence,
  type HistoryEntry,
  type Interpretation,
  type InterpretationEdit,
  type Order,
  type Snapshot,
} from "./api";
import { DecisionCard, decisionOn, KeptCard, shownVersion, whose, type Before } from "./Decisions";
import { FromFile } from "./FromFile";
import { BEARINGS, editable, isRejected, ORDERS, readStatus, STATUSES, titled, writeStatus, type Status } from "./interpret";
import { mentionedIn, placeName, type Target } from "./links";
import { MentionedIn } from "./MentionedIn";
import { PrivateChoice } from "./PassagePanel";
import { TextEditor, type Insert } from "./TextEditor";
import { Dialog, when } from "./ui";

/** Files end with a newline, which would look like an empty line here. */
const shown = (text: string) => text.replace(/\n$/, "");
/** The same text, apart from that newline? Then leave what is typed alone. */
const same = (typed: string, stored: string) => typed === stored || `${typed}\n` === stored;
const textHeads = (m: Before) => m.heads.text ?? [];

/**
 * Texts save themselves: shortly after typing stops, and before anything else
 * happens. `flush` lets the rest of the app wait for that.
 */
export function InterpretationView(props: {
  interpretation: Interpretation;
  snap: Snapshot;
  run: Run;
  flush: RefObject<(() => Promise<boolean>) | null>;
  insert: RefObject<Insert | null>;
  onSnap: (snap: Snapshot) => void;
  onDeleted: () => void;
  onOpen: (target: Target) => void;
  onOpenPassage: (source: string, at: number, coder: string) => void;
}) {
  const { interpretation: stored, snap, run, flush, onSnap } = props;
  const { id } = stored;
  const [start] = useState(() => {
    const now = shownVersion(stored, snap);
    return { ...now, text: shown(now.text) };
  });
  const [title, setTitle] = useState(start.title);
  const [text, setText] = useState(start.text);
  const [saved, setSaved] = useState(true);
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [deleting, setDeleting] = useState(false);

  // What is on screen, and what the screen was last known to match when saved.
  const now = useRef({ title: start.title, text: start.text });
  const base = useRef<Before>(start);
  const latest = useRef(snap);
  const saving = useRef<Promise<boolean>>(Promise.resolve(true));
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  /** Put a stored version on screen, unless that only changes the last newline. */
  const load = useCallback((version: Before) => {
    const text = same(now.current.text, version.text) ? now.current.text : shown(version.text);
    now.current = { title: version.title, text };
    base.current = { ...version, text };
    setTitle(version.title);
    setText(text);
    setSaved(true);
  }, []);

  /**
   * Do something once everything typed so far has been saved. With `adopt`, what
   * is being typed continues the text as it is after that.
   */
  const then = useCallback((work: () => Promise<Snapshot | undefined>, adopt = true): Promise<boolean> => {
    clearTimeout(timer.current);
    // One at a time, each starting from what the previous one saved.
    saving.current = saving.current.then(async () => {
      const mine = { title: now.current.title.trim() || base.current.title, text: now.current.text };
      const { heads: seen, ...before } = base.current;
      if (mine.title !== before.title || mine.text !== before.text) {
        const done = await run(() => api.updateInterpretation(id, { ...before, ...mine }, before, seen));
        if (!done) return false;
        const [heads, next] = done;
        latest.current = next;
        base.current = { ...before, ...mine, heads };
        const kept = next.interpretations.find((i) => i.id === id);
        const idle = now.current.text === mine.text && now.current.title.trim() === mine.title;
        // Nothing typed meanwhile, so show what is stored: a colleague's work may be in it.
        if (kept && idle) load(shownVersion(kept, next, heads.text));
        onSnap(next);
      }
      const after = await work();
      if (after) {
        latest.current = after;
        const kept = after.interpretations.find((i) => i.id === id);
        if (kept) {
          const version = shownVersion(kept, after, textHeads(base.current));
          const typed = now.current.text !== base.current.text || now.current.title !== base.current.title;
          if (!typed) load(version);
          else if (adopt) base.current = { ...base.current, heads: version.heads };
        }
        onSnap(after);
      }
      return true;
    });
    return saving.current;
  }, [load, id, onSnap, run]);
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
    load(shownVersion(stored, snap, textHeads(base.current)));
  }, [load, stored, snap]);

  const isPrivate = snap.private.includes(id);
  const canChoose = isPrivate || snap.unsent.includes(id);
  const decision = decisionOn(snap, id, "text");
  const short = snap.decisions.filter((d) => d.item === id && d.field !== "text");
  const open = (field: "order" | "title" | "status") => short.some((d) => d.field === field);
  const current = shownVersion(stored, snap, textHeads(base.current)).heads.text?.[0];
  const others = snap.evidence.some((e) => e.interpretation === id && e.coder !== snap.me);
  /** Settle the texts, after saving what was being typed in one of them. */
  const settle = (value: (now: NonNullable<typeof decision>) => string | null) =>
    then(() =>
      run(async () => {
        const now = decisionOn(latest.current, id, "text");
        if (!now) throw new Error("That has been settled in the meantime.");
        return api.decide(now, value(now));
      }),
    );
  /** Change how it is seen, starting from what is shown. */
  const change = async (from: Interpretation, change: Partial<InterpretationEdit>): Promise<boolean> => {
    let done = false;
    await then(async () => {
      const seen = editable(from);
      const next = await run(() => api.updateInterpretation(id, { ...seen, ...change }, seen, from.heads));
      done = next !== undefined;
      return next?.[1];
    }, false);
    return done;
  };

  const edit = (change: { title?: string; text?: string }) => {
    now.current = { ...now.current, ...change };
    if (change.title !== undefined) setTitle(change.title);
    if (change.text !== undefined) setText(change.text);
    setSaved(false);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 1500);
  };
  const { asks, hint } = ORDERS[stored.order];

  return (
    <div className="writing interpretation">
      {stored.kept && <KeptCard id={id} what="interpretation" kept={stored.kept} snap={snap} run={run} onSnap={onSnap} />}
      {short.map((d) => (
        <DecisionCard key={d.field} decision={d} snap={snap} onSnap={onSnap} />
      ))}
      <div className="row">
        <div className="tabs orders" role="group" aria-label="Order">
          {(Object.keys(ORDERS) as Order[]).map((order) => (
            <button
              key={order}
              id={`order-${order}`}
              aria-pressed={stored.order === order}
              title={ORDERS[order].hint}
              disabled={open("order")}
              onClick={() => stored.order !== order && void change(stored, { order })}
            >
              {ORDERS[order].name}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <span className="hint" role="status">
          {saved ? "Saved" : "Saving…"}
        </span>
      </div>
      <label className="field">
        <span title={hint}>{asks}</span>
        <input
          className="code-name"
          id="title"
          disabled={open("title")}
          value={title}
          onChange={(e) => edit({ title: e.target.value })}
          onBlur={() => void save()}
        />
      </label>
      <div className="privacy">
        {canChoose && (
          <label className="check">
            <input
              id="private"
              type="checkbox"
              checked={isPrivate}
              onChange={(e) => {
                const { checked } = e.target;
                void then(() => run(() => api.setPrivate(id, checked)));
              }}
            />
            <span>Private</span>
          </label>
        )}
        <span className="hint">
          Started by {snap.coders.find((c) => c.id === stored.created_by)?.name ?? "someone"},{" "}
          {when(stored.created_at)}.{" "}
          {isPrivate
            ? "It and the passages linked to it are only on this computer, and never shared. Back up the project to keep a copy."
            : canChoose
              ? "Everyone in the project can read and edit it once you share. After that it can't be made private."
              : "Everyone in the project can read and edit it."}
        </span>
      </div>
      {decision && (
        <section className="conflict" id="versions">
          <p>
            <strong>There are {decision.versions.length} versions of this text.</strong> You can keep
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
      <TextEditor
        insert={props.insert}
        text={text}
        names={snap}
        onChange={(text) => edit({ text })}
        onBlur={() => void save()}
        onOpen={props.onOpen}
      />
      <Standing key={stored.status} interpretation={stored} disabled={open("status")} onChange={change} />
      <MentionedIn
        by={mentionedIn(snap.interpretations, "interpretation", id)}
        onOpen={(id) => props.onOpen({ kind: "interpretation", id })}
      />
      <Beside {...props} />
      <div className="row">
        {text === "" && <FromFile run={run} onText={(text) => (edit({ text }), void save())} />}
        <button
          onClick={() =>
            history
              ? setHistory(null)
              : run(async () => {
                  await save();
                  setHistory(await api.history(id));
                })
          }
        >
          {history ? "Hide history" : "Show history"}
        </button>
        {!others && <button onClick={() => setDeleting(true)}>Delete…</button>}
      </div>
      {history && <HistoryList entries={history} />}
      {deleting && (
        <Dialog title={`Delete “${stored.title}”?`} onClose={() => setDeleting(false)}>
          <p>
            {isPrivate
              ? "It is only on this computer, so it will be gone for good, apart from your backups."
              : canChoose
                ? "It was never shared, but its text stays in the project's history, which is shared."
                : "It disappears for everyone once you share. Its text stays in the project's history."}{" "}
            If you no longer believe it, you can also reject it and write down why.
          </p>
          <div className="actions">
            <button onClick={() => setDeleting(false)}>Keep it</button>
            <button
              className="danger"
              onClick={() =>
                run(async () => {
                  // Finish saving first, so nothing tries to save it afterwards.
                  await save();
                  const next = await api.deleteInterpretation(id);
                  props.onDeleted();
                  onSnap(next);
                })
              }
            >
              Delete interpretation
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

// Reasons that were typed but not saved yet, so that following a passage into a
// source doesn't lose them.
const views = new Map<string, { status: Status; why: string; from: Interpretation }>();

/** How it is seen now. */
function Standing(props: {
  interpretation: Interpretation;
  disabled: boolean;
  onChange: (from: Interpretation, change: Partial<InterpretationEdit>) => Promise<boolean>;
}) {
  const { interpretation: now, disabled } = props;
  const [draft, setDraft] = useState(() => {
    const kept = views.get(now.id);
    return kept?.from.status === now.status ? kept : undefined;
  });
  const before = readStatus(now.status);
  const status = draft?.status ?? before.status;
  const why = draft?.why ?? before.why;
  const edit = (change: { status?: Status; why?: string }) => {
    // An earlier reason belongs to that view of it, not to the next. What was just typed stays.
    const moved = change.status !== undefined && change.status !== status && !draft;
    const next = { status, why: moved ? "" : why, from: draft?.from ?? now, ...change };
    views.set(now.id, next);
    setDraft(next);
  };
  const after = writeStatus(status, why);
  return (
    <form
      className="standing"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!(await props.onChange(draft?.from ?? now, { status: after }))) return;
        views.delete(now.id);
        setDraft(undefined);
      }}
    >
      <fieldset className="choices" disabled={disabled}>
        <legend>How do you see it now?</legend>
        {(Object.keys(STATUSES) as Status[]).map((s) => (
          <label key={s}>
            <input type="radio" name="status" value={s} checked={status === s} onChange={() => edit({ status: s })} />
            {STATUSES[s]}
          </label>
        ))}
      </fieldset>
      <div className="row">
        <textarea
          id="status-why"
          rows={1}
          aria-label={status === "rejected" ? "Why do you reject it?" : "Why? (optional)"}
          placeholder={status === "rejected" ? "Why do you reject it?" : "Why? (optional)"}
          disabled={disabled}
          value={why}
          onChange={(e) => edit({ why: e.target.value })}
        />
        <button
          className="primary"
          id="save-status"
          disabled={disabled || after === now.status || (status === "rejected" && !why.trim())}
        >
          Save
        </button>
      </div>
    </form>
  );
}

interface Linked {
  interpretation: Interpretation;
  snap: Snapshot;
  run: Run;
  onSnap: (snap: Snapshot) => void;
  onOpen: (target: Target) => void;
  onOpenPassage: (source: string, at: number, coder: string) => void;
}

/** The passages linked to an interpretation, and its rivals with theirs. */
function Beside(props: Linked) {
  const { interpretation: now, snap, run, onSnap } = props;
  const [adding, setAdding] = useState(false);
  const links = snap.rivals.filter((r) => r.interpretations.includes(now.id));
  const isRival = (i: Interpretation) => i.id !== now.id && links.some((r) => r.interpretations.includes(i.id));
  const rivals = snap.interpretations.filter(isRival);
  const others = snap.interpretations.filter((i) => i.id !== now.id && !rivals.includes(i));
  return (
    <>
      <div className={rivals.length ? "beside" : undefined}>
        <section className="evidence" aria-label="Passages">
          <h2>{rivals.length ? "This interpretation" : "Passages"}</h2>
          <EvidenceFor {...props} />
        </section>
        {rivals.map((r) => {
          const own = links.find((l) => l.interpretations.includes(r.id) && l.coder === snap.me);
          return (
            <section className="evidence rival" key={r.id} aria-label={`Rival: ${r.title}`}>
              <h2>
                <button onClick={() => props.onOpen({ kind: "interpretation", id: r.id })}>{r.title}</button>
              </h2>
              <p className="hint">
                {ORDERS[r.order].name}. {STATUSES[readStatus(r.status).status]}
                {own && (
                  <button
                    onClick={async () => {
                      const next = await run(() => api.removeRival(own.id));
                      if (next) onSnap(next);
                    }}
                  >
                    Not a rival
                  </button>
                )}
              </p>
              <EvidenceFor {...props} interpretation={r} />
            </section>
          );
        })}
      </div>
      <section>
        <h2>Rivals</h2>
        <p className="hint">Another interpretation of the same thing stands beside this one, with its passages.</p>
        {adding ? (
          <NewInterpretation
            snap={snap}
            order={now.order}
            rivalOf={now.id}
            run={run}
            onCancel={() => setAdding(false)}
            onAdded={(_, next) => {
              setAdding(false);
              onSnap(next);
            }}
          />
        ) : (
          <div className="row">
            <button id="add-rival" onClick={() => setAdding(true)}>
              Write a rival…
            </button>
            {others.length > 0 && (
              <select
                id="set-beside"
                aria-label="Set beside an interpretation you already have"
                value=""
                onChange={async (e) => {
                  const other = e.target.value;
                  const next = await run(() => api.addRival(now.id, other));
                  if (next) onSnap(next);
                }}
              >
                <option value="" disabled>
                  Set beside…
                </option>
                {others.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.title}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
      </section>
    </>
  );
}

/** Always everyone's, so that no challenge is overlooked. */
function EvidenceFor(props: Linked) {
  const { interpretation, snap } = props;
  const all = snap.evidence.filter((e) => e.interpretation === interpretation.id);
  const item = (e: Evidence) => {
    const source = snap.sources.find((s) => s.id === e.source);
    return (
      <li key={e.id}>
        <button onClick={() => props.onOpenPassage(e.source, e.start, e.coder)}>
          <q>{e.quote}</q>
          <small>
            {source ? placeName(source, e.start) : "Unknown"}, added by{" "}
            {snap.coders.find((c) => c.id === e.coder)?.name ?? "Unknown"}, {when(e.created_at)}
          </small>
        </button>
        {e.why && <p>{e.why}</p>}
        {e.coder === snap.me && <RemoveEvidence {...props} id={e.id} />}
      </li>
    );
  };
  return (
    <>
      {all.length === 0 && (
        <p className="hint">
          No passages yet. Select words in a source and choose “{ORDERS[interpretation.order].name}…”.
        </p>
      )}
      {(Object.keys(BEARINGS) as Bearing[]).map((bearing) => {
        const here = all.filter((e) => e.bearing === bearing);
        const missing = bearing === "challenges" && all.length > 0 && !isRejected(interpretation);
        if (here.length === 0 && !missing) return null;
        return (
          <div key={bearing} className={bearing}>
            <h3>{BEARINGS[bearing]}</h3>
            {here.length === 0 && <p className="hint">Nothing challenges this yet. What would?</p>}
            <ul className="passages">{here.map(item)}</ul>
          </div>
        );
      })}
    </>
  );
}

export function RemoveEvidence(props: { id: string; run: Run; onSnap: (snap: Snapshot) => void }) {
  return (
    <button
      className="remove"
      onClick={async () => {
        const next = await props.run(() => api.removeEvidence(props.id));
        if (next) props.onSnap(next);
      }}
    >
      Unlink
    </button>
  );
}

// What has been typed but not added yet.
const beginnings = new Map<string, string>();

/** Write down a new interpretation, perhaps as a rival of another. */
export function NewInterpretation(props: {
  snap: Snapshot;
  order: Order;
  rivalOf?: string;
  run: Run;
  onAdded: (id: string, snap: Snapshot) => void;
  onCancel: () => void;
}) {
  const { snap, order, rivalOf } = props;
  const key = `${snap.id}:${order}:${rivalOf ?? ""}`;
  const [written, setWritten] = useState(beginnings.get(key) ?? "");
  const [isPrivate, setPrivate] = useState(rivalOf !== undefined && snap.private.includes(rivalOf));
  const [busy, setBusy] = useState(false);
  const edit = (next: string) => {
    beginnings.set(key, next);
    setWritten(next);
  };
  return (
    <form
      className="new-interpretation"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        const { title, text } = titled(written);
        const added = await props.run(() => api.addInterpretation(order, title, text, isPrivate, rivalOf ?? null));
        setBusy(false);
        if (!added) return;
        edit("");
        props.onAdded(...added);
      }}
    >
      {!rivalOf && <h2>{ORDERS[order].name}</h2>}
      <label className="field">
        {rivalOf ? "How else could this be understood?" : ORDERS[order].asks}
        <textarea
          id="new-interpretation"
          rows={5}
          autoFocus
          placeholder="The first line becomes the title."
          value={written}
          onChange={(e) => edit(e.target.value)}
        />
        {!rivalOf && <small>{ORDERS[order].hint}</small>}
      </label>
      <PrivateChoice checked={isPrivate} onChange={setPrivate} />
      <div className="row">
        <button className="primary" id="add-interpretation" disabled={busy || !written.trim()}>
          Add interpretation
        </button>
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
