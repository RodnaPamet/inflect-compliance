/* eslint-disable @typescript-eslint/no-explicit-any -- test
 * mocks, fixtures, and adapter shims that mirror runtime contracts
 * (Prisma extensions, NextRequest mocks, JSON-loaded fixtures,
 * spy harnesses). Per-line typing has poor cost/benefit ratio in
 * test files; the file-level disable is the codebase's standard
 * pattern for these surfaces (see also
 * tests/guards/helm-chart-foundation.test.ts and
 * tests/integration/audit-middleware.test.ts). */
/**
 * Unit tests for src/app-layer/usecases/audit.ts
 *
 * Wave 3 of GAP-02. Audit lifecycle is the surface auditors actually
 * see — title / scope / criteria / auditors / auditees / departments
 * are encrypted at rest (Epic B) AND surface in PDFs + audit-pack
 * share links + JSON exports. A sanitiser regression here means
 * stored XSS in the very deliverable that compliance teams hand to
 * external auditors.
 *
 * Behaviours protected:
 *   1. assertCanWrite gate on create / update.
 *   2. Sanitisation of title (always) + scope/criteria/auditors/
 *      auditees/departments (when supplied) on create AND update.
 *   3. status='PLANNED' default on create.
 *   4. generateChecklist=true derives items from the audit's selected
 *      framework's requirements; with no framework it falls back to
 *      control-derived items.
 *   5. updateAudit: notFound on missing audit; checklistUpdates
 *      sanitises notes per element (encrypted column).
 *   6. CREATE / UPDATE audit emit.
 */

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(),
}));

jest.mock('@/app-layer/repositories/AuditRepository', () => ({
    AuditRepository: {
        list: jest.fn(),
        getById: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        createChecklistItem: jest.fn(),
        updateChecklistItem: jest.fn(),
        lockStatus: jest.fn(),
    },
}));

jest.mock('@/lib/security/sanitize', () => ({
    sanitizePlainText: jest.fn((s: string | null | undefined) => `SANITISED(${s})`),
}));

jest.mock('../../../src/app-layer/events/audit', () => ({
    logEvent: jest.fn().mockResolvedValue(undefined),
}));

// feat/audit-cycle-unify — the FAIL → Finding + remediation-Task cascade
// delegates to the canonical createFinding / createTask usecases. Mock
// them so the cascade can be asserted without their full dependency trees.
jest.mock('@/app-layer/usecases/finding', () => ({
    createFinding: jest.fn().mockResolvedValue({ id: 'f1' }),
}));
jest.mock('@/app-layer/usecases/task', () => ({
    createChecklistFailureTask: jest.fn().mockResolvedValue({ id: 't1', key: 'TASK-1' }),
}));

import {
    createAudit,
    getAudit,
    listAudits,
    updateAudit,
} from '@/app-layer/usecases/audit';
import { runInTenantContext } from '@/lib/db-context';
import { AuditRepository } from '@/app-layer/repositories/AuditRepository';
import { createFinding } from '@/app-layer/usecases/finding';
import { createChecklistFailureTask } from '@/app-layer/usecases/task';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { logEvent } from '@/app-layer/events/audit';
import { makeRequestContext } from '../../helpers/make-context';
import { UpdateAuditSchema } from '@/lib/schemas';
import { AUDIT_STATUS_MOVES } from '@/app/t/[tenantSlug]/(app)/audits/_lib/status-variants';

const mockRunInTx = runInTenantContext as jest.MockedFunction<typeof runInTenantContext>;
const mockCreate = AuditRepository.create as jest.MockedFunction<typeof AuditRepository.create>;
const mockUpdate = AuditRepository.update as jest.MockedFunction<typeof AuditRepository.update>;
const mockCreateItem = AuditRepository.createChecklistItem as jest.MockedFunction<typeof AuditRepository.createChecklistItem>;
const mockUpdateItem = AuditRepository.updateChecklistItem as jest.MockedFunction<typeof AuditRepository.updateChecklistItem>;
const mockCreateFinding = createFinding as jest.MockedFunction<typeof createFinding>;
const mockCreateTask = createChecklistFailureTask as jest.MockedFunction<typeof createChecklistFailureTask>;
const mockSanitize = sanitizePlainText as jest.MockedFunction<typeof sanitizePlainText>;
const mockLog = logEvent as jest.MockedFunction<typeof logEvent>;
const mockLockStatus = AuditRepository.lockStatus as jest.MockedFunction<typeof AuditRepository.lockStatus>;

beforeEach(() => {
    jest.clearAllMocks();
    mockSanitize.mockImplementation((s: string | null | undefined) => `SANITISED(${s})`);
    mockCreate.mockResolvedValue({ id: 'a1', title: 'SANITISED(Q4 audit)' } as never);
    mockUpdate.mockResolvedValue({ id: 'a1' } as never);
    // An open audit unless a test says otherwise (#4531).
    mockLockStatus.mockResolvedValue({ status: 'IN_PROGRESS' });
    mockCreateFinding.mockResolvedValue({ id: 'f1' } as never);
    mockCreateTask.mockResolvedValue({ id: 't1', key: 'TASK-1' } as never);
});

// feat/audit-cycle-unify — update-path fake db carrying the checklist
// prefetch (transition detection) + the finding idempotency lookup.
function fakeUpdateDb(opts: {
    priorItems?: { id: string; prompt: string; result: string; auditId: string }[];
    existingFinding?: { id: string } | null;
} = {}) {
    return {
        auditChecklistItem: {
            findMany: jest.fn().mockResolvedValue(opts.priorItems ?? []),
        },
        finding: {
            findFirst: jest.fn().mockResolvedValue(opts.existingFinding ?? null),
        },
        auditCycle: {
            findFirst: jest.fn().mockResolvedValue({ id: 'cyc1' }),
        },
    };
}

function fakeDbWithControls(controls: { id: string; name: string; annexId?: string }[] = []) {
    return {
        control: { findMany: jest.fn().mockResolvedValue(controls) },
    };
}

// For the framework-derived checklist path: the audit has a frameworkKey, so
// createAudit resolves the Framework then reads its FrameworkRequirement rows.
function fakeDbWithFramework(requirements: { code: string; title: string | null }[]) {
    return {
        framework: { findFirst: jest.fn().mockResolvedValue({ id: 'fw1' }) },
        frameworkRequirement: { findMany: jest.fn().mockResolvedValue(requirements) },
        control: { findMany: jest.fn().mockResolvedValue([]) },
    };
}

describe('createAudit', () => {
    it('rejects READER (canWrite gate)', async () => {
        await expect(
            createAudit(makeRequestContext('READER'), { title: 'Q4' }),
        ).rejects.toThrow();
        expect(mockRunInTx).not.toHaveBeenCalled();
    });

    it('rejects AUDITOR — auditors view but cannot create audits', async () => {
        await expect(
            createAudit(makeRequestContext('AUDITOR'), { title: 'Q4' }),
        ).rejects.toThrow();
    });

    it('sanitises title + every encrypted free-text field', async () => {
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(fakeDbWithControls() as never));

        await createAudit(makeRequestContext('EDITOR'), {
            title: '<b>Q4</b>',
            scope: '<script>alert(1)</script>',
            criteria: 'criteria-text',
            auditors: 'Alice;Bob',
            auditees: 'Carol',
            departments: 'Eng;Ops',
        });

        const repoArgs = mockCreate.mock.calls[0][2];
        // Regression: a refactor that drops sanitiser wrappers around
        // these encrypted columns would persist raw HTML — surfacing
        // as stored XSS in the PDF / audit-pack that external auditors
        // open.
        expect(repoArgs.title).toBe('SANITISED(<b>Q4</b>)');
        expect(repoArgs.auditScope).toBe('SANITISED(<script>alert(1)</script>)');
        expect(repoArgs.criteria).toBe('SANITISED(criteria-text)');
        expect(repoArgs.auditors).toBe('SANITISED(Alice;Bob)');
        expect(repoArgs.auditees).toBe('SANITISED(Carol)');
        expect(repoArgs.departments).toBe('SANITISED(Eng;Ops)');
    });

    it('persists status=PLANNED by default', async () => {
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(fakeDbWithControls() as never));

        await createAudit(makeRequestContext('EDITOR'), { title: 'Q4' });

        expect(mockCreate.mock.calls[0][2].status).toBe('PLANNED');
    });

    it('generateChecklist=true with a framework derives items from that framework\'s requirements', async () => {
        const requirements = Array.from({ length: 8 }, (_, i) => ({
            code: `R.${i}`, title: `Req ${i}`,
        }));
        // The created audit carries the selected frameworkKey.
        mockCreate.mockResolvedValueOnce({ id: 'a1', title: 'SANITISED(Q4)', frameworkKey: 'OWASP' } as never);
        const db = fakeDbWithFramework(requirements);
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(db as never));

        await createAudit(makeRequestContext('EDITOR'), {
            title: 'Q4',
            frameworkKey: 'OWASP',
            generateChecklist: true,
        });

        // One checklist item per framework requirement — NOT a hardcoded
        // ISO 27001 list. The control fallback is not used when the framework
        // yields requirements.
        expect(mockCreateItem).toHaveBeenCalledTimes(8);
        expect(db.frameworkRequirement.findMany).toHaveBeenCalled();
        expect(db.control.findMany).not.toHaveBeenCalled();
    });

    it('generateChecklist=true with NO framework falls back to control-derived items', async () => {
        const controls = Array.from({ length: 5 }, (_, i) => ({
            id: `c${i}`, name: `Control ${i}`, annexId: `A.${i}`,
        }));
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) =>
            fn(fakeDbWithControls(controls) as never),
        );

        await createAudit(makeRequestContext('EDITOR'), {
            title: 'Q4',
            generateChecklist: true,
        });

        // No framework → fallback seeds up to 15 items from the tenant's
        // controls (5 here).
        expect(mockCreateItem).toHaveBeenCalledTimes(5);
    });

    it('generateChecklist=false (default) creates NO checklist items', async () => {
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(fakeDbWithControls() as never));

        await createAudit(makeRequestContext('EDITOR'), { title: 'Q4' });

        expect(mockCreateItem).not.toHaveBeenCalled();
    });

    it('emits CREATE Audit audit', async () => {
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(fakeDbWithControls() as never));

        await createAudit(makeRequestContext('EDITOR'), { title: 'Q4' });

        expect(mockLog).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            expect.objectContaining({
                action: 'CREATE',
                entityType: 'Audit',
            }),
        );
    });
});

describe('updateAudit', () => {
    it('throws notFound on missing audit (cross-tenant id)', async () => {
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn({} as never));
        mockUpdate.mockResolvedValueOnce(null as never);

        await expect(
            updateAudit(makeRequestContext('EDITOR'), 'missing', { title: 'x' }),
        ).rejects.toThrow(/Audit not found/);
    });

    it('rejects READER on update (canWrite)', async () => {
        await expect(
            updateAudit(makeRequestContext('READER'), 'a1', { title: 'x' }),
        ).rejects.toThrow();
    });

    it('preserves "untouched" semantics on undefined fields (no SET on update)', async () => {
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn({} as never));

        await updateAudit(makeRequestContext('EDITOR'), 'a1', { title: 'new' });

        const repoArgs = mockUpdate.mock.calls[0][3];
        // Regression: a flatten that turned `sanitizeOptional` into
        // `sanitize(v ?? '')` would silently SET '' on every column — a
        // single-field PATCH would wipe encrypted state across the row.
        expect(repoArgs.title).toBe('SANITISED(new)');
        expect(repoArgs.auditScope).toBeUndefined();
        expect(repoArgs.criteria).toBeUndefined();
        expect(repoArgs.auditors).toBeUndefined();
    });

    it('sanitises notes per checklistUpdates element (encrypted column)', async () => {
        // Prior state: neither item was FAIL, and i2's FAIL transition
        // finds no existing finding — but we only assert sanitisation here.
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) =>
            fn(fakeUpdateDb({
                priorItems: [
                    { id: 'i1', prompt: 'P1', result: 'NOT_TESTED', auditId: 'a1' },
                    { id: 'i2', prompt: 'P2', result: 'NOT_TESTED', auditId: 'a1' },
                ],
            }) as never),
        );

        await updateAudit(makeRequestContext('EDITOR'), 'a1', {
            title: 'x',
            checklistUpdates: [
                { id: 'i1', result: 'PASS', notes: '<script>x</script>' },
                { id: 'i2', result: 'FAIL', notes: 'plain note' },
            ],
        });

        // Each item gets sanitised individually — the per-element
        // wrapper protects evidence trails on PDF export. The data arg is
        // the 5th positional (auditId was inserted at index [3]).
        expect(mockUpdateItem).toHaveBeenCalledTimes(2);
        const firstNoteArg = (mockUpdateItem.mock.calls[0] as any[])[4];
        expect(firstNoteArg.notes).toBe('SANITISED(<script>x</script>)');
        const secondNoteArg = (mockUpdateItem.mock.calls[1] as any[])[4];
        expect(secondNoteArg.notes).toBe('SANITISED(plain note)');
        // result is enum-shaped — must NOT be sanitised (would mangle the value).
        expect(firstNoteArg.result).toBe('PASS');
    });

    it('emits UPDATE Audit audit', async () => {
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn({} as never));

        await updateAudit(makeRequestContext('EDITOR'), 'a1', { title: 'x' });

        expect(mockLog).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            expect.objectContaining({
                action: 'UPDATE',
                entityType: 'Audit',
            }),
        );
    });

    // ── feat/audit-cycle-unify — checklist FAIL → Finding + Task cascade ──
    describe('checklist FAIL cascade', () => {
        it('a NOT_TESTED → FAIL transition spawns one Finding + one remediation Task', async () => {
            mockRunInTx.mockImplementationOnce(async (_ctx, fn) =>
                fn(fakeUpdateDb({
                    priorItems: [{ id: 'i1', prompt: 'Verify A.5.1 access policy', result: 'NOT_TESTED', auditId: 'a1' }],
                    existingFinding: null,
                }) as never),
            );

            await updateAudit(makeRequestContext('EDITOR'), 'a1', {
                checklistUpdates: [{ id: 'i1', result: 'FAIL', notes: 'no policy on file' }],
            });

            expect(mockCreateFinding).toHaveBeenCalledTimes(1);
            const findingArg = mockCreateFinding.mock.calls[0][1];
            expect(findingArg).toMatchObject({
                auditId: 'a1',
                type: 'NONCONFORMITY',
                severity: 'MEDIUM',
                sourceKind: 'AUDIT_CHECKLIST',
                sourceRef: 'i1',
            });

            expect(mockCreateTask).toHaveBeenCalledTimes(1);
            const taskArg = mockCreateTask.mock.calls[0][1];
            // The type, source and (absent) assignee are fixed inside
            // `createChecklistFailureTask`; the cascade names the finding.
            expect(taskArg).toMatchObject({ findingId: 'f1' });
            expect((taskArg.metadataJson as Record<string, unknown>).findingId).toBe('f1');
        });

        it('is idempotent — no duplicate Finding when one already exists for the item (PASS→FAIL re-toggle)', async () => {
            mockRunInTx.mockImplementationOnce(async (_ctx, fn) =>
                fn(fakeUpdateDb({
                    priorItems: [{ id: 'i1', prompt: 'P', result: 'PASS', auditId: 'a1' }],
                    existingFinding: { id: 'existing-f' },
                }) as never),
            );

            await updateAudit(makeRequestContext('EDITOR'), 'a1', {
                checklistUpdates: [{ id: 'i1', result: 'FAIL' }],
            });

            expect(mockCreateFinding).not.toHaveBeenCalled();
            expect(mockCreateTask).not.toHaveBeenCalled();
        });

        it('does NOT cascade when the item was already FAIL (no real transition)', async () => {
            mockRunInTx.mockImplementationOnce(async (_ctx, fn) =>
                fn(fakeUpdateDb({
                    priorItems: [{ id: 'i1', prompt: 'P', result: 'FAIL', auditId: 'a1' }],
                    existingFinding: null,
                }) as never),
            );

            await updateAudit(makeRequestContext('EDITOR'), 'a1', {
                checklistUpdates: [{ id: 'i1', result: 'FAIL', notes: 're-saved' }],
            });

            expect(mockCreateFinding).not.toHaveBeenCalled();
            expect(mockCreateTask).not.toHaveBeenCalled();
        });
    });
});

// ── #6035 — the Auditor's fieldwork: checklist results, through audits.fieldwork ──
describe('updateAudit — audit fieldwork (#6035)', () => {
    function priorDb(result = 'NOT_TESTED') {
        return fakeUpdateDb({ priorItems: [{ id: 'i1', prompt: 'P1', result, auditId: 'a1' }] });
    }

    it.each(['PASS', 'NOT_TESTED', 'NOT_APPLICABLE'] as const)('an AUDITOR records %s, and nothing cascades', async (result) => {
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(priorDb() as never));

        await updateAudit(makeRequestContext('AUDITOR'), 'a1', {
            checklistUpdates: [{ id: 'i1', result: result as never, notes: 'sampled 5' }],
        });

        expect(mockUpdateItem).toHaveBeenCalledTimes(1);
        expect((mockUpdateItem.mock.calls[0] as any[])[4].result).toBe(result);
        expect(mockCreateFinding).not.toHaveBeenCalled();
        expect(mockCreateTask).not.toHaveBeenCalled();
    });

    it('an AUDITOR’s FAIL opens the finding and its remediation task, once', async () => {
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(priorDb() as never));

        await updateAudit(makeRequestContext('AUDITOR'), 'a1', {
            checklistUpdates: [{ id: 'i1', result: 'FAIL', notes: 'no evidence of review' }],
        });

        expect(mockCreateFinding).toHaveBeenCalledTimes(1);
        expect(mockCreateTask).toHaveBeenCalledTimes(1);
        const taskArg = mockCreateTask.mock.calls[0][1] as Record<string, unknown>;
        expect(taskArg).not.toHaveProperty('assigneeUserId');
    });

    it('moving away from Not applicable opens nothing', async () => {
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(priorDb('NOT_APPLICABLE') as never));

        await updateAudit(makeRequestContext('AUDITOR'), 'a1', { checklistUpdates: [{ id: 'i1', result: 'PASS' }] });

        expect(mockCreateFinding).not.toHaveBeenCalled();
    });

    it.each([
        ['the title', { title: 'Renamed' }],
        ['the status', { status: 'COMPLETED' as const }],
        ['a cleared field', { auditors: null }],
    ])('an AUDITOR changing %s alongside a result is refused before anything is read', async (_label, extra) => {
        await expect(
            updateAudit(makeRequestContext('AUDITOR'), 'a1', {
                ...extra,
                checklistUpdates: [{ id: 'i1', result: 'PASS' }],
            }),
        ).rejects.toThrow();
        expect(mockRunInTx).not.toHaveBeenCalled();
        expect(mockUpdateItem).not.toHaveBeenCalled();
    });

    it('a READER recording a result is refused', async () => {
        await expect(
            updateAudit(makeRequestContext('READER'), 'a1', { checklistUpdates: [{ id: 'i1', result: 'PASS' }] }),
        ).rejects.toThrow(/permission to record audit fieldwork/);
        expect(mockRunInTx).not.toHaveBeenCalled();
    });

    it('a custom role on an AUDITOR base without audits.fieldwork is refused', async () => {
        const ctx = makeRequestContext('AUDITOR');
        ctx.appPermissions = { ...ctx.appPermissions!, audits: { ...ctx.appPermissions!.audits, fieldwork: false } };
        await expect(
            updateAudit(ctx, 'a1', { checklistUpdates: [{ id: 'i1', result: 'PASS' }] }),
        ).rejects.toThrow(/permission to record audit fieldwork/);
    });
});

// ── feat/audit-cycle-unify — createAudit accepts an optional AuditCycle ──
describe('createAudit — auditCycleId association', () => {
    it('rejects an auditCycleId that does not belong to the tenant', async () => {
        const db = {
            ...fakeDbWithControls(),
            auditCycle: { findFirst: jest.fn().mockResolvedValue(null) },
        };
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(db as never));

        await expect(
            createAudit(makeRequestContext('EDITOR'), { title: 'Q4', auditCycleId: 'foreign-cycle' }),
        ).rejects.toThrow();
        // The cycle miss short-circuits before the create write.
        expect(mockCreate).not.toHaveBeenCalled();
    });

    it('persists a valid auditCycleId', async () => {
        const db = {
            ...fakeDbWithControls(),
            auditCycle: { findFirst: jest.fn().mockResolvedValue({ id: 'cyc1' }) },
        };
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(db as never));

        await createAudit(makeRequestContext('EDITOR'), { title: 'Q4', auditCycleId: 'cyc1' });

        expect(mockCreate.mock.calls[0][2].auditCycleId).toBe('cyc1');
    });

    it('defaults auditCycleId to null for a standalone audit', async () => {
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(fakeDbWithControls() as never));

        await createAudit(makeRequestContext('EDITOR'), { title: 'Q4' });

        expect(mockCreate.mock.calls[0][2].auditCycleId).toBeNull();
    });
});

/**
 * The status moves the audits hub offers (`AUDIT_STATUS_MOVES`: one step
 * forward, one step back, Cancel while not done) must all be moves the server
 * takes. `updateAudit` has no transition rules today, so each lands; if rules
 * are ever added, this fails until the hub's table and the rules agree.
 */
describe('updateAudit — the status moves the audits hub offers', () => {
    const offered: Array<[string, string]> = Object.entries(AUDIT_STATUS_MOVES).flatMap(
        ([from, moves]) => [
            ...(moves.forward ? [[from, moves.forward] as [string, string]] : []),
            ...(moves.back ? [[from, moves.back] as [string, string]] : []),
            ...(moves.cancellable ? [[from, 'CANCELLED'] as [string, string]] : []),
        ],
    );

    it('offers the one-step-back and Cancel moves, not only the forward ones', () => {
        expect(offered).toEqual(expect.arrayContaining([
            ['IN_PROGRESS', 'PLANNED'],
            ['COMPLETED', 'IN_PROGRESS'],
            ['PLANNED', 'CANCELLED'],
            ['IN_PROGRESS', 'CANCELLED'],
        ]));
    });

    it.each(offered)('%s → %s passes the schema and reaches the row', async (from, to) => {
        const body = UpdateAuditSchema.parse({ status: to });
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(fakeUpdateDb() as never));
        // From the status the hub offers it from: the read-only rule (#4531)
        // must admit every move the hub offers, Completed → In Progress included.
        mockLockStatus.mockResolvedValueOnce({ status: from });

        await updateAudit(makeRequestContext('EDITOR'), 'a1', body);

        expect(mockUpdate.mock.calls[0][3].status).toBe(to);
    });

    it('the schema refuses a status that is not an AuditStatus', () => {
        expect(UpdateAuditSchema.safeParse({ status: 'REOPENED' }).success).toBe(false);
    });

    it('a role without the write tier cannot move the status', async () => {
        await expect(
            updateAudit(makeRequestContext('READER'), 'a1', { status: 'CANCELLED' }),
        ).rejects.toThrow(/permission to change audits/);
        expect(mockUpdate).not.toHaveBeenCalled();
    });
});

/**
 * A COMPLETED or CANCELLED audit is read-only (#4531, owner decision
 * 2026-10-30). COMPLETED accepts only the move back to IN_PROGRESS; CANCELLED
 * accepts nothing. A refusal writes nothing at all: no field, no checklist
 * result, no FAIL cascade, no audit-log row.
 */
describe('updateAudit — a completed or cancelled audit is read-only', () => {
    const ctx = makeRequestContext('EDITOR');
    const failItem = [{ id: 'ci-1', prompt: 'Access reviewed', result: 'NOT_TESTED', auditId: 'a1' }];

    async function attempt(status: string, body: Record<string, unknown>) {
        const db = fakeUpdateDb({ priorItems: failItem });
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(db as never));
        mockLockStatus.mockResolvedValueOnce({ status });
        return updateAudit(ctx, 'a1', UpdateAuditSchema.parse(body));
    }

    function expectNothingWritten() {
        expect(mockUpdate).not.toHaveBeenCalled();
        expect(mockUpdateItem).not.toHaveBeenCalled();
        expect(mockCreateFinding).not.toHaveBeenCalled();
        expect(mockCreateTask).not.toHaveBeenCalled();
        expect(mockLog).not.toHaveBeenCalled();
    }

    it.each([
        ['an edit to a field', { title: 'Renamed' }],
        ['a checklist FAIL, which would raise a finding', { checklistUpdates: [{ id: 'ci-1', result: 'FAIL' }] }],
        ['a move to CANCELLED', { status: 'CANCELLED' }],
        ['a move to PLANNED', { status: 'PLANNED' }],
        ['a reopen that also edits a field', { status: 'IN_PROGRESS', title: 'Renamed' }],
    ])('refuses %s on a COMPLETED audit, writing nothing', async (_what, body) => {
        await expect(attempt('COMPLETED', body)).rejects.toMatchObject({
            status: 409,
            details: { reason: 'AUDIT_COMPLETED_READ_ONLY' },
        });
        expectNothingWritten();
    });

    it('accepts the move back to IN_PROGRESS on a COMPLETED audit', async () => {
        await attempt('COMPLETED', { status: 'IN_PROGRESS' });
        expect(mockUpdate.mock.calls[0][3].status).toBe('IN_PROGRESS');
    });

    it.each([
        ['an edit to a field', { title: 'Renamed' }],
        ['a checklist FAIL, which would raise a finding', { checklistUpdates: [{ id: 'ci-1', result: 'FAIL' }] }],
        ['a reopen to IN_PROGRESS', { status: 'IN_PROGRESS' }],
        ['a reopen to PLANNED', { status: 'PLANNED' }],
    ])('refuses %s on a CANCELLED audit, writing nothing', async (_what, body) => {
        await expect(attempt('CANCELLED', body)).rejects.toMatchObject({
            status: 409,
            details: { reason: 'AUDIT_CANCELLED_READ_ONLY' },
        });
        expectNothingWritten();
    });

    it.each(['PLANNED', 'IN_PROGRESS'])('still accepts edits and a checklist FAIL on a %s audit', async (status) => {
        await attempt(status, { title: 'Renamed', checklistUpdates: [{ id: 'ci-1', result: 'FAIL' }] });
        expect(mockUpdate).toHaveBeenCalled();
        expect(mockUpdateItem).toHaveBeenCalled();
        expect(mockCreateFinding).toHaveBeenCalled();
    });

    it('an audit that is not this tenant’s is not found, and nothing is written', async () => {
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(fakeUpdateDb() as never));
        mockLockStatus.mockResolvedValueOnce(null);
        await expect(updateAudit(ctx, 'a1', { title: 'x' })).rejects.toMatchObject({ status: 404 });
        expectNothingWritten();
    });
});

describe('listAudits / getAudit', () => {
    const mockList = AuditRepository.list as jest.MockedFunction<typeof AuditRepository.list>;
    const mockGetById = AuditRepository.getById as jest.MockedFunction<typeof AuditRepository.getById>;

    function readDb(groups: { auditChecklistItemId: string; _count: { _all: number } }[] = []) {
        return { comment: { groupBy: jest.fn().mockResolvedValue(groups) } };
    }

    it('lists with no options by default, and passes a cycle filter through', async () => {
        mockList.mockResolvedValue([] as never);
        const db = readDb();
        mockRunInTx.mockImplementation(async (_ctx, fn) => fn(db as never));
        const ctx = makeRequestContext('READER');

        await listAudits(ctx);
        await listAudits(ctx, { auditCycleId: 'cyc1', take: 10 });

        expect(mockList.mock.calls[0][2]).toEqual({});
        expect(mockList.mock.calls[1][2]).toEqual({ auditCycleId: 'cyc1', take: 10 });
    });

    it('an audit that is not this tenant’s is not found', async () => {
        mockGetById.mockResolvedValueOnce(null as never);
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(readDb() as never));

        await expect(getAudit(makeRequestContext('READER'), 'a-foreign')).rejects.toMatchObject({ status: 404 });
    });

    it('counts each checklist item’s comment threads, zero where it has none', async () => {
        mockGetById.mockResolvedValueOnce({
            id: 'a1',
            checklist: [{ id: 'i1', prompt: 'P1' }, { id: 'i2', prompt: 'P2' }],
        } as never);
        const db = readDb([{ auditChecklistItemId: 'i1', _count: { _all: 3 } }]);
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(db as never));

        const audit = await getAudit(makeRequestContext('READER'), 'a1');

        expect(audit.checklist).toEqual([
            { id: 'i1', prompt: 'P1', commentCount: 3 },
            { id: 'i2', prompt: 'P2', commentCount: 0 },
        ]);
        expect(db.comment.groupBy.mock.calls[0][0].where.auditChecklistItemId).toEqual({ in: ['i1', 'i2'] });
    });

    it('an audit read without its checklist has an empty one, and asks for no counts', async () => {
        mockGetById.mockResolvedValueOnce({ id: 'a1' } as never);
        const db = readDb();
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(db as never));

        const audit = await getAudit(makeRequestContext('READER'), 'a1');

        expect(audit.checklist).toEqual([]);
        expect(db.comment.groupBy).not.toHaveBeenCalled();
    });
});

describe('createAudit / updateAudit — the wording and the ids it is given', () => {
    it('stores the schedule as a date when one is given', async () => {
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) => fn(fakeDbWithControls() as never));

        await createAudit(makeRequestContext('EDITOR'), { title: 'Q4', schedule: '2026-12-31' });

        const data = (mockCreate.mock.calls[0] as any[])[2];
        expect(data.schedule).toEqual(new Date('2026-12-31'));
    });

    it('words a requirement with no title by its code alone, and a control with no annex as Custom', async () => {
        mockCreate.mockResolvedValueOnce({ id: 'a1', title: 'SANITISED(Q4)', frameworkKey: 'OWASP' } as never);
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) =>
            fn(fakeDbWithFramework([{ code: 'R.1', title: null }]) as never),
        );
        await createAudit(makeRequestContext('EDITOR'), { title: 'Q4', frameworkKey: 'OWASP', generateChecklist: true });
        expect((mockCreateItem.mock.calls[0] as any[])[3]).toBe('Verify R.1: confirm implementation and evidence');

        mockRunInTx.mockImplementationOnce(async (_ctx, fn) =>
            fn(fakeDbWithControls([{ id: 'c1', name: 'Backups' }]) as never),
        );
        await createAudit(makeRequestContext('EDITOR'), { title: 'Q4', generateChecklist: true });
        expect((mockCreateItem.mock.calls[1] as any[])[3]).toBe(
            'Verify control "Backups" (Custom): check implementation status and evidence',
        );
    });

    it('skips a checklist id that is not one of this tenant’s items', async () => {
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) =>
            fn(fakeUpdateDb({ priorItems: [{ id: 'i1', prompt: 'P1', result: 'NOT_TESTED', auditId: 'a1' }] }) as never),
        );

        await updateAudit(makeRequestContext('AUDITOR'), 'a1', {
            checklistUpdates: [
                { id: 'foreign', result: 'FAIL' },
                { id: 'i1', result: 'PASS' },
            ],
        });

        expect(mockUpdateItem).toHaveBeenCalledTimes(1);
        expect((mockUpdateItem.mock.calls[0] as any[])[2]).toBe('i1');
        expect(mockCreateFinding).not.toHaveBeenCalled();
    });

    it('shortens a long prompt for the finding title, keeping the whole prompt in its description', async () => {
        const prompt = 'Verify '.repeat(30).trim();
        mockRunInTx.mockImplementationOnce(async (_ctx, fn) =>
            fn(fakeUpdateDb({ priorItems: [{ id: 'i1', prompt, result: 'NOT_TESTED', auditId: 'a1' }] }) as never),
        );

        await updateAudit(makeRequestContext('AUDITOR'), 'a1', { checklistUpdates: [{ id: 'i1', result: 'FAIL' }] });

        const finding = mockCreateFinding.mock.calls[0][1] as { title: string; description: string };
        expect(finding.title).toHaveLength(118);
        expect(finding.title.endsWith('…')).toBe(true);
        expect(finding.description).toBe(`Audit checklist item failed: ${prompt}`);
    });
});
