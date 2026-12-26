import type { Puzzle, Snapshot } from "./api";
import { heading, isRejected, readStatus, standing } from "./explain";

/** Explanations and puzzles in the list. No counts: what is rare can matter most. */
export function ThinkingLists(props: {
  snap: Snapshot;
  current: string | null;
  onAdd: () => void;
  onOpen: (id: string) => void;
  onOpenPuzzle: (puzzle: Puzzle) => void;
}) {
  const { snap } = props;
  const explanations = [...snap.explanations].sort((a, b) => Number(isRejected(a)) - Number(isRejected(b)));
  const open = snap.puzzles.filter((p) => standing(p.answer, snap.explanations).open);
  const closed = snap.puzzles.filter((p) => !open.includes(p));
  const puzzles = (list: Puzzle[]) => (
    <ul className="puzzle-list">
      {list.map((p) => (
        <li key={p.id}>
          <button title={p.text} onClick={() => props.onOpenPuzzle(p)}>
            <span className="label">{heading(p.text)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <>
      <section>
        <div className="section-head">
          <h2>Explanations</h2>
          <button className="plus" title="Add an explanation" aria-label="Add an explanation" onClick={props.onAdd}>
            +
          </button>
        </div>
        <ul className="explanations">
          {explanations.map((e) => {
            const { status } = readStatus(e.status);
            return (
              <li key={e.id} className={status}>
                <button
                  title={e.statement}
                  aria-current={props.current === e.id ? "true" : undefined}
                  onClick={() => props.onOpen(e.id)}
                >
                  <span className="label">{heading(e.statement)}</span>
                  {status !== "considering" && <span className="tag">{status}</span>}
                </button>
              </li>
            );
          })}
        </ul>
        {explanations.length === 0 && (
          <p className="hint">What you think is going on, to test against the sources.</p>
        )}
      </section>
      <section>
        <div className="section-head">
          <h2>Puzzles</h2>
        </div>
        {puzzles(open)}
        {snap.puzzles.length === 0 && (
          <p className="hint">Passages that don't fit. Select words in a source and choose “This puzzles me…”.</p>
        )}
        {snap.puzzles.length > 0 && open.length === 0 && <p className="hint">None are open.</p>}
        {closed.length > 0 && (
          <details>
            <summary>Closed</summary>
            {puzzles(closed)}
          </details>
        )}
      </section>
    </>
  );
}
