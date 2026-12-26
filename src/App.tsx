import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, problem, type HistoryEntry, type Home, type Snapshot } from "./api";
import { BackupDialog } from "./BackupDialog";
import { CodeTree } from "./CodeTree";
import { CodeView } from "./CodeView";
import { Waiting, waiting } from "./Decisions";
import { ExplanationView, NewExplanation } from "./ExplanationView";
import { Importer } from "./Importer";
import type { Target } from "./links";
import type { Insert } from "./MemoEditor";
import { MemoView } from "./MemoView";
import { Reader } from "./Reader";
import { ShareDialog } from "./ShareDialog";
import { Resizer, SideBarToggle, useSideBar } from "./SideBar";
import { ThinkingLists } from "./ThinkingLists";
import { changes, Dialog, when } from "./ui";
import { Join, Welcome } from "./Welcome";

export type View =
  // `memo` is open beside it; `visit` makes every jump count, even to the same place.
  | { kind: "source"; id: string; at?: number; visit?: number; memo?: string }
  | { kind: "code"; id: string }
  | { kind: "memo"; id: string }
  // Without an ID, a new one.
  | { kind: "explanation"; id?: string }
  | { kind: "import"; file: File }
  | null;

/** Run something that may fail; failures are shown to the user. */
export type Run = <T>(work: () => Promise<T>) => Promise<T | undefined>;

/** How often to look for colleagues' work, besides when the window is used again. */
const LOOK_EVERY = 30_000;

export function App() {
  const [snap, showSnap] = useState<Snapshot | null>(null);
  const [view, setView] = useState<View>(null);
  const [error, setError] = useState<string | null>(null);
  const [coder, setCoder] = useState("");
  const [home, setHome] = useState<Home | null>(null);
  const list = useSideBar("list", { usual: 270, min: 180, max: 480 });
  const details = useSideBar("details", { usual: 250, min: 200, max: 560 });
  const [dialog, setDialog] = useState<"share" | "waiting" | "backup" | null>(null);
  // Asked to close the window or the project while something isn't shared or saved.
  const [closing, setClosing] = useState<{ what: "window" | "project"; unsaved: boolean } | null>(null);
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);

  const run: Run = useCallback(async (work) => {
    setError(null);
    try {
      return await work();
    } catch (e) {
      setError(problem(e));
      return undefined;
    }
  }, []);

  const latest = useRef<Snapshot | null>(null);
  /** Never goes back to an older snapshot, whichever arrives last. */
  const setSnap = useCallback((next: Snapshot) => {
    if (latest.current && latest.current.revision > next.revision) return;
    latest.current = next;
    showSnap(next);
  }, []);

  const refreshHome = useCallback(() => {
    void run(async () => setHome(await api.home()));
  }, [run]);
  useEffect(() => {
    if (!snap) refreshHome();
  }, [snap, refreshHome]);

  // Colleagues' work arrives by itself, without getting in the way.
  const path = snap?.path;
  const folder = snap?.folder;
  useEffect(() => {
    if (!path || !folder) return;
    let looking = false;
    let stopped = false;
    const look = async () => {
      if (looking) return;
      looking = true;
      try {
        // PDFs come after everything else, so look again for as long as there is news.
        for (let next; !stopped && (next = await api.receive()); ) {
          if (!stopped) setSnap(next);
        }
      } catch (e) {
        if (!stopped) setError(problem(e));
      }
      looking = false;
    };
    void look();
    const timer = setInterval(look, LOOK_EVERY);
    window.addEventListener("focus", look);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener("focus", look);
    };
  }, [path, folder, setSnap]);

  // Set by an open memo: saves what has been typed so far, and says if it could.
  const flush = useRef<(() => Promise<boolean>) | null>(null);

  const closeNow = useCallback(
    async (what: "window" | "project") => {
      if (what === "window") return getCurrentWindow().destroy();
      await run(async () => {
        await api.closeProject();
        latest.current = null;
        showSnap(null);
        setView(null);
        setCoder("");
        setClosing(null);
      });
    },
    [run],
  );
  /** Close, unless there is something to mention first. */
  const close = useCallback(
    async (what: "window" | "project") => {
      const unsaved = (await flush.current?.()) === false;
      const now = latest.current;
      if (unsaved || (now?.folder && now.unshared > 0)) setClosing({ what, unsaved });
      else await closeNow(what);
    },
    [closeNow],
  );
  useEffect(() => {
    const listening = getCurrentWindow().onCloseRequested((e) => {
      e.preventDefault();
      void close("window");
    });
    return () => void listening.then((stop) => stop());
  }, [close]);

  // Set by an open memo: puts a quote where the user is writing.
  const insert = useRef<Insert | null>(null);

  /** Show something, and on narrow screens get the list out of the way. */
  const go = (next: View) => {
    setView(next);
    const beside = next?.kind === "source" && next.memo !== undefined;
    if (window.innerWidth <= (beside ? 1300 : 1000)) list.tuck();
  };

  // A memo open beside a source stays there until it is closed.
  const beside = view?.kind === "source" ? view.memo : undefined;
  const openSource = (id: string, at?: number, memo = beside) =>
    go({ kind: "source", id, at, visit: Date.now(), memo });
  const openExplanation = (id: string) => go({ kind: "explanation", id });
  /** Show someone's passage, also if only someone else's work was being shown. */
  const openPassage = (source: string, at: number, by: string, memo = beside) => {
    if (coder && coder !== by) setCoder("");
    openSource(source, at, memo);
  };
  const openMemo = (id: string) =>
    go(view?.kind === "source" && view.memo ? { ...view, memo: id } : { kind: "memo", id });
  const openBeside = (id: string) =>
    go(view?.kind === "source" ? { ...view, memo: id } : { kind: "memo", id });
  /** From a memo, sources open beside it. */
  const follow = (from: string) => (target: Target) => {
    if (target.kind === "passage") openSource(target.id, target.start, from);
    else if (target.kind === "source") openSource(target.id, undefined, from);
    else if (target.kind === "memo") openMemo(target.id);
    else if (target.kind === "explanation") openExplanation(target.id);
    else if (target.kind === "puzzle") {
      const puzzle = snap?.puzzles.find((p) => p.id === target.id);
      if (puzzle) openPassage(puzzle.source, puzzle.start, puzzle.coder, from);
    } else go({ kind: "code", id: target.id });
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

  if (!home) return <>{alert}</>;
  if (!snap) {
    return (
      <>
        {alert}
        <Welcome run={run} home={home} onChanged={refreshHome} onOpen={setSnap} />
      </>
    );
  }
  if (!snap.me) return <>{alert}<Join snap={snap} run={run} onJoin={setSnap} /></>;

  // Ignore a view whose item has gone (for example because a colleague deleted it).
  const source = view?.kind === "source" && snap.sources.find((s) => s.id === view.id);
  const code = view?.kind === "code" && snap.codes.find((c) => c.id === view.id);
  const explanation = view?.kind === "explanation" && snap.explanations.find((e) => e.id === view.id);
  const writing = view?.kind === "explanation" && view.id === undefined;
  const memoId = view?.kind === "memo" ? view.id : beside;
  const memo = memoId !== undefined && snap.memos.find((m) => m.id === memoId);
  const split = Boolean(source && memo);
  const codings = coder ? snap.codings.filter((c) => c.coder === coder) : snap.codings;
  const readings = coder ? snap.readings.filter((r) => r.coder === coder) : snap.readings;
  const evidence = coder ? snap.evidence.filter((e) => e.coder === coder) : snap.evidence;
  const puzzles = coder ? snap.puzzles.filter((p) => p.coder === coder) : snap.puzzles;

  if (view?.kind === "import") {
    return (
      <>
        {alert}
        <Importer
          file={view.file}
          run={run}
          onCancel={() => setView(null)}
          onAdded={(id, next) => {
            setSnap(next);
            setView({ kind: "source", id });
          }}
        />
      </>
    );
  }

  return (
    <div className={list.open ? "app" : "app list-closed"} style={list.style}>
      {alert}
      <header>
        <SideBarToggle side="left" what="list" controls="project-list" open={list.open} onToggle={list.setOpen} />
        <strong className="project-name">{snap.name}</strong>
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
        {waiting(snap) > 0 && (
          <button id="waiting" onClick={() => setDialog("waiting")}>
            To decide<span className="count">{waiting(snap)}</span>
          </button>
        )}
        <button
          onClick={() =>
            run(async () => {
              await flush.current?.();
              setHistory(await api.history(null));
            })
          }
        >
          History
        </button>
        <button
          onClick={async () => {
            await flush.current?.();
            setDialog("backup");
          }}
        >
          Back up…
        </button>
        <button onClick={() => close("project")}>Close project</button>
        {home.can_share && (
          <button
            className="primary"
            id="share"
            onClick={async () => {
              await flush.current?.();
              setDialog("share");
            }}
          >
            Share
            {snap.folder && snap.unshared > 0 && (
              <span className="count" title={`${changes(snap.unshared)} not shared yet`}>
                {snap.unshared}
              </span>
            )}
            {snap.messages.length > 0 && (
              <span className="count attention" title={snap.messages.join("\n")}>
                !
              </span>
            )}
          </button>
        )}
      </header>

      <nav aria-label="Project" id="project-list" hidden={!list.open}>
        <section>
          <div className="section-head">
            <h2>Sources</h2>
            <label className="file-button plus" title="Add a source">
              +
              <input
                type="file"
                aria-label="Add a source: a PDF"
                accept=".pdf,application/pdf"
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
            <p className="hint">Add a PDF with text that can be selected. Take out names first.</p>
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
        <ThinkingLists
          snap={snap}
          current={explanation ? explanation.id : null}
          onAdd={() => go({ kind: "explanation" })}
          onOpen={openExplanation}
          onOpenPuzzle={(p) => openPassage(p.source, p.start, p.coder)}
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
                  {snap.private.includes(m.id) && <span className="tag">private</span>}
                </button>
              </li>
            ))}
          </ul>
          {snap.memos.length === 0 && <p className="hint">Notes on your thinking, to share or to keep private.</p>}
        </section>
      </nav>
      {list.open && <Resizer side="left" label="Width of the list" {...list.resizer} />}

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
              {!split && (
                <SideBarToggle
                  side="right"
                  what="details"
                  controls="passage-details"
                  open={details.open}
                  onToggle={details.setOpen}
                />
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
              evidence={evidence.filter((e) => e.source === source.id)}
              puzzles={puzzles.filter((p) => p.source === source.id)}
              run={run}
              details={details}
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
              onOpenExplanation={openExplanation}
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
        {explanation && (
          <ExplanationView
            key={explanation.id}
            explanation={explanation}
            snap={snap}
            run={run}
            onSnap={setSnap}
            onDeleted={() => setView(null)}
            onOpen={openExplanation}
            onOpenPassage={openPassage}
            onOpenMemo={openMemo}
          />
        )}
        {writing && (
          <div className="code-view">
            <NewExplanation
              snap={snap}
              run={run}
              onCancel={() => setView(null)}
              onAdded={(id, next) => {
                setSnap(next);
                openExplanation(id);
              }}
            />
          </div>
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
        {!source && !code && !memo && !explanation && !writing && (
          <p className="empty">Choose a source to read, a code to see what it gathers, or a memo to write in.</p>
        )}
      </main>

      {dialog === "share" && <ShareDialog snap={snap} onSnap={setSnap} onClose={() => setDialog(null)} />}
      {dialog === "backup" && (
        <BackupDialog snap={snap} choosePlace={home.can_share} onClose={() => setDialog(null)} />
      )}
      {dialog === "waiting" && (
        <Waiting
          snap={snap}
          onSnap={setSnap}
          onOpenCode={(id) => {
            setDialog(null);
            go({ kind: "code", id });
          }}
          onOpenMemo={(id) => {
            setDialog(null);
            openMemo(id);
          }}
          onOpenExplanation={(id) => {
            setDialog(null);
            openExplanation(id);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {closing && (
        <Dialog
          title={closing.unsaved ? "Your memo couldn't be saved" : "Close without sharing?"}
          onClose={() => setClosing(null)}
        >
          <p>
            {closing.unsaved
              ? "If you close now, what you typed last is lost. Copy it somewhere else first."
              : `${changes(snap.unshared)} not shared yet. They are safe on this computer, but your colleagues can't see them.`}
          </p>
          <div className="actions">
            <button onClick={() => setClosing(null)}>Cancel</button>
            <button id="close-anyway" onClick={() => closeNow(closing.what)}>
              Close anyway
            </button>
            {!closing.unsaved && home.can_share && (
              <button
                className="primary"
                onClick={() => {
                  setClosing(null);
                  setDialog("share");
                }}
              >
                Share…
              </button>
            )}
          </div>
        </Dialog>
      )}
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
            {e.author}, {when(e.at)}
          </small>
        </li>
      ))}
    </ol>
  );
}
