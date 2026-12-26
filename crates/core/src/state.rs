//! Working out the project from the usable changes. Uses nothing else: no clock,
//! no order of arrival, and nothing about this computer.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use serde_json::Value;

use crate::change::{
    as_id, explained_by, Field, Heads, What, CODE_FIELDS, EXPLANATION_FIELDS, MEMO_FIELDS, PUZZLE_FIELDS,
};
use crate::id::Id;
use crate::known::Known;
use crate::model::*;
use crate::text::{both, combine};

/// How far back rival versions are followed before asking people instead.
const DEEPEST: usize = 100;

type Current<'a> = HashMap<(Id, Field), Vec<Id>>;

/// With `private`, including the memos that exist only on this computer.
pub(crate) fn work_out(known: &Known, private: bool) -> State {
    let usable: Vec<_> =
        known.usable().filter(|(id, _)| private || !known.is_private(*id)).collect();
    let current = current(&usable);
    let mut state = State::default();
    let mut codings: BTreeMap<(Id, usize, usize, Id, Id), Vec<Id>> = BTreeMap::new();
    let removed: HashSet<Id> = usable
        .iter()
        .flat_map(|(_, c)| c.removes())
        .copied()
        .collect();
    let mut texts: HashMap<Id, &[char]> = HashMap::new();
    let mut codes = Vec::new();
    let mut memos = Vec::new();
    let mut readings = Vec::new();
    let mut explanations = Vec::new();
    let mut rivals: BTreeMap<([Id; 2], Id), Id> = BTreeMap::new();
    let mut evidence = Vec::new();
    let mut puzzles = Vec::new();

    for (id, change) in &usable {
        let (id, at) = (*id, &change.at);
        let by = change.by.unwrap_or(id);
        match &change.what {
            What::CreateProject { name } => state.name = name.clone(),
            What::AddPerson { name } => state.coders.push(Coder { id, name: name.clone() }),
            What::AddSource { title, pdf, sha256, length, pages, .. } => {
                texts.insert(id, known.text(*sha256).unwrap_or_default());
                state.sources.push(Source {
                    id,
                    title: title.clone(),
                    pdf: *pdf,
                    sha256: *sha256,
                    length: *length,
                    pages: pages.clone(),
                    added_by: by,
                    added_at: at.clone(),
                });
            }
            What::AddCode { .. } => codes.push(id),
            What::AddMemo {} => memos.push((id, by, at)),
            What::AddCoding { source, code, start, end } if !removed.contains(&id) => {
                codings.entry((*source, *start, *end, *code, by)).or_default().push(id);
            }
            What::AddReading { source, start, end, text } if !removed.contains(&id) => {
                readings.push((id, by, *source, *start, *end, text, at));
            }
            What::AddExplanation { .. } => explanations.push((id, by, at)),
            What::AddRival { explanations } if !removed.contains(&id) => {
                // Shown once, also if someone did this on two computers.
                let first = rivals.entry((*explanations, by)).or_insert(id);
                *first = id.min(*first);
            }
            What::AddEvidence { explanation, source, start, end, bearing, why } if !removed.contains(&id) => {
                evidence.push((id, by, *explanation, *source, *start, *end, *bearing, why, at));
            }
            What::AddPuzzle { source, start, end, text } if !removed.contains(&id) => {
                puzzles.push((id, by, *source, *start, *end, text, at));
            }
            _ => {}
        }
    }
    let quote = |source: &Id, start: usize, end: usize| -> String {
        texts.get(source).and_then(|t| t.get(start..end)).unwrap_or_default().iter().collect()
    };
    for ((source, start, end, code, coder), mut all) in codings {
        all.sort();
        let at = all.iter().filter_map(|id| known.get(*id)).map(|c| &c.at).min();
        state.codings.push(Coding {
            id: all[0],
            source,
            code,
            coder,
            start,
            end,
            quote: quote(&source, start, end),
            created_at: at.cloned().unwrap_or_default(),
            all,
        });
    }
    for (id, coder, source, start, end, text, at) in readings {
        state.readings.push(Reading {
            id,
            source,
            coder,
            start,
            end,
            quote: quote(&source, start, end),
            text: text.clone(),
            created_at: at.clone(),
        });
    }
    let fields = Fields { known, current: &current };
    fields.codes(&codes, &mut state);
    for (id, by, at) in memos {
        fields.memo(id, by, at, &mut state);
    }
    for (id, coder, explanation, source, start, end, bearing, why, at) in evidence {
        state.thinking.evidence.push(Evidence {
            id,
            explanation,
            source,
            coder,
            start,
            end,
            quote: quote(&source, start, end),
            bearing,
            why: why.clone(),
            created_at: at.clone(),
        });
    }
    let mut used: HashSet<Id> = state.thinking.evidence.iter().map(|e| e.explanation).collect();
    for (id, coder, source, start, end, text, at) in puzzles {
        let answers = fields.groups(id, Field::Answer);
        if answers.len() > 1 {
            state.decisions.push(fields.decision(id, Field::Answer, &beginning(text), &answers));
        }
        used.extend(answers.iter().filter_map(|a| explained_by(&a.value)));
        state.thinking.puzzles.push(Puzzle {
            id,
            source,
            coder,
            start,
            end,
            quote: quote(&source, start, end),
            text: text.clone(),
            created_at: at.clone(),
            answer: answers[0].value.as_str().map(String::from),
            heads: fields.heads(id, &PUZZLE_FIELDS),
        });
    }
    for (id, by, at) in explanations {
        fields.explanation(id, by, at, used.contains(&id), &mut state);
    }
    let here: HashSet<Id> = state.thinking.explanations.iter().map(|e| e.id).collect();
    for ((explanations, coder), id) in rivals {
        if explanations.iter().all(|e| here.contains(e)) {
            state.thinking.rivals.push(Rival { id, explanations, coder });
        }
    }

    let name = |name: &str| name.to_lowercase();
    state.coders.sort_by_key(|c| (name(&c.name), c.id));
    state.sources.sort_by_key(|s| (name(&s.title), s.id));
    state.codes.sort_by_key(|c| (name(&c.name), c.id));
    state.memos.sort_by_key(|m| (name(&m.title), m.id));
    state.readings.sort_by(|a, b| (&a.created_at, a.id).cmp(&(&b.created_at, b.id)));
    let Thinking { explanations, rivals, evidence, puzzles } = &mut state.thinking;
    explanations.sort_by(|a, b| (&a.created_at, a.id).cmp(&(&b.created_at, b.id)));
    rivals.sort_by_key(|r| r.id);
    evidence.sort_by(|a, b| (&a.created_at, a.id).cmp(&(&b.created_at, b.id)));
    puzzles.sort_by(|a, b| (&a.created_at, a.id).cmp(&(&b.created_at, b.id)));
    state.decisions.sort_by_key(|d| (d.item, d.field));
    state.notices.sort_by(|a, b| (a.item, &a.text).cmp(&(b.item, &b.text)));
    state
}

/// The start of a text, to recognise it by.
pub(crate) fn beginning(text: &str) -> String {
    const LONGEST: usize = 80;
    let line = text.lines().next().unwrap_or_default();
    let mut short: String = line.chars().take(LONGEST).collect();
    if short.len() < text.len() {
        short.push('\u{2026}');
    }
    short
}

/// For each field of everything that can be edited, the versions nothing else replaces.
fn current(usable: &[(Id, &crate::change::Change)]) -> Current<'static> {
    let mut replaced: HashSet<(Id, Field)> = HashSet::new();
    for (_, change) in usable {
        if let Some((_, replaces)) = change.edits() {
            replaced.extend(replaces.iter().flat_map(|(f, ids)| ids.iter().map(|id| (*id, *f))));
        }
    }
    let mut current: Current = HashMap::new();
    for (id, change) in usable {
        let (of, fields): (Id, Vec<Field>) = match (&change.what, change.edits()) {
            (_, Some((of, replaces))) => (of, replaces.keys().copied().collect()),
            (What::AddCode { .. }, _) => (*id, CODE_FIELDS.into()),
            (What::AddMemo {}, _) => (*id, MEMO_FIELDS.into()),
            (What::AddExplanation { .. }, _) => (*id, EXPLANATION_FIELDS.into()),
            (What::AddPuzzle { .. }, _) => (*id, PUZZLE_FIELDS.into()),
            _ => continue,
        };
        for field in fields {
            if !replaced.contains(&(*id, field)) {
                current.entry((of, field)).or_default().push(*id);
            }
        }
    }
    current.values_mut().for_each(|ids| ids.sort());
    current
}

struct Fields<'a> {
    known: &'a Known,
    current: &'a Current<'static>,
}

/// Versions that say the same.
#[derive(Clone)]
struct Group {
    ids: Vec<Id>,
    value: Value,
}

impl Fields<'_> {
    fn heads(&self, item: Id, fields: &[Field]) -> Heads {
        fields.iter().map(|f| (*f, self.current[&(item, *f)].clone())).collect()
    }

    /// What a field says now. A deletion doesn't count beside a newer edit;
    /// on its own it stands for what it deleted.
    fn groups(&self, item: Id, field: Field) -> Vec<Group> {
        let heads = &self.current[&(item, field)];
        let live: Vec<Id> = heads.iter().copied().filter(|id| !self.deletes(*id)).collect();
        let ids = if live.is_empty() { self.known.written(heads, field) } else { live };
        self.group(&ids, field)
    }

    /// In order of the lowest ID of each group.
    fn group(&self, ids: &[Id], field: Field) -> Vec<Group> {
        let mut groups: Vec<Group> = Vec::new();
        for id in ids {
            let value = self.known.value(*id, field).unwrap_or(Value::Null);
            match groups.iter_mut().find(|g| g.value == value) {
                Some(group) => group.ids.push(*id),
                None => groups.push(Group { ids: vec![*id], value }),
            }
        }
        groups
    }

    fn deletes(&self, id: Id) -> bool {
        self.known.get(id).is_some_and(|c| c.deletes())
    }

    fn is_deleted(&self, item: Id, fields: &[Field]) -> bool {
        fields.iter().all(|f| self.current[&(item, *f)].iter().all(|id| self.deletes(*id)))
    }

    fn kept(&self, item: Id, fields: &[Field]) -> Option<Kept> {
        let deletions: BTreeSet<Id> = fields
            .iter()
            .flat_map(|f| &self.current[&(item, *f)])
            .filter(|id| self.deletes(**id))
            .filter_map(|id| self.known.get(*id)?.by)
            .collect();
        (!deletions.is_empty()).then(|| Kept {
            deleted_by: deletions.into_iter().collect(),
            in_use: self.is_deleted(item, fields),
        })
    }

    fn decision(&self, item: Id, field: Field, subject: &str, groups: &[Group]) -> Decision {
        let version = |g: &Group| {
            let changes: Vec<_> = g.ids.iter().filter_map(|id| self.known.get(*id)).collect();
            let by: BTreeSet<Id> = changes.iter().filter_map(|c| c.by).collect();
            Version {
                ids: g.ids.clone(),
                value: g.value.clone(),
                by: by.into_iter().collect(),
                at: changes.iter().map(|c| c.at.clone()).max().unwrap_or_default(),
                decided: g.ids.iter().any(|id| self.is_decision(*id, field)),
            }
        };
        let text = |g: &Group| g.value.as_str().unwrap_or_default().to_string();
        Decision {
            item,
            field,
            subject: subject.to_string(),
            versions: groups.iter().map(version).collect(),
            all: (field == Field::Text)
                .then(|| groups.iter().map(text).reduce(|a, b| both(&a, &b)))
                .flatten(),
        }
    }

    /// Whether this edit chose between versions that couldn't be combined.
    fn is_decision(&self, id: Id, field: Field) -> bool {
        let before = self.known.written(self.known.replaced_by(id, field), field);
        let groups = self.group(&before, field);
        groups.len() > 1
            && (field != Field::Text || self.combined(&groups, 0, &mut HashMap::new()).is_none())
    }

    // ---- codes -------------------------------------------------------------

    fn codes(&self, ids: &[Id], state: &mut State) {
        let mut codes: BTreeMap<Id, Code> = BTreeMap::new();
        let mut decisions = Vec::new();
        for id in ids {
            let groups: Vec<(Field, Vec<Group>)> =
                CODE_FIELDS.iter().map(|f| (*f, self.groups(*id, *f))).collect();
            // While undecided, everyone is shown the same one.
            let shown = |i: usize| groups[i].1[0].value.as_str().unwrap_or_default().to_string();
            let code = Code {
                id: *id,
                name: shown(0),
                definition: shown(1),
                colour: shown(2),
                parent: as_id(&groups[3].1[0].value),
                heads: self.heads(*id, &CODE_FIELDS),
                kept: self.kept(*id, &CODE_FIELDS),
            };
            for (field, groups) in groups.iter().filter(|(_, g)| g.len() > 1) {
                decisions.push(self.decision(*id, *field, &code.name, groups));
            }
            codes.insert(*id, code);
        }

        // A deleted code stays while it is used, or holds a code that stays.
        let used: BTreeSet<Id> = state.codings.iter().map(|c| c.code).collect();
        let mut alive: BTreeSet<Id> = BTreeSet::new();
        let mut todo: Vec<Id> = ids
            .iter()
            .copied()
            .filter(|id| used.contains(id) || !self.is_deleted(*id, &CODE_FIELDS))
            .collect();
        while let Some(id) = todo.pop() {
            if alive.insert(id) {
                todo.extend(codes[&id].parent);
            }
        }
        codes.retain(|id, _| alive.contains(id));

        // A moved under B while someone else moved B under A.
        while let Some(id) = find_loop(&codes) {
            let code = codes.get_mut(&id).expect("loop members exist");
            code.parent = None;
            let text = format!(
                "\u{201c}{}\u{201d} was moved in two ways that don't fit together, so it is shown at the top level.",
                code.name
            );
            state.notices.push(Notice { item: id, text });
        }

        let mut names: BTreeMap<String, Vec<&Code>> = BTreeMap::new();
        for code in codes.values() {
            names.entry(code.name.to_lowercase()).or_default().push(code);
        }
        for same in names.values().filter(|s| s.len() > 1) {
            let text = format!("{} codes are called \u{201c}{}\u{201d}.", same.len(), same[0].name);
            state.notices.push(Notice { item: same[0].id, text });
        }
        decisions.retain(|d| codes.contains_key(&d.item));
        state.decisions.extend(decisions);
        state.codes = codes.into_values().collect();
    }

    // ---- explanations --------------------------------------------------------

    /// Like a code, a deleted explanation stays while something builds on it.
    fn explanation(&self, id: Id, by: Id, at: &str, used: bool, state: &mut State) {
        if !used && self.is_deleted(id, &EXPLANATION_FIELDS) {
            return;
        }
        let [statements, statuses] = EXPLANATION_FIELDS.map(|f| self.groups(id, f));
        let text = |g: &Group| g.value.as_str().unwrap_or_default().to_string();
        let statement = text(&statements[0]);
        for (field, groups) in [(Field::Statement, &statements), (Field::Status, &statuses)] {
            if groups.len() > 1 {
                state.decisions.push(self.decision(id, field, &beginning(&statement), groups));
            }
        }
        state.thinking.explanations.push(Explanation {
            id,
            statement,
            status: text(&statuses[0]),
            created_by: by,
            created_at: at.to_string(),
            heads: self.heads(id, &EXPLANATION_FIELDS),
            kept: self.kept(id, &EXPLANATION_FIELDS),
        });
    }

    // ---- memos ---------------------------------------------------------------

    fn memo(&self, id: Id, by: Id, at: &str, state: &mut State) {
        if self.is_deleted(id, &MEMO_FIELDS) {
            return;
        }
        let text = |g: &Group| g.value.as_str().unwrap_or_default().to_string();
        let titles = self.groups(id, Field::Title);
        let title = text(&titles[0]);
        if titles.len() > 1 {
            state.decisions.push(self.decision(id, Field::Title, &title, &titles));
        }
        let texts = self.groups(id, Field::Text);
        let combined = self.combined(&texts, 0, &mut HashMap::new());
        if combined.is_none() {
            state.decisions.push(self.decision(id, Field::Text, &title, &texts));
        }
        state.memos.push(Memo {
            id,
            title,
            text: combined.unwrap_or_else(|| text(&texts[0])),
            created_by: by,
            created_at: at.to_string(),
            heads: self.heads(id, &MEMO_FIELDS),
            kept: self.kept(id, &MEMO_FIELDS),
        });
    }

    /// All versions of a text in one, or `None` if people have to decide.
    fn combined(
        &self,
        groups: &[Group],
        depth: usize,
        done: &mut HashMap<Vec<Id>, Option<String>>,
    ) -> Option<String> {
        let (first, rest) = groups.split_first()?;
        let mut text = first.value.as_str()?.to_string();
        let mut ids = first.ids.clone();
        for next in rest {
            let start = self.start(&ids, &next.ids);
            let base = match done.get(&start) {
                Some(known) => known.clone(),
                None if depth == DEEPEST => None,
                None => {
                    let written = self.known.written(&start, Field::Text);
                    let base = self.combined(&self.group(&written, Field::Text), depth + 1, done);
                    done.insert(start, base.clone());
                    base
                }
            };
            text = combine(&base?, &text, next.value.as_str()?)?;
            ids.extend(&next.ids);
        }
        Some(text)
    }

    /// The latest versions that both sets of versions build on.
    fn start(&self, one: &[Id], two: &[Id]) -> Vec<Id> {
        let one = self.with_earlier(one);
        let common: HashSet<Id> =
            self.with_earlier(two).into_iter().filter(|id| one.contains(id)).collect();
        let earlier: HashSet<Id> = common
            .iter()
            .flat_map(|id| self.known.replaced_by(*id, Field::Text))
            .copied()
            .collect();
        let mut latest: Vec<Id> = common.into_iter().filter(|id| !earlier.contains(id)).collect();
        latest.sort();
        latest
    }

    fn with_earlier(&self, ids: &[Id]) -> HashSet<Id> {
        let mut all = HashSet::new();
        let mut todo = ids.to_vec();
        while let Some(id) = todo.pop() {
            if all.insert(id) {
                todo.extend(self.known.replaced_by(id, Field::Text));
            }
        }
        all
    }
}

/// The lowest ID in some loop of parents, so every computer picks the same one.
pub(crate) fn find_loop(codes: &BTreeMap<Id, Code>) -> Option<Id> {
    codes.keys().copied().find(|start| {
        let mut seen = BTreeSet::new();
        let mut at = codes[start].parent;
        while let Some(id) = at {
            if id == *start {
                return true;
            }
            if !seen.insert(id) {
                return false;
            }
            at = codes.get(&id).and_then(|c| c.parent);
        }
        false
    })
}
