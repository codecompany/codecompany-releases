# Code Foundry CLI distribution

This repository contains the public npm distribution wrapper for the Rust `cf`
CLI. The intended package is `@codefoundry/cli`; ownership and authorization of
that npm scope are **not confirmed**. Nothing in this repository builds or
publishes the private CLI source.

Once an approved version has been published, install it with
`npm install -g @codefoundry/cli` and run `cf`. The launcher downloads the
matching public release archive on first use, verifies it against hashes sealed
into the npm package, and caches the verified executable. It requires Node.js
22 or later, `tar`, HTTPS access to GitHub releases, and a supported
darwin/linux amd64/arm64 machine. Subsequent runs can use the verified cache
offline. The executable receives the original arguments and standard streams.

See [the release guide](docs/releasing.md) for the proposed artifact contract,
unresolved prerequisites, approval boundaries, and candidate/pilot/stable
procedure. No released version is implied by the development template.
