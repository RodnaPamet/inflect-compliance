# 2026-12-28 — The assistant shows charts and offers files

**Pull request:** the first of five that give the assistant charts and files,
personal instructions, saved chats and memory.

## Design

`show_chart` and `offer_file` are tools of the assistant's own, not of the MCP
registry. Each reads only `TurnResult`s: what the read tools returned to this
person in this turn. The model gives a result, a field and words. The server
groups, counts and sums, and returns the figures to the model, so its sentence
and the chart agree.

```
read tool → funnel → guard → results.note()
                                  ↓
        show_chart / offer_file → AnswerAttachment
                                  ↓
   egress guard (message + attachments) → `attachments` event → browser
```

## Files

| File | Role |
|---|---|
| `src/app-layer/ai/assistant/answer-attachments.ts` | The two tools: arguments, counting, refusals |
| `src/app-layer/ai/assistant/tool-result-data.ts` | A turn's results as data, and whether a list may have been cut |
| `src/app-layer/ai/assistant/attachment-types.ts` | The shapes both sides read |
| `src/components/assistant/AnswerAttachments.tsx` | Charts, the note under them, Excel and CSV |

## Decisions

- **No tool takes a figure.** A chart of a register is read as fact. The plain
  way, letting the model write the points, would put its arithmetic on screen.
- **"May be more" is the default doubt.** Fifty rows out of a limit of fifty is
  called partial even when it is exactly fifty. The other mistake, a chart of a
  first page that looks whole, is the one a reader cannot see.
- **Figures from a result that already holds totals are named one by one**
  (`figures`), because a posture summary has no records to group.
- **Codes become words only when every value is a code**, so a vendor named
  "ACME" stays "ACME".
- **Two currencies are never added**, whatever the model asks.
- **Files are written in the browser.** The rows are already there, so there is
  nothing to store, expire or authorize again.
- **Agents do not get the tools.** An agent's answer is a run with its own page
  and record, which would have to show the same charts.
