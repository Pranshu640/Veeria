//! Images pasted into the message box. The clipboard has bytes, not a file, and
//! attachments are files (see attach.rs), so each paste is saved under veeria's data
//! folder and attached by path like a picked file. Old pastes are removed after a week.

use anyhow::{bail, Context, Result};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// How long a pasted image is kept: long enough to resend it from the chat.
const KEEP: Duration = Duration::from_secs(7 * 24 * 3600);

const EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp"];

/// Saves one pasted image (standard base64, a `data:` prefix allowed) as `name` in a
/// folder of its own under `dir`, and returns its path. Only images are taken, at most
/// [`crate::attach::MAX_BINARY`] bytes.
pub fn save(dir: &Path, name: &str, data: &str) -> Result<PathBuf> {
    let name = clean_name(name);
    let ext = Path::new(&name)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if !EXTS.contains(&ext.as_str()) {
        bail!("Only images can be pasted (PNG, JPEG, GIF or WebP)");
    }
    let b64 = data.split_once(";base64,").map_or(data, |(_, b)| b);
    // A rough bound before decoding, so a huge paste is refused without the work.
    if (b64.len() as u64) / 4 * 3 > crate::attach::MAX_BINARY + 3 {
        bail!("That image is too large to attach; images can be at most 10 MB");
    }
    let bytes = decode(b64).context("The pasted image could not be read")?;
    if bytes.len() as u64 > crate::attach::MAX_BINARY {
        bail!("That image is too large to attach; images can be at most 10 MB");
    }
    prune(dir);
    let folder = dir.join(uuid::Uuid::new_v4().simple().to_string());
    std::fs::create_dir_all(&folder)?;
    let path = folder.join(&name);
    std::fs::write(&path, bytes)?;
    Ok(path)
}

/// A file name without folders or characters file systems refuse.
fn clean_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control() || r#"<>:"|?*"#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let cleaned = cleaned.trim().trim_start_matches('.').to_string();
    if cleaned.is_empty() {
        "Pasted image.png".into()
    } else {
        cleaned.chars().take(100).collect()
    }
}

/// Removes paste folders older than [`KEEP`]. Best effort.
fn prune(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let now = SystemTime::now();
    for e in entries.flatten() {
        let old = e
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| now.duration_since(t).ok())
            .is_some_and(|age| age > KEEP);
        if old && e.file_type().is_ok_and(|t| t.is_dir()) {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

/// Standard base64 (padding optional, whitespace ignored).
fn decode(s: &str) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    let mut buf = 0u32;
    let mut bits = 0;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => bail!("not base64"),
        };
        buf = (buf << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decode_reverses_the_engine_encoder() {
        for s in [
            &b""[..],
            b"f",
            b"fo",
            b"foo",
            b"foob",
            b"fooba",
            b"foobar",
            &[0, 255, 128, 7],
        ] {
            assert_eq!(decode(&crate::attach::base64(s)).unwrap(), s);
        }
        assert!(decode("ab$c").is_err());
    }

    #[test]
    fn saves_an_image_under_its_own_folder() {
        let d = tempfile::tempdir().unwrap();
        let data = format!(
            "data:image/png;base64,{}",
            crate::attach::base64(b"\x89PNG")
        );
        let p = save(d.path(), "../../Pasted image 1.png", &data).unwrap();
        assert!(p.starts_with(d.path()));
        assert_eq!(p.file_name().unwrap(), "Pasted image 1.png");
        assert_eq!(std::fs::read(&p).unwrap(), b"\x89PNG");
        // Two pastes with one name do not overwrite each other.
        let q = save(d.path(), "Pasted image 1.png", &data).unwrap();
        assert_ne!(p, q);
        assert!(p.exists());
    }

    #[test]
    fn refuses_what_is_not_an_image() {
        let d = tempfile::tempdir().unwrap();
        assert!(save(d.path(), "notes.txt", "aGk=").is_err());
        assert!(save(d.path(), "x.png", "not base64!").is_err());
        let big = "A".repeat((crate::attach::MAX_BINARY as usize) / 3 * 4 + 64);
        assert!(save(d.path(), "x.png", &big).is_err());
    }

    #[test]
    fn odd_names_become_safe_file_names() {
        assert_eq!(clean_name("a/b\\c:d?.png"), "c_d_.png");
        assert_eq!(clean_name(".hidden.png"), "hidden.png");
        assert_eq!(clean_name("   "), "Pasted image.png");
    }
}
