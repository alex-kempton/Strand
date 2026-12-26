# Project format, version 4

**In short.** Everything people do is recorded as a small *change* that never
alters afterwards. Each computer keeps all the changes it knows in a private
database and works out the project from them. "Share" writes your new changes as
one new file in a folder that OneDrive or Nextcloud copies to your colleagues.
Nobody ever writes to a file someone else wrote, or twice to the same file.

Version 4 added explanations, evidence and puzzles. Everything else is as in version 3, and
[both are understood](#versions-3-and-4). Since version 3 every source is a PDF, which is shared and read as it is. In version 2 a
source was a text, and its PDF was never shared (this file in commit `6f8ab0c`). Version 1
was a git repository (commit `9f1cf26`).

## Sources

A source is a PDF. Colleagues get exactly the same file, checked by its SHA-256. You read,
select and code on its pages.

**The text is read from the PDF once, when it is added, and stored beside it.** Everything
that points into a source counts positions in that text, so an update to the software that
reads PDFs can't move anyone's coding. It is tidied for quoting: broken lines are
joined, words divided over two lines become whole, and headers, footers and page numbers
are left out. The page always shows what the author wrote.

To show a coding, Strand lines up the stored text with the words on the page by their
letters, ignoring spaces, line breaks and hyphens at line ends (`src/align.ts`). This only affects what
is shown, so it can be improved without a new format. If too little of a page matches, the page says so.

- What isn't in the text, such as headers, pictures and handwriting, can't be coded.
- A scan needs text recognition (OCR) before it can be added.
- Strand can't remove names from a PDF. That has to happen before it is added.
- The person who adds a source decides what its text is. Colleagues' computers check that
  it is the same text everywhere, but not that it says what the PDF says.

## Changes

A change is one line of JSON:

```json
{"change":"edit-code","code":"<id>","set":{"definition":"Faith in others"},"replaces":{"definition":["<id>"]},"by":"<person>","on":"<device>","at":"2027-01-08T09:15:02.123456Z"}
```

**Its ID is the SHA-256 of that line.** So the ID isn't written in the line, and:

- the same change received twice is recognised, wherever it came from;
- nobody can send two people different contents under one ID;
- a change can only refer to changes that existed before it, so never in a circle;
- lines must be kept and passed on byte for byte;
- a line must be exactly what Strand itself would write. One with anything unknown in it
  comes from a newer version, so its whole file waits for an update.

**Things are named after the change that created them.** A code's ID is the ID of
its `add-code` change; the same goes for people, sources, memos, codings and
readings, and for the project itself. A source's ID therefore covers the SHA-256 of its
PDF and of its text, and neither can be swapped.

| Change | Contents besides `by`, `on`, `at` |
|---|---|
| `create-project` | `name` |
| `add-person` | `name` (no `by`: this is the person) |
| `add-source` | `title`, `pdf`, `sha256`, `length`, `pages`, `extractor` |
| `add-code` | `name`, `definition`, `colour`, `parent` |
| `edit-code` | `code`, `set` (one or more of the above), `replaces` |
| `delete-code` | `code`, `replaces` |
| `add-memo` | nothing, so that it gives nothing away (see [Private memos](#private-memos)) |
| `edit-memo` | `memo`, `set` (`title`, `text` or both), `replaces` |
| `delete-memo` | `memo`, `replaces` |
| `add-coding` | `source`, `code`, `start`, `end` |
| `add-reading` | `source`, `start`, `end`, `text` |
| `remove-coding`, `remove-reading` | `removes`: only one's own |
| `note` | `text`: the optional note given when sharing |
| **Since version 4** | |
| `add-explanation` | `statement` |
| `edit-explanation` | `explanation`, `set` (`statement`, `status` or both), `replaces` |
| `delete-explanation` | `explanation`, `replaces` |
| `add-rival` | `explanations`: two different ones, lowest ID first |
| `add-evidence` | `explanation`, `source`, `start`, `end`, `bearing`, `why` (may be empty) |
| `add-puzzle` | `source`, `start`, `end`, `text` |
| `edit-puzzle` | `puzzle`, `set` (`answer`), `replaces` |
| `remove-rival`, `remove-evidence`, `remove-puzzle` | `removes`: only one's own |

For a source, `pdf` is the SHA-256 of the PDF and `sha256` that of its text. `length` is how
long the text is, `pages` where each page starts in it, and `extractor` what read it.

`start` and `end` count **Unicode code points**, and `end` is exclusive, as before.
The quoted words aren't repeated, so a participant's words are only in the PDF, its text and
in whatever people write themselves.

### Explanations and puzzles

An explanation is what someone thinks is going on. Its `status` is one text: `considering`,
`holding` or `rejected`, and on the lines below it why. A rejection always has a reason. A new
explanation is `considering`. There is no "proven".

Evidence is a passage whose `bearing` on an explanation is `supports`, `challenges` or `unsure`.
Its maker is the only one who can remove it, so a challenge can't quietly disappear.

A puzzle is a passage that doesn't fit, with a line about why. Its `answer` is `null` while it is
open. It is closed by `strand:explanation/<id>`, or by a text that says why it no longer
puzzles. A puzzle is shown as open again while the explanation that closed it is rejected.
That is only a matter of what is shown.

Strand keeps no scores and counts nothing here, because one passage can outweigh many.

**A change depends on every change it mentions.** Until all of those are here it
is *held*: kept, but not used. Links inside a memo's text don't count.
A source also waits for its text, but not for its PDF, which can be large. Until that
arrives, the source is listed without its pages.

`at` is only for showing dates and putting lists in order. It never decides
anything, so a wrong clock can't lose work.

## Working out the project

The project is calculated from all usable changes. Nothing else goes in: not the
order of arrival, not the clock, not whose computer it is.

Each field of a code, memo, explanation or puzzle has one or more **current versions**: those that no
other change replaces. An edit lists the versions its author was looking at.

- One current version, or several that say the same: that is the value.
- Several that differ: two people changed it without seeing each other's change,
  so **a decision is waiting**.

Making a decision is just another edit, which replaces all the versions it chose
between. If Ana and Ben decide differently without knowing it, their two decisions
are the current versions, and both are shown. If they decide the same, it's settled.

| Situation | Result |
|---|---|
| Only one person changed something | That change is taken |
| Both changed different fields of a code | Both changes are taken |
| Both changed the same field differently | Decision waiting |
| Both edited different paragraphs of a memo | Combined |
| Both edited the same paragraph of a memo | Decision waiting; keeping both is one of the choices |
| Deleted by one, changed by the other | Kept |
| Code deleted by one, used or given sub-codes by the other | Kept for as long as that is so |
| Explanation deleted by one, given evidence or used to close a puzzle by the other | Kept for as long as that is so |
| Explanation or puzzle changed differently by both | Decision waiting; the wording of an explanation is never combined |
| Two codes moved underneath each other | The one with the lowest ID is shown at the top level |
| Two new codes with the same name | Both kept, and pointed out |
| One person coded the same passage twice, on two computers | Shown once; removing it removes both |

Two details differ from version 1. A deleted code that is still in use disappears
once nothing uses it, unless someone chooses "Keep this code"; Strand says so
beside it. And changing something and then changing it back now counts as a change.

**Combining is never recorded as a change.** Every computer calculates it for
itself, so it can't count as unshared work or be passed back and forth.

**While a decision is waiting, work continues.** Both versions are shown where there
is room. In a list or the code tree, the one with the lowest ID is shown on every
computer, with a mark. Typing in such a memo continues one version, normally your
own, and leaves the other alone. Anyone in the project may decide.
Only a decision may replace several rival versions at once.

### Combining memo text

Lines are compared with the version both people started from:

- Changes to separate places are combined. Changes to the same or neighbouring
  lines are a decision.
- Three or more versions are combined one by one in order of ID. If any of them
  clash, all versions are shown.
- If people started from several versions that Strand had combined, that
  combination is the starting point.
- If they started from versions that were still waiting for a decision, Strand
  never combines. Otherwise it could quietly pick one of two rival decisions.

Two computers must always combine in exactly the same way, so this is part of the
format. Strand has its own small implementation, with fixed examples as tests
(`crates/core/tests/golden` for version 3, `golden-4` for version 4), because an update to someone else's library could change the outcome.

### History

The history is written from the changes: who, when, what it was before and after.
A change is always listed after those it depends on, even if a clock was wrong.

## The shared folder

```
people/<person>/<device>/pdfs/<sha256>.pdf           one PDF
people/<person>/<device>/texts/<sha256>.txt          the text of a PDF
people/<person>/<device>/000007-<checksum>.strand    one press of "Share" (more if over 50 MB)
```

Folder names are the first 16 characters of the person's ID, and 16 random ones for
the device. The names of people and computers don't appear in them. Paths stay
short because OneDrive limits their length. Only a device itself writes in its folder.

PDFs and texts are never changed, and checked against their name every time they are read
from the folder. Texts are UTF-8, NFC, with `\n` line endings.

A share file is plain text:

```
{"strand":4,"project":"<id>","person":"<id>","device":"<id>","number":7,"previous":"<checksum of number 6>"}
…one change per line…
{"changes":12,"sha256":"<checksum of everything above>"}
```

- `strand` is 3 for a file without anything that version 4 added.
- Without a correct last line, the file is incomplete or damaged.
- `number` and `previous` show that a file is missing. They hold nothing up: each
  change is used as soon as what it depends on is here.
- The name includes the start of the checksum, so two different files can never
  have the same name.
- A file may contain changes that already arrived elsewhere, or that were made by
  others. That is harmless, and allows for repairs, moving and combining.

### Sharing

1. Save everything still being typed.
2. In one step in the database, fix the exact contents of the new file and use up its number.
3. Read it back with the same checks a colleague's computer will do.
4. Write new PDFs and texts first, then the share file. Each is written under a temporary
   name (`~strand-….tmp`) and renamed when complete, never over an existing file.
5. Note that it was written. After a crash, steps 4 and 5 are repeated with the same contents.

**Numbers after restoring a backup.** Restoring a backup through Strand always
makes the copy a new device, starting its own folder. If the whole computer was put
back instead, Strand notices files in its own folder that it doesn't know, and then
does the same. One case remains: put back *and* sharing before OneDrive has caught
up. Then a number can be used twice, but under two different file names. Nothing is
overwritten, and colleagues receive both.

### Receiving

This happens on opening a project, on returning to the window, and every 30
seconds, in the background. Strand only opens files it hasn't used yet. PDFs that are
still missing come last, so that they don't hold up anything else.

| What it finds | What it does |
|---|---|
| Incomplete, damaged, or being downloaded | Tries again later. Says so if it lasts |
| Online-only | Opens it, which asks OneDrive or Nextcloud to download it |
| Depends on something that isn't here | Holds it: "Waiting for a file from Ben" |
| A PDF that is missing, incomplete or damaged | Everything else goes on. Says which one is missing |
| Made by a newer Strand, or containing anything unknown | Holds it and asks you to update |
| Breaks a rule below | Refuses that change and whatever depends on it, and says whose file it was in |
| A conflicted copy or any other unexpected file | Ignores it and says so. It can't hold anything new, because different files never share a name |
| A file that was there before is gone | Nothing is removed. Says so if it stays away |

If your own files are gone or damaged, "Share again" sends their changes in a new
file with a new number. Choosing a new, empty folder sends everything this computer
knows, colleagues' changes included. So the folder can be rebuilt from any
up-to-date computer.

### What is accepted

Anyone who can write to the folder can put anything in it. The verdict on a change
depends only on the change and what it mentions, so it is the same on every computer.

| Checks in version 1 | Now |
|---|---|
| Right project, known format | Kept |
| No links; only expected paths | Kept. Links to other files are never followed |
| Size limits: 50 MB for a text, 1 MB for other data | Kept, plus limits on share files, memo text and PDFs (200 MB). Part of the format, so equal everywhere |
| ID matches its path | Follows from how IDs are made |
| Text matches its SHA-256, its length and its page starts | Kept |
| *New* | A PDF is only used if it matches its SHA-256. Its contents aren't trusted: Strand shows its pages, but runs nothing in it and follows no links |
| A source can't change or disappear | Follows from how IDs are made |
| Quote matches the text | Becomes: the passage lies within the text and isn't empty |
| Coder, code and source exist | Kept: otherwise the change is held |
| Valid colour, both halves of a memo, readable text | Kept, except that a memo no longer has halves |
| No code underneath itself | Can arise by combining, so it is resolved, not refused |
| Standard `.gitignore` and `.gitattributes`; encrypted addresses; no hidden second destination | Gone, along with git and servers |
| *New* | An edit may only replace versions of that same field |
| *New* | Codings, readings, evidence, rivals and puzzles can only be removed in the name of the person who made them |

Version 1 refused everything if one thing was wrong. Now the
rest is still used, because a colleague's faulty file shouldn't stop the project.

## On this computer

Strand keeps each project in its own storage, not in a folder you choose. A database
inside OneDrive can get damaged, and this makes that impossible to do by accident:

```
project.db                 changes, texts of sources, share files being written, private memos, settings
pdfs/<sha256>.pdf          the PDFs
copies/                    daily copies of the database, without PDFs, at most five
lock                       makes sure that only one window uses the project
```

- `project.db` is an SQLite database. Each action is safely on disk before Strand
  shows it as saved. Only you can open the folder, and only one window can use it.
- Colleagues' changes are copied into it. Work continues without the shared folder.
- Unshared memo edits made within ten minutes are saved as one change, as now.
- **Back up…** saves one file with everything, including PDFs, unshared changes and
  private memos. Strand refuses to save a backup in the shared folder.
- The daily copies help against damage, not against a lost computer.
- A restored backup doesn't know the shared folder, so you choose it again.
- A source can be removed completely until it is first shared, with all coding, readings,
  evidence and puzzles in it, and its PDF. The daily copies are renewed, so that it isn't in there either.
- If the database is lost, joining again from the shared folder brings back
  everything that was shared.

## Private memos

- Private memos are kept in a separate table. Share files are made only from the
  table of changes, so a private memo can't slip in.
- A memo's ID comes from its `add-memo` change, which has no title or text. It is
  made at the start but only shared once the memo is.
- When you share a private memo, colleagues get it as it is then. Its earlier
  versions stay private, in the history on this computer only. They can see when you started it.
- New memos start as shared, with the choice at the top of the memo.
- A memo can be made private until it has been shared, and not after.
- **Links to memos never contain a title.** They are stored as
  `[memo](strand:memo/<id>)`, for all memos, and Strand looks up the name. A
  colleague without that memo sees "private memo". If you share it later, the name appears.
  Strand enforces this in every text it shares: memos, readings, definitions, explanations,
  evidence, puzzles and notes.
- Explanations and puzzles can't be private yet. Until you share, they are only on this computer.
- Strand can't notice a private title or idea that you type out yourself.

Other links are as before, with the new IDs. Private memos aren't on your other
computer either; a backup file is the only way to move them.

## What this can't do

- **Prove who did what.** As with git, anyone who can write to the folder could
  write in someone else's name.
- **Take anything back.** What was shared stays in colleagues' copies.
- **Hide your working times.** Every change has a time, readable by everyone in the folder.
- **Take names out of a PDF**, or notice all of them. The check when adding one searches its
  words, properties, bookmarks, forms and comments, but not pictures or files attached to it.
- **Keep things secret from whoever runs the storage.** Files aren't encrypted.
- **Share from an iPad, for now.** The iPad app works alone.

## How it could fail

| Risk | What limits it | What remains |
|---|---|---|
| A computer breaks before sharing | Unshared count, reminder on closing, backup file | Anything since the last share or backup is lost |
| Someone deletes or moves the shared folder | Every computer has a full copy and can share it again | Work others hadn't received yet may need its author's computer |
| Two versions of Strand calculate differently | Fixed examples; any change to the rules raises the format number | A mistake here would be the most serious kind: people would see different projects without knowing. The "project check" shown when sharing is the same for everyone with the same project |
| A name is overlooked in a PDF | Warning and search before adding; removing is possible until it is shared | After that, it stays in colleagues' copies |
| A later version reads a page differently | Positions refer to the stored text, which is lined up by its letters | On a very different page some marks may not show. The page says so, and quotes and codes stay right |
| A file never finishes arriving | Only what depends on it waits; Strand names whose file it is | Someone has to fix OneDrive or ask for "Share again" |
| A computer is copied, so two have the same device ID | File names still differ; whichever notices first becomes a new device | None known |
| A backup from before a memo was shared is restored | The memo is recognised as shared. If the private text differs, it is kept as a separate private memo | You may have to tidy up a duplicate |
| Two rival decisions keep alternating | Both are always shown, with names | People have to talk to each other |
| OneDrive or Nextcloud treat files differently than expected | Every file is checked, and only new files are created | Not tested with the real services yet. It isn't confirmed how each marks online-only files, or whether Nextcloud skips our temporary files (it does no harm if it doesn't) |
| Very large projects become slow | Results are kept in memory; tested with 50,000 changes, where each action took 0.3 seconds and sharing one | Not tested beyond that |

## Room for later

- **Combining old share files.** A device can write one file with the lines of its
  old ones, byte for byte, and list which numbers it covers. No history is lost.
  The old files can only go once every device has the new one.
- **Hiding colleagues' coding until you've shared yours.** Every change says who
  made it, so this is only a matter of what is shown. Someone determined could still
  open the files.
- **Sharing on iPad.** Needs only reading and creating files. If an iPad app can't
  open the whole folder, share files can be sent and opened one at a time.
- **Withdrawing a participant.** Possible because quotes aren't repeated.

A new kind of change, field or rule needs a higher `strand` number. Older versions hold
such files until they are updated; they never guess.

## Versions 3 and 4

A project is marked as version 4 in its database once it holds something that version 4
added, and not before. A file or project of version 3 is read as it is, without converting anything.

For someone whose Strand only knows version 3:

- Explanations, evidence and puzzles are shared in a file of their own, after the rest.
  That file waits until they update. Everything else keeps arriving.
- They can't join a project whose folder has such a file until they update.
- Links to explanations in memos look like plain Markdown.
- The project check is the same for everyone until there is an explanation or puzzle. After
  that, theirs differs.

## Projects in earlier versions

Strand recognises version 2 by the number in its database, backups and share files. It
recognises version 1 by its `project.json` and `.git` folder, or a git repository
in a shared folder. It leaves both untouched and says: "This project was made with an
earlier version of Strand, which stored it differently. Nothing has been changed. To
keep working on it, use that earlier version."

**How version 1 could be converted.** This isn't built, and its sources would need their PDFs. The current state of an old project is ordinary
files, so Strand can read it without git:

1. Everyone syncs one last time in the old version, and settles any conflicts.
2. One person chooses "Convert". Strand makes a *new* project next to the old one,
   with the same people, sources, codes, codings, memos and readings. Names and dates
   of codings and readings are kept, and links in memos are rewritten.
3. They share it to a new folder. The others join and choose their own name.

Earlier versions of definitions and memos stay behind in the old project. Bringing
them along would need a separate tool that can read git.
