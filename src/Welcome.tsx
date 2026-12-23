import { open } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import type { Run } from "./App";
import { api, asFailure, type Kept, type Snapshot } from "./api";
import { approve, Dialog } from "./ui";

const RECENT = "recent-projects";

function recents(): { path: string; name: string }[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT) ?? "[]");
  } catch {
    return [];
  }
}

function remember(snap: Snapshot) {
  const rest = recents().filter((r) => r.path !== snap.path);
  const next = [{ path: snap.path, name: snap.project.name }, ...rest].slice(0, 8);
  localStorage.setItem(RECENT, JSON.stringify(next));
}

export function FolderField(props: {
  label: string;
  value: string;
  onChange: (path: string) => void;
}) {
  return (
    <label className="field">
      {props.label}
      <span className="row">
        <input value={props.value} onChange={(e) => props.onChange(e.target.value)} required />
        <button
          type="button"
          onClick={async () => {
            const path = await open({ directory: true });
            if (typeof path === "string") props.onChange(path);
          }}
        >
          Browse…
        </button>
      </span>
    </label>
  );
}

export function Welcome(props: {
  run: Run;
  /** Projects Strand keeps itself, or `null` where people choose folders. */
  kept: Kept[] | null;
  onKeptChanged: () => void;
  onOpen: (snap: Snapshot) => void;
}) {
  const { run, kept, onOpen } = props;
  const [removing, setRemoving] = useState<Kept | null>(null);
  const [mode, setMode] = useState<"open" | "new" | "join">("open");
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [coder, setCoder] = useState("");
  const [url, setUrl] = useState("");
  const [signIn, setSignIn] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const go = async (work: () => Promise<Snapshot>) => {
    setBusy(true);
    const snap = await run(work);
    setBusy(false);
    if (snap) {
      if (!kept) remember(snap);
      onOpen(snap);
    }
  };

  const submit = () => {
    if (mode === "open") return go(() => api.openProject(path));
    if (mode === "new") return go(() => api.createProject(path, name, coder));
    return go(async () => {
      try {
        const snap = await api.cloneProject(url, path, signIn ? { username, password } : null);
        if (snap.remote) approve(snap.project.id, snap.remote);
        return snap;
      } catch (e) {
        if (asFailure(e).kind === "auth") setSignIn(true);
        throw e;
      }
    });
  };

  return (
    <div className="welcome">
      <h1>Strand</h1>
      <p>Code texts together. Every reading is kept, and every change has a history.</p>
      <div className="tabs" role="tablist">
        {(["open", "new", "join"] as const).map((m) => (
          <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)}>
            {{ open: kept ? "My projects" : "Open", new: "New project", join: "Join a shared project" }[m]}
          </button>
        ))}
      </div>
      {kept && mode === "open" && (
        <ul className="recent">
          {kept.map((k) => (
            <li key={k.path} className="row">
              <button onClick={() => go(() => api.openProject(k.path))}>{k.name}</button>
              <button aria-label={`Remove ${k.name}`} onClick={() => setRemoving(k)}>
                Remove…
              </button>
            </li>
          ))}
          {kept.length === 0 && (
            <li className="hint">No projects yet. Start a new one, or join one that a colleague has shared.</li>
          )}
        </ul>
      )}
      {(!kept || mode !== "open") && <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {mode === "join" && (
          <label className="field">
            {kept ? "Repository address" : "Repository address or shared folder"}
            <input
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              required
            />
          </label>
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
          </>
        )}
        {!kept && (
          <FolderField
            label={mode === "open" ? "Project folder" : "Empty folder on this computer"}
            value={path}
            onChange={setPath}
          />
        )}
        {mode === "join" && signIn && (
          <SignInFields {...{ username, setUsername, password, setPassword }} />
        )}
        <button className="primary" disabled={busy}>
          {busy ? "Working…" : { open: "Open project", new: "Create project", join: "Join project" }[mode]}
        </button>
      </form>}
      {removing && (
        <Dialog title={`Remove “${removing.name}” from this iPad?`} onClose={() => setRemoving(null)}>
          <p className={removing.unshared ? "warning" : undefined}>
            {removing.unshared
              ? "It contains work that hasn't been synced. That work will be lost for good, along with the original PDFs you imported here."
              : "Your work is safe in the shared location, and you can join the project again. Original PDFs you imported here will be deleted."}
          </p>
          <div className="actions">
            <button onClick={() => setRemoving(null)}>Keep it</button>
            <button
              className="danger"
              onClick={async () => {
                await run(() => api.removeKeptProject(removing.path));
                setRemoving(null);
                props.onKeptChanged();
              }}
            >
              Remove project
            </button>
          </div>
        </Dialog>
      )}
      {!kept && mode === "open" && recents().length > 0 && (
        <section>
          <h2>Recent</h2>
          <ul className="recent">
            {recents().map((r) => (
              <li key={r.path}>
                <button onClick={() => go(() => api.openProject(r.path))}>
                  {r.name}
                  <small>{r.path}</small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function SignInFields(p: {
  username: string;
  setUsername: (v: string) => void;
  password: string;
  setPassword: (v: string) => void;
}) {
  return (
    <>
      <label className="field">
        Username
        <input autoCapitalize="off" autoCorrect="off" value={p.username} onChange={(e) => p.setUsername(e.target.value)} required />
      </label>
      <label className="field">
        Password or access token
        <input
          type="password"
          value={p.password}
          onChange={(e) => p.setPassword(e.target.value)}
          required
        />
        <small>GitHub and most university GitLab servers need an access token. It is forgotten when you close the project.</small>
      </label>
    </>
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
      <h1>{props.snap.project.name}</h1>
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
