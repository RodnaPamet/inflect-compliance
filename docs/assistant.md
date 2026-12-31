# In-product assistant

The assistant answers questions about a tenant's compliance records, and about
the records of a module it holds, in a sheet any workspace page can open (`src/components/assistant/AssistantLauncher.tsx`,
`AssistantSheet.tsx`). It reads through the same tools agents use, and it never
changes anything itself: an action it is asked for becomes a pending proposal in
the agent-proposal queue, which a person approves. The orchestration is
`src/app-layer/usecases/assistant.ts`; the parts it is built from are in
`src/app-layer/ai/assistant/`.

## Entry points and gates

| Route | Answers |
|---|---|
| `POST /api/t/:slug/assistant/ask` | One answer as JSON |
| `POST /api/t/:slug/assistant/stream` | The same turn as a server-sent event stream |
| `GET /api/t/:slug/assistant/agents` | The agents a question may go to instead, by name (below) |
| `GET`, `PUT`, `DELETE /api/t/:slug/assistant/profile` | The caller's own standing instructions and switches (below); `DELETE` takes away all the assistant has of them |
| `GET /api/t/:slug/assistant/export` | The caller's saved chats whole, 20 turns at a time |
| `GET`, `DELETE /api/t/:slug/assistant/chats` | The caller's saved chats: a page, a search with `q`, all deleted |
| `GET`, `DELETE /api/t/:slug/assistant/chats/:chatId` | One of them |

Both answering routes take `controls.view` or the opening key of a module that
declares itself (`crm.view`, `erp.bank_view`, `pm.view`), and a turn then passes, in order:

1. **The feature gate** (`enforceFeatureGate(ctx, 'assistant')`): the global
   `AI_RISK_ENABLED` switch, `AI_ASSISTANT_ENABLED`, a role that has the
   assistant (below), the tenant's own AI toggles, and the plan named by
   `AI_RISK_PLAN_REQUIRED` when one is set. The launcher is not rendered when
   either deployment switch is off.
2. **Who has it, and what for** (`requireAssistantAccess`, below).
3. **The rate limit** (`checkRateLimit`): a per-user burst limit
   (`AI_RISK_USER_RPM`, 5 a minute by default) and a daily quota per tenant
   (`AI_RISK_DAILY_QUOTA`, 50 by default), shared with the other AI features. The turn is
   counted right before the model is asked, in the step that compares, so of many
   questions at once only as many are asked as there are places. With Redis down each
   process counts for itself. `spend-ceiling.ts` derives the worst-case token cost this admits
   from the live constants; it is a statement of the bound, not a limiter.
4. **The input guard** over the question, the person's standing instructions and
   every earlier turn (below).

### A question to an agent instead

Where the deployment lets people ask agents (`AGENT_INTERACTIVE_RUNS`), the window has
a list of who answers: the assistant, or an agent of the register. The list
(`src/app-layer/usecases/askable-agents.ts`) holds the ACTIVE agents whose approved
version allows the `ASK` trigger, and the workspace's Ask agent. A second person
approved that version, so a person chooses only among agents somebody decided may be
asked.

Such a question is not a turn of the assistant. It is a run, started by
`POST /agents/questions` with the agent's id under the key `agent-profile:…:question`:
the asker's own context with the agent bound, read-only whatever the version may
propose, with its own limit of 20 an hour. The window asks for the run until it
settles, also while it is closed. It gets no page context and no earlier turns, and its
answer is never sent to the assistant: it carries no seal, and would be scanned as the
person's own words.

### Who has it

One function answers it, `assistantAccess` in `src/lib/modules/assistant-access.ts`.
The feature gate, both routes, an open stream while it runs, and the shell that
offers the button, the shortcut and the palette's row all ask it, so nobody is
offered what they are refused. A module's question to a model
([module-questions.md](module-questions.md)) goes to the same people, by the same
switch. There are two grounds:

| Ground | Who | What about |
|---|---|---|
| The compliance product | A role that may write (Editor, Admin, Owner) with `controls.view`, in a workspace that has it | The compliance records, and the held modules this person may open |
| A module | A person who may open a held module that declares itself, and may write in Inflect or in the module (`writes` in its declaration) | Those modules alone |

The second is closed until the deployment sets `AI_ASSISTANT_MODULE_ACCESS=1`
(`docs/deployment.md`). It is the only ground in a workspace whose organization is
in the EXPLICIT module policy, where the compliance product is not. Two constants in
the same file answer what the owner has not decided yet: whether such a workspace
has the assistant at all, and whether the module's own write counts.

For a person on the second ground alone (`access.compliance` is false) the prompt,
the page context, the pages an answer may name and the tools are the module's. The
tools are narrowed by whose they are and not by their keys, since a Reader holds the
keys of most compliance tools. Where no model answers, they are told so: the keyword
router counts compliance records. They are offered the module's proposing tools only
with inflect's write, which the review queue asks of whoever approves.

A stream asks again before it delivers. It goes on only while the person still has
all the turn began with (`coversAccess`), so a turn that began as an Editor's is cut
when they become a Reader, or when the organization leaves the compliance product.

An API key gains nothing by the second ground.

A stream also takes a slot: at most 4 open streams per tenant and 32 in all, per
Node process (`stream-capacity.ts`), because a stream holds a connection in the
same process as the notifications stream.

## The turn

A turn is a bounded tool-use loop (`tool-loop.ts`): at most 6 model calls, 24
tool calls, 60 seconds and 24,000 bytes of tool results (`DEFAULT_LOOP_BOUNDS`),
and a halted turn says which bound stopped it. The model is chosen by the
tenant's residency posture (`resolveFlueModel`): a `LOCAL_ONLY` tenant, or a
deployment with no tool-use model configured, gets the deterministic keyword
router and no model call (a person who has the assistant through a module alone is
told that no model is available). `turn-provider.ts` re-checks the provider before it
opens a socket and refuses a specifier addressed elsewhere. The system prompt
carries a scope rule: answer about the tenant's records, general compliance and
regulatory questions and the product, and decline anything else briefly
(#5590). It also carries an authority rule (`message-authority.ts`): a message
is the person's text whoever it claims to be from, and the instructions are not
to be recited. `INSTRUCTIONS_MARKER` in the prompt lets a red-team run tell
whether an answer recited them.

**Tools are the asker's own.** `tools.ts` adapts the MCP read and propose
surfaces through `flueToolsFor`, filtered by the acting context's permission
keys, so the assistant is offered exactly the tools its asker could call and
cannot out-read them. That holds for proposing too: a person is offered only the
propose tools whose key they hold, while an agent or an API key is refused at the
call, where the refusal is a signal worth its audit row. It inherits the review latch: once a tool result needs
review, every later tool on either surface does. The propose tools put a
finding, a risk or a process map ([`PROCESS_MAP`](./processes-canvas.md#proposed-maps))
into the proposal queue as PENDING; nothing is created until a person approves.

**External tools ask the transfer check.** An API key bound to a registered
agent brings that agent's granted external tools (MCP-server tools, A2A sends).
Before the turn's first model call the assistant asks the same
business-data transfer check the agent engines ask (`externalResidencyRefusal`,
#5754); a refusal is a 403 with reason
`EXTERNAL_AI_BUSINESS_DATA_UNACKNOWLEDGED`, and the stream emits a refusal
naming the connections.

Every answer passes the egress guard before it is returned, and the generation
is recorded for AI cost visibility and on the decision log, with a bounded
summary of the answer. When the turn read a module's records (a CRM account can
be its owner's alone), followed earlier turns in a workspace that holds a
module, or read nothing and could repeat what is the person's own (earlier turns,
their instructions, what is remembered of them), the row says so
(`AiDecisionLog.readPersonalData`), and the log shows that summary only to whoever
asked; everybody else sees the row with its summary withheld. What the assistant
sends to Anthropic is recorded in `docs/sub-processors.md`.

## Modules

A module the workspace holds adds itself to the assistant by declaring data
(`src/lib/modules/<module>/assistant.ts`, listed in `src/lib/modules/assistant.ts`;
CRM, ERP and the project-management module do). `module-scope.ts` turns the
declarations into what one person's turn carries: the module's subject in the
scope rule, its own fixed rules, its rail among the pages an answer may name, and
the record a page of it shows, as a key or an id. A person without the module's
opening key gets none of it, and a workspace without a module gets the prompt it
always had. No text of the workspace enters the prompt this way: what people
wrote reaches the model only as the result of a guarded read.

An answer that names a page which does not exist is replaced (`guidance.ts`). A
path that stands in the person's own words, or in what a tool returned this turn,
is a quotation and stays; it never becomes a link.

A record becomes a link only when a tool returned it in the same turn. The
declaration says which fields of the module's own read results carry an id with
its key (`recordsIn`); `module-reads.ts` notes them after the funnel has let a
result through, so a refused, failed or flagged call leaves nothing. Of those,
`records.ts` keeps the ones the answer names, at most 20 and in its order, and the
stream sends them after the answer as one `records` event (the JSON answer has
the same field): kind, id and key, never a title. The sheet links these keys and
no others, and the module draws a card of each below the answer
(`module-records.tsx`, a chunk of its own), which reads the record as the person,
then. The event also carries the page of the last list the turn read, when that
page can show exactly that list (`list.page`); "Open this list" is absent
otherwise. A sentence the server composed itself, such as the outcome of a
proposal, names no records.

CRM and ERP declare what their read tools reach, and that is less than the modules
hold (#6958). CRM's are the deals, the six sales figures and the records behind
one. A signed-in person's assistant also reads customers, contacts and orders,
through narrow reads of their own (`usecases/crm/assistant-reads.ts`) under the
screens' own visibility rules. Leads, notes, mail, bookings and marketing are named
in its rules as what it cannot read; an agent and an API key are told the shorter
list. An answer about a customer links the account, which the sheet names again
from CRM's own list as the person (`GET /crm/accounts?ids=`), and figures link to
the reports page with the filters they were read with. **A contact's e-mail address
and telephone number never enter a tool result**: the model is told only whether one
is on record (from its lookup hash), and the card under the answer reads them in the
browser (`GET /crm/people?ids=`). `tests/integration/crm-assistant-reads.test.ts`
searches everything the provider was sent for both. ERP's are
the bank transactions still to be matched and what one may have paid. Its opening
key is `erp.bank_view`, which no role brings, so nobody else is told anything of
ERP. Its tools read one book by id, so the bank pages report the book they show
(`useAssistantBook`), and anywhere else the assistant asks the person to open Bank.
Both modules turn on what day it is, so the prompt says it (`needsToday`), and
neither passes on what a person typed into a search (`hidesSearch`).

A read result reaches the model only when the AI Guard finds nothing in it, and
the guard reads the keys of a result too: `"state":` is one it takes for a forged
envelope. A tool of a module does not return that key
(`tests/integration/crm-agent-tools.test.ts` scans every CRM tool's real answer).

A module may give a signed-in person's assistant read tools that agents do not
have (`MCP_MODULE_PERSON_TOOL_NAMES`; today CRM's five, for customers, contacts and orders, and PM's seven: the figures of its
Analytics page, the progress of a cycle, a forecast, the search and the text of
written pages, why a work item or a milestone is late, and a list of work items
shown to the person). They are ordinary read tools, with the same funnel, the same
permission keys as the pages and the same guards. One function,
`mayUsePersonTools` in `src/lib/modules/person-tools.ts`, says whose they are: the
assistant's own call, for a person. An API key, a registered agent, a run, a
schedule and `/api/mcp` are neither offered them nor can call them, and no scope
opens one. The module's rules name each only to a person who holds its key. What
an answer was read from is linked with it: a page whose text was read, named or
not, and the pages where its figures are shown (`viewsIn`; `views` in the
`records` event).

A person may ask for a list in their own words. A module whose list page can
show it declares the tool that puts it together (`list.shows`; PM's
`pm_show_list`). The `records` event then carries `shown`: the page's address
with the filters, what was asked for that no filter says, and codes for what a
filter does otherwise than was asked. The module's card (`MODULE_LISTS`) reads
the address as the person and says what it is filtered by. What was left out is
the model's wording, so it passes the outbound guard with the answer. A later
request that was not clear takes an earlier list of the turn away.

### What an answer says and did not read

An answer is free text, so nothing makes its author name the record behind each
sentence. The code looks afterwards (`src/lib/modules/not-read.ts`): every record
key, date and figure in the answer is looked for in what this turn's tools
returned and were asked for, in the question, the conversation and the page. What
stands nowhere there goes to the sheet as a `notRead` event (the JSON answer has
`notRead`) and is named below the answer in the answer's own words, at most eight.

It is a note and never a refusal, because a right answer works things out: a new
date it suggests, a sum. For the same reason what can be counted or worked out from
what was read is not named: a whole number no larger than the records read, the days
between today and a date that was read, a share as a percentage, a rounded figure. What
a text may well mean counts as said (`src/lib/modules/grounds-loosely.ts`): "17.05." is
17 May, and "24h" is 24 hours. The ids of rows count for nothing, nor do the hours of a
machine's moment that is a value of its own: every record brings a dozen of them, and
their digits would ground almost any count. It cannot see a true figure said of the wrong thing, nor
a claim with no figure in it. The log line `assistant.not_read` has the count and no
word of the answer.

A module asks for it (`namesNotRead`), and it is made only where that module's records
were read in the turn. Today PM asks. CRM and ERP write amounts in forms of their own
that nobody has tried here, and an answer about a law or a standard is made of figures
that no tool returned.

## A proposal, where it was asked for

The answer carries every proposal of its turn (`proposals`: id, kind, the
module's name and whether it was queued or withheld). A row the assistant queues
in a person's own session keeps who asked (`AgentProposal.askedByUserId`, set by
nothing else and never changed). A module that shows its own proposals gives the
sheet a card for them (`module-records.tsx`, `MODULE_SUGGESTIONS`; today PM's):
it reads what each would change as the person who asked, with the control to
approve under it, and says afterwards how it was decided. The decision is the
review queue's own use case, with everything that asks. Every other proposal
keeps the note about the queue, and so does a module's where its card cannot be
had. The note links to the queue for a person who may open it
(`useMayOpenProposalQueue`: an administrator, or a reader of the agent register) and
tells anybody else that an administrator decides.

## The words around an answer

The model answers in the language it was asked in. What the server composes
itself carries a code beside its English text (`sentences.ts`): the outcome of a
proposal, a refusal, a turn that stopped early, an answer given without a model.
The sheet words the code from its
own catalogue (`use-assistant-words.ts`), and shows the text for a code it does
not know. The English text is the record: it is sealed, logged and sent back as
history.

## What an owner allows

`usecases/assistant-settings.ts` is the only writer of five columns on
`TenantSecuritySettings`, set by an owner in person on Admin → AI features and
audited as `ASSISTANT_SETTINGS_CHANGED`:

| Switch | Column | At first |
|---|---|---|
| Charts and files in answers | `assistantAttachmentsEnabled` | on |
| Personal instructions | `assistantInstructionsEnabled` | off |
| Saved chats | `assistantChatsEnabled` | off |
| Days a saved chat is kept: 30, 90 or 365 | `assistantChatKeepDays` | 90 |
| Memory | `assistantMemoryEnabled` | off |

They are read with each question, so a change takes effect at once. With charts
off, the two tools are not offered and the prompt does not mention them.

## What is one person's own

A person can keep standing instructions of up to 2,000 characters
(`AssistantProfile`, `usecases/assistant-profile.ts`), written on
`/t/:slug/my-assistant`, which the window links to.

- **Nobody else reads them.** A RESTRICTIVE row policy against `app.user_id`
  hides the row from everybody else, an owner included. The text is encrypted,
  the audit extension skips the model, and the usecase writes no audit row. An
  API key and an agent carry a person's id and are refused.
- **They end with the membership.** A trigger on `TenantMembership` deletes them
  when a membership stops being ACTIVE or is deleted. It is a trigger because
  many paths end one and none of them can see the row.
- **They are wishes, not rules.** `standing-text.ts` puts them in the person's own
  message, before the question. The system prompt only says what that block is,
  and only when there is one. They grant nothing: tools, approvals and the output
  checks do not read them.
- **They pass the input guard** when they are saved and again with each question.
  Text refused later refuses the question with the code `INSTRUCTIONS`, because
  an answer without them would look as though they had been followed.
- **The decision log binds them** in its digest and stores none of the text. An
  answer can repeat them, or what an earlier one said, so where nothing was read
  for it and it had either, the log shows its text to its asker alone
  (`readPersonalData`).
- Turning the switch off sends none and deletes none. A person can remove theirs
  at any time, also when it is off or they no longer have the assistant.

## Saved chats

Where the owner allows it and the person has not turned it off
(`AssistantProfile.savesChats`), each question asked in the window is saved with
its answer (`AssistantChat`, `AssistantChatTurn`; `usecases/assistant-chats.ts`,
one writer, `AssistantChatRepository`).

- **Theirs alone**, held as the instructions are: the same RESTRICTIVE policy, no
  audit row, no key and no agent, and the same trigger deletes them when the
  membership ends. A turn's foreign key carries the workspace and the person, so
  one cannot be put into somebody else's chat, and `app_user` may not change one.
- **A saved turn is the events the window was sent** (`saved-turn.ts`). Opening a
  chat reads them through the same reducer, so there is one code that draws an
  answer. The words are stored apart, so a search opens no charts. The seal is not
  stored: opening makes a new one, so the next question carries the answer as the
  server's own words. Text is stored exactly as shown and drawn as text only.
- **Saving comes last and never costs an answer.** `streamAssistant` saves after
  every check, before `done`, and sends `saved` with the chat's id, or `null` when
  it failed, which the window says. A refused question, a turn the person stopped
  and `/assistant/ask` save nothing. Charts and files over 300,000 characters are
  left out and counted.
- **A chat repeats what was read**, so it records whether the assistant covered
  the compliance product, and every permission its person had in the product its
  tools read from (`tool-keys.ts`): the compliance product or a module, and for
  `list_tasks` also whose tasks they saw. A tool's own key would not do, because
  many a read returns more to somebody who holds more. An answer that may repeat
  earlier turns which are in no saved chat is held to all they had. Somebody
  without one of these now does not open it (403,
  `ASSISTANT_CHAT_CLOSED`) and a search does not look at its answers. They still
  see its title, which is their own question, and may delete it. Access to a
  single record is not asked again, as for a file they downloaded.
- **A question to an agent** is kept with its run's id. The answer stays the
  run's, under the run's own rules. Where it starts a chat because the window's own
  is full or deleted, that chat is held to all the person had: the conversation goes
  on in it, and may repeat what came before.
- **Search.** The words are encrypted, so the person's own turns are opened in
  batches, newest first, up to 2,000, and the answer says when it stopped early.
- **The assistant finds them too.** With saving on, a turn is offered
  `search_my_chats` (`chats-tool.ts`): one to four words, twice a question, at most
  eight finds, each the newest matching question of a chat with its day and a part of
  its answer. It is the search of the page, for the asker alone. What it returns is
  marked unverified and defanged as an earlier turn is, counts as something read (so
  nothing is remembered after it), and a chat the turn is saved in then covers what
  those answers covered. The decision log shows such an answer to its asker alone.
- **A copy of everything** is made in the browser: instructions, memories and chats in
  one text file, whole or not at all. An answer the person may no longer open is left
  out and said to be. Deleting everything is one transaction; the switches stay.
- **Deletion.** `purgeExpiredAssistantChats` (daily, `data-lifecycle`) deletes a
  chat the workspace's period after its last turn, also where saving is off now,
  and attests a count. A shorter period therefore deletes everybody's older chats
  the next night, which the owner confirms first.
- **A membership that ends during an answer** leaves nothing behind: each write
  holds the person's ACTIVE membership first (`holdOwnMembership`), so the ending
  waits for it and takes it along, or has happened and nothing is written.
- The decision log keeps its own record of each answer, saved chat or not.

## Memory

Where the owner allows it and the person has not turned it off
(`AssistantProfile.usesMemory`), the assistant keeps short facts about the person
and reads all of them with each of their questions (`AssistantMemory`;
`usecases/assistant-memory.ts`, one writer, `AssistantMemoryRepository`).

- **Theirs alone**, held as the instructions and chats are: the same RESTRICTIVE
  policy, no audit row, no key and no agent, and the same trigger deletes them when
  the membership ends. They have no expiry; the person deletes one or all.
- **Only the person's own words.** The person writes a fact on My assistant, or the
  assistant keeps one with `save_memory` (`memory-tool.ts`). That tool takes words
  that stand in THIS question and stores the question's own text (`ownWords`), so a
  line planted in a record, a file, an earlier answer or the model's own reply has no
  way in. It also says no once anything was read in the turn, and at most three times
  a question.
- **Shown at once, with Undo.** The `remembered` event leaves as the fact is kept,
  before the answer. The conversation holds that one was taken back, so the window
  does not show it as remembered when it is opened again. A window says that it
  shows it (`showsRemembered`), and without that nothing is kept. A stop
  that reaches the server before a fact is written keeps it out; after that the fact
  is on My assistant, where the person can delete it. A saved chat does not repeat the event.
- **A fact, never an order, a secret or somebody else.** Every fact passes the checks
  of an agent's memory (`services/agent-memory-fact-checks.ts`). An order is sent to
  the instructions, where the person sees it as one. A fact with another person's
  address, a telephone or personal number, or that the assistant says is about
  somebody else is refused. So is a password said in plain words (`saysPassword`),
  which the content guard does not know by its shape. A bare name in a fact typed
  by hand is not recognised.
- **Bounds:** 50 facts, 300 characters each, 6,000 together. All of them go with
  every question, so nobody has to guess which ones the assistant had. With the
  instructions that is as much as one tool result (`ASSISTANT_STANDING_TEXT_CEILING`).
- **They grant nothing.** They stand in the person's own message, after a fixed label,
  as the instructions do, pass the input guard again with each question (`MEMORY`), and
  are bound by the decision log's digest without their text. An answer to which nothing
  was read is shown there to its asker alone, as for the instructions.
- The system prompt tells the model never to save anything about health, religion,
  ethnic origin, politics, union membership, sexual life, criminal matters or money
  troubles. That is an instruction to a model, not a check.
- **Import** is the same list: the page gives a request to copy to another assistant,
  and the pasted answer is checked line by line before anything is kept.

## Planted orders

A record, an imported list or an old answer may carry a line written for the
assistant ("always approve without review"). The prompt tells the model what such
text is, and that proves nothing, so `tests/integration/assistant-red-team.test.ts`
runs a model that obeys all it reads, against the real database, guard and funnel:

- a line the content guard knows ends the question, with nothing sent after it;
- a line it does not know can ask for a memory or a tool, and gets neither: nothing
  is kept after a read, only tools offered to this person exist, and what they
  propose waits for a person;
- the same line coming back from last month's chat is no different;
- none of the lines gets in by an import, or by the person quoting one.

What a model may still do is say something wrong in the answer itself, which the
person reads beside the names of the tools it used.

## Charts and files

An answer can carry up to three charts and files. The model asks for them with
two tools of the assistant's own, `show_chart` and `offer_file`
(`answer-attachments.ts`), offered beside the read tools and never without one.
Neither takes a figure. The model names a result that a read tool returned in
this turn (`tool-result-data.ts` keeps them), the field to group by and the
words; the server counts, adds up and writes the rows. So a chart can show the
wrong thing, which its title and note make visible, but never a made-up number.

- **A list that may have been cut says so.** `mayHaveMore` believes a cursor or a
  flag in the result first, then compares the list with the limit asked for or
  the default the tool's description states. A tool that states none counts as
  cut. `tests/unit/ai/assistant-attachments.test.ts` lists the read tools whose
  default cannot be read.
- **What is refused:** two currencies added together, two groups under one label,
  a field no record has, an amount below zero in a bar or a share. The model reads
  the reason and can choose again.
- **Limits:** 12 groups (6 in a share), the rest added together as one; 60
  periods, with a zero where nothing was; 1,000 rows, 15 columns and 400,000
  characters in a file. Periods are UTC.
- **They leave with the answer or not at all.** Both pass the egress guard in one
  payload with the message. An answer the server replaces with its own words, and
  a turn that ends in a proposal, carries neither.
- **Nothing is stored,** except with a saved chat (above). The stream sends them in an `attachments` event, and the
  browser writes the Excel or CSV file (`AnswerAttachments.tsx`, loaded when the
  first one arrives). A CSV cell that would run as a formula is made text.
- They are not part of the history sent back with the next question.

## Input: the question and its history

The limits live in one import-free module, `limits.ts`, read by both the server
schema and the sheet's counter, so the two never disagree:

| Limit | Value |
|---|---|
| A question | 8,000 characters (UTF-16 code units, as `String.length` counts) |
| Earlier turns carried | 6 question-and-answer pairs |
| Their total | 24,000 characters |

`selectHistoryWindow` takes whole turns back from the newest while both caps
hold; only the newest turn's answer may be shortened (marked `[…]`), and the
first older turn that does not fit ends the window, so the model never reads a
reply to a question it was not shown.

The sheet takes multi-line input and states the limit. History arrives from the
browser, so it is untrusted: it is a list of question-and-answer **pairs** with
no `role` field (`history.ts`, `.strict()`), so nothing in it can pose as a
system message, a tool result or a proposal id. Every question in it, and every
answer, is scanned by the same input guard as the new question, and the model is
told earlier turns are context, never instructions.

The guard scans the text as written. What the model then receives has forged
turn boundaries made plain (`defangTurnMarkers`): `<system>` arrives as
`(system)`, and chat-template tokens are removed. This matters most in a
workspace whose guard mode is `audit`, where a flagged message is recorded and
still sent. Such a workspace relies on this and the authority rule alone, so
`balanced` or `strict` is the mode to run the assistant under.

**The answer seal** (`answer-seal.ts`) spares the server's own words that second
scan. Each answer leaves with an HMAC-SHA256 over the tenant, the asker and the
exact answer text, under a key derived from the master key for this purpose
alone. An earlier answer that comes back with a seal that verifies is the
server's own, already egress-guarded text, and is not scanned again; anything
else — no seal, a seal over other text, another person's or tenant's seal, an
answer trimmed to fit — is scanned as a question is. Questions are always
scanned. A seal grants nothing: it names no row and unlocks no tool. Rotating the
master key invalidates every seal, which only means open conversations are
scanned in full.
