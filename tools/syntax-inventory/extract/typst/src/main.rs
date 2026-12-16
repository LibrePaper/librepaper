//! Dumps the Typst 0.15.1 standard library as three sorted TSV files:
//! `library.tsv`, `params.tsv` and `symbols.tsv`.
//!
//! Usage: `syntax-inventory-typst <output-dir>`
//!
//! Documentation text is never written. Names, kinds, signatures, defaults
//! and symbol characters are.
//!
//! Walk: the `global` scope (context `global`), then the `math` scope
//! (context `math`, bare names such as `frac`). The `math` module inside the
//! global scope is walked as well, so `math.frac` appears with context
//! `global`. The walk is recursive over modules, types, functions and their
//! sub-scopes. A stack of scope addresses guards against cycles.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use typst::LibraryExt;
use typst_library::Library;
use typst_library::foundations::{
    Binding, CastInfo, Func, ParamInfo, Repr, Scope, Symbol, Value,
};

const LIBRARY_HEADER: &str = "path\tkind\tcontext\tcontextual\treturns\tdeprecated";
const PARAMS_HEADER: &str =
    "path\tparam\ttypes\tpositional\tnamed\tvariadic\trequired\tsettable\tdefault";
const SYMBOLS_HEADER: &str = "path\tcharacter\tmodule";

/// Whether a function sits in a module scope or in a type scope.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Owner {
    Module,
    Type,
}

#[derive(Default)]
struct Dump {
    /// Addresses of the scopes currently being walked (cycle guard).
    stack: Vec<usize>,
    library: Vec<String>,
    params: Vec<String>,
    symbols: Vec<String>,
}

impl Dump {
    fn walk_scope(&mut self, scope: &Scope, prefix: &str, context: &str, owner: Owner) {
        let key = scope as *const Scope as usize;
        if self.stack.contains(&key) {
            return;
        }
        self.stack.push(key);
        for (name, binding) in scope.iter() {
            let path = format!("{prefix}{name}");
            self.visit(&path, prefix, binding, context, owner);
        }
        self.stack.pop();
    }

    fn visit(
        &mut self,
        path: &str,
        prefix: &str,
        binding: &Binding,
        context: &str,
        owner: Owner,
    ) {
        let deprecated = binding
            .deprecation()
            .map(|d| match d.until() {
                Some(until) => format!("{} (until {until})", d.message()),
                None => d.message().to_string(),
            })
            .unwrap_or_default();
        let module = prefix.trim_end_matches('.');
        match binding.read() {
            Value::Func(func) => {
                self.visit_func(path, func, &deprecated, context, owner)
            }
            Value::Type(ty) => {
                self.push_library(path, "type", context, false, "", &deprecated);
                if let Ok(ctor) = ty.constructor() {
                    self.params_of(path, &ctor);
                }
                self.walk_scope(ty.scope(), &format!("{path}."), context, Owner::Type);
            }
            Value::Module(child) => {
                self.push_library(path, "module", context, false, "", &deprecated);
                self.walk_scope(
                    child.scope(),
                    &format!("{path}."),
                    context,
                    Owner::Module,
                );
            }
            Value::Symbol(sym) => self.visit_symbol(path, sym, module),
            _ => self.push_library(path, "constant", context, false, "", &deprecated),
        }
    }

    fn visit_func(
        &mut self,
        path: &str,
        func: &Func,
        deprecated: &str,
        context: &str,
        owner: Owner,
    ) {
        let kind = if func.to_element().is_some() {
            "element"
        } else if owner == Owner::Type {
            "method"
        } else {
            "function"
        };
        // Element functions have no native `contextual` flag, so they report false.
        let contextual = func.contextual().unwrap_or(false);
        let returns = func.returns().map(render_cast).unwrap_or_default();
        self.push_library(path, kind, context, contextual, &returns, deprecated);
        self.params_of(path, func);
        if let Some(scope) = func.scope() {
            self.walk_scope(scope, &format!("{path}."), context, Owner::Module);
        }
    }

    fn visit_symbol(&mut self, path: &str, sym: &Symbol, module: &str) {
        for (modifiers, ch, _deprecated) in sym.variants() {
            let full = if modifiers.is_empty() {
                path.to_string()
            } else {
                format!("{path}.{}", modifiers.as_str())
            };
            self.symbols
                .push(tsv(&[full, ch.to_string(), module.to_string()]));
        }
    }

    fn params_of(&mut self, path: &str, func: &Func) {
        for param in func.params() {
            let types = match &param {
                ParamInfo::Native(info) => render_cast(&info.input),
                _ => String::new(),
            };
            let default = param
                .default()
                .map(|value| value.repr().to_string())
                .unwrap_or_default();
            self.params.push(tsv(&[
                path.to_string(),
                param.name().unwrap_or("").to_string(),
                types,
                flag(param.positional()),
                flag(param.named()),
                flag(param.variadic()),
                flag(param.required()),
                flag(param.settable()),
                default,
            ]));
        }
    }

    fn push_library(
        &mut self,
        path: &str,
        kind: &str,
        context: &str,
        contextual: bool,
        returns: &str,
        deprecated: &str,
    ) {
        self.library.push(tsv(&[
            path.to_string(),
            kind.to_string(),
            context.to_string(),
            flag(contextual),
            returns.to_string(),
            deprecated.to_string(),
        ]));
    }

    fn write(mut self, dir: &Path) -> io::Result<()> {
        fs::create_dir_all(dir)?;
        self.library.sort();
        self.library.dedup();
        self.params.sort();
        self.params.dedup();
        self.symbols.sort();
        self.symbols.dedup();
        write_file(&dir.join("library.tsv"), LIBRARY_HEADER, &self.library)?;
        write_file(&dir.join("params.tsv"), PARAMS_HEADER, &self.params)?;
        write_file(&dir.join("symbols.tsv"), SYMBOLS_HEADER, &self.symbols)
    }
}

/// Renders a cast as `a | b | "literal"`, flattening unions.
fn render_cast(info: &CastInfo) -> String {
    let mut parts: Vec<String> = Vec::new();
    info.walk(|leaf| {
        let part = match leaf {
            CastInfo::Any => "any".to_string(),
            CastInfo::Value(value, _) => value.repr().to_string(),
            CastInfo::Type(ty) => ty.short_name().to_string(),
            CastInfo::Union(_) => return,
        };
        if !parts.contains(&part) {
            parts.push(part);
        }
    });
    parts.join(" | ")
}

fn flag(value: bool) -> String {
    String::from(if value { "true" } else { "false" })
}

/// Escapes tabs and newlines and joins the fields with tabs.
fn tsv(fields: &[String]) -> String {
    fields
        .iter()
        .map(|field| {
            field
                .replace('\t', "\\t")
                .replace('\n', "\\n")
                .replace('\r', "\\r")
        })
        .collect::<Vec<_>>()
        .join("\t")
}

fn write_file(path: &Path, header: &str, rows: &[String]) -> io::Result<()> {
    let mut text = String::new();
    text.push_str(header);
    text.push('\n');
    for row in rows {
        text.push_str(row);
        text.push('\n');
    }
    fs::write(path, text)
}

fn main() -> ExitCode {
    let Some(out_dir) = std::env::args_os().nth(1).map(PathBuf::from) else {
        eprintln!("usage: syntax-inventory-typst <output-dir>");
        return ExitCode::from(2);
    };

    let library = Library::default();
    let mut dump = Dump::default();
    dump.walk_scope(library.global.scope(), "", "global", Owner::Module);
    dump.walk_scope(library.math.scope(), "", "math", Owner::Module);

    if let Err(err) = dump.write(&out_dir) {
        eprintln!("failed to write {}: {err}", out_dir.display());
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}
