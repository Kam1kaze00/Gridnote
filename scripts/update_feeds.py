"""Sign the installable release metadata with the publisher's Gridnote Keychain key."""
import base64
import hashlib
import json
import plistlib
import subprocess
import xml.etree.ElementTree as ET

ACCOUNT = "app.gridnote.notebook.releases"
RELEASES = "https://github.com/Kam1kaze00/Gridnote/releases/download"
NS = "http://www.andymatuschak.org/xml-namespaces/sparkle"


def sign_release(archives, scratch, tools, info_file):
    info = plistlib.loads(info_file.read_bytes())
    key = subprocess.check_output([tools / "generate_keys", "--account", ACCOUNT, "-p"], text=True).strip()
    if key != info["SUPublicEDKey"]:
        raise ValueError("The release signing key must match the public key in Gridnote.")
    sign = [tools / "sign_update", "--account", ACCOUNT]
    version = info["CFBundleShortVersionString"]
    ET.register_namespace("sparkle", NS)
    for arch in ("arm64", "x86_64"):
        archive = archives / f"Gridnote-macOS-{arch}.zip"
        rss = ET.Element("rss", version="2.0")
        channel = ET.SubElement(rss, "channel")
        ET.SubElement(channel, "title").text = "Gridnote"
        item = ET.SubElement(channel, "item")
        ET.SubElement(item, "title").text = f"Gridnote {version}"
        ET.SubElement(item, f"{{{NS}}}version").text = info["CFBundleVersion"]
        ET.SubElement(item, f"{{{NS}}}shortVersionString").text = version
        ET.SubElement(item, f"{{{NS}}}minimumSystemVersion").text = info["LSMinimumSystemVersion"]
        signature = subprocess.check_output([*sign, "-p", archive], text=True).strip()
        ET.SubElement(item, "enclosure", {"url": f"{RELEASES}/v{version}/{archive.name}",
                      "type": "application/octet-stream", "length": str(archive.stat().st_size),
                      f"{{{NS}}}edSignature": signature})
        feed = archives / f"mac-{arch}.xml"
        ET.ElementTree(rss).write(feed, encoding="utf-8", xml_declaration=True)
        subprocess.run([*sign, feed], check=True)
        subprocess.run([*sign, "--verify", feed], check=True)
    files = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in archives.glob("Gridnote-*.zip")
             if p.name.startswith(("Gridnote-windows-", "Gridnote-linux-"))}
    message = scratch / "desktop-manifest.json"
    message.write_bytes(json.dumps({"version": version, "files": files}, sort_keys=True).encode())
    signature = subprocess.check_output([*sign, "-p", message], text=True).strip()
    (archives / "desktop-update.json").write_text(json.dumps({
        "payload": base64.b64encode(message.read_bytes()).decode(), "signature": signature}))
