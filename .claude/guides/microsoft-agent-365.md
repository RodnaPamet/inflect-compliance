<!-- Moved out of CLAUDE.md on 2027-01-01 so that the file every session loads
stays small. Read this guide before working in the area it covers; CLAUDE.md
keeps a short summary and a pointer here. -->

# Microsoft Agent 365

Identities, telemetry, inventory and Work IQ for registered agents.
**`docs/microsoft-agent-365-integration-design.md` is the source of truth for
intent**, and the epic is #6344.

**A member's Work IQ sign-in is held for ONE run and is their own** (Step 5a,
`usecases/agent-365-work-iq.ts`, the only writer of `Agent365WorkIqToken`;
owner decisions 2026-12-13). Three rules there are easy to undo:

- **No refresh token, by construction.** The authorize URL never asks for
  `offline_access`, and the exchange never reads `refresh_token`. The row is
  staged until the member's next run claims it, and the SECURITY DEFINER
  trigger `agent365_work_iq_token_erase()` deletes it whenever that run
  settles, whatever writes the status. Do not move the erase into a settle
  helper: an Abort, the reaper and a raw update would skip it.
- **The Microsoft account must be the member's own.** The token's `oid` must
  equal `resolveOwnerSponsor`'s answer for the member: their account in the
  blueprint tenant's Entra directory sync, by exact email, exactly one account.
  Otherwise nothing is stored. Do not accept "any account in the tenant".
- **Signing in is a person's act.** An API key, an agent and a job are refused
  (`WORK_IQ_NOT_A_PERSON`). The callback files the token under the session
  user only when that user equals the user in the sealed flow.

**A run's Work IQ token is the member's, exchanged through the agent identity**
(Step 5b1, `workIqTokenForRun`, the exchange in
`providers/microsoft-agent-365/work-iq-obo.ts`). Two rules there are easy to
undo:

- **The issued token is checked before anything sends it.** Delegated (`scp`
  and `oid`), for Work IQ (`aud` the resource URI or its application id), for
  the run's member (`oid` equal to the oid 5a stored), issued to the agent
  identity (`appid`/`azp`) and in the blueprint's tenant (`tid`). Do not drop
  a check because Entra "would not issue" such a token: it is the token we did
  not ask for that must never be the one sent.
- **The connection must still be the identity's.** The identity is used only
  while ACTIVE, and the connection it was made through must still name the
  same Entra tenant and blueprint (`CONNECTION_NOT_THE_IDENTITYS`); a
  re-pointed connection would otherwise exchange a member's token through
  another directory's blueprint.

**Work IQ's tools are pinned from a list the reviewer read as themselves**
(Step 5b2, `usecases/agent-365-work-iq-tool-review.ts`, the only writer of
`Agent365WorkIqToolCatalogue`; owner decisions 2026-12-13). Two rules there
are easy to undo:

- **A Work IQ server is never called with a stored credential.** It is an
  `mcp-server` connection recognised by its URL host
  (`isWorkIqServerUrl`), and `authorizationFor` refuses it, so every path
  that would send a connection's secret (the Test button, the catalogue, a
  run) fails rather than reach Work IQ as the workspace.
- **The list is kept, the token never.** The reviewer's callback reads
  `tools/list` once and keeps only the definitions, encrypted, for at most 15
  minutes (a CHECK). Do not keep the token "to refresh the list": a new list
  is a new sign-in.

**A run reads Work IQ as the member who started it** (Step 5b3, owner
decisions 2026-12-13). Three rules there are easy to undo:

- **Only a person-started run claims the sign-in.** `runMayClaimWorkIq`
  admits an Ask, a Test run or a run started by hand, as the agent, and
  refuses an automation rule (even one the member owns), an API key, an A2A
  delivery and a job. Do not widen it to "runs attributed to the member": a
  rule fires while the member is not there.
- **A Work IQ tool is a read only on Inflect's list.** `workIqToolIsRead`:
  one of Microsoft's eight reads, and the server may narrow it with
  `readOnlyHint: false` but never widen it. An offered read carries
  `classifiedRead` and takes the read path (`sendWrites`) whatever its
  annotation omits. A tool on neither that list nor the four writes
  (`WORK_IQ_WRITE_TOOLS`), a new one Microsoft adds included, is withheld.
- **The token comes from the run, never from a connection.** The resolver
  exchanges the run's claimed sign-in through `workIqTokenForRun`, once per
  segment, in memory; a build with no run id offers no Work IQ tool.

**A Work IQ write is sent by its run or its approver, never by the dispatch
pass** (Step 5b4a, owner decisions 2026-12-13). Three rules there are easy to
undo:

- **AUTOMATIC still needs an approved parameter set.** The row is opened by
  `openAutomaticExternalWrite` like every unattended write; only then does
  `dispatchWrite` send it inside the run (`sendWorkIqWrite`, the pass's
  conditional claim and its INDETERMINATE rule). Do not skip the set because
  the member's token is "enough".
- **The pass leaves a Work IQ row alone.** It is asked first, before any
  check: a fresh unclaimed row is its run's, and one never claimed after
  `WORK_IQ_UNSENT_ROW_GRACE_MS` was never sent and settles FAILED. The pass
  holds no delegated token; do not give it one.
- **Only a create or an action skips the prior-state read.**
  `workIqNothingToReadPriorState` names `create_entity` and `do_action`;
  `update_entity` and `delete_entity` keep the rule, with `fetch` as their
  read.

**Approving a Work IQ write sends it on the approver's own sign-in** (Step
5b4b, `usecases/agent-365-work-iq-write-approval.ts`). Two rules there are
easy to undo:

- **The token reaches only the approval, and only from the callback.**
  `ApproveOptions.workIqAuthorization` is set by `completeWorkIqWriteApproval`
  after the token was held to the approver's own account; the approve route
  never reads it from a request. `openApprovedExternalWrite` refuses a Work IQ
  write without it (`WORK_IQ_WRITE_NEEDS_SIGN_IN`), so no other approval path
  can open a row the pass would never send.
- **It goes through `approveAgentProposal`, never around it.** Four-eyes, the
  window, the tiering and the rung all apply; the drift check for an update or
  a delete is made with the approver's token before the row exists, so a
  refusal hands the claim back and the proposal stays pending.

**A Teams or Outlook message starts a run only as the member who sent it**
(Step 6b, `usecases/agent-365-messages.ts`, the only writer of
`Agent365Message`; endpoint `POST /api/agent365/:tenantSlug/messages`; owner
decisions 2026-12-13). Four rules there are easy to undo:

- **Microsoft's token is checked for the ADDRESSED identity.**
  `verifyBotFrameworkToken` holds every rule Microsoft documents (issuer,
  RS256 from the fixed key set, endorsements, five minutes of skew, the
  `serviceUrl` claim) and accepts as audience only the two ids of the identity
  `recipient.agenticAppId` names, read from Inflect's own record. Do not accept
  "any of our blueprints": a token for one agent must not address another.
- **Members only, matched both ways.** The sender's `aadObjectId` must map to
  one synced account, one user and an ACTIVE membership in a role that runs
  agents, and 5a's own rule (`resolveOwnerSponsor`) for that user must give the
  same object id back. Anyone else gets one fixed reply (6c) and nothing runs.
- **A message run has its own key, `agent-profile:<id>@v<n>:message`**, which
  only this usecase starts (with the MESSAGE trigger), and whose definition
  declares the message as its one input (`PROFILE_MESSAGE_INPUT_KEY`). The
  worker rebuilds that definition from the key. Do not start a message run on
  a plain key: it would run without the person's words.
  The message is the definition's one `longTextInput`, so it may run to
  4,000 characters (`MAX_LONG_TEXT_INPUT_CHARS`, owner decision 2026-12-13)
  where every other declared input stays at 512 (the ad-hoc question's
  `question` is the one other long text, owner decision 2026-12-18, under its
  own 2,000-character admission cap); a longer message is refused
  `REFUSED_TOO_LONG`, never cut, and it is cleaned, neutralised and fenced as
  every input is.
- **One delivery, one decision.** The usecase claims the activity (`RECEIVED`,
  unique on identity, conversation and activity id) before it decides, so a
  redelivery starts nothing; a decided row is frozen by trigger. The message's
  text is never stored on the row or logged.

**A message's reply is queued by the database and sent switched off** (Step 6c,
`usecases/agent-365-message-replies.ts`, the only writer of
`Agent365MessageReply`; owner decisions 2026-12-13). Three rules there are easy
to undo:

- **`AGENT365_REPLIES_ACTIVE` is a plain `false`** in
  `providers/microsoft-agent-365/reply-activation.ts`, until a live message to
  a Frontier tenant proves the exchange and the reply. While it is false the
  `agent-365-message-reply` job settles every reply `HELD`
  (`REPLIES_NOT_ACTIVE`) before it reads a secret or opens a socket. Turning it
  on is a reviewed one-line diff, never an environment variable.
- **Only the triggers queue a reply.** A refused message gets one at its
  decision, a message's run one when it settles (and at the decision, if the
  run settled first). `app_user` holds no INSERT or DELETE, revoked by name,
  because the default privileges grant every new table in full. Do not queue
  one from the usecase: a status writer that forgot would leave a person in
  Teams unanswered.
- **A reply goes only to an allowed host, with the answer scanned.** The stored
  service URL came from the signed `serviceUrl` claim, and its host must also
  be on `REPLY_SERVICE_HOSTS` (`smba.trafficmanager.net`); off the list is
  `REFUSED` and only the host's name is logged. The run's answer passes
  `guardEgress` first and a flagged one is replaced by a sentence. The text is
  composed at send time from stored rows and is never stored or logged.
