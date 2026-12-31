# Component Manifest v1

The installation maintainers own this contract. Each publisher owns its
declarations. The [installation scenarios](../../openspec/specs/installation/spec.md)
and [release guide](../../docs/releases.md) cover the installer and packages.

A release provides one `component.json`. This example is a replacement
worker whose inference runs in process.

```json
{
  "schema": 1,
  "component": "example-filter",
  "version": "2.1.0-rc.1+cpu",
  "provides": { "worker": 1 },
  "requires": {},
  "optional": {}
}
```

All six fields are required. Use one UTF-8 JSON object at most 16,384
bytes including whitespace. Duplicate keys at any level, extra fields,
invalid UTF-8 and a BOM are errors.

| Field | Meaning |
| --- | --- |
| `schema` | Integer 1. A breaking manifest change gets a new schema. |
| `component` | Unique package ID. Third parties choose their own. |
| `version` | Package SemVer, at most 100 ASCII characters. |
| `provides` | Object mapping supported contract IDs to generations. |
| `requires` | Object mapping mandatory contract IDs to generations. |
| `optional` | Object mapping contract IDs to generations when selected. Must be disjoint from `requires`. |

IDs match `[a-z][a-z0-9-]{0,62}` in full. Generations are JSON integers
1–65535. Booleans and floating-point values fail. Use SemVer
`MAJOR.MINOR.PATCH[-PRERELEASE][+BUILD]` without a `v` prefix. Numeric core
parts and wholly numeric prerelease identifiers have no leading zeros.
Prerelease and build parts use nonempty dot-separated identifiers of ASCII
letters, digits and hyphens. Build identifiers may have leading zeros.

## Check a proposed assembly

Run [check.py](check.py) with Python 3.11+ on macOS or Linux. It needs no
checkout, registry, provider installation, weights or BB. Supply 1–64 paths
to regular files, one per selected component. A final symlink is rejected.
For example, save the JSON above in `filter.json` and supply it with your
CLI manifest.

```sh
python3 contracts/installation/check.py cli/component.json filter.json
```

The check uses every declaration regardless of file order. Each component
ID occurs once. Multiple packages can provide a contract at the same
generation. Conflicting offers fail. Every required contract must be
provided at the exact generation. Each optional contract must match if
present. Unrelated extra contracts are allowed. The command exits 0 for
compatible declarations or 1 for invalid inputs or incompatibility.
Diagnostics omit file contents. The checker performs no discovery, starts
no components and changes no state. Use immutable files during a check.
Interrupt or retry freely. A new process evaluates each choice separately.

A passing check establishes agreement of declarations only. Use the
relevant protocol tests with synthetic inputs before deployment. Capabilities
such as supported model profiles can differ within a generation. Runtime
consumers still validate individual responses and report incomplete
inspection on failure. Package SemVer, the worker's wire `engine_version`,
policy revision and a vault's stored schema have separate meanings.

To test a different checker, supply its executable path to the
[synthetic suite](../../tests/test_distribution_contract.py). The checker
receives only manifest paths as positional arguments. Use a trusted
executable. Each invocation has a five-second test timeout.

```sh
python3 tests/test_distribution_contract.py contracts/installation/check.py
```

## History

Generation 1 introduces independent releases and exact contract generations.
The original `v0.5.0` bundle predates manifests. Its CLI offers the legacy
CLI and BB vault operations and lacks the strategy command. Only the
installer's default pins use the legacy declarations.
