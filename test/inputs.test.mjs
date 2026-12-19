import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture, header } from '../fixtures/archives.mjs';
import { sha256 } from '../lib/archive.mjs';
import { checkMachO } from '../lib/macos.mjs';
import { approvedArchives, versionFromTag } from '../lib/manifest.mjs';

// Reproducible generated inputs. Increase CF_FUZZ_CASES for an extended run.
test('mutated tags, checksum lines and Mach-O header fields fail closed', async t => {
  const { manifest } = await fixture(t);
  const rounds = Number(process.env.CF_FUZZ_CASES ?? 256);
  assert.ok(Number.isSafeInteger(rounds) && rounds > 0);
  let seed = 0x43f0;
  const next = limit => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed % limit;
  };
  const badChars = ['/', '\\', '\0', '\n', '\r', '\t', ' ', '\u2028', '#', '?'];
  for (let i = 0; i < rounds; i++) {
    const version = `${next(100)}.${next(100)}.${next(100)}-rc.${next(1000)}`;
    const tag = 'v' + version;
    assert.equal(versionFromTag(tag), version);
    const at = next(tag.length + 1);
    const invalid = badChars[next(badChars.length)];
    assert.throws(() => versionFromTag(tag.slice(0, at) + invalid + tag.slice(at)));
    const lines = manifest.checksums.trimEnd().split('\n');
    const line = next(lines.length);
    lines[line] += invalid;
    const text = lines.join('\n') + '\n';
    assert.throws(() => approvedArchives(manifest.version, text, sha256(text)));
    const arch = next(2) ? 'arm64' : 'x64';
    const bytes = header(arch);
    bytes[[0, 4, 12][next(3)] + next(4)] ^= 1 << next(8);
    assert.throws(() => checkMachO(bytes, arch));
  }
});
