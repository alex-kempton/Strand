import { useEffect, useRef, useState } from "react";
import type { Run } from "./App";
import { api, type Snapshot } from "./api";
import { joinLines, removeRepeated, replaceAll } from "./cleanup";
import { readFile } from "./files";
import { EXTRACTOR, extractPages, openPdf, renderPage, type PDFDocumentProxy } from "./pdf";
import { Dialog } from "./ui";

export function Importer(props: {
  file: File;
  run: Run;
  onCancel: () => void;
  onFrozen: (id: string, snap: Snapshot) => void;
}) {
  const { file, run } = props;
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [extractor, setExtractor] = useState(EXTRACTOR);
  const [pages, setPages] = useState<string[]>([]);
  const [undo, setUndo] = useState<string[][]>([]);
  const [page, setPage] = useState(0);
  const [title, setTitle] = useState(file.name.replace(/\.[a-z0-9]{1,8}$/i, ""));
  const [find, setFind] = useState("");
  const [replacement, setReplacement] = useState("");
  const [note, setNote] = useState("Reading the file…");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    let opened: PDFDocumentProxy | undefined;
    void run(async () => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const read = readFile(bytes);
      if (read.kind === "unsupported") {
        setNote(read.why);
        return;
      }
      if (read.kind === "text") {
        await api.holdOriginal(bytes);
        if (!current) return;
        setExtractor(`text file (${read.encoding})`);
        setPages([read.text.replace(/\r\n?/g, "\n")]);
        setNote(
          !read.text.trim()
            ? "This file is empty."
            : read.encoding === "windows-1252"
              ? "This is an older kind of text file. Check that accented letters look right."
              : "Check the text, and replace any names, before you freeze it.",
        );
        return;
      }
      try {
        opened = await openPdf(bytes);
      } catch (e) {
        if (current) setNote("This PDF could not be read.");
        throw e;
      }
      const text = await extractPages(opened);
      if (!current) return;
      await api.holdOriginal(bytes);
      setPdf(opened);
      setPages(text);
      const blank = text.filter((t) => !t.trim()).length;
      setNote(
        blank === text.length
          ? "No text was found. This is probably a scan, which needs OCR before it can be imported."
          : blank > 0
            ? `${blank} of ${text.length} pages have no text. They may be blank, pictures or scans.`
            : "Compare the text with the PDF, then tidy it up.",
      );
    });
    return () => {
      current = false;
      void opened?.loadingTask.destroy();
    };
  }, [file, run]);

  const change = (next: string[], message: string) => {
    setUndo((u) => [...u, pages]);
    setPages(next);
    setNote(message);
  };

  const freeze = async () => {
    setBusy(true);
    const result = await run(() => api.freezeSource({ title, pages, extractor }));
    setBusy(false);
    setConfirming(false);
    if (result) props.onFrozen(...result);
  };

  return (
    <div className="importer">
      <header>
        <label className="title">
          Title
          <input id="title" value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <small>Colleagues will see the title, so leave out participants' names.</small>
        <span className="spacer" />
        <button onClick={props.onCancel}>Cancel</button>
        <button
          className="primary"
          disabled={!pages.some((p) => p.trim()) || !title.trim()}
          onClick={() => setConfirming(true)}
        >
          Freeze text…
        </button>
      </header>
      <div className="tools">
        {pdf && <button
          onClick={() => {
            const { pages: next, removed } = removeRepeated(pages);
            const shown = [...new Set(removed)].slice(0, 3).map((r) => `“${r}”`).join(", ");
            if (removed.length) change(next, `Removed ${removed.length} lines, such as ${shown}.`);
            else setNote("No repeated headers, footers or page numbers found.");
          }}
        >
          Remove headers and page numbers
        </button>}
        <button
          disabled={!pages.length}
          onClick={() => change(pages.map(joinLines), "Joined broken lines.")}
        >
          Join broken lines
        </button>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const { pages: next, count } = replaceAll(pages, find, replacement);
            if (count) change(next, `Replaced “${find}” ${count} times.`);
            else setNote(`“${find}” was not found.`);
          }}
        >
          <input
            aria-label="Find a name"
            placeholder="Find a name"
            value={find}
            onChange={(e) => setFind(e.target.value)}
            required
          />
          <input
            aria-label="Replace it with"
            placeholder="Replace with, e.g. [P1]"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
          />
          <button disabled={!pages.length}>Replace everywhere</button>
        </form>
        <button
          disabled={undo.length === 0}
          onClick={() => {
            setPages(undo.at(-1)!);
            setUndo(undo.slice(0, -1));
            setNote("Undone.");
          }}
        >
          Undo
        </button>
      </div>
      <p className="note" role="status">
        {note}
      </p>
      {pages.length > 0 && (
        <>
          <div className={pdf ? "compare" : "compare text-only"}>
            {pdf && <PageImage pdf={pdf} page={page + 1} />}
            <textarea
              key={page}
              aria-label={pdf ? `Text of page ${page + 1}` : "Text"}
              value={pages[page]}
              onFocus={() => setUndo((u) => (u.at(-1) === pages ? u : [...u, pages]))}
              onChange={(e) => setPages(pages.map((p, i) => (i === page ? e.target.value : p)))}
            />
          </div>
          {pdf && <footer>
            <button disabled={page === 0} onClick={() => setPage(page - 1)}>
              Previous page
            </button>
            <span>
              Page {page + 1} of {pages.length}
            </span>
            <button disabled={page === pages.length - 1} onClick={() => setPage(page + 1)}>
              Next page
            </button>
          </footer>}
        </>
      )}
      {confirming && (
        <Dialog title="Freeze this text?" onClose={() => setConfirming(false)}>
          <p>
            Once frozen, the text can't be edited, so that everyone's coding keeps pointing at the
            same words. Check that names and other identifying details are gone.
          </p>
          <div className="actions">
            <button onClick={() => setConfirming(false)}>Keep checking</button>
            <button className="primary" id="freeze" disabled={busy} onClick={freeze}>
              Freeze text
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function PageImage({ pdf, page }: { pdf: PDFDocumentProxy; page: number }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A fresh canvas each time: PDF.js can't draw twice on one at once.
    const canvas = document.createElement("canvas");
    let cancelled = false;
    let task: Awaited<ReturnType<typeof renderPage>> | undefined;
    box.current!.replaceChildren(canvas);
    void renderPage(pdf, page, canvas, box.current!.clientWidth - 32).then((t) => {
      task = t;
      if (cancelled) t.cancel();
      // Cancelling rejects, which is expected.
      return t.promise.catch(() => {});
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, page]);
  return <div className="page-image" ref={box} role="img" aria-label={`Page ${page} of the PDF`} />;
}
