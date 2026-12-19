# Releasing the Code Foundry CLI

The checkout is a private package template. Only the staged package is
configured for public distribution as `@code-company/cf`. Run `node --test`
offline before preparing a release. Keep staging paths, credentials and
native run records outside the checkout.

## Release 0.4.0

On December 19, 2026, the public [GitHub release](https://github.com/codecompany/codecompany-releases/releases/tag/v0.4.0)
and [npm tarball](https://www.npmjs.com/package/@code-company/cf/v/0.4.0)
matched the approved files byte for byte. A clean build using the published
archives reproduced the same npm tarball. The [cask](https://github.com/codecompany/homebrew-tap/blob/3db44ff02d0d500e16dc2bfc4f2daaabf4c987b7/Casks/cf.rb)
downloaded both Mac archives and matched their SHA-256 digests.

| Check | Apple Silicon | Intel |
| --- | --- | --- |
| Apple notarization and stapled ticket | Passed | Passed |
| Gatekeeper assessment on the native host | Passed | Passed |
| Native install and launch via Homebrew | Passed | Passed |
| Native npm first launch and cache reuse | Passed | Passed |

The Apple Silicon host ran macOS 26.5.1, Node.js 24.12.0 and npm 11.6.2.
The [native Intel run](https://github.com/codecompany/codecompany-releases/actions/runs/50529894680/job/155913825322)
used macOS 15.8.3, Node.js 22.23.2, npm 10.9.8 and Homebrew 7.0.21.
Both installers printed `cf 0.4.0` on each architecture. The npm launcher
reused the same cached executable. Quarantine remained present on the bundle
and executable. Both native records passed `scripts/check-macos-results.mjs`
against the same npm tarball. Linux archives were checked for integrity only.

| Input | Value |
| --- | --- |
| Tag | `v0.4.0` |
| Team ID | `D22U4F9HJU` |
| SHA-256 of SHA256SUMS | `5ae96488a3bb2878237ac44cc7238b78cbd635a099c026c493aafb68f3bcaf16` |
| npm integrity | `sha512-5StOHl2lL+rYX2e9JIQ35IXxOKopA8ocr5Kl2KLpwBaBD9osNjfgtzlRvVv0nhUPh9iCSrhdYeHQ02PxlLT/ZQ==` |

## Quarantine investigation

On 2026-12-19 UTC, macOS 26.5.1 on arm64 with native Node 24.12.0, npm 11.6.2
and system bsdtar 3.5.3 produced these results with inert local fixtures.

| Step | Observed `com.apple.quarantine` |
| --- | --- |
| Install a marked local npm tarball offline with scripts disabled | Present on the tarball, absent on the installed script and bin link |
| Write a synthetic Node response to a new archive | Absent |
| Mark that archive with Foundation's `NSURLQuarantinePropertiesKey` | Present |
| Extract the marked archive through standard output, write a new file, rename it | Absent on the new file before and after rename |
| Transfer the raw attribute to the staged file, then place it in the cache using a hard link | Identical bytes on the archive and final file |

A local response cannot establish how a real HTTPS download behaves.
The macOS tests exercise actual attribute operations and refusal of an unsigned
fixture. The machine reported `assessments enabled`. Signature verification
stopped the fixture before a real execution assessment or launch.
The successful policy responses and both-architecture orchestration in unit
tests use test doubles. No fixture establishes a successful native release.

## Sign and check the artifacts

Verify build attestations against the intended source revision and compare
the downloaded files with their original checksums. Place each Mac executable
at `cf.app/Contents/MacOS/cf`. Set `CFBundleExecutable` to `cf`, use package
type `APPL`, and match the bundle version to the release. Sign each bundle
with the approved Developer ID Application certificate, a secure timestamp
and hardened runtime. Verify both signatures. Submit a ZIP containing the
two signed bundles in separate architecture directories to [Apple's notary service](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow).
Check for an Accepted result and match both code directory hashes in the log.
Staple both tickets before archiving. Preserve the signed bytes. For each
architecture, run these commands from its staging directory. Repeat the
validation steps on the unpacked archive, starting at `stapler validate`.
Require enabled assessments and approval.

```sh
xcrun stapler staple cf.app
xcrun stapler validate cf.app
codesign --verify --strict --all-architectures --check-notarization cf.app
spctl --status
spctl --assess --type execute --ignore-cache --no-cache -vv cf.app
syspolicy_check distribution cf.app
```

On macOS 26.5.1, a notarized standalone executable passed the code signature
check but failed the app assessment. The signed, notarized and stapled
top-level bundles passed both checks. See [Apple TN2206](https://developer.apple.com/library/archive/technotes/tn2206/).
Never ignore an assessment failure.

## Candidate inputs

Obtain an independently approved tag, SHA-256 of the **exact** public
`SHA256SUMS` file and the expected ten-character Apple Team ID. Never derive
the approved team from the file under test. The public checksum file must
contain one lowercase SHA-256 line for each archive, with two spaces or
space-star between digest and name. Generate the public checksum file after
signing and packaging. A checksum file that lists additional assets fails
this four-entry contract.

| Node target | Required archive |
| --- | --- |
| darwin/x64 | `cf_<version>_darwin_amd64.tar.gz` |
| darwin/arm64 | `cf_<version>_darwin_arm64.tar.gz` |
| linux/x64 | `cf_<version>_linux_amd64.tar.gz` |
| linux/arm64 | `cf_<version>_linux_arm64.tar.gz` |

Use a `v`-prefixed semantic version without build metadata. Each archive must
be at most 200 MiB with an executable no larger than 256 MiB. Linux archives
contain only a regular executable named `cf` at the root. Mac archives contain
exactly four regular files in this order, including the signed resources and
stapled ticket. Keep each resource within 1 MiB.

```sh
tar -czf "$ARCHIVE" --format ustar --uid 0 --gid 0 --uname root --gname wheel \
  cf.app/Contents/MacOS/cf cf.app/Contents/Info.plist \
  cf.app/Contents/_CodeSignature/CodeResources cf.app/Contents/CodeResources
```

The Mac preflight checks the thin 64-bit Mach-O header, CPU and executable type.

Run these commands from a reviewed checkout with new staging and output paths.
Supply the variables from the approval record and local asset directory.

```sh
node scripts/prepare-candidate.mjs "$TAG" "$SUMS_SHA256" "$TEAM_ID" "$ASSETS" "$STAGE"
npm pack "$STAGE" --pack-destination "$OUT" --offline --ignore-scripts
node scripts/verify-package.mjs "$TAG" "$SUMS_SHA256" "$TEAM_ID" "$TARBALL"
```

Set `TARBALL` to the single tarball from that pack operation. Record the
printed SHA-512 integrity string as `SRI` alongside the approved inputs.
Verification compares the public package metadata, allowlisted files, exact
wrapper contents and manifest with the reviewed checkout. Schema 3 binds the
team, checksum text, archive digests, executable metadata and ordered resource
hashes. Verify the hashes of the five files on the GitHub release before and
after making it public.

## Native acceptance procedure

Installing the local tarball uses npm offline. The first real launch downloads
from the public GitHub release. macOS policy services may also need connectivity.

Use a clean native Intel Mac with x64 Node for the first command and a clean
Apple Silicon Mac with arm64 Node for the second. Use the same reviewed
checkout, immutable tarball and independent inputs on both hosts.

```sh
node scripts/qualify-macos.mjs x64 "$TAG" "$SUMS_SHA256" "$TEAM_ID" "$TARBALL" "$SRI" > intel.json
node scripts/qualify-macos.mjs arm64 "$TAG" "$SUMS_SHA256" "$TEAM_ID" "$TARBALL" "$SRI" > silicon.json
```

Each command requires the requested Node architecture, matching `uname -m`
and `hw.cputype`, plus a native result from `sysctl.proc_translated`.
On Intel, the host may report the x86 CPU family (`7`) or the full x86-64
value (`16777223`). Require `hw.cpu64bit_capable=1` and a `GenuineIntel`
vendor in either case. Only the full x86-64 value is valid in an Intel
Mach-O executable header.

The normal translation probe result is zero. On x64 only, the [documented missing translation
OID](https://developer.apple.com/documentation/apple-silicon/about-the-rosetta-translation-environment)
is accepted when the system reports exactly that missing OID and the CPU
vendor is GenuineIntel. Translation and other probe failures block qualification.

The command installs in a fresh directory, compares the installed files and
bin link with the reviewed package and runs the installed launcher twice.
Both runs must exit zero and print exactly `cf <version>` plus one newline.
It rechecks the cached file after each run and requires the same inode. Keep
both original logs, exit statuses, host identities and JSON outputs.

After authenticating the source of each result, check the pair locally.

```sh
node scripts/check-macos-results.mjs "$TAG" "$SUMS_SHA256" "$TEAM_ID" "$TARBALL" "$SRI" intel.json silicon.json
```

A missing, mismatched or failed record blocks the pair. Matching JSON cannot
prove which machine produced it. Verify the source of the records and keep
Linux smoke tests separate.

## Publish and check

Confirm scope ownership and the intended registry. Publish the exact
qualified tarball, then compare the registry integrity with `SRI`.

```sh
npm publish "$TARBALL" --ignore-scripts --access public --registry=https://registry.npmjs.org/
npm view "@code-company/cf@${TAG#v}" dist.integrity --registry=https://registry.npmjs.org/
```

Update the [Homebrew cask](https://github.com/codecompany/homebrew-tap)
with the release version and both Mac archive digests. Audit the cask and
test the documented installations on clean hosts. Confirm the selected
`cf` path, version and Gatekeeper result. Keep npm and Homebrew installs
in separate prefixes to avoid checking an existing executable by mistake.

## Handling a refusal

The launcher uses the absolute XDG cache root or `~/.cache`, followed by
`codefoundry/cli/<binary-sha256>/cf.app/Contents/MacOS/cf` on macOS. For a new
Mac archive it preserves an existing marker or asks Launch Services to
apply web download quarantine
using the public URL. It copies the exact attribute to the bundle and
its four files, verifies the result and refuses conflicting metadata. Cache
reads require an existing marker. Unsupported filesystems, unexpected attribute formats and missing
tools fail closed.

At the final bundle path the launcher requires enabled assessments, strict
`codesign --verify` with the Developer ID certificate requirements, approved
Team ID and `notarized`, followed by `spctl --assess --type execute`. It
rechecks the marker and repeats verification on cache hits. The installed
system manuals for `codesign`, `csreq`, `xattr` and `spctl` describe these tools.

On failure stop the candidate, record the failing step, OS, architecture,
digests and exit status, and request review of the original artifact or host.
Preserve existing quarantine and system policy. Never retry via an alternate
execution path. Discard an unpublished stage. For a published
failure, deprecate the affected npm version and revert the cask to a verified release if available. Publish
corrected bytes under a new version. Never replace a published archive.
See the [threat model](threat-models/0001-cf.md) for the local trust boundary.
