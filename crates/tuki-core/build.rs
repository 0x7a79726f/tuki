fn main() -> Result<(), Box<dyn std::error::Error>> {
    tuki_transpiler::build::emit_commit_hash()?;
    tuki_transpiler::build::compile_directory("src/js")
}
