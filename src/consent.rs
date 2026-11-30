//! Versioned local acknowledgement of the pre-use notice.
use crate::{Result, settings};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

pub const VERSION: &str = "1.0";
pub const ENGLISH: &str = include_str!("../docs/preuse/important-en.txt");
pub const JAPANESE: &str = include_str!("../docs/preuse/important-ja.txt");
const REQUIRED: &str = "ODC-CONSENT-001: Review and acknowledge the current notice";

pub fn notice(language: &str) -> &str {
    if language == "ja" { JAPANESE } else { ENGLISH }
}

fn section(language: &str, index: usize) -> &str {
    let text = notice(language);
    let separator = if text.contains("\r\n===\r\n") {
        "\r\n===\r\n"
    } else {
        "\n===\n"
    };
    text.split(separator).nth(index).unwrap_or("").trim()
}

pub fn summary(language: &str) -> &str {
    section(language, 0)
}

pub fn document(language: &str, index: usize) -> &str {
    if index == 3 {
        include_str!("../LICENSE")
    } else {
        section(language, index + 1)
    }
}

pub fn document_sha256() -> String {
    let mut hash = Sha256::new();
    for text in [VERSION, ENGLISH, JAPANESE, include_str!("../LICENSE")] {
        hash.update(text.replace("\r\n", "\n").as_bytes());
        hash.update([0]);
    }
    format!("{:x}", hash.finalize())
}

fn current(receipt: &Value, sha256: &str) -> bool {
    receipt["version"] == VERSION
        && receipt["document_sha256"] == sha256
        && matches!(receipt["language"].as_str(), Some("ja" | "en"))
        && receipt["acknowledged_unix_seconds_utc"]
            .as_u64()
            .is_some_and(|t| t > 0)
}

fn status_at(path: &Path) -> bool {
    path.is_file() && settings::read(path).is_ok_and(|value| current(&value, &document_sha256()))
}

pub fn accepted() -> bool {
    settings::settings_path().is_ok_and(|folder| status_at(&folder.join("preuse-receipt.json")))
}

pub fn require() -> Result<()> {
    if accepted() {
        Ok(())
    } else {
        Err(REQUIRED.into())
    }
}

fn accept_at(path: &Path, version: &str, language: &str) -> Result<()> {
    if version != VERSION || !matches!(language, "ja" | "en") {
        return Err(REQUIRED.into());
    }
    let digest = document_sha256();
    Ok(settings::update_record(path, |previous| {
        if current(previous, &digest) {
            return Ok(None);
        }
        let acknowledged = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "The system clock is invalid")?
            .as_secs();
        Ok(Some(json!({
            "version":VERSION, "document_sha256":digest, "language":language,
            "acknowledged_unix_seconds_utc":acknowledged
        })))
    })?)
}

pub fn accept(version: &str, language: &str) -> Result<()> {
    accept_at(
        &settings::settings_path()?.join("preuse-receipt.json"),
        version,
        language,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn current_document_requires_exact_version_hash_and_explicit_acceptance() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("notice.json");
        assert!(!status_at(&p));
        assert!(accept_at(&p, "older", "en").is_err());
        assert!(accept_at(&p, VERSION, "other").is_err());
        assert!(!p.exists());
        accept_at(&p, VERSION, "ja").unwrap();
        assert!(status_at(&p));
        let original = fs::read(&p).unwrap();
        assert_eq!(settings::read(&p).unwrap()["language"], "ja");
        accept_at(&p, VERSION, "en").unwrap();
        assert_eq!(fs::read(&p).unwrap(), original);
        let mut value: Value = serde_json::from_slice(&original).unwrap();
        value["document_sha256"] = json!("different document");
        fs::write(&p, serde_json::to_vec(&value).unwrap()).unwrap();
        assert!(!status_at(&p));
    }

    #[test]
    fn failed_commit_does_not_create_a_valid_receipt() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("notice.json");
        fs::create_dir(&p).unwrap();
        assert!(accept_at(&p, VERSION, "en").is_err());
        assert!(!status_at(&p));
    }
}
