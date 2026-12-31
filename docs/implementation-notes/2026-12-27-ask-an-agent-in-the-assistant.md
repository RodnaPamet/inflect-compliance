# 2026-12-27: Ask an agent of the register in the assistant's window

**Commit:** `feat(assistant): ask an agent of the register, and a labelled button on phones`

## Design

The window has a list above the text box: the assistant, and the agents that take
questions. A question to an agent is a run and not a turn of the assistant.

```
window ─ GET  /assistant/agents                 → names and ids
       ─ POST /agents/questions {question, agentId}
             askChosenAgent → kill switch, breaker → startWorkflowRun
             key agent-profile:<id>@v<n>:question, trigger ASK, read-only
       ─ GET  /agents/questions/<run>  until it settles
```

On a phone the assistant was a small grey icon in the top bar, and the owner did not
find it. It now has a colour and the word "Ask".

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/askable-agents.ts` | Who may be asked, and the start |
| `src/lib/agentic/agent-profile.ts`, `src/app-layer/usecases/agent-profile-runs.ts` | The `:question` key and its definition |
| `src/app-layer/usecases/interactive-agent-runs.ts` | The checks shared by the designated and the chosen agent |
| `src/components/assistant/use-assistant-stream.ts`, `AssistantSheet.tsx` | The list and an agent's turn |
| `src/components/agentic/question-run.ts` | Waiting and refusals, shared with the Ask page |
| `deploy/docker-compose.prod.yml` | `AGENT_INTERACTIVE_RUNS` for `app` |

## Decisions

- **The asker chooses among agents somebody decided may be asked.** ADR 0004 had
  rejected a free choice; the amendment there says why this list is not one.
- **A key of its own**, as a message from Teams has. The plain profile key declares no
  input, so the model would never see the question.
- **Always read-only.** A version that may propose does not propose from here.
- **No page context and no earlier turns for an agent.** Its definition declares one
  input. The window says that each question starts fresh.
- **Closing the window does not stop the waiting.** The run goes on at the server
  either way. Stop says that the agent may still finish.
- **The list names agents and says nothing else about them**, because the person asking
  need not be allowed to open the register.
- **Not live, word by word.** An agent's answer arrives whole when its run settles, as on
  the Ask page.
