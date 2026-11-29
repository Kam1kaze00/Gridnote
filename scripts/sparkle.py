"""Extract the pinned Sparkle distribution, including its signed release tools."""
import argparse
import hashlib
import os
import shutil
import tempfile
import urllib.request
import subprocess
from pathlib import Path

VERSION = "2.10.1"
DIGEST = "1a856d2a9edb8e628de88121d7be04cf0e2167f8641650b78fca00b14244cf27"


def extract(destination):
    cache = Path.home() / "Library/Caches/GridnoteBuild"
    cache.mkdir(parents=True, exist_ok=True)
    archive = cache / f"Sparkle-{VERSION}.tar.xz"
    if not archive.exists() or hashlib.sha256(archive.read_bytes()).hexdigest() != DIGEST:
        with tempfile.TemporaryDirectory(dir=cache) as temporary, (Path(temporary) / "download").open("wb") as download:
            url = f"https://github.com/sparkle-project/Sparkle/releases/download/{VERSION}/{archive.name}"
            with urllib.request.urlopen(url, timeout=60) as response:
                shutil.copyfileobj(response, download)
            download.flush()
            if hashlib.sha256(Path(download.name).read_bytes()).hexdigest() != DIGEST:
                raise ValueError("Sparkle download did not match the pinned checksum")
            # Atomic publication lets simultaneous builds share the download.
            os.replace(download.name, archive)
    destination.mkdir(parents=True, exist_ok=True)
    subprocess.run(["tar", "-xJf", archive, "-C", destination, "Sparkle.framework", "bin", "LICENSE"], check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    extract(parser.parse_args().destination)
