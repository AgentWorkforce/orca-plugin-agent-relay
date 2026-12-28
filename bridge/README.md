# Panel contract

The root manifest declares the resident worker at `bridge/worker.mjs`. Import the types in [protocol.ts](protocol.ts) into the component panel and call `plugin.request` from Orca's `orca` module. The requests return cached snapshots from the current worker. Use `relay.status` to distinguish setup, connection, degraded and ready states.

| Request | Input | Result |
| --- | --- | --- |
| `relay.status` | `{}` | Bridge phase, latest poll timestamp and problem descriptions |
| `relay.sessions` | `{ offset? }` | Selected Orca chat sessions, with `route` and exact Relay address when bridged |
| `relay.roster` | `{ offset? }` | Other Orca bridge registrations in the configured workspace, including other users |
| `relay.inbox` | `{ sessionId }` | Up to 50 recently observed DMs for one local bridge registration, most recent observations first |
| `relay.send` | `{ sessionId, recipient, text, requestId }` | Relay message and conversation IDs from an accepted send |
| `relay.history` | `{ sessionId }` | Up to 50 Orca transcript entries with `limited`, or `null` until history is available |

`sessionId` is the bare ID returned by `relay.sessions`. The bridge polls again ten seconds after each completed pass. Session and roster requests return up to 200 rows per page. Use offsets 0, 200 and so on until a page has fewer than 200 rows. Inbox and transcript text can be shortened for transport, as indicated by each entry's `shortened` field. Native Relay Codex identities are discoverable via Relay's own roster and do not appear in `relay.roster` without the bridge registration marker. Local histories for selected native chats are available with the same panel request.

The inbox's `conversationId` is Relay's underlying DM channel ID. An `admitted` DM has an Orca admission receipt. A `queued` DM is either awaiting a retry after Orca declined the prompt or waiting behind an earlier DM in its conversation. `unconfirmed` means Orca may have accepted the DM. `ignored` indicates an empty or already wrapped DM. The panel should render sender names, message text and transcript text as plain text.

For a DM, use a bridged session ID, an exact roster address or recent inbox sender, and a unique UUID. The worker sends once per request ID and returns the same result to duplicate calls while it is running. If there is no receipt, check the Relay conversation before composing another DM. The worker sends with the selected session’s Relay agent credential.
