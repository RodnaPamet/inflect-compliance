/**
 * The yearly corporate tax return as a packet (Inflect Business P19): a
 * schedule of the return's rows from the locked year, for a person to file on
 * НАП's own form. The year is one step, because its figures are a fixed
 * number of rows whatever the ledger holds.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, internal } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';
import { citRulesetFor } from '@/lib/erp/cit/ruleset';
import { citContent, citScheduleCsv } from '@/lib/erp/cit/schedule';
import { filingDeadline } from '@/lib/erp/filing/calendar';
import type { ErpPacketPartKind } from '@/lib/erp/filing/contract';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { addCalendarDays, isWorkingDay } from '@/lib/working-days';
import type { FilingBook, FilingPacketService, FilingRefusal } from '../filing/packet-service';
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

function onWorkingDay(day: string): string {
    let due = day;
    while (!isWorkingDay(due)) due = addCalendarDays(due, 1);
    return due;
}

const FILES: Readonly<Partial<Record<ErpPacketPartKind, { readonly extension: string; readonly contentType: string }>>> = {
    CIT_SCHEDULE: { extension: 'json', contentType: 'application/json; charset=utf-8' },
    CIT_SCHEDULE_CSV: { extension: 'csv', contentType: 'text/csv; charset=utf-8' },
};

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
        const content = citContent({
            ruleset: requireCitRules(Number(packet.periodLabel)), bookCode: book.code, entity: book.entityLabel, close: source.close, computation: source.computation,
        });
        const recordCount = content.computation.rows.length;
        return {
            done: true, content, findings: source.findings, contributorUserIds: source.contributorUserIds,
            parts: [
                { partKind: 'CIT_SCHEDULE', partNo: 1, bytes: Buffer.from(canonicalJson(content), 'utf8'), recordCount },
                { partKind: 'CIT_SCHEDULE_CSV', partNo: 1, bytes: Buffer.from(citScheduleCsv(content), 'utf8'), recordCount },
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
        return { fileName: `cit-${book.code}-${periodLabel}.${file.extension}`, contentType: file.contentType };
    },
};
