import { useState } from "react";
import type { Run } from "./App";
import { api, type Code, type Coding, type Snapshot } from "./api";

const COLOURS = ["#c2553d", "#2f7f79", "#b98a1d", "#5a6fb5", "#8a4f8f", "#5d8a3a", "#c06b8b", "#6b6257"];

export const nextColour = (codes: Code[]) => COLOURS[codes.length % COLOURS.length]!;

/** Codes in tree order with their depth. */
export function flatten(codes: Code[]): { code: Code; depth: number }[] {
  const out: { code: Code; depth: number }[] = [];
  const add = (parent: string | null, depth: number) => {
    for (const code of codes) {
      if (code.parent === parent) {
        out.push({ code, depth });
        add(code.id, depth + 1);
      }
    }
  };
  add(null, 0);
  return out;
}

export function CodeTree(props: {
  snap: Snapshot;
  codings: Coding[];
  current: string | null;
  run: Run;
  onSnap: (snap: Snapshot) => void;
  onOpen: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const { codes } = props.snap;
  return (
    <section>
      <div className="section-head">
        <h2>Codes</h2>
      </div>
      <form
        className="row"
        onSubmit={async (e) => {
          e.preventDefault();
          const added = await props.run(() => api.addCode(name, nextColour(codes), null));
          if (added) {
            setName("");
            props.onSnap(added[1]);
          }
        }}
      >
        <input
          aria-label="New code"
          placeholder="New code"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button disabled={!name.trim()}>Add</button>
      </form>
      <ul className="codes">
        {flatten(codes).map(({ code, depth }) => (
          <li key={code.id} style={{ paddingLeft: depth * 16 }}>
            <button
              aria-current={props.current === code.id ? "true" : undefined}
              onClick={() => props.onOpen(code.id)}
              title={code.definition || undefined}
            >
              <span className="dot" style={{ background: code.colour }} />
              <span className="label">{code.name}</span>
              <span className="tally">{props.codings.filter((c) => c.code === code.id).length}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
