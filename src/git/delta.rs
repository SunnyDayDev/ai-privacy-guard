//! Compute added lines from immutable Git objects, never the working tree.
use std::collections::BTreeMap;

// Review coordinates must refer to the recorded objects, even when the
// repository defines replacement refs.
fn git(args: &[&str]) -> Result<String, ()> {
    super::git(&[&["--no-replace-objects"][..], args].concat())
}

pub struct Change {
    pub oid: String,
    bases: Vec<String>,
    pub new_path: bool,
}

pub fn changes(rev: &str, staged: bool) -> Result<BTreeMap<String, Change>, ()> {
    let mut parents: Vec<String> = if staged {
        git(&["rev-parse", "--revs-only", "HEAD", "MERGE_HEAD"])?
            .lines()
            .map(str::to_owned)
            .collect()
    } else {
        git(&["rev-list", "-1", "--parents", rev, "--"])?
            .split_whitespace()
            .skip(1)
            .map(str::to_owned)
            .collect()
    };
    if parents.is_empty() {
        // Command::output closes stdin. Git supplies the correct empty tree ID
        // for either SHA-1 or SHA-256 repositories.
        parents.push(
            git(&["hash-object", "-t", "tree", "--stdin"])?
                .trim()
                .to_owned(),
        );
    }
    let mut files = BTreeMap::new();
    for parent in &parents {
        let raw = git(&[
            "diff-tree",
            "-r",
            "--raw",
            "--no-abbrev",
            "--no-commit-id",
            "--ignore-submodules=none",
            "-M",
            "-z",
            "--diff-filter=AMRT",
            parent,
            rev,
            "--",
        ])?;
        let mut fields = raw.split_terminator('\0');
        while let Some(header) = fields.next() {
            let parts: Vec<_> = header.split_whitespace().collect();
            let [_, _, old, new, status] = parts.as_slice() else {
                return Err(());
            };
            let mut path = fields.next().ok_or(())?;
            let renamed = status.starts_with('R');
            if renamed {
                path = fields.next().ok_or(())?;
            }
            let change = files.entry(path.to_owned()).or_insert_with(|| Change {
                oid: new.to_string(),
                bases: Vec::new(),
                new_path: true,
            });
            change.new_path &= renamed || *status == "A";
            change.bases.push(old.to_string());
        }
    }
    // A file identical to any parent brings no new lines in a merge.
    files.retain(|_, file| file.bases.len() == parents.len());
    Ok(files)
}

type Lines = BTreeMap<usize, String>;

pub fn inspection_text(lines: Lines) -> (String, BTreeMap<usize, usize>) {
    let mut offsets = BTreeMap::new();
    let mut text = String::new();
    let mut previous = 0;
    for (line, content) in lines {
        if previous != 0 && line != previous + 1 {
            text.push('\n');
        }
        offsets.insert(text.len(), line);
        text.push_str(&content);
        previous = line;
    }
    (text, offsets)
}

pub fn snippet(
    rev: &str,
    staged: bool,
    mark: &super::review::Mark,
) -> Result<serde_json::Value, ()> {
    let mut files = changes(rev, staged)?
        .into_iter()
        .filter(|(_, file)| file.oid == mark.blob);
    // A blob alone cannot distinguish multiple paths with different bases.
    let (Some((path, file)), None) = (files.next(), files.next()) else {
        return Err(());
    };
    let size = git(&["cat-file", "-s", &file.oid])?
        .trim()
        .parse::<usize>()
        .map_err(|_| ())?;
    if size > 4 * 1024 * 1024 || mark.end > 512 * 1024 || super::prohibited(&path) {
        return Err(());
    }

    // Finding offsets address the concatenated additions, not the blob.
    let (text, offsets) = inspection_text(file.additions()?);
    let (&offset, &line) = offsets.range(..=mark.start).next_back().ok_or(())?;
    let value = text.get(mark.start..mark.end).ok_or(())?;
    let breaks = value.matches('\n').count();
    if line != mark.line || breaks > 32 {
        return Err(());
    }
    // A synthetic hunk separator is never a location in the original file.
    for (i, (pos, _)) in value.match_indices('\n').enumerate() {
        if pos + 1 < value.len() && offsets.get(&(mark.start + pos + 1)) != Some(&(line + i + 1)) {
            return Err(());
        }
    }

    let blob = git(&["cat-file", "blob", &file.oid])?;
    if blob.len() != size || blob.contains('\0') {
        return Err(());
    }
    let preceding = (line - 1).min(2);
    let mut rows = blob.split_inclusive('\n').skip(line - 1 - preceding);
    let mut before: String = rows.by_ref().take(preceding).collect();
    let body: String = rows.take(1 + breaks + 2).collect();
    let column = mark.start - offset;
    let end = column + value.len();
    if body.get(column..end) != Some(value) || body[..column].contains('\n') {
        return Err(());
    }
    before.push_str(&body[..column]);
    let after = body[end..].strip_suffix('\n').unwrap_or(&body[end..]);
    if path.len() > 4096 || before.len() + value.len() + after.len() > 64 * 1024 {
        return Err(());
    }
    Ok(serde_json::json!({
        "path": path, "line": line, "before": before, "value": value, "after": after
    }))
}

impl Change {
    pub fn additions(&self) -> Result<Lines, ()> {
        if self.bases.contains(&self.oid) {
            return Ok(Lines::new());
        }
        let mut added: Option<Lines> = None;
        for old in &self.bases {
            if old.bytes().all(|c| c == b'0') {
                continue;
            }
            let diff = git(&[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--text",
                "--unified=0",
                "--inter-hunk-context=0",
                old,
                &self.oid,
                "--",
            ])?;
            let lines = parse_patch(&diff)?;
            if let Some(selected) = &mut added {
                selected.retain(|line, _| lines.contains_key(line));
            } else {
                added = Some(lines);
            }
        }
        if let Some(lines) = added {
            return Ok(lines);
        }
        let size = git(&["cat-file", "-s", &self.oid])?
            .trim()
            .parse::<usize>()
            .map_err(|_| ())?;
        if size > 512 * 1024 {
            return Err(());
        }
        Ok(git(&["cat-file", "blob", &self.oid])?
            .split_inclusive('\n')
            .enumerate()
            .map(|(i, s)| (i + 1, s.to_owned()))
            .collect())
    }
}

// Read only the new side of zero-context hunks. The declared count prevents
// header-looking content (e.g. "+++ ...") from disappearing during parsing.
fn parse_patch(diff: &str) -> Result<Lines, ()> {
    let mut lines = Lines::new();
    let mut next = 0;
    let mut remaining = 0;
    let mut started = false;
    let mut last_added = false;
    for line in diff.split_inclusive('\n') {
        if let Some(header) = line.strip_prefix("@@ -") {
            if remaining != 0 {
                return Err(());
            }
            let range = header
                .split_whitespace()
                .nth(1)
                .and_then(|v| v.strip_prefix('+'))
                .ok_or(())?;
            let (start, count) = range.split_once(',').unwrap_or((range, "1"));
            next = start.parse::<usize>().map_err(|_| ())?;
            remaining = count.parse::<usize>().map_err(|_| ())?;
            started = true;
        } else if started {
            if let Some(content) = line.strip_prefix('+') {
                remaining = remaining.checked_sub(1).ok_or(())?;
                lines.insert(next, content.to_owned());
                next += 1;
                last_added = true;
                continue;
            }
            if line.starts_with('\\') && last_added {
                lines.get_mut(&(next - 1)).ok_or(())?.pop();
            } else if !line.starts_with(['-', '\\']) {
                return Err(());
            }
        }
        last_added = false;
    }
    if !started || remaining != 0 {
        return Err(());
    }
    Ok(lines)
}
