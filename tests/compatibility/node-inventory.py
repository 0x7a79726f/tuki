"""Ask the pinned Node runner for its tests without running or building Node."""

import contextlib
import importlib.util
import io
import json
from pathlib import Path
import sys
from types import SimpleNamespace

source = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(source / "tools"))
spec = importlib.util.spec_from_file_location("test", source / "tools/test.py")
runner = importlib.util.module_from_spec(spec)
sys.modules["test"] = runner
spec.loader.exec_module(runner)
context = SimpleNamespace(node_args=[], repeat=1, GetVm=lambda *_: "/not-a-node-build")
entries = []
errors = []

for directory in sorted((source / "test").iterdir()):
    if not (directory / "testcfg.py").exists():
        continue

    try:
        with contextlib.redirect_stdout(io.StringIO()):
            repository = runner.TestRepository(str(directory))
            configuration = repository.GetConfiguration(context)
            tests = configuration.ListTests([directory.name], [], "x64", "release")

        for test in tests:
            entries.append({
                "file": Path(test.file).relative_to(source).as_posix(),
                "section": directory.name,
                "runnerClass": type(test).__name__,
                "additionalFlags": getattr(test, "additional_flags", []),
            })
    except Exception as error:
        errors.append({"section": directory.name, "reason": str(error)})

print(json.dumps({"entries": entries, "errors": errors}, sort_keys=True))
