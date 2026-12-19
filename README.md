# Code Foundry CLI

Use `cf` to manage Code Foundry resources from a terminal.
[Releases](https://github.com/codecompany/codecompany-releases/releases)
include archives and SHA-256 checksums for macOS and Linux on Intel x86-64
and ARM64.

## Install

Choose one installation method. Both provide the command `cf`. If you
already use a command with that name, run `type -a cf` to check your PATH.

### Homebrew on macOS

Review the [tap](https://github.com/codecompany/homebrew-tap) before
trusting the cask. Older Homebrew versions without `brew trust` can omit
the second command.

```sh
brew tap codecompany/tap
brew trust --cask codecompany/tap/cf
brew install --cask codecompany/tap/cf
cf --version
```

### npm on macOS or Linux

Use Node.js 22 or later, npm and system tar. Install the native Node.js
build for your processor.

```sh
npm install -g @code-company/cf
cf --version
```

The npm package has no install scripts or third-party dependencies. On
first use it downloads the matching archive from GitHub Releases and checks
both the archive and the extracted executable against the packaged manifest.
Later launches check the cached executable again. The cache lives under
`$XDG_CACHE_HOME/codefoundry/cli` or `~/.cache/codefoundry/cli`.

On macOS the executable stays inside `cf.app`, with its Apple notarization
ticket attached. The launcher preserves download quarantine on the bundle and
executable, checks the Developer ID signature against the expected team, and
requires Gatekeeper approval on every launch. macOS may need network access
to check the ticket. If a check fails, keep quarantine and Gatekeeper enabled.
Report the error with the version, CPU and macOS version. Omit credentials
and other private data.

## Development

Run `node --test` for offline fixture tests. The source package is private
and contains no release manifest. The
[release guide](https://github.com/codecompany/codecompany-releases/blob/main/docs/releasing.md)
describes how to prepare, verify and qualify a distribution tarball.
