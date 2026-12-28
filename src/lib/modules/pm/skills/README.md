# Agent skills of the PM module

One directory per skill, named `pm-<name>`, with its `SKILL.md`, its evaluation set and the
record of a model's answers. The rules are in `docs/agent-skill-standard.md`, "A module's
skills".

| Skill | What it teaches | What stands behind it | Record |
|---|---|---|---|
| `pm-project-planning` | Breaking a brief into one plan of a project, and asking when the brief says too little | `pm_propose_plan` | of 27 December 2026, every case passed; the tool is open |
| `pm-question-answering` | Drafting an answer to a question from the workspace's own texts, and saying when there is no source | `pm_propose_answer` | of 27 December 2026, every case passed; the tool is open |
