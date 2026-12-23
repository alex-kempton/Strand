import { useCallback, useEffect, useRef, useState } from "react";
import { api, asFailure, type HistoryEntry, type Kept, type Snapshot } from "./api";
import { CodeTree } from "./CodeTree";
import { CodeView } from "./CodeView";
import { TEXT_FILES } from "./files";
import { Importer } from "./Importer";
import type { Target } from "./links";
import { MemoView } from "./MemoView";
import { Reader } from "./Reader";
import { SyncDialog } from "./SyncDialog";
import { Dialog, when } from "./ui";
import { Join, Welcome } from "./Welcome";

export type View =
  | { kind: "source"; id: string; at?: number }
  | { kind: "code"; id: string }
  | { kind: "memo"; id: string }
  | { kind: "import"; file: File }
  | null;

/** Run something that may fail; failures are shown to the user. */
export type Run = <T>(work: () => Promise<T>) => Promise<T | undefined>;

export function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [view, setView] = useState<View>(null);
  const [error, setError] = useState<string | null>(null);
  const [coder, setCoder] = useState("");
  // Undefined until we know whether this device lets people choose folders.
  const [kept, setKept] = useState<Kept[] | null | undefined>();
  const [listOpen, setListOpen] = useState(() => window.innerWidth > 1000);
  const [syncing, setSyncing] = useState(false);
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);

  const run: Run = useCallback(async (work) => {
    setError(null);
    try {
      return await work();
    } catch (e) {
      setError(asFailure(e).message);
      return undefined;
    }
  }, []);

  const refreshKept = useCallback(() => {
    void run(async () => setKept(await api.keptProjects()));
  }, [run]);
  useEffect(() => {
    if (!snap) refreshKept();
  }, [snap, refreshKept]);

  // Set by an open memo: saves what has been typed so far.
  const flush = useRef<(() => Promise<void>) | null>(null);

  /** Show something, and on narrow screens get the list out of the way. */
  const go = (next: View) => {
    setView(next);
    if (window.innerWidth <= 1000) setListOpen(false);
  };

  const follow = (target: Target) =>
    go(
      target.kind === "passage"
        ? { kind: "source", id: target.id, at: target.start }
        : { kind: target.kind, id: target.id },
    );
  const openMemo = (id: string) => go({ kind: "memo", id });

  const alert = error && (
    <div className="alert" role="alert">
      <span>{error}</span>
      <button onClick={() => setError(null)}>Dismiss</button>
    </div>
  );

  if (kept === undefined) return <>{alert}</>;
  if (!snap) {
    return (
      <>
        {alert}
        <Welcome run={run} kept={kept} onKeptChanged={refreshKept} onOpen={setSnap} />
      </>
    );
  }
  if (!snap.me) return <>{alert}<Join snap={snap} run={run} onJoin={setSnap} /></>;

  // Ignore a view whose item has gone (for example after a sync).
  const source = view?.kind === "source" && snap.sources.find((s) => s.id === view.id);
  const code = view?.kind === "code" && snap.codes.find((c) => c.id === view.id);
  const memo = view?.kind === "memo" && snap.memos.find((m) => m.id === view.id);
  const codings = coder ? snap.codings.filter((c) => c.coder === coder) : snap.codings;

  if (view?.kind === "import") {
    return (
      <>
        {alert}
        <Importer
          file={view.file}
          run={run}
          onCancel={() => setView(null)}
          onFrozen={(id, next) => {
            setSnap(next);
            setView({ kind: "source", id });
          }}
        />
      </>
    );
  }

  return (
    <div className={listOpen ? "app" : "app list-closed"}>
      {alert}
      <header>
        <button
          className="toggle"
          aria-expanded={listOpen}
          aria-controls="project-list"
          onClick={() => setListOpen(!listOpen)}
        >
          {listOpen ? "Hide list" : "Show list"}
        </button>
        <strong className="project-name">{snap.project.name}</strong>
        <label>
          Coding by{" "}
          <select value={coder} onChange={(e) => setCoder(e.target.value)}>
            <option value="">everyone</option>
            {snap.coders.map((c) => (
              <option key={c.id} value={c.id}>
                {c.id === snap.me ? `${c.name} (you)` : c.name}
              </option>
            ))}
          </select>
        </label>
        <span className="spacer" />
        <button onClick={() => run(async () => {
              await flush.current?.();
              setHistory(await api.history(null));
            })}>History</button>
        <button
          onClick={() =>
            run(async () => {
              await flush.current?.();
              await api.closeProject();
              setSnap(null);
              setView(null);
              setCoder("");
            })
          }
        >
          Close project
        </button>
        <button className="primary" id="sync"
          onClick={async () => {
            await flush.current?.();
            setSyncing(true);
          }}>
          Sync
          {snap.unsynced > 0 && snap.remote && <span className="count">{snap.unsynced}</span>}
        </button>
      </header>

      <nav aria-label="Project" id="project-list" hidden={!listOpen}>
        <section>
          <div className="section-head">
            <h2>Sources</h2>
            <label className="file-button plus" title="Add a source">
              +
              <input
                type="file"
                aria-label="Add a source: a PDF or text file"
                accept={`.pdf,application/pdf,${TEXT_FILES}`}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) go({ kind: "import", file });
                }}
              />
            </label>
          </div>
          <ul className="sources">
            {snap.sources.map((s) => (
              <li key={s.id}>
                <button
                  aria-current={source && source.id === s.id ? "true" : undefined}
                  onClick={() => go({ kind: "source", id: s.id })}
                >
                  <span className="label">{s.title}</span>
                  <span className="tally">{codings.filter((c) => c.source === s.id).length}</span>
                </button>
              </li>
            ))}
          </ul>
          {snap.sources.length === 0 && (
            <p className="hint">Add a PDF or text file. You check the text, then freeze it.</p>
          )}
        </section>
        <CodeTree
          snap={snap}
          codings={codings}
          current={code ? code.id : null}
          run={run}
          onSnap={setSnap}
          onOpen={(id) => go({ kind: "code", id })}
        />
        <section>
          <div className="section-head">
            <h2>Memos</h2>
            <button
              className="plus"
              title="Add a memo"
              aria-label="Add a memo"
              onClick={async () => {
                const added = await run(async () => {
                  await flush.current?.();
                  return api.addMemo("Untitled memo", "");
                });
                if (added) {
                  setSnap(added[1]);
                  go({ kind: "memo", id: added[0] });
                }
              }}
            >
              +
            </button>
          </div>
          <ul className="memos">
            {snap.memos.map((m) => (
              <li key={m.id}>
                <button
                  aria-current={memo && memo.id === m.id ? "true" : undefined}
                  onClick={() => go({ kind: "memo", id: m.id })}
                >
                  <span className="label">{m.title}</span>
                </button>
              </li>
            ))}
          </ul>
          {snap.memos.length === 0 && <p className="hint">Notes on your thinking, shared and editable.</p>}
        </section>
      </nav>

      <main>
        {source ? (
          <Reader
            key={source.id}
            source={source}
            at={view?.kind === "source" ? view.at : undefined}
            snap={snap}
            codings={codings.filter((c) => c.source === source.id)}
            run={run}
            onSnap={setSnap}
            onOpenMemo={openMemo}
          />
        ) : code ? (
          <CodeView
            key={code.id}
            code={code}
            snap={snap}
            codings={codings}
            run={run}
            onSnap={setSnap}
            onDeleted={() => setView(null)}
            onOpen={(id, at) => setView({ kind: "source", id, at })}
            onOpenMemo={openMemo}
          />
        ) : memo ? (
          <MemoView
            key={memo.id}
            memo={memo}
            snap={snap}
            run={run}
            flush={flush}
            onSnap={setSnap}
            onDeleted={() => setView(null)}
            onOpen={follow}
          />
        ) : (
          <p className="empty">Choose a source to read, a code to see what it gathers, or a memo to write in.</p>
        )}
      </main>

      {syncing && <SyncDialog snap={snap} kept={kept !== null} onSnap={setSnap} onClose={() => setSyncing(false)} />}
      {history && (
        <Dialog title="Project history" onClose={() => setHistory(null)}>
          <HistoryList entries={history} />
          <div className="actions">
            <button onClick={() => setHistory(null)}>Close</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

export function HistoryList({ entries }: { entries: HistoryEntry[] }) {
  return (
    <ol className="history">
      {entries.map((e, i) => (
        <li key={i}>
          <span>{e.message}</span>
          <small>
            {e.author}, {when(e.time)}
          </small>
        </li>
      ))}
    </ol>
  );
}
