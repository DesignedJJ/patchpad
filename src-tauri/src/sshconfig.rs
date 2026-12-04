//! A small reader for ~/.ssh/config.
//!
//! It follows OpenSSH's rules for the parts Patchpad needs: the first value
//! found for a keyword wins, `Host` patterns may use `*`, `?` and `!`,
//! `IdentityFile` lines add up, and `Include` pulls in other files.
//! `Match` blocks are skipped, since evaluating them needs a real ssh.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
struct Block {
    patterns: Vec<String>, // empty = applies to every host (top of file)
    skip: bool,            // a Match block we can't evaluate
    entries: Vec<(String, String)>,
}

#[derive(Debug, Clone, Default)]
pub struct SshConfig {
    blocks: Vec<Block>,
}

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct HostInfo {
    pub alias: String,
    pub hostname: String,
    pub user: Option<String>,
    pub port: u16,
    pub identity_files: Vec<PathBuf>,
    pub identities_only: bool,
    pub proxy: Option<String>,
}

fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"))
}

pub fn default_config_path() -> PathBuf {
    home().join(".ssh").join("config")
}

/// Shell-style match for `*` and `?`.
pub fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star, mut mark) = (None, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi].eq_ignore_ascii_case(&t[ti])) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            mark = ti;
            pi += 1;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ti = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

fn host_matches(patterns: &[String], alias: &str) -> bool {
    let mut hit = false;
    for p in patterns {
        if let Some(neg) = p.strip_prefix('!') {
            if glob_match(neg, alias) {
                return false;
            }
        } else if glob_match(p, alias) {
            hit = true;
        }
    }
    hit
}

/// Split a config line into its keyword and arguments, honouring quotes.
fn split_line(line: &str) -> Option<(String, Vec<String>)> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    // keyword ends at the first space, tab or '='
    let idx = line.find(|c: char| c.is_whitespace() || c == '=')?;
    let key = line[..idx].to_ascii_lowercase();
    let mut rest = line[idx..].trim_start();
    if let Some(r) = rest.strip_prefix('=') {
        rest = r.trim_start();
    }
    let mut args = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut have = false;
    for c in rest.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                have = true;
            }
            c if c.is_whitespace() && !quoted => {
                if have {
                    args.push(std::mem::take(&mut cur));
                    have = false;
                }
            }
            '#' if !quoted && !have => break,
            c => {
                cur.push(c);
                have = true;
            }
        }
    }
    if have {
        args.push(cur);
    }
    Some((key, args))
}

fn expand_tilde(p: &str) -> PathBuf {
    if p == "~" {
        home()
    } else if let Some(r) = p.strip_prefix("~/") {
        home().join(r)
    } else {
        PathBuf::from(p)
    }
}

/// Expand an Include argument: relative paths are under ~/.ssh, and a `*`
/// in the last part of the path matches files in that folder.
fn include_paths(arg: &str, base: &Path) -> Vec<PathBuf> {
    let p = expand_tilde(arg);
    let p = if p.is_absolute() { p } else { base.join(p) };
    let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    if !name.contains('*') && !name.contains('?') {
        return vec![p];
    }
    let dir = p.parent().map(Path::to_path_buf).unwrap_or_default();
    let mut out: Vec<PathBuf> = fs::read_dir(&dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter(|e| glob_match(&name, &e.file_name().to_string_lossy()))
                .map(|e| e.path())
                .collect()
        })
        .unwrap_or_default();
    out.sort();
    out
}

impl SshConfig {
    pub fn load_default() -> SshConfig {
        let path = default_config_path();
        match fs::read_to_string(&path) {
            Ok(text) => SshConfig::parse_with_includes(&text, &home().join(".ssh")),
            Err(_) => SshConfig::default(),
        }
    }

    pub fn parse(text: &str) -> SshConfig {
        SshConfig::parse_with_includes(text, &home().join(".ssh"))
    }

    fn parse_with_includes(text: &str, base: &Path) -> SshConfig {
        let mut cfg = SshConfig { blocks: vec![Block { patterns: vec![], skip: false, entries: vec![] }] };
        let mut seen = HashSet::new();
        cfg.read_into(text, base, 0, &mut seen);
        cfg
    }

    fn read_into(&mut self, text: &str, base: &Path, depth: usize, seen: &mut HashSet<PathBuf>) {
        for raw in text.lines() {
            let Some((key, args)) = split_line(raw) else { continue };
            match key.as_str() {
                "host" => self.blocks.push(Block { patterns: args, skip: false, entries: vec![] }),
                "match" => {
                    // "Match all" applies everywhere; anything else we can't evaluate.
                    let all = args.len() == 1 && args[0].eq_ignore_ascii_case("all");
                    self.blocks.push(Block { patterns: vec!["*".into()], skip: !all, entries: vec![] })
                }
                "include" if depth < 8 => {
                    for a in &args {
                        for p in include_paths(a, base) {
                            if seen.insert(p.clone()) {
                                if let Ok(t) = fs::read_to_string(&p) {
                                    // Included files keep the current block context,
                                    // as OpenSSH does.
                                    self.read_into(&t, base, depth + 1, seen);
                                }
                            }
                        }
                    }
                }
                _ => {
                    if let Some(b) = self.blocks.last_mut() {
                        b.entries.push((key, args.join(" ")));
                    }
                }
            }
        }
    }

    /// Concrete host aliases, in file order (no wildcards or negations).
    pub fn aliases(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for b in &self.blocks {
            if b.skip {
                continue;
            }
            for p in &b.patterns {
                if p.contains('*') || p.contains('?') || p.starts_with('!') {
                    continue;
                }
                if !out.iter().any(|a| a == p) {
                    out.push(p.clone());
                }
            }
        }
        out
    }

    fn values(&self, alias: &str, key: &str) -> Vec<String> {
        let mut out = Vec::new();
        for b in &self.blocks {
            if b.skip {
                continue;
            }
            let applies = b.patterns.is_empty() || host_matches(&b.patterns, alias);
            if !applies {
                continue;
            }
            for (k, v) in &b.entries {
                if k == key {
                    out.push(v.clone());
                }
            }
        }
        out
    }

    fn first(&self, alias: &str, key: &str) -> Option<String> {
        self.values(alias, key).into_iter().next()
    }

    pub fn resolve(&self, alias: &str) -> HostInfo {
        let user = self.first(alias, "user");
        let local_user = std::env::var("USER").unwrap_or_default();
        let hostname_raw = self.first(alias, "hostname").unwrap_or_else(|| alias.to_string());
        let hostname = expand_tokens(&hostname_raw, alias, user.as_deref(), &local_user);
        let port = self.first(alias, "port").and_then(|p| p.parse().ok()).unwrap_or(22);
        let identity_files = self
            .values(alias, "identityfile")
            .into_iter()
            .filter(|v| !v.eq_ignore_ascii_case("none"))
            .map(|v| expand_tilde(&expand_tokens(&v, alias, user.as_deref(), &local_user)))
            .collect();
        let identities_only = self
            .first(alias, "identitiesonly")
            .map(|v| v.eq_ignore_ascii_case("yes"))
            .unwrap_or(false);
        let proxy = self
            .first(alias, "proxyjump")
            .filter(|v| !v.eq_ignore_ascii_case("none"))
            .map(|v| format!("ProxyJump {v}"))
            .or_else(|| {
                self.first(alias, "proxycommand")
                    .filter(|v| !v.eq_ignore_ascii_case("none"))
                    .map(|v| format!("ProxyCommand {v}"))
            });
        HostInfo { alias: alias.to_string(), hostname, user, port, identity_files, identities_only, proxy }
    }
}

fn expand_tokens(s: &str, alias: &str, user: Option<&str>, local_user: &str) -> String {
    let mut out = String::new();
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '%' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('%') => out.push('%'),
            Some('h') | Some('n') => out.push_str(alias),
            Some('r') => out.push_str(user.unwrap_or(local_user)),
            Some('u') => out.push_str(local_user),
            Some('d') => out.push_str(&home().to_string_lossy()),
            Some(o) => {
                out.push('%');
                out.push(o);
            }
            None => out.push('%'),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"
# made-up hosts for tests
Host *
    ServerAliveInterval 30

Host web-prod prod-db
    HostName 203.0.113.10
    User deploy
    Port 2201
    IdentityFile ~/.ssh/id_ed25519_work

Host lab-*
    User admin

Host lab-switch
    HostName=192.0.2.5

Host jumpbox !nothing
    HostName %h.example.net
    ProxyJump bastion.example.net

Match host something exec "true"
    User ignored

Host *
    User fallback
    IdentityFile ~/.ssh/id_rsa
"#;

    #[test]
    fn lists_concrete_aliases() {
        let c = SshConfig::parse(SAMPLE);
        assert_eq!(c.aliases(), vec!["web-prod", "prod-db", "lab-switch", "jumpbox"]);
    }

    #[test]
    fn first_value_wins_and_identity_files_add_up() {
        let c = SshConfig::parse(SAMPLE);
        let h = c.resolve("web-prod");
        assert_eq!(h.hostname, "203.0.113.10");
        assert_eq!(h.user.as_deref(), Some("deploy"));
        assert_eq!(h.port, 2201);
        assert_eq!(h.identity_files.len(), 2);
        assert!(h.identity_files[0].ends_with(".ssh/id_ed25519_work"));
        assert!(h.proxy.is_none());
    }

    #[test]
    fn wildcard_blocks_and_equals_syntax() {
        let c = SshConfig::parse(SAMPLE);
        let h = c.resolve("lab-switch");
        assert_eq!(h.hostname, "192.0.2.5");
        assert_eq!(h.user.as_deref(), Some("admin"));
        assert_eq!(h.port, 22);
    }

    #[test]
    fn tokens_and_proxy() {
        let c = SshConfig::parse(SAMPLE);
        let h = c.resolve("jumpbox");
        assert_eq!(h.hostname, "jumpbox.example.net");
        assert_eq!(h.user.as_deref(), Some("fallback"));
        assert_eq!(h.proxy.as_deref(), Some("ProxyJump bastion.example.net"));
    }

    #[test]
    fn unknown_alias_uses_itself_as_hostname() {
        let c = SshConfig::parse(SAMPLE);
        let h = c.resolve("198.51.100.7");
        assert_eq!(h.hostname, "198.51.100.7");
    }

    #[test]
    fn glob() {
        assert!(glob_match("lab-*", "lab-switch"));
        assert!(glob_match("web-?", "web-1"));
        assert!(!glob_match("web-?", "web-12"));
        assert!(glob_match("*", ""));
    }

    #[test]
    fn quoted_args_and_comments() {
        let c = SshConfig::parse("Host q\n  IdentityFile \"~/.ssh/my key\" # comment\n");
        let h = c.resolve("q");
        assert!(h.identity_files[0].ends_with(".ssh/my key"));
    }
}
