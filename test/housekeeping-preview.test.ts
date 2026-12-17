import { describe, expect, it } from 'vitest';
import type { SessionSummary } from '../src/shared/session.js';
import { previewChatHousekeeping, type HousekeepingLane, type WorkerCloseout } from '../src/shared/housekeeping-preview.js';

const lanes: HousekeepingLane[] = [
  { sessionId: 'native-cbc', stream: 'CBC', mission: 'Product Relaunch', providerProject: 'CodebaseContext' },
  { sessionId: 'native-example6', stream: 'Example Agents 6', mission: 'Execution', providerProject: 'Example' }
];
const base = (patch: Partial<SessionSummary>): SessionSummary => ({
  id: 'native-cbc',
  title: 'Provider-generated title',
  titleSource: 'provider',
  conversationId: 'chat-c',
  chatIds: ['chat-a', 'chat-b', 'chat-c'],
  retiredChatAt: { 'chat-a': 100, 'chat-b': 200 },
  lastCommittedResumeHandoffId: 'handoff-b',
  origin: { kind: 'resume', fromSessionId: 'native-cbc', agentId: null, task: '' },
  endedAt: null,
  ...patch
} as SessionSummary);
const finished: WorkerCloseout = {
  state: 'finished', revivable: false, pending: 0, awaitingAck: 0,
  resultPreserved: true
};
const worker = (patch: Partial<SessionSummary> = {}): SessionSummary => base({
  id: 'native-worker',
  title: 'Git context review',
  conversationId: 'worker-chat',
  chatIds: ['worker-chat'],
  retiredChatAt: undefined,
  lastCommittedResumeHandoffId: null,
  origin: { kind: 'worker', fromSessionId: 'native-example6', agentId: 'worker-6', task: 'Long private task' },
  workerAssignment: {
    conversationId: 'worker-chat', agentId: 'worker-6', label: 'Native Events Review',
    task: 'Long private task', recordedAt: 1000
  },
  ...patch
});
const parent = base({
  id: 'native-example6', title: 'MAIN Example Agents 6',
  conversationId: 'prime-current', chatIds: ['prime-current'],
  retiredChatAt: undefined, lastCommittedResumeHandoffId: null, origin: null
});

describe('ChatOS housekeeping preview — pure, fail-closed', () => {
  it('keeps the mission stable while assigning R1 and R2 to proven compactions', () => {
    const result = previewChatHousekeeping({
      session: base({}), lanes,
      observedTitles: { 'chat-a': 'old', 'chat-b': 'older', 'chat-c': 'ChatGPT title' },
      observedProjects: { 'chat-a': null, 'chat-b': 'CodebaseContext', 'chat-c': null }
    });
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    expect(result.proposals.map(p => p.title)).toEqual([
      'MAIN CBC - Product Relaunch — HISTORICAL',
      'MAIN CBC - Product Relaunch R1 — HISTORICAL',
      'MAIN CBC - Product Relaunch R2 — CURRENT'
    ]);
    expect(result.proposals.map(p => p.move)).toEqual(['review_ui', 'already_routed', 'hold_current']);
    expect(result.proposals.every(p => p.archive === 'hold')).toBe(true);
  });

  it('does not assume independently started October experiments increment a global CBC counter', () => {
    const result = previewChatHousekeeping({
      session: base({ id: 'native-new-experiment', conversationId: 'other', chatIds: ['other'] }),
      lanes
    });
    expect(result).toMatchObject({ status: 'hold', reasons: ['No unique explicit rule for this native MAIN session'] });
  });

  it('refuses to invent lineage on a stale current ID or uncommitted predecessor', () => {
    expect(previewChatHousekeeping({
      session: base({ conversationId: 'another-chat' }), lanes
    }).status).toBe('hold');
    expect(previewChatHousekeeping({
      session: base({ retiredChatAt: { 'chat-a': 100 } }), lanes
    }).status).toBe('hold');
    expect(previewChatHousekeeping({
      session: base({ lastCommittedResumeHandoffId: null }), lanes
    }).status).toBe('hold');
    expect(previewChatHousekeeping({
      session: base({ chatIds: ['chat-a', 'chat-a', 'chat-c'] }), lanes
    }).status).toBe('hold');
  });

  it('refuses duplicate lane policies and helper-origin sessions', () => {
    expect(previewChatHousekeeping({
      session: base({}), lanes: [...lanes, lanes[0]!]
    }).status).toBe('hold');
    expect(previewChatHousekeeping({
      session: base({ origin: { kind: 'helper', agentId: null, fromSessionId: null, task: '' } }), lanes
    }).status).toBe('hold');
  });

  it('builds a worker label from exact native parent, assignment and number', () => {
    const result = previewChatHousekeeping({
      session: worker(), parentSession: parent, lanes, workerCloseout: finished,
      observedTitles: { 'worker-chat': 'Git context review' },
      observedProjects: { 'worker-chat': null }
    });
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    expect(result.proposals[0]).toMatchObject({
      title: 'WORKER - EXAMPLE AGENTS 6 EXECUTION - W6 - Native Events Review',
      providerProject: 'Example', rename: 'review_ui', move: 'review_ui', archive: 'hold'
    });
  });

  it('does not guess the worker ordinal, role or parent when evidence disagrees', () => {
    const bad = worker({
      workerAssignment: {
        conversationId: 'worker-chat', agentId: 'worker-7', label: 'Native Events Review', task: '', recordedAt: 1
      }
    });
    expect(previewChatHousekeeping({ session: bad, parentSession: parent, lanes }).status).toBe('hold');
    expect(previewChatHousekeeping({ session: worker({
      origin: { kind: 'worker', fromSessionId: null, agentId: 'worker-6', task: '' }
    }), parentSession: parent, lanes }).status).toBe('hold');
    expect(previewChatHousekeeping({ session: worker(), lanes }).status).toBe('hold');
    expect(previewChatHousekeeping({ session: worker(), parentSession: base({
      id: 'native-example6', origin: { kind: 'worker', fromSessionId: 'native-cbc', agentId: 'worker-1', task: '' }
    }), lanes }).status).toBe('hold');
  });

  it('protects revivable workers and preserves previously accepted LEGO staging', () => {
    const input = { session: worker(), parentSession: parent, lanes,
      observedTitles: { 'worker-chat': 'WORKER - EXAMPLE AGENTS 6 EXECUTION - W6 - Native Events Review' }
    };
    const live = previewChatHousekeeping({ ...input, workerCloseout: { ...finished, revivable: true },
      observedProjects: { 'worker-chat': 'CodebaseContext' } });
    expect(live.status).toBe('ready');
    if (live.status === 'ready') expect(live.proposals[0]?.move).toBe('hold_worker');

    const lego = previewChatHousekeeping({ ...input, workerCloseout: finished,
      observedProjects: { 'worker-chat': 'LEGO' } });
    expect(lego.status).toBe('ready');
    if (lego.status === 'ready') expect(lego.proposals[0]?.move).toBe('keep_lego');
  });

  it('never enables archiving from a caller-supplied receipt string', () => {
    const args = { session: worker(), parentSession: parent, lanes, observedProjects: { 'worker-chat': 'LEGO' } };
    const without = previewChatHousekeeping({ ...args, workerCloseout: finished });
    const withReceipt = previewChatHousekeeping({ ...args,
      workerCloseout: { ...finished, extractedValueReceipt: 'verified-private-ledger:artifact-12' }
    });
    expect(without.status).toBe('ready');
    expect(withReceipt.status).toBe('ready');
    if (without.status === 'ready' && withReceipt.status === 'ready') {
      expect(without.proposals[0]?.archive).toBe('hold');
      expect(withReceipt.proposals[0]?.archive).toBe('hold');
      expect(withReceipt.proposals[0]?.move).toBe('keep_lego');
    }
  });

  it('keeps provider naming distinct from manual local ChatOS names and unobserved provider titles', () => {
    const manual = previewChatHousekeeping({ session: base({ titleSource: 'manual' }), lanes,
      observedTitles: { 'chat-c': 'Original provider title' } });
    expect(manual.status).toBe('ready');
    if (manual.status === 'ready') expect(manual.proposals[2]?.rename).toBe('hold_manual_name');
    const missing = previewChatHousekeeping({ session: base({}), lanes });
    expect(missing.status).toBe('ready');
    if (missing.status === 'ready') {
      expect(missing.proposals[2]?.rename).toBe('hold_unobserved');
      expect(missing.proposals[2]?.move).toBe('hold_unobserved');
    }
  });

  it('does not mutate the input session or proposal config', () => {
    const session = base({});
    const before = JSON.stringify({ session, lanes });
    previewChatHousekeeping({ session, lanes, workerCloseout: finished });
    expect(JSON.stringify({ session, lanes })).toBe(before);
  });
});
