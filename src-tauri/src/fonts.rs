//! The fonts on this PC, for the text tool: each family with the weights it has and whether it has
//! italics. Read from the font files' own name and OS/2 tables (only the bytes needed, not whole
//! files), in the Windows fonts folder and the user's own.

use serde::Serialize;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

#[derive(Serialize, Default, Clone)]
pub struct Family {
    name: String,
    /// 100–900, sorted.
    weights: Vec<u16>,
    italic: bool,
}

struct Face {
    family: String,
    weight: u16,
    italic: bool,
}

fn u16_at(b: &[u8], i: usize) -> Option<u16> {
    Some(u16::from_be_bytes([*b.get(i)?, *b.get(i + 1)?]))
}

fn u32_at(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from_be_bytes([*b.get(i)?, *b.get(i + 1)?, *b.get(i + 2)?, *b.get(i + 3)?]))
}

fn read_at(f: &mut File, offset: u64, len: usize) -> Option<Vec<u8>> {
    f.seek(SeekFrom::Start(offset)).ok()?;
    let mut buf = vec![0u8; len];
    f.read_exact(&mut buf).ok()?;
    Some(buf)
}

/// The family name from a name table: the typographic family (16) if there is one, else the family
/// (1); US English from the Windows platform first.
fn family_name(name: &[u8]) -> Option<String> {
    let count = u16_at(name, 2)? as usize;
    let strings = u16_at(name, 4)? as usize;
    let mut best: Option<(u32, String)> = None;
    for i in 0..count {
        let r = 6 + i * 12;
        let (platform, encoding, language, id, len, off) = (u16_at(name, r)?, u16_at(name, r + 2)?, u16_at(name, r + 4)?, u16_at(name, r + 6)?, u16_at(name, r + 8)? as usize, u16_at(name, r + 10)? as usize);
        if id != 1 && id != 16 {
            continue;
        }
        let bytes = name.get(strings + off..strings + off + len)?;
        let text = if platform == 3 || platform == 0 {
            let units: Vec<u16> = bytes.as_chunks::<2>().0.iter().map(|c| u16::from_be_bytes(*c)).collect();
            String::from_utf16_lossy(&units)
        } else if platform == 1 && encoding == 0 {
            bytes.iter().map(|&b| b as char).collect()
        } else {
            continue;
        };
        // Lower is better: typographic before plain, Windows English before other languages.
        let score = (if id == 16 { 0 } else { 10 }) + (if platform == 3 && language == 0x409 { 0 } else if platform == 3 { 1 } else { 2 });
        if best.as_ref().is_none_or(|(s, _)| score < *s) && !text.trim().is_empty() {
            best = Some((score, text.trim().to_string()));
        }
    }
    best.map(|(_, t)| t)
}

/// The faces in one font file (several in a collection).
fn faces_in(path: &Path) -> Vec<Face> {
    let mut out = Vec::new();
    let Ok(mut f) = File::open(path) else { return out };
    let Some(head) = read_at(&mut f, 0, 12) else { return out };
    let offsets: Vec<u32> = if &head[0..4] == b"ttcf" {
        let n = u32_at(&head, 8).unwrap_or(0).min(64) as usize;
        match read_at(&mut f, 12, n * 4) {
            Some(b) => (0..n).filter_map(|i| u32_at(&b, i * 4)).collect(),
            None => return out,
        }
    } else {
        vec![0]
    };
    for base in offsets {
        let Some(dir) = read_at(&mut f, base as u64, 12) else { continue };
        let tables = u16_at(&dir, 4).unwrap_or(0).min(256) as usize;
        let Some(recs) = read_at(&mut f, base as u64 + 12, tables * 16) else { continue };
        let mut name = None;
        let mut os2 = None;
        for i in 0..tables {
            let r = i * 16;
            let tag = &recs[r..r + 4];
            let off = u32_at(&recs, r + 8).unwrap_or(0) as u64;
            let len = u32_at(&recs, r + 12).unwrap_or(0) as usize;
            if tag == b"name" {
                name = Some((off, len.min(1 << 20)));
            } else if tag == b"OS/2" {
                os2 = Some((off, len.min(128)));
            }
        }
        let Some(family) = name.and_then(|(o, l)| read_at(&mut f, o, l)).and_then(|b| family_name(&b)) else { continue };
        // Fonts whose names start with @ are the vertical versions of East Asian fonts.
        if family.starts_with('@') {
            continue;
        }
        let (weight, italic) = os2
            .and_then(|(o, l)| read_at(&mut f, o, l))
            .map(|b| (u16_at(&b, 4).unwrap_or(400), u16_at(&b, 62).unwrap_or(0) & 1 == 1))
            .unwrap_or((400, false));
        // Some fonts give weights like 1–9 or 250; round to the CSS hundreds.
        let weight = if weight < 10 { weight * 100 } else { ((weight + 50) / 100 * 100).clamp(100, 900) };
        out.push(Face { family, weight, italic });
    }
    out
}

fn font_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(win) = std::env::var("WINDIR") {
        dirs.push(PathBuf::from(win).join("Fonts"));
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        dirs.push(PathBuf::from(local).join("Microsoft").join("Windows").join("Fonts"));
    }
    dirs
}

/// Every font family on this PC, by name.
#[tauri::command]
pub async fn list_fonts() -> Vec<Family> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut families: BTreeMap<String, Family> = BTreeMap::new();
        for dir in font_dirs() {
            let Ok(entries) = std::fs::read_dir(&dir) else { continue };
            for e in entries.flatten() {
                let path = e.path();
                let ext = path.extension().and_then(|x| x.to_str()).unwrap_or("").to_ascii_lowercase();
                if !matches!(ext.as_str(), "ttf" | "otf" | "ttc" | "otc") {
                    continue;
                }
                for face in faces_in(&path) {
                    let fam = families.entry(face.family.to_lowercase()).or_insert_with(|| Family { name: face.family.clone(), ..Default::default() });
                    if !fam.weights.contains(&face.weight) {
                        fam.weights.push(face.weight);
                    }
                    fam.italic |= face.italic;
                }
            }
        }
        let mut list: Vec<Family> = families.into_values().collect();
        for f in &mut list {
            f.weights.sort_unstable();
        }
        list
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_name_table() {
        // One Windows / Unicode / en-US record for name 1: "Ab".
        let mut t = vec![0, 0, 0, 1, 0, 18];
        t.extend_from_slice(&[0, 3, 0, 1, 0x04, 0x09, 0, 1, 0, 4, 0, 0]);
        t.extend_from_slice(&[0, b'A', 0, b'b']);
        assert_eq!(family_name(&t).as_deref(), Some("Ab"));
    }

    #[test]
    fn finds_fonts_on_windows() {
        if cfg!(windows) {
            let list = tauri::async_runtime::block_on(list_fonts());
            assert!(list.iter().any(|f| f.name == "Arial"), "Arial should be installed");
            let arial = list.iter().find(|f| f.name == "Arial").unwrap();
            assert!(arial.weights.contains(&400) && arial.weights.contains(&700));
            assert!(arial.italic);
        }
    }
}
