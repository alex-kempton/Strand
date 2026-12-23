import { useCallback, useEffect, useRef, useState } from "react";
import { api, asFailure, type HistoryEntry, type Kept, type Snapshot } from "./api";
import { CodeTree } from "./CodeTree";
import { CodeView } from "./CodeView";
import { TEXT_FILES } from "./files";
import { Importer } from "./Importer";
import type { Target } from "./links";
import type { Insert } from "./MemoEditor";
import { MemoView } from "./MemoView";
import { Reader } from "./Reader";
import { SyncDialog } from "./SyncDialog";
import { Dialog, when } from "./ui";
import { Join, Welcome } from "./Welcome";

export type View =
  // `memo` is open beside it; `visit` makes every jump count, even to the same place.
  | { kind: "source"; id: string; at?: number; visit?: number; memo?: string }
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

  // Set by an open memo: puts a quote where the user is writing.
  const insert = useRef<Insert | null>(null);

  /** Show something, and on narrow screens get the list out of the way. */
  const go = (next: View) => {
    setView(next);
    const beside = next?.kind === "source" && next.memo !== undefined;
    if (window.innerWidth <= (beside ? 1300 : 1000)) setListOpen(false);
  };

  // A memo open beside a source stays there until it is closed.
  const beside = view?.kind === "source" ? view.memo : undefined;
  const openSource = (id: string, at?: number, memo = beside) =>
    go({ kind: "source", id, at, visit: Date.now(), memo });
  const openMemo = (id: string) =>
    go(view?.kind === "source" && view.memo ? { ...view, memo: id } : { kind: "memo", id });
  const openBeside = (id: string) =>
    go(view?.kind === "source" ? { ...view, memo: id } : { kind: "memo", id });
  /** From a memo, sources open beside it. */
  const follow = (from: string) => (target: Target) => {
    if (target.kind === "passage") openSource(target.id, target.start, from);
    else if (target.kind === "source") openSource(target.id, undefined, from);
    else if (target.kind === "memo") openMemo(target.id);
    else go({ kind: "code", id: target.id });
  };
  const addMemo = async (open: (id: string) => void) => {
    const added = await run(async () => {
      await flush.current?.();
      return api.addMemo("Untitled memo", "");
    });
    if (added) {
      setSnap(added[1]);
      open(added[0]);
    }
  };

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
  const memoId = view?.kind === "memo" ? view.id : beside;
  const memo = memoId !== undefined && snap.memos.find((m) => m.id === memoId);
  const split = Boolean(source && memo);
  const codings = coder ? snap.codings.filter((c) => c.coder === coder) : snap.codings;
  const readings = coder ? snap.readings.filter((r) => r.coder === coder) : snap.readings;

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
          Work by{" "}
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
                  onClick={() => openSource(s.id)}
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
              onClick={() => addMemo(openMemo)}
            >
              +
            </button>
          </div>
          <ul className="memos">
            {snap.memos.map((m) => (
              <li key={m.id}>
                <button
                  aria-current={memo && memo.id === m.id ? "true" : undefined}
                  onClick={() => openMemo(m.id)}
                >
                  <span className="label">{m.title}</span>
                </button>
              </li>
            ))}
          </ul>
          {snap.memos.length === 0 && <p className="hint">Notes on your thinking, shared and editable.</p>}
        </section>
      </nav>

      <main className={split ? "split" : undefined}>
        {source && (
          <div className="pane" key="source">
            <div className="pane-head">
              {split ? (
                <button
                  id="close-source"
                  onClick={() => memo && setView({ kind: "memo", id: memo.id })}
                >
                  Close source
                </button>
              ) : (
                <select
                  id="write-beside"
                  aria-label="Write alongside this source"
                  value=""
                  onChange={(e) =>
                    e.target.value === "new" ? void addMemo(openBeside) : openBeside(e.target.value)
                  }
                >
                  <option value="" disabled>
                    Write alongside…
                  </option>
                  <option value="new">New memo</option>
                  {snap.memos.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.title}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <Reader
              key={source.id}
              source={source}
              at={view?.kind === "source" ? view.at : undefined}
              visit={view?.kind === "source" ? view.visit : undefined}
              snap={snap}
              codings={codings.filter((c) => c.source === source.id)}
              readings={readings.filter((r) => r.source === source.id)}
              run={run}
              quoteBeside={
                split
                  ? async (block, focus) => {
                      insert.current?.(block, focus);
                      await flush.current?.();
                    }
                  : undefined
              }
              onSnap={setSnap}
              onOpenMemo={openBeside}
            />
          </div>
        )}
        {code && (
          <CodeView
            key={code.id}
            code={code}
            snap={snap}
            codings={codings}
            run={run}
            onSnap={setSnap}
            onDeleted={() => setView(null)}
            onOpen={(id, at) => openSource(id, at)}
            onOpenMemo={openMemo}
          />
        )}
        {memo && (
          <div className="pane" key="memo">
            {split && (
              <div className="pane-head">
                <button
                  id="close-memo"
                  onClick={() => source && setView({ kind: "source", id: source.id })}
                >
                  Close memo
                </button>
              </div>
            )}
            <MemoView
              key={memo.id}
              memo={memo}
              snap={snap}
              run={run}
              flush={flush}
              insert={insert}
              onSnap={setSnap}
              onDeleted={() => setView(source ? { kind: "source", id: source.id } : null)}
              onOpen={follow(memo.id)}
            />
          </div>
        )}
        {!source && !code && !memo && (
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
