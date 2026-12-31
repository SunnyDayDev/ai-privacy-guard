# Provider and application contracts

Choose the boundary closest to the behavior you want to change. Each
document identifies the inputs, results, errors and checks for its side
of that boundary. Use synthetic data when testing a replacement.

| Implement or use | Consumer | Definition and checks |
| --- | --- | --- |
| Inspection in a Rust host | Applications including the CLI | [Application API](application/README.md) |
| Personal settings provider | CLI | [Configuration v1](configuration/README.md) |
| Detector batch and masking | CLI, direct clients and mail | [Worker v1](worker/README.md) |
| Prediction service | Worker | [Model v1](model/README.md) |
| Inspection client or Finding selector | BB or CLI respectively | [Strategy and selection v1](../docs/strategies.md) |
| Transactional row backend | Vault | [Storage v1](storage/README.md) |
| Encrypted evidence client | Vault owner | [Reader v1](reader/README.md) |
| Component publisher | Installer and integrators | [Manifest v1](installation/README.md) |

The host owns acceptance checks. A provider owns its runtime, configuration
beyond the boundary and any remote destinations. An executable needs no
registration with this project. A client must distinguish unsupported,
unavailable or incomplete results from success. A declared generation
does not prove correct behavior.

For selection and state ownership see [profiles](../docs/modules.md).
The [behavior index](../openspec/README.md) also covers CLI, hook, Git,
BB and vault operations. Follow the [compatibility rules](../docs/architecture-requirements.md#contracts-and-compatibility)
and [release procedure](../docs/releases.md) when changing a contract.
