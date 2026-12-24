# Project format, version 2 (design)

> **Not built yet.** The app still uses version 1, a git repository. That is described
> in this file as it was in commit `9f1cf26`.

**In short.** Everything people do is recorded as a small *change* that never
alters afterwards. Each computer keeps all the changes it knows in a private
database and works out the project from them. "Share" writes your new changes as
one new file in a folder that OneDrive or Nextcloud copies to your colleagues.
Nobody ever writes to a file someone else wrote, or twice to the same file.

Decisions for you are under [Open questions](#open-questions).

## Changes

A change is one line of JSON:

```json
{"change":"edit-code","by":"<person>","on":"<device>","at":"2027-01-08T09:15:02.123456Z","code":"<id>","set":{"definition":"Faith in others"},"replaces":{"definition":["<id>"]}}
```

**Its ID is the SHA-256 of that line.** So the ID isn't written in the line, and:

- the same change received twice is recognised, wherever it came from;
- nobody can send two people different contents under one ID;
- a change can only refer to changes that existed before it, so never in a circle;
- lines must be kept and passed on byte for byte.

**Things are named after the change that created them.** A code's ID is the ID of
its `add-code` change; the same goes for people, sources, memos, codings and
readings, and for the project itself. A source's ID therefore covers its text's
SHA-256, and frozen text can't be swapped.

| Change | Contents besides `by`, `on`, `at` |
|---|---|
| `create-project` | `name` |
| `add-person` | `name` (no `by`: this is the person) |
| `add-source` | `title`, `sha256`, `length`, `pages`, `extractor`, `original_sha256` |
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

`start` and `end` count **Unicode code points**, and `end` is exclusive, as before.
The quoted words are no longer repeated (question 2).

**A change depends on every change it mentions.** Until all of those are here it
is *held*: kept, but not used. Links inside a memo's text don't count.

`at` is only for showing dates and putting lists in order. It never decides
anything, so a wrong clock can't lose work.

## Working out the project

The project is calculated from all usable changes. Nothing else goes in: not the
order of arrival, not the clock, not whose computer it is.

Each field of a code or memo has one or more **current versions**: those that no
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
format. Strand gets its own small implementation with fixed examples as tests,
because an update to someone else's library could change the outcome.

### History

The history is written from the changes: who, when, what it was before and after.
A change is always listed after those it depends on, even if a clock was wrong.

## The shared folder

```
people/<person>/<device>/texts/<sha256>.txt          one frozen text
people/<person>/<device>/000007-<checksum>.strand    one press of "Share"
```

Folder names are the first 16 characters of the person's ID, and 16 random ones for
the device. The names of people and computers don't appear in them. Paths stay
short because OneDrive limits their length. Only a device itself writes in its folder.

`content.txt` is now `texts/<sha256>.txt`: UTF-8, NFC, `\n` line endings, never
changed, and checked against its name every time it is read from the folder.

A share file is plain text:

```
{"strand":2,"project":"<id>","person":"<id>","device":"<id>","number":7,"previous":"<checksum of number 6>"}
…one change per line…
{"changes":12,"sha256":"<checksum of everything above>"}
```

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
4. Write new texts first, then the share file. Each is written under a temporary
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
seconds, in the background. Strand only opens files it hasn't used yet.

| What it finds | What it does |
|---|---|
| Incomplete, damaged, or being downloaded | Tries again later. Says so if it lasts |
| Online-only | Opens it, which asks OneDrive or Nextcloud to download it |
| Depends on something that isn't here | Holds it: "Waiting for a file from Ben" |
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

| Checks in version 1 | In version 2 |
|---|---|
| Right project, known format | Kept |
| No links; only expected paths | Kept. Links to other files are never followed |
| Size limits: 50 MB for a text, 1 MB for other data | Kept, plus limits on share files and memo text. Part of the format, so equal everywhere |
| ID matches its path | Follows from how IDs are made |
| Text matches its SHA-256, its length and its page starts | Kept |
| A frozen source can't change or disappear | Follows from how IDs are made |
| Quote matches the text | Becomes: the passage lies within the text and isn't empty |
| Coder, code and source exist | Kept: otherwise the change is held |
| Valid colour, both halves of a memo, readable text | Kept, except that a memo no longer has halves |
| No code underneath itself | Can arise by combining, so it is resolved, not refused |
| Standard `.gitignore` and `.gitattributes`; encrypted addresses; no hidden second destination | Gone, along with git and servers |
| *New* | An edit may only replace versions of that same field |
| *New* | Codings and readings can only be removed in the name of the person who made them |

Version 1 refused everything if one thing was wrong. Now the
rest is still used, because a colleague's faulty file shouldn't stop the project.

## On this computer

Strand keeps each project in its own storage, not in a folder you choose (question 1):

```
project.db                 changes, share files being written, private memos, settings
texts/<sha256>.txt         frozen texts
originals/<source>.pdf     original files; never shared
```

- `project.db` is an SQLite database. Each action is safely on disk before Strand
  shows it as saved. Only you can open the folder, and only one window can use it.
- Colleagues' changes are copied into it. Work continues without the shared folder.
- Unshared memo edits made within ten minutes are saved as one change, as now.
- **Back up…** saves one file with everything, including unshared changes and
  private memos. Including originals is a separate choice, off at first, because they
  may hold real names. Strand refuses to save a backup in the shared folder.
- Strand also keeps a few daily copies of the database next to it. They help against
  damage, not against a lost computer.
- If the database is lost, joining again from the shared folder brings back
  everything that was shared.

## Private memos

- Private memos are kept in a separate table. Share files are made only from the
  table of changes, so a private memo can't slip in.
- A memo's ID comes from its `add-memo` change, which has no title or text. It is
  made at the start but only shared once the memo is.
- When you share a private memo, colleagues get it as it is then. Its earlier
  versions stay private. They can see when you started it.
- A memo can be made private until it has been shared, and not after.
- **Links to memos never contain a title.** They are stored as
  `[memo](strand:memo/<id>)`, for all memos, and Strand looks up the name. A
  colleague without that memo sees "private memo". If you share it later, the name appears.
  Strand enforces this in every text it shares: memos, readings, definitions and notes.
- Strand can't notice a private title or idea that you type out yourself.

Other links are as before, with the new IDs. Private memos aren't on your other
computer either; a backup file is the only way to move them.

## What this can't do

- **Prove who did what.** As with git, anyone who can write to the folder could
  write in someone else's name.
- **Take anything back.** What was shared stays in colleagues' copies.
- **Hide your working times.** Every change has a time, readable by everyone in the folder.
- **Keep things secret from whoever runs the storage.** Files aren't encrypted.
- **Share from an iPad, for now.** This is a step back: it can currently share through
  a git server. The iPad app will work alone.

## How it could fail

| Risk | What limits it | What remains |
|---|---|---|
| A computer breaks before sharing | Unshared count, reminder on closing, backup file | Anything since the last share or backup is lost |
| Someone deletes or moves the shared folder | Every computer has a full copy and can share it again | Work others hadn't received yet may need its author's computer |
| Two versions of Strand calculate differently | Fixed examples; any change to the rules raises the format number | A mistake here would be the most serious kind: people would see different projects without knowing. Strand can compare a short "project fingerprint" to detect it |
| A file never finishes arriving | Only what depends on it waits; Strand names whose file it is | Someone has to fix OneDrive or ask for "Share again" |
| A computer is copied, so two have the same device ID | File names still differ; whichever notices first becomes a new device | None known |
| A backup from before a memo was shared is restored | The memo is recognised as shared. If the private text differs, it is kept as a separate private memo | You may have to tidy up a duplicate |
| Two rival decisions keep alternating | Both are always shown, with names | People have to talk to each other |
| OneDrive or Nextcloud treat files differently than expected | Every file is checked, and only new files are created | Can't be tested here. I couldn't confirm how each marks online-only files, or whether Nextcloud skips our temporary files (it does no harm if it doesn't) |
| Very large projects become slow | Results are kept in memory; tested with 50,000 changes | Unknown until measured |

## Room for later

- **Combining old share files.** A device can write one file with the lines of its
  old ones, byte for byte, and list which numbers it covers. No history is lost.
  The old files can only go once every device has the new one.
- **Hiding colleagues' coding until you've shared yours.** Every change says who
  made it, so this is only a matter of what is shown. Someone determined could still
  open the files.
- **Sharing on iPad.** Needs only reading and creating files. If an iPad app can't
  open the whole folder, share files can be sent and opened one at a time.
- **Withdrawing a participant.** Possible if quotes aren't repeated (question 2).

A new kind of change, field or rule needs a higher `strand` number. Older versions hold
such files until they are updated; they never guess.

## Projects in version 1

Strand recognises them by their `project.json` and `.git` folder, or a git repository
in a shared folder. It leaves them untouched and says: "This project was made with an
earlier version of Strand, which stored it differently. Nothing has been changed. To
keep working on it, use that earlier version."

**How they could be converted.** The current state of an old project is ordinary
files, so Strand can read it without git:

1. Everyone syncs one last time in the old version, and settles any conflicts.
2. One person chooses "Convert". Strand makes a *new* project next to the old one,
   with the same people, sources, codes, codings, memos and readings. Names and dates
   of codings and readings are kept, and links in memos are rewritten.
3. They share it to a new folder. The others join and choose their own name.

Earlier versions of definitions and memos stay behind in the old project. Bringing
them along would need a separate tool that can read git.

## Open questions

1. **May Strand keep projects in its own storage, on every platform?** It does so on
   iPad already. A database inside OneDrive can get damaged, and this makes that
   impossible to do by accident. The drawback is that you don't see a project folder,
   only the "Back up…" button. *I suggest yes.*
2. **May we leave out the quoted words in codings and readings?** The text is frozen,
   so positions are enough, and a participant's words are then only in the text file
   and in whatever people write themselves. That makes it possible to build a
   withdrawal later. The drawback is that a share file alone doesn't show what was
   coded. *I suggest yes. It can't be changed for work that is already shared.*
3. **Should a source be removable before it is first shared?** Sources can't be
   deleted now, so a name you overlooked while anonymising would have to be shared
   or the project abandoned. *I suggest yes, only until it is shared.*
4. **Should new memos start out shared or private?** Your description implies shared.
   Private is safer for first thoughts, but then people may forget to share. *I
   suggest shared, with the choice visible at the top of a memo.*
5. **Do you need conversion now?** *I suggest leaving it out unless you or a colleague
   have real work in an old project.*
