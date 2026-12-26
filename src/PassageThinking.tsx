import { useState } from "react";
import type { Run } from "./App";
import { api, type Bearing, type Evidence, type Explanation, type Puzzle, type Snapshot } from "./api";
import { DecisionCard } from "./Decisions";
import { BEARING_COLOURS, BEARINGS, explainedBy, heading, isRejected, standing } from "./explain";
import { RemoveEvidence } from "./ExplanationView";
import { mentionedIn } from "./links";
import { MentionedIn } from "./MentionedIn";
import type { Passage } from "./Readings";
import { when } from "./ui";

export type Adding = "evidence" | "puzzle" | null;

interface Common {
  snap: Snapshot;
  run: Run;
  onSnap: (snap: Snapshot) => void;
}

/** What a passage says for or against explanations, and what is puzzling about it. */
export function PassageThinking(
  props: Common & {
    source: string;
    passage: Passage;
    evidence: Evidence[];
    puzzles: Puzzle[];
    adding: Adding;
    onAdding: (what: Adding) => void;
    onOpenExplanation: (id: string) => void;
    onOpenMemo: (id: string) => void;
  },
) {
  const { evidence, puzzles, adding, onAdding, snap } = props;
  return (
    <section className="thinking">
      {adding === "evidence" && <EvidenceForm {...props} onDone={() => onAdding(null)} />}
      {adding === "puzzle" && <PuzzleForm {...props} onDone={() => onAdding(null)} />}
      {adding === null && (
        <div className="row">
          <button onClick={() => onAdding("evidence")}>Use as evidence…</button>
          <button onClick={() => onAdding("puzzle")}>This puzzles me…</button>
        </div>
      )}
      {puzzles.length > 0 && <h2>Puzzles</h2>}
      <ul className="puzzles">
        {puzzles.map((p) => (
          <PuzzleCard key={p.id} {...props} puzzle={p} />
        ))}
      </ul>
      {evidence.length > 0 && <h2>Evidence</h2>}
      <ul className="evidence-here">
        {evidence.map((e) => {
          const explanation = snap.explanations.find((x) => x.id === e.explanation);
          return (
            <li key={e.id} style={{ borderColor: BEARING_COLOURS[e.bearing] }}>
              <strong>{BEARINGS[e.bearing]}</strong>
              <button className="link" onClick={() => props.onOpenExplanation(e.explanation)}>
                {explanation ? heading(explanation.statement) : "Unknown explanation"}
              </button>
              {e.why && <p>{e.why}</p>}
              <small>{by(snap, e)}</small>
              {e.coder === snap.me && <RemoveEvidence {...props} id={e.id} />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const by = (snap: Snapshot, x: { coder: string; created_at: string }) =>
  `${snap.coders.find((c) => c.id === x.coder)?.name ?? "Unknown"}, ${when(x.created_at)}`;

interface EvidenceDraft {
  /** Empty for a new explanation. */
  target: string;
  statement: string;
  bearing: Bearing | null;
  why: string;
}
// What has been typed but not added yet, so that looking at another passage
// doesn't lose it.
const evidenceDrafts = new Map<string, EvidenceDraft>();
const puzzleDrafts = new Map<string, string>();
const keyOf = (source: string, p: Passage) => `${source}:${p.start}-${p.end}`;

const intoView = (form: HTMLElement | null) => form?.scrollIntoView({ block: "nearest" });

/** Explanations to choose from, with those that were rejected last. */
function Choices({ explanations }: { explanations: Explanation[] }) {
  const option = (e: Explanation) => (
    <option key={e.id} value={e.id}>
      {heading(e.statement)}
    </option>
  );
  const rejected = explanations.filter(isRejected);
  return (
    <>
      {explanations.filter((e) => !isRejected(e)).map(option)}
      {rejected.length > 0 && <optgroup label="Rejected">{rejected.map(option)}</optgroup>}
    </>
  );
}

function EvidenceForm(props: Common & { source: string; passage: Passage; onDone: () => void }) {
  const { source, passage, snap, run, onSnap } = props;
  const key = keyOf(source, passage);
  const [draft, setDraft] = useState<EvidenceDraft>(
    () =>
      evidenceDrafts.get(key) ?? {
        target: snap.explanations.find((e) => !isRejected(e))?.id ?? "",
        statement: "",
        bearing: null,
        why: "",
      },
  );
  const [busy, setBusy] = useState(false);
  const edit = (change: Partial<EvidenceDraft>) => {
    const next = { ...draft, ...change };
    evidenceDrafts.set(key, next);
    setDraft(next);
  };
  const { target, statement, bearing, why } = draft;
  return (
    <form
      className="evidence-form"
      ref={intoView}
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || !bearing) return;
        setBusy(true);
        const next = await run(async () => {
          let explanation = target;
          if (!explanation) {
            const [added, after] = await api.addExplanation(statement, null);
            // It exists now, so trying again mustn't add another.
            edit({ target: added, statement: "" });
            onSnap(after);
            explanation = added;
          }
          return api.addEvidence(explanation, source, passage.start, passage.end, passage.quote, bearing, why);
        });
        setBusy(false);
        if (!next) return;
        evidenceDrafts.delete(key);
        onSnap(next);
        props.onDone();
      }}
    >
      <h2>Use as evidence</h2>
      {snap.explanations.length > 0 && (
        <select
          id="evidence-for"
          aria-label="Evidence about which explanation"
          value={target}
          onChange={(e) => edit({ target: e.target.value })}
        >
          <Choices explanations={snap.explanations} />
          <option value="">New explanation…</option>
        </select>
      )}
      {target === "" && (
        <textarea
          id="evidence-statement"
          rows={3}
          aria-label="New explanation"
          placeholder="What do you think is going on?"
          value={statement}
          onChange={(e) => edit({ statement: e.target.value })}
        />
      )}
      <fieldset className="choices">
        <legend>This passage</legend>
        {(Object.keys(BEARINGS) as Bearing[]).map((b) => (
          <label key={b}>
            <input type="radio" name="bearing" value={b} checked={bearing === b} onChange={() => edit({ bearing: b })} />
            {b === "unsure" ? "matters, but I'm unsure how" : `${b} it`}
          </label>
        ))}
      </fieldset>
      <textarea
        id="evidence-why"
        rows={2}
        aria-label="Why"
        placeholder="Why? (optional)"
        value={why}
        onChange={(e) => edit({ why: e.target.value })}
      />
      <div className="row">
        <button className="primary" id="add-evidence" disabled={busy || !bearing || (!target && !statement.trim())}>
          Add evidence
        </button>
        <button type="button" onClick={props.onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function PuzzleForm(props: Common & { source: string; passage: Passage; onDone: () => void }) {
  const { source, passage, run, onSnap } = props;
  const key = keyOf(source, passage);
  const [text, setText] = useState(puzzleDrafts.get(key) ?? "");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="puzzle-form"
      ref={intoView}
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        const next = await run(() => api.addPuzzle(source, passage.start, passage.end, passage.quote, text));
        setBusy(false);
        if (!next) return;
        puzzleDrafts.delete(key);
        onSnap(next);
        props.onDone();
      }}
    >
      <h2>This puzzles me</h2>
      <textarea
        id="puzzle"
        rows={3}
        aria-label="What puzzles you"
        placeholder="What doesn't fit here?"
        value={text}
        onChange={(e) => {
          puzzleDrafts.set(key, e.target.value);
          setText(e.target.value);
        }}
      />
      <div className="row">
        <button className="primary" id="add-puzzle" disabled={busy || !text.trim()}>
          Add puzzle
        </button>
        <button type="button" onClick={props.onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function PuzzleCard(
  props: Common & { puzzle: Puzzle; onOpenExplanation: (id: string) => void; onOpenMemo: (id: string) => void },
) {
  const { puzzle, snap, run, onSnap } = props;
  const [closing, setClosing] = useState(false);
  const [target, setTarget] = useState("");
  const [why, setWhy] = useState("");
  const now = standing(puzzle.answer, snap.explanations);
  const decision = snap.decisions.find((d) => d.item === puzzle.id);
  const answer = async (value: string | null) => {
    const next = await run(() => api.answerPuzzle(puzzle.id, value, puzzle.heads));
    if (!next) return;
    setClosing(false);
    onSnap(next);
  };
  const holding = snap.explanations.filter((e) => !isRejected(e));
  return (
    <li className={now.open ? "puzzle open" : "puzzle"}>
      <p>{puzzle.text}</p>
      <small>{by(snap, puzzle)}</small>
      {decision && <DecisionCard decision={decision} snap={snap} onSnap={onSnap} />}
      {!decision && now.by && (
        <p className="answer">
          {now.open ? "Open again, because this was rejected: " : "Explained by "}
          <button className="link" onClick={() => props.onOpenExplanation(now.by!.id)}>
            {heading(now.by.statement)}
          </button>
        </p>
      )}
      {!decision && now.why && <p className="answer">Closed: {now.why}</p>}
      <MentionedIn memos={mentionedIn(snap.memos, "puzzle", puzzle.id)} onOpen={props.onOpenMemo} />
      {!decision && closing && (
        <form
          ref={intoView}
          onSubmit={(e) => {
            e.preventDefault();
            void answer(target ? explainedBy(target) : why);
          }}
        >
          {holding.length > 0 && (
            <select id="puzzle-answer" aria-label="What closes this puzzle" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">It no longer puzzles me</option>
              <optgroup label="Explained by">
                <Choices explanations={holding} />
              </optgroup>
            </select>
          )}
          {target === "" && (
            <textarea
              id="puzzle-why"
              rows={2}
              aria-label="Why it no longer puzzles you"
              placeholder="Why does it no longer puzzle you?"
              value={why}
              onChange={(e) => setWhy(e.target.value)}
            />
          )}
          <div className="row">
            <button className="primary" id="close-puzzle" disabled={!target && !why.trim()}>
              Close puzzle
            </button>
            <button type="button" onClick={() => setClosing(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {!decision && !closing && (
        <div className="row">
          {now.open ? (
            <button className="close-this" onClick={() => setClosing(true)}>
              Close puzzle…
            </button>
          ) : (
            <button onClick={() => answer(null)}>Open again</button>
          )}
          {puzzle.coder === snap.me && (
            <button
              onClick={async () => {
                const next = await run(() => api.removePuzzle(puzzle.id));
                if (next) onSnap(next);
              }}
            >
              Remove
            </button>
          )}
        </div>
      )}
    </li>
  );
}
