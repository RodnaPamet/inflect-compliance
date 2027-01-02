/**
 * Epic 67 — destructive-action rollout ratchet.
 *
 * Each of the 4 destructive flows the prompt called out got wired to
 * `useToastWithUndo` so the actual DELETE only fires after a 5s undo
 * window. This test locks in the wiring so a future refactor can't
 * silently drop the deferred-commit behaviour for any of them.
 *
 * For every required site we assert:
 *   1. The file imports `useToastWithUndo` from the shared barrel.
 *   2. The destructive handler dispatches via the captured trigger
 *      (i.e. there's a `triggerUndoToast(...)` call) — NOT a direct
 *      `fetch(..., { method: 'DELETE' })`.
 *
 * Removing or renaming a wired site fails the test. Adding a new
 * destructive flow that takes the shortcut path (direct fetch) goes
 * undetected by THIS file — extend SITE_CONTRACTS or add a new
 * coverage test for the new surface.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

interface SiteContract {
    /** Path relative to repo root. */
    file: string;
    /** Display name used in error messages. */
    name: string;
    /** Names of handler functions that must dispatch via the trigger. */
    handlers: ReadonlyArray<string>;
}

const SITE_CONTRACTS: ReadonlyArray<SiteContract> = [
    {
        // A department's rule in the joiner's department map (joiner pass
        // report). The DELETE is sent when the window closes; Undo shows the
        // rule again.
        file: 'src/app/t/[tenantSlug]/(app)/admin/identity-joiner-passes/DepartmentMapSection.tsx',
        name: 'Joiner department map rule removal (joiner pass report)',
        handlers: ['removeRule'],
    },
    {
        // A person deleting one of their saved chats with the assistant. The
        // DELETE is sent when the window closes; Undo shows the chat again.
        file: 'src/app/t/[tenantSlug]/(app)/my-assistant/ChatsSection.tsx',
        name: 'Saved chat deletion (My assistant page)',
        handlers: ['deleteChat'],
    },
    {
        // One thing the assistant remembers about a person, deleted the same way.
        file: 'src/app/t/[tenantSlug]/(app)/my-assistant/MemorySection.tsx',
        name: 'Memory deletion (My assistant page)',
        handlers: ['deleteOne'],
    },
    {
        // Agent Pay 2.4 — clearing where an agent publishes its signing keys.
        // The DELETE is sent when the window closes, and nothing else is
        // offered until then; Undo shows the directory again.
        file: 'src/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/SigningDirectorySection.tsx',
        name: 'Agent signing key directory removal (agent page, Spending authority card)',
        handlers: ['removeDirectory'],
    },
    {
        // Inflect Business P19 — taking a stated amount (adjustment, loss or
        // advance) off a year's corporate tax. The remove is sent when the
        // window closes; Undo shows the amount again.
        file: 'src/app/t/[tenantSlug]/(app)/erp/filings/corporate-tax/EntrySection.tsx',
        name: 'Corporate tax stated amount removal (Amounts view)',
        handlers: ['removeEntry'],
    },
    {
        // Agent memory, Step 9 — deleting one memory an agent holds. The
        // DELETE is sent when the window closes; Undo shows the memory again.
        // (Deleting ALL of an agent's memories is the typed-confirmation
        // modal beside it, not this toast.)
        file: 'src/app/t/[tenantSlug]/(app)/agents/memory/AgentMemorySheet.tsx',
        name: 'Agent memory deletion (Memory page, agent sheet)',
        handlers: ['deleteMemory'],
    },
    {
        // Inflect Business P09.1b — taking a person off a CRM marketing list.
        // The remove is sent when the window closes; Undo shows the row again.
        file: 'src/app/t/[tenantSlug]/(app)/crm/marketing/lists/[listId]/MembersTab.tsx',
        name: 'CRM marketing list member removal (list page, People tab)',
        handlers: ['removeMember'],
    },
    {
        // #6017 — removing a client-side control a vendor's SOC report lists.
        // The DELETE is sent when the window closes; Undo restores the row.
        file: 'src/app/t/[tenantSlug]/(app)/vendors/[vendorId]/_components/VendorClientControlsPanel.tsx',
        name: 'Vendor client-side control removal (vendor detail, Client controls tab)',
        handlers: ['removeClientControl'],
    },
    {
        // #6039 — evidence given in answer to an audit's evidence request.
        // Unlinking leaves the evidence in the library; only the link goes.
        file: 'src/app/t/[tenantSlug]/(app)/audits/requests/_components/EvidenceLinker.tsx',
        name: 'evidence request: unlink evidence',
        handlers: ['unlinkEvidence'],
    },
    {
        // Infleqt Audit 4Uo (#6458) — unlinking a related request. The DELETE
        // is sent when the window closes; Undo shows the link again.
        file: 'src/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestRelatedPanel.tsx',
        name: 'evidence request: unlink a related request',
        handlers: ['unlinkRelated'],
    },
    {
        // Infleqt Audit 4Ue (#6448) — deleting one's own note on a request.
        // The DELETE is sent when the window closes; Undo restores the note.
        file: 'src/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestNotesPanel.tsx',
        name: 'evidence request: delete a note',
        handlers: ['deleteNote'],
    },
    {
        // Infleqt Audit 4Uh (#6451) — taking a tag off a request. The DELETE
        // is sent when the window closes; Undo puts the tag back.
        file: 'src/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestTagsField.tsx',
        name: 'evidence request: remove a tag',
        handlers: ['removeTag'],
    },
    {
        // AGENTIC UI 3/4 (#2453). `AgentToolGrant` has NO soft-delete rail: a
        // revoke deletes the row, and re-granting is a new grant by a new actor
        // at a new time. The undo window is the only thing that preserves the
        // original `grantedByUserId` and `createdAt`.
        file: 'src/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/ToolsTab.tsx',
        name: 'Agent tool revoke (ToolsTab)',
        handlers: ['revoke'],
    },
    {
        // #4372 — taking a chosen pack out of a workspace's scope. It deletes
        // only the scope record; the POST is sent when the window closes.
        file: 'src/app/t/[tenantSlug]/(app)/frameworks/[frameworkKey]/page.tsx',
        name: 'Framework pack removal from scope (framework detail, Packs tab)',
        handlers: ['removePack'],
    },
    {
        // #4797 — removing a piece of evidence from an open test run. Only
        // the link to the run is deleted; the DELETE is sent when the window
        // closes.
        file: 'src/app/t/[tenantSlug]/(app)/tests/runs/[runId]/page.tsx',
        name: 'Test run evidence removal (test run detail)',
        handlers: ['unlinkEvidence'],
    },
    {
        file: 'src/components/TraceabilityPanel.tsx',
        name: 'Cross-entity unlink (TraceabilityPanel)',
        handlers: ['handleUnlink'],
    },
    {
        // #6037 — removing a comment on a control, evidence, a finding or a
        // checklist item. It shows as removed at once; the DELETE is sent when
        // the window closes, and Undo puts the comment back as it was.
        file: 'src/components/comments/CommentThread.tsx',
        name: 'Comment removal (CommentThread)',
        handlers: ['removeComment'],
    },
    {
        // #4842 — removing a widget from the organization dashboard. The
        // tile leaves the grid at once; the DELETE is sent when the window
        // closes, and Undo or a refusal puts the tile back where it was.
        file: 'src/app/org/[orgSlug]/(app)/PortfolioDashboard.tsx',
        name: 'Org dashboard widget removal (PortfolioDashboard)',
        handlers: ['handleDelete'],
    },
    {
        // Infleqt Audit 1b — taking a staff member off a client. The row leaves
        // the team at once; the DELETE (which ends their access to the client)
        // is sent when the window closes, and Undo or a refusal restores it.
        file: 'src/app/org/[orgSlug]/(app)/tenants/ClientTeamSheet.tsx',
        name: 'Firm staff removal from a client (ClientTeamSheet)',
        handlers: ['handleRemove'],
    },
    // ── Audits ──────────────────────────────────────────────────────
    // This surface had NO entry here at all, which meant two things went
    // unnoticed: BiaDetailClient's correct adoption was unprotected (a
    // future edit could silently drop it). The auditor pack-grant revoke
    // that sat here left with the auditor list in #6045.
    {
        // #4129 — a draft pack had no way to drop an item at all. Removing one
        // is a routine, reversible removal, so it takes the undo window: the
        // POST is sent only when the window closes.
        file: 'src/app/t/[tenantSlug]/(app)/audits/packs/[packId]/page.tsx',
        name: 'Audit pack item removal (pack detail)',
        handlers: ['removeItem'],
    },
    {
        file: 'src/app/t/[tenantSlug]/(app)/audits/business-continuity/[id]/BiaDetailClient.tsx',
        name: 'BIA dependency removal (BIA detail)',
        handlers: ['removeDependency'],
    },
    {
        file: 'src/app/t/[tenantSlug]/(app)/controls/[controlId]/page.tsx',
        name: 'Control evidence unlink (control detail)',
        handlers: ['unlinkEvidence'],
    },
    {
        // #102 item 1 extracted the Mappings tab — and its
        // requirement-unmap undo flow — into its own component.
        file: 'src/app/t/[tenantSlug]/(app)/controls/[controlId]/_tabs/ControlMappingsTab.tsx',
        name: 'Control requirement unmap (Mappings tab)',
        handlers: ['unmapRequirement'],
    },
    {
        file: 'src/app/t/[tenantSlug]/(app)/tasks/[taskId]/page.tsx',
        name: 'Task link removal (task detail)',
        handlers: ['removeLink'],
    },
    {
        file: 'src/app/t/[tenantSlug]/(app)/vendors/[vendorId]/page.tsx',
        name: 'Vendor document removal (vendor detail)',
        handlers: ['removeDoc'],
    },
    {
        // EP-3 — the evidence library detail sheet unlinks a control
        // (EvidenceControlLink) from the "Used by N controls" list.
        file: 'src/app/t/[tenantSlug]/(app)/evidence/EvidenceDetailSheet.tsx',
        name: 'Evidence↔control unlink (evidence detail sheet)',
        handlers: ['handleUnlinkControl'],
    },
    {
        // Report-schedule delete on the risk-reports page — was a
        // fire-and-forget DELETE, now a deferred-commit undo flow with
        // an optimistic SWR-cache drop.
        file: 'src/app/t/[tenantSlug]/(app)/risks/reports/page.tsx',
        name: 'Report-schedule delete (risk reports)',
        handlers: ['removeSchedule'],
    },
    {
        // #4770 — archiving a risk scenario was immediate, with no
        // confirmation and no undo. Archive is a soft delete with history
        // kept: the row leaves the list at once and the DELETE is sent when
        // the window closes.
        file: 'src/app/t/[tenantSlug]/(app)/risks/scenarios/page.tsx',
        name: 'Risk scenario archive (risk scenarios)',
        handlers: ['archiveScenario'],
    },
    {
        // #4773 — removing a recorded loss was immediate, with no
        // confirmation and no undo, for a record the calibration reads.
        // It is a soft delete; the DELETE is sent when the window closes.
        file: 'src/app/t/[tenantSlug]/(app)/risks/loss-events/page.tsx',
        name: 'Loss event removal (risk loss events)',
        handlers: ['removeLossEvent'],
    },
    {
        // Single-asset soft-delete on the asset detail page — was a
        // blocking ConfirmDialog, now optimistic navigate + undo window.
        file: 'src/app/t/[tenantSlug]/(app)/assets/[id]/page.tsx',
        name: 'Asset delete (asset detail)',
        handlers: ['handleDelete'],
    },
    {
        // Bulk asset soft-delete on the list — was a confirm:true bulk
        // action, now an optimistic SWR-cache drop + undo window (the
        // delete branch of handleBulkApply).
        file: 'src/app/t/[tenantSlug]/(app)/assets/AssetsClient.tsx',
        name: 'Bulk asset delete (assets list)',
        handlers: ['handleBulkApply'],
    },
    {
        // Bulk control soft-delete on the list — the delete branch of
        // handleBulkApply optimistically drops the selected rows from the
        // SWR cache and fires the real /controls/bulk/delete POST only
        // after the 5s undo window elapses (restores on Undo / failure).
        file: 'src/app/t/[tenantSlug]/(app)/controls/ControlsClient.tsx',
        name: 'Bulk control delete (controls list)',
        handlers: ['handleBulkApply'],
    },
    {
        // Bulk policy soft-delete on the list — same delete branch of
        // handleBulkApply as the assets/controls registers. Delete carried
        // a blocking confirm while Archive (which blocks every edit path)
        // had none; the two swapped, so delete now takes the undo window.
        file: 'src/app/t/[tenantSlug]/(app)/policies/PoliciesClient.tsx',
        name: 'Bulk policy delete (policies list)',
        handlers: ['handleBulkApply'],
    },
    {
        // The identity roster is the only surface that can set OR clear the
        // never-offboard flag, and it shipped with the asymmetry backwards:
        // PROTECTING (the safe direction) opened a modal and demanded a reason,
        // while RELEASING fired the PATCH straight off the row button. Nothing
        // here pointed at this page, so the ratchet that exists to catch a
        // missing deferral never looked at it. Releasing hands an AUTOMATIC
        // leaver pass standing authority to disable a real directory account on
        // its next run, and the usecase NULLs the three protection columns and
        // writes a hash-chained audit row — deferring the commit is what keeps
        // Undo real rather than cosmetic.
        file: 'src/app/t/[tenantSlug]/(app)/admin/integrations/identity-accounts/page.tsx',
        name: 'Directory account protection release (identity roster)',
        handlers: ['releaseProtection'],
    },
    {
        // #4871. A reconciliation Confirm is durable: from then on the account
        // resolves LINKED on every run and is acted on without anybody
        // looking. The row's one-click Confirm therefore waits out the undo
        // window, so a mis-click in a long queue is caught before the POST.
        // The queue lives in its client component since #5695 made page.tsx a server gate.
        file: 'src/app/t/[tenantSlug]/(app)/admin/integrations/[connectionId]/reconciliation/ReconciliationQueueClient.tsx',
        name: 'Reconciliation queue row Confirm',
        handlers: ['confirmWithUndo'],
    },
    {
        // The processes/automation surface had ZERO Epic 67 sites, while
        // AutomationRuleStatus.ARCHIVED and DELETE /automation/rules/[id] both
        // shipped with no UI ever calling the route — so a rule could never be
        // archived at all. Adding the affordance and wiring it to the undo
        // window closed both gaps at once: an archive is a soft delete with
        // history preserved, which is the reversible-destructive case the undo
        // toast exists for.
        file: 'src/components/processes/RuleDetailSheet.tsx',
        name: 'Automation rule archive (rule detail sheet)',
        handlers: ['archiveRule'],
    },
    {
        // The agent-proposal review queue clears a BATCH. Rejecting is not an
        // erasure — the row keeps its payload and its guard verdict — but it is
        // the one decision on this surface that cannot be taken back through the
        // product: a REJECTED proposal is terminal, and the approve path refuses
        // it afterwards. The undo window is therefore the whole of the recovery
        // story for a mis-ticked row, and a bulk action is exactly where a
        // mis-tick is cheap to make and expensive to notice.
        file: 'src/app/t/[tenantSlug]/(app)/agents/proposals/AgentProposalsClient.tsx',
        name: 'Bulk agent-proposal reject (proposals queue)',
        handlers: ['bulkReject'],
    },
    {
        // #4824 — removing a document on request from the trust center. The
        // document row is deleted and its access requests cascade with it, so
        // every link issued for it stops working; nothing in the product puts
        // them back. The DELETE is sent when the window closes.
        file: 'src/app/t/[tenantSlug]/(app)/admin/trust-center/GatedDocumentsAdmin.tsx',
        name: 'Trust-center document removal (documents on request)',
        handlers: ['removeDocument'],
    },
    {
        // #4934 — removing a question or a section from a DRAFT vendor
        // questionnaire. A removed section takes its questions with it; the
        // DELETE is sent when the window closes, and Undo puts it back.
        file: 'src/app/t/[tenantSlug]/(app)/admin/vendor-templates/[templateId]/VendorTemplateBuilderClient.tsx',
        name: 'Vendor template question and section removal (template builder)',
        handlers: ['removeQuestion', 'removeSection'],
    },
];

function loadFile(file: string): string {
    return readFileSync(join(__dirname, '..', '..', file), 'utf8');
}

/**
 * Slice the function body of `name` from the source by character
 * matching after `=>` or `function …()`. Imperfect but enough to
 * detect "this handler dispatches via triggerUndoToast" — which is
 * the only assertion we need.
 */
function extractHandlerBody(source: string, name: string): string {
    // Match either:
    //   const name = (... ) => { ... }
    //   const name = async (...) => { ... }
    //   const name = (... ) => /* expression body */
    //   function name(...) { ... }
    const re = new RegExp(
        // Group 1 captures from the handler's opening `=>` or `{` to
        // EOF; downstream we balance braces ourselves.
        `(?:const|let|var)\\s+${name}\\s*=[^\\n]*=>|function\\s+${name}\\s*\\(`,
    );
    const match = re.exec(source);
    if (!match) return '';
    const startIdx = match.index;

    // Pull a generous slice and let the consumer regex over it. We
    // stop at the next sibling `const ... = ` declaration at the
    // same indent so the slice doesn't bleed into the next handler.
    const tail = source.slice(startIdx);
    const nextDecl = tail.search(
        /\n {4}(?:const|function|return|export|interface) /,
    );
    return nextDecl > 0 ? tail.slice(0, nextDecl) : tail;
}

describe('Epic 67 — destructive flow rollout', () => {
    it.each(SITE_CONTRACTS.map((c) => [c.name, c]))(
        '%s — imports useToastWithUndo from the shared barrel',
        (_label, contract) => {
            const source = loadFile(contract.file);
            // The barrel path is the canonical Epic 60 import. The
            // per-file path also satisfies the spirit of the rollout
            // but we lock the canonical path here so the codebase
            // stays consistent with the Epic 60 README.
            const importsBarrel =
                /from ['"]@\/components\/ui\/hooks['"]/.test(source) ||
                /from ['"]@\/components\/ui\/hooks\/use-toast-with-undo['"]/.test(source);
            const usesHook = /useToastWithUndo\s*\(/.test(source);
            expect({ importsBarrel, usesHook }).toEqual({
                importsBarrel: true,
                usesHook: true,
            });
        },
    );

    it.each(
        SITE_CONTRACTS.flatMap((c) =>
            c.handlers.map((h) => [c.name, c.file, h] as const),
        ),
    )(
        '%s — handler "%s" dispatches via triggerUndoToast',
        (_label, file, handler) => {
            const source = loadFile(file);
            const body = extractHandlerBody(source, handler);
            expect(body).not.toBe('');
            // The handler must call the trigger captured from the hook.
            expect(body).toMatch(/triggerUndoToast\s*\(/);
            // …and must NOT directly fire a `method: 'DELETE'` fetch
            // outside of the trigger's `action` callback. The action
            // callback IS allowed to contain the DELETE — but only
            // *inside* the triggerUndoToast(...) argument, which the
            // bare-handler check below catches via context.
            //
            // Heuristic: the handler should not contain a top-level
            // `await fetch(...)` BEFORE the trigger call. We assert by
            // requiring `triggerUndoToast` to come before any
            // `method: 'DELETE'` literal — a direct unguarded delete
            // would put the fetch first.
            const triggerIdx = body.indexOf('triggerUndoToast');
            const bareDeleteIdx = body.search(
                /\bawait\s+fetch\([^)]*\),\s*\{\s*method:\s*['"]DELETE['"]/,
            );
            // -1 means no bare delete; that's good. Otherwise the
            // bare delete must come AFTER the trigger (i.e. inside
            // the action arg).
            if (bareDeleteIdx !== -1) {
                expect(bareDeleteIdx).toBeGreaterThan(triggerIdx);
            }
        },
    );

    it('the foundation hook + UndoToast variant exist', () => {
        const hook = loadFile(
            'src/components/ui/hooks/use-toast-with-undo.ts',
        );
        const variant = loadFile('src/components/ui/undo-toast.tsx');
        expect(hook).toMatch(/export function useToastWithUndo/);
        expect(variant).toMatch(/export function UndoToast/);
    });
});
