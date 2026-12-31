# Contributing

Start with [the development rules](AGENTS.md) and the
[specification and verification workflow](docs/development.md). Propose a small change with
one observable outcome. Run the README checks in a disposable checkout.
Include a regression test with synthetic text and describe coverage limits.
Keep model downloads out of ordinary unit tests.

Check the [contract index](contracts/README.md) for shared examples and
conformance tests. Specify the impact on consumers, including behavioral
compatibility, before changing a contract. Use the [component release
guide](docs/releases.md) to stage and test one package independently.

For CLI release builds install the desired Rust targets and run
`bin/build-release aarch64-apple-darwin x86_64-apple-darwin aarch64-unknown-linux-musl x86_64-unknown-linux-musl`
on macOS with the Apple SDK. Verify binary paths and checksums, test a clean
installation and update the CLI version and lock together.
