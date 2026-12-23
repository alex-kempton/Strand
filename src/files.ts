/** How the bytes of a file should be read, whatever its name says. */
export type FileText =
  | { kind: "pdf" }
  | { kind: "text"; text: string; encoding: string }
  | { kind: "unsupported"; why: string };

const startsWith = (bytes: Uint8Array, start: string) =>
  bytes.length >= start.length && [...start].every((c, i) => bytes[i] === c.charCodeAt(0));

export function readFile(bytes: Uint8Array): FileText {
  // PDFs may have a few stray bytes before their header.
  if (new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF-")) {
    return { kind: "pdf" };
  }
  if (startsWith(bytes, "{\\rtf")) {
    return { kind: "unsupported", why: "This is a rich text (RTF) file. Save it as plain text first." };
  }
  if (startsWith(bytes, "PK\x03\x04") || startsWith(bytes, "\xd0\xcf\x11\xe0")) {
    return {
      kind: "unsupported",
      why: "This looks like a Word or other Office file. Save it as a PDF or plain text first.",
    };
  }
  const utf16 = startsWith(bytes, "\xff\xfe") ? "utf-16le" : startsWith(bytes, "\xfe\xff") ? "utf-16be" : null;
  if (utf16) return { kind: "text", text: new TextDecoder(utf16).decode(bytes), encoding: utf16 };
  if (bytes.includes(0)) {
    return { kind: "unsupported", why: "This doesn't look like a text file or a PDF." };
  }
  try {
    return { kind: "text", text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
    // Older Windows files. Every byte is valid, so the user is asked to check.
    return { kind: "text", text: new TextDecoder("windows-1252").decode(bytes), encoding: "windows-1252" };
  }
}

/** Offered first in file pickers; other text files can still be chosen on computers. */
export const TEXT_FILES = "text/*,.txt,.text,.md,.markdown,.csv,.tsv,.srt,.vtt,.log";
