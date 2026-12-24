//! Languages veeria understands. JavaScript, TypeScript (and JSX/TSX), Python, Go,
//! Rust and Java are first-class through tree-sitter. Everything else gets basic support from
//! a line-based scanner, so the Flow view still works, with every edge marked
//! "maybe".

use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Lang {
    JavaScript,
    TypeScript,
    Tsx,
    Python,
    Go,
    Rust,
    Java,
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
            "go" => Lang::Go,
            "rs" => Lang::Rust,
            "java" => Lang::Java,
            "kt" | "swift" | "c" | "h" | "cc" | "cpp" | "hpp" | "cs" | "rb" | "php" | "scala"
            | "dart" | "lua" | "ex" | "exs" | "zig" => Lang::Other,
            _ => return None,
        })
    }

    pub fn name(&self) -> &'static str {
        match self {
            Lang::JavaScript => "javascript",
            Lang::TypeScript | Lang::Tsx => "typescript",
            Lang::Python => "python",
            Lang::Go => "go",
            Lang::Rust => "rust",
            Lang::Java => "java",
            Lang::Other => "other",
        }
    }

    pub fn ts_language(&self) -> Option<tree_sitter::Language> {
        Some(match self {
            Lang::JavaScript => tree_sitter_javascript::LANGUAGE.into(),
            Lang::TypeScript => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
            Lang::Tsx => tree_sitter_typescript::LANGUAGE_TSX.into(),
            Lang::Python => tree_sitter_python::LANGUAGE.into(),
            Lang::Go => tree_sitter_go::LANGUAGE.into(),
            Lang::Rust => tree_sitter_rust::LANGUAGE.into(),
            Lang::Java => tree_sitter_java::LANGUAGE.into(),
            Lang::Other => return None,
        })
    }

    /// Languages where a call's package, module or type narrows down what it reaches.
    pub fn is_typed(&self) -> bool {
        matches!(self, Lang::Go | Lang::Rust | Lang::Java)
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
