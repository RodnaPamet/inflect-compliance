/**
 * # Performance expectations (Epic B.1)
 *
 * The numbers that matter for production sizing. Reach for the runbook
 * (`docs/epic-a-security.md` cross-references this layer) if a
 * regression investigation needs them.
 *
 * These are a RECORD, not a gate. `tests/unit/encryption-middleware.perf.test.ts`
 * asserts the WORK each shape costs — one decryption per encrypted
 * field, zero crypto for a model with no manifest fields — because the
 * latency ceilings it used to carry were measured, on 2026-09-06, to
 * return a LOAD-DEPENDENT verdict on a 10x regression in the decrypt
 * hot path: the same mutation passed every ceiling on an idle box and
 * failed one of them on a contended one. The mutation runs are written
 * up in that file's header.
 *
 * Ranges below are what an 8-core dev box read across several
 * `--runInBand` runs of the pre-2026-09-06 benchmarks. They are given
 * as ranges because that spread — on one machine, on one commit — is
 * the whole reason the ceilings went. A shared CI runner is several
 * times slower again, and that is not a regression.
 *
 * | Scenario                                     | Observed |
 * |----------------------------------------------|---------:|
 * | Raw `encryptField` / `decryptField`          | 20-45 µs / 12-36 µs |
 * | Single-row detail (3 fields)                 | 0.04-0.09 ms |
 * | List of 100 rows × 2 encrypted fields        |  2.4-3.6 ms |
 * | List + 10 nested comments per row (1000 ops) |    15-22 ms |
 * | Write with nested `createMany` of 50         |  0.9-1.3 ms |
 * | Walk 100 rows of a NON-encrypted model       |  0.7-1.5 ms |
 * | Middleware overhead vs raw decrypt (100×2)   |     11-46% |
 *
 * **Expected overhead:** the traversal costs a fraction again on top of
 * the bare AES-GCM work on realistic list workloads — the samples above
 * ranged 11-46%, which is itself a reminder not to read a single
 * reading as a number. A later sample on the same box came out at
 * -10%: the figure is a difference of two separately-timed runs, so it
 * can go negative, and no floor should be read into the low end of that
 * range. Every row here can be exceeded on a busier machine without
 * anything having regressed. The traversal + per-value guard (`isSealedEnvelope`)
 * fits comfortably inside the headroom of a typical request, and the
 * fast-path early-exit on nodes with no manifest field names means
 * included `User` / `Tenant` / framework-library relations cost
 * almost nothing (a single `Set.has` per node).
 *
 * **Where encryption overhead is acceptable:**
 *   - Every tenant-scoped API route — decryption of N×M fields per
 *     response is bounded by the network-response-size budget, which
 *     dominates the total latency.
 *   - Background jobs (compliance digest, evidence expiry sweeps) —
 *     they tolerate higher per-row cost because they don't affect
 *     request latency.
 *   - PDF exports — one-shot, operator-tolerant.
 *
 * **Where it should be watched:**
 *   - Very large list pages (10k+ rows) — paginate, don't fetch all.
 *     Current cursors in `@/lib/pagination` already cap at 100.
 *   - Dashboards that aggregate across an encrypted column — don't.
 *     Move aggregation to a plaintext analytics column (e.g.
 *     `Risk.score` / `Risk.status`) per the manifest's "fields
 *     explicitly excluded" section.
 *
 * # Epic B.1 — Encrypted field manifest.
 *
 * Lists business-content fields that the Prisma encryption middleware
 * (`src/lib/db/encryption-middleware.ts`) encrypts at rest. The manifest
 * drives encrypt-on-write and decrypt-on-read; no other code path
 * should consult these columns without going through the middleware.
 *
 * **Enforcement — this manifest is opt-OUT, not opt-in-by-memory.**
 * `tests/guardrails/encryption-manifest-coverage.test.ts` scans the live
 * Prisma schema and fails CI if any tenant-scoped `String` column whose
 * NAME looks sensitive (note / comment / description / summary / … — see
 * the guard's `SENSITIVITY_HEURISTIC`) is neither listed here NOR
 * justified in that guard's `NOT_SENSITIVE` allowlist with a written
 * reason. So a new sensitive column can no longer silently ship
 * plaintext just because nobody remembered this file: the author must
 * consciously encrypt it (add it below) or record why it stays
 * plaintext. Widen the heuristic there as new sensitive shapes appear.
 *
 * Pattern: **in-place encryption**. Unlike the PII middleware
 * (`src/lib/security/pii-middleware.ts`) which uses dual `*Encrypted`
 * sibling columns, the Epic B business-content fields are encrypted
 * into the same column that holds the plaintext today.
 *
 *   - No schema change required to ship the middleware. Existing
 *     rows stay plaintext until their next update (at which point the
 *     middleware rewrites them as ciphertext).
 *   - The one-shot backfill migration (later Epic B phase) iterates
 *     every row and `encryptField()`s each listed field in place.
 *   - A write always encrypts: what a caller hands over is text,
 *     also when it begins with an envelope prefix. A writer that has
 *     ciphertext to store (the rotation sweeps, the backfills) uses
 *     raw SQL, which the middleware does not see.
 *   - A read opens a value only when it has the shape of an envelope
 *     (`isSealedEnvelope()` in `encryption.ts`), so rows that are
 *     still plaintext are returned as they are.
 *
 * **Fields DELIBERATELY NOT in this manifest:**
 *   - PII fields (email, name, phone, tokens) — already handled by
 *     `pii-middleware.ts` with the dual-column convention.
 *   - `Risk.description`, `Policy.description`, `Evidence.content` —
 *     searched via `contains` LIKE in their repositories. A product
 *     decision on whether to sacrifice substring search for
 *     encryption is still pending. If ever added here, the
 *     RiskRepository / PolicyRepository / EvidenceRepository search
 *     branches must be removed in the same PR.
 *   - Operational keys (status, category, severity, FKs, dates) —
 *     load-bearing for filters, joins, and indexes.
 *   - Global library tables (Framework, Clause, ControlTemplate,
 *     PolicyTemplate, QuestionnaireTemplate, RiskTemplate) — no
 *     tenant-specific content, zero breach value.
 *   - `AuditLog.*` — append-only hash-chained audit trail. Encrypting
 *     would break `entryHash` integrity; investigation needs
 *     plaintext anyway.
 *
 * **Per-tenant keys (later Epic B phase):** the manifest shape is
 * stable across that change; only the envelope emitted by
 * `encryptField()` grows a `<tenantKeyId>` slot. The version prefix
 * in the ciphertext discriminates — readers keep working.
 */

/**
 * Map from Prisma model name → list of string fields to encrypt.
 * Field names match the Prisma schema exactly.
 *
 * Adding a new field requires:
 *   1. Append to the list here.
 *   2. Verify it's not used in a `contains` / `startsWith` /
 *      `orderBy` in any repository. If it is, either move the
 *      repository off the search (preferred) or skip this field
 *      (record the skip in the guard's `NOT_SENSITIVE` allowlist).
 *   3. Extend `tests/unit/encryption-middleware.test.ts` with a
 *      write-then-read round-trip assertion for the new field.
 *   4. Backfill existing rows as a follow-up migration before the
 *      next tenant writes to the column.
 *
 * If you instead add a NEW sensitive-shaped column and decide it does
 * NOT need encryption, the coverage guard
 * (`encryption-manifest-coverage.test.ts`) will fail until you justify
 * it in its `NOT_SENSITIVE` allowlist — that is the intended opt-out.
 */
/**
 * IntegrationConnection is DELIBERATELY ABSENT from this manifest.
 *
 * Its credentials do not live in a manifest-managed column: they go through an
 * explicit `secretEncrypted` field, sealed by `usecases/integrations.ts` as
 * `sealTenantSecret(tenantId, JSON.stringify(input.secrets))` and opened at the
 * read.
 * That is a separate, working mechanism, and both rotations reach it through
 * `TENANT_SEALED_COLUMNS` below (#5942, #5969) rather than through this map.
 *
 * Do not "fix" the omission by adding `configJson` here. `configJson` is the
 * PUBLIC half of a connection — hostnames, thresholds, feature toggles — and
 * the admin UI renders it as ordinary form fields. Encrypting it would break
 * that rendering while protecting nothing that is not already protected, and
 * it would hide the real invariant, which is that a credential must never be
 * declared in `configFields` at all.
 *
 * That invariant is enforced by
 * `tests/guards/integration-credential-placement.test.ts`.
 */
/**
 * Columns sealed EXPLICITLY by the code that writes them, outside this
 * manifest, so the encryption extension never touches them (#5942, #5969).
 *
 * Every read and write goes through `sealTenantSecret` / `openTenantSecret`
 * (`src/lib/security/tenant-sealed.ts`), which seal under the workspace's own
 * key (`v2:`) and still read the `v1:` master-key values written before. Both
 * rotations walk this map: the per-workspace key rotation
 * (`jobs/tenant-dek-rotation.ts`) rewrites the `v2:` values, and the master-key
 * rotation (`jobs/key-rotation.ts`) re-seals the `v1:` ones through
 * `sealTenantSecret`.
 *
 * A column sealed outside this manifest and outside this map is reached by
 * neither rotation, and the master-key runbook's last step (retiring
 * `DATA_ENCRYPTION_KEY_PREVIOUS` once every tenant reports zero `v1:` rows)
 * then makes it unreadable: the report was true of the lists and false of the
 * database, the defect #5070 found for the PII columns and #5942 for this one.
 * `tests/guards/tenant-sealed-columns.test.ts` fails on a seal or a read of a
 * column that bypasses the helpers.
 */
export const TENANT_SEALED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
    // Every integration's credentials: OAuth client secrets, API keys, bearer
    // tokens, refresh tokens. Read at every sync, call and test of a connection.
    IntegrationConnection: ['secretEncrypted'],
};

export const ENCRYPTED_FIELDS: Readonly<Record<string, readonly string[]>> = {
    // ─── Tenant security settings ──────────────────────
    //  Epic C.4 — audit-stream HMAC secret. URL stays plaintext so DBAs
    //  can audit which tenants are forwarding to which SIEM without
    //  holding the decryption key.
    TenantSecuritySettings: ['auditStreamSecretEncrypted'],

    // ─── Automation ────────────────────────────────────
    //  The WEBHOOK HMAC signing key. Previously lived in
    //  `actionConfigJson.secretRef` — a plain JSON column — despite the type
    //  documenting it as "never the raw secret". Beside it, the WEBHOOK
    //  address and header values as one JSON string; `actionConfigJson` holds
    //  only their masked form (`src/lib/automation/webhook-mask.ts`).
    AutomationRule: ['webhookSecretEncrypted', 'webhookDestinationEncrypted'],

    // ─── Personal calendar connection (#5937) ──────────
    //  The user's Google / Microsoft OAuth payload (access token, refresh
    //  token, expiry) as ONE JSON string. Written explicitly under the global
    //  KEK (`v1:`) until #5937, which left it outside both rotation sweeps; in
    //  the manifest it is sealed under the tenant's DEK (`v2:`) and swept by
    //  both. Pre-move `v1:` rows read through the per-value dispatch and are
    //  rewritten `v2:` on their next write. `usecases/user-calendar-connection.ts`
    //  is its only reader and writer, and an empty string marks a revoked row.
    UserCalendarConnection: ['tokenEncrypted'],

    // ─── The Islestone module's calendar sync (A18a) ─────
    //  A member's Google / Microsoft OAuth payload for the module's own
    //  calendar connection, as ONE JSON string, sealed under the tenant's DEK.
    //  NULL once the provider refused it; deleted with the row by the teardown.
    //  `repositories/pm/CalendarSyncRepository.ts` is its only reader and writer.
    CalendarConnection: ['tokenEncrypted'],

    // ─── Slack in the Islestone module (A38b) ─────
    //  A connected Slack workspace's name, another product's text, and the bot
    //  token that acts there. NULL once Slack stopped the connection; the token
    //  is read by its teardown alone.
    ChatConnection: ['workspaceNameEncrypted', 'tokenEncrypted'],
    // … and the name of a Slack channel rules post to (A38e): a private one's is its members' own.
    ChatChannel: ['channelNameEncrypted'],

    // ─── The Islestone module's files (A31a) ─────
    //  A file's name is what the person called it, and an allowance's reason is
    //  free text. Everything else of a file is an id, a size, a hash or a type.
    StoredFile: ['fileName', 'allowReason'],
    FileUpload: ['fileName'],
    //  An idempotent API request keeps its first answer for a day (Islestone
    //  module A37b): a work item, a comment, a link, as the API sent it.
    ApiIdempotentRequest: ['responseBodyEncrypted'],
    //  A webhook's URL (its query may hold a secret), its signing secrets, and
    //  a delivery's body, which names an item (Islestone module A37c).
    Webhook: ['urlEncrypted', 'signingSecretEncrypted', 'previousSigningSecretEncrypted'],
    WebhookDelivery: ['payloadJson'],

    // ─── The Islestone module's imports (A39a) ─────
    //  The file's name, header, first rows and mapping; each row as the file
    //  held it; and a person's name or address as the file wrote it.
    WorkImport: ['scopeEncrypted', 'mappingEncrypted'],
    ImportStagedEntity: ['payloadEncrypted'],
    ImportPersonMatch: ['displayNameEncrypted'],
    //  A connected Jira site's email and API token (A39d) or a Linear key (A40a),
    //  read only to make a request, and a change the source recorded: names and values of an issue.
    ImportSource: ['credentialEncrypted'],
    ImportedChange: ['changeEncrypted'],

    // ─── The Islestone module's automation rules (A35a) ─────
    //  What the rule does, as JSON text: a comment's words, a notice's, a new
    //  item's title. An event of the outbox holds ids and names of fields only.
    PmAutomationRule: ['actionConfigJson'],

    // ─── Work IQ delegated token (Agent 365 Step 5) ─────
    //  A member's Microsoft access token, issued for the customer's blueprint,
    //  held for ONE run and deleted when that run settles (owner decision of
    //  2026-12-13: no refresh token, nothing kept past the run).
    //  `usecases/agent-365-work-iq.ts` is its only reader and writer.
    Agent365WorkIqToken: ['tokenEncrypted'],
    //  The tool definitions a reviewer read from a Work IQ server with their
    //  own sign-in (Step 5b2), kept 15 minutes for pinning. Server-authored
    //  text; no token. `usecases/agent-365-work-iq-tool-review.ts` is its
    //  only writer.
    Agent365WorkIqToolCatalogue: ['toolsJson'],

    // ─── JML identity writes ───────────────────────────
    //  `detail` is free text about a NAMED person's access change: the
    //  provider's rejection message for a failed disable, or the human reason a
    //  change was reverted. Provider errors routinely echo the UPN and object
    //  id back, and a reverted-on-rehire note is written by a person.
    //
    //  No backfill was needed — the table shipped with this entry, so no row
    //  ever held plaintext here.
    //
    //  `priorStateJson` is NOT here and cannot be: this manifest encrypts
    //  STRING fields only. It holds structured directory attributes
    //  (`accountEnabled`, `userAccountControl`, group names) rather than
    //  credentials, and the table is RLS-scoped. If a provider is ever added
    //  whose prior state includes a secret, that field must move to the
    //  explicit `secretEncrypted` shape IntegrationConnection uses, not into
    //  this list.
    IdentityWriteJournal: ['detail'],

    // ─── Legacy access recertification (Step 4b) ──────
    //  `justification` is free text a REVIEWER typed about a named person — why
    //  this login is that contractor, why this service account belongs to that
    //  team, why they overrode the engine. It routinely names the individual.
    //
    //  Note what is NOT here: `signalsJson`. That is the engine's own evidence —
    //  signal kinds, scores, the columns a match rested on — which the review
    //  surface renders and a reviewer filters on. Encrypting it would make the
    //  one field that explains a decision the one field nobody can query, and it
    //  carries no free text.
    LegacyIdentityAlias: ['justification'],

    // ─── Agent-driven external writes (#2861) ──────────
    //  `detail` for the same reason as `IdentityWriteJournal.detail` one entry
    //  up: it is the far end's rejection message, and third-party errors
    //  routinely echo the record they refused back at you.
    //
    //  `argumentsJson` and `priorStateJson` DEPART from the identity journal,
    //  which leaves its `priorStateJson` unencrypted, and the departure is the
    //  point rather than an inconsistency. That decision turned on CONTENT —
    //  "structured directory attributes (`accountEnabled`,
    //  `userAccountControl`, group names) rather than credentials" — and this
    //  column holds whatever an ARBITRARY third-party system returns for the
    //  object being changed. The first writable far end here is an HRIS, where
    //  a contact-details record is a person's work email, personal email and
    //  phone numbers. Same RLS scoping, different content, so the reasoning
    //  does not carry.
    //
    //  Both are `String` columns of serialised JSON rather than `Json`, because
    //  this manifest encrypts STRING fields only — the same reason
    //  `AgentProposal.payloadJson` and `WorkflowStep.inputJson` are strings
    //  despite their names. No repository searches either column, and the table
    //  is new, so nothing needs backfilling.
    ExternalWriteJournal: ['detail', 'argumentsJson', 'priorStateJson'],
    // Operator free text saying WHY an account must never be offboarded. It
    // routinely names a person or the purpose of a credential — "Alice's
    // break-glass admin", "shared ops mailbox, do not disable" — which is the
    // same shape as IdentityWriteJournal.detail one line up. No repository
    // searches it, and the column is new, so nothing needs backfilling.
    ConnectedIdentityAccount: ['protectionReason'],

    // ─── Risk ──────────────────────────────────────────
    //  `description` omitted — searched via RiskRepository `contains`.
    Risk: ['treatmentNotes', 'threat', 'vulnerability'],

    // ─── Asset vulnerability (CVE↔asset link) ──────────
    //  Analyst note may describe exploitation status, compensating
    //  controls, or why a CVE is a false positive on this asset —
    //  confidential security context. The CVE catalog itself is public
    //  reference data (Cve table), so only the per-tenant note encrypts.
    AssetVulnerability: ['note'],

    // ─── Scanner finding (DevSecOps ingestion) ─────────
    //  A scanner message can quote the offending source line, a leaked
    //  secret (gitleaks), or an exploit payload (ZAP) — confidential and
    //  high attacker value. The run metadata (source/repoRef) is not
    //  content, so only the per-finding description encrypts. Mirrors the
    //  AssetVulnerability.note rationale in the same subsystem.
    ScannerFinding: ['description'],

    // ─── Business Impact Analysis (ISO 22301 / NIS2 continuity) ─
    //  Analyst notes can describe single points of failure, recovery
    //  gaps, and dependency weaknesses — a roadmap for an attacker who
    //  wants maximum disruption. Encrypt the free-text notes; the
    //  structured RTO/RPO/MTPD + impact profile are operational metrics,
    //  not secrets.
    BusinessImpactAnalysis: ['notes'],

    // ─── Loss-event register (RQ3-6) ───────────────────
    //  Loss narratives are confidential business content (customer
    //  data exposed, settlement amounts, vendor reputation): the
    //  attacker value if leaked is comparable to the Finding rows.
    LossEvent: ['description', 'justification'],

    // ─── Finding ───────────────────────────────────────
    //  Findings are audit artifacts — attacker value if leaked is high.
    Finding: [
        'description',
        'rootCause',
        'correctiveAction',
        'analysis',
        'verificationNotes',
        // #6036 — the reviewer's notes on a finding returned to its preparer.
        'reviewNotes',
    ],

    // ─── Evidence / review ─────────────────────────────
    //  Evidence.content omitted — searched via EvidenceRepository.
    //  Evidence.description is not searched, so it is encrypted (#5018).
    Evidence: ['description'],
    EvidenceReview: ['comment'],
    //  What a person wrote beside a file sent in pieces (title, description,
    //  folder…), as JSON, until its record is made. Named `uploadDetails`, a
    //  name no other model carries.
    StoredUpload: ['uploadDetails'],
    //  The same words beside a ZIP (folder, category), as JSON, from its arrival
    //  until 30 days after its import ended.
    ArchiveImport: ['importOptions'],

    // ─── Policy ────────────────────────────────────────
    //  Policy.description omitted — searched via PolicyRepository.
    //  The high-value target (the policy body itself) lives on
    //  PolicyVersion; encrypting it defends the real secret without
    //  breaking the list-page search UX.
    PolicyVersion: ['contentText', 'changeSummary'],

    // ─── Vendor ────────────────────────────────────────
    Vendor: ['description'],
    VendorDocument: ['notes'],
    // #6017 — the paraphrase of a control a vendor's report says the client
    // must operate. A description of the customer's own control environment.
    VendorClientControl: ['description'],
    VendorAssessment: ['notes'],
    VendorEvidenceBundle: ['description'],

    // ─── Tasks + comments ──────────────────────────────
    //  TaskRepository searches `title` + `key` only — `description`
    //  is safe to encrypt.
    Task: ['description', 'resolution'],
    TaskComment: ['body'],
    // Auditor step 8 (#6037) — a comment on a control, evidence, a finding or
    // an audit checklist item. Free text an auditor and a client exchange
    // about a weakness: exactly what an attacker reading a dump wants.
    // Sanitised on write (sanitizePlainText) and never searched or sorted on.
    // NULL once removed, so the CHECK `Comment_removed_has_no_body` tests
    // NULL-ness only, never the ciphertext.
    Comment: ['body'],
    // Auditor step 9 (#6038) — an evidence request. What the auditor asks for,
    // what the client says about what they gave, and why it was returned are
    // free text about a weakness under test. Sanitised on write; titles stay
    // plaintext because a request is named by them in emails and the bell.
    // `returnReason` is read for NULL-ness only by the CHECK
    // `AuditEvidenceRequest_returned_has_reason`, never for its value.
    AuditEvidenceRequest: ['description', 'responseNote', 'returnReason'],
    // Infleqt Audit 3b (#6237) — a web link a Client gave in answer to a
    // request. A URL's path or query can carry a credential (a share link's
    // token), so the address is ciphertext; the title stays plaintext because
    // the request page lists items by it. Validated as http(s) and refused if
    // sanitising would change it. Read for NULL-ness only by the CHECK
    // `AuditEvidenceRequestClientItem_kind_shape`.
    // Named `webAddress`, not `url`: the manifest is keyed by field name and
    // `ControlEvidenceLink.url` is an indexed lookup column.
    // Infleqt Audit 4Um (#6456) — what the client says the item is: free
    // text about its own business, sanitised and at most 500 characters.
    // Named `itemDescription`, a name no other model carries.
    AuditEvidenceRequestClientItem: ['webAddress', 'itemDescription'],
    // Infleqt Audit 4Ue (#6448) — the firm's notes on a request: free text
    // about the audit, never shown to the client. Sanitised on write; the
    // CHECK `AuditEvidenceRequestNote_text_present` reads it as non-blank
    // only, which every ciphertext is. Named `noteText`, a name no other
    // model carries, because the manifest is keyed by field name.
    AuditEvidenceRequestNote: ['noteText'],
    // Infleqt Audit 7a (#6255): why the stock list and the accounts differ, in
    // the auditor's words about the client's business. Sanitised, at most
    // `LEDGER_NOTE_MAX` characters, added once: the trigger
    // `audit_inventory_added_only` admits only the re-wrap of a key rotation.
    AuditInventoryLedgerBalance: ['ledgerDifferenceNote'],
    // Infleqt Audit 7b (#6256): the auditor's words about a test count (why so
    // many lines, why drawn again, why set aside, a note on a number), who
    // counted and who stood by for the client, what was not booked yet, and the
    // answers of the count memo as JSON. Sanitised and bounded; the same trigger.
    AuditInventoryCount: ['sizeReason', 'redrawReason', 'setAsideNote'],
    AuditInventoryCountPlace: ['notBookedYet', 'countedByNames', 'attendedByNames', 'countMemo'],
    AuditInventoryCountEntry: ['stockCountNote'],
    // Infleqt Audit 7b-2: why the auditor decided so about a difference, and what
    // they conclude, in their own words. The same trigger.
    AuditInventoryDecision: ['inventoryDecisionNote'],
    AuditInventorySignOff: ['inventoryConclusion'],
    // Infleqt Audit 7c: why a calculation was set aside. Set once with it; the
    // trigger `audit_inventory_set_aside` then admits only the re-wrap.
    AuditInventoryRun: ['setAsideNote'],
    // Infleqt Audit 7e part 2: why a cut-off test was set aside, and what the auditor
    // saw of a document (delivery terms, the paper). The same two triggers.
    AuditInventoryCutoffTest: ['setAsideNote'],
    AuditInventoryCutoffCheck: ['cutoffNote'],

    // ─── Compliance audits (model: Audit, not AuditLog) ────
    Audit: [
        'auditScope',
        'criteria',
        'auditors',   // legacy free-text "names" column
        'auditees',   // legacy free-text "names" column
        'departments',
    ],
    AuditChecklistItem: ['prompt', 'notes', 'evidenceRef'],
    // `AuditWorkpaper` (#3675) is deliberately NOT here, and that is its
    // encryption decision. The procedure catalogue binds every fact on a
    // workpaper to a code, an identifier or a count — no names, no e-mail
    // addresses, no tool arguments — so there is no conclusion TEXT: the
    // conclusion is a `TestResult` plus a basis code that a CHECK pins to
    // `^[A-Z][A-Z0-9_]{0,63}$`, and the unit ids the record contract admits
    // carry no space, `@` or `.`. The one text column, `populationDefinition`,
    // is the catalogue's own published definition, sanitised at the write seam.
    // Encrypting codes would defeat the equality reads a sampler and an
    // external auditor make (conclusion, procedure, period) and protect nothing
    // that is tenant prose. A future free-text column on this model is added
    // HERE, sanitised at `recordAuditWorkpaper`, and classified in
    // `tests/guardrails/sanitize-rich-text-coverage.test.ts`.
    //
    // `AuditWorkpaperSampleReview` (#3677) is deliberately NOT here either,
    // for the same reason one level up: internal audit's answer on a sampled
    // workpaper is CONCURRED / DISSENTED / INDETERMINATE plus stable dissent
    // CODES that a CHECK pins to their vocabulary, and every other text column
    // is an identifier, an epoch or a digest. There is no free-text column to
    // encrypt, by design — a note field is where a reviewer would quote the
    // workpaper's units into plaintext. A future free-text column is added HERE.

    // ─── Control test runs ─────────────────────────────
    ControlTestRun: ['notes', 'findingSummary'],

    /*
        ─── Audit-pack item snapshots (#5150) ─────────────

        `snapshotTestRun` freezes a completed run into an audit pack and copies
        `ControlTestRun.notes` and `findingSummary` — both encrypted above —
        into this column. The middleware has already DECRYPTED them by then, so
        the copy landed in plaintext: a database dump, a backup or the read
        replica exposed the tester's narrative that the source row protects, and
        neither the encryption-at-rest guarantee nor DEK rotation covered it.
        The executor's email is in the same object.

        Encrypting the COLUMN rather than dropping those two fields from the
        snapshot (owner decision): the notes and the finding summary are the
        most audit-relevant part of a test run, and a frozen pack that omits
        them tells an external auditor less than the live record does.

        Checked before adding, because this column is not only a test-run
        snapshot:
          - it is a `String` on `AuditPackItem` (audit-workflow.prisma), so the
            middleware encrypts it. The two SIBLING `snapshotJson` columns —
            `VendorEvidenceBundleItem` and `AccessReviewConnectedDecision` — are
            `Json`, which the middleware skips (`typeof value !== 'string'`), so
            this entry cannot reach them even through the name-keyed fan-out;
          - nothing filters or sorts on it. Every reader parses it in
            application code (`snapshotName`, `needsSnapshot`), and there are
            ZERO raw-SQL touches of `AuditPackItem`, so all 23 read sites go
            through the extended client and decrypt transparently — the pack
            export and the auditor share link included;
          - the other entity types that share the column (SOA_REPORT, FILE,
            ISSUE) carry no encrypted content. They are encrypted now too,
            which is incidental cost rather than benefit, and the price of the
            column being one shape for every item type.

        Rows written BEFORE this entry were plaintext, and nothing on the read
        or rotation paths changes that: the read path passes a value without a
        `v1:`/`v2:` envelope through (`isSealedEnvelope`), and both rotation
        sweeps select only values that already carry one. The nightly
        `audit-pack-snapshot-encryption` job (#5455) closes them: it encrypts
        every plaintext snapshot under its tenant's own DEK, holding the tenant
        row against a DEK rotation for each batch, and reports the column's
        plaintext count before and after.
    */
    AuditPackItem: ['snapshotJson'],

    // ─── Epic G-4 access review campaigns ──────────────
    //  Both columns can carry sensitive reviewer rationale that
    //  should be encrypted at rest:
    //  - AccessReview.description: campaign narrative ("Q1 2026
    //    SOC 2 access review — focus on engineering admin access").
    //  - AccessReviewDecision.notes: per-user justification for
    //    REVOKE / MODIFY ("Removed because user left engineering
    //    on 2026-04-15").
    //  Adding these to the manifest is also necessary because the
    //  fan-out write path encrypts any field NAMED `notes` (it
    //  appears on four other models). Without an explicit entry
    //  the read path wouldn't know to decrypt, returning the v2:
    //  ciphertext to callers.
    AccessReview: ['description'],
    // PR-6 — background-check result can quote adverse-action detail.
    BackgroundCheck: ['resultSummary'],
    AccessReviewDecision: ['notes'],

    // ─── Epic G-5 control exception register ───────────
    //  `justification` carries the rationale for accepting risk;
    //  surfaces in audit packs alongside the approver. The
    //  `rejectionReason` field is the parallel free-text capture
    //  on REJECTED rows. Both contain narrative that may name
    //  internal users / systems, so they're encrypted at rest.
    ControlException: ['justification', 'rejectionReason'],
    // DataSubjectRequest is deliberately NOT here (#5107, owner decision
    // 2026-11-13). The model is user-scoped with no `tenantId`, and the
    // middleware encrypts under the ACTING request's tenant DEK: a note written
    // from tenant A could not be read from tenant B, and the tenant-DEK
    // rotation sweep, which walks tenant-scoped rows, skipped the model and
    // then cleared the previous DEK, leaving its v2 ciphertexts unreadable for
    // good. Both columns are sanitised on write (`dsar-register.ts`), and
    // `rejectionReason` is a closed vocabulary. Values written while it was
    // listed are decrypted at container start
    // (`scripts/decrypt-legacy-dsr-fields.ts`).
    // EU AI Act registry — a system's purpose + use-context can describe
    // sensitive business processes / data flows. Sanitised on write, encrypted
    // at rest. NOT searched (no contains/orderBy), so encryption is safe.
    AiSystem: ['purpose', 'useContext'],

    // ─── RQ2-1 risk score provenance ───────────────────
    //  `justification` carries the assessor's narrative for a score
    //  change ("transferred via cyber insurance", "pen-test found
    //  the control bypassed") — business free-text that may name
    //  internal systems / vendors / people. Encrypted at rest like
    //  every other rationale column. The explicit entry also keeps
    //  the manifest aligned with the fan-out write path, which
    //  already encrypts any field NAMED `justification` (it appears
    //  on ControlException) — without this entry the encryption
    //  would be incidental rather than declared.
    RiskScoreEvent: ['justification'],
    // Harness shortfall acceptance (#3665) — ControlException's shape, and its
    // `justification` for the same reason: an owner's rationale for carrying a
    // risk, which names systems and people. Never filtered or sorted on.
    AgentHarnessAcceptance: ['justification'],
    // Probe runs (active flavour, step 8a). A target's full `endpoint` can
    // carry in its path what only the estate should see, so it is stored
    // encrypted and named elsewhere by its origin and a keyed digest. An
    // outcome's `excerpt` is what the probed agent SAID (at most 280
    // characters, secret shapes masked by the prober and refused by the
    // contract): kept encrypted and read only by register-key holders (owner
    // decision, 2026-11-25). Neither is filtered or sorted on.
    ProbeRunTarget: ['endpoint'],
    ProbeRunOutcome: ['excerpt'],
    // A review run's stored owner suggestion (#3728). Both columns are MODEL
    // OUTPUT: `signalsJson` holds the evidence pointers the suggestion rested
    // on (free text the model wrote, bounded and schema-checked by the skill's
    // contract), and `proposedOwnerRef` the person a SUGGESTED answer named, in
    // the source's namespace — often an e-mail address. Read by key only,
    // never filtered or sorted on.
    DiscoveredAgentAttribution: ['signalsJson', 'proposedOwnerRef'],
    // The auditor agent's narrative of a workpaper (#3749). Model OUTPUT about
    // a record that lists exceptions about named people's access, held by the
    // narrative contract to codes and conclusions the workpaper records and
    // naming units by id — but prose, unlike the workpaper's own columns, so
    // encrypted. Read by workpaper id only, never filtered or sorted on.
    AuditWorkpaperNarrative: ['text'],

    // ─── Epic MCP Phase 3 — agent proposal queue ───────
    // `payloadJson` is the agent-proposed business content (risk/control/policy/
    // finding fields), `rationale` the agent's reasoning. Both are free-text
    // business content that lands before a human approves it into a real record
    // — encrypt at rest. Neither is used in a WHERE/orderBy (queries filter on
    // tenantId/status/createdAt), so encryption is safe.
    AgentProposal: ['payloadJson', 'rationale'],

    // ─── Epic Agentic 1A — workflow engine ─────────────
    // WorkflowRun.contextJson (accumulated run state — carries tenant business
    // content gathered by read steps) + .summary (the output readiness report).
    // WorkflowStep.inputJson/outputJson (per-step tool payloads). All free-text
    // business content that lands as the workflow runs — encrypt at rest. None
    // is used in a WHERE/orderBy (queries filter on tenantId/status/runId/seq).
    WorkflowRun: ['contextJson', 'summary'],
    WorkflowStep: ['inputJson', 'outputJson'],
    // `transcriptJson` (Step 2f, #5530) is the conversation a Tool Runner run
    // resumes from after it deferred a tool call to a person: the request it
    // would send next, tool results included, which carry tenant data and can
    // name people. Exact API bytes (a thinking block's signature binds them),
    // so never sanitised or re-serialised, and cleared to NULL when the run
    // resumes or settles. `transcriptHash` beside it is a digest and stays
    // plaintext, as `WorkflowRun.contextHash` does. Never filtered or sorted on.
    WorkflowRunDeferral: ['transcriptJson'],
    // `transcriptJson` and `resultsJson` (#5854 item 3) are the conversation a
    // Tool Runner run CONTINUES from when its segment is retried: the request
    // it sends next and the results of the calls its last reply asked for,
    // which carry tenant data and can name people. Exact API bytes, as the
    // deferral transcript's are, and cleared when the run parks, is held for a
    // person or settles. Both hashes are digests and stay plaintext. Never
    // filtered or sorted on.
    WorkflowRunCheckpoint: ['transcriptJson', 'resultsJson'],
    // Agent code execution, Step 3: a file a `run_code` call left in
    // `/work/out`. The program read tenant data and a model wrote it, so the
    // bytes (`codeFileContent`, base64) and the name it chose (`codeFileName`)
    // are both tenant content. Names unique to this model, so encrypting them
    // here encrypts no other model's column. `sha256` and `byteSize` stay
    // plaintext. Never filtered or sorted on.
    AgentRunCodeArtefact: ['codeFileName', 'codeFileContent'],
    // Agent memory, Step 1: what one agent remembers between runs. The fact
    // (`memoryText`) is drawn from the run's tool results, and the vector
    // (`memoryEmbedding`) is derived from it, so both are tenant content.
    // Names unique to this model. Recall ranks in process after decrypting, so
    // neither is ever filtered or sorted on; dedupe is by the keyed
    // `textDigest`, which stays plaintext.
    AgentMemory: ['memoryText', 'memoryEmbedding'],

    // ─── Step 4c (#3680) — tenant-authored skills ──────
    // `instructions` is the procedure a tenant authored — third-party
    // methodology under the author's licence, which is exactly what must not
    // sit in plaintext in a database shared by tenants. `evaluationRecordJson`
    // carries the evaluation cases (written around the same methodology) and a
    // model's answers to them. Sanitised at the single write seam
    // (`usecases/tenant-skills.ts`) before this middleware encrypts them.
    // Neither is filtered or sorted on. The version's `description` stays
    // plaintext on purpose — see its NOT_SENSITIVE entry in
    // `tests/guardrails/encryption-manifest-coverage.test.ts`.
    TenantSkillVersion: ['instructions', 'evaluationRecordJson'],

    // ─── Step 1a (#4143) — agent profiles ──────────────
    // `instructions` is what a tenant tells its agent to do: free text that
    // names its systems, its processes and often its people, and the operator's
    // own block in every prompt the profile runs under (owner decision 2,
    // 2026-10-25). Sanitised and scanned at the single write seam
    // (`usecases/agent-profiles.ts`) before this middleware encrypts it, and
    // hashed in plaintext so a run can pin it. `rejectionReason` (Step 1b) is
    // a reviewer's sentence about those instructions, the same kind of
    // content. `flowJson` (Phase 1 of `docs/ai-architecture/langflow.md`) is
    // the drawn flow: its node labels are the tenant's words about the same
    // work, sanitised at the same seam and covered by the same content hash.
    // `subagentsJson` (Step 2e, #4594) carries each inline sub-agent's own
    // instructions, the same kind of text, sanitised and scanned at the same
    // seam and covered by the same content hash.
    // None is filtered or sorted on.
    AgentProfileVersion: ['instructions', 'rejectionReason', 'flowJson', 'subagentsJson'],

    // ─── Epic Agentic — the agent register ─────────────
    // `description` is the operator's own account of what an agent does and
    // what it may touch: it names internal systems, the data the agent reaches
    // and, frequently, the people accountable for it. It is read back by an
    // operator surface and by the register export, so it is sanitised at the
    // single write seam (agent-registry usecase) and encrypted here at rest.
    // Not used in any WHERE/orderBy — the register filters on
    // tenantId/status/riskTier and sorts on createdAt.
    RegisteredAgent: ['description'],
    // Agent risk assessment (Epic Agentic 3) — the per-question rationale an
    // operator writes to justify a NO/PARTIALLY. It is where the honest answer
    // lives: which guardrail is missing, which tool the agent should not have,
    // which approver is not really reading the proposals. A register of an
    // agent's own unmitigated weaknesses is exactly the document an attacker
    // would ask for, so it is sanitised at the single write seam
    // (`saveAgentAssessmentAnswer`) and encrypted here at rest. Not used in any
    // WHERE/orderBy — answers are read by (tenantId, assessmentId).
    AgentRiskAssessmentAnswer: ['note'],
    // The kill switch (Epic Agentic 9) — WHY somebody stopped an agent, and why
    // they let it run again. Written during an incident, so it is the field most
    // likely to name the system that misbehaved, the customer that noticed, or
    // the person who called it in. Sanitised at the single write seam
    // (`agent-kill-switch` usecase, `requireReason`) and encrypted here at rest.
    // Not used in any WHERE/orderBy — the hot-path boundary read selects only
    // id/scope/engagedAt, and the operator surface filters on
    // (tenantId, agentId, liftedAt) and sorts on engagedAt.
    //
    // `PlatformAgentKillSwitch.reason` is deliberately NOT here and CANNOT be:
    // ciphertext is wrapped by a PER-TENANT DEK and that row has no tenant. Its
    // content is an operator's own incident reference rather than tenant data,
    // and the table carries no tenant column to leak across — but the asymmetry
    // is stated rather than left to be discovered.
    AgentKillSwitch: ['reason', 'liftReason'],
    // The per-peer A2A kill (#3679) — the same two fields for the same reason as
    // the agent kill above, sanitised at its single write seam
    // (`usecases/a2a-peer-kill.ts`, `requireReason`). The boundary read selects
    // only id/engagedAt and filters on (tenantId, peerId, liftedAt).
    PeerAgentKillSwitch: ['reason', 'liftReason'],
    // A2A receipts (#3679) — the EXACT body a signed statement's digest covers:
    // task text another organisation's agent wrote, and tenant data sent to one.
    // Encrypted at rest and NEVER sanitised: a changed byte breaks the digest
    // the row is kept to prove (`verifyStoredA2aReceipt`). Never rendered — the
    // receipt list returns statements and signatures, not bodies. Not used in
    // any WHERE/orderBy; reads are by (tenantId, peerId, direction, createdAt),
    // runId or journalId. The statement itself (`receiptJson`) stays plaintext:
    // ids, a digest, timestamps and the two parties, so a receipt can be listed
    // and its signature checked without the key.
    PeerAgentMessage: ['body'],
    // A pinned peer's push token (#6123): the value the peer asked Inflect to
    // echo in `X-A2A-Notification-Token`, so it can tell our pushes from
    // anyone else's. A credential the peer chose, so not plaintext at rest.
    // Never rendered, never in a WHERE/orderBy; reads are by (tenantId, runId)
    // or the subscription id. Named `notificationToken`, never `token`: a
    // manifest field NAME is encrypted on every model outside the manifest,
    // and three models are looked up by a `token` column
    // (`tests/guardrails/encrypted-field-name-lookup-collision.test.ts`).
    A2aPushSubscription: ['notificationToken'],
    // A host consumer's request record (#3861) — the same bytes problem as
    // `PeerAgentMessage.body` and encrypted for the same reason: the request a
    // third-party host sent, carrying whatever the customer's own SAP data
    // contains (names, usernames, order values). Never sanitised, because
    // `bodyDigest` is kept to prove these are the bytes that arrived, and never
    // rendered. Not used in any WHERE/orderBy — reads are by (tenantId,
    // hostConsumerId, createdAt) or runId. `clientId` and `tokenJti` stay
    // plaintext deliberately: they are the attribution a call is read by, and
    // they are not the customer's data.
    //
    // WHAT THIS IS NOT. A peer's row proves authorship by a key its holder
    // cannot repudiate. This one proves what arrived and under which token.
    // Encrypting it does not close that gap — threat-model R12 is open on this
    // path by owner decision (#3860).
    HostConsumerMessage: ['body'],
    // A kill's prose, as `PeerAgentKillSwitch` has it: a person's words about
    // why an integration was stopped, which routinely name the incident.
    HostConsumerKillSwitch: ['reason', 'liftReason'],
    // The tenant's own A2A signing key (#3679, owner decision 2026-10-19): the
    // 32-byte Ed25519 seed, wrapped by the tenant DEK here and nowhere else. It
    // is read only by `resolveTenantA2aSigningKey` to sign, never returned by a
    // route, never logged, and NULLed when the key is retired (a CHECK holds
    // "in force ⇔ seed present"). Never in a WHERE/orderBy: the in-force key is
    // found by (tenantId, retiredAt). The public key and fingerprint stay
    // plaintext — a peer is handed them and receipts name the fingerprint.
    // Its ML-DSA-65 seed (post-quantum step 5, #6090) is the same kind of secret
    // under the same rules: present with its public half while the key is in
    // force, NULLed at retirement, re-wrapped by the rotation sweeps.
    TenantA2aSigningKey: ['privateKeySeed', 'privateKeySeedMlDsa'],

    // ─── Epic G-7 risk treatment plans ─────────────────
    //  Both columns can name internal systems / vendors / users:
    //    - RiskTreatmentPlan.closingRemark — narrative rationale
    //      written when a plan is marked COMPLETED.
    //    - TreatmentMilestone.description — milestone detail; may
    //      reference vendors, internal teams, or sensitive
    //      infrastructure.
    RiskTreatmentPlan: ['closingRemark'],
    TreatmentMilestone: ['description'],
    // NIS2 gap-assessment answer rationale — free text the respondent
    // writes to justify a NO/PARTIALLY answer; may name internal systems,
    // gaps, or vendor exposure. Encrypted at rest like every other
    // business-content free-text field.
    Nis2SelfAssessmentAnswer: ['note'],
    // AI-governance self-assessment rationale — per-question free text that may
    // describe AI risk gaps or exposure. Encrypted at rest + sanitised on write.
    AiGovSelfAssessmentAnswer: ['note'],

    // ─── NIS2 Article 23 incident response ─────────────
    //  Live security-incident narrative — the highest attacker value
    //  in the product (what was breached, when, how, what data was
    //  exposed). Encrypted at rest like Finding.
    //    - Incident.description — the incident narrative.
    //    - IncidentNotification.submissionNote — the report text filed
    //      with the authority (may quote the breach scope verbatim).
    //      `submissionRef` stays plaintext (authority case ref — a
    //      load-bearing lookup key, not sensitive content).
    //    - IncidentTimelineEntry.entry — the forensic narrative log.
    Incident: ['description'],
    IncidentNotification: ['submissionNote'],
    IncidentTimelineEntry: ['entry'],

    // ─── Auditor return channel (feat/auditor-return-channel) ──
    //  `body` is free text authored by an EXTERNAL auditor over a
    //  shared-pack token — a comment, evidence request, or raised
    //  finding/question flowing back to the tenant. It can quote
    //  audit gaps, control weaknesses, or the auditor's own
    //  assessment narrative, so it carries the same attacker value
    //  as Finding.description. Sanitised on write (sanitizePlainText)
    //  + encrypted at rest. Not searched (no contains/orderBy).
    AuditPackShareComment: ['body'],

    // ─── Layer 4 — the knowledge store (vector store Phase 1.4) ──
    // `text` is a chunk of a source row's text (a policy version's content,
    // evidence text, a control description), cut by the index pipeline. It is
    // the ONLY copy of chunk text anywhere (D-L4-2, vectors only): the
    // embedding row beside it carries a key, a hash and the vector. Business
    // content as sensitive as the field it was cut from, so encrypted. Read by
    // key only (tenant, source, chunk index), never filtered or sorted on —
    // which is also why there is no lexical search over it (weaviate.md § Fit).
    // `sectionPath` (document parsing Phase 2.2) is the chain of headings a
    // parsed file's chunk sits under: headings are the document's own text,
    // so it is encrypted like the chunk. Read with the chunk, never filtered.
    KnowledgeChunk: ['text', 'sectionPath'],
    // The notes vault: the folders an administrator chose, and each note's path
    // and text. A folder or file name often names a person, so paths are
    // encrypted too and matched by keyed digest. The column names are this
    // vault's own, because a manifest field NAME is encrypted on every model
    // outside the manifest.
    KnowledgeVault: ['vaultFolders'],
    KnowledgeNote: ['vaultNotePath', 'vaultNoteText'],
    // #6286 — a chunk of a client's evidence document uploaded into an
    // external NIS2 assessment. The text and its headings are the document's
    // own words, encrypted like a knowledge chunk.
    Nis2ExternalAssessmentChunk: ['text', 'sectionPath'],
    // #6288 — an evaluation's drafted verdict per gap question. Model-written
    // text about the client's evidence, and quotes from it: business content.
    Nis2ExternalEvaluationItem: ['rationale', 'gap', 'remediation', 'citations', 'reviewNote'],
    // Inflect Business P03 — CRM. A person's and a lead's e-mail address and
    // phone number (matched only through the keyed hashes beside them), what a
    // prospect wrote, and a seller's note. Named apart from every other
    // model's `email` / `phone` / `message`, because this manifest's field
    // NAMES are encrypted on any model outside it.
    CrmPerson: ['emailAddress', 'phoneNumber'],
    CrmLead: ['emailAddress', 'phoneNumber', 'enquiry'],
    CrmTimelineEvent: ['body'],
    // P03.3 — an import row's cells as received (names, addresses, numbers),
    // kept for the person importing to review and for the reject list.
    CrmImportRow: ['stagedCells'],
    // P04 — why a closed deal was reopened or a move corrected: a seller's
    // note about the customer, like a timeline note.
    CrmStageChange: ['moveNote'],
    // P05.1b — a seller's private note on an account or a deal, which only
    // its author reads.
    CrmPrivateNote: ['body'],
    // What one person tells the in-product assistant about themselves,
    // what it remembers of them, and their saved chats, which only they read.
    AssistantProfile: ['personalInstructions'],
    AssistantChat: ['chatTitle'],
    AssistantChatTurn: ['chatQuestion', 'chatAnswer', 'chatReplay'],
    AssistantMemory: ['rememberedFact'],
    // P17 — the filer and submitter НАП's files name (a personal number and an
    // address among them), the exact file bytes, and a person's own words on a
    // difference between the VAT accounts and the return.
    ErpTaxFilerProfile: ['taxFilerJson'],
    ErpTaxPackageFile: ['taxFileBase64'],
    ErpTaxBridgeSignoff: ['signoffNote'],
    // P30 — VIES's answer word for word: the name and address of a trader,
    // who may be one person.
    ErpVatNumberCheck: ['viesAnswerText'],
    // P19 — why a corporate tax adjustment was made, in the preparer's words; the
    // people, addresses and accounts a SAF-T file names; and the exact file bytes.
    ErpCitEntry: ['citExplanation'],
    // P35 — who represents the company and who keeps its books, with their
    // personal numbers, and the account a refund goes to.
    ErpCitProfile: ['citProfileJson'],
    ErpSaftProfile: ['saftProfileJson'],
    ErpSaftParty: ['saftPartyJson'],
    ErpFilingPacketPart: ['filingPartBase64'],
    // P06.2 — a quote decision's free text: the approver's or seller's note,
    // the customer's signatory as named on the acceptance, and the
    // customer's own reference (a purchase order or an e-mail subject).
    CrmQuoteDecision: ['decisionNote', 'signatoryName', 'acceptanceReference'],
    // P06.3a — a presentation's recipient as the seller named them and the
    // seller's own note on it.
    CrmQuotePresentation: ['presentedToName', 'presentationNote'],
    // P06.3b — why a finance queue entry was held or released, in the
    // seller's or finance's own words.
    CrmInvoiceIntentEvent: ['intentNote'],
    // P07.1 — finance's own note on an external invoice reference it
    // attached or reviewed (the reference itself stays plaintext: it is
    // compared and kept unique).
    CrmInvoiceLink: ['linkNote'],
    // P07.3 — finance's own note on why an issue attempt whose outcome was
    // unknown made no invoice, or is linked to an untagged one.
    CrmInvoiceAttempt: ['attemptNote'],
    // P07.3b — finance's note on a balance check or a correction, and on a
    // delivery, void or dispute fact (the figures, codes and times stay
    // plaintext: they are compared and summed).
    CrmInvoiceBalanceObservation: ['observationNote'],
    CrmInvoiceStatusFact: ['factNote'],
    // Finance's note on settling an invoice ERP issued for an entry that could
    // not take it (its number, day, figures and codes stay plaintext: they are
    // compared, and named to the reader).
    CrmInvoiceErpNotice: ['settleNote'],
    // P10.1 — a seller's note on opening, confirming or cancelling a sales
    // order (the channel, times and reason codes stay plaintext: they are
    // compared). Named apart from every other model's columns.
    CrmSalesOrderEvent: ['orderNote'],
    // P25.3f: what a person said a supplier bill is for, when it is not for
    // goods on an order and none of the closed reasons fits (the reason stays
    // plaintext: it is compared). Named apart from every other model's columns.
    ErpBillOrderStatement: ['orderStatementNote'],
    // P10.3 — where a delivery went, as its note prints it, and the values a
    // person filled into the template's custom fields (canonical JSON text).
    // The note's number, dates and checksums stay plaintext: they are
    // compared. Named apart from every other model's columns.
    CrmDeliveryNote: ['deliverToAddress', 'deliveryFieldValues'],
    // P08.1 — a team mailbox's or calendar's address at the provider
    // (matched only by the keyed hash beside it) and the provider's grant
    // token. Named apart from every other model's columns, because this
    // manifest's field NAMES are encrypted on any model outside it.
    CrmChannelConnection: ['channelAddress', 'grantToken'],
    // P08.2 — what CRM keeps of a team mailbox's mail: a conversation's
    // subject, and each message's sender, recipients, subject and body (the
    // body only while the mailbox's content opt-in is on). The sender is
    // matched only by the keyed hash beside it. Named apart from every other
    // model's columns, as above.
    CrmMailThread: ['threadSubject'],
    CrmMailMessage: ['senderAddress', 'recipientAddresses', 'messageSubject', 'messageBody'],
    // P08.2 — a reply written in the inbox: its recipient (matched only by
    // the keyed hash beside it), subject and text (removed with the mailbox's
    // content). Named apart from every other model's columns, as above.
    CrmMailReply: ['replyRecipient', 'replySubject', 'replyBody'],
    // P25.3e — why an ERP sales order was closed with goods still unsent.
    // Named apart from every other model's columns, as above.
    ErpSalesOrder: ['orderClosingNote'],

    // ERP's employment records (Inflect Business P22; U03, U20). The columns
    // are named apart from every other model's, because a manifest field NAME
    // is encrypted on models outside this manifest too. The identifier has a
    // keyed hash beside it (`personalIdentifierHash`); a payload and a
    // contract version carry a keyed digest of the whole record.
    ErpEmployeeStatutoryRecord: ['statutoryName', 'personalIdentifier', 'bankIban'],
    ErpEmploymentContractVersion: ['baseSalary'],
    ErpEmploymentSubmission: ['registerPayload', 'registerRefusalText'],
    ErpAbsence: ['medicalCertificateRef', 'medicalNote'],
    // P32.3: why somebody worked past a limit, whether they agreed to it, and
    // when they first worked. Which protected group a person is in is never
    // written, and that they may not work overtime is near enough to it.
    ErpLabourRecord: ['labourFacts'],
    // P23 — what somebody is paid, and where. A component's label can name a
    // court or a creditor; the frozen input, the figures and the change are the
    // whole payslip, and each hash beside them is keyed.
    ErpPayComponent: ['componentLabel', 'componentAmount'],
    ErpReliefStatement: ['reliefFacts'],
    ErpPayRun: ['runNote', 'specialistNote'],
    ErpPayslip: ['frozenInput', 'payslipFigures', 'payslipDelta'],
    ErpSalaryInstruction: ['instructionAmount', 'instructionIban', 'instructionPayee'],
    // P24 — a declaration's record says who somebody is and what they earned, a
    // column what a few people cost together, and a protocol repeats both. Each
    // hash beside them is keyed.
    ErpInsuredPersonDetail: ['insuredDetails'],
    ErpDeclarationRecord: ['recordPayload'],
    ErpDeclarationColumn: ['columnPayload'],
    ErpDeclarationDispute: ['disputeNote'],
    ErpDeclarationProtocol: ['protocolBase64'],
    // P32: what an official file says is a whole month of people, and it names
    // who represents the employer and how to reach them.
    ErpOfficialFile: ['officialFileBase64'],
    // P32.3: a person's year of pay, tax and reliefs, and the papers behind them.
    ErpYearSettlement: ['yearFacts', 'yearFigures', 'differenceEvidence'],
    ErpYearStatement: ['statementRows'],
    ErpDeclarationEmployerDetail: ['employerFilingDetails'],
    // A sick note's number, reason and dates, what somebody stated about a
    // person's insured service, and a certificate to НОИ, which repeats them all.
    ErpSickDocument: ['sickDocumentDetails', 'insuredServiceStatement', 'sickHoldReference'],
    ErpNoiCertificate: ['certificatePayload'],
    // P32.1: a death, the end of a contract or another account, told to НОИ later.
    ErpBenefitChange: ['benefitChangeDetails'],
    // P09.2 — a campaign revision's subject and text in each language.
    // Named apart from every other model's columns, as above.
    CrmCampaignRevision: [
        'revisionSubjectBg',
        'revisionSubjectEn',
        'revisionBodyBg',
        'revisionBodyEn',
    ],
    // P20.1 — a bank account's IBAN or local number (matched only by the
    // keyed hash beside it), and what a statement line says in the bank's own
    // words: the description, the other party, its account, the payment
    // reference it typed, and the line as received. The amounts, days and the
    // bank's transaction id stay plaintext: they are compared in the database,
    // summed and kept unique. Named apart from every other model's columns,
    // as above.
    ErpBankAccount: ['bankIdentifier'],
    ErpBankStatementLine: ['bankNarrative', 'payerText', 'payerIdentifier', 'paymentReference', 'originalLineText'],
    ErpBankMovement: ['paymentReference'],
    // P20.1b — the token a bank feed's consent gave.
    ErpBankFeedConnection: ['feedGrantToken'],
    // P20.2 — a person's own note on a match (the codes, amounts and
    // references stay plaintext: they are compared and summed).
    ErpBankMatch: ['matchNote'],
    // P21 — who is paid and where, what a tax or salary amount is for, the
    // reason a payee reads, and what people wrote about a drawer of cash. An
    // account is matched by its keyed hash and shown by its tail.
    ErpPayee: ['payeeLegalName', 'payeeAccountNumber'],
    ErpPaymentObligation: ['obligationLabel'],
    ErpPaymentInstruction: ['remittanceText'],
    ErpCashVoucher: ['voucherMemo'],
    ErpCashCount: ['countNote'],
    // P27 — a record as the former system gave it (names, addresses, pay and
    // accounts, whatever its kind), and a month of pay worked out there.
    ErpMigrationRow: ['migrationContent'],
    ErpPayrollHistoryMonth: ['historyFigures'],
    // The PM module's work core (Islestone; module map, A1): a work item's
    // description and an item comment's body, each a plain-text projection
    // beside its item-text document (Islestone's decision 369), written
    // together through `sanitizeItemTextDocument`. Titles stay plaintext
    // (searched, shown in notifications).
    WorkItem: ['description', 'descriptionJson'],
    PmComment: ['body', 'bodyJson'],
    // A7c: an item template's description, the same pair as an item's.
    WorkItemTemplate: ['description', 'descriptionJson'],
    // PM A8 — an intake request's text, answers, decline explanation and internal
    // remark; A9b: a public form's requester's name and address (matched only
    // through `requesterAddressHash`).
    IntakeRequest: ['requestBody', 'answersJson', 'declineExplanation', 'internalRemark', 'requesterDisplayName', 'requesterAddress'],
    // A9c: a later email on an emailed request. An emailed request's own text,
    // sender name and address are `IntakeRequest`'s fields above.
    IntakeFollowUp: ['followUpBody'],
    // A7c2: a project template's content, one document encrypted as a whole.
    ProjectTemplate: ['contentJson'],
    // A24: a page's body — the encoded Yjs state as base64 text and its two
    // projections (Islestone's decisions 345 and 346). Written empty by a
    // create, filled by the collaboration server's store path (A25). Its
    // `state` is `yjsState` here: a manifest name encrypts by field name, and
    // `state` is a lookup column of eight other models.
    PageContent: ['yjsState', 'contentJson', 'plainText'],
    // A27a: a page as it was at one moment, the same projection; A30b: a canvas's
    // Yjs state, under the same name as the page's.
    PageVersion: ['contentJson', 'yjsState'],
    // A16: a goal's and an initiative's description; the title and name are what lists sort and name them by.
    Goal: ['description'],
    Initiative: ['description'],
    // PM A19c — what a person wrote about the time they recorded.
    TimeEntry: ['description'],
    // PM A20a — why an approver returned or reopened a week.
    Timesheet: ['returnExplanation'],
    // PM A21a — why a person is away: "Sick" is health data. Padded to one
    // length first, so no ciphertext tells one type from another.
    TimeOff: ['offType'],
    // PM A13a — what a reviewer wrote when they signed off or returned a work item.
    WorkItemReviewer: ['responseText'],
    // PM A33a — a checklist version's description and a check's guidance.
    // `guidanceText` and `cancelReasonText`, not the bare words: a name listed
    // here is sealed on every model, and `CrmBooking.cancelReason` is a code.
    ChecklistVersion: ['description'],
    ChecklistCheck: ['guidanceText'],
    // PM A33b — what a person remarked on a check's result, and why a record was cancelled.
    CheckResult: ['remark'],
    // PM A34b — what a person remarked about a product of the equipment library.
    ElectricalEquipment: ['remark'],
    ChecklistRecord: ['cancelReasonText'],
    // PM 6.3a — what a person asked an agent, and what the agent wrote back.
    DelegateEntry: ['entryText'],
    // PM 7.4b — a status report whole: what people wrote in it, and its figures, which
    // name the project's items by title.
    StatusReport: ['contentJson', 'factsJson'],
    // PM 8.4h — the name of a firm the workspace works with: whose customer or supplier
    // somebody is. Two firms of one name are told apart by `Firm.nameHash`.
    Firm: ['firmName'],
} as const;

/** Set of model names with at least one encrypted field. Fast-path check. */
export const ENCRYPTED_MODELS: ReadonlySet<string> = new Set(
    Object.keys(ENCRYPTED_FIELDS),
);

/**
 * Union of every encrypted field name across every model in the
 * manifest. Used by the middleware's fan-out path to short-circuit
 * node traversal: if a node has no keys that intersect this set, it
 * contains no encrypted fields and we can skip the per-model
 * iteration entirely.
 *
 * Correctness note: multiple models share some field names
 * (`description` appears on Finding + Vendor + VendorEvidenceBundle;
 * `notes` on four models). The fan-out path does NOT distinguish
 * which model a nested node belongs to — it relies on the flat set
 * to gate whether decryption is even possible on this node. The
 * per-value `isSealedEnvelope()` gate then decides whether to actually
 * decrypt. A plaintext value in a field that shares its name with an
 * encrypted field on another model is returned as it is, because it
 * does not have the shape of an envelope.
 */
export const ALL_ENCRYPTED_FIELD_NAMES: ReadonlySet<string> = new Set(
    Object.values(ENCRYPTED_FIELDS).flat(),
);

/**
 * Fast check: does this node contain any key that could possibly be
 * an encrypted field? Used by the middleware to skip the traversal
 * entirely when a node (or nested included relation) has no
 * manifest-visible fields.
 */
export function nodeHasAnyEncryptedFieldKey(
    node: Record<string, unknown>,
): boolean {
    for (const key of Object.keys(node)) {
        if (ALL_ENCRYPTED_FIELD_NAMES.has(key)) return true;
    }
    return false;
}

/**
 * Returns the encrypted-field list for a model, or `undefined` if
 * the model has no encrypted fields. Callers MUST NOT mutate the
 * returned array.
 */
export function getEncryptedFields(
    modelName: string | undefined,
): readonly string[] | undefined {
    if (!modelName) return undefined;
    return ENCRYPTED_FIELDS[modelName];
}

/** Predicate — is this model in the manifest? */
export function isEncryptedModel(modelName: string | undefined): boolean {
    return modelName !== undefined && ENCRYPTED_MODELS.has(modelName);
}
