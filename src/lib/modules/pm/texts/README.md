# The other texts of the PM module that a model reads

One directory per text, with its evaluation set and, once a model has answered it, the record.
The text itself stays where it is used; its set carries its hash. The rules are in
`docs/agent-skill-standard.md`, "A module's other texts".

| Text | Where it stands | Record |
|---|---|---|
| `pm-agent-project-status` | `../agent-templates.ts` | of 27 December 2026, every case passed |
| `pm-agent-overdue-review` | `../agent-templates.ts` | of 27 December 2026, every case passed |
| `pm-agent-planner` | `../agent-templates.ts` | of 27 December 2026, every case passed |
| `pm-agent-question-answering` | `../agent-templates.ts` | of 27 December 2026, every case passed |
| `pm-assistant-rules` | `../assistant.ts` | none yet; in use before the gate, so open on the list in `../../model-texts.ts` |
| `pm-handed-over-run` | `src/lib/pm/delegate/run-text.ts` | none yet; the same |

A changed text fails its test, which prints the new hash. Read the cases again before writing it
in: a case may rest on the words that changed. Then record it anew.
