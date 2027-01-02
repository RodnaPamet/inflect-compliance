/**
 * The yearly corporate tax return as a packet (Inflect Business P19): a
 * schedule of the return's rows from the locked year and, once the company's
 * details are saved, the same return in НАП's own file layout (P35.2), for a
 * person to check, sign and upload. The year is one step, because its figures are a fixed
 * number of rows whatever the ledger holds.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, internal } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';
import { citRulesetFor } from '@/lib/erp/cit/ruleset';
import { citContent, citScheduleCsv } from '@/lib/erp/cit/schedule';
import { citReturnXml, type CitReturnInput } from '@/lib/erp/cit/xml/return';
import { filingDeadline } from '@/lib/erp/filing/calendar';
import type { ErpPacketPartKind } from '@/lib/erp/filing/contract';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { onWorkingDay } from '@/lib/erp/tax-days';
import type { FilingBook, FilingPacketService, FilingPart, FilingRefusal } from '../filing/packet-service';
import { requireCitYearSourceInTx, type CitYearSource } from './source';
import { requireCitRules } from './support';

/** Tax years this far back are outside what may still be corrected. */
const CORRECTED_FOR_YEARS = 5;

/** The year from its locked months; a year still open for its closing entries is estimated, never filed. */
async function lockedYearInTx(db: PrismaTx, ctx: RequestContext, book: FilingBook, periodLabel: string): Promise<CitYearSource> {
    const source = await requireCitYearSourceInTx(db, ctx, book.id, Number(periodLabel), requireCitRules(Number(periodLabel)));
    if (source.basis !== 'LOCKED') throw new ConflictError('Lock every month of the year first.', { reason: 'ERP_CIT_YEAR_NOT_LOCKED', periodCodes: source.months });
    return source;
}

const FILES: Readonly<Partial<Record<ErpPacketPartKind, { readonly extension: string; readonly contentType: string }>>> = {
    CIT_SCHEDULE: { extension: 'json', contentType: 'application/json; charset=utf-8' },
    CIT_SCHEDULE_CSV: { extension: 'csv', contentType: 'text/csv; charset=utf-8' },
    CIT_RETURN_XML: { extension: 'xml', contentType: 'application/xml; charset=utf-8' },
};

/** НАП's file, or nothing while the company's details are missing: the schedule alone is then typed on the portal. */
function returnFile(source: CitYearSource, rest: Pick<CitReturnInput, 'ruleset' | 'taxpayerId' | 'statutoryCorrection'>): FilingPart[] {
    if (!source.profile || !source.facts) return [];
    const file = citReturnXml({ ...rest, profile: source.profile, facts: source.facts, computation: source.computation, activityReport: source.close.activityReport ?? null });
    // Every value was checked where it was saved, so this is a fault of ours. The paths name fields, never what they hold.
    if (file.problems.length > 0) throw internal(`The return does not fit the layout: ${file.problems.slice(0, 5).map((p) => `${p.path} ${p.code}`).join(', ')}.`);
    return [{ partKind: 'CIT_RETURN_XML', partNo: 1, bytes: Buffer.from(file.xml, 'utf8'), recordCount: 1 }];
}

/** The engine throws this sentence for us; written as an error, it is one the Bulgarian dictionary holds. */
const refusal = (reason: string, error: ConflictError): FilingRefusal => ({ reason, message: error.message });

export const citPacketService: FilingPacketService = {
    service: 'CIT_ANNUAL_RETURN',

    rulesOf(periodLabel) {
        const ruleset = citRulesetFor(Number(periodLabel));
        return ruleset && { version: ruleset.version, hash: contentHashOf(ruleset) };
    },

    async readSourceHash(db, ctx, book, periodLabel) {
        return (await lockedYearInTx(db, ctx, book, periodLabel)).sourceHash;
    },

    async buildStep(db, ctx, book, packet) {
        const source = await lockedYearInTx(db, ctx, book, packet.periodLabel);
        const ruleset = requireCitRules(Number(packet.periodLabel));
        const content = citContent({
            ruleset, bookCode: book.code, entity: book.entityLabel, close: source.close, computation: source.computation,
        });
        const recordCount = content.computation.rows.length;
        return {
            done: true, content, findings: source.findings, contributorUserIds: source.contributorUserIds,
            parts: [
                { partKind: 'CIT_SCHEDULE', partNo: 1, bytes: Buffer.from(canonicalJson(content), 'utf8'), recordCount },
                { partKind: 'CIT_SCHEDULE_CSV', partNo: 1, bytes: Buffer.from(citScheduleCsv(content), 'utf8'), recordCount },
                ...returnFile(source, { ruleset, taxpayerId: book.taxpayerId, statutoryCorrection: packet.amendmentBasis === 'STATUTORY_CORRECTION' }),
            ],
        };
    },

    /**
     * Until the deadline another return replaces the first. After it one
     * correction is taken by 30 September (чл. 75, ал. 3 ЗКПО), and then only
     * a written notice. A replacement made before the deadline does not use up
     * the September one: `corrections` counts only corrections made after it.
     */
    correctionBasis(periodLabel, today, corrections) {
        const taxYear = Number(periodLabel);
        if (Number(today.slice(0, 4)) - taxYear > CORRECTED_FOR_YEARS) {
            return refusal('ERP_CIT_TOO_OLD', new ConflictError('This tax year is too old to be corrected here.'));
        }
        const deadline = filingDeadline('CIT_ANNUAL_RETURN', periodLabel);
        if (deadline && today <= deadline.dueDay) return 'REPLACE_BEFORE_DEADLINE';
        return corrections === 0 && today <= onWorkingDay(`${taxYear + 1}-09-30`) ? 'STATUTORY_CORRECTION' : 'WRITTEN_NOTICE';
    },

    handoffRefusal(periodLabel) {
        return citRulesetFor(Number(periodLabel))?.form.published === true ? null
            : refusal('ERP_CIT_FORM_NOT_PUBLISHED', new ConflictError('The form of this tax year is not published yet, so nothing can be filed on it.'));
    },

    fileOf(book, periodLabel, partKind) {
        const file = FILES[partKind];
        if (!file) throw internal('This packet has no such file.');
        const form = partKind === 'CIT_RETURN_XML' ? citRulesetFor(Number(periodLabel))?.form : undefined;
        const rehearsal = form && !(form.published && form.xmlLayoutOf === form.year) ? `-rehearsal-${form.xmlLayoutOf}-layout` : '';
        return { fileName: `cit-${book.code}-${periodLabel}${rehearsal}.${file.extension}`, contentType: file.contentType };
    },
};
