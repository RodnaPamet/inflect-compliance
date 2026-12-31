# 2026-12-28 — What an owner allows the assistant, and what a person tells it

**Pull request:** the second of five that give the assistant charts and files,
personal instructions, saved chats and memory.

## Design

```
owner  → admin/ai-features/assistant → TenantSecuritySettings (2 switches, audited)
person → /my-assistant → assistant/profile → AssistantProfile (own row only, not audited)

question ─ guard ─┐
instructions ─ guard ─┴→ "[My standing preferences] … [My question] …" → the model
```

## Files

| File | Role |
|---|---|
| `prisma/schema/assistant.prisma`, migration `20270317100000_assistant_profile` | The table, its row policy, the trigger that ends it with the membership |
| `src/app-layer/usecases/assistant-settings.ts` | The owner's switches; their only writer |
| `src/app-layer/usecases/assistant-profile.ts` | A person's own text, and what a turn takes of both |
| `src/app-layer/ai/assistant/standing-text.ts` | How the text reaches the model |
| `(app)/my-assistant/` | The person's page |

## Decisions

- **The switch for charts starts on, the one for instructions off.** Charts show
  a person what they could already read. Instructions send new text to the model
  provider, which an owner should decide.
- **The person's message, not the system prompt.** The system prompt is the one
  place whose words are rules. In the message, instructions have the authority of
  the person who wrote them, which is what they are.
- **A trigger ends them, not the usecases.** At least nine paths end a membership,
  and the row policy hides the row from all of them.
- **No audit row for a person's change.** The trail is read by others and
  forwarded to a SIEM. That the feature is on at all is audited.
- **A refusal later refuses the question.** Dropping the text silently would let
  a person believe it was followed.
- **Their size is counted apart** (`ASSISTANT_STANDING_TEXT_CEILING`). Taking the
  characters from the history would have shortened every conversation for a
  feature most workspaces have off.
- **The page stays open to somebody who lost the assistant** while text of theirs
  is kept, so that they can remove it.
