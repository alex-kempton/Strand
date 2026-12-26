import { useState } from "react";
import type { Run } from "./App";
import { api, type Reading, type Snapshot } from "./api";
import { Dialog, when } from "./ui";

/** A passage being read, in code points. */
export interface Passage {
  start: number;
  end: number;
  quote: string;
}

// What has been typed but not added yet, so that following a link or
// looking at another passage doesn't lose it.
const drafts = new Map<string, string>();

/** What people made of a passage, oldest first, and room for the next reading. */
export function Readings(props: {
  source: string;
  passage: Passage;
  readings: Reading[];
  /** Leave out the room for a new one. */
  closed: boolean;
  snap: Snapshot;
  run: Run;
  onSnap: (snap: Snapshot) => void;
}) {
  const { source, passage, readings, snap, run, onSnap } = props;
  const key = `${source}:${passage.start}-${passage.end}`;
  const [text, setText] = useState(drafts.get(key) ?? "");
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<Reading | null>(null);
  const edit = (next: string) => {
    drafts.set(key, next);
    setText(next);
  };

  return (
    <section className="readings">
      <h2>Annotations</h2>
      <q>{passage.quote}</q>
      <ol>
        {readings.map((r) => (
          <li key={r.id}>
            <strong>{snap.coders.find((c) => c.id === r.coder)?.name ?? "Unknown"}</strong>
            <small>{when(r.created_at)}</small>
            {(r.start !== passage.start || r.end !== passage.end) && <q>{r.quote}</q>}
            <p>{r.text}</p>
            {r.coder === snap.me && <button onClick={() => setRemoving(r)}>Remove</button>}
          </li>
        ))}
      </ol>
      {!props.closed && (<form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          const next = await run(() =>
            api.addReading(source, passage.start, passage.end, passage.quote, text),
          );
          setBusy(false);
          if (!next) return;
          edit("");
          onSnap(next);
        }}
      >
        <textarea
          id="reading"
          rows={4}
          aria-label="New annotation"
          placeholder={readings.length ? "Reading it again, what do you see?" : "What does this say to you?"}
          value={text}
          onChange={(e) => edit(e.target.value)}
        />
        <button id="add-reading" className="primary" disabled={busy || !text.trim()}>
          Add annotation
        </button>
      </form>)}
      {removing && (
        <Dialog title="Remove this annotation?" onClose={() => setRemoving(null)}>
          <p>If your understanding has changed, you can add a new annotation and let this one stand.</p>
          <div className="actions">
            <button onClick={() => setRemoving(null)}>Keep it</button>
            <button
              className="danger"
              onClick={async () => {
                const next = await run(() => api.removeReading(removing.id));
                setRemoving(null);
                if (next) onSnap(next);
              }}
            >
              Remove annotation
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
