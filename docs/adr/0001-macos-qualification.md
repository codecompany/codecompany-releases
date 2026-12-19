# ADR 0001 — Require macOS approval before launching cf

Keep the source template private. Qualify a staged npm tarball on both
native architectures. A missing result leaves that architecture unverified.

## Context

The launcher verifies file hashes, extracts `cf` through standard output
and writes a new inode. A checksum covers the bytes, while
quarantine belongs to the file. A successful version command alone gives no
evidence about quarantine or Gatekeeper. The [local observations and acceptance
procedure](../releasing.md) describe how to distinguish those results.

The standalone notarized executable failed the top-level application
assessment on macOS 26.5.1. Apple's [code signing guidance](https://developer.apple.com/library/archive/technotes/tn2206/)
requires the application bundle as the assessment target. The packaged CLI
must keep that bundle intact in both distribution channels.

## Decision

The release operator supplies the independently approved checksum digest and
Apple Team ID. Candidate preparation binds both to the package. The launcher
checks the selected archive, executable, signed resources and stapled ticket.
It copies quarantine to the bundle and its files before placing the complete
bundle in the cache. Both the application and its executable must retain
quarantine. Gatekeeper must approve the top-level bundle on every launch. A separate
qualification command checks the native host and the installed package on a
fresh cache and a second invocation. It records one result per architecture.
The package has no install hooks and collects no user telemetry.

## Consequences and alternatives

This adds system tool calls on cache hits. Hosts without working quarantine
storage, verification tools or policy evidence can fail even offline. Refuse
execution in those cases. An unmarked download, an ad hoc signature or a pass
under translation cannot establish that a native customer can run the approved
build. Fabricating quarantine flags or trusting a team extracted from the
candidate would put the decision in the hands of the artifact under test.

## Observed result for 0.4.0

On December 19, 2026, both signed Mac bundles passed `stapler validate`,
`spctl --assess --type execute` and `syspolicy_check distribution` on an
Apple Silicon Mac. The [native Intel test](https://github.com/codecompany/codecompany-releases/actions/runs/50529894680)
also passed all three checks. On both architectures, the public npm and
Homebrew installations printed `cf 0.4.0`. The npm launcher reused the same
executable on its second run and preserved quarantine on the bundle and
executable. See the [release record](../releasing.md#release-040).

On the Intel host, `hw.cputype` returned the x86 family value 7. The original
host check expected the x86-64 Mach-O value, which includes the ABI64 bit.
The qualification script now checks 64-bit capability, CPU vendor, operating
system, machine, Node architecture and translation state separately. The
executable header check still requires the ABI64 bit. Keeping this change
in the qualification script preserves the published launcher's exact bytes.

## Rollback

On any mismatch, stop qualification immediately and retain the failing result
for review. Discard the unpublished stage and revert the local distribution
changes. Leave the affected version blocked. Do not weaken system policy or
alter an existing file's quarantine to make it run.

See the [threat model](../threat-models/0001-cf.md).
