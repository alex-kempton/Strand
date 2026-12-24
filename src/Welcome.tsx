import { useState } from "react";
import type { Run } from "./App";
import { api, type Home, type Kept, type Snapshot } from "./api";
import { Dialog, PathField } from "./ui";

/** Where earlier versions of Strand remembered projects. They stay as they are. */
function earlier(): { path: string; name: string }[] {
  try {
    return JSON.parse(localStorage.getItem("recent-projects") ?? "[]");
  } catch {
    return [];
  }
}

type Mode = "open" | "new" | "join" | "restore";
const TABS: Record<Mode, string> = {
  open: "My projects",
  new: "New project",
  join: "Join a shared project",
  restore: "Restore a backup",
};

export function Welcome(props: {
  run: Run;
  home: Home;
  onChanged: () => void;
  onOpen: (snap: Snapshot) => void;
}) {
  const { run, home } = props;
  const [removing, setRemoving] = useState<Kept | null>(null);
  const [mode, setMode] = useState<Mode>("open");
  const [name, setName] = useState("");
  const [coder, setCoder] = useState("");
  const [folder, setFolder] = useState("");
  const [backup, setBackup] = useState("");
  const [busy, setBusy] = useState(false);

  const go = async (work: () => Promise<Snapshot>) => {
    setBusy(true);
    const snap = await run(work);
    setBusy(false);
    if (snap) props.onOpen(snap);
  };
  const submit = () => {
    if (mode === "new") return go(() => api.createProject(name, coder));
    if (mode === "join") return go(() => api.joinProject(folder));
    return go(() => api.restoreBackup(backup));
  };

  const projects = home.projects.filter((p) => !p.old);
  const old = [...home.projects.filter((p) => p.old), ...earlier()];
  const only = removing && (removing.unshared > 0 || removing.private_memos > 0 || !removing.has_folder);
  const tabs: Mode[] = home.can_share ? ["open", "new", "join", "restore"] : ["open", "new", "restore"];

  return (
    <div className="welcome">
      <h1>Strand</h1>
      <p>Code texts together. Every reading is kept, and every change has a history.</p>
      <div className="tabs" role="tablist">
        {tabs.map((m) => (
          <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)}>
            {TABS[m]}
          </button>
        ))}
      </div>
      {mode === "open" && (
        <ul className="recent">
          {projects.map((k) => (
            <li key={k.path} className="row">
              <button disabled={busy} onClick={() => go(() => api.openProject(k.path))}>
                {k.name}
                {k.has_folder && k.unshared > 0 && <small>{k.unshared} not shared yet</small>}
              </button>
              <button aria-label={`Remove ${k.name}`} onClick={() => setRemoving(k)}>
                Remove…
              </button>
            </li>
          ))}
          {projects.length === 0 && (
            <li className="hint">
              No projects yet. Start a new one{home.can_share && ", or join one that a colleague has shared"}.
            </li>
          )}
        </ul>
      )}
      {mode === "open" && old.length > 0 && (
        <section id="old-projects">
          <h2>From an earlier version of Strand</h2>
          <p>
            This version can't open these projects, because it stores projects differently. Nothing in
            them has been changed. To keep working on one, use the earlier version of Strand.
          </p>
          <ul className="recent">
            {old.map((p) => (
              <li key={p.path}>
                {p.name}
                <small>{p.path}</small>
              </li>
            ))}
          </ul>
        </section>
      )}
      {mode === "restore" && !home.can_share && (
        <ul className="recent">
          {home.backups.map((b) => (
            <li key={b}>
              <button disabled={busy} onClick={() => go(() => api.restoreBackup(b))}>{b}</button>
            </li>
          ))}
          {home.backups.length === 0 && (
            <li className="hint">
              No backups yet. In the Files app, put a backup in On My iPad, Strand, and it appears here.
            </li>
          )}
        </ul>
      )}
      {(mode === "new" || mode === "join" || (mode === "restore" && home.can_share)) && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {mode === "join" && (
            <PathField
              id="join-folder"
              label="Shared folder"
              hint="The folder a colleague shared with you, as OneDrive or Nextcloud shows it on this computer. Wait until it has finished arriving."
              choose="folder"
              value={folder}
              onChange={setFolder}
            />
          )}
          {mode === "restore" && (
            <PathField id="restore-path" label="Backup file" choose="backup" value={backup} onChange={setBackup} />
          )}
          {mode === "new" && (
            <>
              <label className="field">
                Project name
                <input value={name} onChange={(e) => setName(e.target.value)} required />
              </label>
              <label className="field">
                Your name, as colleagues will see it
                <input value={coder} onChange={(e) => setCoder(e.target.value)} required />
              </label>
              <small>Strand keeps the project on this device. You choose later whether to share it.</small>
            </>
          )}
          <button className="primary" disabled={busy}>
            {busy ? "Working…" : { new: "Create project", join: "Join project", restore: "Restore project" }[mode]}
          </button>
        </form>
      )}
      {removing && (
        <Dialog title={`Remove “${removing.name}” from this device?`} onClose={() => setRemoving(null)}>
          <p className={only ? "warning" : undefined}>
            {!removing.has_folder
              ? "This project was never shared, so this is the only copy. It will be lost for good unless you have a backup."
              : only
                ? "It holds private memos or work you haven't shared. That will be lost for good unless you have a backup."
                : "Your work is safe in the shared folder, and you can join the project again."}
            {" "}Original files you imported here will be deleted.
          </p>
          <div className="actions">
            <button onClick={() => setRemoving(null)}>Keep it</button>
            <button
              className="danger"
              onClick={async () => {
                await run(() => api.removeProject(removing.path));
                setRemoving(null);
                props.onChanged();
              }}
            >
              Remove project
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

export function Join(props: { snap: Snapshot; run: Run; onJoin: (snap: Snapshot) => void }) {
  const [name, setName] = useState("");
  const join = async (work: () => Promise<Snapshot>) => {
    const snap = await props.run(work);
    if (snap) props.onJoin(snap);
  };
  return (
    <div className="welcome">
      <h1>{props.snap.name}</h1>
      <p>Who are you in this project? Your coding is kept separate from everyone else's.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void join(() => api.joinAsNew(name));
        }}
      >
        <label className="field">
          I'm new here. My name is
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <button className="primary">Join</button>
      </form>
      <section>
        <h2>I already work on this project, on another computer</h2>
        <ul className="recent">
          {props.snap.coders.map((c) => (
            <li key={c.id}>
              <button onClick={() => join(() => api.joinAsExisting(c.id))}>I'm {c.name}</button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
