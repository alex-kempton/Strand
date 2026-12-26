import { useState } from "react";
import { HistoryList, type Run } from "./App";
import { api, type Bearing, type Evidence, type Explanation, type HistoryEntry, type Snapshot } from "./api";
import { DecisionCard, KeptCard } from "./Decisions";
import { BEARINGS, heading, isRejected, readStatus, standing, STATUSES, writeStatus, type Status } from "./explain";
import { mentionedIn, placeName } from "./links";
import { MentionedIn } from "./MentionedIn";
import { when } from "./ui";

interface Draft {
  statement?: string;
  status?: Status;
  why?: string;
  /** The explanation when the user started editing: a colleague's work may arrive meanwhile. */
  base: Explanation;
}
// What has been typed but not saved yet, so that following evidence into a
// source doesn't lose it.
const drafts = new Map<string, Draft>();
const beginnings = new Map<string, string>();

/** Write down a new explanation, perhaps as a rival of another. */
export function NewExplanation(props: {
  snap: Snapshot;
  rivalOf?: string;
  run: Run;
  onAdded: (id: string, snap: Snapshot) => void;
  onCancel: () => void;
}) {
  const key = `${props.snap.id}:${props.rivalOf ?? ""}`;
  const [statement, setStatement] = useState(beginnings.get(key) ?? "");
  const [busy, setBusy] = useState(false);
  const edit = (next: string) => {
    beginnings.set(key, next);
    setStatement(next);
  };
  return (
    <form
      className="new-explanation"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        const added = await props.run(() => api.addExplanation(statement, props.rivalOf ?? null));
        setBusy(false);
        if (!added) return;
        edit("");
        props.onAdded(...added);
      }}
    >
      <label className="field">
        {props.rivalOf ? "What else could explain this?" : "What do you think is going on?"}
        <textarea
          id="new-statement"
          rows={4}
          autoFocus
          value={statement}
          onChange={(e) => edit(e.target.value)}
        />
      </label>
      <div className="row">
        <button className="primary" id="add-explanation" disabled={busy || !statement.trim()}>
          Add explanation
        </button>
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function ExplanationView(props: {
  explanation: Explanation;
  snap: Snapshot;
  run: Run;
  onSnap: (snap: Snapshot) => void;
  onDeleted: () => void;
  onOpen: (id: string) => void;
  onOpenPassage: (source: string, at: number, coder: string) => void;
  onOpenMemo: (id: string) => void;
}) {
  const { explanation: now, snap, run, onSnap } = props;
  const [draft, setDraft] = useState<Draft | undefined>(drafts.get(now.id));
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [adding, setAdding] = useState(false);
  const from = draft?.base ?? now;
  const before = readStatus(from.status);
  const statement = draft?.statement ?? from.statement;
  const status = draft?.status ?? before.status;
  // A reason belongs to one view of it, not to the next.
  const why = draft?.why ?? (status === before.status ? before.why : "");
  const after = { statement: statement.trim(), status: writeStatus(status, why) };
  const changed = after.statement !== from.statement || after.status !== from.status;
  const edit = (change: Partial<Draft>) => {
    const next = { ...draft, base: from, ...change };
    drafts.set(now.id, next);
    setDraft(next);
  };

  const decisions = snap.decisions.filter((d) => d.item === now.id);
  const open = (field: "statement" | "status") => decisions.some((d) => d.field === field);
  const links = snap.rivals.filter((r) => r.explanations.includes(now.id));
  const rivals = snap.explanations.filter((e) => e.id !== now.id && links.some((r) => r.explanations.includes(e.id)));
  const others = snap.explanations.filter((e) => e.id !== now.id && !rivals.includes(e));
  const accounted = snap.puzzles.filter((p) => standing(p.answer, snap.explanations).by?.id === now.id);
  const unused = accounted.length === 0 && !snap.evidence.some((e) => e.explanation === now.id);

  return (
    <div className="code-view explanation-view">
      {now.kept && <KeptCard id={now.id} what="explanation" kept={now.kept} snap={snap} run={run} onSnap={onSnap} />}
      {decisions.length > 0 && (
        <section>
          <h2>People see this differently</h2>
          <p>Choose which version to keep, now or later. All of them stay in the history.</p>
          {decisions.map((d) => (
            <DecisionCard key={d.field} decision={d} snap={snap} onSnap={onSnap} />
          ))}
        </section>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const next = await run(() =>
            api.updateExplanation(now.id, after, { statement: from.statement, status: from.status }, from.heads),
          );
          if (!next) return;
          drafts.delete(now.id);
          setDraft(undefined);
          setHistory(null);
          onSnap(next);
        }}
      >
        <label className="field">
          What do you think is going on?
          <textarea
            id="statement"
            rows={4}
            disabled={open("statement")}
            value={statement}
            onChange={(e) => edit({ statement: e.target.value })}
          />
        </label>
        <fieldset className="choices" disabled={open("status")}>
          <legend>How do you see it now?</legend>
          {(Object.keys(STATUSES) as Status[]).map((s) => (
            <label key={s}>
              <input type="radio" name="status" value={s} checked={status === s} onChange={() => edit({ status: s, why: undefined })} />
              {STATUSES[s]}
            </label>
          ))}
        </fieldset>
        <label className="field">
          {status === "rejected" ? "Why do you reject it?" : "Why? (optional)"}
          <textarea
            id="status-why"
            rows={2}
            disabled={open("status")}
            value={why}
            onChange={(e) => edit({ why: e.target.value })}
          />
        </label>
        <div className="row">
          <button
            className="primary"
            id="save-explanation"
            disabled={!changed || !statement.trim() || (status === "rejected" && !why.trim())}
          >
            Save changes
          </button>
          <button
            type="button"
            onClick={() => (history ? setHistory(null) : run(async () => setHistory(await api.history(now.id))))}
          >
            {history ? "Hide its story" : "Show its story"}
          </button>
          {unused && (
            <button
              type="button"
              onClick={async () => {
                const next = await run(() => api.deleteExplanation(now.id));
                if (!next) return;
                drafts.delete(now.id);
                props.onDeleted();
                onSnap(next);
              }}
            >
              Delete explanation
            </button>
          )}
        </div>
      </form>
      {history && <HistoryList entries={history} />}
      <MentionedIn memos={mentionedIn(snap.memos, "explanation", now.id)} onOpen={props.onOpenMemo} />

      {accounted.length > 0 && (
        <section>
          <h2>Puzzles it accounts for</h2>
          <ul className="links">
            {accounted.map((p) => (
              <li key={p.id}>
                <button onClick={() => props.onOpenPassage(p.source, p.start, p.coder)}>{heading(p.text)}</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className={rivals.length ? "beside" : undefined}>
        <section className="evidence" aria-label="Evidence">
          <h2>{rivals.length ? "This explanation" : "Evidence"}</h2>
          <EvidenceFor {...props} />
        </section>
        {rivals.map((r) => {
          const own = links.find((l) => l.explanations.includes(r.id) && l.coder === snap.me);
          return (
            <section className="evidence rival" key={r.id} aria-label={`Rival: ${heading(r.statement)}`}>
              <h2>
                <button onClick={() => props.onOpen(r.id)}>{r.statement}</button>
              </h2>
              <p className="hint">
                {STATUSES[readStatus(r.status).status]}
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
              <EvidenceFor {...props} explanation={r} />
            </section>
          );
        })}
      </div>

      <section>
        <h2>Rivals</h2>
        <p className="hint">Another explanation of the same thing stands beside this one, with its evidence.</p>
        {adding ? (
          <NewExplanation
            snap={snap}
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
                aria-label="Set beside an explanation you already have"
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
                    {heading(o.statement)}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

/** The passages that bear on an explanation. Always everyone's, so that no challenge is overlooked. */
function EvidenceFor(props: {
  explanation: Explanation;
  snap: Snapshot;
  run: Run;
  onSnap: (snap: Snapshot) => void;
  onOpenPassage: (source: string, at: number, coder: string) => void;
}) {
  const { explanation, snap } = props;
  const all = snap.evidence.filter((e) => e.explanation === explanation.id);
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
        <p className="hint">Nothing yet. Select words in a source and choose “Use as evidence…”.</p>
      )}
      {(Object.keys(BEARINGS) as Bearing[]).map((bearing) => {
        const here = all.filter((e) => e.bearing === bearing);
        const missing = bearing === "challenges" && all.length > 0 && !isRejected(explanation);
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
      Remove
    </button>
  );
}
