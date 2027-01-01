---
route: /t/[tenantSlug]/frameworks/[frameworkKey]
---

# A framework

A framework's page shows one framework, such as ISO 27001 or NIS2, as your workspace has it: its requirements, the packs you have installed from it, how much of it your controls cover, and the order its requirements are listed in.

## Where to find it

Open the [{{ui:frameworks.list.heading}}](frameworks.md) page, which explains where to find it, and click a framework. The breadcrumb reads **{{ui:frameworks.crumb.dashboard}}** › **{{ui:frameworks.crumb.frameworks}}** › the framework's name. Arrows beside the title step to the previous or next framework.

## Who can use it

| Action | Roles |
| --- | --- |
| View the requirements, packs and coverage | Every role: Owner, Admin, Editor, Reader, Auditor and AI admin |
| Browse the framework's control templates | Every role |
| Install a pack, remove a pack, reorder requirements | Owner, Admin |
| See the evidence gaps, when your workspace has turned them on | Owner, Admin |

## What it is for

See how far your workspace is towards meeting a framework: which of its requirements have a control behind them and which are still gaps. A pack is a ready-made set of controls for the framework. Installing one creates those controls in your workspace and maps them to the requirements.

## What you see

**The header.** The framework's name, its **{{ui:frameworks.detail.version}}** and its **{{ui:frameworks.detail.kind}}**, and a short description. On the right: for ISO 27001, **{{ui:frameworks.detail.clauseTracker}}**, which opens the [clause tracker](clauses.md),; then **{{ui:frameworks.detail.browseTemplates}}**, **{{ui:frameworks.detail.compareRequirements}}**, which opens the [{{ui:frameworks.diff.heading}}](framework-diff.md) page, and, for Owners and Admins, **{{ui:frameworks.detail.installPack}}**.

**The tabs.**

| Tab | What it holds |
| --- | --- |
| **{{ui:frameworks.detail.reqTab}}** | Every requirement, grouped into sections. Select one to see the controls mapped to it |
| **{{ui:frameworks.detail.packsTab}}** | The packs available for the framework, and which you have chosen |
| **{{ui:frameworks.detail.coverageTab}}** | How many requirements have a control mapped to them, overall and by section, and which do not |
| **{{ui:frameworks.detail.builderTab}}** | The order of sections and requirements, which Owners and Admins can change |

**The coverage.** Three cards: **{{ui:frameworks.detail.totalRequirements}}**, **{{ui:frameworks.detail.mapped}}** and **{{ui:frameworks.detail.unmapped}}**, and a fourth, **{{ui:frameworks.detail.outOfScope}}**, when some requirements belong to packs you did not choose. Then **{{ui:frameworks.detail.overallCoverage}}** as a percentage, **{{ui:frameworks.detail.coverageBySection}}**, and the list of requirements with no control. Below them, **{{ui:frameworks.detail.inherited.heading}}**: {{ui:frameworks.detail.inherited.description}} Then **{{ui:frameworks.detail.compare.heading}}**: {{ui:frameworks.detail.compare.description}}

**NIS2 and its mappings.** The mappings between NIS2 and other frameworks are written for twelve topics, such as incident reporting, and not for single articles. Under **{{ui:frameworks.detail.inherited.heading}}**, a control you link to an article counts towards what its topic is mapped to, and a framework mapped to a topic reaches the articles under it. The line then names the topic, and under it the articles your controls are linked to. Some articles are only one part of their topic, for example one paragraph of Article 23. They say less, so more of what they reach is marked as needing review. A control on one article is never counted for another article. The percentage above is not changed by any of this: it counts only the requirements that have a control of their own.

**Evidence gaps in the next 30 days.** On the Coverage tab, for Owners and Admins, once the workspace turns on **{{ui:admin.security.evidenceGapPanel.title}}** on the [{{ui:admin.security.title}}](../admin/security.md) page. It is off by default. It looks 30 days ahead and shows two lists:

- The controls that hold current, approved evidence today and will hold none in 30 days, because the evidence expires or passes its retention date and is archived. For each you see the evidence, which you can open, and its date, and the requirements of this framework the control reaches, by a direct link or through a mapping from another framework.
- Under **Needs re-review**, the controls whose remaining evidence passes its review date within the 30 days. From then on it no longer counts as current, unless a new scan refreshes it first. Evidence that a scan keeps up to date always has a review date within the month, so its controls stay on this list while everything is working. Look there for scans that have stopped.

The requirements most at risk come first: those where no other linked control keeps its evidence and none rests on evidence due for review by then, marked **{{ui:frameworks.detail.evidenceGap.impactFull}}**. Then those that other linked controls still support, or hold only until a review, with how many. Then those reached only through a mapping. Within each, whatever runs out soonest comes first: a control runs out when the last of its evidence stops counting. When evidence passes its review date before it expires or is archived, both dates are shown, the review date first. A requirement with a control of its own that keeps its evidence is not listed as reached through a mapping. The panel names one way each requirement is reached, next to its title. A control that comes through a different mapping says so beside its own name.

A control marked not applicable to this framework is left out of both lists, and so are requirements of packs you did not choose. The panel says when it was worked out, and it is worked out again each time you come back to the page. The panel is a warning, not coverage: nothing it says changes the figures on this page.

**{{ui:frameworks.detail.history.heading}}.** On the Coverage tab, for everyone who can see the framework, once the workspace turns on **{{ui:admin.security.coverageHistory.title}}** on the [{{ui:admin.security.title}}](../admin/security.md) page. It is off by default. You choose two days, and it shows how the framework stood at the end of each: how many requirements had a control of their own, how many had a control with current, approved evidence, and how many were reached only through a mapping. Each is out of all the requirements. Today counts up to now.

Below the figures is what changed for each requirement: controls linked, unlinked or deleted, controls marked applicable or not applicable, evidence that expired or was archived, deleted, unlinked or sent back for review, and mappings from other frameworks that became stronger or weaker. Requirements that stand worse come first. A link removed and put back between the two days is not a change.

Three things to know when you read it. Days are in UTC. Both days are counted over the requirements the framework has today and the packs you use today, so a new version of the framework does not move the figures by itself. And the record starts on the day shown on the panel: earlier days cannot be shown, because links were not kept before then.

**{{ui:frameworks.detail.isoEstimate.heading}}.** On ISO 27001's Coverage tab only, below the inherited coverage. For SOC 2 and NIS2, whichever your workspace does not use yet, it estimates how far your ISO 27001 controls already go, by the standard guidance that relates Annex A controls to SOC 2 criteria and NIS2 areas. Each framework shows how many of its criteria relate to one of your controls and the estimated implementation across those criteria. Open the list of criteria under each framework to see each criterion's estimate, how many related controls are implemented and how many carry evidence. A criterion that relates to none of your controls says so, and is left out of the estimate. These are estimates, not coverage: once you install SOC 2 or NIS2 and map controls to it, its own page shows its real coverage and it leaves this panel. When your workspace uses both, the panel does not appear.

## What you can do

### Compare two days

On **{{ui:frameworks.detail.coverageTab}}**, under **{{ui:frameworks.detail.history.heading}}**, choose the **{{ui:frameworks.detail.history.from}}**. The **{{ui:frameworks.detail.history.to}}** starts as today. Click a control or an evidence item in the list to open it. One that was deleted since has no name and no link. If your role does not show controls or evidence, the panel says so instead of naming them.

### Find a requirement

On **{{ui:frameworks.detail.reqTab}}**, search by code or wording, or open a section. Selecting a requirement shows the controls mapped to it, or says no control is mapped yet.

### See where a requirement leads

On **{{ui:frameworks.detail.reqTab}}**, select a requirement and click **{{ui:panels.framework.traceability}}**. A panel lists the requirements in other frameworks it maps to, what this requirement does for each (**{{ui:frameworks.detail.trace.strength.SUPERSET}}**, for example), whether the mapping is direct or goes through others, and the controls you hold on each. A mapping is a starting point, not coverage. When no mapping leads anywhere, the panel says **{{ui:frameworks.detail.trace.emptyTitle}}**.

The mappings are followed at most three steps from the requirement. When at least one continues past that, the panel says so: more mappings may exist beyond what it lists.

### Compare with another framework

On **{{ui:frameworks.detail.coverageTab}}**, under **{{ui:frameworks.detail.compare.heading}}**, choose a framework. You see each of its requirements and whether this framework's mappings reach it: **{{ui:frameworks.detail.compare.status.COVERED}}**, **{{ui:frameworks.detail.compare.status.PARTIALLY_COVERED}}**, **{{ui:frameworks.detail.compare.status.REVIEW_NEEDED}}** or **{{ui:frameworks.detail.compare.status.NOT_COVERED}}**. The ones not reached are what that framework adds. Each row names the requirement here that reaches it, how many mappings that took, and the controls you already hold on it. A route through two or more overlaps reads **{{ui:frameworks.detail.compare.status.REVIEW_NEEDED}}**: two requirements that each overlap a third need not overlap each other. Nothing here changes this framework's coverage.

As on the traceability panel, mappings are followed at most three steps, and the panel says so when one continues past that: a requirement shown as not reached may still be reached further on. When either framework has no requirements to compare, it says **{{ui:frameworks.detail.compare.emptyTitle}}**.

### Act on an evidence gap

Open the control from the panel, add new evidence and have it approved before the date shown. For a control on the **Needs re-review** list whose evidence comes from a scan, check that the scan still runs. The control leaves the list once it holds approved evidence that lasts past the 30 days.

Approving the same evidence again does not take a control off the **Needs re-review** list. Approved evidence cannot be sent for review before its review date, and approving it after that date leaves the date as it was, so it needs review again the next day.

### Install a pack

Click **{{ui:frameworks.detail.installPack}}**, in the header for the framework or on a pack's card. You see what the pack adds before anything is created. See [Add a framework](../../how-to/get-started/add-a-framework.md).

### Take a pack out of scope

When you have chosen more than one pack, **{{ui:frameworks.detail.removePack}}** on a pack's card takes it out of scope. Its controls stay in your workspace; only its requirements stop counting towards coverage. You have a few seconds to click **{{ui:frameworks.detail.undo}}**. The last chosen pack cannot be removed: {{ui:frameworks.detail.packRemoveLast}} To put a pack back in scope, click **{{ui:frameworks.detail.installPack}}**, tick it, and install: when it adds no controls, the install button offers to add the pack to scope.

### Change the order of requirements

On **{{ui:frameworks.detail.builderTab}}**, drag sections and requirements into the order you want, and save. A requirement moves only within its own section, because its section comes from the framework; dropping it on another section leaves it where it was. The order applies to this workspace only.

## What happens next

- Installing a pack creates its controls on the controls list, mapped to the framework's requirements, and raises the coverage here.
- A control you map to a requirement from the control's own page counts on this page's coverage straight away. A control in the trash is not shown against any requirement and does not count.
- A requirement whose only controls are out of scope shows under **{{ui:frameworks.detail.outOfScope}}** rather than as a gap.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:frameworks.detail.notFound}}** | The framework does not exist, or is not available to the workspace | Go back to **{{ui:nav.frameworks}}** |
| **{{ui:frameworks.detail.loadFailed}}** | The page could not load | Reload the page |
| **{{ui:frameworks.detail.packsEmpty}}** | The framework has no packs | Nothing to do |
| **{{ui:frameworks.detail.treeLoadFailed}}**, **{{ui:frameworks.detail.packsLoadFailed}}** or **{{ui:frameworks.detail.coverageLoadFailed}}** | That part of the page could not load | Click **{{ui:frameworks.detail.retry}}** |
| **{{ui:frameworks.detail.reorderRestricted}}** | You are not an Owner or Admin | Ask one to change the order |
| **{{ui:frameworks.detail.reorderFailed}}** | The new order was not saved | Try again |
| **{{ui:frameworks.detail.packRemoveFailed}}** | The pack is still in scope | Reload the page and try again |
| **{{ui:frameworks.detail.inherited.emptyTitle}}** | No framework you hold controls on is mapped to this one | Nothing to do |
| **{{ui:frameworks.detail.inherited.errorTitle}}** | The inherited coverage could not load | Click **{{ui:frameworks.detail.inherited.retry}}** |
| **{{ui:frameworks.detail.trace.emptyTitle}}** | No mapping leads from the requirement to another framework | Nothing to do |
| **{{ui:frameworks.detail.compare.emptyTitle}}** | One of the two frameworks has no requirements to compare | Choose another framework |
| **{{ui:frameworks.detail.compare.errorList}}** | The list of frameworks to choose from could not load | Click **{{ui:frameworks.detail.mappingDepth.retry}}** |
| **{{ui:frameworks.detail.compare.sameFramework}}** | The chosen framework is this one under another name | Choose another framework |
| **{{ui:frameworks.detail.mappingDepth.errorLoad}}** | The traceability or the comparison could not load | Click **{{ui:frameworks.detail.mappingDepth.retry}}** |
| **{{ui:frameworks.detail.evidenceGap.notAssessedTitle}}**, under Evidence gaps, saying that nothing holds current, approved evidence | No applicable control on this framework, or nobody in the workspace, has evidence that could run out. It does not mean there is no gap | Add evidence to your controls and have it approved |
| **{{ui:frameworks.detail.evidenceGap.notAssessedTitle}}**, under Evidence gaps, naming a limit | There is more to read than the panel reads at once, so it gives no answer rather than part of one | Ask whoever runs Inflect for you |
| No Evidence gaps panel | It is turned off, you are not an Owner or Admin, or it could not load | Check **{{ui:admin.security.evidenceGapPanel.title}}** on the [{{ui:admin.security.title}}](../admin/security.md) page, then reload |
| **{{ui:frameworks.detail.history.notAssessed}}**, beside a day under {{ui:frameworks.detail.history.heading}} | On that day no control in the workspace reached this framework. It does not mean the coverage was nought | Choose another day |
| **{{ui:frameworks.detail.history.nothingYetTitle}}** | The record began today | Come back tomorrow |
| No {{ui:frameworks.detail.history.heading}} panel | It is turned off, or it could not load | Check **{{ui:admin.security.coverageHistory.title}}** on the [{{ui:admin.security.title}}](../admin/security.md) page, then reload |
| **{{ui:frameworks.detail.isoEstimate.errorTitle}}** | The SOC 2 and NIS2 estimate could not load | Click **{{ui:frameworks.detail.isoEstimate.retry}}** |

## Related

- [{{ui:frameworks.list.heading}}](frameworks.md), every framework available to the workspace.
- [A control](control-detail.md), where a control is mapped to requirements.
- [Add a framework](../../how-to/get-started/add-a-framework.md).
