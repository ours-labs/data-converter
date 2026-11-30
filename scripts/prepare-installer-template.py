"""Generate a narrow, hash-pinned overlay of Tauri's NSIS 2.12.1 template."""
from argparse import ArgumentParser
import hashlib
import json
from pathlib import Path
import re

VERSION = "2.12.1"
UPSTREAM_SHA256 = "dabed59013b1d78b879a1a85bc7f2eed2993b33a9a90cdabe5946de3d3950597"


def replace_once(source: str, anchor: str, replacement: str) -> str:
    if source.count(anchor) != 1:
        raise ValueError(f"Unexpected installer template anchor: {anchor}")
    return source.replace(anchor, replacement, 1)


def nsis_path(path: Path) -> str:
    return str(path.resolve()).replace("$", "$$")


def generate(project: Path, upstream: Path, odc: Path, output: Path) -> None:
    if not odc.is_file():
        raise FileNotFoundError("Installer acknowledgement command is missing")
    package = json.loads((project / "package-lock.json").read_text(encoding="utf-8"))
    if package["packages"]["node_modules/@tauri-apps/cli"]["version"] != VERSION:
        raise ValueError("Validate the NSIS overlay against the new pinned Tauri CLI")
    raw = upstream.read_bytes()
    if hashlib.sha256(raw).hexdigest() != UPSTREAM_SHA256:
        raise ValueError("Unexpected upstream Tauri installer template SHA-256")
    template = raw.decode("utf-8").replace("\r\n", "\n")
    output.mkdir(parents=True, exist_ok=True)

    agreement = (project / "src-tauri/windows/preuse.nsh").read_text(encoding="utf-8")
    version_source = (project / "src/consent.rs").read_text(encoding="utf-8")
    match = re.search(r'^pub const VERSION: &str = "([A-Za-z0-9.-]+)";$', version_source, re.MULTILINE)
    if match is None:
        raise ValueError("Could not resolve the acknowledgement version")
    version = match.group(1)
    agreement = replace_once(agreement, "@odc-version@", version)
    for language in ("en", "ja"):
        notice = (project / f"docs/preuse/important-{language}.txt").read_text(encoding="utf-8")
        if version not in notice:
            raise ValueError(f"The {language} notice does not contain the acknowledgement version")
        sections = notice.strip().split("\n===\n")
        if len(sections) != 4 or any(not section.strip() for section in sections):
            raise ValueError("The notice must include the overview, Terms, Important information and Data handling")
        summary = sections.pop(0).strip().replace("$", "$$").replace('"', '$\\"')
        agreement = replace_once(agreement, f"@summary-{language}@", summary.replace("\n", "$\\r$\\n"))
    agreement = replace_once(agreement, "@odc-exe@", nsis_path(odc))
    module = output / "preuse.nsh"
    module.write_text(agreement, encoding="utf-8-sig")
    # Add the page before maintenance can invoke uninstall, and guard unattended
    # execution before the WebView2 or product installation sections can run.
    template = replace_once(template, "Var OldMainBinaryName\n",
        f'Var OldMainBinaryName\n!include "{nsis_path(module)}"\n')
    template = replace_once(template, "!insertmacro MUI_PAGE_WELCOME",
        '!define MUI_WELCOMEPAGE_TITLE "Welcome to OURS Labs."\n!insertmacro MUI_PAGE_WELCOME\nPage custom OdcPreuseShow OdcPreuseLeave')
    template = replace_once(template, '  $\u007bGetOptions\u007d $CMDLINE "/NS" $NoShortcutMode',
        '  Call OdcPreuseCheckUnattended\n  $\u007bGetOptions\u007d $CMDLINE "/NS" $NoShortcutMode')
    template = replace_once(template, "!insertmacro MUI_PAGE_FINISH",
        '!define MUI_FINISHPAGE_TITLE "You’re all set."\n!define MUI_FINISHPAGE_TEXT "Thank you for choosing OURS Labs."\n!insertmacro MUI_PAGE_FINISH')
    (output / "installer.nsi").write_text(template, encoding="utf-8")


def main() -> None:
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path)
    parser.add_argument("odc", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    generate(Path(__file__).resolve().parents[1], args.upstream, args.odc, args.output)


if __name__ == "__main__":
    main()
