import { autocompletion, startCompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { Compartment, EditorState, RangeSetBuilder, type Extension } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  keymap,
  placeholder,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import { useEffect, useRef, type RefObject } from "react";
import { heading } from "./explain";
import { describe, findLinks, insertBlock, writeLink, type Link, type Named, type Names, type Target } from "./links";

type Open = (target: Target) => void;

/** A link as people see it: the current name of what it points at. */
class Chip extends WidgetType {
  readonly gone: boolean;
  /** Someone's private memo, or a deleted one: there is no telling which. */
  readonly hidden: boolean;
  readonly label: string;
  readonly colour: string | undefined;

  constructor(
    readonly link: Link,
    names: Names,
    readonly open: { current: Open },
  ) {
    super();
    const now = describe(link.target, names);
    this.gone = now === null;
    this.hidden = this.gone && link.target.kind === "memo";
    this.label = this.hidden ? "private memo" : (now?.label ?? link.label);
    this.colour = now?.colour;
  }
  override eq(other: Chip) {
    return (
      other.label === this.label &&
      other.gone === this.gone &&
      other.colour === this.colour &&
      JSON.stringify(other.link.target) === JSON.stringify(this.link.target)
    );
  }
  override toDOM() {
    const chip = document.createElement("a");
    chip.className = `chip ${this.link.target.kind}${this.hidden ? " hidden-memo" : this.gone ? " gone" : ""}`;
    if (this.colour) {
      const dot = chip.appendChild(document.createElement("span"));
      dot.className = "dot";
      dot.style.background = this.colour;
    }
    chip.append(this.label);
    if (this.gone) {
      chip.title = this.hidden
        ? "This memo is on someone else's computer only, or was deleted"
        : "This is no longer in the project";
    } else {
      chip.setAttribute("role", "link");
      chip.onclick = () => this.open.current(this.link.target);
    }
    return chip;
  }
  // Clicks follow the link instead of placing the cursor.
  override ignoreEvent() {
    return true;
  }
}

const quoteLine = Decoration.line({ class: "quote-line" });
const hidden = Decoration.replace({});

function decorate(view: EditorView, names: Names, open: { current: Open }) {
  const lines = new RangeSetBuilder<Decoration>();
  const pieces = new RangeSetBuilder<Decoration>();
  for (let n = 1; n <= view.state.doc.lines; n++) {
    const line = view.state.doc.line(n);
    const mark = /^> ?/.exec(line.text)?.[0].length ?? 0;
    if (mark) {
      lines.add(line.from, line.from, quoteLine);
      pieces.add(line.from, line.from + mark, hidden);
    }
    for (const link of findLinks(line.text)) {
      const widget = new Chip(link, names, open);
      pieces.add(line.from + link.from, line.from + link.to, Decoration.replace({ widget }));
    }
  }
  return { lines: lines.finish(), pieces: pieces.finish() };
}

/** Show links as chips and quotes as blocks. The text itself is unchanged. */
function links(names: Names, open: { current: Open }): Extension {
  const plugin = ViewPlugin.define(
    (view) => {
      let shown: { lines: DecorationSet; pieces: DecorationSet } = decorate(view, names, open);
      return {
        get lines() {
          return shown.lines;
        },
        get pieces() {
          return shown.pieces;
        },
        update(u) {
          if (u.docChanged) shown = decorate(u.view, names, open);
        },
      };
    },
    {
      // Deleting or moving treats a chip as one character.
      provide: (p) => [
        EditorView.decorations.of((v) => v.plugin(p)?.lines ?? Decoration.none),
        EditorView.decorations.of((v) => v.plugin(p)?.pieces ?? Decoration.none),
        EditorView.atomicRanges.of((v) => v.plugin(p)?.pieces ?? Decoration.none),
      ],
    },
  );
  return [plugin, autocompletion({ override: [(c) => suggest(c, names)], icons: false })];
}

/** Offer everything with a name after `[[`. */
function suggest(context: CompletionContext, names: Names): CompletionResult | null {
  const typed = context.matchBefore(/\[\[[^[\]\n]*/);
  if (!typed) return null;
  const option = (kind: Named, id: string, label: string) => ({
    label,
    detail: kind,
    apply: (view: EditorView, _: unknown, from: number, to: number) => {
      const insert = writeLink(label, { kind, id });
      const start = from - 2;
      view.dispatch({ changes: { from: start, to, insert }, selection: { anchor: start + insert.length } });
    },
  });
  return {
    from: typed.from + 2,
    options: [
      ...names.codes.map((c) => option("code", c.id, c.name)),
      ...names.sources.map((s) => option("source", s.id, s.title)),
      ...names.memos.map((m) => option("memo", m.id, m.title)),
      ...names.explanations.map((e) => option("explanation", e.id, heading(e.statement))),
      ...names.puzzles.map((p) => option("puzzle", p.id, heading(p.text))),
    ],
  };
}

/** Puts a quote where the user is writing. */
export type Insert = (block: string, focus: boolean) => void;

export function MemoEditor(props: {
  insert: RefObject<Insert | null>;
  text: string;
  names: Names;
  onChange: (text: string) => void;
  onBlur: () => void;
  onOpen: Open;
}) {
  const { insert } = props;
  const box = useRef<HTMLDivElement>(null);
  const visited = useRef(false);
  const view = useRef<EditorView>(null);
  const linking = useRef(new Compartment());
  const latest = useRef(props);
  const open = useRef(props.onOpen);
  useEffect(() => {
    latest.current = props;
    open.current = props.onOpen;
  });

  useEffect(() => {
    const editor = new EditorView({
      parent: box.current!,
      state: EditorState.create({
        doc: latest.current.text,
        extensions: [
          linking.current.of(links(latest.current.names, open)),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.lineWrapping,
          placeholder("Write down an idea, a question or a decision…"),
          EditorView.contentAttributes.of({
            id: "memo-text",
            "aria-label": "Memo",
            spellcheck: "true",
            autocorrect: "on",
            autocapitalize: "sentences",
          }),
          EditorView.updateListener.of((u) => {
            const text = u.state.doc.toString();
            if (u.docChanged && text !== latest.current.text) latest.current.onChange(text);
          }),
          EditorView.domEventHandlers({
            focus: () => void (visited.current = true),
            blur: () => latest.current.onBlur(),
          }),
        ],
      }),
    });
    view.current = editor;
    insert.current = (block, focus) => {
      const text = editor.state.doc.toString();
      // Nobody has placed the cursor yet, so continue at the end.
      const at = visited.current ? editor.state.selection.main.head : text.length;
      const put = insertBlock(text, at, block);
      visited.current = true;
      editor.dispatch({
        changes: { from: put.from, insert: put.insert },
        selection: { anchor: put.cursor },
        effects: EditorView.scrollIntoView(put.cursor, { y: "center" }),
      });
      if (focus) editor.focus();
    };
    return () => {
      insert.current = null;
      editor.destroy();
    };
  }, [insert]);

  // Changes from elsewhere, such as a colleague's: replace only what differs, so the
  // cursor stays where it was.
  useEffect(() => {
    const editor = view.current!;
    const old = editor.state.doc.toString();
    const { text } = props;
    if (old === text) return;
    let from = 0;
    while (from < old.length && from < text.length && old[from] === text[from]) from++;
    let end = 0;
    const most = Math.min(old.length, text.length) - from;
    while (end < most && old[old.length - 1 - end] === text[text.length - 1 - end]) end++;
    editor.dispatch({ changes: { from, to: old.length - end, insert: text.slice(from, text.length - end) } });
  }, [props.text]);

  const { codes, sources, memos, explanations, puzzles } = props.names;
  useEffect(() => {
    view.current!.dispatch({
      effects: linking.current.reconfigure(links({ codes, sources, memos, explanations, puzzles }, open)),
    });
  }, [codes, sources, memos, explanations, puzzles]);

  return (
    <>
      <div className="memo-editor" ref={box} />
      <button
        className="insert-link"
        // Keep the cursor in the text.
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => {
          const editor = view.current!;
          editor.focus();
          editor.dispatch(editor.state.replaceSelection("[["));
          startCompletion(editor);
        }}
      >
        Link to something in the project
      </button>
    </>
  );
}
