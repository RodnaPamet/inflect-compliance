# 2026-12-30 — The assistant knows CRM and ERP

**Commit:** `feat(assistant): tell the assistant what CRM and ERP are for (#6958)`

## Design

The assistant was offered CRM's and ERP's tools, and its scope rule said that
everything outside compliance is off-topic. Each module now declares itself, as the
project-management module does (`ModuleAssistant`): its subject, the rules its
figures are read by, what it cannot read, its pages, links and first questions.

Two faults stood behind the scope rule and would have kept the answers away:

- **Every result of `crm_get_sales_metrics` was held for review.** A figure carried
  the key `state`, which the AI Guard takes for a forged envelope
  (`inj.answer_steering.forged_envelope`). No agent was ever given a figure either.
- **`erp_suggest_bank_matches` passed on what the bank wrote.** Its `mayRepeat` came
  from the bank screen's own read, with the payer, the text and the end of the
  account number, which the tool promises never to return.

The review found two more that no declaration could mend:

- **The assistant read filters nobody had on.** Some thirty pages write their address
  with `history.replaceState(history.state, …)`, which Next's router does not see, so
  `useSearchParams` kept the address the page was opened with. The provider now reads
  the address itself.
- **What a person typed into a CRM or ERP search would have gone to the provider** with
  the page, a telephone number too. Both modules hide it on the server.

## Files

| File | Role |
| --- | --- |
| `src/lib/modules/crm/assistant.ts`, `erp/assistant.ts` | The two declarations |
| `src/lib/modules/crm/agent-tools.ts` | A figure says `status` |
| `src/lib/modules/erp/agent-tools.ts` | A repeat's figures alone |
| `src/components/crm/assistant/AnswerRecords.tsx` | The customers an answer names |
| `src/app/t/[tenantSlug]/(app)/erp/bank/use-assistant-book.ts` | The book a bank page is of |
| `src/lib/modules/{crm,erp}/texts/` | The evaluation sets and records |

## Decisions

- **The tool was changed, not the guard.** An exception for a key would be one more
  thing an attacker may write.
- **ERP opens with the bank key**, not with the books' key: both its tools ask for
  it, and rules about tools nobody is offered would only make it promise.
- **No customer is read by a new route.** The account list takes `ids`, beside its
  visibility filter, so a private customer is absent and not refused.
- **"Open this list" is offered only where the page shows exactly that list.** One
  customer's deals, a search by words and odd date windows get none.
- **One customer's deals are read from every pipeline**, as their page shows them. The
  tool does it without a changed description, so no agent's approval of it lapses.
- **A page of deals or of a figure's records is 25 where nobody names a size.** One
  result shows the model at most 24,000 bytes and is cut from the end, where
  `nextCursor` stands: the usecase's own 50 were cut, so nothing could be read on.
- **What is owed on an invoice depends on its standing.** A voided one keeps its last
  balance, and an old reading is not today's, so the rules say when `unpaid` counts.
- **Today's date stands in the prompt** where a module asks for it. Learning it from a
  report read cost a call and put the wrong link under the answer.
- **What a person cannot be told is said in the rules**, by name, because the scope
  rule now lets the question through.
- **Customers, contacts and orders stay unread.** Sending them to the AI provider is
  the owner's decision.
