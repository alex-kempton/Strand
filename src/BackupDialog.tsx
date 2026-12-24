import { useState } from "react";
import { api, problem, type Snapshot } from "./api";
import { Dialog, PathField } from "./ui";

export function BackupDialog(props: { snap: Snapshot; choosePlace: boolean; onClose: () => void }) {
  const [path, setPath] = useState("");
  const [originals, setOriginals] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (done !== null) {
    return (
      <Dialog title="Backed up" onClose={props.onClose}>
        <p>
          Saved as “{done}”
          {props.choosePlace ? "." : ". You can find it in the Files app, under On My iPad, Strand. Copy it somewhere safe."}
        </p>
        <div className="actions">
          <button className="primary" id="backup-close" onClick={props.onClose}>
            Close
          </button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title="Back up this project" onClose={props.onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            setDone(await api.backUp(props.choosePlace ? path : null, originals));
          } catch (e) {
            setError(problem(e));
          }
          setBusy(false);
        }}
      >
        <p>
          One file with everything, including your private memos and work you haven't shared. Anyone who
          has the file can read all of it, so store it where your data agreements allow.
        </p>
        {props.choosePlace && (
          <PathField
            id="backup-path"
            label="Save as"
            choose={{ newBackup: props.snap.name }}
            value={path}
            onChange={setPath}
          />
        )}
        <label className="check">
          <input type="checkbox" checked={originals} onChange={(e) => setOriginals(e.target.checked)} />
          <span>Include the original files, which may hold names and details you removed from the texts.</span>
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" onClick={props.onClose}>
            Cancel
          </button>
          <button className="primary" id="back-up" disabled={busy}>
            {busy ? "Saving…" : "Back up"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
