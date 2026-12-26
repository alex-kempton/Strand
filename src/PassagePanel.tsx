import { useState } from "react";
import type { Run } from "./App";
import { api, type Bearing, type Evidence, type Interpretation, type Order, type Snapshot } from "./api";
import { BEARING_COLOURS, BEARINGS, isRejected, ORDERS, titled } from "./interpret";
import { RemoveEvidence } from "./InterpretationView";
import { when } from "./ui";

/** A passage being read, in code points. */
export interface Passage {
  start: number;
  end: number;
  quote: string;
}

interface Common {
  snap: Snapshot;
  run: Run;
  onSnap: (snap: Snapshot) => void;
}

/** What people make of a passage, and room to add to that. */
export function PassagePanel(
  props: Common & {
    source: string;
    passage: Passage;
    evidence: Evidence[];
    /** Writing an interpretation of this order. */
    adding: Order | null;
    onAdding: (order: Order | null) => void;
    onOpen: (id: string) => void;
  },
) {
  const { evidence, adding, onAdding, passage, snap } = props;
  return (
    <section className="about-passage">
      <q>{passage.quote}</q>
      {adding ? (
        <InterpretForm key={adding} {...props} order={adding} onDone={() => onAdding(null)} />
      ) : (
        <div className="row">
          <button id="as-first" onClick={() => onAdding("first")}>First order…</button>
          <button id="as-second" onClick={() => onAdding("second")}>Second order…</button>
        </div>
      )}
      {evidence.length > 0 && <h2>Interpretations</h2>}
      <ul className="interpreted">
        {evidence.map((e) => {
          const about = snap.interpretations.find((i) => i.id === e.interpretation);
          return (
            <li key={e.id} style={{ borderColor: BEARING_COLOURS[e.bearing] }}>
              <small>
                {about && `${ORDERS[about.order].name}. `}
                {BEARINGS[e.bearing]}:
              </small>
              <button className="link" onClick={() => props.onOpen(e.interpretation)}>
                {about?.title ?? "Unknown interpretation"}
              </button>
              {(e.start !== passage.start || e.end !== passage.end) && <q>{e.quote}</q>}
              {e.why && <p>{e.why}</p>}
              <small>
                {snap.coders.find((c) => c.id === e.coder)?.name ?? "Unknown"}, {when(e.created_at)}
              </small>
              {e.coder === snap.me && <RemoveEvidence {...props} id={e.id} />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

interface Draft {
  /** Empty for a new interpretation. */
  target: string;
  written: string;
  isPrivate: boolean;
  bearing: Bearing | null;
  why: string;
}
// What has been typed but not added yet, so that looking at another passage
// doesn't lose it.
const drafts = new Map<string, Draft>();

/** Interpretations to choose from, with those that were rejected last. */
function Choices({ from }: { from: Interpretation[] }) {
  const option = (i: Interpretation) => (
    <option key={i.id} value={i.id}>
      {i.title}
    </option>
  );
  const rejected = from.filter(isRejected);
  return (
    <>
      {from.filter((i) => !isRejected(i)).map(option)}
      {rejected.length > 0 && <optgroup label="Rejected">{rejected.map(option)}</optgroup>}
    </>
  );
}

/** Link a passage to an interpretation: a new one, or one that is there already. */
function InterpretForm(props: Common & { source: string; passage: Passage; order: Order; onDone: () => void }) {
  const { source, passage, order, snap, run, onSnap } = props;
  const key = `${source}:${passage.start}-${passage.end}:${order}`;
  const [draft, setDraft] = useState<Draft>(
    // Something new is written because of this passage. How it bears on something else is for the reader to say.
    () => drafts.get(key) ?? { target: "", written: "", isPrivate: false, bearing: "supports", why: "" },
  );
  const [busy, setBusy] = useState(false);
  const edit = (change: Partial<Draft>) => {
    const next = { ...draft, ...change };
    drafts.set(key, next);
    setDraft(next);
  };
  const { target, written, isPrivate, bearing, why } = draft;
  const existing = snap.interpretations.filter((i) => i.order === order);
  return (
    <form
      className="interpret-form"
      ref={(form) => form?.scrollIntoView({ block: "nearest" })}
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || !bearing) return;
        setBusy(true);
        const next = await run(async () => {
          let id = target;
          if (!id) {
            const { title, text } = titled(written);
            const [added, after] = await api.addInterpretation(order, title, text, isPrivate, null);
            // It exists now, so trying again mustn't add another.
            edit({ target: added, written: "" });
            onSnap(after);
            id = added;
          }
          return api.addEvidence(id, source, passage.start, passage.end, passage.quote, bearing, why);
        });
        setBusy(false);
        if (!next) return;
        drafts.delete(key);
        onSnap(next);
        props.onDone();
      }}
    >
      <h2>{ORDERS[order].name}</h2>
      {existing.length > 0 && (
        <select
          id="interpret-as"
          aria-label="Which interpretation"
          value={target}
          onChange={(e) => edit({ target: e.target.value, bearing: e.target.value ? null : "supports" })}
        >
          <option value="">New interpretation</option>
          <optgroup label="Link it to">
            <Choices from={existing} />
          </optgroup>
        </select>
      )}
      {target === "" && (
        <>
          <textarea
            id="interpret"
            rows={5}
            aria-label={ORDERS[order].asks}
            placeholder={`${ORDERS[order].asks} The first line becomes the title.`}
            value={written}
            onChange={(e) => edit({ written: e.target.value })}
          />
          <PrivateChoice checked={isPrivate} onChange={(isPrivate) => edit({ isPrivate })} />
        </>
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
        <button className="primary" id="add-evidence" disabled={busy || !bearing || (!target && !written.trim())}>
          Add
        </button>
        <button type="button" onClick={props.onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function PrivateChoice(props: { checked: boolean; onChange: (isPrivate: boolean) => void }) {
  return (
    <label className="check">
      <input
        className="keep-private"
        type="checkbox"
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
      />
      <span>Private: stays on this computer</span>
    </label>
  );
}
