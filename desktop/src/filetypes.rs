//! Native Open Workspace file types (`.open*`) on the desktop:
//! Windows file associations, per-type icons, double-click handling
//! (deep link into the right instance/account) and the single-instance
//! hand-off of a file argument to the already-running app.
//!
//! Registered extensions — the whole `.open*` set, mirroring
//! `OPEN_FORMATS` in the web code (`src/lib/workspace/files.ts`):
//! `.opendocs`, `.opensheets`, `.openslides`, `.openforms`,
//! `.openkeep`, `.opentasks`, `.openchat`, `.openautomate`, plus the
//! pre-rename `.epdoc` / `.epsheet` / `.epslides` for backward
//! compatibility (old downloads, mirror folders and WebDAV listings
//! that still carry them). Only docs/sheets/slides are Drive files
//! today; the other formats reserve their extension/icon for
//! export/import files, and double-clicking one opens its module.
//! Presentations also used to be plain `.pptx`, which is
//! deliberately *not* registered — that extension belongs to
//! PowerPoint.
//!
//! Double-click flow: Explorer runs `open-workspace-desktop.exe "%1"`.
//! If an instance is already running, the second process hands the path
//! over (named pipe on Windows, request files elsewhere) and exits;
//! the running instance resolves the file (see [`resolve_open`]) and
//! opens the editor URL in the browser. Metadata embedded in the file
//! (instance / account / file id / deep link) wins; without it the app
//! falls back to the account the file belongs to by location (mounted
//! drive letter / mirror folder), else the primary account, and opens
//! a Drive search for the file name with an explanatory banner.

use crate::config::AccountConfig;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// Which editor a native file belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NativeKind {
    Doc,
    Sheet,
    Slide,
    Forms,
    Keep,
    Tasks,
    Chat,
    Automate,
    Mind,
}

impl NativeKind {
    /// URL path segment of the editor on the instance (`/docs/<id>`…),
    /// matching `workspaceFileUrl` in the web code.
    pub fn url_segment(self) -> &'static str {
        match self {
            Self::Doc => "docs",
            Self::Sheet => "sheets",
            Self::Slide => "slides",
            Self::Forms => "forms",
            Self::Keep => "keep",
            Self::Tasks => "tasks",
            Self::Chat => "chat",
            Self::Automate => "automate",
            Self::Mind => "mind",
        }
    }

    fn from_url_segment(segment: &str) -> Option<Self> {
        match segment {
            "docs" => Some(Self::Doc),
            "sheets" => Some(Self::Sheet),
            "slides" => Some(Self::Slide),
            "forms" => Some(Self::Forms),
            "keep" => Some(Self::Keep),
            "tasks" => Some(Self::Tasks),
            "chat" => Some(Self::Chat),
            "automate" => Some(Self::Automate),
            "mind" => Some(Self::Mind),
            _ => None,
        }
    }
}

/// One registered extension: its ProgId, Explorer label, MIME type and
/// icon. Every extension gets its own ProgId and its own `.ico`
/// (assets/filetypes/<stem>.ico, generated from the sibling SVG by
/// assets/generate_filetype_icons.py), so Explorer shows a distinct
/// icon per format — including the legacy names, whose icons carry a
/// grey "legacy" badge.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileType {
    /// Extension without the dot, lower-case (`opendocs`).
    pub extension: &'static str,
    pub kind: NativeKind,
    /// Windows ProgId under `HKCU\Software\Classes`.
    pub prog_id: &'static str,
    /// Explorer "Type" label (ProgId default value).
    pub label: &'static str,
    pub mime: &'static str,
    /// Icon file stem in assets/filetypes (`opendocs` -> `opendocs.ico`).
    pub icon_stem: &'static str,
    /// Pre-rename extension kept for backward compatibility.
    pub legacy: bool,
    /// Real Drive file today (docs/sheets/slides). The other formats
    /// live in their own tables; their extension is reserved for
    /// export/import files and opens the module instead.
    pub file_backed: bool,
}

/// The whole `.open*` set plus the legacy names. Order matters only
/// for display; lookup is by extension.
pub const FILE_TYPES: &[FileType] = &[
    FileType {
        extension: "opendocs",
        kind: NativeKind::Doc,
        prog_id: "OpenWorkspace.OpenDocs",
        label: "Dokument OpenDocs",
        mime: "application/vnd.open-workspace.docs+html",
        icon_stem: "opendocs",
        legacy: false,
        file_backed: true,
    },
    FileType {
        extension: "opensheets",
        kind: NativeKind::Sheet,
        prog_id: "OpenWorkspace.OpenSheets",
        label: "Tabulka OpenSheets",
        mime: "application/vnd.open-workspace.sheets+json",
        icon_stem: "opensheets",
        legacy: false,
        file_backed: true,
    },
    FileType {
        extension: "openslides",
        kind: NativeKind::Slide,
        prog_id: "OpenWorkspace.OpenSlides",
        label: "Prezentace OpenSlides",
        mime: "application/vnd.open-workspace.slides+zip",
        icon_stem: "openslides",
        legacy: false,
        file_backed: true,
    },
    FileType {
        extension: "openforms",
        kind: NativeKind::Forms,
        prog_id: "OpenWorkspace.OpenForms",
        label: "Formulář OpenForms",
        mime: "application/vnd.open-workspace.forms+json",
        icon_stem: "openforms",
        legacy: false,
        file_backed: false,
    },
    FileType {
        extension: "openkeep",
        kind: NativeKind::Keep,
        prog_id: "OpenWorkspace.OpenKeep",
        label: "Poznámka OpenKeep",
        mime: "application/vnd.open-workspace.keep+json",
        icon_stem: "openkeep",
        legacy: false,
        file_backed: false,
    },
    FileType {
        extension: "opentasks",
        kind: NativeKind::Tasks,
        prog_id: "OpenWorkspace.OpenTasks",
        label: "Úkoly OpenTasks",
        mime: "application/vnd.open-workspace.tasks+json",
        icon_stem: "opentasks",
        legacy: false,
        file_backed: false,
    },
    FileType {
        extension: "openchat",
        kind: NativeKind::Chat,
        prog_id: "OpenWorkspace.OpenChat",
        label: "Chat OpenChat",
        mime: "application/vnd.open-workspace.chat+json",
        icon_stem: "openchat",
        legacy: false,
        file_backed: false,
    },
    FileType {
        extension: "openautomate",
        kind: NativeKind::Automate,
        prog_id: "OpenWorkspace.OpenAutomate",
        label: "Automatizace OpenAutomate",
        mime: "application/vnd.open-workspace.automate+json",
        icon_stem: "openautomate",
        legacy: false,
        file_backed: false,
    },
    FileType {
        extension: "openmind",
        kind: NativeKind::Mind,
        prog_id: "OpenWorkspace.OpenMind",
        label: "Myšlenková mapa OpenMind",
        mime: "application/vnd.open-workspace.mind+json",
        icon_stem: "openmind",
        legacy: false,
        file_backed: true,
    },
    FileType {
        extension: "epdoc",
        kind: NativeKind::Doc,
        prog_id: "OpenWorkspace.EpDoc",
        label: "Dokument OpenDocs (starší formát .epdoc)",
        mime: "application/vnd.ep-workspace.doc+html",
        icon_stem: "epdoc",
        legacy: true,
        file_backed: true,
    },
    FileType {
        extension: "epsheet",
        kind: NativeKind::Sheet,
        prog_id: "OpenWorkspace.EpSheet",
        label: "Tabulka OpenSheets (starší formát .epsheet)",
        mime: "application/vnd.ep-workspace.sheet+json",
        icon_stem: "epsheet",
        legacy: true,
        file_backed: true,
    },
    FileType {
        extension: "epslides",
        kind: NativeKind::Slide,
        prog_id: "OpenWorkspace.EpSlides",
        label: "Prezentace OpenSlides (starší formát .epslides)",
        mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        icon_stem: "epslides",
        legacy: true,
        file_backed: true,
    },
];

/// File type for a path, by extension (case-insensitive). Singular
/// spellings (`.opendoc`) are accepted when *opening* a file someone
/// renamed by hand, but only the canonical extensions above are
/// registered with Windows.
pub fn file_type_for_path(path: &Path) -> Option<&'static FileType> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if let Some(ft) = FILE_TYPES.iter().find(|ft| ft.extension == ext) {
        return Some(ft);
    }
    let singular = match ext.as_str() {
        "opendoc" => "opendocs",
        "opensheet" => "opensheets",
        "openslide" => "openslides",
        _ => return None,
    };
    FILE_TYPES.iter().find(|ft| ft.extension == singular)
}

/// Legacy local file name for a current native name
/// (`Report.opendocs` -> `Report.epdoc`), used by mirror sync to
/// rename the local copy after the server-side rename instead of
/// downloading a duplicate and orphaning the old file. Only the
/// native legacy names are renamed — a local `.pptx` is never
/// touched, it may be the user's own PowerPoint file.
pub fn legacy_name_for(name: &str) -> Option<String> {
    let (stem, ext) = name.rsplit_once('.')?;
    let legacy = match ext.to_ascii_lowercase().as_str() {
        "opendocs" => "epdoc",
        "opensheets" => "epsheet",
        "openslides" => "epslides",
        _ => return None,
    };
    Some(format!("{stem}.{legacy}"))
}

/// The file argument of a launch: the first positional argument with a
/// known native extension, or the value of `--open <path>`. Other
/// flags (`--after-update`, the updater's `--apply-update …`) are not
/// files and are ignored here.
pub fn file_argument<I, S>(args: I) -> Option<PathBuf>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut iter = args.into_iter();
    let _program = iter.next();
    let mut open_next = false;
    for arg in iter {
        let arg = arg.as_ref();
        if open_next {
            return Some(PathBuf::from(arg));
        }
        if arg == "--open" {
            open_next = true;
        } else if let Some(path) = arg.strip_prefix("--open=") {
            return Some(PathBuf::from(path));
        } else if !arg.starts_with('-') {
            let path = PathBuf::from(arg);
            if file_type_for_path(&path).is_some() {
                return Some(path);
            }
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Embedded metadata (instance / account / file id / deep link)
// ---------------------------------------------------------------------------

/// What a native file says about itself. Every field is optional:
/// files created before metadata embedding (or copied through tools
/// that strip it) simply have none, and resolution falls back.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FileMetadata {
    /// Instance base URL (`https://workspace.example.eu`).
    pub instance: Option<String>,
    /// Drive item id on that instance.
    pub file_id: Option<String>,
    pub account_email: Option<String>,
    pub account_id: Option<String>,
    /// Ready-made editor URL embedded in the file.
    pub deep_link: Option<String>,
}

impl FileMetadata {
    fn is_empty(&self) -> bool {
        self.instance.is_none()
            && self.file_id.is_none()
            && self.account_email.is_none()
            && self.account_id.is_none()
            && self.deep_link.is_none()
    }

    fn fill_from(&mut self, other: FileMetadata) {
        if self.instance.is_none() {
            self.instance = other.instance;
        }
        if self.file_id.is_none() {
            self.file_id = other.file_id;
        }
        if self.account_email.is_none() {
            self.account_email = other.account_email;
        }
        if self.account_id.is_none() {
            self.account_id = other.account_id;
        }
        if self.deep_link.is_none() {
            self.deep_link = other.deep_link;
        }
    }
}

/// How much of a file is read for metadata. Native docs/sheets are
/// text (HTML/JSON) with metadata at the top; slides are a ZIP whose
/// metadata entry is stored uncompressed. 32 MiB covers realistic
/// native files whole; larger files are scanned head+tail.
const METADATA_READ_CAP: u64 = 32 * 1024 * 1024;

/// Reads a file (bounded) and extracts its embedded metadata.
/// Unreadable files yield empty metadata — resolution still falls
/// back by location/account, and the banner says so.
pub fn read_metadata(path: &Path) -> FileMetadata {
    let Ok(bytes) = read_bounded(path) else {
        return FileMetadata::default();
    };
    parse_metadata(&bytes)
}

fn read_bounded(path: &Path) -> std::io::Result<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    if len <= METADATA_READ_CAP {
        let mut buf = Vec::with_capacity(len as usize);
        file.read_to_end(&mut buf)?;
        return Ok(buf);
    }
    // Head (text metadata, ZIP local headers) + tail (ZIP central
    // directory and the stored metadata entry usually sit at the end).
    let half = (METADATA_READ_CAP / 2) as usize;
    let mut buf = vec![0u8; half];
    file.read_exact(&mut buf)?;
    file.seek(SeekFrom::End(-(half as i64)))?;
    let mut tail = vec![0u8; half];
    file.read_exact(&mut tail)?;
    buf.extend_from_slice(&tail);
    Ok(buf)
}

/// Extracts metadata from raw file bytes, whatever the container:
/// HTML `<meta name="openworkspace:…">` (docs), a JSON
/// `openWorkspace`/`owMeta` object or `instanceUrl`/`fileId` keys
/// (sheets), a stored ZIP entry such as `docProps/openworkspace.json`
/// or `docProps/ep-slides.json` (slides), or a bare editor deep link
/// anywhere in the text. Deliberately tolerant: the exact embedding
/// is the web side's choice, so every plausible shape is recognised
/// and then validated in [`resolve_open`] before anything is opened.
pub fn parse_metadata(bytes: &[u8]) -> FileMetadata {
    let mut meta = FileMetadata::default();
    // Stored ZIP entries first (slides): their text is also visible in
    // the raw scan below, but entry-scoped parsing avoids picking up
    // lookalike strings from slide content.
    for entry_text in zip_metadata_entries(bytes) {
        meta.fill_from(parse_metadata_text(&entry_text));
    }
    let text = String::from_utf8_lossy(bytes);
    meta.fill_from(parse_metadata_text(&text));
    meta
}

fn parse_metadata_text(text: &str) -> FileMetadata {
    let mut meta = FileMetadata::default();
    parse_html_meta_tags(text, &mut meta);
    // JSON object forms: {"openWorkspace": {…}}, {"owMeta": {…}}, …
    // Generic keys (id/email) are only trusted inside such an object —
    // a Univer workbook JSON has plenty of unrelated "id" fields.
    for marker in ["openWorkspace", "openworkspace", "owMeta", "__ow"] {
        let mut from = 0;
        while let Some(pos) = text[from..].find(marker) {
            let start = from + pos + marker.len();
            // Floor to a char boundary: a multibyte character straddling the
            // 4096-byte window edge must not panic on crafted file metadata.
            let mut end = text.len().min(start + 4096);
            while end > start && !text.is_char_boundary(end) {
                end -= 1;
            }
            let window = &text[start..end];
            fill_from_json_window(window, &mut meta, true);
            from = start;
            if !meta.is_empty() {
                break;
            }
        }
    }
    // Unambiguous top-level keys anywhere in the file.
    fill_from_json_window(text, &mut meta, false);
    if meta.deep_link.is_none() {
        meta.deep_link = find_deep_link(text);
    }
    meta
}

/// `<meta name="openworkspace:instance" content="…">` and friends
/// (`file-id`, `account`, `url`, …), attribute order irrelevant.
fn parse_html_meta_tags(text: &str, meta: &mut FileMetadata) {
    let lower = text.to_ascii_lowercase();
    let mut from = 0;
    while let Some(pos) = lower[from..].find("openworkspace:") {
        let at = from + pos;
        // The whole tag around the marker.
        let tag_start = lower[..at].rfind('<').unwrap_or(at);
        let tag_end = text[at..].find('>').map(|e| at + e).unwrap_or(text.len());
        let tag = &text[tag_start..tag_end];
        let tag_lower = &lower[tag_start..tag_end];
        if let Some(value) = html_attr(tag, tag_lower, "content") {
            let key = &lower[at + "openworkspace:".len()..];
            let key: String = key
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .collect();
            assign_meta(meta, &key, &value);
        }
        from = at + "openworkspace:".len();
    }
}

fn html_attr(tag: &str, tag_lower: &str, attr: &str) -> Option<String> {
    let pos = tag_lower.find(attr)?;
    let rest = &tag[pos + attr.len()..];
    let rest = rest.trim_start().strip_prefix('=')?.trim_start();
    let quote = rest.chars().next()?;
    if quote != '"' && quote != '\'' {
        return None;
    }
    let inner = &rest[quote.len_utf8()..];
    let end = inner.find(quote)?;
    Some(html_unescape(&inner[..end]))
}

fn html_unescape(value: &str) -> String {
    value
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

/// `"key": "value"` pairs in a window of JSON-ish text. With
/// `generic` also the short key spellings (`id`, `email`, `url`, …)
/// that are only meaningful inside a metadata object.
fn fill_from_json_window(window: &str, meta: &mut FileMetadata, generic: bool) {
    const SPECIFIC: &[&str] = &[
        "instanceUrl",
        "instance_url",
        "serverUrl",
        "server_url",
        "fileId",
        "file_id",
        "documentId",
        "accountEmail",
        "account_email",
        "accountId",
        "account_id",
        "deepLink",
        "deep_link",
    ];
    const GENERIC: &[&str] = &[
        "instance", "origin", "id", "email", "account", "url", "link",
    ];
    let keys: &[&str] = if generic { GENERIC } else { SPECIFIC };
    // Specific keys are also welcome inside a metadata object.
    let all: Vec<&str> = if generic {
        SPECIFIC.iter().chain(GENERIC).copied().collect()
    } else {
        keys.to_vec()
    };
    for key in all {
        if let Some(value) = json_string_value(window, key) {
            assign_meta(meta, key, &value);
        }
    }
}

fn json_string_value(text: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\"");
    let mut from = 0;
    while let Some(pos) = text[from..].find(&needle) {
        let after = &text[from + pos + needle.len()..];
        let after = after.trim_start();
        if let Some(after) = after.strip_prefix(':') {
            let after = after.trim_start();
            if let Some(after) = after.strip_prefix('"') {
                // JSON string with \" and \\ escapes (URLs may carry \/).
                let mut value = String::new();
                let mut chars = after.chars();
                loop {
                    match chars.next() {
                        None => break,
                        Some('"') => return Some(value),
                        Some('\\') => match chars.next() {
                            Some('n') => value.push('\n'),
                            Some('t') => value.push('\t'),
                            Some(c) => value.push(c),
                            None => break,
                        },
                        Some(c) => value.push(c),
                    }
                }
            }
        }
        from += pos + needle.len();
    }
    None
}

/// Maps one metadata key spelling onto the struct. Values are stored
/// raw; validation happens at resolution time.
fn assign_meta(meta: &mut FileMetadata, key: &str, value: &str) {
    let value = value.trim();
    if value.is_empty() {
        return;
    }
    let slot = match key {
        "instance" | "instanceUrl" | "instance_url" | "serverUrl" | "server_url" | "origin" => {
            &mut meta.instance
        }
        "file-id" | "fileId" | "file_id" | "documentId" | "id" => &mut meta.file_id,
        "account" | "accountEmail" | "account_email" | "email" => &mut meta.account_email,
        "account-id" | "accountId" | "account_id" => &mut meta.account_id,
        "url" | "link" | "deepLink" | "deep_link" => &mut meta.deep_link,
        _ => return,
    };
    if slot.is_none() {
        *slot = Some(value.to_string());
    }
}

/// First editor deep link (`https://host/docs/<id>` etc.) in the text.
fn find_deep_link(text: &str) -> Option<String> {
    let mut from = 0;
    while let Some(pos) = text[from..].find("http") {
        let start = from + pos;
        let token: String = text[start..]
            .chars()
            .take_while(|c| {
                !c.is_whitespace() && !matches!(c, '"' | '\'' | '<' | '>' | ')' | ']' | '}')
            })
            .collect();
        if parse_editor_url(&token).is_some() {
            return Some(token);
        }
        from = start + 4;
    }
    None
}

/// Stored (uncompressed) ZIP entries that may carry metadata:
/// `docProps/openworkspace.json`, `docProps/ep-slides.json`,
/// `customXml/…`, anything with `openworkspace` in the name. The
/// native slides writer stores entries uncompressed
/// (`buildStoredZip` in the web code); deflated entries are skipped
/// (the raw scan still sees stored text, and resolution falls back).
fn zip_metadata_entries(bytes: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0usize;
    // Local file headers: PK\x03\x04, name at +30, data after name+extra.
    while i + 30 <= bytes.len() {
        if &bytes[i..i + 4] != b"PK\x03\x04" {
            i += 1;
            continue;
        }
        let method = u16::from_le_bytes([bytes[i + 8], bytes[i + 9]]);
        let compressed =
            u32::from_le_bytes([bytes[i + 18], bytes[i + 19], bytes[i + 20], bytes[i + 21]])
                as usize;
        let name_len = u16::from_le_bytes([bytes[i + 26], bytes[i + 27]]) as usize;
        let extra_len = u16::from_le_bytes([bytes[i + 28], bytes[i + 29]]) as usize;
        let name_start = i + 30;
        let data_start = name_start + name_len + extra_len;
        if data_start > bytes.len() {
            break;
        }
        let name =
            String::from_utf8_lossy(&bytes[name_start..name_start + name_len]).to_ascii_lowercase();
        let wanted = name.contains("openworkspace")
            || name == "docprops/ep-slides.json"
            || name.starts_with("customxml/");
        if wanted && method == 0 && compressed > 0 {
            let end = data_start.saturating_add(compressed).min(bytes.len());
            out.push(String::from_utf8_lossy(&bytes[data_start..end]).into_owned());
        }
        // Next header is after this entry's data (sizes may be zero in
        // streamed zips; then just step past the signature).
        i = if compressed > 0 {
            data_start.saturating_add(compressed)
        } else {
            i + 4
        };
    }
    out
}

// ---------------------------------------------------------------------------
// Resolution: file + metadata + accounts -> what to open
// ---------------------------------------------------------------------------

/// What double-clicking a file should do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenAction {
    /// Editor (or Drive search) URL to open in the browser.
    pub url: Option<String>,
    /// Banner to show in the app window: (kind, title, body).
    pub banner: Option<(&'static str, String, Option<String>)>,
    /// Bring the app window to the front (fallback explanations);
    /// a clean deep-link open leaves the window alone.
    pub show_window: bool,
}

/// Resolves a double-clicked native file to an action.
///
/// Order: embedded deep link → embedded instance + file id → embedded
/// file id on the matched/primary account → Drive search for the file
/// name on the account the file belongs to by location (mounted drive
/// letter, mirror folder) or the primary account. URLs are rebuilt
/// canonically and only `https` (or `http` on localhost) editor paths
/// are ever opened, so a crafted file cannot turn a double-click into
/// an arbitrary-URL launcher.
pub fn resolve_open(path: &Path, meta: &FileMetadata, accounts: &[AccountConfig]) -> OpenAction {
    let kind = file_type_for_path(path).map(|ft| ft.kind);
    let file_name = display_file_name(path);

    // 1. Embedded deep link, canonicalised.
    if let Some(link) = &meta.deep_link {
        if let Some((base, link_kind, id)) = parse_editor_url(link) {
            return OpenAction {
                url: Some(format!("{base}/{}/{id}", link_kind.url_segment())),
                banner: None,
                show_window: false,
            };
        }
    }

    let account = match_account(meta, path, accounts);
    let file_id = meta.file_id.as_deref().filter(|id| valid_file_id(id));

    // 2. Embedded instance + file id (instance may be one the user has
    //    not added as an account — the browser will ask to sign in).
    if let (Some(instance), Some(id), Some(kind)) = (&meta.instance, file_id, kind) {
        if let Some(base) = valid_instance_base(instance) {
            return OpenAction {
                url: Some(format!("{base}/{}/{id}", kind.url_segment())),
                banner: None,
                show_window: false,
            };
        }
    }

    // 3. Embedded file id on a known account.
    if let (Some(id), Some(kind), Some(acc)) = (file_id, kind, account) {
        return OpenAction {
            url: Some(format!("{}/{}/{id}", acc.server_base(), kind.url_segment())),
            banner: None,
            show_window: false,
        };
    }

    // 4. Fallback: no usable metadata. Open a Drive search for the
    //    file name on the best-guess account and explain in the app.
    let Some(acc) = account.or_else(|| primary_account(accounts)) else {
        return OpenAction {
            url: None,
            banner: Some((
                "warning",
                format!("Soubor {file_name} nejde otevřít"),
                Some(
                    "Soubor neobsahuje údaje o instanci a v aplikaci zatím není připojený \
                     žádný účet. Připojte účet v Nastavení a zkuste to znovu."
                        .to_string(),
                ),
            )),
            show_window: true,
        };
    };
    let stem = file_name
        .rsplit_once('.')
        .map(|(stem, _)| stem.to_string())
        .filter(|stem| !stem.is_empty())
        .unwrap_or_else(|| file_name.clone());
    // Drive-backed formats search Drive by name; the reserved
    // formats (forms/keep/tasks/chat/automate) open their module.
    let file_backed = file_type_for_path(path).is_some_and(|ft| ft.file_backed);
    let fallback_url = if file_backed {
        format!(
            "{}/drive?q={}",
            acc.server_base(),
            urlencoding::encode(&stem)
        )
    } else {
        format!(
            "{}/{}",
            acc.server_base(),
            kind.map(|k| k.url_segment()).unwrap_or("drive")
        )
    };
    OpenAction {
        url: Some(fallback_url),
        banner: Some((
            "warning",
            format!("Soubor {file_name} neobsahuje odkaz na instanci"),
            Some(format!(
                "Otevírám {} účtu {} ({}). Soubory stažené z Disku nebo \
                 otevřené ze síťového disku se příště otevřou přímo v editoru.",
                if file_backed {
                    "hledání na Disku"
                } else {
                    "příslušnou službu"
                },
                acc.email,
                acc.server_base()
            )),
        )),
        show_window: true,
    }
}

/// Last path component, splitting on both separators (a Windows
/// path handed to a non-Windows build still names the file).
fn display_file_name(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let name = raw.rsplit(['\\', '/']).next().unwrap_or_default().trim();
    if name.is_empty() {
        "soubor".to_string()
    } else {
        name.to_string()
    }
}

fn primary_account(accounts: &[AccountConfig]) -> Option<&AccountConfig> {
    accounts
        .iter()
        .find(|a| a.enabled)
        .or_else(|| accounts.first())
}

/// Account a file belongs to: by embedded account id/email, by
/// embedded instance host, or by location — inside the account's
/// mirror folder or on its mounted WebDAV drive letter.
fn match_account<'a>(
    meta: &FileMetadata,
    path: &Path,
    accounts: &'a [AccountConfig],
) -> Option<&'a AccountConfig> {
    if let Some(id) = &meta.account_id {
        if let Some(acc) = accounts.iter().find(|a| &a.id == id) {
            return Some(acc);
        }
    }
    if let Some(email) = &meta.account_email {
        if let Some(acc) = accounts
            .iter()
            .find(|a| a.email.eq_ignore_ascii_case(email))
        {
            return Some(acc);
        }
    }
    if let Some(instance) = &meta.instance {
        if let Some(base) = valid_instance_base(instance) {
            if let Some(acc) = accounts
                .iter()
                .find(|a| a.server_base().eq_ignore_ascii_case(&base))
            {
                return Some(acc);
            }
            if let Some(host) = url_host(&base) {
                if let Some(acc) = accounts
                    .iter()
                    .find(|a| url_host(a.server_base()).as_deref() == Some(host.as_str()))
                {
                    return Some(acc);
                }
            }
        }
    }
    // Location: mirror folder prefix (case-insensitive on Windows
    // paths; harmless elsewhere) or the mounted drive letter.
    let path_str = path.to_string_lossy().replace('/', "\\");
    let path_lower = path_str.to_ascii_lowercase();
    for acc in accounts {
        if !acc.local_dir.is_empty() {
            let dir = acc
                .local_dir
                .replace('/', "\\")
                .trim_end_matches('\\')
                .to_ascii_lowercase();
            if path_lower.starts_with(&format!("{dir}\\")) {
                return Some(acc);
            }
        }
    }
    if let Some(letter) = path_str
        .chars()
        .next()
        .filter(|c| c.is_ascii_alphabetic())
        .filter(|_| path_str[1..].starts_with(':'))
    {
        if let Some(acc) = accounts
            .iter()
            .find(|a| a.drive_letter_char() == letter.to_ascii_uppercase())
        {
            return Some(acc);
        }
    }
    None
}

/// Drive item ids are opaque but URL-safe; anything else in metadata
/// is not trusted into a URL.
fn valid_file_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// `scheme://host[:port]` of a URL, lower-cased host.
fn url_host(url: &str) -> Option<String> {
    let (_, rest) = url.split_once("://")?;
    let host = rest
        .split(['/', '?', '#'])
        .next()?
        .rsplit('@')
        .next()?
        .to_ascii_lowercase();
    (!host.is_empty()).then_some(host)
}

/// Validates an embedded instance URL and returns its base
/// (`https://host[:port][/path]`, no trailing slash, no query).
/// Plain `http` is accepted only for localhost development instances.
pub fn valid_instance_base(instance: &str) -> Option<String> {
    let instance = instance.trim().trim_end_matches('/');
    let (scheme, rest) = instance.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let host = url_host(instance)?;
    let hostname = host.split(':').next().unwrap_or_default();
    let local = matches!(hostname, "localhost" | "127.0.0.1" | "[::1]");
    if scheme != "https" && !(scheme == "http" && local) {
        return None;
    }
    // No userinfo, query or fragment in a base we navigate to.
    if rest.contains('@') || instance.contains(['?', '#', ' ', '"', '\'', '<', '>']) {
        return None;
    }
    Some(format!("{scheme}://{rest}"))
}

/// Parses an editor deep link into (instance base, kind, file id).
/// The instance may be hosted under a sub-path; everything before the
/// `/docs|sheets|slides/<id>` tail is kept as the base.
pub fn parse_editor_url(url: &str) -> Option<(String, NativeKind, String)> {
    // Query/fragment never carry into the canonical URL we open.
    let url = url.trim().split(['?', '#']).next()?;
    let path_start = url.find("://")? + 3;
    let path = &url[path_start..];
    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    // segments[0] is the host; need …/<kind>/<id> after it.
    if segments.len() < 3 {
        return None;
    }
    let id = segments[segments.len() - 1];
    let kind = NativeKind::from_url_segment(segments[segments.len() - 2])?;
    if !valid_file_id(id) {
        return None;
    }
    let base_len = url.len() - (segments[segments.len() - 2].len() + id.len() + 2);
    let base = valid_instance_base(&url[..base_len])?;
    Some((base, kind, id.to_string()))
}

// ---------------------------------------------------------------------------
// Windows registry plan (pure) + self-registration
// ---------------------------------------------------------------------------

/// One registry value to write under HKCU. `name: None` is the key's
/// default value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegEntry {
    pub key: String,
    pub name: Option<String>,
    pub value: String,
}

/// Every HKCU value that registers the associations for `exe`, with
/// per-ProgId `DefaultIcon` pointing at `<icon_dir>\<stem>.ico`.
/// The extension keys' *default* values are not in here: the app only
/// claims an extension default that is unset or already ours (see
/// [`extension_defaults`]), so it never fights a user's explicit
/// choice; the installer sets them unconditionally at install time.
/// Mirrored by installer/windows.iss — a test keeps the two in sync.
pub fn registry_plan(exe: &Path, icon_dir: &Path) -> Vec<RegEntry> {
    let exe = exe.to_string_lossy();
    let command = format!("\"{exe}\" \"%1\"");
    let mut entries = Vec::new();
    let mut push = |key: String, name: Option<&str>, value: String| {
        entries.push(RegEntry {
            key,
            name: name.map(str::to_string),
            value,
        });
    };
    for ft in FILE_TYPES {
        let prog = format!(r"Software\Classes\{}", ft.prog_id);
        push(prog.clone(), None, ft.label.to_string());
        push(
            format!(r"{prog}\DefaultIcon"),
            None,
            format!(
                "\"{}\",0",
                icon_dir.join(format!("{}.ico", ft.icon_stem)).display()
            ),
        );
        push(
            format!(r"{prog}\shell\open"),
            None,
            "Otevřít v Open Workspace".to_string(),
        );
        push(format!(r"{prog}\shell\open\command"), None, command.clone());
        // "Open with" listing + content type on the extension key.
        let ext_key = format!(r"Software\Classes\.{}", ft.extension);
        push(
            format!(r"{ext_key}\OpenWithProgids"),
            Some(ft.prog_id),
            String::new(),
        );
        push(ext_key.clone(), Some("Content Type"), ft.mime.to_string());
        push(ext_key, Some("PerceivedType"), "document".to_string());
        // Default Apps (Capabilities) registration.
        push(
            r"Software\OpenWorkspace\Desktop\Capabilities\FileAssociations".to_string(),
            Some(&format!(".{}", ft.extension)),
            ft.prog_id.to_string(),
        );
        push(
            r"Software\Classes\Applications\open-workspace-desktop.exe\SupportedTypes".to_string(),
            Some(&format!(".{}", ft.extension)),
            String::new(),
        );
    }
    push(
        r"Software\Classes\Applications\open-workspace-desktop.exe".to_string(),
        Some("FriendlyAppName"),
        "Open Workspace".to_string(),
    );
    push(
        r"Software\Classes\Applications\open-workspace-desktop.exe\shell\open\command".to_string(),
        None,
        command,
    );
    push(
        r"Software\OpenWorkspace\Desktop\Capabilities".to_string(),
        Some("ApplicationName"),
        "Open Workspace".to_string(),
    );
    push(
        r"Software\OpenWorkspace\Desktop\Capabilities".to_string(),
        Some("ApplicationDescription"),
        "Dokumenty, tabulky a prezentace Open Workspace".to_string(),
    );
    push(
        r"Software\RegisteredApplications".to_string(),
        Some("Open Workspace"),
        r"Software\OpenWorkspace\Desktop\Capabilities".to_string(),
    );
    // Custom URL protocol for 1-click quick connect
    // (`openworkspace://connect?server=…&code=…` from Settings >
    // Desktop app). This must live in the self-registration plan, not
    // only in the installer: installs that predate the protocol and
    // then self-updated, portable copies, and other users after an
    // admin install otherwise have no handler at all (or a stale exe
    // path) and the browser click does nothing. Mirrored by
    // installer/windows.iss.
    let protocol = r"Software\Classes\openworkspace";
    push(
        protocol.to_string(),
        None,
        "URL:Open Workspace Protocol".to_string(),
    );
    push(protocol.to_string(), Some("URL Protocol"), String::new());
    push(
        format!(r"{protocol}\DefaultIcon"),
        None,
        format!("\"{exe}\",0"),
    );
    push(
        format!(r"{protocol}\shell\open\command"),
        None,
        format!("\"{exe}\" \"%1\""),
    );
    // Default Apps (Capabilities) URL association, so Windows lists
    // the app as a handler for the protocol.
    push(
        r"Software\OpenWorkspace\Desktop\Capabilities\URLAssociations".to_string(),
        Some("openworkspace"),
        "OpenWorkspace.Url".to_string(),
    );
    push(
        r"Software\Classes\OpenWorkspace.Url".to_string(),
        None,
        "URL:Open Workspace Protocol".to_string(),
    );
    push(
        r"Software\Classes\OpenWorkspace.Url".to_string(),
        Some("URL Protocol"),
        String::new(),
    );
    push(
        r"Software\Classes\OpenWorkspace.Url\DefaultIcon".to_string(),
        None,
        format!("\"{exe}\",0"),
    );
    push(
        r"Software\Classes\OpenWorkspace.Url\shell\open\command".to_string(),
        None,
        format!("\"{exe}\" \"%1\""),
    );
    entries
}

/// Extension default values (`HKCU\Software\Classes\.opendocs` ->
/// ProgId) the app may claim: only when the current default is unset
/// or already one of ours. A user's explicit choice (UserChoice, or
/// another app's ProgId) is left alone — we stay in "Open with".
pub fn extension_defaults(current: &dyn Fn(&str) -> Option<String>) -> Vec<RegEntry> {
    FILE_TYPES
        .iter()
        .filter(|ft| match current(ft.extension) {
            None => true,
            Some(existing) => {
                existing.is_empty() || FILE_TYPES.iter().any(|ours| ours.prog_id == existing)
            }
        })
        .map(|ft| RegEntry {
            key: format!(r"Software\Classes\.{}", ft.extension),
            name: None,
            value: ft.prog_id.to_string(),
        })
        .collect()
}

/// Per-type icons embedded in the exe, so self-registration works for
/// portable/self-updated installs without the installer. Same files
/// the installer ships (assets/filetypes/*.ico).
fn embedded_icon(stem: &str) -> &'static [u8] {
    match stem {
        "opendocs" => include_bytes!("../assets/filetypes/opendocs.ico"),
        "opensheets" => include_bytes!("../assets/filetypes/opensheets.ico"),
        "openslides" => include_bytes!("../assets/filetypes/openslides.ico"),
        "openforms" => include_bytes!("../assets/filetypes/openforms.ico"),
        "openkeep" => include_bytes!("../assets/filetypes/openkeep.ico"),
        "opentasks" => include_bytes!("../assets/filetypes/opentasks.ico"),
        "openchat" => include_bytes!("../assets/filetypes/openchat.ico"),
        "openautomate" => include_bytes!("../assets/filetypes/openautomate.ico"),
        "openmind" => include_bytes!("../assets/filetypes/openmind.ico"),
        "epdoc" => include_bytes!("../assets/filetypes/epdoc.ico"),
        "epslides" => include_bytes!("../assets/filetypes/epslides.ico"),
        "epsheet" => include_bytes!("../assets/filetypes/epsheet.ico"),
        _ => &[],
    }
}

/// Writes the embedded per-type icons next to `config.json`
/// (`filetype-icons\*.ico`, rewritten only when changed) and returns
/// the directory. A stable path outside the install dir, so Explorer
/// icons survive self-update exe swaps.
pub fn ensure_icon_files() -> Option<PathBuf> {
    let mut dir = crate::config::config_path();
    dir.set_file_name("filetype-icons");
    std::fs::create_dir_all(&dir).ok()?;
    for ft in FILE_TYPES {
        let path = dir.join(format!("{}.ico", ft.icon_stem));
        let bytes = embedded_icon(ft.icon_stem);
        if std::fs::read(&path).is_ok_and(|existing| existing == bytes) {
            continue;
        }
        let tmp = path.with_extension("ico.tmp");
        std::fs::write(&tmp, bytes).ok()?;
        std::fs::rename(&tmp, &path).ok()?;
    }
    Some(dir)
}

/// Registers/refreshes the `.open*` associations for the current user
/// (HKCU, no admin rights). Called on startup so portable and
/// self-updated installs keep working associations and icons even
/// without the installer; the installer writes the same keys (and
/// removes them on uninstall). Best-effort: failures are ignored,
/// association registration must never block startup. No-op off
/// Windows.
pub fn ensure_file_associations() {
    #[cfg(target_os = "windows")]
    {
        let (Ok(exe), Some(icon_dir)) = (std::env::current_exe(), ensure_icon_files()) else {
            return;
        };
        for entry in registry_plan(&exe, &icon_dir) {
            let _ = crate::platform::reg_set_hkcu(&entry.key, entry.name.as_deref(), &entry.value);
        }
        let defaults = extension_defaults(&|ext| {
            crate::platform::reg_get_hkcu(&format!(r"Software\Classes\.{ext}"), None)
        });
        for entry in defaults {
            let _ = crate::platform::reg_set_hkcu(&entry.key, entry.name.as_deref(), &entry.value);
        }
        crate::platform::notify_assoc_changed();
    }
}

// ---------------------------------------------------------------------------
// Single-instance hand-off of a file argument
// ---------------------------------------------------------------------------

/// Paths handed to the running instance, drained by the UI loop.
pub type OpenQueue = Arc<Mutex<Vec<PathBuf>>>;

pub fn new_open_queue() -> OpenQueue {
    Arc::new(Mutex::new(Vec::new()))
}

/// `openworkspace://connect?…` URIs handed to the running instance,
/// drained by the UI loop. A secondary launch (the browser invoking the
/// protocol while the app already runs in the tray — the normal case)
/// must forward the URI instead of just activating the window: the
/// pairing code inside is single-use and expires in 5 minutes, so
/// dropping it makes quick connect silently do nothing.
pub type ConnectQueue = Arc<Mutex<Vec<String>>>;

pub fn new_connect_queue() -> ConnectQueue {
    Arc::new(Mutex::new(Vec::new()))
}

/// Pipe/file payload prefix distinguishing a connect URI from a file
/// path on the shared hand-off channel.
pub const CONNECT_REQUEST_PREFIX: &str = "connect\t";

fn queue_connect(queue: &ConnectQueue, uri: String, wake: &crate::platform::WakeHandle) {
    if crate::auth::parse_connect_deep_link(&uri).is_none() {
        return;
    }
    if let Ok(mut q) = queue.lock() {
        // The browser/OS can deliver the same invocation twice; the
        // code is single-use, so a duplicate would only produce a
        // spurious "invalid or expired" banner after a successful
        // connect. Keep at most one copy queued.
        if !q.contains(&uri) {
            q.push(uri);
        }
    }
    wake();
}

fn queue_path(queue: &OpenQueue, path: PathBuf, wake: &crate::platform::WakeHandle) {
    if file_type_for_path(&path).is_none() {
        return;
    }
    if let Ok(mut q) = queue.lock() {
        q.push(path);
    }
    wake();
}

/// Directory of fallback open-request files (non-Windows, or when the
/// named pipe is unreachable): the secondary process drops one file
/// per request, the primary drains them on its UI tick.
fn open_requests_dir() -> PathBuf {
    let mut dir = crate::config::config_path();
    dir.set_file_name("open-requests");
    dir
}

fn write_request_file(extension: &str, payload: &str) -> bool {
    let dir = open_requests_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return false;
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let file = dir.join(format!("{}-{stamp}.{extension}", std::process::id()));
    std::fs::write(&file, payload.as_bytes()).is_ok()
}

/// Hands a file path to the already-running instance. Returns true
/// when the hand-off was delivered (pipe or request file).
pub fn send_open_request(path: &Path) -> bool {
    #[cfg(target_os = "windows")]
    {
        if crate::platform::send_open_request_pipe(path) {
            return true;
        }
    }
    write_request_file("txt", &path.to_string_lossy())
}

/// Hands an `openworkspace://connect?…` URI to the already-running
/// instance. Returns true when the hand-off was delivered. The
/// fallback request file briefly holds the single-use pairing code in
/// the user's own config directory and is deleted on the primary's
/// next UI tick (≤1 s); the Windows pipe path never touches disk.
pub fn send_connect_request(uri: &str) -> bool {
    #[cfg(target_os = "windows")]
    {
        if crate::platform::send_connect_request_pipe(uri) {
            return true;
        }
    }
    write_request_file("connect", uri)
}

/// Drains fallback request files into the queues. Called on the UI
/// tick; a no-op when the directory is empty/missing.
pub fn drain_open_request_files(
    queue: &OpenQueue,
    connect_queue: &ConnectQueue,
    wake: &crate::platform::WakeHandle,
) {
    let dir = open_requests_dir();
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let extension = path.extension().and_then(|e| e.to_str());
        if extension != Some("txt") && extension != Some("connect") {
            continue;
        }
        if let Ok(content) = std::fs::read_to_string(&path) {
            let content = content.trim();
            if extension == Some("connect") {
                if !content.is_empty() {
                    queue_connect(connect_queue, content.to_string(), wake);
                }
            } else {
                let target = PathBuf::from(content);
                if !target.as_os_str().is_empty() {
                    queue_path(queue, target, wake);
                }
            }
        }
        let _ = std::fs::remove_file(&path);
    }
}

/// Starts the Windows named-pipe server that receives file paths and
/// connect URIs from secondary launches. No-op elsewhere (request
/// files are polled).
pub fn spawn_open_request_server(
    queue: OpenQueue,
    connect_queue: ConnectQueue,
    wake: crate::platform::WakeHandle,
) {
    #[cfg(target_os = "windows")]
    crate::platform::spawn_open_request_pipe_server(move |line| {
        if let Some(uri) = line.strip_prefix(CONNECT_REQUEST_PREFIX) {
            queue_connect(&connect_queue, uri.trim().to_string(), &wake);
        } else {
            queue_path(&queue, PathBuf::from(line), &wake);
        }
    });
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (queue, connect_queue, wake);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(id: &str, server: &str, email: &str) -> AccountConfig {
        AccountConfig {
            id: id.into(),
            server_url: server.into(),
            email: email.into(),
            name: String::new(),
            sync_mode: crate::config::SyncMode::WebDavStream,
            local_dir: String::new(),
            drive_letter: "W".into(),
            selected_folders: Vec::new(),
            notifications: crate::config::NotificationPrefs::default(),
            enabled: true,
        }
    }

    #[test]
    fn extension_table_is_the_whole_native_set() {
        let exts: Vec<&str> = FILE_TYPES.iter().map(|ft| ft.extension).collect();
        assert_eq!(
            exts,
            [
                "opendocs",
                "opensheets",
                "openslides",
                "openforms",
                "openkeep",
                "opentasks",
                "openchat",
                "openautomate",
                "openmind",
                "epdoc",
                "epsheet",
                "epslides"
            ]
        );
        // Distinct ProgId + icon per extension; .pptx never claimed.
        let mut prog_ids: Vec<&str> = FILE_TYPES.iter().map(|ft| ft.prog_id).collect();
        prog_ids.sort_unstable();
        prog_ids.dedup();
        assert_eq!(prog_ids.len(), FILE_TYPES.len());
        let mut icons: Vec<&str> = FILE_TYPES.iter().map(|ft| ft.icon_stem).collect();
        icons.sort_unstable();
        icons.dedup();
        assert_eq!(icons.len(), FILE_TYPES.len());
        assert!(file_type_for_path(Path::new("deck.pptx")).is_none());
        assert_eq!(
            file_type_for_path(Path::new(r"W:\Report.OPENDOCS"))
                .unwrap()
                .kind,
            NativeKind::Doc
        );
        assert_eq!(
            file_type_for_path(Path::new("old.epsheet")).unwrap().kind,
            NativeKind::Sheet
        );
        assert!(file_type_for_path(Path::new("notes.txt")).is_none());
        // Every embedded icon is a real multi-size ICO.
        for ft in FILE_TYPES {
            let bytes = embedded_icon(ft.icon_stem);
            assert_eq!(&bytes[..4], b"\x00\x00\x01\x00", "{}", ft.icon_stem);
            let count = u16::from_le_bytes([bytes[4], bytes[5]]);
            assert!(count >= 5, "{} has {count} sizes", ft.icon_stem);
        }
    }

    #[test]
    fn legacy_name_mapping() {
        assert_eq!(legacy_name_for("Report.opendocs").unwrap(), "Report.epdoc");
        assert_eq!(legacy_name_for("Data.opensheets").unwrap(), "Data.epsheet");
        assert_eq!(legacy_name_for("Deck.openslides").unwrap(), "Deck.epslides");
        assert_eq!(legacy_name_for("plain.txt"), None);
    }

    #[test]
    fn file_argument_parsing() {
        let args = ["exe", "--after-update", r"C:\Users\Jan\Report.opendocs"];
        assert_eq!(
            file_argument(args),
            Some(PathBuf::from(r"C:\Users\Jan\Report.opendocs"))
        );
        assert_eq!(file_argument(["exe"]), None);
        assert_eq!(file_argument(["exe", "--after-update"]), None);
        assert_eq!(file_argument(["exe", "notes.txt"]), None);
        assert_eq!(
            file_argument(["exe", "--open", "a.openslides"]),
            Some(PathBuf::from("a.openslides"))
        );
        assert_eq!(
            file_argument(["exe", "--open=b.epdoc"]),
            Some(PathBuf::from("b.epdoc"))
        );
    }

    #[test]
    fn metadata_from_html_meta_tags() {
        let html = r#"<html><head>
          <meta content="https://workspace.example.eu" name="openworkspace:instance">
          <meta name="openworkspace:file-id" content="abc123_X-9">
          <meta name="openworkspace:account" content="jan@example.eu">
          </head><body><p>Text</p></body></html>"#;
        let meta = parse_metadata(html.as_bytes());
        assert_eq!(
            meta.instance.as_deref(),
            Some("https://workspace.example.eu")
        );
        assert_eq!(meta.file_id.as_deref(), Some("abc123_X-9"));
        assert_eq!(meta.account_email.as_deref(), Some("jan@example.eu"));
    }

    #[test]
    fn metadata_from_sheet_json_object() {
        // Univer-like workbook: unrelated "id" fields must not be
        // mistaken for the file id; only the openWorkspace object counts.
        let json = r#"{"id":"workbook-1","name":"Rozpočet",
          "openWorkspace":{"instanceUrl":"https://ws.example.eu/","fileId":"sheet42",
          "accountEmail":"jan@example.eu"},
          "sheets":{"s1":{"id":"s1"}}}"#;
        let meta = parse_metadata(json.as_bytes());
        assert_eq!(meta.instance.as_deref(), Some("https://ws.example.eu/"));
        assert_eq!(meta.file_id.as_deref(), Some("sheet42"));
        assert_eq!(meta.account_email.as_deref(), Some("jan@example.eu"));

        // No metadata object: generic ids are ignored.
        let meta = parse_metadata(br#"{"id":"workbook-1","email":"x@y.z"}"#);
        assert_eq!(meta, FileMetadata::default());
    }

    #[test]
    fn metadata_from_slides_zip_entry() {
        // Minimal stored-entry ZIP like buildStoredZip produces.
        fn stored_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
            let mut out = Vec::new();
            for (name, data) in entries {
                out.extend_from_slice(b"PK\x03\x04");
                out.extend_from_slice(&[20, 0, 0, 0, 0, 0, 0, 0]); // ver/flags/method
                out.extend_from_slice(&[0; 4]); // time/date
                out.extend_from_slice(&[0; 4]); // crc (unchecked here)
                out.extend_from_slice(&(data.len() as u32).to_le_bytes());
                out.extend_from_slice(&(data.len() as u32).to_le_bytes());
                out.extend_from_slice(&(name.len() as u16).to_le_bytes());
                out.extend_from_slice(&0u16.to_le_bytes());
                out.extend_from_slice(name.as_bytes());
                out.extend_from_slice(data);
            }
            out
        }
        let zip = stored_zip(&[
            ("[Content_Types].xml", b"<Types/>"),
            (
                "docProps/openworkspace.json",
                br#"{"instance":"https://ws.example.eu","fileId":"deck7"}"#,
            ),
            ("docProps/ep-slides.json", br#"{"version":1,"slides":[]}"#),
        ]);
        let meta = parse_metadata(&zip);
        assert_eq!(meta.instance.as_deref(), Some("https://ws.example.eu"));
        assert_eq!(meta.file_id.as_deref(), Some("deck7"));
    }

    #[test]
    fn resolve_prefers_deep_link_and_canonicalises() {
        let meta = FileMetadata {
            deep_link: Some("https://ws.example.eu/docs/abc123?utm_source=file&x=1".into()),
            ..Default::default()
        };
        let action = resolve_open(Path::new("Report.opendocs"), &meta, &[]);
        assert_eq!(
            action.url.as_deref(),
            Some("https://ws.example.eu/docs/abc123")
        );
        assert!(!action.show_window);
        assert!(action.banner.is_none());
    }

    #[test]
    fn resolve_instance_plus_file_id_without_account() {
        let meta = FileMetadata {
            instance: Some("https://other.example.eu/".into()),
            file_id: Some("sheet42".into()),
            ..Default::default()
        };
        let action = resolve_open(Path::new("Data.opensheets"), &meta, &[]);
        assert_eq!(
            action.url.as_deref(),
            Some("https://other.example.eu/sheets/sheet42")
        );
    }

    #[test]
    fn resolve_file_id_on_matched_account() {
        let accounts = vec![
            account("a1", "https://one.example.eu", "jan@one.eu"),
            account("a2", "https://two.example.eu", "jan@two.eu"),
        ];
        let meta = FileMetadata {
            file_id: Some("deck7".into()),
            account_email: Some("JAN@two.eu".into()),
            ..Default::default()
        };
        let action = resolve_open(Path::new("Deck.openslides"), &meta, &accounts);
        assert_eq!(
            action.url.as_deref(),
            Some("https://two.example.eu/slides/deck7")
        );
    }

    #[test]
    fn resolve_fallback_searches_drive_and_explains() {
        let mut acc = account("a1", "https://ws.example.eu", "jan@example.eu");
        acc.local_dir = r"C:\Users\Jan\Open Workspace\jan@example.eu".into();
        let accounts = vec![acc];
        // In the mirror folder, no metadata: search on that account.
        let action = resolve_open(
            Path::new(r"C:\Users\Jan\Open Workspace\jan@example.eu\Rozpočet 2026.opendocs"),
            &FileMetadata::default(),
            &accounts,
        );
        assert_eq!(
            action.url.as_deref(),
            Some("https://ws.example.eu/drive?q=Rozpo%C4%8Det%202026")
        );
        assert!(action.show_window);
        assert_eq!(action.banner.unwrap().0, "warning");

        // On the mounted drive letter.
        let action = resolve_open(
            Path::new(r"W:\Smlouvy\Nájem.epdoc"),
            &FileMetadata::default(),
            &accounts,
        );
        assert!(action
            .url
            .unwrap()
            .starts_with("https://ws.example.eu/drive?q="));

        // No account at all: message only, no URL.
        let action = resolve_open(Path::new("Report.opendocs"), &FileMetadata::default(), &[]);
        assert!(action.url.is_none());
        assert!(action.show_window);
        assert!(action.banner.is_some());
    }

    #[test]
    fn resolve_rejects_crafted_metadata() {
        let accounts = vec![account("a1", "https://ws.example.eu", "jan@example.eu")];
        // Non-https instance, path-traversal id, javascript: link:
        // none may become a navigation; fallback search instead.
        for meta in [
            FileMetadata {
                instance: Some("http://evil.example".into()),
                file_id: Some("abc".into()),
                ..Default::default()
            },
            FileMetadata {
                instance: Some("https://ws.example.eu".into()),
                file_id: Some("../../admin".into()),
                ..Default::default()
            },
            FileMetadata {
                deep_link: Some("javascript:alert(1)".into()),
                ..Default::default()
            },
            FileMetadata {
                deep_link: Some("https://ws.example.eu/admin/users".into()),
                ..Default::default()
            },
        ] {
            let action = resolve_open(Path::new("Report.opendocs"), &meta, &accounts);
            let url = action.url.unwrap();
            assert!(
                url.starts_with("https://ws.example.eu/drive?q="),
                "crafted metadata navigated to {url}"
            );
        }
        // http is fine for a localhost dev instance.
        assert_eq!(
            valid_instance_base("http://localhost:3000/").as_deref(),
            Some("http://localhost:3000")
        );
        assert_eq!(valid_instance_base("https://user:pw@host.eu"), None);
    }

    #[test]
    fn registry_plan_covers_every_extension() {
        let plan = registry_plan(
            Path::new(
                r"C:\Users\Jan\AppData\Local\Programs\OpenWorkspace Desktop\open-workspace-desktop.exe",
            ),
            Path::new(r"C:\Users\Jan\AppData\Roaming\OpenWorkspaceDesktop\filetype-icons"),
        );
        for ft in FILE_TYPES {
            let prog = format!(r"Software\Classes\{}", ft.prog_id);
            assert!(
                plan.iter()
                    .any(|e| e.key == prog && e.name.is_none() && e.value == ft.label),
                "label for {}",
                ft.extension
            );
            let icon = plan
                .iter()
                .find(|e| e.key == format!(r"{prog}\DefaultIcon"))
                .unwrap_or_else(|| panic!("DefaultIcon for {}", ft.extension));
            assert!(
                icon.value.contains(&format!("{}.ico", ft.icon_stem))
                    && icon.value.ends_with(r#"",0"#),
                "icon value {}",
                icon.value
            );
            let command = plan
                .iter()
                .find(|e| e.key == format!(r"{prog}\shell\open\command"))
                .unwrap();
            assert!(command
                .value
                .ends_with(r#"open-workspace-desktop.exe" "%1""#));
            assert!(plan.iter().any(|e| {
                e.key == format!(r"Software\Classes\.{}\OpenWithProgids", ft.extension)
                    && e.name.as_deref() == Some(ft.prog_id)
            }));
            assert!(plan.iter().any(|e| {
                e.name.as_deref() == Some(&format!(".{}", ft.extension)) && e.value == ft.prog_id
            }));
        }
        // Extension defaults are conditional, never in the plan.
        assert!(!plan.iter().any(|e| {
            e.name.is_none()
                && FILE_TYPES
                    .iter()
                    .any(|ft| e.key == format!(r"Software\Classes\.{}", ft.extension))
        }));
    }

    #[test]
    fn extension_defaults_respect_user_choice() {
        // Unset: claim all.
        assert_eq!(extension_defaults(&|_| None).len(), FILE_TYPES.len());
        // Already ours: keep claiming (refresh after reinstall).
        assert_eq!(
            extension_defaults(&|_| Some("OpenWorkspace.OpenDocs".into())).len(),
            FILE_TYPES.len()
        );
        // Another app's ProgId: leave every default alone.
        assert!(extension_defaults(&|_| Some("OtherApp.Doc".into())).is_empty());
    }

    #[test]
    fn installer_registers_the_same_associations() {
        // The Inno script mirrors registry_plan; keep them from
        // drifting apart (extensions, ProgIds, icons, uninstall).
        let iss = include_str!("../installer/windows.iss");
        for ft in FILE_TYPES {
            assert!(iss.contains(ft.prog_id), "installer missing {}", ft.prog_id);
            assert!(
                iss.contains(&format!(".{}", ft.extension)),
                "installer missing .{}",
                ft.extension
            );
            assert!(
                iss.contains(&format!("{}.ico", ft.icon_stem)),
                "installer missing {}.ico",
                ft.icon_stem
            );
        }
        assert!(iss.contains("ChangesAssociations=yes"));
        assert!(iss.contains("uninsdeletekey"));
    }
}
