//! One system-keychain item per model endpoint. Only the key helper Pi runs
//! and Test connection read these values; nothing caches them.

const MAX_KEY: usize = 16 * 1024;
const UNAVAILABLE: &str = "Lattice could not use the system keychain.";
const LEGACY_ACCOUNT: &str = "api-key-v1";

fn account(id: &str) -> String {
    format!("api-key-v1:{id}")
}

fn service() -> String {
    format!("{}.model-endpoint", crate::app_identity::identifier())
}

#[cfg(not(test))]
fn with_account<T>(
    account: &str, use_entry: impl FnOnce(&keyring::Entry) -> Result<T, String>,
) -> Result<T, String> {
    use_entry(&keyring::Entry::new(&service(), account).map_err(|_| UNAVAILABLE.to_string())?)
}

#[cfg(test)]
fn with_account<T>(
    account: &str, use_entry: impl FnOnce(&keyring::Entry) -> Result<T, String>,
) -> Result<T, String> {
    thread_local! {
        static MOCK: std::cell::RefCell<std::collections::HashMap<String, keyring::Entry>> =
            std::cell::RefCell::new(std::collections::HashMap::new());
    }
    MOCK.with(|mock| {
        let mut mock = mock.borrow_mut();
        let entry = mock.entry(account.to_string()).or_insert_with(|| {
            keyring::Entry::new_with_credential(Box::new(keyring::mock::MockCredential::default()))
        });
        use_entry(entry)
    })
}

fn with_entry<T>(
    id: &str, use_entry: impl FnOnce(&keyring::Entry) -> Result<T, String>,
) -> Result<T, String> {
    with_account(&account(id), use_entry)
}

pub(super) fn normalized(key: &str) -> Option<String> {
    let key = key.trim();
    (!key.is_empty() && key.len() <= MAX_KEY && !key.chars().any(char::is_control))
        .then(|| key.to_string())
}

pub(super) fn read(id: &str) -> Result<Option<String>, String> {
    with_entry(id, |entry| match entry.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(UNAVAILABLE.to_string()),
    })
}

#[cfg(target_os = "macos")]
pub(super) fn read_for_helper(id: &str) -> Result<Option<String>, String> {
    // The Pi key helper must not stop on a per-binary Keychain ACL prompt.
    let output = std::process::Command::new("/usr/bin/security")
        .args(["find-generic-password", "-s", &service(), "-a", &account(id), "-w"])
        .output()
        .map_err(|_| UNAVAILABLE.to_string())?;
    if output.status.success() {
        return Ok(normalized(String::from_utf8_lossy(&output.stdout).trim()));
    }
    if output.status.code() == Some(44) {
        return Ok(None);
    }
    Err(UNAVAILABLE.to_string())
}

pub(super) fn save(id: &str, key: &str) -> Result<(), String> {
    with_entry(id, |entry| entry.set_password(key).map_err(|_| UNAVAILABLE.to_string()))
}

pub(super) fn remove(id: &str) -> Result<(), String> {
    with_entry(id, |entry| match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(UNAVAILABLE.to_string()),
    })
}

pub(super) fn read_legacy() -> Result<Option<String>, String> {
    with_account(LEGACY_ACCOUNT, |entry| match entry.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(UNAVAILABLE.to_string()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_replaces_and_removes_each_endpoint_key() {
        assert_eq!(read("one").unwrap(), None);
        save("one", "first").unwrap();
        save("two", "other").unwrap();
        save("one", "second").unwrap();
        assert_eq!(read("one").unwrap().as_deref(), Some("second"));
        assert_eq!(read("two").unwrap().as_deref(), Some("other"));
        remove("one").unwrap();
        remove("one").unwrap();
        assert_eq!(read("one").unwrap(), None);
        assert_eq!(read("two").unwrap().as_deref(), Some("other"));
        remove("two").unwrap();
    }

    #[test]
    fn reads_the_legacy_account_without_reencoding_it() {
        with_account(LEGACY_ACCOUNT, |entry| {
            entry.set_password("legacy-key").map_err(|e| e.to_string())
        })
        .unwrap();
        assert_eq!(read_legacy().unwrap().as_deref(), Some("legacy-key"));
        assert_eq!(read("default").unwrap(), None);
        with_account(LEGACY_ACCOUNT, |entry| entry.delete_credential().map_err(|e| e.to_string()))
            .unwrap();
    }

    #[test]
    fn normalizes_pasted_keys() {
        assert_eq!(normalized("  sk-key \n").as_deref(), Some("sk-key"));
        for bad in ["", "   ", "two\nlines", &"x".repeat(MAX_KEY + 1)] {
            assert_eq!(normalized(bad), None, "{bad:?}");
        }
    }

    #[test]
    #[cfg(target_os = "macos")]
    #[ignore = "writes and removes an isolated temporary system-keychain item"]
    fn helper_reads_an_isolated_keychain_item() {
        let id = uuid::Uuid::new_v4().to_string();
        let added = std::process::Command::new("/usr/bin/security")
            .args([
                "add-generic-password",
                "-U",
                "-s",
                &service(),
                "-a",
                &account(&id),
                "-w",
                "helper-test-not-a-real-key",
            ])
            .status()
            .unwrap();
        assert!(added.success());
        let read = read_for_helper(&id);
        std::process::Command::new("/usr/bin/security")
            .args(["delete-generic-password", "-s", &service(), "-a", &account(&id)])
            .status()
            .unwrap();
        assert_eq!(read.unwrap().as_deref(), Some("helper-test-not-a-real-key"));
    }

    #[test]
    #[cfg(target_os = "macos")]
    #[ignore = "writes and removes an isolated temporary system-keychain item"]
    fn system_keychain_roundtrip_isolated() {
        let entry = keyring::Entry::new(
            "app.leo1oel.researchwriter.model-endpoint.test",
            &uuid::Uuid::new_v4().to_string(),
        )
        .unwrap();
        entry.set_password("isolated-test-not-a-real-key").unwrap();
        let read = entry.get_password();
        entry.delete_credential().unwrap();
        assert_eq!(read.unwrap(), "isolated-test-not-a-real-key");
    }
}
