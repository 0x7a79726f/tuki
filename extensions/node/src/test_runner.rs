//! The `node:test` module. The runner is implemented in JavaScript and needs no native ops.
use tuki_core::extension;

extension! {
    name = "node-test",
    dependencies = ["node", "timers", "events"],
    modules = {
        tuki {
            Private "node-test/harness" => ts("test/harness.ts"),
            Private "node-test/mock" => ts("test/mock.ts"),
            Private "node-test/mock-timers" => ts("test/mock_timers.ts"),
        }
        node {
            Strict "test" => ts("test/mod.ts"),
            Strict "test/reporters" => ts("legacy/test_reporters.ts"),
        }
    },
}
