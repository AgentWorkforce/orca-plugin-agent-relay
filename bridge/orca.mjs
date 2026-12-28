import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const sessionAddress = (id) => `orca_session_id:${id}`;
const requestIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export class OrcaCli {
  constructor(command = 'orca') {
    this.command = command;
  }

  async call(verb, args) {
    let stdout;
    let failure;
    try {
      ({ stdout } = await exec(this.command, ['agent', verb, ...args, '--environment', 'local', '--json'], {
        windowsHide: true,
        timeout: 25_000,
        maxBuffer: 2 * 1024 * 1024,
      }));
    } catch (error) {
      failure = error;
      stdout = error.stdout;
    }
    let payload;
    try {
      payload = JSON.parse(stdout);
    } catch {
      // A terminated CLI may have sent the message before writing a reply.
    }
    if (!failure && payload?.ok === true && payload.result) {
      return payload.result;
    }
    const error = new Error(`Orca agent ${verb} failed`);
    // Replay-level compatibility errors can say that nothing was sent even
    // when the original request reached the chat.
    error.refused = verb === 'send' && !args.some((arg) => arg.startsWith('--retry-request=')) &&
      payload?.ok === false &&
      typeof payload.error?.message === 'string' && payload.error.message.endsWith('Nothing was sent.');
    const requestId = payload?.error?.data?.orchestrationRequestId;
    error.retryRequest = requestIdPattern.test(requestId ?? '') ? requestId : undefined;
    throw error;
  }

  async list() {
    const result = await this.call('list', []);
    if (!Array.isArray(result.agents) || typeof result.truncated !== 'boolean') {
      throw new Error('Invalid Orca agent list');
    }
    return result;
  }

  async history(id) {
    const result = await this.call('read', [`--id=${sessionAddress(id)}`, '--limit=50']);
    if (result.orcaSessionId !== id || !Array.isArray(result.entries)) {
      throw new Error('Invalid Orca agent history');
    }
    return result;
  }

  async deliver(id, text, retryRequest) {
    const args = [`--id=${sessionAddress(id)}`, `--text=${text}`];
    if (retryRequest) {
      args.push(`--retry-request=${retryRequest}`);
    }
    const result = await this.call('send', args);
    if (result.status !== 'accepted' || result.receipt?.orcaSessionId !== id) {
      throw new Error('Orca did not confirm admission to the selected session');
    }
  }
}
