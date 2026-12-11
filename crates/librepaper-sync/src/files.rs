use std::path::{Path, PathBuf};

pub use librepaper_base::paths::Kind;
use librepaper_base::paths::nfc;
use librepaper_base::paths::RelPath;
use serde::{Deserialize, Serialize};

use crate::Error;

/// One synced file as last pulled or pushed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileRecord {
    pub kind: Kind,
    /// SHA-256 hex of the LF text, or the asset digest.
    pub sha: String,
}

/// Where `relative` is below `dir`, as `RelPath::under` decides.
pub(crate) fn inside(dir: &Path, relative: &str) -> Result<PathBuf, Error> {
    RelPath::try_from(relative)
        .and_then(|path| path.under(dir))
        .map_err(|_| Error::Invalid(format!("{relative} leaves the folder")))
}

/// The name the disk holds at `relative` when it is spelled another way: on a
/// disk that does not tell upper case from lower, `Fig/a.png` finds
/// `fig/a.png`. `None` when nothing is there, when the spelling is the same,
/// or when the entry is not found by listing its folder.
pub(crate) fn other_spelling(dir: &Path, relative: &str) -> Option<String> {
    let target = inside(dir, relative).ok()?;
    std::fs::symlink_metadata(&target).ok()?;
    let fold = |name: &str| nfc(name).to_lowercase();
    let mut at = dir.to_path_buf();
    let mut spelled: Vec<String> = Vec::new();
    let mut differs = false;
    for part in relative.split('/') {
        let part = nfc(part);
        let names: Vec<String> = std::fs::read_dir(&at)
            .ok()?
            .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
            .collect();
        let name = match names.iter().find(|name| nfc(name) == part) {
            Some(name) => name.clone(),
            None => {
                differs = true;
                names.iter().find(|name| fold(name) == fold(&part))?.clone()
            }
        };
        at.push(&name);
        spelled.push(nfc(&name));
    }
    differs.then(|| spelled.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_admitted_name_with_a_c1_character_stays_inside() {
        let dir = Path::new("folder");
        assert_eq!(
            inside(dir, "a\u{85}b.tex").unwrap(),
            dir.join("a\u{85}b.tex")
        );
    }

    #[test]
    fn a_path_is_inside_only_when_every_part_is_a_plain_name() {
        let dir = Path::new("folder");
        assert_eq!(
            inside(dir, "chapters/one.tex").unwrap(),
            dir.join("chapters").join("one.tex")
        );
        let outside = std::env::temp_dir().join("x.tex");
        for bad in [
            "",
            "..",
            "../x.tex",
            "chapters/../../x.tex",
            "./x.tex",
            "/x.tex",
            outside.to_str().unwrap(),
        ] {
            let error = inside(dir, bad).unwrap_err().to_string();
            assert!(error.ends_with("leaves the folder"), "{bad:?}: {error}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_drive_or_a_share_is_not_inside() {
        let dir = Path::new("folder");
        for bad in ["C:/x.tex", "C:x.tex", "\\\\server\\share\\x.tex"] {
            assert!(inside(dir, bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn records_use_the_spelling_the_state_file_documents() {
        let record = FileRecord {
            kind: Kind::Asset,
            sha: "ab".into(),
        };
        assert_eq!(
            serde_json::to_string(&record).unwrap(),
            r#"{"kind":"asset","sha":"ab"}"#
        );
    }

    #[test]
    fn a_name_that_exists_as_asked_has_no_other_spelling() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("fig")).unwrap();
        std::fs::write(dir.path().join("fig").join("a.png"), b"png").unwrap();
        assert_eq!(other_spelling(dir.path(), "fig/a.png"), None);
    }

    #[test]
    fn a_path_with_nothing_on_disk_has_no_other_spelling() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(other_spelling(dir.path(), "Fig/missing.png"), None);
    }
}
