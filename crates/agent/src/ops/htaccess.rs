//! `.htaccess` parser, classifier and per-directory merge (phase 1).
//!
//! This module is pure: it performs no filesystem I/O and never talks to the
//! web server. Callers hand in the `.htaccess` payloads discovered for a
//! document root and receive a merged, render-ready configuration plus
//! diagnostics explaining everything that was translated, ignored or refused.
//!
//! The compile contract follows `docs/HTACCESS.md`: directives are either
//! translated, approximated, ignored with a warning, or rejected with an error.
//! Authorisation-affecting directives are never downgraded to "ignore".
//!
//! Phase 1 exposes the compiler API; later phases (vhost render, apply) consume
//! the remaining helpers, so the module tolerates currently-unused items.
#![allow(dead_code)]

/// Maximum accepted size of a single `.htaccess` payload.
pub const MAX_FILE_BYTES: usize = 131_072;
/// Maximum number of directives accepted in a single file.
pub const MAX_DIRECTIVES: usize = 500;
/// Maximum section nesting depth.
pub const MAX_NESTING: usize = 20;
/// Maximum accepted regex length for a single pattern.
pub const MAX_REGEX_LEN: usize = 1_000;

/// One discovered `.htaccess` file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceFile {
    /// Absolute path on disk, used in diagnostics.
    pub path: String,
    /// URI of the directory holding the file, with leading and trailing slash.
    pub dir_uri: String,
    /// Raw file content.
    pub content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    Warning,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diagnostic {
    pub file: String,
    pub line: usize,
    pub severity: Severity,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CompileOutput {
    pub config: Option<EffectiveConfig>,
    pub diagnostics: Vec<Diagnostic>,
}

impl CompileOutput {
    pub fn errors(&self) -> impl Iterator<Item = &Diagnostic> {
        self.diagnostics
            .iter()
            .filter(|d| d.severity == Severity::Error)
    }

    pub fn warnings(&self) -> impl Iterator<Item = &Diagnostic> {
        self.diagnostics
            .iter()
            .filter(|d| d.severity == Severity::Warning)
    }

    pub fn has_errors(&self) -> bool {
        self.diagnostics
            .iter()
            .any(|d| d.severity == Severity::Error)
    }
}

// ---------------------------------------------------------------------------
// Effective configuration
// ---------------------------------------------------------------------------

/// Where an access-control rule applies.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AccessScope {
    /// Applies to the whole directory context.
    Directory(String),
    /// `<Files name…>` (literal names, `*` wildcard).
    Files(Vec<String>),
    /// `<FilesMatch regex>`.
    FilesMatch(String),
    /// `<Limit method…>`.
    Limit(Vec<String>),
    /// `<LimitExcept method…>`.
    LimitExcept(Vec<String>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AccessKind {
    /// `Order allow,deny`, `Order deny,allow`, or `Order mutual-failure`.
    Order(String),
    Allow(Vec<String>),
    Deny(Vec<String>),
    RequireAllGranted,
    RequireAllDenied,
    RequireIp(Vec<String>),
    RequireValidUser,
    RequireUser(Vec<String>),
    RequireGroup(Vec<String>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccessRule {
    pub scope: AccessScope,
    pub kind: AccessKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HeaderAction {
    Set,
    Append,
    Merge,
    Unset,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeaderEntry {
    /// Lower-cased header name.
    pub name: String,
    pub action: HeaderAction,
    pub value: Option<String>,
    /// `always` was present, i.e. the header also applies to error responses.
    pub always: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExpiresByType {
    /// Lower-cased MIME type.
    pub mime: String,
    /// Normalised expiry expression (`access plus 1 month`, …).
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MimeMapping {
    /// `AddType`, `AddCharset` or `AddEncoding`.
    pub directive: String,
    /// Value handed to the server (MIME type, charset or encoding).
    pub value: String,
    /// Lower-cased file extension without the leading dot.
    pub extension: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PhpIniEntry {
    pub key: String,
    pub value: String,
    /// `true` when the directive was `php_flag`/`php_admin_flag`, so the
    /// renderer can emit `php_flag` instead of `php_admin_value`.
    pub flag: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvEntry {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RedirectEntry {
    /// Absolute URI path prefix that triggers the redirect.
    pub from: String,
    /// Absolute URL or local path.
    pub to: String,
    pub code: u16,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AuthConfig {
    pub auth_type: Option<String>,
    pub name: Option<String>,
    pub user_file: Option<String>,
    pub group_file: Option<String>,
    pub require: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RewriteCondition {
    /// Test string as written, including `%{VAR}` references.
    pub test: String,
    /// Pattern, already prefixed with the directory URI when it is a path.
    pub pattern: String,
    /// Trailing `[NC,OR,…]` condition flags.
    pub flags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RewriteEntry {
    /// Pattern relative to the document root, with a leading `/`.
    pub pattern: String,
    /// Absolute URI substitution, `-` for "no substitution".
    pub substitution: String,
    /// Rule flags that survived classification (`L`, `NC`, `R=301`, …).
    pub flags: Vec<String>,
    /// Conditions attached to this rule.
    pub conditions: Vec<RewriteCondition>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ErrorDocument {
    pub code: u16,
    pub target: String,
}

/// Fully merged configuration for one directory context.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct EffectiveConfig {
    /// Directory URI this configuration belongs to.
    pub directory: String,
    pub rewrite_engine: bool,
    /// Whether any file in the chain set `RewriteEngine` explicitly.
    pub rewrite_engine_explicit: Option<bool>,
    pub rewrite_base: Option<String>,
    pub rewrites: Vec<RewriteEntry>,
    /// `None` means "not set by any file in the chain".
    pub directory_index: Option<Vec<String>>,
    /// `None` means "leave the server default".
    pub auto_index: Option<bool>,
    pub error_documents: Vec<ErrorDocument>,
    pub headers: Vec<HeaderEntry>,
    pub expires_active: Option<bool>,
    pub expires_default: Option<String>,
    pub expires_by_type: Vec<ExpiresByType>,
    pub mime: Vec<MimeMapping>,
    pub default_charset: Option<String>,
    pub auth: Option<AuthConfig>,
    pub access: Vec<AccessRule>,
    pub php: Vec<PhpIniEntry>,
    pub env: Vec<EnvEntry>,
    pub redirects: Vec<RedirectEntry>,
}

impl EffectiveConfig {
    pub fn header(&self, name: &str) -> Option<&HeaderEntry> {
        let needle = name.to_ascii_lowercase();
        self.headers.iter().find(|entry| entry.name == needle)
    }

    pub fn php_value(&self, key: &str) -> Option<&str> {
        self.php
            .iter()
            .find(|entry| entry.key == key)
            .map(|entry| entry.value.as_str())
    }

    pub fn env_value(&self, name: &str) -> Option<&str> {
        self.env
            .iter()
            .find(|entry| entry.name == name)
            .map(|entry| entry.value.as_str())
    }
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

/// Parsed Apache directive tree with 1-based line numbers.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Node {
    Directive {
        name: String,
        args: Vec<String>,
        line: usize,
    },
    Section {
        name: String,
        args: Vec<String>,
        line: usize,
        children: Vec<Node>,
    },
}

/// A logical line after continuation joining and comment stripping.
#[derive(Debug, Clone, PartialEq, Eq)]
struct LogicalLine {
    line: usize,
    text: String,
}

/// Join backslash continuations, normalise CRLF and drop the UTF-8 BOM.
fn logical_lines(content: &str) -> Vec<LogicalLine> {
    let body = content.strip_prefix('\u{feff}').unwrap_or(content);
    let mut out: Vec<LogicalLine> = Vec::new();
    let mut pending: Option<LogicalLine> = None;

    for (index, raw) in body.split('\n').enumerate() {
        let number = index + 1;
        let stripped = raw.strip_suffix('\r').unwrap_or(raw);
        let continued = has_odd_trailing_backslash(stripped);
        let fragment = if continued {
            stripped[..stripped.len() - 1].to_string()
        } else {
            stripped.to_string()
        };

        match pending.take() {
            Some(mut current) => {
                current.text.push(' ');
                current.text.push_str(fragment.trim_start());
                if continued {
                    pending = Some(current);
                } else {
                    out.push(current);
                }
            }
            None => {
                let current = LogicalLine {
                    line: number,
                    text: fragment,
                };
                if continued {
                    pending = Some(current);
                } else {
                    out.push(current);
                }
            }
        }
    }

    if let Some(tail) = pending {
        out.push(tail);
    }
    out
}

/// True when the trailing backslash run has an odd length, i.e. the last
/// backslash escapes the newline and the directive continues.
fn has_odd_trailing_backslash(raw: &str) -> bool {
    let trimmed = raw.trim_end();
    let count = trimmed.chars().rev().take_while(|c| *c == '\\').count();
    count % 2 == 1
}

/// Strip an unquoted `#` comment marker and surrounding whitespace.
fn strip_comment(text: &str) -> &str {
    let mut quote: Option<char> = None;
    let mut escaped = false;
    for (offset, ch) in text.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        match quote {
            Some(active) => {
                if ch == '\\' {
                    escaped = true;
                } else if ch == active {
                    quote = None;
                }
            }
            None => match ch {
                '\\' => escaped = true,
                '"' | '\'' => quote = Some(ch),
                '#' if offset == 0
                    || text[..offset]
                        .chars()
                        .next_back()
                        .is_some_and(char::is_whitespace) =>
                {
                    return text[..offset].trim_end();
                }
                _ => {}
            },
        }
    }
    text
}

/// Split a directive body into arguments, honouring single/double quotes and
/// backslash escapes. The caller has already removed comments.
fn tokenize(text: &str) -> Vec<String> {
    let mut tokens: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut in_token = false;
    let mut quote: Option<char> = None;
    let mut escaped = false;

    for ch in text.chars() {
        if escaped {
            // Preserve regex escapes such as `\.`; only quote characters,
            // whitespace and backslashes are unescaped.
            let keep_backslash = !(ch == '\\' || ch.is_whitespace() || quote == Some(ch));
            if keep_backslash {
                current.push('\\');
            }
            current.push(ch);
            in_token = true;
            escaped = false;
            continue;
        }
        match quote {
            Some(active) => {
                if ch == '\\' {
                    escaped = true;
                } else if ch == active {
                    quote = None;
                } else {
                    current.push(ch);
                }
            }
            None => match ch {
                '\\' => {
                    escaped = true;
                    in_token = true;
                }
                '"' | '\'' => {
                    quote = Some(ch);
                    in_token = true;
                }
                c if c.is_whitespace() => {
                    if in_token {
                        tokens.push(std::mem::take(&mut current));
                        in_token = false;
                    }
                }
                c => {
                    current.push(c);
                    in_token = true;
                }
            },
        }
    }
    if escaped {
        // A dangling backslash is literal, matching Apache's lenient handling.
        current.push('\\');
    }
    if in_token {
        tokens.push(current);
    }
    tokens
}

fn section_name_supported(name: &str) -> bool {
    matches!(
        name,
        "ifmodule"
            | "files"
            | "filesmatch"
            | "directory"
            | "directorymatch"
            | "limit"
            | "limitexcept"
    )
}

fn section_name_forbidden(name: &str) -> bool {
    matches!(
        name,
        "virtualhost" | "location" | "locationmatch" | "proxy" | "if" | "else" | "elseif"
    )
}

struct ParsedFile {
    nodes: Vec<Node>,
    /// File-level diagnostics (unbalanced sections, size limits, …).
    diagnostics: Vec<Diagnostic>,
}

/// Parse one source file into a directive tree.
fn parse_file(file: &SourceFile) -> ParsedFile {
    let path = file.path.clone();
    let mut diagnostics = Vec::new();
    let mut nodes: Vec<Node> = Vec::new();
    // Each frame keeps the open section plus its children accumulator.
    let mut stack: Vec<(String, Vec<String>, usize, Vec<Node>)> = Vec::new();
    let mut directives = 0usize;

    if file.content.len() > MAX_FILE_BYTES {
        diagnostics.push(Diagnostic {
            file: path.clone(),
            line: 1,
            severity: Severity::Error,
            message: format!("file is larger than the {} byte limit", MAX_FILE_BYTES),
        });
        return ParsedFile { nodes, diagnostics };
    }
    if file.content.contains('\0') {
        diagnostics.push(Diagnostic {
            file: path.clone(),
            line: 1,
            severity: Severity::Error,
            message: "file contains a NUL byte".to_string(),
        });
        return ParsedFile { nodes, diagnostics };
    }

    for logical in logical_lines(&file.content) {
        let number = logical.line;
        let stripped = strip_comment(&logical.text);
        let line = stripped.trim();
        if line.is_empty() {
            continue;
        }
        directives += 1;
        if directives > MAX_DIRECTIVES {
            diagnostics.push(Diagnostic {
                file: path.clone(),
                line: number,
                severity: Severity::Error,
                message: format!("file has more than {MAX_DIRECTIVES} directives"),
            });
            break;
        }

        if let Some(rest) = line.strip_prefix("</") {
            let name = rest.trim_end_matches('>').trim().to_ascii_lowercase();
            match stack.pop() {
                Some((open, args, open_line, children)) => {
                    if open != name {
                        diagnostics.push(Diagnostic {
                            file: path.clone(),
                            line: number,
                            severity: Severity::Error,
                            message: format!(
                                "closing </{name}> does not match <{open}> opened on line {open_line}"
                            ),
                        });
                    }
                    let section = Node::Section {
                        name: open,
                        args,
                        line: open_line,
                        children,
                    };
                    push_node(&mut nodes, &mut stack, section);
                }
                None => diagnostics.push(Diagnostic {
                    file: path.clone(),
                    line: number,
                    severity: Severity::Error,
                    message: format!("unexpected closing tag </{name}> with no open section"),
                }),
            }
            continue;
        }

        if line.starts_with('<') {
            let inner = line
                .strip_prefix('<')
                .and_then(|rest| rest.strip_suffix('>'))
                .map(str::trim);
            let Some(inner) = inner else {
                diagnostics.push(Diagnostic {
                    file: path.clone(),
                    line: number,
                    severity: Severity::Error,
                    message: "unterminated section tag".to_string(),
                });
                continue;
            };
            let tokens = tokenize(inner);
            let Some(name) = tokens.first().map(|value| value.to_ascii_lowercase()) else {
                diagnostics.push(Diagnostic {
                    file: path.clone(),
                    line: number,
                    severity: Severity::Error,
                    message: "empty section tag".to_string(),
                });
                continue;
            };
            let args = tokens.into_iter().skip(1).collect::<Vec<_>>();

            if section_name_forbidden(&name) {
                diagnostics.push(Diagnostic {
                    file: path.clone(),
                    line: number,
                    severity: Severity::Error,
                    message: format!(
                        "<{name}> is not allowed in .htaccess; Apache forbids it at this level"
                    ),
                });
                // Still track nesting so the closing tag is not reported twice.
                stack.push((name, args, number, Vec::new()));
                continue;
            }
            if !section_name_supported(&name) {
                diagnostics.push(Diagnostic {
                    file: path.clone(),
                    line: number,
                    severity: Severity::Error,
                    message: format!("<{name}> section is not supported"),
                });
                stack.push((name, args, number, Vec::new()));
                continue;
            }
            if args.len() > MAX_REGEX_LEN {
                diagnostics.push(Diagnostic {
                    file: path.clone(),
                    line: number,
                    severity: Severity::Error,
                    message: format!("section argument exceeds {MAX_REGEX_LEN} characters"),
                });
            }
            if stack.len() + 1 > MAX_NESTING {
                diagnostics.push(Diagnostic {
                    file: path.clone(),
                    line: number,
                    severity: Severity::Error,
                    message: format!("section nesting exceeds {MAX_NESTING} levels"),
                });
            }
            stack.push((name, args, number, Vec::new()));
            continue;
        }

        let tokens = tokenize(line);
        let Some(name) = tokens.first().cloned() else {
            continue;
        };
        let args = tokens.into_iter().skip(1).collect::<Vec<_>>();
        let node = Node::Directive {
            name: name.to_ascii_lowercase(),
            args,
            line: number,
        };
        push_node(&mut nodes, &mut stack, node);
    }

    for (name, _args, open_line, _children) in stack {
        diagnostics.push(Diagnostic {
            file: path.clone(),
            line: open_line,
            severity: Severity::Error,
            message: format!("section <{name}> is opened but never closed"),
        });
    }

    ParsedFile { nodes, diagnostics }
}

/// Attach a node to the current section, or to the file root when the stack
/// contains only forbidden/unsupported sections (those are dropped later).
type SectionFrame = (String, Vec<String>, usize, Vec<Node>);

fn push_node(root: &mut Vec<Node>, stack: &mut Vec<SectionFrame>, node: Node) {
    match stack.last_mut() {
        Some((_, _, _, children)) => children.push(node),
        None => root.push(node),
    }
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

/// Modules whose directives BPanel translates into native OLS config.
const TRANSLATED_MODULES: &[&str] = &[
    "mod_rewrite",
    "mod_headers",
    "mod_expires",
    "mod_authz_core",
    "mod_authn_file",
    "mod_mime",
    "mod_dir",
    "mod_autoindex",
    "mod_access_compat",
];

/// Modules the stack knows about but does not translate. Blocks guarded by
/// these are skipped instead of being applied blindly.
const KNOWN_UNTRANSLATED_MODULES: &[&str] = &["mod_setenvif", "mod_filter", "mod_deflate"];

/// PHP INI keys accepted in `php_value`/`php_flag`.
const PHP_ALLOWED_KEYS: &[&str] = &[
    "allow_url_fopen",
    "auto_append_file",
    "auto_prepend_file",
    "date.timezone",
    "default_charset",
    "display_errors",
    "display_startup_errors",
    "engine",
    "error_log",
    "error_reporting",
    "expose_php",
    "file_uploads",
    "log_errors",
    "max_execution_time",
    "max_file_uploads",
    "max_input_time",
    "max_input_vars",
    "memory_limit",
    "post_max_size",
    "session.cookie_httponly",
    "session.cookie_lifetime",
    "session.cookie_secure",
    "session.gc_maxlifetime",
    "session.name",
    "session.save_path",
    "session.use_strict_mode",
    "short_open_tag",
    "upload_max_filesize",
    "upload_tmp_dir",
];

/// PHP keys whose value is a filesystem path that must stay inside the home.
const PHP_PATH_KEYS: &[&str] = &[
    "auto_append_file",
    "auto_prepend_file",
    "error_log",
    "session.save_path",
    "upload_tmp_dir",
];

const SAFE_ENV_PREFIX_BLOCKLIST: &[&str] = &["LD_", "LSAPI_"];
const SAFE_ENV_EXACT_BLOCKLIST: &[&str] = &["PATH", "PHPRC"];

struct State<'a> {
    file: &'a str,
    home: &'a str,
    dir: String,
    rewrite_base: Option<String>,
    scopes: Vec<AccessScope>,
    pending_conditions: Vec<RewriteCondition>,
    config: EffectiveConfig,
    diagnostics: Vec<Diagnostic>,
}

impl<'a> State<'a> {
    fn new(file: &'a str, home: &'a str, dir_uri: &str) -> Self {
        Self {
            file,
            home,
            dir: normalize_uri(dir_uri),
            rewrite_base: None,
            scopes: Vec::new(),
            pending_conditions: Vec::new(),
            config: EffectiveConfig {
                directory: normalize_uri(dir_uri),
                ..EffectiveConfig::default()
            },
            diagnostics: Vec::new(),
        }
    }

    fn error(&mut self, line: usize, message: impl Into<String>) {
        self.diagnostics.push(Diagnostic {
            file: self.file.to_string(),
            line,
            severity: Severity::Error,
            message: message.into(),
        });
    }

    fn warn(&mut self, line: usize, message: impl Into<String>) {
        self.diagnostics.push(Diagnostic {
            file: self.file.to_string(),
            line,
            severity: Severity::Warning,
            message: message.into(),
        });
    }

    fn scope(&self) -> AccessScope {
        match self.scopes.last() {
            Some(scope) => scope.clone(),
            None => AccessScope::Directory(self.dir.clone()),
        }
    }

    /// Absolute URL-path prefix used to resolve relative substitutions.
    fn effective_base(&self) -> String {
        match &self.rewrite_base {
            Some(base) => base.clone(),
            None => self.dir.clone(),
        }
    }
}

/// Normalise a directory URI to `/` or `/segments/`.
fn normalize_uri(raw: &str) -> String {
    let mut segments: Vec<&str> = Vec::new();
    for segment in raw.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." {
            segments.pop();
            continue;
        }
        segments.push(segment);
    }
    if segments.is_empty() {
        "/".to_string()
    } else {
        format!("/{}/", segments.join("/"))
    }
}

/// Depth of a normalised directory URI: `/` is 0, `/blog/` is 1.
fn uri_depth(uri: &str) -> usize {
    normalize_uri(uri).matches('/').count().saturating_sub(1)
}

fn is_absolute_url(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

/// Reject schemes such as `javascript:`/`data:` and protocol-relative targets.
fn is_safe_redirect_target(value: &str) -> bool {
    if is_absolute_url(value) {
        return !value.contains('\r') && !value.contains('\n');
    }
    value.starts_with('/') && !value.starts_with("//")
}

/// Lexical containment check: `path` must be absolute and live under `home`.
fn is_inside_home(path: &str, home: &str) -> bool {
    if !path.starts_with('/') || path.contains('\0') {
        return false;
    }
    if path.contains("/../") || path == "/.." || path.ends_with("/..") {
        return false;
    }
    let home = home.trim_end_matches('/');
    if home.is_empty() {
        // Without a known account home no absolute path can be trusted.
        return false;
    }
    path == home || path.starts_with(&format!("{home}/"))
}

fn is_valid_header_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name.chars().all(|c| {
            c.is_ascii_alphanumeric()
                || matches!(
                    c,
                    '!' | '#'
                        | '$'
                        | '%'
                        | '&'
                        | '\''
                        | '*'
                        | '+'
                        | '-'
                        | '.'
                        | '^'
                        | '_'
                        | '`'
                        | '|'
                        | '~'
                )
        })
}

fn has_control_chars(value: &str) -> bool {
    value.chars().any(|c| c == '\r' || c == '\n' || c == '\0')
}

fn is_valid_regex(pattern: &str) -> bool {
    pattern.len() <= MAX_REGEX_LEN && !has_control_chars(pattern)
}

/// `<IfModule>` handling. Returns whether the block is active.
fn ifmodule_active(args: &[String]) -> Result<bool, String> {
    let raw = args
        .first()
        .ok_or_else(|| "<IfModule> requires a module name".to_string())?;
    let (negated, name) = match raw.strip_prefix('!') {
        Some(rest) => (true, rest),
        None => (false, raw.as_str()),
    };
    let module = name
        .trim()
        .trim_end_matches(".c")
        .trim_end_matches(".so")
        .to_ascii_lowercase();
    if module.is_empty() {
        return Err("<IfModule> requires a module name".to_string());
    }
    let translated = TRANSLATED_MODULES.contains(&module.as_str());
    let known = translated || KNOWN_UNTRANSLATED_MODULES.contains(&module.as_str());
    if !known {
        return Err(format!(
            "unknown module '{module}' in <IfModule>; the block is skipped"
        ));
    }
    Ok(if negated { !translated } else { translated })
}

/// Find the `RewriteBase` that applies to a file, ignoring inactive blocks.
fn find_rewrite_base(nodes: &[Node]) -> Option<String> {
    for node in nodes {
        match node {
            Node::Directive { name, args, .. } if name == "rewritebase" => {
                if let Some(value) = args.first() {
                    return validate_rewrite_base(value).ok();
                }
            }
            Node::Section {
                name,
                args,
                children,
                ..
            } => match name.as_str() {
                "ifmodule" => {
                    if ifmodule_active(args).unwrap_or(false) {
                        if let Some(found) = find_rewrite_base(children) {
                            return Some(found);
                        }
                    }
                }
                "files" | "filesmatch" | "directory" | "limit" | "limitexcept" => {
                    if let Some(found) = find_rewrite_base(children) {
                        return Some(found);
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
    None
}

/// A `RewriteBase` must be a local absolute path; anything else is refused.
fn validate_rewrite_base(raw: &str) -> Result<String, String> {
    if !raw.starts_with('/') {
        return Err("RewriteBase must be an absolute URL path such as /blog/".to_string());
    }
    if raw.contains("://") || raw.contains('\r') || raw.contains('\n') {
        return Err("RewriteBase cannot point to another host".to_string());
    }
    Ok(normalize_uri(raw))
}

/// Prefix a per-directory pattern with the directory URI so it can be matched
/// against an absolute OLS URI.
fn prefix_pattern(pattern: &str, dir_uri: &str) -> String {
    let dir = normalize_uri(dir_uri);
    let (negated, body) = match pattern.strip_prefix('!') {
        Some(rest) => (true, rest),
        None => (false, pattern),
    };
    let body = body.strip_prefix('^').unwrap_or(body);
    let anchored = pattern.trim_start_matches('!').starts_with('^');
    let joined = if !anchored && !body.starts_with('/') {
        // Apache matches an unanchored per-directory pattern anywhere inside the
        // directory's relative path; keep that freedom in the full URI.
        let base = if dir == "/" {
            "/".to_string()
        } else {
            dir.clone()
        };
        format!("{base}.*{body}")
    } else if body.is_empty() {
        dir.clone()
    } else if body.starts_with('/') {
        if dir == "/" {
            body.to_string()
        } else {
            format!("{}{}", dir.trim_end_matches('/'), body)
        }
    } else if dir == "/" {
        format!("/{body}")
    } else {
        format!("{dir}{body}")
    };
    if negated {
        format!("!^{joined}")
    } else {
        format!("^{joined}")
    }
}

/// Resolve a substitution against `RewriteBase`/the directory URI.
fn resolve_substitution(substitution: &str, base: &str) -> String {
    if substitution == "-" || substitution.is_empty() {
        return substitution.to_string();
    }
    if is_absolute_url(substitution) || substitution.starts_with('/') {
        return substitution.to_string();
    }
    let base = normalize_uri(base);
    format!("{base}{substitution}")
}

fn normalize_expiry(args: &[String]) -> Result<String, String> {
    let joined = args.join(" ");
    let trimmed = joined.trim();
    if trimmed.is_empty() {
        return Err("expiry value is missing".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    // OLS accepts the Apache short forms directly.
    for (prefix, marker) in [('a', 'A'), ('m', 'M')] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
                return Ok(format!("{marker}{rest}"));
            }
        }
    }
    let (kind, rest) = if let Some(rest) = lower.strip_prefix("access plus ") {
        ('A', rest)
    } else if let Some(rest) = lower.strip_prefix("modification plus ") {
        ('M', rest)
    } else {
        return Err(format!("unsupported expiry expression '{trimmed}'"));
    };
    let mut parts = rest.split_whitespace();
    let amount: u64 = parts
        .next()
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| format!("unsupported expiry expression '{trimmed}'"))?;
    let unit = parts.next().unwrap_or("seconds").trim_end_matches('s');
    let seconds = match unit {
        "second" => 1,
        "minute" => 60,
        "hour" => 3_600,
        "day" => 86_400,
        "week" => 604_800,
        "month" => 2_592_000,
        "year" => 31_536_000,
        _ => return Err(format!("unsupported expiry unit in '{trimmed}'")),
    };
    Ok(format!("{kind}{}", amount.saturating_mul(seconds)))
}

fn parse_error_document(args: &[String]) -> Result<ErrorDocument, String> {
    let code = args
        .first()
        .ok_or_else(|| "ErrorDocument requires a status code and a target".to_string())?;
    let code: u16 = code
        .parse()
        .map_err(|_| format!("ErrorDocument status '{code}' is not a number"))?;
    if !(100..=599).contains(&code) {
        return Err(format!("ErrorDocument status {code} is out of range"));
    }
    let target = args[1..].join(" ");
    if target.is_empty() {
        return Err("ErrorDocument target is missing".to_string());
    }
    if !is_safe_redirect_target(&target) {
        return Err(format!(
            "ErrorDocument target '{target}' must be a local path or an http(s) URL"
        ));
    }
    Ok(ErrorDocument { code, target })
}

fn parse_header(args: &[String]) -> Result<HeaderEntry, String> {
    let action_raw = args
        .first()
        .ok_or_else(|| "Header requires an action".to_string())?;
    let action = match action_raw.to_ascii_lowercase().as_str() {
        "set" | "add" => HeaderAction::Set,
        "append" => HeaderAction::Append,
        "merge" => HeaderAction::Merge,
        "unset" => HeaderAction::Unset,
        other => {
            return Err(format!(
            "Header action '{other}' is not supported; only set/append/merge/unset are translated"
        ))
        }
    };
    let mut rest: Vec<&String> = args[1..].iter().collect();
    let mut always = false;
    rest.retain(|token| {
        if token.eq_ignore_ascii_case("always") {
            always = true;
            false
        } else {
            true
        }
    });
    if rest.iter().any(|token| {
        let lower = token.to_ascii_lowercase();
        lower.starts_with("env=") || lower.starts_with("expr=") || lower.starts_with("early")
    }) {
        return Err("conditional Header directives (env=/expr=) cannot be translated".to_string());
    }
    let name = rest
        .first()
        .ok_or_else(|| "Header requires a header name".to_string())?;
    if !is_valid_header_name(name) {
        return Err(format!("'{name}' is not a valid HTTP header name"));
    }
    let value = rest[1..]
        .iter()
        .map(|token| token.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    if action == HeaderAction::Unset {
        if !value.is_empty() {
            return Err("Header unset does not take a value".to_string());
        }
        return Ok(HeaderEntry {
            name: name.to_ascii_lowercase(),
            action,
            value: None,
            always,
        });
    }
    if value.is_empty() {
        return Err(format!("Header {name} requires a value"));
    }
    if has_control_chars(&value) {
        return Err("Header values may not contain carriage returns or line feeds".to_string());
    }
    Ok(HeaderEntry {
        name: name.to_ascii_lowercase(),
        action,
        value: Some(value),
        always,
    })
}

fn parse_php(directive: &str, args: &[String], home: &str) -> Result<PhpIniEntry, String> {
    let key_raw = args
        .first()
        .ok_or_else(|| format!("{directive} requires a key"))?;
    let key = key_raw.to_ascii_lowercase();
    if !PHP_ALLOWED_KEYS.contains(&key.as_str()) {
        return Err(format!(
            "php_value key '{key}' is not on the per-site allow-list"
        ));
    }
    let is_flag = directive.ends_with("_flag");
    let raw_value = args[1..].join(" ");
    if raw_value.is_empty() {
        return Err(format!("{directive} {key} requires a value"));
    }
    if has_control_chars(&raw_value) {
        return Err(format!("{directive} {key} contains control characters"));
    }
    let value = if is_flag {
        match raw_value.to_ascii_lowercase().as_str() {
            "on" | "1" | "true" | "yes" => "1".to_string(),
            "off" | "0" | "false" | "no" => "0".to_string(),
            other => return Err(format!("php_flag value '{other}' must be On or Off")),
        }
    } else {
        raw_value
    };
    if PHP_PATH_KEYS.contains(&key.as_str()) && !value.is_empty() && value != "none" {
        if value.contains('/') || value.starts_with('.') {
            let candidate = value.split(':').next().unwrap_or(value.as_str());
            if !is_inside_home(candidate, home) {
                return Err(format!(
                    "{key} path '{candidate}' must be an absolute path inside the account home"
                ));
            }
        }
    }
    Ok(PhpIniEntry {
        key,
        value,
        flag: is_flag,
    })
}

fn parse_require(args: &[String]) -> Result<AccessKind, String> {
    let first = args
        .first()
        .ok_or_else(|| "Require requires a provider".to_string())?
        .to_ascii_lowercase();
    match first.as_str() {
        "all" => match args.get(1).map(|v| v.to_ascii_lowercase()) {
            Some(kind) if kind == "granted" => Ok(AccessKind::RequireAllGranted),
            Some(kind) if kind == "denied" => Ok(AccessKind::RequireAllDenied),
            _ => Err("Require all must be followed by granted or denied".to_string()),
        },
        "valid-user" => Ok(AccessKind::RequireValidUser),
        "user" => {
            if args.len() < 2 {
                Err("Require user needs at least one user name".to_string())
            } else {
                Ok(AccessKind::RequireUser(args[1..].to_vec()))
            }
        }
        "group" => {
            if args.len() < 2 {
                Err("Require group needs at least one group name".to_string())
            } else {
                Ok(AccessKind::RequireGroup(args[1..].to_vec()))
            }
        }
        "ip" => {
            if args.len() < 2 {
                Err("Require ip needs at least one address".to_string())
            } else {
                Ok(AccessKind::RequireIp(args[1..].to_vec()))
            }
        }
        "expr" | "env" | "host" | "method" | "not" => Err(format!(
            "Require {first} cannot be translated; only valid-user/user/group/ip/all are supported"
        )),
        other => Err(format!("unknown Require provider '{other}'")),
    }
}

// ---------------------------------------------------------------------------
// Directive walking
// ---------------------------------------------------------------------------

impl<'a> State<'a> {
    fn walk(&mut self, nodes: &[Node]) {
        for node in nodes {
            match node {
                Node::Section {
                    name,
                    args,
                    line,
                    children,
                } => self.walk_section(name, args, *line, children),
                Node::Directive { name, args, line } => self.directive(name, args, *line),
            }
        }
    }

    fn walk_section(&mut self, name: &str, args: &[String], line: usize, children: &[Node]) {
        match name {
            "ifmodule" => match ifmodule_active(args) {
                Ok(true) => self.walk(children),
                Ok(false) => {}
                Err(message) => self.warn(line, message),
            },
            "files" => {
                if args.is_empty() {
                    self.error(line, "<Files> requires at least one file name");
                    return;
                }
                for value in args {
                    if has_control_chars(value) || value.contains('/') {
                        self.error(
                            line,
                            format!("<Files> argument '{value}' must be a bare file name"),
                        );
                        return;
                    }
                }
                self.scopes.push(AccessScope::Files(args.to_vec()));
                self.walk(children);
                self.scopes.pop();
            }
            "filesmatch" => {
                let pattern = args.first().cloned().unwrap_or_default();
                if pattern.is_empty() {
                    self.error(line, "<FilesMatch> requires a regular expression");
                    return;
                }
                if !is_valid_regex(&pattern) {
                    self.error(
                        line,
                        format!("<FilesMatch> pattern exceeds {MAX_REGEX_LEN} characters"),
                    );
                    return;
                }
                self.scopes.push(AccessScope::FilesMatch(pattern));
                self.walk(children);
                self.scopes.pop();
            }
            "directory" | "directorymatch" => {
                let Some(raw) = args.first() else {
                    self.error(line, "<Directory> requires a path");
                    return;
                };
                if !raw.starts_with('/') {
                    self.error(line, "<Directory> requires an absolute path");
                    return;
                }
                self.warn(
                    line,
                    "<Directory> is an approximation: the scope is treated as a URI prefix",
                );
                let scope = if name == "directorymatch" {
                    AccessScope::FilesMatch(raw.clone())
                } else {
                    AccessScope::Directory(normalize_uri(raw))
                };
                self.scopes.push(scope);
                self.walk(children);
                self.scopes.pop();
            }
            "limit" | "limitexcept" => {
                if args.is_empty() {
                    self.error(line, format!("<{name}> requires at least one HTTP method"));
                    return;
                }
                let methods = args.iter().map(|m| m.to_ascii_uppercase()).collect();
                let scope = if name == "limit" {
                    AccessScope::Limit(methods)
                } else {
                    AccessScope::LimitExcept(methods)
                };
                self.scopes.push(scope);
                self.walk(children);
                self.scopes.pop();
            }
            // Forbidden and unknown sections are reported by the parser; their
            // content must never be applied.
            _ => {}
        }
    }

    fn directive(&mut self, name: &str, args: &[String], line: usize) {
        match name {
            "rewriteengine" => {
                let Some(value) = args.first() else {
                    self.error(line, "RewriteEngine requires On or Off");
                    return;
                };
                match value.to_ascii_lowercase().as_str() {
                    "on" => {
                        self.config.rewrite_engine = true;
                        self.config.rewrite_engine_explicit = Some(true);
                    }
                    "off" => {
                        self.config.rewrite_engine = false;
                        self.config.rewrite_engine_explicit = Some(false);
                    }
                    other => self.error(line, format!("RewriteEngine value '{other}' is invalid")),
                }
            }
            "rewritebase" => match args.first() {
                Some(value) => match validate_rewrite_base(value) {
                    Ok(base) => {
                        self.rewrite_base = Some(base.clone());
                        self.config.rewrite_base = Some(base);
                    }
                    Err(message) => self.error(line, message),
                },
                None => self.error(line, "RewriteBase requires a path"),
            },
            "rewritecond" => self.rewrite_condition(args, line),
            "rewriterule" => self.rewrite_rule(args, line),
            "options" => self.options(args, line),
            "directoryindex" => {
                if args.is_empty() {
                    self.error(line, "DirectoryIndex requires at least one file name");
                    return;
                }
                if args.iter().any(|a| has_control_chars(a)) {
                    self.error(line, "DirectoryIndex contains control characters");
                    return;
                }
                if self.dir != "/" {
                    self.warn(
                        line,
                        "DirectoryIndex below the document root is applied to the whole site",
                    );
                }
                self.config.directory_index = Some(args.to_vec());
            }
            "errordocument" => match parse_error_document(args) {
                Ok(entry) => {
                    if self.dir != "/" {
                        self.warn(
                            line,
                            "ErrorDocument below the document root is applied to the whole site",
                        );
                    }
                    upsert_by_key(&mut self.config.error_documents, entry, |e| e.code)
                }
                Err(message) => self.error(line, message),
            },
            "header" => match parse_header(args) {
                Ok(entry) => {
                    if !matches!(self.scope(), AccessScope::Directory(_)) {
                        self.warn(
                            line,
                            "Header inside a scoped section is applied to the whole directory",
                        );
                    }
                    upsert_by_key(&mut self.config.headers, entry, |h| h.name.clone());
                }
                Err(message) => self.error(line, message),
            },
            "expiresactive" => match args.first().map(|v| v.to_ascii_lowercase()) {
                Some(value) if value == "on" => self.config.expires_active = Some(true),
                Some(value) if value == "off" => self.config.expires_active = Some(false),
                _ => self.error(line, "ExpiresActive requires On or Off"),
            },
            "expiresdefault" => match normalize_expiry(args) {
                Ok(value) => self.config.expires_default = Some(value),
                Err(message) => self.error(line, message),
            },
            "expiresbytype" => {
                if args.len() < 2 {
                    self.error(line, "ExpiresByType requires a MIME type and an expression");
                    return;
                }
                let mime = args[0].to_ascii_lowercase();
                match normalize_expiry(&args[1..]) {
                    Ok(value) => upsert_by_key(
                        &mut self.config.expires_by_type,
                        ExpiresByType { mime, value },
                        |e| e.mime.clone(),
                    ),
                    Err(message) => self.error(line, message),
                }
            }
            "addtype" | "addcharset" | "addencoding" => self.mime_mapping(name, args, line),
            "adddefaultcharset" => {
                let Some(value) = args.first() else {
                    self.error(line, "AddDefaultCharset requires a charset or Off");
                    return;
                };
                self.config.default_charset = Some(value.to_string());
            }
            "authtype" => {
                let Some(value) = args.first() else {
                    self.error(line, "AuthType requires a value");
                    return;
                };
                match value.to_ascii_lowercase().as_str() {
                    "basic" => self.auth_mut().auth_type = Some("Basic".to_string()),
                    "digest" => self.error(
                        line,
                        "AuthType Digest is not supported; switch to Basic authentication",
                    ),
                    other => self.error(line, format!("AuthType '{other}' is not supported")),
                }
            }
            "authname" => {
                let value = args.join(" ");
                if value.is_empty() {
                    self.error(line, "AuthName requires a realm name");
                    return;
                }
                if has_control_chars(&value) {
                    self.error(line, "AuthName contains control characters");
                    return;
                }
                self.auth_mut().name = Some(value);
            }
            "authuserfile" | "authgroupfile" => match args.first() {
                Some(value) => match check_auth_path(value, self.home) {
                    Ok(path) => {
                        if name == "authuserfile" {
                            self.auth_mut().user_file = Some(path);
                        } else {
                            self.auth_mut().group_file = Some(path);
                        }
                    }
                    Err(message) => self.error(line, message),
                },
                None => self.error(line, format!("{name} requires a path")),
            },
            "require" => match parse_require(args) {
                Ok(kind) => {
                    if let AccessKind::RequireValidUser
                    | AccessKind::RequireUser(_)
                    | AccessKind::RequireGroup(_) = &kind
                    {
                        let entry = args.join(" ").to_ascii_lowercase();
                        let auth = self.auth_mut();
                        if !auth.require.iter().any(|existing| existing == &entry) {
                            auth.require.push(entry);
                        }
                    }
                    self.config.access.push(AccessRule {
                        scope: self.scope(),
                        kind,
                    });
                }
                Err(message) => self.error(line, message),
            },
            "order" => match args.first().map(|v| v.to_ascii_lowercase()) {
                Some(value) if matches!(value.as_str(), "allow,deny" | "deny,allow") => {
                    self.config.access.push(AccessRule {
                        scope: self.scope(),
                        kind: AccessKind::Order(value),
                    })
                }
                Some(value) if value == "mutual-failure" => {
                    self.warn(line, "Order mutual-failure is approximated as deny,allow");
                    self.config.access.push(AccessRule {
                        scope: self.scope(),
                        kind: AccessKind::Order("deny,allow".to_string()),
                    });
                }
                _ => self.error(line, "Order requires allow,deny or deny,allow"),
            },
            "allow" | "deny" => {
                let values: Vec<String> = args
                    .iter()
                    .filter(|value| !value.eq_ignore_ascii_case("from"))
                    .cloned()
                    .collect();
                if values.is_empty() {
                    self.error(line, format!("{name} requires at least one host"));
                    return;
                }
                let kind = if name == "allow" {
                    AccessKind::Allow(values)
                } else {
                    AccessKind::Deny(values)
                };
                self.config.access.push(AccessRule {
                    scope: self.scope(),
                    kind,
                });
            }
            "php_value" | "php_flag" | "php_admin_value" | "php_admin_flag" => {
                match parse_php(name, args, self.home) {
                    Ok(entry) => upsert_by_key(&mut self.config.php, entry, |e| e.key.clone()),
                    Err(message) => self.error(line, message),
                }
            }
            "setenv" => self.set_env(args, line),
            "redirect" | "redirectpermanent" | "redirecttemp" => self.redirect(name, args, line),
            "redirectmatch" => self.redirect_match(args, line),
            // Benign no-ops: warn so the plan explains what was dropped.
            "addoutputfilterbytype"
            | "setoutputfilter"
            | "addoutputfilter"
            | "fileetag"
            | "serversignature"
            | "traceenable"
            | "hostnamelookups" => self.warn(
                line,
                format!("{name} is ignored: OpenLiteSpeed already handles this per vhost"),
            ),
            "addhandler" | "sethandler" | "removehandler" | "forcetype" => self.error(
                line,
                format!("{name} changes the request handler and is not allowed"),
            ),
            "setenvif" | "setenvifnocase" | "browsermatch" | "unsetenv" => self.error(
                line,
                format!("{name} cannot be translated: there is no environment condition engine"),
            ),
            "rewritemap" | "rewritelock" => self.error(
                line,
                format!("{name} is out of scope: rewrite maps are not supported"),
            ),
            "satisfy" | "authdigestdomain" | "authdigestprovider" | "authbasicprovider" => {
                self.error(line, format!("{name} is not supported"))
            }
            _ if name.starts_with("sec") => self.error(
                line,
                format!("{name} is a mod_security directive; use the BPanel WAF instead"),
            ),
            _ if name.starts_with("proxy") => self.error(
                line,
                format!("{name} is not allowed: BPanel never proxies customer traffic"),
            ),
            other => self.error(
                line,
                format!("unknown directive '{other}'; see docs/HTACCESS.md for the supported set"),
            ),
        }
    }

    fn auth_mut(&mut self) -> &mut AuthConfig {
        self.config.auth.get_or_insert_with(AuthConfig::default)
    }

    fn options(&mut self, args: &[String], line: usize) {
        if args.is_empty() {
            self.error(line, "Options requires at least one keyword");
            return;
        }
        for raw in args {
            let lowered = raw.to_ascii_lowercase();
            let (enable, keyword) = match lowered.strip_prefix('-') {
                Some(rest) => (false, rest.to_string()),
                None => match lowered.strip_prefix('+') {
                    Some(rest) => (true, rest.to_string()),
                    None => (true, lowered.clone()),
                },
            };
            match keyword.as_str() {
                "indexes" => self.config.auto_index = Some(enable),
                "none" => self.config.auto_index = Some(false),
                "all" => {
                    self.warn(
                        line,
                        "Options All is approximated: only Indexes is translated",
                    );
                    self.config.auto_index = Some(true);
                }
                "multiviews" | "followsymlinks" | "symlinksifownermatch" => self.warn(
                    line,
                    format!(
                        "Options {keyword} is ignored: OpenLiteSpeed cannot apply it per directory"
                    ),
                ),
                "execcgi" | "includes" | "includesnoexec" => self.error(
                    line,
                    format!("Options {keyword} would allow code execution and is rejected"),
                ),
                other => self.error(line, format!("Options keyword '{other}' is not supported")),
            }
        }
    }

    fn mime_mapping(&mut self, directive: &str, args: &[String], line: usize) {
        if args.len() < 2 {
            self.error(
                line,
                format!("{directive} requires a value and at least one extension"),
            );
            return;
        }
        let value = args[0].clone();
        if has_control_chars(&value) || value.contains(char::is_whitespace) {
            self.error(line, format!("{directive} value '{value}' is invalid"));
            return;
        }
        for extension in &args[1..] {
            let extension = extension.trim_start_matches('.').to_ascii_lowercase();
            if extension.is_empty()
                || !extension
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '+'))
            {
                self.error(
                    line,
                    format!("{directive} extension '{extension}' is invalid"),
                );
                continue;
            }
            let entry = MimeMapping {
                directive: directive.to_string(),
                value: value.clone(),
                extension,
            };
            upsert_by_key(&mut self.config.mime, entry, |m| {
                (m.directive.clone(), m.extension.clone())
            });
        }
    }

    fn set_env(&mut self, args: &[String], line: usize) {
        let Some(name) = args.first() else {
            self.error(line, "SetEnv requires a variable name");
            return;
        };
        let valid_name = name
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        if !valid_name {
            self.error(
                line,
                format!("SetEnv name '{name}' is not a valid variable name"),
            );
            return;
        }
        let upper = name.to_ascii_uppercase();
        if SAFE_ENV_EXACT_BLOCKLIST.contains(&upper.as_str())
            || SAFE_ENV_PREFIX_BLOCKLIST
                .iter()
                .any(|prefix| upper.starts_with(prefix))
        {
            self.error(
                line,
                format!("SetEnv {name} is not allowed: it would override server configuration"),
            );
            return;
        }
        let value = args[1..].join(" ");
        if has_control_chars(&value) {
            self.error(line, "SetEnv value contains control characters");
            return;
        }
        upsert_by_key(
            &mut self.config.env,
            EnvEntry {
                name: name.to_string(),
                value,
            },
            |e| e.name.clone(),
        );
    }

    fn rewrite_condition(&mut self, args: &[String], line: usize) {
        let (Some(test), Some(pattern)) = (args.first(), args.get(1)) else {
            self.error(line, "RewriteCond requires a test string and a pattern");
            return;
        };
        if !is_valid_regex(pattern) {
            self.error(
                line,
                format!("RewriteCond pattern exceeds {MAX_REGEX_LEN} characters"),
            );
            return;
        }
        if has_control_chars(test) {
            self.error(line, "RewriteCond test string contains control characters");
            return;
        }
        // Host/URI variable tests are absolute already; only path patterns are
        // rewritten with the directory prefix.
        let is_path_test = !test.trim_start().starts_with("%{");
        let rendered = if is_path_test {
            prefix_pattern(pattern, &self.dir)
        } else {
            pattern.clone()
        };
        let flags = match args.get(2) {
            Some(raw) => match parse_condition_flags(raw) {
                Ok(flags) => flags,
                Err(message) => {
                    self.error(line, message);
                    return;
                }
            },
            None => Vec::new(),
        };
        self.pending_conditions.push(RewriteCondition {
            test: test.clone(),
            pattern: rendered,
            flags,
        });
    }

    fn rewrite_rule(&mut self, args: &[String], line: usize) {
        let (Some(pattern), Some(substitution)) = (args.first(), args.get(1)) else {
            self.error(line, "RewriteRule requires a pattern and a substitution");
            return;
        };
        if !is_valid_regex(pattern) {
            self.error(
                line,
                format!("RewriteRule pattern exceeds {MAX_REGEX_LEN} characters"),
            );
            self.pending_conditions.clear();
            return;
        }
        let flags = match args.get(2) {
            Some(raw) => match parse_rule_flags(raw) {
                Ok(flags) => flags,
                Err(message) => {
                    self.error(line, message);
                    self.pending_conditions.clear();
                    return;
                }
            },
            None => Vec::new(),
        };
        let lower = substitution.to_ascii_lowercase();
        if lower.starts_with("javascript:") || lower.starts_with("data:") {
            self.error(
                line,
                format!("RewriteRule substitution '{substitution}' uses a forbidden scheme"),
            );
            self.pending_conditions.clear();
            return;
        }
        let base = self.effective_base();
        let entry = RewriteEntry {
            pattern: prefix_pattern(pattern, &self.dir),
            substitution: resolve_substitution(substitution, &base),
            flags,
            conditions: std::mem::take(&mut self.pending_conditions),
        };
        self.config.rewrites.push(entry);
    }

    fn redirect(&mut self, directive: &str, args: &[String], line: usize) {
        let default_code = match directive {
            "redirectpermanent" => 301,
            "redirecttemp" => 302,
            _ => 302,
        };
        let mut rest: &[String] = args;
        let mut code = default_code;
        if let Some(first) = rest.first() {
            let lowered = first.to_ascii_lowercase();
            let parsed_code = match lowered.as_str() {
                "permanent" => Some(301),
                "temp" => Some(302),
                "seeother" => Some(303),
                "gone" => Some(410),
                other => other.parse::<u16>().ok(),
            };
            if let Some(value) = parsed_code {
                code = value;
                rest = &rest[1..];
            }
        }
        if rest.len() < 2 {
            self.error(
                line,
                format!("{directive} requires a source path and a target"),
            );
            return;
        }
        let from = &rest[0];
        let to = rest[1..].join(" ");
        if !from.starts_with('/') {
            self.error(
                line,
                format!("{directive} source '{from}' must be an absolute URL path"),
            );
            return;
        }
        if !is_safe_redirect_target(&to) {
            self.error(
                line,
                format!("{directive} target '{to}' must be a local path or an http(s) URL"),
            );
            return;
        }
        let from = if self.dir == "/" {
            from.clone()
        } else {
            format!("{}{}", self.dir.trim_end_matches('/'), from)
        };
        self.config.redirects.push(RedirectEntry {
            from: from.clone(),
            to: to.clone(),
            code,
        });
        // A redirect is also a rewrite rule so the renderer has one code path.
        self.config.rewrites.push(RewriteEntry {
            pattern: format!("^{from}"),
            substitution: to,
            flags: vec![format!("R={code}")],
            conditions: Vec::new(),
        });
    }

    fn redirect_match(&mut self, args: &[String], line: usize) {
        if args.len() < 2 {
            self.error(line, "RedirectMatch requires a pattern and a target");
            return;
        }
        let pattern = &args[0];
        let to = args[1..].join(" ");
        if !is_valid_regex(pattern) {
            self.error(line, "RedirectMatch pattern is too long");
            return;
        }
        if !is_safe_redirect_target(&to) {
            self.error(
                line,
                format!("RedirectMatch target '{to}' must be a local path or an http(s) URL"),
            );
            return;
        }
        self.config.rewrites.push(RewriteEntry {
            pattern: prefix_pattern(pattern, &self.dir),
            substitution: to,
            flags: vec!["R=302".to_string()],
            conditions: Vec::new(),
        });
    }
}

fn check_auth_path(raw: &str, home: &str) -> Result<String, String> {
    if raw.is_empty() {
        return Err("auth file path is empty".to_string());
    }
    if raw.contains('\0') || raw.contains('\r') || raw.contains('\n') {
        return Err("auth file path contains control characters".to_string());
    }
    if !raw.starts_with('/') {
        return Err(format!(
            "auth file '{raw}' must be an absolute path inside the account home"
        ));
    }
    if !is_inside_home(raw, home) {
        return Err(format!(
            "auth file '{raw}' is outside the account home and cannot be read"
        ));
    }
    Ok(raw.to_string())
}

fn parse_condition_flags(raw: &str) -> Result<Vec<String>, String> {
    let inner = raw.trim().trim_start_matches('[').trim_end_matches(']');
    let mut flags = Vec::new();
    for flag in inner.split(',') {
        let flag = flag.trim();
        if flag.is_empty() {
            continue;
        }
        let upper = flag.to_ascii_uppercase();
        match upper.split('=').next().unwrap_or("") {
            "NC" | "OR" | "NOCASE" | "ORNEXT" => flags.push(upper),
            other => {
                return Err(format!(
                    "RewriteCond flag '[{other}]' is not supported; only NC and OR are translated"
                ))
            }
        }
    }
    Ok(flags)
}

fn parse_rule_flags(raw: &str) -> Result<Vec<String>, String> {
    let inner = raw.trim().trim_start_matches('[').trim_end_matches(']');
    let mut flags = Vec::new();
    for flag in inner.split(',') {
        let flag = flag.trim();
        if flag.is_empty() {
            continue;
        }
        let upper = flag.to_ascii_uppercase();
        let (name, value) = match upper.split_once('=') {
            Some((name, value)) => (name, Some(value)),
            None => (upper.as_str(), None),
        };
        match name {
            "P" | "PROXY" => {
                return Err("proxy flag [P] is not allowed: it enables SSRF".to_string())
            }
            "E" | "ENV" => {
                return Err(
                    "environment flag [E] is not allowed: it leaks across requests".to_string(),
                )
            }
            "PT" => {
                return Err("passthrough flag [PT] is not supported".to_string());
            }
            "CO" => return Err("cookie flag [CO] is not supported".to_string()),
            "L" | "END" | "NC" | "QSA" | "NE" | "F" | "G" | "C" | "S" | "R" | "B" | "N" | "NS"
            | "QSD" => {
                if let Some(raw_value) = value {
                    let parsed = raw_value.parse::<u16>().map_err(|_| {
                        format!("RewriteRule flag '[{name}={raw_value}]' needs a numeric value")
                    })?;
                    if name == "R" && !(300..=399).contains(&parsed) {
                        return Err(format!("redirect status {parsed} is not a 3xx code"));
                    }
                    if name == "S" && parsed == 0 {
                        return Err("skip count [S=0] is invalid".to_string());
                    }
                    flags.push(format!("{name}={parsed}"));
                } else {
                    flags.push(name.to_string());
                }
            }
            "T" => flags.push(upper.clone()),
            other => return Err(format!("RewriteRule flag '[{other}]' is not supported")),
        }
    }
    Ok(flags)
}

/// Replace an entry with the same key in place, otherwise append. Preserving
/// the slot keeps parent-first ordering while letting children override.
fn upsert_by_key<T, K>(items: &mut Vec<T>, entry: T, key: impl Fn(&T) -> K)
where
    K: PartialEq,
{
    let needle = key(&entry);
    match items.iter_mut().find(|existing| key(existing) == needle) {
        Some(slot) => *slot = entry,
        None => items.push(entry),
    }
}

// ---------------------------------------------------------------------------
// Per-directory merge
// ---------------------------------------------------------------------------

/// Merge a parent context with a child context. The child wins for scalar
/// settings and for keyed entries (same header name, MIME extension, PHP key,
/// error code, redirect source, …); accumulating directives keep parent-first
/// order.
fn merge_configs(parent: &EffectiveConfig, child: &EffectiveConfig) -> EffectiveConfig {
    let mut out = parent.clone();
    out.directory = child.directory.clone();
    out.rewrite_engine_explicit = child
        .rewrite_engine_explicit
        .or(parent.rewrite_engine_explicit);
    out.rewrite_engine = out.rewrite_engine_explicit.unwrap_or(false);
    out.rewrite_base = child
        .rewrite_base
        .clone()
        .or_else(|| parent.rewrite_base.clone());
    out.rewrites.extend(child.rewrites.iter().cloned());
    out.directory_index = child
        .directory_index
        .clone()
        .or_else(|| parent.directory_index.clone());
    out.auto_index = child.auto_index.or(parent.auto_index);
    out.expires_active = child.expires_active.or(parent.expires_active);
    out.expires_default = child
        .expires_default
        .clone()
        .or_else(|| parent.expires_default.clone());
    out.default_charset = child
        .default_charset
        .clone()
        .or_else(|| parent.default_charset.clone());

    for entry in child.error_documents.iter().cloned() {
        upsert_by_key(&mut out.error_documents, entry, |e| e.code);
    }
    for entry in child.headers.iter().cloned() {
        upsert_by_key(&mut out.headers, entry, |h| h.name.clone());
    }
    for entry in child.expires_by_type.iter().cloned() {
        upsert_by_key(&mut out.expires_by_type, entry, |e| e.mime.clone());
    }
    for entry in child.mime.iter().cloned() {
        upsert_by_key(&mut out.mime, entry, |m| {
            (m.directive.clone(), m.extension.clone())
        });
    }
    for entry in child.php.iter().cloned() {
        upsert_by_key(&mut out.php, entry, |p| p.key.clone());
    }
    for entry in child.env.iter().cloned() {
        upsert_by_key(&mut out.env, entry, |e| e.name.clone());
    }
    for entry in child.redirects.iter().cloned() {
        upsert_by_key(&mut out.redirects, entry, |r| r.from.clone());
    }
    out.access.extend(child.access.iter().cloned());

    if let Some(child_auth) = &child.auth {
        match out.auth.as_mut() {
            Some(auth) => {
                if child_auth.auth_type.is_some() {
                    auth.auth_type = child_auth.auth_type.clone();
                }
                if child_auth.name.is_some() {
                    auth.name = child_auth.name.clone();
                }
                if child_auth.user_file.is_some() {
                    auth.user_file = child_auth.user_file.clone();
                }
                if child_auth.group_file.is_some() {
                    auth.group_file = child_auth.group_file.clone();
                }
                if !child_auth.require.is_empty() {
                    auth.require = child_auth.require.clone();
                }
            }
            None => out.auth = Some(child_auth.clone()),
        }
    }
    out
}

/// Classify every file once, returning the per-directory partial configs.
fn analyze(files: &[SourceFile], home: &str) -> (Vec<(String, EffectiveConfig)>, Vec<Diagnostic>) {
    let mut configs: Vec<(String, EffectiveConfig)> = Vec::with_capacity(files.len());
    let mut diagnostics: Vec<Diagnostic> = Vec::new();
    for file in files {
        let parsed = parse_file(file);
        diagnostics.extend(parsed.diagnostics);
        let mut state = State::new(&file.path, home, &file.dir_uri);
        if let Some(base) = find_rewrite_base(&parsed.nodes) {
            state.rewrite_base = Some(base.clone());
            state.config.rewrite_base = Some(base);
        }
        state.walk(&parsed.nodes);
        diagnostics.extend(state.diagnostics);
        configs.push((state.dir.clone(), state.config));
    }
    (configs, diagnostics)
}

fn is_ancestor_or_self(ancestor: &str, target: &str) -> bool {
    ancestor == "/" || ancestor == target || target.starts_with(ancestor)
}

/// Materialise the merged configuration for one directory from its ancestor
/// chain (Apache applies every `.htaccess` from the document root down).
fn chain_config(configs: &[(String, EffectiveConfig)], target: &str) -> EffectiveConfig {
    let target = normalize_uri(target);
    let mut selected: Vec<&EffectiveConfig> = configs
        .iter()
        .filter(|(dir, _)| is_ancestor_or_self(dir, &target))
        .map(|(_, config)| config)
        .collect();
    selected.sort_by_key(|config| uri_depth(&config.directory));

    let mut merged = EffectiveConfig {
        directory: target.clone(),
        ..EffectiveConfig::default()
    };
    for config in selected {
        merged = merge_configs(&merged, config);
    }
    merged
}

/// Compile a chain of `.htaccess` files without an account home. Authentication
/// files cannot be validated in that mode and are therefore rejected; callers
/// that know the home directory must use [`compile_with_home`].
pub fn compile(files: &[SourceFile]) -> CompileOutput {
    compile_with_home(files, "")
}

/// Compile a chain of `.htaccess` files for the account rooted at `home`.
///
/// The returned configuration belongs to the deepest directory in `files` and
/// already contains every ancestor file merged in Apache order.
pub fn compile_with_home(files: &[SourceFile], home: &str) -> CompileOutput {
    let (configs, diagnostics) = analyze(files, home);
    let deepest = configs
        .iter()
        .map(|(dir, _)| dir.clone())
        .max_by(|a, b| uri_depth(a).cmp(&uri_depth(b)).then_with(|| a.cmp(b)))
        .unwrap_or_else(|| "/".to_string());
    let has_errors = diagnostics.iter().any(|d| d.severity == Severity::Error);
    let config = if has_errors {
        None
    } else {
        Some(chain_config(&configs, &deepest))
    };
    CompileOutput {
        config,
        diagnostics,
    }
}

/// Merge the ancestor chain of `dir_uri` regardless of diagnostics. Phase 2
/// uses this when it needs to know what would be applied for a subdirectory.
pub fn merge(files: &[SourceFile], dir_uri: &str, home: &str) -> EffectiveConfig {
    let (configs, _) = analyze(files, home);
    chain_config(&configs, dir_uri)
}

// ---------------------------------------------------------------------------
// OpenLiteSpeed rendering
// ---------------------------------------------------------------------------

/// A site-wide plan: every directory with a `.htaccess`, each merged with its
/// ancestors, plus the individual file configs (used for rewrite ordering).
#[derive(Debug, Clone, Default)]
pub struct SitePlan {
    pub directories: Vec<EffectiveConfig>,
    pub partials: Vec<EffectiveConfig>,
    pub diagnostics: Vec<Diagnostic>,
}

/// Merge every discovered file into one plan.
pub fn compile_site(files: &[SourceFile], home: &str) -> SitePlan {
    let (mut configs, diagnostics) = analyze(files, home);
    configs.sort_by(|(a, _), (b, _)| uri_depth(a).cmp(&uri_depth(b)).then_with(|| a.cmp(b)));
    let mut dirs: Vec<String> = configs.iter().map(|(dir, _)| dir.clone()).collect();
    dirs.sort_by(|a, b| uri_depth(a).cmp(&uri_depth(b)).then_with(|| a.cmp(b)));
    dirs.dedup();
    let directories = dirs
        .iter()
        .map(|dir| chain_config(&configs, dir))
        .collect::<Vec<_>>();
    let partials = configs.into_iter().map(|(_, config)| config).collect();
    SitePlan {
        directories,
        partials,
        diagnostics,
    }
}

fn regex_escape(value: &str) -> String {
    value
        .chars()
        .map(|ch| match ch {
            '.' | '+' | '?' | '(' | ')' | '[' | ']' | '{' | '}' | '^' | '$' | '|' | '\\' => {
                format!("\\{ch}")
            }
            _ => ch.to_string(),
        })
        .collect()
}

fn sanitize(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.contains(['\n', '\r', '\0']) {
        return Err(format!("value '{trimmed}' contains control characters"));
    }
    if trimmed.contains("END_BPANEL") {
        return Err(format!(
            "value '{trimmed}' collides with a generated marker"
        ));
    }
    Ok(trimmed.to_string())
}

fn render_header_lines(headers: &[HeaderEntry]) -> Result<Vec<String>, String> {
    let mut lines = Vec::new();
    for header in headers {
        let name = sanitize(&header.name)?;
        if !is_valid_header_name(&name) {
            return Err(format!("header name '{name}' is not valid"));
        }
        match header.action {
            HeaderAction::Unset => lines.push(format!("unset {name}")),
            HeaderAction::Append => {
                let value = header
                    .value
                    .as_deref()
                    .ok_or_else(|| format!("Header append {name} has no value"))?;
                lines.push(format!("{name}: {}", sanitize(value)?));
            }
            HeaderAction::Set | HeaderAction::Merge => {
                let value = header
                    .value
                    .as_deref()
                    .ok_or_else(|| format!("Header set {name} has no value"))?;
                lines.push(format!("unset {name}"));
                lines.push(format!("{name}: {}", sanitize(value)?));
            }
        }
    }
    Ok(lines)
}

fn render_access_block(access: &[AccessRule]) -> Result<Option<String>, String> {
    let mut allow: Vec<String> = Vec::new();
    let mut deny: Vec<String> = Vec::new();
    let mut granted = false;
    let mut denied = false;
    for rule in access {
        match &rule.scope {
            AccessScope::Directory(_) => {}
            AccessScope::Files(names) => {
                return Err(format!(
                    "<Files {}> access rules cannot be applied by OpenLiteSpeed; use <FilesMatch> or a directory rule",
                    names.join(" ")
                ))
            }
            AccessScope::FilesMatch(pattern) => {
                return Err(format!(
                    "<FilesMatch {pattern}> access rules cannot be applied by OpenLiteSpeed"
                ))
            }
            AccessScope::Limit(methods) => {
                return Err(format!(
                    "<Limit {}> access rules cannot be applied by OpenLiteSpeed",
                    methods.join(" ")
                ))
            }
            AccessScope::LimitExcept(methods) => {
                return Err(format!(
                    "<LimitExcept {}> access rules cannot be applied by OpenLiteSpeed",
                    methods.join(" ")
                ))
            }
        }
        match &rule.kind {
            AccessKind::Allow(items) | AccessKind::RequireIp(items) => {
                allow.extend(items.iter().map(|item| item.trim().to_string()))
            }
            AccessKind::Deny(items) => {
                deny.extend(items.iter().map(|item| item.trim().to_string()))
            }
            AccessKind::RequireAllGranted => granted = true,
            AccessKind::RequireAllDenied => denied = true,
            AccessKind::Order(_)
            | AccessKind::RequireValidUser
            | AccessKind::RequireUser(_)
            | AccessKind::RequireGroup(_) => {}
        }
    }
    let is_all = |list: &[String]| {
        list.iter()
            .any(|item| item == "*" || item.eq_ignore_ascii_case("all"))
    };
    let mut lines: Vec<String> = Vec::new();
    if granted && allow.is_empty() && deny.is_empty() && !denied {
        lines.push("allow *".to_string());
    }
    for entry in &allow {
        if entry != "*" && !entry.eq_ignore_ascii_case("all") {
            lines.push(format!("allow {entry}"));
        }
    }
    if is_all(&deny) || denied {
        lines.push("deny *".to_string());
    } else {
        for entry in &deny {
            if entry != "*" && !entry.eq_ignore_ascii_case("all") {
                lines.push(format!("deny {entry}"));
            }
        }
    }
    if lines.is_empty() {
        return Ok(None);
    }
    Ok(Some(format!(
        "  accessControl {{\n{}\n  }}\n",
        lines
            .iter()
            .map(|line| format!("    {line}"))
            .collect::<Vec<_>>()
            .join("\n")
    )))
}

/// Context URIs are written verbatim into the vhost. Directory names are
/// tenant-controlled, so anything that could terminate a block or inject a
/// directive is refused instead of being escaped.
fn valid_context_dir(dir: &str) -> bool {
    dir.starts_with('/')
        && dir.ends_with('/')
        && dir.len() <= 255
        && dir.chars().all(|c| {
            !c.is_control() && !matches!(c, '{' | '}' | '"' | '\\' | '<' | '>' | '|' | ';')
        })
}

fn context_location(dir: &str) -> String {
    if dir == "/" {
        "$DOC_ROOT/".to_string()
    } else {
        format!("$DOC_ROOT{}", dir)
    }
}

/// Render the plan as native OpenLiteSpeed configuration.
pub fn render(plan: &SitePlan) -> Result<String, String> {
    if let Some(error) = plan
        .diagnostics
        .iter()
        .find(|item| item.severity == Severity::Error)
    {
        return Err(format!("{}:{}: {}", error.file, error.line, error.message));
    }

    let mut out = String::new();

    // Rewrites and redirects from the individual files, parent first.
    let mut rules = String::new();
    for config in &plan.partials {
        if config.rewrite_engine_explicit == Some(false) {
            continue;
        }
        for redirect in &config.redirects {
            let from = redirect.from.trim_end_matches('/');
            let target = sanitize(&redirect.to)?;
            let escaped = regex_escape(from);
            let pattern = if target.contains("$1") {
                format!("^{escaped}(?:/(.*))?$")
            } else {
                format!("^{escaped}(?:/.*)?$")
            };
            rules.push_str(&format!(
                "RewriteRule {pattern} {target} [R={},L]\n",
                redirect.code
            ));
        }
        for rule in &config.rewrites {
            for condition in &rule.conditions {
                let pattern = sanitize(&condition.pattern)?;
                let test = sanitize(&condition.test)?;
                if condition.flags.is_empty() {
                    rules.push_str(&format!("RewriteCond {test} {pattern}\n"));
                } else {
                    rules.push_str(&format!(
                        "RewriteCond {test} {pattern} [{}]\n",
                        condition.flags.join(",")
                    ));
                }
            }
            let pattern = sanitize(&rule.pattern)?;
            let substitution = sanitize(&rule.substitution)?;
            if rule.flags.is_empty() {
                rules.push_str(&format!("RewriteRule {pattern} {substitution}\n"));
            } else {
                rules.push_str(&format!(
                    "RewriteRule {pattern} {substitution} [{}]\n",
                    rule.flags.join(",")
                ));
            }
        }
    }
    if !rules.is_empty() {
        out.push_str("rewrite {\n  enable 1\n  rules <<<END_BPANEL_RULES\n");
        out.push_str("    RewriteEngine On\n");
        for line in rules.lines() {
            out.push_str(&format!("    {line}\n"));
        }
        out.push_str("  END_BPANEL_RULES\n}\n");
    }

    let root = plan
        .directories
        .iter()
        .find(|config| config.directory == "/");

    if let Some(root) = root {
        for document in &root.error_documents {
            let target = sanitize(&document.target)?;
            out.push_str(&format!(
                "errorPage {} {{\n  url {target}\n}}\n",
                document.code
            ));
        }
        if let Some(files) = &root.directory_index {
            let names = files
                .iter()
                .filter(|name| !name.is_empty() && !name.contains(['/', ' ', '\n']))
                .cloned()
                .collect::<Vec<_>>();
            if !names.is_empty() {
                out.push_str(&format!(
                    "index {{\n  useServer 0\n  indexFiles {}\n",
                    names.join(", ")
                ));
                if let Some(auto) = root.auto_index {
                    out.push_str(&format!("  autoIndex {}\n", if auto { 1 } else { 0 }));
                }
                out.push_str("}\n");
            }
        }
        if root.expires_active != Some(false)
            && (!root.expires_by_type.is_empty() || root.expires_default.is_some())
        {
            out.push_str("expires {\n  enableExpires 1\n");
            for entry in &root.expires_by_type {
                out.push_str(&format!(
                    "  expiresByType {}={}\n",
                    sanitize(&entry.mime)?,
                    sanitize(&entry.value)?
                ));
            }
            if let Some(default) = &root.expires_default {
                out.push_str(&format!("  expiresDefault {}\n", sanitize(default)?));
            }
            out.push_str("}\n");
        }
    }

    // Realms referenced by any directory context.
    let mut realm_names: Vec<(String, String)> = Vec::new();
    for config in &plan.directories {
        let Some(auth) = &config.auth else { continue };
        if auth.require.is_empty() {
            continue;
        }
        let Some(user_file) = &auth.user_file else {
            continue;
        };
        if realm_names.iter().any(|(file, _)| file == user_file) {
            continue;
        }
        let name = format!("bpanel_auth_{}", realm_names.len() + 1);
        realm_names.push((user_file.clone(), name));
    }
    for (user_file, name) in &realm_names {
        out.push_str(&format!(
            "realm {name} {{\n  userDB {{\n    location {}\n    maxCacheSize 100\n    cacheTimeout 60\n  }}\n",
            sanitize(user_file)?
        ));
        if let Some(group_file) = plan
            .directories
            .iter()
            .filter_map(|config| config.auth.as_ref())
            .find(|auth| auth.user_file.as_deref() == Some(user_file))
            .and_then(|auth| auth.group_file.as_ref())
        {
            out.push_str(&format!(
                "  groupDB {{\n    location {}\n    maxCacheSize 100\n    cacheTimeout 60\n  }}\n",
                sanitize(group_file)?
            ));
        }
        out.push_str("}\n");
    }

    // Directory contexts.
    for config in &plan.directories {
        if !valid_context_dir(&config.directory) {
            return Err(format!(
                "directory '{}' contains characters that cannot be used in a web-server context",
                config.directory
            ));
        }
        let mut body = String::new();
        if let Some(auth) = &config.auth {
            if !auth.require.is_empty() {
                let user_file = auth
                    .user_file
                    .as_deref()
                    .ok_or_else(|| "Require is set without AuthUserFile".to_string())?;
                let realm = realm_names
                    .iter()
                    .find(|(file, _)| file == user_file)
                    .map(|(_, name)| name.clone())
                    .ok_or_else(|| "authentication realm could not be resolved".to_string())?;
                if let Some(name) = &auth.name {
                    body.push_str(&format!("  authName {}\n", sanitize(name)?));
                }
                let required = auth
                    .require
                    .iter()
                    .map(|entry| sanitize(entry))
                    .collect::<Result<Vec<_>, _>>()?;
                body.push_str(&format!("  required {}\n", required.join(" ")));
                body.push_str(&format!("  realm {realm}\n"));
            }
        }
        let headers = render_header_lines(&config.headers)?;
        if !headers.is_empty() {
            body.push_str("  extraHeaders <<<END_BPANEL_HEADERS\n");
            for line in headers {
                body.push_str(&format!("    {line}\n"));
            }
            body.push_str("  END_BPANEL_HEADERS\n");
        }
        if let Some(block) = render_access_block(&config.access)? {
            body.push_str(&block);
        }
        if !config.php.is_empty() {
            body.push_str("  phpIniOverride {\n");
            for entry in &config.php {
                body.push_str(&format!(
                    "    php_admin_value {} {}\n",
                    sanitize(&entry.key)?,
                    sanitize(&entry.value)?
                ));
            }
            body.push_str("  }\n");
        }
        if body.is_empty() {
            continue;
        }
        out.push_str(&format!(
            "context {} {{\n  allowBrowse 1\n  location {}\n{body}}}\n",
            config.directory,
            context_location(&config.directory)
        ));
    }

    // AddType / AddEncoding / AddCharset as regex contexts.
    for config in &plan.directories {
        if !valid_context_dir(&config.directory) {
            return Err(format!(
                "directory '{}' contains characters that cannot be used in a web-server context",
                config.directory
            ));
        }
        let base = if config.directory == "/" {
            "^/.*".to_string()
        } else {
            format!("^/{}.*", regex_escape(config.directory.trim_matches('/')))
        };
        for mapping in &config.mime {
            let extension = regex_escape(mapping.extension.trim_start_matches('.'));
            if extension.is_empty() {
                continue;
            }
            let pattern = format!("{base}\\.{extension}$");
            let value = sanitize(&mapping.value)?;
            out.push_str(&format!(
                "context exp:{pattern} {{\n  allowBrowse 1\n  location $DOC_ROOT/$0\n"
            ));
            match mapping.directive.to_ascii_lowercase().as_str() {
                "addtype" => {
                    out.push_str("  extraHeaders <<<END_BPANEL_MIME\n");
                    out.push_str("    unset Content-Type\n");
                    out.push_str(&format!("    Content-Type: {value}\n"));
                    out.push_str("  END_BPANEL_MIME\n");
                }
                "addencoding" => {
                    out.push_str("  extraHeaders <<<END_BPANEL_MIME\n");
                    out.push_str("    unset Content-Encoding\n");
                    out.push_str(&format!("    Content-Encoding: {value}\n"));
                    out.push_str("  END_BPANEL_MIME\n");
                }
                _ => {
                    out.push_str(&format!("  # AddCharset {value} is approximated\n"));
                }
            }
            out.push_str("}\n");
        }
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: &str = "/home/alice";

    fn source(dir: &str, content: &str) -> SourceFile {
        SourceFile {
            path: format!("{HOME}/public_html{dir}.htaccess"),
            dir_uri: dir.to_string(),
            content: content.to_string(),
        }
    }

    fn root(content: &str) -> SourceFile {
        source("/", content)
    }

    fn compile_ok(files: &[SourceFile]) -> CompileOutput {
        let output = compile_with_home(files, HOME);
        assert!(
            output.config.is_some(),
            "expected a clean compile, got diagnostics: {:#?}",
            output.diagnostics
        );
        output
    }

    fn compile_err(files: &[SourceFile]) -> CompileOutput {
        let output = compile_with_home(files, HOME);
        assert!(output.config.is_none(), "expected compilation to fail");
        assert!(
            output.has_errors(),
            "expected at least one error diagnostic"
        );
        output
    }

    fn error_messages(output: &CompileOutput) -> Vec<String> {
        output
            .errors()
            .map(|d| d.message.to_ascii_lowercase())
            .collect()
    }

    #[test]
    fn wordpress_root_rules_are_prefixed_with_a_leading_slash() {
        let file = root(
            r#"# BEGIN WordPress
<IfModule mod_rewrite.c>
RewriteEngine On
RewriteBase /
RewriteRule ^index\.php$ - [L]
RewriteCond %{REQUEST_FILENAME} !-f
RewriteCond %{REQUEST_FILENAME} !-d
RewriteRule . /index.php [L]
</IfModule>
# END WordPress
"#,
        );
        let output = compile_ok(&[file]);
        let config = output.config.expect("config");

        assert!(config.rewrite_engine);
        assert_eq!(config.rewrite_base.as_deref(), Some("/"));
        assert_eq!(config.rewrites.len(), 2);

        let first = &config.rewrites[0];
        assert_eq!(first.pattern, "^/index\\.php$");
        assert_eq!(first.substitution, "-");
        assert_eq!(first.flags, vec!["L".to_string()]);

        let second = &config.rewrites[1];
        assert_eq!(second.pattern, "^/.*.");
        assert_eq!(second.substitution, "/index.php");
        assert_eq!(second.conditions.len(), 2);
        // `%{REQUEST_FILENAME}` tests are not path patterns and stay untouched.
        assert_eq!(second.conditions[0].pattern, "!-f");
        assert_eq!(second.conditions[1].pattern, "!-d");
    }

    #[test]
    fn subdirectory_rule_is_scoped_to_the_directory() {
        let file = source(
            "/blog/",
            r#"RewriteEngine On
RewriteBase /blog/
RewriteRule ^post/(.*)$ index.php?p=$1 [L,QSA]
"#,
        );
        let output = compile_ok(&[file]);
        let config = output.config.expect("config");

        assert_eq!(config.directory, "/blog/");
        let rule = &config.rewrites[0];
        assert_eq!(rule.pattern, "^/blog/post/(.*)$");
        assert_eq!(rule.substitution, "/blog/index.php?p=$1");
        assert_eq!(rule.flags, vec!["L".to_string(), "QSA".to_string()]);

        // Without RewriteBase the directory URI is used as the base.
        let plain = compile_ok(&[source(
            "/blog/",
            "RewriteEngine On\nRewriteRule ^post/(.*)$ index.php?p=$1 [L]\n",
        )]);
        let rule = &plain.config.expect("config").rewrites[0];
        assert_eq!(rule.substitution, "/blog/index.php?p=$1");
    }

    #[test]
    fn ifmodule_negation_skips_rules_and_positive_c_guard_keeps_them() {
        let negated = compile_ok(&[root(
            "<IfModule !mod_rewrite>\nRewriteRule ^x$ y [L]\n</IfModule>\n",
        )]);
        assert!(!negated.has_errors());
        let config = negated.config.expect("config");
        assert!(config.rewrites.is_empty());

        let positive = compile_ok(&[root(
            "<IfModule mod_rewrite.c>\nRewriteRule ^x$ y [L]\n</IfModule>\n",
        )]);
        let config = positive.config.expect("config");
        assert_eq!(config.rewrites.len(), 1);
        assert_eq!(config.rewrites[0].pattern, "^/x$");
    }

    #[test]
    fn files_match_deny_becomes_scoped_access_control() {
        let file = root(
            r#"<FilesMatch "^\.env$">
Require all denied
</FilesMatch>
"#,
        );
        let output = compile_ok(&[file]);
        let config = output.config.expect("config");

        let rule = config
            .access
            .iter()
            .find(|rule| rule.kind == AccessKind::RequireAllDenied)
            .expect("deny rule");
        assert_eq!(rule.scope, AccessScope::FilesMatch("^\\.env$".to_string()));
    }

    #[test]
    fn basic_auth_maps_to_realm_and_valid_user() {
        let file = root(
            "AuthType Basic\nAuthName \"Restricted area\"\nAuthUserFile /home/alice/.htpasswd\nRequire valid-user\n",
        );
        let output = compile_ok(&[file]);
        let config = output.config.expect("config");
        let auth = config.auth.expect("auth config");

        assert_eq!(auth.auth_type.as_deref(), Some("Basic"));
        assert_eq!(auth.name.as_deref(), Some("Restricted area"));
        assert_eq!(auth.user_file.as_deref(), Some("/home/alice/.htpasswd"));
        assert!(auth.require.iter().any(|entry| entry == "valid-user"));
        assert!(config
            .access
            .iter()
            .any(|rule| rule.kind == AccessKind::RequireValidUser));
    }

    #[test]
    fn auth_user_file_outside_the_home_is_an_error() {
        let file = root(
            "AuthType Basic\nAuthName \"Restricted\"\nAuthUserFile /etc/shadow\nRequire valid-user\n",
        );
        let output = compile_err(&[file]);
        assert!(error_messages(&output)
            .iter()
            .any(|message| message.contains("outside the account home")));
    }

    #[test]
    fn unconditional_header_is_accepted_but_crlf_is_rejected() {
        let file =
            root("Header set X-Frame-Options SAMEORIGIN always\nHeader unset X-Powered-By\n");
        let output = compile_ok(&[file]);
        let config = output.config.expect("config");
        let header = config.header("X-Frame-Options").expect("header");
        assert_eq!(header.action, HeaderAction::Set);
        assert_eq!(header.value.as_deref(), Some("SAMEORIGIN"));
        assert!(header.always);
        assert!(config
            .header("X-Powered-By")
            .is_some_and(|entry| entry.action == HeaderAction::Unset));

        let injected = root("Header set X-Test \"a\rb\"\n");
        let output = compile_err(&[injected]);
        assert!(error_messages(&output)
            .iter()
            .any(|message| message.contains("carriage return")));
    }

    #[test]
    fn proxy_rewrite_flag_is_rejected_as_ssrf() {
        let file = root("RewriteEngine On\nRewriteRule .* http://169.254.169.254/ [P]\n");
        let output = compile_err(&[file]);
        assert!(error_messages(&output)
            .iter()
            .any(|message| message.contains("proxy flag")));
    }

    #[test]
    fn handler_directives_are_rejected() {
        let output = compile_err(&[root("AddHandler application/x-httpd-php .php\n")]);
        assert!(error_messages(&output)
            .iter()
            .any(|message| message.contains("request handler")));
    }

    #[test]
    fn unknown_directive_is_an_error_with_file_and_line() {
        let output = compile_err(&[root("Options -Indexes\nFooBar on\n")]);
        let diagnostic = output
            .errors()
            .find(|d| d.message.to_ascii_lowercase().contains("unknown directive"))
            .expect("unknown directive diagnostic");
        assert_eq!(diagnostic.line, 2);
        assert!(diagnostic.file.ends_with("/.htaccess"));
    }

    #[test]
    fn child_directory_overrides_index_and_inherits_headers() {
        let parent = root("DirectoryIndex index.html\nHeader set X-Root yes\n");
        let child = source("/blog/", "DirectoryIndex index.php\n");
        let output = compile_ok(&[parent, child]);
        let config = output.config.expect("config");

        assert_eq!(config.directory, "/blog/");
        assert_eq!(config.directory_index, Some(vec!["index.php".to_string()]));
        assert_eq!(
            config.header("X-Root").and_then(|h| h.value.clone()),
            Some("yes".to_string())
        );
    }

    #[test]
    fn redirects_accept_only_local_or_http_targets() {
        let ok = compile_ok(&[root(
            "Redirect 301 /old /new\nRedirect permanent /away https://example.com/x\n",
        )]);
        let config = ok.config.expect("config");
        assert_eq!(config.redirects.len(), 2);
        assert_eq!(config.redirects[0].code, 301);

        let bad = compile_err(&[root("Redirect 302 /x javascript:alert(1)\n")]);
        assert!(error_messages(&bad)
            .iter()
            .any(|message| message.contains("must be a local path")));
    }

    #[test]
    fn php_value_paths_must_stay_inside_the_home() {
        let ok = compile_ok(&[root(
            "php_value auto_prepend_file /home/alice/bootstrap.php\nphp_flag display_errors Off\n",
        )]);
        let config = ok.config.expect("config");
        assert_eq!(
            config.php_value("auto_prepend_file"),
            Some("/home/alice/bootstrap.php")
        );
        assert_eq!(config.php_value("display_errors"), Some("0"));

        let bad = compile_err(&[root("php_value auto_prepend_file /etc/passwd\n")]);
        assert!(error_messages(&bad)
            .iter()
            .any(|message| message.contains("inside the account home")));
    }

    #[test]
    fn tokenizer_handles_bom_crlf_continuation_and_quotes() {
        let file = root(
            "\u{feff}DirectoryIndex \"index.html\" \\\r\n  index.php\r\nHeader set X-Quoted 'two words'\r\n",
        );
        let output = compile_ok(&[file]);
        let config = output.config.expect("config");
        assert_eq!(
            config.directory_index,
            Some(vec!["index.html".to_string(), "index.php".to_string()])
        );
        assert_eq!(
            config.header("X-Quoted").and_then(|h| h.value.clone()),
            Some("two words".to_string())
        );
    }

    #[test]
    fn structural_problems_are_reported() {
        let unclosed = root("<Files x>\nRequire all denied\n");
        let output = compile_err(&[unclosed]);
        assert!(error_messages(&output)
            .iter()
            .any(|message| message.contains("never closed")));

        let oversized = root(&"# pad\n".repeat(30_000));
        let output = compile_with_home(&[oversized], HOME);
        assert!(output.config.is_none());
        assert!(error_messages(&output)
            .iter()
            .any(|message| message.contains("byte limit")));
    }

    fn render_ok(files: &[SourceFile]) -> String {
        let plan = compile_site(files, HOME);
        render(&plan).unwrap_or_else(|err| panic!("render failed: {err}\n{:#?}", plan.diagnostics))
    }

    #[test]
    fn wordpress_rules_render_parent_first_without_autoload() {
        let root_file = root(
            r#"<IfModule mod_rewrite.c>
RewriteEngine On
RewriteBase /
RewriteRule ^index\.php$ - [L]
RewriteCond %{REQUEST_FILENAME} !-f
RewriteCond %{REQUEST_FILENAME} !-d
RewriteRule . /index.php [L]
</IfModule>
"#,
        );
        let blog = source(
            "/blog/",
            r#"RewriteEngine On
RewriteBase /blog/
RewriteRule ^post/(.*)$ index.php?p=$1 [L,QSA]
"#,
        );
        let rendered = render_ok(&[root_file, blog]);
        assert!(!rendered.contains("autoLoadHtaccess"));
        let root_rule = rendered
            .find("RewriteRule ^/index\\.php$")
            .expect("root rule");
        let blog_rule = rendered
            .find("RewriteRule ^/blog/post/(.*)$")
            .expect("blog rule");
        assert!(root_rule < blog_rule, "parent rules must render first");
        assert!(rendered.contains("RewriteRule ^/blog/post/(.*)$ /blog/index.php?p=$1 [L,QSA]"));
    }

    #[test]
    fn headers_render_with_unset_before_set() {
        let rendered = render_ok(&[root(
            "Header set X-Frame-Options SAMEORIGIN\nHeader unset X-Powered-By\n",
        )]);
        let unset = rendered.find("unset x-frame-options").expect("unset");
        let set = rendered.find("x-frame-options: SAMEORIGIN").expect("set");
        assert!(unset < set);
        assert!(rendered.contains("unset x-powered-by"));
        assert!(!rendered.contains("x-powered-by:"));
    }

    #[test]
    fn auth_renders_realm_and_unquoted_name() {
        let rendered = render_ok(&[root(
            "AuthType Basic\nAuthName \"Restricted area\"\nAuthUserFile /home/alice/.htpasswd\nRequire valid-user\n",
        )]);
        assert!(rendered.contains("realm bpanel_auth_1"));
        assert!(rendered.contains("location /home/alice/.htpasswd"));
        assert!(rendered.contains("required valid-user"));
        assert!(rendered.contains("authName Restricted area"));
        assert!(!rendered.contains("\"Restricted area\""));
    }

    #[test]
    fn access_rules_render_deny_and_allow_lists() {
        let rendered = render_ok(&[root("Require all denied\n")]);
        assert!(rendered.contains("accessControl"));
        assert!(rendered.contains("deny *"));

        let mixed = render_ok(&[root(
            "Order deny,allow\nDeny from all\nAllow from 10.0.0.0/8\n",
        )]);
        assert!(mixed.contains("allow 10.0.0.0/8"));
        assert!(mixed.contains("deny *"));
    }

    #[test]
    fn php_and_expires_render_native_values() {
        let rendered = render_ok(&[root(
            "php_value memory_limit 256M\nphp_flag engine off\nExpiresActive On\nExpiresByType text/css A2592000\n",
        )]);
        assert!(rendered.contains("php_admin_value memory_limit 256M"));
        assert!(rendered.contains("php_admin_value engine 0"));
        assert!(rendered.contains("expiresByType text/css=A2592000"));
    }

    #[test]
    fn error_document_and_index_are_vhost_level() {
        let rendered = render_ok(&[root(
            "ErrorDocument 404 /404.html\nDirectoryIndex home.php index.php\n",
        )]);
        assert!(rendered.contains("errorPage 404"));
        assert!(rendered.contains("url /404.html"));
        assert!(rendered.contains("indexFiles home.php, index.php"));
    }

    #[test]
    fn error_diagnostics_block_rendering() {
        let plan = compile_site(
            &[root("RewriteRule .* http://169.254.169.254/ [P]\n")],
            HOME,
        );
        let err = render(&plan).expect_err("must refuse");
        assert!(err.contains("proxy") || err.contains("not allowed"));
    }

    #[test]
    fn files_match_access_rules_are_refused() {
        let plan = compile_site(
            &[root(
                "<FilesMatch \"^\\.env$\">\nRequire all denied\n</FilesMatch>\n",
            )],
            HOME,
        );
        let err = render(&plan).expect_err("must refuse");
        assert!(err.contains("FilesMatch"));
    }

    #[test]
    fn rendered_output_is_clean() {
        let rendered = render_ok(&[root("Header set X-Test ok\nRequire all granted\n")]);
        assert!(!rendered.contains('\r'));
        assert!(!rendered.contains("\n\n\n"));
    }

    #[test]
    fn directory_names_cannot_inject_context_syntax() {
        let evil = SourceFile {
            path: "/home/alice/public_html/x}/.htaccess".into(),
            dir_uri: "/x}/".into(),
            content: "Require all denied\n".into(),
        };
        let plan = compile_site(&[evil], HOME);
        let err = render(&plan).expect_err("must refuse");
        assert!(err.contains("cannot be used"));
    }

    #[test]
    fn normal_directories_still_render() {
        let plan = compile_site(&[source("/blog/", "Header set X-Test ok\n")], HOME);
        let rendered = render(&plan).expect("render");
        assert!(rendered.contains("context /blog/ {"));
    }
}
