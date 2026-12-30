use super::*;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    version: u8,
    id: Uuid,
    op: String,
    params: Value,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Page {
    session: Option<Uuid>,
    cursor: Option<String>,
    limit: Option<usize>,
}

pub fn request(remote: bool) -> Result<Value> {
    let input = zeroize::Zeroizing::new(crate::input().map_err(|_| Invalid)?);
    let req: Request = serde_json::from_str(&input)?;
    if req.version != 1 {
        return Err(Incompatible);
    }
    if req.id.is_nil() {
        return Err(Invalid);
    }
    let (result, revision) = transaction(|s| {
        let result = if remote {
            access::dispatch(s, &req.op, req.params)?
        } else {
            match req.op.as_str() {
                op if op.starts_with("bb.") => bb::dispatch(s, op, req.params)?,
                "clear" => {
                    #[derive(Deserialize)]
                    #[serde(deny_unknown_fields)]
                    struct RequestClear {
                        vault: Uuid,
                        scope: maintenance::Clear,
                    }
                    let clear: RequestClear = serde_json::from_value(req.params)?;
                    if clear.vault != s.header.id {
                        return Err(Conflict);
                    }
                    clear.scope.execute(s)?
                }
                "list" => {
                    let page: Page = serde_json::from_value(req.params)?;
                    list(
                        s,
                        page.session,
                        page.limit.unwrap_or(50),
                        page.cursor.as_deref(),
                    )?
                }
                "status" if req.params == json!({}) => status(s)?,
                _ => return Err(Invalid),
            }
        };
        let revision = s.header.revision + u64::from(s.dirty);
        if serde_json::to_vec(&result)?.len() > 4194304 - 256 {
            return Err(Invalid);
        }
        Ok((result, revision))
    })?;
    Ok(json!({"version":1,"id":req.id,"revision":revision,"outcome":"ok","result":result}))
}
