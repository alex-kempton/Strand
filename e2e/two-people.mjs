// Drives two real copies of the app. Ana and Ben each have their own copy of the
// shared folder, and `carry` does what OneDrive or Nextcloud would. Ben has a
// narrow window and selects by touch. Cy uses the app as on an iPad, alone.
//
// Linux only: needs WebKitWebDriver (Debian/Ubuntu: webkit2gtk-driver) and a
// display (use xvfb-run on a server). Build the app first:
//   npm run tauri build -- --debug --no-bundle
// Pass a folder as the first argument to save screenshots there.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const APP = resolve("target/debug/strand");
const shots = process.argv[2];
const dir = mkdtempSync(join(tmpdir(), "strand-e2e-"));
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** An interview: three pages with a running header, page numbers and wrapped lines. */
const interview = (who) => [
  ["Interviewer: Can you tell me how it was when you", "first arrived at the clinic?", `${who}: I never felt safe there. The staff were`, "kind, but nobody ex-", "plained what would happen."],
  ["Interviewer: And later on?", `${who}: Later I met one nurse who listened. That`, "changed things. I started to trust her, and then I", "could ask questions."],
  ["Interviewer: Is there anything else?", `${who}: Only that it should not depend on luck.`],
];
function makePdf(pages, { header = "", author = "", turned = false } = {}) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>"];
  const kids = [];
  pages.forEach((lines, i) => {
    const text = (x, y, s) => `BT /F1 12 Tf ${x} ${y} Td (${s.replace(/[()\\]/g, "\\$&")}) Tj ET\n`;
    let stream = header && text(72, 760, header) + text(300, 40, String(i + 1));
    lines.forEach((line, n) => (stream += text(72, 700 - n * 16, line)));
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ${turned ? "/Rotate 90 " : ""}/Contents ${objects.length} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
    kids.push(`${objects.length} 0 R`);
  });
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`;
  objects.push(`<< /Author (${author}) >>`);
  let out = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  return out + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

class Person {
  static async start(name, port, env = {}) {
    const p = new Person();
    p.name = name;
    p.driver = spawn("WebKitWebDriver", [`--port=${port}`], {
      // Separate settings, as if on separate computers.
      env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: "true", TAURI_AUTOMATION: "true", XDG_DATA_HOME: join(dir, name, "data"), ...env },
      stdio: "ignore",
    });
    p.base = `http://127.0.0.1:${port}`;
    for (let i = 0; ; i++) {
      try {
        await fetch(`${p.base}/status`);
        break;
      } catch (e) {
        if (i > 50) throw e;
        await sleep(100);
      }
    }
    const session = await p.call("POST", "/session", {
      capabilities: { alwaysMatch: { "webkitgtk:browserOptions": { binary: APP } } },
    });
    p.base += `/session/${session.sessionId}`;
    return p;
  }
  async call(method, path, body) {
    const res = await fetch(this.base + path, { method, body: body && JSON.stringify(body) });
    const { value } = await res.json();
    if (value?.error) throw new Error(`${this.name}: ${path}: ${value.error}: ${value.message}`);
    return value;
  }
  run(script, ...args) {
    return this.call("POST", "/execute/sync", { script, args });
  }
  /** Wait for something visible matching a CSS selector and, optionally, text. */
  async find(css, text = "") {
    for (let i = 0; i < 100; i++) {
      const found = await this.run(
        `return [...document.querySelectorAll(arguments[0])].find(
           (e) => e.textContent.includes(arguments[1]) && e.getClientRects().length) ?? null`,
        css,
        text,
      );
      if (found) return found[ELEMENT];
      await sleep(100);
    }
    const page = await this.run("return document.body.innerText");
    throw new Error(`${this.name}: nothing matches ${css} "${text}". Page:\n${page}`);
  }
  async click(css, text) {
    await this.call("POST", `/element/${await this.find(css, text)}/click`, {});
  }
  async type(css, text, { clear = false, within = "" } = {}) {
    const id = await this.find(css, within);
    if (clear) await this.call("POST", `/element/${id}/clear`, {});
    await this.call("POST", `/element/${id}/value`, { text });
  }
  /** Choose from a menu, whose choices can't be seen or clicked while it is closed. */
  async choose(css, text) {
    await this.find(css);
    await this.run(
      `const menu = document.querySelector(arguments[0]);
       menu.value = [...menu.options].find((o) => o.textContent.includes(arguments[1])).value;
       menu.dispatchEvent(new Event("change", { bubbles: true }))`,
      css,
      text,
    );
  }
  field(label, text) {
    return this.run(
      `const l = [...document.querySelectorAll("label")].find((l) => l.textContent.includes(arguments[0]));
       return l.querySelector("input, textarea")`,
      label,
    ).then((e) => this.call("POST", `/element/${e[ELEMENT]}/value`, { text }));
  }
  text(css = "body") {
    return this.run("return document.querySelector(arguments[0])?.innerText ?? ''", css);
  }
  /** The first and last letter of some words on the pages, which may be on different lines. */
  static LOCATE = `const texts = [];
    if (!document.querySelector(".text")) return null;
    const walk = document.createTreeWalker(document.querySelector(".text"), NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode()); ) if (n.parentElement.closest("[data-ready] .textLayer"))
      [...n.data].forEach((c, i) => c.trim() && texts.push([n, i, c]));
    const wanted = arguments[0].replace(/\\s/g, "");
    const at = texts.map((t) => t[2]).join("").indexOf(wanted);
    if (at < 0) return null;
    const [first, last] = [texts[at], texts[at + wanted.length - 1]];`;
  async locate(script, words) {
    for (let i = 0; i < 100; i++) {
      const found = await this.run(Person.LOCATE + script, words);
      if (found) return found;
      await sleep(100);
    }
    await this.find(".text", words);
    throw new Error(`${this.name}: "${words}" isn't on the pages`);
  }
  /** Select words by dragging the real mouse pointer across them. */
  async select(words) {
    await this.locate(`first[0].parentElement.scrollIntoView({ block: "center" }); return true;`, words);
    await sleep(200);
    const box = await this.locate(
      `const box = ([n, i]) => { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); return r.getBoundingClientRect(); };
       const a = box(first), b = box(last);
       // On a page turned on its side, lines run downwards.
       if (first[0].parentElement.closest("[data-main-rotation='90']")) {
         return { x1: a.left + a.width / 2, y1: a.top + 1, x2: b.left + b.width / 2, y2: b.bottom };
       }
       return { x1: a.left + 1, y1: a.top + a.height / 2, x2: b.right, y2: b.top + b.height / 2 };`,
      words,
    );
    const move = (x, y) => ({ type: "pointerMove", duration: 50, x: Math.round(x), y: Math.round(y) });
    await this.call("POST", "/actions", {
      actions: [{
        type: "pointer", id: "mouse", parameters: { pointerType: "mouse" },
        actions: [move(box.x1, box.y1), { type: "pointerDown", button: 0 }, move(box.x2 - 1, box.y2 - 1), move(box.x2, box.y2), { type: "pointerUp", button: 0 }],
      }],
    });
  }
  /** Select as touch does: the system changes the selection, then a button. */
  async touchSelect(words) {
    await this.locate(
      `document.querySelector(".text").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
       getSelection().setBaseAndExtent(first[0], first[1], last[0], last[1] + 1);
       return true;`,
      words,
    );
    await this.click(".code-this");
  }
  /** Choose a PDF, look at it, and add it. */
  async addPdf(path) {
    await this.type(".file-button input", path);
    await this.click("#add-source:not(:disabled)");
    await this.click("#add-now");
    await this.find(".text .textLayer");
  }
  /** Open something from the list, which narrow screens hide. */
  async open(css, text) {
    await this.find(".toggle");
    if (await this.run("return document.querySelector('#project-list').hidden")) await this.click(".toggle");
    await this.click(css, text);
  }
  async code(words, name) {
    await this.select(words);
    await this.type("#pick-code", name + "\uE007");
    // Not just the selection, which is a mark as well: saving can move the list.
    await this.find("mark[data-ids]:not(.pending)", words.slice(0, 8));
  }
  /** Press keys one by one, wherever the cursor is. */
  async press(text) {
    const actions = [...text].flatMap((value) => [{ type: "keyDown", value }, { type: "keyUp", value }]);
    await this.call("POST", "/actions", { actions: [{ type: "key", id: "keys", actions }] });
  }
  /** Continue the open interpretation at its end. */
  async write(text) {
    await this.click("#writing .cm-line");
    const key = (type, value) => ({ type, value });
    await this.call("POST", "/actions", {
      actions: [{ type: "key", id: "keys", actions: [key("keyDown", "\uE009"), key("keyDown", "\uE010"), key("keyUp", "\uE010"), key("keyUp", "\uE009")] }],
    });
    await this.press(text);
  }
  /** Whether something can be seen, rather than being covered or scrolled away. */
  visible(css) {
    return this.run(
      `const e = document.querySelector(arguments[0]), r = e.getClientRects()[0];
       const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
       return e.contains(top);`,
      css,
    );
  }
  /** Press Share, and return what is said afterwards. */
  async share(note = "") {
    await this.click("#share");
    if (note) await this.type("#note", note);
    await this.click("#share-now:not(:disabled)");
    await this.find("dialog h2", "Shared");
    const said = await this.text("dialog");
    await this.click("#share-close");
    return said;
  }
  /** Look for colleagues' work now, as when returning to the window. */
  look() {
    return this.run(`window.dispatchEvent(new Event("focus"))`);
  }
  async shot(name) {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    await sleep(300);
    writeFileSync(join(shots, `${name}.png`), Buffer.from(await this.call("GET", "/screenshot"), "base64"));
  }
  async stop() {
    await this.call("DELETE", "").catch(() => {});
    this.driver.kill();
    await sleep(500);
  }
}

const people = [];
const folderOf = (p) => join(dir, `${p.name} shared`);
/** Bring files to a colleague, as OneDrive or Nextcloud would. */
async function carry(from, to) {
  cpSync(folderOf(from), folderOf(to), { recursive: true });
  await to.look();
}
/** Everything readable in the files that `p` has written or received. */
const inFolder = (p) =>
  readdirSync(folderOf(p), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), "utf8"))
    .join("\n");
const textOf = (p) =>
  p.run(`return [...document.querySelectorAll("#writing .cm-line")].map((l) => l.innerText.replace(/[\\n\\u200b]/g, "")).join("\\n")`);

try {
  const pdf = join(dir, "Interview 1.pdf");
  writeFileSync(pdf, makePdf(interview("P1"), { header: "Patient Experience Study" }), "latin1");
  // As it came from the transcriber, with names.
  const named = join(dir, "Named.pdf");
  writeFileSync(named, makePdf(interview("Maria Lopez"), { author: "M. Lopez" }), "latin1");
  const scan = join(dir, "Scan.pdf");
  writeFileSync(scan, makePdf([[]]), "latin1");
  const word = join(dir, "Letter.docx");
  writeFileSync(word, "PK\x03\x04 not a PDF", "latin1");
  const notes = join(dir, "Field notes.pdf");
  writeFileSync(notes, makePdf([["Waiting room, 9 am.", "Caf\xe9 closed. P1 waves."]], { turned: true }), "latin1");

  const [ana, ben, cy] = await Promise.all([
    Person.start("Ana", 4551),
    Person.start("Ben", 4552),
    Person.start("Cy", 4553, { STRAND_LIKE_IPAD: "1" }),
  ]);
  people.push(ana, ben, cy);
  for (const p of [ana, ben]) mkdirSync(folderOf(p));
  await ben.call("POST", "/window/rect", { x: 0, y: 0, width: 820, height: 1100 });

  // Ana makes a project and imports an interview.
  await ana.shot("1-welcome");
  await ana.click("[role=tab]", "New project");
  await ana.field("Project name", "Patient experience");
  await ana.field("Your name", "Ana");
  await ana.click("button.primary", "Create project");
  await ana.find("#share");

  // Files that can't be used are explained.
  for (const [file, why] of [[word, "only takes PDFs"], [scan, "text recognition"]]) {
    await ana.type(".file-button input", file);
    await ana.find(".checks", why);
    assert(await ana.run("return document.querySelector('#add-source').disabled"));
    await ana.click("button", "Cancel");
  }
  // She checks for names, finds some, and takes the right file instead.
  await ana.type(".file-button input", named);
  await ana.type("#find-name", "lopez");
  await ana.find("#found button", "3");
  await ana.find("#found", "Author: M. Lopez");
  await ana.find("mark.found", "Lopez");
  await ana.type("#title", "Lopez", { clear: true });
  await ana.find("#found", "Title above: Lopez");
  await ana.shot("2-import");
  await ana.click("button", "Cancel");
  await ana.type(".file-button input", pdf);
  await ana.type("#find-name", "Lopez");
  await ana.find("#found", "Not found");
  await ana.find(".checks", "Patient Experience Study");
  await ana.click("#add-source:not(:disabled)");
  await ana.click("#add-now");
  await ana.find(".text .picture canvas");

  // Headers can't be coded. Everything else can.
  await ana.select("Patient Experience Study");
  await ana.find(".toast", "can't be coded");
  await ana.click(".toast button");
  await ana.select("I never felt safe there.");
  await ana.type("#pick-code", "Safety");
  await ana.shot("3-coding");
  await ana.type("#pick-code", "\uE007");
  await ana.find("mark", "I never felt safe");
  // Larger pages keep the same words in view.
  await ana.locate(`first[0].parentElement.scrollIntoView({ block: "center" }); return true;`, "started to trust her");
  await ana.click("[aria-label=Larger]");
  await sleep(300);
  assert(await ana.locate(`const y = first[0].parentElement.getBoundingClientRect().top; return y > 60 && y < innerHeight;`, "started to trust her"));
  await ana.click("[aria-label=Smaller]");
  await ana.code("I started to trust her", "Trust");
  // A word divided over two lines is whole in what is quoted.
  await ana.code("kind, but nobody ex-plained", "Silence");
  await ana.click("mark[data-ids]", "plained");
  await ana.find("aside q", "kind, but nobody explained");

  // She shares it through a folder, after agreeing to what that means.
  await ana.click("#share");
  await ana.type("#folder", folderOf(ana));
  await ana.find("#share-now:disabled");
  await ana.find("dialog .warning", "can't be undone");
  await ana.click("#allowed");
  await ana.shot("4-share");
  await ana.click("#share-now:not(:disabled)");
  await ana.find("dialog h2", "Shared");
  await ana.click("#share-close");
  await ana.find("#share:not(:has(.count))");

  // Ben joins and reads the same passage differently.
  cpSync(folderOf(ana), folderOf(ben), { recursive: true });
  await ben.click("[role=tab]", "Join a shared project");
  await ben.type("#join-folder", folderOf(ben));
  await ben.click("button.primary", "Join project");
  await ben.find("h1", "Patient experience");
  await ben.type("form input", "Ben");
  await ben.click("button.primary", "Join");
  await ben.open(".sources button", "Interview 1");
  await ben.find("mark", "I never felt safe");
  assert(await ben.run("return document.querySelector('#project-list').hidden"));
  // Across pages, without the header in between.
  await ben.touchSelect("what would happen. Patient Experience Study 2 Interviewer: And later on?");
  await ben.click(".interpret-this");
  await ben.find("aside q", "what would happen.\nInterviewer: And later on?");
  await ben.click(".close-details");
  await ben.touchSelect("nobody ex-plained what would happen");
  await ben.shot("8-touch");
  await ben.type("#pick-code", "Being kept in the dark\uE007");
  await ben.find("mark", "nobody");
  // A trackpad or mouse works on an iPad too.
  await ben.select("felt safe there");
  await ben.type("#pick-code", "Trust\uE007");
  await ben.find("#share .count", "4");
  await ben.click("mark", "felt safe there");
  await ben.find("aside strong", "Trust");
  await ben.shot("5-overlap");

  // Both define "Trust" differently.
  await Promise.all(
    [[ana, "Relying on a person"], [ben, "Relying on the institution"]].map(async ([p, words]) => {
      await p.open(".codes button", "Trust");
      await p.type("#definition", words);
      await p.click("#save-code");
      await p.find("#save-code:disabled");
    }),
  );
  await ana.share("I defined trust");
  await carry(ana, ben);
  // Nothing interrupts Ben, but he can see that something waits.
  await ben.find("#waiting .count", "1");
  assert(!(await ben.run("return Boolean(document.querySelector('dialog'))")));
  await ben.shot("6-waiting");
  await ben.click("#waiting");
  await ben.find("dialog legend", "Trust: definition");
  await ben.click("dialog .option", "Relying on a person");
  await ben.shot("6-decide");
  await ben.click("dialog .decide:not(:disabled)");
  await ben.find("dialog", "Nothing is waiting any more");
  await ben.click("#waiting-close");
  // His first time sharing, he has to agree too.
  await ben.click("#share");
  await ben.click("#allowed");
  await ben.click("#share-now:not(:disabled)");
  await ben.find("dialog h2", "Shared");
  await ben.click("#share-close");
  await carry(ben, ana);

  await ana.find("main h2", "2 passages");
  for (const p of [ana, ben]) {
    await p.open(".codes button", "Trust");
    const definition = await p.run("return document.querySelector('#definition').value");
    assert.equal(definition, "Relying on a person");
    await p.find("main h2", "2 passages");
  }
  await ana.click("button", "Show history");
  await ana.find(".history", "kept Ana's");
  await ana.shot("7-code");

  // Ana can jump to Ben's passage but not remove it.
  await ana.click(".passages button", "Ben");
  await ana.click("mark", "felt safe there");
  await ana.find("aside", "Ben");
  const buttons = await ana.run("return document.querySelectorAll('aside li button').length");
  assert.equal(buttons, 1);

  // Ana adds a page that is turned on its side, and starts to interpret.
  await ana.addPdf(notes);
  await ana.code("closed", "Barriers");

  await ana.click("[aria-label='Add an interpretation']");
  await ana.type("#new-interpretation", "What is trust?");
  await ana.click("#add-interpretation");
  await ana.type("#writing", "First idea.\uE007\uE007Second idea.");
  // Straight to sharing, without waiting for it to save itself.
  await ana.share();
  await carry(ana, ben);
  await ben.open(".interpretations button", "What is trust?");
  await ben.find("#writing", "Second idea.");
  assert.equal((await textOf(ben)).trim(), "First idea.\n\nSecond idea.");
  await ben.find(".privacy", "can read and edit it");

  // Both change the same paragraph. Ben is still typing when Ana's arrives.
  await ana.write(" Ana adds this.");
  await ana.share();
  await ben.write(" Ben adds that.");
  await carry(ana, ben);
  await ben.find("#versions", "2 versions");
  await ben.press(" And more.");
  await ben.find(".interpretation [role=status]", "Saved");
  await ben.find("#writing", "Ben adds that. And more.");
  await ben.click("#versions [role=tab]", "Ana");
  await ben.find("#writing", "Ana adds this.");
  await ben.shot("11-versions");
  await ben.click("#keep-all");
  await ben.find(".interpretation:not(:has(#versions))");
  await ben.share();
  await carry(ben, ana);
  for (const p of [ana, ben]) {
    await p.find("#writing", "Ana adds this.");
    await p.find("#writing", "Ben adds that. And more.");
  }
  await ana.click("button", "Show history");
  await ana.find(".history", "combined Ana's and their own text");
  await ana.shot("12-combined");

  // Ana keeps an interpretation private, and links to it from the shared one.
  await ana.click("[aria-label='Add an interpretation']");
  await ana.type("#new-interpretation", "Doubts about Ben\uE007Are they too quick?");
  await ana.click("#add-interpretation");
  await ana.find("#writing", "Are they too quick?");
  await ana.click("#private");
  await ana.find(".privacy", "only on this computer");
  await ana.find(".interpretations button", "private");
  await ana.shot("21-private");
  await ana.open(".interpretations button", "What is trust?");
  await ana.find(".interpretations button[aria-current]", "What is trust?");
  await ana.write("\uE007\uE007See [[Doubts");
  await ana.find(".cm-tooltip-autocomplete li", "Doubts about Ben");
  await sleep(200);
  await ana.press("\uE007");
  await ana.find(".chip.interpretation", "Doubts about Ben");
  await ana.find(".interpretation [role=status]", "Saved");

  // Ana links to a code while writing, by typing.
  await ana.write("\uE007\uE007Compare [[Barr");
  await ana.find(".cm-tooltip-autocomplete li", "Barriers");
  await ana.shot("13-suggest");
  await sleep(200);
  await ana.press("\uE007");
  await ana.find(".chip.code", "Barriers");
  assert.match(await ana.text("#writing"), /Compare Barriers/);

  // She quotes an uncoded passage, and follows the links both ways.
  await ana.open(".sources button", "Interview 1");
  await ana.select("one nurse who listened");
  await ana.click(".picker .switch");
  await ana.shot("14-quote");
  await ana.type("#pick-code", "What is trust?\uE007");
  await ana.find(".toast", "What is trust?");
  await ana.find("mark.quoted", "one nurse who listened");
  await ana.click("mark.quoted");
  await ana.find("aside .quoted-in", "What is trust?");
  await ana.shot("15-quoted");
  await ana.click(".toast button", "Open");
  await ana.find(".quote-line", "one nurse who listened");
  await ana.shot("16-writing");
  await ana.click(".chip.passage", "Interview 1, p. 2");
  await ana.find("mark.quoted[aria-pressed=true]", "one nurse who listened");
  await ana.open(".codes button", "Barriers");
  await ana.click(".mentioned button", "What is trust?");

  // A renamed code shows its new name in the text.
  await ana.click(".chip.code", "Barriers");
  await ana.type(".code-view .code-name", "Closed doors", { clear: true });
  await ana.click("#save-code");
  await ana.find("#save-code:disabled");
  await ana.open(".interpretations button", "What is trust?");
  await ana.find(".chip.code", "Closed doors");

  // The source opens beside it, and quotes land where she is writing.
  await ana.click(".chip.passage", "Interview 1, p. 2");
  await ana.find("main.split .text", "I started to trust her");
  await ana.write("\uE007\uE007Being heard comes first.\uE007");
  // An empty line just started survives saving by itself.
  await ana.find(".interpretation [role=status]", "Saving");
  await ana.find(".interpretation [role=status]", "Saved");
  await ana.press("Then trust follows.");
  await ana.select("could ask questions");
  await ana.click(".picker .switch", "Quote beside");
  await ana.find(".quote-line", "could ask questions");
  await ana.press("But is asking the same as trusting?");
  await ana.find("mark.quoted", "could ask questions");
  assert.match(
    await textOf(ana),
    /first\.\nThen trust follows\.\n\ncould ask questions\nInterview 1, p\. 2\n\nBut is asking the same as trusting\?$/,
  );

  // She says what a passage means to the person who said it, and then returns to it.
  await ana.select("should not depend on luck");
  await ana.click(".interpret-this");
  await ana.type("#interpret", "Care should be a rule.\uE007She is asking for one.");
  await ana.click("#add-evidence:not(:disabled)");
  await ana.find(".interpreted li", "Care should be a rule.");
  await ana.click(".close-details");
  await ana.click("mark.bears", "should not depend on luck");
  await ana.click("#interpret-this");
  await ana.type("#interpret", "She is thanking that one nurse.");
  await ana.click("#add-evidence:not(:disabled)");
  await ana.find(".interpreted li:nth-child(2)", "thanking");
  await sleep(200);
  assert(await ana.visible(".text .focus"), "Ana can see the passage she is reading");
  await ana.shot("18-beside");
  await ana.click("#close-writing");
  await ana.find("main:not(.split) .interpreted li:nth-child(2)", "thanking");
  await ana.shot("19-passage");

  // Ben sees the quote and the link too, by touch-sized screen.
  await ana.share();
  await carry(ana, ben);
  await ben.find(".chip.code", "Closed doors");
  // The private one stayed with Ana, title and all.
  await ben.find(".chip.interpretation", "private interpretation");
  assert(!inFolder(ben).includes("Doubts"));
  assert(!inFolder(ben).includes("too quick"));
  await ben.shot("17-writing-narrow");
  await ben.click(".chip.passage");
  await ben.find("main.split mark.quoted", "one nurse who listened");

  // He challenges hers, and it joins what she has.
  await ben.click(".close-details");
  await ben.click("mark.bears", "should not depend on luck");
  await ben.click("#interpret-this");
  await ben.choose("#interpret-as", "Care should be a rule.");
  await ben.find("#add-evidence:disabled");
  await ben.click(".interpret-form label", "challenges it");
  await ben.type("#evidence-why", "I hear anger here.");
  await ben.click("#add-evidence:not(:disabled)");
  await ben.find(".interpreted li:nth-child(3)", "Ben");
  await sleep(200);
  assert(await ben.visible(".text .focus"), "Ben can see the passage he is reading");
  await ben.shot("20-beside-narrow");
  await ben.share();
  await carry(ben, ana);
  await ana.find(".interpreted li:nth-child(3)", "I hear anger here.");

  // Ana writes down what she thinks is going on, starting from a passage.
  await ana.click(".paper h1");
  await ana.select("I never felt safe there.");
  await ana.click(".interpret-this");
  await ana.find("#add-evidence:disabled");
  await ana.type("#interpret", "Trust needs time.");
  await ana.type("#evidence-why", "It was the first week");
  await ana.shot("25-interpret");
  await ana.click("#add-evidence:not(:disabled)");
  await ana.find("mark.bears", "I never");
  await ana.open(".interpretations button", "Trust needs time.");
  await ana.find(".interpretation .hint", "Nothing challenges this yet");
  await ana.share();
  await carry(ana, ben);

  // Ben finds a challenge, by touch, and writes a rival.
  await ben.click(".close-details");
  await ben.touchSelect("one nurse who listened");
  await ben.click(".interpret-this");
  await ben.choose("#interpret-as", "Trust needs time.");
  await ben.click(".interpret-form label", "challenges it");
  await ben.type("#evidence-why", "It took one person, not time");
  await ben.shot("26-interpret-narrow");
  await ben.click("#add-evidence:not(:disabled)");
  await ben.click(".interpreted .link", "Trust needs time.");
  await ben.click("#add-rival");
  await ben.type("#new-interpretation", "Trust needs one person who listens.");
  await ben.click("#add-interpretation");
  await ben.find(".rival h2", "one person who listens");
  // Both change their view of it, differently.
  await ben.click(".standing label", "Rejected");
  await ben.find("#save-status:disabled");
  await ben.click(".standing label", "Considering");
  await ben.type("#status-why", "One nurse was enough");
  // A reason that was typed first stays.
  await ben.click(".standing label", "Rejected");
  await ben.click("#save-status:not(:disabled)");
  await ben.find("#save-status:disabled");
  await ana.click(".standing label", "Holding for now");
  await ana.click("#save-status:not(:disabled)");
  await ana.find(".interpretations .tag", "holding");
  await ana.share();
  await ben.share();
  await carry(ana, ben);
  await carry(ben, ana);
  await ana.find(".interpretation .challenges", "It took one person, not time");
  await ana.find(".rival h2", "one person who listens");
  await ana.shot("27-interpretation");
  await ana.click(".conflict .option", "Rejected: One nurse was enough");
  await ana.click(".conflict .decide:not(:disabled)");
  await ana.find(".interpretations .rejected", "Trust needs time.");
  // What is below moves up when the choice is gone.
  await ana.find(".interpretation:not(:has(.conflict))");
  await sleep(300);
  await ana.click("button", "Show history");
  await ana.find(".history", "kept Ben's view of it over their own");

  // Passages lead back to their place, and what is typed just before a change of status stays.
  await ana.click(".interpretations button", "one person who listens");
  await ana.write("As she says herself.");
  await ana.click(".standing label", "Open question");
  await ana.click("#save-status:not(:disabled)");
  await ana.find(".interpretations .question", "one person who listens");
  await ana.find("#writing", "As she says herself.");
  await ana.click(".rival .challenges .passages button", "one nurse who listened");
  await ana.find("mark.bears[aria-pressed=true]", "one nurse who listened");
  await ana.click("#close-writing");
  // They can link to each other.
  await ana.open(".interpretations button", "What is trust?");
  await ana.write("\uE007\uE007So [[one person");
  await ana.find(".cm-tooltip-autocomplete li", "one person who listens");
  await sleep(200);
  await ana.press("\uE007");
  await ana.click(".chip.interpretation", "one person who listens");
  await ana.find(".interpretation .mentioned", "What is trust?");
  await ana.shot("28-rival");
  await ana.share();
  await carry(ana, ben);
  // Ben sees that it was settled his way.
  await ben.find(".interpretation:not(:has(.conflict)) h3", "Challenges");
  assert.equal(await ben.run("return document.querySelector('.standing input:checked').value"), "rejected");
  await ben.shot("29-interpretation-narrow");

  // Ben writes a field note. Until it is finished, nobody else gets any of it.
  await ben.open("[aria-label='Write a field note']");
  await ben.find("#finish-note:disabled");
  assert.match(await ben.run("return document.querySelector('#note-date').value"), /^20\d\d-\d\d-\d\d$/);
  await ben.type("#note-title", "The waiting room");
  await ben.type("#note-place", "Clinic");
  await ben.type("#note-text", "Nobody looks up when a name is called.\uE007\uE007I felt like an intruder.");
  await ben.shot("30-note-narrow");
  // Straight to sharing: the draft is saved, but stays.
  await ben.click("#share");
  await ben.find("dialog", "Everything has been shared. 1 private or unfinished text stays");
  await ben.click("#share-cancel");
  await ben.open("nav input[placeholder='New code']");
  await ben.type("nav input[placeholder='New code']", "Rituals\uE007");
  await ben.find("#share .count", "1");
  await ben.share();
  await carry(ben, ana);
  assert(!inFolder(ana).includes("waiting room") && !inFolder(ana).includes("intruder"));
  // Finished, it is a source like any other.
  await ben.open(".field-notes button", "The waiting room");
  await ben.click("#finish-note:not(:disabled)");
  await ben.shot("31-finish");
  await ben.click("#finish-now");
  await ben.find(".text .textLayer", "Nobody looks up");
  await ben.touchSelect("I felt like an intruder.");
  await ben.type("#pick-code", "Safety\uE007");
  await ben.find("mark[data-ids]", "intruder");
  // Going on writing takes the code away, after asking.
  await ben.click("#reopen", "…");
  await ben.click("#reopen-now");
  await ben.find("#note-text");
  assert.match(await ben.run("return document.querySelector('#note-text').value"), /intruder\.$/);
  await ben.type("#note-text", " Why?");
  await ben.click("#finish-note:not(:disabled)");
  await ben.click("#finish-now");
  await ben.find(".text .textLayer", "Why?");
  assert.equal(await ben.run("return document.querySelectorAll('mark[data-ids]').length"), 0);
  await ben.share();
  // Now that it is shared, it stays as it is.
  await ben.find(".paper:not(:has(#reopen))");
  await carry(ben, ana);
  await ana.open(".field-notes button", "The waiting room");
  await ana.select("Nobody looks up when a name is called.");
  await ana.click(".interpret-this");
  await ana.type("#interpret", "People have stopped expecting to be next.");
  await ana.click("#add-evidence:not(:disabled)");
  await ana.find("mark.bears", "Nobody looks up");
  await ana.shot("32-field-note");
  await ana.share();
  await carry(ana, ben);
  // Once his app has taken it in.
  await ben.find("mark.bears", "Nobody looks up");

  // Everything is shared, so both see the same project check.
  const checks = [];
  for (const p of [ana, ben]) {
    await p.click("#share");
    await p.find("dialog", "Everything has been shared");
    checks.push(await p.text(".fingerprint"));
    await p.click("#share-cancel");
  }
  assert.match(checks[0], /^[0-9a-f]{4} [0-9a-f]{4}$/);
  assert.equal(checks[0], checks[1]);

  // A stray copy is ignored, and mentioned without interrupting.
  const share = readdirSync(folderOf(ana), { recursive: true }).find((f) => f.endsWith(".strand"));
  cpSync(join(folderOf(ana), share), join(folderOf(ana), share.replace(".strand", " (conflicted copy).strand")));
  await ana.look();
  await ana.find("#share .attention");
  await ana.click("#share");
  await ana.find("#folder-messages li");
  await ana.shot("22-messages");
  await ana.click("#share-cancel");

  // Both have exactly the same PDFs.
  const pdfs = (p) => readdirSync(join(dir, p.name, "data"), { recursive: true }).map(String).filter((f) => /\/pdfs\/./.test(f)).map((f) => f.slice(-68)).sort();
  assert.equal(pdfs(ana).length, 3);
  assert.deepEqual(pdfs(ana), pdfs(ben));
  assert(!inFolder(ana).includes("Lopez"));

  // Ana makes a backup, codes something, and is reminded that it isn't shared.
  const backup = join(dir, "backup.strandbackup");
  await ana.click("button", "Back up…");
  await ana.type("#backup-path", backup);
  await ana.click("#back-up");
  await ana.find("dialog h2", "Backed up");
  await ana.click("#backup-close");
  await ana.open(".codes button", "Safety");
  await ana.type("#definition", "Not being harmed");
  await ana.click("#save-code");
  await ana.find("#save-code:disabled");
  await ana.click("button", "Close project");
  await ana.find("dialog h2", "Close without sharing?");
  await ana.shot("23-closing");
  await ana.click("#close-anyway");
  await ana.find(".recent button", "1 not shared yet");

  // The backup holds what is private, but not the later change.
  await ana.click("[role=tab]", "Restore a backup");
  await ana.type("#restore-path", backup);
  await ana.click("button.primary", "Restore project");
  await ana.open(".interpretations button", "Doubts about Ben");
  await ana.find("#writing", "Are they too quick?");
  await ana.open(".codes button", "Safety");
  assert.equal(await ana.run("return document.querySelector('#definition').value"), "");
  await ana.click("button", "Close project");

  // Ben can remove his copy, because everything in it is shared.
  await ben.click("button", "Close project");
  await ben.find(".recent button", "Patient experience");
  await ben.shot("9-projects");
  await ben.click(".recent button", "Remove");
  await ben.find("dialog", "safe in the shared folder");
  await ben.click("dialog button.danger");
  await ben.find(".recent", "No projects yet");
  assert(!readdirSync(join(dir, "Ben", "data"), { recursive: true }).some((f) => /project\.db$|\.pdf$/.test(f)));

  // On iPad, everything but sharing works.
  assert(!(await cy.text(".tabs")).includes("Join"));
  await cy.click("[role=tab]", "New project");
  await cy.field("Project name", "On my own");
  await cy.field("Your name", "Cy");
  await cy.click("button.primary", "Create project");
  await cy.addPdf(notes);
  await cy.touchSelect("closed");
  await cy.type("#pick-code", "Barriers\uE007");
  await cy.find("mark", "closed");
  assert(!(await cy.run("return Boolean(document.querySelector('#share'))")));
  // Field notes too.
  await cy.open("[aria-label='Write a field note']");
  await cy.type("#note-title", "First visit");
  await cy.type("#note-text", "Quiet.");
  await cy.click("#finish-note:not(:disabled)");
  await cy.click("#finish-now");
  await cy.find(".text .textLayer", "Quiet.");
  await cy.click("button", "Back up…");
  await cy.click("#back-up");
  await cy.find("dialog", "On my own 1.strandbackup");
  await cy.click("#backup-close");
  await cy.click("button", "Close project");
  await cy.click("[role=tab]", "Restore a backup");
  await cy.click(".recent button", "On my own 1");
  await cy.open(".sources button", "Field notes");
  await cy.find("mark", "closed");

  // A project from before is shown, but neither opened nor changed.
  const before = join(dir, "Cy/data/org.strand.coding/projects/before");
  mkdirSync(before);
  writeFileSync(join(before, "project.json"), '{"strand":1,"name":"Old study"}');
  await cy.click("button", "Close project");
  await cy.find("#old-projects li", "Old study");
  await cy.shot("24-old");
  assert.deepEqual(readdirSync(before), ["project.json"]);

  console.log("Two people coded, disagreed, and ended up with the same project.");
} catch (e) {
  for (const p of people) await p.shot(`failed-${p.name}`).catch(() => {});
  console.error(e);
  process.exitCode = 1;
} finally {
  await Promise.all(people.map((p) => p.stop()));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
