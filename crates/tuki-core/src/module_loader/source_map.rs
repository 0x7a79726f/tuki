use std::{
    cell::{OnceCell, RefCell},
    collections::HashMap,
    fmt::Write,
    ops::Range,
    rc::{Rc, Weak},
};

use oxc_sourcemap::SourceMap;
use rquickjs::{
    Array, Ctx, Exception, Function, JsLifetime, Object, Persistent, Value, prelude::This,
};

use super::commonjs;

struct PreparedMap {
    map: SourceMap<'static>,
    lines: HashMap<u32, Range<u32>>,
    unicode_columns: HashMap<u32, Vec<(u32, u32)>>,
}

impl PreparedMap {
    fn new(map: SourceMap<'static>, generated: &str) -> Self {
        let mut lines: HashMap<u32, Range<u32>> = HashMap::new();

        // Oxc stores tokens in generated position order. Cache ranges rather
        // than copying the token array or retaining a self-referential lookup table.
        for (index, token) in map.get_tokens().enumerate() {
            let index = index as u32;

            lines
                .entry(token.get_dst_line())
                .and_modify(|range| range.end = index + 1)
                .or_insert(index..index + 1);
        }

        let mut unicode_columns = HashMap::new();

        for (line, text) in generated.lines().enumerate() {
            if text.is_ascii() {
                continue;
            }

            let mut utf16 = 0;
            let mut positions = Vec::new();

            for (byte, character) in text.char_indices() {
                positions.push((byte as u32, utf16));
                utf16 += character.len_utf16() as u32;
            }

            positions.push((text.len() as u32, utf16));
            unicode_columns.insert(line as u32, positions);
        }

        Self {
            map,
            lines,
            unicode_columns,
        }
    }

    fn lookup(&self, line: u32, byte_column: u32) -> Option<(&str, u32, u32)> {
        let column = if let Some(positions) = self.unicode_columns.get(&line) {
            let index = positions
                .partition_point(|(byte, _)| *byte <= byte_column)
                .checked_sub(1)?;

            positions[index].1
        } else {
            byte_column
        };
        let range = self.lines.get(&line)?;
        let mut lower = range.start;
        let mut upper = range.end;

        while lower < upper {
            let middle = lower + (upper - lower) / 2;

            if self.map.get_token(middle)?.get_dst_col() <= column {
                lower = middle + 1;
            } else {
                upper = middle;
            }
        }

        if lower == range.start {
            return None;
        }

        let token = self.map.get_token(lower - 1)?;
        let source = self.map.get_source(token.get_source_id()?)?;

        Some((source, token.get_src_line(), token.get_src_col()))
    }
}

enum MapRecord {
    // Built-in maps remain encoded until a stack actually visits that module.
    Embedded {
        json: &'static str,
        generated: &'static str,
        prepared: OnceCell<Option<PreparedMap>>,
    },
    Runtime(PreparedMap),
}

impl MapRecord {
    fn prepared(&self) -> Option<&PreparedMap> {
        match self {
            Self::Runtime(map) => Some(map),
            Self::Embedded {
                json,
                generated,
                prepared,
            } => prepared
                .get_or_init(|| {
                    let map = SourceMap::from_json_string(json).ok()?.into_owned();

                    Some(PreparedMap::new(map, generated))
                })
                .as_ref(),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Frame {
    Source,
    Native,
    /// The CommonJS loader built-in. Its frames sit between user modules.
    Loader,
}

/// Join formatted frames without the CommonJS loader. The loader calls each module
/// wrapper through a native `apply`, so a native frame called by the loader is
/// hidden too. Custom `Error.prepareStackTrace` hooks still receive every frame.
fn visible_frames(frames: &[(Frame, String)]) -> String {
    let mut output = String::new();

    for (index, (kind, text)) in frames.iter().enumerate() {
        let caller = frames.get(index + 1).map(|(kind, _)| *kind);
        let hidden = match kind {
            Frame::Loader => true,
            Frame::Native => caller == Some(Frame::Loader),
            Frame::Source => false,
        };

        if !hidden {
            output.push_str(text);
        }
    }

    output
}

#[derive(Clone)]
struct CallSiteMethods {
    filename: Persistent<Function<'static>>,
    function: Persistent<Function<'static>>,
    name: Persistent<Function<'static>>,
    line: Persistent<Function<'static>>,
    column: Persistent<Function<'static>>,
    native: Persistent<Function<'static>>,
}

#[derive(Default)]
struct State {
    maps: RefCell<HashMap<String, MapRecord>>,
    // CommonJS sources share their first line with the wrapper header.
    first_line_offsets: RefCell<HashMap<String, u32>>,
    methods: RefCell<Option<CallSiteMethods>>,
}

struct MapHandle(Weak<State>);

// SAFETY: This handle owns only a weak reference to host state, with no JS lifetime.
unsafe impl<'js> JsLifetime<'js> for MapHandle {
    type Changed<'to> = Self;
}

#[derive(Default)]
pub struct SourceMaps(Rc<State>);

impl SourceMaps {
    fn state(ctx: &Ctx<'_>) -> rquickjs::Result<Rc<State>> {
        ctx.userdata::<MapHandle>()
            .and_then(|handle| handle.0.upgrade())
            .ok_or_else(|| Exception::throw_message(ctx, "Source mapper is unavailable"))
    }

    pub fn register(
        ctx: &Ctx<'_>,
        identity: &str,
        map: SourceMap<'static>,
        generated: &str,
    ) -> rquickjs::Result<()> {
        Self::state(ctx)?.maps.borrow_mut().insert(
            identity.into(),
            MapRecord::Runtime(PreparedMap::new(map, generated)),
        );

        Ok(())
    }

    /// Record that `identity` was compiled after `columns` bytes of wrapper code on its
    /// first line, so reported first-line columns refer to the original source.
    pub(crate) fn register_first_line_offset(
        ctx: &Ctx<'_>,
        identity: &str,
        columns: u32,
    ) -> rquickjs::Result<()> {
        Self::state(ctx)?
            .first_line_offsets
            .borrow_mut()
            .insert(identity.into(), columns);

        Ok(())
    }

    pub fn register_builtin(
        ctx: &Ctx<'_>,
        identity: &str,
        json: &'static str,
        generated: &'static str,
    ) -> rquickjs::Result<()> {
        Self::state(ctx)?
            .maps
            .borrow_mut()
            .entry(identity.into())
            .or_insert_with(|| MapRecord::Embedded {
                json,
                generated,
                prepared: OnceCell::new(),
            });

        Ok(())
    }

    pub fn install<'js>(&self, ctx: &Ctx<'js>) -> rquickjs::Result<()> {
        ctx.store_userdata(MapHandle(Rc::downgrade(&self.0)))?;

        let error: Object = ctx.globals().get("Error")?;
        let probe = Function::new(ctx.clone(), |_: Value<'js>, sites: Array<'js>| sites)?;

        error.set("prepareStackTrace", probe)?;

        let sites: Array = ctx.eval("new Error().stack")?;
        let frame: Object = sites.get(0)?;
        let capture = |name| -> rquickjs::Result<Persistent<Function<'static>>> {
            Ok(Persistent::save(ctx, frame.get::<_, Function>(name)?))
        };

        *self.0.methods.borrow_mut() = Some(CallSiteMethods {
            filename: capture("getFileName")?,
            function: capture("getFunction")?,
            name: capture("getFunctionName")?,
            line: capture("getLineNumber")?,
            column: capture("getColumnNumber")?,
            native: capture("isNative")?,
        });

        let state = Rc::downgrade(&self.0);
        let formatter = Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>, _: Value<'js>, sites: Array<'js>| -> rquickjs::Result<String> {
                let Some(state) = state.upgrade() else {
                    return Ok(String::new());
                };
                // Calling intrinsic CallSite methods can re-enter the engine; no state borrow survives.
                let methods = state.methods.borrow().clone().ok_or_else(|| {
                    Exception::throw_message(&ctx, "Source mapper is unavailable")
                })?;
                let mut frames = Vec::with_capacity(sites.len());

                for frame in sites.iter::<Object>() {
                    let frame = frame?;
                    let filename: Option<String> = methods
                        .filename
                        .clone()
                        .restore(&ctx)?
                        .call((This(frame.clone()),))?;
                    let name: Option<String> = methods
                        .name
                        .clone()
                        .restore(&ctx)?
                        .call((This(frame.clone()),))?;
                    let line: Option<u32> = methods
                        .line
                        .clone()
                        .restore(&ctx)?
                        .call((This(frame.clone()),))?;
                    let column: Option<u32> = methods
                        .column
                        .clone()
                        .restore(&ctx)?
                        .call((This(frame.clone()),))?;
                    let native: bool = methods
                        .native
                        .clone()
                        .restore(&ctx)?
                        .call((This(frame.clone()),))?;
                    let function: Value = methods
                        .function
                        .clone()
                        .restore(&ctx)?
                        .call((This(frame),))?;
                    let function_name = name.as_deref().unwrap_or("<anonymous>");
                    let mut output = String::new();

                    if native {
                        let _ = writeln!(output, "    at {function_name} (native)");
                        frames.push((Frame::Native, output));
                        continue;
                    }

                    let file = filename.as_deref().unwrap_or("<null>");

                    // Only registered built-ins have `tuki:` identities, so user code
                    // cannot hide its own frames this way.
                    if file == commonjs::LOADER_MODULE {
                        frames.push((Frame::Loader, output));
                        continue;
                    }

                    let offset = state.first_line_offsets.borrow().get(file).copied();
                    let position = line
                        .zip(column)
                        .filter(|(line, column)| *line > 0 && *column > 0)
                        .map(|(line, column)| match offset {
                            Some(offset) if line == 1 => {
                                (line, column.saturating_sub(offset).max(1))
                            }
                            _ => (line, column),
                        });
                    let maps = state.maps.borrow();
                    let mapped = position.and_then(|(line, column)| {
                        maps.get(file)?.prepared()?.lookup(line - 1, column - 1)
                    });
                    let (file, position) = match mapped {
                        Some((source, line, column)) => (source, Some((line + 1, column + 1))),
                        None => (file, position),
                    };

                    if function.is_null() {
                        let _ = write!(output, "    at {file}");
                    } else {
                        let _ = write!(output, "    at {function_name} ({file}");
                    }

                    if let Some((line, column)) = position {
                        let _ = write!(output, ":{line}:{column}");
                    }

                    if !function.is_null() {
                        output.push(')');
                    }

                    output.push('\n');
                    frames.push((Frame::Source, output));
                }

                Ok(visible_frames(&frames))
            },
        )?;

        error.set("prepareStackTrace", formatter)
    }
}

impl Drop for SourceMaps {
    fn drop(&mut self) {
        // Intrinsic functions retain a context. Release them before the owning runtime.
        self.0.methods.borrow_mut().take();
    }
}

#[cfg(test)]
mod tests {
    use oxc_sourcemap::SourceMapBuilder;

    use super::PreparedMap;

    #[test]
    fn lookup_converts_engine_byte_columns_to_source_map_utf16_columns() {
        let mut builder = SourceMapBuilder::default();
        let source = builder.add_source_and_content("original.ts", "");

        builder.add_token(0, 3, 4, 6, Some(source), None);
        builder.add_token(0, 7, 8, 10, Some(source), None);

        let map = PreparedMap::new(builder.into_owned_sourcemap().into(), "😀x;call()");

        // The semicolon is byte 5 but UTF-16 column 3. Using byte 7 as
        // a source-map column would incorrectly select the second token.
        assert_eq!(map.lookup(0, 5), Some(("original.ts", 4, 6)));
        assert_eq!(map.lookup(0, 2), None);
        assert_eq!(map.lookup(1, 5), None);
    }

    #[test]
    fn unmapped_segments_do_not_inherit_the_previous_source_location() {
        let mut builder = SourceMapBuilder::default();
        let source = builder.add_source_and_content("original.ts", "");

        builder.add_token(0, 0, 1, 2, Some(source), None);
        builder.add_token(0, 4, 0, 0, None, None);

        let map = PreparedMap::new(builder.into_owned_sourcemap().into(), "mapped unmapped");

        assert_eq!(map.lookup(0, 0), Some(("original.ts", 1, 2)));
        assert_eq!(map.lookup(0, 4), None);
    }
}
