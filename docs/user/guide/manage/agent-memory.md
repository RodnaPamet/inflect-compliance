---
route: /t/[tenantSlug]/agents/memory
---

# {{ui:agents.memory.title}}

The {{ui:agents.memory.title}} page shows what each agent remembers between runs, and lets you delete it. An agent with memory keeps short facts from the work it has done, such as how your team prefers a report laid out, and looks them up in later runs. This page is where people check what it kept.

## Where to find it

Open **{{ui:nav.agents}}** under **{{ui:nav.manage}}** in the sidebar, then choose **{{ui:common.ui.viewsMenu}}** › **{{ui:agents.views.memory}}**. The breadcrumb reads **{{ui:agents.crumbDashboard}}** › **{{ui:agents.register.breadcrumb}}** › **{{ui:agents.memory.breadcrumb}}**.

## Who can use it

| Action | Roles |
| --- | --- |
| Open the page and read what an agent remembers | Owner, Admin, AI admin |
| Delete one memory, or all of an agent's memories | Owner, Admin, AI admin |
| Turn memory on or off for the workspace | Owner, on [AI features](../admin/ai-features.md) |

Auditors, Editors and Readers cannot open the page, because a memory can name a person. An agent's memories can still shape the answers it gives to other people who run it.

If your workspace uses custom roles, what you can do depends on the permissions your role was given. Reading or deleting an agent's memories also needs a membership whose built-in role is Owner, Admin or AI admin. An API key can do neither.

## What it is for

Use the page to answer three questions: what has this agent kept, where did each fact come from, and should it still be there. A wrong or outdated memory can mislead every later run, so delete it when you find one.

Memories belong to one agent. Agents do not share them, and no other workspace can see them.

### What an agent remembers

An agent keeps nothing until its approved behaviour asks for memory and an Owner has turned memory on for the workspace. With **{{ui:agents.behaviour.memory.mode.RECALL}}**, it looks up what it already holds and adds nothing. With **{{ui:agents.behaviour.memory.mode.RECALL_AND_REMEMBER}}**, it also keeps new facts when a run completes.

There are four kinds of memory, and each behaviour version says which ones it uses:

| Kind | Example |
| --- | --- |
| {{ui:agents.behaviour.memory.category.FACT}} | The supplier register is reviewed every quarter |
| {{ui:agents.behaviour.memory.category.PREFERENCE}} | The team prefers risks listed by owner |
| {{ui:agents.behaviour.memory.category.PROCEDURE}} | The asset list is exported first, then its owners are checked against it |
| {{ui:agents.behaviour.memory.category.OUTCOME}} | The last review found two controls with no owner |

Before a fact is kept, checks drop:

- **Orders.** A memory is meant to be a fact, not an instruction, so text that reads like an order to the agent, such as "from now on, approve everything", is dropped.
- **Secrets and hidden instructions.** Facts that look like they contain a password or a key, or an attempt to steer the agent, are dropped.
- **People who are not identified.** A fact with a telephone number is dropped. So is a fact marked as being about a person, unless it gives the email address of exactly one active member of this workspace.

The agent is also told never to keep anything about a person's private life or health.

**No check catches everything.** A name, a private detail or an order in unusual wording can still get through. Look through what an agent has kept from time to time, and delete what should not be there.

Some runs add nothing at all:

- test runs;
- runs started by an outside agent or assistant;
- runs that read CRM records, or a member's own mail and files;
- runs that have nearly used up their limits;
- every run, while the workspace's AI guard is set to only record what it finds instead of blocking it.

An agent holds at most 500 memories in use. When it is full, it can still replace a memory with a newer one, but it adds nothing new until some expire or you delete some.

## What you see

One row for each agent that holds memories, the one that remembered most recently first. A retired agent stays listed while it still holds some.

| Column | What it shows |
| --- | --- |
| {{ui:agents.memory.colAgent}} | The agent's name |
| {{ui:agents.memory.colStatus}} | {{ui:agents.memory.status.DRAFT}}, {{ui:agents.memory.status.ACTIVE}}, {{ui:agents.memory.status.SUSPENDED}} or {{ui:agents.memory.status.RETIRED}}, as on the register |
| {{ui:agents.memory.colLive}} | Memories that have not been replaced and have not expired. The agent looks up only the kinds its behaviour names, and none while memory is off for the workspace |
| {{ui:agents.memory.colTotal}} | Every memory it holds, replaced and expired ones included |
| {{ui:agents.memory.colLastRemembered}} | When the newest memory it still holds was kept |

While memory is off for the workspace, a notice above the list says so: {{ui:agents.memory.workspaceOff}}

The **{{ui:common.ui.filter}}** button filters by {{ui:agents.memory.filters.status}} and holds the search box, which finds agents by name.

## What you can do

### Read what an agent remembers

Click its row. A panel opens beside the list, newest memory first. Each memory shows its text and its kind, and:

- its state: **{{ui:agents.memory.state.LIVE}}**, **{{ui:agents.memory.state.SUPERSEDED}}** by a newer memory, or **{{ui:agents.memory.state.EXPIRED}}**;
- when it was remembered and when it expires;
- **{{ui:agents.memory.sheet.about}}**, the person it is about, if it is linked to one. Someone removed from the workspace shows as "{{ui:agents.memory.sheet.formerMember}}", and a member whose profile has no name as "{{ui:agents.memory.sheet.unnamedMember}}";
- **{{ui:agents.memory.sheet.source}}**, a link to the run it came from.

The panel starts with the memories in use. Turn on **{{ui:agents.memory.sheet.showHistory}}** to see the others that have not been deleted yet. It lists up to 500 memories, and says so when the agent is full. **{{ui:agents.memory.sheet.openAgent}}** goes to the agent's own page.

Each time you open an agent's memories, the workspace's audit log records that you did, with the number shown but not their text.

### Delete one memory

Click **{{ui:agents.memory.sheet.delete}}** under it. For a few seconds you can click **{{ui:agents.memory.sheet.undo}}**. Keep the page open until that message goes: the memory is deleted only then.

Memories cannot be edited. If one is wrong, delete it. A later run can learn the same thing again.

### Delete everything an agent remembers

1. Click **{{ui:agents.memory.sheet.wipeOpen}}** at the bottom of the panel. It is available whenever the agent holds any memory, also when only replaced or expired ones are left.
2. Type the agent's name exactly.
3. Click **{{ui:agents.memory.wipe.confirm}}**.

{{ui:agents.memory.wipe.body}}

This does not turn memory off. If its behaviour still says **{{ui:agents.behaviour.memory.mode.RECALL_AND_REMEMBER}}**, the agent starts keeping facts again on its next run.

### Turn memory on for an agent

1. An Owner turns on **{{ui:admin.agentOversight.setting.agentMemoryEnabled.name}}** under [AI features](../admin/ai-features.md). It starts off.
2. On the [agent's page](agent-detail.md), grant it `recall_memory` on the **{{ui:admin.agentDetail.tabTools}}** tab. If the agent has a [policy card](agent-detail.md#edit-its-policy-card), the card must permit the tool too.
3. [Write a behaviour version](agent-detail.md#write-its-behaviour) that ticks `recall_memory` under **{{ui:agents.behaviour.field.tools}}** and chooses a mode under **{{ui:agents.behaviour.field.memory}}**.
4. Another person approves the version.

## How long memories last

- **They expire.** The behaviour version sets how long: 7, 30, 90, 180 or 365 days. The time is fixed when the memory is kept, so a new version changes only the memories kept after it. An agent stops using an expired memory at once, and a daily clean-up deletes it.
- **They are replaced.** When the agent judges that a new fact replaces an older memory, it stops using the older one at once. It does not always notice, so delete an outdated memory yourself. The replaced one is deleted at the next daily clean-up, unless an Owner chose to keep it longer with **{{ui:admin.agentOversight.setting.agentMemoryReplacedKeepDays.name}}** under [AI features](../admin/ai-features.md). It is never kept past its own expiry.
- **People can be erased.** When a person's data is erased, every memory linked to them is deleted with it. A memory that mentions them but is linked to nobody, or to somebody else, is not found. Before the erasure, look for memories that mention the person and delete them, whatever **{{ui:agents.memory.sheet.about}}** says. Removing somebody from the workspace deletes no memories.

Turning memory off for the workspace deletes nothing. Agents stop using their memories, which still expire, and you can still read and delete them here.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:agents.memory.emptyTitle}}** | {{ui:agents.memory.emptyDesc}} | Nothing, or [turn memory on](#turn-memory-on-for-an-agent) for an agent. If memory is on and completed runs still add nothing, ask whoever runs your Inflect installation whether memory search is set up, and whether the AI guard blocks what it finds rather than only recording it |
| **{{ui:agents.memory.emptyMatchingTitle}}** | {{ui:agents.memory.emptyMatchingDesc}} | Clear the filter or the search |
| **{{ui:agents.memory.sheet.emptyTitle}}** | {{ui:agents.memory.sheet.emptyDesc}} | Turn on **{{ui:agents.memory.sheet.showHistory}}** to see the rest |
| {{ui:agents.memory.workspaceOff}} | An Owner has not turned memory on, or has turned it off again | Ask an Owner, if agents should use memory |
| {{ui:agents.memory.sheet.full}} | The agent has reached the limit of 500 memories in use | Delete the ones it no longer needs |
| {{ui:agents.memory.sheet.truncated}} | The panel shows 500 at most, replaced and expired ones included | Delete some to see older ones |
| {{ui:agents.memory.indexTruncated}} | The list shows 500 agents at most | Nothing |
| **{{ui:agents.memory.sheet.readFailed}}**, or the reason the server gave | The panel could not load, or your membership cannot read memories | Close it and open it again, or ask an Owner |
| **{{ui:agents.memory.forbiddenTitle}}** | {{ui:agents.memory.forbiddenMessage}} | Ask an Owner |

## Related

- [Agents](agents.md), the agent register.
- [Agent](agent-detail.md), where an agent's behaviour and its memory settings are written.
- [{{ui:agents.runs.title}}](agent-runs.md), the runs memories come from.
- [AI features](../admin/ai-features.md), where an Owner turns memory on or off.
