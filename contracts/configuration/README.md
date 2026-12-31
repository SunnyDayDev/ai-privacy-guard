# Configuration API v1

The Privacy Guard CLI maintainers own this read-only contract. A provider
declares `configuration = 1`. The CLI optionally consumes generation 1.
The [reference example](../../examples/configuration/provider.py) is a
standalone Python 3 executable. Its initial package version is 1.0.0.
A replacement can use any language or internal storage format.

## Load one snapshot

Select a trusted absolute executable in the account's
[configuration section](../../docs/configuration.md). The host starts a
fresh process without a shell or arguments, with working directory `/`,
account `HOME` and `PATH=/usr/bin:/bin`. Pin an absolute interpreter if
needed. The request has no profile, project, inspected text, BB context,
credentials or other settings. The host discards stderr.

Read exactly one UTF-8 JSON object from stdin through EOF, up to 1024
bytes including whitespace. Both keys below are required. The version
is an integer. Boolean and floating-point versions are invalid.

```json
{"version":1,"operation":"load"}
```

Return one UTF-8 JSON object through EOF on stdout and exit zero. The
whole response is limited to 262144 bytes including whitespace. The only
fields are integer `version` equal to 1 and object `settings`. The example
returns the following response.

```json
{"version":1,"settings":{"daemon":true,"ignore":{"presets":["placeholder"]},"git":{"weak":"block"}}}
```

Reject malformed, oversized or incompatible requests, unknown operations,
extra fields, duplicate keys and trailing messages. Fail by exiting nonzero
without output. Never echo requests or log settings. A missing upstream
source or unsupported data must fail. Returning `{}` as the settings object
deliberately selects defaults.

The host allows two seconds for the one-shot exchange, including writing,
reading and process exit. Do not retain open pipes in descendants. A
timeout, excess output, invalid reply, failed validation or unsuccessful
exit makes the inspection incomplete. No retry or substitution occurs.
The host can terminate the process group on error. Closing the pipe,
termination or caller cancellation abandons the request and grants no
authority to modify state. Detached processes and remote work may survive.
The host imposes no process memory limit.

An inspection uses one successful snapshot across its detector calls.
Different invocations can overlap and complete in either order. The
provider owns any backing state and consistency across concurrent reads.
There is no write, migration, ordering or locking protocol. Changing
sources takes effect on the next invocation and leaves prior files in
place. The account trusts the program and all executables it selects.

## Settings object

The same object appears by itself in `config.json`. All fields are optional.
Use unique keys, exact names and types, and omit absent values. Nulls are
invalid throughout. Only worker options and project paths allow arbitrary
field names. No source can set module selection, account enforcement mode,
vault access or BB exceptions through these settings.

| Field | Type, meaning and default |
| --- | --- |
| `daemon` | Boolean on-demand startup, default false |
| `worker` | Worker target for context, masking and Git. Absent means no additional configured worker. |
| `git_worker` | Worker target for Git only, overriding `worker` when present |
| `gitleaks` | Absolute program path for the independent Git check, absent by default |
| `git` | Object with optional `weak`, `policy_source` and `projects` |
| `git.weak` | String `report`, `review` (default) or `block` for eligible worker rules |
| `git.policy_source` | String `snapshot` (default) or `worktree` |
| `git.projects` | Object keyed by exact worktree root. Values override either or both `weak` and `policy_source`. |
| `profiles` | Optional string fields `model` and `gitleaks`, both default `standard`. Other model choices are `contextual`, `code`, `technical`, `strict`. Gitleaks also accepts `strict` and `deep`. |
| `ignore` | Optional arrays `presets` and `regex` of strings, at most 32 entries combined per source |
| `gitleaks_rules` | Optional arrays `enable`, `rules` and `allowlists` described below. Defaults leave native rule selection intact. |

A worker target is a legacy absolute path string or an object containing
exactly one of `program` (absolute executable path) or `container` (1–64
ASCII letters, digits, dots, hyphens or underscores, starting with a
letter or digit). All remaining fields become one [Worker API v1](../worker/README.md)
options object, including an empty object. The legacy form omits options.
Options allow strings, booleans, signed 64-bit integers, finite floats,
arrays and objects. Limit the compact UTF-8 encoding of the options
object to 16384 bytes. Each top-level value starts at depth one, with a
maximum depth of eight. A worker must confirm these options exactly.
Object field order is immaterial. Array order matters. Duplicate keys at
any depth or positional arrays replacing the batch, options, item or
Finding objects invalidate the entire reply. The CLI validates original
UTF-8 byte ranges before policy. Worker rule IDs
must use 1–64 ASCII letters, digits, dots, underscores or hyphens, even
for results excluded by a profile. Use only non-sensitive options.

The [detector policy](../../openspec/specs/detector-policy/spec.md)
defines ignore eligibility and fallback. Omitting `presets` in both active
policies enables the fallback. An explicit empty list disables it.
Supported names are `uuid`, `git_hash`, `git_short_hash`, `git_ref`, `checksum`,
`env_ref_extended`, `ci_ref`, `template_ref`, `placeholder`, `docker_digest`,
`ulid`, `env_ref`, `redacted`, `simple_file_path` (alias `file_path`),
`full_file_path`, `unix_permissions` and `invisible_chars`.

Gitleaks `rules` entries require string `id` and `regex`. Rule IDs must
be unique. Each allowlist has a nonempty string array `regexes` and an
optional ID array `target_rules`. Both `target_rules` and `enable` accept
1–64 distinct IDs when supplied. IDs follow the same character and
length limits as container names. The combined policy allows 32 custom
rules and allowlist expressions in total. Every ignore or Gitleaks regex
must compile in Rust within the configured size limits, use at most
256 bytes and reject empty input. Gitleaks expressions must also work
in the selected Gitleaks version. See [policy selection and review](../../docs/configuration.md#trust-and-review).

## Conformance and history

Run the standard-library checker from a checkout with Python 3 and a
compatible CLI. Use an independently installed provider configured for
synthetic settings. The checker supplies a disposable home and requires
absolute paths. It probes the input size boundary, malformed and
incompatible calls, then verifies recovery through the CLI's settings
validator. It uses no installed model, Git repository or BB. Exit 0 means
the probes passed. Exit 1 reports a failure without provider output.
The checker cannot verify internal data handling or backing store consistency.

```sh
python3 contracts/configuration/check.py \
  --cli "$PWD/target/debug/privacy-guard" \
  --program "$PWD/examples/configuration/provider.py"
```

To exercise the full synthetic example above against an independent
provider, configure it to return those settings and run the same
[consumer tests](../../tests/test_configuration.py) as the example.

```sh
APG_CONFIGURATION_CLI="$PWD/target/debug/privacy-guard" \
APG_CONFIGURATION_PROGRAM="$PWD/examples/configuration/provider.py" \
python3 tests/test_configuration.py ProviderContract
```

Generation 1 introduces the single load operation. Version provider
packages independently using SemVer. Strict decoders can reject added
fields. A changed wire shape, default or authority requires a compatible
host before activation. Incompatible generations fail closed. Restoring
a compatible program needs no host state migration.
