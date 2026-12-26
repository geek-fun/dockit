"""Prepare generated Tauri mobile projects without changing desktop assets."""

import argparse
import datetime
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
TAURI = ROOT / "src-tauri"
BUNDLE = json.loads((TAURI / "tauri.conf.json").read_text())["identifier"]


def prepare_ios(target, profile):
    team = os.environ["APPLE_DEVELOPMENT_TEAM"]
    decoded = plistlib.loads(subprocess.check_output(["security", "cms", "-D", "-i", profile]))
    allowed = decoded["Entitlements"]
    expires = decoded["ExpirationDate"].replace(tzinfo=datetime.timezone.utc)
    if (
        allowed.get("application-identifier") != f"{team}.{BUNDLE}"
        or allowed.get("com.apple.developer.team-identifier") != team
        or "Default" not in allowed.get("com.apple.developer.applesignin", [])
        or not allowed.get("com.apple.developer.associated-domains")
        or expires <= datetime.datetime.now(datetime.timezone.utc)
    ):
        raise SystemExit("Expected a current DocKit profile with Apple sign-in and associated domains")

    manifest = TAURI / "PrivacyInfo.xcprivacy"
    bundled = target / "dockit_iOS/PrivacyInfo.xcprivacy"
    plistlib.loads(manifest.read_bytes())
    if not bundled.exists() or bundled.read_bytes() != manifest.read_bytes():
        shutil.copyfile(manifest, bundled)
        subprocess.run(
            ["xcodegen", "generate", "--spec", target / "project.yml", "--project", target],
            cwd=target,
            check=True,
        )

    info = target / "dockit_iOS/Info.plist"
    ent = target / "dockit_iOS/dockit_iOS.entitlements"
    settings = plistlib.loads(info.read_bytes())
    rights = plistlib.loads(ent.read_bytes())
    settings["GEEKFUNAppleSignIn"] = True
    settings["NSLocalNetworkUsageDescription"] = (
        "Connect to database servers that you select on your local network."
    )
    rights["com.apple.developer.applesignin"] = ["Default"]
    info.write_bytes(plistlib.dumps(settings, sort_keys=False))
    ent.write_bytes(plistlib.dumps(rights, sort_keys=False))


def prepare_links(platform, target, profile):
    source = TAURI / f"tauri.{platform}.conf.json"
    links = json.loads(source.read_text())["plugins"]["deep-link"]["mobile"]
    links.append({"scheme": ["https"], "host": "console.geekfun.club", "path": ["/auth/return/dockit"]})
    if platform == "ios":
        client = os.getenv("GOOGLE_CLIENT_ID_DOCKIT_IOS")
        if client:
            if not re.fullmatch(r"[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com", client):
                raise SystemExit("Invalid Google iOS OAuth client ID")
            if client == os.getenv("GOOGLE_CLIENT_ID_DOCKIT_ANDROID"):
                raise SystemExit("Use the iOS client ID for the iOS callback")
            links.append({"scheme": [".".join(reversed(client.split(".")))]})
        prepare_ios(target, profile)
    elif os.environ.get("ANDROID_PACKAGE_DOCKIT") != BUNDLE:
        raise SystemExit("Expected the DocKit Play package in ANDROID_PACKAGE_DOCKIT")

    config = {"plugins": {"deep-link": {"mobile": links}}}
    (target / "account.conf.json").write_text(json.dumps(config) + "\n")


def prepare_icons(platform, target):
    resource = "Assets.xcassets/AppIcon.appiconset" if platform == "ios" else "app/src/main/res"
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(
            ["npm", "run", "tauri", "--", "icon", "app-icon.png", "--output", tmp],
            cwd=ROOT,
            check=True,
        )
        if platform == "ios":
            subprocess.run(
                ["xcrun", "swift", ROOT / "scripts/ios-app-icon.swift",
                 TAURI / "icons/icon.icns", Path(tmp) / platform],
                cwd=ROOT,
                check=True,
            )
        shutil.copytree(Path(tmp) / platform, target / resource, dirs_exist_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", choices=["ios", "android"])
    parser.add_argument("--profile", type=Path, help="DocKit provisioning profile for iOS")
    args = parser.parse_args()
    if (args.platform == "ios") != bool(args.profile):
        parser.error("Pass --profile for iOS only")
    project = TAURI / "gen" / ("apple" if args.platform == "ios" else "android")
    if not project.is_dir():
        parser.error(f"Run npm run tauri -- {args.platform} init first")
    prepare_links(args.platform, project, args.profile)
    prepare_icons(args.platform, project)
