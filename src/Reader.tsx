import { useEffect, useMemo, useRef, useState } from "react";
import type { Run } from "./App";
import { api, asFailure, type Coding, type Memo, type Snapshot, type Source } from "./api";
import { flatten, nextColour } from "./CodeTree";
import { addQuote, mentionedIn, quotedPassages, type Quoted } from "./links";
import { MentionedIn } from "./MentionedIn";
import { segments, toCodePoints, toUtf16 } from "./offsets";

/** A selection in UTF-16 units, and where to show the code picker. */
interface Picked {
  start: number;
  end: number;
  x: number;
  y: number;
}

/** Something marked in the text: a coding, or a passage quoted in a memo. */
type Mark = { coding: Coding; quoted?: undefined } | { quoted: Quoted; coding?: undefined };
const idOf = (m: Mark) => m.coding?.id ?? `${m.quoted!.memo.id}:${m.quoted!.start}-${m.quoted!.end}`;

// The memo last quoted into, offered first next time.
let lastMemo: string | null = null;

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
  onOpenMemo: (id: string) => void;
}) {
  const { source, snap, codings, run, onSnap } = props;
  const [text, setText] = useState<string | null>(null);
  const [damaged, setDamaged] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [shown, setShown] = useState<string[]>([]);
  const [quotedIn, setQuotedIn] = useState<Memo | null>(null);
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

  const marks = useMemo<Mark[]>(
    () => [
      ...codings.map((coding) => ({ coding })),
      ...quotedPassages(snap.memos, source).map((quoted) => ({ quoted })),
    ],
    [codings, snap.memos, source],
  );

  const { pieces, pageAt, startAt } = useMemo(() => {
    const none = new Map<number, number>();
    if (text === null) return { pieces: [], pageAt: none, startAt: none };
    const where = marks.map((item) => ({ item, ...(item.coding ?? item.quoted!) }));
    const at = toUtf16(text, [...source.pages, ...where.flatMap((c) => [c.start, c.end])]);
    const spans = where.map((c) => ({ start: at.get(c.start)!, end: at.get(c.end)!, item: c.item }));
    const startAt = new Map(where.map((c) => [at.get(c.start)!, c.start]));
    // Page starts and the current selection are cuts too, without a coding.
    const pageAt = new Map(source.pages.map((p, i) => [at.get(p)!, i + 1]));
    const breaks = [...pageAt.keys()].map((p) => ({ start: p, end: p, item: null }));
    const selection = picked ? [{ start: picked.start, end: picked.end, item: null }] : [];
    return {
      pieces: segments<Mark | null>(text.length, [...spans, ...breaks, ...selection]),
      pageAt,
      startAt,
    };
  }, [text, marks, source.pages, picked]);

  const ready = text !== null;
  const marksNow = useRef(marks);
  useEffect(() => {
    marksNow.current = marks;
  });
  useEffect(() => {
    if (!ready || props.at === undefined) return;
    body.current?.querySelector(`[data-at="${props.at}"]`)?.scrollIntoView({ block: "center" });
    // Point out the passage that was asked for.
    setShown(marksNow.current.filter((m) => (m.coding ?? m.quoted!).start === props.at).map(idOf));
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
    setQuotedIn(null);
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

  /** Quote the selection in a memo, or in a new one with the given title. */
  const quote = async (memo: Memo | { create: string }) => {
    if (!picked) return;
    const { start, end } = picked;
    const [from, to] = [toCodePoints(text, start), toCodePoints(text, end)];
    const done = await run(async () => {
      if ("create" in memo) {
        return api.addMemo(memo.create, addQuote("", text.slice(start, end), source, from, to));
      }
      const added = addQuote(memo.text, text.slice(start, end), source, from, to);
      return [memo.id, await api.updateMemo(memo.id, memo.title, added, memo.text)] as const;
    });
    setPicked(null);
    if (!done) return;
    const [id, next] = done;
    lastMemo = id;
    onSnap(next);
    setQuotedIn(next.memos.find((m) => m.id === id) ?? null);
  };

  const chosen = marks.filter((m) => shown.includes(idOf(m)));
  const details = chosen.flatMap((m) => (m.coding ? [m.coding] : []));
  const quotes = chosen.flatMap((m) => (m.quoted ? [m.quoted] : []));

  return (
    <div className="reader">
      <article>
        <h1>{source.title}</h1>
        <MentionedIn memos={mentionedIn(snap.memos, "source", source.id)} onOpen={props.onOpenMemo} />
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
            const coded = here.flatMap((m) => (m.coding ? [m.coding] : []));
            const lines = [...new Set(coded.map((c) => colours.get(c.code) ?? "#888888"))];
            const show = () => setShown(here.map(idOf));
            const quoted = coded.length < here.length;
            return (
              <mark
                key={piece.start}
                {...common}
                className={[pending && "pending", quoted && "quoted"].filter(Boolean).join(" ") || undefined}
                data-at={startAt.get(piece.start)}
                tabIndex={0}
                aria-pressed={here.some((m) => shown.includes(idOf(m)))}
                role="button"
                style={{
                  background: lines.length ? `color-mix(in srgb, ${lines[0]} 18%, transparent)` : "none",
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
      <aside aria-label="Codes on this passage" className={chosen.length ? "has-details" : undefined}>
        {chosen.length === 0 ? (
          <p className="hint">
            Select words to code them or quote them in a memo. Click a marked passage to see who coded it, and which memos quote it.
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
          {quotes.length > 0 && (
            <>
              <h2>Quoted in</h2>
              <ul className="quoted-in">
                {quotes.map((q) => (
                  <li key={`${q.memo.id}:${q.start}-${q.end}`}>
                    <button onClick={() => props.onOpenMemo(q.memo.id)}>{q.memo.title}</button>
                  </li>
                ))}
              </ul>
            </>
          )}
          </>
        )}
      </aside>
      {quotedIn && (
        <div className="toast" role="status">
          <span>Quoted in “{quotedIn.title}”</span>
          <button onClick={() => props.onOpenMemo(quotedIn.id)}>Open memo</button>
          <button onClick={() => setQuotedIn(null)}>Dismiss</button>
        </div>
      )}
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
          Code or quote
        </button>
      )}
      {picked && (
        <CodePicker snap={snap} at={picked} touch={pointer.current !== "mouse"} onPick={apply} onQuote={quote} onClose={() => setPicked(null)} />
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
  onQuote: (memo: Memo | { create: string }) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [quoting, setQuoting] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const wanted = query.trim().toLowerCase();
  const has = (name: string) => name.toLowerCase().includes(wanted);
  const options: { key: string; label: string; colour?: string; pick: () => void }[] = quoting
    ? [...props.snap.memos]
        .sort((a, b) => Number(b.id === lastMemo) - Number(a.id === lastMemo))
        .filter((m) => has(m.title))
        .map((m) => ({ key: m.id, label: m.title, pick: () => props.onQuote(m) }))
    : flatten(props.snap.codes)
        .filter(({ code }) => has(code.name))
        .map(({ code: c }) => ({ key: c.id, label: c.name, colour: c.colour, pick: () => props.onPick(c.id) }));
  const create = query.trim() || (quoting ? "Untitled memo" : "");
  if (create && !options.some((o) => o.label.toLowerCase() === wanted)) {
    options.push({
      key: "new",
      label: quoting ? `New memo “${create}”` : `Create “${create}”`,
      pick: () => (quoting ? props.onQuote : props.onPick)({ create }),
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
        aria-label={quoting ? "Quote in memo" : "Code this passage as"}
        placeholder={quoting ? "Quote in memo…" : "Code this passage as…"}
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
          if (e.key === "Enter" && options[active]) options[active].pick();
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
            onClick={o.pick}
          >
            {o.colour && <span className="dot" style={{ background: o.colour }} />}
            {o.label}
          </li>
        ))}
      </ul>
      <button
        className="switch"
        onClick={() => {
          setQuoting(!quoting);
          setQuery("");
          setActive(0);
          if (!props.touch) box.current?.querySelector("input")?.focus();
        }}
      >
        {quoting ? "Code it instead" : "Quote in a memo…"}
      </button>
    </div>
  );
}
