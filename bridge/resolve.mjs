import { configFrom, openState } from './state.mjs';

const [configPath, sessionId, conversationId, messageId] = process.argv.slice(2);
if (process.argv.length !== 6 || !sessionId || !conversationId || !/^[0-9]{1,20}$/.test(messageId ?? '')) {
  console.error('Usage: node bridge/resolve.mjs <config-path> <session-id> <conversation-id> <message-id>');
  process.exit(2);
}

let state;
try {
  const config = await configFrom(configPath);
  if (!config) throw new Error('Configuration unavailable');
  state = await openState(config.statePath);
  await state.update(({ sessions }) => {
    const session = Object.hasOwn(sessions, sessionId) ? sessions[sessionId] : undefined;
    const conversation = session?.conversations[`dm:${conversationId}`];
    if (conversation?.pending?.id !== messageId || conversation.ackPending) {
      throw new Error('No pending delivery matches those IDs');
    }
    conversation.pending = null;
    conversation.handledThrough = messageId;
    conversation.ackPending = true;
  });
  console.log('Delivery resolved. The bridge will acknowledge it when it next sees this conversation.');
} catch {
  console.error('Could not resolve the pending delivery. Stop the worker and check the configuration and IDs.');
  process.exitCode = 1;
} finally {
  await state?.close();
}
