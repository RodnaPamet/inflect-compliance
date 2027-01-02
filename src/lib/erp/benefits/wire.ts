/**
 * What the benefit screens receive and send (Inflect Business P24.2).
 * Client-safe. A list and a certificate carry codes and states; what a
 * document says is in `BenefitDocumentDetail`, and what a certificate says is
 * read by its named signer alone.
 */
import type {
    Annex, BenefitDetails, CertificateDiscardCode, CertificateResult, CertificateStatus, DocumentDetails, DocumentKind,
    DocumentStatus, MandateRevocationCode, RecordCode, ServiceStatement, WithdrawalCode,
} from './contract';
import type { OfficialFileProblem, OfficialFileView } from '@/app-layer/usecases/erp/hr/official-files';
import type { BenefitChangeDetails } from './changes';
import type { ChangeKind } from './noi-codes';
import type { CertificatePayload, CertificateProblem, CertificateStatements, CertificateWarning, DocumentState, NextRecord } from './certificates';

/** A person as a list shows them. */
export interface BenefitPerson {
    readonly employmentId: string;
    readonly employmentNumber: string;
    readonly name: string;
}

export interface BenefitDocumentRow {
    readonly id: string;
    readonly bookId: string;
    readonly person: BenefitPerson;
    readonly documentKind: DocumentKind;
    readonly documentStatus: DocumentStatus;
    readonly presentedOn: string;
    /** The legal day, and the last working day on or before it. */
    readonly dueOn: string;
    readonly fileBy: string;
    readonly state: DocumentState;
    /** НОИ has given the filing a number and has not answered yet. */
    readonly received: boolean;
    /** Past its due day with something still to file. */
    readonly overdue: boolean;
    /** A sick note no approved absence is linked to. */
    readonly needsAbsence: boolean;
    readonly needsService: boolean;
    readonly certificate: CertificateSummary | null;
    /** The first day a change after the certificate is due by; null when none waits. */
    readonly changeDueOn: string | null;
    readonly changeOverdue: boolean;
    readonly version: number;
}

export interface CertificateSummary {
    readonly id: string;
    readonly annex: Annex;
    readonly recordCode: RecordCode;
    readonly sequence: number;
    readonly status: CertificateStatus;
    readonly result: CertificateResult;
    readonly dueOn: string;
    readonly refileDueOn: string | null;
}

export interface BenefitDocumentDetail extends BenefitDocumentRow {
    readonly details: DocumentDetails;
    readonly absence: { readonly id: string; readonly from: string; readonly to: string; readonly status: string } | null;
    readonly service: (ServiceStatement & { readonly statedByName: string | null; readonly statedAt: string }) | null;
    readonly hold: { readonly reference: string; readonly heldAt: string; readonly releasedAt: string | null } | null;
    readonly withdrawalCode: WithdrawalCode | null;
    readonly keepUntil: string;
    /** After this day НОИ takes a correction only on its own instruction. */
    readonly lastCorrectionOn: string;
    readonly next: NextRecord;
    readonly problems: readonly CertificateProblem[];
    readonly warnings: readonly CertificateWarning[];
    readonly certificates: readonly CertificateSummary[];
    readonly changes: readonly BenefitChangeView[];
    /** What the records say and НОИ has not been told. */
    readonly toReport: readonly ChangeKind[];
    /** The first day without the contract, when it has ended. */
    readonly endedFrom: string | null;
    /** Approved sickness of this employment that overlaps the note, to link. */
    readonly absencesToLink: ReadonlyArray<{ readonly id: string; readonly from: string; readonly to: string }>;
    readonly can: {
        readonly change: boolean;
        readonly hold: boolean;
        readonly release: boolean;
        readonly withdraw: boolean;
        readonly prepare: boolean;
        /** НОИ holds what the records say, and what is said only on the certificate can still be corrected. */
        readonly restate: boolean;
        /** НОИ accepted the certificate, so what happens next is a change. */
        readonly recordChange: boolean;
    };
}

export interface BenefitChangeView {
    readonly id: string;
    readonly receivedOn: string;
    readonly dueOn: string;
    readonly details: BenefitChangeDetails;
    /** `WITHDRAWN`, or where its certificate stands. */
    readonly state: DocumentState | 'WITHDRAWN';
    readonly overdue: boolean;
    readonly certificate: CertificateSummary | null;
    readonly version: number;
    readonly can: { readonly prepare: boolean; readonly withdraw: boolean };
}

/** One paper in the employer's log: whose, when and by when, and never what is wrong with them. */
export interface BenefitPaperRow {
    readonly kind: DocumentKind | 'CHANGE_DECLARATION';
    readonly documentId: string;
    readonly logNumber: string;
    readonly receivedOn: string;
    readonly person: BenefitPerson;
    readonly dueOn: string;
    readonly state: DocumentState | 'WITHDRAWN';
    readonly acceptedReference: string | null;
    readonly keepUntil: string;
}
export interface BenefitPaperLog {
    readonly rows: readonly BenefitPaperRow[];
    /** More were handed over that year than one page holds. */
    readonly truncated: boolean;
}

export interface BenefitCertificateView extends CertificateSummary {
    readonly bookId: string;
    readonly documentId: string;
    /** The change it tells НОИ of; null when it is about the paper itself. */
    readonly changeId: string | null;
    readonly person: BenefitPerson;
    readonly warnings: readonly CertificateWarning[];
    readonly acceptedWarnings: readonly CertificateWarning[];
    /** The content's hash: what an approval and an attempt name. */
    readonly contentHash: string;
    readonly preparedByName: string | null;
    readonly submittedByName: string | null;
    readonly decidedByName: string | null;
    readonly discardCode: CertificateDiscardCode | null;
    readonly resultCodes: readonly string[];
    readonly acceptedReference: string | null;
    readonly createdAt: string;
    readonly version: number;
    readonly replayed?: boolean;
    readonly can: {
        readonly submit: boolean;
        readonly approve: boolean;
        readonly discard: boolean;
        /** The caller is the signer a live mandate names: they read it whole, and write its file. */
        readonly readContent: boolean;
    };
}

/** What the certificate says, for its signer. */
export interface BenefitCertificateContent {
    readonly id: string;
    readonly recordCode: RecordCode;
    readonly status: CertificateStatus;
    readonly contentHash: string;
    readonly content: CertificatePayload;
}

/** What stands between an approved certificate and НОИ's file, and the files written from it. */
export interface CertificateFileState {
    readonly files: readonly OfficialFileView[];
    readonly missing: readonly string[];
    readonly problems: readonly OfficialFileProblem[];
    /** It was prepared before ERP wrote files, so it is discarded and prepared again. */
    readonly preparedBefore: boolean;
}

export interface BenefitDetailsView {
    readonly employmentId: string;
    readonly details: BenefitDetails | null;
    /** The IBAN shows its last digits only. */
    readonly accountMasked: boolean;
    readonly version: number | null;
    readonly canChange: boolean;
}

export type MandateState = 'REQUESTED' | 'NOT_YET_VALID' | 'LIVE' | 'EXPIRED' | 'REVOKED';

export interface NoiMandateView {
    readonly id: string;
    readonly bookId: string;
    readonly signerUserId: string;
    readonly signerName: string | null;
    readonly evidenceReference: string;
    readonly evidenceSha256: string;
    readonly validFrom: string;
    readonly validTo: string | null;
    readonly state: MandateState;
    readonly requestedByName: string | null;
    readonly activatedByName: string | null;
    readonly revocationCode: MandateRevocationCode | null;
    readonly version: number;
    readonly replayed?: boolean;
    readonly can: { readonly activate: boolean; readonly revoke: boolean };
}

export interface BenefitPage<T> {
    readonly rows: readonly T[];
    readonly nextCursor: string | null;
}

// ─── What a screen sends ───────────────────────────────────────────────────

export interface RecordDocumentInput {
    readonly employmentId: string;
    readonly presentedOn: string;
    readonly details: DocumentDetails;
    /** The approved sickness it explains, when there is one already. */
    readonly absenceId?: string | null;
    readonly service?: ServiceStatement | null;
    readonly commandId: string;
}

export interface ChangeDocumentInput {
    readonly expectedVersion: number;
    readonly presentedOn?: string;
    readonly details?: DocumentDetails;
    readonly absenceId?: string | null;
    readonly service?: ServiceStatement;
}

export interface RecordChangeInput {
    readonly receivedOn: string;
    readonly details: BenefitChangeDetails;
    readonly commandId: string;
}

export interface SaveBenefitDetailsInput extends Omit<BenefitDetails, 'account'> {
    /** Null when nothing is recorded yet. */
    readonly expectedVersion: number | null;
    /** Left out to keep the one recorded. */
    readonly account?: BenefitDetails['account'];
}

export interface RequestMandateInput {
    readonly bookId: string;
    readonly signerUserId: string;
    /** Where the signed annex 13 is kept, and the digest of its scan. */
    readonly evidenceReference: string;
    readonly evidenceSha256: string;
    readonly validFrom: string;
    readonly validTo?: string | null;
    readonly commandId: string;
}

export interface PrepareCertificateInput extends CertificateStatements {
    /** The document's version on screen. */
    readonly expectedVersion: number;
    /** Only to delete what НОИ holds while the document still stands. */
    readonly recordCode?: 'DELETE';
    /** НОИ's own instruction, for a correction or a deletion after the last day. */
    readonly instructionReference?: string | null;
    readonly commandId: string;
}
