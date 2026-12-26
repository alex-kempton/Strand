import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, problem, type HistoryEntry, type Home, type Order, type Snapshot } from "./api";
import { BackupDialog } from "./BackupDialog";
import { CodeTree } from "./CodeTree";
import { CodeView } from "./CodeView";
import { Waiting, waiting } from "./Decisions";
import { Importer } from "./Importer";
import { InterpretationView, NewInterpretation } from "./InterpretationView";
import type { Target } from "./links";
import { FieldNotes, Interpretations } from "./Lists";
import { NoteView } from "./NoteView";
import { Reader } from "./Reader";
import { ShareDialog } from "./ShareDialog";
import { Resizer, SideBarToggle, useSideBar } from "./SideBar";
import type { Insert } from "./TextEditor";
import { changes, Dialog, today, when } from "./ui";
import { Join, Welcome } from "./Welcome";

export type View =
  // `beside` is the interpretation open beside it; `visit` makes every jump count, even to the same place.
  | { kind: "source"; id: string; at?: number; visit?: number; beside?: string }
  | { kind: "code"; id: string }
  | { kind: "interpretation"; id: string }
  | { kind: "new"; order: Order }
  // A field note being written.
  | { kind: "note"; id: string }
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

  // Set by an open text: saves what has been typed so far, and says if it could.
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

  // Set by an open text: puts a quote where the user is writing.
  const insert = useRef<Insert | null>(null);

  /** Show something, and on narrow screens get the list out of the way. */
  const go = (next: View) => {
    setView(next);
    const both = next?.kind === "source" && next.beside !== undefined;
    if (window.innerWidth <= (both ? 1300 : 1000)) list.tuck();
  };

  // What is open beside a source stays there until it is closed.
  const beside = view?.kind === "source" ? view.beside : undefined;
  const openSource = (id: string, at?: number, by = beside) =>
    go({ kind: "source", id, at, visit: Date.now(), beside: by });
  /** Show someone's passage, also if only someone else's work was being shown. */
  const openPassage = (from: string) => (source: string, at: number, by: string) => {
    if (coder && coder !== by) setCoder("");
    openSource(source, at, from);
  };
  const openInterpretation = (id: string) =>
    go(view?.kind === "source" && view.beside ? { ...view, beside: id } : { kind: "interpretation", id });
  const openBeside = (id: string) =>
    go(view?.kind === "source" ? { ...view, beside: id } : { kind: "interpretation", id });
  /** From an interpretation, sources open beside it. */
  const follow = (from: string) => (target: Target) => {
    if (target.kind === "passage") openSource(target.id, target.start, from);
    else if (target.kind === "source") openSource(target.id, undefined, from);
    else if (target.kind === "interpretation") openInterpretation(target.id);
    else go({ kind: "code", id: target.id });
  };
  const writeBeside = async (order: Order) => {
    const added = await run(async () => {
      await flush.current?.();
      return api.addInterpretation(order, "Untitled", "", false, null);
    });
    if (added) {
      setSnap(added[1]);
      openBeside(added[0]);
    }
  };
  const addNote = async () => {
    const added = await run(async () => {
      await flush.current?.();
      const empty = snap?.drafts.find((d) => !(d.title + d.place + d.text).trim());
      if (empty) return [empty.id, null] as const;
      return api.addNote({ title: "", date: today(), place: "", text: "" });
    });
    if (added) {
      if (added[1]) setSnap(added[1]);
      go({ kind: "note", id: added[0] });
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
  const note = view?.kind === "note" && snap.drafts.find((d) => d.id === view.id);
  const writing = view?.kind === "interpretation" ? view.id : beside;
  const interpretation = writing !== undefined && snap.interpretations.find((i) => i.id === writing);
  const split = Boolean(source && interpretation);
  const codings = coder ? snap.codings.filter((c) => c.coder === coder) : snap.codings;
  const evidence = coder ? snap.evidence.filter((e) => e.coder === coder) : snap.evidence;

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
            {snap.sources.filter((s) => !s.note).map((s) => (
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
          {snap.sources.every((s) => s.note) && (
            <p className="hint">Add a PDF with text that can be selected. Take out names first.</p>
          )}
        </section>
        <FieldNotes
          snap={snap}
          current={(note && note.id) || (source && source.id) || null}
          onAdd={addNote}
          onOpenDraft={(id) => go({ kind: "note", id })}
          onOpenSource={(id) => openSource(id)}
        />
        <Interpretations
          snap={snap}
          current={interpretation ? interpretation.id : null}
          onAdd={(order) => go({ kind: "new", order })}
          onOpen={openInterpretation}
        />
        <CodeTree
          snap={snap}
          codings={codings}
          current={code ? code.id : null}
          run={run}
          onSnap={setSnap}
          onOpen={(id) => go({ kind: "code", id })}
        />
      </nav>
      {list.open && <Resizer side="left" label="Width of the list" {...list.resizer} />}

      <main className={split ? "split" : undefined}>
        {source && (
          <div className="pane" key="source">
            <div className="pane-head">
              {split ? (
                <button
                  id="close-source"
                  onClick={() => interpretation && setView({ kind: "interpretation", id: interpretation.id })}
                >
                  Close source
                </button>
              ) : (
                <select
                  id="write-beside"
                  aria-label="Write alongside this source"
                  value=""
                  onChange={({ target: { value } }) =>
                    value === "first" || value === "second" ? void writeBeside(value) : openBeside(value)
                  }
                >
                  <option value="" disabled>
                    Write alongside…
                  </option>
                  <option value="first">New, first order</option>
                  <option value="second">New, second order</option>
                  {snap.interpretations.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.title}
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
              evidence={evidence.filter((e) => e.source === source.id)}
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
              onOpen={openBeside}
              onReopened={(id, next) => {
                setView({ kind: "note", id });
                setSnap(next);
              }}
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
            onOpenInterpretation={openInterpretation}
          />
        )}
        {note && (
          <NoteView
            key={note.id}
            draft={note}
            flush={flush}
            shares={home.can_share}
            run={run}
            onSnap={setSnap}
            onDeleted={() => setView(null)}
            onFinished={(id) => go({ kind: "source", id })}
          />
        )}
        {view?.kind === "new" && (
          <div className="code-view">
            <NewInterpretation
              key={view.order}
              snap={snap}
              order={view.order}
              run={run}
              onCancel={() => setView(null)}
              onAdded={(id, next) => {
                setSnap(next);
                go({ kind: "interpretation", id });
              }}
            />
          </div>
        )}
        {interpretation && (
          <div className="pane" key="interpretation">
            {split && (
              <div className="pane-head">
                <button
                  id="close-writing"
                  onClick={() => source && setView({ kind: "source", id: source.id })}
                >
                  Close
                </button>
              </div>
            )}
            <InterpretationView
              key={interpretation.id}
              interpretation={interpretation}
              snap={snap}
              run={run}
              flush={flush}
              insert={insert}
              onSnap={setSnap}
              onDeleted={() => setView(source ? { kind: "source", id: source.id } : null)}
              onOpen={follow(interpretation.id)}
              onOpenPassage={openPassage(interpretation.id)}
            />
          </div>
        )}
        {!source && !code && !note && !interpretation && view?.kind !== "new" && (
          <p className="empty">Choose a source to read, or an interpretation to write in.</p>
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
          onOpenInterpretation={(id) => {
            setDialog(null);
            openInterpretation(id);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {closing && (
        <Dialog
          title={closing.unsaved ? "What you wrote couldn't be saved" : "Close without sharing?"}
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
