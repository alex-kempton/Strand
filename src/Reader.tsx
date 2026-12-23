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

/** What is selected inside `body`, without surrounding spaces. */
function selected(body: HTMLElement | null, text: string): Picked | null {
  const selection = window.getSelection();
  if (!body || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) return null;
  const before = document.createRange();
  before.setStart(body, 0);
  before.setEnd(range.startContainer, range.startOffset);
  let start = before.toString().length;
  let end = start + range.toString().length;
  while (start < end && /\s/.test(text[start]!)) start++;
  while (end > start && /\s/.test(text[end - 1]!)) end--;
  if (start === end) return null;
  const box = range.getBoundingClientRect();
  return {
    start,
    end,
    x: Math.max(8, Math.min(box.left, window.innerWidth - 300)),
    y: Math.max(8, Math.min(box.bottom + 6, window.innerHeight - 320)),
  };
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
  // Selected by touch, waiting for the "Code this" button.
  const [touched, setTouched] = useState<Picked | null>(null);
  const pointer = useRef("mouse");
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

  // Touch selections are adjusted with handles, which only this event reports.
  useEffect(() => {
    if (text === null) return;
    const changed = () => {
      if (pointer.current !== "mouse") setTouched(selected(body.current, text));
    };
    document.addEventListener("selectionchange", changed);
    return () => document.removeEventListener("selectionchange", changed);
  }, [text]);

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

  const pick = (selection: Picked | null) => {
    if (!selection) return;
    setTouched(null);
    setPicked(selection);
    window.getSelection()?.removeAllRanges();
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
        <div
          className="text"
          ref={body}
          onPointerDown={(e) => (pointer.current = e.pointerType)}
          onMouseUp={() => {
            if (pointer.current === "mouse") pick(selected(body.current, text));
          }}
        >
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
      <aside aria-label="Codes on this passage" className={details.length ? "has-details" : undefined}>
        {details.length === 0 ? (
          <p className="hint">
            Select words to code them. Click a coloured passage to see who coded it, and how.
          </p>
        ) : (
          <>
          <button className="close-details" onClick={() => setShown([])}>
            Close
          </button>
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
          </>
        )}
      </aside>
      {touched && !picked && (
        <button
          className="primary code-this"
          // Before the tap clears the selection.
          onPointerDown={(e) => {
            e.preventDefault();
            // Or the picker takes this for a tap outside it, and closes.
            e.stopPropagation();
            pick(touched);
          }}
          onClick={() => pick(touched)}
        >
          Code this passage
        </button>
      )}
      {picked && (
        <CodePicker snap={snap} at={picked} touch={pointer.current !== "mouse"} onPick={apply} onClose={() => setPicked(null)} />
      )}
    </div>
  );
}

function CodePicker(props: {
  snap: Snapshot;
  at: { x: number; y: number };
  /** Opened by touch: leave the on-screen keyboard down until asked for. */
  touch: boolean;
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
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [onClose]);

  return (
    <div
      className={props.touch ? "picker by-touch" : "picker"}
      ref={box}
      style={
        !props.touch
          ? { left: props.at.x, top: props.at.y }
          : // Below the passage if there is room above the keyboard, else at the top.
            props.at.y < window.innerHeight * 0.4
            ? { top: props.at.y }
            : undefined
      }
    >
      <input
        id="pick-code"
        autoFocus={!props.touch}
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
