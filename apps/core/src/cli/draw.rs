//! What the commands draw with, so every screen looks like one program: a few greys for order,
//! colour only where it means something, line meters for one figure against its whole, one
//! shaded bar for the parts of a whole, as long as the legend of squares under it. Everything here is for
//! a terminal: plain output never calls it, since it prints the figures as words.

use std::fmt::Display;

use super::ui::glyph;

/// A colour, drawn exactly where the terminal can and as the nearest of 256 where it cannot.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rgb(pub u8, pub u8, pub u8);

/// Titles and names.
pub const WHITE: Rgb = Rgb(255, 255, 255);
/// Figures and values: one step below white.
pub const VALUE: Rgb = Rgb(208, 208, 208);
/// Labels and units.
pub const LABEL: Rgb = Rgb(138, 138, 138);
/// Hints and what matters least.
pub const HINT: Rgb = Rgb(96, 96, 96);
/// A meter's empty track.
pub const TRACK: Rgb = Rgb(48, 48, 48);
/// A bar's free part, drawn as a pattern rather than a colour.
pub const EMPTY: Rgb = Rgb(78, 78, 78);

pub const OK: Rgb = Rgb(63, 185, 80);
pub const WARN: Rgb = Rgb(227, 179, 65);
pub const BAD: Rgb = Rgb(248, 81, 73);
pub const ACCENT: Rgb = Rgb(255, 100, 26);

/// What takes disk space, one colour each.
pub const WORLD: Rgb = Rgb(255, 138, 61);
pub const BACKUP: Rgb = Rgb(110, 168, 254);
pub const CONTENT: Rgb = Rgb(194, 151, 255);
pub const SHARING: Rgb = Rgb(86, 212, 221);
pub const GAME: Rgb = Rgb(154, 154, 154);

impl Rgb {
    /// This colour mixed toward black: `amount` 0 is black, 1 is the colour.
    pub fn dimmed(self, amount: f32) -> Self {
        let mix = |c: u8| (f32::from(c) * amount).round() as u8;
        Self(mix(self.0), mix(self.1), mix(self.2))
    }

    /// The nearest of the 256 colours: the grey ramp for greys, else the 6×6×6 cube.
    fn ansi256(self) -> u8 {
        let Self(r, g, b) = self;
        let (max, min) = (r.max(g).max(b), r.min(g).min(b));
        if max - min < 12 {
            if max < 8 {
                return 16;
            }
            if max > 248 {
                return 231;
            }
            return 232 + ((u16::from(max) - 8) * 24 / 241) as u8;
        }
        let level = |c: u8| ((u16::from(c) * 5 + 127) / 255) as u8;
        16 + 36 * level(r) + 6 * level(g) + level(b)
    }

    fn style(self) -> console::Style {
        if console::true_colors_enabled_stderr() {
            console::Style::new().true_color(self.0, self.1, self.2)
        } else {
            console::Style::new().color256(self.ansi256())
        }
    }
}

/// `text` in `colour`.
pub fn ink(text: impl Display, colour: Rgb) -> String {
    colour.style().apply_to(text).to_string()
}

/// `text` in `colour`, bold.
pub fn strong(text: impl Display, colour: Rgb) -> String {
    colour.style().bold().apply_to(text).to_string()
}

/// A figure and what it counts, as every line reads them: `2.6 used`.
pub fn figure(value: impl Display, unit: &str) -> String {
    if unit.is_empty() {
        return strong(value, VALUE);
    }
    format!("{} {}", strong(value, VALUE), ink(unit, LABEL))
}

/// A meter on one line: what is used in `colour`, what is allocated on top of it in the same
/// colour dimmed, and the rest as the track. Each part is at least one cell when it is not
/// nothing, so a small use still shows.
pub fn meter(
    used: f64,
    allocated: f64,
    total: f64,
    colour: Rgb,
    width: usize,
) -> String {
    let cells = |value: f64| -> usize {
        if total <= 0.0 || value <= 0.0 {
            return 0;
        }
        ((value / total * width as f64).round() as usize).clamp(1, width)
    };
    let used_cells = cells(used);
    let allocated_cells =
        cells(allocated.max(used)).max(used_cells) - used_cells;
    let allocated_cells = allocated_cells.min(width - used_cells);
    let rest = width - used_cells - allocated_cells;
    let line = glyph("━", "=");
    let thin = glyph("━", "-");
    format!(
        "{}{}{}",
        ink(line.repeat(used_cells), colour),
        ink(thin.repeat(allocated_cells), colour.dimmed(0.45)),
        ink(glyph("━", " ").repeat(rest), TRACK),
    )
}

/// How a part of a bar is shaded. Bars are never a flat fill: the shade is what tells two parts
/// of one colour apart, and the free space is the lightest shade, in grey.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fill {
    Dense,
    Light,
    /// Space that could be had back, such as unused downloads: the free pattern, in colour.
    Free,
}

impl Fill {
    /// The shade for the `index`th part of one thing, alternating so neighbours differ.
    pub fn nth(index: usize) -> Self {
        [Self::Dense, Self::Light][index % 2]
    }

    pub fn glyph(self) -> String {
        match self {
            Self::Dense => glyph("▓", "#"),
            Self::Light => glyph("▒", "+"),
            Self::Free => glyph("░", "."),
        }
    }
}

/// One part of a bar.
#[derive(Debug, Clone, Copy)]
pub struct Part {
    pub size: f64,
    pub colour: Rgb,
    pub fill: Fill,
}

/// One bar `width` cells long for parts of `total`, the space nothing uses patterned. Every
/// part that is not nothing gets a cell; the widest gives them back, so the bar keeps its width.
pub fn bar(parts: &[Part], total: f64, width: usize) -> String {
    let mut cells: Vec<usize> = parts
        .iter()
        .map(|part| {
            if total <= 0.0 || part.size <= 0.0 {
                0
            } else {
                ((part.size / total * width as f64).round() as usize).max(1)
            }
        })
        .collect();
    while cells.iter().sum::<usize>() > width {
        let widest = (0..cells.len())
            .max_by_key(|&i| cells[i])
            .expect("over width means a part");
        cells[widest] -= 1;
    }
    let free = width - cells.iter().sum::<usize>();
    let mut out = String::new();
    for (part, count) in parts.iter().zip(cells) {
        out.push_str(&ink(part.fill.glyph().repeat(count), part.colour));
    }
    out.push_str(&ink(glyph("░", ".").repeat(free), EMPTY));
    out
}

/// One item of a legend: a square in the part's colour, its name and its figure.
pub fn key(colour: Rgb, name: &str, value: impl Display) -> String {
    format!(
        "{} {} {}",
        ink(glyph("■", "#"), colour),
        ink(name, LABEL),
        strong(value, VALUE)
    )
}

/// A legend item for one shade of a part: the shade itself, its name and its figure.
pub fn shade_key(part: Part, name: &str, value: impl Display) -> String {
    format!(
        "{} {} {}",
        ink(part.fill.glyph(), part.colour),
        ink(name, LABEL),
        strong(value, VALUE)
    )
}

/// A bar exactly as long as its legend, with the legend under it: the bar never says more
/// than the line that explains it.
pub fn bar_with_legend(
    parts: &[Part],
    total: f64,
    items: &[String],
) -> [String; 2] {
    let (legend, width) = legend(items);
    [bar(parts, total, width), legend]
}

/// The last line of a screen: what to do next, in words, then the command to type, one step
/// below white so it is what the eye lands on.
pub fn hint(words: &str, command: &str) -> String {
    format!("{} {}", ink(words, LABEL), ink(command, VALUE))
}

/// A loader's name in its own colour, so servers that run the same thing read as alike.
pub fn loader(name: &str) -> String {
    let colour = match name {
        "Fabric" => Rgb(219, 182, 155),
        "Forge" => Rgb(149, 158, 239),
        "NeoForge" => Rgb(249, 158, 107),
        "Quilt" => Rgb(199, 146, 234),
        "Paper" => Rgb(238, 170, 170),
        _ => Rgb(98, 180, 122),
    };
    ink(name, colour)
}

/// Put `text` on the clipboard through the terminal (OSC 52), which works over SSH too. Sent to
/// every terminal, since over SSH the one at the other end is unknown and those that do not
/// copy ignore it. True only where it is known to have copied. For a terminal only.
pub fn copy(text: &str) -> bool {
    use base64::Engine;
    if std::env::var("TERM").is_ok_and(|term| term == "dumb") {
        return false;
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(text);
    eprint!("\x1b]52;c;{encoded}\x07");
    copies()
}

/// Terminals that copy on OSC 52 as they come: Windows Terminal, kitty, WezTerm, Ghostty and
/// Alacritty, named by what they set here or by the `TERM` SSH carries. tmux keeps it unless
/// set to pass it on.
fn copies() -> bool {
    let var = |name: &str| std::env::var_os(name).is_some();
    let program = std::env::var("TERM_PROGRAM").unwrap_or_default();
    let term = std::env::var("TERM").unwrap_or_default();
    !var("TMUX")
        && (var("WT_SESSION")
            || var("KITTY_WINDOW_ID")
            || var("ALACRITTY_WINDOW_ID")
            || ["WezTerm", "ghostty"].contains(&program.as_str())
            || ["xterm-kitty", "xterm-ghostty", "alacritty", "wezterm"]
                .contains(&term.as_str()))
}

/// A legend's items on one line, and its width, so the bar above it can be drawn as long.
pub fn legend(items: &[String]) -> (String, usize) {
    let line = items.join("   ");
    let width = console::measure_text_width(&line);
    (line, width)
}

/// `text` padded with spaces to `width` cells, whatever colours it carries.
pub fn pad(text: &str, width: usize) -> String {
    let shown = console::measure_text_width(text);
    format!("{text}{}", " ".repeat(width.saturating_sub(shown)))
}

/// Rows of cells lined up in columns, two spaces apart. A header row, when given, is drawn
/// in the label grey. Each row's last cell is not padded and may be wider than its column, so
/// a short row can end in a sentence.
pub fn columns(header: Option<&[&str]>, rows: &[Vec<String>]) -> Vec<String> {
    let header: Option<Vec<String>> = header
        .map(|header| header.iter().map(|cell| ink(cell, LABEL)).collect());
    let all: Vec<&Vec<String>> = header.iter().chain(rows).collect();
    let count = all.iter().map(|row| row.len()).max().unwrap_or(0);
    let widths: Vec<usize> = (0..count)
        .map(|column| {
            // A row's last cell runs on past the columns, so it widens none of them.
            all.iter()
                .filter(|row| column + 1 < row.len())
                .filter_map(|row| row.get(column))
                .map(|cell| console::measure_text_width(cell))
                .max()
                .unwrap_or(0)
        })
        .collect();
    all.iter()
        .map(|row| {
            row.iter()
                .enumerate()
                .map(|(column, cell)| {
                    if column + 1 == row.len() {
                        cell.clone()
                    } else {
                        pad(cell, widths[column] + 2)
                    }
                })
                .collect::<String>()
        })
        .collect()
}

/// The rows `line` takes in a terminal `width` columns wide.
pub fn rows(line: &str, width: usize) -> usize {
    console::measure_text_width(line)
        .max(1)
        .div_ceil(width.max(1))
}

/// How many of `lines`, in order, fit in `height` rows of a terminal `width` columns wide, and
/// at least one.
pub fn fitting<'a>(
    lines: impl IntoIterator<Item = &'a String>,
    height: usize,
    width: usize,
) -> usize {
    let mut used = 0;
    let mut lines = lines.into_iter().peekable();
    let any = lines.peek().is_some();
    let fit = lines
        .take_while(|line| {
            used += rows(line, width);
            used <= height
        })
        .count();
    // One line taller than the screen is still shown, overflowing it.
    fit.max(usize::from(any))
}

/// `text` that opens `url` when clicked, in the terminals that know links; plain `text`
/// elsewhere, so it never prints escape codes a terminal shows as junk.
pub fn link(text: &str, url: &str) -> String {
    if !links() {
        return text.to_owned();
    }
    format!("\x1b]8;;{url}\x07{text}\x1b]8;;\x07")
}

/// Terminals known to draw links (OSC 8): Windows Terminal, VS Code's, iTerm2, WezTerm,
/// Ghostty, kitty, and those built on VTE (GNOME's and others).
fn links() -> bool {
    let var = |name: &str| std::env::var_os(name).is_some();
    let program = std::env::var("TERM_PROGRAM").unwrap_or_default();
    console::colors_enabled_stderr()
        && (var("WT_SESSION")
            || var("KITTY_WINDOW_ID")
            || var("VTE_VERSION")
            || ["vscode", "iTerm.app", "WezTerm", "ghostty"]
                .contains(&program.as_str()))
}

/// Show that something is under way on the terminal's tab and the taskbar (OSC 9;4), or stop
/// showing it, where the terminal shows it: Windows Terminal, ConEmu and Ghostty. Elsewhere it
/// does nothing.
pub fn taskbar(busy: bool) {
    let program = std::env::var("TERM_PROGRAM").unwrap_or_default();
    let shown = std::env::var_os("WT_SESSION").is_some()
        || std::env::var_os("ConEmuPID").is_some()
        || program == "ghostty";
    if !shown || !console::colors_enabled_stderr() {
        return;
    }
    eprint!("\x1b]9;4;{}\x07", if busy { "3;0" } else { "0;0" });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plain(text: &str) -> String {
        console::strip_ansi_codes(text).into_owned()
    }

    #[test]
    fn the_256_colour_fallback_finds_greys_and_hues() {
        assert_eq!(Rgb(0, 0, 0).ansi256(), 16);
        assert_eq!(Rgb(255, 255, 255).ansi256(), 231);
        assert!((232..=255).contains(&Rgb(138, 138, 138).ansi256()));
        assert_eq!(Rgb(255, 100, 26).ansi256(), 16 + 36 * 5 + 6 * 2 + 1);
    }

    #[test]
    fn a_meter_shows_a_small_use_and_keeps_its_width() {
        let meter = plain(&meter(0.1, 7.5, 15.9, OK, 30));
        assert_eq!(meter.chars().count(), 30);
        let allocated = plain(&super::meter(2.6, 7.5, 15.9, OK, 30));
        assert_eq!(allocated.chars().count(), 30);
        assert_eq!(
            plain(&super::meter(0.0, 0.0, 0.0, OK, 10)).chars().count(),
            10
        );
    }

    #[test]
    fn a_bar_gives_every_part_a_cell_and_keeps_its_width() {
        let parts = [
            Part {
                size: 9.0,
                colour: BACKUP,
                fill: Fill::Dense,
            },
            Part {
                size: 0.01,
                colour: WORLD,
                fill: Fill::Light,
            },
            Part {
                size: 0.0,
                colour: GAME,
                fill: Fill::Light,
            },
        ];
        let drawn = plain(&bar(&parts, 9.01, 20));
        assert_eq!(drawn.chars().count(), 20);
        assert!(drawn.contains('▒') || drawn.contains('+'));
        let full = [Part {
            size: 5.0,
            colour: BACKUP,
            fill: Fill::Dense,
        }; 4];
        assert_eq!(plain(&bar(&full, 20.0, 3)).chars().count(), 3);
    }

    #[test]
    fn columns_line_up_whatever_the_colours() {
        let rows = vec![
            vec![ink("Survival", WHITE), "3".into(), "last".into()],
            vec!["Lobby".into(), ink("12", VALUE), "x".into()],
        ];
        let lines: Vec<String> = columns(Some(&["NAME", "N", "END"]), &rows)
            .iter()
            .map(|line| plain(line))
            .collect();
        assert_eq!(lines[0], "NAME      N   END");
        assert_eq!(lines[1], "Survival  3   last");
        assert_eq!(lines[2], "Lobby     12  x");
        // A short row's last cell runs past the columns without widening them.
        let rows = vec![
            vec!["Survival".into(), "3".into(), "last".into()],
            vec!["Pixelmon".into(), "Crashed, out of memory".into()],
        ];
        let lines = columns(None, &rows);
        assert_eq!(lines[0], "Survival  3  last");
        assert_eq!(lines[1], "Pixelmon  Crashed, out of memory");
    }
}
