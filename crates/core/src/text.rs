//! Combining edits to a memo's text.
//!
//! Two computers must get exactly the same result, so what this does is part of
//! the format. Don't change it without raising `FORMAT`, and don't replace it with
//! a library that may change by itself.

/// Lines that differ: `old` in the starting text became `new` in the other.
struct Hunk {
    old: (usize, usize),
    new: (usize, usize),
}

/// Comparing more than this many pairs of lines isn't attempted.
const MOST: usize = 4_000_000;

fn lines(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

/// By longest common subsequence. Where several are equally long, lines of the
/// old text are skipped first.
fn diff(old: &[&str], new: &[&str]) -> Option<Vec<Hunk>> {
    let head = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let tail = old[head..].iter().rev().zip(new[head..].iter().rev()).take_while(|(a, b)| a == b).count();
    let (a, b) = (&old[head..old.len() - tail], &new[head..new.len() - tail]);
    if a.is_empty() && b.is_empty() {
        return Some(Vec::new());
    }
    if a.len().saturating_mul(b.len()) > MOST {
        return None;
    }
    let width = b.len() + 1;
    let mut longest = vec![0u32; (a.len() + 1) * width];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            longest[i * width + j] = if a[i] == b[j] {
                longest[(i + 1) * width + j + 1] + 1
            } else {
                longest[(i + 1) * width + j].max(longest[i * width + j + 1])
            };
        }
    }
    let mut hunks: Vec<Hunk> = Vec::new();
    let (mut i, mut j) = (0, 0);
    let (mut from_i, mut from_j) = (0, 0);
    let mut close = |from: (usize, usize), to: (usize, usize)| {
        if from != to {
            hunks.push(Hunk { old: (head + from.0, head + to.0), new: (head + from.1, head + to.1) });
        }
    };
    while i < a.len() && j < b.len() {
        if a[i] == b[j] {
            close((from_i, from_j), (i, j));
            (i, j) = (i + 1, j + 1);
            (from_i, from_j) = (i, j);
        } else if longest[(i + 1) * width + j] >= longest[i * width + j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    close((from_i, from_j), (a.len(), b.len()));
    Some(hunks)
}

/// Apply both sets of edits to `base`, or `None` if they touch the same or
/// neighbouring lines in different ways.
pub(crate) fn combine(base: &str, one: &str, two: &str) -> Option<String> {
    let (base, one, two) = (lines(base), lines(one), lines(two));
    let sides = [(diff(&base, &one)?, one), (diff(&base, &two)?, two)];
    let mut next = [0, 0];
    let mut at = 0;
    let mut out = String::new();
    loop {
        let start = |side: usize| sides[side].0.get(next[side]).map(|h| h.old.0);
        let Some(from) = [start(0), start(1)].into_iter().flatten().min() else { break };
        // Everything that touches, directly or through another edit.
        let first = next;
        let mut to = from;
        loop {
            let before = next;
            for side in 0..2 {
                while let Some(h) = sides[side].0.get(next[side]).filter(|h| h.old.0 <= to) {
                    to = to.max(h.old.1);
                    next[side] += 1;
                }
            }
            if next == before {
                break;
            }
        }
        out.extend(base[at..from].iter().copied());
        let edited = |side: usize| {
            let hunks = &sides[side].0[first[side]..next[side]];
            let (a, z) = (hunks.first()?, hunks.last()?);
            Some(sides[side].1[a.new.0 - (a.old.0 - from)..z.new.1 + (to - z.old.1)].concat())
        };
        match (edited(0), edited(1)) {
            (Some(a), Some(b)) if a != b => return None,
            (a, b) => out.push_str(&a.or(b)?),
        }
        at = to;
    }
    out.extend(base[at..].iter().copied());
    Some(out)
}

/// Both texts in one: what they share once, and where they differ one after the other.
pub(crate) fn both(one: &str, two: &str) -> String {
    let (a, b) = (lines(one), lines(two));
    let Some(hunks) = diff(&a, &b) else { return format!("{one}\n{two}") };
    let mut out = String::new();
    let mut at = 0;
    for h in hunks {
        out.extend(a[at..h.old.1].iter().copied());
        out.extend(b[h.new.0..h.new.1].iter().copied());
        at = h.old.1;
    }
    out.extend(a[at..].iter().copied());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// If one of these has to change, `FORMAT` has to go up.
    #[test]
    fn fixed_examples() {
        let base = "one\n\ntwo\n\nthree\n";
        let yes = [
            (base, "ONE\n\ntwo\n\nthree\n", "one\n\ntwo\n\nTHREE\n", "ONE\n\ntwo\n\nTHREE\n"),
            (base, "ONE\n\ntwo\n\nthree\n", "ONE\n\ntwo\n\nthree!\n", "ONE\n\ntwo\n\nthree!\n"),
            (base, "zero\n\none\n\ntwo\n\nthree\n", "one\n\nthree\n", "zero\n\none\n\nthree\n"),
            (base, base, "", ""),
            ("", "a\n", "a\n", "a\n"),
            ("a\nb\na\nb\n", "b\na\nb\n", "a\nb\na\nb\nc\n", "b\na\nb\nc\n"),
        ];
        for (base, a, b, expected) in yes {
            assert_eq!(combine(base, a, b).as_deref(), Some(expected), "{a:?} {b:?}");
            assert_eq!(combine(base, b, a).as_deref(), Some(expected), "{b:?} {a:?}");
        }
        let no = [
            (base, "one\n\nA\n\nthree\n", "one\n\nB\n\nthree\n"),
            (base, "", "one\n\ntwo\n\nthree!\n"),
            ("a\nb\n", "A\nb\n", "a\nB\n"),
            ("", "a\n", "b\n"),
            (base, "one\n\ntwo\n\nthree\n\nA\n", "one\n\ntwo\n\nthree\n\nB\n"),
        ];
        for (base, a, b) in no {
            assert_eq!(combine(base, a, b), None, "{a:?} {b:?}");
            assert_eq!(combine(base, b, a), None, "{b:?} {a:?}");
        }
        assert_eq!(both("one\n\nA\n\nthree\n", "one\n\nB\n\nthree\n"), "one\n\nA\nB\n\nthree\n");
        assert_eq!(both("a\n", "a\n"), "a\n");
    }

    #[test]
    fn enormous_differences_are_left_to_people() {
        let many = |word: &str| (0..3000).map(|i| format!("{word}{i}\n")).collect::<String>();
        assert_eq!(combine(&many("a"), &many("b"), "x\n"), None);
        assert!(both(&many("a"), &many("b")).contains("b2999"));
    }
}
