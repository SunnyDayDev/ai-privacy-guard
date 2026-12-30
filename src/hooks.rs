use crate::{Host, Scanner, setup::Mode};
use serde_json::{Value, json};

fn check(data: &Value, event: &str) -> Result<Option<&'static str>, ()> {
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
    let text = match v {
        Value::String(s) => s.clone(),
        _ => v.to_string(),
    };
    let scanner = Scanner::context()?;
    let mut hits = scanner.scan(&text, false)?;
    // JSON strings may escape newlines and quotes that are part of a credential.
    if hits.is_empty() && !v.is_string() {
        let mut decoded = String::new();
        collect_strings(v, &mut decoded);
        hits = scanner.scan(&decoded, false)?;
    }
    Ok(hits.first().map(|h| h.category))
}
fn collect_strings(v: &Value, out: &mut String) {
    match v {
        Value::String(s) => {
            out.push_str(s);
            out.push('\n')
        }
        Value::Object(o) => {
            for v in o.values() {
                collect_strings(v, out)
            }
        }
        Value::Array(a) => {
            for v in a {
                collect_strings(v, out)
            }
        }
        _ => (),
    }
}

pub fn handle(host: Host, event: &str, data: Result<Value, ()>, mode: Mode) -> Value {
    let message = match data.as_ref().map_err(|_| ()).and_then(|d| check(d, event)) {
        Ok(None) => return json!({}),
        Ok(Some(kind)) if mode == Mode::Notify => {
            return json!({"systemMessage":format!("Privacy Guard detected {kind}. Notify only.")});
        }
        Err(_) if mode == Mode::Notify => {
            return json!({"systemMessage":"Privacy Guard inspection incomplete. Notify only."});
        }
        Ok(Some(kind)) => format!("Privacy Guard detected {kind}. Remove the value and retry."),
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
