use std::io::{self, BufRead, Write};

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

fn main() {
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
            Ok(req) => match hr_shape::shape(&req.font, &req.text, &req.options) {
                Ok(shaped) => Response {
                    id: req.id,
                    ok: true,
                    output: Some(shaped.trim_end().to_string()),
                    error: None,
                },
                Err(err) => Response {
                    id: req.id,
                    ok: false,
                    output: None,
                    error: Some(err),
                },
            },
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
