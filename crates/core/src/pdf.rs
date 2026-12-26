//! Making a PDF of a finished field note. It uses its own font and nothing of the
//! computer it runs on, so it looks the same everywhere.

use std::collections::BTreeSet;

use krilla::geom::Point;
use krilla::page::PageSettings;
use krilla::surface::Surface;
use krilla::text::{Font, TextDirection};
use krilla::Document;
use skrifa::instance::{LocationRef, Size};
use skrifa::metrics::GlyphMetrics;
use skrifa::{FontRef, MetadataProvider};

use crate::error::{msg, Error, Result};

const REGULAR: &[u8] = include_bytes!("../fonts/NotoSans-Regular.ttf");
const BOLD: &[u8] = include_bytes!("../fonts/NotoSans-Bold.ttf");
/// For arrows and some other signs that the others don't have.
const SIGNS: &[u8] = include_bytes!("../fonts/DejaVuSans.ttf");

// A4, in points.
const WIDTH: f32 = 595.0;
const HEIGHT: f32 = 842.0;
const MARGIN: f32 = 72.0;
const TEXT_SIZE: f32 = 11.0;
const TITLE_SIZE: f32 = 17.0;
/// From one line to the next, for a font of size 1.
const LEADING: f32 = 1.45;

struct Face {
    drawn: Font,
    font: FontRef<'static>,
}

impl Face {
    fn new(data: &'static [u8]) -> Result<Face> {
        let broken = || Error::Message("Strand's own font can't be read.".into());
        Ok(Face {
            drawn: Font::new(data.into(), 0).ok_or_else(broken)?,
            font: FontRef::new(data).map_err(|_| broken())?,
        })
    }

    fn has(&self, c: char) -> bool {
        // Letters that are written from right to left would come out in the wrong order.
        let backwards = matches!(c, '\u{590}'..='\u{8ff}' | '\u{fb1d}'..='\u{fdff}' | '\u{fe70}'..='\u{fefe}');
        !backwards && self.font.charmap().map(c).is_some()
    }
}

/// Letters of one size, and where to find those that the first face doesn't have.
struct Style<'a> {
    faces: [&'a Face; 2],
    metrics: [GlyphMetrics<'a>; 2],
    size: f32,
}

impl<'a> Style<'a> {
    fn new(faces: [&'a Face; 2], size: f32) -> Self {
        let metrics = faces.map(|f| f.font.glyph_metrics(Size::new(size), LocationRef::default()));
        Style { faces, metrics, size }
    }

    fn face_of(&self, c: char) -> Option<usize> {
        self.faces.iter().position(|f| f.has(c))
    }

    fn width(&self, text: &str) -> f32 {
        let wide = |c| {
            let face = self.face_of(c)?;
            self.metrics[face].advance_width(self.faces[face].font.charmap().map(c)?)
        };
        text.chars().filter_map(wide).sum()
    }

    fn draw(&self, surface: &mut Surface, line: &str, y: f32) {
        let mut x = MARGIN;
        let mut rest = line;
        while let Some(face) = rest.chars().next().map(|c| self.face_of(c).unwrap_or(0)) {
            let end = rest.find(|c| self.face_of(c).unwrap_or(0) != face).unwrap_or(rest.len());
            let (part, others) = rest.split_at(end);
            let font = self.faces[face].drawn.clone();
            surface.draw_text(Point::from_xy(x, y), font, self.size, part, false, TextDirection::LeftToRight);
            x += self.width(part);
            rest = others;
        }
    }

    /// Divide a paragraph into lines that fit. Together they are the whole paragraph.
    fn lines<'t>(&self, paragraph: &'t str) -> Vec<&'t str> {
        let room = WIDTH - 2.0 * MARGIN;
        let mut lines = Vec::new();
        let mut start = 0;
        let mut width = 0.0;
        // After the last space, where a line can end.
        let mut gap = None;
        for (i, c) in paragraph.char_indices() {
            let mut own = [0; 4];
            let wide = self.width(c.encode_utf8(&mut own));
            if width + wide > room && c != ' ' && i > start {
                // A word that is wider than the page is divided anywhere.
                let end = gap.unwrap_or(i);
                lines.push(&paragraph[start..end]);
                start = end;
                width = self.width(&paragraph[start..i]);
                gap = None;
            }
            width += wide;
            if c == ' ' {
                gap = Some(i + 1);
            }
        }
        lines.push(&paragraph[start..]);
        lines
    }
}

/// The text of each page, and the PDF. The text is exactly what was written, apart from
/// spaces where a page ends.
pub(crate) fn make(title: &str, about: &str, text: &str) -> Result<(Vec<String>, Vec<u8>)> {
    let (regular, bold, signs) = (Face::new(REGULAR)?, Face::new(BOLD)?, Face::new(SIGNS)?);
    let heading = Style::new([&bold, &signs], TITLE_SIZE);
    let normal = Style::new([&regular, &signs], TEXT_SIZE);
    let title = title.replace('\t', "    ");
    let body = format!("{about}\n\n{text}").replace('\t', "    ");
    // Both have the same characters.
    let missing: BTreeSet<char> =
        title.chars().chain(body.chars()).filter(|c| *c != '\n' && normal.face_of(*c).is_none()).collect();
    if !missing.is_empty() {
        let some: Vec<String> = missing.iter().take(10).map(|c| c.to_string()).collect();
        let more = if missing.len() > 10 { " and others" } else { "" };
        return msg(format!(
            "Strand can't put these characters into a PDF yet: {}{more}. Leave them out, or write this note in another \
             app, save it as a PDF there, and add that as a source.",
            some.join(" ")
        ));
    }

    // Each line, and whether a paragraph ends there.
    let mut lines: Vec<(&Style, &str, bool)> = Vec::new();
    for (style, text) in [(&heading, title.as_str()), (&normal, body.trim_end())] {
        for paragraph in text.split('\n') {
            let parts = style.lines(paragraph);
            let last = parts.len() - 1;
            lines.extend(parts.into_iter().enumerate().map(|(i, line)| (style, line, i == last)));
        }
    }

    let mut pages: Vec<String> = Vec::new();
    let mut document = Document::new();
    let mut lines = lines.into_iter().peekable();
    while lines.peek().is_some() {
        let mut words = String::new();
        let settings = PageSettings::from_wh(WIDTH, HEIGHT);
        let mut page = document.start_page_with(settings.expect("A4 is a size"));
        let mut surface = page.surface();
        let mut y = MARGIN;
        while let Some((style, line, ends)) =
            lines.next_if(|(style, ..)| y + style.size * LEADING <= HEIGHT - MARGIN)
        {
            y += style.size * LEADING;
            if !line.trim().is_empty() {
                style.draw(&mut surface, line.trim_end(), y);
            }
            words.push_str(line);
            if ends {
                words.push('\n');
            }
        }
        surface.finish();
        page.finish();
        pages.push(words);
    }
    let pdf = document.finish().map_err(|_| Error::Message("The PDF couldn't be made.".into()))?;
    Ok((pages, pdf))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_words_end_up_on_some_page() {
        let long = "x".repeat(300);
        let text = format!("\u{c9}l dijo: \u{ab}no\u{bb}. \u{39a}\u{3b1}\u{3bb}\u{3b7}\u{3bc}\u{3ad}\u{3c1}\u{3b1}\t\u{41c}\u{438}\u{440} \u{2192} \u{1ebf}\n{long}\n\n{}", "One word after another. ".repeat(900));
        let (pages, pdf) = make("At the clinic", "26 December 2026, Oslo", &text).unwrap();
        assert!(pdf.starts_with(b"%PDF-") && pages.len() > 3, "{}", pages.len());
        let words = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
        assert_eq!(words(&pages.join(" ")), words(&format!("At the clinic 26 December 2026, Oslo {text}")));
        // The same everywhere, and without a word about who made it, or when or where.
        assert_eq!(make("At the clinic", "26 December 2026, Oslo", &text).unwrap().1, pdf);
        assert!(!pdf.windows(12).any(|w| w == b"CreationDate"));
    }

    #[test]
    fn says_which_characters_it_does_not_have() {
        for (title, text) in [("\u{7b14}", "x"), ("x", "a \u{5d0} b"), ("x", "\u{1fae0}")] {
            let e = make(title, "", text).unwrap_err().to_string();
            assert!(e.contains(title) || e.contains(text.trim_matches(['a', 'b', ' '])), "{e}");
        }
    }
}
