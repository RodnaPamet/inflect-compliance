# The other texts of the CRM module that a model reads

One directory per text, with its evaluation set and, once a model has answered it, the record.
The text itself stays where it is used; its set carries its hash. The rules are in
`docs/agent-skill-standard.md`, "A module's other texts".

| Text | Where it stands | Record |
|---|---|---|
| `crm-assistant-rules` | `../assistant.ts` | of 30 December 2026, every case passed |

The module's agent templates have no set yet and are on the list of `src/lib/modules/model-texts.ts`.

A changed text fails its test, which prints the new hash. Read the cases again before writing it
in: a case may rest on the words that changed. Then record it anew.
