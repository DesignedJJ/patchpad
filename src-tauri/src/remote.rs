//! SFTP over SSH for hosts in ~/.ssh/config.
//!
//! Keys come from ssh-agent first, then from the IdentityFile entries and the
//! usual default key files. Patchpad never asks for or stores a password.
//! Host keys are checked against known_hosts; an unknown host must be
//! confirmed by the user once, and a changed key is refused.

use crate::sshconfig::{HostInfo, SshConfig};
use base64::Engine;
use serde::Serialize;
use sha2::{Digest, Sha256};
use ssh2::{CheckResult, FileStat, HostKeyType, KnownHostFileKind, OpenFlags, OpenType, Session, Sftp};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RemoteError {
    /// Host key not in known_hosts. The user can accept this fingerprint.
    UnknownHost { host: String, fingerprint: String, key_type: String },
    /// Host key differs from known_hosts. Never accepted from the app.
    HostKeyChanged { host: String, fingerprint: String },
    AuthFailed { message: String },
    Unsupported { message: String },
    Conflict { message: String, mtime: Option<u64>, size: Option<u64> },
    NotFound { message: String },
    PermissionDenied { message: String },
    TooLarge { message: String },
    NotText { message: String },
    Network { message: String },
    Other { message: String },
}

impl std::fmt::Display for RemoteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", serde_json::to_string(self).unwrap_or_default())
    }
}

fn other(e: impl std::fmt::Display) -> RemoteError {
    RemoteError::Other { message: e.to_string() }
}

/// Map an ssh2 error from an SFTP call to something the UI can explain.
fn sftp_err(e: ssh2::Error, what: &str) -> RemoteError {
    match e.code() {
        ssh2::ErrorCode::SFTP(2) => RemoteError::NotFound { message: format!("{what}: no such file") },
        ssh2::ErrorCode::SFTP(3) => RemoteError::PermissionDenied { message: format!("{what}: permission denied") },
        ssh2::ErrorCode::Session(_) => RemoteError::Network { message: format!("{what}: {}", e.message()) },
        _ => RemoteError::Other { message: format!("{what}: {}", e.message()) },
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RemoteFile {
    pub path: String,
    pub text: String,
    pub mtime: u64,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Saved {
    pub path: String,
    pub mtime: u64,
    pub size: u64,
    pub atomic: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Connected {
    pub alias: String,
    pub user: String,
    pub hostname: String,
    pub home: String,
    pub auth: String,
}

pub struct Conn {
    sess: Session,
    sftp: Sftp,
}

#[derive(Default)]
pub struct Remote {
    conns: Mutex<HashMap<String, Arc<Mutex<Conn>>>>,
    /// Overrides used by tests: config text and known_hosts path.
    pub config_override: Mutex<Option<String>>,
    pub known_hosts_override: Mutex<Option<PathBuf>>,
}

pub fn fingerprint(key: &[u8]) -> String {
    let d = Sha256::digest(key);
    format!("SHA256:{}", base64::engine::general_purpose::STANDARD_NO_PAD.encode(d))
}

fn key_type_name(t: HostKeyType) -> &'static str {
    match t {
        HostKeyType::Rsa => "ssh-rsa",
        HostKeyType::Dss => "ssh-dss",
        HostKeyType::Ecdsa256 => "ecdsa-sha2-nistp256",
        HostKeyType::Ecdsa384 => "ecdsa-sha2-nistp384",
        HostKeyType::Ecdsa521 => "ecdsa-sha2-nistp521",
        HostKeyType::Ed25519 => "ssh-ed25519",
        _ => "unknown",
    }
}

fn known_hosts_name(host: &str, port: u16) -> String {
    if port == 22 {
        host.to_string()
    } else {
        format!("[{host}]:{port}")
    }
}

fn shell_quote_simple(p: &str) -> Option<String> {
    // Single quotes work the same in sh, bash, zsh and fish as long as the
    // text holds no single quote or backslash, so we only take that route.
    if p.contains('\'') || p.contains('\\') || p.contains('\n') {
        None
    } else {
        Some(format!("'{p}'"))
    }
}

impl Remote {
    fn config(&self) -> SshConfig {
        match self.config_override.lock().unwrap().clone() {
            Some(t) => SshConfig::parse(&t),
            None => SshConfig::load_default(),
        }
    }

    fn known_hosts_path(&self) -> PathBuf {
        self.known_hosts_override
            .lock()
            .unwrap()
            .clone()
            .unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join(".ssh").join("known_hosts"))
    }

    pub fn hosts(&self) -> Vec<HostInfo> {
        let c = self.config();
        c.aliases().iter().map(|a| c.resolve(a)).collect()
    }

    pub fn is_connected(&self, alias: &str) -> bool {
        self.conns.lock().unwrap().contains_key(alias)
    }

    pub fn disconnect(&self, alias: &str) {
        if let Some(c) = self.conns.lock().unwrap().remove(alias) {
            if let Ok(c) = c.lock() {
                let _ = c.sess.disconnect(None, "bye", None);
            }
        }
    }

    /// Connect, or reuse a live connection. `accept` is a fingerprint the
    /// user has confirmed for a host that is not yet in known_hosts.
    pub fn connect(&self, alias: &str, accept: Option<&str>) -> Result<Connected, RemoteError> {
        let info = self.config().resolve(alias);
        if let Some(p) = &info.proxy {
            return Err(RemoteError::Unsupported {
                message: format!("{alias} uses {p}, which Patchpad can't follow yet. Add a direct Host entry to reach it."),
            });
        }
        let user = info
            .user
            .clone()
            .or_else(|| std::env::var("USER").ok())
            .unwrap_or_else(|| "root".into());

        let addrs: Vec<_> = (info.hostname.as_str(), info.port)
            .to_socket_addrs()
            .map_err(|e| RemoteError::Network { message: format!("Can't resolve {}: {e}", info.hostname) })?
            .collect();
        let mut last = None;
        let mut tcp = None;
        for a in addrs {
            match TcpStream::connect_timeout(&a, Duration::from_secs(8)) {
                Ok(s) => {
                    tcp = Some(s);
                    break;
                }
                Err(e) => last = Some(e),
            }
        }
        let tcp = tcp.ok_or_else(|| RemoteError::Network {
            message: format!(
                "{} did not answer on port {}{}",
                info.hostname,
                info.port,
                last.map(|e| format!(" ({e})")).unwrap_or_default()
            ),
        })?;

        let mut sess = Session::new().map_err(other)?;
        sess.set_tcp_stream(tcp);
        sess.set_timeout(20_000);
        sess.handshake().map_err(|e| RemoteError::Network { message: format!("SSH handshake failed: {}", e.message()) })?;

        self.check_host_key(&sess, &info, accept)?;
        let auth = self.authenticate(&sess, &info, &user)?;

        sess.set_keepalive(true, 30);
        let sftp = sess.sftp().map_err(|e| RemoteError::Unsupported {
            message: format!("The server refused SFTP: {}", e.message()),
        })?;
        let home = sftp.realpath(Path::new(".")).map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|_| "/".into());

        self.conns.lock().unwrap().insert(alias.to_string(), Arc::new(Mutex::new(Conn { sess, sftp })));
        Ok(Connected { alias: alias.into(), user, hostname: info.hostname, home, auth })
    }

    fn check_host_key(&self, sess: &Session, info: &HostInfo, accept: Option<&str>) -> Result<(), RemoteError> {
        let (key, ktype) = sess.host_key().ok_or_else(|| other("Server sent no host key"))?;
        let fp = fingerprint(key);
        let mut kh = sess.known_hosts().map_err(other)?;
        let path = self.known_hosts_path();
        let _ = kh.read_file(&path, KnownHostFileKind::OpenSSH);
        let _ = kh.read_file(Path::new("/etc/ssh/ssh_known_hosts"), KnownHostFileKind::OpenSSH);
        match kh.check_port(&info.hostname, info.port, key) {
            CheckResult::Match => Ok(()),
            CheckResult::Mismatch => Err(RemoteError::HostKeyChanged { host: info.hostname.clone(), fingerprint: fp }),
            CheckResult::NotFound | CheckResult::Failure => {
                if accept == Some(fp.as_str()) {
                    let line = format!(
                        "{} {} {}\n",
                        known_hosts_name(&info.hostname, info.port),
                        key_type_name(ktype),
                        base64::engine::general_purpose::STANDARD.encode(key)
                    );
                    if let Some(dir) = path.parent() {
                        let _ = std::fs::create_dir_all(dir);
                    }
                    // Append, so we never rewrite lines we didn't parse.
                    let mut f = std::fs::OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(&path)
                        .map_err(|e| other(format!("Can't write {}: {e}", path.display())))?;
                    f.write_all(line.as_bytes()).map_err(other)?;
                    Ok(())
                } else {
                    Err(RemoteError::UnknownHost {
                        host: known_hosts_name(&info.hostname, info.port),
                        fingerprint: fp,
                        key_type: key_type_name(ktype).into(),
                    })
                }
            }
        }
    }

    fn authenticate(&self, sess: &Session, info: &HostInfo, user: &str) -> Result<String, RemoteError> {
        let mut notes: Vec<String> = Vec::new();

        if !info.identities_only || info.identity_files.is_empty() {
            if let Ok(mut agent) = sess.agent() {
                if agent.connect().is_ok() && agent.list_identities().is_ok() {
                    if let Ok(ids) = agent.identities() {
                        if ids.is_empty() {
                            notes.push("ssh-agent holds no keys".into());
                        }
                        for id in ids {
                            if agent.userauth(user, &id).is_ok() && sess.authenticated() {
                                let _ = agent.disconnect();
                                return Ok(format!("ssh-agent ({})", id.comment()));
                            }
                        }
                    }
                    let _ = agent.disconnect();
                } else {
                    notes.push("no ssh-agent running".into());
                }
            }
        }

        let mut files: Vec<PathBuf> = info.identity_files.clone();
        if files.is_empty() {
            let ssh = dirs::home_dir().unwrap_or_default().join(".ssh");
            for n in ["id_ed25519", "id_ecdsa", "id_rsa"] {
                files.push(ssh.join(n));
            }
        }
        for f in files {
            if !f.exists() {
                continue;
            }
            let text = std::fs::read_to_string(&f).unwrap_or_default();
            let pubkey = {
                let p = PathBuf::from(format!("{}.pub", f.display()));
                if p.exists() {
                    Some(p)
                } else {
                    None
                }
            };
            match sess.userauth_pubkey_file(user, pubkey.as_deref(), &f, None) {
                Ok(()) if sess.authenticated() => return Ok(format!("key {}", f.display())),
                _ => {
                    if text.contains("ENCRYPTED") || is_encrypted_openssh_key(&text) {
                        notes.push(format!("{} has a passphrase; add it with ssh-add", f.display()));
                    } else {
                        notes.push(format!("{} was not accepted", f.display()));
                    }
                }
            }
        }
        Err(RemoteError::AuthFailed {
            message: format!(
                "No key was accepted for {user}@{}. {}",
                info.hostname,
                if notes.is_empty() { "No keys found in ssh-agent or ~/.ssh.".to_string() } else { notes.join("; ") + "." }
            ),
        })
    }

    fn conn(&self, alias: &str) -> Result<Arc<Mutex<Conn>>, RemoteError> {
        if let Some(c) = self.conns.lock().unwrap().get(alias) {
            return Ok(c.clone());
        }
        self.connect(alias, None)?;
        self.conns.lock().unwrap().get(alias).cloned().ok_or_else(|| other("not connected"))
    }

    /// Run `f` on the connection; if the link dropped, reconnect once and retry.
    fn with<T>(&self, alias: &str, f: impl Fn(&Conn) -> Result<T, RemoteError>) -> Result<T, RemoteError> {
        let c = self.conn(alias)?;
        let r = {
            let g = c.lock().unwrap();
            f(&g)
        };
        match r {
            Err(RemoteError::Network { .. }) => {
                self.conns.lock().unwrap().remove(alias);
                let c = self.conn(alias)?;
                let g = c.lock().unwrap();
                f(&g)
            }
            other => other,
        }
    }

    pub fn list(&self, alias: &str, dir: &str) -> Result<Vec<Entry>, RemoteError> {
        self.with(alias, |c| {
            let items = c.sftp.readdir(Path::new(dir)).map_err(|e| sftp_err(e, dir))?;
            let mut out: Vec<Entry> = items
                .into_iter()
                .filter_map(|(p, st)| {
                    let name = p.file_name()?.to_string_lossy().to_string();
                    if name == "." || name == ".." {
                        return None;
                    }
                    let is_link = st.file_type().is_symlink();
                    let st2 = if is_link { c.sftp.stat(&p).ok() } else { None };
                    let st = st2.as_ref().unwrap_or(&st);
                    Some(Entry {
                        name,
                        path: p.to_string_lossy().to_string(),
                        is_dir: st.is_dir(),
                        size: st.size.unwrap_or(0),
                        mtime: st.mtime.unwrap_or(0),
                    })
                })
                .collect();
            out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
            Ok(out)
        })
    }

    pub fn read(&self, alias: &str, path: &str) -> Result<RemoteFile, RemoteError> {
        self.with(alias, |c| {
            let p = Path::new(path);
            let st = c.sftp.stat(p).map_err(|e| sftp_err(e, path))?;
            if st.is_dir() {
                return Err(RemoteError::Other { message: format!("{path} is a folder") });
            }
            let size = st.size.unwrap_or(0);
            if size > MAX_FILE_BYTES {
                return Err(RemoteError::TooLarge { message: format!("{path} is {} MB; Patchpad opens files up to 10 MB", size / 1_048_576) });
            }
            let mut f = c.sftp.open(p).map_err(|e| sftp_err(e, path))?;
            let mut buf = Vec::with_capacity(size as usize);
            f.read_to_end(&mut buf).map_err(|e| RemoteError::Network { message: format!("Reading {path}: {e}") })?;
            let text = decode_text(buf).map_err(|m| RemoteError::NotText { message: format!("{path}: {m}") })?;
            Ok(RemoteFile { path: path.into(), text, mtime: st.mtime.unwrap_or(0), size })
        })
    }

    /// Save `text` to `path`. When `expect` is given (mtime, size from when
    /// the file was opened), a file changed on the server since then is a
    /// conflict unless `force` is set.
    ///
    /// The new content goes to a temp file next to the target first, takes the
    /// old file's permissions, and then replaces it, so a dropped connection
    /// never leaves a half-written file behind.
    pub fn write(&self, alias: &str, path: &str, text: &str, expect: Option<(u64, u64)>, force: bool) -> Result<Saved, RemoteError> {
        let c = self.conn(alias)?;
        let g = c.lock().unwrap();
        let sftp = &g.sftp;

        let want = Path::new(path);
        // Follow a symlink so we replace the file it points to, not the link.
        let (target, existing) = match sftp.stat(want) {
            Ok(st) => (sftp.realpath(want).unwrap_or_else(|_| want.to_path_buf()), Some(st)),
            Err(e) if matches!(e.code(), ssh2::ErrorCode::SFTP(2)) => (want.to_path_buf(), None),
            Err(e) => return Err(sftp_err(e, path)),
        };
        if let Some(st) = &existing {
            if st.is_dir() {
                return Err(RemoteError::Other { message: format!("{path} is a folder") });
            }
            if let Some((mt, sz)) = expect {
                let (cur_mt, cur_sz) = (st.mtime.unwrap_or(0), st.size.unwrap_or(0));
                if !force && (cur_mt != mt || cur_sz != sz) {
                    return Err(RemoteError::Conflict {
                        message: format!("{path} changed on the server since you opened it"),
                        mtime: st.mtime,
                        size: st.size,
                    });
                }
            }
        } else if expect.is_some() && !force {
            return Err(RemoteError::Conflict { message: format!("{path} was deleted on the server since you opened it"), mtime: None, size: None });
        }

        let dir = target.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("/"));
        let name = target.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "file".into());
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let tmp = dir.join(format!(".{name}.patchpad-{stamp}.tmp"));
        let mode = existing.as_ref().and_then(|s| s.perm).map(|p| p & 0o7777).unwrap_or(0o644);

        // 1. write the temp file
        {
            let mut f = sftp
                .open_mode(&tmp, OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUSIVE, mode as i32, OpenType::File)
                .map_err(|e| match e.code() {
                    ssh2::ErrorCode::SFTP(3) => RemoteError::PermissionDenied {
                        message: format!("Can't write in {} as this user. Patchpad saves without sudo for now.", dir.display()),
                    },
                    _ => sftp_err(e, &tmp.to_string_lossy()),
                })?;
            if let Err(e) = f.write_all(text.as_bytes()) {
                drop(f);
                let _ = sftp.unlink(&tmp);
                return Err(RemoteError::Network { message: format!("Upload stopped partway, the server file is unchanged: {e}") });
            }
            let _ = f.fsync();
        }
        let cleanup = |e: RemoteError| {
            let _ = sftp.unlink(&tmp);
            e
        };
        // 2. carry over permissions and, where allowed, owner
        if let Some(st) = &existing {
            let _ = sftp.setstat(&tmp, FileStat { size: None, uid: None, gid: None, perm: Some(mode), atime: None, mtime: None });
            if st.uid.is_some() && st.gid.is_some() {
                let _ = sftp.setstat(&tmp, FileStat { size: None, uid: st.uid, gid: st.gid, perm: None, atime: None, mtime: None });
            }
        }
        // 3. swap it in
        let mut atomic = true;
        if existing.is_none() {
            sftp.rename(&tmp, &target, None).map_err(|e| cleanup(sftp_err(e, path)))?;
        } else {
            let done = Self::exec_mv(&g.sess, &tmp, &target);
            if !done {
                // SFTP v3 rename won't replace a file, so move the old one aside,
                // move the new one in, then remove the old one.
                atomic = false;
                let bak = dir.join(format!(".{name}.patchpad-{stamp}.bak"));
                sftp.rename(&target, &bak, None).map_err(|e| cleanup(sftp_err(e, path)))?;
                if let Err(e) = sftp.rename(&tmp, &target, None) {
                    let _ = sftp.rename(&bak, &target, None);
                    return Err(cleanup(sftp_err(e, path)));
                }
                let _ = sftp.unlink(&bak);
            }
        }
        let st = sftp.stat(&target).map_err(|e| sftp_err(e, path))?;
        if st.size.unwrap_or(0) != text.len() as u64 {
            return Err(other(format!("Saved size on the server ({}) doesn't match ({})", st.size.unwrap_or(0), text.len())));
        }
        Ok(Saved { path: path.into(), mtime: st.mtime.unwrap_or(0), size: st.size.unwrap_or(0), atomic })
    }

    /// Atomic replace with the server's own `mv`, when the account may run
    /// commands. Returns false if that route isn't available.
    fn exec_mv(sess: &Session, tmp: &Path, target: &Path) -> bool {
        let (Some(a), Some(b)) = (shell_quote_simple(&tmp.to_string_lossy()), shell_quote_simple(&target.to_string_lossy())) else {
            return false;
        };
        let Ok(mut ch) = sess.channel_session() else { return false };
        if ch.exec(&format!("mv -f -- {a} {b}")).is_err() {
            return false;
        }
        let mut sink = String::new();
        let _ = ch.read_to_string(&mut sink);
        let _ = ch.wait_close();
        matches!(ch.exit_status(), Ok(0))
    }
}

fn is_encrypted_openssh_key(text: &str) -> bool {
    // OpenSSH-format keys name their cipher in the base64 body; "none" means no passphrase.
    if !text.contains("BEGIN OPENSSH PRIVATE KEY") {
        return false;
    }
    let body: String = text.lines().filter(|l| !l.starts_with("-----")).collect();
    match base64::engine::general_purpose::STANDARD.decode(body.trim()) {
        Ok(bytes) => {
            // "openssh-key-v1\0" then a length-prefixed cipher name
            let off = 15;
            if bytes.len() < off + 4 {
                return false;
            }
            let n = u32::from_be_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]]) as usize;
            bytes.get(off + 4..off + 4 + n).map(|c| c != b"none").unwrap_or(false)
        }
        Err(_) => false,
    }
}

/// Accept UTF-8 (with or without a BOM). Anything with NUL bytes or invalid
/// UTF-8 is treated as binary and refused, so we never mangle it on save.
pub fn decode_text(mut buf: Vec<u8>) -> Result<String, String> {
    if buf.starts_with(&[0xEF, 0xBB, 0xBF]) {
        buf.drain(..3);
    }
    if buf.iter().take(8192).any(|&b| b == 0) {
        return Err("looks like a binary file".into());
    }
    String::from_utf8(buf).map_err(|_| "is not UTF-8 text".into())
}
