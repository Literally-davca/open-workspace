//! Visual theme of the desktop app, including the user theme file.
//!
//! The palette lives in a process-global `RwLock` so it can be replaced
//! at runtime ("Znovu načíst téma" in Settings) without restarting:
//! `Palette::to_css_variables` re-emits it as CSS custom properties
//! for the HTML UI in the WebView.
//!
//! Colour mode: auto (follow the OS light/dark setting, reacting to
//! changes), light or dark — chosen in Settings → Vzhled and stored
//! in config.json (`theme_mode`). Both palettes are the web UI's
//! design tokens: light is `:root` in `src/app/globals.css`, dark is
//! `.dark` there (plus `src/design-system/tokens/theme.css`).
//!
//! User theme: `theme.css` in the app config directory (next to
//! `config.json`), with the same variable names and values, so a
//! theme can be carried between web and desktop: custom properties
//! inside `:root { … }` (both modes) and `.dark { … }` /
//! `.light { … }` (that mode only, applied over `:root`) are read,
//! `oklch()`/`rgb()`/hex colours and `var(--…)` references
//! (including `--ep-hue`) are resolved, and everything else (other
//! selectors, unused web tokens, invalid values) is ignored with
//! the built-in palette for the resolved mode staying in effect.
//! See `docs/desktop-release.md` ("User theme (theme.css)").

use std::path::PathBuf;
use std::sync::{OnceLock, RwLock};

/// Font family choice from `--ow-font-family`: the WebView maps it to
/// a system sans/monospace stack; unknown names fall back to sans.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThemeFont {
    Proportional,
    Monospace,
}

/// sRGB colour with alpha (replaces egui's Color32; the HTML UI only
/// needs the CSS form).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Color {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Color {
    pub const fn from_rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }
    pub const fn from_rgba_unmultiplied(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }
    pub fn to_css(self) -> String {
        if self.a == 255 {
            format!("#{:02x}{:02x}{:02x}", self.r, self.g, self.b)
        } else {
            format!(
                "rgba({},{},{},{:.3})",
                self.r,
                self.g,
                self.b,
                self.a as f32 / 255.0
            )
        }
    }
}

/// Every colour/metric the UI uses. `Default` is the web UI's dark
/// theme: token names in the comments are the CSS variables in
/// `src/app/globals.css` (`.dark`) / `src/design-system/tokens/theme.css`
/// that set each field, with the same values (oklch tokens converted
/// to sRGB hex). `--ow-*` names are accepted as aliases for the few
/// desktop-only knobs (font) and as a convenience for every field.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Palette {
    pub bg_shell: Color,           // --background / --ep-bg-shell
    pub bg_canvas: Color,          // --card / --ep-bg-canvas
    pub bg_surface: Color,         // --muted / --ep-surface-1
    pub bg_card: Color,            // --ep-surface-2
    pub bg_elevated: Color,        // --color-surface-strong
    pub border: Color,             // --border (solid equivalent, see Default)
    pub text_primary: Color,       // --foreground / --ep-ink
    pub text_muted: Color,         // --color-fg-muted
    pub text_faint: Color,         // --ep-ink-muted
    pub nav_active_bg: Color,      // --ep-accent-soft
    pub nav_active_fg: Color,      // --color-blue-900
    pub primary: Color,            // --primary / --ep-accent
    pub primary_solid: Color,      // --color-primary / --ds-primary
    pub primary_foreground: Color, // --primary-foreground
    pub success: Color,            // --color-success
    pub success_solid: Color,      // --color-success-accent
    pub warning: Color,            // --color-warning
    pub danger: Color,             // --color-danger
    pub danger_solid: Color,       // --color-danger-strong
    pub violet: Color,             // --color-violet-600
    pub cyan: Color,               // --color-sky-600
    /// Concentric corner radii, as on the web (--ep-radius-*).
    pub radius_canvas: f32,
    pub radius_card: f32,
    pub radius_ctl: f32,
    /// Base font size in px (--ow-font-size, desktop-only); other
    /// sizes scale with it.
    pub font_size: f32,
    pub font_family: ThemeFont, // --ow-font-family (desktop-only)
    /// Which built-in palette this is (drives `color-scheme` in the
    /// WebView so scrollbars/form controls match). Not a CSS token.
    pub dark: bool,
}

impl Default for Palette {
    fn default() -> Self {
        // Web `.dark` token values. Oklch tokens converted to sRGB:
        // --color-primary oklch(54.6% .245 262.881) = #155dfc,
        // --color-success (green-700 dark) = #7bf1a8,
        // --color-success-accent (green-600 dark) = #05df72,
        // --color-warning (amber-700 dark) = #ffd230,
        // --color-danger (red-600 dark) = #ff6467,
        // --color-danger-strong (red-700 dark) = #ffa2a2,
        // --color-violet-600 dark = #a684ff, --color-sky-600 dark = #00bcff.
        // --border on the web is oklch(0.98 .005 252 / .12) (near-white
        // at 12% alpha); the solid equivalent over the card surface is
        // --color-line-strong (neutral-300 dark) #444746, used here so
        // borders stay visible on every surface. Setting --border
        // to the web oklch value in theme.css also works (alpha kept).
        Self {
            bg_shell: Color::from_rgb(0x1b, 0x1b, 0x1b),
            bg_canvas: Color::from_rgb(0x13, 0x13, 0x14),
            bg_surface: Color::from_rgb(0x20, 0x21, 0x24),
            bg_card: Color::from_rgb(0x28, 0x2a, 0x2c),
            bg_elevated: Color::from_rgb(0x33, 0x35, 0x37),
            border: Color::from_rgb(0x44, 0x47, 0x46),
            text_primary: Color::from_rgb(0xe3, 0xe3, 0xe3),
            text_muted: Color::from_rgb(0xa8, 0xae, 0xb4),
            text_faint: Color::from_rgb(0x9a, 0xa0, 0xa6),
            nav_active_bg: Color::from_rgb(0x00, 0x4a, 0x77),
            nav_active_fg: Color::from_rgb(0xc2, 0xe7, 0xff),
            primary: Color::from_rgb(0xa8, 0xc7, 0xfa),
            primary_solid: Color::from_rgb(0x15, 0x5d, 0xfc),
            primary_foreground: Color::from_rgb(0x06, 0x2e, 0x6f),
            success: Color::from_rgb(0x7b, 0xf1, 0xa8),
            success_solid: Color::from_rgb(0x05, 0xdf, 0x72),
            warning: Color::from_rgb(0xff, 0xd2, 0x30),
            danger: Color::from_rgb(0xff, 0x64, 0x67),
            danger_solid: Color::from_rgb(0xff, 0xa2, 0xa2),
            violet: Color::from_rgb(0xa6, 0x84, 0xff),
            cyan: Color::from_rgb(0x00, 0xbc, 0xff),
            radius_canvas: 16.0,
            radius_card: 10.0,
            radius_ctl: 6.0,
            font_size: 13.5,
            font_family: ThemeFont::Proportional,
            dark: true,
        }
    }
}

impl Palette {
    /// Built-in dark palette (web `.dark` tokens).
    pub fn dark() -> Self {
        Self::default()
    }

    /// Built-in light palette: the web `:root` tokens
    /// (`src/app/globals.css`) and the light semantic tokens
    /// (`src/design-system/tokens/theme.css`, Tailwind palette).
    /// Oklch tokens converted to sRGB the same way as the dark
    /// defaults: --background oklch(0.968 0.008 252) = #f1f5fa,
    /// --card oklch(0.996 0.002 252) = #fdfeff, --ep-surface-1
    /// oklch(0.975 0.006 252) = #f4f7fb, --ep-surface-2 / --muted
    /// oklch(0.945 0.011 252) = #e8edf4, --foreground
    /// oklch(0.20 0.016 252) = #11171d, --ep-ink-muted /
    /// --color-fg-muted oklch(0.47 0.015 252) = #555c63,
    /// --ep-accent-soft oklch(0.93 0.04 252) = #d5eaff, --primary
    /// oklch(0.54 0.19 252) = #006dd8, --primary-foreground
    /// oklch(0.99 0.004 252) = #fafcfe. --border is the solid
    /// equivalent of the web alpha value (--color-line-strong,
    /// neutral-300), mirroring the dark palette's choice.
    pub fn light() -> Self {
        Self {
            bg_shell: Color::from_rgb(0xf1, 0xf5, 0xfa),
            bg_canvas: Color::from_rgb(0xfd, 0xfe, 0xff),
            bg_surface: Color::from_rgb(0xf4, 0xf7, 0xfb),
            bg_card: Color::from_rgb(0xe8, 0xed, 0xf4),
            bg_elevated: Color::from_rgb(0xe5, 0xe5, 0xe5),
            border: Color::from_rgb(0xd4, 0xd4, 0xd4),
            text_primary: Color::from_rgb(0x11, 0x17, 0x1d),
            text_muted: Color::from_rgb(0x55, 0x5c, 0x63),
            text_faint: Color::from_rgb(0xa3, 0xa3, 0xa3),
            nav_active_bg: Color::from_rgb(0xd5, 0xea, 0xff),
            nav_active_fg: Color::from_rgb(0x1c, 0x39, 0x8e),
            primary: Color::from_rgb(0x00, 0x6d, 0xd8),
            primary_solid: Color::from_rgb(0x15, 0x5d, 0xfc),
            primary_foreground: Color::from_rgb(0xfa, 0xfc, 0xfe),
            success: Color::from_rgb(0x00, 0x82, 0x36),
            success_solid: Color::from_rgb(0x00, 0xa6, 0x3e),
            warning: Color::from_rgb(0xbb, 0x4d, 0x00),
            danger: Color::from_rgb(0xe7, 0x00, 0x0b),
            danger_solid: Color::from_rgb(0xc1, 0x00, 0x07),
            violet: Color::from_rgb(0x7f, 0x22, 0xfe),
            cyan: Color::from_rgb(0x00, 0x84, 0xd1),
            radius_canvas: 16.0,
            radius_card: 10.0,
            radius_ctl: 6.0,
            font_size: 13.5,
            font_family: ThemeFont::Proportional,
            dark: false,
        }
    }

    /// Built-in palette for a resolved mode.
    pub fn for_mode(dark: bool) -> Self {
        if dark {
            Self::dark()
        } else {
            Self::light()
        }
    }
}

fn palette_lock() -> &'static RwLock<Palette> {
    static PALETTE: OnceLock<RwLock<Palette>> = OnceLock::new();
    PALETTE.get_or_init(|| RwLock::new(Palette::default()))
}

/// Current palette (built-in defaults overlaid with `theme.css`).
pub fn palette() -> Palette {
    *palette_lock().read().unwrap_or_else(|e| e.into_inner())
}

fn set_palette(p: Palette) {
    *palette_lock().write().unwrap_or_else(|e| e.into_inner()) = p;
}

// ---------------------------------------------------------------------------
// theme.css: location, sample file, loading
// ---------------------------------------------------------------------------

/// `theme.css` next to `config.json` in the app config directory.
pub fn theme_css_path() -> PathBuf {
    let mut p = crate::config::config_path();
    p.set_file_name("theme.css");
    p
}

/// Sample `theme.css` written on first run. Values equal the built-in
/// defaults, so editing any line is immediately visible after reload;
/// deleting a line (or the whole file) restores the default for it.
/// Sample `theme.css` written on first run. Values equal the built-in
/// palettes (light in `:root`, dark in `.dark`, like the web UI), so
/// editing any line is immediately visible after reload; deleting a
/// line (or the whole file) restores the default for it. The colour
/// mode itself (auto/light/dark) is chosen in Settings → Vzhled.
pub const SAMPLE_THEME_CSS: &str = r#"/* Uživatelské téma Open Workspace Desktop.
 *
 * Proměnné i výchozí hodnoty jsou stejné jako tokeny webového UI
 * (světlý motiv :root a tmavý .dark v src/app/globals.css), takže
 * téma jde přenášet mezi webem a desktopem: můžete sem vložit
 * i celé bloky :root { ... } a .dark { ... } z webu, včetně
 * oklch() barev a var(). Blok :root platí pro oba režimy, .dark
 * jen pro tmavý a .light jen pro světlý (přepíše :root).
 * Režim (automaticky dle systému / světlý / tmavý) se volí
 * v Nastavení -> Vzhled. Upravte hodnoty níže a zvolte
 * "Znovu načíst téma" (restart není potřeba). Neplatné hodnoty se
 * ignorují a použije se výchozí vzhled. Smazáním řádku vrátíte
 * výchozí hodnotu, smazáním celého souboru se při dalším spuštění
 * vytvoří nový vzor. Barvy: #RGB, #RRGGBB, #RRGGBBAA, oklch(), rgb().
 */
:root {
  --background: #f1f5fa;          /* pozadí okna (--ep-bg-shell) */
  --card: #fdfeff;                /* zapuštěné plochy (--ep-bg-canvas) */
  --muted: #f4f7fb;               /* vstupní pole (--ep-surface-1) */
  --ep-surface-2: #e8edf4;        /* karty */
  --color-surface-strong: #e5e5e5; /* najetí myší, zvýrazněné prvky */
  --border: #d4d4d4;              /* rámečky (web: oklch(0.20 0.016 252 / 0.12)) */
  --foreground: #11171d;          /* hlavní text (--ep-ink) */
  --color-fg-muted: #555c63;      /* vedlejší text */
  --ep-ink-muted: #a3a3a3;        /* nejslabší text a ikony */
  --primary: #006dd8;             /* odkazy a zvýraznění (--ep-accent) */
  --color-primary: #155dfc;       /* plné primární plochy (--ds-primary) */
  --primary-foreground: #fafcfe;  /* text na --primary */
  --ep-accent-soft: #d5eaff;      /* aktivní položka navigace (pozadí) */
  --color-blue-900: #1c398e;      /* aktivní položka navigace (text) */
  --color-success: #008236;       /* úspěch / připojeno */
  --color-success-accent: #00a63e; /* tlačítko aktualizace */
  --color-warning: #bb4d00;       /* varování */
  --color-danger: #e7000b;        /* chyby */
  --color-danger-strong: #c10007; /* destruktivní tlačítka */
  --color-violet-600: #7f22fe;    /* doplňková barva (ikony služeb) */
  --color-sky-600: #0084d1;       /* doplňková barva (ikony služeb) */
  --ep-radius-canvas: 16px;       /* zaoblení velkých ploch */
  --ep-radius-card: 10px;         /* zaoblení karet */
  --ep-radius-ctl: 6px;           /* zaoblení tlačítek a ovládacích prvků */
  --ow-font-size: 13.5px;         /* základní velikost písma, jen desktop (10-20) */
  --ow-font-family: sans;         /* sans, nebo monospace, jen desktop */
}
.dark {
  --background: #1b1b1b;
  --card: #131314;
  --muted: #202124;
  --ep-surface-2: #282a2c;
  --color-surface-strong: #333537;
  --border: #444746;
  --foreground: #e3e3e3;
  --color-fg-muted: #a8aeb4;
  --ep-ink-muted: #9aa0a6;
  --primary: #a8c7fa;
  --color-primary: #155dfc;
  --primary-foreground: #062e6f;
  --ep-accent-soft: #004a77;
  --color-blue-900: #c2e7ff;
  --color-success: #7bf1a8;
  --color-success-accent: #05df72;
  --color-warning: #ffd230;
  --color-danger: #ff6467;
  --color-danger-strong: #ffa2a2;
  --color-violet-600: #a684ff;
  --color-sky-600: #00bcff;
}
"#;

/// The pre-colour-mode sample (dark values in `:root` only). A
/// `theme.css` still identical to it was never edited by the user,
/// so it is transparently replaced with the new two-mode sample —
/// otherwise its dark `:root` values would pin the light mode dark.
const OLD_SAMPLE_THEME_CSS: &str = r#"/* Uživatelské téma Open Workspace Desktop.
 *
 * Proměnné i výchozí hodnoty jsou stejné jako tokeny webového UI
 * (tmavý motiv v src/app/globals.css a src/design-system/tokens/),
 * takže téma jde přenášet mezi webem a desktopem: můžete sem vložit
 * i celý blok .dark { ... } z webu, včetně oklch() barev a var().
 * Upravte hodnoty níže a v aplikaci zvolte
 * Nastavení -> Vzhled -> "Znovu načíst téma" (restart není potřeba).
 * Čtou se jen proměnné uvnitř :root nebo .dark; neplatné hodnoty se
 * ignorují a použije se výchozí vzhled. Smazáním řádku vrátíte
 * výchozí hodnotu, smazáním celého souboru se při dalším spuštění
 * vytvoří nový vzor. Barvy: #RGB, #RRGGBB, #RRGGBBAA, oklch(), rgb().
 */
:root {
  --background: #1b1b1b;          /* pozadí okna (--ep-bg-shell) */
  --card: #131314;                /* zapuštěné plochy (--ep-bg-canvas) */
  --muted: #202124;               /* vstupní pole (--ep-surface-1) */
  --ep-surface-2: #282a2c;        /* karty */
  --color-surface-strong: #333537; /* najetí myší, zvýrazněné prvky */
  --border: #444746;              /* rámečky (web: oklch(0.98 0.005 252 / 0.12)) */
  --foreground: #e3e3e3;          /* hlavní text (--ep-ink) */
  --color-fg-muted: #a8aeb4;      /* vedlejší text */
  --ep-ink-muted: #9aa0a6;        /* nejslabší text a ikony */
  --primary: #a8c7fa;             /* odkazy a zvýraznění (--ep-accent) */
  --color-primary: #155dfc;       /* plné primární plochy (--ds-primary) */
  --primary-foreground: #062e6f;  /* text na --primary */
  --ep-accent-soft: #004a77;      /* aktivní položka navigace (pozadí) */
  --color-blue-900: #c2e7ff;      /* aktivní položka navigace (text) */
  --color-success: #7bf1a8;       /* úspěch / připojeno */
  --color-success-accent: #05df72; /* tlačítko aktualizace */
  --color-warning: #ffd230;       /* varování */
  --color-danger: #ff6467;        /* chyby */
  --color-danger-strong: #ffa2a2; /* destruktivní tlačítka */
  --color-violet-600: #a684ff;    /* doplňková barva (ikony služeb) */
  --color-sky-600: #00bcff;       /* doplňková barva (ikony služeb) */
  --ep-radius-canvas: 16px;       /* zaoblení velkých ploch */
  --ep-radius-card: 10px;         /* zaoblení karet */
  --ep-radius-ctl: 6px;           /* zaoblení tlačítek a ovládacích prvků */
  --ow-font-size: 13.5px;         /* základní velikost písma, jen desktop (10-20) */
  --ow-font-family: sans;         /* sans, nebo monospace, jen desktop */
}
"#;

/// Creates the sample `theme.css` if it does not exist yet.
/// Returns true when a new file was written. Never overwrites.
pub fn ensure_theme_file() -> std::io::Result<bool> {
    let path = theme_css_path();
    if path.exists() {
        return Ok(false);
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    // create_new: a race with another instance must not clobber edits.
    use std::io::Write;
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
    {
        Ok(mut f) => {
            f.write_all(SAMPLE_THEME_CSS.as_bytes())?;
            Ok(true)
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(e),
    }
}

/// Outcome of (re)loading `theme.css`, for the Settings status line.
#[derive(Debug, Clone, Default)]
pub struct ThemeLoadReport {
    /// Variables successfully applied.
    pub applied: usize,
    /// Czech explanations of ignored content.
    pub warnings: Vec<String>,
    /// The sample file was created by this load (first run).
    pub created_sample: bool,
    /// The file was missing/unreadable; defaults are in effect.
    pub used_defaults: bool,
}

impl ThemeLoadReport {
    /// One-line Czech summary for the UI.
    pub fn summary(&self) -> String {
        if self.created_sample {
            return "Vytvořen vzorový soubor theme.css s výchozím vzhledem.".to_string();
        }
        if self.used_defaults {
            return "Soubor theme.css chybí nebo nejde přečíst – platí výchozí vzhled.".to_string();
        }
        let mut s = format!("Téma načteno ({} proměnných).", self.applied);
        if !self.warnings.is_empty() {
            s.push_str(&format!(
                " Ignorováno: {} ({}).",
                self.warnings.len(),
                self.warnings
                    .iter()
                    .take(3)
                    .cloned()
                    .collect::<Vec<_>>()
                    .join("; ")
            ));
        }
        s
    }
}

/// (Re)loads `theme.css` into the global palette. With
/// `create_sample` (startup, "Otevřít složku tématu") a missing file is
/// created from the sample; on an explicit reload a missing file means
/// "back to defaults" instead of silently recreating it. Always starts
/// from the built-in palette for the resolved mode (`dark`), so
/// removing a line restores its default.
pub fn load_user_theme(create_sample: bool, dark: bool) -> ThemeLoadReport {
    let path = theme_css_path();
    let mut report = ThemeLoadReport::default();
    if create_sample {
        match ensure_theme_file() {
            Ok(created) => report.created_sample = created,
            Err(e) => report
                .warnings
                .push(format!("vzorový theme.css se nepodařilo vytvořit: {e}")),
        }
    }
    let Ok(css) = std::fs::read_to_string(&path) else {
        set_palette(Palette::for_mode(dark));
        report.used_defaults = true;
        report.created_sample = false;
        return report;
    };
    // Unedited pre-colour-mode sample: upgrade it in place so the
    // light mode is not pinned to its dark :root values.
    let css = if css == OLD_SAMPLE_THEME_CSS {
        let _ = std::fs::write(&path, SAMPLE_THEME_CSS);
        SAMPLE_THEME_CSS.to_string()
    } else {
        css
    };
    let outcome = parse_theme_css(&css, dark);
    set_palette(outcome.palette);
    report.applied = outcome.applied;
    report.warnings.extend(outcome.warnings);
    report
}

// ---------------------------------------------------------------------------
// theme.css parser (pure, unit-tested)
// ---------------------------------------------------------------------------

/// Result of parsing one `theme.css`.
#[derive(Debug, Clone, PartialEq)]
pub struct ThemeParseOutcome {
    pub palette: Palette,
    pub applied: usize,
    pub warnings: Vec<String>,
}

/// Parses custom-property declarations inside `:root { … }` (both
/// modes) and `.dark { … }` / `.light { … }` (only the resolved
/// mode, applied over `:root`) over the built-in palette for that
/// mode — the same blocks the web theme uses, so `:root`/`.dark`
/// blocks copied from `globals.css` work as-is.
/// `var(--…)` references resolve against the file's own declarations
/// (seeded with the web default `--ep-hue: 252`). Web tokens the
/// desktop does not use are ignored silently (a copied web block has
/// hundreds); unknown `--ow-*` names and invalid values warn.
pub fn parse_theme_css(css: &str, dark: bool) -> ThemeParseOutcome {
    let mut palette = Palette::for_mode(dark);
    let mut applied = 0usize;
    let mut warnings = Vec::new();
    let stripped = strip_css_comments(css);
    let blocks = theme_blocks(&stripped);
    if blocks.is_empty() {
        if stripped.contains("--") {
            warnings.push("proměnné mimo :root { } / .dark { } / .light { } se nečtou".to_string());
        }
        return ThemeParseOutcome {
            palette,
            applied,
            warnings,
        };
    }
    // First pass: collect raw declarations so var() can reference
    // variables declared later in the file, like in CSS.
    let mut decls: Vec<(String, String)> = Vec::new();
    // :root (both modes) first, then the resolved mode's block over
    // it — the web cascade, regardless of file order.
    let mode_selector = if dark { ".dark" } else { ".light" };
    let ordered: Vec<&str> = blocks
        .iter()
        .filter(|(sel, _)| *sel == ":root")
        .chain(blocks.iter().filter(|(sel, _)| *sel == mode_selector))
        .map(|(_, body)| *body)
        .collect();
    for block in ordered {
        for decl in block.split(';') {
            let decl = decl.trim();
            if decl.is_empty() {
                continue;
            }
            let Some((name, value)) = decl.split_once(':') else {
                warnings.push(format!("nerozumím zápisu „{decl}“"));
                continue;
            };
            let name = name.trim();
            if !name.starts_with("--") {
                warnings.push(format!("„{name}“ není CSS proměnná, ignoruji"));
                continue;
            }
            decls.push((
                name.to_string(),
                value
                    .trim()
                    .trim_end_matches("!important")
                    .trim()
                    .to_string(),
            ));
        }
    }
    let mut vars: std::collections::HashMap<String, String> = decls.iter().cloned().collect();
    vars.entry("--ep-hue".to_string())
        .or_insert_with(|| "252".to_string());
    for (name, raw) in &decls {
        let Some(value) = resolve_vars(raw, &vars, 0) else {
            if is_desktop_variable(name) {
                warnings.push(format!("{name}: nepodařilo se vyhodnotit „{raw}“"));
            }
            continue;
        };
        match apply_variable(&mut palette, name, value.trim()) {
            Ok(true) => applied += 1,
            Ok(false) => {} // web token the desktop does not use
            Err(w) => warnings.push(w),
        }
    }
    ThemeParseOutcome {
        palette,
        applied,
        warnings,
    }
}

/// Variables whose typo/invalid value is worth a warning: the ones we
/// map (web token names + `--ow-*` aliases). Everything else in a
/// copied web block is ignored silently.
fn is_desktop_variable(name: &str) -> bool {
    name.starts_with("--ow-")
        || !matches!(apply_variable(&mut Palette::default(), name, ""), Ok(false))
}

/// Substitutes `var(--name)` / `var(--name, fallback)` recursively.
/// `None` on unknown variable without fallback or reference cycles.
fn resolve_vars(
    value: &str,
    vars: &std::collections::HashMap<String, String>,
    depth: usize,
) -> Option<String> {
    if depth > 8 {
        return None;
    }
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(pos) = rest.find("var(") {
        out.push_str(&rest[..pos]);
        let inner = &rest[pos + 4..];
        // Find the matching close paren (fallbacks may nest var()).
        let mut level = 1usize;
        let mut end = None;
        for (i, ch) in inner.char_indices() {
            match ch {
                '(' => level += 1,
                ')' => {
                    level -= 1;
                    if level == 0 {
                        end = Some(i);
                        break;
                    }
                }
                _ => {}
            }
        }
        let end = end?;
        let (name, fallback) = match inner[..end].split_once(',') {
            Some((n, f)) => (n.trim(), Some(f.trim())),
            None => (inner[..end].trim(), None),
        };
        let replacement = match vars.get(name) {
            Some(v) => resolve_vars(v, vars, depth + 1)?,
            None => resolve_vars(fallback?, vars, depth + 1)?,
        };
        out.push_str(&replacement);
        rest = &inner[end + 1..];
    }
    out.push_str(rest);
    Some(out)
}

/// Removes `/* … */` comments (unterminated comment eats the rest,
/// like in CSS). Byte-wise scan is safe: the delimiters are ASCII and
/// never occur inside a multi-byte UTF-8 sequence.
fn strip_css_comments(css: &str) -> String {
    let bytes = css.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'*') {
            match css[i + 2..].find("*/") {
                Some(end) => {
                    i += 2 + end + 2;
                    out.push(b' '); // keep tokens on both sides separate
                }
                None => break,
            }
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `(selector, body)` of every `:root { … }`, `.dark { … }` and
/// `.light { … }` block (the selectors the web theme declares tokens
/// under, plus the light counterpart of `.dark`), brace-matched so a
/// stray nested block cannot swallow following declarations.
fn theme_blocks(css: &str) -> Vec<(&'static str, &str)> {
    let mut blocks = Vec::new();
    let mut rest = css;
    loop {
        // Earliest occurrence of either selector.
        let next = [":root", ".dark", ".light"]
            .iter()
            .filter_map(|sel| rest.find(sel).map(|pos| (pos, *sel)))
            .min_by_key(|(pos, _)| *pos);
        let Some((pos, selector)) = next else { break };
        let after = &rest[pos + selector.len()..];
        // The selector must be whole, not e.g. ":rooty" / ".darkness",
        // and nothing but whitespace may precede the opening brace
        // (so ".dark .foo { … }" component rules are not read).
        let selector_end = after
            .chars()
            .next()
            .is_none_or(|c| c.is_whitespace() || c == '{');
        let Some(open) = after.find('{') else { break };
        if !selector_end || !after[..open].trim().is_empty() {
            rest = after;
            continue;
        }
        let body = &after[open + 1..];
        let mut depth = 1usize;
        let mut end = body.len();
        for (i, ch) in body.char_indices() {
            match ch {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        end = i;
                        break;
                    }
                }
                _ => {}
            }
        }
        blocks.push((selector, &body[..end]));
        rest = &body[end..];
    }
    blocks
}

/// Applies one resolved declaration. `Ok(true)` = mapped and applied,
/// `Ok(false)` = a web token the desktop does not use (ignored
/// silently), `Err` = mapped name with an invalid value (warned).
/// Primary names are the web tokens; `--ow-*` aliases mirror them.
fn apply_variable(p: &mut Palette, name: &str, value: &str) -> Result<bool, String> {
    macro_rules! color {
        ($field:ident) => {{
            p.$field = parse_color(value).ok_or_else(|| {
                format!("{name}: „{value}“ není barva (#hex, oklch(), rgb())")
            })?;
        }};
    }
    macro_rules! px {
        ($field:ident, $min:expr, $max:expr) => {{
            p.$field = parse_px(value, $min, $max).ok_or_else(|| {
                format!("{name}: „{value}“ není rozměr v px ({}–{})", $min, $max)
            })?;
        }};
    }
    match name {
        "--background" | "--ep-bg-shell" | "--color-canvas" | "--ow-bg" => color!(bg_shell),
        "--card" | "--ep-bg-canvas" | "--ow-canvas" => color!(bg_canvas),
        "--muted" | "--ep-surface-1" | "--color-surface-subtle" | "--ow-surface" => {
            color!(bg_surface)
        }
        "--ep-surface-2" | "--color-surface-muted" | "--ow-card" => color!(bg_card),
        "--color-surface-strong" | "--ds-canvas-hover" | "--ow-elevated" => color!(bg_elevated),
        "--border" | "--color-line-strong" | "--ow-border" => color!(border),
        "--foreground" | "--ep-ink" | "--ow-text" => color!(text_primary),
        "--color-fg-muted" | "--ow-muted" => color!(text_muted),
        "--ep-ink-muted" | "--color-fg-subtle" | "--ow-faint" => color!(text_faint),
        "--primary" | "--ep-accent" | "--ow-primary" => color!(primary),
        "--color-primary" | "--ds-primary" | "--ow-primary-solid" => color!(primary_solid),
        "--primary-foreground" | "--ow-primary-foreground" => color!(primary_foreground),
        "--ep-accent-soft" | "--color-accent-selected" | "--ow-nav-bg" => color!(nav_active_bg),
        "--color-blue-900" | "--ow-nav-fg" => color!(nav_active_fg),
        "--color-success" | "--ow-success" => color!(success),
        "--color-success-accent" | "--ow-success-solid" => color!(success_solid),
        "--color-warning" | "--ow-warning" => color!(warning),
        "--color-danger" | "--ow-danger" => color!(danger),
        "--color-danger-strong" | "--ow-danger-solid" => color!(danger_solid),
        "--color-violet-600" | "--ow-violet" => color!(violet),
        "--color-sky-600" | "--ow-cyan" => color!(cyan),
        "--ep-radius-canvas" | "--ow-radius-canvas" => px!(radius_canvas, 0.0, 40.0),
        "--ep-radius-card" | "--ow-radius" => px!(radius_card, 0.0, 40.0),
        "--ep-radius-ctl" | "--ow-radius-ctl" => px!(radius_ctl, 0.0, 40.0),
        "--ow-font-size" => px!(font_size, 10.0, 20.0),
        "--ow-font-family" => {
            // CSS font stacks: only the first family matters here.
            let first = value
                .split(',')
                .next()
                .unwrap_or("")
                .trim()
                .trim_matches(['"', '\u{27}'])
                .to_ascii_lowercase();
            p.font_family = match first.as_str() {
                "sans" | "sans-serif" | "system" | "system-ui" | "proportional" => {
                    ThemeFont::Proportional
                }
                "monospace" | "mono" => ThemeFont::Monospace,
                _ => {
                    return Err(format!(
                        "{name}: „{value}“ – podporováno je jen sans / monospace"
                    ))
                }
            };
        }
        "--ep-hue" => {
            // Only feeds var() resolution of oklch() values; validate
            // it is a number so a typo is reported, not silently used.
            if value.parse::<f32>().is_err() {
                return Err(format!("{name}: „{value}“ není číslo (odstín 0–360)"));
            }
        }
        _ if name.starts_with("--ow-") => {
            return Err(format!("neznámá proměnná {name}"));
        }
        _ => return Ok(false),
    }
    Ok(true)
}

/// A CSS colour as used by the web tokens: hex, `oklch()` or
/// `rgb()`/`rgba()`.
fn parse_color(value: &str) -> Option<Color> {
    let value = value.trim();
    if value.starts_with('#') {
        return parse_hex_color(value);
    }
    if let Some(inner) = value
        .strip_prefix("oklch(")
        .and_then(|v| v.strip_suffix(')'))
    {
        return parse_oklch(inner);
    }
    for prefix in ["rgba(", "rgb("] {
        if let Some(inner) = value.strip_prefix(prefix).and_then(|v| v.strip_suffix(')')) {
            return parse_rgb(inner);
        }
    }
    None
}

/// `oklch(L C H [/ A])` — L as 0–1 or %, A as 0–1 or %, H in degrees.
/// Converted to sRGB with the standard OKLab matrices (clamped to
/// gamut), matching how the browser renders the web tokens.
fn parse_oklch(inner: &str) -> Option<Color> {
    let (main, alpha) = match inner.split_once('/') {
        Some((m, a)) => (m, parse_alpha(a.trim())?),
        None => (inner, 1.0),
    };
    let parts: Vec<&str> = main.split_whitespace().collect();
    if parts.len() != 3 {
        return None;
    }
    let l = parse_percent_or_unit(parts[0])?;
    let c: f32 = parts[1].parse().ok()?;
    let h: f32 = parts[2].trim_end_matches("deg").parse().ok()?;
    if !(0.0..=1.0).contains(&l) || !(0.0..=0.5).contains(&c) || !h.is_finite() {
        return None;
    }
    let (a, b) = (c * h.to_radians().cos(), c * h.to_radians().sin());
    let l_ = l + 0.396_337_78 * a + 0.215_803_76 * b;
    let m_ = l - 0.105_561_35 * a - 0.063_854_17 * b;
    let s_ = l - 0.089_484_18 * a - 1.291_485_5 * b;
    let (l3, m3, s3) = (l_ * l_ * l_, m_ * m_ * m_, s_ * s_ * s_);
    let r = 4.076_741_7 * l3 - 3.307_711_6 * m3 + 0.230_969_93 * s3;
    let g = -1.268_438 * l3 + 2.609_757_4 * m3 - 0.341_319_4 * s3;
    let bl = -0.004_196_086_3 * l3 - 0.703_418_6 * m3 + 1.707_614_7 * s3;
    let encode = |x: f32| -> u8 {
        let x = x.clamp(0.0, 1.0);
        let v = if x <= 0.003_130_8 {
            12.92 * x
        } else {
            1.055 * x.powf(1.0 / 2.4) - 0.055
        };
        (v * 255.0).round() as u8
    };
    Some(Color::from_rgba_unmultiplied(
        encode(r),
        encode(g),
        encode(bl),
        (alpha * 255.0).round() as u8,
    ))
}

/// `rgb(r g b [/ a])` or legacy `rgb(r, g, b[, a])`; channels 0–255
/// or %.
fn parse_rgb(inner: &str) -> Option<Color> {
    let (main, mut alpha) = match inner.split_once('/') {
        Some((m, a)) => (m, parse_alpha(a.trim())?),
        None => (inner, 1.0),
    };
    let parts: Vec<&str> = main
        .split(|ch: char| ch == ',' || ch.is_whitespace())
        .filter(|part| !part.is_empty())
        .collect();
    if parts.len() != 3 && parts.len() != 4 {
        return None;
    }
    if parts.len() == 4 {
        alpha = parse_alpha(parts[3])?;
    }
    let channel = |part: &str| -> Option<u8> {
        if let Some(pct) = part.strip_suffix('%') {
            let v: f32 = pct.parse().ok()?;
            (0.0..=100.0)
                .contains(&v)
                .then_some((v * 255.0 / 100.0).round() as u8)
        } else {
            part.parse::<u8>().ok()
        }
    };
    Some(Color::from_rgba_unmultiplied(
        channel(parts[0])?,
        channel(parts[1])?,
        channel(parts[2])?,
        (alpha * 255.0).round() as u8,
    ))
}

fn parse_alpha(value: &str) -> Option<f32> {
    let v = parse_percent_or_unit(value)?;
    (0.0..=1.0).contains(&v).then_some(v)
}

fn parse_percent_or_unit(value: &str) -> Option<f32> {
    if let Some(pct) = value.strip_suffix('%') {
        Some(pct.parse::<f32>().ok()? / 100.0)
    } else {
        value.parse().ok()
    }
}

/// `#RGB`, `#RRGGBB` or `#RRGGBBAA` (case-insensitive).
fn parse_hex_color(value: &str) -> Option<Color> {
    let hex = value.trim().strip_prefix('#')?;
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let byte = |s: &str| u8::from_str_radix(s, 16).ok();
    match hex.len() {
        3 => {
            let mut it = hex.bytes().map(|b| {
                let d = (b as char).to_digit(16).unwrap_or(0) as u8;
                d * 16 + d
            });
            Some(Color::from_rgb(it.next()?, it.next()?, it.next()?))
        }
        6 => Some(Color::from_rgb(
            byte(&hex[0..2])?,
            byte(&hex[2..4])?,
            byte(&hex[4..6])?,
        )),
        8 => Some(Color::from_rgba_unmultiplied(
            byte(&hex[0..2])?,
            byte(&hex[2..4])?,
            byte(&hex[4..6])?,
            byte(&hex[6..8])?,
        )),
        _ => None,
    }
}

/// `20`, `20px` or `13.5px`, clamped into `min..=max`; values outside
/// the range are rejected (fallback) rather than silently clamped, so
/// a typo like `200px` cannot wreck the layout.
fn parse_px(value: &str, min: f32, max: f32) -> Option<f32> {
    let num = value.trim().strip_suffix("px").unwrap_or(value.trim());
    let v: f32 = num.trim().parse().ok()?;
    (v.is_finite() && (min..=max).contains(&v)).then_some(v)
}

// ---------------------------------------------------------------------------
// Palette -> CSS variables for the HTML UI
// ---------------------------------------------------------------------------

impl Palette {
    /// `:root { --token: value; ... }` with the web token names, so the
    /// HTML UI and theme.css speak exactly the same language. Injected
    /// into the WebView on load and on every theme reload.
    pub fn to_css_variables(&self) -> String {
        format!(
            ":root{{color-scheme:{};--background:{};--card:{};--muted:{};--ep-surface-2:{};\
             --color-surface-strong:{};--border:{};--foreground:{};\
             --color-fg-muted:{};--ep-ink-muted:{};--primary:{};\
             --color-primary:{};--primary-foreground:{};--ep-accent-soft:{};\
             --color-blue-900:{};--color-success:{};--color-success-accent:{};\
             --color-warning:{};--color-danger:{};--color-danger-strong:{};\
             --color-violet-600:{};--color-sky-600:{};\
             --ep-radius-canvas:{}px;--ep-radius-card:{}px;--ep-radius-ctl:{}px;\
             --ow-font-size:{}px;--ow-font-family:{}}}",
            if self.dark { "dark" } else { "light" },
            self.bg_shell.to_css(),
            self.bg_canvas.to_css(),
            self.bg_surface.to_css(),
            self.bg_card.to_css(),
            self.bg_elevated.to_css(),
            self.border.to_css(),
            self.text_primary.to_css(),
            self.text_muted.to_css(),
            self.text_faint.to_css(),
            self.primary.to_css(),
            self.primary_solid.to_css(),
            self.primary_foreground.to_css(),
            self.nav_active_bg.to_css(),
            self.nav_active_fg.to_css(),
            self.success.to_css(),
            self.success_solid.to_css(),
            self.warning.to_css(),
            self.danger.to_css(),
            self.danger_solid.to_css(),
            self.violet.to_css(),
            self.cyan.to_css(),
            self.radius_canvas,
            self.radius_card,
            self.radius_ctl,
            self.font_size,
            match self.font_family {
                ThemeFont::Proportional => "\"Segoe UI\",system-ui,sans-serif",
                ThemeFont::Monospace => "ui-monospace,Consolas,monospace",
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_theme_parses_to_defaults() {
        let out = parse_theme_css(SAMPLE_THEME_CSS, true);
        assert!(out.warnings.is_empty(), "warnings: {:?}", out.warnings);
        assert_eq!(out.applied, 47);
        assert_eq!(out.palette, Palette::dark());
        let out = parse_theme_css(SAMPLE_THEME_CSS, false);
        assert!(out.warnings.is_empty(), "warnings: {:?}", out.warnings);
        assert_eq!(out.applied, 26);
        assert_eq!(out.palette, Palette::light());
    }

    #[test]
    fn mode_blocks_only_apply_to_their_mode() {
        let css = ":root { --background: #111111; }                    .dark { --background: #222222; }                    .light { --background: #eeeeee; }";
        let dark = parse_theme_css(css, true);
        assert_eq!(dark.palette.bg_shell, Color::from_rgb(0x22, 0x22, 0x22));
        assert!(dark.palette.dark);
        let light = parse_theme_css(css, false);
        assert_eq!(light.palette.bg_shell, Color::from_rgb(0xee, 0xee, 0xee));
        assert!(!light.palette.dark);
        // Untouched fields come from the mode's built-in palette.
        assert_eq!(light.palette.text_primary, Palette::light().text_primary);
        assert_eq!(dark.palette.text_primary, Palette::dark().text_primary);
        // A web :root (light) + .dark pair copied over works in both.
        let web = ":root { --background: oklch(0.968 0.008 252); }                    .dark { --background: #1b1b1b; }";
        assert_eq!(
            parse_theme_css(web, false).palette.bg_shell,
            Palette::light().bg_shell
        );
        assert_eq!(
            parse_theme_css(web, true).palette.bg_shell,
            Palette::dark().bg_shell
        );
    }

    #[test]
    fn web_token_names_and_ow_aliases() {
        let out = parse_theme_css(
            ":root { --background: #fff; --primary: #FF8800; --ep-surface-2: #11223344; \
             --ep-radius-card: 8px; --ow-font-size: 16; --ow-font-family: monospace; }",
            true,
        );
        assert!(out.warnings.is_empty(), "warnings: {:?}", out.warnings);
        assert_eq!(out.applied, 6);
        assert_eq!(out.palette.bg_shell, Color::from_rgb(255, 255, 255));
        assert_eq!(out.palette.primary, Color::from_rgb(255, 136, 0));
        assert_eq!(
            out.palette.bg_card,
            Color::from_rgba_unmultiplied(0x11, 0x22, 0x33, 0x44)
        );
        assert_eq!(out.palette.radius_card, 8.0);
        assert_eq!(out.palette.font_size, 16.0);
        assert_eq!(out.palette.font_family, ThemeFont::Monospace);
        // Untouched variables keep defaults.
        assert_eq!(out.palette.text_primary, Palette::default().text_primary);

        // --ow-* aliases still work.
        let out = parse_theme_css(":root { --ow-bg: #010203; --ow-radius: 4px; }", true);
        assert_eq!(out.applied, 2);
        assert_eq!(out.palette.bg_shell, Color::from_rgb(1, 2, 3));
        assert_eq!(out.palette.radius_card, 4.0);
    }

    #[test]
    fn web_dark_block_copies_over() {
        // Verbatim shape of the web `.dark` tokens (globals.css),
        // including oklch with var(--ep-hue) and unused web tokens.
        let out = parse_theme_css(
            ".dark { --background: #1b1b1b; --foreground: #e3e3e3; --card: #131314; \
             --muted: #202124; --border: oklch(0.98 0.005 var(--ep-hue) / 0.12); \
             --primary: #a8c7fa; --primary-foreground: #062e6f; \
             --color-neutral-100: #282a2c; --color-blue-600: oklch(70.7% 0.165 254.624); \
             --ep-accent-soft: #004a77; --ep-ink-muted: #9aa0a6; }",
            true,
        );
        assert!(out.warnings.is_empty(), "warnings: {:?}", out.warnings);
        let d = Palette::default();
        assert_eq!(out.palette.bg_shell, d.bg_shell);
        assert_eq!(out.palette.bg_canvas, d.bg_canvas);
        assert_eq!(out.palette.bg_surface, d.bg_surface);
        assert_eq!(out.palette.text_primary, d.text_primary);
        assert_eq!(out.palette.primary, d.primary);
        assert_eq!(out.palette.primary_foreground, d.primary_foreground);
        assert_eq!(out.palette.nav_active_bg, d.nav_active_bg);
        assert_eq!(out.palette.text_faint, d.text_faint);
        // oklch border keeps its alpha (near-white at 12%; Color
        // stores unmultiplied components for the CSS form, so the
        // near-white channels stay near-white).
        assert_eq!(out.palette.border.a, 31);
        assert!(
            out.palette.border.r > 200,
            "unmultiplied: {:?}",
            out.palette.border
        );
    }

    #[test]
    fn oklch_and_rgb_colours() {
        let out = parse_theme_css(
            ":root { --color-primary: oklch(54.6% 0.245 262.881); \
             --color-success: rgb(129 201 149); --color-danger: rgba(255, 100, 103, 0.5); }",
            true,
        );
        assert!(out.warnings.is_empty(), "warnings: {:?}", out.warnings);
        // Same conversion the defaults were derived with (±1 per
        // channel for f32 rounding).
        let d = Palette::default().primary_solid;
        let got = out.palette.primary_solid;
        assert!(
            (i32::from(got.r) - i32::from(d.r)).abs() <= 1,
            "{got:?} vs {d:?}"
        );
        assert!(
            (i32::from(got.g) - i32::from(d.g)).abs() <= 1,
            "{got:?} vs {d:?}"
        );
        assert!(
            (i32::from(got.b) - i32::from(d.b)).abs() <= 1,
            "{got:?} vs {d:?}"
        );
        assert_eq!(out.palette.success, Color::from_rgb(129, 201, 149));
        assert_eq!(
            out.palette.danger,
            Color::from_rgba_unmultiplied(255, 100, 103, 128)
        );
    }

    #[test]
    fn var_references_resolve() {
        let out = parse_theme_css(
            ":root { --ep-hue: 252; --primary: oklch(0.54 0.19 var(--ep-hue)); \
             --background: var(--missing, #101010); --foreground: var(--primary); }",
            true,
        );
        assert!(out.warnings.is_empty(), "warnings: {:?}", out.warnings);
        assert!((i32::from(out.palette.primary.g) - 0x6d).abs() <= 1);
        assert!((i32::from(out.palette.primary.b) - 0xd8).abs() <= 1);
        assert_eq!(out.palette.bg_shell, Color::from_rgb(0x10, 0x10, 0x10));
        assert_eq!(out.palette.text_primary, out.palette.primary);

        // Cycles and unknown references fall back with a warning.
        let out = parse_theme_css(
            ":root { --background: var(--foreground); --foreground: var(--background); }",
            true,
        );
        assert_eq!(out.applied, 0);
        assert_eq!(out.warnings.len(), 2);
        assert_eq!(out.palette, Palette::default());
    }

    #[test]
    fn invalid_values_fall_back_with_warnings() {
        let out = parse_theme_css(
            ":root { --background: red; --foreground: #12345; --ep-radius-card: 200px; \
             --ow-font-size: 2em; --ow-font-family: 'Segoe UI'; --ow-nope: #fff; \
             color: blue; }",
            true,
        );
        assert_eq!(out.applied, 0);
        assert_eq!(out.warnings.len(), 7, "warnings: {:?}", out.warnings);
        assert_eq!(out.palette, Palette::default());
    }

    #[test]
    fn only_root_and_dark_blocks_are_read() {
        let out = parse_theme_css(
            "body { --background: #ffffff; } :root { --background: #000000; } \
             .dark .card { --background: #222222; } .dark { --background: #111111; }",
            true,
        );
        assert_eq!(out.applied, 2);
        assert_eq!(out.palette.bg_shell, Color::from_rgb(0x11, 0x11, 0x11));

        let out = parse_theme_css("--background: #ffffff;", true);
        assert_eq!(out.applied, 0);
        assert_eq!(out.palette, Palette::default());
        assert_eq!(out.warnings.len(), 1);
    }

    #[test]
    fn later_block_and_declaration_win() {
        let out = parse_theme_css(
            ":root { --background: #111111; --background: #222222; } \
             .dark { --background: #333333 !important; }",
            true,
        );
        assert_eq!(out.applied, 3);
        assert_eq!(out.palette.bg_shell, Color::from_rgb(0x33, 0x33, 0x33));
    }

    #[test]
    fn comments_do_not_leak_declarations() {
        let out = parse_theme_css(
            "/* :root { --background: #ffffff; } */ :root { /* --background: #eeeeee; */ \
             --foreground: #dddddd; } /* unterminated",
            true,
        );
        assert_eq!(out.applied, 1);
        assert_eq!(out.palette.bg_shell, Palette::default().bg_shell);
        assert_eq!(out.palette.text_primary, Color::from_rgb(0xdd, 0xdd, 0xdd));
    }

    #[test]
    fn empty_and_garbage_css_is_defaults() {
        for css in ["", "   ", "not css at all {{{", ":root {", ":root {}"] {
            let out = parse_theme_css(css, true);
            assert_eq!(out.palette, Palette::default(), "css: {css:?}");
            assert_eq!(out.applied, 0, "css: {css:?}");
        }
    }

    #[test]
    fn font_family_stacks_and_quotes() {
        let out = parse_theme_css(
            ":root { --ow-font-family: \"Segoe UI\", sans-serif; }",
            true,
        );
        // System font names cannot be honoured; whole value is ignored.
        assert_eq!(out.applied, 0);
        let out = parse_theme_css(":root { --ow-font-family: \"mono\"; }", true);
        assert_eq!(out.applied, 1);
        assert_eq!(out.palette.font_family, ThemeFont::Monospace);
        let out = parse_theme_css(":root { --ow-font-family: sans-serif; }", true);
        assert_eq!(out.applied, 1);
        assert_eq!(out.palette.font_family, ThemeFont::Proportional);
    }
}
