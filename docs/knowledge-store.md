# Knowledge store

The knowledge store holds a tenant's indexable text as embedded paragraph
chunks, in Postgres with pgvector, and serves similarity search to agents and
the assistant through one read tool, `search_knowledge`. It indexes five
sources (`KNOWLEDGE_SOURCE_MODELS`, `src/app-layer/services/knowledge-sources.ts`):
the text of **approved policy versions**, **evidence files**, **controls**,
**saved questionnaire answers** and the **notes** of the workspace's vault. A
source is searched only once an evaluation has measured it, which today is all
five. The phased design, and what comes after it, is in `docs/ai-architecture/weaviate.md` and
`docs/ai-architecture/nemotron-retriever.md`; this page describes what is
built.

The store is **off by default** and does nothing until a deployment turns on
both of its switches: `VECTOR_STORE_BACKEND=pgvector`, and an embedding route,
`AI_EMBED_LOCAL_BASE_URL` with `AI_EMBED_LOCAL_MODEL` and
`AI_EMBED_LOCAL_DIMENSIONS`. Either missing is a named refusal that reads and
writes nothing; it is never an empty result.

## Tables

`prisma/schema/knowledge.prisma`, migration
`20261115190000_knowledge_vector_store`:

| Model | Holds |
|---|---|
| `KnowledgeChunk` | One paragraph of one source row: `(sourceModel, sourceId, chunkIndex)`, the chunk's text (encrypted at rest through the Epic B manifest), its content hash and the chunker revision |
| `KnowledgeChunkEmbedding` | One embedding model's vector of one chunk: the model, its dimensions, the chunk's content hash and the vector. Never text |

Both tables are tenant-scoped under row-level security, as every tenant table
is ([row-level security](./rls-tenant-isolation.md)), and every statement also
filters on `tenantId`. The `embedding` column is the untyped `vector`, so one
table holds every model; each model has a partial HNSW index over its own cast
(`vector_cosine_ops`). Only `src/app-layer/repositories/vector/pgvector-store.ts`
names the embedding table (ESLint `local/vector-store-single-seam`), and it
probes for the extension (0.8.0 or later) and the table before its first
statement, refusing `PGVECTOR_NOT_INSTALLED` when either is missing. Every
Postgres in the deployment runs the `postgres-pgvector` image.

### Whose a chunk is

Both tables carry `sourceModule` and `moduleScopeId` (migration
`20270224110000_knowledge_module_rows`). NULL in the first is a chunk of no
module, which is every row of GRC's sources. A chunk of the PM module's names it
there, and its project in `moduleScopeId` ("A module's sources" below).

- **The database hides a module's rows** from a transaction that does not hold the
  module (the restrictive policy `module_visibility`, as on `Task`), so a
  workspace that loses the module stops reading them at once and gets them back
  with it.
- **A search says whose rows it wants** (`moduleRows` of `VectorRepository.search`).
  Saying nothing means those of no module, which is what `search_knowledge` asks.
  A module names itself, the scopes the caller may see now, and whether rows of
  no scope count too.
- **A module's rows are read exactly, however many.** The HNSW graph
  (`…_no_module_idx`) holds the rows of no module alone. A module had a graph of its
  own, and it lost the texts that resemble no others: 66 in 100 of the nearest
  passages were found through it
  ([note](implementation-notes/2026-12-27-module-search-reads-every-passage.md)).
  A query of one's own that names neither kind reads every vector of the workspace.
- **The vector takes both values from its chunk** at each write; a caller of the
  store cannot name them. A move to another scope therefore changes the chunk and
  its vectors together, in one transaction that holds the chunk, and a write of a
  vector holds its chunk too.

## Indexing

The `knowledge-index` job indexes one source row
(`src/app-layer/services/knowledge-index.ts`); it is the only writer of chunks
and vectors outside tests. In one transaction under the tenant's RLS context it
reads the row through its source reader (`knowledge-sources.ts`), cuts it into
paragraphs (`paragraph@1`, `src/lib/knowledge/paragraph-chunker.ts`) and makes
the stored chunks exactly those. It then embeds only the chunks whose vector for
this model is missing or was computed from other text, eight at a time, and
upserts each batch as it returns.

- **Idempotent.** A second run over an unchanged source embeds and writes
  nothing (`UNCHANGED`); a run interrupted between batches leaves what it
  finished, and the next run embeds the rest.
- **Deletes follow the source.** A position the source no longer has is
  deleted, a changed position is replaced (its vectors go by cascade), and a row
  that is no longer indexable — gone, unapproved, soft-deleted — loses all its
  chunks.
- **Every run has one named outcome**, counted on `knowledge_index.runs`; none
  of the refusals reads as success.

Approving a policy version enqueues the job for it, and soft-deleting a policy
enqueues it for the policy's versions, so their chunks leave the index then
rather than at the 90-day purge. Because a chunk names its source
polymorphically, no foreign key removes it with the source: the `data-lifecycle`
purge and the admin's manual purge call `knowledge-purge.ts` before they
hard-delete a row, and the tenant purge removes both tables with everything
else.

### Vault notes

A workspace may hold one vault of Markdown notes (`KnowledgeVault`,
`KnowledgeNote`). The `notes-index` job (`src/app-layer/jobs/notes-index.ts`)
indexes them with the same function, one after another and at most 25 a run,
and queues itself while notes remain. Finishing an import and deleting the
vault both queue it, as does a batch that changes a note the vault held, and a
workspace has one such job at a time.

- **A note says itself whether the index covers it.** `indexedDigest` is set
  only while the note's text is still the text the run read, and a changed note
  loses it. A note without it is not cited.
- **A new note waits for its import to finish.** Until then the job leaves it out,
  and cancelling the import deletes it.
- **A passage that reads as an order to an AI model is left out.** The rest of the
  note is stored and found, and the number of passages left out with it. An
  ordinary sentence can still be taken for an order ("use the ticket tool to
  report an incident"). Importing the notes again screens them with the rules as
  they are then, so a passage an older rule left out comes back. A note
  holding something shaped like a secret is not stored at all.
- **A note that fails does not stop the others.** The next run goes on after it.
  A walk that indexed nothing ends as a failure naming how many notes are left,
  and a run that indexed nothing while the embedding service or the store was
  down is retried by the queue, three attempts in all.
- **Only an Owner, an Admin or an Editor finds notes**: the write tier with the
  evidence view and download grants (`assertCanSearchEvidenceFileText`).
- **A passage's hash is not keyed.** `KnowledgeChunk.contentHash` is a plain
  SHA-256 of the passage, as for every source. A note's first passage holds its
  folder and name, and a note can be one line. So somebody with a copy of the
  database and no key can test a guess of both together. The digests on
  `KnowledgeNote` are keyed and allow no such test.
- **Search returns notes because a committed record measured them**
  ([ragas.md](ai-architecture/ragas.md), "Controls, saved answers and notes in
  the evaluation"). When the
  retriever changes and no record covers it, search returns none and starting an
  import is refused, until one does.

### A module's sources

A granted module may offer texts of its own to the store. It declares them in
`src/lib/modules/<module>/knowledge-sources.ts`
(the contract is `src/lib/modules/knowledge-source-types.ts`); the registry
`src/lib/modules/knowledge-sources.ts` names every declaration. A source has a
name, unique among every module's and GRC's, and three functions: `read` gives the
index a record's text and scope, `cite` gives a caller the title and link of the
records they may see now, and `mayRead` says whether they may read the kind at
all. `cite` decides what a search shows. What the store files is only used to
narrow the search before it.

The PM module declares four (`src/app-layer/usecases/pm/knowledge-sources.ts`):

| Source | Text | Scope |
|---|---|---|
| `WorkItem` | title and description | its project |
| `WorkItemComment` | the comment, of at least four words | the item's project |
| `Page` | title and body, a canvas's shapes included | its project, or none |
| `PageComment` | the comment, of at least four words | the page's |

`src/app-layer/usecases/module-knowledge.ts` is what a module calls:

- **`indexModuleSources`** indexes a list of records with the same code as every
  other source, embedding two passages at a time so that a search waits less for
  the service. It needs the deployment's switch for the module (`PM_KNOWLEDGE` for
  PM), the module held by the workspace, the store and an embedding route, and
  names the one that is missing. It stops after a number of passages, or when
  three records in a row met a dead service, and says for each record whether the
  index now covers it.
- **`moveModuleSources`** takes the passages of a moved record to its new scope in
  the move's own transaction. Changing one vector writes the HNSW graph again
  (about 4 ms), so more than 50 passages stay, and the next run moves them
  without embedding.
- **`deleteModuleSources`** deletes the passages of purged records, by record or by
  scope. No foreign key does it.

The last two ask no switch: what is stored stays true while the index is closed.
`pm."KnowledgeSource"` keeps, per record, whether the index has its text as it is
now or is due to read it again.

**What keeps the PM module's passages true:**

- **Every write marks its text.** The repository method that writes a title, a
  description, a page or a comment says so (`knowledge-marks.ts`), and one
  statement at the end of the transaction makes all of them due in two minutes.
  A guard holds every such method to it
  (`tests/guards/pm-knowledge-mark-seam.test.ts`).
- **A move takes the passages along and a purge removes them**, in its own
  transaction (`knowledge-records.ts`). A deleted project's passages stay until
  the project is purged; `cite` shows none of them meanwhile, and a restored
  project has them at once.
- **`pm-knowledge-index`** runs every quarter of an hour while the switch is on:
  one workspace at a time in the whole deployment, 200 passages a run by day, and
  from 22:00 to 06:00 (`NOTIFICATIONS_TZ`) until nothing is due. A text that
  cannot be indexed is tried again after 15 minutes, then after twice as long
  each time, at most a day.
- **`pm-knowledge-upkeep`** runs every night. It finds the texts the index does not
  know, which is also the first fill, the ones an older revision built, and
  passages whose record is gone.

**Search by meaning over them** (`src/app-layer/usecases/module-knowledge-search.ts`,
`searchModuleKnowledge`) embeds a query and answers with the nearest passages, for a
page of the module one a record:

- The module says which of its scopes the caller sees now and how similar a passage
  must be. The sources the caller may not read (`mayRead`) are left out. Both only
  narrow the search. What is shown is decided by `cite`, for every hit, on the
  primary database.
- **No stored text is shown.** The store says which passage is near, by its hash. The
  passage is then cut from the record as it is now, and dropped when the record no
  longer says it. So text that was removed is not shown while the index waits for its
  next run.
- A query is at most 500 characters, is given up after 1.5 seconds, and no transaction
  is open meanwhile. A statement of the search may run for 1.5 seconds in the database
  (`statementTimeoutMs`).
- Every state in which it cannot search is a named answer (`answered: false`), never an
  empty list. The log line has the reason, never the query.

The PM module joins it with its search by words (`src/app-layer/usecases/pm/related.ts`)
behind two routes, `GET /pm/search/related?q=` and `GET /pm/work-items/<id>/related`,
limited together to 30 requests a minute for one person. The search page shows "Related
by meaning" below its results, and an item at the end of its Links tab. With the switch
closed neither asks for it. With no answer the search page stays as it was, and the item
says so. How similar is similar enough is one number, `MIN_SIMILARITY`
(`src/lib/pm/search/related.ts`): 0.77, as the similarity report of 27 December 2026
read it.

**The same search as a tool.** `pm_find_related` gives agents and the assistant the
passages near a question (`src/app-layer/usecases/pm/related-passages.ts`):

- **It is offered only with an evaluation record**, as `search_knowledge` is
  (`resolveModuleKnowledgeMount`, `src/app-layer/services/knowledge-search-mount.ts`):
  the newest committed record of the module's own retriever revision holds every floor.
  The similarity floor is a term of that revision. With no record the tool is in no
  catalogue, and a run that was granted it says why it is withheld. With `PM_KNOWLEDGE`
  closed it does not exist. **No record is committed, so today it is offered nowhere.**
  How one is made: [ragas.md](ai-architecture/ragas.md), "The module's own set".
- **The gate is asked again by the search** (`forTool`), against the floor and the model
  it is about to search with. Another one is `NOT_EVALUATED`, never a search.
- **It gives passages, not records.** An item's own text and a comment on it are two
  hits, because the model answers from the text.
- **Agents, runs and API keys get work items and their comments only.** A signed-in
  person who asks the assistant also gets pages, where they may read them
  (`mayReadPagesByTool`, `src/app-layer/policies/pm/page.ts`, the one place that decides
  it). The funnel says whether the assistant asked (`McpToolCaller`), because a run that
  no registered agent carries has the context of the person who started it.
- **30 searches a minute for one person** over everything that acts for them: the
  assistant, the agents' runs they started and their keys. Over it, the answer is
  `available: false` with its reason. So is every other state in which it cannot search.
- The passages are people's text: the tool funnel marks them as untrusted and scans them.

`scripts/pm-seed-scale/measure-knowledge.ts` measures recall and time on the scale seed.

### Rebuild and backfill

`scripts/knowledge-reindex.ts --tenant=<slug-or-id>` rebuilds one tenant's
vectors from its stored chunk text (`reindexTenantKnowledge`). It is also how a
new embedding model is introduced: configure the model, run the script per
tenant, and the old model's rows are left as they are.

It rebuilds the vectors of no module and leaves a module's alone;
`--module=<crm|erp|pm>` rebuilds that module's alone. It refuses a module the
workspace does not hold (`MODULE_NOT_HELD`).

`scripts/knowledge-backfill.ts` offers the index the rows stored BEFORE it was
turned on, which no write path revisits: approved versions of live policies,
live and applicable controls, the newest saved answer to each question and
files a live evidence record holds, where the row has no chunk, and vault notes
the index does not cover
(`backfillTenantKnowledge`). It enqueues the same `knowledge-index` job the
write paths enqueue (files in the nightly parser window, the rest at once), one
`notes-index` job for all the notes of a workspace, and
the job decides, per row, whether it belongs in the index. Without `--confirm`
it only plans. It prints tenant slugs, counts and codes, and it stops at 500 rows
of each source but notes per tenant per run, saying so (`truncated`). The production image
carries it bundled: `node dist/knowledge-backfill.mjs --all [--totals]
[--confirm]` in the `worker` container.

**It has to be run once after the deploy that carries migration
`20261224130000`.** A saved answer is now indexed as its question and its answer
with no label before either, because the content guard reads a line that begins
with "Answer:" as an order to the model. The migration removed the passages
that held the old text, and this command queues the answers again.

For the files it finds missing it also says how each one's last run ended
(`unindexedFiles`, grouped, PDFs apart from other files), read from the queue:

| `lastRun` | Meaning |
|---|---|
| `QUEUED` | a run is waiting, for the parser window or for a retry, or is running |
| an outcome and its codes, with the UTC `day` it ended | the last run failed: `PARSE_FAILED (TIMEOUT)`, or `PARSE_WITHHELD (<rule ids>)` when the AI guard refused the document's text, naming the guard's rules and never the text |
| `STALLED`, `UNNAMED` | the worker died during the run; or the run threw, and its message is not repeated |
| `NONE_ON_RECORD` | the queue holds no failed run of it. It keeps a limited number of failed jobs, so this is not "never tried" |

A file whose run failed is not offered again by itself: the nightly window
parses what was queued, and only this command (or storing the file again)
queues it again. On production that is two named `VM apply` actions, each
approved by the owner: `knowledge-backfill-preflight` prints the report above,
and `knowledge-backfill` prints it and then queues what is missing
([deployment.md](./deployment.md), "Named changes without a key"). Both run it
with `--totals`, which prints one line for the whole deployment, names no
workspace and withholds an error's message, because their log is public.

## Search: `search_knowledge`

`search_knowledge` is an MCP read tool (`src/lib/mcp/tools/knowledge-tools.ts`)
behind the usecase `searchKnowledge`. It embeds the question on the same route,
searches this tenant's vectors by cosine similarity, and returns up to `limit`
passages (default 5, at most 20), each with its score and the record it cites.
It searches only the source models the caller may read under that source's own
read policy, so a source the caller cannot read never crowds out the hits it
can. A hit is dropped when its chunk no longer reads, when its text no longer
hashes to what its vector was computed from, or when its source has no citation.

**The tool's description is pinned per workspace.** The first call in a
workspace records the description the model was given, and a build that changes
it is refused there (`tool_manifest_unapproved`) until an administrator reads
the new text and approves it: an agent's **Tools** tab, under **Tool definition
pins**, which covers every agent of the workspace. The description therefore names no source beyond policies and
evidence files, and says "other text" for the rest, so a new source changes
nothing here. `tests/unit/knowledge-search-tool.test.ts` pins its hash.

The text it returns is tenant-authored and untrusted. Every engine reaches the
tool through `runGuardedTool`, which scans the result with the input and egress
guards before the model sees it, and a flagged result latches the run's review.

**The tool is offered only when an evaluation record vouches for the retriever**
(`src/app-layer/services/knowledge-search-mount.ts`):

| State | When | Effect |
|---|---|---|
| `ABSENT` | The store or the embedding route is off | Nothing is offered or read |
| `UNMOUNTED` | Both are on, and no committed RAG evaluation record for this retriever revision passes | The tool is absent from every catalogue, and a run that would have been offered it records `RETRIEVER_NOT_EVALUATED` |
| `MOUNTED` | The newest record for this revision passes | The tool is offered |

A record lives in `evals/rag/records/` and answers an authored set in
`evals/rag/sets/`. Its retrieval figures are recomputed from each case's raw
probe and held to the floors in `src/lib/ai/evals/rag-retrieval-floors.ts` —
recall@10 at least 0.95 of an exact scan, p95 latency at most 300 ms at k = 10
(owner decisions D-L4-9, 2026-11-12, and 2026-11-16) — the same floors the Ragas
nightly reads. The newest record decides, passing or not. The committed records
vouch for the production revision, so on a deployment with both switches on and
that revision the tool is `MOUNTED`. A record also says which sources its corpus
held, and the gate opens a source only when the record measured it
(`measuredSources`). Controls, saved questionnaire answers and notes also need
a reading of their own met (`readSourceFloors`); missing it leaves that source
closed and closes nothing else.

**Who finds what** (`KNOWLEDGE_SOURCE_READ_POLICY`): a policy's passages, whoever
may read policies; a control's and a saved answer's, whoever may read controls,
so Readers and Auditors too; an evidence file's and a note's, only the write tier
with the evidence view and download grants.
