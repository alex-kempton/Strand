import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { findAll } from "./align";
import type { Run } from "./App";
import { api, problem, type Snapshot } from "./api";
import { EXTRACTOR, readPdf, type Read } from "./pdf";
import { dress, PdfPages, usePdf, type Layer } from "./PdfPages";
import { Dialog } from "./ui";

/** Look at a PDF, and check it for names, before it is added. */
export function Importer(props: {
  file: File;
  run: Run;
  onCancel: () => void;
  onAdded: (id: string, snap: Snapshot) => void;
}) {
  const { file, run } = props;
  const [read, setRead] = useState<Read | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [title, setTitle] = useState(file.name.replace(/\.pdf$/i, ""));
  const [find, setFind] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const view = useRef<HTMLElement>(null);

  const { pdf, error } = usePdf(async () => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    // PDFs may have a few stray bytes before their header.
    if (!new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF-")) {
      throw new Error("Strand only takes PDFs. Save this file as a PDF first, then add that.");
    }
    await api.holdPdf(bytes);
    return bytes;
  }, [file]);

  useEffect(() => {
    if (!pdf) return;
    let current = true;
    readPdf(pdf).then(
      (r) => current && setRead(r),
      (e) => current && setFailed(problem(e)),
    );
    return () => {
      current = false;
    };
  }, [pdf]);

  const blank = read ? read.shown.filter((t) => !t.trim()).length : 0;
  const usable = read !== null && read.pages.some((p) => p.trim());
  const found = useMemo(() => {
    if (!read || !find.trim()) return null;
    const pages = read.shown.flatMap((text, i) => {
      const times = findAll(text, find).length;
      return times ? [{ page: i + 1, times }] : [];
    });
    const hidden = [`Title above: ${title}`, ...read.hidden];
    return { pages, hidden: hidden.filter((h) => findAll(h.slice(h.indexOf(": ")), find).length) };
  }, [read, find, title]);
  const paint = useCallback(
    (layer: Layer) =>
      dress(
        layer,
        findAll(layer.shown, find).map((f) => ({ ...f, at: f.start, items: [] })),
        () => "found",
        () => Object.assign(document.createElement("mark"), { className: "found" }),
      ),
    [find],
  );

  const left = [...new Set(read?.removed.filter((r) => /\p{L}/u.test(r)))].slice(0, 2);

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
          id="add-source"
          disabled={!usable || !title.trim()}
          onClick={() => setConfirming(true)}
        >
          Add source…
        </button>
      </header>
      <div className="checks">
        {(error ?? failed) ? (
          <p className="error" role="alert">{error ?? failed}</p>
        ) : !read ? (
          <p role="status">Reading the PDF…</p>
        ) : !usable ? (
          <p className="warning" role="status">
            This PDF has no text that can be selected. It is probably a scan. Run text recognition (OCR)
            on it first, for example in your scanning app, and then add the result.
          </p>
        ) : (
          <>
            <p className="warning">
              Colleagues get this file itself, with everything in it. Strand can't take names out of a
              PDF, so do that first, in the document it was made from. Black boxes drawn over words often leave the
              words underneath.
            </p>
            <div className="find">
              <input
                id="find-name"
                type="search"
                aria-label="Check for a name"
                placeholder="Check for a name"
                value={find}
                onChange={(e) => setFind(e.target.value)}
              />
              <div role="status" id="found">
                {!found ? (
                  "Look for each name, place or other detail that should be gone."
                ) : found.pages.length + found.hidden.length === 0 ? (
                  <>Not found in the text. Pictures and handwriting aren't searched.</>
                ) : (
                  <>
                    {found.pages.length > 0 && "Found on page "}
                    {found.pages.slice(0, 20).map(({ page, times }) => (
                      <button
                        key={page}
                        onClick={() =>
                          view.current?.querySelector(`[data-page="${page}"]`)?.scrollIntoView({ block: "start" })
                        }
                      >
                        {page}
                        {times > 1 && ` (${times}×)`}
                      </button>
                    ))}
                    {found.pages.length > 20 && ` and ${found.pages.length - 20} more`}
                    {found.hidden.map((h, i) => (
                      <p key={i}>{h}</p>
                    ))}
                  </>
                )}
              </div>
            </div>
            {read.hidden.length > 0 && (
              <details>
                <summary>This file also holds details that aren't on its pages ({read.hidden.length})</summary>
                <ul>
                  {read.hidden.map((h, i) => (
                    <li key={i}>{h}</li>
                  ))}
                </ul>
              </details>
            )}
            {blank > 0 && (
              <p>
                {blank} of {read.shown.length} pages have no text. If they are scans, their words can't be coded.
              </p>
            )}
            {left.length > 0 && (
              <p>
                Headers, footers and page numbers, such as {left.map((l) => `“${l}”`).join(" and ")}, stay
                on the page but can't be coded, so that they don't end up in quotes.
              </p>
            )}
          </>
        )}
      </div>
      <article className="paper" ref={view}>{pdf && <PdfPages pdf={pdf} paint={paint} />}</article>
      {confirming && read && (
        <Dialog title="Add this PDF?" onClose={() => setConfirming(false)}>
          <p>
            Once you share, everyone in the project gets this file as it is now, and it can't be taken back
            or replaced. Until then, you can still remove it.
          </p>
          <p>Are all names and other identifying details gone, or are you allowed to share them?</p>
          <div className="actions">
            <button onClick={() => setConfirming(false)}>Keep checking</button>
            <button
              className="primary"
              id="add-now"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const added = await run(() => api.addSource({ title, pages: read.pages, extractor: EXTRACTOR }));
                setBusy(false);
                setConfirming(false);
                if (added) props.onAdded(...added);
              }}
            >
              Add it
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
