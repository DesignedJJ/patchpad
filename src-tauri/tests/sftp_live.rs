//! Live SFTP tests against a throwaway local sshd.
//!
//! Run with scripts/test-sftp.sh, which starts sshd on 127.0.0.1:2222 with
//! made-up users and keys and sets PATCHPAD_SSH_TEST. Skipped otherwise.

use patchpad_lib::remote::{Remote, RemoteError};
use std::fs;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::PathBuf;

fn env() -> Option<(PathBuf, PathBuf)> {
    let dir = PathBuf::from(std::env::var("PATCHPAD_SSH_TEST").ok()?);
    Some((dir.join("id_test"), dir.join("id_locked")))
}

fn remote(config: &str, kh: &std::path::Path) -> Remote {
    let r = Remote::default();
    *r.config_override.lock().unwrap() = Some(config.to_string());
    *r.known_hosts_override.lock().unwrap() = Some(kh.to_path_buf());
    r
}

fn cfg(key: &std::path::Path) -> String {
    format!(
        "Host lab-box\n  HostName 127.0.0.1\n  Port 2222\n  User pptest\n  IdentityFile {k}\n  IdentitiesOnly yes\n\
         Host sftp-only\n  HostName 127.0.0.1\n  Port 2222\n  User ppsftp\n  IdentityFile {k}\n  IdentitiesOnly yes\n\
         Host behind-jump\n  HostName 192.0.2.9\n  ProxyJump bastion.example.net\n",
        k = key.display()
    )
}

#[test]
fn sftp_end_to_end() {
    let Some((key, _)) = env() else { return };
    let tmp = tempfile::tempdir().unwrap();
    let kh = tmp.path().join("known_hosts");
    let r = remote(&cfg(&key), &kh);

    // Host list comes from the config.
    let aliases: Vec<String> = r.hosts().into_iter().map(|h| h.alias).collect();
    assert_eq!(aliases, vec!["lab-box", "sftp-only", "behind-jump"]);

    // Unknown host key must be confirmed first.
    let fp = match r.connect("lab-box", None) {
        Err(RemoteError::UnknownHost { fingerprint, host, key_type }) => {
            assert_eq!(host, "[127.0.0.1]:2222");
            assert_eq!(key_type, "ssh-ed25519");
            fingerprint
        }
        other => panic!("expected UnknownHost, got {other:?}"),
    };
    // A wrong fingerprint is not accepted.
    assert!(matches!(r.connect("lab-box", Some("SHA256:not-it")), Err(RemoteError::UnknownHost { .. })));
    let c = r.connect("lab-box", Some(&fp)).expect("connect after accepting");
    assert_eq!(c.home, "/home/pptest");
    let kh_text = fs::read_to_string(&kh).unwrap();
    assert!(kh_text.starts_with("[127.0.0.1]:2222 ssh-ed25519 "), "{kh_text}");

    // Reconnect with the saved key: no prompt.
    r.disconnect("lab-box");
    r.connect("lab-box", None).expect("known host now matches");

    // Create, read back.
    let p = "/home/pptest/site.conf";
    let _ = fs::remove_file(p);
    let text = "server {\n    listen 80;\n    allow 10.20.0.0/22;\n}\n";
    let s = r.write("lab-box", p, text, None, false).expect("create");
    let f = r.read("lab-box", p).unwrap();
    assert_eq!(f.text, text);
    assert_eq!(f.size, s.size);
    assert_eq!(fs::metadata(p).unwrap().uid(), fs::metadata("/home/pptest").unwrap().uid());

    // Mode is kept on save, and the server-side mv makes it atomic.
    fs::set_permissions(p, fs::Permissions::from_mode(0o640)).unwrap();
    let f = r.read("lab-box", p).unwrap();
    let s2 = r.write("lab-box", p, "edited\n", Some((f.mtime, f.size)), false).expect("save");
    assert!(s2.atomic);
    assert_eq!(fs::read_to_string(p).unwrap(), "edited\n");
    assert_eq!(fs::metadata(p).unwrap().permissions().mode() & 0o7777, 0o640);

    // Someone else changes the file: conflict, then forced save.
    fs::write(p, "changed by someone else on the server\n").unwrap();
    match r.write("lab-box", p, "mine\n", Some((s2.mtime, s2.size)), false) {
        Err(RemoteError::Conflict { .. }) => {}
        other => panic!("expected Conflict, got {other:?}"),
    }
    assert_eq!(fs::read_to_string(p).unwrap(), "changed by someone else on the server\n");
    r.write("lab-box", p, "mine\n", None, true).expect("forced save");
    assert_eq!(fs::read_to_string(p).unwrap(), "mine\n");

    // Saving through a symlink replaces the target and keeps the link.
    let link = "/home/pptest/link.conf";
    let _ = fs::remove_file(link);
    std::os::unix::fs::symlink(p, link).unwrap();
    let f = r.read("lab-box", link).unwrap();
    r.write("lab-box", link, "via link\n", Some((f.mtime, f.size)), false).unwrap();
    assert!(fs::symlink_metadata(link).unwrap().file_type().is_symlink());
    assert_eq!(fs::read_to_string(p).unwrap(), "via link\n");

    // A folder the user can't write in: clear error, nothing left behind.
    fs::write("/etc/patchpad-test.conf", "root only\n").unwrap();
    match r.write("lab-box", "/etc/patchpad-test.conf", "nope\n", None, true) {
        Err(RemoteError::PermissionDenied { .. }) => {}
        other => panic!("expected PermissionDenied, got {other:?}"),
    }
    assert_eq!(fs::read_to_string("/etc/patchpad-test.conf").unwrap(), "root only\n");
    fs::remove_file("/etc/patchpad-test.conf").unwrap();

    // Listing: folders first, no temp files left in home.
    let ls = r.list("lab-box", "/home/pptest").unwrap();
    assert!(ls.iter().any(|e| e.name == ".ssh" && e.is_dir));
    assert!(ls.iter().any(|e| e.name == "site.conf" && !e.is_dir));
    assert!(!ls.iter().any(|e| e.name.contains("patchpad-")), "temp files left: {ls:?}");

    // Binary files are refused.
    fs::write("/home/pptest/blob.bin", [0u8, 1, 2, 255]).unwrap();
    assert!(matches!(r.read("lab-box", "/home/pptest/blob.bin"), Err(RemoteError::NotText { .. })));

    // Missing file.
    assert!(matches!(r.read("lab-box", "/home/pptest/nope.txt"), Err(RemoteError::NotFound { .. })));

    // ProxyJump hosts are refused with a clear message, not a hang.
    assert!(matches!(r.connect("behind-jump", None), Err(RemoteError::Unsupported { .. })));
}

#[test]
fn sftp_only_account_uses_safe_swap() {
    let Some((key, _)) = env() else { return };
    let tmp = tempfile::tempdir().unwrap();
    let kh = tmp.path().join("known_hosts");
    let r = remote(&cfg(&key), &kh);
    let fp = match r.connect("sftp-only", None) {
        Err(RemoteError::UnknownHost { fingerprint, .. }) => fingerprint,
        other => panic!("{other:?}"),
    };
    r.connect("sftp-only", Some(&fp)).unwrap();
    let p = "/home/ppsftp/app.env";
    let _ = fs::remove_file(p);
    r.write("sftp-only", p, "A=1\n", None, false).unwrap();
    fs::set_permissions(p, fs::Permissions::from_mode(0o600)).unwrap();
    let f = r.read("sftp-only", p).unwrap();
    let s = r.write("sftp-only", p, "A=2\n", Some((f.mtime, f.size)), false).unwrap();
    assert!(!s.atomic, "exec is blocked for this account, so the swap route runs");
    assert_eq!(fs::read_to_string(p).unwrap(), "A=2\n");
    assert_eq!(fs::metadata(p).unwrap().permissions().mode() & 0o7777, 0o600);
    let left: Vec<_> = fs::read_dir("/home/ppsftp").unwrap().filter_map(|e| e.ok()).map(|e| e.file_name()).collect();
    assert!(!left.iter().any(|n| n.to_string_lossy().contains("patchpad-")), "{left:?}");
}

#[test]
fn changed_host_key_is_refused() {
    let Some((key, _)) = env() else { return };
    let tmp = tempfile::tempdir().unwrap();
    let kh = tmp.path().join("known_hosts");
    // A made-up ed25519 key recorded for this host.
    fs::write(&kh, "[127.0.0.1]:2222 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEXAMPLEexampleEXAMPLEexampleEXAMPLEexample0\n").unwrap();
    let r = remote(&cfg(&key), &kh);
    match r.connect("lab-box", None) {
        Err(RemoteError::HostKeyChanged { .. }) => {}
        other => panic!("expected HostKeyChanged, got {other:?}"),
    }
    // Even an explicit accept doesn't override a changed key.
    match r.connect("lab-box", Some("SHA256:anything")) {
        Err(RemoteError::HostKeyChanged { .. }) => {}
        other => panic!("expected HostKeyChanged, got {other:?}"),
    }
}

#[test]
fn passphrase_key_without_agent_explains_itself() {
    let Some((_, locked)) = env() else { return };
    let tmp = tempfile::tempdir().unwrap();
    let kh = tmp.path().join("known_hosts");
    let r = remote(
        &format!("Host locked\n  HostName 127.0.0.1\n  Port 2222\n  User pptest\n  IdentityFile {}\n  IdentitiesOnly yes\n", locked.display()),
        &kh,
    );
    let fp = match r.connect("locked", None) {
        Err(RemoteError::UnknownHost { fingerprint, .. }) => fingerprint,
        other => panic!("{other:?}"),
    };
    match r.connect("locked", Some(&fp)) {
        Err(RemoteError::AuthFailed { message }) => assert!(message.contains("passphrase"), "{message}"),
        other => panic!("expected AuthFailed, got {other:?}"),
    }
}

#[test]
fn agent_key_works() {
    let Some((_, _)) = env() else { return };
    if std::env::var("SSH_AUTH_SOCK").is_err() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let kh = tmp.path().join("known_hosts");
    // No IdentityFile: the key must come from ssh-agent.
    let r = remote("Host agent-box\n  HostName 127.0.0.1\n  Port 2222\n  User pptest\n", &kh);
    let fp = match r.connect("agent-box", None) {
        Err(RemoteError::UnknownHost { fingerprint, .. }) => fingerprint,
        other => panic!("{other:?}"),
    };
    let c = r.connect("agent-box", Some(&fp)).expect("agent auth");
    assert!(c.auth.starts_with("ssh-agent"), "{}", c.auth);
}
