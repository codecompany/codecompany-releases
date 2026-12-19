import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { packageName, validateManifest, versionFromTag } from '../lib/manifest.mjs';

const [tag, approvedDigest, archive] = process.argv.slice(2);
const version = versionFromTag(tag);
if (!/^[a-f0-9]{64}$/.test(approvedDigest || '') || !archive) throw new Error('Expected tag, approved checksum digest and package.');
const extract = file => execFileSync('tar', ['-xzOf', archive, 'package/' + file], { maxBuffer: 1024 * 1024 });
const pkg = JSON.parse(extract('package.json'));
const manifest = validateManifest(JSON.parse(extract('release-manifest.json')), version);
if (pkg.name !== packageName || pkg.version !== version || pkg.private || pkg.scripts ||
    manifest.checksumsSha256 !== approvedDigest) throw new Error('Candidate identity or approval does not match.');
console.log('sha512-' + createHash('sha512').update(await fs.readFile(archive)).digest('base64'));
