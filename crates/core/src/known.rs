//! All changes this computer knows, and which of them can be used.
//!
//! The verdict on a change depends only on the change and what it mentions, so
//! every computer that has the same changes reaches the same verdicts.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::change::{as_id, explained_by, is_visible, Change, Field, What};
use crate::id::Id;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Verdict {
    Usable,
    /// Something it mentions isn't here yet.
    Held,
    Refused,
}

enum Judgement {
    Usable,
    Missing(Id),
    Refused,
}

pub(crate) struct Known {
    project: Id,
    changes: HashMap<Id, (Change, Verdict)>,
    /// Usable changes, each after everything it mentions.
    order: Vec<Id>,
    waiting: HashMap<Id, Vec<Id>>,
    /// Frozen texts by their SHA-256.
    texts: HashMap<Id, Vec<char>>,
    /// Changes that must stay on this computer.
    private: HashSet<Id>,
}

impl Known {
    pub fn new(project: Id) -> Self {
        Known {
            project,
            changes: HashMap::new(),
            order: Vec::new(),
            waiting: HashMap::new(),
            texts: HashMap::new(),
            private: HashSet::new(),
        }
    }

    pub fn get(&self, id: Id) -> Option<&Change> {
        self.changes.get(&id).filter(|(_, v)| *v == Verdict::Usable).map(|(c, _)| c)
    }

    pub fn verdict(&self, id: Id) -> Option<Verdict> {
        self.changes.get(&id).map(|(_, v)| *v)
    }

    pub fn usable(&self) -> impl Iterator<Item = (Id, &Change)> {
        self.order.iter().map(|id| (*id, &self.changes[id].0))
    }

    pub fn is_private(&self, id: Id) -> bool {
        self.private.contains(&id)
    }

    pub fn has_private(&self) -> bool {
        !self.private.is_empty()
    }

    pub fn text(&self, sha256: Id) -> Option<&[char]> {
        self.texts.get(&sha256).map(Vec::as_slice)
    }

    /// Texts that sources are waiting for.
    pub fn wanted_texts(&self) -> HashSet<Id> {
        let held = self.changes.values().filter(|(_, v)| *v == Verdict::Held);
        held.filter_map(|(c, _)| match &c.what {
            What::AddSource { sha256, .. } if !self.texts.contains_key(sha256) => Some(*sha256),
            _ => None,
        })
        .collect()
    }

    /// The PDFs of all sources that can be shown.
    pub fn pdfs(&self) -> HashSet<Id> {
        self.usable()
            .filter_map(|(_, c)| match &c.what {
                What::AddSource { pdf, .. } => Some(*pdf),
                _ => None,
            })
            .collect()
    }

    pub fn held(&self) -> usize {
        self.changes.values().filter(|(_, v)| *v == Verdict::Held).count()
    }

    pub fn refused(&self) -> impl Iterator<Item = Id> + '_ {
        self.changes.iter().filter(|(_, (_, v))| *v == Verdict::Refused).map(|(id, _)| *id)
    }

    pub fn add_text(&mut self, sha256: Id, text: &str) {
        self.texts.insert(sha256, text.chars().collect());
        self.wake(sha256);
    }

    pub fn add(&mut self, id: Id, change: Change, private: bool) {
        if self.changes.contains_key(&id) {
            return;
        }
        if private {
            self.private.insert(id);
        }
        self.changes.insert(id, (change, Verdict::Held));
        if self.settle(id) {
            self.wake(id);
        }
    }

    /// Take back a change that nothing else mentions.
    pub fn forget(&mut self, id: Id) {
        self.changes.remove(&id);
        self.order.retain(|o| *o != id);
        self.private.remove(&id);
    }

    pub fn is_mentioned(&self, id: Id) -> bool {
        self.changes.values().any(|(c, _)| c.mentions().contains(&id))
    }

    fn wake(&mut self, id: Id) {
        let mut arrived = vec![id];
        while let Some(id) = arrived.pop() {
            for waiting in self.waiting.remove(&id).unwrap_or_default() {
                if self.settle(waiting) {
                    arrived.push(waiting);
                }
            }
        }
    }

    /// Whether there is a verdict now.
    fn settle(&mut self, id: Id) -> bool {
        let Some((change, Verdict::Held)) = self.changes.get(&id) else { return false };
        let verdict = match self.judge(id, change) {
            Judgement::Missing(what) => {
                self.waiting.entry(what).or_default().push(id);
                return false;
            }
            Judgement::Usable => Verdict::Usable,
            Judgement::Refused => Verdict::Refused,
        };
        if verdict == Verdict::Usable {
            self.order.push(id);
        }
        self.changes.get_mut(&id).expect("just found").1 = verdict;
        true
    }

    fn judge(&self, id: Id, change: &Change) -> Judgement {
        if change.check().is_err() {
            return Judgement::Refused;
        }
        let mut missing = None;
        for other in change.mentions() {
            // What is private here doesn't exist for anyone else.
            let hidden = self.is_private(other) && !self.is_private(id);
            match self.verdict(other) {
                Some(Verdict::Refused) => return Judgement::Refused,
                Some(Verdict::Usable) if !hidden => {}
                _ => missing = missing.or(Some(other)),
            }
        }
        if let Some(missing) = missing {
            return Judgement::Missing(missing);
        }
        let text = match &change.what {
            What::AddSource { sha256, .. } => match self.texts.get(sha256) {
                None => return Judgement::Missing(*sha256),
                Some(text) => Some(text),
            },
            _ => None,
        };
        if self.is_sound(id, change, text) { Judgement::Usable } else { Judgement::Refused }
    }

    /// Whether everything mentioned is what it should be.
    fn is_sound(&self, id: Id, change: &Change, text: Option<&Vec<char>>) -> bool {
        let what = |id: &Id| self.changes.get(id).map(|(c, _)| &c.what);
        let is_code = |id: &Id| matches!(what(id), Some(What::AddCode { .. }));
        let is_explanation = |id: &Id| matches!(what(id), Some(What::AddExplanation { .. }));
        let is_person = |id: &Id| matches!(what(id), Some(What::AddPerson { .. }));
        let within = |source: &Id, end: usize| {
            matches!(what(source), Some(What::AddSource { length, .. }) if end <= *length)
        };
        let own = |ids: &[Id], kind: &dyn Fn(&What) -> bool| {
            ids.iter().all(|id| {
                self.changes.get(id).is_some_and(|(c, _)| kind(&c.what) && c.by == change.by)
            })
        };
        // An edit may only replace versions of that same field.
        let versions = || {
            let Some((of, replaces)) = change.edits() else { return true };
            replaces.iter().all(|(field, ids)| {
                ids.iter().all(|id| {
                    let Some((c, _)) = self.changes.get(id) else { return false };
                    match c.edits() {
                        None => *id == of && c.value(*field).is_some(),
                        Some((other, fields)) => other == of && fields.contains_key(field),
                    }
                })
            })
        };
        change.by.as_ref().is_none_or(is_person)
            && match &change.what {
                What::CreateProject { .. } => id == self.project,
                What::AddPerson { .. } | What::AddMemo {} | What::Note { .. } => true,
                What::AddExplanation { .. } => true,
                What::EditExplanation { explanation, .. } | What::DeleteExplanation { explanation, .. } => {
                    is_explanation(explanation) && versions()
                }
                What::AddRival { explanations } => explanations.iter().all(is_explanation),
                What::AddEvidence { explanation, source, end, .. } => {
                    is_explanation(explanation) && within(source, *end)
                }
                What::AddPuzzle { source, end, .. } => within(source, *end),
                What::EditPuzzle { puzzle, set, .. } => {
                    let answer = set.get(&Field::Answer).unwrap_or(&Value::Null);
                    matches!(what(puzzle), Some(What::AddPuzzle { .. }))
                        && explained_by(answer).as_ref().is_none_or(is_explanation)
                        && versions()
                }
                What::RemoveRival { removes } => own(removes, &|w| matches!(w, What::AddRival { .. })),
                What::RemoveEvidence { removes } => {
                    own(removes, &|w| matches!(w, What::AddEvidence { .. }))
                }
                What::RemovePuzzle { removes } => {
                    own(removes, &|w| matches!(w, What::AddPuzzle { .. }))
                }
                What::AddSource { length, .. } => {
                    text.is_some_and(|t| t.len() == *length && t.iter().all(|c| is_visible(*c)))
                },
                What::AddCode { parent, .. } => parent.as_ref().is_none_or(is_code),
                What::EditCode { code, set, .. } => {
                    let parent = set.get(&Field::Parent).unwrap_or(&Value::Null);
                    is_code(code) && as_id(parent).as_ref().is_none_or(is_code) && versions()
                }
                What::DeleteCode { code, .. } => is_code(code) && versions(),
                What::EditMemo { memo, .. } | What::DeleteMemo { memo, .. } => {
                    matches!(what(memo), Some(What::AddMemo {})) && versions()
                }
                What::AddCoding { source, code, end, .. } => is_code(code) && within(source, *end),
                What::AddReading { source, end, .. } => within(source, *end),
                What::RemoveCoding { removes } => {
                    own(removes, &|w| matches!(w, What::AddCoding { .. }))
                }
                What::RemoveReading { removes } => {
                    own(removes, &|w| matches!(w, What::AddReading { .. }))
                }
            }
    }

    // ---- versions of a field ---------------------------------------------

    pub fn replaced_by(&self, id: Id, field: Field) -> &[Id] {
        let edits = self.changes.get(&id).and_then(|(c, _)| c.edits());
        edits.and_then(|(_, r)| r.get(&field)).map_or(&[], Vec::as_slice)
    }

    /// The versions behind `ids`: for a deletion, what it deleted.
    pub fn written(&self, ids: &[Id], field: Field) -> Vec<Id> {
        let mut seen = HashSet::new();
        let mut todo = ids.to_vec();
        let mut out = Vec::new();
        while let Some(id) = todo.pop() {
            if !seen.insert(id) {
                continue;
            }
            match self.changes.get(&id) {
                Some((c, _)) if c.deletes() => todo.extend(self.replaced_by(id, field)),
                Some(_) => out.push(id),
                None => {}
            }
        }
        out.sort();
        out
    }

    pub fn value(&self, id: Id, field: Field) -> Option<Value> {
        self.changes.get(&id)?.0.value(field)
    }
}
