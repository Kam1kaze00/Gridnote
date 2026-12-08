"""Prepare the native PDF text encoder and its bundled dependency for offline use."""
import io
from pathlib import Path
import shutil
import sys
import tarfile
from prepare_web import package_bytes, root

destination = Path(sys.argv[1])
licenses = destination / "licenses"
licenses.mkdir(exist_ok=True)
cache = Path.home() / "Library/Caches/Gridnote/build"
cache.mkdir(parents=True, exist_ok=True)
with tarfile.open(fileobj=io.BytesIO(package_bytes("pdf-lib", cache)), mode="r:gz") as package:
    for member, target in [("package/dist/pdf-lib.min.js", destination / "pdf-lib.js"),
                           ("package/LICENSE.md", licenses / "pdf-lib.txt")]:
        target.write_bytes(package.extractfile(member).read())
shutil.copy(root / "web/pdf-encoding.js", destination)
shutil.copy(root / "web/assets/pdf-text.ttf", destination)
shutil.copy(root / "scripts/licenses/pdf-text-NOTICE", licenses)
