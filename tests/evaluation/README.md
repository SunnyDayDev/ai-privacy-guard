# Evaluating a span detector

Run from the repository root with Python 3.11+. The scorer needs only the
standard library. It has no model, tokenizer, service or project dependencies.

## Check the scoring convention

```sh
python3 -m unittest discover -s tests -p test_score.py
python3 tests/evaluation/score.py tests/evaluation/examples.jsonl tests/evaluation/predictions.jsonl
```

The four examples are a scoring exercise. One of two values is fully covered,
the other is partially covered and one of two benign messages has an alert.
Both coverage and the false alarm rate should be 50%.

Each file contains one UTF-8 JSON object per line. Use a unique opaque
ASCII ID (1–64 letters, digits, dots, underscores or hyphens). Supply the
same rows in the same order. No extra fields are accepted in these files.

```json
{"id":"a","text":"Mark blue","expected":[[5,9]]}
```

```json
{"id":"a","status":"complete","findings":[{"start":5,"end":9}]}
```

Label every sensitive value separately. Use an empty list for a benign
message. Offsets are half-open UTF-8 **bytes** in the unchanged string,
including any line endings. For character positions `i, j` in Python,
use `len(text[:i].encode())` and `len(text[:j].encode())`. Never count
the bytes of JSON escaping. Gold spans must not overlap.

Limits are 100,000 rows, 4 MiB per line, 512 KiB per text, 512 gold spans
and 16,000 predictions per message. A malformed range, duplicate ID,
incomplete result or missing row invalidates the run. Keep failed runs
in the reliability report. Never turn an inspection failure into zero hits.

## Try a local scanner

```sh
work=$(mktemp -d)
python3 tests/evaluation/examples.py > "$work/cases.jsonl"
python3 tests/evaluation/scan.py "$work/cases.jsonl" -- /absolute/path/to/scanner scan
```

Replace the command after `--` with a trusted executable and its fixed
options. It receives one original text on stdin. Return a JSON object with
`status` equal to `complete` and a list of `findings` with byte offsets
`start` and `end`. Additional fields are discarded. Exit 0 for success or
1 for success with findings. A timeout (30 seconds), another exit code or
invalid output stops scoring. The runner prints aggregates and end-to-end
median and p95 latency in milliseconds. Use only synthetic inputs and a
trusted local scanner with logging disabled. The runner captures its stdout
in memory and discards stderr. For a batch API, export only the ordered
prediction metadata and use `score.py` instead.

The generator creates 24 bilingual contrast pairs. Each uses one invented
value in both a private and a public context. These pairs exercise the
integration. They are too few and too closely related for release decisions.

## Design a comparison

1. Decide what constitutes a secret, how to treat quotes and punctuation,
   and whether a whole value or the whole message must be protected.
   Freeze these rules before looking at predictions.
2. Build independent families of synthetic contexts. Include short and
   long values, non-Latin text, punctuation, invisible characters, multiple
   values, code, prose and window boundaries. Pair hard negatives with
   similar lengths, formats and vocabulary. Never use session transcripts
   or real credentials.
3. Split by family before generating variants. Keep translations, related
   templates and value variants together. Tune on development data, select
   a configuration on validation data and run the locked test set once.
   After tuning against a result, reserve fresh families for the next test.
4. Save the generator revision, seed, split manifest, class counts, language
   mix, detector settings and runtime versions. Compare identical inputs.
   Report each language and family separately as well as the pooled counts.
   Use separate files per slice. Keep detector-only and combined-policy
   runs separate.
5. Report raw counts and percentages. For uncertainty, resample independent
   families together. A large number of substitutions in a single template
   does not establish a low error rate on new contexts.
6. Measure cold start separately. Repeat warm requests with fixed hardware,
   concurrency and batch size. Record peak resident memory, container peak,
   CPU seconds, wall time and disk usage separately. State which layers are
   included and whether another service was active.

## Read the metrics

| Field | Definition |
| --- | --- |
| `coverage_pct` | Percentage of expected values fully contained in at least one individual finding |
| `exact_pct` | Percentage of values with an exactly matching interval |
| `partial` | Values touched but never fully covered by one finding, including adjoining fragments |
| `missed` | Values with no overlap at all |
| `false_alarm_pct` | Percentage of benign messages with at least one finding |
| `unrelated` | Distinct findings on positive messages that overlap no expected value |

A zero denominator produces JSON null. Rates use different denominators
and need not sum to 100%. A very wide span can cover several values.
Check exact boundaries and unrelated findings to detect overmasking.
