//! Files the person attaches to a message from anywhere on disk. Images and PDFs go
//! to the model as OpenCode file parts (data URLs); small text files are inlined
//! into the prompt; anything else is refused with a reason the person can act on.

use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::path::Path;

/// Largest image or PDF sent to the model.
pub const MAX_BINARY: u64 = 10 * 1024 * 1024;
/// Largest text file inlined into the prompt.
pub const MAX_TEXT: u64 = 200 * 1024;
/// Most files on one message.
pub const MAX_FILES: usize = 10;

/// One OpenCode `file` part.
#[derive(Debug, Clone, PartialEq)]
pub struct FilePart {
    pub mime: String,
    pub filename: String,
    pub url: String,
}

impl FilePart {
    pub fn to_json(&self) -> Value {
        json!({ "type": "file", "mime": self.mime, "filename": self.filename, "url": self.url })
    }

    pub fn is_image(&self) -> bool {
        self.mime.starts_with("image/")
    }

    pub fn is_pdf(&self) -> bool {
        self.mime == "application/pdf"
    }

    /// The base64 payload of the data URL.
    pub fn base64(&self) -> &str {
        self.url
            .split_once(";base64,")
            .map(|(_, b)| b)
            .unwrap_or("")
    }
}

/// What a set of attachments adds to a message.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Attachments {
    /// Text files as fenced blocks, appended to the prompt.
    pub inline: String,
    pub parts: Vec<FilePart>,
}

fn binary_mime(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "pdf" => "application/pdf",
        _ => return None,
    })
}

fn human(bytes: u64) -> String {
    if bytes >= 1024 * 1024 {
        format!("{} MB", bytes / (1024 * 1024))
    } else {
        format!("{} KB", bytes / 1024)
    }
}

/// Reads the attached files. Fails on the first one that can't be sent, naming it.
pub fn read(paths: &[String]) -> Result<Attachments> {
    if paths.len() > MAX_FILES {
        bail!("Attach at most {MAX_FILES} files to one message");
    }
    let mut out = Attachments::default();
    for p in paths {
        let path = Path::new(p);
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| p.clone());
        let meta = std::fs::metadata(path).with_context(|| format!("Can't read {name}"))?;
        if !meta.is_file() {
            bail!("{name} is a folder: attach files, not folders");
        }
        let ext = path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if let Some(mime) = binary_mime(&ext) {
            if meta.len() > MAX_BINARY {
                bail!(
                    "{name} is {}; images and PDFs can be at most {}",
                    human(meta.len()),
                    human(MAX_BINARY)
                );
            }
            let bytes = std::fs::read(path).with_context(|| format!("Can't read {name}"))?;
            out.parts.push(FilePart {
                mime: mime.into(),
                filename: name,
                url: format!("data:{mime};base64,{}", base64(&bytes)),
            });
            continue;
        }
        if meta.len() > MAX_TEXT {
            bail!(
                "{name} is {}; text files can be at most {}",
                human(meta.len()),
                human(MAX_TEXT)
            );
        }
        let bytes = std::fs::read(path).with_context(|| format!("Can't read {name}"))?;
        let text = match String::from_utf8(bytes) {
            Ok(t) if !t.contains('\0') => t,
            _ => {
                bail!("{name} isn't text, an image or a PDF, so veeria can't send it to the model")
            }
        };
        let fence = fence_for(&text);
        out.inline.push_str(&format!(
            "\n\nAttached file {name} (from {p}):\n{fence}{ext}\n{}\n{fence}",
            text.trim_end_matches('\n')
        ));
    }
    Ok(out)
}

/// A backtick fence longer than any run of backticks in `text`, so the file's own
/// fences (```` included) can't close the block early.
fn fence_for(text: &str) -> String {
    let longest = text.split(|c| c != '`').map(str::len).max().unwrap_or(0);
    "`".repeat(longest.max(2) + 1)
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 with padding.
pub fn base64(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        s.push(B64[(n >> 18) as usize & 63] as char);
        s.push(B64[(n >> 12) as usize & 63] as char);
        s.push(if chunk.len() > 1 {
            B64[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        s.push(if chunk.len() > 2 {
            B64[n as usize & 63] as char
        } else {
            '='
        });
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_the_standard() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64(&[0xff, 0xfe, 0x00]), "//4A");
    }

    #[test]
    fn fence_is_longer_than_any_backtick_run() {
        assert_eq!(fence_for("plain"), "```");
        assert_eq!(fence_for("a ``` b"), "````");
        assert_eq!(fence_for("x\n````\ny\n````"), "`````");
    }

    #[test]
    fn images_become_parts_and_text_is_inlined() {
        let dir = std::env::temp_dir().join(format!("veeria-attach-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let png = dir.join("Shot.PNG");
        std::fs::write(&png, [0x89, b'P', b'N', b'G']).unwrap();
        let notes = dir.join("notes.md");
        std::fs::write(&notes, "# hi\n").unwrap();
        let bin = dir.join("blob.bin");
        std::fs::write(&bin, [0u8, 1, 2]).unwrap();
        let p = |f: &std::path::Path| f.to_string_lossy().into_owned();

        let a = read(&[p(&png), p(&notes)]).unwrap();
        assert_eq!(a.parts.len(), 1);
        assert_eq!(a.parts[0].mime, "image/png");
        assert_eq!(a.parts[0].filename, "Shot.PNG");
        assert_eq!(a.parts[0].url, "data:image/png;base64,iVBORw==");
        assert!(a.inline.contains("Attached file notes.md"));
        assert!(a.inline.contains("```md\n# hi\n```"));

        let err = read(&[p(&bin)]).unwrap_err().to_string();
        assert!(err.contains("blob.bin isn't text"), "{err}");
        let err = read(&[p(&dir)]).unwrap_err().to_string();
        assert!(err.contains("is a folder"), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
