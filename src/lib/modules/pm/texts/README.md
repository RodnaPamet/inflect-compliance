# The other texts of the PM module that a model reads

One directory per text, with its evaluation set and, once a model has answered it, the record.
The text itself stays where it is used; its set carries its hash. The rules are in
`docs/agent-skill-standard.md`, "A module's other texts".

| Text | Where it stands | Record |
|---|---|---|
| `pm-agent-project-status` | `../agent-templates.ts` | none yet; in use before the gate, so open on the list in `../../model-texts.ts` |
| `pm-agent-overdue-review` | `../agent-templates.ts` | none yet; the same |
| `pm-agent-planner` | `../agent-templates.ts` | none yet, so the template is closed, as its skill is |
| `pm-agent-question-answering` | `../agent-templates.ts` | none yet, so the template is closed, as its skill is |
| `pm-assistant-rules` | `../assistant.ts` | none yet; in use before the gate, so open on the list |
| `pm-handed-over-run` | `src/lib/pm/delegate/run-text.ts` | none yet; in use before the gate, so open on the list |

A changed text fails its test, which prints the new hash. Read the cases again before writing it
in: a case may rest on the words that changed. Then record it anew.
