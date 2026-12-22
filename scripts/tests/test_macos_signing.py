import os
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import call, patch

from scripts import package

SETTINGS = {
    "APPLE_SIGNING_IDENTITY": "Developer ID Application: Example (ABCDE12345)",
    "APPLE_TEAM_ID": "ABCDE12345",
    "APPLE_CERTIFICATE": "certificate-data",
    "APPLE_CERTIFICATE_PASSWORD": "certificate-password",
    "APPLE_ID": "test@example.com",
    "APPLE_PASSWORD": "app-password",
}


class SigningTests(unittest.TestCase):
    def test_only_a_manual_run_with_no_settings_can_skip_signing(self):
        self.assertFalse(package.signing_enabled("workflow_dispatch", {}))
        with self.assertRaisesRegex(ValueError, "APPLE_SIGNING_IDENTITY"):
            package.signing_enabled("push", {})
        for event in ("workflow_dispatch", "push"):
            self.assertTrue(package.signing_enabled(event, SETTINGS))
            for key in SETTINGS:
                with self.subTest(event=event, missing=key), self.assertRaisesRegex(
                    ValueError, key
                ) as err:
                    package.signing_enabled(event, {**SETTINGS, key: " "})
                self.assertNotIn(SETTINGS["APPLE_PASSWORD"], str(err.exception))

    def test_rejects_wrong_team_and_wrong_certificate_type(self):
        for identity in (
            "-",
            "Apple Development: Example (ABCDE12345)",
            "Developer ID Application: Example (ZZZZZ12345)",
        ):
            with self.subTest(identity=identity), self.assertRaisesRegex(
                ValueError, "Developer ID Application"
            ):
                package.signing_enabled("push", {**SETTINGS, "APPLE_SIGNING_IDENTITY": identity})

    @patch.dict(os.environ, {**SETTINGS, "SIGN_MACOS": "true"}, clear=True)
    @patch("scripts.package.subprocess.check_output", return_value="0 valid identities found")
    @patch("scripts.package.run")
    def test_missing_keychain_identity_stops_before_build(self, run, _identities):
        with self.assertRaisesRegex(ValueError, "keychain"):
            package.macos(["nsh", "package"], Path("."), "Wiredeck", "1.2.3")
        run.assert_not_called()

    @patch.dict(os.environ, {"GITHUB_ACTIONS": "true", "GITHUB_EVENT_NAME": "push"}, clear=True)
    def test_release_build_cannot_fall_back_to_ad_hoc(self):
        with self.assertRaisesRegex(ValueError, "without signing"):
            package.macos(["nsh", "package"], Path("."), "Wiredeck", "1.2.3")

    @patch.dict(os.environ, {**SETTINGS, "SIGN_MACOS": "true"}, clear=True)
    @patch(
        "scripts.package.subprocess.check_output",
        return_value='"' + SETTINGS["APPLE_SIGNING_IDENTITY"] + '"',
    )
    @patch("scripts.package.create_dmg")
    @patch("scripts.package.run")
    def test_signed_dev_app_is_resigned_and_verified_after_plist_edit(self, run, _dmg, _identities):
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            (work / "Wiredeck.app").mkdir()
            package.macos(["nsh", "package"], work, "Wiredeck", "1.2.4-dev.7")
            commands = [c.args for c in run.call_args_list]
            self.assertEqual(commands[0][-2:], ("--sign", SETTINGS["APPLE_SIGNING_IDENTITY"]))
            self.assertEqual(commands[1][0], "plutil")
            self.assertEqual(commands[2][-4:-1], ("--timestamp", "--options", "runtime"))
            self.assertIn(SETTINGS["APPLE_TEAM_ID"], commands[3][-2])

    @patch("scripts.package.time.sleep")
    @patch("scripts.package.subprocess.run")
    def test_only_busy_dmg_creation_is_retried(self, run, sleep):
        busy = subprocess.CompletedProcess([], 1, stderr="hdiutil: create failed - Resource busy")
        run.side_effect = [busy, busy, subprocess.CompletedProcess([], 0)]
        package.create_dmg("Wiredeck", "contents", "test.dmg")
        self.assertEqual(sleep.call_args_list, [call(5), call(10)])
        run.side_effect = [subprocess.CompletedProcess([], 1, stderr="Permission denied")]
        with self.assertRaisesRegex(ValueError, "Permission denied"):
            package.create_dmg("Wiredeck", "contents", "test.dmg")
        run.side_effect = [busy] * 3
        with self.assertRaisesRegex(ValueError, "Resource busy"):
            package.create_dmg("Wiredeck", "contents", "test.dmg")


@unittest.skipIf(os.name == "nt", "macOS packaging uses Bash and tar")
class NotarizationTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name)
        self.log = self.out / "calls"
        self.log.touch()
        self.stub("codesign", 'test -e "${!#}"')
        self.stub("sleep", "exit 0")
        self.stub(
            "xcrun",
            r"""
echo "$1 $2 $3" >> "$LOG"
case "$1 $2" in
  "notarytool submit") echo '{"id":"submission-1"}' ;;
  "notarytool wait")
    if [[ $(grep -c 'notarytool wait' "$LOG") -le $FAILURES ]]; then exit 1; fi
    printf '{"status":"%s"}\n' "$STATUS" ;;
  "notarytool log") exit 0 ;;
  "stapler staple") touch "$3.ticket"; if [[ -d "$3" ]]; then touch "$3/ticket"; fi ;;
  "stapler validate") test -e "$3.ticket" ;;
  *) exit 2 ;;
esac
""",
        )

    def stub(self, name, body):
        path = self.out / name
        path.write_text("#!/usr/bin/env bash\nset -eu\n" + body + "\n")
        path.chmod(0o755)

    def notarize(self, version, status="Accepted", failures=0):
        (self.out / package.filenames(version, "macos-arm64")[0]).touch()
        env = {
            **SETTINGS,
            "PATH": str(self.out) + os.pathsep + os.environ["PATH"],
            "LOG": str(self.log),
            "STATUS": status,
            "FAILURES": str(failures),
        }
        result = subprocess.run(
            ["bash", package.ROOT / "scripts/notarize-macos.sh", self.out, version],
            env=env,
            text=True,
            capture_output=True,
        )
        self.assertNotIn(SETTINGS["APPLE_PASSWORD"], result.stdout + result.stderr)
        return result, self.log.read_text()

    def test_wait_reuses_submission_and_staples_update_archive(self):
        archive = self.out / package.archive_name("1.2.3", "macos-arm64")
        app = self.out / "Wiredeck.app"
        app.mkdir()
        with tarfile.open(archive, "w:gz") as tar:
            tar.add(app, arcname=app.name)
        result, log = self.notarize("1.2.3", failures=1)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(log.count("notarytool submit"), 1)
        self.assertEqual(log.count("notarytool wait submission-1"), 2)
        self.assertEqual(log.count("stapler validate"), 2)
        with tarfile.open(archive) as tar:
            self.assertIn("Wiredeck.app/ticket", tar.getnames())

    def test_dev_build_only_staples_dmg(self):
        result, log = self.notarize("1.2.4-dev.7")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(log.count("stapler validate"), 1)
        self.assertNotIn("Wiredeck.app", log)

    def test_missing_release_archive_stops_before_submission(self):
        result, log = self.notarize("1.2.3")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Wiredeck-1.2.3-macos-aarch64.tar.gz", result.stderr)
        self.assertEqual(log, "")

    def test_rejection_fetches_log_without_stapling(self):
        result, log = self.notarize("1.2.4-dev.7", status="Invalid")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("notarytool log submission-1", log)
        self.assertNotIn("stapler", log)

    def test_lookup_failure_stops_after_three_attempts(self):
        result, log = self.notarize("1.2.4-dev.7", failures=3)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(log.count("notarytool submit"), 1)
        self.assertEqual(log.count("notarytool wait submission-1"), 3)
        self.assertNotIn("stapler", log)
