# Strand

A desktop app for coding qualitative texts together. *Strand is a working title.*

- **Import** a PDF: its text is extracted, you check and anonymise it, then freeze it.
- **Code** passages, and see everything gathered under a code.
- **Sync** through any git server or a shared folder, without needing to know git.
  Each person's coding is kept separately. If two people change the same thing
  about a code, Strand asks which version to keep and records the answer.

![Two people's overlapping codes on one interview](docs/5-overlap.png)

Status: early prototype. Don't rely on it as the only copy of real data.

## Privacy and security

**What Strand does**

- Original PDFs stay on the computer that imported them, unless the project was
  created with "Also share the original PDFs". Nobody can switch that on later.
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

## Develop

Needs Node 22.13+, Rust, and
[Tauri's system packages](https://v2.tauri.app/start/prerequisites/).

```sh
npm install
npm run tauri dev                              # run the app
npm test                                       # clean-up and offset logic
cargo test -p strand-core                      # format, freezing and merging
npm run tauri build -- --debug --no-bundle     # build, then (Linux only):
xvfb-run -s "-screen 0 1400x900x24" npm run e2e
```

| Where | What |
|---|---|
| `crates/core` | Project format, freezing, merging and syncing. No interface code. |
| `src-tauri` | Desktop shell that exposes the core to the interface |
| `src` | Interface (React) and PDF text extraction (PDF.js) |
| `e2e` | Two real copies of the app working together |

The file format and merge rules are described in [docs/FORMAT.md](docs/FORMAT.md).

## Licence

GNU General Public License v3. See [LICENSE](LICENSE).
