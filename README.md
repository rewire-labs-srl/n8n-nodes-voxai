# n8n-nodes-voxai

This is an [n8n](https://n8n.io) community node for [VOXAI](https://docs.getvoxai.com), the platform for AI phone agents. Start a workflow when a call is analyzed, make one of your agents call a number, and read calls, transcripts, agents and usage.

[Installation](#installation) · [Credentials](#credentials) · [Trigger](#voxai-trigger) · [Operations](#voxai-operations) · [Examples](#examples) · [Limits](#limits) · [Compatibility](#compatibility) · [Resources](#resources)

## Installation

Follow the [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) for n8n community nodes and enter `n8n-nodes-voxai` as the package name.

## Credentials

1. In the [VOXAI app](https://app.getvoxai.com) open **Sviluppatori**, then **Accesso**, and create an API key (Owners and Admins only). Copy it at once: it is shown only one time.
2. In n8n create a **VOXAI API** credential and paste the key.

Give the key only the scopes you need:

| To use | Scopes |
|---|---|
| VOXAI Trigger with call events | `webhooks:manage`, `calls:read` |
| VOXAI Trigger with other events | `webhooks:manage` and the scope shown next to each event |
| Start a call, choosing the agent from the list | `calls:start`, `agents:read` |
| Read calls, transcripts and the status of outbound calls | `calls:read` |
| Read agents | `agents:read` |
| Read usage | `usage:read` |

A key has an expiry date. When you replace it, update the credential, then deactivate and activate the workflows that use the trigger.

**Test keys** (`vx_test_`) work with the operations: reads return real data and a started call is only simulated. They do not work with the trigger, because VOXAI sends no events to a simulated webhook.

## VOXAI Trigger

When you activate the workflow, the node creates a webhook in your VOXAI organization. When you deactivate it, the node deletes the webhook, with the events that were still waiting for another attempt.

- The default event is **Call Analyzed**: it carries the summary, the collected data and the report card. **Call Ended** arrives earlier, without them.
- The transcript is left out unless you turn on **Include Transcript**. It contains personal data.
- Every event is signed. The node checks the signature and refuses events that are not signed by VOXAI or are older than 5 minutes.
- Delivery is *at least once*: the same event can arrive twice. The `id` of the event stays the same, so you can remove duplicates with the **Remove Duplicates** node.
- If you rotate the secret of the webhook in the VOXAI app (**Sviluppatori**, then **Webhook**), the workflow keeps working for as long as the two secrets overlap. Deactivate it and activate it again, or restart n8n, before that time ends. If it has ended, or there was no overlap, events are refused until you deactivate the workflow and activate it again.
- When n8n restarts, the node turns on again a webhook that you paused in the VOXAI app. To stop the events, deactivate the workflow.
- Before you change the public address of n8n, or move the credential to another organization, deactivate the workflows that use the trigger. Otherwise the old webhook stays in VOXAI and you have to delete it in the app.
- Do not run a copy of n8n with the same public address: the copy replaces the webhook of the original.
- If VOXAI cannot be reached while n8n restarts, n8n can create the webhook again: the events that were waiting for another attempt are lost.
- The signing secret is saved in the data of the workflow in your n8n database. It is valid only for this webhook and is removed when you deactivate the workflow.

n8n must be reachable from the Internet over `https` on port 443. An n8n instance on a local network cannot receive events.

## VOXAI operations

| Resource | Operation | What it does |
|---|---|---|
| Call | Start | Makes an agent call a phone number now |
| Call | Get | Reads a call with summary, collected data and report card |
| Call | Get Many | Reads the calls of a period, with filters |
| Call | Get Outbound Status | Reads how a started call went |
| Call | Get Transcript | Reads the transcript of a call |
| Agent | Get Many | Reads the agents |
| Usage | Get | Reads the minutes and SMS used in the current period |

### Starting a call

**Start** places a real phone call and uses the minutes of your plan.

- You must declare why you may call the person (**Basis**) and what the call is for (**Purpose**). VOXAI records the declaration; it does not verify it.
- Only Italian numbers can be called, within the calling hours of your organization. Outside them the call is refused with `outside_calling_hours` and `details.next_window_start` says when calls start again.
- **Retry On Fail** repeats the request with the same identifier, so VOXAI never calls the person twice. For the same reason it does not recover a call that failed with `lines_busy` or a server error: the next attempts get `idempotency_outcome_unknown`. Leave it off for this operation.
- As a **tool of an AI agent**, **Start** calls the same number with the same VOXAI agent only once in an execution, even if the AI agent asks again. If it asks with other data, VOXAI answers `idempotency_key_reused` and does not call. Set **On Error → Continue** on the tool, so the AI agent reads why a call did not start instead of getting an empty answer.
- **Start** makes one call for each item, and each call keeps a line busy: a list longer than your free lines gets `lines_busy`. For a list, set **On Error → Continue (using error output)**. On the error output add an **IF** node that lets through only `{{ $json.details.code }}` equal to `lines_busy`, then a **Wait** node connected back to this one. Only the items that did not start come back, with their data, and each new pass is a new request. Do the same only for `outside_calling_hours`: with the other errors the call may have started.
- With the default **On Error → Stop Workflow**, the node stops at the first call that fails. The calls of the items before it have already been requested, and the error lists their IDs. Running the workflow again, or retrying it from the list of executions, is a new request for every item and **calls those people again**: run it with only the items that did not start. If this node is in a sub-workflow, the same happens with **Retry On Fail** on the node that runs the sub-workflow: leave it off there too.
- If the outcome is not certain, the result has `status: "uncertain"`: the call may have started. Read it with **Get Outbound Status** before you do anything else.

With **On Error → Continue** or **Continue (using error output)**, a failed item carries `error` with the message and `details` with `code`, `status` and, when present, `retry_after_seconds` and the other details of the VOXAI error. Two codes come from the node: `no_api_response` when the request was sent but no answer of VOXAI came back, so a call may have started, and `node_error` for a problem in the node, such as a missing field.

## Examples

The [`examples`](examples) folder has four workflows to import. They contain no credentials: choose yours after importing them.

| File | What it does |
|---|---|
| `call-to-spreadsheet.json` | Adds a row to a spreadsheet for every analyzed call |
| `call-to-crm.json` | Finds or creates a contact in the CRM and adds the summary as a note |
| `form-to-callback.json` | Calls back a person who asked for it in a form, waiting for the calling hours if needed |
| `call-to-team-message.json` | Sends a message to the team for every analyzed call |

## Limits

- Each active workflow with the trigger uses one of the webhooks of your organization.
- A few calls are never analyzed, for example those that nobody answered, so they do not produce **Call Analyzed**. Use **Call Ended** or **Call Missed** to know about every call.

## Compatibility

Requires Node.js 22 or later. The versions of n8n used for testing are listed in the [changelog](CHANGELOG.md).

## Resources

- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- [VOXAI documentation](https://docs.getvoxai.com)

## License

[MIT](LICENSE)
