//! Languages veeria understands. JavaScript, TypeScript (and JSX/TSX) and Python
//! are first-class through tree-sitter. Everything else gets basic support from
//! a line-based scanner, so the Flow view still works, with every edge marked
//! "maybe".

use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Lang {
    JavaScript,
    TypeScript,
    Tsx,
    Python,
    /// Basic support: line-based scanner, uncertain edges.
    Other,
}

impl Lang {
    pub fn from_path(path: &str) -> Option<Lang> {
        let ext = Path::new(path).extension()?.to_str()?.to_ascii_lowercase();
        Some(match ext.as_str() {
            "js" | "mjs" | "cjs" | "jsx" => Lang::JavaScript,
            "ts" | "mts" | "cts" => Lang::TypeScript,
            "tsx" => Lang::Tsx,
            "py" | "pyi" => Lang::Python,
            "rs" | "go" | "java" | "kt" | "swift" | "c" | "h" | "cc" | "cpp" | "hpp" | "cs"
            | "rb" | "php" | "scala" | "dart" | "lua" | "ex" | "exs" | "zig" => Lang::Other,
            _ => return None,
        })
    }

    pub fn name(&self) -> &'static str {
        match self {
            Lang::JavaScript => "javascript",
            Lang::TypeScript | Lang::Tsx => "typescript",
            Lang::Python => "python",
            Lang::Other => "other",
        }
    }

    pub fn ts_language(&self) -> Option<tree_sitter::Language> {
        Some(match self {
            Lang::JavaScript => tree_sitter_javascript::LANGUAGE.into(),
            Lang::TypeScript => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
            Lang::Tsx => tree_sitter_typescript::LANGUAGE_TSX.into(),
            Lang::Python => tree_sitter_python::LANGUAGE.into(),
            Lang::Other => return None,
        })
    }

    pub fn is_first_class(&self) -> bool {
        !matches!(self, Lang::Other)
    }
}

/// Language name for a file in a project listing (for Project.languages).
pub fn language_label(path: &str) -> Option<&'static str> {
    let ext = Path::new(path).extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "js" | "mjs" | "cjs" | "jsx" => "javascript",
        "ts" | "mts" | "cts" | "tsx" => "typescript",
        "py" | "pyi" => "python",
        "rs" => "rust",
        "go" => "go",
        "java" => "java",
        "kt" => "kotlin",
        "swift" => "swift",
        "c" | "h" => "c",
        "cc" | "cpp" | "hpp" => "cpp",
        "cs" => "csharp",
        "rb" => "ruby",
        "php" => "php",
        _ => return None,
    })
}
