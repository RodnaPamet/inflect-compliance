# 2026-12-28 — The assistant finds earlier chats, and a person's data in one place

**Commit:** `<sha> feat(assistant): earlier chats found, and everything of mine downloaded or deleted`

## Design

The last of five steps that give the in-product assistant instructions, saved chats
and memory. It adds no table.

```
question ── search_my_chats(words) ── findTurns ── the asker's own turns, opened in batches
                                         │
page search ─────────────────────────────┘        (one search, two readers)
```

- The page's search and the tool share `findTurns`. It returns the newest matching
  turn of each chat and leaves an answer out where the chat is closed to the person.
- The turn that used earlier answers is saved with their cover joined to its own
  (`joinedCover`), or a chat about a lost module could be copied into an open one by
  asking about it.
- The copy is put together in the browser from pages of 20 turns, so the server
  holds no file and no long transaction.

## Files

| File | Role |
|---|---|
| `src/app-layer/ai/assistant/chats-tool.ts` | The tool: arguments, limits, how a find is said |
| `src/app-layer/usecases/assistant-chats.ts` | `findTurns`, `findInMyChats`, `exportMyChats` |
| `src/app-layer/usecases/assistant-profile.ts` | `deleteMyAssistantData` |
| `src/app/t/[tenantSlug]/(app)/my-assistant/` | `MyDataSection.tsx`, `my-copy.ts` |
| `tests/integration/assistant-red-team.test.ts` | A model that obeys all it reads |

## Decisions

- **Old answers are not scanned again.** The question and every read behind them were,
  when they were made. They are treated as an earlier turn is: defanged, labelled, and
  something read. A rule added to the guard since does not reach them; what they could
  cause is bounded by what the red-team test shows.
- **The turn's own chat is left out of a search**, because the model already has it.
- **A text file, not JSON.** People open it on a phone. A failed page saves nothing,
  because a copy with chats missing looks like the whole.
- **Deleting everything keeps the switches.** Resetting them would turn saving back on
  for somebody who had turned it off.
- **A run that repeats earlier chats counts as having read personal data** where the
  workspace holds a module, as a turn with history does.
