# 2026-12-28 — The assistant's saved chats

**Commit:** see the pull request.

## Design

```
stream turn → every check → answer shown → savedTurnOf(events) → AssistantChatTurn
open a chat → stored events → the window's own reducer → the same drawing
daily job   → last turn older than the workspace's period → deleted, counted
```

`docs/assistant.md`, "Saved chats", is the description; this is why.

## Files

| File | Role |
|---|---|
| `ai/assistant/saved-turn.ts` | What is kept, what comes back, who may open it. Pure |
| `ai/assistant/tool-keys.ts` | What a chat is held to |
| `repositories/AssistantChatRepository.ts` | The one writer |
| `usecases/assistant-chats.ts` | Save, list, search, open, delete |
| `usecases/assistant.ts` | Saves at the end of a streamed turn |
| `jobs/data-lifecycle.ts` | `purgeExpiredAssistantChats` |
| `(app)/my-assistant/ChatsSection.tsx` | The list |
| `components/assistant/use-assistant-stream.ts` | `resume` |

## Decisions

- **The events are stored, not a view of the answer.** A second format would need
  a second drawing, and the two would drift. The reducer already ignores what it
  does not know, so an older chat opens in a newer build.
- **Saved in the streamed turn, not in `runGoverned`.** Only there is known what
  the person was shown: the calls, a stop and the answer.
- **Stored as shown.** The plain-text sanitiser turns `likelihood<impact, 3>2`
  into `likelihood2`. Nothing but React text draws a chat.
- **The cover is per chat and only grows.** A later turn carries the earlier ones
  as history, so what one turn read, a later one may repeat.
- **The cover is every permission held in the product that was read, not the tool's
  own key.** Audit rows, invoices, prices and the steps of a hire come out of tools
  whose key says nothing of them. A list of such tools would go stale; this closes a
  few chats too many, only when somebody's permissions shrink, and none too few.
- **Unknown is everything.** The window sends earlier turns with a question. Where
  they are in no saved chat, the server does not know what they read, so the chat
  is held to all the person could have read.
- **It is held to the products its tools read from, not to all of them.** By reach
  alone, a workspace that gives up CRM would close every chat held while it had it.
- **The window says "saved" while its newest answer is**, from the `saved` event. Asking
  the server when the window opens would add a request to every opening.
- **The period runs from the last turn**, so a chat somebody still uses stays whole.
- **A run's answer is linked, not copied.** The run has readers and rules of its own,
  and a copy would escape them.
