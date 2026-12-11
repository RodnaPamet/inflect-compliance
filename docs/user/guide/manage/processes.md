---
route: /t/[tenantSlug]/processes
---

# {{ui:automation.documentBar.processes}}

The {{ui:automation.documentBar.processes}} page is a drawing canvas for your business processes. You map a process as steps and connections, and link its steps to the controls, risks and assets they involve. A map can also become an automation workflow, whose steps run as rules when something happens in the workspace. Beside the canvas, three tabs manage and watch those automation rules.

## Where to find it

Open **{{ui:nav.processes}}** under **{{ui:nav.manage}}** in the sidebar. The entry appears only when the process canvas module is on for the workspace. Only an Owner can turn it on, from the modules section of the admin settings. While the module is off, the page reports that it was not found.

On a narrow screen the page lists the process maps but does not show the canvas: {{ui:processes.mobileHint}}

## Who can use it

| Action | Roles |
| --- | --- |
| Open the page, the maps, the rules, the analytics and the monitor | Every role: Owner, Admin, Editor, Reader, Auditor and AI admin |
| Create, edit, save, duplicate and restore maps | Owner, Admin, Editor |
| Delete a map | Owner, Admin |
| Create, edit, enable, disable, reorder and archive automation rules | Owner, Admin |
| Cancel a stuck rule run, and test a rule from **{{ui:processes.tabMonitor}}** | Owner, Admin, Editor |
| Approve or reject a run waiting at a human checkpoint | Owner, Admin |
| Open the agent an Agent step starts, on the canvas | Owner, Admin, AI admin, Auditor |

A role that cannot edit maps sees the canvas read-only: there is no palette, and no **{{ui:automation.documentBar.newProcess}}**, **{{ui:automation.documentBar.duplicate}}** or **{{ui:automation.documentBar.save}}**. **{{ui:automation.documentBar.delete}}** appears only for Owners and Admins.

If your workspace uses custom roles, editing maps also needs your custom role's permission to edit processes, and managing rules also needs permission to manage the workspace.

On an automation workflow, everyone who can edit maps can draw its steps, but only Owners and Admins can change the rules behind them. For anyone else, the rule fields in a step's panel are shown but cannot be changed.

## What it is for

Use the canvas to document how work flows through the business, in a form your auditors can follow, with each step tied to the controls and risks that cover it. Use automation workflows when you want the workspace to act on its own: notify someone, create a task, change a status, call another system or start an agent when an event happens.

## What you see

**The tabs.** **{{ui:processes.tabCanvas}}**, **{{ui:processes.tabRules}}**, **{{ui:processes.tabAnalytics}}** and **{{ui:processes.tabMonitor}}**, and on the right **{{ui:processes.governanceLink}}**, which opens a graph of how the workspace's automation workflows call one another.

**{{ui:processes.tabCanvas}}.** Across the top, the document bar:

- A list to choose which map to work on, and the map's name, which you can edit in place.
- **{{ui:automation.documentBar.newProcess}}** and **{{ui:automation.documentBar.duplicate}}**.
- The map's mode: **{{ui:automation.documentBar.modeProcessMap}}** or **{{ui:automation.documentBar.modeAutomation}}**, with a button to convert it to the other.
- The map's status, **{{ui:automation.documentBar.statusDraft}}**, **{{ui:automation.documentBar.statusActive}}** or **{{ui:automation.documentBar.statusArchived}}**.
- Whether your changes are saved: **{{ui:automation.documentBar.unsaved}}**, **{{ui:automation.documentBar.saving}}**, **{{ui:automation.documentBar.saved}}** or **{{ui:automation.documentBar.saveFailed}}**. Then **{{ui:automation.documentBar.save}}** and **{{ui:automation.documentBar.delete}}**.

When the window is narrow the bar wraps onto a second line, so **{{ui:automation.documentBar.save}}** is always on screen.

On the left, a palette of the kinds of step you can place: process steps, decisions, risks, assets and the rest. In the middle, the canvas, with its own toolbar for selecting, connecting steps with an arrow, and adding notes, text, drawings and frames, and its own undo and redo. On the right, the inspector, which shows the properties of the step or connection you select. A side panel lists the map's saved versions.

**{{ui:processes.tabRules}}.** The workspace's automation rules, with their name, the event that triggers each (**{{ui:processes.rules.triggerNotSet}}** for a rule made on a canvas whose Trigger step has no event yet), the action it takes, its status, when it last fired, how many times it has run, and its priority. Click a rule to open its details. The status filter offers draft, enabled and disabled rules; archived rules are not listed. Above the list, for Owners and Admins, **{{ui:processes.rules.templates}}** and **{{ui:processes.rules.addRule}}**.

**{{ui:processes.tabAnalytics}}.** How the rules have performed: **{{ui:processes.analytics.enabledRules}}**, how many runs, **{{ui:processes.analytics.successRate}}**, **{{ui:processes.analytics.avgDuration}}**, **{{ui:processes.analytics.stuckExecutionBreaches}}** and **{{ui:processes.analytics.errorRate}}**, a chart of runs over time and the rules that fire most.

**{{ui:processes.tabMonitor}}.** **{{ui:processes.monitor.recentActivity}}**, the latest rule runs, and any runs stuck past their time limit. For Owners, Admins and Editors only, **{{ui:automation.manualTrigger.heading}}** below them: pick an enabled rule, then **{{ui:automation.manualTrigger.dryRun}}** checks whether its conditions match the latest event without acting, and **{{ui:automation.manualTrigger.fire}}** runs it again on that event. Each says what happened, including when there was nothing to run.

## What you can do

### Map a process

Click **{{ui:automation.documentBar.newProcess}}** and give the map a name. To add a step, click its kind in the palette, which places it in the middle of the view, or drag it onto the spot you want. While you are inside a group, a new step goes into that group. To connect two steps, pick the arrow in the canvas toolbar and draw from one step to the other. Select a step or a connection to edit its label and details in the inspector, including the controls, risks and assets it is linked to. Press **/** on the canvas for a list of every canvas action, such as arranging or aligning the map, undo and redo, or snapping to the grid.

An agent, or the assistant when you ask it to, can also propose a whole map from a description of the process. Nothing is created until somebody approves the proposal on the [{{ui:agents.proposals.title}}](agent-proposals.md) page, where it is read as a numbered list of steps and arrows with a picture of the map. The approved map then appears here as a new map with the status **{{ui:automation.documentBar.statusDraft}}**, as a process map rather than an automation workflow, with its steps already arranged. Edit it like any other map. The assistant cannot see the maps you already have, so it always proposes a new one.

Notes, text, drawings and frames are kept with the map and come back when you open it again. The canvas has one page, and does not take images, videos or embedded web pages, because the map would not keep them.

Your changes save on their own after a pause, and **{{ui:automation.documentBar.save}}** saves at once. If somebody else saved the map since you opened it, your save is refused with **{{ui:automation.canvas.versionConflictTitle}}**; click **{{ui:automation.canvas.versionConflictReload}}** to load their version. Your unsaved edits are lost on reload, so note anything you need to redo first. If a save is already under way, **{{ui:automation.documentBar.save}}** waits for it and then saves again, so the two never trip over each other. Renaming the map saves it too. Each save keeps a version you can compare against the current map or restore from the version list. Restoring asks first, in a dialog that names the version, and keeps the history: the restored map becomes a new version.

### Turn a map into an automation workflow

Use the mode button to convert the map. The palette then offers automation steps: Trigger, Condition, Action, Agent and SLA gate.

A rule is built from a chain of steps, read along the connections:

- **Each Action or Agent step is one rule.** Saving the map creates it as a draft, named after the step, and it appears on **{{ui:processes.tabRules}}**. Select the step to rename the rule, switch it on or off, and open **{{ui:automation.autoInspector.editAction}}**, which edits what it does in the rule builder.
- **A Trigger step sets the event** of each Action or Agent step it leads to. Connect it to the step, select it, and pick the event. When a rule it sets has a filter for the old event, you are asked first, **{{ui:automation.autoInspector.triggerChangeTitle}}**, because {{ui:automation.autoInspector.triggerChangeFilterRemoved}} Click **{{ui:automation.autoInspector.triggerChangeConfirm}}**, or cancel to keep both.
- **A Condition step sets the filter** of the rule it leads to. Select it and use **{{ui:automation.autoInspector.editConditions}}**.
- **An SLA gate sets the time limit** of the rule it leads to.

A step that leads to nothing says so: connect it to an Action or Agent step first.

To see the agent an Agent step starts, double-click the step, or select it and click **{{ui:automation.autoInspector.openAgentOnCanvas}}**. The agent opens [on the canvas](agent-canvas.md). A role that cannot open the agent register gets neither. Before the step's rule names an agent there is no link, and a double-click says: {{ui:automation.canvas.openAgentFailed}}

An Agent step can start the agent's written behaviour, including a flow drawn for it. In the rule builder, choose the agent, then the option for this agent's profile, which is offered when the approved version may be **{{ui:agents.behaviour.trigger.AUTOMATION}}**. The step always starts the version approved at the moment it fires, so approving a new version on the agent's {{ui:admin.agentDetail.tabBehaviour}} tab moves every step that starts it, with no edit to the rule. If the version in force may not be started by an automation, or no version is approved, the step starts nothing and the refusal names the reason.

A step inside a group belongs to that group's sub-flow. An **{{ui:automation.autoInspector.actionInvokeSubflow}}** action starts the group's highest-priority enabled rule. Moving a step out of the group, or removing the group, takes its rule out of the sub-flow when the map is saved.

Each Action or Agent step shows its rule's state and how many times it has run: **{{ui:automation.stepRuleStatus.draft}}**, **{{ui:automation.stepRuleStatus.draftNeedsSetup}}**, **{{ui:automation.stepRuleStatus.enabled}}** or **{{ui:automation.stepRuleStatus.disabled}}**.

A rule cannot be switched on until it has a trigger event and a complete action. Until then, the step's panel and the rule's details list what is missing.

### Manage rules

On **{{ui:processes.tabRules}}**, Owners and Admins create a rule with **{{ui:processes.rules.addRule}}**, or start from one of the **{{ui:processes.rules.templates}}**. In a rule's details they can switch it on or off, change its priority, edit it, or archive it. A rule made on a canvas shows its map and step, with **{{ui:processes.ruleDetail.openOnCanvas}}**, which opens the map with that step selected. A change the server refuses is undone on screen and the reason is shown. An archived rule leaves the list. Archiving gives you a few seconds to undo it.

### Handle a run that needs a person

A workflow can stop at a human checkpoint and wait. Owners and Admins approve or reject it from the canvas, which uses the same approval as the agent proposals queue. On **{{ui:processes.tabMonitor}}**, Owners, Admins and Editors can cancel a run that is stuck past its time limit.

### Delete a map

Click **{{ui:automation.documentBar.delete}}**. You are asked to type the map's name to confirm, because deleting cannot be undone.

## What happens next

- An active automation workflow's rules run whenever their event happens, and each run shows on **{{ui:processes.tabMonitor}}** and counts on **{{ui:processes.tabAnalytics}}**.
- Creating, saving, restoring and deleting maps are recorded in the workspace's audit log, naming who made them.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| The page was not found | The process canvas module is off | Ask an Owner to turn it on |
| **{{ui:processes.mobileEmpty}}** | The workspace has no process maps | Open the page on a larger screen to create one |
| **{{ui:automation.canvas.versionConflictTitle}}** | Somebody else saved the map after you opened it, so your save was refused | Click **{{ui:automation.canvas.versionConflictReload}}** |
| **{{ui:automation.documentBar.saveFailed}}** | The latest change was not kept. The reason is shown beside it | Click **{{ui:automation.documentBar.save}}** to try again; if it fails again, reload the page to see the map as it is stored |
| **{{ui:automation.documentBar.deleteFailed}}** | The map was not deleted. Only Owners and Admins can delete maps | Ask an Owner or Admin |
| **{{ui:processes.rules.emptyTitle}}** | The workspace has no automation rules | Owners and Admins click **{{ui:processes.rules.addRule}}** |
| **{{ui:processes.rules.loadError}}** | The rules did not load | Reload the page |
| **{{ui:processes.rules.archiveFailed}}** | The rule was not archived | Check your role, then try again |
| **{{ui:processes.analytics.emptyTitle}}** | No rule has run in the period | Nothing, until rules start running |
| **{{ui:processes.monitor.cancelFailed}}** | The run was not cancelled | Check your role, then try again |

## Related

- [{{ui:controls.title}}](../govern/controls.md), [{{ui:risks.title}}](../govern/risks.md) and [{{ui:assets.title}}](../govern/assets.md), the records a process step links to.
- [{{ui:agents.proposals.title}}](agent-proposals.md), the queue a human checkpoint uses.
- [{{ui:audits.crumb.businessContinuity}}](../comply/business-continuity.md), where a business impact analysis can be attached to a process step.
