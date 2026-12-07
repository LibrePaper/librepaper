//! Read-only access to Zotero desktop through its supported local Web API.
//!
//! The production endpoint is deliberately fixed to loopback. Tests may use
//! `Client::at` to provide a fake loopback server, but callers cannot turn a
//! Zotero request into an arbitrary network request.

use std::collections::{BTreeMap, BTreeSet};

use reqwest::{redirect::Policy, StatusCode, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

fn null_string<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    Ok(Option::<String>::deserialize(deserializer)?.unwrap_or_default())
}

const LOCAL_API: &str = "http://127.0.0.1:23119/api/";
const API_VERSION: &str = "3";
const PAGE_SIZE: usize = 100;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("Zotero is not running; start Zotero and try again")]
    Unreachable,
    #[error("Zotero local access is disabled; enable Settings -> Advanced -> Allow other applications on this computer to communicate with Zotero")]
    Disabled,
    #[error("Zotero answered but does not support the local API v3")]
    Incompatible,
    #[error("{0}")]
    Request(String),
}

#[derive(Clone)]
pub struct Client {
    http: reqwest::Client,
    base: Url,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Item {
    pub key: String,
    pub data: ItemData,
    /// Zotero's own BibTeX export of this item (`include=bibtex`).
    #[serde(default, deserialize_with = "null_string")]
    pub bibtex: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ItemData {
    #[serde(default, deserialize_with = "null_string")]
    pub item_type: String,
    #[serde(default, deserialize_with = "null_string")]
    pub title: String,
    #[serde(default)]
    pub creators: Vec<Creator>,
    #[serde(default, deserialize_with = "null_string")]
    pub date: String,
    #[serde(default, deserialize_with = "null_string")]
    pub extra: String,
    #[serde(default, deserialize_with = "null_string")]
    pub citation_key: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Creator {
    #[serde(default, deserialize_with = "null_string")]
    pub creator_type: String,
    #[serde(default, deserialize_with = "null_string")]
    pub first_name: String,
    #[serde(default, deserialize_with = "null_string")]
    pub last_name: String,
    #[serde(default, deserialize_with = "null_string")]
    pub name: String,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct SearchResult {
    pub zotero_item: String,
    pub citation_key: String,
    pub title: String,
    pub authors: Vec<String>,
    pub year: Option<u16>,
    pub item_type: String,
}

impl Client {
    pub fn local() -> Self {
        Self::new(Url::parse(LOCAL_API).expect("constant Zotero local API URL"))
    }

    fn new(base: Url) -> Self {
        let http = reqwest::Client::builder()
            .redirect(Policy::none())
            .timeout(std::time::Duration::from_secs(3))
            .build()
            .expect("build Zotero HTTP client");
        Self { http, base }
    }

    pub async fn probe(&self) -> Result<(), Error> {
        let response = self.get("users/0/items", &[("limit", "1")]).await?;
        if response.status().is_success() {
            Ok(())
        } else {
            Err(classify(response.status()))
        }
    }

    pub async fn item(&self, key: &str) -> Result<Item, Error> {
        if key.is_empty() || key.len() > 32 || !key.bytes().all(|byte| byte.is_ascii_alphanumeric())
        {
            return Err(Error::Request("invalid Zotero item key".into()));
        }
        let response = self
            .get(
                &format!("users/0/items/{key}"),
                &[("include", "data,bibtex")],
            )
            .await?;
        if response.status() == StatusCode::NOT_FOUND {
            return Err(Error::Request(format!(
                "Zotero has no item {key}; search again"
            )));
        }
        if !response.status().is_success() {
            return Err(classify(response.status()));
        }
        let item: Item = response.json().await.map_err(|error| {
            Error::Request(format!("Zotero returned invalid item data: {error}"))
        })?;
        if item.bibtex.trim().is_empty() {
            return Err(Error::Request(format!(
                "Zotero did not return BibTeX for item {key}; update Zotero to version 7 or later"
            )));
        }
        Ok(item)
    }

    pub async fn search(&self, query: &str, limit: usize) -> Result<Vec<SearchResult>, Error> {
        let limit = limit.clamp(1, PAGE_SIZE).to_string();
        let query = query.trim();
        let mut params = vec![("itemType", "-attachment"), ("limit", limit.as_str())];
        if query.is_empty() {
            params.extend([("sort", "dateAdded"), ("direction", "desc")]);
        } else {
            params.extend([("q", query), ("qmode", "titleCreatorYear")]);
        }
        let response = self.get("users/0/items/top", &params).await?;
        if !response.status().is_success() {
            return Err(classify(response.status()));
        }
        let items: Vec<Item> = response.json().await.map_err(|error| {
            Error::Request(format!("Zotero returned invalid item data: {error}"))
        })?;
        Ok(items
            .into_iter()
            // The API allows only one negated itemType, so notes and annotations are dropped here.
            .filter(|item| !matches!(item.data.item_type.as_str(), "note" | "annotation"))
            .map(|item| SearchResult {
                zotero_item: item.key,
                citation_key: preferred_key(&item.data),
                title: item.data.title,
                authors: author_names(&item.data.creators),
                year: issued_year(&item.data.date),
                item_type: item.data.item_type,
            })
            .collect())
    }

    async fn get(&self, path: &str, query: &[(&str, &str)]) -> Result<reqwest::Response, Error> {
        self.http
            .get(
                self.base
                    .join(path)
                    .map_err(|error| Error::Request(error.to_string()))?,
            )
            .header("Zotero-API-Version", API_VERSION)
            .query(query)
            .send()
            .await
            .map_err(|_| Error::Unreachable)
    }
}

fn classify(status: StatusCode) -> Error {
    match status {
        StatusCode::FORBIDDEN => Error::Disabled,
        StatusCode::NOT_FOUND | StatusCode::BAD_REQUEST | StatusCode::UPGRADE_REQUIRED => {
            Error::Incompatible
        }
        _ => Error::Request(format!("Zotero local API returned HTTP {status}")),
    }
}

fn creators(data: &ItemData) -> impl Iterator<Item = &Creator> {
    data.creators.iter().filter(|creator| {
        matches!(
            creator.creator_type.as_str(),
            "author"
                | "bookAuthor"
                | "inventor"
                | "programmer"
                | "artist"
                | "performer"
                | "composer"
                | "director"
                | "podcaster"
                | "presenter"
        )
    })
}

fn family(creator: &Creator) -> &str {
    if creator.last_name.is_empty() {
        &creator.name
    } else {
        &creator.last_name
    }
}

fn author_names(values: &[Creator]) -> Vec<String> {
    values
        .iter()
        .filter(|creator| creator.creator_type == "author")
        .map(|creator| {
            if !creator.name.is_empty() {
                creator.name.clone()
            } else if creator.first_name.is_empty() {
                creator.last_name.clone()
            } else {
                format!("{}, {}", creator.last_name, creator.first_name)
            }
        })
        .collect()
}

pub(crate) fn fragment(value: &str) -> String {
    let ascii: String = value
        .nfkd()
        .filter(|c| !is_combining_mark(*c) && c.is_ascii_alphabetic())
        .take(3)
        .collect();
    let mut chars = ascii.to_ascii_lowercase().chars().collect::<Vec<_>>();
    if let Some(first) = chars.first_mut() {
        first.make_ascii_uppercase();
    }
    chars.into_iter().collect()
}

fn issued_year(date: &str) -> Option<u16> {
    let bytes = date.as_bytes();
    bytes.windows(4).find_map(|window| {
        let value = std::str::from_utf8(window).ok()?;
        (value.bytes().all(|b| b.is_ascii_digit()))
            .then(|| value.parse().ok())
            .flatten()
    })
}

fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.chars().count() <= 128
        && key
            .chars()
            .all(|c| c.is_alphanumeric() || "-_:.+".contains(c))
}

pub fn preferred_key(data: &ItemData) -> String {
    let field = data.citation_key.trim();
    if valid_key(field) {
        return field.to_owned();
    }
    let extra = data.extra.lines().find_map(|line| {
        let (label, value) = line.split_once(':')?;
        label
            .trim()
            .eq_ignore_ascii_case("Citation Key")
            .then(|| value.trim())
    });
    match extra {
        Some(key) if valid_key(key) => key.to_owned(),
        _ => base_key(data),
    }
}

pub fn base_key(data: &ItemData) -> String {
    let author = creators(data)
        .take(5)
        .map(family)
        .map(fragment)
        .filter(|part| !part.is_empty())
        .collect::<String>();
    let stem = if !author.is_empty() {
        author
    } else {
        const STOP: &[&str] = &[
            "a", "an", "and", "as", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to",
            "with",
        ];
        data.title
            .split(|c: char| !c.is_alphabetic())
            .filter(|word| !word.is_empty() && !STOP.contains(&word.to_lowercase().as_str()))
            .map(fragment)
            .filter(|part| !part.is_empty())
            .take(3)
            .collect()
    };
    let year = issued_year(&data.date)
        .map(|year| year.to_string())
        .unwrap_or_else(|| "ND".to_owned());
    if !stem.is_empty() {
        return format!("{stem}{year}");
    }
    let mut digest = Sha256::new();
    for value in creators(data)
        .map(family)
        .chain([data.date.as_str(), data.title.as_str()])
    {
        digest.update(value.len().to_be_bytes());
        digest.update(value.as_bytes());
    }
    format!("Ref{}", &hex::encode(digest.finalize())[..8])
}

fn suffix(mut index: usize) -> String {
    let mut value = String::new();
    while index > 0 {
        index -= 1;
        value.push((b'a' + (index % 26) as u8) as char);
        index /= 26;
    }
    value.chars().rev().collect()
}

pub fn bibliography(items: &[Item], existing: &BTreeMap<String, String>) -> String {
    let mut ordered = items.to_vec();
    ordered.sort_by(|a, b| a.key.cmp(&b.key));
    let mut used: BTreeSet<String> = existing.values().cloned().collect();
    let mut entries = Vec::new();
    for item in ordered {
        let base = preferred_key(&item.data);
        let key = existing.get(&item.key).cloned().unwrap_or_else(|| {
            if used.insert(base.clone()) {
                return base;
            }
            for n in 1.. {
                let candidate = format!("{base}{}", suffix(n));
                if used.insert(candidate.clone()) {
                    return candidate;
                }
            }
            unreachable!()
        });
        entries.push((key.clone(), rekey(&item.bibtex, &key, &item.key)));
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    entries
        .into_iter()
        .map(|(_, entry)| entry)
        .collect::<Vec<_>>()
        .join("\n")
}

/// Fields that Zotero's exporter writes by default but that must not reach a
/// shared project: child notes (`annote`), local attachment paths (`file`),
/// whatever is left of the Extra field (`note`, which styles print) and the
/// user's tags (`keywords`).
const PRIVATE_FIELDS: &[&str] = &["annote", "file", "note", "keywords"];

/// Gives Zotero's BibTeX entry the citation `key` and appends the two
/// x-librepaper fields that tie it back to the Zotero item. Private fields are
/// dropped; every other field is kept as Zotero wrote it.
fn rekey(bibtex: &str, key: &str, zotero_item: &str) -> String {
    let text = bibtex.trim();
    let at = text.find('@').unwrap_or(0);
    let text = &text[at..];
    let open = text.find('{').unwrap_or(text.len());
    let entry_type = text[..open].trim();
    let body = text.get(open + 1..).unwrap_or("");
    let comma = body.find(',').unwrap_or(body.len());
    let fields = kept_fields(body.get(comma + 1..).unwrap_or(""));
    let mut out = fields.join(",");
    if !fields.is_empty() {
        out.push(',');
    }
    format!(
        "{entry_type}{{{key},{out}\n\tx-librepaper-zotero-library = {{0}},\n\tx-librepaper-zotero-item = {{{zotero_item}}}\n}}\n"
    )
}

/// Splits the field list of a BibTeX entry (the text after the citation key)
/// and returns the original text of every field not in `PRIVATE_FIELDS`. Each
/// returned slice keeps its leading whitespace and indentation, but not the
/// separating comma. Stops at the entry's closing brace.
fn kept_fields(body: &str) -> Vec<&str> {
    let bytes = body.as_bytes();
    let mut kept = Vec::new();
    let mut pos = 0;
    loop {
        let segment_start = pos;
        let start = skip_space(bytes, pos);
        if start >= bytes.len() || bytes[start] == b'}' {
            break;
        }
        if bytes[start] == b',' {
            pos = start + 1;
            continue;
        }
        let Some(eq) = bytes[start..]
            .iter()
            .position(|&b| b == b'=')
            .map(|i| start + i)
        else {
            break;
        };
        let name = body[start..eq].trim();
        if name.is_empty() || name.bytes().any(|b| matches!(b, b',' | b'{' | b'}' | b'"')) {
            break;
        }
        let value_start = skip_space(bytes, eq + 1);
        let value_end = field_value_end(bytes, value_start);
        if !PRIVATE_FIELDS
            .iter()
            .any(|private| name.eq_ignore_ascii_case(private))
        {
            kept.push(&body[segment_start..value_end]);
        }
        pos = value_end;
        let after = skip_space(bytes, pos);
        if after < bytes.len() && bytes[after] == b',' {
            pos = after + 1;
        }
    }
    kept
}

fn skip_space(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    i
}

/// Returns the index just past a field value that starts at `start`: a
/// `{...}` group, a `"..."` string, or a bare token. Braces nest, and a
/// backslash escapes the byte after it.
fn field_value_end(bytes: &[u8], start: usize) -> usize {
    let len = bytes.len();
    if start >= len {
        return len;
    }
    match bytes[start] {
        b'{' | b'"' => {
            let quoted = bytes[start] == b'"';
            let mut depth = 0usize;
            let mut i = start;
            while i < len {
                match bytes[i] {
                    b'\\' => i += 1,
                    b'{' => depth += 1,
                    b'}' => depth = depth.saturating_sub(1),
                    b'"' if quoted && depth == 0 && i > start => return i + 1,
                    _ => {}
                }
                // A braced group ends where its nesting returns to zero.
                if !quoted && depth == 0 && i > start {
                    return i + 1;
                }
                i += 1;
            }
            len
        }
        _ => {
            let mut end = start;
            while end < len && bytes[end] != b',' && bytes[end] != b'}' {
                end += 1;
            }
            while end > start && bytes[end - 1].is_ascii_whitespace() {
                end -= 1;
            }
            end
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(title: &str, date: &str, names: &[&str]) -> ItemData {
        ItemData {
            title: title.into(),
            date: date.into(),
            creators: names
                .iter()
                .map(|name| Creator {
                    creator_type: "author".into(),
                    last_name: (*name).into(),
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        }
    }

    #[test]
    fn specified_keys() {
        assert_eq!(base_key(&item("", "2023", &["Smith"])), "Smi2023");
        assert_eq!(
            base_key(&item("", "2023", &["Smith", "Jones"])),
            "SmiJon2023"
        );
        assert_eq!(
            base_key(&item(
                "",
                "2023",
                &["Arel-Bundock", "Blair", "Briggs", "MacDonald"]
            )),
            "AreBlaBriMac2023"
        );
        assert_eq!(
            base_key(&item("Effects of Trees on Policy", "2023", &[])),
            "EffTrePol2023"
        );
        assert_eq!(base_key(&item("", "", &["Smíth"])), "SmiND");
    }

    #[test]
    fn spreadsheet_suffixes() {
        assert_eq!(suffix(1), "a");
        assert_eq!(suffix(26), "z");
        assert_eq!(suffix(27), "aa");
    }

    #[test]
    fn citation_key_field_wins() {
        let data = ItemData {
            citation_key: " smith2020a ".into(),
            extra: "Citation Key: other2020".into(),
            ..item("", "2023", &["Smith"])
        };
        assert_eq!(preferred_key(&data), "smith2020a");
    }

    #[test]
    fn extra_citation_key_is_used_when_field_is_empty() {
        let data = ItemData {
            extra: "Type: article\ncitation key: Doe_2021:x\n".into(),
            ..item("", "2023", &["Smith"])
        };
        assert_eq!(preferred_key(&data), "Doe_2021:x");
    }

    #[test]
    fn invalid_keys_fall_back_to_base_key() {
        let data = ItemData {
            citation_key: "bad key{".into(),
            extra: "Citation Key: also bad".into(),
            ..item("", "2023", &["Smith"])
        };
        assert_eq!(preferred_key(&data), "Smi2023");
    }

    #[test]
    fn null_citation_key_is_empty_string() {
        let item: ItemData = serde_json::from_str(r#"{"citationKey":null,"extra":null}"#).unwrap();
        assert_eq!(item.citation_key, "");
        assert_eq!(item.extra, "");
    }

    #[test]
    fn nullable_zotero_fields_are_empty_strings() {
        let item: Item = serde_json::from_str(r#"{"key":"ABC123","data":{"itemType":"webpage","title":"Page","date":null,"DOI":null,"creators":[{"creatorType":"author","name":null}]}}"#).unwrap();
        assert_eq!(item.data.date, "");
        assert_eq!(item.data.creators[0].name, "");
        assert_eq!(base_key(&item.data), "PagND");
    }

    const ZOTERO_INCOLLECTION: &str = "\n@incollection{thornhill_evolution_1989,\n\taddress = {Lubbock},\n\ttitle = {The evolution of psychological pain},\n\tbooktitle = {Sociobiology and the social sciences},\n\tpublisher = {Texas Tech University Press},\n\tauthor = {Thornhill, Randy and Thornhill, Nancy W.},\n\teditor = {Bell, R. W. and Bell, N. J.},\n\tyear = {1989},\n\tpages = {73--99}\n}\n";

    fn zotero_item(key: &str, bibtex: &str) -> Item {
        Item {
            key: key.into(),
            data: ItemData {
                item_type: "incollection".into(),
                title: "The evolution of psychological pain".into(),
                citation_key: "thornhill_evolution_1989".into(),
                ..Default::default()
            },
            bibtex: bibtex.into(),
        }
    }

    #[test]
    fn bibtex_is_read_from_zotero_json() {
        let item: Item = serde_json::from_str(
            r#"{"key":"ABC","data":{"itemType":"book","title":"T"},"bibtex":"\n@book{x,\n\ttitle = {T}\n}\n"}"#,
        )
        .unwrap();
        assert_eq!(item.bibtex, "\n@book{x,\n\ttitle = {T}\n}\n");
    }

    #[test]
    fn missing_or_null_bibtex_is_empty() {
        let item: Item =
            serde_json::from_str(r#"{"key":"ABC","data":{"itemType":"book"},"bibtex":null}"#)
                .unwrap();
        assert_eq!(item.bibtex, "");
        let item: Item =
            serde_json::from_str(r#"{"key":"ABC","data":{"itemType":"book"}}"#).unwrap();
        assert_eq!(item.bibtex, "");
    }

    #[test]
    fn rekey_keeps_zotero_fields_and_appends_librepaper_fields() {
        let bib = rekey(ZOTERO_INCOLLECTION, "Tho1989a", "ABC123");
        assert_eq!(
            bib,
            "@incollection{Tho1989a,\n\taddress = {Lubbock},\n\ttitle = {The evolution of psychological pain},\n\tbooktitle = {Sociobiology and the social sciences},\n\tpublisher = {Texas Tech University Press},\n\tauthor = {Thornhill, Randy and Thornhill, Nancy W.},\n\teditor = {Bell, R. W. and Bell, N. J.},\n\tyear = {1989},\n\tpages = {73--99},\n\tx-librepaper-zotero-library = {0},\n\tx-librepaper-zotero-item = {ABC123}\n}\n"
        );
    }

    #[test]
    fn rekey_handles_a_trailing_comma_on_the_last_field() {
        let bib = rekey("@book{old,\n\ttitle = {T},\n}\n", "new", "ABC");
        assert_eq!(
            bib,
            "@book{new,\n\ttitle = {T},\n\tx-librepaper-zotero-library = {0},\n\tx-librepaper-zotero-item = {ABC}\n}\n"
        );
    }

    const ZOTERO_WITH_PRIVATE_FIELDS: &str = "\n@book{smith_notes_2001,\n\tmonth = jan,\n\ttitle = {A {Deep} Dive},\n\tfile = {/home/alice/Zotero/storage/ABCD/paper.pdf},\n\tannote = {Line one with {nested {braces}} and an escaped \\} brace,\n\tcomma here, and more\n\tlines},\n\teditor = {Bell, R. W.},\n\tyear = {2001},\n}\n";

    #[test]
    fn rekey_drops_annote_and_file_and_keeps_the_rest_verbatim() {
        let bib = rekey(ZOTERO_WITH_PRIVATE_FIELDS, "smi2001", "ABC");
        assert_eq!(
            bib,
            "@book{smi2001,\n\tmonth = jan,\n\ttitle = {A {Deep} Dive},\n\teditor = {Bell, R. W.},\n\tyear = {2001},\n\tx-librepaper-zotero-library = {0},\n\tx-librepaper-zotero-item = {ABC}\n}\n"
        );
    }

    #[test]
    fn rekey_drops_private_fields_whatever_their_capitalisation() {
        let input = "@article{k,\n\tFile = {/x.pdf},\n\tANNOTE = \"a \\\"quoted\\\" note, with {braces}\",\n\tjournal = {J}\n}\n";
        let bib = rekey(input, "k", "ABC");
        assert_eq!(
            bib,
            "@article{k,\n\tjournal = {J},\n\tx-librepaper-zotero-library = {0},\n\tx-librepaper-zotero-item = {ABC}\n}\n"
        );
    }

    #[test]
    fn rekey_drops_extra_note_and_tags() {
        let bib = rekey(
            "@book{k,\n\ttitle = {T},\n\tnote = {Read this before the seminar},\n\tkeywords = {to-read, _tablet},\n}\n",
            "k",
            "ABC",
        );
        assert_eq!(
            bib,
            "@book{k,\n\ttitle = {T},\n\tx-librepaper-zotero-library = {0},\n\tx-librepaper-zotero-item = {ABC}\n}\n"
        );
    }

    #[test]
    fn rekey_drops_a_private_field_that_is_the_only_field() {
        let bib = rekey("@misc{k,\n\tannote = {note}\n}\n", "k", "ABC");
        assert_eq!(
            bib,
            "@misc{k,\n\tx-librepaper-zotero-library = {0},\n\tx-librepaper-zotero-item = {ABC}\n}\n"
        );
    }

    #[test]
    fn bibliography_uses_zotero_bibtex_with_the_chosen_key() {
        let item = zotero_item("ABC", ZOTERO_INCOLLECTION);
        let bib = bibliography(&[item], &BTreeMap::new());
        assert!(
            bib.starts_with("@incollection{thornhill_evolution_1989,\n"),
            "{bib}"
        );
        assert!(
            bib.contains("\teditor = {Bell, R. W. and Bell, N. J.},\n"),
            "{bib}"
        );
        assert!(
            bib.ends_with(
                "\tx-librepaper-zotero-library = {0},\n\tx-librepaper-zotero-item = {ABC}\n}\n"
            ),
            "{bib}"
        );
    }

    #[test]
    fn bibliography_keeps_existing_keys_and_suffixes_duplicates() {
        let items = [
            zotero_item("AAA", ZOTERO_INCOLLECTION),
            zotero_item("BBB", ZOTERO_INCOLLECTION),
            zotero_item("CCC", ZOTERO_INCOLLECTION),
        ];
        let existing = BTreeMap::from([("BBB".to_owned(), "kept2000".to_owned())]);
        let bib = bibliography(&items, &existing);
        assert!(bib.contains("@incollection{kept2000,\n"), "{bib}");
        assert!(
            bib.contains("@incollection{thornhill_evolution_1989,\n"),
            "{bib}"
        );
        assert!(bib.contains("x-librepaper-zotero-item = {BBB}"), "{bib}");
        // Items are ordered by Zotero key, so AAA takes the plain key and CCC,
        // the second unclaimed item with that preferred key, takes suffix "a".
        let entries: Vec<&str> = bib.split("\n@").collect();
        let ccc = entries
            .iter()
            .find(|entry| entry.contains("x-librepaper-zotero-item = {CCC}"))
            .unwrap_or_else(|| panic!("no entry for CCC: {bib}"));
        assert!(
            format!("@{ccc}").starts_with("@incollection{thornhill_evolution_1989a,\n"),
            "{bib}"
        );
        let aaa = entries
            .iter()
            .find(|entry| entry.contains("x-librepaper-zotero-item = {AAA}"))
            .unwrap_or_else(|| panic!("no entry for AAA: {bib}"));
        assert!(
            format!("@{aaa}").starts_with("@incollection{thornhill_evolution_1989,\n"),
            "{bib}"
        );
    }

    /// Minimal stand-in for Zotero's local API. Every request gets the same
    /// item; `with_bibtex` controls whether `bibtex` is present when the
    /// request asks for `include=data,bibtex`. Returns the `/api/` base URL.
    async fn fake_zotero(with_bibtex: bool) -> Url {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut head = Vec::new();
                    let mut buf = [0u8; 1024];
                    while !head.windows(4).any(|window| window == b"\r\n\r\n") {
                        let read = socket.read(&mut buf).await.unwrap_or(0);
                        if read == 0 {
                            return;
                        }
                        head.extend_from_slice(&buf[..read]);
                    }
                    let request = String::from_utf8_lossy(&head);
                    let line = request.lines().next().unwrap_or("");
                    let wants_bibtex = line.contains("include=data,bibtex")
                        || line.contains("include=data%2Cbibtex");
                    let body = if with_bibtex && wants_bibtex {
                        r#"{"key":"ABC123","data":{"itemType":"book","title":"T"},"bibtex":"\n@book{x,\n\ttitle = {T},\n}\n"}"#
                    } else {
                        r#"{"key":"ABC123","data":{"itemType":"book","title":"T"}}"#
                    };
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(response.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        Url::parse(&format!("http://{addr}/api/")).unwrap()
    }

    #[tokio::test]
    async fn item_request_asks_for_bibtex_and_returns_it() {
        let client = Client::new(fake_zotero(true).await);
        let item = client.item("ABC123").await.unwrap();
        assert_eq!(item.key, "ABC123");
        assert!(!item.bibtex.trim().is_empty(), "{item:?}");
        assert!(item.bibtex.contains("@book{x,"), "{}", item.bibtex);
    }

    #[tokio::test]
    async fn item_without_bibtex_is_an_error() {
        let client = Client::new(fake_zotero(false).await);
        let error = client.item("ABC123").await.unwrap_err();
        assert!(error.to_string().contains("BibTeX"), "{error}");
    }
}
