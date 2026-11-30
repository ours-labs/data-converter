use std::{fs, process::Command};
fn command(root: &std::path::Path) -> Command {
    let mut c = Command::new(env!("CARGO_BIN_EXE_odc"));
    c.current_dir(root)
        .env("APPDATA", root)
        .env("XDG_CONFIG_HOME", root);
    c
}
fn accept_notice(root: &std::path::Path) {
    assert!(
        command(root)
            .args(["consent", "accept", pgcsv::consent::VERSION, "--lang", "en"])
            .output()
            .unwrap()
            .status
            .success()
    );
}

#[cfg(windows)]
#[test]
fn installer_document_reader_rejects_invalid_requests_without_acceptance() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for args in [
        ["1", "ja", "terms"],
        ["0", "en", "terms"],
        ["1", "unknown", "terms"],
        ["1", "ja", "外部文書.txt"],
    ] {
        let result = command(root)
            .arg("__preuse_reader")
            .args(args)
            .output()
            .unwrap();
        assert!(!result.status.success());
        assert!(result.stdout.is_empty());
        assert!(!String::from_utf8(result.stderr).unwrap().is_empty());
        assert!(fs::read_dir(root).unwrap().next().is_none());
    }
}

#[cfg(windows)]
#[test]
fn gui_prefers_the_new_executable_and_falls_back_only_when_it_is_absent() {
    let dir = tempfile::tempdir().unwrap();
    let executable = env!("CARGO_BIN_EXE_odc");
    let launch = |case: &str, new: Option<bool>, old: bool| {
        let root = dir.path().join(case);
        fs::create_dir(&root).unwrap();
        let cli = root.join("odc.exe");
        fs::copy(executable, &cli).unwrap();
        // A harmless stand-in satisfies process creation without opening a GUI.
        for (file, valid) in [("ODC-GUI.exe", new), ("pgcsv-desktop.exe", Some(old))] {
            let path = root.join(file);
            match valid {
                Some(true) => {
                    fs::copy(executable, path).unwrap();
                }
                Some(false) => fs::create_dir(path).unwrap(),
                None => {}
            }
        }
        let result = Command::new(cli)
            .current_dir(&root)
            .env("APPDATA", &root)
            .arg("gui")
            .output()
            .unwrap();
        assert!(!root.join("jp.kazuki.pgcsv/preuse-receipt.json").exists());
        result
    };
    assert!(launch("prefer", Some(true), false).status.success());
    assert!(launch("legacy", None, true).status.success());
    let blocked = launch("broken-new", Some(false), true);
    assert!(!blocked.status.success());
    assert!(!String::from_utf8(blocked.stderr).unwrap().is_empty());
}

#[test]
fn cli_unicode_split_and_no_overwrite() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    accept_notice(root);
    fs::write(
        root.join("日本語.csv"),
        "名前,値\n\"改行\nあり\",1\n二,2\n三,3\n",
    )
    .unwrap();
    let result = command(root)
        .args([
            "split",
            "日本語.csv",
            "--split-rows",
            "3",
            "--non-interactive",
        ])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert!(String::from_utf8(result.stdout).unwrap().contains("3"));
    let folder = fs::read_dir(root)
        .unwrap()
        .map(|p| p.unwrap().path())
        .find(|p| p.is_dir() && p.file_name().unwrap() != "jp.kazuki.pgcsv")
        .unwrap();
    let mut records = 0;
    let mut files = 0;
    for p in fs::read_dir(folder)
        .unwrap()
        .map(|p| p.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "csv"))
    {
        let mut reader = csv::Reader::from_path(p).unwrap();
        assert_eq!(&reader.headers().unwrap()[0], "名前");
        let count = reader.records().count();
        assert!(count <= 2);
        records += count;
        files += 1;
    }
    assert_eq!(records, 3);
    assert_eq!(files, 2);
    assert_eq!(
        fs::read_to_string(root.join("日本語.csv")).unwrap(),
        "名前,値\n\"改行\nあり\",1\n二,2\n三,3\n"
    );
}
#[test]
fn invalid_local_split_limit_reports_configuration_error_before_writing() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    accept_notice(root);
    let input = root.join("日本語.csv");
    let csv = "名前,値\n一,1\n";
    fs::write(&input, csv).unwrap();
    let output = root.join("destination");
    fs::create_dir(&output).unwrap();
    let existing = output.join("existing.csv");
    fs::write(&existing, "existing output").unwrap();

    for language in ["en", "ja"] {
        let result = command(root)
            .args(["split", "日本語.csv", "-o", "destination"])
            .args(["--split-rows", "1", "--count-header", "--lang", language])
            .output()
            .unwrap();
        assert_eq!(result.status.code(), Some(1));
        assert!(result.stdout.is_empty());
        let error = String::from_utf8(result.stderr).unwrap();
        let detail_label = if language == "ja" {
            "詳細:"
        } else {
            "Details:"
        };
        assert!(error.contains("Error [ODC-CONFIG-001]"));
        assert!(error.contains(detail_label));
        assert!(!error.contains("日本語.csv"));
        assert_eq!(fs::read_to_string(&input).unwrap(), csv);
        assert_eq!(fs::read_to_string(&existing).unwrap(), "existing output");
        assert_eq!(fs::read_dir(&output).unwrap().count(), 1);
    }
}

#[test]
fn utf8_profile_listing_and_error_redirect() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    accept_notice(root);
    fs::write(
        root.join("jp.kazuki.pgcsv/profiles.json"),
        r#"{"日本語設定":{},"second":{}}"#,
    )
    .unwrap();
    let list = command(root).arg("-p").output().unwrap();
    assert!(list.status.success());
    let text = String::from_utf8(list.stdout).unwrap();
    assert!(text.lines().any(|s| s == "日本語設定"));
    let error = command(root).args(["--未知"]).output().unwrap();
    assert!(!error.status.success());
    let error = String::from_utf8(error.stderr).unwrap();
    assert!(error.contains("ODC-CONFIG-001"));
    assert!(!error.contains("--未知"));
    assert!(error.contains("docs/ERRORS.md#odc-config-001"));
    let brief = command(root).output().unwrap();
    let help = command(root).arg("-h").output().unwrap();
    assert!(brief.status.success() && help.status.success());
    assert!(brief.stdout.len() < help.stdout.len());
    for flag in ["-y", "--yes"] {
        let result = command(root)
            .args(["update", "--check", flag])
            .output()
            .unwrap();
        assert!(!result.status.success());
    }
}

#[test]
fn error_report_uses_catalog_and_never_echoes_raw_details() {
    for (detail, expected, status) in [
        ("ODC-DB-002: password=private-test-secret", "ODC-DB-002", 1),
        ("ODC-NOTREAL-001: private-test-secret", "ODC-UNKNOWN-001", 1),
        ("cancel-private-test-secret", "ODC-UNKNOWN-001", 1),
        ("Cancelled", "ODC-CANCEL-001", 130),
    ] {
        let (report, exit) = pgcsv::cli::error_report(detail);
        assert!(report.contains(expected));
        assert!(report.ends_with(&expected.to_lowercase()));
        assert!(!report.contains("private-test-secret"));
        assert_eq!(exit, status);
    }
    let d = tempfile::tempdir().unwrap();
    for args in [
        vec!["--lang", "ja", "--private-test-secret"],
        vec!["--lang=ja", "--private-test-secret"],
    ] {
        let result = command(d.path()).args(args).output().unwrap();
        assert_eq!(result.status.code(), Some(1));
        let text = String::from_utf8(result.stderr).unwrap();
        assert!(text.contains("詳細: https://github.com/ours-labs/data-converter/blob/main/docs/ERRORS.md#odc-config-001"));
        assert!(!text.contains("private-test-secret"));
        assert_eq!(text.lines().count(), 2);
    }
}
#[test]
fn consent_is_explicit_and_gates_operations_before_writing() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    fs::write(root.join("日本語.csv"), "id\n1\n").unwrap();
    let command_args = ["split", "日本語.csv", "--non-interactive", "--lang", "ja"];
    let not_yet = command(root).args(command_args).output().unwrap();
    assert!(!not_yet.status.success());
    assert!(not_yet.stdout.is_empty());
    let notice = String::from_utf8(not_yet.stderr).unwrap();
    assert!(notice.contains("ODC-CONSENT-001") && notice.contains("ご利用前"));
    assert_eq!(
        fs::read_dir(root)
            .unwrap()
            .filter_map(|x| x.ok())
            .filter(|x| x.file_name().to_string_lossy().contains("split_"))
            .count(),
        0
    );
    for args in [["--help", "--lang", "ja"], ["--version", "--lang", "en"]] {
        assert!(command(root).args(args).output().unwrap().status.success());
    }
    for (language, expected) in [
        (
            "ja",
            [
                "利用規約",
                "重要事項の全文",
                "データの取扱い",
                "日本語を基準",
                "2026年11月28日 00:00（JST）",
            ],
        ),
        (
            "en",
            [
                "Terms",
                "Important information",
                "Data handling",
                "Japanese text as the reference",
                "27 November 2026 at 15:00 UTC",
            ],
        ),
    ] {
        let result = command(root)
            .args(["consent", "show", "--lang", language])
            .output()
            .unwrap();
        assert!(result.status.success());
        assert!(result.stderr.is_empty());
        let notice = String::from_utf8(result.stdout).unwrap();
        for text in expected {
            assert!(notice.contains(text));
        }
        assert!(notice.contains("MIT License"));
        assert!(notice.contains("Version: 1.0"));
        assert!(notice.contains(&format!("Accept: odc consent accept 1.0 --lang {language}")));
        assert!(notice.contains("https://github.com/ours-labs/data-converter/issues"));
        assert!(notice.contains(&pgcsv::consent::document_sha256()));
    }
    let old = command(root)
        .args(["consent", "accept", "candidate-0.2", "--lang", "ja"])
        .output()
        .unwrap();
    assert!(!old.status.success());
    assert!(
        String::from_utf8(old.stderr)
            .unwrap()
            .contains("ODC-CONSENT-001")
    );
    let receipt = root.join("jp.kazuki.pgcsv/preuse-receipt.json");
    assert!(!receipt.exists());
    assert!(!root.join("jp.kazuki.pgcsv").exists());
    fs::create_dir(root.join("jp.kazuki.pgcsv")).unwrap();
    let candidate_02_hash = "b689c381d540270026a2ea9b6570035630ec09d50c01275732f7856185d48056";
    let undated_1_0_hash = "dfd95c3249984a9786afe4d4957828f98dab8cf5a1c38226f9b5ef4b7e3520c6";
    for (version, hash) in [
        ("candidate-0.2", candidate_02_hash),
        (pgcsv::consent::VERSION, candidate_02_hash),
        (pgcsv::consent::VERSION, undated_1_0_hash),
    ] {
        let obsolete = serde_json::json!({
            "version": version,
            "document_sha256": hash,
            "language": "ja",
            "acknowledged_unix_seconds_utc": 1795745272,
        });
        fs::write(&receipt, serde_json::to_vec(&obsolete).unwrap()).unwrap();
        let result = command(root).args(command_args).output().unwrap();
        assert!(!result.status.success());
        assert!(result.stdout.is_empty());
        let error = String::from_utf8(result.stderr).unwrap();
        assert!(error.contains("ODC-CONSENT-001") && error.contains("ご利用前"));
    }
    fs::write(&receipt, "{bad").unwrap();
    assert!(
        !command(root)
            .args(command_args)
            .output()
            .unwrap()
            .status
            .success()
    );
    accept_notice(root);
    assert!(
        command(root)
            .args(command_args)
            .output()
            .unwrap()
            .status
            .success()
    );
    let bad_root = root.join("APPDATA-as-file");
    fs::write(&bad_root, "invalid storage").unwrap();
    let failure = command(bad_root.parent().unwrap())
        .env("APPDATA", &bad_root)
        .env("XDG_CONFIG_HOME", &bad_root)
        .args(["consent", "accept", pgcsv::consent::VERSION])
        .output()
        .unwrap();
    assert!(!failure.status.success());
}
