"""Package Wiredeck on the host platform, or prepare and verify a CI release."""

import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NUMBER = r"(?:0|[1-9][0-9]*)"
VERSION = re.compile(rf"({NUMBER})\.({NUMBER})\.({NUMBER})(?:-dev\.({NUMBER}))?")
FORMATS = {
    "macos-arm64": (".dmg",),
    "linux-amd64": (".deb", ".AppImage"),
    "linux-arm64": (".deb", ".AppImage"),
    "windows-amd64": ("-setup.exe",),
}
# NSH uses the Rust architecture names to select an archive for this computer.
UPDATE_PLATFORMS = {
    "macos-arm64": "macos-aarch64",
    "linux-amd64": "linux-x86_64",
    "linux-arm64": "linux-aarch64",
    "windows-amd64": "windows-x86_64",
}


def release_version(source, event, ref, run):
    match = VERSION.fullmatch(source)
    if not match:
        raise ValueError(f"Invalid nsh.json version: {source}")
    major, minor, patch, dev = match.groups()
    if event == "push":
        if dev is not None or ref != f"refs/tags/v{source}":
            raise ValueError(f"Expected a stable vX.Y.Z tag matching nsh.json ({source}), got {ref}")
        return source
    if event != "workflow_dispatch" or not re.fullmatch(r"[1-9][0-9]*", run):
        raise ValueError("Expected a release tag or a manual run with a positive run number")
    # A dev version already names the next target.
    if dev is None:
        patch = int(patch) + 1
    return f"{major}.{minor}.{patch}-dev.{run}"


def host_target():
    system = {"Darwin": "macos", "Linux": "linux", "Windows": "windows"}.get(platform.system())
    machine = platform.machine().lower()
    arch = {"x86_64": "amd64", "amd64": "amd64", "aarch64": "arm64", "arm64": "arm64"}.get(machine)
    target = f"{system}-{arch}"
    if target not in FORMATS:
        raise ValueError(f"Unsupported host: {platform.system()} {machine}")
    return target


def filenames(version, target):
    return [f"Wiredeck-{version}-{target}{suffix}" for suffix in FORMATS[target]]


def archive_name(version, target):
    extension = "zip" if target.startswith("windows-") else "tar.gz"
    return f"Wiredeck-{version}-{UPDATE_PLATFORMS[target]}.{extension}"


def run(*args):
    subprocess.run(args, cwd=ROOT, check=True)


def macos(command, work, name, version):
    identity = os.environ.get("APPLE_SIGNING_IDENTITY") or "-"
    run(*command, "--arch", "arm64", "--sign", identity)
    app = work / f"{name}.app"
    if "-dev." in version:
        # Keep the prerelease in NSH so the matching stable release counts as newer.
        run(
            "plutil",
            "-replace",
            "CFBundleShortVersionString",
            "-string",
            version.split("-")[0],
            app / "Contents/Info.plist",
        )
        run("codesign", "--force", "--sign", identity, "--preserve-metadata=entitlements,flags", app)
    run("codesign", "--verify", "--deep", "--strict", app)
    # Mount just the app and an Applications shortcut, excluding NSH's intermediate files.
    contents = work / "dmg"
    contents.mkdir()
    app.rename(contents / app.name)
    (contents / "Applications").symlink_to("/Applications", target_is_directory=True)
    image = work / f"{name}.dmg"
    run("hdiutil", "create", "-volname", name, "-srcfolder", contents, "-format", "UDZO", image)
    if identity != "-":
        run("codesign", "--sign", identity, "--timestamp", image)
    run("hdiutil", "verify", image)
    return [image]


def linux(command, work):
    run(*command, "--format", "deb")
    run(*command, "--format", "appimage")
    (deb,) = work.glob("*.deb")
    (image,) = work.glob("*.AppImage")
    run("dpkg-deb", "--info", deb)
    run(image, "--appimage-version")
    return [deb, image]


def windows(command, work, name):
    # NSH still exits successfully when ISCC is missing and only the .iss and zip exist.
    run(*command)
    return [work / f"{name}-setup.exe"]


def package(config, target, version, build, output):
    host = host_target()
    if target != host:
        raise ValueError(f"Expected {target}, running on {host}")
    if not VERSION.fullmatch(version) or build < 1:
        raise ValueError("Invalid version or build number")
    system = target.split("-")[0]
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="wiredeck-") as tmp:
        work = Path(tmp)
        command = [
            "nsh",
            "package",
            "--target",
            system,
            "--out",
            work,
            "--app-version",
            version,
            "--build",
            str(build),
        ]
        if system == "macos":
            files = macos(command, work, config["name"], version)
        elif system == "linux":
            files = linux(command, work)
        else:
            files = windows(command, work, config["name"])
        names = filenames(version, target)
        if "-dev." not in version:
            archive = archive_name(version, target)
            files.append(work / archive)
            names.append(archive)
        for path, filename in zip(files, names, strict=True):
            if not path.is_file() or not path.stat().st_size:
                raise ValueError(f"Missing or empty package: {path}")
            print(f"Staging {filename}", flush=True)
            shutil.copy2(path, output / filename)


def checksums(config, directory):
    version = config["version"]
    expected = {name for target in FORMATS for name in filenames(version, target)}
    archives = {archive_name(version, t): platform for t, platform in UPDATE_PLATFORMS.items()}
    expected.update(archives)
    expected.add("latest.json")
    actual = {p.name for p in directory.iterdir() if p.name != "SHA256SUMS"}
    if actual != expected:
        raise ValueError(
            f"Missing: {sorted(expected - actual)}, unexpected: {sorted(actual - expected)}"
        )
    manifest = json.loads((directory / "latest.json").read_text(encoding="utf-8"))
    if (
        manifest.get("id") != config["id"]
        or manifest.get("version") != version
        or set(manifest.get("platforms", {})) != set(archives.values())
    ):
        raise ValueError("Update manifest does not match Wiredeck, its version or supported platforms")
    base = f"https://github.com/{config['updater']['github']}/releases/download/v{version}"
    lines = []
    for name in sorted(expected):
        path = directory / name
        if not path.is_file() or path.is_symlink() or not path.stat().st_size:
            raise ValueError(f"Invalid package: {name}")
        with path.open("rb") as f:
            digest = hashlib.file_digest(f, "sha256").hexdigest()
        if name in archives:
            entry = manifest["platforms"][archives[name]]
            if (
                entry.get("url") != f"{base}/{name}"
                or entry.get("sha256") != digest
                or entry.get("size") != path.stat().st_size
            ):
                raise ValueError(f"Update manifest mismatch: {name}")
        lines.append(f"{digest}  {name}\n")
    (directory / "SHA256SUMS").write_text("".join(lines), encoding="utf-8", newline="\n")


def main():
    config = json.loads((ROOT / "nsh.json").read_text(encoding="utf-8"))
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("prepare", help="Validate the GitHub event and output its version")
    build = commands.add_parser("build", help="Build installers for this machine")
    build.add_argument("--target", choices=FORMATS)
    build.add_argument("--version", default=config["version"])
    build.add_argument("--build", type=int, default=config["build"])
    build.add_argument("--out", type=Path, default=ROOT / "target/packages")
    verify = commands.add_parser("checksums", help="Check the complete release and write SHA256SUMS")
    verify.add_argument("directory", type=Path)
    args = parser.parse_args()
    if args.command == "prepare":
        version = release_version(
            config["version"],
            os.environ["GITHUB_EVENT_NAME"],
            os.environ["GITHUB_REF"],
            os.environ["GITHUB_RUN_NUMBER"],
        )
        if not (ROOT / config.get("icon", "")).is_file():
            raise ValueError("AppImage requires an icon. Check nsh.json and commit the icon file.")
        print(f"version={version}")
    elif args.command == "build":
        package(config, args.target or host_target(), args.version, args.build, args.out)
    else:
        checksums(config, args.directory)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from error
