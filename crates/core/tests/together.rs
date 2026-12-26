//! People working on one project, each with their own copy of the folder.

mod common;

use std::fs;

use common::*;
use strand_core::*;

fn messages(p: &Person) -> String {
    p.snap().messages.join("\n")
}

#[test]
fn everyone_codes_the_same_passage_differently() {
    let mut t = team();
    let trust = t.ana.project.add_code("Trust", RED, None).unwrap();
    let fear = t.ben.project.add_code("Fear", RED, None).unwrap();
    t.ana.project.add_coding(t.source, trust, 0, 12, "I never felt").unwrap();
    t.ben.project.add_coding(t.source, fear, 2, 17, "never felt safe").unwrap();
    let e = t.cy.think("The past tense", "", false);
    t.cy.project.add_evidence(e, t.source, 2, 17, "never felt safe", Bearing::Supports, "").unwrap();
    t.settle();
    let s = t.cy.state();
    assert_eq!(s.codings.len(), 2);
    assert_ne!(s.codings[0].coder, s.codings[1].coder);
    assert_eq!(s.codings[1].quote, "never felt safe");
    assert_eq!(t.cy.project.source_text(t.source).unwrap(), format!("{TEXT}\n"));
}

#[test]
fn edits_to_different_fields_combine() {
    let mut t = team();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    t.settle();
    t.ana.edit(c, |c| c.name = "Institutional trust".into());
    t.ben.define(c, "Faith in others");
    t.settle();
    let code = t.cy.code(c);
    assert_eq!((code.name.as_str(), code.definition.as_str()), ("Institutional trust", "Faith in others"));
    assert!(t.cy.state().decisions.is_empty());
}

#[test]
fn rival_definitions_wait_for_a_decision() {
    let mut t = team();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    t.settle();
    t.ana.define(c, "A");
    t.ben.define(c, "B");
    t.settle();
    for p in t.all() {
        let d = &p.state().decisions;
        assert_eq!((d.len(), d[0].field, d[0].versions.len()), (1, Field::Definition, 2));
        assert_eq!(d[0].subject, "Trust");
        assert!(d[0].versions.iter().all(|v| !v.decided));
    }
    // Other work goes on.
    t.cy.project.add_coding(t.source, c, 0, 7, "I never").unwrap();
    t.cy.edit(c, |c| c.colour = "#33aa33".into());
    t.settle();
    assert_eq!(t.ana.state().decisions.len(), 1);

    // Cy was not involved, but may decide.
    t.cy.choose("B");
    t.settle();
    assert!(t.ana.state().decisions.is_empty());
    assert_eq!(t.ana.code(c).definition, "B");
    let latest = &t.ana.project.history(Some(c), 9).unwrap()[0];
    assert_eq!(latest.author, "Cy");
    assert_eq!(latest.message, "Code \u{201c}Trust\u{201d}: kept Ben's definition over Ana's");
}

#[test]
fn different_decisions_are_both_shown() {
    let mut t = team();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    t.settle();
    t.ana.define(c, "A");
    t.ben.define(c, "B");
    t.settle();
    t.ana.choose("A");
    t.ben.choose("B");
    t.settle();
    for p in t.all() {
        let d = &p.state().decisions[0];
        assert_eq!(d.versions.len(), 2);
        assert!(d.versions.iter().all(|v| v.decided && v.by.len() == 1));
    }
    // This time they agree, without knowing it.
    t.ana.choose("A");
    t.cy.choose("A");
    t.settle();
    assert!(t.ben.state().decisions.is_empty());
    assert_eq!(t.ben.code(c).definition, "A");
}

#[test]
fn a_new_version_during_a_decision_is_not_lost() {
    let mut t = team();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    t.settle();
    t.ana.define(c, "A");
    t.ben.define(c, "B");
    t.cy.define(c, "C");
    t.ana.share();
    t.ben.share();
    t.deliver();
    t.ana.receive();
    t.ana.choose("A");
    t.settle();
    let mut left: Vec<_> = t.ben.state().decisions[0].versions.iter().map(|v| v.value.clone()).collect();
    left.sort_by_key(|v| v.to_string());
    assert_eq!(left, ["A", "C"]);
}

#[test]
fn rival_decisions_about_a_text_are_never_combined() {
    // Ben decides for a text that happens to equal the one all started from.
    // Combining line by line would then silently take Ana's decision.
    let mut t = team();
    let m = t.ana.think("Ideas", "one\n\ntwo", false);
    t.settle();
    t.ana.write(m, "one\n\nANA");
    t.ben.write(m, "one\n\nBEN");
    t.settle();
    t.ana.choose("one\n\nANA");
    t.ben.choose("one\n\ntwo");
    t.settle();
    let d = &t.cy.state().decisions[0];
    assert!(d.versions.len() == 2 && d.versions.iter().all(|v| v.decided));
    assert_eq!(d.all.as_deref().unwrap().matches("one").count(), 1);
}

#[test]
fn a_code_deleted_by_one_and_used_by_another_survives() {
    let mut t = team();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    t.settle();
    t.ana.project.delete_code(c).unwrap();
    assert!(t.ana.state().codes.is_empty());
    let coding = t.ben.project.add_coding(t.source, c, 0, 7, "I never").unwrap();
    t.settle();
    let kept = t.cy.code(c).kept.unwrap();
    assert!(kept.in_use);
    // As announced, it goes once nothing uses it...
    t.ben.project.remove_coding(coding).unwrap();
    assert!(t.ben.state().codes.is_empty());
    // ...unless someone wants to keep it.
    t.cy.project.keep(c).unwrap();
    t.settle();
    assert_eq!(t.ana.code(c).kept, None);
    assert!(t.ana.state().codings.is_empty());
}

#[test]
fn a_parent_deleted_while_gaining_a_child_survives() {
    let mut t = team();
    let parent = t.ana.project.add_code("Parent", RED, None).unwrap();
    t.settle();
    t.ana.project.delete_code(parent).unwrap();
    let child = t.ben.project.add_code("Child", RED, Some(parent)).unwrap();
    t.settle();
    assert_eq!(t.cy.code(child).parent, Some(parent));
    assert!(t.cy.code(parent).kept.unwrap().in_use);
}

#[test]
fn deleting_does_not_win_from_editing() {
    let mut t = team();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    let m = t.ana.think("Ideas", "one", false);
    t.settle();
    t.ana.project.delete_code(c).unwrap();
    t.ana.project.delete_interpretation(m).unwrap();
    t.ben.define(c, "D");
    t.ben.write(m, "two");
    t.settle();
    let (code, idea) = (t.cy.code(c), t.cy.idea(m));
    assert_eq!((code.definition.as_str(), code.name.as_str()), ("D", "Trust"));
    assert_eq!((idea.text.as_str(), idea.title.as_str()), ("two\n", "Ideas"));
    assert!(!code.kept.unwrap().in_use && idea.kept.is_some());
    assert!(t.cy.state().decisions.is_empty());
    t.cy.project.keep(m).unwrap();
    t.settle();
    assert_eq!(t.ana.idea(m).kept, None);
    // Without anyone objecting, deleted is deleted.
    t.ben.project.delete_interpretation(m).unwrap();
    t.settle();
    assert!(t.cy.state().interpretations.is_empty());
}

#[test]
fn opposite_moves_do_not_make_a_loop() {
    let mut t = team();
    let a = t.ana.project.add_code("A", RED, None).unwrap();
    let b = t.ana.project.add_code("B", RED, None).unwrap();
    t.settle();
    t.ana.edit(a, |c| c.parent = Some(b));
    t.ben.edit(b, |c| c.parent = Some(a));
    t.settle();
    assert_eq!(t.cy.code(a.min(b)).parent, None);
    assert_eq!(t.cy.code(a.max(b)).parent, Some(a.min(b)));
    assert!(t.cy.state().notices[0].text.contains("top level"));
}

#[test]
fn same_named_codes_are_both_kept_and_mentioned() {
    let mut t = team();
    t.ana.project.add_code("Trust", RED, None).unwrap();
    t.ben.project.add_code("trust", RED, None).unwrap();
    t.settle();
    assert_eq!(t.cy.state().codes.len(), 2);
    assert_eq!(t.cy.state().notices.len(), 1);
}

#[test]
fn edits_to_different_paragraphs_combine() {
    let mut t = team();
    let m = t.ana.think("Ideas", "one\n\ntwo\n\nthree", false);
    t.settle();
    t.ana.write(m, "ONE\n\ntwo\n\nthree");
    t.ben.write(m, "one\n\nTWO\n\nthree");
    t.cy.write(m, "one\n\ntwo\n\nTHREE");
    t.settle();
    assert_eq!(t.ana.idea(m).text, "ONE\n\nTWO\n\nTHREE\n");
    // Building on the combination, at the same time.
    t.ana.write(m, "ONE!\n\nTWO\n\nTHREE");
    t.ben.write(m, "ONE\n\nTWO\n\nTHREE!");
    t.settle();
    assert_eq!(t.cy.idea(m).text, "ONE!\n\nTWO\n\nTHREE!\n");
    assert!(t.cy.state().decisions.is_empty());
}

#[test]
fn clashing_texts_can_all_be_kept() {
    let mut t = team();
    let m = t.ana.think("Ideas", "one\n\ntwo\n\nthree", false);
    t.settle();
    t.ana.write(m, "one\n\nANA\n\nthree");
    t.ben.write(m, "one\n\nBEN\n\nthree");
    t.settle();
    // Ana keeps writing in her version; Ben's isn't touched.
    let d = t.ana.state().decisions[0].clone();
    let me = t.ana.snap().me.unwrap();
    let own = d.versions.iter().find(|v| v.by == [me]).unwrap();
    let mut mine = t.ana.idea(m);
    mine.text = own.value.as_str().unwrap().into();
    // What is shown for both versions together can't be edited as one.
    let (seen, both) = (as_shown(&mine), mine.heads.clone());
    let after = InterpretationEdit { text: "y".into(), ..seen.clone() };
    assert!(t.ana.project.update_interpretation(m, after, &seen, &both).is_err());
    mine.heads.insert(Field::Text, own.ids.clone());
    t.ana.write_from(&mine, "one\n\nANA, more\n\nthree");
    t.settle();
    let d = t.cy.state().decisions[0].clone();
    let all = d.all.unwrap();
    assert!(all.contains("ANA, more\n") && all.contains("BEN\n"), "{all}");
    assert_eq!(all.matches("three").count(), 1);
    t.cy.choose(&all);
    t.settle();
    assert_eq!(t.ben.idea(m).text, all);
    let latest = t.ben.project.history(Some(m), 1).unwrap();
    assert_eq!(latest[0].message, "Interpretation \u{201c}Ideas\u{201d}: combined Ana's and Ben's text");
}

#[test]
fn saving_never_overwrites_what_arrived_while_typing() {
    let mut t = team();
    let m = t.ana.think("Ideas", "one\n\ntwo\n\nthree", false);
    t.settle();
    let open = t.ben.idea(m);
    t.ana.write(m, "ONE\n\ntwo\n\nthree");
    t.ana.share();
    t.deliver();
    t.ben.receive();
    let seen = |text: &str| InterpretationEdit { text: text.into(), ..as_shown(&open) };
    let typed = seen("one\n\ntwo\n\nTHREE");
    let heads = t.ben.project.update_interpretation(m, typed.clone(), &seen(&open.text), &open.heads).unwrap();
    assert_eq!(t.ben.idea(m).text, "ONE\n\ntwo\n\nTHREE\n");
    // Ben never stopped typing, so what arrived isn't on his screen yet.
    t.ben.project.update_interpretation(m, seen("one\n\ntwo\n\nTHREE!"), &typed, &heads).unwrap();
    assert_eq!(t.ben.idea(m).text, "ONE\n\ntwo\n\nTHREE!\n");
    assert_eq!(t.ben.snap().unshared, 1);
    t.settle();
}

#[test]
fn one_spell_of_writing_is_one_change() {
    let mut t = team();
    let m = t.ana.think("Ideas", "a", false);
    t.settle();
    let open = t.ana.idea(m);
    t.ana.write_from(&open, "ab");
    let first = t.ana.idea(m);
    t.ana.write_from(&first, "abc");
    // The interface can still be holding on to the save before the last.
    t.ana.write_from(&first, "abcd");
    assert_eq!(t.ana.idea(m).text, "abcd\n");
    assert_eq!(t.ana.snap().unshared, 1);
    assert_eq!(t.ana.project.history(Some(m), 9).unwrap().len(), 2);
    t.settle();
    // A change of mind is a step of its own, however soon.
    t.ana.rethink(m, |i| i.status = "holding".into()).unwrap();
    t.ana.rethink(m, |i| i.status = "question".into()).unwrap();
    assert_eq!(t.ana.project.history(Some(m), 9).unwrap().len(), 4);
    t.settle();
    // What was shared is never replaced.
    t.ana.write(m, "abcde");
    assert_eq!(t.ana.project.history(Some(m), 9).unwrap().len(), 5);
    t.settle();
}

#[test]
fn one_person_on_two_computers() {
    let mut t = team();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    t.settle();
    let me = t.ana.snap().me.unwrap();
    let mut laptop = person(t.dir.path(), &t.ana.folder, "laptop", Some(me));
    t.ana.project.add_coding(t.source, c, 0, 7, "I never").unwrap();
    laptop.project.add_coding(t.source, c, 0, 7, "I never").unwrap();
    laptop.define(c, "From the laptop");
    laptop.share();
    copy(&laptop.folder, &t.ana.folder);
    t.settle();
    // Twice the same coding is one, and can be removed as one.
    assert_eq!(t.ben.state().codings.len(), 1);
    assert_eq!(t.ben.state().codings[0].coder, me);
    let id = t.ana.state().codings[0].id;
    t.ana.project.remove_coding(id).unwrap();
    t.settle();
    assert!(t.ben.state().codings.is_empty());
    copy(&t.ana.folder, &laptop.folder);
    laptop.receive();
    assert_eq!(laptop.snap().fingerprint, t.ana.snap().fingerprint);
    // Each computer wrote only in its own folder.
    let folders = fs::read_dir(t.ana.folder.join("people").join(me.short())).unwrap().count();
    assert_eq!(folders, 2);
}

#[test]
fn combining_is_never_passed_back_and_forth() {
    let mut t = team();
    let m = t.ana.think("Ideas", "one\n\ntwo\n\nthree", false);
    t.settle();
    t.ana.write(m, "ONE\n\ntwo\n\nthree");
    t.ben.write(m, "one\n\ntwo\n\nTHREE");
    t.settle();
    let files = t.ana.files();
    for _ in 0..3 {
        t.settle();
    }
    assert_eq!(t.ana.files(), files);
}

// ---- how files arrive ---------------------------------------------------------

/// Ana and Ben both share several times, building on each other.
fn busy() -> Team {
    let mut t = team();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    let m = t.ana.think("Ideas", "one\n\ntwo\n\nthree", false);
    let s = t.ana.project.add_source(page("Interview 2", "Another voice."), PDF).unwrap();
    for (i, text) in ["1", "2", "3"].iter().enumerate() {
        t.ana.share();
        copy(&t.ana.folder.clone(), &t.ben.folder);
        t.ben.receive();
        t.ben.define(c, text);
        t.ben.write(m, &format!("one\n\ntwo\n\nthree{text}"));
        t.ben.project.add_coding(s, c, i, 7, &"Another"[i..]).unwrap();
        t.ana.define(c, &format!("Ana's {text}"));
        t.ana.write(m, &format!("one{text}\n\ntwo\n\nthree"));
        t.ben.share();
        copy(&t.ben.folder.clone(), &t.ana.folder);
        t.ana.receive();
    }
    t.ana.share();
    t.ben.share();
    t
}

/// A small repeatable source of variety.
struct Dice(u64);
impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 33) as usize % sides
    }
}

#[test]
fn any_order_of_arrival_gives_the_same_project() {
    let mut t = busy();
    copy(&t.ana.folder.clone(), &t.ben.folder);
    copy(&t.ben.folder.clone(), &t.ana.folder);
    t.ana.receive();
    t.ben.receive();
    let expected = t.ana.snap().fingerprint;
    assert_eq!(t.ben.snap().fingerprint, expected);
    let all: Vec<(String, Vec<u8>)> = list(&t.ana.folder).into_iter().collect();
    let first = all.iter().position(|(n, _)| n.ends_with(".strand")).unwrap();
    for seed in 0..12 {
        let mut dice = Dice(seed);
        let mut files = all.clone();
        for i in (1..files.len()).rev() {
            files.swap(i, dice.roll(i + 1));
        }
        let dir = tempfile::TempDir::new().unwrap();
        // The project can only be recognised once its beginning is there.
        let begin = all.iter().find(|(_, b)| String::from_utf8_lossy(b).contains("create-project"));
        put(dir.path(), &begin.unwrap_or(&all[first]).0, &begin.unwrap().1);
        let root = tempfile::TempDir::new().unwrap();
        let mut project = Project::join(dir.path().to_str().unwrap(), &root.path().join("p")).unwrap();
        for (name, bytes) in &files {
            if dice.roll(3) == 0 {
                // First only a part of it.
                fs::remove_file(dir.path().join(name)).ok();
                put(dir.path(), name, &bytes[..dice.roll(bytes.len())]);
                project.receive().unwrap();
            }
            put(dir.path(), name, bytes);
            if dice.roll(2) == 0 {
                project.receive().unwrap();
            }
            if dice.roll(6) == 0 {
                drop(project);
                project = Project::open(&root.path().join("p")).unwrap();
            }
        }
        project.receive().unwrap();
        let snap = project.snapshot().unwrap();
        assert_eq!(snap.fingerprint, expected, "seed {seed}");
        assert_eq!(snap.messages, Vec::<String>::new(), "seed {seed}");
    }
}

/// Three people do random things, while files arrive at random moments.
#[test]
fn whatever_people_do_they_end_up_with_the_same_project() {
    let mut decided = 0;
    std::thread::scope(|scope| {
        let runs: Vec<_> = (0..6).map(|seed| scope.spawn(move || random_work(seed))).collect();
        for run in runs {
            decided += run.join().unwrap();
        }
    });
    // IDs depend on the time, so no two runs are the same.
    println!("{decided} decisions");
    assert!(decided > 6, "this test should come across disagreements");
}

fn random_work(seed: u64) -> usize {
    let mut dice = Dice(seed * 7919 + 1);
    let mut t = team();
    let mut decided = 0;
    let source = t.source;
    // Everyone starts with something to disagree about.
    let c = t.ana.project.add_code("A", RED, None).unwrap();
    let m = t.ana.think("M", "1\n\n2\n\n3\n\n4", false);
    t.settle();
    for (i, p) in t.all().into_iter().enumerate() {
        p.define(c, &format!("person {i}"));
        p.write(m, &format!("1\n\n2\n\nperson {i}\n\n4"));
    }
    t.settle();
    for step in 0..120 {
        let who = dice.roll(3);
        let folders: Vec<_> = t.all().iter().map(|p| p.folder.clone()).collect();
        let p = &mut *t.all()[who];
        let pick = |n: usize, dice: &mut Dice| if n == 0 { None } else { Some(dice.roll(n)) };
        let code = pick(p.state().codes.len(), &mut dice).map(|i| p.state().codes[i].id);
        let other = pick(p.state().codes.len(), &mut dice).map(|i| p.state().codes[i].id);
        let idea = pick(p.state().interpretations.len(), &mut dice).map(|i| p.state().interpretations[i].id);
        if let (0, Some(i)) = (dice.roll(3), idea) {
            random_thinking(p, source, i, &mut dice);
            continue;
        }
        match (dice.roll(14), code, idea) {
            (0, ..) => drop(p.project.add_code(["A", "B"][dice.roll(2)], RED, other).unwrap()),
            (1, Some(c), _) => p.define(c, &format!("{}", dice.roll(3))),
            (2, Some(c), _) => {
                // May be refused, if it would be a loop.
                let now = p.code(c);
                let before = CodeEdit { name: now.name, definition: now.definition, colour: now.colour, parent: now.parent };
                let after = CodeEdit { parent: other, ..before.clone() };
                let _ = p.project.update_code(c, after, &before, &now.heads);
            }
            (3, Some(c), _) => drop(p.project.delete_code(c)),
            (4, Some(c), _) => drop(p.project.add_coding(source, c, 0, 7, "I never")),
            (5, ..) => {
                let own = p.state().codings.iter().find(|c| Some(c.coder) == p.snap().me).map(|c| c.id);
                if let Some(id) = own {
                    p.project.remove_coding(id).unwrap();
                }
            }
            (6, _, None) => drop(p.think("M", "1\n\n2\n\n3\n\n4", false)),
            (6 | 7, _, Some(m)) => {
                let text = p.idea(m).text;
                let mut lines: Vec<String> = text.lines().map(String::from).collect();
                let at = dice.roll(lines.len().max(1));
                match lines.get_mut(at) {
                    Some(line) => line.push_str(["a", "b"][dice.roll(2)]),
                    None => lines.push(format!("{step}")),
                }
                p.write(m, &lines.join("\n"));
            }
            (8, _, Some(m)) if dice.roll(4) == 0 => drop(p.project.delete_interpretation(m)),
            (9 | 12, ..) if !p.state().decisions.is_empty() => {
                let d = p.state().decisions[0].clone();
                let v = d.versions[dice.roll(d.versions.len())].clone();
                let ids: Vec<Id> = d.versions.iter().flat_map(|v| v.ids.clone()).collect();
                p.project.decide(d.item, d.field, &ids, v.value).unwrap();
                decided += 1;
            }
            (13, _, Some(i)) if p.idea(i).kept.is_some() => p.project.keep(i).unwrap(),
            (10, Some(c), _) if p.code(c).kept.is_some() => p.project.keep(c).unwrap(),
            (10 | 11, ..) => drop(p.project.share("").unwrap()),
            _ => {
                // Some of the files from someone else's copy arrive here.
                for (name, bytes) in list(&folders[dice.roll(3)]) {
                    if dice.roll(3) > 0 && !folders[who].join(&name).exists() {
                        put(&folders[who], &name, &bytes);
                    }
                }
                p.receive();
            }
        }
    }
    t.settle();
    decided
}

fn random_thinking(p: &mut Person, source: Id, id: Id, dice: &mut Dice) {
    let me = p.snap().me;
    let state = p.state().clone();
    let word = ["a", "b", "c"][dice.roll(3)];
    let order = ["first", "second"][dice.roll(2)];
    match dice.roll(12) {
        0 | 1 => {
            let rival = (dice.roll(2) == 0).then_some(id);
            p.project.add_interpretation(order, word, "1\n\n2", dice.roll(3) == 0, rival).unwrap();
        }
        2 => drop(p.rethink(id, |i| i.title = word.into()).unwrap()),
        3 | 4 => {
            let status = ["considering", "holding", "rejected\nno", "question"][dice.roll(4)];
            p.rethink(id, |i| i.status = status.into()).unwrap();
        }
        5 => drop(p.rethink(id, |i| i.order = order.into()).unwrap()),
        6 | 7 => {
            let bearing = [Bearing::Supports, Bearing::Challenges, Bearing::Unsure][dice.roll(3)];
            let _ = p.project.add_evidence(id, source, 0, 7, "I never", bearing, "");
        }
        8 => {
            if let Some(own) = state.evidence.iter().find(|e| Some(e.coder) == me) {
                p.project.remove_evidence(own.id).unwrap();
            }
        }
        9 => drop(p.project.add_rival(id, state.interpretations[0].id)),
        10 => {
            if let Some(own) = state.rivals.iter().find(|r| Some(r.coder) == me) {
                p.project.remove_rival(own.id).unwrap();
            }
        }
        _ => {
            // Refused once it has been shared.
            let private = !p.snap().private.contains(&id);
            let before = p.idea(id);
            let count = |p: &Person| p.state().evidence.iter().filter(|e| e.interpretation == id).count();
            let evidence = count(p);
            let _ = p.project.set_private(id, private);
            assert_eq!(as_shown(&p.idea(id)), as_shown(&before));
            assert_eq!(count(p), evidence);
        }
    }
}

/// Files made when the format was settled. If this fails, colleagues with an
/// older version would see a different project: raise `FORMAT` instead of
/// changing the expected result.
#[test]
fn the_rules_have_not_changed() {
    let tests = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    let golden = tests.join("golden");
    if std::env::var_os("STRAND_NEW_GOLDEN").is_some() {
        let mut t = busy();
        let a = t.ana.project.add_code("Moved", RED, None).unwrap();
        let b = t.ana.project.add_code("Moved", RED, None).unwrap();
        let m = t.ana.think("Choice", "x", false);
        t.settle();
        t.ana.edit(a, |c| c.parent = Some(b));
        t.ben.edit(b, |c| c.parent = Some(a));
        t.cy.edit(b, |c| c.colour = "#123456".into());
        t.ana.write(m, "Ana");
        t.ben.write(m, "Ben");
        t.cy.project.delete_interpretation(m).unwrap();
        t.settle();
        t.ana.define(a, "last");
        let e = t.ana.think("Trust needs time", "", false);
        let rival = t.ana.project.add_interpretation("second", "Trust needs luck", "", false, Some(e)).unwrap();
        t.settle();
        t.ana.project.add_evidence(e, t.source, 0, 7, "I never", Bearing::Challenges, "So early").unwrap();
        t.ben.project.add_evidence(rival, t.source, 2, 7, "never", Bearing::Supports, "").unwrap();
        t.ana.rethink(e, |i| i.status = "holding".into()).unwrap();
        t.ben.rethink(e, |i| i.status = "rejected\nNot for P1".into()).unwrap();
        t.cy.rethink(e, |i| i.title = "Trust needs time and luck".into()).unwrap();
        t.cy.project.delete_interpretation(rival).unwrap();
        t.ana.rethink(rival, |i| i.order = "first".into()).unwrap();
        let draft = t.ben.project.add_note(&note("At the clinic", "Nobody spoke.")).unwrap();
        t.ben.project.finish_note(&draft).unwrap();
        t.settle();
        copy(&t.ana.folder, &golden);
        fs::write(golden.join("expected.txt"), t.ana.snap().fingerprint).unwrap();
    }
    let dir = tempfile::TempDir::new().unwrap();
    copy(&golden, dir.path());
    let expected = fs::read_to_string(dir.path().join("expected.txt")).unwrap();
    let project = Project::join(dir.path().to_str().unwrap(), &dir.path().join("p")).unwrap();
    let state = project.state();
    assert!(state.codes.len() == 3 && !state.notices.is_empty());
    assert_eq!((state.interpretations.len(), state.rivals.len(), state.evidence.len()), (4, 1, 2));
    assert_eq!(state.sources.iter().filter_map(|s| s.note.as_ref()).count(), 1);
    let undecided = |f| state.decisions.iter().any(|d| d.field == f);
    assert!(undecided(Field::Status) && undecided(Field::Text) && !undecided(Field::Title));
    assert_eq!(project.snapshot().unwrap().fingerprint, expected);
}

// ---- interpretations -----------------------------------------------------------

#[test]
fn rival_views_of_an_interpretation_wait_for_a_decision() {
    let mut t = team();
    let e = t.ana.think("  Trust needs time\n", "", false);
    let now = t.ana.idea(e);
    assert_eq!((now.title.as_str(), now.order.as_str(), now.status.as_str()), ("Trust needs time", "first", "considering"));
    t.settle();
    // Rejecting takes a reason.
    assert!(t.ana.rethink(e, |i| i.status = "rejected\n ".into()).unwrap_err().to_string().contains("why"));
    assert!(t.ana.rethink(e, |i| i.status = "proven".into()).is_err());
    assert!(t.ana.rethink(e, |i| i.order = "third".into()).is_err());
    t.ana.rethink(e, |i| i.status = "question".into()).unwrap();
    t.ben.rethink(e, |i| i.status = "rejected\n  P1 trusted at once ".into()).unwrap();
    t.cy.rethink(e, |i| i.title = "Trust needs time and luck".into()).unwrap();
    t.settle();
    let d = &t.cy.state().decisions;
    assert_eq!((d.len(), d[0].field, d[0].versions.len()), (1, Field::Status, 2));
    assert_eq!(t.ana.idea(e).title, "Trust needs time and luck");
    t.cy.choose("rejected\nP1 trusted at once");
    t.settle();
    assert!(t.ana.state().decisions.is_empty());
    let told: Vec<String> =
        t.ana.project.history(Some(e), 9).unwrap().into_iter().map(|h| format!("{}: {}", h.author, h.message)).collect();
    assert!(told[0].contains("kept Ben's view of it over Ana's"), "{told:?}");
    assert!(told.iter().any(|m| m.contains("rejected it: P1 trusted at once")), "{told:?}");
    assert!(told.iter().any(|m| m.contains("it is an open question")), "{told:?}");
    assert!(told.iter().any(|m| m.contains("renamed it to \u{201c}Trust needs time and luck\u{201d}")), "{told:?}");
    assert_eq!(told.last().unwrap(), "Ana: Added interpretation \u{201c}Trust needs time\u{201d}");
}

/// The orders are no stages: something can move, and back.
#[test]
fn an_interpretation_moves_between_the_orders() {
    let mut t = team();
    let i = t.ana.think("Waiting is a test", "one", false);
    t.settle();
    t.ana.rethink(i, |i| i.order = "second".into()).unwrap();
    t.ben.write(i, "two");
    t.settle();
    assert_eq!((t.cy.idea(i).order.as_str(), t.cy.idea(i).text.as_str()), ("second", "two\n"));
    t.cy.rethink(i, |i| i.order = "first".into()).unwrap();
    t.settle();
    assert_eq!(t.ana.idea(i).order, "first");
    let told = t.ana.project.history(Some(i), 9).unwrap();
    assert!(told[0].message.ends_with("moved it to first order"), "{told:?}");
}

#[test]
fn a_challenge_cannot_quietly_disappear() {
    let mut t = team();
    let e = t.ana.think("Trust needs time", "", false);
    t.settle();
    let source = t.source;
    let add = |p: &mut Person, bearing| {
        p.project.add_evidence(e, source, 2, 7, "never", bearing, "Never is long")
    };
    let challenge = add(&mut t.ben, Bearing::Challenges).unwrap();
    assert!(add(&mut t.ben, Bearing::Challenges).is_err(), "already there");
    // Ana deletes it, with her own evidence, without having seen that.
    add(&mut t.ana, Bearing::Supports).unwrap();
    t.ana.project.delete_interpretation(e).unwrap();
    assert!(t.ana.state().interpretations.is_empty() && t.ana.state().evidence.is_empty());
    t.settle();
    assert!(t.ana.idea(e).kept.unwrap().in_use);
    assert_eq!(t.ana.state().evidence.len(), 1);
    assert!(t.ana.project.delete_interpretation(e).is_err());
    assert!(t.ana.project.remove_evidence(challenge).is_err());
    t.ana.project.keep(e).unwrap();
    t.settle();
    assert!(t.ben.idea(e).kept.is_none());
    t.ben.project.remove_evidence(challenge).unwrap();
    t.settle();
    assert!(t.ana.state().evidence.is_empty());
    let told = t.ana.project.history(Some(e), 9).unwrap();
    assert!(told.iter().any(|h| h.message.ends_with("that challenges \u{201c}Trust needs time\u{201d}: Never is long")));
}

#[test]
fn rivals_stand_side_by_side() {
    let mut t = team();
    let a = t.ana.think("Time", "", false);
    let b = t.ana.project.add_interpretation("second", "Luck", "", false, Some(a)).unwrap();
    let c = t.ana.think("Staff", "", false);
    assert!(t.ana.project.add_rival(b, a).is_err(), "already rivals");
    assert!(t.ana.project.add_rival(c, c).is_err());
    t.settle();
    let link = t.ben.state().rivals[0].clone();
    assert_eq!(link.interpretations, [a.min(b), a.max(b)]);
    assert!(t.ben.project.remove_rival(link.id).is_err());
    t.ana.project.remove_rival(link.id).unwrap();
    t.ana.project.add_rival(a, b).unwrap();
    t.settle();
    assert_eq!(t.ben.state().rivals.len(), 1);
    t.ben.project.delete_interpretation(b).unwrap();
    t.settle();
    assert!(t.ana.state().rivals.is_empty());
}

// ---- field notes ---------------------------------------------------------------

#[test]
fn a_field_note_becomes_a_source_and_can_be_reopened_until_it_is_shared() {
    let mut t = team();
    let draft = t.ana.project.add_note(&NoteText { date: "2027-01-08".into(), ..NoteText::default() }).unwrap();
    assert!(t.ana.project.finish_note(&draft).is_err(), "still empty");
    let text = "Nobody spoke.\n\n  \u{201c}Next!\u{201d} she called \u{2013} twice.";
    t.ana.project.update_note(&draft, &note("In the waiting room", text)).unwrap();
    assert_eq!(t.ana.snap().drafts[0].note.text, text);
    assert_eq!((t.ana.snap().unshared, t.ana.state().sources.len()), (0, 1));

    let s = t.ana.project.finish_note(&draft).unwrap();
    assert!(t.ana.snap().drafts.is_empty());
    let source = t.ana.state().sources.iter().find(|x| x.id == s).unwrap().clone();
    assert_eq!(source.note, Some(Observed { date: "2027-01-08".into(), place: "The clinic".into() }));
    let whole = t.ana.project.source_text(s).unwrap();
    assert_eq!(whole, format!("In the waiting room\n8 January 2027, The clinic\n\n{text}\n"));
    assert!(t.ana.project.source_pdf(s).unwrap().starts_with(b"%PDF-"));
    let at = whole.chars().position(|c| c == 'N').unwrap();
    let i = t.ana.think("Silence", "", false);
    t.ana.project.add_evidence(i, s, at, at + 6, "Nobody", Bearing::Supports, "").unwrap();

    // Going on with it takes away what was marked.
    assert_eq!(t.ana.project.reopen_note(s).unwrap(), draft);
    assert_eq!((t.ana.state().sources.len(), t.ana.state().evidence.len()), (1, 0));
    t.ana.project.update_note(&draft, &note("In the waiting room", "Somebody spoke.")).unwrap();
    let s = t.ana.project.finish_note(&draft).unwrap();
    t.settle();
    assert_eq!(t.ben.project.source_pdf(s).unwrap(), t.ana.project.source_pdf(s).unwrap());
    assert!(t.ben.project.source_text(s).unwrap().contains("Somebody spoke."));
    assert!(t.ana.project.reopen_note(s).is_err());
    let told = t.ben.project.history(None, 9).unwrap();
    assert!(told.iter().any(|h| h.message == "Added field note \u{201c}In the waiting room\u{201d}"), "{told:?}");
}

#[test]
fn drafts_stay_here_but_are_in_a_backup() {
    let mut t = team();
    let secret = t.ana.project.add_note(&note("Hush", "Mumble")).unwrap();
    let done = t.ana.project.add_note(&note("Done", "Said")).unwrap();
    let done = t.ana.project.finish_note(&done).unwrap();
    let backup = t.dir.path().join("a.strandbackup");
    t.ana.project.back_up(&backup).unwrap();
    t.settle();
    let shared = list(&t.ana.folder);
    assert!(!shared.values().any(|b| String::from_utf8_lossy(b).contains("Hush") || String::from_utf8_lossy(b).contains(&secret)));
    assert!(t.ben.snap().drafts.is_empty());
    drop(std::mem::replace(&mut t.ana.project, Project::restore(&backup, &t.dir.path().join("again")).unwrap()));
    assert_eq!(Project::glance(&t.dir.path().join("Ana")).unwrap().private, 1);
    assert_eq!(t.ana.snap().drafts.len(), 1);
    assert!(t.ana.snap().unsent.contains(&done));
    // It turns out to have been shared, so it can't be reopened any more.
    t.ana.project.connect(t.ana.folder.to_str().unwrap()).unwrap();
    assert!(t.ana.project.reopen_note(done).is_err());
    assert_eq!(t.ana.snap().drafts.len(), 1);
    t.ana.project.delete_note(&secret).unwrap();
    assert!(t.ana.snap().drafts.is_empty());
    assert!(t.ana.project.update_note(&secret, &note("Hush", "Again")).is_err());
}

#[test]
fn links_to_private_interpretations_lose_their_titles_here_too() {
    let mut t = team();
    let secret = t.ana.think("Secret", "x", true);
    let link = format!("see [Secret](strand:interpretation/{secret})");
    let e = t.ana.think("Open", &link, false);
    t.ana.rethink(e, |i| i.status = format!("rejected\n{link}")).unwrap();
    t.ana.project.add_evidence(e, t.source, 2, 7, "never", Bearing::Unsure, &link).unwrap();
    t.ana.share();
    let shared = list(&t.ana.folder);
    assert!(shared.values().any(|b| String::from_utf8_lossy(b).contains("see [interpretation](strand:interpretation/")));
    assert!(!shared.values().any(|b| String::from_utf8_lossy(b).contains("Secret")));
}

#[test]
fn a_late_file_holds_up_only_what_builds_on_it() {
    let mut t = team();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    t.ana.share();
    let late = t.ana.latest_share();
    t.ana.define(c, "D");
    let other = t.ana.think("Ideas", "x", false);
    t.ana.share();
    copy(&t.ana.folder.clone(), &t.ben.folder);
    let bytes = fs::read(t.ben.folder.join(&late)).unwrap();
    fs::remove_file(t.ben.folder.join(&late)).unwrap();

    t.ben.receive();
    assert!(t.ben.state().codes.is_empty());
    assert_eq!(t.ben.idea(other).title, "Ideas");
    assert!(messages(&t.ben).contains("Waiting for an earlier file from Ana"));
    put(&t.ben.folder, &late, &bytes);
    t.ben.receive();
    assert_eq!(t.ben.code(c).definition, "D");
    t.settle();
}

#[test]
fn half_a_file_is_not_used_and_not_forgotten() {
    let mut t = team();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    t.ana.project.add_code("Fear", RED, None).unwrap();
    t.ana.share();
    let name = t.ana.latest_share();
    let bytes = fs::read(t.ana.folder.join(&name)).unwrap();
    let mut wrong = bytes.clone();
    wrong[bytes.len() / 2] ^= 1;
    for part in [&bytes[..0], &bytes[..bytes.len() / 2], &bytes[..bytes.len() - 1], &wrong] {
        put(&t.ben.folder, &name, part);
        t.ben.receive();
        assert!(t.ben.state().codes.is_empty());
        assert!(messages(&t.ben).contains("from Ana hasn't arrived completely"));
    }
    put(&t.ben.folder, &name, &bytes);
    t.ben.receive();
    assert_eq!(t.ben.code(c).name, "Trust");
    t.settle();
}

#[test]
fn a_source_waits_for_its_text() {
    let mut t = team();
    let s = t.ana.project.add_source(page("Interview 2", "Another voice."), PDF).unwrap();
    t.ana.share();
    let share = t.ana.latest_share();
    put(&t.ben.folder, &share, &fs::read(t.ana.folder.join(&share)).unwrap());
    t.ben.receive();
    assert_eq!(t.ben.state().sources.len(), 1);
    // A text that arrived in part.
    let text = t.ana.files().into_iter().find(|f| f.contains("/texts/") && !t.ben.files().contains(f));
    let text = text.unwrap();
    put(&t.ben.folder, &text, b"Another");
    t.ben.receive();
    assert_eq!(t.ben.state().sources.len(), 1);
    fs::remove_file(t.ben.folder.join(&text)).unwrap();
    t.deliver();
    t.ben.receive();
    assert_eq!(t.ben.project.source_text(s).unwrap(), "Another voice.\n");
    t.settle();
}

#[test]
fn work_does_not_wait_for_a_pdf() {
    let mut t = team();
    let s = t.ana.project.add_source(page("Interview 2", "Another voice."), b"%PDF-1.4 second").unwrap();
    let c = t.ana.project.add_code("Voice", RED, None).unwrap();
    t.ana.project.add_coding(s, c, 8, 13, "voice").unwrap();
    t.ana.share();
    copy(&t.ana.folder.clone(), &t.ben.folder);
    let end = format!("{}.pdf", Id::of(b"%PDF-1.4 second"));
    let pdf = t.ben.files().into_iter().find(|f| f.ends_with(&end)).unwrap();
    put(&t.ben.folder, &pdf, b"%PDF-1.4 sec");
    t.ben.receive();
    assert_eq!(t.ben.state().codings.len(), 1);
    assert_eq!(t.ben.snap().without_pdf, [s]);
    assert!(messages(&t.ben).contains("The PDF of \u{201c}Interview 2\u{201d} isn't here yet"));
    // Everyone has the same project, with or without it.
    assert_eq!(t.ben.snap().fingerprint, t.ana.snap().fingerprint);
    fs::remove_file(t.ben.folder.join(&pdf)).unwrap();
    t.deliver();
    t.ben.receive();
    assert_eq!(t.ben.project.source_pdf(s).unwrap(), b"%PDF-1.4 second");
    assert_eq!(messages(&t.ben), "");
}

#[test]
fn a_damaged_pdf_is_fetched_again_and_holds_nothing_up() {
    let mut t = team();
    let name = format!("{}.pdf", Id::of(PDF));
    fs::write(t.dir.path().join("Ben/pdfs").join(&name), b"%PDF-1.4 as it l").unwrap();
    assert!(t.ben.project.source_pdf(t.source).is_err());
    let backup = t.dir.path().join("b.strandbackup");
    t.ben.project.back_up(&backup).unwrap();
    assert_eq!(t.ben.snap().without_pdf, [t.source]);
    t.ben.receive();
    assert_eq!(t.ben.project.source_pdf(t.source).unwrap(), PDF);
}

#[test]
fn a_new_folder_gets_the_pdfs_too() {
    let mut t = team();
    let new = t.dir.path().join("new");
    fs::create_dir(&new).unwrap();
    t.ben.project.connect(new.to_str().unwrap()).unwrap();
    t.ben.share();
    let mut again = Project::join(new.to_str().unwrap(), &t.dir.path().join("x")).unwrap();
    assert_eq!(again.snapshot().unwrap().without_pdf, [t.source]);
    again.receive().unwrap();
    assert_eq!(again.source_pdf(t.source).unwrap(), PDF);
}

#[test]
fn projects_from_before_are_left_alone() {
    let dir = tempfile::TempDir::new().unwrap();
    let root = dir.path().join("p");
    drop(Project::create(&root, "Old study", "Ana").unwrap());
    let db = rusqlite::Connection::open(root.join("project.db")).unwrap();
    for old in ["4", "3", "2"] {
        db.execute("UPDATE settings SET value = ?1 WHERE name = 'format'", [old]).unwrap();
        assert_eq!(strand_core::old_project(&root).as_deref(), Some("Old study"));
        assert!(Project::open(&root).err().unwrap().to_string().contains("earlier version"));
    }
    drop(db);
    let before = list(&root);
    let error = Project::open(&root).err().unwrap().to_string();
    assert!(error.contains("earlier version"), "{error}");
    assert!(Project::glance(&root).is_err());
    assert_eq!(strand_core::old_project(&root).as_deref(), Some("Old study"));
    // Nor a backup of one.
    let restored = dir.path().join("restored");
    let error = Project::restore(&root.join("project.db"), &restored).err().unwrap().to_string();
    assert!(error.contains("earlier version") && !restored.exists(), "{error}");
    assert_eq!(list(&root), before);
}

#[test]
fn files_that_disappear_remove_nothing() {
    let mut t = team();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    t.settle();
    let before = t.ben.snap().fingerprint;
    for p in t.all() {
        fs::remove_dir_all(p.folder.join("people")).unwrap();
    }
    t.ben.receive();
    assert_eq!(t.ben.snap().fingerprint, before);
    assert!(messages(&t.ben).contains("Nothing was removed"));
    t.ana.receive();
    assert!(t.ana.snap().can_share_again);
    // Everyone repairs their own part, and a newcomer gets everything.
    for p in t.all() {
        p.receive();
        p.project.share_again().unwrap();
    }
    t.deliver();
    let dee = person(t.dir.path(), &t.cy.folder, "Dee", None);
    assert_eq!(dee.code(c).name, "Trust");
    assert_eq!(dee.project.source_text(t.source).unwrap(), format!("{TEXT}\n"));
}

#[test]
fn an_unreachable_folder_does_not_stop_the_work() {
    let mut t = team();
    let away = t.dir.path().join("away");
    fs::rename(&t.ana.folder, &away).unwrap();
    t.ana.receive();
    assert!(messages(&t.ana).contains("can't be reached"));
    t.ana.project.add_code("Trust", RED, None).unwrap();
    assert!(t.ana.project.share("").is_err());
    assert_eq!(t.ana.snap().unshared, 1);
    fs::rename(&away, &t.ana.folder).unwrap();
    t.ana.receive();
    t.settle();
    assert_eq!(t.ben.state().codes.len(), 1);
}

#[test]
fn a_share_that_failed_halfway_is_finished_later() {
    let mut t = team();
    t.ana.project.add_code("Trust", RED, None).unwrap();
    // Something is in the way of the device's folder.
    let latest = t.ana.latest_share();
    let device = t.ana.folder.join(latest.rsplit_once('/').unwrap().0);
    let aside = device.with_extension("aside");
    fs::rename(&device, &aside).unwrap();
    fs::write(&device, "").unwrap();
    assert!(t.ana.project.share("").is_err());
    assert_eq!(t.ana.snap().unshared, 1);
    fs::remove_file(&device).unwrap();
    fs::rename(&aside, &device).unwrap();
    t.settle();
    assert_eq!(t.ben.state().codes.len(), 1);
    let numbers: Vec<_> = t.ana.files().into_iter().filter(|f| f.contains("/000003-")).collect();
    assert!(numbers.is_empty(), "the same number was tried again: {numbers:?}");
}

#[test]
fn duplicates_and_strays_are_ignored_and_mentioned() {
    let mut t = team();
    t.ana.project.add_code("Trust", RED, None).unwrap();
    t.settle();
    let name = t.ana.latest_share();
    let bytes = fs::read(t.ben.folder.join(&name)).unwrap();
    let before = t.ben.snap().fingerprint;
    let stem = name.strip_suffix(".strand").unwrap();
    for stray in [
        format!("{stem} (conflicted copy 2027-01-08 101112).strand"),
        format!("{stem}-ANAS-LAPTOP.strand"),
        "people/notes.docx".into(),
        "holiday.jpg".into(),
    ] {
        put(&t.ben.folder, &stray, &bytes);
        t.ben.receive();
        assert!(messages(&t.ben).contains(&stray), "{}", messages(&t.ben));
        fs::remove_file(t.ben.folder.join(&stray)).unwrap();
    }
    // Clutter isn't worth a message.
    put(&t.ben.folder, ".DS_Store", b"x");
    put(&t.ben.folder, "people/desktop.ini", b"x");
    put(&t.ben.folder, "people/~strand-123.tmp", b"x");
    t.ben.receive();
    assert_eq!(messages(&t.ben), "");
    assert_eq!(t.ben.snap().fingerprint, before);
}

// ---- restoring ----------------------------------------------------------------

#[test]
fn a_restored_backup_never_reuses_a_number() {
    let mut t = team();
    t.ana.project.add_code("Before", RED, None).unwrap();
    let private = t.ana.think("Secret", "mine", true);
    let backup = t.dir.path().join("a.strandbackup");
    t.ana.project.back_up(&backup).unwrap();
    t.ana.project.add_code("After", RED, None).unwrap();
    t.settle();
    let files = list(&t.ana.folder);

    let root = t.dir.path().join("restored");
    let mut ana = Project::restore(&backup, &root).unwrap();
    assert_eq!(ana.state().interpretations[0].id, private);
    assert_eq!(ana.source_pdf(t.source).unwrap(), PDF);
    ana.connect(t.ana.folder.to_str().unwrap()).unwrap();
    assert_eq!(ana.snapshot().unwrap().unshared, 0);
    ana.add_code("Later", RED, None).unwrap();
    ana.share("").unwrap();
    for (name, bytes) in &files {
        assert_eq!(&fs::read(t.ana.folder.join(name)).unwrap(), bytes);
    }
    t.settle();
    assert_eq!(t.ben.state().codes.len(), 3);
}

/// The whole computer was put back, so Strand wasn't told.
#[test]
fn a_computer_that_was_put_back_becomes_a_new_device() {
    for caught_up in [true, false] {
        let mut t = team();
        let root = t.dir.path().join("Ana");
        let old = t.dir.path().join("old");
        fs::create_dir(&old).unwrap();
        copy(&root, &old);
        t.ana.project.add_code("One", RED, None).unwrap();
        t.settle();
        // Back to the earlier state, with or without what was shared since.
        let share = t.ana.latest_share();
        let bytes = fs::read(t.ana.folder.join(&share)).unwrap();
        if !caught_up {
            fs::remove_file(t.ana.folder.join(&share)).unwrap();
        }
        let folder = t.ana.folder.clone();
        t.ana = Person { project: Project::open(&old).unwrap(), folder };
        t.ana.project.add_code("Two", RED, None).unwrap();
        t.ana.share();
        put(&t.ana.folder, &share, &bytes);
        t.settle();
        assert_eq!(t.ben.state().codes.len(), 2, "caught up: {caught_up}");
        t.ana.project.add_code("Three", RED, None).unwrap();
        t.settle();
        let me = t.ana.snap().me.unwrap();
        let devices = fs::read_dir(t.ben.folder.join("people").join(me.short())).unwrap().count();
        assert_eq!(devices, 2, "caught up: {caught_up}");
    }
}

#[test]
fn a_lost_folder_can_be_rebuilt_from_any_computer() {
    let mut t = team();
    t.ana.project.add_code("Trust", RED, None).unwrap();
    t.settle();
    let fingerprint = t.ben.snap().fingerprint;
    let new = t.dir.path().join("new");
    fs::create_dir(&new).unwrap();
    t.ben.project.connect(new.to_str().unwrap()).unwrap();
    assert!(t.ben.snap().unshared > 3);
    t.ben.share();
    let root = t.dir.path().join("x");
    let again = Project::join(new.to_str().unwrap(), &root).unwrap();
    assert_eq!(again.snapshot().unwrap().fingerprint, fingerprint);
}

// ---- other ------------------------------------------------------------------------

#[test]
fn people_can_only_remove_their_own_work() {
    let mut t = team();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    let coding = t.ana.project.add_coding(t.source, c, 0, 7, "I never").unwrap();
    t.settle();
    assert!(t.ben.project.remove_coding(coding).is_err());
    assert!(t.ben.project.delete_code(c).is_err());
    t.ana.project.remove_coding(coding).unwrap();
    t.settle();
    assert!(t.ben.state().codings.is_empty());
    t.ben.project.delete_code(c).unwrap();
}

#[test]
fn selections_must_match_the_frozen_text() {
    let mut t = team();
    let s = t.ana.project.add_source(page("E", "😀 e\u{301}t\u{e9} fine"), PDF).unwrap();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    let e = t.ana.think("Time", "", false);
    for (start, end, quote) in [(0, 7, "I ALWAYS"), (5, 5, ""), (9, 3, ""), (0, 999, "I never")] {
        assert!(t.ana.project.add_coding(t.source, c, start, end, quote).is_err());
        assert!(t.ana.project.add_evidence(e, t.source, start, end, quote, Bearing::Unsure, "").is_err());
    }
    // Positions count code points.
    t.ana.project.add_coding(s, c, 2, 5, "\u{e9}t\u{e9}").unwrap();
    assert!(t.ana.project.add_coding(s, c, 2, 5, "\u{e9}t\u{e9}").is_err(), "already there");
}

#[test]
fn a_source_can_be_taken_back_until_it_is_shared() {
    let mut t = team();
    let name = "Overlooked Name";
    let s = t.ana.project.add_source(page("Interview 2", name), b"%PDF-1.4 original").unwrap();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    let coding = t.ana.project.add_coding(s, c, 0, 10, "Overlooked").unwrap();
    t.ana.project.remove_coding(coding).unwrap();
    let e = t.ana.think("Time", "", false);
    t.ana.project.add_evidence(e, s, 0, 10, "Overlooked", Bearing::Supports, name).unwrap();
    let hidden = t.ana.think("Luck", "", true);
    t.ana.project.add_evidence(hidden, s, 0, 10, "Overlooked", Bearing::Supports, name).unwrap();
    t.ana.project.remove_source(s).unwrap();
    assert_eq!(t.ana.state().sources.len(), 1);
    assert!(t.ana.state().evidence.is_empty());
    // The code, and the interpretation with its first version.
    assert_eq!(t.ana.snap().unshared, 3);
    // No trace, in Strand's own storage either.
    let traces: Vec<String> = list(&t.dir.path().join("Ana"))
        .into_iter()
        .filter(|(_, b)| b.windows(name.len()).any(|w| w == name.as_bytes()) || b == b"%PDF-1.4 original")
        .map(|(n, _)| n)
        .collect();
    assert!(traces.is_empty(), "{traces:?}");
    t.settle();
    assert!(t.ana.project.remove_source(t.source).is_err());
}

#[test]
fn history_reads_as_plain_language() {
    let mut t = team();
    let c = t.ana.project.add_code("Trust", RED, None).unwrap();
    t.ana.define(c, "D");
    t.ana.edit(c, |c| c.name = "Faith".into());
    t.ana.project.share("First ideas").unwrap();
    t.settle();
    let all = t.ben.project.history(None, 50).unwrap();
    assert_eq!(all[0].message, "Shared with a note: First ideas");
    let h = t.ben.project.history(Some(c), 50).unwrap();
    let told: Vec<&str> = h.iter().map(|e| e.message.as_str()).collect();
    assert_eq!(told, [
        "Code \u{201c}Trust\u{201d}: renamed it to \u{201c}Faith\u{201d}",
        "Code \u{201c}Trust\u{201d}: changed its definition to \u{201c}D\u{201d}",
        "Added code \u{201c}Trust\u{201d}",
    ]);
    assert_eq!(h[0].author, "Ana");
}

#[test]
fn a_project_can_only_be_open_once() {
    let t = team();
    let error = Project::open(&t.dir.path().join("Ana")).err().unwrap().to_string();
    assert!(error.contains("already open"), "{error}");
    let glance = Project::glance(&t.dir.path().join("Ana")).unwrap();
    assert_eq!((glance.name.as_str(), glance.unshared, glance.has_folder), ("Study", 0, true));
}

/// Run with `--ignored --nocapture` and `--release` to see how long things take.
#[test]
#[ignore]
fn fifty_thousand_changes() {
    let mut t = team();
    let text = "word ".repeat(12_000);
    let s = t.ana.project.add_source(page("Long", &text), PDF).unwrap();
    let codes: Vec<Id> =
        (0..100).map(|i| t.ana.project.add_code(&format!("C{i}"), RED, None).unwrap()).collect();
    let started = std::time::Instant::now();
    t.ana.project.add_many_codings_for_tests(s, &codes, 50_000).unwrap();
    println!("made: {:?}", started.elapsed());
    let time = |what: &str, work: &mut dyn FnMut()| {
        let started = std::time::Instant::now();
        work();
        println!("{what}: {:?}", started.elapsed());
    };
    time("one more code", &mut || assert!(t.ana.project.add_code("X", RED, None).is_ok()));
    time("share", &mut || assert!(t.ana.share() > 50_000));
    copy(&t.ana.folder.clone(), &t.ben.folder);
    time("receive", &mut || assert!(t.ben.receive()));
    assert_eq!(t.ben.state().codings.len(), 50_000);
    time("history", &mut || drop(t.ben.project.history(None, 300).unwrap()));
    time("snapshot", &mut || drop(serde_json::to_string(&t.ben.snap()).unwrap()));
    let root = t.dir.path().join("Ben");
    drop(t.ben.project);
    time("open", &mut || drop(Project::open(&root).unwrap()));
}
