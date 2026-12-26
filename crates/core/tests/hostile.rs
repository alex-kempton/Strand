//! What someone with access to the shared folder could put in it, bypassing
//! Strand. Ana is the victim; Mallory writes files under Ben's name.

mod common;

use std::fs;

use common::*;
use serde_json::{json, Value};
use strand_core::*;

const DEVICE: &str = "00000000deadbeef";
const AT: &str = "2027-01-08T09:15:02.123456Z";

struct Scene {
    t: Team,
    code: Id,
    memo: Id,
    number: u64,
}

fn scene() -> Scene {
    let mut t = team();
    let code = t.ana.project.add_code("Trust", RED, None).unwrap();
    let memo = t.ana.project.add_memo("Ideas", "one", false).unwrap();
    t.settle();
    Scene { t, code, memo, number: 0 }
}

impl Scene {
    fn ben(&self) -> Id {
        self.t.ben.snap().me.unwrap()
    }
    /// A line as Strand would write it, from the parts given in order.
    fn line(&self, parts: &str) -> String {
        format!(r#"{{{parts},"by":"{}","on":"{DEVICE}","at":"{AT}"}}"#, self.ben())
    }
    fn push(&mut self, lines: &[String]) -> String {
        self.push_as(3, lines)
    }
    fn push_as(&mut self, format: u32, lines: &[String]) -> String {
        self.number += 1;
        // In the order Strand writes it.
        let header = format!(
            r#"{{"strand":{format},"project":"{}","person":"{}","device":"{DEVICE}","number":{},"previous":null}}"#,
            self.t.ana.snap().id, self.ben(), self.number
        );
        let mut body = format!("{header}\n");
        lines.iter().for_each(|l| body.push_str(&format!("{l}\n")));
        let sha = Id::of(body.as_bytes());
        body.push_str(&format!("{{\"changes\":{},\"sha256\":\"{sha}\"}}\n", lines.len()));
        let name = format!(
            "people/{}/{DEVICE}/{:06}-{}.strand",
            self.ben().short(), self.number, sha.short()
        );
        put(&self.t.ana.folder, &name, body.as_bytes());
        name
    }
    /// The change has no effect, but the good one beside it does.
    fn assert_refused(&mut self, line: String) {
        let good = self.line(&format!(r#""change":"note","text":"{}""#, self.number));
        let before = self.t.ana.snap();
        self.push(&[line.clone(), good]);
        self.t.ana.receive();
        let after = self.t.ana.snap();
        assert_eq!(after.fingerprint, before.fingerprint, "accepted {line}");
        let messages = after.messages.join("\n");
        assert!(messages.contains("in files from Ben were refused"), "{line}: {messages}");
        let history = self.t.ana.project.history(None, 5).unwrap();
        assert!(history.iter().any(|h| h.message.contains("Shared with a note")));
    }
}

#[test]
fn well_formed_forgeries_show_that_these_tests_work() {
    let mut s = scene();
    let line = s.line(r##""change":"add-code","name":"New","definition":"","colour":"#aa3333","parent":null"##);
    s.push(&[line]);
    s.t.ana.receive();
    assert_eq!(s.t.ana.state().codes.len(), 2);
    assert!(s.t.ana.snap().messages.is_empty());
}

#[test]
fn changes_strand_would_never_make_are_refused() {
    let mut s = scene();
    let (code, memo, source, ben) = (s.code, s.memo, s.t.source, s.ben());
    let ana = s.t.ana.snap().me.unwrap();
    let heads = &s.t.ana.memo(memo).heads;
    let title = heads[&Field::Title][0];
    let e = s.t.ana.project.add_explanation("Time", None).unwrap();
    let p = s.t.ana.project.add_puzzle(source, 0, 7, "I never", "Odd").unwrap();
    s.t.settle();
    for parts in [
        // Colours and names that aren't.
        r#""change":"add-code","name":"x","definition":"","colour":"url(https://evil.example/x)","parent":null"#.to_string(),
        r##""change":"add-code","name":"","definition":"","colour":"#aa3333","parent":null"##.into(),
        r##""change":"add-code","name":"a\u0007","definition":"","colour":"#aa3333","parent":null"##.into(),
        // References to the wrong kind of thing.
        format!(r##""change":"add-code","name":"x","definition":"","colour":"#aa3333","parent":"{memo}""##),
        format!(r#""change":"add-coding","source":"{code}","code":"{code}","start":0,"end":3"#),
        format!(r#""change":"add-coding","source":"{source}","code":"{source}","start":0,"end":3"#),
        // Passages that aren't there.
        format!(r#""change":"add-coding","source":"{source}","code":"{code}","start":0,"end":99999"#),
        format!(r#""change":"add-coding","source":"{source}","code":"{code}","start":5,"end":2"#),
        format!(r#""change":"add-reading","source":"{source}","start":3,"end":3,"text":"x""#),
        // Edits that replace something else, or nothing.
        format!(r#""change":"edit-code","code":"{code}","set":{{"name":"x"}},"replaces":{{"name":["{title}"]}}"#),
        format!(r#""change":"edit-code","code":"{code}","set":{{"name":"x"}},"replaces":{{"definition":["{code}"]}}"#),
        format!(r#""change":"edit-code","code":"{code}","set":{{"name":"x"}},"replaces":{{"name":[]}}"#),
        format!(r#""change":"edit-code","code":"{code}","set":{{"title":"x"}},"replaces":{{"title":["{code}"]}}"#),
        format!(r#""change":"edit-memo","memo":"{code}","set":{{"text":"x"}},"replaces":{{"text":["{code}"]}}"#),
        format!(r#""change":"delete-code","code":"{code}","replaces":{{"name":["{code}"]}}"#),
        // Removing what isn't a coding.
        format!(r#""change":"remove-coding","removes":["{code}"]"#),
        // A second beginning.
        r#""change":"create-project","name":"Mine""#.into(),
    ] {
        let line = s.line(&parts);
        s.assert_refused(line);
    }
    // Explanations and puzzles that point at the wrong things, or say what they can't.
    let status = |value: &str| {
        format!(r#""change":"edit-explanation","explanation":"{e}","set":{{"status":"{value}"}},"replaces":{{"status":["{e}"]}}"#)
    };
    let answer = |value: &str| {
        format!(r#""change":"edit-puzzle","puzzle":"{p}","set":{{"answer":"{value}"}},"replaces":{{"answer":["{p}"]}}"#)
    };
    for parts in [
        r#""change":"add-explanation","statement":" ""#.to_string(),
        r#""change":"add-explanation","statement":"a\u0007""#.into(),
        status("proven"),
        status("rejected"),
        status("rejected\\n "),
        answer(""),
        answer("strand:explanation/x"),
        answer(&format!("strand:explanation/{code}")),
        format!(r#""change":"edit-explanation","explanation":"{e}","set":{{"answer":null}},"replaces":{{"answer":["{e}"]}}"#),
        format!(r#""change":"edit-puzzle","puzzle":"{e}","set":{{"answer":"x"}},"replaces":{{"answer":["{e}"]}}"#),
        format!(r#""change":"delete-explanation","explanation":"{e}","replaces":{{"status":["{e}"]}}"#),
        format!(r#""change":"add-rival","explanations":["{e}","{e}"]"#),
        format!(r#""change":"add-rival","explanations":["{}","{}"]"#, e.min(code), e.max(code)),
        format!(r#""change":"add-evidence","explanation":"{code}","source":"{source}","start":0,"end":3,"bearing":"supports","why":"""#),
        format!(r#""change":"add-evidence","explanation":"{e}","source":"{source}","start":0,"end":999,"bearing":"supports","why":"""#),
        format!(r#""change":"add-puzzle","source":"{source}","start":4,"end":4,"text":"x""#),
        format!(r#""change":"remove-puzzle","removes":["{p}"]"#),
        format!(r#""change":"remove-evidence","removes":["{p}"]"#),
    ] {
        let line = s.line(&parts);
        s.assert_refused(line);
    }
    // Signed by something that isn't a person, or with an impossible time.
    let note = r#""change":"note","text":"x""#;
    for (by, at) in [(code, AT), (ben, "2027-13-08T09:15:02.123456Z"), (ana, "yesterday")] {
        s.assert_refused(format!(r#"{{{note},"by":"{by}","on":"{DEVICE}","at":"{at}"}}"#));
    }
    s.assert_refused(format!(r#"{{{note},"on":"{DEVICE}","at":"{AT}"}}"#));
}

#[test]
fn someone_elses_coding_cannot_be_removed() {
    let mut s = scene();
    let coding = s.t.ana.project.add_coding(s.t.source, s.code, 0, 7, "I never").unwrap();
    let line = s.line(&format!(r#""change":"remove-coding","removes":["{coding}"]"#));
    s.assert_refused(line);
    assert_eq!(s.t.ana.state().codings.len(), 1);
}

#[test]
fn what_builds_on_something_refused_is_refused_too() {
    let mut s = scene();
    let bad = s.line(r#""change":"add-code","name":"x","definition":"","colour":"red","parent":null"#);
    let id = Id::of(bad.as_bytes());
    let source = s.t.source;
    let child = s.line(&format!(r#""change":"add-coding","source":"{source}","code":"{id}","start":0,"end":3"#));
    // Also when the bad one comes last.
    s.push(&[child]);
    s.t.ana.receive();
    assert!(s.t.ana.snap().messages[0].contains("will be used as soon as"));
    s.push(&[bad]);
    s.t.ana.receive();
    let messages = s.t.ana.snap().messages.join("\n");
    assert!(messages.contains("2 change(s) in files from Ben were refused"), "{messages}");
}

#[test]
fn frozen_text_cannot_be_swapped() {
    let mut s = scene();
    let name = s.t.ana.files().into_iter().find(|f| f.contains("/texts/")).unwrap();
    for folder in [s.t.ana.folder.clone(), s.t.ben.folder.clone()] {
        fs::write(folder.join(&name), "I always felt safe there.\n").unwrap();
    }
    s.t.ana.receive();
    assert!(s.t.ana.project.source_text(s.t.source).unwrap().contains("never"));
    // Nor for someone who joins now: the source waits for its real text.
    let root = s.t.dir.path().join("new");
    let new = Project::join(s.t.ana.folder.to_str().unwrap(), &root).unwrap();
    assert!(new.state().sources.is_empty());
}

#[test]
fn a_pdf_cannot_be_swapped() {
    let mut t = team();
    let s = t.ana.project.add_source(page("Interview 2", "Another voice."), b"%PDF-1.4 real").unwrap();
    t.ana.share();
    copy(&t.ana.folder.clone(), &t.ben.folder);
    let name = format!("{}.pdf", Id::of(b"%PDF-1.4 real"));
    let name = t.ben.files().into_iter().find(|f| f.ends_with(&name)).unwrap();
    put(&t.ben.folder, &name, b"%PDF-1.4 fake");
    // Also not under the name of someone else.
    let other = format!("people/{}/{DEVICE}/pdfs/{}.pdf", t.ben.snap().me.unwrap().short(), Id::of(b"%PDF-1.4 real"));
    put(&t.ben.folder, &other, b"%PDF-1.4 fake");
    t.ben.receive();
    assert_eq!(t.ben.snap().without_pdf, [s]);
    assert!(t.ben.project.source_pdf(s).is_err());
    fs::remove_file(t.ben.folder.join(&name)).unwrap();
    copy(&t.ana.folder.clone(), &t.ben.folder);
    // A file of another project that strayed in here doesn't get in the way.
    let mut else_ = Project::create(&t.dir.path().join("else"), "Else", "Eve").unwrap();
    let folder = t.dir.path().join("else's copy");
    fs::create_dir(&folder).unwrap();
    else_.connect(folder.to_str().unwrap()).unwrap();
    else_.share("").unwrap();
    copy(&folder, &t.ben.folder);
    t.ben.receive();
    assert_eq!(t.ben.project.source_pdf(s).unwrap(), b"%PDF-1.4 real");
}

#[test]
fn only_pdfs_with_text_can_be_added() {
    let mut t = team();
    for (text, pdf) in [("words", &b"PK a Word file"[..]), ("  ", PDF), ("words", b"")] {
        assert!(t.ana.project.add_source(page("x", text), pdf).is_err());
    }
    assert_eq!(t.ana.state().sources.len(), 1);
}

#[test]
fn a_text_that_is_not_what_its_source_says_is_refused() {
    for (text, length) in [("abc", 4), ("a\u{7}c", 3)] {
        let mut s = scene();
        let sha = Id::of(text.as_bytes());
        let name = format!("people/{}/{DEVICE}/texts/{sha}.txt", s.ben().short());
        put(&s.t.ana.folder, &name, text.as_bytes());
        let line = s.line(&format!(
            r#""change":"add-source","title":"x","pdf":"{sha}","sha256":"{sha}","length":{length},"pages":[0],"extractor":"x""#
        ));
        s.assert_refused(line);
    }
}

#[test]
fn files_from_a_newer_version_wait_for_an_update() {
    let mut s = scene();
    let before = s.t.ana.snap().fingerprint;
    let note = s.line(r#""change":"note","text":"x""#);
    s.push_as(5, std::slice::from_ref(&note));
    let line = s.line(r#""change":"add-video","title":"x""#);
    s.push(&[line, note.clone()]);
    // A field this version doesn't know must not be quietly dropped.
    s.push(&[note.replacen("\"by\"", "\"mood\":\"glad\",\"by\"", 1)]);
    s.t.ana.receive();
    let snap = s.t.ana.snap();
    assert_eq!(snap.fingerprint, before);
    assert!(snap.messages[0].starts_with("3 files from Ben can only be read by a newer version"), "{:?}", snap.messages);
}

#[test]
fn a_file_must_be_where_it_says_it_belongs() {
    let mut s = scene();
    let line = s.line(r##""change":"add-code","name":"New","definition":"","colour":"#aa3333","parent":null"##);
    let name = s.push(&[line]);
    let bytes = fs::read(s.t.ana.folder.join(&name)).unwrap();
    fs::remove_file(s.t.ana.folder.join(&name)).unwrap();
    let moved = name.replace(DEVICE, "00000000deadbee0");
    put(&s.t.ana.folder, &moved, &bytes);
    s.t.ana.receive();
    assert_eq!(s.t.ana.state().codes.len(), 1);
    assert!(s.t.ana.snap().messages[0].contains("Strand ignores"));
}

#[test]
fn a_file_of_another_project_is_ignored() {
    let mut s = scene();
    let other = team();
    let foreign = other.ana.latest_share();
    copy(&other.ana.folder, &s.t.ana.folder);
    let before = s.t.ana.snap().fingerprint;
    s.t.ana.receive();
    assert_eq!(s.t.ana.snap().fingerprint, before);
    let messages = s.t.ana.snap().messages.join("\n");
    assert!(messages.contains("Strand ignores"), "{messages} {foreign}");
    let error = Project::join(s.t.ana.folder.to_str().unwrap(), &s.t.dir.path().join("n")).err().unwrap();
    assert!(error.to_string().contains("two different"), "{error}");
}

#[cfg(unix)]
#[test]
fn links_are_never_followed() {
    use std::os::unix::fs::symlink;
    let mut s = scene();
    let line = s.line(r##""change":"add-code","name":"New","definition":"","colour":"#aa3333","parent":null"##);
    let name = s.push(&[line]);
    let real = s.t.dir.path().join("elsewhere");
    fs::rename(s.t.ana.folder.join(&name), &real).unwrap();
    symlink(&real, s.t.ana.folder.join(&name)).unwrap();
    symlink("/", s.t.ana.folder.join("people/everything")).unwrap();
    s.t.ana.receive();
    assert_eq!(s.t.ana.state().codes.len(), 1);
}

// ---- what must not leave the computer --------------------------------------------

fn leaks(t: &Team, secret: &str) -> Vec<String> {
    let has = |b: &Vec<u8>| b.windows(secret.len()).any(|w| w == secret.as_bytes());
    list(&t.ana.folder).into_iter().filter(|(_, b)| has(b)).map(|(n, _)| n).collect()
}

#[test]
fn private_memos_are_never_shared() {
    let mut t = team();
    let secret = t.ana.project.add_memo("Hush", "Mumble", true).unwrap();
    let link = format!("See [Hush](strand:memo/{secret}).");
    let open = t.ana.project.add_memo("Open", &link, false).unwrap();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    t.ana.define(c, &link);
    t.ana.project.add_reading(t.source, 0, 7, "I never", &link).unwrap();
    t.ana.write(secret, "Mumble more");
    assert_eq!(t.ana.snap().private, [secret]);
    t.ana.project.share(&link).unwrap();
    t.settle();
    for word in ["Hush", "Mumble"] {
        assert_eq!(leaks(&t, word), Vec::<String>::new());
    }
    assert_eq!(t.ben.memo(open).text, format!("See [memo](strand:memo/{secret}).\n"));
    assert_eq!(t.ben.state().memos.len(), 1);
    let private = &t.ana.project.history(Some(secret), 9).unwrap()[0];
    assert!(private.message.ends_with("(private)"));

    // Shared as it is now; what it was before stays here.
    t.ana.project.set_private(secret, false).unwrap();
    assert_eq!(t.ana.snap().unshared, 2);
    t.ana.write(secret, "Out loud");
    t.settle();
    assert_eq!((t.ben.memo(secret).title.as_str(), t.ben.memo(secret).text.as_str()), ("Hush", "Out loud\n"));
    assert!(t.ana.project.set_private(secret, true).is_err());
    let versions = |p: &Person| p.project.history(Some(secret), 9).unwrap().len();
    assert!(versions(&t.ana) > versions(&t.ben));
}

#[test]
fn earlier_versions_of_a_private_memo_stay_here() {
    let mut t = team();
    let m = t.ana.project.add_memo("First title", "Mumble", true).unwrap();
    let now = t.ana.memo(m);
    let before = MemoBefore { title: now.title, text: now.text, heads: now.heads };
    t.ana.project.update_memo(m, "Second title", "Clear", &before).unwrap();
    t.ana.project.set_private(m, false).unwrap();
    t.settle();
    assert_eq!(t.ben.memo(m).title, "Second title");
    assert!(leaks(&t, "First title").is_empty() && leaks(&t, "Mumble").is_empty());
}

#[test]
fn a_memo_can_be_made_private_until_it_is_shared() {
    let mut t = team();
    let m = t.ana.project.add_memo("Hush", "Mumble", false).unwrap();
    assert_eq!(t.ana.snap().unsent, [m]);
    t.ana.write(m, "Mumble more");
    t.ana.project.set_private(m, true).unwrap();
    assert_eq!((t.ana.snap().unshared, t.ana.memo(m).text.as_str()), (0, "Mumble more\n"));
    t.settle();
    assert!(leaks(&t, "Hush").is_empty() && leaks(&t, "Mumble").is_empty());
}

/// Its ID is known from a link, but that gives no hold on it.
#[test]
fn a_private_memo_cannot_be_edited_from_outside() {
    let mut s = scene();
    let m = s.t.ana.project.add_memo("Hush", "Mumble", true).unwrap();
    let line = s.line(&format!(
        r#""change":"edit-memo","memo":"{m}","set":{{"text":"gotcha"}},"replaces":{{"text":["{m}"]}}"#
    ));
    s.push(&[line]);
    s.t.ana.receive();
    assert_eq!(s.t.ana.memo(m).text, "Mumble\n");
    assert_eq!(s.t.ana.state().decisions.len(), 0);
}

#[test]
fn a_memo_shared_after_a_backup_does_not_become_private_again() {
    let mut t = team();
    let m = t.ana.project.add_memo("Hush", "old", true).unwrap();
    let backup = t.dir.path().join("a.strandbackup");
    t.ana.project.back_up(&backup).unwrap();
    t.ana.project.set_private(m, false).unwrap();
    t.ana.write(m, "new");
    t.settle();
    let mut again = Project::restore(&backup, &t.dir.path().join("again")).unwrap();
    again.connect(t.ana.folder.to_str().unwrap()).unwrap();
    let snap = again.snapshot().unwrap();
    // The shared one, and what the backup had as a memo of its own.
    let texts: Vec<&str> = snap.state.memos.iter().map(|m| m.text.as_str()).collect();
    assert!(texts.contains(&"new\n") && texts.contains(&"old\n"), "{texts:?}");
    assert!(snap.private.len() == 1 && snap.private[0] != m);
}

#[test]
fn backups_stay_out_of_the_shared_folder() {
    let t = team();
    let target = t.ana.folder.join("people/a.strandbackup");
    assert!(t.ana.project.back_up(&target).is_err());
    assert!(!target.exists());
}

#[test]
fn damaged_and_doctored_backups_are_refused() {
    let t = team();
    let good = t.dir.path().join("a.strandbackup");
    t.ana.project.back_up(&good).unwrap();
    let bytes = fs::read(&good).unwrap();
    let root = t.dir.path().join("again");
    let at = bytes.windows(5).position(|w| w == b"Study").unwrap();
    let mut doctored = bytes.clone();
    doctored[at] = b's';
    for bad in [b"hello".to_vec(), bytes[..bytes.len() / 2].to_vec(), doctored] {
        let file = t.dir.path().join("b.strandbackup");
        fs::write(&file, bad).unwrap();
        assert!(Project::restore(&file, &root).is_err());
        assert!(!root.exists());
    }
}

#[test]
fn folders_that_hold_something_else_are_refused() {
    let mut t = team();
    let folder = t.dir.path().join("f");
    let mut refused = |make: &dyn Fn(), why: &str| {
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir(&folder).unwrap();
        make();
        let error = t.ana.project.connect(folder.to_str().unwrap()).unwrap_err().to_string();
        assert!(error.contains(why), "{error}");
        assert!(Project::join(folder.to_str().unwrap(), &t.dir.path().join("j")).is_err());
    };
    refused(&|| put(&folder, "thesis.docx", b"x"), "other files");
    // Projects from before: a shared git repository, and a project folder.
    refused(&|| {
        put(&folder, "HEAD", b"ref: refs/heads/main");
        fs::create_dir(folder.join("objects")).unwrap();
    }, "earlier version");
    refused(&|| put(&folder, "project.json", b"{}"), "earlier version");
    let share = |strand: u32| {
        let id = "0".repeat(64);
        let mut body = format!(
            "{{\"strand\":{strand},\"project\":\"{id}\",\"person\":\"{id}\",\"device\":\"{DEVICE}\",\"number\":1,\"previous\":null}}\n"
        );
        let sha = Id::of(body.as_bytes());
        body.push_str(&format!("{{\"changes\":0,\"sha256\":\"{sha}\"}}\n"));
        (format!("people/{}/{DEVICE}/000001-{}.strand", &id[..16], sha.short()), body)
    };
    for (strand, why) in [(2, "earlier version"), (5, "newer version")] {
        let (name, body) = share(strand);
        refused(&|| put(&folder, &name, body.as_bytes()), why);
    }
    refused(&|| put(&folder, "people/0123456789abcdef/0123456789abcdef/000001-0123456789abcdef.strand", b""), "finished arriving");
    let own = t.dir.path().join("Ana");
    assert!(t.ana.project.connect(own.to_str().unwrap()).is_err());
    assert!(t.ana.project.connect("relative").is_err());
    assert!(Project::open(&folder).is_err());
    // Still connected to where it was.
    assert_eq!(t.ana.snap().folder.as_deref(), t.ana.folder.to_str());
}

#[cfg(unix)]
#[test]
fn other_users_of_the_computer_cannot_read_projects() {
    use std::os::unix::fs::PermissionsExt;
    let t = team();
    let mode = |p: &str| fs::metadata(t.dir.path().join(p)).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode("Ana"), 0o700);
    t.ana.project.back_up(&t.dir.path().join("b")).unwrap();
    assert_eq!(mode("b"), 0o600);
}

#[test]
fn files_are_sealed_as_documented() {
    // Guards these tests: a file made by hand is otherwise like Strand's.
    let t = team();
    let bytes = fs::read(t.ana.folder.join(t.ana.latest_share())).unwrap();
    let text = String::from_utf8(bytes.clone()).unwrap();
    let lines: Vec<String> = text.lines().map(String::from).collect();
    let mut body = lines[..lines.len() - 1].join("\n");
    body.push('\n');
    let trailer: Value = serde_json::from_str(lines.last().unwrap()).unwrap();
    assert_eq!(trailer, json!({"changes": lines.len() - 2, "sha256": Id::of(body.as_bytes())}));
}
