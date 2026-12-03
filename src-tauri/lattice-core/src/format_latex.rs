use crate::commands;
use crate::project;
use crate::project_fs::ProjectDir;
use crate::tex_setup::{self, TexDistribution};
use std::env;
use std::ffi::OsString;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// TeX Live's latexindent is a `#!/usr/bin/env perl` script that needs
/// YAML::Tiny, which only the Perl macOS ships carries (in its Extras). Left to
/// the search path, a Homebrew perl without it could run the script instead.
const SYSTEM_PERL: &str = "/usr/bin/perl";
/// latexindent also needs File::HomeDir, which no macOS Perl ships, for one
/// `my_home` call (where it looks for indentconfig.yaml). This stand-in, under
/// Lattice's Application Support folder, answers it so formatting needs
/// nothing installed.
const HOME_DIR_MODULE: &str = "perl5/File/HomeDir.pm";
const HOME_DIR_STAND_IN: &str = "\
# Lattice's stand-in for File::HomeDir: latexindent only calls my_home.
package File::HomeDir;
use strict;
our $VERSION = '0';
sub my_home { return defined $ENV{HOME} ? $ENV{HOME} : ( getpwuid($<) )[7]; }
1;
";

/// The settings' bounds (the dialog offers the same), so a bad value cannot
/// make latexindent emit lines no one can use.
const MAX_LINE_WIDTH: u32 = 500;
const MAX_INDENT_WIDTH: u32 = 16;

/// How latexindent shapes the source: the column text wraps at (0 wraps
/// nothing) and the spaces each nesting level is indented.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FormatOptions {
    pub line_width: u32,
    pub indent_width: u32,
}

impl Default for FormatOptions {
    fn default() -> Self {
        Self { line_width: 0, indent_width: 2 }
    }
}

pub fn format_document(
    root: &Path, relative_path: &str, text: &str, options: FormatOptions,
) -> Result<String, String> {
    // Validate the input before checking tooling, so an unsupported path always
    // reports the same reason whether or not latexindent happens to be installed.
    let relative = relative_path.trim().replace('\\', "/");
    if relative.is_empty()
        || !(relative.ends_with(".tex") || relative.ends_with(".cls") || relative.ends_with(".sty"))
    {
        return Err("Format currently supports .tex, .cls, and .sty files.".to_string());
    }
    if !commands::available("latexindent") {
        return Err(latexindent_missing(tex_setup::detect_distribution()));
    }
    let _ = project::safe_path(root, &relative)?;
    let mut child = latexindent()?
        .current_dir(root)
        .args(latexindent_args(options))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not start latexindent: {error}"))?;
    // Taken, so the pipe closes and latexindent sees the end of its input.
    child
        .stdin
        .take()
        .ok_or_else(|| "Could not open latexindent stdin.".to_string())?
        .write_all(text.as_bytes())
        .map_err(|error| format!("Could not write to latexindent: {error}"))?;
    let output =
        child.wait_with_output().map_err(|error| format!("latexindent failed: {error}"))?;
    if !output.status.success() {
        return Err(commands::stderr_or(&output, "latexindent failed."));
    }
    String::from_utf8(output.stdout).map_err(|error| format!("Invalid latexindent output: {error}"))
}

/// latexindent's arguments for `options`: the YAML override carries the
/// indent and wrap settings (the keys of defaultSettings.yaml, as `-y` takes
/// them), and wrapping only happens with `-m`. The trailing `-` formats stdin.
/// defaultSettings.yaml marks `document` as needing no indentation, so without
/// the override the indent setting would only move nested environments and a
/// file holding no environments would come back unchanged.
fn latexindent_args(options: FormatOptions) -> Vec<String> {
    let indent = " ".repeat(options.indent_width.min(MAX_INDENT_WIDTH) as usize);
    let line_width = options.line_width.min(MAX_LINE_WIDTH);
    let mut args = vec![if cfg!(windows) { "-g=NUL" } else { "-g=/dev/null" }.to_string()];
    let mut yaml = format!("defaultIndent:'{indent}',noAdditionalIndent:document:0");
    if line_width > 0 {
        args.push("-m".to_string());
        yaml.push_str(&format!(",modifyLineBreaks:textWrapOptions:columns:{line_width}"));
    }
    args.push(format!("-y={yaml}"));
    args.push("-".to_string());
    args
}

/// What to do without latexindent: add it to the TeX distribution that is
/// installed (MacTeX has it, BasicTeX and TinyTeX do not), named when Lattice
/// can tell which one that is.
fn latexindent_missing(distribution: Option<TexDistribution>) -> String {
    match distribution {
        Some(distribution) => {
            let distribution = distribution.name();
            format!("latexindent is not installed. Add it to your {distribution}, then retry.")
        }
        None => "latexindent is not installed. Add it to your TeX distribution, then retry.".into(),
    }
}

/// latexindent found the way compile finds latexmk: a Finder launch's PATH
/// holds none of the TeX directories.
fn latexindent() -> Result<Command, String> {
    let latexindent = commands::resolve("latexindent");
    if !is_perl_script(&latexindent) || !Path::new(SYSTEM_PERL).is_file() {
        return Ok(commands::command("latexindent"));
    }
    let mut command = commands::with_child_path(Command::new(SYSTEM_PERL));
    command.arg(latexindent).env("PERL5LIB", perl_lib()?);
    Ok(command)
}

fn is_perl_script(path: &Path) -> bool {
    let mut head = [0_u8; 128];
    let length = fs::File::open(path).and_then(|mut file| file.read(&mut head)).unwrap_or(0);
    let first_line = head[..length].split(|byte| *byte == b'\n').next().unwrap_or_default();
    first_line.starts_with(b"#!") && first_line.windows(4).any(|word| word == b"perl")
}

/// Any PERL5LIB the user set comes first, so a File::HomeDir they installed
/// still wins; the stand-in only precedes Perl's own directories.
fn perl_lib() -> Result<OsString, String> {
    let support = commands::app_support_dir()
        .ok_or_else(|| "Could not locate your macOS Application Support folder.".to_string())?;
    if fs::read_to_string(support.join(HOME_DIR_MODULE)).ok().as_deref() != Some(HOME_DIR_STAND_IN)
    {
        fs::create_dir_all(&support)
            .map_err(|error| format!("Could not create {}: {error}", support.display()))?;
        ProjectDir::open(&support)?.atomic_write(HOME_DIR_MODULE, HOME_DIR_STAND_IN.as_bytes())?;
    }
    let mut directories: Vec<PathBuf> =
        env::var_os("PERL5LIB").map(|value| env::split_paths(&value).collect()).unwrap_or_default();
    directories.push(support.join("perl5"));
    env::join_paths(directories).map_err(|error| format!("Invalid PERL5LIB: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_tex_paths() {
        let root = crate::test_support::TempDir::new("format");
        let error =
            format_document(&root, "notes.md", "hello", FormatOptions::default()).unwrap_err();
        assert!(error.contains("supports"));
    }

    #[test]
    fn asks_latexindent_to_wrap_at_the_chosen_width() {
        let args = latexindent_args(FormatOptions { line_width: 80, indent_width: 2 });
        assert!(args.iter().any(|arg| arg == "-m"));
        assert!(args.contains(
            &"-y=defaultIndent:'  ',noAdditionalIndent:document:0,modifyLineBreaks:textWrapOptions:columns:80".to_string()
        ));
        assert_eq!(args.last().unwrap(), "-");
    }

    #[test]
    fn wraps_nothing_without_a_line_width() {
        let args = latexindent_args(FormatOptions { line_width: 0, indent_width: 4 });
        assert!(!args.iter().any(|arg| arg == "-m"));
        assert!(args.contains(&"-y=defaultIndent:'    ',noAdditionalIndent:document:0".to_string()));
    }

    #[test]
    fn indents_the_document_body_too() {
        // defaultSettings.yaml exempts `document`; the override makes the indent setting visible everywhere.
        let args = latexindent_args(FormatOptions::default());
        assert!(args.contains(&"-y=defaultIndent:'  ',noAdditionalIndent:document:0".to_string()));
    }

    #[test]
    fn clamps_settings_to_the_dialog_bounds() {
        let args = latexindent_args(FormatOptions { line_width: 99_999, indent_width: 99 });
        let expected = format!(
            "-y=defaultIndent:'{}',noAdditionalIndent:document:0,modifyLineBreaks:textWrapOptions:columns:{MAX_LINE_WIDTH}",
            " ".repeat(MAX_INDENT_WIDTH as usize)
        );
        assert!(args.contains(&expected));
    }

    #[test]
    fn says_which_tex_to_add_latexindent_to() {
        assert_eq!(
            latexindent_missing(Some(TexDistribution::TinyTex)),
            "latexindent is not installed. Add it to your TinyTeX, then retry."
        );
        // Not "MacTeX/TeX Live tools" on a Linux host with some other TeX.
        assert_eq!(
            latexindent_missing(None),
            "latexindent is not installed. Add it to your TeX distribution, then retry."
        );
    }
}
