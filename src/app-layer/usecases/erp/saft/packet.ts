/**
 * The SAF-T file as a packet of the shared filing engine (Inflect Business
 * P19). A month and a year are made from closed books; the stock file only
 * from a stock source that was reconciled to them, and none is registered yet.
 */
import { internal, ConflictError } from '@/lib/errors/types';
import { datasetKindOf } from '@/lib/erp/filing/contract';
import { filingDeadline } from '@/lib/erp/filing/calendar';
import { SAFT_VALIDATOR_STATUS } from '@/lib/erp/filing/brake';
import { saftFileName } from '@/lib/erp/saft/file-names';
import { freeCorrectionEnds, SAFT_RULES, saftCoversPeriod } from '@/lib/erp/saft/rules';
import { contentHashOf } from '@/lib/erp/vat/hash';
import type { FilingPacketService, FilingRefusal } from '../filing/packet-service';
import { annualFlow } from './annual-build';
import { runSaftStep } from './build';
import { saftSpanOf } from './company';
import { monthlyFlow } from './monthly-build';
import { requireSaftMonthInTx, requireSaftYearInTx } from './period';
import { readSaftSourceHash, requireStockSourceInTx } from './source';
import { stockFlow } from './stock-build';

/** The engine throws this sentence for us; written as an error, it is one the Bulgarian dictionary holds. */
const refusal = (reason: string, error: ConflictError): FilingRefusal => ({ reason, message: error.message });

export const saftPacketService: FilingPacketService = {
    service: 'SAF_T',

    rulesOf: (periodLabel) => (saftCoversPeriod(periodLabel) ? { version: SAFT_RULES.version, hash: contentHashOf(SAFT_RULES) } : null),

    readSourceHash: (db, ctx, book, periodLabel) => readSaftSourceHash(db, ctx.tenantId, book, periodLabel),

    async buildStep(db, ctx, book, packet, state) {
        const { tenantId } = ctx;
        const { periodLabel: label } = packet;
        const kind = datasetKindOf('SAF_T', label);
        const span = saftSpanOf(label);
        if (kind === 'MONTHLY') return runSaftStep(db, tenantId, book, packet, span, monthlyFlow(await requireSaftMonthInTx(db, tenantId, book.id, label)), state);
        if (kind === 'ANNUAL') return runSaftStep(db, tenantId, book, packet, span, annualFlow(await requireSaftYearInTx(db, tenantId, book.id, label)), state);
        const scope = { tenantId, bookId: book.id, startsOn: span.startsOn, endsOn: span.endsOn };
        return runSaftStep(db, tenantId, book, packet, span, stockFlow(await requireStockSourceInTx(db, scope), scope), state);
    },

    /**
     * Until its deadline a file is simply sent again. An accepted month may
     * then be corrected without a notice for as long as `freeCorrectionEnds`
     * says; the law gives a yearly file and one asked for no such time, so
     * those wait for НАП's written notice. A rejected file never comes here:
     * the next one replaces it, within seven days of the notice.
     */
    correctionBasis(periodLabel, today) {
        const deadline = filingDeadline('SAF_T', periodLabel);
        if (deadline && today <= deadline.dueDay) return 'REPLACE_BEFORE_DEADLINE';
        return datasetKindOf('SAF_T', periodLabel) === 'MONTHLY' && today <= freeCorrectionEnds(periodLabel) ? 'STATUTORY_CORRECTION' : 'WRITTEN_NOTICE';
    },

    /** НАП's own check decides whether a file is good, and nobody has yet shown that ours agrees with it (U11). */
    handoffRefusal: () => (SAFT_VALIDATOR_STATUS === 'VERIFIED' ? null
        : refusal('ERP_SAFT_VALIDATOR_UNVERIFIED', new ConflictError('The file check was not yet confirmed against the National Revenue Agency, so no file can be handed off.'))),

    fileOf(book, periodLabel, partKind) {
        if (partKind !== 'SAFT_XML') throw internal('This packet has no such file.');
        return { fileName: saftFileName(book.taxpayerId, periodLabel), contentType: 'application/xml; charset=utf-8' };
    },
};
