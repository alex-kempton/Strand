//! People who each have their own copy of the shared folder, as OneDrive and
//! Nextcloud give them. A test decides which files arrive where, and when.
#![allow(dead_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use strand_core::*;
use tempfile::TempDir;

pub const RED: &str = "#aa3333";
pub const TEXT: &str = "I never felt safe there.";

pub struct Person {
    pub project: Project,
    pub folder: PathBuf,
}

pub struct Team {
    pub dir: TempDir,
    pub ana: Person,
    pub ben: Person,
    pub cy: Person,
    pub source: Id,
}

pub const PDF: &[u8] = b"%PDF-1.4 as it looks";

pub fn page(title: &str, text: &str) -> NewSource {
    NewSource { title: title.into(), pages: vec![text.into()], extractor: "test".into() }
}

impl Person {
    pub fn share(&mut self) -> usize {
        self.project.share("").unwrap()
    }
    pub fn receive(&mut self) -> bool {
        self.project.receive().unwrap()
    }
    pub fn state(&self) -> &State {
        self.project.state()
    }
    pub fn snap(&self) -> Snapshot {
        self.project.snapshot().unwrap()
    }
    pub fn code(&self, id: Id) -> Code {
        self.state().codes.iter().find(|c| c.id == id).expect("code exists").clone()
    }
    pub fn explanation(&self, id: Id) -> Explanation {
        self.state().thinking.explanations.iter().find(|e| e.id == id).expect("explanation exists").clone()
    }
    pub fn puzzle(&self, id: Id) -> Puzzle {
        self.state().thinking.puzzles.iter().find(|p| p.id == id).expect("puzzle exists").clone()
    }
    /// Change an explanation from what is shown now.
    pub fn explain(&mut self, id: Id, change: impl FnOnce(&mut ExplanationEdit)) -> Result<()> {
        let now = self.explanation(id);
        let before = ExplanationEdit { statement: now.statement, status: now.status };
        let mut after = before.clone();
        change(&mut after);
        let heads = self.one_version(id, now.heads);
        self.project.update_explanation(id, after, &before, &heads)
    }
    pub fn answer(&mut self, id: Id, answer: Option<&str>) -> Result<()> {
        let heads = self.one_version(id, self.puzzle(id).heads);
        self.project.answer_puzzle(id, answer, &heads)
    }
    pub fn memo(&self, id: Id) -> Memo {
        self.state().memos.iter().find(|m| m.id == id).expect("memo exists").clone()
    }
    /// Change a code from what is shown now.
    pub fn edit(&mut self, id: Id, change: impl FnOnce(&mut CodeEdit)) {
        let now = self.code(id);
        let before = CodeEdit {
            name: now.name,
            definition: now.definition,
            colour: now.colour,
            parent: now.parent,
        };
        let mut after = before.clone();
        change(&mut after);
        let heads = self.one_version(id, now.heads);
        self.project.update_code(id, after, &before, &heads).unwrap();
    }
    pub fn define(&mut self, id: Id, definition: &str) {
        self.edit(id, |c| c.definition = definition.into());
    }
    pub fn write(&mut self, id: Id, text: &str) {
        let mut now = self.memo(id);
        now.heads = self.one_version(id, now.heads);
        self.write_from(&now, text);
    }
    /// In a disagreement, people continue one of the versions.
    fn one_version(&self, id: Id, mut heads: Heads) -> Heads {
        for d in self.state().decisions.iter().filter(|d| d.item == id) {
            heads.insert(d.field, d.versions[0].ids.clone());
        }
        heads
    }
    pub fn write_from(&mut self, before: &Memo, text: &str) {
        let seen = MemoBefore {
            title: before.title.clone(),
            text: before.text.clone(),
            heads: before.heads.clone(),
        };
        self.project.update_memo(before.id, &before.title, text, &seen).unwrap();
    }
    /// Choose the version that says `value`.
    pub fn choose(&mut self, value: &str) {
        let d = self.state().decisions[0].clone();
        let ids: Vec<Id> = d.versions.iter().flat_map(|v| v.ids.clone()).collect();
        self.project.decide(d.item, d.field, &ids, value.into()).unwrap();
    }
    pub fn files(&self) -> Vec<String> {
        list(&self.folder).into_keys().collect()
    }
    /// The newest share file in this copy of the folder made by its owner.
    pub fn latest_share(&self) -> String {
        let me = self.snap().me.unwrap().short();
        let own = |f: &String| f.contains(&me) && f.ends_with(".strand");
        let mut files: Vec<(std::time::SystemTime, String)> = self
            .files()
            .into_iter()
            .filter(own)
            .map(|f| (fs::metadata(self.folder.join(&f)).unwrap().modified().unwrap(), f))
            .collect();
        files.sort();
        files.pop().expect("something was shared").1
    }
}

pub fn list(folder: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut files = BTreeMap::new();
    let mut todo = vec![folder.to_path_buf()];
    while let Some(dir) = todo.pop() {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                todo.push(path);
            } else {
                let name = path.strip_prefix(folder).unwrap().to_str().unwrap().to_string();
                files.insert(name, fs::read(&path).unwrap());
            }
        }
    }
    files
}

pub fn put(folder: &Path, name: &str, bytes: &[u8]) {
    let path = folder.join(name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, bytes).unwrap();
}

/// What OneDrive does: every file ends up in both copies. Two different files
/// with one name would mean that Strand broke its promise.
pub fn copy(from: &Path, to: &Path) {
    let there = list(to);
    for (name, bytes) in list(from) {
        match there.get(&name) {
            Some(same) => assert_eq!(*same, bytes, "{name} was written twice"),
            None => put(to, &name, &bytes),
        }
    }
}

pub fn person(dir: &Path, from: &Path, name: &str, join_as: Option<Id>) -> Person {
    let folder = dir.join(format!("{name}'s copy"));
    fs::create_dir(&folder).unwrap();
    copy(from, &folder);
    let mut project = Project::join(folder.to_str().unwrap(), &dir.join(name)).unwrap();
    match join_as {
        Some(id) => project.join_as_existing(id).unwrap(),
        None => drop(project.join_as_new(name).unwrap()),
    }
    Person { project, folder }
}

/// Ana made the project with one interview. Ben and Cy have joined.
pub fn team() -> Team {
    let dir = TempDir::new().unwrap();
    let folder = dir.path().join("Ana's copy");
    fs::create_dir(&folder).unwrap();
    let mut project = Project::create(&dir.path().join("Ana"), "Study", "Ana").unwrap();
    let source =
        project.add_source(page("Interview 1", TEXT), PDF).unwrap();
    project.connect(folder.to_str().unwrap()).unwrap();
    let mut ana = Person { project, folder };
    ana.share();
    let ben = person(dir.path(), &ana.folder, "Ben", None);
    let cy = person(dir.path(), &ana.folder, "Cy", None);
    let mut team = Team { dir, ana, ben, cy, source };
    team.settle();
    team
}

impl Team {
    pub fn all(&mut self) -> [&mut Person; 3] {
        [&mut self.ana, &mut self.ben, &mut self.cy]
    }

    /// Everything that is in some copy of the folder arrives in all of them.
    pub fn deliver(&mut self) {
        let folders: Vec<PathBuf> = self.all().iter().map(|p| p.folder.clone()).collect();
        for _ in 0..2 {
            for from in &folders {
                for to in folders.iter().filter(|to| *to != from) {
                    copy(from, to);
                }
            }
        }
    }

    /// Everyone shares, everything arrives, and everyone receives it.
    pub fn settle(&mut self) {
        for p in self.all() {
            p.share();
        }
        self.deliver();
        for p in self.all() {
            p.receive();
        }
        self.assert_same();
    }

    /// Everyone has the same project, nobody has anything left to share, and
    /// opening it again gives the same once more.
    pub fn assert_same(&mut self) {
        let first = self.ana.snap();
        for person in self.all() {
            let snap = person.snap();
            assert_eq!(snap.fingerprint, first.fingerprint);
            assert_eq!(snap.unshared, 0);
            assert_eq!(snap.messages, Vec::<String>::new());
            assert!(!person.receive(), "receiving again changed something");
        }
    }
}
