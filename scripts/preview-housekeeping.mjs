/**
 * Local-only ChatOS housekeeping PREVIEW. Reads native metadata, never message shards,
 * browser history, provider APIs or credentials. Never applies names, moves or archives.
 *
 * Usage (Node >= 22.18):
 *   node --experimental-strip-types scripts/preview-housekeeping.mjs \
 *     --config ./my-private-rules.json --sessions-root <local-sessions-root> \
 *     --swarm <local-swarm-json>
 * Use "--config -" to supply JSON from stdin without writing a policy file.
 */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { previewChatHousekeeping } from '../src/shared/housekeeping-preview.ts';

function flags(argv) {
  const args = {};
  const tokens = argv;
  for (let i = 0; i < tokens.length; i += 2) {
    const flag = tokens[i], value = tokens[i + 1];
    if (!['--config', '--sessions-root', '--swarm'].includes(flag) || !value || flag in args)
      throw new Error('Expected unique --config, --sessions-root and optional --swarm');
    args[flag] = value;
  }
  if (!args['--config'] || !args['--sessions-root']) throw new Error('Missing --config or --sessions-root');
  return args;
}

async function readStdin() {
  let bytes = 0, chunks = [];
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 128 * 1024) throw new Error('Policy JSON exceeds 128 KiB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const readJson = async (filename) => JSON.parse(await readFile(filename, 'utf8'));
const array = (value) => Array.isArray(value) ? value : [];
const configuredLaneIds = (lanes) => new Set(lanes.map(lane => lane.sessionId));

function workerCloseoutFor(sw, conversationId) {
  if (!sw) return undefined;
  const matching = [];
  for (const family of [...array(sw.activeRuns), ...array(sw.dormantRuns)]) {
    for (const agent of array(family.agents)) {
      if (agent?.info?.conversationId === conversationId) matching.push(agent.info);
    }
  }
  // Same worker id can occur in several families. Two claims to one chat are a HOLD.
  if (matching.length !== 1) return undefined;
  const worker = matching[0];
  if (!['finished', 'sleeping', 'running', 'failed'].includes(worker.state)) return undefined;
  return {
    state: worker.state, revivable: worker.revivable === true,
    pending: worker.pending, awaitingAck: worker.awaitingAck,
    resultPreserved: worker.result != null
  };
}

async function main() {
  const args = flags(process.argv.slice(2));
  const policy = JSON.parse(args['--config'] === '-' ? await readStdin() : await readFile(args['--config'], 'utf8'));
  if (!Array.isArray(policy.lanes) || !policy.lanes.length || policy.lanes.length > 60)
    throw new Error('Policy must contain 1–60 explicit native-session lane rules');
  const lanes = policy.lanes;
  if (lanes.some(lane => !lane || typeof lane !== 'object' || typeof lane.sessionId !== 'string'))
    throw new Error('Policy lane entries must be objects with a string sessionId');
  const selected = configuredLaneIds(lanes);
  const root = path.resolve(args['--sessions-root']);
  const sw = args['--swarm'] ? await readJson(args['--swarm']) : null;
  const ids = (await readdir(root, { withFileTypes: true })).filter(dir => dir.isDirectory()).map(dir => dir.name);
  if (ids.length > 15_000) throw new Error('Session catalog unexpectedly large; stop, do not guess');

  const rows = [];
  const metas = new Map();
  const firstOwnerByConversation = new Map();
  const sessionsWithSharedChats = new Set();
  for (const id of ids) {
    let session;
    try { session = await readJson(path.join(root, id, 'meta.json')); }
    catch (error) {
      if (error?.code === 'ENOENT') continue;
      rows.push({ nativeSessionId: id, status: 'hold', reasons: ['Unreadable native session metadata'] });
      continue;
    }
    const from = session?.origin?.fromSessionId;
    if (session?.id !== id) {
      // A metadata claim inside another folder is never an identity or a permission to
      // attach that worker. Keep its exact mismatch visible without re-attributing it.
      if (selected.has(id) || selected.has(session?.id) || selected.has(from)) {
        rows.push({ nativeSessionId: id, status: 'hold',
          reasons: ['Native directory ID differs from metadata ID; no safe attribution'] });
      }
      continue;
    }
    metas.set(id, session);
    for (const conversationId of [session.conversationId, ...array(session.chatIds)]) {
      if (typeof conversationId !== 'string' || !conversationId) continue;
      const firstOwner = firstOwnerByConversation.get(conversationId);
      if (firstOwner === undefined) firstOwnerByConversation.set(conversationId, id);
      else if (firstOwner !== id) {
        sessionsWithSharedChats.add(firstOwner);
        sessionsWithSharedChats.add(id);
      }
    }
  }
  for (const lane of lanes) {
    if (!metas.has(lane.sessionId)) {
      rows.push({ nativeSessionId: lane.sessionId, status: 'hold',
        reasons: ['Configured native MAIN is missing or unreadable'] });
    }
  }
  for (const [id, session] of metas) {
    const from = session?.origin?.fromSessionId;
    if (!selected.has(session?.id) && !selected.has(from)) continue;
    if (sessionsWithSharedChats.has(id)) {
      rows.push({ nativeSessionId: id, status: 'hold',
        reasons: ['Several native sessions claim the same provider conversation; no safe rename'] });
      continue;
    }
    const closeout = session?.origin?.kind === 'worker'
      ? workerCloseoutFor(sw, session.conversationId) : undefined;
    const preview = previewChatHousekeeping({
      session, lanes,
      parentSession: session?.origin?.kind === 'worker' ? metas.get(from) : undefined,
      observedProjects: policy.observedProjects,
      observedTitles: policy.observedTitles,
      workerCloseout: closeout
    });
    rows.push({ nativeSessionId: id, status: preview.status,
      ...(preview.status === 'ready' ? { proposals: preview.proposals } : { reasons: preview.reasons }) });
  }

  rows.sort((a, b) => a.nativeSessionId.localeCompare(b.nativeSessionId));
  const count = rows.reduce((n, row) => n + (row.proposals?.length ?? 0), 0);
  process.stdout.write(JSON.stringify({
    mode: 'READ_ONLY_PREVIEW', scope: 'native_chat_os_only',
    providerMutations: 0, providerMembershipUnverifiedUnlessExplicitlyObserved: true,
    nativeSessions: rows.length, proposedConversations: count, rows
  }, null, 2) + '\n');
}

main().catch((error) => {
  process.stderr.write(`Housekeeping preview refused: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
});
