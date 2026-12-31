---
route: /t/[tenantSlug]/agents/ask
---

# {{ui:agents.ask.title}}

On the {{ui:agents.ask.title}} page you type a question in plain words, and an AI agent answers it from this workspace's own records. The page lists every record lookup the agent made, so you can see what the answer is based on.

## Where to find it

The page is not in the sidebar. Open it from the [agent runs](../manage/agent-runs.md) page, where the ad-hoc question links to it, or go to `/t/<workspace>/agents/ask` in your browser. For a question while you work, use the assistant's window, which opens on every page:

- **On a computer**, click the round button at the bottom right.
- **On a phone**, tap **{{ui:assistant.topBarLabel}}** in the bar at the top. On a very narrow screen only its icon is shown.

Above the text box, **{{ui:assistant.agent.label}}** lists who can answer: the assistant, and the workspace's agents that take questions. Choose one, type your question, and the answer appears in the same window. You can close the window while an agent works; the answer is there when you open it again. The list is not shown when the workspace has no such agent.

To tell the assistant how to answer you every time, or see what it remembers about you, open [{{ui:assistant.mine.title}}](../account/my-assistant.md) from the link at the top of its window.

### {{ui:modules.names.CRM}} and {{ui:modules.names.ERP}} in the assistant's window

If your workspace has these modules, the assistant answers about part of them too. Open the page your question is about first, because it takes "this" from there.

- **{{ui:modules.names.CRM}}**: deals and the sales figures, for example "Which deals are expected to close this month?" or "How much do customers still owe us?". It also finds your customers, contacts and orders: "How many customers do we have?", "What is Maria's telephone number?" or "Which orders are delivered in part?". You see only what you can open in {{ui:modules.names.CRM}} yourself. Amounts stay in their own currency. The names of customers and contacts under an answer open them.
  - **Telephone numbers and e-mail addresses** appear on a card under the answer. Your browser reads them from Inflect; they are never sent to the AI.
- **{{ui:modules.names.ERP}}**: bank transactions that still need a match, and what each may have paid. It is there only for people an Owner gave access to the bank. Ask from the bank pages, because the assistant needs to know which book you mean. What it suggests is not a match until people decide it.

It cannot read leads, notes, mail, stock, the ledger or payroll. Ask about one of these and it says so.

### Charts and files in the assistant's window

Ask the assistant for a chart or a file in your own words, for example "Show our risks by status as a chart" or "Give me the overdue tasks in Excel".

- **A chart** appears under the answer. Inflect counts it from the records the assistant has just read; the AI only chooses what to show. The line under it says how many records were counted.
- **A file** appears with two buttons, **{{ui:assistant.attachment.excel}}** and **{{ui:assistant.attachment.csv}}**. It holds at most 1,000 rows.
- If you see **{{ui:assistant.attachment.partial}}**, the assistant read only part of a long list. Ask for something narrower, or use the export on the list's own page.

Charts and files are gone when you reload the page, so download what you need. Where your workspace has saved chats, they stay with the chat on [{{ui:assistant.mine.title}}](../account/my-assistant.md). Only the assistant makes them, not an agent you choose from the list.

## Who can use it

| Action | Roles |
| --- | --- |
| Open the page and ask a question | Owner, Admin, Editor, Reader, Auditor and AI admin |
| Read an answer | Only the person who asked |
| Choose which agent answers | Owner, Admin, AI admin, on the agent's page in the [agent register](../manage/agents.md) |

The page and its answers need read access to the workspace's controls, which every built-in role has. If your workspace uses custom roles, the page follows your custom role's own permission to read controls; without it, the page reads **{{ui:agents.ask.accessTitle}}**.

On this page, questions are answered by the one agent the workspace has chosen for it. Until one is chosen, every question is refused with a message that says so.

In the assistant's window you choose the agent yourself. It lists every active agent whose approved behaviour allows **{{ui:agents.behaviour.trigger.ASK}}**. That is a setting on the agent's page in the [agent register](../manage/agents.md), and a second person approves it. It also lists the agent chosen for this page.

The agent reads as you. It can reach only records you could open yourself, and it can only read: it cannot change, create or propose anything.

## What it is for

Use it for questions that would otherwise take several pages to answer, such as which controls have no evidence this quarter, or which risks are past their review date. Check the answer against the records it lists before you rely on it.

## What you see

**The question box.** It reads **{{ui:agents.ask.inputLabel}}**, with an example question until you type. Under it, a counter shows how many characters you have used. A question can be up to 2,000 characters.

**The answer.** After you ask, the page shows one of these:

- **{{ui:agents.ask.answerHeading}}**, with the agent's answer as plain text.
- **{{ui:agents.ask.noAnswerTitle}}**, when the agent finished without writing one.
- **{{ui:agents.ask.emptyCatalogueTitle}}**, when the agent was given no tools to read records with. Nothing it could say would be based on your records, so the page shows no answer.

**{{ui:agents.ask.callsHeading}}.** Below the answer, always open: every lookup the agent made, in order. Each row shows its number, the name of the tool the agent used, and its outcome, such as {{ui:agents.runs.detail.stepStatus.DONE}} or {{ui:agents.runs.detail.stepStatus.FAILED}}. A refused lookup also shows the code of the reason it was refused, and a lookup the workspace's AI safeguards flagged or quarantined shows their verdict. When the agent looked nothing up, the list reads **{{ui:agents.ask.noCalls}}**

**The run's details.** At the bottom:

| Detail | What it shows |
| --- | --- |
| {{ui:agents.ask.model}} | The AI model that answered, or **{{ui:agents.ask.noModel}}** when no model was used |
| {{ui:agents.ask.tokens}} | How much model capacity the answer used |
| {{ui:agents.ask.status}} | How the run ended, such as {{ui:agents.runs.status.COMPLETED}} or {{ui:agents.runs.status.FAILED}} |

## What you can do

### Ask a question

Type your question and click **{{ui:agents.ask.ask}}**. The button reads **{{ui:agents.ask.asking}}** while the agent works, the box is locked, and the page shows **{{ui:agents.ask.runningTitle}}** until the answer arrives.

The page waits about two minutes. If the agent has not finished by then, or the page loses its connection while it waits, it stops waiting, says so, and offers **{{ui:agents.ask.checkAgain}}**, which looks at the same question's run again. It keeps that offer until you ask another question or leave the page.

You can ask up to 20 questions an hour. Each question starts fresh: the agent does not see your earlier questions, and the page keeps no history of them. Leaving the page drops the answer on screen.

## What happens next

- Each question is a run of the workspace's chosen agent, and it appears on the [agent runs](../manage/agent-runs.md) page, which Owners, Admins, AI admins and Auditors can open.
- The tokens it used count towards the agent's monthly budget.
- Nothing in the workspace changes. The agent only reads.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:agents.ask.accessTitle}}** | Your role cannot read controls | Ask an Owner or Admin for access |
| **{{ui:agents.ask.refusedBadge}}**, with a reason | The question was not run. The reason says why: for example, the question was empty or too long, no agent has been chosen to answer questions, or that agent has been stopped | For a question problem, change the question and ask again. For anything about the agent, ask an Owner, Admin or AI admin |
| **{{ui:agents.ask.refusedBadge}}** and **{{ui:agents.ask.refusedUnknown}}** | The question was refused without a reason | Try again; if it keeps happening, ask an Owner or Admin |
| The counter turns red, with a message that the question is too long | The question is over 2,000 characters, and **{{ui:agents.ask.ask}}** stays unavailable | Shorten it |
| **{{ui:agents.ask.networkError}}** | Your question never reached Inflect, so no run started | Check your connection and ask again |
| **{{ui:agents.ask.timedOut}}** | The page stopped waiting after about two minutes, or lost its connection while waiting. The run may still finish | Click **{{ui:agents.ask.checkAgain}}** after a moment |
| **{{ui:agents.ask.noAnswerTitle}}** | The agent finished without an answer | Read the lookups it made, then rephrase and ask again |
| **{{ui:agents.ask.emptyCatalogueTitle}}** | The agent has no tools to read records with | Ask an Owner, Admin or AI admin to give it tools |

## Related

- [{{ui:agents.register.title}}](../manage/agents.md), where the workspace's agents are registered.
- [{{ui:controls.title}}](../govern/controls.md), [{{ui:risks.title}}](../govern/risks.md) and [{{ui:evidence.title}}](evidence.md), the records most questions are about.
