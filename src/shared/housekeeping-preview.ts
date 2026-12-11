import type { SessionSummary } from './session.js';

/**
 * Config is keyed by the durable native MAIN session, never by the replaceable ChatGPT
 * conversation or a guessed sequential mission number. The caller supplies the actual
 * provider Project name independently of the local ChatOS project directory.
 */
export interface HousekeepingLane {
  sessionId: string;
  stream: string;
  mission: string;
  providerProject: string;
  workerStream?: string;
}

export interface WorkerCloseout {
  state: 'finished' | 'sleeping' | 'running' | 'failed' | 'unknown';
  revivable: boolean;
  pending: number;
  awaitingAck: number;
  resultPreserved: boolean;
  /** Informational only. Caller text is NOT proof of an accepted value extraction. */
  extractedValueReceipt?: string;
}

export interface HousekeepingPreviewInput {
  session: SessionSummary;
  lanes: readonly HousekeepingLane[];
  /** Exact, independently loaded native parent. A worker's claimed parent ID is insufficient. */
  parentSession?: SessionSummary;
  /** Missing key means provider membership is unknown. Null means observed unfiled. */
  observedProjects?: Readonly<Record<string, string | null>>;
  /** Observed ChatGPT titles are separate from local ChatOS summary.title. */
  observedTitles?: Readonly<Record<string, string>>;
  workerCloseout?: WorkerCloseout;
}

export interface HousekeepingProposal {
  conversationId: string;
  nativeSessionId: string;
  kind: 'main' | 'worker';
  /** CURRENT is latest *native binding*, NOT proof of a live turn or model. */
  position: 'current' | 'historical';
  title: string;
  observedProviderTitle: string | null;
  rename: 'already_named' | 'review_ui' | 'hold_manual_name' | 'hold_unobserved';
  providerProject: string;
  move: 'already_routed' | 'keep_lego' | 'review_ui' | 'hold_current' | 'hold_unobserved' | 'hold_worker';
  /** Archival is intentionally unavailable until receipt verification exists. */
  archive: 'hold';
  /** Rules never directly rename, move, archive or trigger a browser request. */
  notes: readonly string[];
}

export type HousekeepingPreview =
  | { status: 'hold'; reasons: readonly string[]; proposals: readonly [] }
  | { status: 'ready'; reasons: readonly []; proposals: readonly HousekeepingProposal[] };

function label(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  // Keep mission/component names explicit. A task transcript or arbitrary markup must never
  // become a provider title merely because it occurs inside worker-origin.task.
  if (!text || text.length > max || /[<>\[\]{}\r\n]/.test(text)) return null;
  return text;
}

function laneFor(lanes: readonly HousekeepingLane[], id: string): HousekeepingLane | null {
  const matches = lanes.filter(lane => lane.sessionId === id);
  return matches.length === 1 ? matches[0]! : null;
}

function observed<T>(map: Readonly<Record<string, T>> | undefined, id: string): boolean {
  return map != null && Object.prototype.hasOwnProperty.call(map, id);
}

function makeProposal(
  input: HousekeepingPreviewInput,
  id: string,
  kind: 'main' | 'worker',
  position: 'current' | 'historical',
  title: string,
  project: string
): HousekeepingProposal {
  const { session, observedProjects, observedTitles, workerCloseout } = input;
  const seenTitle = observed(observedTitles, id) ? observedTitles![id] ?? null : null;
  const seenProject = observed(observedProjects, id) ? observedProjects![id] : undefined;
  const notes: string[] = [];
  const rename = session.titleSource === 'manual'
    ? 'hold_manual_name'
    : seenTitle === null ? 'hold_unobserved' : seenTitle === title ? 'already_named' : 'review_ui';

  let move: HousekeepingProposal['move'];
  if (seenProject === undefined) move = 'hold_unobserved';
  else if (seenProject === 'LEGO' && kind === 'worker') move = 'keep_lego';
  else if (seenProject === project) move = 'already_routed';
  else if (kind === 'main' && position === 'current') move = 'hold_current';
  else if (kind === 'worker' && (!workerCloseout || workerCloseout.state !== 'finished' ||
      workerCloseout.revivable || workerCloseout.pending !== 0 || workerCloseout.awaitingAck !== 0 ||
      !workerCloseout.resultPreserved)) move = 'hold_worker';
  else move = 'review_ui';

  const archive: HousekeepingProposal['archive'] = 'hold';
  if (kind === 'main' && position === 'current') notes.push('Latest native conversation; liveness and safe transfer are separate facts');
  if (move === 'review_ui') notes.push('Project move changes inherited instructions; confirm eligibility before applying via UI');
  if (kind === 'worker') notes.push('Archive HOLD until independently verified value extraction and provider persistence checking exist');
  if (rename === 'hold_manual_name') notes.push('A manual ChatOS title has precedence; never auto-overwrite it');

  return {
    conversationId: id, nativeSessionId: session.id, kind, position, title,
    observedProviderTitle: seenTitle, rename, providerProject: project, move, archive, notes
  };
}

const wrongStringType = (value: unknown): boolean => value != null && typeof value !== 'string';
const wrongObjectType = (value: unknown): boolean =>
  value != null && (typeof value !== 'object' || Array.isArray(value));

function hasMalformedNativeMetadata(session: SessionSummary | null | undefined): boolean {
  if (wrongObjectType(session)) return true;
  if (session == null) return false;
  const { id, conversationId, chatIds, origin, workerAssignment, titleSource,
    lastCommittedResumeHandoffId, retiredChatAt } = session;
  return [id, conversationId, titleSource, lastCommittedResumeHandoffId].some(wrongStringType) ||
    (chatIds != null && (!Array.isArray(chatIds) || chatIds.some(id => typeof id !== 'string'))) ||
    wrongObjectType(origin) ||
    [origin?.kind, origin?.agentId, origin?.fromSessionId].some(wrongStringType) ||
    wrongObjectType(workerAssignment) ||
    [workerAssignment?.agentId, workerAssignment?.conversationId, workerAssignment?.label].some(wrongStringType) ||
    wrongObjectType(retiredChatAt) ||
    (retiredChatAt != null && Object.values(retiredChatAt).some(time => time != null && typeof time !== 'number'));
}

/** Pure read-only projection. Unknown ownership, lineage or labels fail closed. */
export function previewChatHousekeeping(input: HousekeepingPreviewInput): HousekeepingPreview {
  const { session, lanes, parentSession } = input;
  if (hasMalformedNativeMetadata(session) || hasMalformedNativeMetadata(parentSession)) {
    return { status: 'hold', reasons: ['Malformed native session metadata'], proposals: [] };
  }
  if (!session?.id || !session.conversationId || !session.chatIds?.length) {
    return { status: 'hold', reasons: ['Missing exact native/current conversation identity'], proposals: [] };
  }
  if (new Set(session.chatIds).size !== session.chatIds.length ||
      session.chatIds.at(-1) !== session.conversationId) {
    return { status: 'hold', reasons: ['Uncommitted, duplicate or inconsistent conversation lineage'], proposals: [] };
  }
  const isWorker = session.origin?.kind === 'worker';
  if (session.origin && !isWorker && session.origin.kind !== 'resume' && session.origin.kind !== 'desktop') {
    return { status: 'hold', reasons: ['Helper or non-MAIN session is not eligible'], proposals: [] };
  }
  const nativeLane = isWorker ? session.origin!.fromSessionId : session.id;
  const lane = nativeLane ? laneFor(lanes, nativeLane) : null;
  if (!lane) return { status: 'hold', reasons: ['No unique explicit rule for this native MAIN session'], proposals: [] };
  if (isWorker) {
    const parent = parentSession;
    if (!parent || parent.id !== nativeLane || parent.id !== lane.sessionId ||
        !parent.conversationId || parent.chatIds?.at(-1) !== parent.conversationId ||
        new Set(parent.chatIds).size !== parent.chatIds.length ||
        parent.origin?.kind === 'worker' || parent.origin?.kind === 'helper') {
      return { status: 'hold', reasons: ['Missing or inconsistent authoritative parent MAIN metadata'], proposals: [] };
    }
    if (parent.chatIds.length > 1 && (!parent.lastCommittedResumeHandoffId ||
        parent.chatIds.slice(0, -1).some(id => !Number.isFinite(parent.retiredChatAt?.[id])))) {
      return { status: 'hold', reasons: ['Parent MAIN successor lineage is uncommitted or incomplete'], proposals: [] };
    }
  }
  const stream = label(lane.stream, 55);
  const mission = label(lane.mission, 60);
  const project = label(lane.providerProject, 120);
  if (!stream || !mission || !project) {
    return { status: 'hold', reasons: ['Invalid lane stream, mission or target Project name'], proposals: [] };
  }
  if (lane.workerStream !== undefined && typeof lane.workerStream !== 'string') {
    return { status: 'hold', reasons: ['Invalid worker stream name'], proposals: [] };
  }

  if (isWorker) {
    const agentId = session.origin?.agentId;
    const assignment = session.workerAssignment;
    const worker = agentId?.match(/^worker-([1-9]\d{0,3})$/);
    const role = assignment && label(assignment.label, 70);
    if (!worker || !assignment || assignment.agentId !== agentId ||
        assignment.conversationId !== session.conversationId || !role || session.chatIds.length !== 1) {
      return { status: 'hold', reasons: ['Missing exact worker ordinal, assignment label or chat ownership'], proposals: [] };
    }
    const workerStream = label(lane.workerStream ?? `${stream} ${mission}`, 80);
    if (!workerStream) return { status: 'hold', reasons: ['Invalid worker stream name'], proposals: [] };
    const title = `WORKER - ${workerStream.toUpperCase()} - W${worker[1]} - ${role}`;
    return { status: 'ready', reasons: [], proposals: [
      makeProposal(input, session.conversationId, 'worker', 'current', title, project)
    ] };
  }

  if (session.chatIds.length > 1) {
    if (!session.lastCommittedResumeHandoffId ||
        session.chatIds.slice(0, -1).some(id => !Number.isFinite(session.retiredChatAt?.[id]))) {
      return { status: 'hold', reasons: ['No committed proof for every Compact & Resume predecessor'], proposals: [] };
    }
  }
  const proposals = session.chatIds.map((id, index) => {
    const suffix = index === 0 ? '' : ` R${index}`;
    const position = id === session.conversationId ? 'current' : 'historical';
    const status = position === 'current' ? 'CURRENT' : 'HISTORICAL';
    return makeProposal(input, id, 'main', position, `MAIN ${stream} - ${mission}${suffix} — ${status}`, project);
  });
  return { status: 'ready', reasons: [], proposals };
}
