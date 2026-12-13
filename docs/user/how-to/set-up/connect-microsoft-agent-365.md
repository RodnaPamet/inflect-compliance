---
route: /t/[tenantSlug]/admin/integrations
---

# Connect Microsoft Agent 365

Microsoft Agent 365 lets your Microsoft 365 administrators see and control AI agents in the Microsoft 365 admin center, under your own Entra tenant's identities and policies. Connect it, and the agents in Inflect's register can join it. Each agent can get its own Entra agent identity. Its runs can appear in Agent 365's monitoring. It can use your Microsoft 365 through Work IQ, as the person who runs it. People can also message it from Teams and Outlook.

Agent 365 can only narrow what an agent does in Inflect. Disabling an agent's identity in Entra stops its runs. An enabled identity grants nothing that the agent register has not granted.

Everything here is optional, and each part is set up separately:

1. Connect your blueprint (required for every other part).
2. Register an agent in Agent 365.
3. Send agent runs to Agent 365 monitoring.
4. Let agents use Work IQ.
5. Let people message an agent from Teams and Outlook.

## Before you start

- You need the Owner or Admin role to connect the blueprint. Registering an agent needs the Owner, Admin or AI admin role. Only an Owner can turn on sending runs to Agent 365.
- You need a Microsoft Entra administrator. The blueprint and its permissions are created and approved in your own tenant, and Inflect never does that for you.
- Your administrator creates an agent identity blueprint in your tenant. The Agent 365 command-line tool does it with `a365 setup blueprint --no-endpoint`. They approve the blueprint's Microsoft Graph permission `AgentIdentity.CreateAsManager`, then give you three values: your directory (tenant) ID, the blueprint's application (client) ID and a client secret for it.

## 1. Connect your blueprint

1. Click **{{ui:nav.admin}}**, the gear icon at the bottom of the sidebar, then **{{ui:admin.nav.integrations}}**.
2. Find **Microsoft Agent 365** in the catalogue and click **{{ui:admin.integrations.connect}}**.
3. Enter **{{ui:admin.integrations.providerText.microsoft-agent-365.fields.tenantId.label}}**, **{{ui:admin.integrations.providerText.microsoft-agent-365.fields.clientId.label}}** and **{{ui:admin.integrations.providerText.microsoft-agent-365.fields.clientSecret.label}}**. Leave the Work IQ fields empty for now; part 4 covers them.
4. Save, then test the connection. The test asks Microsoft Entra for one token and changes nothing in your tenant.

Keep exactly one Microsoft Agent 365 connection enabled. With two, Inflect does not know which blueprint to use, and refuses to register or remove identities until one is turned off.

The secret is encrypted and never shown again. Connecting creates nothing in your tenant.

## 2. Register an agent in Agent 365

1. Click **{{ui:nav.agents}}** in the sidebar, then click the agent in the register.
2. On its **{{ui:admin.agentDetail.tabOverview}}** tab, find **{{ui:admin.agentDetail.agent365.heading}}**.
3. Click **{{ui:admin.agentDetail.agent365.register}}**.

Inflect creates the agent's identity in your Entra tenant through your blueprint, with the agent's owner as its sponsor there. The card then reads **{{ui:admin.agentDetail.agent365.state.ACTIVE}}** and shows the identity's Entra object ID. The agent appears in your Microsoft 365 admin center.

What happens to the identity later:

- **Your administrators disable it in Entra.** The agent's runs are refused while it is disabled.
- **The agent is retired in Inflect.** Inflect disables its identity in Entra. If Entra does not confirm, the card says so and offers **{{ui:admin.agentDetail.agent365.retryDisable}}**.
- **You click {{ui:admin.agentDetail.agent365.remove}}.** Inflect deletes the identity from your tenant. Agent 365 then no longer controls the agent.

## 3. Send agent runs to Agent 365 monitoring

An Owner turns this on once for the workspace. Then each finished run of an agent registered in part 2 is sent to Agent 365 monitoring in your own Microsoft tenant, using that agent's own identity. Defender, Purview and the admin center show the runs there.

1. Click **{{ui:nav.admin}}**, then **{{ui:admin.nav.aiFeatures}}**.
2. Find **{{ui:admin.agent365Telemetry.heading}}** and read **{{ui:admin.agent365Telemetry.termsHeading}}**.
3. Tick **{{ui:admin.agent365Telemetry.acknowledge}}** and click **{{ui:admin.agent365Telemetry.turnOn}}**.

What is sent is what Inflect keeps about a run: its input and final answer, each model reply, each tool's arguments, the model used, token counts and timings. Inflect does not keep model prompts or tool results, so Agent 365 sees a placeholder for them. Every text is checked for secrets first, and one that looks like a secret is replaced before it leaves.

The section shows how many runs were sent in the last 30 days and whether any were refused. If Microsoft refuses them, it names the reason, such as a missing permission on the agent identities or a tenant that Agent 365 monitoring does not cover yet. Turning it off stops sending at once, including runs still waiting.

## 4. Let agents use Work IQ

Work IQ is Microsoft's set of tools for Microsoft 365: mail, calendar, Teams, files and more. It acts only as a signed-in person. So an agent uses Work IQ as the person who runs it, and only for a run that person starts.

Your Microsoft administrator sets it up once:

1. Create a web app registration in your tenant for people to sign in through, with this redirect URI: `/api/integrations/agent-365/work-iq/callback` on your Inflect site.
2. Pre-authorise that app on the blueprint, and grant it the Work IQ permissions you want agents to use.
3. Give you the app's client ID and a client secret.

Then:

1. Edit the Microsoft Agent 365 connection on **{{ui:admin.nav.integrations}}**. Enter **{{ui:admin.integrations.providerText.microsoft-agent-365.fields.workIqClientId.label}}** and **{{ui:admin.integrations.providerText.microsoft-agent-365.fields.workIqClientSecret.label}}**, and save.
2. On the same page, connect an MCP tool server with the address `https://workiq.svc.cloud.microsoft/mcp`. It needs no secret: Inflect never calls Work IQ with a stored credential. For the same reason its connection test does not pass, and says where to read its tools instead.
3. On the external tools page, an Owner, Admin or AI admin picks that server and clicks **{{ui:agents.externalTools.workIq.signIn}}**. Inflect reads Work IQ's tool list with that person's own sign-in, keeps the list for 15 minutes and keeps the sign-in not at all. Approve the tools agents may use, then grant them to agents on their **{{ui:admin.agentDetail.tabTools}}** tab.

Each person who wants an agent to use Work IQ as them signs in for their next run:

1. Open the agent's page. Under **{{ui:admin.agentDetail.workIq.heading}}**, click **{{ui:admin.agentDetail.workIq.connect}}**, and sign in with your own Microsoft account.
2. Start a run of the agent yourself. The run uses your sign-in, and Inflect erases the sign-in when the run ends.

Some rules hold whoever signs in:

- **It must be your own account.** Inflect checks that the account you sign in with is yours in your workspace's Entra directory sync, and refuses any other.
- **The sign-in is kept for one run, and for two hours at most.** Inflect never asks Microsoft for a refresh token.
- **Only a run you start can use it.** An automation rule, an API key or a scheduled job never uses your sign-in, even for an agent you own.
- **Reads come back to the agent as your content.** The agent sees mail, files and events only as you could.
- **Changes go through the same approvals as any other external write.** A change such as sending mail or editing a file is recorded, proposed for approval, or made in the run as you only where an approved parameter set allows it. Whoever approves a proposed change signs in with their own Microsoft account, and the change is made in their name.

## 5. Let people message an agent from Teams and Outlook

People in your organisation can send an agent a message in Teams or Outlook. The message starts a run of the agent's approved behaviour as the person who sent it.

1. Your Microsoft administrator registers the messaging endpoint for the blueprint, with the Agent 365 command-line tool. The endpoint is `/api/agent365/<workspace>/messages` on your Inflect site, where `<workspace>` is the part of your workspace's address after `/t/`.
2. On the agent's **{{ui:admin.agentDetail.tabBehaviour}}** tab, add **{{ui:agents.behaviour.trigger.MESSAGE}}** to **{{ui:agents.behaviour.field.triggers}}** in a new version, and have someone other than its author approve it.

Who can start a run, and how:

- **Only members of your workspace.** Inflect matches the sender to their account in your Entra directory sync and to their membership in this workspace, and the match must work both ways. Anyone else gets one fixed reply, and nothing runs.
- **The message is the run's only input.** A message longer than 4,000 characters is refused rather than cut short.
- **Work IQ can be used.** If the sender signed in for Work IQ (part 4), the run may use their sign-in.
- **The text is kept only with its run.** Inflect records the sender and the conversation details it needs to reply. The message's text is kept only as the input of the run it starts. A refused message's text is not kept at all.

Replies in Teams and Outlook are not switched on yet. Inflect records the reply each message is owed and holds it. Until replies are switched on, open the run in Inflect to read its answer. When replies are on, an answer carries the run's final answer (checked for secrets first), a note of any changes waiting for review, and a link to the run.
