//! What someone with access to the shared repository could try with plain git,
//! bypassing Strand. Ana is the victim; Mallory is a colleague.

use std::fs;
use std::path::{Path, PathBuf};

use git2::{Repository, Signature};
use strand_core::*;
use tempfile::TempDir;
use uuid::Uuid;

const PDF: &[u8] = b"%PDF-1.4 participant's real name";

struct Scene {
    dir: TempDir,
    ana: Project,
    source: Source,
    code: Code,
}

fn source(text: &str) -> NewSource {
    NewSource { title: "Interview".into(), pages: vec![text.into()], extractor: "t".into() }
}

fn scene() -> Scene {
    let dir = TempDir::new().unwrap();
    let shared = dir.path().join("shared");
    fs::create_dir(&shared).unwrap();
    let ana = Project::create(&dir.path().join("ana"), "Study", "Ana").unwrap();
    let source = ana.add_source(source("I never felt safe."), Some(PDF)).unwrap();
    let code = ana.add_code("Trust", "#aa3333", None).unwrap();
    ana.connect(shared.to_str().unwrap()).unwrap();
    ana.sync(None, &[]).unwrap();
    Scene { dir, ana, source, code }
}

impl Scene {
    fn root(&self) -> PathBuf {
        self.dir.path().join("ana")
    }
    fn shared(&self) -> String {
        self.dir.path().join("shared").display().to_string()
    }
    /// Push arbitrary files with ordinary git, as Mallory.
    fn push(&self, files: &[(&str, &str)]) {
        let dir = self.dir.path().join(Uuid::new_v4().to_string());
        let repo = Repository::clone(&self.shared(), &dir).unwrap();
        for (path, content) in files {
            let full = dir.join(path);
            fs::create_dir_all(full.parent().unwrap()).unwrap();
            fs::write(full, content).unwrap();
        }
        let mut index = repo.index().unwrap();
        for (path, _) in files {
            index.add_path(Path::new(path)).unwrap();
        }
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        let sig = Signature::now("Mallory", "m@x").unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "x", &tree, &[&head]).unwrap();
        repo.find_remote("origin").unwrap().push(&["refs/heads/main"], None).unwrap();
    }
    /// Ana's copy refuses it and stays exactly as usable as before.
    fn assert_refused(&self, files: &[(&str, &str)]) {
        let before = serde_json::to_string(&self.ana.snapshot().unwrap().codes).unwrap();
        self.push(files);
        assert!(self.ana.sync(None, &[]).is_err(), "accepted {files:?}");
        let after = serde_json::to_string(&self.ana.snapshot().unwrap().codes).unwrap();
        assert_eq!(before, after);
        let target = self.dir.path().join("newcomer");
        assert!(Project::clone_from(&self.shared(), &target, None).is_err());
        assert!(!target.exists());
    }
}

fn shared_contains(s: &Scene, needle: &[u8]) -> bool {
    let repo = Repository::open_bare(s.shared()).unwrap();
    let odb = repo.odb().unwrap();
    let mut found = false;
    odb.foreach(|id| {
        found |= odb.read(*id).unwrap().data().windows(needle.len()).any(|w| w == needle);
        true
    })
    .unwrap();
    found
}

#[test]
fn unignoring_the_private_folder_does_not_leak_original_pdfs() {
    let s = scene();
    s.push(&[(".gitignore", "")]);
    let _ = s.ana.sync(None, &[]);
    let _ = s.ana.sync(None, &[]);
    assert!(!shared_contains(&s, PDF));
}

#[test]
fn a_locally_changed_gitignore_does_not_leak_original_pdfs() {
    let s = scene();
    fs::write(s.root().join(".gitignore"), "").unwrap();
    let _ = s.ana.sync(None, &[]);
    assert!(!shared_contains(&s, PDF));
}

#[test]
fn stray_files_in_the_project_folder_are_not_shared() {
    let s = scene();
    fs::write(s.root().join("consent forms.docx"), "real names here").unwrap();
    s.ana.sync(None, &[]).unwrap();
    assert!(!shared_contains(&s, b"real names here"));
}

#[test]
fn the_private_folder_cannot_be_overwritten() {
    let s = scene();
    let me = s.ana.me().unwrap().unwrap();
    let pdf = format!(".strand/originals/{}.pdf", s.source.id);
    let id = Uuid::new_v4();
    s.push(&[
        (&pdf, "gone"),
        (".strand/me.json", &format!("{{\"coder\":\"{id}\"}}")),
        (&format!("coders/{id}.json"), &format!("{{\"id\":\"{id}\",\"name\":\"Bob\"}}")),
    ]);
    let _ = s.ana.sync(None, &[]);
    assert_eq!(fs::read(s.root().join(pdf)).unwrap(), PDF);
    assert_eq!(s.ana.me().unwrap(), Some(me));
}

#[test]
fn original_pdfs_are_neither_sent_nor_accepted() {
    let s = scene();
    let path = format!("sources/{}/original.pdf", s.source.id);
    fs::write(s.root().join(&path), PDF).unwrap();
    s.ana.sync(None, &[]).unwrap();
    assert!(!shared_contains(&s, PDF));
    s.assert_refused(&[(&path, "%PDF")]);
}

#[test]
fn unexpected_files_are_refused() {
    for path in [".STRAND/me.json", "sources/.gitattributes", "run.command", "codes/x.json", ".gitmodules", "memos/x/run.sh"] {
        scene().assert_refused(&[(path, "x")]);
    }
}

#[test]
fn damaged_or_mislabelled_data_is_refused() {
    let id = Uuid::new_v4();
    let path = format!("codes/{id}.json");
    let code = |id: Uuid, colour: &str| {
        format!(r#"{{"id":"{id}","name":"x","definition":"","colour":"{colour}","parent":null}}"#)
    };
    scene().assert_refused(&[(&path, "not json")]);
    scene().assert_refused(&[(&path, &code(Uuid::new_v4(), "#aa3333"))]);
    scene().assert_refused(&[(&path, &code(id, "url(https://evil.example/x)"))]);
}

#[test]
fn misquoted_or_anonymous_readings_are_refused() {
    for (quote, known) in [("never sad", true), ("never felt", false)] {
        let s = scene();
        let id = Uuid::new_v4();
        let me = if known { s.ana.snapshot().unwrap().me.unwrap() } else { Uuid::new_v4() };
        let path = format!("readings/{}/{me}/{id}.json", s.source.id);
        let end = 2 + quote.len();
        let file = format!(
            r#"{{"id":"{id}","start":2,"end":{end},"quote":"{quote}","text":"x","created_at":""}}"#
        );
        s.assert_refused(&[(&path, &file)]);
    }
}

#[test]
fn half_a_memo_is_refused() {
    let id = Uuid::new_v4();
    scene().assert_refused(&[(&format!("memos/{id}/text.md"), "x")]);
}

#[test]
fn misquoted_passages_are_refused() {
    for (start, end, quote) in [(0, 7, "I always"), (5, 2, ""), (0, 99_999, "I never")] {
        let s = scene();
        let id = Uuid::new_v4();
        let coder = s.ana.me().unwrap().unwrap().id;
        s.assert_refused(&[(
            &format!("codings/{}/{coder}/{id}.json", s.source.id),
            &format!(
                r#"{{"id":"{id}","code":"{}","start":{start},"end":{end},"quote":"{quote}","created_at":""}}"#,
                s.code.id
            ),
        )]);
    }
}

#[test]
fn rewriting_the_shared_history_cannot_swap_frozen_text() {
    let s = scene();
    // Start again from before the interview was added, with other words in it.
    let repo = Repository::open_bare(s.shared()).unwrap();
    let mut first = repo.find_reference("refs/heads/main").unwrap().peel_to_commit().unwrap();
    while first.parent_count() > 0 {
        first = first.parent(0).unwrap();
    }
    repo.reference("refs/heads/main", first.id(), true, "").unwrap();
    let text = "I always felt safe.\n";
    let forged =
        Source { sha256: sha256_hex(text.as_bytes()), length: text.len(), ..s.source.clone() };
    let dir = format!("sources/{}", s.source.id);
    s.push(&[
        (&format!("{dir}/content.txt"), text),
        (&format!("{dir}/source.json"), &serde_json::to_string(&forged).unwrap()),
    ]);
    let error = s.ana.sync(None, &[]).unwrap_err().to_string();
    assert!(error.contains("frozen source was changed"), "{error}");
    assert!(s.ana.source_text(s.source.id).unwrap().contains("never"));
}

#[test]
fn a_hidden_second_destination_is_refused() {
    let s = scene();
    let elsewhere = s.dir.path().join("elsewhere");
    Repository::init_bare(&elsewhere).unwrap();
    let repo = Repository::open(s.root()).unwrap();
    repo.remote_set_pushurl("origin", Some(elsewhere.to_str().unwrap())).unwrap();
    assert!(s.ana.sync(None, &[]).is_err());
}

#[test]
fn passwords_are_never_sent_unencrypted() {
    let s = scene();
    for url in ["http://git.example.org/a.git", "git://git.example.org/a.git", "https://ana:secret@git.example.org/a.git"] {
        assert!(s.ana.connect(url).is_err(), "{url}");
        let creds = Credentials { username: "a".into(), password: "b".into() };
        let error = Project::clone_from(url, &s.dir.path().join("c"), Some(&creds)).err().unwrap();
        assert!(error.to_string().contains("https"), "{error}");
        assert!(!error.to_string().contains("secret"));
    }
}

#[cfg(unix)]
#[test]
fn other_users_of_the_computer_cannot_read_private_files() {
    use std::os::unix::fs::PermissionsExt;
    let s = scene();
    let mode = |p: PathBuf| fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(s.root()) & 0o007, 0, "project folder");
    assert_eq!(mode(s.root().join(".strand")), 0o700);
    assert_eq!(mode(Path::new(&s.shared()).join("objects")) & 0o007, 0, "shared folder");
}
