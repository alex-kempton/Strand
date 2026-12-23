// Drives two real copies of the app, sharing through a folder. Ana uses it as on
// a computer; Ben as on an iPad held upright: Strand keeps his projects, and he
// selects by touch.
//
// Linux only: needs WebKitWebDriver (Debian/Ubuntu: webkit2gtk-driver) and a
// display (use xvfb-run on a server). Build the app first:
//   npm run tauri build -- --debug --no-bundle
// Pass a folder as the first argument to save screenshots there.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const APP = resolve("target/debug/strand");
const shots = process.argv[2];
const dir = mkdtempSync(join(tmpdir(), "strand-e2e-"));
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A three-page PDF with a running header, page numbers and wrapped lines. */
function samplePdf() {
  const pages = [
    ["Interviewer: Can you tell me how it was when you", "first arrived at the clinic?", "Maria Lopez: I never felt safe there. The staff were", "kind, but nobody ex-", "plained what would happen."],
    ["Interviewer: And later on?", "Maria Lopez: Later I met one nurse who listened. That", "changed things. I started to trust her, and then I", "could ask questions."],
    ["Interviewer: Is there anything else?", "Maria Lopez: Only that it should not depend on luck."],
  ];
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>"];
  const kids = [];
  pages.forEach((lines, i) => {
    const text = (x, y, s) => `BT /F1 12 Tf ${x} ${y} Td (${s.replace(/[()\\]/g, "\\$&")}) Tj ET\n`;
    let stream = text(72, 760, "Patient Experience Study") + text(300, 40, String(i + 1));
    lines.forEach((line, n) => (stream += text(72, 700 - n * 16, line)));
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${objects.length} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
    kids.push(`${objects.length} 0 R`);
  });
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  return out + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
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
  /** Select words by dragging the real mouse pointer across them. */
  async select(words) {
    await this.find(".text", words);
    const box = await this.run(
      `const walk = document.createTreeWalker(document.querySelector(".text"), NodeFilter.SHOW_TEXT);
       for (let n; (n = walk.nextNode()); ) {
         const at = n.data.indexOf(arguments[0]);
         if (at < 0) continue;
         const r = document.createRange();
         r.setStart(n, at); r.setEnd(n, at + arguments[0].length);
         const rects = r.getClientRects(), a = rects[0], b = rects[rects.length - 1];
         return { x1: a.left, y1: a.top + a.height / 2, x2: b.right, y2: b.top + b.height / 2 };
       }`,
      words,
    );
    assert(box, `"${words}" not found`);
    const move = (x, y) => ({ type: "pointerMove", duration: 50, x: Math.round(x), y: Math.round(y) });
    await this.call("POST", "/actions", {
      actions: [{
        type: "pointer", id: "mouse", parameters: { pointerType: "mouse" },
        actions: [move(box.x1 + 1, box.y1), { type: "pointerDown", button: 0 }, move(box.x2 - 1, box.y2), move(box.x2, box.y2), { type: "pointerUp", button: 0 }],
      }],
    });
  }
  /** Select as touch does: the system changes the selection, then a button. */
  async touchSelect(words) {
    await this.find(".text", words);
    const found = await this.run(
      `const text = document.querySelector(".text");
       text.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
       const walk = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
       for (let n; (n = walk.nextNode()); ) {
         const at = n.data.indexOf(arguments[0]);
         if (at < 0) continue;
         getSelection().setBaseAndExtent(n, at, n, at + arguments[0].length);
         return true;
       }`,
      words,
    );
    assert(found, `"${words}" not found`);
    await this.click(".code-this");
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
    await this.find("mark", words.slice(0, 8));
  }
  /** Press keys one by one, wherever the cursor is. */
  async press(text) {
    const actions = [...text].flatMap((value) => [{ type: "keyDown", value }, { type: "keyUp", value }]);
    await this.call("POST", "/actions", { actions: [{ type: "key", id: "keys", actions }] });
  }
  /** Continue the open memo by clicking in the space below its text. */
  async write(text) {
    await this.click("#memo-text");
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
  async sync() {
    await this.click("#sync");
    await this.find("dialog h2", "Synced");
    const said = await this.text("dialog");
    await this.click("#sync-close");
    return said;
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
try {
  const pdf = join(dir, "Interview 1.pdf");
  writeFileSync(pdf, samplePdf(), "latin1");
  const shared = join(dir, "shared");
  mkdirSync(shared);

  const [ana, ben] = await Promise.all([Person.start("Ana", 4551), Person.start("Ben", 4552, { STRAND_KEEPS_PROJECTS: "1" })]);
  people.push(ana, ben);
  await ben.call("POST", "/window/rect", { x: 0, y: 0, width: 820, height: 1100 });

  // Ana makes a project and imports an interview.
  await ana.shot("1-welcome");
  await ana.click("[role=tab]", "New project");
  await ana.field("Project name", "Patient experience");
  await ana.field("Your name", "Ana");
  await ana.field("Empty folder", join(dir, "ana-project"));
  await ana.click("button.primary", "Create project");
  await ana.find("#sync");
  await ana.type(".file-button input", pdf);
  await ana.find("canvas");
  await ana.click(".tools button", "Remove headers");
  await ana.click(".tools button", "Join broken lines");
  await ana.type("[aria-label='Find a name']", "Maria Lopez");
  await ana.type("[aria-label='Replace it with']", "P1");
  await ana.click(".tools button", "Replace everywhere");
  await ana.find(".note", "3 times");
  await ana.shot("2-import");
  await ana.click("button", "Freeze text…");
  await ana.click("#freeze");
  await ana.find(".text", "I never felt safe there.");
  const frozen = await ana.run("return document.querySelector('.text').textContent");
  assert.equal(
    frozen,
    "Interviewer: Can you tell me how it was when you first arrived at the clinic?\n" +
      "P1: I never felt safe there. The staff were kind, but nobody explained what would happen.\n" +
      "Interviewer: And later on?\n" +
      "P1: Later I met one nurse who listened. That changed things. I started to trust her, and then I could ask questions.\n" +
      "Interviewer: Is there anything else?\nP1: Only that it should not depend on luck.\n",
  );

  // She codes across a page break and creates codes as she goes.
  await ana.select("I never felt safe there.");
  await ana.type("#pick-code", "Safety");
  await ana.shot("3-coding");
  await ana.type("#pick-code", "\uE007");
  await ana.find("mark", "I never felt safe");
  await ana.code("I started to trust her", "Trust");

  // She shares it through a folder.
  await ana.click("#sync");
  await ana.type("#target", shared);
  await ana.click("#allowed");
  await ana.shot("4-connect");
  await ana.click("button", "Connect and sync");
  await ana.find("dialog h2", "Synced");
  await ana.click("#sync-close");

  // Ben joins and reads the same passage differently.
  await ben.click("[role=tab]", "Join a shared project");
  await ben.field("Repository address", shared);
  await ben.click("button.primary", "Join project");
  await ben.find("h1", "Patient experience");
  await ben.type("form input", "Ben");
  await ben.click("button.primary", "Join");
  await ben.open(".sources button", "Interview 1");
  await ben.find("mark", "I never felt safe");
  assert(await ben.run("return document.querySelector('#project-list').hidden"));
  await ben.touchSelect("nobody explained what would happen");
  await ben.shot("8-touch");
  await ben.type("#pick-code", "Being kept in the dark\uE007");
  await ben.find("mark", "nobody");
  // A trackpad or mouse works on an iPad too.
  await ben.select("felt safe there");
  await ben.type("#pick-code", "Trust\uE007");
  await ben.find("#sync .count", "4");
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
  await ana.sync();
  await ben.click("#sync");
  await ben.find("legend", "definition");
  assert.match(await ben.text("dialog"), /Ana/);
  await ben.click("input[value=theirs]");
  await ben.shot("6-conflict");
  await ben.click("#resolve");
  await ben.find("dialog h2", "Synced");
  await ben.click("#sync-close");
  await ana.sync();
  assert.match(await ana.sync(), /up to date/);

  for (const p of [ana, ben]) {
    await p.open(".codes button", "Trust");
    const definition = await p.run("return document.querySelector('#definition').value");
    assert.equal(definition, "Relying on a person");
    await p.find("main h2", "2 passages");
  }
  await ana.click("button", "Show history");
  await ana.find(".history", "kept Ana's definition");
  await ana.shot("7-code");

  // Ana can jump to Ben's passage but not remove it.
  await ana.click(".passages button", "Ben");
  await ana.click("mark", "felt safe there");
  await ana.find("aside", "Ben");
  const buttons = await ana.run("return document.querySelectorAll('aside li button').length");
  assert.equal(buttons, 1);

  // Ana adds a plain text file, in an older encoding, and starts a memo.
  const notes = join(dir, "Field notes.txt");
  writeFileSync(notes, "Waiting room, 9 am.\r\nCaf\xe9 closed. Maria Lopez waves.\r\n", "latin1");
  await ana.type(".file-button input", notes);
  await ana.find(".note", "accented letters");
  await ana.type("[aria-label='Find a name']", "Maria Lopez");
  await ana.type("[aria-label='Replace it with']", "P1");
  await ana.click(".tools button", "Replace everywhere");
  await ana.shot("10-text");
  await ana.click("button", "Freeze text…");
  await ana.click("#freeze");
  await ana.find(".text", "Café closed. P1 waves.");
  await ana.code("closed", "Barriers");

  await ana.click("[aria-label='Add a memo']");
  await ana.type("[aria-label=Title]", "What is trust?", { clear: true });
  await ana.type("#memo-text", "First idea.\uE007\uE007Second idea.");
  // Straight to syncing, without waiting for it to save itself.
  await ana.sync();
  await ben.sync();
  await ben.open(".memos button", "What is trust?");
  await ben.find("#memo-text", "Second idea.");
  const written = (p) => {
    const [root] = p === ana ? [join(dir, "ana-project")] : [join(dir, "Ben/data")];
    const file = readdirSync(root, { recursive: true }).find((f) => f.endsWith("text.md"));
    return readFileSync(join(root, file), "utf8");
  };
  assert.equal(written(ben), "First idea.\n\nSecond idea.\n");

  // Both change the same paragraph, and keep both versions.
  await ana.write(" Ana adds this.");
  await ben.write(" Ben adds that.");
  await ana.sync();
  await ben.click("#sync");
  await ben.click("input[value=both]");
  await ben.shot("11-memo-conflict");
  await ben.click("#resolve");
  await ben.find("dialog h2", "Synced");
  await ben.click("#sync-close");
  await ana.sync();
  for (const p of [ana, ben]) {
    const text = written(p);
    assert(text.includes("Ana adds this.") && text.includes("Ben adds that."), text);
    await p.find("#memo-text", "Ana adds this.");
  }
  await ana.click("button", "Show history");
  await ana.find(".history", "kept both");
  await ana.shot("12-memo");

  // Ana links to a code while writing, by typing.
  await ana.write("\uE007\uE007Compare [[Barr");
  await ana.find(".cm-tooltip-autocomplete li", "Barriers");
  await ana.shot("13-suggest");
  await sleep(200);
  await ana.press("\uE007");
  await ana.find(".chip.code", "Barriers");
  assert.match(await ana.text("#memo-text"), /Compare Barriers/);

  // She quotes an uncoded passage, and follows the links both ways.
  await ana.open(".sources button", "Interview 1");
  await ana.select("one nurse who listened");
  await ana.click(".picker .switch");
  await ana.shot("14-quote");
  await ana.type("#pick-code", "\uE007");
  await ana.find(".toast", "What is trust?");
  await ana.find("mark.quoted", "one nurse who listened");
  await ana.click("mark.quoted");
  await ana.find("aside .quoted-in", "What is trust?");
  await ana.shot("15-quoted");
  await ana.click(".toast button", "Open memo");
  await ana.find(".quote-line", "one nurse who listened");
  await ana.shot("16-memo");
  await ana.click(".chip.passage", "Interview 1, p. 2");
  await ana.find("mark.quoted[aria-pressed=true]", "one nurse who listened");
  await ana.open(".codes button", "Barriers");
  await ana.click(".mentioned button", "What is trust?");

  // A renamed code shows its new name in the memo.
  await ana.click(".chip.code", "Barriers");
  await ana.type(".code-view .code-name", "Closed doors", { clear: true });
  await ana.click("#save-code");
  await ana.find("#save-code:disabled");
  await ana.open(".memos button", "What is trust?");
  await ana.find(".chip.code", "Closed doors");

  // The source opens beside the memo, and quotes land where she is writing.
  await ana.click(".chip.passage", "Interview 1, p. 2");
  await ana.find("main.split .text", "I started to trust her");
  await ana.write("\uE007\uE007Being heard comes first.\uE007");
  // An empty line just started survives saving by itself.
  await ana.find(".memo-view [role=status]", "Saving");
  await ana.find(".memo-view [role=status]", "Saved");
  await ana.press("Then trust follows.");
  await ana.select("could ask questions");
  await ana.click(".picker .switch", "Quote beside");
  await ana.find(".quote-line", "could ask questions");
  await ana.press("But is asking the same as trusting?");
  await ana.find("mark.quoted", "could ask questions");
  assert.match(
    written(ana),
    /first\.\nThen trust follows\.\n\n> could ask questions\n> \[Interview 1, p\. 2\]\(strand:passage\/\S+\)\n\n/,
  );

  // She reads a passage, returns to it, and both readings stay.
  await ana.select("should not depend on luck");
  await ana.click(".write-reading");
  await ana.type("#reading", "She is asking for a rule.");
  await ana.click("#add-reading");
  await ana.find(".readings li", "She is asking for a rule.");
  await ana.click(".close-details");
  await ana.click("mark.read", "should not depend on luck");
  await ana.type("#reading", "Or perhaps she is thanking that one nurse.");
  await ana.click("#add-reading");
  await ana.find(".readings li:nth-child(2)", "thanking");
  assert(await ana.visible(".text .focus"), "Ana can see the passage she is reading");
  await ana.shot("18-beside");
  await ana.click("#close-memo");
  await ana.find("main:not(.split) .readings li:nth-child(2)", "thanking");
  await ana.shot("19-readings");

  // Ben sees the quote and the link too, by touch-sized screen.
  await ana.sync();
  await ben.sync();
  await ben.find(".chip.code", "Closed doors");
  await ben.shot("17-memo-narrow");
  await ben.click(".chip.passage");
  await ben.find("main.split mark.quoted", "one nurse who listened");

  // His own reading joins hers.
  await ben.click(".close-details");
  await ben.click("mark.read", "should not depend on luck");
  await ben.find(".readings li", "She is asking for a rule.");
  await ben.type("#reading", "I hear anger here.");
  await ben.click("#add-reading");
  await ben.find(".readings li:nth-child(3)", "Ben");
  assert(await ben.visible(".text .focus"), "Ben can see the passage he is reading");
  await ben.shot("20-beside-narrow");
  await ben.sync();
  await ana.sync();
  await ana.find(".readings li:nth-child(3)", "I hear anger here.");

  // The original files stayed with Ana.
  const originals = readdirSync(join(dir, "ana-project/.strand/originals")).map((f) => f.slice(-4));
  assert.deepEqual(originals.sort(), [".pdf", ".txt"]);
  const bens = readdirSync(join(dir, "Ben/data"), { recursive: true });
  assert(bens.some((f) => f.endsWith("content.txt")));
  assert(!bens.some((f) => f.endsWith(".pdf")));

  // Ben's project is in his list, and can be removed from there.
  await ben.click("button", "Close project");
  await ben.find(".recent button", "Patient experience");
  await ben.shot("9-kept");
  await ben.click(".recent button", "Remove");
  await ben.find("dialog", "safe in the shared location");
  await ben.click("dialog button.danger");
  await ben.find(".recent", "No projects yet");
  assert(!readdirSync(join(dir, "Ben/data"), { recursive: true }).some((f) => f.endsWith("content.txt")));
  console.log("Two people coded, disagreed, and ended up with the same project.");
} catch (e) {
  for (const p of people) await p.shot(`failed-${p.name}`).catch(() => {});
  console.error(e);
  process.exitCode = 1;
} finally {
  await Promise.all(people.map((p) => p.stop()));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
