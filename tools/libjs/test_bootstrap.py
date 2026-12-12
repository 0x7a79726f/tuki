import contextlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import bootstrap


class WindowsBuildTests(unittest.TestCase):
    def test_windows_icu_retains_sources_and_objects_on_retry(self):
        with tempfile.TemporaryDirectory(prefix="tuki-icu-resume-") as directory:
            root = Path(directory)
            source = root / f"icu-source-{bootstrap.ICU_VERSION}"
            build = root / f"icu-build-{bootstrap.ICU_VERSION}"
            source.mkdir()
            build.mkdir()
            (root / "icu").mkdir()
            (source / ".archive-sha256").write_text(bootstrap.ICU_SHA256)
            retained = build / "retained.obj"
            retained.write_bytes(b"compiled object")
            with (
                patch.object(bootstrap, "configuration", return_value={"version": 1}),
                patch.object(bootstrap, "download"),
                patch.object(bootstrap.tarfile, "open") as extract,
                patch.object(bootstrap, "run") as run,
            ):
                tools = {"CC": "clang-cl", "CXX": "clang-cl"}
                run.side_effect = RuntimeError("interrupted")
                with self.assertRaises(RuntimeError):
                    bootstrap.build_icu(root, "x86_64-pc-windows-msvc", tools, 4)
                run.side_effect = None
                bootstrap.build_icu(root, "x86_64-pc-windows-msvc", tools, 4)
                extract.assert_not_called()
                self.assertEqual(retained.read_bytes(), b"compiled object")

    def test_native_rust_and_cpp_builds_do_not_overlap(self):
        with (
            patch.object(bootstrap, "run") as run,
            patch.object(bootstrap, "rust_toolchain", return_value="test"),
        ):
            bootstrap.build_native(Path("build-root"), "x86_64-pc-windows-msvc",
                                   {"CC": "clang-cl", "CXX": "clang-cl"}, Path("icu"), 4)
        self.assertEqual(run.call_count, 3)
        self.assertIn("libgc_rust-build", run.call_args_list[1].args[0])
        self.assertIn("LibGC", run.call_args_list[2].args[0])
        for call in run.call_args_list:
            self.assertEqual(call.kwargs["env"]["CARGO_BUILD_JOBS"], "4")

    def test_native_toolchain_is_a_portable_copy(self):
        toolchain = bootstrap.NATIVE_SOURCE / "rust-toolchain.toml"
        self.assertFalse(toolchain.is_symlink())
        self.assertEqual(toolchain.read_text(), (bootstrap.REPOSITORY / "rust-toolchain.toml").read_text())

    def test_native_x64_target_and_compiler(self):
        with (
            patch.object(bootstrap.platform, "system", return_value="Windows"),
            patch.object(bootstrap.platform, "machine", return_value="AMD64"),
        ):
            self.assertEqual(bootstrap.host_target(), "x86_64-pc-windows-msvc")
        with patch.dict(os.environ, {}, clear=True):
            tools = bootstrap.toolchain("x86_64-pc-windows-msvc")
        self.assertEqual(tools["CC"], "clang-cl")
        self.assertEqual(tools["CXX"], "clang-cl")

    def test_windows_arm_is_not_silently_built_as_x64(self):
        with (
            patch.object(bootstrap.platform, "system", return_value="Windows"),
            patch.object(bootstrap.platform, "machine", return_value="ARM64"),
            self.assertRaises(SystemExit),
        ):
            bootstrap.host_target()

    def test_sdk_changes_invalidate_windows_cache(self):
        tools = {"CXX": "clang-cl", "CXXFLAGS": "-march=x86-64-v2"}
        with patch.object(bootstrap, "output", return_value="test version"):
            with patch.dict(os.environ, {"WindowsSDKVersion": "first"}):
                first = bootstrap.configuration("x86_64-pc-windows-msvc", tools)
            with patch.dict(os.environ, {"WindowsSDKVersion": "second"}):
                second = bootstrap.configuration("x86_64-pc-windows-msvc", tools)
        self.assertNotEqual(first, second)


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
