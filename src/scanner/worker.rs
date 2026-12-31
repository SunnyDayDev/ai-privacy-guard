//! Worker API v1 response validation, before filtering or masking.
use super::settings::Options;
use serde::{
    Deserialize, Deserializer,
    de::{Error, MapAccess, SeqAccess, Visitor, value::MapAccessDeserializer},
};
use serde_json::Value;
use std::fmt;

// Derived struct decoders also accept positional sequences. Require the
// object form and let each record reject duplicate and unknown fields.
struct Object<T>(T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Object<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Record<T>(std::marker::PhantomData<T>);

        impl<'de, T: Deserialize<'de>> Visitor<'de> for Record<T> {
            type Value = Object<T>;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("worker object")
            }

            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                T::deserialize(MapAccessDeserializer::new(map)).map(Object)
            }
        }

        d.deserialize_map(Record(std::marker::PhantomData))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    version: u32,
    status: String,
    engine_version: String,
    policy_version: String,
    #[serde(default, deserialize_with = "confirmed")]
    options: Option<Options>,
    items: Vec<Object<Row>>,
}

// A legacy response omits this field. A supplied object must retain all
// original names until duplicate checks finish, including inside arrays.
fn confirmed<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Options>, D::Error> {
    match d.deserialize_map(OptionValue)? {
        Value::Object(options) => Ok(Some(options)),
        _ => Err(D::Error::custom("expected worker options")),
    }
}

struct OptionValue;

impl<'de> serde::de::DeserializeSeed<'de> for OptionValue {
    type Value = Value;

    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Value, D::Error> {
        d.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for OptionValue {
    type Value = Value;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("worker option")
    }

    fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Value, M::Error> {
        let mut values = Options::new();
        while let Some(key) = map.next_key::<String>()? {
            if values.contains_key(&key) {
                return Err(M::Error::custom("duplicate option"));
            }
            values.insert(key, map.next_value_seed(OptionValue)?);
        }
        Ok(Value::Object(values))
    }

    fn visit_seq<S: SeqAccess<'de>>(self, mut seq: S) -> Result<Value, S::Error> {
        let mut values = Vec::new();
        while let Some(value) = seq.next_element_seed(OptionValue)? {
            values.push(value);
        }
        Ok(Value::Array(values))
    }

    fn visit_bool<E: Error>(self, value: bool) -> Result<Value, E> {
        Ok(value.into())
    }

    fn visit_str<E: Error>(self, value: &str) -> Result<Value, E> {
        Ok(value.into())
    }

    fn visit_i64<E: Error>(self, value: i64) -> Result<Value, E> {
        Ok(value.into())
    }

    fn visit_u64<E: Error>(self, value: u64) -> Result<Value, E> {
        Ok(value.into())
    }

    fn visit_f64<E: Error>(self, value: f64) -> Result<Value, E> {
        Ok(value.into())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    id: String,
    status: String,
    findings: Vec<Object<Hit>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Hit {
    pub category: String,
    pub source: String,
    pub rule_id: String,
    pub start: usize,
    pub end: usize,
}

pub(super) fn decode(expected: Option<&Options>, bytes: &[u8], text: &str) -> Result<Vec<Hit>, ()> {
    if bytes.len() > 4 * 1024 * 1024 {
        return Err(());
    }
    let Object(b): Object<Batch> = serde_json::from_slice(bytes).map_err(|_| ())?;
    if b.version != 1
        || b.options.as_ref() != expected
        || b.status != "complete"
        || b.engine_version != "1.0.0"
        || b.policy_version.len() != 16
        || !b.policy_version.bytes().all(|c| c.is_ascii_hexdigit())
        || b.items.len() != 1
    {
        return Err(());
    }
    let Object(item) = b.items.into_iter().next().ok_or(())?;
    if item.findings.len() > 16000 || item.id != "1" || item.status != "complete" {
        return Err(());
    }
    // Bound repeated work on overlapping spans from an external worker.
    let mut budget = 4 * 1024 * 1024usize;
    for Object(h) in &item.findings {
        if h.start >= h.end
            || text.get(h.start..h.end).is_none()
            || !matches!(h.source.as_str(), "model" | "rule")
            || h.rule_id.is_empty()
            || h.rule_id.len() > 64
            || !h
                .rule_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        {
            return Err(());
        }
        budget = budget.checked_sub(h.end - h.start).ok_or(())?;
    }
    Ok(item.findings.into_iter().map(|Object(hit)| hit).collect())
}
