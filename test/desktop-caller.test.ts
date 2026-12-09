import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/**
 * Desktop control never runs for a call the app cannot tie to a chat (2026-10-30). With one
 * ChatGPT account on two computers, a chat on the Windows test machine reached this Mac's
 * Desktop connector: the call carried no chat the Mac knew, "Allow unattributed calls" was on,
 * and it took a screenshot and moved the real pointer.
 */
const ui = vi.hoisted(() => ({ desktopUnattributed: undefined as boolean | undefined }));
vi.mock('../src/main/config.js', async original => {
  const real = await original<typeof import('../src/main/config.js')>();
  return { ...real, getConfig: () => {
    const config = real.defaultConfig();
    return { ...config, multiAgent: { ...config.multiAgent, allowUnattributedCalls: true }, ui: { ...config.ui, ...ui } };
  } };
});
const { runInCallContext, emptyEvidence } = await import('../src/main/mcp/call-context.js');
const { observeRequestCorrelation, resetCorrelationRegistryForTests } = await import('../src/main/session/correlation.js');
const { guardDesktopTools } = await import('../src/main/mcp/desktop-caller.js');
const { getLog } = await import('../src/main/logger.js');
const { getConfig } = await import('../src/main/config.js');
const { IDENTITY_RECOVERY_GUIDANCE } = await import('../src/main/mcp/identity-recovery-guidance.js');
type CallContext = import('../src/main/mcp/call-context.js').CallContext;
type SurfaceRegistrar = import('../src/main/mcp/kernel.js').SurfaceRegistrar;

function guarded() {
  const handlers = new Map<string, (args: unknown) => Promise<unknown>>();
  const ran: string[] = [];
  const reg = { register: (name: string, _config: unknown, handler: (args: unknown) => Promise<unknown>) => { handlers.set(name, handler); } } as unknown as SurfaceRegistrar;
  guardDesktopTools(reg).register('computer', { description: 'test', inputSchema: {} as never }, async () => {
    ran.push('computer');
    return { content: [{ type: 'text' as const, text: 'moved' }] };
  });
  const call = (caller: Partial<CallContext['caller']>) => runInCallContext({
    tool: 'computer', caller: { transportKey: null, requestId: null, conversationId: null, ...caller }, evidence: emptyEvidence()
  } as unknown as CallContext, () => handlers.get('computer')!({})) as Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
  return { call, ran };
}

beforeEach(() => { ui.desktopUnattributed = undefined; resetCorrelationRegistryForTests(); });
afterEach(() => { vi.useRealTimers(); });

it('refuses a desktop call with no chat, even with Allow unattributed calls on, and touches nothing', async () => {
  expect(getConfig().multiAgent.allowUnattributedCalls).toBe(true);
  const { call, ran } = guarded();
  const result = await call({});
  expect(ran).toEqual([]);
  expect(result.isError).toBe(true);
  expect(result.content[0]!.text).toContain('DESKTOP_IDENTITY_REQUIRED');
  expect(result.content[0]!.text).toContain('could not tell which chat this computer call came from');
  expect(result.content[0]!.text).toContain('If the chat belongs to another computer');
  // Some ChatGPT surfaces offer tools only through exec: never told to avoid it (#2004).
  expect(result.content[0]!.text).toContain('calling it from an exec step is fine');
  expect(result.content[0]!.text).not.toMatch(/not from inside a/);
  // The refusal is operation-specific: it says how to restore exact identity without a
  // replacement chat, and it still ran nothing.
  expect(result.content[0]!.text).toContain(IDENTITY_RECOVERY_GUIDANCE);
  expect(result.content[0]!.text).toContain('browser tools have separate permissions');
  expect(result.content[0]!.text).toContain('use browser_tabs to find this exact conversation');
  expect(result.content[0]!.text).toContain('never guess a conversation id or create a replacement conversation');
  expect(result.content[0]!.text).toContain('an open tab alone does not prove ownership');
  expect(result.content[0]!.text).toContain('reuse the returned tab id');
  expect(result.content[0]!.text).toContain('retry only the refused operation');
  expect(getLog().some(entry => entry.message.includes('desktop: refused computer'))).toBe(true);

  // Asking again from the same unknown caller is refused the same way: the text grants nothing.
  const again = await call({});
  expect(again.isError).toBe(true);
  expect(again.content[0]!.text).toContain('DESKTOP_IDENTITY_REQUIRED');
  expect(ran).toEqual([]);
});

it('runs a desktop call from a known chat at once', async () => {
  const { call, ran } = guarded();
  expect((await call({ conversationId: 'chat-a', sessionId: 'session-a' })).isError).toBeUndefined();
  expect(ran).toEqual(['computer']);
});

it('waits for the page to prove a request that arrived before its evidence, then runs it', async () => {
  const { call, ran } = guarded();
  const pending = call({ requestId: 'late-request' });
  await new Promise(resolve => setTimeout(resolve, 150));
  expect(ran).toEqual([]);
  observeRequestCorrelation({ requestId: 'late-request', conversationId: 'chat-a', sessionId: 'session-a', messageId: 'm1', tool: 'computer', observedAt: Date.now() });
  expect((await pending).isError).toBeUndefined();
  expect(ran).toEqual(['computer']);
  expect(getLog().some(entry => /desktop: computer waited \d+ ms for its request late-request to be tied to a chat, then ran/.test(entry.message))).toBe(true);
});

it('refuses a request no page ever proves once the evidence window has passed', async () => {
  vi.useFakeTimers();
  const { call, ran } = guarded();
  const pending = call({ requestId: 'other-computer' });
  await vi.advanceTimersByTimeAsync(20_001);
  const result = await pending;
  expect(result.isError).toBe(true);
  expect(result.content[0]!.text).toContain('DESKTOP_IDENTITY_REQUIRED');
  expect(result.content[0]!.text).toContain(IDENTITY_RECOVERY_GUIDANCE);
  expect(ran).toEqual([]);
  expect(getLog().some(entry => entry.message.includes('desktop: refused computer') && entry.message.includes('other-computer'))).toBe(true);
});

it('runs an unattributed desktop call only when the person allowed it in Settings', async () => {
  ui.desktopUnattributed = true;
  const { call, ran } = guarded();
  expect((await call({})).isError).toBeUndefined();
  expect(ran).toEqual(['computer']);
});
