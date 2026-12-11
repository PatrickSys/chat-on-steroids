import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const policy = JSON.stringify({
  lanes: [{ sessionId: 'native-prime', stream: 'Example Agents 6',
    mission: 'Execution', providerProject: 'Example' }]
});
async function native(dir: string, name: string, meta: Record<string, unknown>) {
  const folder = path.join(dir, name);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'meta.json'), JSON.stringify(meta));
}
const prime = {
  id: 'native-prime', conversationId: 'prime-current', chatIds: ['prime-current'],
  title: 'Old local title', origin: null
};

function preview(root: string, rules = policy) {
  const text = execFileSync(process.execPath, [
    '--experimental-strip-types', 'scripts/preview-housekeeping.mjs',
    '--config', '-', '--sessions-root', root
  ], { cwd: path.resolve(import.meta.dirname, '..'), input: rules, encoding: 'utf8' });
  return JSON.parse(text);
}

describe('read-only local housekeeping CLI', () => {
  it('previews valid MAIN/worker metadata without accessing provider history', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chatos-hk-cli-'));
    try {
      await native(root, 'native-prime', prime);
      await native(root, 'native-worker', {
        id: 'native-worker', conversationId: 'worker-chat', chatIds: ['worker-chat'],
        title: 'Original title', origin: { kind: 'worker', agentId: 'worker-2',
          fromSessionId: 'native-prime', task: 'review' },
        workerAssignment: { conversationId: 'worker-chat', agentId: 'worker-2',
          label: 'Review', task: 'review', recordedAt: 123 }
      });
      const result = preview(root);
      expect(result).toMatchObject({
        mode: 'READ_ONLY_PREVIEW', providerMutations: 0,
        nativeSessions: 2, proposedConversations: 2
      });
      expect(result.rows.find((r: { nativeSessionId: string }) => r.nativeSessionId === 'native-worker'))
        .toMatchObject({ status: 'ready', proposals: [{ archive: 'hold', move: 'hold_unobserved',
          title: 'WORKER - EXAMPLE AGENTS 6 EXECUTION - W2 - Review' }] });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('holds malformed worker metadata while preserving the MAIN preview', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chatos-hk-worker-'));
    try {
      const { id, conversationId, chatIds, origin } = prime;
      await native(root, id, { id, conversationId, chatIds, origin });
      await native(root, 'native-worker', {
        id: 'native-worker', conversationId: 'worker-chat', chatIds: ['worker-chat'],
        origin: { kind: 'worker', agentId: 7, fromSessionId: id },
        workerAssignment: { conversationId: 'worker-chat', agentId: 7, label: 'Review' }
      });
      const result = preview(root, JSON.stringify({
        lanes: [{ sessionId: id, stream: 'Example', mission: 'Execution', providerProject: 'Example' }]
      }));

      expect(result).toMatchObject({ proposedConversations: 1, rows: [
        { nativeSessionId: id, status: 'ready', proposals: [{ conversationId, kind: 'main' }] },
        { nativeSessionId: 'native-worker', status: 'hold', reasons: ['Malformed native session metadata'] }
      ] });
      expect(result.rows[1].proposals).toBeUndefined();
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('holds malformed lanes while previewing valid lanes', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chatos-hk-lanes-'));
    try {
      await native(root, prime.id, prime);
      await native(root, 'native-bad', {
        ...prime, id: 'native-bad', conversationId: 'bad-current', chatIds: ['bad-current']
      });
      const { lanes } = JSON.parse(policy);
      const badLane = { sessionId: 'native-bad', mission: 'Execution', providerProject: 'Example' };
      const ready = { nativeSessionId: prime.id, status: 'ready', proposals: [{ conversationId: prime.conversationId }] };
      const hold = { nativeSessionId: 'native-bad', status: 'hold' };
      const missingStream = preview(root, JSON.stringify({ lanes: [...lanes, badLane] }));
      expect(missingStream).toMatchObject({ proposedConversations: 1, rows: [
        { ...hold, reasons: ['Invalid lane stream, mission or target Project name'] }, ready
      ] });
      expect(missingStream.rows[0].proposals).toBeUndefined();

      const badWorkerStream = { ...badLane, stream: 'Example', workerStream: null };
      const result = preview(root, JSON.stringify({ lanes: [...lanes, badWorkerStream] }));
      expect(result).toMatchObject({ proposedConversations: 1, rows: [
        { ...hold, reasons: ['Invalid worker stream name'] }, ready
      ] });
      expect(result.rows[0].proposals).toBeUndefined();

      for (const lane of [null, { sessionId: 7 }, { stream: 'Example' }]) {
        expect(() => preview(root, JSON.stringify({ lanes: [...lanes, lane] })))
          .toThrow('Policy lane entries must be objects with a string sessionId');
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('holds every native session that claims the same provider conversation', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chatos-hk-shared-'));
    try {
      const conversationId = 'shared-fixture-chat';
      for (const id of ['alpha', 'beta']) {
        await native(root, id, { ...prime, id, conversationId, chatIds: [conversationId] });
      }
      await native(root, prime.id, prime);
      const lanes = ['alpha', 'beta', prime.id].map(sessionId => ({
        sessionId, stream: sessionId, mission: 'Execution', providerProject: 'Example'
      }));
      const observedTitles = { [conversationId]: 'Original title' };
      const hold = (nativeSessionId: string) => ({
        nativeSessionId, status: 'hold',
        reasons: ['Several native sessions claim the same provider conversation; no safe rename']
      });
      const ready = { nativeSessionId: prime.id, status: 'ready', proposals: [{ conversationId: prime.conversationId }] };

      expect(preview(root, JSON.stringify({ lanes, observedTitles }))).toMatchObject({
        providerMutations: 0, proposedConversations: 1, rows: [hold('alpha'), hold('beta'), ready]
      });
      expect(preview(root, JSON.stringify({ lanes: lanes.filter(lane => lane.sessionId !== 'beta'), observedTitles })))
        .toMatchObject({ providerMutations: 0, proposedConversations: 1, rows: [hold('alpha'), ready] });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('holds a directory/metadata mismatch instead of adopting the claimed MAIN identity', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chatos-hk-identity-'));
    try {
      await native(root, 'wrong-dir', prime);
      const result = preview(root);
      expect(result.providerMutations).toBe(0);
      expect(result.proposedConversations).toBe(0);
      expect(result.rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ nativeSessionId: 'wrong-dir', status: 'hold' }),
        expect.objectContaining({ nativeSessionId: 'native-prime', status: 'hold' })
      ]));
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
