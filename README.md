# Agent Relay for Orca

Expose selected Orca chat sessions as reachable agents in a shared Agent Relay workspace. The Orca host worker registers these chats, routes incoming DMs and provides session history, inbox and roster data for the sidebar.

Requires Orca 1.4.324 or later and an Agent Relay workspace accessible from the Orca host.

## Connect the host

1. Install Agent Relay with a persistent `agent-relay` launcher on the Orca host's PATH and configure its workspace with Agent Relay.
2. From this folder run `orca plugin dev load .` and review the trust prompt. Under **Settings → MCP servers → From plugins**, enable **agent-relay** for the providers and workspaces you use. The plugin contributes the host-side `agent-relay mcp` configuration without writing credentials into Orca's settings. Open a fresh chat for providers that load MCP servers at startup.
3. Create a private bridge configuration on the host. The default is `~/.config/orca-agent-relay/config.json`. Set **Bridge configuration file** in the plugin's Settings to use another absolute path. Use directory mode `0700` and file mode `0600` on macOS and Linux.
4. Run `orca agent list --environment local --json` to find your `worktreeId` or bare `orcaSessionId`. Select only chats intended to receive prompts from members of the configured Relay workspace.

A configuration for a single chat looks like this.

```json
{
  "baseUrl": "https://your-relay-api.example",
  "workspaceKey": "YOUR_WORKSPACE_KEY",
  "worktreeIds": [],
  "sessionIds": ["a309ebd3-5920-471e-8b23-892d95025e83"]
}
```

Use your workspace's Relaycast API base URL, before `/v1`. The settings accept an exact list of worktree IDs, an exact list of chat session IDs, or both. If Orca was launched with a restricted PATH, add `"orcaCommand": "/absolute/path/to/orca"`. Restart Orca after changing an active bridge configuration.

System-default native Codex chats on a Relay-supported host use [existing Relay discovery, registration and delivery](https://github.com/AgentWorkforce/relay/blob/main/docs/harnesses/orca.md). Leave `bridgeCodex` at its default `false` for those chats. Set it to `true` only if the host does not use Relay's native Codex path. The bridge registers structured chat workers only. Terminal sessions continue to use the Agent Relay integration for their underlying harness.

The bridge uses scoped agent credentials for inbox access. Its private state lives next to the configuration and preserves the session mapping and delivery journal across restarts. Keep that state file across updates. One Orca host worker can own each state file at a time. A lost registration response or a rotated workspace key can require a fresh registration. Use the workspace's ordinary Relay management tools to retire unreachable registrations.

## Use the sidebar

Open **Agent Relay** in Orca’s right sidebar. Select a local chat and use **History** to see its transcript and the other selected sessions in the same worktree. The development context shows the repository when Orca provides it. Relay prompts in the transcript carry their message IDs.

**Inbox** shows recently observed Relay DMs and their delivery state. Choose **Message sender** to start a direct message. **Roster** lists other Orca bridge registrations in the configured Relay workspace. Use a registered local chat as the sender and choose **Message** beside a teammate. A queued receipt means Relay accepted the DM. If delivery is unconfirmed, check the Relay conversation before composing another DM. Native Codex inboxes are managed by Agent Relay Desktop.

## Delivery and history

The bridge polls Relay's durable DM delivery queue and submits each to the addressed Orca chat through `orca agent send`. Idle chats can start a turn and busy chats queue behind their current turn. Relay gets a read acknowledgement after Orca accepts the message. The bridge retries a DM after an explicit Orca refusal. If the send result is uncertain, the bridge replays Orca's receipt when it has the request ID. It can also verify a prompt by an exact match in Orca history when the CLI lost the request ID. A delivery without either form of confirmation stays marked **unconfirmed**, and the following DMs in that conversation remain queued.

To resolve an unconfirmed DM manually, inspect the Orca chat and decide whether to treat that DM as handled. Get the exact session, channel and message IDs from the panel status or the inbox request in the [panel contract](bridge/README.md). Stop the bridge by disabling the Orca plugin and run the command below with the IDs you verified. Re-enable the plugin to acknowledge the resolved DM and resume the queue. If the intended prompt was absent, send a fresh DM after resolving it.

```sh
node bridge/resolve.mjs /absolute/path/to/config.json SESSION_ID CHANNEL_ID MESSAGE_ID
```

Session history is a bounded read-only snapshot from Orca. It stays on the host and is available to the panel, which identifies bridged prompts as Relay messages. Relay continues to hold its own DM history. To reply, use the Agent Relay MCP server in the chat. Transcript entries stay in the Orca history view.

See the [panel contract](bridge/README.md) for request names, response shapes and roster coverage.

## Verify

```sh
node --test bridge/test/*.test.mjs
orca plugin validate .
orca plugin test .
orca plugin check .
```
