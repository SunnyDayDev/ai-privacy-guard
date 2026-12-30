# Contributing

Start with [the development rules](AGENTS.md) and the
[specification and verification workflow](docs/development.md). Propose a small change with
one observable outcome. Run the README checks in a disposable checkout.
Include a regression test with synthetic text and describe coverage limits.
Keep model downloads out of ordinary unit tests.

For release builds install the desired Rust targets and run
`bin/build-release aarch64-apple-darwin x86_64-apple-darwin aarch64-unknown-linux-musl x86_64-unknown-linux-musl`
on macOS with the Apple SDK. Verify binary paths and checksums, test a clean
installation and update version references together.
