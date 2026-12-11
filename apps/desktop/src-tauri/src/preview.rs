//! File previews for the editor area: images are sent as raw bytes, and any other
//! file the core cannot read as text gets a short description instead of an error.

use serde::Serialize;
use std::io::Read;

/// Largest image the editor will preview, in bytes.
const MAX_IMAGE: u64 = 20 * 1024 * 1024;

/// Raw bytes of an image file, for the image preview.
#[tauri::command]
pub fn file_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if meta.len() > MAX_IMAGE {
        return Err(format!(
            "{} MB is too large to preview",
            meta.len() / (1024 * 1024)
        ));
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[derive(Serialize)]
pub struct FileProbe {
    size: u64,
    binary: bool,
}

/// Size of a file and whether it looks binary (a NUL byte or invalid UTF-8 in the first 8 KB).
#[tauri::command]
pub fn file_probe(path: String) -> Result<FileProbe, String> {
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    let mut head = Vec::with_capacity(8192);
    std::fs::File::open(&path)
        .and_then(|f| f.take(8192).read_to_end(&mut head))
        .map_err(|e| e.to_string())?;
    Ok(FileProbe {
        size: meta.len(),
        binary: looks_binary(&head),
    })
}

fn looks_binary(head: &[u8]) -> bool {
    if head.contains(&0) {
        return true;
    }
    match std::str::from_utf8(head) {
        Ok(_) => false,
        // A multi-byte character cut at the end of the sample is still text.
        Err(e) => e.error_len().is_some(),
    }
}

#[cfg(test)]
mod tests {
    use super::looks_binary;

    #[test]
    fn tells_text_from_binary() {
        assert!(!looks_binary(b"fn main() {}\n"));
        assert!(!looks_binary("héllo".as_bytes()));
        assert!(!looks_binary(&"é".as_bytes()[..1]));
        assert!(looks_binary(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"));
        assert!(looks_binary(&[0xff, 0xfe, 0x41, 0x42]));
    }
}
