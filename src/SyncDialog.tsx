import { withoutLinks } from "./links";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  asFailure,
  type Conflict,
  type Credentials,
  type Resolution,
  type Snapshot,
} from "./api";
import { approve, Dialog, isApproved } from "./ui";
import { SignInFields } from "./Welcome";

type Step =
  | { kind: "connect"; error?: string }
  | { kind: "working" }
  | { kind: "sign-in"; resolutions: Resolution[]; failed: boolean }
  | { kind: "conflicts"; conflicts: Conflict[] }
  | { kind: "done"; received: number; sent: number; notices: string[] }
  | { kind: "failed"; message: string };

const FIELDS: Record<string, string> = {
  name: "name",
  definition: "definition",
  colour: "colour",
  parent: "place in the tree",
};

export function SyncDialog(props: {
  snap: Snapshot;
  /** On iPad there are no shared folders, only addresses. */
  kept: boolean;
  onSnap: (snap: Snapshot) => void;
  onClose: () => void;
}) {
  const { snap, onSnap, kept } = props;
  const ready = snap.remote !== null && isApproved(snap.project.id, snap.remote);
  const [step, setStep] = useState<Step>(ready ? { kind: "working" } : { kind: "connect" });
  const [target, setTarget] = useState(snap.remote ?? "");
  const [allowed, setAllowed] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [choices, setChoices] = useState<Record<number, "mine" | "theirs" | "both">>({});

  const sync = useCallback(
    async (creds: Credentials | null, resolutions: Resolution[]) => {
      setStep({ kind: "working" });
      try {
        const [outcome, next] = await api.sync(creds, resolutions);
        onSnap(next);
        setChoices({});
        setStep(
          outcome.status === "conflicts"
            ? { kind: "conflicts", conflicts: outcome.conflicts }
            : { kind: "done", ...outcome },
        );
      } catch (e) {
        const { kind, message } = asFailure(e);
        setStep(
          kind === "auth"
            ? { kind: "sign-in", resolutions, failed: creds !== null }
            : { kind: "failed", message },
        );
      }
    },
    [onSnap],
  );

  const started = useRef(false);
  useEffect(() => {
    if (ready && !started.current) {
      started.current = true;
      void sync(null, []);
    }
  }, [ready, sync]);

  const show = (conflict: Conflict, value: unknown) => {
    if (conflict.field === "parent") {
      if (value === null) return "At the top level";
      return `Under “${snap.codes.find((c) => c.id === value)?.name ?? "a code you don't have yet"}”`;
    }
    if (conflict.field === "colour") {
      return <span className="swatch" style={{ background: String(value) }} title={String(value)} />;
    }
    return value === "" ? <em>Empty</em> : withoutLinks(String(value));
  };

  if (step.kind === "working") {
    return (
      <Dialog title="Syncing" onClose={() => {}}>
        <p role="status">Combining your work with your colleagues'…</p>
      </Dialog>
    );
  }

  if (step.kind === "connect") {
    return (
      <Dialog title="Where is this project shared?" onClose={props.onClose}>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            started.current = true;
            try {
              const next = await api.connect(target);
              if (next.remote) approve(next.project.id, next.remote);
              onSnap(next);
              await sync(null, []);
            } catch (err) {
              setStep({ kind: "connect", error: asFailure(err).message });
            }
          }}
        >
          <label className="field">
            {kept ? "Repository address" : "Repository address, or an empty folder on a shared drive"}
            <input
              id="target"
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="https://gitlab.example.ac.uk/team/study.git"
              required
            />
          </label>
          <p className="warning">
            Everyone with access to that place will get your texts, codes and history. What you
            share stays in the history even if it is removed later.
          </p>
          <label className="check">
            <input
              id="allowed"
              type="checkbox"
              checked={allowed}
              onChange={(e) => setAllowed(e.target.checked)}
            />
            <span>My ethics approval and data agreements allow storing this material there.</span>
          </label>
          {step.error && <p className="error" role="alert">{step.error}</p>}
          <div className="actions">
            <button type="button" onClick={props.onClose}>
              Cancel
            </button>
            <button className="primary" disabled={!allowed}>
              Connect and sync
            </button>
          </div>
        </form>
      </Dialog>
    );
  }

  if (step.kind === "sign-in") {
    return (
      <Dialog title="Sign in to the shared location" onClose={props.onClose}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sync({ username, password }, step.resolutions);
          }}
        >
          <p className="hint">{snap.remote}</p>
          {step.failed && <p className="error" role="alert">Those details weren't accepted.</p>}
          <SignInFields {...{ username, setUsername, password, setPassword }} />
          <div className="actions">
            <button type="button" onClick={props.onClose}>
              Cancel
            </button>
            <button className="primary">Sign in and sync</button>
          </div>
        </form>
      </Dialog>
    );
  }

  if (step.kind === "conflicts") {
    const { conflicts } = step;
    return (
      <Dialog title="You and a colleague changed the same thing" onClose={props.onClose}>
        <p>Nothing has been combined yet. Choose which version to keep. Both stay in the history.</p>
        {conflicts.map((c, i) => (
          <fieldset key={i} className="conflict">
            <legend>
              {c.subject}
              {c.field && `: ${FIELDS[c.field] ?? c.field}`}
            </legend>
            {(c.can_keep_both ? (["both", "mine", "theirs"] as const) : (["mine", "theirs"] as const)).map((side) => (
              <label key={side} className="option">
                <input
                  type="radio"
                  name={`conflict-${i}`}
                  value={side}
                  checked={choices[i] === side}
                  onChange={() => setChoices({ ...choices, [i]: side })}
                />
                <span>
                  <small>{side === "mine" ? "Yours" : side === "theirs" ? c.their_name : null}</small>
                  <span className="version">
                    {side === "both" ? "Keep both, one after the other where they differ" : show(c, c[side])}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        ))}
        <div className="actions">
          <button onClick={props.onClose}>Decide later</button>
          <button
            className="primary"
            id="resolve"
            disabled={conflicts.some((_, i) => !choices[i])}
            onClick={() => sync(null, conflicts.map((c, i) => ({ ...c, take: choices[i]! })))}
          >
            Keep these and sync
          </button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title={step.kind === "done" ? "Synced" : "Sync didn't finish"} onClose={props.onClose}>
      {step.kind === "failed" ? (
        <p className="error" role="alert">{step.message} Your own work is safe on this computer.</p>
      ) : (
        <>
          <p className="hint">Shared at {snap.remote}</p>
          <p>
            {step.received === 0 && step.sent === 0
              ? "Everyone was already up to date."
              : `Received ${step.received} and sent ${step.sent} changes.`}
          </p>
          {step.notices.length > 0 && (
            <ul className="notices">
              {step.notices.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="actions">
        <button onClick={() => setStep({ kind: "connect" })}>Change shared location</button>
        <button className="primary" id="sync-close" onClick={props.onClose}>
          Close
        </button>
      </div>
    </Dialog>
  );
}
