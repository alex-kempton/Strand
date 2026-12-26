# Strand

An app for Mac, Linux and iPad for interpreting qualitative texts together. *Strand is a working title.*

- **Add PDFs**, and read, code and quote right on their pages. Colleagues get exactly the
  same file.
- **Write field notes** in Strand. A draft stays on your computer. When you finish it, it
  becomes a PDF that you can code, quote and link like any other source.
- **Write interpretations**, with the source beside you. *First order* is what something means
  to the people you study, as you understand it. *Second order* is what you think is going on. They
  aren't steps to climb: move back and forth, and move an interpretation when you see it differently.
- **Keep them close to the text.** Quotes land where you are writing and lead back to their
  place. Gather passages that support an interpretation, challenge it, or that you're unsure about. Type
  `[[` to link to anything in the project.
- **Leave questions open.** Set a rival beside an interpretation, hold it for now, or
  reject it and say why. Every earlier version stays.
- **Code** passages with quick labels, and see everything gathered under one.
- **Share** through a folder that OneDrive or Nextcloud keeps up to date. Press
  "Share" when you are ready; colleagues' work arrives by itself. Everyone's coding is
  kept separately. If two people change the same thing, both versions are kept and
  you decide between them whenever you like.
- **Keep an interpretation private.** It stays on your computer, and so does its title.

![A source and an interpretation side by side, with what people make of a passage below it](docs/interpreting.png)

![Two people's overlapping codes on one interview](docs/5-overlap.png)

Status: early prototype. Don't rely on it as the only copy of real data.

## Privacy and security

**What stays on your computer**

- Unfinished field notes.
- Interpretations marked private. Where a shared one links to it, colleagues see "private interpretation".
- Everything you do until you press Share, and all of it if you never do.

Strand contacts no server and has no accounts. It only writes to the folder you choose.

**What sharing means**

- **It can't be undone.** Everyone who can open the folder gets the PDFs, coding,
  finished field notes and shared interpretations, with who did what and when. Deleting something later
  hides it, but it stays in the history and in colleagues' copies.
- **PDFs are shared as they are, with every name in them.** Strand can't take names out, so
  do that before you add a PDF, in the document it was made from. Black boxes drawn over
  words often leave the words underneath. Strand lets you search a PDF for names first, but
  that doesn't cover pictures. Until you first share a source, you can still remove it completely.
- **Files in the folder aren't encrypted.** Whoever runs your OneDrive or Nextcloud
  can read them, and so can anyone you share the folder with. Use a place your ethics
  approval and data agreements allow.
- **It isn't proof of who did what.** Someone who can write to the folder could add
  work under a colleague's name. Only share it with people you trust.

**What protects your work**

- Projects are kept in Strand's own storage, where other users of a Mac or Linux computer
  can't read them. They aren't encrypted, so turn on your computer's disk encryption.
- Everything received is checked. Faulty files are ignored and
  mentioned, and a file that goes missing never deletes anything here.
- Unshared work and private or unfinished texts exist **only on this computer**. Use *Back up…* to
  save everything in one file. That file holds your private texts too, and can be read by
  anyone who has it.

If you find a security problem, please report it privately through the
repository's *Security* tab rather than in a public issue.

## Run it

Strand runs on Linux, Mac and iPad from the same code. You need
[Node](https://nodejs.org) 22.13+ and Rust from [rustup](https://rustup.rs).

**Mac or Linux.** On a Mac, first run `xcode-select --install`. On Linux, install
[Tauri's system packages](https://v2.tauri.app/start/prerequisites/#linux).

```sh
npm install
npm run tauri dev
```

**iPad simulator.** Needs a Mac with [Xcode](https://apps.apple.com/app/xcode/id497799835)
(the full app, opened once, with its iOS platform installed) and Homebrew.

```sh
brew install cocoapods
rustup target add aarch64-apple-ios aarch64-apple-ios-sim   # Intel Mac: also x86_64-apple-ios
npm install
npm run tauri ios init                                      # once
npm run tauri ios dev                                       # then choose an iPad
```

**Your own iPad.** Connect it by cable, run `npm run tauri ios dev -- --open`, choose
your Apple account under *Signing & Capabilities* in Xcode, and press Run.

Sharing doesn't work on iPad yet: you can do everything else there, on your own.
Backups appear in the Files app under *On My iPad*, *Strand*. Projects are included in
the iPad's backups, such as iCloud Backup, unless you turn that off for Strand in Settings.

## Projects from an earlier version

Memos, annotations, explanations and puzzles have become interpretations and field notes, and
projects are stored differently. This version can't open earlier projects, and never changes them. To
keep working on one, use Strand from commit `079d644`, from `6f8ab0c` if its sources were
texts, or from `9f1cf26` if it was still a git repository.

Everyone who shares a project should use the same version.

## Develop

```sh
npm test                                       # reading PDFs and finding passages on the page
cargo test -p strand-core                      # two and three people sharing a project
npm run tauri build -- --debug --no-bundle     # build, then (Linux only):
xvfb-run -s "-screen 0 1400x1200x24" npm run e2e
```

Every change to `main` is built and tested on Linux, Mac and an iPad simulator.

| Where | What |
|---|---|
| `crates/core` | Changes, combining them, storage and the shared folder. No interface code. |
| `src-tauri` | App shell that exposes the core to the interface |
| `src` | Interface (React), and reading and showing PDFs (PDF.js) |
| `e2e` | Real copies of the app working together |

The project format, and how work is combined, are described in [docs/FORMAT.md](docs/FORMAT.md).

## Licence

GNU General Public License v3. See [LICENSE](LICENSE). The fonts in `crates/core/fonts` have
their own free licences, which are beside them.
