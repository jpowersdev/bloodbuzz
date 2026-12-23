use std::collections::HashMap;
use std::io::{self, BufRead, Write};
use std::str::FromStr;

use harfrust::font::{Blob, Font};
use harfrust::{Buffer, Direction, SerializeFlags, ShapeOptions, ShapePlan, ShaperFont, Tag};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
struct Request {
    id: Option<String>,
    font: String,
    text: String,
    #[serde(default)]
    options: String,
}

#[derive(Serialize)]
struct Response {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    output: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

struct FastOpts {
    no_glyph_names: bool,
    direction: Option<Direction>,
    variations: Vec<(Tag, f32)>,
}

fn parse_fast_opts(opts: &str) -> Option<FastOpts> {
    let mut no_glyph_names = false;
    let mut direction = None;
    let mut variations = Vec::new();
    for tok in opts.split_whitespace() {
        if tok == "--no-glyph-names" {
            no_glyph_names = true;
        } else if let Some(d) = tok.strip_prefix("--direction=") {
            direction = Some(match d {
                "ltr" => Direction::LeftToRight,
                "rtl" => Direction::RightToLeft,
                "ttb" => Direction::TopToBottom,
                "btt" => Direction::BottomToTop,
                _ => return None,
            });
        } else if let Some(v) = tok.strip_prefix("--variations=") {
            for part in v.split(',') {
                let (tag_s, val_s) = part.split_once('=')?;
                let tag = Tag::from_str(tag_s).ok()?;
                let val: f32 = val_s.parse().ok()?;
                variations.push((tag, val));
            }
        } else {
            return None;
        }
    }
    Some(FastOpts {
        no_glyph_names,
        direction,
        variations,
    })
}

struct CachedPlanEntry {
    instance: Font,
    plans: Vec<ShapePlan>,
}

fn main() {
    let cache_mode = std::env::var("HARFRUST_CACHE").unwrap_or_else(|_| "bytes".to_string());
    let use_plan_cache = cache_mode == "plan";

    let mut byte_cache: HashMap<String, Blob> = HashMap::new();
    let mut plan_cache: HashMap<(String, String), CachedPlanEntry> = HashMap::new();
    let mut buffer = Buffer::new();

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());

    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(err) => {
                let _ = serde_json::to_writer(
                    &mut out,
                    &Response {
                        id: None,
                        ok: false,
                        output: None,
                        error: Some(format!("stdin read error: {err}")),
                    },
                );
                let _ = writeln!(out);
                let _ = out.flush();
                break;
            }
        };

        if line.trim().is_empty() {
            continue;
        }

        let resp = match serde_json::from_str::<Request>(&line) {
            Ok(req) => {
                let shaped_res = if let Some(fopts) = parse_fast_opts(&req.options) {
                    if use_plan_cache {
                        let key = (req.font.clone(), req.options.clone());
                        if !plan_cache.contains_key(&key) {
                            match std::fs::read(&req.font) {
                                Ok(bytes) => match Font::new(bytes, 0) {
                                    Some(font) => {
                                        let instance = font
                                            .instance_builder()
                                            .variations(fopts.variations.iter().copied())
                                            .build();
                                        plan_cache.insert(
                                            key.clone(),
                                            CachedPlanEntry {
                                                instance,
                                                plans: Vec::new(),
                                            },
                                        );
                                    }
                                    None => {
                                        return;
                                    }
                                },
                                Err(e) => {
                                    let _ = serde_json::to_writer(
                                        &mut out,
                                        &Response {
                                            id: req.id,
                                            ok: false,
                                            output: None,
                                            error: Some(format!("cannot read font: {e}")),
                                        },
                                    );
                                    let _ = writeln!(out);
                                    let _ = out.flush();
                                    continue;
                                }
                            }
                        }
                        let entry = plan_cache.get_mut(&key).unwrap();
                        let shaping_font = ShaperFont::new(&entry.instance);
                        buffer.clear();
                        buffer.push_str(&req.text);
                        buffer.reset_clusters();
                        if let Some(d) = fopts.direction {
                            buffer.set_direction(d);
                        }
                        buffer.guess_segment_properties();
                        let pkey = harfrust::ShapePlanKey::new(
                            &entry.instance,
                            buffer.script(),
                            buffer.direction(),
                        );
                        let plan_idx = match entry.plans.iter().position(|p| pkey.matches(p)) {
                            Some(i) => i,
                            None => {
                                entry.plans.push(ShapePlan::new(
                                    &entry.instance,
                                    buffer.direction(),
                                    buffer.script(),
                                    None,
                                    &[],
                                ));
                                entry.plans.len() - 1
                            }
                        };
                        let plan = &entry.plans[plan_idx];
                        match harfrust::shape(
                            &shaping_font,
                            &mut buffer,
                            ShapeOptions::new().plan(Some(plan)),
                        ) {
                            Ok(()) => {
                                let flags = if fopts.no_glyph_names {
                                    SerializeFlags::NO_GLYPH_NAMES
                                } else {
                                    SerializeFlags::default()
                                };
                                Ok(buffer.serialize(Some(&shaping_font), flags))
                            }
                            Err(e) => Err(format!("shape error: {e:?}")),
                        }
                    } else {
                        // Exact apples-to-apples with bloodbuzz CLI: cache ONLY raw font bytes
                        if !byte_cache.contains_key(&req.font) {
                            match std::fs::read(&req.font) {
                                Ok(bytes) => {
                                    byte_cache.insert(req.font.clone(), Blob::from(bytes));
                                }
                                Err(e) => {
                                    let _ = serde_json::to_writer(
                                        &mut out,
                                        &Response {
                                            id: req.id,
                                            ok: false,
                                            output: None,
                                            error: Some(format!("cannot read font: {e}")),
                                        },
                                    );
                                    let _ = writeln!(out);
                                    let _ = out.flush();
                                    continue;
                                }
                            }
                        }
                        let bytes = byte_cache.get(&req.font).unwrap().clone();
                        match Font::new(bytes, 0) {
                            Some(font) => {
                                let instance = font
                                    .instance_builder()
                                    .variations(fopts.variations.iter().copied())
                                    .build();
                                let shaping_font = ShaperFont::new(&instance);
                                buffer.clear();
                                buffer.push_str(&req.text);
                                buffer.reset_clusters();
                                if let Some(d) = fopts.direction {
                                    buffer.set_direction(d);
                                }
                                buffer.guess_segment_properties();
                                match harfrust::shape(
                                    &shaping_font,
                                    &mut buffer,
                                    ShapeOptions::new(),
                                ) {
                                    Ok(()) => {
                                        let flags = if fopts.no_glyph_names {
                                            SerializeFlags::NO_GLYPH_NAMES
                                        } else {
                                            SerializeFlags::default()
                                        };
                                        Ok(buffer.serialize(Some(&shaping_font), flags))
                                    }
                                    Err(e) => Err(format!("shape error: {e:?}")),
                                }
                            }
                            None => Err("face index 0 not found".to_string()),
                        }
                    }
                } else {
                    hr_shape::shape(&req.font, &req.text, &req.options)
                        .map(|s| s.trim_end().to_string())
                };

                match shaped_res {
                    Ok(shaped) => Response {
                        id: req.id,
                        ok: true,
                        output: Some(shaped),
                        error: None,
                    },
                    Err(err) => Response {
                        id: req.id,
                        ok: false,
                        output: None,
                        error: Some(err),
                    },
                }
            }
            Err(err) => Response {
                id: None,
                ok: false,
                output: None,
                error: Some(format!("invalid request JSON: {err}")),
            },
        };

        let _ = serde_json::to_writer(&mut out, &resp);
        let _ = writeln!(out);
        let _ = out.flush();
    }
}
