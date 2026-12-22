# 2026-12-22 — CRM rows survive a master-key rotation

**Commit:** `fix(crm): let the master-key rotation re-wrap frozen CRM rows (Inflect Business)`

## Design

The master-key sweep (`runKeyRotation` → `rewriteV1Field` in
`src/app-layer/jobs/key-rotation.ts`) reads every `v1:` value of every
`ENCRYPTED_FIELDS` column for a tenant, decrypts it with the dual-key
`decryptField`, seals it again with `encryptField`, and writes it back with a
raw `UPDATE … SET "<field>" = $1 WHERE id = $2 AND "<field>" = $3`. The new
value is `v1:` again, under the new primary key.

The CRM write-once and freeze triggers written for Inflect Business (P03 to
P11) carried the tenant-DEK sweep's exception only: an encrypted column could
change when `OLD ~ '^v[12]:' AND NEW ~ '^v2:'`, the shape migration
`20261113010000_write_once_triggers_admit_the_dek_rewrap` set. So the
master-key sweep's `v1:` → `v1:` write raised the trigger's refusal for every
CRM row still under the master key. The sweep counts that as an error and moves
on, so those rows stayed under the OLD key, and the runbook's last step
(retiring `DATA_ENCRYPTION_KEY_PREVIOUS` once a rotation reports no `v1:` rows)
would have left them unreadable. A seventeenth trigger, `crm_import_row_guard`,
refused every change to a COMMITTED import row, so its `stagedCells` (NOT NULL,
kept after the commit) stopped the tenant-DEK sweep as well.

Migration `20261222180000_crm_admit_master_key_rewrap` replaces the seventeen
functions. Sixteen are their latest definitions with each
`NEW."<col>" ~ '^v2:'` arm widened to
`(NEW."<col>" ~ '^v2:' OR (OLD."<col>" ~ '^v1:' AND NEW."<col>" ~ '^v1:'))`;
the import-row guard admits a committed row's change only when nothing but
`stagedCells` moves and the move is a re-wrap of the same shapes. Every other
condition and every refusal message is unchanged. The triggers already name the
functions, so no trigger DDL is needed.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261222180000_crm_admit_master_key_rewrap/migration.sql` | The seventeen `CREATE OR REPLACE FUNCTION` bodies |
| `tests/integration/crm-key-rotation-rewrap.test.ts` | Runs the real rotation across a key swap over every CRM manifest column, and the refusals that stay |

## Decisions

- **Extend main's pattern, do not invent one.** Nothing on main admitted
  `v1:` → `v1:` before this; the DEK re-wrap pattern is the precedent, and the
  new arm sits inside it. `v2:` → `v1:` stays refused: neither sweep writes it,
  and a tenant-DEK ciphertext is never put back under the master key.
- **No role test.** The sweep runs on the global client outside any tenant
  context, so it writes as the connection's own role, never as `app_user` (an
  `app_user` session with no tenant bound sees no row under row-level
  security). None of the seventeen functions read the role before, and the
  admission is by value shape alone, as main's is: a value that merely looks
  like ciphertext gains a writer nothing, because every reader decrypts it.
- **The import-row guard compares the whole row less `stagedCells`.** A
  committed row is history; spelling out the re-wrap as "only this column moved"
  keeps it so. The test proves a re-wrap that also moves another column is still
  refused.
- **The test reads its population from the manifest.** Every CRM model in
  `ENCRYPTED_FIELDS` is seeded (in the state its trigger freezes) and rotated,
  so a CRM model added to the manifest is covered the day it is added, and a
  model without a seed fails the coverage case. Against the previous bodies it
  names all thirty frozen columns as not re-wrapped.
- **Rows are inserted with `session_replication_role = 'replica'`.** The
  property under test is the UPDATE triggers; building each table's legitimate
  parent graph would make the fixture the thing under test. CHECKs still
  apply, so each seed satisfies its table's shape.

## Open item: the same gap outside CRM

Not fixed here. These functions, each at its latest definition, admit an
encrypted column change only into `v2:`, so the master-key sweep's `v1:` →
`v1:` re-wrap is refused on their tables too:

| Function | Latest definition |
| --- | --- |
| `peer_agent_message_is_immutable` | `20261019050000_a2a_peer_messaging` |
| `peer_agent_kill_switch_history_is_final` | `20261019050000_a2a_peer_messaging` |
| `host_consumer_message_is_immutable` | `20261020140000_a2a_host_consumers` |
| `audit_workpaper_narrative_write_once` | `20261113010000_write_once_triggers_admit_the_dek_rewrap` |
| `agent_harness_acceptance_one_way` | `20261113010000_write_once_triggers_admit_the_dek_rewrap` |
| `tenant_a2a_signing_key_is_final` | `20261206160000_a2a_ml_dsa_half` |
| `workflow_run_deferral_one_way` | `20261210200000_flow_checkpoint_deferral` |
| `audit_evidence_request_client_item_frozen` | `20261219130000_audit_evidence_request_client_item_description` |
| `agent_run_code_artefact_written_once` | `20261219230000_code_execution_run_code` |
| `agent_memory_append_only` | `20261220130000_agent_memory` |
| `agent_profile_version_lifecycle` | `20261221230000_agent_profile_persona_mark` |

Every non-CRM migration that spells the `'^v2:'` exception, the history of the
functions above included: `20261019050000_a2a_peer_messaging`,
`20261020140000_a2a_host_consumers`, `20261026100000_agent_profiles`,
`20261026150000_agent_profile_rejection_reason`,
`20261112100000_agent_profile_flow`,
`20261113010000_write_once_triggers_admit_the_dek_rewrap`,
`20261113150000_agent_profile_subagents`,
`20261113180000_agent_profile_compaction_threshold`,
`20261113210000_workflow_run_deferral`, `20261206160000_a2a_ml_dsa_half`,
`20261210200000_flow_checkpoint_deferral`,
`20261219130000_audit_evidence_request_client_item_description`,
`20261219230000_code_execution_run_code`, `20261220130000_agent_memory`,
`20261220150000_agent_profile_memory`,
`20261221230000_agent_profile_persona_mark`. A trigger that refuses every
change outright (as `crm_import_row_guard` did for a committed row) is not
found by that search and needs its own sweep. Note too that
`tests/integration/write-once-triggers-admit-the-dek-rewrap.test.ts` calls a
`v1:` → `v2:` write "the master-KEK sweep"; the master-key sweep writes `v1:`.
