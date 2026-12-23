# Strand

An app for Mac, Linux and iPad for coding qualitative texts together. *Strand is a working title.*

- **Add sources** from PDFs or text files: you check and anonymise the text, then freeze it.
- **Code** passages, and see everything gathered under a code.
- **Write memos** about your thinking. They stay editable, and every version is kept. Type `[[` to link to a code, source or memo, and quote passages without having to code them.
- **Interpret with the source beside you.** Quotes land where you are writing, and
  lead back to their place in the source.
- **Return to a passage.** Write down what it says to you, and add a new reading
  when you see it differently. Earlier readings, and your colleagues', stay beside it.
- **Sync** through any git server or a shared folder, without needing to know git.
  Each person's coding is kept separately. If two people change the same thing
  about a code, Strand asks which version to keep and records the answer.

![A source and an interpretation side by side, with earlier readings of a passage](docs/interpreting.png)

![Two people's overlapping codes on one interview](docs/5-overlap.png)

Status: early prototype. Don't rely on it as the only copy of real data.

## Privacy and security

**What Strand does**

- Original files are never shared. A copy stays in the hidden `.strand` folder on
  the computer that imported them.
- Only files belonging to the project format are sent. Other files you put in
  the project folder stay on your computer.
- Everything received is checked before it touches your copy. Changed frozen
  texts, misquoted passages and unexpected files stop the sync.
- Unencrypted `http://` and `git://` addresses are refused.
- Sign-in details typed into Strand are kept in memory until the project closes.
- On Mac and Linux, other users of the computer can't open the project folder.

**What it can't do**

- **Prove who did what.** Someone with access to the shared repository can use
  plain git to add, remove or change coding under a colleague's name. Only share
  with people you trust; the git history lets you see and undo it.
- **Take back what was shared.** Synced material stays in the shared history and
  in colleagues' copies. Anonymise text before freezing it.
- **Encrypt your files.** Use disk encryption, and a shared location approved for
  your data. Whoever runs that location can read everything in it.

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

On iPad, Strand keeps projects inside the app, and shares them through an `https://`
address with an access token. Shared folders and SSH are for computers only.
Projects are included in the iPad's backups, such as iCloud Backup, unless you turn
that off for Strand in Settings.

## Develop

```sh
npm test                                       # clean-up and offset logic
cargo test -p strand-core                      # format, freezing and merging
npm run tauri build -- --debug --no-bundle     # build, then (Linux only):
xvfb-run -s "-screen 0 1400x1200x24" npm run e2e
```

Every change to `main` is built and tested on Linux, Mac and an iPad simulator.

| Where | What |
|---|---|
| `crates/core` | Project format, freezing, merging and syncing. No interface code. |
| `src-tauri` | App shell that exposes the core to the interface |
| `src` | Interface (React) and PDF text extraction (PDF.js) |
| `e2e` | Two real copies of the app working together |

The file format and merge rules are described in [docs/FORMAT.md](docs/FORMAT.md).

## Licence

GNU General Public License v3. See [LICENSE](LICENSE).
