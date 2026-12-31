//! CLI adapter and inspection orchestration. Each request resolves providers once.
mod provider;

use crate::{bb, domain::Finding, output, scanner::Scanner};
use privacy_guard::Inspection;
use privacy_guard::strategy::{Coverage, Fallback, Mode, Policy, Step};
use provider::Provider;
use serde::{Deserialize, Deserializer, de::DeserializeOwned};
use serde_json::{Value, json};

// serde also accepts positional arrays for structs and tagged objects for
// unit variants. Neither representation belongs to these JSON contracts.
fn object<T: DeserializeOwned>(input: &[u8]) -> Result<T, ()> {
    if input.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
        return Err(());
    }
    serde_json::from_slice(input).map_err(|_| ())
}

fn name<'de, D: Deserializer<'de>, T: DeserializeOwned>(input: D) -> Result<T, D::Error> {
    T::deserialize(serde::de::value::StringDeserializer::new(
        String::deserialize(input)?,
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    version: u8,
    text: String,
    #[serde(default, deserialize_with = "name")]
    mode: Mode,
    #[serde(default, deserialize_with = "name")]
    fallback: Fallback,
    #[serde(default = "enabled")]
    keep_strong: bool,
    #[serde(default)]
    interactive: bool,
    #[serde(default)]
    excluded: Vec<[usize; 2]>,
}

fn enabled() -> bool {
    true
}

impl Request {
    fn validate(&mut self, scoped: bool) -> Result<(), ()> {
        if self.version != 1
            || privacy_guard::validate_input(&self.text).is_err()
            || self.excluded.len() > 32768
            || (scoped && !self.excluded.is_empty())
        {
            return Err(());
        }
        self.excluded.sort_unstable();
        let mut previous = 0;
        for &[start, end] in &self.excluded {
            let masked = self.text.get(start..end).ok_or(())?;
            if start < previous
                || masked.is_empty()
                || !masked
                    .strip_prefix("[SECRET]")
                    .unwrap_or(masked)
                    .bytes()
                    .all(|b| matches!(b, b' ' | b'\n'))
            {
                return Err(());
            }
            previous = end;
        }
        Ok(())
    }

    fn visible(&self, mut hits: Vec<Finding>) -> Vec<Finding> {
        hits.retain(|hit| {
            let i = self.excluded.partition_point(|&[_, end]| end <= hit.start);
            self.excluded
                .get(i)
                .is_none_or(|&[start, end]| start > hit.start || end < hit.end)
        });
        hits
    }

    fn collect(&self, scanner: &Scanner, policy: Policy) -> Result<(Coverage, Vec<Finding>), ()> {
        let mut rules = None;
        let mut model: Option<Result<Vec<Finding>, ()>> = None;
        loop {
            let predictions = model.as_ref().map(|pass| pass.as_deref().map_err(|_| ()));
            match policy.next(rules.as_deref(), predictions).map_err(|_| ())? {
                Step::Configured => {
                    return Ok((
                        Coverage::Configured,
                        self.visible(scanner.scan(&self.text, false)?),
                    ));
                }
                Step::Rules => rules = Some(self.visible(scanner.rules(&self.text)?)),
                Step::Model => {
                    let result = if self.interactive {
                        scanner.model_interactive(&self.text)
                    } else {
                        scanner.model(&self.text)
                    };
                    model = Some(result.map(|hits| self.visible(hits)));
                }
                Step::Done(coverage) => {
                    let mut hits = rules.unwrap_or_default();
                    if let Some(Ok(predictions)) = model {
                        hits.extend(predictions);
                    }
                    return Ok((coverage, hits));
                }
            }
        }
    }
}

fn select<'a>(
    policy: Policy,
    provider: Option<Provider>,
    coverage: Coverage,
    inspection: Inspection<'a>,
    eligibility: Option<&mut bb::ResultInfo>,
) -> Result<Inspection<'a>, ()> {
    let hits = inspection.findings();
    if hits.len() > 4096 + 16000 {
        return Err(());
    }
    let indexes = match provider {
        Some(provider) => provider.combine(policy, coverage, hits)?,
        None => policy.combine(coverage, hits),
    };
    let selected = inspection
        .select(policy, coverage, &indexes)
        .map_err(|_| ())?;
    // Eligibility belongs to the original prediction even after narrowing.
    if let Some(info) = eligibility {
        info.matched = info
            .matched
            .iter()
            .filter_map(|i| indexes.binary_search(i).ok())
            .collect();
    }
    Ok(selected)
}

pub fn scan<'a>(
    scanner: &Scanner,
    text: &'a str,
    scope: Option<&str>,
) -> Result<(Inspection<'a>, Option<bb::ResultInfo>), ()> {
    let provider = Provider::selected()?;
    let inspection = Inspection::run(text, |text| scanner.scan(text, false)).map_err(|_| ())?;
    let mut info = scope
        .map(|s| bb::check(s, scanner, text, inspection.findings()))
        .transpose()?;
    let inspection = match provider {
        None => inspection,
        Some(p) => select(
            Policy::CONFIGURED,
            Some(p),
            Coverage::Configured,
            inspection,
            info.as_mut(),
        )?,
    };
    Ok((inspection, info))
}

pub fn request(input: &str) -> Result<Value, ()> {
    let mut request: Request = object(input.as_bytes())?;
    let scope = std::env::var("APG_BB_CONTEXT").ok();
    request.validate(scope.is_some())?;
    let provider = Provider::selected()?;
    let scanner = Scanner::context()?;
    let policy = Policy {
        mode: request.mode,
        keep_strong: request.keep_strong,
        fallback: request.fallback,
    };
    let (coverage, hits) = request.collect(&scanner, policy)?;
    // BB checks unfiltered built-ins and caps eligibility before a strategy
    // can narrow the evidence set. Only model predictions can ever qualify.
    let mut eligibility = scope
        .map(|raw| bb::check(&raw, &scanner, &request.text, &hits))
        .transpose()?;
    let inspection = Inspection::run(&request.text, |_| Ok::<_, ()>(hits)).map_err(|_| ())?;
    let selected = select(policy, provider, coverage, inspection, eligibility.as_mut())?;
    let mut response = output::scan_response(&request.text, selected.findings());
    if selected.narrowed() {
        response["withholdContext"] = json!(true);
    }
    response["version"] = json!(1);
    response["mode"] = json!(request.mode);
    response["coverage"] = json!(coverage);
    if let Some(info) = eligibility {
        response["bb"] = json!(info);
    }
    Ok(response)
}
