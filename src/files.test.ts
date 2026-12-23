import { expect, test } from "vitest";
import { readFile } from "./files";

const bytes = (s: string) => new TextEncoder().encode(s);

test("files are recognised by content, not name", () => {
  expect(readFile(bytes("%PDF-1.7 ..."))).toEqual({ kind: "pdf" });
  expect(readFile(bytes("Café 😀"))).toEqual({ kind: "text", text: "Café 😀", encoding: "utf-8" });
});

test("older encodings are understood", () => {
  expect(readFile(new Uint8Array([0x43, 0x61, 0x66, 0xe9]))).toMatchObject({ text: "Café", encoding: "windows-1252" });
  expect(readFile(new Uint8Array([0xff, 0xfe, 0x48, 0, 0x69, 0]))).toMatchObject({ text: "Hi", encoding: "utf-16le" });
});

test("other kinds of file are explained, not garbled", () => {
  expect(readFile(bytes("PK\x03\x04..."))).toMatchObject({ kind: "unsupported", why: expect.stringContaining("Word") });
  expect(readFile(bytes("{\\rtf1 hi}"))).toMatchObject({ kind: "unsupported" });
  expect(readFile(new Uint8Array([1, 0, 2]))).toMatchObject({ kind: "unsupported" });
});

test("an empty file is just empty text", () => {
  expect(readFile(new Uint8Array())).toMatchObject({ kind: "text", text: "" });
});
