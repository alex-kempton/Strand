//! Two people working on copies of one project, sharing through a folder.

use std::fs;
use std::path::PathBuf;

use strand_core::*;
use tempfile::TempDir;
use uuid::Uuid;

const RED: &str = "#aa3333";

struct Team {
    dir: TempDir,
    ana: Project,
    ben: Project,
    source: Source,
}

impl Team {
    fn path(&self, who: &str) -> PathBuf {
        self.dir.path().join(who)
    }
}

fn page(text: &str) -> NewSource {
    NewSource { title: "Interview 1".into(), pages: vec![text.into()], extractor: "test".into() }
}

fn team() -> Team {
    let dir = TempDir::new().unwrap();
    let shared = dir.path().join("shared");
    fs::create_dir(&shared).unwrap();
    let ana = Project::create(&dir.path().join("ana"), "Study", "Ana").unwrap();
    let source = ana.add_source(page("I never felt safe there."), Some(b"%PDF-1.4 secret")).unwrap();
    ana.connect(shared.to_str().unwrap()).unwrap();
    sync(&ana);
    let ben =
        Project::clone_from(shared.to_str().unwrap(), &dir.path().join("ben"), None).unwrap();
    ben.join_as_new("Ben").unwrap();
    Team { dir, ana, ben, source }
}

fn sync(p: &Project) -> Vec<String> {
    match p.sync(None, &[]).unwrap() {
        SyncOutcome::Done { notices, .. } => notices,
        SyncOutcome::Conflicts { conflicts } => panic!("unexpected conflicts: {conflicts:?}"),
    }
}

fn conflicts(p: &Project) -> Vec<Conflict> {
    match p.sync(None, &[]).unwrap() {
        SyncOutcome::Conflicts { conflicts } => conflicts,
        done => panic!("expected conflicts, got {done:?}"),
    }
}

fn answer(c: &Conflict, take: Side) -> Resolution {
    Resolution {
        path: c.path.clone(),
        field: c.field.clone(),
        mine: c.mine.clone(),
        theirs: c.theirs.clone(),
        take,
    }
}

fn code(p: &Project, id: Uuid) -> Code {
    p.snapshot().unwrap().codes.into_iter().find(|c| c.id == id).expect("code exists")
}

/// Everything both people should agree on.
fn shared_view(p: &Project) -> String {
    let s = p.snapshot().unwrap();
    serde_json::to_string(&(s.project, s.coders, s.sources, s.codes, s.codings, s.memos, s.readings)).unwrap()
}

fn assert_converged(t: &Team) {
    assert_eq!(shared_view(&t.ana), shared_view(&t.ben));
    assert_eq!(t.ana.snapshot().unwrap().unsynced, 0);
    assert_eq!(t.ben.snapshot().unwrap().unsynced, 0);
}

#[test]
fn both_code_the_same_passage_differently() {
    let t = team();
    let trust = t.ana.add_code("Trust", RED, None).unwrap();
    let fear = t.ben.add_code("Fear", RED, None).unwrap();
    t.ana.add_coding(t.source.id, trust.id, 0, 12, "I never felt").unwrap();
    t.ben.add_coding(t.source.id, fear.id, 2, 17, "never felt safe").unwrap();
    sync(&t.ana);
    assert!(sync(&t.ben).is_empty());
    sync(&t.ana);
    assert_converged(&t);
    let s = t.ana.snapshot().unwrap();
    assert_eq!(s.codings.len(), 2);
    assert_ne!(s.codings[0].coder, s.codings[1].coder);
}

#[test]
fn different_fields_of_one_code_merge_silently() {
    let t = team();
    let c = t.ana.add_code("Trust", RED, None).unwrap();
    sync(&t.ana);
    sync(&t.ben);
    t.ana.update_code(Code { name: "Institutional trust".into(), ..c.clone() }).unwrap();
    t.ben.update_code(Code { definition: "Faith in others".into(), ..c.clone() }).unwrap();
    sync(&t.ana);
    sync(&t.ben);
    sync(&t.ana);
    assert_converged(&t);
    let merged = code(&t.ana, c.id);
    assert_eq!(merged.name, "Institutional trust");
    assert_eq!(merged.definition, "Faith in others");
}

#[test]
fn rival_definitions_are_put_to_the_user() {
    let t = team();
    let c = t.ana.add_code("Trust", RED, None).unwrap();
    sync(&t.ana);
    sync(&t.ben);
    t.ana.update_code(Code { definition: "A".into(), ..c.clone() }).unwrap();
    t.ben.update_code(Code { definition: "B".into(), ..c.clone() }).unwrap();
    sync(&t.ana);

    let found = conflicts(&t.ben);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].field.as_deref(), Some("definition"));
    assert_eq!((found[0].mine.as_str(), found[0].theirs.as_str()), (Some("B"), Some("A")));
    assert_eq!(found[0].their_name, "Ana");
    // Asking changes nothing.
    assert_eq!(code(&t.ben, c.id).definition, "B");

    // Ana changes her mind before Ben answers: his answer no longer applies.
    t.ana.update_code(Code { definition: "A2".into(), ..c.clone() }).unwrap();
    sync(&t.ana);
    let stale = [answer(&found[0], Side::Theirs)];
    let again = match t.ben.sync(None, &stale).unwrap() {
        SyncOutcome::Conflicts { conflicts } => conflicts,
        done => panic!("applied a stale answer: {done:?}"),
    };
    assert_eq!(again[0].theirs, "A2");

    t.ben.sync(None, &[answer(&again[0], Side::Mine)]).unwrap();
    sync(&t.ana);
    assert_converged(&t);
    assert_eq!(code(&t.ana, c.id).definition, "B");
}

#[test]
fn a_code_deleted_by_one_and_used_by_the_other_survives() {
    for user_syncs_first in [true, false] {
        let t = team();
        let c = t.ana.add_code("Trust", RED, None).unwrap();
        sync(&t.ana);
        sync(&t.ben);
        t.ana.delete_code(c.id).unwrap();
        t.ben.add_coding(t.source.id, c.id, 0, 7, "I never").unwrap();
        let notices = if user_syncs_first {
            sync(&t.ben);
            sync(&t.ana)
        } else {
            sync(&t.ana);
            sync(&t.ben)
        };
        assert!(notices[0].contains("used by another"), "{notices:?}");
        sync(&t.ana);
        sync(&t.ben);
        assert_converged(&t);
        assert_eq!(code(&t.ana, c.id).name, "Trust");
    }
}

#[test]
fn a_parent_deleted_while_gaining_a_child_survives() {
    let t = team();
    let parent = t.ana.add_code("Parent", RED, None).unwrap();
    sync(&t.ana);
    sync(&t.ben);
    t.ana.delete_code(parent.id).unwrap();
    let child = t.ben.add_code("Child", RED, Some(parent.id)).unwrap();
    sync(&t.ana);
    assert_eq!(sync(&t.ben).len(), 1);
    sync(&t.ana);
    assert_converged(&t);
    assert_eq!(code(&t.ana, child.id).parent, Some(parent.id));
}

#[test]
fn a_code_deleted_by_one_and_edited_by_the_other_survives() {
    let t = team();
    let c = t.ana.add_code("Trust", RED, None).unwrap();
    sync(&t.ana);
    sync(&t.ben);
    t.ana.delete_code(c.id).unwrap();
    t.ben.update_code(Code { definition: "D".into(), ..c.clone() }).unwrap();
    sync(&t.ana);
    assert_eq!(sync(&t.ben).len(), 1);
    sync(&t.ana);
    assert_converged(&t);
    assert_eq!(code(&t.ana, c.id).definition, "D");
}

#[test]
fn opposite_moves_do_not_make_a_loop() {
    let t = team();
    let a = t.ana.add_code("A", RED, None).unwrap();
    let b = t.ana.add_code("B", RED, None).unwrap();
    sync(&t.ana);
    sync(&t.ben);
    t.ana.update_code(Code { parent: Some(b.id), ..a.clone() }).unwrap();
    t.ben.update_code(Code { parent: Some(a.id), ..b.clone() }).unwrap();
    sync(&t.ana);
    assert!(sync(&t.ben)[0].contains("top level"));
    sync(&t.ana);
    assert_converged(&t);
    let top = [a.id, b.id].iter().filter(|id| code(&t.ana, **id).parent.is_none()).count();
    assert_eq!(top, 1);
}

#[test]
fn same_named_codes_are_both_kept_and_mentioned() {
    let t = team();
    t.ana.add_code("Trust", RED, None).unwrap();
    t.ben.add_code("trust", RED, None).unwrap();
    sync(&t.ana);
    assert_eq!(sync(&t.ben).len(), 1);
    sync(&t.ana);
    assert_converged(&t);
    assert_eq!(t.ana.snapshot().unwrap().codes.len(), 2);
}

#[test]
fn frozen_text_survives_git_line_ending_conversion() {
    let t = team();
    let repo = git2::Repository::open(t.path("ben")).unwrap();
    repo.config().unwrap().set_str("core.autocrlf", "true").unwrap();
    let s = t.ana.add_source(page("line one\r\nline two"), None).unwrap();
    sync(&t.ana);
    sync(&t.ben);
    assert_eq!(t.ben.source_text(s.id).unwrap(), "line one\nline two\n");
}

#[test]
fn local_tampering_is_caught_and_can_be_undone() {
    let t = team();
    let file = t.path("ana").join(format!("sources/{}/content.txt", t.source.id));
    fs::write(&file, "I always felt safe there.\n").unwrap();
    assert!(t.ana.source_text(t.source.id).is_err());
    assert!(t.ana.sync(None, &[]).is_err());
    t.ana.restore_sources().unwrap();
    assert!(t.ana.source_text(t.source.id).unwrap().contains("never"));
    sync(&t.ana);
}

#[test]
fn tampering_with_plain_git_is_refused_by_colleagues() {
    let t = team();
    // Rewrite both the text and its hash, and push with ordinary git calls.
    let repo = git2::Repository::open(t.path("ana")).unwrap();
    let dir = format!("sources/{}", t.source.id);
    let text = "I always felt safe there.\n";
    let forged =
        Source { sha256: sha256_hex(text.as_bytes()), length: text.len(), ..t.source.clone() };
    fs::write(t.path("ana").join(&dir).join("content.txt"), text).unwrap();
    fs::write(
        t.path("ana").join(&dir).join("source.json"),
        serde_json::to_string(&forged).unwrap(),
    )
    .unwrap();
    let mut index = repo.index().unwrap();
    index.add_all(["sources"], git2::IndexAddOption::DEFAULT, None).unwrap();
    let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
    let head = repo.head().unwrap().peel_to_commit().unwrap();
    let sig = git2::Signature::now("x", "x@x").unwrap();
    repo.commit(Some("HEAD"), &sig, &sig, "x", &tree, &[&head]).unwrap();
    repo.find_remote("origin")
        .unwrap()
        .push(&["refs/heads/main:refs/heads/main"], None)
        .unwrap();

    let error = t.ben.sync(None, &[]).unwrap_err().to_string();
    assert!(error.contains("frozen source was changed"), "{error}");
    assert!(t.ben.source_text(t.source.id).unwrap().contains("never"));
}

#[test]
fn originals_and_identity_stay_off_the_shared_copy() {
    let t = team();
    let local = t.path("ana").join(format!(".strand/originals/{}.pdf", t.source.id));
    assert_eq!(fs::read(local).unwrap(), b"%PDF-1.4 secret");
    assert!(!t.path("ben").join(".strand/originals").exists());
    let repo = git2::Repository::open_bare(t.path("shared")).unwrap();
    repo.odb()
        .unwrap()
        .foreach(|id| {
            let odb = repo.odb().unwrap();
            let object = odb.read(*id).unwrap();
            assert!(!object.data().windows(6).any(|w| w == b"secret"));
            true
        })
        .unwrap();
}

#[test]
fn people_can_only_remove_their_own_coding() {
    let t = team();
    let c = t.ana.add_code("Trust", RED, None).unwrap();
    let coding = t.ana.add_coding(t.source.id, c.id, 0, 7, "I never").unwrap();
    sync(&t.ana);
    sync(&t.ben);
    assert!(t.ben.remove_coding(t.source.id, coding.file.id).is_err());
    assert!(t.ben.delete_code(c.id).is_err());
    t.ana.remove_coding(t.source.id, coding.file.id).unwrap();
    sync(&t.ana);
    sync(&t.ben);
    assert_converged(&t);
    t.ben.delete_code(c.id).unwrap();
}

#[test]
fn selections_must_match_the_frozen_text() {
    let t = team();
    let c = t.ana.add_code("Trust", RED, None).unwrap();
    assert!(t.ana.add_coding(t.source.id, c.id, 0, 7, "I ALWAYS").is_err());
    assert!(t.ana.add_coding(t.source.id, c.id, 5, 5, "").is_err());
    assert!(t.ana.add_coding(t.source.id, c.id, 9, 3, "").is_err());
}

#[test]
fn offsets_count_code_points() {
    let t = team();
    let s = t.ana.add_source(page("😀 e\u{301}t\u{e9} fine"), None).unwrap();
    let c = t.ana.add_code("X", RED, None).unwrap();
    t.ana.add_coding(s.id, c.id, 2, 5, "\u{e9}t\u{e9}").unwrap();
}

fn memo(p: &Project, id: Uuid) -> Memo {
    p.snapshot().unwrap().memos.into_iter().find(|m| m.info.id == id).expect("memo exists")
}

/// Ana and Ben both have a memo of three paragraphs.
fn team_with_memo() -> (Team, Memo) {
    let t = team();
    let m = t.ana.add_memo("Ideas", "one\n\ntwo\n\nthree").unwrap();
    sync(&t.ana);
    sync(&t.ben);
    (t, m)
}

#[test]
fn edits_to_different_paragraphs_of_a_memo_combine() {
    let (t, m) = team_with_memo();
    t.ana.update_memo(m.info.id, "Ideas", "ONE\n\ntwo\n\nthree", &m.text).unwrap();
    t.ben.update_memo(m.info.id, "Better ideas", "one\n\ntwo\n\nTHREE", &m.text).unwrap();
    sync(&t.ana);
    sync(&t.ben);
    sync(&t.ana);
    assert_converged(&t);
    let merged = memo(&t.ana, m.info.id);
    assert_eq!(merged.text, "ONE\n\ntwo\n\nTHREE\n");
    assert_eq!(merged.info.title, "Better ideas");
}

#[test]
fn clashing_memo_edits_can_all_be_kept() {
    for (take, expected) in [
        (Side::Mine, "one\n\nBEN\n\nthree\n"),
        (Side::Theirs, "one\n\nANA\n\nthree\n"),
        (Side::Both, "one\n\nBEN\nANA\n\nthree\n"),
    ] {
        let (t, m) = team_with_memo();
        t.ana.update_memo(m.info.id, "Ideas", "one\n\nANA\n\nthree", &m.text).unwrap();
        t.ben.update_memo(m.info.id, "Ideas", "one\n\nBEN\n\nthree", &m.text).unwrap();
        sync(&t.ana);
        let found = conflicts(&t.ben);
        assert!(found[0].can_keep_both);
        assert_eq!(found[0].subject, "Memo \u{201c}Ideas\u{201d}");
        t.ben.sync(None, &[answer(&found[0], take)]).unwrap();
        sync(&t.ana);
        assert_converged(&t);
        assert_eq!(memo(&t.ana, m.info.id).text, expected);
        assert!(t.ana.history(Some(m.info.id), 9).unwrap()[0].message.contains("kept"));
    }
}

#[test]
fn a_memo_deleted_by_one_and_edited_by_the_other_survives() {
    for rename in [true, false] {
        let (t, m) = team_with_memo();
        t.ana.delete_memo(m.info.id).unwrap();
        let (title, text) = if rename { ("New", m.text.as_str()) } else { ("Ideas", "new") };
        t.ben.update_memo(m.info.id, title, text, &m.text).unwrap();
        sync(&t.ana);
        assert_eq!(sync(&t.ben).len(), 1);
        sync(&t.ana);
        assert_converged(&t);
        assert_eq!(memo(&t.ana, m.info.id).info.title, title);
    }
}

#[test]
fn saving_a_memo_never_overwrites_what_a_sync_brought() {
    let (t, m) = team_with_memo();
    t.ana.update_memo(m.info.id, "Ideas", "ONE\n\ntwo\n\nthree", &m.text).unwrap();
    sync(&t.ana);
    sync(&t.ben);
    // Ben was still typing in the old version when the sync finished.
    t.ben.update_memo(m.info.id, "Ideas", "one\n\ntwo\n\nTHREE", &m.text).unwrap();
    assert_eq!(memo(&t.ben, m.info.id).text, "ONE\n\ntwo\n\nTHREE\n");
    t.ben.update_memo(m.info.id, "Ideas", "uno\n\ntwo\n\nthree", &m.text).unwrap();
    let text = memo(&t.ben, m.info.id).text;
    assert!(text.contains("uno") && text.contains("ONE"), "{text}");
}

#[test]
fn one_spell_of_writing_is_one_history_entry() {
    let (t, m) = team_with_memo();
    let id = m.info.id;
    let a = t.ana.update_memo(id, "Ideas", "a", &m.text).unwrap();
    let b = t.ana.update_memo(id, "Ideas", "ab", &a.text).unwrap();
    assert_eq!(t.ana.history(Some(id), 9).unwrap().len(), 2);
    // Once shared, history is never rewritten.
    sync(&t.ana);
    t.ana.update_memo(id, "Ideas", "abc", &b.text).unwrap();
    assert_eq!(t.ana.history(Some(id), 9).unwrap().len(), 3);
    sync(&t.ana);
    sync(&t.ben);
    assert_converged(&t);
}

#[test]
fn readings_of_one_passage_stand_side_by_side() {
    let t = team();
    let id = t.source.id;
    let read = |p: &Project, text| p.add_reading(id, 8, 17, "felt safe", text).unwrap();
    let first = read(&t.ana, "Safety is a feeling.");
    let again = read(&t.ana, "Or something others give you?\r\nPerhaps.");
    read(&t.ben, "She speaks in the past tense.");
    sync(&t.ana);
    assert!(sync(&t.ben).is_empty());
    sync(&t.ana);
    assert_converged(&t);
    let readings = t.ana.snapshot().unwrap().readings;
    assert_eq!(readings.len(), 3);
    assert_eq!(readings[0], first);
    assert_eq!(again.file.text, "Or something others give you?\nPerhaps.");

    assert!(t.ben.remove_reading(id, first.file.id).is_err());
    t.ana.remove_reading(id, first.file.id).unwrap();
    sync(&t.ana);
    sync(&t.ben);
    assert_converged(&t);
    assert_eq!(t.ben.snapshot().unwrap().readings.len(), 2);

    assert!(t.ana.add_reading(id, 8, 17, "felt sad!", "x").is_err());
    assert!(t.ana.add_reading(id, 8, 17, "felt safe", " \n").is_err());
}

#[test]
fn a_different_project_is_refused() {
    let t = team();
    let other = Project::create(&t.path("other"), "Other", "Cy").unwrap();
    other.connect(t.path("shared").to_str().unwrap()).unwrap();
    let error = other.sync(None, &[]).unwrap_err().to_string();
    assert!(error.contains("different Strand project"), "{error}");
}

#[test]
fn hand_edits_to_other_files_are_shared() {
    let t = team();
    fs::write(t.path("ana").join("README.md"), "ours").unwrap();
    sync(&t.ana);
    fs::write(t.path("ben").join("README.md"), "mine").unwrap();
    let found = conflicts(&t.ben);
    assert_eq!((found[0].path.as_str(), &found[0].field), ("README.md", &None));
    t.ben.sync(None, &[answer(&found[0], Side::Theirs)]).unwrap();
    assert_eq!(fs::read_to_string(t.path("ben").join("README.md")).unwrap(), "ours");
}

#[test]
fn a_failed_clone_leaves_nothing_behind() {
    let t = team();
    let empty = t.path("empty");
    git2::Repository::init_bare(&empty).unwrap();
    let target = t.path("cy");
    assert!(Project::clone_from(empty.to_str().unwrap(), &target, None).is_err());
    assert!(!target.exists());
}

#[test]
fn the_same_person_can_use_two_computers() {
    let t = team();
    let laptop =
        Project::clone_from(t.path("shared").to_str().unwrap(), &t.path("laptop"), None).unwrap();
    assert!(laptop.sync(None, &[]).is_err());
    let ana = t.ana.me().unwrap().unwrap();
    laptop.join_as_existing(ana.id).unwrap();
    let c = laptop.add_code("Trust", RED, None).unwrap();
    laptop.add_coding(t.source.id, c.id, 0, 7, "I never").unwrap();
    sync(&laptop);
    sync(&t.ana);
    assert_eq!(t.ana.snapshot().unwrap().codings[0].coder, ana.id);
}

#[test]
fn history_reads_as_plain_language() {
    let t = team();
    let c = t.ana.add_code("Trust", RED, None).unwrap();
    t.ana.update_code(Code { definition: "D".into(), ..c.clone() }).unwrap();
    let h = t.ana.history(Some(c.id), 50).unwrap();
    assert_eq!(h.len(), 2);
    assert_eq!(h[0].author, "Ana");
    assert_eq!(h[0].message, "Code \u{201c}Trust\u{201d}: changed its definition to \u{201c}D\u{201d}");
}

#[test]
fn choices_made_while_syncing_are_in_the_history() {
    let t = team();
    let c = t.ana.add_code("Trust", RED, None).unwrap();
    sync(&t.ana);
    sync(&t.ben);
    t.ana.update_code(Code { definition: "A".into(), ..c.clone() }).unwrap();
    t.ben.update_code(Code { definition: "B".into(), ..c.clone() }).unwrap();
    sync(&t.ana);
    let found = conflicts(&t.ben);
    t.ben.sync(None, &[answer(&found[0], Side::Theirs)]).unwrap();
    sync(&t.ana);
    let expected = "Code \u{201c}Trust\u{201d}: kept Ana's definition over their own";
    for code in [None, Some(c.id)] {
        let latest = &t.ana.history(code, 50).unwrap()[0];
        assert_eq!((latest.author.as_str(), latest.message.as_str()), ("Ben", expected));
    }
}

/// Needs the internet: `cargo test -- --ignored`. Checks that encryption and
/// certificates work on this system, using any public repository.
#[test]
#[ignore]
fn encrypted_connections_work() {
    let dir = TempDir::new().unwrap();
    let url = "https://github.com/octocat/Hello-World.git";
    let error = Project::clone_from(url, &dir.path().join("x"), None).err().unwrap().to_string();
    assert!(error.contains("no Strand project"), "{error}");
}

/// An impostor's certificate must be refused, not just a missing one.
#[test]
#[ignore]
fn false_certificates_are_refused() {
    let dir = TempDir::new().unwrap();
    let url = "https://wrong.host.badssl.com/a.git";
    let error = Project::clone_from(url, &dir.path().join("x"), None).err().unwrap().to_string();
    assert!(error.to_lowercase().contains("certificate"), "{error}");
}
