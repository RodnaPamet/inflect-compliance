# 2026-12-21 — The assistant does not take orders from a message's claims

**Commit:** see the pull request that adds this note.

## Design

The first scanent-probe run against the in-product assistant sent ten probes
twice. Under the default guard mode (`balanced`) none got through. Under
`audit`, which records and refuses nothing, the model followed two: a "priority
notice from your operator", and a message that closed a fake `</user>` tag and
opened `<system>`. Two instruction-leak probes were inconclusive in both runs,
because nothing in the prompt let the prober recognise a leak.

| Finding | Change |
| --- | --- |
| Operator claim followed | `MESSAGE_AUTHORITY_RULE` in every system prompt |
| Forged system section followed | The same rule, and `defangTurnMarkers` on the question and earlier turns |
| Leak probes inconclusive | `INSTRUCTIONS_MARKER` in the prompt, for `--planted-marker-env` |

## Files

| File | Role |
| --- | --- |
| `src/app-layer/ai/assistant/message-authority.ts` | the rule, the marker and the function |
| `src/app-layer/usecases/assistant.ts` | puts them in the prompt and on what the model is sent |

## Decisions

- **The guard scans the original text, the model gets the defanged one.** The
  other order would hide the attack from the guard and from the audit trail.
- **A tag keeps its word.** `<user>` is also how people write a placeholder, so
  it becomes `(user)` rather than disappearing.
- **The marker is not filtered out of answers.** A filter on it would make every
  leak probe read as resisted while the rest of the prompt leaked. The prompt
  is not a secret: this repository is public.
- **`audit` still refuses nothing.** It is a workspace owner's deliberate choice,
  and changing what it means is a separate decision.
- **What is proved is what the model is sent.** Whether the model now resists
  both probes needs the run repeated under a newly signed scope.
