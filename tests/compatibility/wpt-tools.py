"""Extract the pinned pure-Python YAML parser and license without running package code."""

import hashlib
import json
from pathlib import Path
import sys
import tarfile


def extract(archive, destination):
    files = {}
    with tarfile.open(archive, "r:gz") as source:
        for member in source.getmembers():
            parts = Path(member.name).parts
            if not member.isfile() or len(parts) < 2:
                continue
            relative = Path(*parts[1:])
            if ".." in relative.parts or relative.is_absolute():
                raise ValueError("Unsafe dependency archive path")
            if relative != Path("LICENSE") and not (
                relative.parts[:2] == ("lib", "yaml") and relative.suffix == ".py"
            ):
                continue
            stream = source.extractfile(member)
            if stream is None:
                raise ValueError("Missing dependency archive contents")
            contents = stream.read()
            output = destination / relative
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(contents)
            files[relative.as_posix()] = hashlib.sha256(contents).hexdigest()
    if "LICENSE" not in files or "lib/yaml/__init__.py" not in files:
        raise ValueError("Incomplete YAML dependency archive")
    (destination / "files.json").write_text(json.dumps(files, sort_keys=True) + "\n")


if __name__ == "__main__":
    extract(Path(sys.argv[1]), Path(sys.argv[2]))
