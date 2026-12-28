# 2026-12-28 — What the assistant remembers about a person

**Commit:** see the pull request.

## Design

```
"I look after ISO 27001. What is late?"
   └─ save_memory(words) → found in this question? → the shared fact checks → row → "Remembered … Undo"
next question → every fact, as marked text in the person's own message
```

`docs/assistant.md`, "Memory", is the description; this is why.

## Files

| File | Role |
|---|---|
| `ai/assistant/memory.ts` | Own words, one place each, room. Pure |
| `ai/assistant/memory-tool.ts` | `save_memory` |
| `repositories/AssistantMemoryRepository.ts` | The one writer |
| `usecases/assistant-memory.ts` | List, add, edit, delete, keep from a question |
| `usecases/assistant-profile.ts` | Hands the facts to a turn, guarded |
| `(app)/my-assistant/MemorySection.tsx` | The page's part |
| `components/assistant/RememberedNote.tsx` | What was kept, with Undo |

## Decisions

- **The words must stand in the question.** Asking only that nothing had been read
  yet left two ways in: an earlier answer that quotes a record, and the page the
  person has open. Matching the text closes both, and costs a tidier wording.
- **No extraction after the turn.** An agent's run has a second model call that draws
  facts from everything it read. Here that would read the workspace's records into a
  person's memory, cost a call per question, and be seen only later.
- **All facts, every time.** Choosing among fifty needs an index and hides what was
  used. The total is bounded by what one tool result may be.
- **Undo deletes; it does not wait.** The usual undo toast delays the act. Here the
  fact is kept before the person can be asked, because the stream may end at any
  moment and "Remembered" must be true.
- **The checks of an agent's memory, not a second set.** They were written against a
  red-team corpus, and a rule added there now covers both.
- **No expiry.** The person sees the whole list and it is small. What they no longer
  want they delete; leaving the workspace deletes the rest.
