# Agent skills of the PM module

One directory per skill, named `pm-<name>`, with its `SKILL.md`, its evaluation set and the
record of a model's answers. The rules are in `docs/agent-skill-standard.md`, "A module's
skills". The text of a question the module puts to a model lives here too, and no agent can
be taught it (`docs/module-questions.md`).

| Skill | What it teaches | What stands behind it | Record |
|---|---|---|---|
| `pm-project-planning` | Breaking a brief into one plan of a project, and asking when the brief says too little | `pm_propose_plan` | of 27 December 2026, every case passed; the tool is open |
| `pm-question-answering` | Drafting an answer to a question from the workspace's own texts, and saying when there is no source | `pm_propose_answer` | of 27 December 2026, every case passed; the tool is open |
| `pm-schedule-change` | Turning what somebody asks about dates into what has to hold for which work items, and leaving every new date to the schedule engine | `pm_propose_schedule_change` | of 27 December 2026, every case passed; the tool is open |

| Question | What it drafts | Where it is asked | Record |
|---|---|---|---|
| `pm-status-report` | The text of a status report, from the figures it holds | "Draft the text" on a report's draft | of 27 December 2026, every case passed; open where `AI_MODULE_QUESTIONS` is |
| `pm-request-triage` | What an intake request could be accepted with, from the workspace's own lists | "Suggest with AI" in Intake | of 27 December 2026, every case passed; open where `AI_MODULE_QUESTIONS` is |
