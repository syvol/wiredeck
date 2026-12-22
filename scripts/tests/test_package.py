import hashlib
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import package


class VersionTests(unittest.TestCase):
    def test_only_matching_stable_tag_releases(self):
        self.assertEqual(package.release_version("1.2.3", "push", "refs/tags/v1.2.3", "7"), "1.2.3")
        for source, ref in (
            ("1.2.3", "refs/heads/main"),
            ("1.2.3", "refs/tags/v1.2.4"),
            ("1.2.3-dev.0", "refs/tags/v1.2.3-dev.0"),
            ("1.02.3", "refs/tags/v1.02.3"),
        ):
            with self.subTest(source=source, ref=ref), self.assertRaises(ValueError):
                package.release_version(source, "push", ref, "7")

    def test_manual_runs_never_release_even_on_a_tag(self):
        for source, expected in (("1.2.3", "1.2.4-dev.7"), ("1.3.0-dev.0", "1.3.0-dev.7")):
            version = package.release_version(source, "workflow_dispatch", "refs/tags/v1.2.3", "7")
            self.assertEqual(version, expected)

    def test_unknown_event_or_invalid_number(self):
        for event, run in (
            ("pull_request", "7"),
            ("workflow_dispatch", "0"),
            ("workflow_dispatch", "7\n"),
        ):
            with self.subTest(event=event, run=run), self.assertRaises(ValueError):
                package.release_version("1.2.3", event, "refs/heads/main", run)


class PackageTests(unittest.TestCase):
    @patch("scripts.package.host_target", return_value="windows-amd64")
    @patch("scripts.package.run")
    def test_windows_stages_only_the_versioned_installer(self, run, _host):
        def build(*args):
            work = args[args.index("--out") + 1]
            (work / "Wiredeck-setup.exe").write_bytes(b"installer")
            (work / "Wiredeck.zip").write_bytes(b"archive")

        run.side_effect = build
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            package.package({"name": "Wiredeck"}, "windows-amd64", "1.2.4-dev.7", 7, out)
            self.assertEqual(
                [p.name for p in out.iterdir()], ["Wiredeck-1.2.4-dev.7-windows-amd64-setup.exe"]
            )
            self.assertEqual(run.call_args.args[-4:], ("--app-version", "1.2.4-dev.7", "--build", "7"))

    @patch("scripts.package.host_target", return_value="windows-amd64")
    @patch("scripts.package.run")
    def test_windows_requires_compiled_installer(self, run, _host):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(ValueError, "Wiredeck-setup.exe"):
                package.package({"name": "Wiredeck"}, "windows-amd64", "1.2.3", 7, Path(tmp))
            run.assert_called_once()
            self.assertEqual(list(Path(tmp).iterdir()), [])

    @patch("scripts.package.host_target", return_value="linux-arm64")
    def test_rejects_mislabeled_architecture(self, _host):
        with self.assertRaisesRegex(ValueError, "running on linux-arm64"):
            package.package({"name": "Wiredeck"}, "linux-amd64", "1.2.3", 7, Path("."))

    @patch("scripts.package.host_target", return_value="windows-amd64")
    @patch("scripts.package.run")
    def test_release_requires_the_versioned_nsh_archive(self, run, _host):
        def build(*args):
            work = args[args.index("--out") + 1]
            (work / "Wiredeck-setup.exe").write_bytes(b"installer")
            (work / "Wiredeck.zip").write_bytes(b"unversioned")

        run.side_effect = build
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(ValueError, "Wiredeck-1.2.3-windows-x86_64.zip"):
                package.package({"name": "Wiredeck"}, "windows-amd64", "1.2.3", 7, Path(tmp))

    def test_release_verifies_native_manifest_and_all_ten_packages(self):
        config = json.loads((package.ROOT / "nsh.json").read_text(encoding="utf-8"))
        version = config["version"]
        installers = [
            f"Wiredeck-{version}-linux-amd64.AppImage",
            f"Wiredeck-{version}-linux-amd64.deb",
            f"Wiredeck-{version}-linux-arm64.AppImage",
            f"Wiredeck-{version}-linux-arm64.deb",
            f"Wiredeck-{version}-macos-arm64.dmg",
            f"Wiredeck-{version}-windows-amd64-setup.exe",
        ]
        archives = [
            f"Wiredeck-{version}-macos-aarch64.tar.gz",
            f"Wiredeck-{version}-windows-x86_64.zip",
            f"Wiredeck-{version}-linux-x86_64.tar.gz",
            f"Wiredeck-{version}-linux-aarch64.tar.gz",
        ]
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            for name in installers + archives:
                (out / name).write_bytes(name.encode())
            subprocess.run(
                [
                    "nsh",
                    "update-manifest",
                    *(out / a for a in archives),
                    "--base-url",
                    f"https://github.com/syvol/wiredeck/releases/download/v{version}",
                    "--out",
                    out,
                ],
                cwd=package.ROOT,
                check=True,
            )
            package.checksums(config, out)
            names = sorted(installers + archives + ["latest.json"])
            self.assertEqual(
                (out / "SHA256SUMS").read_text().splitlines(),
                [f"{hashlib.sha256((out / name).read_bytes()).hexdigest()}  {name}" for name in names],
            )
            extra = out / "stale.zip"
            extra.touch()
            with self.assertRaisesRegex(ValueError, "stale.zip"):
                package.checksums(config, out)
            extra.unlink()
            archive = out / archives[0]
            archive.write_bytes(b"x" * archive.stat().st_size)
            with self.assertRaisesRegex(ValueError, "manifest mismatch"):
                package.checksums(config, out)
            archive.write_bytes(archives[0].encode())
            manifest = json.loads((out / "latest.json").read_text())
            manifest["platforms"]["linux-x86_64"]["url"] = "https://example.com/wrong"
            (out / "latest.json").write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError, "manifest mismatch"):
                package.checksums(config, out)
            (out / installers[0]).write_bytes(b"")
            with self.assertRaisesRegex(ValueError, "Invalid package"):
                package.checksums(config, out)
            archive.unlink()
            with self.assertRaisesRegex(ValueError, "Missing"):
                package.checksums(config, out)
