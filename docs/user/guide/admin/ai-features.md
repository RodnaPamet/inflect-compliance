---
route: /t/[tenantSlug]/admin/ai-features
---

# {{ui:admin.aiFeatures.heading}}

The {{ui:admin.aiFeatures.heading}} page decides which AI features this workspace uses, whether its data may go to an external model provider, which engine runs its agents, and who approves and reads agents' work. A feature that is off here is off for everyone in the workspace, whatever their role.

## Where to find it

Click **{{ui:nav.admin}}** at the bottom of the sidebar. Under {{ui:admin.section.organization}}, click **{{ui:admin.nav.aiFeatures}}**. The breadcrumb reads **{{ui:admin.crumb.dashboard}}** › **{{ui:admin.crumb.admin}}** › **{{ui:admin.aiFeatures.breadcrumb}}**.

## Who can use it

| Action | Roles |
| --- | --- |
| Open the page | Owner, Admin |
| Turn AI features on or off | Owner |
| Change {{ui:admin.assistantSettings.heading}} | Owner |
| Change {{ui:admin.aiResidency.title}} | Owner, Admin |
| Confirm or withdraw {{ui:admin.externalAiData.title}} | Owner, Admin |
| See whether the {{ui:admin.managedAgentsSwitch.heading}} is on | Owner, Admin |
| Turn the {{ui:admin.managedAgentsSwitch.heading}} on or off | Owner |
| Read {{ui:admin.agentEngines.title}} | Owner, Admin |
| Change the engine, and see what a run still needs | Owner |
| See and change {{ui:admin.agentOversight.heading}} | Owner |

An Admin sees the sentence **{{ui:admin.aiFeatures.forbidden}}** in place of the switches, **{{ui:admin.managedAgentsSwitch.ownerOnly}}** beside the {{ui:admin.managedAgentsSwitch.heading}}, **{{ui:admin.agentEngines.ownerOnly}}** in place of the engine choice, and **{{ui:admin.agentOversight.forbidden}}** in place of {{ui:admin.agentOversight.heading}}. Editors, Readers, Auditors and AI admins see **{{ui:admin.forbidden.title}}**.

## What you see

The page has these parts, one under the other.

### The AI switches

Four switches, each with a status badge and a **{{ui:admin.aiFeatures.turnOff}}** or **{{ui:admin.aiFeatures.turnOn}}** button:

| Switch | What it covers |
| --- | --- |
| {{ui:admin.aiFeatures.ai.name}} | {{ui:admin.aiFeatures.ai.description}} |
| {{ui:admin.aiFeatures.assistant.name}} | {{ui:admin.aiFeatures.assistant.description}} |
| {{ui:admin.aiFeatures.risk.name}} | {{ui:admin.aiFeatures.risk.description}} |
| {{ui:admin.aiFeatures.questionnaire.name}} | {{ui:admin.aiFeatures.questionnaire.description}} |

The **{{ui:admin.aiFeatures.assistant.name}}** row is there when the assistant can be had in this workspace. In a workspace that has only project management, that is when the operator of the deployment has turned it on for such workspaces.

When a module brings the assistant to more people than Owners, Admins and Editors, a sentence under the row says who has it and how many AI requests a day the whole workspace shares. That number does not grow with the people who ask: when it is used up, every AI feature stops until the count starts again, at most a day later. Somebody who has the assistant only because of their role in project management can ask about projects, and about nothing else.

The same switch covers the texts that people ask the AI for inside a module, such as [the text of a status report](../projects/status-report.md). Where that is open, a sentence under the row says how many such texts the whole workspace has a day. They are counted apart from the other AI requests, so neither uses up the other. With the assistant off, the buttons for them are gone. Texts already filed stay.

Every switch is on until somebody turns it off. The badge says what is actually running:

| Badge | Meaning |
| --- | --- |
| {{ui:admin.aiFeatures.status.on}} | The feature runs |
| {{ui:admin.aiFeatures.status.off-by-tenant}} | Turned off for this workspace |
| {{ui:admin.aiFeatures.status.off-by-master}} | The feature's own switch is on, but **{{ui:admin.aiFeatures.ai.name}}** is off, so it does not run |
| {{ui:admin.aiFeatures.status.off-by-platform}} | Turned off for the whole platform. It has no button, because nothing on this page can change it |

### {{ui:admin.assistantSettings.heading}}

{{ui:admin.assistantSettings.intro}} Only an Owner sees this part.

| Setting | What it does | Starts |
| --- | --- | --- |
| {{ui:admin.assistantSettings.setting.attachments.name}} | {{ui:admin.assistantSettings.setting.attachments.description}} | {{ui:admin.assistantSettings.on}} |
| {{ui:admin.assistantSettings.setting.instructions.name}} | {{ui:admin.assistantSettings.setting.instructions.description}} | {{ui:admin.assistantSettings.off}} |
| {{ui:admin.assistantSettings.setting.memory.name}} | {{ui:admin.assistantSettings.setting.memory.description}} | {{ui:admin.assistantSettings.off}} |
| {{ui:admin.assistantSettings.setting.chats.name}} | {{ui:admin.assistantSettings.setting.chats.description}} | {{ui:admin.assistantSettings.off}} |
| {{ui:admin.assistantSettings.keep.name}} | 30, 90 or 365 days. {{ui:admin.assistantSettings.keep.description}} | 90 days |

A change is saved at once, applies from each person's next question, and is recorded in the audit log. What people write for the assistant, and what it answers them, is never recorded there. A shorter time deletes everybody's older chats the next night, so you are asked first. See [{{ui:assistant.mine.title}}](../account/my-assistant.md).

### {{ui:admin.aiResidency.title}}

{{ui:admin.aiResidency.description}} A badge shows the saved choice, **{{ui:admin.aiResidency.externalBadge}}** or **{{ui:admin.aiResidency.localBadge}}**, and two options sit below it:

| Option | Meaning |
| --- | --- |
| {{ui:admin.aiResidency.externalLabel}} | {{ui:admin.aiResidency.externalDesc}} |
| {{ui:admin.aiResidency.localLabel}} | {{ui:admin.aiResidency.localDesc}} |

When **{{ui:admin.aiResidency.localLabel}}** is selected, a note explains what that means on this deployment: whether it has a local model gateway, and which features stop rather than send data out.

### {{ui:admin.externalAiData.title}}

{{ui:admin.externalAiData.description}}

A badge shows **{{ui:admin.externalAiData.confirmed}}** or **{{ui:admin.externalAiData.notConfirmed}}**. When it is confirmed, the line below says who confirmed it and when. It starts not confirmed.

### {{ui:admin.managedAgentsSwitch.heading}}

{{ui:admin.managedAgentsSwitch.description}}

A badge shows **{{ui:admin.managedAgentsSwitch.on}}** or **{{ui:admin.managedAgentsSwitch.off}}**, and an Owner gets a **{{ui:admin.managedAgentsSwitch.turnOn}}** or **{{ui:admin.managedAgentsSwitch.turnOff}}** button. It starts off.

The deployment's operator can also decide for every workspace at once. Then a note says so, either **{{ui:admin.managedAgentsSwitch.operatorOn}}** or **{{ui:admin.managedAgentsSwitch.operatorOff}}**, and the button is greyed out. The choice saved for this workspace is kept, and it applies again once the operator leaves the decision to each workspace.

### {{ui:admin.agentEngines.title}}

{{ui:admin.agentEngines.description}}

A badge names the engine that runs agents now, and a sentence below it says why: for example, that the workspace has not chosen a reasoning engine, or that the deployment has not turned one on. Three engines can be chosen:

| Engine | What it does |
| --- | --- |
| {{ui:admin.agentEngines.engine.STATIC.name}} | {{ui:admin.agentEngines.engine.STATIC.description}} |
| {{ui:admin.agentEngines.engine.FLUE.name}} | {{ui:admin.agentEngines.engine.FLUE.description}} |
| {{ui:admin.agentEngines.engine.TOOL_RUNNER.name}} | {{ui:admin.agentEngines.engine.TOOL_RUNNER.description}} |

The Flue and Tool Runner engines can be chosen only once the deployment's operator has turned them on; until then they are greyed out. The built-in engine can always be chosen. For the Tool Runner engine, your organization may also have to turn it on, in the organization's settings. The {{ui:admin.agentEngines.engine.MANAGED_AGENTS.name}} engine is listed only while the {{ui:admin.managedAgentsSwitch.heading}} above is on, and can be chosen once your Anthropic workspace is connected on the Integrations page.

For an Owner, a checklist follows: **{{ui:admin.agentEngines.wiringHeading}}**, or **{{ui:admin.agentEngines.wiringHeadingToolRunner}}**. Each line is met or not, and some carry a **{{ui:admin.agentEngines.fix}}** link to the page that sets them up. Lines marked **{{ui:admin.agentEngines.operatorTerm}}** or **{{ui:admin.agentEngines.organizationTerm}}** are not yours to change from here.

### {{ui:admin.agentOversight.heading}}

{{ui:admin.agentOversight.intro}} Six switches, in three groups, each showing **{{ui:admin.agentOversight.on}}** or **{{ui:admin.agentOversight.off}}** with a button to change it, and one setting for how long replaced memories are kept.

**{{ui:admin.agentOversight.groupApprovals}}**

| Switch | What it does | Starts |
| --- | --- | --- |
| {{ui:admin.agentOversight.setting.composeNeedsSecondApprover.name}} | {{ui:admin.agentOversight.setting.composeNeedsSecondApprover.description}} | {{ui:admin.agentOversight.on}} |
| {{ui:admin.agentOversight.setting.exactParameterEditNeedsSecondApprover.name}} | {{ui:admin.agentOversight.setting.exactParameterEditNeedsSecondApprover.description}} | {{ui:admin.agentOversight.off}} |

**{{ui:admin.agentOversight.groupAuditors}}**

| Switch | What it does | Starts |
| --- | --- | --- |
| {{ui:admin.agentOversight.setting.auditorReadsDecisionLog.name}} | {{ui:admin.agentOversight.setting.auditorReadsDecisionLog.description}} | {{ui:admin.agentOversight.off}} |
| {{ui:admin.agentOversight.setting.auditorReadsReceipts.name}} | {{ui:admin.agentOversight.setting.auditorReadsReceipts.description}} | {{ui:admin.agentOversight.off}} |
| {{ui:admin.agentOversight.setting.auditorReadsQuarantine.name}} | {{ui:admin.agentOversight.setting.auditorReadsQuarantine.description}} | {{ui:admin.agentOversight.off}} |

The Auditor switches only add readers: people who manage the agent register read all three pages whatever these say.

**{{ui:admin.agentOversight.groupMemory}}**

| Switch | What it does | Starts |
| --- | --- | --- |
| {{ui:admin.agentOversight.setting.agentMemoryEnabled.name}} | {{ui:admin.agentOversight.setting.agentMemoryEnabled.description}} | {{ui:admin.agentOversight.off}} |

Each agent's own memory settings are chosen on its [behaviour](../manage/agent-detail.md#write-its-behaviour), and this switch can only take memory away from them. Turning it off deletes nothing.

**{{ui:admin.agentOversight.setting.agentMemoryReplacedKeepDays.name}}** sets how long a memory is kept after a newer one replaces it: **{{ui:admin.agentOversight.keepDaysNextSweep}}**, which is where it starts, or 7, 30 or 90 days. Agents stop using a replaced memory at once, whatever this says; the setting only decides when the daily clean-up (the sweep) deletes it. Expired memories are always deleted at the next one.

[{{ui:agents.memory.title}}](../manage/agent-memory.md) shows what each agent remembers, and is where memories are deleted.

## What you can do

### Turn an AI feature on or off

Click **{{ui:admin.aiFeatures.turnOff}}** or **{{ui:admin.aiFeatures.turnOn}}** beside it. The change is saved at once, for everyone in the workspace, and recorded in the workspace's audit log. Each button changes only its own switch, so two Owners changing different switches at the same time do not undo each other.

Turning off **{{ui:admin.aiFeatures.ai.name}}** stops every AI feature below it without changing their own switches. Turn it back on and each feature returns to the state its own switch shows.

If the change fails, **{{ui:admin.aiFeatures.saveFailedHeading}}** appears with the reason the server gave, and the switch stays as it was.

### Choose where AI runs

Select **{{ui:admin.aiResidency.externalLabel}}** or **{{ui:admin.aiResidency.localLabel}}**, then click **{{ui:admin.aiResidency.save}}**. **{{ui:admin.aiResidency.saved}}** confirms it. The button stays greyed out until the selection differs from what is saved.

### Confirm that business data may go to an external model

Under **{{ui:admin.externalAiData.title}}**, click **{{ui:admin.externalAiData.confirm}}**. A dialog says what may then be sent; click **{{ui:admin.externalAiData.confirm}}** again. Your name and the date are kept with the confirmation and recorded in the workspace's audit log. An API key or an agent cannot confirm it, only an Owner or Admin signed in.

Click **{{ui:admin.externalAiData.withdraw}}** to take it back. From then on, a new agent run that would send business data to an external model is refused, and so is a new external NIS2 evaluation. What was already sent is not called back.

### Change an agent oversight switch

Click **{{ui:admin.agentOversight.turnOff}}** or **{{ui:admin.agentOversight.turnOn}}** beside it. The change is saved at once and recorded in the workspace's audit log. Each button changes only its own switch. An API key or an agent cannot change these, only an Owner signed in.

For **{{ui:admin.agentOversight.setting.agentMemoryReplacedKeepDays.name}}**, click the time you want. It is saved and recorded the same way.

### Turn the {{ui:admin.managedAgentsSwitch.heading}} on or off

Click **{{ui:admin.managedAgentsSwitch.turnOn}}** or **{{ui:admin.managedAgentsSwitch.turnOff}}**. The change takes effect at once and is recorded in the workspace's audit log. An API key or an agent cannot change it, only an Owner signed in.

When it is off, no new run starts on that engine, a run waiting to continue on it stops, and the Anthropic workspace card is hidden on the Integrations page. The {{ui:admin.agentEngines.engine.MANAGED_AGENTS.name}} engine also cannot be chosen while it is off, though moving to another engine always works. Your Anthropic workspace connection, the engine you chose and everything already in your Anthropic workspace are kept, so turning it back on carries on where you left off.

Agent profile versions approved while it was off do not need approving again. Once the switch is on, your Anthropic workspace is connected and the {{ui:admin.agentEngines.engine.MANAGED_AGENTS.name}} engine is chosen, each one is set up in your Anthropic workspace in the background, as approving it would have done. Turning the switch on and choosing the engine each start this, so the usual order (turn it on, connect the workspace, choose the engine) works. A version that is already set up is left as it is. If setting one up fails, the switch and the engine choice stay as they are and the failure is recorded in the workspace's audit log; turn the switch off and on again to try again.

### Change the engine

Select an engine. A dialog asks you to confirm, and explains what changes: runs already in progress stay on the engine they started on, and new runs use the new one. Click **{{ui:admin.agentEngines.confirmLabel}}**. You can switch back at any time.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:admin.forbidden.title}}** | Your role cannot use the admin pages | Ask an Owner or Admin |
| **{{ui:admin.aiFeatures.loadFailed}}** | The switches did not load | Click **{{ui:common.error.tryAgain}}** |
| **{{ui:admin.aiFeatures.saveFailedHeading}}**, with the reason the server gave | A switch did not change | Fix what it names, or try again |
| **{{ui:admin.aiResidency.loadFailed}}** | The setting did not load | Click **{{ui:common.error.tryAgain}}** |
| **{{ui:admin.aiResidency.saveFailed}}**, or the reason the server gave | The choice was not saved | Try again |
| **{{ui:admin.externalAiData.loadFailed}}** | The confirmation did not load | Click **{{ui:common.error.tryAgain}}** |
| **{{ui:admin.externalAiData.saveFailedHeading}}**, with the reason | The confirmation stays as it was | Try again |
| **{{ui:admin.managedAgentsSwitch.loadFailed}}** | The Managed Agents setting did not load | Click **{{ui:common.error.tryAgain}}** |
| **{{ui:admin.managedAgentsSwitch.saveFailedHeading}}**, with the reason | The switch did not change | Try again |
| **{{ui:admin.agentEngines.loadFailed}}** | The engine setting did not load | Click **{{ui:common.error.tryAgain}}** |
| **{{ui:admin.agentEngines.wiringLoadFailed}}** | The checklist did not load | Reload the page |
| **{{ui:admin.agentOversight.loadFailed}}** | The agent oversight switches did not load | Click **{{ui:common.error.tryAgain}}** |
| **{{ui:admin.agentOversight.saveFailedHeading}}**, with the reason | A switch did not change | Try again |

## Related

- [{{ui:agents.memory.title}}](../manage/agent-memory.md), what agents remember between runs.
- [{{ui:admin.nav.modules}}](modules.md), the other switch for what the workspace has.
- [{{ui:admin.security.title}}](security.md), for the workspace's other security settings.
- [{{ui:admin.auditLog}}](audit-log.md), where every change on this page is recorded.
