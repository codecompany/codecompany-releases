import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertSupportedNpmVersion } from '../scripts/check-npm-oidc.mjs';
import { publishChannel } from '../scripts/npm-channel.mjs';

test('npm OIDC dist-tag guard accepts supported versions and fails closed otherwise', () => {
  for (const version of ['11.21.0', '11.21.3', '11.99.0', '12.2.0', '12.2.1', '13.0.0', '24.0.0']) {
    assert.doesNotThrow(() => assertSupportedNpmVersion(version));
  }
  for (const version of ['10.9.9', '11.20.9', '12.1.99', '11.21', '11.21.0-beta.1', 'unknown']) {
    assert.throws(() => assertSupportedNpmVersion(version));
  }
});

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-channel-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bytes = Buffer.from('local candidate');
  const archive = path.join(dir, 'candidate.tgz');
  await fs.writeFile(archive, bytes);
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  const request = { tag: 'v0.4.0', archive, integrity };
  let latest = '0.0.0-bootstrap';
  let record = null;
  const calls = [];
  const dependencies = {
    read: async url => url.endsWith('/0.4.0') ? record : { 'dist-tags': { latest } },
    download: async () => new Response(bytes),
    wait: async () => {},
    run: async args => {
      calls.push(args);
      if (args[0] === 'publish') {
        record = { name: '@codefoundry/cli', version: '0.4.0',
          dist: { integrity, attestations: { provenance: { predicateType: 'https://slsa.dev/provenance/v1' } } } };
      } else {
        latest = '0.4.0';
      }
    }
  };
  return { request, dependencies, calls, setLatest: value => { latest = value; }, setRecord: value => { record = value; } };
}

test('pilot publishes tested bytes to next and stable promotes only approved latest', async t => {
  const { request, dependencies, calls } = await fixture(t);
  await publishChannel({ ...request, operation: 'pilot' }, dependencies);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 2), ['publish', request.archive]);
  assert.ok(calls[0].includes('--tag=next'));
  await publishChannel({ ...request, operation: 'pilot' }, dependencies);
  assert.equal(calls.length, 1);
  await publishChannel({ ...request, operation: 'stable', previous: 'v0.0.0-bootstrap' }, dependencies);
  assert.deepEqual(calls[1].slice(0, 4), ['dist-tag', 'add', '@codefoundry/cli@0.4.0', 'latest']);
  await publishChannel({ ...request, operation: 'stable', previous: 'v0.0.0-bootstrap' }, dependencies);
  assert.equal(calls.length, 2);
});

test('channels reject missing bootstrap, mismatched package and changed latest', async t => {
  const { request, dependencies, calls, setLatest, setRecord } = await fixture(t);
  setLatest(undefined);
  await assert.rejects(publishChannel({ ...request, operation: 'pilot' }, dependencies), /pre-existing latest/);
  assert.equal(calls.length, 0);
  setLatest('0.0.0-bootstrap');
  setRecord({ name: '@codefoundry/cli', version: '0.4.0', dist: { integrity: 'wrong' } });
  await assert.rejects(publishChannel({ ...request, operation: 'pilot' }, dependencies), /differs/);
  setRecord(null);
  await publishChannel({ ...request, operation: 'pilot' }, dependencies);
  setLatest('0.3.0');
  await assert.rejects(publishChannel({ ...request, operation: 'stable', previous: 'v0.0.0-bootstrap' }, dependencies), /changed since approval/);
  assert.equal(calls.length, 1);
  await assert.rejects(publishChannel({ ...request, integrity: 'wrong', operation: 'pilot' }, dependencies), /integrity mismatch/);
});
