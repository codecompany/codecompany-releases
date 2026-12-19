import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { validateManifest, versionFromTag } from '../lib/manifest.mjs';
import { candidatePackage, runtimeFiles } from './template.mjs';

export async function verifyPackage(tag, approvedDigest, team, archive) {
  const version = versionFromTag(tag);
  const tar = (...args) => execFileSync('/usr/bin/tar', args, {
    maxBuffer: 1024 * 1024, timeout: 15_000, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }
  });
  const file = path.resolve(archive);
  const names = [...runtimeFiles, 'package.json', 'release-manifest.json'].map(name => 'package/' + name);
  const listing = tar('-tzf', file).toString().trimEnd().split('\n');
  const details = tar('-tvzf', file).toString().trimEnd().split('\n');
  if (!isDeepStrictEqual([...listing].sort(), names.sort()) ||
      details.length !== names.length || details.some((line, index) => {
        const mode = listing[index] === 'package/bin/cf.mjs' ? '-rwxr-xr-x' : '-rw-r--r--';
        return !line.startsWith(mode + ' ');
      })) {
    throw new Error('Unexpected candidate layout.');
  }
  const extract = name => tar('-xzOf', file, 'package/' + name);
  const pkg = JSON.parse(extract('package.json'));
  const manifest = validateManifest(JSON.parse(extract('release-manifest.json')), version);
  if (!isDeepStrictEqual(pkg, await candidatePackage(version)) ||
      manifest.checksumsSha256 !== approvedDigest || manifest.appleTeamId !== team) {
    throw new Error('Candidate identity or approval does not match.');
  }
  for (const name of runtimeFiles) {
    if (!extract(name).equals(await fs.readFile(new URL('../' + name, import.meta.url)))) {
      throw new Error('Candidate differs from the reviewed wrapper: ' + name);
    }
  }
  return manifest;
}

export function integrity(bytes) {
  return 'sha512-' + createHash('sha512').update(bytes).digest('base64');
}

export async function approvedCandidate(tag, digest, team, candidate, expected) {
  if (integrity(await fs.readFile(candidate)) !== expected) throw new Error('Candidate integrity mismatch.');
  return verifyPackage(tag, digest, team, candidate);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [tag, digest, team, archive] = process.argv.slice(2);
  await verifyPackage(tag, digest, team, archive);
  console.log(integrity(await fs.readFile(archive)));
}
