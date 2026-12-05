//! TypeScript for the protocol, written with ts-rs. Each crate that declares Endpoints writes its
//! files into `packages/contracts/ts/` and checks they are fresh in its own tests, under the
//! `export-ts` feature.

use std::{
    any::TypeId,
    collections::HashSet,
    path::{Path, PathBuf},
};

use serde::Serialize;
use ts_rs::{Config, TS, TypeVisitor};

use crate::{
    Empty, Endpoint, Json, Raw, RequestBody, ResponseBody, Stream, Upgrade,
};

/// The one ts-rs config every crate generates with: JSON gives `number`, not ts-rs's `bigint`.
pub fn config() -> Config {
    Config::default().with_large_int("number")
}

/// The TypeScript type a body marker carries.
pub trait TsBody {
    fn ts(cfg: &Config) -> String;

    /// The type a caller sends, where it differs from the type it reads.
    fn request_ts(cfg: &Config) -> String {
        Self::ts(cfg)
    }

    /// Visit the types it carries.
    fn visit(_: &mut impl TypeVisitor) {}
}

impl<T: TS + 'static> TsBody for Json<T> {
    fn ts(cfg: &Config) -> String {
        T::name(cfg)
    }

    fn visit(v: &mut impl TypeVisitor) {
        v.visit::<T>();
    }
}

impl TsBody for Empty {
    fn ts(_: &Config) -> String {
        "void".into()
    }
}

impl TsBody for Raw {
    fn ts(_: &Config) -> String {
        "Blob".into()
    }
}

impl TsBody for Stream {
    fn ts(_: &Config) -> String {
        "Response".into()
    }

    fn request_ts(_: &Config) -> String {
        "Blob".into()
    }
}

impl<S: TS + 'static, R: TS + 'static> TsBody for Upgrade<S, R> {
    fn ts(cfg: &Config) -> String {
        format!("{{ receive: {}, send: {} }}", S::name(cfg), R::name(cfg))
    }

    fn visit(v: &mut impl TypeVisitor) {
        v.visit::<S>();
        v.visit::<R>();
    }
}

/// Whether `E`'s params, query, body or response holds a [`Path`] or [`PathBuf`] anywhere inside.
pub fn names_host_path<E>() -> bool
where
    E: Endpoint,
    E::Params: TS + 'static,
    E::Query: TS + 'static,
    E::Body: TsBody,
    E::Response: TsBody,
{
    #[derive(Default)]
    struct HostPaths {
        seen: HashSet<TypeId>,
        found: bool,
    }
    impl TypeVisitor for HostPaths {
        fn visit<T: TS + 'static + ?Sized>(&mut self) {
            let id = TypeId::of::<T>();
            self.found |=
                id == TypeId::of::<PathBuf>() || id == TypeId::of::<Path>();
            if self.seen.insert(id) {
                T::visit_dependencies(self);
                T::visit_generics(self);
            }
        }
    }
    let mut visitor = HostPaths::default();
    visitor.visit::<E::Params>();
    visitor.visit::<E::Query>();
    E::Body::visit(&mut visitor);
    E::Response::visit(&mut visitor);
    visitor.found
}

/// `E` as a TypeScript `Endpoint` value, to place in its module's object.
pub fn endpoint<E>() -> String
where
    E: Endpoint,
    E::Params: TS,
    E::Query: TS,
    E::Body: TsBody,
    E::Response: TsBody,
{
    let cfg = &config();
    format!(
        "{{ method: {}, path: {}, auth: {}, dangerous: {}, untimed: {}, body: {}, response: {} }} as Endpoint<{}, {}, {}, {}>",
        json(&E::METHOD),
        json(&E::PATH),
        json(&E::AUTH),
        E::DANGEROUS,
        E::UNTIMED,
        json(&<E::Body as RequestBody>::KIND),
        json(&<E::Response as ResponseBody>::KIND),
        E::Params::name(cfg),
        E::Query::name(cfg),
        E::Body::request_ts(cfg),
        E::Response::ts(cfg),
    )
}

/// Asserts that the generated TypeScript at `path` is `generated`, or writes it when `WRITE_TS`
/// is set.
pub fn check(path: &str, generated: &str) {
    if std::env::var_os("WRITE_TS").is_some() {
        std::fs::write(path, generated)
            .expect("the generated file is writable");
        return;
    }
    let written = std::fs::read_to_string(path).unwrap_or_default();
    assert!(
        written.replace("\r\n", "\n") == generated,
        "{path} is out of date. Regenerate it with WRITE_TS=1 node scripts/dev-runner.ts test <crate>"
    );
}

/// The routes of one [`endpoints!`](crate::endpoints) group, as a TypeScript object.
pub struct Module {
    pub name: &'static str,
    pub docs: &'static [&'static str],
    /// Each route's name and its [`endpoint`] value.
    pub endpoints: Vec<(&'static str, String)>,
}

impl Module {
    /// `export const <name> = { ... }`, keyed by each route's name, or by its camelCase form when
    /// `camel`.
    pub fn ts(&self, camel: bool) -> String {
        let docs = match self.docs {
            [] => String::new(),
            [line] => format!("/**{line} */\n"),
            lines => {
                let lines: String =
                    lines.iter().map(|line| format!(" *{line}\n")).collect();
                format!("/**\n{lines} */\n")
            }
        };
        let entries: String = self
            .endpoints
            .iter()
            .map(|(name, endpoint)| {
                let key = if camel {
                    name[..1].to_lowercase() + &name[1..]
                } else {
                    (*name).to_owned()
                };
                format!("\t{key}: {endpoint},\n")
            })
            .collect();
        format!("\n{docs}export const {} = {{\n{entries}}}\n", self.name)
    }
}

/// A generated file in `packages/contracts/ts/`: its header, an `import type` of each type it
/// names from the `earlier` files (each a name and its contents), and `body`. `package` is the
/// crate whose tests write it.
pub fn file(package: &str, body: &str, earlier: &[(&str, &str)]) -> String {
    let words = code_words(body);
    let imports: String = earlier
        .iter()
        .filter_map(|(name, contents)| {
            let used: Vec<&str> = type_exports(contents)
                .filter(|export| words.contains(export))
                .collect();
            (!used.is_empty()).then(|| {
                format!(
                    "import type {{ {} }} from './{name}'\n",
                    used.join(", ")
                )
            })
        })
        .collect();
    let imports = if imports.is_empty() {
        imports
    } else {
        imports + "\n"
    };
    format!(
        "// Generated by ts-rs from the {package} crate. Do not edit.\n\
         // Regenerate: WRITE_TS=1 node scripts/dev-runner.ts test {package}\n\n\
         {imports}{}",
        body.trim_start_matches('\n')
    )
}

/// The types a generated file exports, in order.
fn type_exports(contents: &str) -> impl Iterator<Item = &str> {
    contents.lines().filter_map(|line| {
        let rest = line
            .strip_prefix("export type ")
            .or_else(|| line.strip_prefix("export interface "))?;
        rest.split(|c: char| !(c.is_alphanumeric() || c == '_'))
            .next()
    })
}

/// Every identifier in `body` outside its comments.
fn code_words(body: &str) -> std::collections::HashSet<&str> {
    let mut code = Vec::new();
    let mut rest = body;
    while let Some(at) = [rest.find("/*"), rest.find("//")]
        .into_iter()
        .flatten()
        .min()
    {
        code.push(&rest[..at]);
        rest = if rest[at..].starts_with("/*") {
            rest[at..].split_once("*/").map_or("", |(_, after)| after)
        } else {
            rest[at..].split_once('\n').map_or("", |(_, after)| after)
        };
    }
    code.push(rest);
    code.into_iter()
        .flat_map(|code| {
            code.split(|c: char| !(c.is_alphanumeric() || c == '_'))
        })
        .filter(|word| !word.is_empty())
        .collect()
}

fn json(value: &impl Serialize) -> String {
    serde_json::to_string(value).expect("plain values serialize")
}

/// A constant's TypeScript initializer, with its type where inference would widen it.
#[cfg(test)]
pub(crate) trait Const {
    fn ts(&self) -> String;
}

#[cfg(test)]
impl Const for u64 {
    fn ts(&self) -> String {
        format!(" = {self}")
    }
}

#[cfg(test)]
impl Const for usize {
    fn ts(&self) -> String {
        format!(" = {self}")
    }
}

#[cfg(test)]
impl Const for &str {
    fn ts(&self) -> String {
        format!(" = {}", json(self))
    }
}

#[cfg(test)]
impl<const N: usize> Const for [&str; N] {
    fn ts(&self) -> String {
        format!(": readonly string[] = {}", json(&self.as_slice()))
    }
}

#[cfg(test)]
pub(crate) fn constant(
    name: &str,
    docs: &[&str],
    value: &impl Const,
) -> String {
    let docs: String = docs
        .iter()
        .map(|line| format!(" *{}\n", line.trim_end()))
        .collect();
    format!("\n/**\n{docs} */\nexport const {name}{}\n", value.ts())
}

#[cfg(test)]
mod tests {
    use ts_rs::TS;

    use crate::{
        ApiError, Auth, BodyKind, Empty, Endpoint, ErrorCode, Hash, Json,
        Method, ModLoader, PROTOCOL_VERSION, ReleaseChannel, StoreUsage,
        backend, core, limits, rules, tickets,
    };

    // Relative to the crate, where `cargo test` runs: a build copied from another checkout
    // keeps that checkout's `CARGO_MANIFEST_DIR`.
    const DIR: &str = "ts";

    const ENDPOINT: &str = "
/** A route, as `ContractClient` calls it. `_types` only carries its Rust types. */
export interface Endpoint<P = unknown, Q = unknown, B = unknown, R = unknown> {
\tmethod: Method
\tpath: string
\tauth: Auth
\tdangerous: boolean
\tuntimed: boolean
\tbody: BodyKind
\tresponse: BodyKind
\treadonly _types?: { params: P; query: Q; body: B; response: R }
}
";

    /// Shared primitives: the Endpoint machinery, errors, limits, rules and tickets.
    fn protocol() -> String {
        let cfg = super::config();
        let declarations = [
            Method::decl(&cfg),
            Auth::decl(&cfg),
            BodyKind::decl(&cfg),
            ApiError::decl(&cfg),
            ErrorCode::decl(&cfg),
            Hash::decl(&cfg),
            ModLoader::decl(&cfg),
            ReleaseChannel::decl(&cfg),
            StoreUsage::decl(&cfg),
        ]
        .into_iter()
        .chain(tickets::ts_types())
        .map(|declaration| format!("\nexport {declaration}\n"))
        .collect::<String>();
        let body = format!(
            "export const PROTOCOL_VERSION = {PROTOCOL_VERSION}\n{declarations}{ENDPOINT}{}{}{}",
            limits::ts(),
            rules::ts(),
            tickets::ts(),
        );
        super::file("contracts", &body, &[])
    }

    fn backend(protocol: &str) -> String {
        let body = [
            backend::cores::ts(),
            backend::sharing::ts(),
            backend::social::ts(),
            backend::accounts::ts(),
            backend::dev::ts(),
            backend::ts(),
        ]
        .concat();
        super::file("contracts", &body, &[("protocol", protocol)])
    }

    #[test]
    fn ts_is_up_to_date() {
        let protocol = protocol();
        let backend = backend(&protocol);
        let core = super::file(
            "contracts",
            &core::ts(),
            &[("protocol", &protocol), ("backend", &backend)],
        );
        for (name, file) in
            [("protocol", protocol), ("backend", backend), ("core", core)]
        {
            super::check(&format!("{DIR}/{name}.ts"), &file);
        }
    }

    struct ClearCache;

    impl Endpoint for ClearCache {
        const METHOD: Method = Method::Delete;
        const PATH: &'static str = "/v1/cache";
        const AUTH: Auth = Auth::Session;
        const DANGEROUS: bool = true;
        type Params = ();
        type Query = ();
        type Body = Empty;
        type Response = Json<u64>;
    }

    #[test]
    fn an_endpoint_is_the_object_contract_client_reads() {
        assert_eq!(
            super::endpoint::<ClearCache>(),
            r#"{ method: "DELETE", path: "/v1/cache", auth: "session", dangerous: true, untimed: false, body: "empty", response: "json" } as Endpoint<null, null, void, number>"#
        );
    }
}
