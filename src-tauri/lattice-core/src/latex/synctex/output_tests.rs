//! SyncTeX in the output layout: the PDF and its map are in `output/`, while
//! TeX read the sources from the document's folder.

use super::*;
use crate::test_support::TempDir;
use std::fs;

#[test]
#[ignore = "requires a local latexmk and pdfLaTeX installation"]
fn searches_both_ways_when_the_build_writes_to_the_output_folder() {
    let parent = TempDir::new("synctex-output");
    let root = project::create(&parent, "Output folder").unwrap();
    fs::write(
        root.join("main.tex"),
        "\\documentclass{article}\n\\begin{document}\n\\section{Alpha}\nAlpha paragraph.\n\n\\input{beta}\n\\end{document}\n",
    )
    .unwrap();
    fs::write(root.join("beta.tex"), "Beta paragraph.\\par\n").unwrap();
    let result = super::super::build(
        &root,
        true,
        false,
        &Default::default(),
        None,
        &super::super::BuildSteps::silent(),
        super::super::AuxFiles::Output,
    )
    .unwrap();
    assert!(result.success, "{}", result.log);
    assert!(root.join("output/main.pdf").is_file());
    for (path, line) in [("main.tex", 4), ("beta.tex", 1)] {
        let target = forward_search(&root, path, line, 0)
            .unwrap()
            .unwrap_or_else(|| panic!("{path}:{line} has no PDF position"));
        let back = inverse_search(
            &root,
            target.page,
            target.x + target.width / 2.0,
            target.y + target.height / 2.0,
        )
        .unwrap();
        assert_eq!((back.path.as_str(), back.line), (path, line));
    }
}
