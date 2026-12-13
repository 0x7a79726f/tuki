//! The extglob syntax tree, ported from `src/ast.ts` in minimatch 10.2.6 as bundled with
//! Node.js v24.22.1. Nodes live in an arena because upstream keeps parent links and
//! copies negated subtrees into their following siblings. Part lists live in a separate
//! arena because upstream's `#usurp()` makes two nodes share one array, and negation
//! filling observes that sharing.

use super::{
    GlobError, MAX_DEPTH, Units, class::parse_class, regexp_escape, to_lower_case, to_upper_case,
    unescape, units,
};

const BACKSLASH: u16 = b'\\' as u16;
const OPEN: u16 = b'(' as u16;
const CLOSE: u16 = b')' as u16;
const BAR: u16 = b'|' as u16;
const BANG: u16 = b'!' as u16;
const STAR: u16 = b'*' as u16;
const PLUS: u16 = b'+' as u16;
const QUESTION: u16 = b'?' as u16;
const AT: u16 = b'@' as u16;
const OPEN_BRACKET: u16 = b'[' as u16;
const CLOSE_BRACKET: u16 = b']' as u16;
const CARET: u16 = b'^' as u16;
const DOT: u16 = b'.' as u16;

const START_NO_TRAVERSAL: &str = r"(?!(?:^|/)\.\.?(?:$|/))";
const START_NO_DOT: &str = r"(?!\.)";
const QMARK: &str = "[^/]";
const STAR_SOURCE: &str = "[^/]*?";
const STAR_NO_EMPTY: &str = "[^/]+?";

/// minimatch's `maxExtglobRecursion` default. Deeper extglobs are literal text unless
/// their parent can adopt them.
const MAX_EXTGLOB_RECURSION: usize = 2;

/// How many times `#flatten()` rescans one extglob.
const MAX_FLATTEN_ITERATIONS: usize = 10;

fn is_extglob_type(unit: u16) -> bool {
    matches!(unit, BANG | QUESTION | PLUS | STAR | AT)
}

fn is_regexp_special(unit: u16) -> bool {
    "().*{}+?[]^$\\!"
        .encode_utf16()
        .any(|special| special == unit)
}

/// `adoptionMap`: extglob types whose single alternative a parent replaces with the
/// child's alternatives.
fn can_adopt_type(parent: u16, child: u16) -> bool {
    match parent {
        BANG => child == AT,
        QUESTION => matches!(child, QUESTION | AT),
        AT => child == AT,
        STAR => matches!(child, STAR | PLUS | QUESTION | AT),
        PLUS => matches!(child, PLUS | AT),
        _ => false,
    }
}

/// `adoptionWithSpaceMap`: like `adoptionMap`, after adding an empty alternative.
fn can_adopt_type_with_space(parent: u16, child: u16) -> bool {
    match parent {
        BANG | AT => child == QUESTION,
        PLUS => matches!(child, QUESTION | STAR),
        _ => false,
    }
}

/// `adoptionAnyMap`: child types that do not count toward `maxExtglobRecursion`.
fn can_adopt_any_type(parent: u16, child: u16) -> bool {
    match parent {
        BANG | QUESTION | AT => matches!(child, QUESTION | AT),
        STAR => matches!(child, STAR | PLUS | QUESTION | AT),
        PLUS => matches!(child, PLUS | AT | QUESTION | STAR),
        _ => false,
    }
}

/// `usurpMap`: the type a parent takes when it replaces its only child.
fn usurped_type(parent: u16, child: u16) -> Option<u16> {
    match (parent, child) {
        (BANG, BANG) => Some(AT),
        (QUESTION, STAR | PLUS) => Some(STAR),
        (AT, BANG | QUESTION | AT | STAR | PLUS) => Some(child),
        (PLUS, QUESTION | STAR) => Some(STAR),
        _ => None,
    }
}

type NodeId = usize;
type ListId = usize;

#[derive(Clone)]
enum Part {
    Text(Units),
    Node(NodeId),
}

struct Node {
    kind: Option<u16>,
    parts: ListId,
    parent: Option<NodeId>,
    /// The parent's part count when this node was created. Upstream does not update it
    /// when parts move, and `isStart()`, `isEnd()` and negation filling read it as is.
    parent_index: usize,
    has_magic: bool,
    unicode: bool,
    empty_extglob: bool,
    text: Option<Units>,
}

/// The result of `toRegExpSource()`.
pub(super) struct Source {
    pub regexp: Units,
    pub body: Units,
    pub has_magic: bool,
    pub unicode: bool,
}

/// What `toMMPattern()` returns for one path segment.
pub(super) enum Segment {
    /// The unescaped literal, when the segment has no magic.
    Literal(Units),
    /// The regular expression body without `^` and `$`.
    Pattern { source: Units, unicode: bool },
}

pub(super) struct Ast {
    nodes: Vec<Node>,
    lists: Vec<Vec<Part>>,
    negations: Vec<NodeId>,
    filled_negations: bool,
    nocase: bool,
    nocase_magic_only: bool,
}

const ROOT: NodeId = 0;

impl Ast {
    /// Parses one path segment, like `AST.fromGlob()`.
    pub fn from_glob(
        pattern: &[u16],
        nocase: bool,
        nocase_magic_only: bool,
    ) -> Result<Self, GlobError> {
        let mut ast = Self {
            nodes: Vec::new(),
            lists: Vec::new(),
            negations: Vec::new(),
            filled_negations: false,
            nocase,
            nocase_magic_only,
        };

        ast.add_node(None, None);
        ast.parse(pattern, ROOT, 0, 0, 0)?;

        Ok(ast)
    }

    fn parts(&self, node: NodeId) -> &Vec<Part> {
        &self.lists[self.nodes[node].parts]
    }

    fn parts_mut(&mut self, node: NodeId) -> &mut Vec<Part> {
        let list = self.nodes[node].parts;

        &mut self.lists[list]
    }

    fn part(&self, node: NodeId, index: usize) -> Option<Part> {
        self.parts(node).get(index).cloned()
    }

    fn new_list(&mut self, parts: Vec<Part>) -> ListId {
        self.lists.push(parts);
        self.lists.len() - 1
    }

    fn add_node(&mut self, kind: Option<u16>, parent: Option<NodeId>) -> NodeId {
        let id = self.nodes.len();
        let parent_index = parent.map_or(0, |parent| self.parts(parent).len());
        let parts = self.new_list(Vec::new());

        self.nodes.push(Node {
            kind,
            parts,
            parent,
            parent_index,
            has_magic: kind.is_some(),
            unicode: false,
            empty_extglob: false,
            text: None,
        });

        if kind == Some(BANG) && !self.filled_negations {
            self.negations.push(id);
        }

        id
    }

    fn push_text(&mut self, node: NodeId, text: Units) {
        if !text.is_empty() {
            self.parts_mut(node).push(Part::Text(text));
        }
    }

    fn push_node(&mut self, node: NodeId, child: NodeId) {
        self.parts_mut(node).push(Part::Node(child));
    }

    /// The child node when `node` is an alternative holding exactly one extglob.
    fn only_extglob_child(&self, node: NodeId) -> Option<(NodeId, u16)> {
        if self.nodes[node].kind.is_some() {
            return None;
        }

        let [Part::Node(child)] = self.parts(node).as_slice() else {
            return None;
        };

        self.nodes[*child].kind.map(|kind| (*child, kind))
    }

    /// Follows `#parseAST`, returning the index after the parsed text.
    fn parse(
        &mut self,
        glob: &[u16],
        node: NodeId,
        position: usize,
        extglob_depth: usize,
        depth: usize,
    ) -> Result<usize, GlobError> {
        if depth > MAX_DEPTH {
            return Err(GlobError::StackOverflow);
        }

        let mut escaping = false;
        let mut in_brace = false;
        let mut brace_start = 0;
        let mut brace_negated = false;

        let Some(kind) = self.nodes[node].kind else {
            let mut index = position;
            let mut accumulated = Units::new();

            while index < glob.len() {
                let unit = glob[index];

                index += 1;

                if escaping || unit == BACKSLASH {
                    escaping = !escaping;
                    accumulated.push(unit);
                    continue;
                }

                if in_brace {
                    if index == brace_start + 1 {
                        if unit == CARET || unit == BANG {
                            brace_negated = true;
                        }
                    } else if unit == CLOSE_BRACKET && !(index == brace_start + 2 && brace_negated)
                    {
                        in_brace = false;
                    }

                    accumulated.push(unit);
                    continue;
                } else if unit == OPEN_BRACKET {
                    in_brace = true;
                    brace_start = index;
                    brace_negated = false;
                    accumulated.push(unit);
                    continue;
                }

                let recurse = is_extglob_type(unit)
                    && glob.get(index) == Some(&OPEN)
                    && extglob_depth <= MAX_EXTGLOB_RECURSION;

                if recurse {
                    self.push_text(node, std::mem::take(&mut accumulated));

                    let extglob = self.add_node(Some(unit), Some(node));

                    index = self.parse(glob, extglob, index, extglob_depth + 1, depth + 1)?;
                    self.push_node(node, extglob);
                    continue;
                }

                accumulated.push(unit);
            }

            self.push_text(node, accumulated);

            return Ok(index);
        };

        let mut index = position + 1;
        let mut part = self.add_node(None, Some(node));
        let mut alternatives = Vec::new();
        let mut accumulated = Units::new();

        while index < glob.len() {
            let unit = glob[index];

            index += 1;

            if escaping || unit == BACKSLASH {
                escaping = !escaping;
                accumulated.push(unit);
                continue;
            }

            if in_brace {
                if index == brace_start + 1 {
                    if unit == CARET || unit == BANG {
                        brace_negated = true;
                    }
                } else if unit == CLOSE_BRACKET && !(index == brace_start + 2 && brace_negated) {
                    in_brace = false;
                }

                accumulated.push(unit);
                continue;
            } else if unit == OPEN_BRACKET {
                in_brace = true;
                brace_start = index;
                brace_negated = false;
                accumulated.push(unit);
                continue;
            }

            if is_extglob_type(unit) && glob.get(index) == Some(&OPEN) {
                let adoptable = can_adopt_any_type(kind, unit);

                if extglob_depth <= MAX_EXTGLOB_RECURSION || adoptable {
                    let next_depth = if adoptable {
                        extglob_depth
                    } else {
                        extglob_depth + 1
                    };

                    self.push_text(part, std::mem::take(&mut accumulated));

                    let extglob = self.add_node(Some(unit), Some(part));

                    self.push_node(part, extglob);
                    index = self.parse(glob, extglob, index, next_depth, depth + 1)?;
                    continue;
                }
            }

            if unit == BAR {
                self.push_text(part, std::mem::take(&mut accumulated));
                alternatives.push(part);
                part = self.add_node(None, Some(node));
                continue;
            }

            if unit == CLOSE {
                if accumulated.is_empty() && self.parts(node).is_empty() {
                    self.nodes[node].empty_extglob = true;
                }

                self.push_text(part, std::mem::take(&mut accumulated));
                alternatives.push(part);

                for alternative in alternatives {
                    self.push_node(node, alternative);
                }

                return Ok(index);
            }

            accumulated.push(unit);
        }

        // An unclosed extglob is literal text from its type character on.
        let text = glob[position - 1..].to_vec();
        let list = self.new_list(vec![Part::Text(text)]);
        let current = &mut self.nodes[node];

        current.kind = None;
        current.has_magic = false;
        current.parts = list;

        Ok(index)
    }

    fn render_node(&mut self, node: NodeId) -> Units {
        if let Some(text) = &self.nodes[node].text {
            return text.clone();
        }

        let kind = self.nodes[node].kind;
        let mut text = Units::new();

        if let Some(kind) = kind {
            text.push(kind);
            text.push(OPEN);
        }

        for index in 0..self.parts(node).len() {
            if index > 0 && kind.is_some() {
                text.push(BAR);
            }

            match self.part(node, index) {
                Some(Part::Text(part)) => text.extend(part),
                Some(Part::Node(child)) => text.extend(self.render_node(child)),
                None => {}
            }
        }

        if kind.is_some() {
            text.push(CLOSE);
        }

        self.nodes[node].text = Some(text.clone());
        text
    }

    /// `#flatten()`: merges nested extglobs that upstream can express with one level,
    /// such as `+(+(a))`.
    fn flatten(&mut self, node: NodeId) {
        if self.nodes[node].kind.is_none() {
            let mut index = 0;

            while let Some(part) = self.part(node, index) {
                if let Part::Node(child) = part {
                    self.flatten(child);
                }

                index += 1;
            }

            self.nodes[node].text = None;
            return;
        }

        for _ in 0..MAX_FLATTEN_ITERATIONS {
            let mut done = true;
            let mut index = 0;

            while let Some(part) = self.part(node, index) {
                if let Part::Node(child) = part {
                    self.flatten(child);

                    if self.can_adopt(node, child, can_adopt_type) {
                        done = false;
                        self.adopt(node, child, index);
                    } else if self.can_adopt(node, child, can_adopt_type_with_space) {
                        done = false;
                        self.adopt_with_space(node, child, index);
                    } else if let Some(kind) = self.usurping_type(node, child) {
                        done = false;
                        self.usurp(node, child, kind);
                    }
                }

                index += 1;
            }

            if done {
                break;
            }
        }

        self.nodes[node].text = None;
    }

    fn can_adopt(&self, node: NodeId, child: NodeId, adoptable: fn(u16, u16) -> bool) -> bool {
        let Some(kind) = self.nodes[node].kind else {
            return false;
        };

        self.only_extglob_child(child)
            .is_some_and(|(_, child_kind)| adoptable(kind, child_kind))
    }

    fn adopt(&mut self, node: NodeId, child: NodeId, index: usize) {
        let Some((grandchild, _)) = self.only_extglob_child(child) else {
            return;
        };
        let adopted = self.parts(grandchild).clone();

        for part in &adopted {
            if let Part::Node(id) = part {
                self.nodes[*id].parent = Some(node);
            }
        }

        self.parts_mut(node).splice(index..=index, adopted);
        self.nodes[node].text = None;
    }

    fn adopt_with_space(&mut self, node: NodeId, child: NodeId, index: usize) {
        let Some((grandchild, _)) = self.only_extglob_child(child) else {
            return;
        };
        let blank = self.add_node(None, Some(grandchild));

        // Upstream pushes the empty string directly, bypassing `push()`.
        self.parts_mut(blank).push(Part::Text(Units::new()));
        self.push_node(grandchild, blank);
        self.adopt(node, child, index);
    }

    fn usurping_type(&self, node: NodeId, child: NodeId) -> Option<u16> {
        let kind = self.nodes[node].kind?;

        if self.parts(node).len() != 1 {
            return None;
        }

        let (_, child_kind) = self.only_extglob_child(child)?;

        usurped_type(kind, child_kind)
    }

    fn usurp(&mut self, node: NodeId, child: NodeId, kind: u16) {
        let Some((grandchild, _)) = self.only_extglob_child(child) else {
            return;
        };
        let list = self.nodes[grandchild].parts;

        self.nodes[node].parts = list;

        for index in 0..self.lists[list].len() {
            if let Part::Node(id) = self.lists[list][index] {
                self.nodes[id].parent = Some(node);
            }
        }

        let current = &mut self.nodes[node];

        current.kind = Some(kind);
        current.text = None;
        current.empty_extglob = false;
    }

    /// Copies each negated extglob's following siblings into its alternatives, so that
    /// `!(a)b` cannot match `ab`.
    fn fill_negations(&mut self) {
        if self.filled_negations {
            return;
        }

        self.render_node(ROOT);
        self.filled_negations = true;

        while let Some(negation) = self.negations.pop() {
            if self.nodes[negation].kind != Some(BANG) {
                continue;
            }

            let mut child = negation;
            let mut parent = self.nodes[child].parent;

            while let Some(ancestor) = parent {
                let mut index = self.nodes[child].parent_index + 1;

                while self.nodes[ancestor].kind.is_none() && index < self.parts(ancestor).len() {
                    let mut alternative = 0;

                    while let Some(part) = self.part(negation, alternative) {
                        // Extglob alternatives are always nodes.
                        if let Part::Node(alternative) = part {
                            self.copy_in(alternative, ancestor, index);
                        }

                        alternative += 1;
                    }

                    index += 1;
                }

                child = ancestor;
                parent = self.nodes[child].parent;
            }
        }
    }

    /// `copyIn()` of `source`'s part at `index` into `target`.
    fn copy_in(&mut self, target: NodeId, source: NodeId, index: usize) {
        match self.part(source, index) {
            Some(Part::Text(text)) => self.push_text(target, text),
            Some(Part::Node(child)) => {
                let copy = self.clone_node(child, target);

                self.push_node(target, copy);
            }
            None => {}
        }
    }

    fn clone_node(&mut self, node: NodeId, parent: NodeId) -> NodeId {
        let copy = self.add_node(self.nodes[node].kind, Some(parent));

        for index in 0..self.parts(node).len() {
            self.copy_in(copy, node, index);
        }

        copy
    }

    fn is_start(&self, node: NodeId) -> bool {
        let Some(parent) = self.nodes[node].parent else {
            return true;
        };

        if !self.is_start(parent) {
            return false;
        }

        let parts = self.parts(parent);

        // Upstream reads `undefined` past the end, which is not a negation.
        (0..self.nodes[node].parent_index).all(|index| {
            matches!(parts.get(index), Some(Part::Node(id)) if self.nodes[*id].kind == Some(BANG))
        })
    }

    fn is_end(&self, node: NodeId) -> bool {
        let Some(parent) = self.nodes[node].parent else {
            return true;
        };

        if self.nodes[parent].kind == Some(BANG) {
            return true;
        }

        if !self.is_end(parent) {
            return false;
        }

        if self.nodes[node].kind.is_none() {
            return true;
        }

        self.nodes[node].parent_index + 1 == self.parts(parent).len()
    }

    /// Follows `toMMPattern()` for the root node.
    pub fn build_segment(&mut self) -> Segment {
        let glob = self.render_node(ROOT);
        let source = self.build_regexp_source(ROOT, None);
        let case_magic =
            self.nocase && !self.nocase_magic_only && to_upper_case(&glob) != to_lower_case(&glob);

        if !source.has_magic && !self.nodes[ROOT].has_magic && !case_magic {
            return Segment::Literal(source.body);
        }

        Segment::Pattern {
            source: source.regexp,
            unicode: source.unicode,
        }
    }

    fn build_regexp_source(&mut self, node: NodeId, allow_dot: Option<bool>) -> Source {
        // Node's matchers never set the `dot` option.
        let dot = allow_dot.unwrap_or(false);

        if node == ROOT {
            self.flatten(ROOT);
            self.fill_negations();
        }

        let Some(kind) = self.nodes[node].kind else {
            return self.literal_regexp_source(node, allow_dot, dot);
        };

        let repeated = kind == STAR || kind == PLUS;
        let start = if kind == BANG { "(?:(?!(?:" } else { "(?:" };
        let mut body = self.parts_to_regexp(node, dot);
        let is_start = self.is_start(node);
        let is_end = self.is_end(node);

        if is_start && is_end && body.is_empty() && kind != BANG {
            let text = self.render_node(node);
            let list = self.new_list(vec![Part::Text(text.clone())]);
            let current = &mut self.nodes[node];

            current.parts = list;
            current.kind = None;
            current.has_magic = false;

            return Source {
                body: unescape(&text),
                regexp: text,
                has_magic: false,
                unicode: false,
            };
        }

        let mut dot_allowed_body = if !repeated || allow_dot == Some(true) || dot {
            Units::new()
        } else {
            self.parts_to_regexp(node, true)
        };

        if dot_allowed_body == body {
            dot_allowed_body.clear();
        }

        if !dot_allowed_body.is_empty() {
            let mut combined = units("(?:");

            combined.extend(&body);
            combined.extend(units(")(?:"));
            combined.extend(&dot_allowed_body);
            combined.extend(units(")*?"));
            body = combined;
        }

        let mut regexp = Units::new();

        if kind == BANG && self.nodes[node].empty_extglob {
            if is_start && !dot {
                regexp.extend(units(START_NO_DOT));
            }

            regexp.extend(units(STAR_NO_EMPTY));
        } else {
            regexp.extend(units(start));
            regexp.extend(&body);

            if kind == BANG {
                regexp.extend(units("))"));

                if is_start && !dot && allow_dot != Some(true) {
                    regexp.extend(units(START_NO_DOT));
                }

                regexp.extend(units(STAR_SOURCE));
                regexp.push(CLOSE);
            } else if kind == AT {
                regexp.push(CLOSE);
            } else if kind == QUESTION {
                regexp.extend(units(")?"));
            } else if kind == PLUS && !dot_allowed_body.is_empty() {
                regexp.push(CLOSE);
            } else if kind == STAR && !dot_allowed_body.is_empty() {
                regexp.extend(units(")?"));
            } else {
                regexp.push(CLOSE);
                regexp.push(kind);
            }
        }

        Source {
            regexp,
            body: unescape(&body),
            has_magic: self.nodes[node].has_magic,
            unicode: self.nodes[node].unicode,
        }
    }

    fn literal_regexp_source(
        &mut self,
        node: NodeId,
        allow_dot: Option<bool>,
        dot: bool,
    ) -> Source {
        let only_text = self
            .parts(node)
            .iter()
            .all(|part| matches!(part, Part::Text(_)));
        let no_empty = self.is_start(node) && self.is_end(node) && only_text;
        let mut source = Units::new();
        let mut index = 0;

        while let Some(part) = self.part(node, index) {
            let part = match part {
                Part::Text(text) => parse_glob(&text, self.nodes[node].has_magic, no_empty),
                Part::Node(child) => self.build_regexp_source(child, allow_dot),
            };
            let current = &mut self.nodes[node];

            current.has_magic = current.has_magic || part.has_magic;
            current.unicode = current.unicode || part.unicode;
            source.extend(part.regexp);
            index += 1;
        }

        let mut start = "";

        if self.is_start(node)
            && let Some(Part::Text(first)) = self.parts(node).first()
        {
            let just_dots =
                self.parts(node).len() == 1 && (first == &units(".") || first == &units(".."));

            if !just_dots {
                let adds_start =
                    |index: usize| matches!(source.get(index), Some(&OPEN_BRACKET | &DOT));
                let escaped_dot = units(r"\.");
                let escaped_dots = units(r"\.\.");
                let need_no_traversal = (dot && adds_start(0))
                    || (source.starts_with(&escaped_dot) && adds_start(2))
                    || (source.starts_with(&escaped_dots) && adds_start(4));
                let need_no_dot = !dot && allow_dot != Some(true) && adds_start(0);

                if need_no_traversal {
                    start = START_NO_TRAVERSAL;
                } else if need_no_dot {
                    start = START_NO_DOT;
                }
            }
        }

        let in_negation = self.nodes[node]
            .parent
            .is_some_and(|parent| self.nodes[parent].kind == Some(BANG));
        let end = if self.is_end(node) && self.filled_negations && in_negation {
            r"(?:$|\/)"
        } else {
            ""
        };
        let mut regexp = units(start);

        regexp.extend(&source);
        regexp.extend(units(end));

        Source {
            regexp,
            body: unescape(&source),
            has_magic: self.nodes[node].has_magic,
            unicode: self.nodes[node].unicode,
        }
    }

    fn parts_to_regexp(&mut self, node: NodeId, dot: bool) -> Units {
        let keep_empty = !(self.is_start(node) && self.is_end(node));
        let mut sources = Vec::new();
        let mut index = 0;

        while let Some(part) = self.part(node, index) {
            index += 1;

            // Extglob alternatives are always nodes.
            let Part::Node(child) = part else {
                continue;
            };
            let source = self.build_regexp_source(child, Some(dot));

            self.nodes[node].unicode = self.nodes[node].unicode || source.unicode;

            if keep_empty || !source.regexp.is_empty() {
                sources.push(source.regexp);
            }
        }

        sources.join(&BAR)
    }
}

/// Follows `#parseGlob`: converts glob text without extglobs to a regular expression.
fn parse_glob(glob: &[u16], has_magic: bool, no_empty: bool) -> Source {
    let mut escaping = false;
    let mut in_star = false;
    let mut regexp = Units::new();
    let mut unicode = false;
    let mut has_magic = has_magic;
    let mut index = 0;

    while index < glob.len() {
        let unit = glob[index];

        if escaping {
            escaping = false;

            if is_regexp_special(unit) {
                regexp.push(BACKSLASH);
            }

            regexp.push(unit);
            index += 1;
            continue;
        }

        // Consecutive stars produce one `[^/]*?`.
        if unit == STAR {
            if !in_star {
                in_star = true;

                if no_empty && glob.iter().all(|&unit| unit == STAR) {
                    regexp.extend(units(STAR_NO_EMPTY));
                } else {
                    regexp.extend(units(STAR_SOURCE));
                }

                has_magic = true;
            }

            index += 1;
            continue;
        }

        in_star = false;

        if unit == BACKSLASH {
            if index == glob.len() - 1 {
                regexp.extend(units(r"\\"));
            } else {
                escaping = true;
            }

            index += 1;
            continue;
        }

        if unit == OPEN_BRACKET {
            let class = parse_class(glob, index);

            if class.consumed > 0 {
                regexp.extend(class.source);
                unicode = unicode || class.unicode;
                index += class.consumed;
                has_magic = has_magic || class.magic;
                continue;
            }
        }

        if unit == QUESTION {
            regexp.extend(units(QMARK));
            has_magic = true;
            index += 1;
            continue;
        }

        regexp_escape(unit, &mut regexp);
        index += 1;
    }

    Source {
        regexp,
        body: unescape(glob),
        has_magic,
        unicode,
    }
}

#[cfg(test)]
pub(super) fn segment_source(pattern: &str) -> String {
    let units: Units = pattern.encode_utf16().collect();
    let mut ast = Ast::from_glob(&units, false, true).expect("parses");

    match ast.build_segment() {
        Segment::Literal(text) => format!("literal:{}", String::from_utf16_lossy(&text)),
        Segment::Pattern { source, .. } => String::from_utf16_lossy(&source),
    }
}
