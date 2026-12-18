//! The same commands as an MCP server: JSON-RPC 2.0, one message per line on standard input and output. The tools,
//! their parameters and descriptions come from spec.rs; a call goes through the same checks as the command line
//! (`args::Call::set`) and the same work (`verbs::run`).

use crate::answer::Answer;
use crate::args::Call;
use crate::fail::Fail;
use crate::spec::{self, Given, OPTS, Takes, VERBS, Verb};
use serde_json::{Map, Value, json};
use std::io::{BufRead, Write};

const PROTOCOL: &str = "2025-06-18";
/// The versions whose tool calls are the ones answered here, newest first.
const PROTOCOLS: &[&str] = &["2025-11-25", PROTOCOL, "2025-03-26", "2024-11-05"];

fn schema(v: &Verb) -> Value {
    let mut props = Map::new();
    let mut required = Vec::new();
    match v.given {
        Given::File => {
            props.insert("file".into(), json!({ "type": "string", "description": spec::about_for(v, "file") }));
            required.push("file");
        }
        Given::Files => {
            props.insert(
                "files".into(),
                json!({ "type": "array", "items": { "type": "string" }, "minItems": 1, "description": spec::about_for(v, "files") }),
            );
            required.push("files");
        }
        Given::Query => {
            props.insert("query".into(), json!({ "type": "string", "description": spec::about_for(v, "query") }));
            required.push("query");
        }
        Given::Nothing => {}
    }
    for name in v.opts {
        let o = OPTS.iter().find(|o| o.name == *name).expect("spec.rs checks this");
        let about = spec::about_for(v, o.name);
        let p = match o.takes {
            Takes::Flag => json!({ "type": "boolean", "description": about }),
            Takes::Number => json!({ "type": "integer", "description": about }),
            Takes::List => json!({ "type": "array", "items": { "type": "string" }, "description": about }),
            _ => json!({ "type": "string", "description": about }),
        };
        props.insert(o.name.into(), p);
    }
    json!({ "type": "object", "properties": props, "required": required, "additionalProperties": false })
}

fn description(v: &Verb) -> String {
    if v.about.is_empty() {
        v.summary.to_string()
    } else {
        format!("{} {}", v.summary, v.about.split_whitespace().collect::<Vec<_>>().join(" "))
    }
}

pub fn tools() -> Value {
    let list: Vec<Value> = VERBS
        .iter()
        .filter(|v| v.tool)
        .map(|v| {
            json!({ "name": v.name, "description": description(v), "inputSchema": schema(v), "annotations": annotations(v) })
        })
        .collect();
    json!({ "tools": list })
}

/// What a tool does to the files it is given, as MCP's tool annotations say it, so a client can ask before the ones
/// that change something. Only `edit` replaces a file (the old one goes to the Recycle Bin); the others that write make
/// a new file or folder beside the original. `cite` asks doi.org, and `convert` may fetch what a LaTeX or Typst paper
/// needs; the rest stay on this computer.
fn annotations(v: &Verb) -> Value {
    let reads = matches!(v.name, "read" | "info" | "look");
    json!({
        "title": v.summary,
        "readOnlyHint": reads,
        "destructiveHint": v.name == "edit",
        "idempotentHint": reads,
        "openWorldHint": matches!(v.name, "cite" | "convert"),
    })
}

/// An MCP call's arguments as a command, checked the way the command line is.
pub fn call_of(v: &'static Verb, args: &Map<String, Value>) -> Result<Call, Fail> {
    let mut c = Call::new(v);
    for (k, val) in args {
        match (k.as_str(), v.given) {
            ("file", Given::File) => c.files = vec![val.as_str().unwrap_or("").into()],
            ("files", Given::Files) => {
                c.files = val
                    .as_array()
                    .map(|a| a.iter().filter_map(Value::as_str).map(Into::into).collect())
                    .unwrap_or_default()
            }
            ("query", Given::Query) => c.query = val.as_str().unwrap_or("").to_string(),
            _ if spec::opt(k).is_some_and(|o| o.takes == Takes::List) && val.is_array() => {
                for item in val.as_array().into_iter().flatten() {
                    let Some(t) = item.as_str() else {
                        return Err(Fail::usage(format!("{k} takes a list of strings.")));
                    };
                    c.set(k, Some(t.to_string()))?;
                }
            }
            _ => {
                let text = match val {
                    Value::String(s) => s.clone(),
                    Value::Bool(b) => b.to_string(),
                    Value::Number(n) => n.to_string(),
                    _ => return Err(Fail::usage(format!("{k} takes text, a number or true/false."))),
                };
                c.set(k, Some(text))?;
            }
        }
    }
    c.finish()
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64(b: &[u8]) -> String {
    let mut s = String::with_capacity(b.len().div_ceil(3) * 4);
    for c in b.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= c.len() {
                s.push(B64[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                s.push('=');
            }
        }
    }
    s
}

fn text(t: impl Into<String>) -> Value {
    json!({ "type": "text", "text": t.into() })
}

/// What a tool call answers: the answer as MCP content, and the files that failed as an error text.
pub fn result(answer: Option<Answer>, failed: &[Fail]) -> Value {
    let mut content = Vec::new();
    match &answer {
        Some(Answer::Text(t)) => content.push(text(t.clone())),
        Some(Answer::Json(v)) => content.push(text(serde_json::to_string_pretty(v).unwrap_or_default())),
        Some(Answer::Made(p)) => content.push(text(format!(
            "Made beside the original{}:\n{}",
            if p.len() == 1 { "" } else { "s" },
            p.iter().map(|p| p.display().to_string()).collect::<Vec<_>>().join("\n")
        ))),
        Some(Answer::Pictures(p, note)) => {
            for path in p {
                if let Ok(bytes) = std::fs::read(path) {
                    content.push(json!({ "type": "image", "data": base64(&bytes), "mimeType": "image/png" }));
                }
            }
            let mut t = p.iter().map(|p| p.display().to_string()).collect::<Vec<_>>().join("\n");
            if let Some(n) = note {
                t.push_str("\n");
                t.push_str(n);
            }
            content.push(text(t));
        }
        None => {}
    }
    for f in failed {
        let line = f.line();
        content.push(text(line.strip_prefix("dotany: ").unwrap_or(&line).to_string()));
    }
    json!({ "content": content, "isError": answer.is_none() })
}

/// One message in, the answer out (none for a notification).
pub fn handle(msg: &Value) -> Option<Value> {
    let id = msg.get("id").cloned();
    let method = msg["method"].as_str().unwrap_or("");
    let reply = |r: Result<Value, (i64, String)>| {
        let id = id.clone()?;
        Some(match r {
            Ok(v) => json!({ "jsonrpc": "2.0", "id": id, "result": v }),
            Err((code, m)) => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": m } }),
        })
    };
    match method {
        "initialize" => {
            // the client's version when it is one this server speaks, else this server's own, which the client may
            // then turn down
            let asked = msg["params"]["protocolVersion"].as_str().filter(|a| PROTOCOLS.contains(a)).unwrap_or(PROTOCOL);
            reply(Ok(json!({
                "protocolVersion": asked,
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "dotany", "title": "DotAny", "version": env!("CARGO_PKG_VERSION") },
                "instructions": format!("{} {}", spec::ABOUT, spec::RULES),
            })))
        }
        "ping" => reply(Ok(json!({}))),
        "tools/list" => reply(Ok(tools())),
        "tools/call" => {
            let name = msg["params"]["name"].as_str().unwrap_or("");
            let Some(v) = spec::verb(name).filter(|v| v.tool) else {
                return reply(Err((-32602, format!("There's no tool \u{201c}{name}\u{201d}."))));
            };
            let empty = Map::new();
            let args = msg["params"]["arguments"].as_object().unwrap_or(&empty);
            let r = match call_of(v, args) {
                Ok(c) => {
                    let o = crate::verbs::run(&c);
                    result(o.answer, &o.failed)
                }
                Err(f) => result(None, &[f]),
            };
            reply(Ok(r))
        }
        m if m.starts_with("notifications/") => None,
        m => reply(Err((-32601, format!("No method {m}.")))),
    }
}

/// Serves until standard input ends.
pub fn serve() -> i32 {
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let answer = match serde_json::from_str::<Value>(&line) {
            Ok(Value::Array(batch)) => {
                let all: Vec<Value> = batch.iter().filter_map(handle).collect();
                (!all.is_empty()).then(|| Value::Array(all))
            }
            Ok(msg) => handle(&msg),
            Err(_) => {
                Some(json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Not JSON." } }))
            }
        };
        if let Some(a) = answer {
            if writeln!(out, "{a}").and_then(|_| out.flush()).is_err() {
                break;
            }
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tools_are_the_commands() {
        let t = tools();
        let names: Vec<&str> = t["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["read", "info", "look", "convert", "edit", "merge", "extract", "compress", "cite"]);
        let read = &t["tools"][0];
        assert_eq!(read["inputSchema"]["required"], json!(["file"]));
        assert_eq!(read["inputSchema"]["properties"]["pages"]["type"], "string");
    }

    #[test]
    fn a_call_is_checked_like_the_command_line() {
        let v = spec::verb("convert").unwrap();
        let args = json!({ "files": ["a.mp3"], "normalize": true, "to": "flac" });
        let c = call_of(v, args.as_object().unwrap()).unwrap();
        assert!(c.flag("normalize"));
        let bad = json!({ "files": ["a.mp3"], "colour": "red" });
        assert!(call_of(v, bad.as_object().unwrap()).unwrap_err().sentence().contains("has no option --colour"));
    }

    #[test]
    fn initialize_list_and_unknown_methods() {
        let r = handle(&json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-03-26" } })).unwrap();
        assert_eq!(r["result"]["protocolVersion"], "2025-03-26");
        let r = handle(&json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "1999-01-01" } })).unwrap();
        assert_eq!(r["result"]["protocolVersion"], PROTOCOL);
        assert_eq!(r["result"]["serverInfo"]["name"], "dotany");
        assert!(handle(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).is_none());
        let r = handle(&json!({ "jsonrpc": "2.0", "id": 2, "method": "nope" })).unwrap();
        assert_eq!(r["error"]["code"], -32601);
    }

    #[test]
    fn tools_say_what_they_change() {
        let list = tools();
        let tool = |n: &str| list["tools"].as_array().unwrap().iter().find(|t| t["name"] == n).unwrap().clone();
        assert_eq!(tool("read")["annotations"]["readOnlyHint"], true);
        assert_eq!(tool("edit")["annotations"]["destructiveHint"], true);
        assert_eq!(tool("convert")["annotations"]["destructiveHint"], false);
        assert_eq!(tool("cite")["annotations"]["openWorldHint"], true);
    }

    #[test]
    fn a_failed_call_is_an_error_result() {
        let r = handle(&json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call",
            "params": { "name": "read", "arguments": { "file": "Z:/no/such/file.docx" } } }))
        .unwrap();
        assert_eq!(r["result"]["isError"], true);
        assert!(r["result"]["content"][0]["text"].as_str().unwrap().contains("no file at this path"));
    }

    #[test]
    fn base64_as_the_standard_writes_it() {
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"M"), "TQ==");
    }
}
