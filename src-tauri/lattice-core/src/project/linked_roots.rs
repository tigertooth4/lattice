//! Folders shown beside the project in the Project pane, kept in the
//! manifest's `linkedRoots`. Their files open in the editor as
//! `../<folder>/<path>` (see `paths::linked_file`) but never build: only files
//! inside the project folder are build inputs.

use super::manifest::{read_manifest, write_manifest};
use super::paths::{climbs_outside, linked_parts, stays_inside, OUTSIDE_PROJECT};
use super::tree::{scan_tree, TreeView};
use crate::models::{FileNode, ProjectManifest};
use crate::util::err;
use serde::Serialize;
use std::path::Path;

/// One linked folder as the Project pane shows it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedRoot {
    /// The absolute folder path the manifest keeps.
    pub path: String,
    /// The folder's name, the root row's label.
    pub name: String,
    /// The folder is gone since it was linked (moved, deleted, unmounted):
    /// the row only offers letting it go.
    pub missing: bool,
    pub files: Vec<FileNode>,
}

fn folder_name(folder: &Path) -> String {
    folder
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| folder.to_string_lossy().into_owned())
}

/// Show `folder` beside the project. The folder's name labels it and must be
/// unique among the linked roots, since that name is how its files are
/// addressed in editor paths.
pub fn attach_linked_root(root: &Path, folder: &str) -> Result<ProjectManifest, String> {
    let project = root.canonicalize().map_err(err)?;
    let linked =
        Path::new(folder).canonicalize().map_err(|_| "Choose a folder that exists.".to_string())?;
    if !linked.is_dir() {
        return Err("Choose a folder.".to_string());
    }
    if linked == project || linked.starts_with(&project) {
        return Err(
            "That folder is inside the project, so its files are already shown.".to_string()
        );
    }
    if project.starts_with(&linked) {
        return Err("Choose a folder that does not contain the project.".to_string());
    }
    let name = folder_name(&linked);
    let mut manifest = read_manifest(root)?;
    let already = manifest.linked_roots.iter().map(Path::new).any(|existing| {
        existing == linked || existing.canonicalize().is_ok_and(|path| path == linked)
    });
    if already {
        return Ok(manifest);
    }
    let name_taken = manifest
        .linked_roots
        .iter()
        .map(Path::new)
        .filter_map(Path::file_name)
        .any(|existing| existing.to_string_lossy().eq_ignore_ascii_case(&name));
    if name_taken {
        return Err(format!(
            "A folder named {name} is already shown. Rename or remove that one first."
        ));
    }
    manifest.linked_roots.push(linked.to_string_lossy().to_string());
    manifest.linked_roots.sort();
    write_manifest(root, &manifest)?;
    Ok(manifest)
}

/// Stop showing a linked folder; its files stay on disk. Any of its files in
/// the removed list go with it.
pub fn detach_linked_root(root: &Path, folder: &str) -> Result<ProjectManifest, String> {
    let mut manifest = read_manifest(root)?;
    let detached_name = folder_name(Path::new(folder));
    let before = manifest.linked_roots.len();
    manifest.linked_roots.retain(|existing| existing != folder);
    if manifest.linked_roots.len() == before {
        return Err("That folder is not shown beside this project.".to_string());
    }
    let prefix = format!("../{detached_name}/");
    manifest.removed_files.retain(|path| !path.starts_with(&prefix));
    write_manifest(root, &manifest)?;
    Ok(manifest)
}

/// The linked folders' trees, in the manifest's order. A folder that is gone
/// comes back with `missing: true` so the pane can offer letting it go.
pub fn linked_root_trees(root: &Path, hidden: bool) -> Result<Vec<LinkedRoot>, String> {
    let manifest = read_manifest(root)?;
    let view = if hidden { TreeView::ProjectWithHidden } else { TreeView::Project };
    Ok(manifest
        .linked_roots
        .iter()
        .map(|stored| {
            let folder = Path::new(stored);
            let name = folder_name(folder);
            match scan_tree(folder, view) {
                Ok(files) => LinkedRoot { path: stored.clone(), name, missing: false, files },
                Err(_) => {
                    LinkedRoot { path: stored.clone(), name, missing: true, files: Vec::new() }
                }
            }
        })
        .collect())
}

/// Replace the files the Project pane leaves out. Each path is a project file
/// (a folder hides everything below it) or a linked file `../<folder>/<path>`;
/// the files stay on disk either way.
pub fn set_removed_files(root: &Path, paths: Vec<String>) -> Result<ProjectManifest, String> {
    let mut manifest = read_manifest(root)?;
    let mut normalized: Vec<String> = Vec::new();
    for path in paths.iter().map(|path| path.trim().replace('\\', "/")) {
        let path = path.trim_end_matches('/');
        let valid = if climbs_outside(path) {
            linked_parts(path).is_some_and(|(label, _)| {
                manifest
                    .linked_roots
                    .iter()
                    .map(Path::new)
                    .filter_map(Path::file_name)
                    .any(|name| name.to_string_lossy() == label)
            })
        } else {
            stays_inside(Path::new(path))
        };
        if path.is_empty() || !valid {
            return Err(OUTSIDE_PROJECT.to_string());
        }
        if !normalized.iter().any(|existing| existing == path) {
            normalized.push(path.to_string());
        }
    }
    normalized.sort();
    manifest.removed_files = normalized;
    write_manifest(root, &manifest)?;
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::test_support::Fixture;
    use std::fs;

    #[test]
    fn linked_roots_attach_list_and_detach() {
        let fixture = Fixture::project("linked-roots");
        let root = &fixture.root;
        let outside = root.parent().unwrap().join("shared-notes");
        fs::create_dir_all(outside.join("chapters")).unwrap();
        fs::write(outside.join("chapters/method.tex"), "\\section{Method}\n").unwrap();
        let outside = outside.canonicalize().unwrap().to_string_lossy().to_string();

        let manifest = attach_linked_root(root, &outside).unwrap();
        assert_eq!(manifest.linked_roots, [outside.clone()]);
        let linked = linked_root_trees(root, false).unwrap();
        let [notes] = &linked[..] else { panic!("{linked:?}") };
        assert_eq!((notes.name.as_str(), notes.missing), ("shared-notes", false));
        assert_eq!(notes.files.len(), 1, "{notes:?}");

        // Attaching again is a no-op; a folder inside the project is refused.
        attach_linked_root(root, &outside).unwrap();
        assert_eq!(read_manifest(root).unwrap().linked_roots.len(), 1);
        assert!(attach_linked_root(root, &root.join("figures").to_string_lossy()).is_err());

        // A file of the linked root reads and saves through its `../` path.
        assert_eq!(
            crate::project::read_file(root, "../shared-notes/chapters/method.tex").unwrap(),
            "\\section{Method}\n"
        );
        let saved = crate::project::apply_editor_transaction(
            root,
            "../shared-notes/chapters/method.tex".into(),
            "\\section{Method}\nText.\n".into(),
            Some("\\section{Method}\n".into()),
            None,
        )
        .unwrap();
        assert!(saved.transaction_id.is_empty());
        assert_eq!(
            fs::read_to_string(Path::new(&outside).join("chapters/method.tex")).unwrap(),
            "\\section{Method}\nText.\n"
        );
        assert_eq!(crate::project::history(root).unwrap().len(), 0, "no project history entry");

        // Removal leaves the file on disk; detaching takes its removed list too.
        set_removed_files(root, vec!["../shared-notes/chapters/method.tex".into()]).unwrap();
        assert_eq!(
            read_manifest(root).unwrap().removed_files,
            ["../shared-notes/chapters/method.tex"]
        );
        detach_linked_root(root, &outside).unwrap();
        let manifest = read_manifest(root).unwrap();
        assert!(manifest.linked_roots.is_empty() && manifest.removed_files.is_empty());
        assert!(crate::project::read_file(root, "../shared-notes/chapters/method.tex").is_err());
        assert!(Path::new(&outside).join("chapters/method.tex").exists());
    }
}
