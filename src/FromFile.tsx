import type { Run } from "./App";
import { readFile, TEXT_FILES } from "./files";

/** Begin with something that was written elsewhere. */
export function FromFile(props: { run: Run; onText: (text: string) => void }) {
  return (
    <label className="file-button">
      Start from a text file…
      <input
        type="file"
        accept={TEXT_FILES}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          void props.run(async () => {
            const read = readFile(new Uint8Array(await file.arrayBuffer()));
            if (read.kind === "pdf") throw new Error("This takes text only. Add PDFs as sources.");
            if (read.kind === "unsupported") throw new Error(read.why);
            props.onText(read.text.replace(/\r\n?/g, "\n"));
          });
        }}
      />
    </label>
  );
}
