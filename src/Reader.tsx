import { useEffect, useMemo, useRef, useState } from "react";
import type { Run } from "./App";
import { api, asFailure, type Coding, type Snapshot, type Source } from "./api";
import { flatten, nextColour } from "./CodeTree";
import { segments, toCodePoints, toUtf16 } from "./offsets";

/** A selection in UTF-16 units, and where to show the code picker. */
interface Picked {
  start: number;
  end: number;
  x: number;
  y: number;
}

export function Reader(props: {
  source: Source;
  at?: number;
  snap: Snapshot;
  codings: Coding[];
  run: Run;
  onSnap: (snap: Snapshot) => void;
}) {
  const { source, snap, codings, run, onSnap } = props;
  const [text, setText] = useState<string | null>(null);
  const [damaged, setDamaged] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [shown, setShown] = useState<string[]>([]);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.sourceText(source.id).then(
      (t) => {
        setText(t);
        setDamaged(null);
      },
      (e) => setDamaged(asFailure(e).message),
    );
  }, [source.id, attempt]);

  const colours = useMemo(() => new Map(snap.codes.map((c) => [c.id, c.colour])), [snap.codes]);

  const { pieces, pageAt } = useMemo(() => {
    if (text === null) return { pieces: [], pageAt: new Map<number, number>() };
    const at = toUtf16(text, [...source.pages, ...codings.flatMap((c) => [c.start, c.end])]);
    const spans = codings.map((c) => ({ start: at.get(c.start)!, end: at.get(c.end)!, item: c }));
    // Page starts and the current selection are cuts too, without a coding.
    const pageAt = new Map(source.pages.map((p, i) => [at.get(p)!, i + 1]));
    const marks = [...pageAt.keys()].map((p) => ({ start: p, end: p, item: null }));
    const selection = picked ? [{ start: picked.start, end: picked.end, item: null }] : [];
    return {
      pieces: segments<Coding | null>(text.length, [...spans, ...marks, ...selection]),
      pageAt,
    };
  }, [text, codings, source.pages, picked]);

  const ready = text !== null;
  useEffect(() => {
    if (!ready || props.at === undefined) return;
    body.current?.querySelector(`[data-at="${props.at}"]`)?.scrollIntoView({ block: "center" });
  }, [ready, props.at]);

  if (damaged) {
    return (
      <div className="empty">
        <p>{damaged}</p>
        <button
          onClick={() =>
            run(async () => {
              await api.restoreSources();
              setAttempt(attempt + 1);
            })
          }
        >
          Restore the frozen text
        </button>
      </div>
    );
  }
  if (text === null) return null;

  const pickSelection = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !body.current) return;
    const range = selection.getRangeAt(0);
    if (!body.current.contains(range.startContainer) || !body.current.contains(range.endContainer))
      return;
    const before = document.createRange();
    before.setStart(body.current, 0);
    before.setEnd(range.startContainer, range.startOffset);
    let start = before.toString().length;
    let end = start + range.toString().length;
    while (start < end && /\s/.test(text[start]!)) start++;
    while (end > start && /\s/.test(text[end - 1]!)) end--;
    if (start === end) return;
    const box = range.getBoundingClientRect();
    setPicked({
      start,
      end,
      x: Math.min(box.left, window.innerWidth - 300),
      y: Math.max(8, Math.min(box.bottom + 6, window.innerHeight - 320)),
    });
    selection.removeAllRanges();
  };

  const apply = async (code: string | { create: string }) => {
    if (!picked) return;
    const { start, end } = picked;
    const next = await run(async () => {
      let id = code;
      if (typeof id !== "string") {
        const [created, after] = await api.addCode(id.create, nextColour(snap.codes), null);
        onSnap(after);
        id = created;
      }
      return api.addCoding(
        source.id,
        id,
        toCodePoints(text, start),
        toCodePoints(text, end),
        text.slice(start, end),
      );
    });
    setPicked(null);
    if (next) onSnap(next);
  };

  const details = codings.filter((c) => shown.includes(c.id));

  return (
    <div className="reader">
      <article>
        <h1>{source.title}</h1>
        <div className="text" ref={body} onMouseUp={pickSelection}>
          {pieces.map((piece) => {
            const here = piece.items.filter((c) => c !== null);
            const pending = picked && piece.start >= picked.start && piece.end <= picked.end;
            const page = pageAt.get(piece.start);
            const content = text.slice(piece.start, piece.end);
            const common = {
              "data-page": page && page > 1 ? page : undefined,
              className: pending ? "pending" : undefined,
            };
            if (here.length === 0) {
              return (
                <span key={piece.start} {...common}>
                  {content}
                </span>
              );
            }
            const lines = [...new Set(here.map((c) => colours.get(c.code) ?? "#888888"))];
            const show = () => setShown(here.map((c) => c.id));
            const starting = here.find((c) => !pieces.some((p) => p.end === piece.start && p.items.includes(c)));
            return (
              <mark
                key={piece.start}
                {...common}
                data-at={starting?.start}
                tabIndex={0}
                aria-pressed={here.some((c) => shown.includes(c.id))}
                role="button"
                style={{
                  background: `color-mix(in srgb, ${lines[0]} 18%, transparent)`,
                  boxShadow: lines
                    .map((c, i) => `inset 0 -${(i + 1) * 2}px ${c}`)
                    .join(", "),
                }}
                onClick={show}
                onKeyDown={(e) => e.key === "Enter" && show()}
              >
                {content}
              </mark>
            );
          })}
        </div>
      </article>
      <aside aria-label="Codes on this passage">
        {details.length === 0 ? (
          <p className="hint">
            Select words to code them. Click a coloured passage to see who coded it, and how.
          </p>
        ) : (
          <ul>
            {details.map((c) => (
              <li key={c.id}>
                <span className="dot" style={{ background: colours.get(c.code) }} />
                <div>
                  <strong>{snap.codes.find((x) => x.id === c.code)?.name ?? "Unknown code"}</strong>
                  <small>{snap.coders.find((x) => x.id === c.coder)?.name ?? "Unknown"}</small>
                  <q>{c.quote}</q>
                  {c.coder === snap.me && (
                    <button
                      onClick={async () => {
                        const next = await run(() => api.removeCoding(source.id, c.id));
                        if (next) onSnap(next);
                      }}
                    >
                      Remove
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </aside>
      {picked && (
        <CodePicker snap={snap} at={picked} onPick={apply} onClose={() => setPicked(null)} />
      )}
    </div>
  );
}

function CodePicker(props: {
  snap: Snapshot;
  at: { x: number; y: number };
  onPick: (code: string | { create: string }) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const wanted = query.trim().toLowerCase();
  const matches = flatten(props.snap.codes)
    .map(({ code }) => code)
    .filter((c) => c.name.toLowerCase().includes(wanted));
  const exact = matches.some((c) => c.name.toLowerCase() === wanted);
  const options: { key: string; label: string; colour?: string; pick: string | { create: string } }[] =
    matches.map((c) => ({ key: c.id, label: c.name, colour: c.colour, pick: c.id }));
  if (wanted && !exact) {
    options.push({
      key: "new",
      label: `Create “${query.trim()}”`,
      pick: { create: query.trim() },
    });
  }

  const { onClose } = props;
  useEffect(() => {
    const outside = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [onClose]);

  return (
    <div className="picker" ref={box} style={{ left: props.at.x, top: props.at.y }}>
      <input
        id="pick-code"
        autoFocus
        role="combobox"
        aria-expanded="true"
        aria-controls="picker-options"
        aria-activedescendant={options[active] ? `option-${options[active].key}` : undefined}
        aria-label="Code this passage as"
        placeholder="Code this passage as…"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          if (e.key === "ArrowDown") setActive(Math.min(active + 1, options.length - 1));
          if (e.key === "ArrowUp") setActive(Math.max(active - 1, 0));
          if (e.key.startsWith("Arrow")) e.preventDefault();
          if (e.key === "Enter" && options[active]) props.onPick(options[active].pick);
        }}
      />
      <ul id="picker-options" role="listbox">
        {options.map((o, i) => (
          <li
            key={o.key}
            id={`option-${o.key}`}
            role="option"
            aria-selected={i === active}
            onMouseEnter={() => setActive(i)}
            onClick={() => props.onPick(o.pick)}
          >
            {o.colour && <span className="dot" style={{ background: o.colour }} />}
            {o.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
