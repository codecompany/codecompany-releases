import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { packageName, versionFromTag } from '../lib/manifest.mjs';

const registry = 'https://registry.npmjs.org';
const endpoint = registry + '/@codefoundry%2fcli';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function get(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000), cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`npm registry returned HTTP ${response.status}.`);
  return response.json();
}
const runNpm = args => execFileSync('npm', args, { stdio: 'inherit' });

export async function publishChannel({ operation, tag, archive, integrity, previous }, {
  read = get, download = fetch, run = runNpm, wait = pause
} = {}) {
  const version = versionFromTag(tag);
  if (!['pilot', 'stable'].includes(operation) || !archive || !integrity) throw new Error('Invalid publishing request.');
  if ('sha512-' + createHash('sha512').update(await fs.readFile(archive)).digest('base64') !== integrity) throw new Error('Candidate integrity mismatch.');
  const recordAt = () => read(endpoint + '/' + version);
  function check(record) {
    if (!record) return false;
    if (record.name !== packageName || record.version !== version || record.dist?.integrity !== integrity) {
      throw new Error('Published package differs from the tested candidate.');
    }
    return record.dist?.attestations?.provenance?.predicateType === 'https://slsa.dev/provenance/v1';
  }
  if (operation === 'pilot') {
    const metadata = await read(endpoint);
    if (!metadata?.['dist-tags']?.latest) throw new Error('A pre-existing latest tag is required before pilot; see bootstrap instructions.');
    let record = await recordAt();
    if (!record) {
      await run(['publish', archive, '--access=public', '--tag=next', '--provenance', '--ignore-scripts', '--registry=' + registry]);
    }
    for (let attempt = 0; ; attempt++) {
      record = await recordAt();
      if (check(record)) break;
      if (attempt === 60) throw new Error('Published version or npm provenance is not yet available; inspect before retrying.');
      await wait(10_000);
    }
    const response = await download(`${registry}/@codefoundry/cli/-/cli-${version}.tgz`, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
    if (!response.ok || !response.body) throw new Error('Published npm tarball is not available.');
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 5 * 1024 * 1024) throw new Error('Unexpected npm tarball size.');
      chunks.push(chunk);
    }
    if ('sha512-' + createHash('sha512').update(Buffer.concat(chunks)).digest('base64') !== integrity) throw new Error('Registry tarball differs from the tested candidate.');
  } else {
    if (version.includes('-')) throw new Error('Stable requires a non-prerelease version.');
    const expected = versionFromTag(previous);
    if (!check(await recordAt())) throw new Error('Pilot package or its provenance is unavailable.');
    const metadata = await read(endpoint);
    const current = metadata?.['dist-tags']?.latest;
    if (current !== expected && current !== version) throw new Error('latest changed since approval.');
    if (current !== version) await run(['dist-tag', 'add', `${packageName}@${version}`, 'latest', '--registry=' + registry]);
    for (let attempt = 0; attempt < 8; attempt++) {
      if ((await read(endpoint))?.['dist-tags']?.latest === version) return;
      await wait(2000);
    }
    throw new Error('latest did not converge; inspect before retrying.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [operation, tag, archive, integrity, previous] = process.argv.slice(2);
  await publishChannel({ operation, tag, archive, integrity, previous });
}
