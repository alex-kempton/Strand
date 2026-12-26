import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { alignPage, isFound, passageOf, runsOn, type Aligned } from "./align";
import type { Run } from "./App";
import { api, problem, type Bearing, type Coding, type Evidence, type Memo, type Puzzle, type Reading, type Snapshot, type Source } from "./api";
import { flatten, nextColour } from "./CodeTree";
import { shownVersion } from "./Decisions";
import { BEARING_COLOURS } from "./explain";
import { addBlock, mentionedIn, quoteBlock, quotedPassages, type Quoted } from "./links";
import { MentionedIn } from "./MentionedIn";
import { PassageThinking, type Adding } from "./PassageThinking";
import { Readings, type Passage } from "./Readings";
import { toCodePoints, toUtf16 } from "./offsets";
import { dress, PdfPages, selectedOn, usePdf, type Layer } from "./PdfPages";
import { Resizer, type SideBar } from "./SideBar";
import { Dialog } from "./ui";

/** A selection in UTF-16 units, and where to show the code picker. */
interface Picked {
  start: number;
  end: number;
  x: number;
  y: number;
}

/** Something marked in the text. */
type Mark = { id: string; start: number; end: number } & (
  | { kind: "coding"; coding: Coding }
  | { kind: "reading" | "puzzle" }
  | { kind: "evidence"; bearing: Bearing }
  | { kind: "quoted"; quoted: Quoted }
);

// The memo last quoted into, offered first next time.
let lastMemo: string | null = null;

/** The most specific of some overlapping passages. */
function shortest(marks: Mark[]): { start: number; end: number } | null {
  const [first] = [...marks].sort((a, b) => a.end - a.start - (b.end - b.start));
  return first ? { start: first.start, end: first.end } : null;
}

/** A page that is being shown, lined up with the source's text. */
interface Sheet extends Aligned {
  layer: Layer;
}

/** What is selected on the pages. `null` if nothing is, `"unknown"` if it isn't in the text. */
function selected(body: HTMLElement | null, text: string, sheets: Map<number, Sheet>): Picked | "unknown" | null {
  const selection = window.getSelection();
  if (!body || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!body.contains(range.commonAncestorContainer)) return null;
  const parts = [...sheets.values()]
    .sort((a, b) => a.layer.page - b.layer.page)
    .flatMap((page) => {
      const part = selectedOn(page.layer, range);
      return part ? [{ page, ...part }] : [];
    });
  if (!parts.some(({ page, from, to }) => page.shown.slice(from, to).trim())) return null;
  const passage = passageOf(text, parts);
  if (!passage) return "unknown";
  const box = range.getBoundingClientRect();
  return {
    ...passage,
    x: Math.max(8, Math.min(box.left, window.innerWidth - 312)),
    y: Math.max(8, Math.min(box.bottom + 6, window.innerHeight - 360)),
  };
}

export function Reader(props: {
  source: Source;
  at?: number;
  visit?: number;
  snap: Snapshot;
  codings: Coding[];
  readings: Reading[];
  evidence: Evidence[];
  puzzles: Puzzle[];
  run: Run;
  /** The sidebar about a passage. */
  details: SideBar;
  /** Quote straight into the memo open beside this. */
  quoteBeside?: (block: string, focus: boolean) => Promise<void>;
  onSnap: (snap: Snapshot) => void;
  onOpenMemo: (id: string) => void;
  onOpenExplanation: (id: string) => void;
}) {
  const { source, snap, codings, readings, evidence, puzzles, run, onSnap } = props;
  const [text, setText] = useState<string | null>(null);
  const [damaged, setDamaged] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [shown, setShown] = useState<string[]>([]);
  // The passage being read closely, which may not be marked yet.
  const [focus, setFocus] = useState<{ start: number; end: number } | null>(null);
  const [adding, setAdding] = useState<Adding>(null);
  const [removing, setRemoving] = useState(false);
  const [quotedIn, setQuotedIn] = useState<Memo | null>(null);
  // Selected by touch, waiting for the "Code this" button.
  const [touched, setTouched] = useState<Picked | null>(null);
  // Selected something that isn't in the text, such as a header.
  const [unknown, setUnknown] = useState(false);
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

  const arrived = !snap.without_pdf.includes(source.id);
  const { pdf, error } = usePdf(async () => (arrived ? api.sourcePdf(source.id) : null), [source.id, arrived]);

  const colours = useMemo(() => new Map(snap.codes.map((c) => [c.id, c.colour])), [snap.codes]);

  const marks = useMemo<Mark[]>(
    () => [
      ...codings.map((c) => ({ kind: "coding" as const, id: c.id, start: c.start, end: c.end, coding: c })),
      ...readings.map((r) => ({ kind: "reading" as const, id: r.id, start: r.start, end: r.end })),
      ...evidence.map((e) => ({ kind: "evidence" as const, id: e.id, start: e.start, end: e.end, bearing: e.bearing })),
      ...puzzles.map((p) => ({ kind: "puzzle" as const, id: p.id, start: p.start, end: p.end })),
      ...quotedPassages(snap.memos, source).map((q) => ({
        kind: "quoted" as const,
        id: `${q.memo.id}:${q.start}-${q.end}`,
        start: q.start,
        end: q.end,
        quoted: q,
      })),
    ],
    [codings, readings, evidence, puzzles, snap.memos, source],
  );

  const { spans, starts, focused } = useMemo(() => {
    if (text === null) return { spans: [], starts: [], focused: null };
    const at = toUtf16(text, [...source.pages, ...[...marks, ...(focus ? [focus] : [])].flatMap((c) => [c.start, c.end])]);
    const span = <T,>(p: { start: number; end: number }, item: T) => ({ start: at.get(p.start)!, end: at.get(p.end)!, item });
    const spans = marks.map((m) => span<Mark | "focus" | "pending">(m, m));
    if (focus) spans.push(span(focus, "focus"));
    if (picked) spans.push({ start: picked.start, end: picked.end, item: "pending" });
    return {
      spans,
      starts: [...source.pages.map((p) => at.get(p)!), text.length],
      focused: focus && span(focus, null),
    };
  }, [text, marks, source.pages, picked, focus]);

  const sheets = useRef(new Map<number, Sheet>());
  /** A passage to bring into view once its page is there. */
  const goal = useRef<{ start: number; block: ScrollLogicalPosition } | null>(null);
  // They never change, but every snapshot brings a new copy. Without this, each
  // save would jump back to the passage that was asked for last.
  const pages = useRef(source.pages);
  const reach = useCallback(() => {
    if (!goal.current || !body.current) return;
    const { start, block } = goal.current;
    const page = Math.max(0, pages.current.findLastIndex((p) => p <= start));
    const mark = body.current.querySelector(`[data-at="${start}"], [data-focus="${start}"]`);
    if (mark) mark.scrollIntoView({ block, inline: "nearest" });
    else {
      body.current.querySelector(`[data-page="${page + 1}"]`)?.scrollIntoView({ block: "start" });
      if (!sheets.current.has(page)) return;
    }
    goal.current = null;
  }, []);

  const pressed = useRef(shown);
  pressed.current = shown;
  const press = useCallback(() => {
    for (const mark of body.current?.querySelectorAll<HTMLElement>("mark[data-ids]") ?? []) {
      const ids = mark.dataset.ids!.split(" ");
      mark.setAttribute("aria-pressed", String(ids.some((id) => pressed.current.includes(id))));
    }
  }, []);
  useEffect(press, [press, shown]);

  const paint = useCallback(
    (layer: Layer) => {
      if (text === null) return;
      const [start, end] = [starts[layer.page] ?? text.length, starts[layer.page + 1] ?? text.length];
      let sheet = sheets.current.get(layer.page);
      if (sheet?.layer !== layer) {
        sheet = { layer, ...alignPage(text, start, end, layer.shown) };
        sheets.current.set(layer.page, sheet);
        // From here on, what is selected can be found in the text.
        layer.box.dataset.ready = "";
        layer.box.classList.toggle("unmatched", !isFound(sheet, text, start, end));
      }
      const describe = (items: (Mark | "focus" | "pending")[]) => {
        const here = items.filter((m) => typeof m !== "string");
        const coded = here.flatMap((m) => (m.kind === "coding" ? [m.coding] : []));
        const has = (kind: Mark["kind"]) => here.some((m) => m.kind === kind);
        return {
          here,
          lines: [...new Set(coded.map((c) => colours.get(c.code) ?? "#888888"))],
          // Along the top, because codes are along the bottom.
          tops: [...new Set(here.flatMap((m) => (m.kind === "evidence" ? [BEARING_COLOURS[m.bearing]] : [])))],
          names: [
            items.includes("pending") && "pending",
            has("quoted") && "quoted",
            has("reading") && "read",
            has("evidence") && "bears",
            has("puzzle") && "puzzling",
            items.includes("focus") && "focus",
          ].filter((n) => n !== false),
        };
      };
      dress(
        layer,
        runsOn(sheet, text.length, spans),
        ({ at, items }) => {
          const { here, lines, names } = describe(items);
          return [at, ...lines, ...names, ...here.map((m) => m.id)].join(" ");
        },
        ({ at, items }, first) => {
          const { here, lines, tops, names } = describe(items);
          const mark = document.createElement("mark");
          mark.className = names.join(" ");
          if (lines.length) mark.style.background = `color-mix(in srgb, ${lines[0]} 24%, transparent)`;
          mark.style.boxShadow = [
            ...lines.map((c, i) => `inset 0 -${(i + 1) * 2}px ${c}`),
            ...tops.map((c, i) => `inset 0 ${(i + 1) * 2}px ${c}`),
          ].join(", ");
          if (first && focused?.start === at && focus) mark.dataset.focus = String(focus.start);
          if (here.length) {
            const begins = first && here.find((m) => toCodePoints(text, at) === m.start);
            if (begins) mark.dataset.at = String(begins.start);
            mark.dataset.ids = here.map((m) => m.id).join(" ");
            mark.setAttribute("role", "button");
            // One stop for the keyboard, however many lines it covers.
            if (first) mark.tabIndex = 0;
          }
          return mark;
        },
      );
      press();
      reach();
    },
    [text, spans, starts, colours, focus, focused, press, reach],
  );

  const ready = text !== null;
  const marksNow = useRef(marks);
  useEffect(() => {
    marksNow.current = marks;
  });
  useEffect(() => {
    if (!ready || !pdf || props.at === undefined) return;
    goal.current = { start: props.at, block: "center" };
    // Point out the passage that was asked for.
    const here = marksNow.current.filter((m) => m.start === props.at);
    setShown(here.map((m) => m.id));
    setFocus(shortest(here));
    // The pages may still have to be laid out.
    const timers = [0, 100, 300, 1000].map((ms) => setTimeout(reach, ms));
    return () => timers.forEach(clearTimeout);
  }, [ready, pdf, props.at, props.visit, reach]);

  // Opening the details can take room from the page: keep the passage in view.
  useEffect(() => {
    if (!focus || goal.current) return;
    const timer = setTimeout(
      () => body.current?.querySelector("[data-focus]")?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
    return () => clearTimeout(timer);
  }, [focus]);

  // Touch selections are adjusted with handles, which only this event reports.
  useEffect(() => {
    if (text === null) return;
    const changed = () => {
      if (pointer.current === "mouse") return;
      const now = selected(body.current, text, sheets.current);
      setTouched(now === "unknown" ? null : now);
      setUnknown(now === "unknown");
    };
    document.addEventListener("selectionchange", changed);
    return () => document.removeEventListener("selectionchange", changed);
  }, [text]);

  if (damaged) return <p className="empty">{damaged}</p>;
  if (text === null) return null;

  const pick = (selection: Picked | "unknown" | null) => {
    setUnknown(selection === "unknown");
    if (!selection || selection === "unknown") return;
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

  const openDetails = () => {
    if (!props.details.open) props.details.setOpen(true);
  };
  const leave = () => {
    setShown([]);
    setFocus(null);
    setAdding(null);
  };

  /** Read the selection closely: show what is known about it, and room to add to that. */
  const read = (then: Adding = null) => {
    if (!picked) return;
    setAdding(then);
    const passage = { start: toCodePoints(text, picked.start), end: toCodePoints(text, picked.end) };
    setShown(marks.filter((m) => m.start === passage.start && m.end === passage.end).map((m) => m.id));
    setFocus(passage);
    setPicked(null);
    openDetails();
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

  /** Show what is marked where someone clicked. */
  const show = (target: EventTarget) => {
    const ids = (target as Element).closest<HTMLElement>("mark[data-ids]")?.dataset.ids?.split(" ");
    if (!ids) return;
    setShown(ids);
    setAdding(null);
    setFocus(shortest(marks.filter((m) => ids.includes(m.id))));
    openDetails();
  };

  const chosen = marks.filter((m) => shown.includes(m.id));
  const details = chosen.flatMap((m) => (m.kind === "coding" ? [m.coding] : []));
  const quotes = chosen.flatMap((m) => (m.kind === "quoted" ? [m.quoted] : []));
  const passage: Passage | null =
    focus && focused ? { ...focus, quote: text.slice(focused.start, focused.end) } : null;
  const isHere = (r: { id: string; start: number; end: number }) =>
    shown.includes(r.id) || (r.start === focus?.start && r.end === focus.end);

  return (
    <div className={props.details.open ? "reader" : "reader details-closed"} style={props.details.style}>
      <article
        className="paper"
        // Clicking beside a passage leaves it. What was being written about it is kept.
        onClick={(e) => {
          if (!(e.target as Element).closest("mark[data-ids], button")) leave();
        }}
      >
        <h1>{source.title}</h1>
        <MentionedIn memos={mentionedIn(snap.memos, "source", source.id)} onOpen={props.onOpenMemo} />
        {snap.unsent.includes(source.id) && (
          <p className="unsent">
            Not shared yet. <button onClick={() => setRemoving(true)}>Remove source…</button>
          </p>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        {!arrived && (
          <p className="warning">
            The PDF isn't on this computer yet, or was damaged. It appears here as soon as it arrives from the shared folder.
          </p>
        )}
        <div
          className="text"
          ref={body}
          onPointerDown={(e) => (pointer.current = e.pointerType)}
          onMouseUp={() => {
            if (pointer.current === "mouse") pick(selected(body.current, text, sheets.current));
          }}
          onClick={(e) => show(e.target)}
          onKeyDown={(e) => e.key === "Enter" && show(e.target)}
        >
          {pdf && <PdfPages pdf={pdf} paint={paint} />}
        </div>
      </article>
      <aside id="passage-details" aria-label="About this passage" className={passage ? "has-details" : undefined}>
        {!passage ? (
          <p className="hint">
            Select words to code, annotate or quote them, to use them as evidence, or to note that they puzzle you.
            Click a marked passage to return to it.
          </p>
        ) : (
          <>
          <button className="close-details" onClick={leave}>
            Close
          </button>
          <Readings
            key={`${passage.start}-${passage.end}`}
            source={source.id}
            passage={passage}
            readings={readings.filter(isHere)}
            closed={adding !== null}
            snap={snap}
            run={run}
            onSnap={onSnap}
          />
          <PassageThinking
            key={`${passage.start}-${passage.end} thinking`}
            source={source.id}
            passage={passage}
            evidence={evidence.filter(isHere)}
            puzzles={puzzles.filter(isHere)}
            adding={adding}
            onAdding={setAdding}
            snap={snap}
            run={run}
            onSnap={onSnap}
            onOpenExplanation={props.onOpenExplanation}
            onOpenMemo={props.onOpenMemo}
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
      {props.details.open && <Resizer side="right" label="Width of the details" {...props.details.resizer} />}
      {removing && (
        <Dialog title={`Remove “${source.title}”?`} onClose={() => setRemoving(false)}>
          <p>
            The PDF, and all coding, annotations, evidence and puzzles in it, are deleted from this computer for good.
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
      {unknown && !picked && (
        <div className="toast" role="status">
          <span>That can't be coded. Strand took it for a header, footer or page number.</span>
          <button onClick={() => setUnknown(false)}>Dismiss</button>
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
  onRead: (then?: Adding) => void;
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
      <div className="picker-actions">
        <button className="write-reading" onClick={() => props.onRead()}>
          Annotate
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
        <button className="as-evidence" onClick={() => props.onRead("evidence")}>
          Use as evidence…
        </button>
        <button className="as-puzzle" onClick={() => props.onRead("puzzle")}>
          This puzzles me…
        </button>
      </div>
    </div>
  );
}
