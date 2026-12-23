// Copy the data files PDF.js loads at run time (character maps, fonts, decoders).
import { cpSync, rmSync } from "node:fs";

rmSync("public/pdfjs", { recursive: true, force: true });
for (const dir of ["cmaps", "standard_fonts", "wasm"]) {
  cpSync(`node_modules/pdfjs-dist/${dir}`, `public/pdfjs/${dir}`, { recursive: true });
}
