# 2027-01-01 — The company's own papers as recurring tasks (Inflect Business P38)

**Commit:** see the pull request that adds this note.

## Design

A company with employees in Bulgaria keeps papers that are no filing: a risk
assessment, a briefing log, privacy notices, a yearly check of its owners. The
list of them is one page, `/company-papers`, and everything else already existed.

```
starter list (code)  ->  one Task a paper  ->  Evidence on that task
lib/company-papers/      createKey names it     the register as it is
        ^                      |
        |                finished: the next round opens in the same transaction
   read by key           member leaves: an Owner gets it in the same transaction
```

There is no model and no migration. A round is found by `Task.createKey`
(`company-paper:<paper>:<round>`), which is unique in a workspace and which no
request can write. Whether a paper applies, and why not, is a note in the task's
`metadataJson`; a note that does not read as one means the paper applies, so an
edit can never take a paper off the list.

The list is the compliance product's page. Its proof is Evidence, which an
organization holding only CRM or ERP does not have, so the module policy refuses
the page there, and an audit firm's allowlist never names it. CRM and ERP are
neither read nor needed.

| Part | Where |
| --- | --- |
| The list: act, link, how it was read, period | `src/lib/company-papers/catalogue.ts` |
| What a paper's tasks say about it | `src/lib/company-papers/standing.ts` |
| Set up, read, "does not apply", archive, CSV | `src/app-layer/usecases/company-papers{,-export}.ts` |
| Next round, hand-over | `src/app-layer/usecases/company-papers-tasks.ts` |
| What evidence may not say | `src/app-layer/usecases/company-papers-evidence.ts` |
| Overdue bells, papers with nobody | `src/app-layer/jobs/company-papers-sweep.ts` |

## Decisions

- **A date that has not come is "on schedule", in no colour of success.** A
  finished paper shows the day and how much was attached, and "no evidence" when
  nothing was. The page, the task's text and every row of the CSV say that this
  does not prove the law is met. A test refuses a claim in either language.
- **The next round is counted from the day the last was finished**, not from the
  day it was due, so a late one does not leave a short period behind it.
- **Most periods are our suggestion.** The ordinance on risk assessment leaves
  how often to the employer; only the yearly briefing and the six months for
  applicants' data come from an act. Each paper says which.
- **A paper that does not apply keeps an open task**, due on the day to ask
  again. Whistleblowing under 50 people works this way.
- **Evidence is checked by its words.** Title, file name, note and address are
  refused when they hold a well-formed personal number or name a sick note. The
  file is not opened, and the page says so.
- **Marketing.** The plan asked for a check of "the refusal register before phone
  marketing". The register the consumer authority keeps holds company e-mail
  addresses. No register of telephone numbers was found, and calls need prior
  consent (Electronic Communications Act, art. 261, read in a law firm's article
  only). The paper says both.
- **Left to others.** Dates owed to НАП, НОИ, НСИ and the registers are P30's
  calendar. Money laundering duties are not listed: they depend on whether the
  company sells bookkeeping or company services (U32), and the plan assumes not.

## Hardening review (P38.H)

The same session built and reviewed it. A second reader that had not written it
read the change and found nine faults, none severe, eight fixed and one accepted below.

| Check | Result |
| --- | --- |
| Release gate: the full list in one act | 17 tasks, each with an owner, a date and its act. Two clicks at once make one set |
| Failure: "a finished task reads as legal proof" | One closed with nothing attached, one 40 days late, and their owner removed. An auditor reads "no evidence", "Overdue" and the Owner who now has it, and may change nothing. Every CSV row carries the sentence. An External auditor and a Client are refused the list |
| A missed renewal | Its owner and the workspace's Owners are told the day after, a week after and every 30 days, once each |
| A paper cancelled, deleted or without a date | Shown as such, and the Owners are told |
| A former member's papers | Move in the act that ends the membership: removed, deactivated, or by the organization. The sweep finds the rest, and a role that can no longer finish a task |
| Sick note or ЕГН | Refused by link, upload, rename, replaced file and a link to an existing record. No refusal repeats the number |
| CRM and ERP off, then each on | The same answer, field for field |
| An organization with no compliance records; an audit firm | Refused by the gates, and again by the usecase |
| Roles, API keys, another workspace | Each route takes a task key literally; a reader without `evidence.view` gets no count rather than zero |
| Two people finish one paper, or one says it does not apply, at once | One next round, and the later one is refused in words |
| Recovery: archive | Open tasks cancelled, finished ones and all evidence kept, and the list can be set up again |
| Legacy routes | The access baseline gains the new page and its routes, and widens for nobody |

| # | Found | Now |
| --- | --- | --- |
| 1 | A paper cancelled, deleted or without a date was only shown on the page | The sweep tells the Owners |
| 2 | A record linked to a paper could be renamed to name a sick note | The check also follows links |
| 3 | "Does not apply" and finishing could deadlock | One lock order: the task's row first |
| 4 | A paper finished during the archive failed all of it | It is read again until nothing is open |
| 5 | After archiving, the page hid what was done | The history and the CSV stay |
| 6 | A reopened round with no date hid an overdue one | Dated rounds come first |
| 7 | Somebody made a Reader kept papers they cannot finish | Shown, and moved by the sweep |
| 8 | The sick note words refused a hospital's name and missed two spellings | Corrected, with examples in the test |
| 9 | The task list may show the old owner for up to a minute after a removal | Accepted: the cache's own limit |

**Verdict: BLOCKED**, on what this session cannot produce: a lawyer's answers to
questions 70 to 77 of the roadmap, and proof in production. Nothing else is open.
