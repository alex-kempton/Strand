import { useState } from "react";
import type { Run } from "./App";
import {
  api,
  type Decision,
  type Field,
  type KeptDespite,
  type Memo,
  type MemoBefore,
  type Snapshot,
  type Version,
  problem,
} from "./api";
import { heading, readStatus, standing, STATUSES } from "./explain";
import { Dialog, when } from "./ui";

const FIELDS: Record<Field, string> = {
  name: "name",
  definition: "definition",
  colour: "colour",
  parent: "place in the tree",
  title: "title",
  text: "text",
  statement: "wording",
  status: "how you see it",
  answer: "whether it is closed",
};

const names = (snap: Snapshot, ids: string[]) =>
  ids
    .map((id) => (id === snap.me ? "you" : (snap.coders.find((c) => c.id === id)?.name ?? "someone")))
    .join(" and ");

/** "Ana, 3 May 2026, 14:20" */
export const whose = (snap: Snapshot, v: Version) =>
  `${v.decided ? "Decided by " : ""}${names(snap, v.by)}, ${when(v.at)}`.replace(/^you/, "You");

export const decisionOn = (snap: Snapshot, item: string, field: Field) =>
  snap.decisions.find((d) => d.item === item && d.field === field);

/**
 * A memo as someone edits it. If people wrote different texts, that is one of
 * them: the one with an ID in `follow`, else one's own.
 */
export function shownVersion(memo: Memo, snap: Snapshot, follow: string[] = []): MemoBefore {
  const { title, text, heads } = memo;
  const versions = decisionOn(snap, memo.id, "text")?.versions;
  if (!versions) return { title, text, heads };
  const version =
    versions.find((v) => v.ids.some((id) => follow.includes(id))) ??
    versions.find((v) => snap.me !== null && v.by.includes(snap.me)) ??
    versions[0]!;
  return { title, text: version.value ?? "", heads: { ...heads, text: version.ids } };
}

/** Choose between versions of something short. */
export function DecisionCard(props: {
  decision: Decision;
  snap: Snapshot;
  onSnap: (snap: Snapshot) => void;
}) {
  const { decision: d, snap } = props;
  const [choice, setChoice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Versions that arrive meanwhile mustn't shift what was chosen.
  const chosen = d.versions.find((v) => v.ids[0] === choice);
  const show = ({ value }: Version) => {
    if (d.field === "parent") {
      if (value === null) return "At the top level";
      return `Under “${snap.codes.find((c) => c.id === value)?.name ?? "a deleted code"}”`;
    }
    if (d.field === "colour") {
      return <span className="swatch" style={{ background: value ?? "" }} title={value ?? ""} />;
    }
    if (d.field === "status") {
      const { status, why } = readStatus(value ?? "");
      return why ? `${STATUSES[status]}: ${why}` : STATUSES[status];
    }
    if (d.field === "answer") {
      const { by, why } = standing(value, snap.explanations);
      if (by) return `Explained by “${heading(by.statement)}”`;
      return why ? `Closed: ${why}` : "Open";
    }
    return value || <em>Empty</em>;
  };
  return (
    <fieldset className="conflict">
      <legend>
        {["statement", "status", "answer"].includes(d.field) ? `“${d.subject}”` : d.subject}: {FIELDS[d.field]}
      </legend>
      {d.versions.map((v) => (
        <label key={v.ids[0]} className="option">
          <input
            type="radio"
            name={`${d.item}-${d.field}`}
            checked={choice === v.ids[0]}
            onChange={() => setChoice(v.ids[0]!)}
          />
          <span>
            <small>{whose(snap, v)}</small>
            <span className="version">{show(v)}</span>
          </span>
        </label>
      ))}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button
          type="button"
          className="primary decide"
          disabled={!chosen}
          onClick={async () => {
            if (!chosen) return;
            try {
              props.onSnap(await api.decide(d, chosen.value));
            } catch (e) {
              setError(problem(e));
            }
          }}
        >
          Keep this version
        </button>
      </div>
    </fieldset>
  );
}

/** Something a colleague deleted, which others still use or changed. */
export function KeptCard(props: {
  id: string;
  what: "code" | "memo" | "explanation";
  kept: KeptDespite;
  snap: Snapshot;
  run: Run;
  onSnap: (snap: Snapshot) => void;
}) {
  const { kept, snap } = props;
  const who = names(snap, kept.deleted_by).replace(/^you/, "You");
  return (
    <div className="warning row kept">
      <span>
        {who} deleted this {props.what}, but {kept.in_use ? "it is still in use" : "someone else changed it meanwhile"}.
        It stays until you delete it again.
      </span>
      <button
        type="button"
        onClick={async () => {
          const next = await props.run(() => api.keep(props.id));
          if (next) props.onSnap(next);
        }}
      >
        Keep this {props.what}
      </button>
    </div>
  );
}

/** How many things wait for someone to look at them. */
export const waiting = (snap: Snapshot) =>
  snap.decisions.length + snap.notices.length + [...snap.codes, ...snap.memos, ...snap.explanations].filter((x) => x.kept).length;

/** Everything that waits, in one place. Nothing here is urgent. */
export function Waiting(props: {
  snap: Snapshot;
  onSnap: (snap: Snapshot) => void;
  onOpenCode: (id: string) => void;
  onOpenMemo: (id: string) => void;
  onOpenExplanation: (id: string) => void;
  onClose: () => void;
}) {
  const { snap } = props;
  const short = snap.decisions.filter((d) => d.field !== "text");
  const texts = snap.decisions.filter((d) => d.field === "text");
  const codes = snap.codes.filter((c) => c.kept);
  const memos = snap.memos.filter((m) => m.kept);
  return (
    <Dialog title="Waiting for a decision" onClose={props.onClose}>
      <p>
        {waiting(snap) === 0
          ? "Nothing is waiting any more."
          : "There is no hurry: you can keep working. All versions stay in the history."}
      </p>
      {short.map((d) => (
        <DecisionCard key={`${d.item}-${d.field}`} decision={d} snap={snap} onSnap={props.onSnap} />
      ))}
      <ul className="waiting">
        {texts.map((d) => (
          <li key={d.item} className="row">
            <span>There are {d.versions.length} versions of the memo “{d.subject}”.</span>
            <button onClick={() => props.onOpenMemo(d.item)}>Compare</button>
          </li>
        ))}
        {codes.map((c) => (
          <li key={c.id} className="row">
            <span>The code “{c.name}” was deleted, but is still here.</span>
            <button onClick={() => props.onOpenCode(c.id)}>Look</button>
          </li>
        ))}
        {memos.map((m) => (
          <li key={m.id} className="row">
            <span>The memo “{m.title}” was deleted, but is still here.</span>
            <button onClick={() => props.onOpenMemo(m.id)}>Look</button>
          </li>
        ))}
        {snap.explanations.filter((e) => e.kept).map((e) => (
          <li key={e.id} className="row">
            <span>The explanation “{heading(e.statement)}” was deleted, but is still here.</span>
            <button onClick={() => props.onOpenExplanation(e.id)}>Look</button>
          </li>
        ))}
        {snap.notices.map((n) => (
          <li key={n.item + n.text} className="row">
            <span>{n.text}</span>
            {snap.codes.some((c) => c.id === n.item) && (
              <button onClick={() => props.onOpenCode(n.item)}>Look</button>
            )}
          </li>
        ))}
      </ul>
      <div className="actions">
        <button id="waiting-close" onClick={props.onClose}>
          Close
        </button>
      </div>
    </Dialog>
  );
}
