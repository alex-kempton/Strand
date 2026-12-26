# Project format, version 5

**In short.** Everything people do is recorded as a small *change* that never
alters afterwards. Each computer keeps all the changes it knows in a private
database and works out the project from them. "Share" writes your new changes as
one new file in a folder that OneDrive or Nextcloud copies to your colleagues.
Nobody ever writes to a file someone else wrote, or twice to the same file.

Version 5 has two kinds of text that people write: field notes and interpretations. They took
the place of memos, readings (annotations), explanations and puzzles. Earlier versions are
[recognised, but not opened](#projects-in-earlier-versions). They are described in this file
in commits `079d644` (versions 3 and 4), `6f8ab0c` (version 2) and `9f1cf26` (version 1, a git repository).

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

### Field notes

A field note is written in Strand. **While it is a draft, it is only on this computer**, in a
table of its own, and nothing about it is a change. Share files are made only from the table
of changes, so a draft can't slip in.

Finishing it makes it into a PDF and a source. Its `add-source` change has a `note` with
its date and place. From then on it is a source like any other. There are two differences:

- Its text is not read back from the PDF, but is exactly what was written, below its title,
  date and place. `extractor` is `strand field note`.
- Until it is shared, it can be opened again as a draft. That removes the source, with
  everything marked in it.

The PDF has no author and no time in its properties. It is made with two fonts that come
with Strand, for Latin, Greek and Cyrillic writing. If a character isn't in them, Strand
names it and doesn't make the PDF, so nothing is ever left out silently.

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
its `add-code` change; the same goes for people, sources, interpretations and
codings, and for the project itself. A source's ID therefore covers the SHA-256 of its
PDF and of its text, and neither can be swapped.

| Change | Contents besides `by`, `on`, `at` |
|---|---|
| `create-project` | `name` |
| `add-person` | `name` (no `by`: this is the person) |
| `add-source` | `title`, `pdf`, `sha256`, `length`, `pages`, `extractor`, `note` |
| `add-code` | `name`, `definition`, `colour`, `parent` |
| `edit-code` | `code`, `set` (one or more of the above), `replaces` |
| `delete-code` | `code`, `replaces` |
| `add-interpretation` | nothing, so that it gives nothing away (see [What stays private](#what-stays-private)) |
| `edit-interpretation` | `interpretation`, `set` (one or more of `order`, `title`, `text`, `status`), `replaces` |
| `delete-interpretation` | `interpretation`, `replaces` |
| `add-rival` | `interpretations`: two different ones, lowest ID first |
| `add-evidence` | `interpretation`, `source`, `start`, `end`, `bearing`, `why` (may be empty) |
| `add-coding` | `source`, `code`, `start`, `end` |
| `remove-coding`, `remove-rival`, `remove-evidence` | `removes`: only one's own |
| `note` | `text`: the optional note given when sharing |

For a source, `pdf` is the SHA-256 of the PDF and `sha256` that of its text. `length` is how
long the text is, `pages` where each page starts in it, and `extractor` what read it. `note` is `null`, or for a
field note `{"date":"2027-01-08","place":"The clinic"}`, where the place may be empty.

`start` and `end` count **Unicode code points**, and `end` is exclusive, as before.
The quoted words aren't repeated, so a participant's words are only in the PDF, its text and
in whatever people write themselves.

### Interpretations

There is one kind of interpretation. It can say what something means to the people studied, or what
the researcher thinks is going on.

Its `order` (`first` or `second`) used to tell these apart. Strand no longer uses or shows it, but it is
still part of version 5, so that projects that have it can be opened: new interpretations get `first`, and an
order that is there already is left alone. It can go when the format next changes.

Its `status` is one text: `question`, `considering`, `holding` or `rejected`, and on the
lines below it why. A rejection always has a reason. There is no "proven".

Evidence is a passage whose `bearing` on an interpretation is `supports`, `challenges` or `unsure`.
Its maker is the only one who can remove it, so a challenge can't quietly disappear.

Strand keeps no scores and counts nothing here, because one passage can outweigh many.

**A change depends on every change it mentions.** Until all of those are here it
is *held*: kept, but not used. Links inside a text don't count.
A source also waits for its text, but not for its PDF, which can be large. Until that
arrives, the source is listed without its pages.

`at` is only for showing dates and putting lists in order. It never decides
anything, so a wrong clock can't lose work.

## Working out the project

The project is calculated from all usable changes. Nothing else goes in: not the
order of arrival, not the clock, not whose computer it is.

Each field of a code or interpretation has one or more **current versions**: those that no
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
| Both changed different fields of a code or interpretation | Both changes are taken |
| Both changed the same field differently | Decision waiting |
| Both edited different paragraphs of an interpretation | Combined |
| Both edited the same paragraph of an interpretation | Decision waiting; keeping both is one of the choices |
| Deleted by one, changed by the other | Kept |
| Code deleted by one, used or given sub-codes by the other | Kept for as long as that is so |
| Interpretation deleted by one, given evidence by the other | Kept for as long as that is so |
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
computer, with a mark. Typing in such an interpretation continues one version, normally your
own, and leaves the other alone. Anyone in the project may decide.
Only a decision may replace several rival versions at once.

### Combining texts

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
(`crates/core/tests/golden`), because an update to someone else's library could change the outcome.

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
{"strand":5,"project":"<id>","person":"<id>","device":"<id>","number":7,"previous":"<checksum of number 6>"}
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
| Size limits: 50 MB for a text, 1 MB for other data | Kept, plus limits on share files, texts and PDFs (200 MB). Part of the format, so equal everywhere |
| ID matches its path | Follows from how IDs are made |
| Text matches its SHA-256, its length and its page starts | Kept |
| *New* | A PDF is only used if it matches its SHA-256. Its contents aren't trusted: Strand shows its pages, but runs nothing in it and follows no links |
| A source can't change or disappear | Follows from how IDs are made |
| Quote matches the text | Becomes: the passage lies within the text and isn't empty |
| Coder, code and source exist | Kept: otherwise the change is held |
| Valid colour, both halves of a memo, readable text | Kept, except that there are no more halves |
| No code underneath itself | Can arise by combining, so it is resolved, not refused |
| Standard `.gitignore` and `.gitattributes`; encrypted addresses; no hidden second destination | Gone, along with git and servers |
| *New* | An edit may only replace versions of that same field |
| *New* | Codings, evidence and rivals can only be removed in the name of the person who made them |

Version 1 refused everything if one thing was wrong. Now the
rest is still used, because a colleague's faulty file shouldn't stop the project.

## On this computer

Strand keeps each project in its own storage, not in a folder you choose. A database
inside OneDrive can get damaged, and this makes that impossible to do by accident:

```
project.db                 changes, texts of sources, share files being written, private texts, settings
pdfs/<sha256>.pdf          the PDFs
copies/                    daily copies of the database, without PDFs, at most five
lock                       makes sure that only one window uses the project
```

- `project.db` is an SQLite database. Each action is safely on disk before Strand
  shows it as saved. Only you can open the folder, and only one window can use it.
- Colleagues' changes are copied into it. Work continues without the shared folder.
- Unshared edits of a text made within ten minutes are saved as one change.
- **Back up…** saves one file with everything, including PDFs, unshared changes,
  private interpretations and drafts. Strand refuses to save a backup in the shared folder.
- The daily copies help against damage, not against a lost computer.
- A restored backup doesn't know the shared folder, so you choose it again.
- A source can be removed completely until it is first shared, with all coding and
  evidence in it, and its PDF. The daily copies are renewed, so that it isn't in there either.
- If the database is lost, joining again from the shared folder brings back
  everything that was shared.

## What stays private

Drafts of field notes always stay on this computer. Interpretations can:

- Private interpretations are kept in a separate table, with the evidence and rivals that
  mention them. Share files are made only from the table of changes, so they can't slip in.
- An interpretation's ID comes from its `add-interpretation` change, which has no order, title or
  text. It is made at the start but only shared once the interpretation is.
- When you share a private interpretation, colleagues get it as it is then. Its earlier
  versions stay private, in the history on this computer only. They can see when you started it.
- New interpretations start as shared, with the choice beside them.
- One can be made private until it has been shared, and not after.
- **Links to interpretations never contain a title.** They are stored as
  `[interpretation](strand:interpretation/<id>)`, for all of them, and Strand looks up the name. A
  colleague without that one sees "private interpretation". If you share it later, the name appears.
  Strand enforces this in every text it shares.
- A finished field note is a source, and those can't be private. Until you share, it is only on this computer.
- Strand can't notice a private title or idea that you type out yourself.

Private texts aren't on your other computer either. A backup file is the only way to move them.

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
| A backup from before a private interpretation was shared is restored | It is recognised as shared. If the private text differs, it is kept as a separate private one | You may have to tidy up a duplicate |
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

## Projects in earlier versions

Strand recognises versions 2 to 4 by the number in the database, backups and share files, and
version 1 by its `project.json` and `.git` folder, or a git repository in a shared folder.
It leaves all of them untouched and says: "This project was made with an earlier version of
Strand, which stored it differently. Nothing has been changed. To keep working on it, use
that earlier version."

Someone with an earlier version can't open or join a project of version 5 either. Their Strand asks
them to update.
