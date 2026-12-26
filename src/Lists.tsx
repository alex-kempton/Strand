import type { Interpretation, Order, Snapshot } from "./api";
import { isRejected, ORDERS, readStatus } from "./interpret";
import { day } from "./ui";

/** Field notes in the list: those still being written, and then the rest, latest first. */
export function FieldNotes(props: {
  snap: Snapshot;
  /** The draft or source that is open. */
  current: string | null;
  onAdd: () => void;
  onOpenDraft: (id: string) => void;
  onOpenSource: (id: string) => void;
}) {
  const { snap, current } = props;
  const finished = snap.sources
    .flatMap((s) => (s.note ? [{ ...s, date: s.note.date }] : []))
    .sort((a, b) => b.date.localeCompare(a.date));
  return (
    <section>
      <div className="section-head">
        <h2>Field notes</h2>
        <button className="plus" title="Write a field note" aria-label="Write a field note" onClick={props.onAdd}>
          +
        </button>
      </div>
      <ul className="field-notes">
        {snap.drafts.map((d) => (
          <li key={d.id}>
            <button aria-current={current === d.id ? "true" : undefined} onClick={() => props.onOpenDraft(d.id)}>
              <span className="label">{d.title.trim() || "Untitled"}</span>
              <span className="tag">draft</span>
            </button>
          </li>
        ))}
        {finished.map((s) => (
          <li key={s.id}>
            <button aria-current={current === s.id ? "true" : undefined} onClick={() => props.onOpenSource(s.id)}>
              <span className="label">{s.title}</span>
              <span className="tally">{day(s.date)}</span>
            </button>
          </li>
        ))}
      </ul>
      {snap.drafts.length + finished.length === 0 && (
        <p className="hint">What you saw and heard, your plans, and your own part in it.</p>
      )}
    </section>
  );
}

/** Interpretations of both orders. No counts: what is rare can matter most. */
export function Interpretations(props: {
  snap: Snapshot;
  current: string | null;
  onAdd: (order: Order) => void;
  onOpen: (id: string) => void;
}) {
  const { snap } = props;
  // Rejected ones come last.
  const rejected = (i: Interpretation) => Number(isRejected(i));
  const sorted = [...snap.interpretations].sort((a, b) => rejected(a) - rejected(b));
  return (
    <section>
      <div className="section-head">
        <h2>Interpretations</h2>
      </div>
      {(Object.keys(ORDERS) as Order[]).map((order) => {
        const { name, hint } = ORDERS[order];
        const here = sorted.filter((i) => i.order === order);
        return (
          <div key={order} className={`order ${order}`}>
            <div className="section-head">
              <h3>{name}</h3>
              <button
                className="plus"
                title={`Add a ${name.toLowerCase()} interpretation`}
                aria-label={`Add a ${name.toLowerCase()} interpretation`}
                onClick={() => props.onAdd(order)}
              >
                +
              </button>
            </div>
            <ul>
              {here.map((i) => {
                const { status } = readStatus(i.status);
                return (
                  <li key={i.id} className={status}>
                    <button
                      title={i.title}
                      aria-current={props.current === i.id ? "true" : undefined}
                      onClick={() => props.onOpen(i.id)}
                    >
                      <span className="label">{i.title}</span>
                      {status !== "considering" && <span className="tag">{status}</span>}
                      {snap.private.includes(i.id) && <span className="tag">private</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
            {here.length === 0 && <p className="hint">{hint}</p>}
          </div>
        );
      })}
    </section>
  );
}
