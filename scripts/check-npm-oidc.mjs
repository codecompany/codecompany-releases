import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function assertSupportedNpmVersion(version) {
  const match = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.exec(version);
  if (!match) throw new Error(`Cannot verify npm version for OIDC dist-tags: ${version}`);
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major < 11 || (major === 11 && minor < 21) || (major === 12 && minor < 2)) {
    throw new Error(`npm ${version} is too old for OIDC dist-tag operations; require 11.21.0+ or 12.2.0+.`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const version = execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim();
  assertSupportedNpmVersion(version);
  console.log(`npm ${version} supports OIDC dist-tag operations.`);
}
