import { useEffect, useMemo, useRef, useState } from "react";
import type { Run } from "./App";
import { api, problem, type Coding, type Memo, type Reading, type Snapshot, type Source } from "./api";
import { flatten, nextColour } from "./CodeTree";
import { shownVersion } from "./Decisions";
import { addBlock, mentionedIn, quoteBlock, quotedPassages, type Quoted } from "./links";
import { MentionedIn } from "./MentionedIn";
import { Readings, type Passage } from "./Readings";
import { segments, toCodePoints, toUtf16 } from "./offsets";
import { Dialog } from "./ui";

/** A selection in UTF-16 units, and where to show the code picker. */
interface Picked {
  start: number;
  end: number;
  x: number;
  y: number;
}

/** Something marked in the text: a coding, a reading, or a passage quoted in a memo. */
type Mark = { id: string; start: number; end: number } & (
  | { kind: "coding"; coding: Coding }
  | { kind: "reading" }
  | { kind: "quoted"; quoted: Quoted }
);

// The memo last quoted into, offered first next time.
let lastMemo: string | null = null;

/** The most specific of some overlapping passages. */
function shortest(marks: Mark[]): { start: number; end: number } | null {
  const [first] = [...marks].sort((a, b) => a.end - a.start - (b.end - b.start));
  return first ? { start: first.start, end: first.end } : null;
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
  visit?: number;
  snap: Snapshot;
  codings: Coding[];
  readings: Reading[];
  run: Run;
  /** Quote straight into the memo open beside this. */
  quoteBeside?: (block: string, focus: boolean) => Promise<void>;
  onSnap: (snap: Snapshot) => void;
  onOpenMemo: (id: string) => void;
}) {
  const { source, snap, codings, readings, run, onSnap } = props;
  const [text, setText] = useState<string | null>(null);
  const [damaged, setDamaged] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [shown, setShown] = useState<string[]>([]);
  // The passage being read closely, which may not be marked yet.
  const [focus, setFocus] = useState<{ start: number; end: number } | null>(null);
  const [removing, setRemoving] = useState(false);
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
      (e) => setDamaged(problem(e)),
    );
  }, [source.id]);

  const colours = useMemo(() => new Map(snap.codes.map((c) => [c.id, c.colour])), [snap.codes]);

  const marks = useMemo<Mark[]>(
    () => [
      ...codings.map((c) => ({ kind: "coding" as const, id: c.id, start: c.start, end: c.end, coding: c })),
      ...readings.map((r) => ({ kind: "reading" as const, id: r.id, start: r.start, end: r.end })),
      ...quotedPassages(snap.memos, source).map((q) => ({
        kind: "quoted" as const,
        id: `${q.memo.id}:${q.start}-${q.end}`,
        start: q.start,
        end: q.end,
        quoted: q,
      })),
    ],
    [codings, readings, snap.memos, source],
  );

  const { pieces, pageAt, startAt, focused } = useMemo(() => {
    const none = new Map<number, number>();
    if (text === null) return { pieces: [], pageAt: none, startAt: none, focused: null };
    const at = toUtf16(text, [...source.pages, ...[...marks, ...(focus ? [focus] : [])].flatMap((c) => [c.start, c.end])]);
    const spans = marks.map((c) => ({ start: at.get(c.start)!, end: at.get(c.end)!, item: c }));
    const startAt = new Map(marks.map((c) => [at.get(c.start)!, c.start]));
    // Page starts and the current selection are cuts too, without a coding.
    const pageAt = new Map(source.pages.map((p, i) => [at.get(p)!, i + 1]));
    const breaks = [...pageAt.keys()].map((p) => ({ start: p, end: p, item: null }));
    const focused = focus && { start: at.get(focus.start)!, end: at.get(focus.end)!, item: null };
    const selection = picked ? [{ start: picked.start, end: picked.end, item: null }] : [];
    if (focused) selection.push(focused);
    return {
      pieces: segments<Mark | null>(text.length, [...spans, ...breaks, ...selection]),
      pageAt,
      startAt,
      focused,
    };
  }, [text, marks, source.pages, picked, focus]);

  const ready = text !== null;
  const marksNow = useRef(marks);
  useEffect(() => {
    marksNow.current = marks;
  });
  useEffect(() => {
    if (!ready || props.at === undefined) return;
    body.current?.querySelector(`[data-at="${props.at}"]`)?.scrollIntoView({ block: "center" });
    // Point out the passage that was asked for.
    const here = marksNow.current.filter((m) => m.start === props.at);
    setShown(here.map((m) => m.id));
    setFocus(shortest(here));
  }, [ready, props.at, props.visit]);

  // Opening the details can take room from the text: keep the passage in view.
  useEffect(() => {
    if (focus) body.current?.querySelector(".focus")?.scrollIntoView({ block: "nearest" });
  }, [focus]);

  // Touch selections are adjusted with handles, which only this event reports.
  useEffect(() => {
    if (text === null) return;
    const changed = () => {
      if (pointer.current !== "mouse") setTouched(selected(body.current, text));
    };
    document.addEventListener("selectionchange", changed);
    return () => document.removeEventListener("selectionchange", changed);
  }, [text]);

  if (damaged) return <p className="empty">{damaged}</p>;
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

  /** Read the selection closely: show its readings, and room for a new one. */
  const read = () => {
    if (!picked) return;
    const passage = { start: toCodePoints(text, picked.start), end: toCodePoints(text, picked.end) };
    setShown(marks.filter((m) => m.start === passage.start && m.end === passage.end).map((m) => m.id));
    setFocus(passage);
    setPicked(null);
  };

  /** Quote the selection in the memo beside this. */
  const quoteHere = async () => {
    if (!picked || !props.quoteBeside) return;
    const { start, end } = picked;
    const block = quoteBlock(
      text.slice(start, end), source, toCodePoints(text, start), toCodePoints(text, end),
    );
    setPicked(null);
    await props.quoteBeside(block, pointer.current === "mouse");
  };

  /** Quote the selection in a memo, or in a new one with the given title. */
  const quote = async (memo: Memo | { create: string }) => {
    if (!picked) return;
    const { start, end } = picked;
    const [from, to] = [toCodePoints(text, start), toCodePoints(text, end)];
    const block = quoteBlock(text.slice(start, end), source, from, to);
    const done = await run(async () => {
      if ("create" in memo) {
        return api.addMemo(memo.create, addBlock("", block));
      }
      const now = shownVersion(memo, snap);
      const [, after] = await api.updateMemo(memo.id, now.title, addBlock(now.text, block), now);
      return [memo.id, after] as const;
    });
    setPicked(null);
    if (!done) return;
    const [id, next] = done;
    lastMemo = id;
    onSnap(next);
    setQuotedIn(next.memos.find((m) => m.id === id) ?? null);
  };

  const chosen = marks.filter((m) => shown.includes(m.id));
  const details = chosen.flatMap((m) => (m.kind === "coding" ? [m.coding] : []));
  const quotes = chosen.flatMap((m) => (m.kind === "quoted" ? [m.quoted] : []));
  const passage: Passage | null =
    focus && focused ? { ...focus, quote: text.slice(focused.start, focused.end) } : null;
  const ofPassage = readings.filter(
    (r) => shown.includes(r.id) || (r.start === focus?.start && r.end === focus.end),
  );

  return (
    <div className="reader">
      <article>
        <h1>{source.title}</h1>
        <MentionedIn memos={mentionedIn(snap.memos, "source", source.id)} onOpen={props.onOpenMemo} />
        {snap.unsent.includes(source.id) && (
          <p className="unsent">
            Not shared yet. <button onClick={() => setRemoving(true)}>Remove source…</button>
          </p>
        )}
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
            const inFocus = focused && piece.start >= focused.start && piece.end <= focused.end;
            const page = pageAt.get(piece.start);
            const content = text.slice(piece.start, piece.end);
            const common = {
              "data-page": page && page > 1 ? page : undefined,
              className: pending ? "pending" : inFocus ? "focus" : undefined,
            };
            if (here.length === 0) {
              return (
                <span key={piece.start} {...common}>
                  {content}
                </span>
              );
            }
            const coded = here.flatMap((m) => (m.kind === "coding" ? [m.coding] : []));
            const lines = [...new Set(coded.map((c) => colours.get(c.code) ?? "#888888"))];
            const show = () => {
              setShown(here.map((m) => m.id));
              setFocus(shortest(here));
            };
            const has = (kind: Mark["kind"]) => here.some((m) => m.kind === kind);
            return (
              <mark
                key={piece.start}
                {...common}
                className={
                  [
                    pending && "pending",
                    has("quoted") && "quoted",
                    has("reading") && "read",
                    inFocus && "focus",
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                data-at={startAt.get(piece.start)}
                tabIndex={0}
                aria-pressed={here.some((m) => shown.includes(m.id))}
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
      <aside aria-label="About this passage" className={passage ? "has-details" : undefined}>
        {!passage ? (
          <p className="hint">
            Select words to write down a reading, quote them in a memo or code them. Click a marked passage to return to it.
          </p>
        ) : (
          <>
          <button className="close-details" onClick={() => {
              setShown([]);
              setFocus(null);
            }}
          >
            Close
          </button>
          <Readings
            key={`${passage.start}-${passage.end}`}
            source={source.id}
            passage={passage}
            readings={ofPassage}
            snap={snap}
            run={run}
            onSnap={onSnap}
          />
          {details.length > 0 && <h2>Codes</h2>}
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
                        const next = await run(() => api.removeCoding(c.id));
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
      {removing && (
        <Dialog title={`Remove “${source.title}”?`} onClose={() => setRemoving(false)}>
          <p>
            Its text, coding, readings and original file are deleted from this computer for good.
            Memos that quote it keep the words they quoted, so check those too.
          </p>
          <div className="actions">
            <button onClick={() => setRemoving(false)}>Keep it</button>
            <button
              className="danger"
              onClick={async () => {
                const next = await run(() => api.removeSource(source.id));
                setRemoving(false);
                if (next) onSnap(next);
              }}
            >
              Remove source
            </button>
          </div>
        </Dialog>
      )}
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
          Use this passage
        </button>
      )}
      {picked && (
        <CodePicker snap={snap} at={picked} touch={pointer.current !== "mouse"} onPick={apply} onQuote={quote} onQuoteHere={props.quoteBeside && quoteHere} onRead={read} onClose={() => setPicked(null)} />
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
  /** Quote in the memo that is open beside, without asking which. */
  onQuoteHere?: () => void;
  onRead: () => void;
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
      <div className="picker-actions">
        <button className="write-reading" onClick={props.onRead}>
          Write a reading
        </button>
        <button
          className="switch"
          onClick={() => {
            if (props.onQuoteHere && !quoting) return props.onQuoteHere();
            setQuoting(!quoting);
            setQuery("");
            setActive(0);
            if (!props.touch) box.current?.querySelector("input")?.focus();
          }}
        >
          {quoting ? "Code it instead" : props.onQuoteHere ? "Quote beside" : "Quote in a memo…"}
        </button>
      </div>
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
    </div>
  );
}
