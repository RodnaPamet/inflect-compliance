# Agent skills of the PM module

One directory per skill, named `pm-<name>`, with its `SKILL.md`, its evaluation set and the
record of a model's answers. The rules are in `docs/agent-skill-standard.md`, "A module's
skills".

| Skill | What it teaches | What stands behind it | Record |
|---|---|---|---|
| `pm-project-planning` | Breaking a brief into one plan of a project, and asking when the brief says too little | `pm_propose_plan` | none yet, so the tool is closed everywhere |
| `pm-question-answering` | Drafting an answer to a question from the workspace's own texts, and saying when there is no source | `pm_propose_answer` | none yet, so the tool is closed everywhere |
| `pm-schedule-change` | Turning what somebody asks about dates into what has to hold for which work items, and leaving every new date to the schedule engine | `pm_propose_schedule_change` | none yet, so the tool is closed everywhere |
