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

function preview(root: string) {
  const text = execFileSync(process.execPath, [
    '--experimental-strip-types', 'scripts/preview-housekeeping.mjs',
    '--config', '-', '--sessions-root', root
  ], { cwd: path.resolve(import.meta.dirname, '..'), input: policy, encoding: 'utf8' });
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
