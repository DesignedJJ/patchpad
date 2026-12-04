//! Local files and Scratch notes.

use crate::remote::{decode_text, MAX_FILE_BYTES};
use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LocalError {
    NotFound { message: String },
    PermissionDenied { message: String },
    Conflict { message: String, mtime: Option<u64>, size: Option<u64> },
    TooLarge { message: String },
    NotText { message: String },
    Other { message: String },
}

fn io_err(e: std::io::Error, what: &str) -> LocalError {
    match e.kind() {
        std::io::ErrorKind::NotFound => LocalError::NotFound { message: format!("{what}: no such file") },
        std::io::ErrorKind::PermissionDenied => LocalError::PermissionDenied { message: format!("{what}: permission denied") },
        _ => LocalError::Other { message: format!("{what}: {e}") },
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
pub struct LocalFile {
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
}

fn mtime_ms(m: &fs::Metadata) -> u64 {
    m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn list(dir: &str, hidden: bool) -> Result<Vec<Entry>, LocalError> {
    let rd = fs::read_dir(dir).map_err(|e| io_err(e, dir))?;
    let mut out: Vec<Entry> = rd
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            if !hidden && name.starts_with('.') {
                return None;
            }
            let path = e.path();
            let meta = fs::metadata(&path).ok(); // follows symlinks
            Some(Entry {
                name,
                path: path.to_string_lossy().to_string(),
                is_dir: meta.as_ref().map(|m| m.is_dir()).unwrap_or(false),
                size: meta.as_ref().map(|m| m.len()).unwrap_or(0),
                mtime: meta.as_ref().map(mtime_ms).unwrap_or(0),
            })
        })
        .collect();
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

pub fn read(path: &str) -> Result<LocalFile, LocalError> {
    let meta = fs::metadata(path).map_err(|e| io_err(e, path))?;
    if meta.is_dir() {
        return Err(LocalError::Other { message: format!("{path} is a folder") });
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err(LocalError::TooLarge { message: format!("{path} is {} MB; Patchpad opens files up to 10 MB", meta.len() / 1_048_576) });
    }
    let buf = fs::read(path).map_err(|e| io_err(e, path))?;
    let text = decode_text(buf).map_err(|m| LocalError::NotText { message: format!("{path}: {m}") })?;
    Ok(LocalFile { path: path.into(), text, mtime: mtime_ms(&meta), size: meta.len() })
}

/// Write through a temp file in the same folder and rename it over the
/// target, keeping the old file's permissions. Falls back to writing in place
/// only when the folder isn't writable but the file is.
pub fn write(path: &str, text: &str, expect: Option<(u64, u64)>, force: bool) -> Result<Saved, LocalError> {
    let want = Path::new(path);
    let target = fs::canonicalize(want).unwrap_or_else(|_| want.to_path_buf());
    let existing = fs::metadata(&target).ok();
    if let Some(m) = &existing {
        if m.is_dir() {
            return Err(LocalError::Other { message: format!("{path} is a folder") });
        }
        if let Some((mt, sz)) = expect {
            if !force && (mtime_ms(m) != mt || m.len() != sz) {
                return Err(LocalError::Conflict {
                    message: format!("{path} changed on disk since you opened it"),
                    mtime: Some(mtime_ms(m)),
                    size: Some(m.len()),
                });
            }
        }
    } else if expect.is_some() && !force {
        return Err(LocalError::Conflict { message: format!("{path} was deleted since you opened it"), mtime: None, size: None });
    }
    let dir = target.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("."));
    let name = target.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "file".into());
    let stamp = std::time::SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let tmp = dir.join(format!(".{name}.patchpad-{stamp}.tmp"));

    let res = (|| -> std::io::Result<()> {
        let mut f = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        if let Some(m) = &existing {
            fs::set_permissions(&tmp, m.permissions())?;
        }
        fs::rename(&tmp, &target)?;
        Ok(())
    })();
    match res {
        Ok(()) => {}
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            if e.kind() == std::io::ErrorKind::PermissionDenied && existing.is_some() {
                // Folder not writable; try the file itself.
                let mut f = fs::OpenOptions::new().write(true).truncate(true).open(&target).map_err(|e| {
                    if e.kind() == std::io::ErrorKind::PermissionDenied {
                        LocalError::PermissionDenied { message: format!("{path}: permission denied. Patchpad saves without sudo for now.") }
                    } else {
                        io_err(e, path)
                    }
                })?;
                f.write_all(text.as_bytes()).map_err(|e| io_err(e, path))?;
                f.sync_all().map_err(|e| io_err(e, path))?;
            } else {
                return Err(io_err(e, path));
            }
        }
    }
    let m = fs::metadata(&target).map_err(|e| io_err(e, path))?;
    Ok(Saved { path: path.into(), mtime: mtime_ms(&m), size: m.len() })
}

// ---- Scratch notes ----

pub fn notes_dir() -> PathBuf {
    dirs::data_dir().unwrap_or_else(|| PathBuf::from("/tmp")).join("patchpad").join("notes")
}

#[derive(Debug, Clone, Serialize)]
pub struct Note {
    pub id: String,
    pub title: String,
    pub mtime: u64,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() < 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn note_path(id: &str) -> Result<PathBuf, LocalError> {
    if !valid_id(id) {
        return Err(LocalError::Other { message: "bad note id".into() });
    }
    Ok(notes_dir().join(format!("{id}.md")))
}

pub fn notes_list() -> Result<Vec<Note>, LocalError> {
    let dir = notes_dir();
    fs::create_dir_all(&dir).map_err(|e| io_err(e, &dir.to_string_lossy()))?;
    let mut out: Vec<Note> = fs::read_dir(&dir)
        .map_err(|e| io_err(e, &dir.to_string_lossy()))?
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let p = e.path();
            if p.extension().map(|x| x != "md").unwrap_or(true) {
                return None;
            }
            let id = p.file_stem()?.to_string_lossy().to_string();
            if !valid_id(&id) {
                return None;
            }
            let text = fs::read_to_string(&p).unwrap_or_default();
            let title = text
                .lines()
                .map(|l| l.trim().trim_start_matches('#').trim())
                .find(|l| !l.is_empty())
                .unwrap_or("Empty note")
                .chars()
                .take(48)
                .collect();
            let meta = fs::metadata(&p).ok()?;
            Some(Note { id, title, mtime: mtime_ms(&meta) })
        })
        .collect();
    out.sort_by(|a, b| b.mtime.cmp(&a.mtime));
    Ok(out)
}

pub fn note_read(id: &str) -> Result<String, LocalError> {
    let p = note_path(id)?;
    match fs::read_to_string(&p) {
        Ok(t) => Ok(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(io_err(e, &p.to_string_lossy())),
    }
}

pub fn note_write(id: &str, text: &str) -> Result<u64, LocalError> {
    let p = note_path(id)?;
    fs::create_dir_all(notes_dir()).map_err(|e| io_err(e, "notes folder"))?;
    let s = write(&p.to_string_lossy(), text, None, true)?;
    Ok(s.mtime)
}

pub fn note_delete(id: &str) -> Result<(), LocalError> {
    let p = note_path(id)?;
    match fs::remove_file(&p) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(io_err(e, &p.to_string_lossy())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn atomic_write_keeps_mode_and_detects_conflicts() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("run.sh");
        fs::write(&p, "echo one\n").unwrap();
        fs::set_permissions(&p, fs::Permissions::from_mode(0o750)).unwrap();
        let f = read(p.to_str().unwrap()).unwrap();
        let s = write(p.to_str().unwrap(), "echo two\n", Some((f.mtime, f.size)), false).unwrap();
        assert_eq!(fs::read_to_string(&p).unwrap(), "echo two\n");
        assert_eq!(fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o750);
        // stale expectation => conflict
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(&p, "changed elsewhere, longer\n").unwrap();
        let e = write(p.to_str().unwrap(), "echo three\n", Some((s.mtime, s.size)), false).unwrap_err();
        assert!(matches!(e, LocalError::Conflict { .. }));
        // no temp files left behind
        assert_eq!(fs::read_dir(d.path()).unwrap().count(), 1);
    }

    #[test]
    fn symlink_target_is_replaced_not_the_link() {
        let d = tempfile::tempdir().unwrap();
        let real = d.path().join("real.conf");
        let link = d.path().join("link.conf");
        fs::write(&real, "a\n").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        write(link.to_str().unwrap(), "b\n", None, true).unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(fs::read_to_string(&real).unwrap(), "b\n");
    }

    #[test]
    fn binary_is_refused() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("blob.bin");
        fs::write(&p, [0u8, 159, 146, 150]).unwrap();
        assert!(matches!(read(p.to_str().unwrap()), Err(LocalError::NotText { .. })));
    }

    #[test]
    fn note_ids_cannot_escape_the_folder() {
        assert!(note_path("../../etc/passwd").is_err());
        assert!(note_path("2026-12-04-021530").is_ok());
    }
}
