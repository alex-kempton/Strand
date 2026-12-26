import { useState } from "react";
import { api, problem, type Snapshot } from "./api";
import { approve, changes, Dialog, isApproved, PathField } from "./ui";

/** Choose the shared folder the first time, then share what is new. */
export function ShareDialog(props: {
  snap: Snapshot;
  onSnap: (snap: Snapshot) => void;
  onClose: () => void;
}) {
  const { snap, onSnap } = props;
  const [folder, setFolder] = useState(snap.folder ?? "");
  const [choosing, setChoosing] = useState(snap.folder === null);
  const [allowed, setAllowed] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shared, setShared] = useState<number | null>(null);

  const first = choosing || !isApproved(snap.id, folder);
  const nothing = !choosing && snap.unshared === 0 && !note.trim();
  const hidden = snap.private.length + snap.drafts.length;

  const go = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(problem(e));
    }
    setBusy(false);
  };

  const state = (
    <>
      {snap.messages.length > 0 && (
        <ul className="notices" id="folder-messages">
          {snap.messages.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}
      {snap.can_share_again && (
        <p>
          <button
            type="button"
            id="share-again"
            disabled={busy}
            onClick={() =>
              go(async () => {
                const [count, next] = await api.shareAgain();
                onSnap(next);
                setShared(count);
              })
            }
          >
            Share my missing work again
          </button>
        </p>
      )}
      {snap.folder && (
        <p className="hint">
          Project check: <strong className="fingerprint">{snap.fingerprint}</strong>. A colleague who sees
          the same has exactly the same project, once you have both shared everything.
        </p>
      )}
    </>
  );

  if (shared !== null) {
    return (
      <Dialog title="Shared" onClose={props.onClose}>
        <p>
          {changes(shared)} written to the shared folder. OneDrive or Nextcloud now takes them to your
          colleagues, so keep this computer on until it has finished.
        </p>
        {error && <p className="error" role="alert">{error}</p>}
        {state}
        <div className="actions">
          <button className="primary" id="share-close" onClick={props.onClose}>
            Close
          </button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title="Share your work" onClose={props.onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void go(async () => {
            if (choosing) {
              const next = await api.connect(folder);
              onSnap(next);
              setFolder(next.folder!);
              setChoosing(false);
              approve(next.id, next.folder!);
            } else {
              approve(snap.id, folder);
            }
            const [count, next] = await api.share(note);
            onSnap(next);
            setShared(count);
          });
        }}
      >
        {choosing ? (
          <PathField
            id="folder"
            label="Shared folder"
            hint="An empty folder that OneDrive or Nextcloud keeps up to date, and that you have shared with your colleagues."
            choose="folder"
            value={folder}
            onChange={setFolder}
          />
        ) : (
          <p>
            <span className="path">{folder}</span>{" "}
            <button type="button" onClick={() => setChoosing(true)}>
              Change folder…
            </button>
          </p>
        )}
        {first && (
          <>
            <p className="warning">
              Sharing can't be undone. Everyone who can open that folder gets your PDFs, coding,
              finished field notes and interpretations, with their history. What you share stays in the history,
              even if you delete it later. Private interpretations and unfinished field notes are never shared.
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
          </>
        )}
        <p>
          {snap.unshared === 0 ? "Everything has been shared." : `${changes(snap.unshared)} to share.`}
          {hidden > 0 &&
            (hidden === 1
              ? " 1 private or unfinished text stays on this computer."
              : ` ${hidden} private or unfinished texts stay on this computer.`)}
        </p>
        <label className="field">
          Note for your colleagues (optional)
          <input id="note" value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        {state}
        <div className="actions">
          <button type="button" id="share-cancel" onClick={props.onClose}>
            {nothing ? "Close" : "Cancel"}
          </button>
          <button className="primary" id="share-now" disabled={busy || nothing || (first && !allowed)}>
            {busy ? "Sharing…" : "Share"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
