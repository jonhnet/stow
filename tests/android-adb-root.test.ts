import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rootAndWait } from './android-shell/adb-root.mjs';

function clock() {
  let time = 0;
  return { timeout: 1000, now: () => time, pause: async (ms: number) => { time += ms; } };
}

test('root readiness survives a closed root command and an offline daemon', async () => {
  const replies = ['2000', new Error('adb: unable to connect for root: closed'), new Error('error: device offline'), '0'];
  const calls: string[] = [];
  await rootAndWait((...args: string[]) => {
    calls.push(args.join(' '));
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    assert.ok(typeof reply === 'string');
    return reply;
  }, clock());
  assert.deepEqual(calls, ['shell id -u', 'root', 'shell id -u', 'shell id -u']);
  assert.equal(replies.length, 0);
});

test('a root command success alone is not readiness', async () => {
  await assert.rejects(rootAndWait((...args: string[]) => args[0] === 'root' ? 'restarting adbd as root' : '2000', clock()), /did not become root/);
});

test('an emulator that stays offline has a bounded failure', async () => {
  await assert.rejects(rootAndWait(() => { throw new Error('error: device offline'); }, clock()), /did not become root/);
});

test('unsupported root and unrelated errors fail immediately', async () => {
  const denied = clock(); denied.pause = async () => assert.fail('must not retry unsupported root');
  await assert.rejects(rootAndWait((...args: string[]) => args[0] === 'root' ? 'adbd cannot run as root in production builds' : '2000', denied), /cannot run as root/);
  await assert.rejects(rootAndWait(() => { throw new Error('spawn adb ENOENT'); }, denied), /ENOENT/);
});
