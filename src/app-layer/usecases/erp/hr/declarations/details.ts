/**
 * What the declarations need and payroll does not hold (Inflect Business
 * P24.1): how somebody's name divides into the form's family name and
 * initials, when three names do not say it, and the row of the minimum
 * insurable income table the employer belongs to.
 */
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';
import type { DeclarationNameParts } from '@/lib/erp/declarations/contract';
import { CYRILLIC_FAMILY_NAME, CYRILLIC_INITIALS } from '@/lib/erp/declarations/record';
import { EMPTY_EMPLOYER_FILING, wrongEmployerFields, type EmployerFilingDetails } from '@/lib/erp/official/employer';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { erpStaleVersion } from '../../policy';
import { readEmploymentInTx } from '../employment-views';
import { assertNotOwnRecord } from '../own';
import { assertPayrollPrepare, assertPayrollRead } from '../payroll/gate';
import { invalidField, readPayrollBookInTx } from '../payroll/setup';
import { actorId, lockEmploymentInTx } from '../records';
import { asDeclarationRefusal, declarationDigest } from './guards';

const KIND = 'DECLARATION';

export interface DeclarationNameView extends DeclarationNameParts {
    readonly version: number;
}

/** The recorded name parts of these people, by employment. */
export async function namePartsInTx(db: PrismaTx, tenantId: string, employmentIds: readonly string[]): Promise<Map<string, DeclarationNameParts>> {
    if (employmentIds.length === 0) return new Map();
    const rows = await db.erpInsuredPersonDetail.findMany({
        where: { tenantId, detailKind: KIND, employmentId: { in: [...employmentIds] } }, select: { employmentId: true, insuredDetails: true }, take: employmentIds.length,
    });
    return new Map(rows.map((r) => [r.employmentId, JSON.parse(r.insuredDetails) as DeclarationNameParts]));
}

export async function readDeclarationName(ctx: RequestContext, employmentId: string): Promise<DeclarationNameView | null> {
    await assertPayrollRead(ctx, 'ErpEmployment', employmentId);
    return runInTenantReadContext(ctx, async (db) => {
        await readEmploymentInTx(db, ctx, employmentId);
        const row = await db.erpInsuredPersonDetail.findUnique({
            where: { employmentId_detailKind: { employmentId, detailKind: KIND }, tenantId: ctx.tenantId }, select: { insuredDetails: true, version: true },
        });
        return row ? { ...(JSON.parse(row.insuredDetails) as DeclarationNameParts), version: row.version } : null;
    });
}

function checkName(input: DeclarationNameParts): DeclarationNameParts {
    const familyName = sanitizePlainText(input.familyName).replace(/\s+/g, ' ').trim().toUpperCase();
    const initials = sanitizePlainText(input.initials).replace(/[\s.]/g, '').toUpperCase();
    if (!CYRILLIC_FAMILY_NAME.test(familyName)) throw badRequest('Write the family name in Cyrillic letters, as the form takes it.', invalidField('familyName'));
    if (!CYRILLIC_INITIALS.test(initials)) throw badRequest('Write one or two initials in Cyrillic letters.', invalidField('initials'));
    return { familyName, initials };
}

export async function saveDeclarationName(ctx: RequestContext, employmentId: string, input: DeclarationNameParts & { readonly expectedVersion: number | null }): Promise<DeclarationNameView> {
    await assertPayrollPrepare(ctx, 'ErpEmployment', employmentId);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    const parts = checkName(input);
    return asDeclarationRefusal(() => runInTenantContext(ctx, async (db) => {
        await lockEmploymentInTx(db, ctx.tenantId, employmentId);
        await readEmploymentInTx(db, ctx, employmentId);
        const key = { employmentId_detailKind: { employmentId, detailKind: KIND } };
        const before = await db.erpInsuredPersonDetail.findUnique({ where: { ...key, tenantId: ctx.tenantId }, select: { detailHash: true, version: true } });
        const detailHash = declarationDigest('detail', { employmentId, parts });
        if (before?.detailHash === detailHash) return { ...parts, version: before.version };
        if ((before?.version ?? null) !== input.expectedVersion) throw erpStaleVersion('name', { version: before?.version ?? null });
        const data = { insuredDetails: canonicalJson(parts), detailHash, updatedByUserId: actorId(ctx) };
        const saved = before
            ? await db.erpInsuredPersonDetail.update({ where: { ...key, tenantId: ctx.tenantId, version: before.version }, data: { ...data, version: before.version + 1 }, select: { id: true, version: true } })
            : await db.erpInsuredPersonDetail.create({ data: { ...data, tenantId: ctx.tenantId, employmentId, detailKind: KIND }, select: { id: true, version: true } });
        await logEvent(db, ctx, {
            action: 'ERP_DECLARATION_NAME_SAVED', entityType: 'ErpInsuredPersonDetail', entityId: saved.id,
            detailsJson: { category: 'custom', event: 'erp_declaration_name_saved', employmentId, version: saved.version },
        });
        return { ...parts, version: saved.version };
    }));
}

export interface DeclarationEmployerView {
    readonly bookId: string;
    /** Null until somebody records it. */
    readonly activityRow: string | null;
    /** What official files state about the employer; null until somebody records it. */
    readonly filing: EmployerFilingDetails | null;
    readonly version: number | null;
}

export async function employerDetailInTx(db: PrismaTx, tenantId: string, bookId: string): Promise<DeclarationEmployerView> {
    const row = await db.erpDeclarationEmployerDetail.findFirst({ where: { tenantId, bookId }, select: { activityRow: true, employerFilingDetails: true, version: true } });
    const filing = row?.employerFilingDetails ? (JSON.parse(row.employerFilingDetails) as EmployerFilingDetails) : null;
    return { bookId, activityRow: row?.activityRow ?? null, filing, version: row?.version ?? null };
}

export async function readDeclarationEmployer(ctx: RequestContext, bookId: string): Promise<DeclarationEmployerView> {
    await assertPayrollRead(ctx, 'ErpBook', bookId);
    return runInTenantReadContext(ctx, async (db) => employerDetailInTx(db, ctx.tenantId, (await readPayrollBookInTx(db, ctx, bookId, false)).id));
}

const cleanText = (value: string) => sanitizePlainText(value).replace(/\s+/g, ' ').trim();

function checkFiling(input: EmployerFilingDetails): EmployerFilingDetails {
    const { noiOffice, representative: r, ...texts } = { ...EMPTY_EMPLOYER_FILING, ...input };
    const filing: EmployerFilingDetails = {
        region: cleanText(texts.region), municipality: cleanText(texts.municipality), city: cleanText(texts.city), postCode: cleanText(texts.postCode), street: cleanText(texts.street),
        phone: cleanText(texts.phone), email: cleanText(texts.email), noiOffice,
        representative: { firstName: cleanText(r.firstName), middleName: cleanText(r.middleName), familyName: cleanText(r.familyName), position: cleanText(r.position) },
    };
    const wrong = wrongEmployerFields(filing);
    if (wrong.length > 0) throw badRequest('Some of the employer details do not fit the official forms.', { ...invalidField(wrong[0]), fields: wrong });
    return filing;
}

export interface DeclarationEmployerInput {
    readonly activityRow: string;
    /** Left out, what is recorded stays. */
    readonly filing?: EmployerFilingDetails;
    readonly expectedVersion: number | null;
}

export async function saveDeclarationEmployer(ctx: RequestContext, bookId: string, input: DeclarationEmployerInput): Promise<DeclarationEmployerView> {
    await assertPayrollPrepare(ctx, 'ErpBook', bookId);
    const activityRow = input.activityRow.trim();
    if (!/^[1-9]\d{0,2}$/.test(activityRow)) throw badRequest('Write the number of the table row, 1 to 999.', invalidField('activityRow'));
    const asked = input.filing === undefined ? undefined : checkFiling(input.filing);
    return asDeclarationRefusal(() => runInTenantContext(ctx, async (db) => {
        const book = await readPayrollBookInTx(db, ctx, bookId, true);
        const before = await employerDetailInTx(db, ctx.tenantId, book.id);
        const filing = asked ?? before.filing;
        if (before.activityRow === activityRow && canonicalJson(before.filing) === canonicalJson(filing)) return before;
        if (before.version !== input.expectedVersion) throw erpStaleVersion('employer detail', before);
        const data = { activityRow, employerFilingDetails: filing === null ? null : canonicalJson(filing), updatedByUserId: actorId(ctx) };
        const saved = before.version === null
            ? await db.erpDeclarationEmployerDetail.create({ data: { ...data, tenantId: ctx.tenantId, bookId: book.id }, select: { id: true, version: true } })
            : await db.erpDeclarationEmployerDetail.update({ where: { bookId: book.id, tenantId: ctx.tenantId, version: before.version }, data: { ...data, version: before.version + 1 }, select: { id: true, version: true } });
        await logEvent(db, ctx, {
            action: 'ERP_DECLARATION_EMPLOYER_SAVED', entityType: 'ErpDeclarationEmployerDetail', entityId: saved.id,
            detailsJson: { category: 'custom', event: 'erp_declaration_employer_saved', bookId: book.id, activityRow, filingDetailsRecorded: filing !== null, version: saved.version },
        });
        return { bookId: book.id, activityRow, filing, version: saved.version };
    }));
}
