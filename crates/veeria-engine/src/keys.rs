//! Provider API keys (VEE-034).
//!
//! Keys live in the OS keychain (macOS Keychain, Windows Credential Manager,
//! Secret Service on Linux) under the service "veeria", one entry per
//! provider. veeria.db keeps only the list of providers that have a key, never
//! a key. Keys are read when an OpenCode run starts and passed to it in
//! memory (OPENCODE_AUTH_CONTENT); OpenCode stores nothing.
//!
//! On a system without a usable keychain (a headless Linux box with no Secret
//! Service) veeria falls back to `keys.json` in its data folder, readable by
//! the owner only, and says so in the Output panel and in `models_keys`.

use crate::LockExt;
use anyhow::{anyhow, Result};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;

pub const SERVICE: &str = "veeria";

/// Where secrets go.
pub trait SecretStore: Send + Sync {
    fn get(&self, provider: &str) -> Result<Option<String>>;
    fn set(&self, provider: &str, key: &str) -> Result<()>;
    fn delete(&self, provider: &str) -> Result<()>;
    /// "keychain" or "file", shown in Settings.
    fn kind(&self) -> &'static str;
}

/// The OS keychain. Calls run on their own thread: the Linux backend drives
/// its own executor and must not run inside the engine's tokio runtime.
pub struct Keychain;

/// A panic in the keychain backend comes back as an error rather than a second panic
/// on the engine's task.
fn off_runtime<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    std::thread::spawn(f)
        .join()
        .map_err(|_| anyhow!("keychain: the keychain call failed unexpectedly"))?
}

impl SecretStore for Keychain {
    fn get(&self, provider: &str) -> Result<Option<String>> {
        let p = provider.to_string();
        off_runtime(
            move || match keyring::Entry::new(SERVICE, &p)?.get_password() {
                Ok(k) => Ok(Some(k)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(e) => Err(anyhow!("keychain: {e}")),
            },
        )
    }
    fn set(&self, provider: &str, key: &str) -> Result<()> {
        let (p, k) = (provider.to_string(), key.to_string());
        off_runtime(move || {
            keyring::Entry::new(SERVICE, &p)?
                .set_password(&k)
                .map_err(|e| anyhow!("keychain: {e}"))
        })
    }
    fn delete(&self, provider: &str) -> Result<()> {
        let p = provider.to_string();
        off_runtime(
            move || match keyring::Entry::new(SERVICE, &p)?.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(e) => Err(anyhow!("keychain: {e}")),
            },
        )
    }
    fn kind(&self) -> &'static str {
        "keychain"
    }
}

impl Keychain {
    /// True when the keychain can store and read back a value here.
    pub fn works() -> bool {
        let probe = "veeria-probe";
        let k = Keychain;
        let ok = k.set(probe, "ok").is_ok() && matches!(k.get(probe), Ok(Some(v)) if v == "ok");
        let _ = k.delete(probe);
        ok
    }
}

/// `keys.json` (0600) in veeria's data folder: the old store, and the fallback
/// when there is no keychain.
pub struct FileStore {
    pub path: PathBuf,
}

impl FileStore {
    fn load(&self) -> Map<String, Value> {
        std::fs::read_to_string(&self.path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    fn save(&self, keys: &Map<String, Value>) -> Result<()> {
        use std::io::Write;
        let tmp = self.path.with_extension("tmp");
        {
            let mut o = std::fs::OpenOptions::new();
            o.write(true).create(true).truncate(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                o.mode(0o600);
            }
            let mut f = o.open(&tmp)?;
            f.write_all(serde_json::to_string(keys)?.as_bytes())?;
        }
        std::fs::rename(&tmp, &self.path)?;
        Ok(())
    }

    /// Every key in the file, by provider.
    pub fn all(&self) -> BTreeMap<String, String> {
        self.load()
            .into_iter()
            .filter_map(|(p, v)| Some((p, v["key"].as_str()?.to_string())))
            .collect()
    }
}

impl SecretStore for FileStore {
    fn get(&self, provider: &str) -> Result<Option<String>> {
        Ok(self.all().remove(provider))
    }
    fn set(&self, provider: &str, key: &str) -> Result<()> {
        let mut keys = self.load();
        keys.insert(provider.into(), json!({ "type": "api", "key": key }));
        self.save(&keys)
    }
    fn delete(&self, provider: &str) -> Result<()> {
        let mut keys = self.load();
        if keys.remove(provider).is_some() {
            self.save(&keys)?;
        }
        Ok(())
    }
    fn kind(&self) -> &'static str {
        "file"
    }
}

/// In memory only (tests).
#[derive(Default)]
pub struct MemoryStore(Mutex<BTreeMap<String, String>>);

impl SecretStore for MemoryStore {
    fn get(&self, provider: &str) -> Result<Option<String>> {
        Ok(self.0.lk().get(provider).cloned())
    }
    fn set(&self, provider: &str, key: &str) -> Result<()> {
        self.0.lk().insert(provider.into(), key.into());
        Ok(())
    }
    fn delete(&self, provider: &str) -> Result<()> {
        self.0.lk().remove(provider);
        Ok(())
    }
    fn kind(&self) -> &'static str {
        "memory"
    }
}

/// Provider names are plain ids like "openrouter"; anything else is refused so
/// a key can never be written under a surprising name.
pub fn check_provider(p: &str) -> Result<()> {
    let ok = !p.is_empty()
        && p.len() <= 64
        && p.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.');
    if ok {
        Ok(())
    } else {
        Err(anyhow!("not a provider id: {p:?}"))
    }
}

/// OPENCODE_AUTH_CONTENT for the given keys.
pub fn auth_content(keys: &BTreeMap<String, String>) -> String {
    let m: Map<String, Value> = keys
        .iter()
        .map(|(p, k)| (p.clone(), json!({ "type": "api", "key": k })))
        .collect();
    Value::Object(m).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_store_round_trip_and_mode() {
        let d = tempfile::tempdir().unwrap();
        let f = FileStore {
            path: d.path().join("keys.json"),
        };
        f.set("openrouter", "sk-1").unwrap();
        f.set("groq", "gk-2").unwrap();
        assert_eq!(f.get("openrouter").unwrap().as_deref(), Some("sk-1"));
        f.delete("openrouter").unwrap();
        assert_eq!(f.get("openrouter").unwrap(), None);
        assert_eq!(f.all().len(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&f.path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
    }

    #[test]
    fn a_panicking_keychain_call_is_an_error() {
        let r: Result<()> = off_runtime(|| panic!("backend bug"));
        assert!(r.unwrap_err().to_string().starts_with("keychain:"));
        assert_eq!(off_runtime(|| Ok(2)).unwrap(), 2);
    }

    #[test]
    fn provider_ids_and_auth_json() {
        assert!(check_provider("openrouter").is_ok());
        assert!(check_provider("../x").is_err());
        assert!(check_provider("").is_err());
        let mut k = BTreeMap::new();
        k.insert("openrouter".to_string(), "sk".to_string());
        let v: Value = serde_json::from_str(&auth_content(&k)).unwrap();
        assert_eq!(v["openrouter"]["type"], "api");
        assert_eq!(v["openrouter"]["key"], "sk");
    }
}
