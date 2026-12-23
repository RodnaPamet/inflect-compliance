# 2026-12-21 — The persona picker (agent personas, Step 4)

## Design

```
Behaviour tab ── personasOffered? ── "Start from a persona"
   └─ BehaviourPersonaSheet (loaded on demand) ── GET …/profile/personas
        └─ choose ── draftFromPersona ── BehaviourEditorSheet (the same editor)
                                            └─ POST …/profile/personas
```

There is one editor. A persona is handed to it in a version's shape, so every
control, budget and refusal it already has applies to a persona too.

## Files

| File | Role |
| --- | --- |
| `…/agents/[agentId]/tabs/BehaviourPersonaSheet.tsx` | The list; chooses and nothing else |
| `…/tabs/behaviour-types.ts` | `draftFromPersona`, the persona and offer types |
| `…/tabs/BehaviourEditorSheet.tsx` | Saves through the adoption route when it started from a persona |
| `…/tabs/BehaviourTab.tsx` | The button, and the source on each version |
| `src/app-layer/usecases/agent-profiles.ts` | `personasOffered` on the profile view |

## Decisions

- **The offer is the server's, on the view the tab already reads.** The tab makes
  no persona request, and shows no button, where an adoption would be refused.
- **Missing tools do not block the choice.** A person may want a persona without
  one of its tools. What cannot stand without the tool is turned down with it,
  because the save refuses recall without the recall tool.
- **A refused save keeps the text.** When the persona's version moved, the
  editor shows the server's sentence and leaves what the person wrote on the
  screen; nothing is retried for them.
- **The English description is the persona's own sentence**, held equal by a
  test, so the picker cannot describe a purpose other than the one filed.
