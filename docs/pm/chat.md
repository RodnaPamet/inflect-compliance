# Chat: Slack

Slack lets members create work items from messages and see previews of links to work items, each act as the member who linked their Slack account, and lets automation rules post to Slack channels a manager added. The rules are owner decisions 698 to 713 and 783 to 797, recorded in [ADR 0022](adr/0022-chat-and-email.md). Microsoft Teams is not supported (decision 702). Comments by email are in [notifications.md](notifications.md).

## The words

[ADR 0006](adr/0006-vocabulary.md): a **Chat connection** is one workspace's link to one Slack workspace; a **Linked chat account** is a member's own Slack user; an **Item preview** is the card Slack shows for a link to a work item; a **Chat channel** is a Slack channel a manager added for rules to post to, and a rule's message there is a **post**. Slack's own words (installation, team, unfurl, bot, message) stay inside the provider (`src/app-layer/integrations/providers/pm-chat/`) and the payload parsers (`src/lib/pm/chat/slack/`).

## The switch

`PM_SLACK=1` with the four values of the operator's own Slack app (`PM_SLACK_APP_ID`, `PM_SLACK_CLIENT_ID`, `PM_SLACK_CLIENT_SECRET`, `PM_SLACK_SIGNING_SECRET`) opens it; without the switch it is closed everywhere (`src/lib/pm/chat/switch.ts`). Closed, every Slack route answers 404 before its permission check, the receivers read nothing and no job calls Slack. A production process refuses to start with the switch when a value is missing. Operator steps: [deployment.md](../deployment.md), "Slack for the PM module".

## Connecting

An Owner or Admin (`pm_integrations.manage`, a signed-in person, never an API key, an agent or a job) chooses "Connect Slack" in Settings → Chat (`/admin/pm/chat`; `POST /pm/chat/connections`). The answer is Slack's install address (the bot scopes, no user scope) and a sealed state cookie bound to the person and the workspace, single use, ten minutes (`src/lib/pm/chat/oauth-state.ts`). Slack returns to `/api/pm-chat/slack/callback`, where the state, its single use, its person and the key are checked before anything is exchanged (`src/app-layer/usecases/pm/chat-connection.ts`).

- An org-wide Enterprise Grid install is refused and taken back (decision 701).
- One Slack team belongs to one workspace: another workspace's team is refused, naming nothing. A reinstall into the same workspace connects the same row again.
- At most five Slack connections a workspace; one over the limit is taken back.
- The bot token and the Slack workspace's name are encrypted under the workspace's key (`ChatConnection.tokenEncrypted`, `workspaceNameEncrypted`).

**Stopped in Slack.** The app removed or its token revoked, or a call Slack refuses for its credential, moves the connection to `REMOVED_AT_PROVIDER` with the token destroyed in the same write (`pm-chat-event`, audited `CHAT_STOPPED`), and tells whoever holds `pm_integrations.manage` once (`PM_CHAT_CONNECTION_STOPPED`, in-app only). An event older than the connection's last install is ignored.

**Disconnecting** ("Disconnect", through the undo toast) moves the connection to `DISCONNECTING`; `pm-chat-teardown` calls Slack's `apps.uninstall`, then deletes the token, the channels, the links and the row. After five failed attempts it stops, and "Disconnect" can be pressed again.

## Linking your Slack account

A member links their own Slack account under Linked accounts (`/pm/inbox/linked-accounts`, which their notification preferences and Slack's prompts lead to; `pm_work_items.view`, a signed-in person). "Link" (`POST /pm/chat/accounts/link`) goes to Sign in with Slack; the return (`/api/pm-chat/slack/identity-callback`) verifies the ID token with the Platform's own check on Slack's fixed issuer and key set, and its Slack team must be a connection of this workspace. While the module may only be read (its plan lapsed), the return asks Slack nothing and says so. Only the Slack user's id is kept (`src/app-layer/usecases/pm/chat-identity.ts`).

- One member per Slack user, one link per member and connection. Nothing in Slack links an account by itself.
- A link ends (decision 705) by "Unlink", by an admin's "Remove" in Settings → Chat, with the membership, with the connection, and when somebody is signed out of everything, by themselves or by an administrator. "Sign out other sessions" and a changed password keep it. It never expires.

## Receiving

Four public addresses under `/api/pm-chat/slack/` (`events`, `interactions`, `commands`, `options`), each an exact path and each behind one gate (`src/lib/pm/chat/http.ts`): the switch, 1,200 requests a minute an address, a 256 KB cap on the body, then Slack's HMAC over the raw bytes with a timestamp within five minutes, before anything is parsed. Anything else is a 401 `SLACK_SIGNATURE_REFUSED`.

The Slack team in the payload names the workspace, which must hold the module; a stranger's team gets the same answer as any other. An event is remembered for two hours by its id once its job is queued. The rest are answered inline, within Slack's three seconds.

## Acts from Slack

Every act runs as the member the Slack user linked, resolved again on each act with the keys they hold now (`src/app-layer/usecases/pm/chat-actor.ts`), and every audit entry it writes carries `via: 'slack'`, the connection and the link. Chat offers create, preview, link and, for a manager, adding a channel: no comment, assignment, state change, review response, time entry or sign-off.

**Create from a message** (decisions 706 and 707). "Create work item" on a message's menu, or `/islestone new <title>`, opens a form: project, type, title (the message's first line), description (the message, people by display name). The submit goes through `createWorkItemInTx`, so every rule of a create holds, and a refusal is said beside its field. It waits 1.5 seconds for its turn in the project, then says that it is busy. The text mentions nobody. A member who may edit items gets the message's address as a link of the item. Nothing is posted in the channel.

**`/islestone`**: `new <title>`, `link`, `channel add`, `channel remove`, `help`.

**Item previews** (decisions 708, 709, 712 and 786). At most five links of a posted message, to `/t/<slug>/pm/work-items/<key>` on `APP_URL` in the connection's own workspace, are shown as the poster sees them (`pm-chat-preview`): key, title, state, assignee, due date and project, never a description, comment, field value or label. None of an item in a [private project](work-items.md#private-projects), whoever posts it, none in a direct message, nor where Slack does not say that the channel is the organization's own. A poster with no link is asked, privately, to link.

## Chat channels

**Adding and removing** (decision 711). A linked member who holds `pm_integrations.manage` invites the app to the channel (`/invite @Islestone`) and runs `/islestone channel add` there. It is refused for a direct message, a channel the app is not in, an archived one, one shared with another organization or that Slack does not describe (decision 712), and past 50 channels a workspace. The name is stored encrypted. `/islestone channel remove`, or "Remove" in Settings → Chat, deletes it; a rule that still names it fails until it is changed. Settings → Chat lists each channel with its state and how many live rules name it. Audited `CHAT_CHANNEL_ADDED` and `CHAT_CHANNEL_REMOVED`.

**Notify's channels** (decision 710). A rule's Notify takes at most five channels beside its people, or instead of them. Whoever saves such a rule holds `pm_integrations.manage`; the execution does not need it. After the bells, each channel that takes posts gets one `pm-chat-channel-post` job. The execution fails (`CHAT_CHANNEL_GONE`, `CHAT_CHANNEL_SHARED`, `CHAT_POST_NOT_QUEUED` or `CHAT_UNAVAILABLE`) when no channel takes one, even when people were told.

**The post** (`src/app-layer/usecases/pm/chat-channel-post.ts`). The job reads the rule, the item and Slack's word on the channel again: a rule that no longer names the channel posts nothing, and a project's rule posts only about its own project's items. The post is the rule's words, with Slack's formatting, mentions and links in them escaped, then the item's preview fields, or a button to the page for a page event. It is not stored, and its text reaches no log line or audit entry.

- A throttle is tried again after Slack's `Retry-After` (a minute at most), an outage or a lost answer after 5 and 30 seconds, three tries in all, so a post whose answer was lost may come twice (decision 794). Any other answer is final.
- A channel the app left, that was archived, is gone or is now shared outside stops taking posts, and whoever manages integrations gets one bell, `PM_CHAT_CHANNEL_REMOVED`, which says why and never names the channel. Adding it again starts it.

## Egress

One file calls Slack, `src/app-layer/integrations/providers/pm-chat/provider-http.ts`: `https://slack.com/api/<method>` for a closed list of methods, through the Platform's `safeFetch`. A payload's `response_url` is the one address of a payload that is called, held to `https://hooks.slack.com/` (`response-url.ts`). There is no Slack SDK. `tests/guards/pm-chat-egress-and-receiver.test.ts` holds this.

## The model

`prisma/schema/pm-chat.prisma`: `ChatConnection`, `ChatIdentity` and `ChatChannel`. A Slack team is unique across workspaces, a Slack user within a connection, a channel within a connection; CHECKs hold that a token exists only while connected and that a stop or a removal has its reason. The jobs are `pm-chat-event`, `pm-chat-preview`, `pm-chat-teardown` and `pm-chat-channel-post`, all on demand.

The tests are `tests/integration/pm-chat.test.ts`, `pm-chat-acts.test.ts` and `pm-chat-channels.test.ts`, `tests/unit/pm/chat-lib.test.ts` and `chat-callback.test.ts`, and `tests/rendered/pm-chat.test.tsx`.
