# Project format, version 1

A project is a git repository of small files, on the branch `main`.

```
project.json                              id, name, format version
coders/<id>.json                          a person's name
sources/<id>/content.txt                  frozen text
sources/<id>/source.json                  title, hash, page starts, provenance
codes/<id>.json                           name, definition, colour, parent
codings/<source>/<coder>/<id>.json        one coded passage: code, start, end, quote
memos/<id>/memo.json                      title, who started it and when
memos/<id>/text.md                        the memo itself, editable by everyone
readings/<source>/<coder>/<id>.json       what someone made of a passage; never edited
.strand/                                  this computer only, including original files
```

All ids are random UUIDs, so two people never create the same file. JSON is
indented by two spaces and ends with a newline. `.gitattributes` contains
`* -text` so that git never converts line endings.

## Frozen text

`content.txt` is UTF-8, NFC-normalised, with `\n` line endings, and never
changes. `source.json` holds its SHA-256. The hash is checked whenever the text
is read, and a sync is refused if a frozen source was altered.

`start` and `end` count **Unicode code points**, not bytes or UTF-16 units, and
`end` is exclusive. `quote` repeats the passage so a coding can be understood,
or relocated, without the offsets.

## Merging

Git's line-based merge is used only for the text of memos. Other files are compared whole against the last
shared version:

| Situation | Result |
|---|---|
| Only one person changed a file | That change is taken |
| Both changed different fields of a code | Both changes are taken |
| Both changed the same field differently | The user chooses; the choice is recorded in the history |
| Both edited different paragraphs of a memo | Both edits are combined |
| Both edited the same paragraph of a memo | The user chooses one version, or keeps both |
| Deleted by one, changed by the other | Kept |
| Code deleted by one, used or given sub-codes by the other | Kept |
| Two codes moved underneath each other | One goes back to the top level |
| Two new codes with the same name | Both kept, and pointed out |

Nothing on disk or in the shared location changes until every choice is made.

## What is accepted

Files not listed above are neither sent nor accepted, except `.md` and `.txt`
files at the top level. A received version is refused, and nothing changes, if:

- any file is a link, has an unexpected path, or can't be read;
- an id inside a file differs from the one in its path;
- a coding's quote differs from the frozen text, or its code, coder or source is missing;
- a frozen source was changed or removed;
- the project's id or `format` changed;
- `.gitignore` or `.gitattributes` differ from the standard ones.

## Changes to this format

Add a field freely if older versions can ignore it, but note that merging
preserves unknown fields while editing a code in an older version drops them.
Anything else needs a higher `format` number, which older versions refuse to open.

## Links in memos

Memos are Markdown. Links to other parts of the project are ordinary links with
a `strand:` address, so memos stay readable in any program:

```
[Trust](strand:code/<id>)
[Interview 1](strand:source/<id>)
[Other memo](strand:memo/<id>)
[Interview 1, p. 2](strand:passage/<source>/<start>-<end>)
```

Passages use the same positions as codings. The app shows the current name of
what a link points at; the name in the text is used if it has been deleted.
"Mentioned in" lists are worked out from these links and never stored.
