import { useState } from "react";
import { HistoryList, type Run } from "./App";
import { api, type Code, type Coding, type HistoryEntry, type Snapshot } from "./api";
import { flatten } from "./CodeTree";
import { mentionedIn } from "./links";
import { MentionedIn } from "./MentionedIn";

export function CodeView(props: {
  code: Code;
  snap: Snapshot;
  codings: Coding[];
  run: Run;
  onSnap: (snap: Snapshot) => void;
  onDeleted: () => void;
  onOpen: (source: string, at: number) => void;
  onOpenMemo: (id: string) => void;
}) {
  const { code, snap, run } = props;
  const [edits, setEdits] = useState<Partial<Code>>({});
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const draft = { ...code, ...edits };
  const changed = (Object.keys(edits) as (keyof Code)[]).some((k) => draft[k] !== code[k]);

  const below = new Set([code.id]);
  for (const { code: c } of flatten(snap.codes)) if (c.parent && below.has(c.parent)) below.add(c.id);
  const codings = props.codings.filter((c) => below.has(c.code));
  const uses = snap.codings.filter((c) => c.code === code.id).length;
  const nameOf = (list: { id: string }[], id: string) => {
    const found = list.find((x) => x.id === id) as { name?: string; title?: string } | undefined;
    return found?.name ?? found?.title ?? "Unknown";
  };

  return (
    <div className="code-view">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const next = await run(() => api.updateCode(draft));
          if (next) {
            setEdits({});
            setHistory(null);
            props.onSnap(next);
          }
        }}
      >
        <div className="row">
          <input
            type="color"
            aria-label="Colour"
            value={draft.colour}
            onChange={(e) => setEdits({ ...edits, colour: e.target.value })}
          />
          <input
            className="code-name"
            aria-label="Name"
            value={draft.name}
            onChange={(e) => setEdits({ ...edits, name: e.target.value })}
          />
        </div>
        <label className="field">
          Definition
          <textarea
            id="definition"
            rows={3}
            placeholder="When should this code be used, and when not?"
            value={draft.definition}
            onChange={(e) => setEdits({ ...edits, definition: e.target.value })}
          />
        </label>
        <label className="field">
          Placed under
          <select
            value={draft.parent ?? ""}
            onChange={(e) => setEdits({ ...edits, parent: e.target.value || null })}
          >
            <option value="">Top level</option>
            {flatten(snap.codes)
              .filter(({ code: c }) => !below.has(c.id))
              .map(({ code: c, depth }) => (
                <option key={c.id} value={c.id}>
                  {"\u00a0\u00a0".repeat(depth) + c.name}
                </option>
              ))}
          </select>
        </label>
        <div className="row">
          <button className="primary" id="save-code" disabled={!changed}>
            Save changes
          </button>
          <button
            type="button"
            onClick={() =>
              history ? setHistory(null) : run(async () => setHistory(await api.history(code.id)))
            }
          >
            {history ? "Hide history" : "Show history"}
          </button>
          {uses === 0 && (
            <button
              type="button"
              onClick={async () => {
                const next = await run(() => api.deleteCode(code.id));
                if (next) {
                  props.onDeleted();
                  props.onSnap(next);
                }
              }}
            >
              Delete code
            </button>
          )}
        </div>
      </form>
      {history && <HistoryList entries={history} />}
      <MentionedIn memos={mentionedIn(snap.memos, "code", code.id)} onOpen={props.onOpenMemo} />

      <h2>
        {codings.length} {codings.length === 1 ? "passage" : "passages"}
        {below.size > 1 && ", including codes underneath"}
      </h2>
      <ul className="passages">
        {codings.map((c) => (
          <li key={c.id} style={{ borderColor: snap.codes.find((x) => x.id === c.code)?.colour }}>
            <button onClick={() => props.onOpen(c.source, c.start)}>
              <q>{c.quote}</q>
              <small>
                {nameOf(snap.sources, c.source)}, coded by {nameOf(snap.coders, c.coder)}
                {c.code !== code.id && ` as ${nameOf(snap.codes, c.code)}`}
              </small>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
