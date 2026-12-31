# 2026-12-30 — The assistant reads customers, contacts and orders

**Commit:** `feat(assistant): read CRM's customers, contacts and orders`

## Design

CRM gains five tools that only a signed-in person's assistant has
(`MCP_MODULE_PERSON_TOOL_NAMES.CRM`): find customers, read one with its contacts, find
contacts, find orders, read one order with what was delivered of each line. No agent, API
key or `/api/mcp` caller is offered them, so no agent's tool pins change.

They call reads written for this purpose, not the screens' usecases, because what they
return goes to the AI provider: a column that is not returned is not selected.

**A contact's e-mail address and telephone number are shown, not sent** (owner decision,
2026-12-30). The model is told whether one is on record, from the lookup hash. The answer
event carries the contact's id, and the card under the answer reads the rest in the
person's browser from CRM's own list, under the person's own rights. When exactly one
contact was found, the card shows even when the answer does not name them.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/crm/assistant-reads.ts` | The narrow reads |
| `src/lib/modules/crm/agent-tools.ts` | The five tools, `CRM_PERSON_TOOLS` |
| `src/lib/modules/crm/assistant.ts` | Rules, links, first questions, pages |
| `src/components/crm/assistant/AnswerRecords.tsx` | The contact card |
| `src/app-layer/schemas/crm/seller.schemas.ts` | `GET /crm/people?ids=` |

## Decisions

- **Pages of 25.** The loop cuts a result at 24,000 bytes from its end, where
  `nextCursor` stands, so a longer page would lose its own continuation. `total` is the
  answer to "how many".
- **The order's references and note stay out.** Somebody typed them, and nothing asked
  needs them.
- **A role is sent as typed.** Somebody who typed a telephone number into a contact's role
  or name would send it. The register of sub-processors says the role is sent as typed.
- **The rules have two forms.** An asker without these tools keeps the text that says
  customers and orders cannot be read, so the assistant never names a tool it lacks.
