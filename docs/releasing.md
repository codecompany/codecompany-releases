# npm distribution: review and bootstrap

The workflow files in `examples/workflows/` are **inert examples**. They are
not registered, have not been run, and must not be copied into
`.github/workflows` without separate review and authorization. The release
commands below describe a future process, not completed actions. The design is
adapted from [Storifly's public release repository](https://github.com/Storifly/storifly-releases),
without its desktop installer or private-build integrations.

## Unresolved prerequisites

- Confirm that `@codefoundry/cli` is the final intended name and that the
  authorized publisher controls the `@codefoundry` scope and package. A public
  registry 404 and the observed organization membership do **not** establish
  availability, ownership, or publishing rights. Do not select another name
  without approval.
- Confirm the npm version and public release tag. The provided artifact
  contract is for `0.4.0`; its public release and npm publication are not
  established. The development version in `package.json` is private and is
  not a release or a reservation.
- Approve the actual public Rust CLI binaries, their redistribution rights,
  licensing, platform compatibility (including Linux libc/minimum OS versions),
  and `cf --version` behavior. The user verified the four `0.4.0` archive names
  and single top-level `cf` layout, and that they match the internal
  `SHA256SUMS`; those artifacts are not yet public. Confirm whether an
  `UNLICENSED` npm wrapper is appropriate before publication.
- Establish who may approve the exact artifact bytes and how the
  `SHA256SUMS` digest is independently communicated and recorded. A checksum
  downloaded from the same release as the binaries alone is not independent
  approval. Review the entire contents of every artifact for private source,
  credentials, paths, or other private data **before** making it public.
- Confirm public release hosting, immutable-release support, release
  attestations, runner availability, and the ability of unauthenticated
  consumers to download all four assets. The publisher and provenance of the
  Rust builds are not established here. An immutable release and checksum
  identify bytes; they do not prove source provenance or publisher identity.
- Confirm who administers npm and GitHub, the npm bootstrap route, approval
  reviewers, protected branch/environment rules, and the npm trusted-publisher
  configuration. No credentials, trust, permissions, environments, branch
  rules, release, npm package, or npm tags have been configured by this change.

## Proposed public artifact contract

For a tag `v<VERSION>`, publish a **public prerelease** in this repository
containing `SHA256SUMS` and exactly these four assets:

```
cf_<VERSION>_darwin_amd64.tar.gz
cf_<VERSION>_darwin_arm64.tar.gz
cf_<VERSION>_linux_amd64.tar.gz
cf_<VERSION>_linux_arm64.tar.gz
```

Each gzip tar archive must contain exactly one regular executable named `cf`
at its root. `SHA256SUMS` must contain exactly one lowercase SHA-256 entry per
archive, using the usual `HASH  FILENAME` or `HASH *FILENAME` form. Archives
are limited to 200 MiB and the extracted executable to 256 MiB. Tags are
`v`-prefixed semver without build metadata. This naming/layout is a proposed
interface for future versions based on the verified `0.4.0` layout; confirm it
for each release and change and review the code if the approved artifacts differ.

The launcher has no npm install script. On first invocation it downloads over
HTTPS from the fixed public GitHub release URL, follows only allowlisted GitHub
asset hosts, verifies archive length and SHA-256, extracts only `cf` to stdout
using system `tar`, and verifies the executable length and SHA-256. These
hashes are sealed into the npm package from the approved `SHA256SUMS` and the
verified archive. It caches the binary under
`${XDG_CACHE_HOME:-~/.cache}/codefoundry/cli/<binary-sha256>/cf` and checks it
on each invocation. Tampered cache entries are replaced. Protect the user's
cache against other local users; the cache is not a boundary against a
malicious process running as the same user. Deleting the cache forces a fresh
download. The wrapper passes arguments, standard streams, exit status and
termination signals to the native executable.

## Intended GitHub and npm setup

After independent authorization, review/install the examples as
`.github/workflows/ci.yml`, `.github/workflows/npm-candidate.yml`, and
`.github/workflows/npm-publish.yml`. Review pinned action commits, hosted runner
labels, Node 24.24.0 and its bundled npm version before use. The official
[Node.js v24.24.0 archive](https://nodejs.org/en/download/archive/v24.24.0)
lists npm 11.21.3. The inert publish example checks the actual `npm --version`
at runtime and fails closed unless it is npm 11.21.0+ or 12.2.0+ (including
later major versions). npm OIDC dist-tag operations are not supported by older
CLIs; see [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/).

Protect `main`, the release process and both `npm-pilot` and `npm-stable`
environments with appropriate reviewers and branch restrictions. GitHub may
create a referenced environment without protection, so **create and protect
them before enabling publishing**. The intended trusted publishers are for
this public repository, `npm-publish.yml`, and the corresponding environment:
pilot may publish; stable additionally needs npm's **Allow npm dist-tag**
setting, which is disabled by default and must be separately enabled for the
trusted publisher that runs stable operations. Confirm npm's current
OIDC/environment support and enable provenance. npm requires the trusted
publisher's first successful publish within two days of configuring that
publisher; do not configure trust until the package, workflow and release are
ready for the authorized first publish. Only after all checks and approval,
an administrator may set the repository variable `NPM_PUBLISHING_ENABLED` to
`true`. Until then both publishing jobs skip, even when dispatched. No npm
token is supplied; the jobs use GitHub OIDC.

npm may assign `latest` on the first package publication even when another tag
was requested. The pilot code therefore refuses to publish unless `latest`
already exists. An authorized npm owner must decide and perform an approved
bootstrap/reservation separately, verify its package contents and record its
actual version and `latest` tag. Do not assume a bootstrap version or digest.
If the name cannot be safely reserved this way, stop and redesign the first
publication; never let a pilot silently become the initial stable CLI.

The examples use only GitHub-hosted runners and manual dispatch from `main`
for release operations. The candidate job has `contents: read`; the seal job
additionally requests `id-token: write` and `attestations: write` for GitHub
provenance. Publication verification needs `actions: read` and
`attestations: read`; the separately approved pilot and stable jobs request
only `contents: read` and `id-token: write`. They execute Node, npm, `tar`,
`gh`, `jq`, `openssl`, and the approved native `cf --version` on all four
targets. They do not build Rust, access private source, edit releases, or set
GitHub's latest-release flag.

## Candidate, pilot and stable gates

1. Make only explicitly approved assets public. Record the approved tag and
   independently approved SHA-256 of `SHA256SUMS`. The release must be an
   immutable, published prerelease verifiable with `gh release verify` and
   `gh release verify-asset`. The candidate example checks all five assets
   against that release, compares the independently approved checksum digest,
   verifies all archive checksums, and packs the wrapper once.
2. Four native hosted runners install the **same tarball**, download the public
   asset without a GitHub token, verify it, and invoke `cf --version`. Only
   after every runner succeeds does the example attest the candidate tarball.
   Record the successful run ID, approved digest, npm tarball integrity and
   test evidence. Artifacts expire after 90 days; arrange reviewed retention
   before then. The examples require an unexpired candidate for publication
   and promotion; they do not silently rebuild or replace a published tarball.
3. Dispatch the publishing example with `operation=pilot`, the original run
   ID, tag and approved digest. The verification job checks the successful
   candidate run, GitHub attestation, package identity and approved digest.
   Subject to `npm-pilot` approval, npm publishes those exact bytes under
   `next` using OIDC with provenance. It verifies the registry's integrity,
   provenance metadata and downloaded tarball. Inspect actual pilot results
   before promoting. If npm accepted an upload but the job lost its response,
   inspect the registry's version, provenance and integrity before retrying;
   the example accepts an existing version only when it matches.
4. Dispatch `operation=stable` with the same evidence and the observed current
   `latest` as `previous_latest` (a `v`-prefixed version, including any
   bootstrap version). Subject to separate `npm-stable` approval, it checks
   the published version and npm provenance, rejects prerelease versions,
   compares `latest` with the approved previous value, and moves only npm's
   `latest` tag. A retry is allowed when it is already the target. For a
   rollback, repeat the stable operation for an earlier tested, attested,
   published candidate with the faulty version as `previous_latest`; retain
   its candidate artifact. GitHub release channels are intentionally not
   changed. Review concurrent manual changes: npm dist-tags do not provide
   an atomic compare-and-swap.

If candidate artifacts expire, the examples stop. A reviewed recovery procedure
must establish the identical tested tarball and its attestation before
promotion; rebuilding a different tarball is not a substitute. Monitor registry
eventual consistency and manually investigate any failed verification or
partial tag update. Never overwrite immutable release artifacts.

## Local checks

`npm test` uses local fixtures and needs no dependencies or network. A real
candidate's native matrix and trusted publishing cannot be validated until
the prerequisites above are resolved.
