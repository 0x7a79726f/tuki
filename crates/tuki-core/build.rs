mod libjs_inputs;
mod libjs_link;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    libjs_link::link_native_libraries()?;
    tuki_transpiler::build::emit_commit_hash()?;
    tuki_transpiler::build::compile_directory("src/js")
}
