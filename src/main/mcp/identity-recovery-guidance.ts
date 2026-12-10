/**
 * Recovery text shared by the two operation-specific identity refusals: DESKTOP_IDENTITY_REQUIRED
 * and EXEC_CALLER_UNIDENTIFIED. Agents read those refusals as a global blocker and launched
 * replacement chats or login flows; this explains the scope of this refusal and how exact
 * identity is restored. It is text only: it grants nothing, and the gates
 * that return it stay fail-closed. Ownership refusals (owner mismatch, anonymous, unavailable)
 * must not carry it, because recovering identity cannot change who owns that process.
 */
export const IDENTITY_RECOVERY_GUIDANCE =
  'This refusal concerns this operation only; browser tools have separate permissions and may still work. ' +
  'On the authorized computer, use browser_tabs to find this exact conversation. If it is not open, open its ' +
  'verified actual URL from authorized conversation history once; never guess a conversation id or create a ' +
  'replacement conversation. Inspect that tab so the Chat On Steroids extension can establish exact identity; ' +
  'an open tab alone does not prove ownership. If a tab was created but attaching or snapshotting it failed, ' +
  'reuse the returned tab id instead of opening a duplicate. After exact identity recovers, retry only the ' +
  'refused operation (for write_stdin, with its original session_id); do not restart or replay commands that ' +
  'already completed.';
