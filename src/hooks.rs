use crate::{Host, Scanner, setup::Mode};
use privacy_guard::Inspection;
use serde_json::{Value, json};

fn check(
    data: &Value,
    event: &str,
    host: Host,
    saved: &mut bool,
) -> Result<Option<&'static str>, ()> {
    if data["hook_event_name"] != event {
        return Err(());
    }
    let v = match event {
        "UserPromptSubmit" => data.get("prompt").filter(|p| p.is_string()),
        "PreToolUse" => data.get("tool_input"),
        "PostToolUse" => data.get("tool_response"),
        _ => None,
    }
    .ok_or(())?;
    if v.is_null() {
        return Err(());
    }
    let mut text = match v {
        Value::String(s) => s.clone(),
        _ => v.to_string(),
    };
    let scanner = Scanner::context()?;
    let detect = |text: &str| scanner.scan(text, false);
    let mut inspection = Inspection::run(&text, detect).map_err(|_| ())?;
    let mut fields = Vec::new();
    if v.is_string() {
        fields.push(0..text.len());
    } else if inspection.findings().is_empty() {
        // Preserve the original decoded fallback and its per-string boundaries.
        drop(inspection);
        text.clear();
        collect_strings(v, &mut text, &mut fields);
        inspection = Inspection::run(&text, detect).map_err(|_| ())?;
    } else {
        fields = serialized_fields(&text);
    }
    let Some(hit) = inspection.findings().first() else {
        return Ok(None);
    };
    let supplied = |field: &str| data.get(field).map(|id| id.as_str().unwrap_or_default());
    *saved = inspection.record(|text, hits, all| {
        crate::vault::Capture {
            origin: match host {
                Host::Claude => "claude",
                Host::Codex => "codex",
            },
            kind: event,
            session: supplied("session_id"),
            event: supplied("event_id"),
            exposure: event == "PostToolUse",
            fields: &fields,
        }
        .record(text, hits, all, false)
    });
    Ok(Some(hit.category))
}

// Only indexes the strings in our own compact serialization. Never join
// adjacent fields or include object keys in an excerpt.
fn serialized_fields(text: &str) -> Vec<std::ops::Range<usize>> {
    let bytes = text.as_bytes();
    let mut fields = vec![];
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'"' {
            i += 1;
            continue;
        }
        let start = i;
        i += 1;
        while i < bytes.len() && bytes[i] != b'"' {
            i += if bytes[i] == 92 { 2 } else { 1 };
        }
        i += 1;
        if bytes.get(i) != Some(&b':') {
            fields.push(start..i)
        }
    }
    fields
}

fn collect_strings(v: &Value, out: &mut String, fields: &mut Vec<std::ops::Range<usize>>) {
    match v {
        Value::String(s) => {
            let start = out.len();
            out.push_str(s);
            fields.push(start..out.len());
            out.push('\n')
        }
        Value::Object(o) => {
            for child in o.values() {
                collect_strings(child, out, fields)
            }
        }
        Value::Array(a) => {
            for child in a {
                collect_strings(child, out, fields)
            }
        }
        _ => (),
    }
}

pub fn handle(host: Host, event: &str, data: Result<Value, ()>, mode: Mode) -> Value {
    let mut saved = true;
    let result = data
        .as_ref()
        .map_err(|_| ())
        .and_then(|d| check(d, event, host, &mut saved));
    let warning = if saved {
        ""
    } else {
        " Vault recording failed."
    };
    let message = match result {
        Ok(None) => return json!({}),
        Ok(Some(kind)) if mode == Mode::Notify => {
            return json!({"systemMessage":format!("Privacy Guard detected {kind}. Notify only.{warning}")});
        }
        Err(_) if mode == Mode::Notify => {
            return json!({"systemMessage":"Privacy Guard inspection incomplete. Notify only."});
        }
        Ok(Some(kind)) => {
            format!("Privacy Guard detected {kind}. Remove the value and retry.{warning}")
        }
        Err(_) => {
            "Privacy Guard could not complete inspection. Check local configuration.".to_owned()
        }
    };
    let tool = data
        .as_ref()
        .ok()
        .and_then(|d| d["tool_name"].as_str())
        .unwrap_or("");
    match event {
        "PreToolUse" => {
            json!({"systemMessage":message,"hookSpecificOutput":{"hookEventName":event,"permissionDecision":"deny","permissionDecisionReason":message}})
        }
        "PostToolUse" if host == Host::Claude => {
            let replacement = match tool {
                "Bash" => json!({"stdout":message,"stderr":"","interrupted":false,"isImage":false}),
                name if name.starts_with("mcp__") => json!(message),
                _ => return json!({"continue":false,"stopReason":message,"systemMessage":message}),
            };
            json!({"systemMessage":message,"hookSpecificOutput":{"hookEventName":event,"updatedToolOutput":replacement}})
        }
        "UserPromptSubmit" if host == Host::Claude => {
            json!({"decision":"block","reason":message,"hookSpecificOutput":{"hookEventName":event,"suppressOriginalPrompt":true}})
        }
        _ => json!({"decision":"block","reason":message,"systemMessage":message}),
    }
}
