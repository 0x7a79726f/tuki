import contextlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import bootstrap


class NativeBuildCacheTests(unittest.TestCase):
    def test_configuration_survives_json_round_trip(self):
        tools = {"CXX": "clang++", "CXXFLAGS": "-march=x86-64-v2"}

        with patch.object(bootstrap, "output", return_value="test tool version"):
            configuration = bootstrap.configuration("x86_64-unknown-linux-gnu", tools)

        self.assertEqual(configuration, json.loads(json.dumps(configuration)))

    def test_unchanged_inputs_reuse_the_build_and_changed_inputs_rebuild(self):
        with tempfile.TemporaryDirectory(prefix="tuki-native-cache-") as directory:
            root = Path(directory)
            source = root / "source"
            source.mkdir()
            bridge = source / "bridge.cpp"
            bridge.write_text("int bridge() { return 1; }\n")
            target = "x86_64-unknown-linux-gnu"
            configuration = {"version": 1, "target": target}

            with (
                patch.object(bootstrap, "NATIVE_SOURCE", source),
                patch.object(bootstrap, "fetch_sources"),
                patch.object(bootstrap, "host_target", return_value=target),
                patch.object(bootstrap, "toolchain", return_value={}),
                patch.object(bootstrap, "configuration", return_value=configuration),
                patch.object(bootstrap, "build_icu", return_value=root / "icu"),
                patch.object(bootstrap, "build_native") as build,
                patch.dict(os.environ, {"TUKI_LIBJS_NATIVE_DIR": str(root / "native")}),
                patch("sys.argv", ["bootstrap.py"]),
                contextlib.redirect_stdout(io.StringIO()),
            ):
                bootstrap.main()
                self.assertEqual(build.call_count, 1)

                stamp = root / "native" / target / "configuration.json"
                first_stamp = stamp.stat().st_mtime_ns

                bootstrap.main()
                self.assertEqual(build.call_count, 1)
                self.assertEqual(stamp.stat().st_mtime_ns, first_stamp)

                bridge.write_text("int bridge() { return 2; }\n")
                bootstrap.main()
                self.assertEqual(build.call_count, 2)


if __name__ == "__main__":
    unittest.main()
