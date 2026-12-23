use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;

/// Put text into the one canonical shape Strand freezes: NFC, `\n` line
/// endings, no control characters, no trailing spaces.
pub fn normalise(text: &str) -> String {
    let text = plain(text);
    let lines: Vec<&str> = text.split('\n').map(str::trim_end).collect();
    lines.join("\n").trim_matches('\n').to_string()
}

/// Plain text with `\n` line endings, otherwise as the author typed it.
pub(crate) fn plain(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .filter(|c| *c == '\n' || *c == '\t' || (!c.is_control() && *c != '\u{feff}'))
        .nfc()
        .collect()
}

/// Join cleaned pages into one text, returning it with each page's start
/// offset in code points.
pub(crate) fn join_pages(pages: &[String]) -> (String, Vec<usize>) {
    let mut text = String::new();
    let mut length = 0;
    let mut starts = Vec::with_capacity(pages.len());
    for (i, page) in pages.iter().enumerate() {
        if i > 0 {
            text.push('\n');
            length += 1;
        }
        starts.push(length);
        let page = normalise(page);
        length += page.chars().count();
        text.push_str(&page);
    }
    text.push('\n');
    (text, starts)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalises_to_one_canonical_form() {
        assert_eq!(normalise("\u{feff}cafe\u{301}  \r\nb\u{0}\rc\n\n"), "café\nb\nc");
    }

    #[test]
    fn page_starts_count_code_points() {
        let (text, starts) = join_pages(&["é😀".into(), "".into(), "b".into()]);
        assert_eq!(text, "é😀\n\nb\n");
        assert_eq!(starts, [0, 3, 4]);
    }
}
