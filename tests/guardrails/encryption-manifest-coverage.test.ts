/**
 * Encryption-manifest coverage ratchet — makes field-level encryption
 * OPT-OUT-WITH-JUSTIFICATION instead of opt-in-by-memory.
 *
 * ## The gap this closes
 *
 * `src/lib/security/encrypted-fields.ts` (`ENCRYPTED_FIELDS`) is a
 * hand-maintained manifest: a column is encrypted at rest ONLY if a
 * human remembered to list it there. Nothing stopped a new sensitive
 * column — `Finding.investigationNotes`, say — from shipping in
 * plaintext simply because the author didn't know the manifest existed.
 * The architecture review flagged this as the last opt-in-safety gap.
 *
 * ## The invariant
 *
 * For every `String` / `String?` column on a **tenant-scoped** model
 * (`TENANT_SCOPED_MODELS`) whose NAME looks sensitive (matches
 * `SENSITIVITY_HEURISTIC` — note / comment / description / summary /
 * content / reason / answer / body / detail / finding / remediation /
 * treatment), that column MUST be one of:
 *
 *   (a) listed in `ENCRYPTED_FIELDS` — encrypted at rest; OR
 *   (b) listed in `NOT_SENSITIVE` below with a one-line written reason
 *       for why it ships plaintext.
 *
 * A brand-new sensitive-shaped column that is neither fails CI. The
 * author must then make a CONSCIOUS choice — encrypt it (add to the
 * manifest) or justify the plaintext (add to `NOT_SENSITIVE`) — rather
 * than silently shipping plaintext.
 *
 * ## Scope + limits (deliberate)
 *
 *   - NAME heuristic, not content analysis: a column called `status`
 *     that happens to hold a paragraph is invisible here, and a column
 *     called `description` that holds an enum is a false positive that
 *     `NOT_SENSITIVE` absorbs. The heuristic is tuned to the free-text
 *     columns this product actually ships; widen it as new shapes
 *     appear.
 *   - `String` scalars only. JSON/`Json` blobs (`payloadJson`,
 *     `contextJson`) are encrypted where needed but are not name-shaped
 *     for this scan; they are covered by the manifest + the write-path
 *     sanitisation guards, not here.
 *   - Tenant-scoped only. Global library tables (Framework, Clause,
 *     templates) carry no per-tenant content and are out of scope, the
 *     same carve-out `ENCRYPTED_FIELDS` documents.
 *
 * ## Ratchet policy
 *
 *   - `NOT_SENSITIVE` only shrinks in spirit: when a listed column is
 *     encrypted (moved into `ENCRYPTED_FIELDS`) or deleted, its
 *     `NOT_SENSITIVE` entry becomes stale and the no-stale test forces
 *     its removal in the same PR.
 *   - Seeded from the current schema so this lands GREEN with zero
 *     behaviour change; it bites only on NEW unclassified columns.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseSchemaModels } from '../helpers/prisma-schema-models';
import { REPO_ROOT, repoFiles } from '../helpers/repo-files';
import { TENANT_SCOPED_MODELS } from '@/lib/db/rls-middleware';
import { ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';

// A column name that *looks* like it holds free-text business content.
// Kept in sync (by intent) with the columns this product ships; widen
// as new sensitive shapes appear.
const SENSITIVITY_HEURISTIC =
    /note|comment|description|summary|content|reason|answer|body|detail|finding|remediation|treatment/i;

/**
 * Curated opt-out list: sensitive-SHAPED `String` columns on
 * tenant-scoped models that ship PLAINTEXT, each with a one-line reason.
 * Key is `Model.field`. Adding an entry is a conscious decision that a
 * reviewer can see; the no-stale test deletes it the moment the column
 * is encrypted or removed.
 */
const NOT_SENSITIVE: Readonly<Record<string, string>> = {
    // Islestone module A12g: a recipient list's own sentence about what it is
    // for, read by whoever reads projects; its people are member ids.
    'RecipientList.description':
        'What a PM recipient list is for, written by whoever manages it and read by every reader of projects, as its name is; no record or finding content.',
    'CrmLead.disqualifiedReason':
        'Why a seller closed a lead (Inflect Business P03.1): a fixed CODE from CRM_DISQUALIFY_REASONS ' +
        '(NOT_A_FIT, NO_BUDGET, …), checked by disqualifyCrmLead, never prose.',
    'ModuleDispatchHold.holdReason':
        'Why a module\'s dispatch is held (Inflect Business P13.2): a fixed CODE, only RESTORE, pinned by the ' +
        'CHECK ModuleDispatchHold_hold_reason_known; no prose and no personal data.',
    'CrmImportRow.rejectReason':
        'Why an import row is not imported (Inflect Business P03.3): a fixed CODE from CRM_IMPORT_REJECT_CODES ' +
        '(NAME_MISSING, EMAIL_INVALID, …), set only by the import planner and committer, never prose. ' +
        'The row\'s cells, which carry the person, are the encrypted stagedCells.',
    'DataSubjectRequest.rejectionReason':
        'A closed vocabulary (DSAR_REJECTION_REASONS), pinned by dsar-rejection-reason-allowlist. ' +
        'Removed from the manifest by owner decision (#5107): the model has no tenantId, so a tenant ' +
        'DEK cannot be the right key for it, and the DEK rotation sweep left its ciphertexts unreadable.',
    'DataSubjectRequest.fulfilmentNotes':
        'Sanitised on write (dsar-register.ts). Removed from the manifest by owner decision (#5107): ' +
        'a user-scoped row encrypted under the acting tenant DEK could not be read from another ' +
        'tenant, and the DEK rotation sweep skipped the model, then cleared the previous DEK.',
    'Agent365MessageReply.outcomeReason':
        'A fixed outcome code Inflect chooses (REPLIES_NOT_ACTIVE, TOO_LATE, the host and token ' +
        'refusal codes, a transient failure name) — never Microsoft\'s or a tenant\'s free text (#6341).',
    'Agent365TelemetryExport.outcomeReason':
        'A fixed outcome code Inflect chooses (TELEMETRY_DISABLED, and the exporter\'s ' +
        'refusal and Microsoft sink codes) — never Microsoft\'s or a tenant\'s free text (#6338).',
    'HostConsumerMessage.bodyDigest':
        'A SHA-256 of the request body, and the body itself IS encrypted ' +
        '(#3861). A digest discloses nothing about its preimage, and it has to ' +
        'be readable in plaintext for the two jobs it exists for: proving the ' +
        'stored body is the one that arrived, and the replay unique index ' +
        '(tenant, consumer, jti, digest) — an encrypted column could not be ' +
        'compared by the database at all.',
    'AgentProfileVersion.personaContentHash':
        "SHA-256 of a persona in Inflect's own catalogue (agent personas, Step 2): the persona text is shipped source, so the hash reveals nothing a tenant wrote.",
    'AuditDataset.contentHash':
        "A SHA-256 over the lines of a client's imported file (Infleqt Audit 6a), compared by the database to complete a " +
        'dataset once and recomputed to prove its lines are unchanged. A digest over the whole file discloses none of it.',
    'AuditInventoryExceptionLink.findingId': 'The id of the finding an inventory exception was raised as (Infleqt Audit 7f): a key, the finding keeps its own text.',
    'AuditInventoryRunSource.contentHash': 'The same digest, of the file a calculation read (Infleqt Audit 7c): a copy, kept beside the calculation.',
    'AuditDataset.summaryStatus': 'One of four codes held by a CHECK (Infleqt Audit 6a): whether the figures of a dataset are added up.',
    'AuditDataset.summaryFailure': 'A closed code of why the figures of a dataset could not be added up (Infleqt Audit 6a), never text of the file.',
    'CalendarConnection.revokedReason':
        'One of two codes (ACCESS_WITHDRAWN, GRANT_INVALID), held to them by the CHECK of Islestone module A18a; ' +
        "never the provider's text.",
    'CalendarSyncedEvent.contentHash':
        'A SHA-256 of what was pushed into the member\'s own calendar, compared to skip an unchanged event ' +
        '(Islestone module A18a); the title itself is not kept here.',
    'ChecklistVersion.contentHash':
        "A SHA-256 over the whole of a PM checklist's version (Islestone module A33a), compared to skip a save that changes nothing and named in a completed " +
        "record's own hash. The description and guidance it covers stay encrypted; a digest over the whole text discloses neither.",
    'ChecklistSection.contentHash':
        'A SHA-256 over one section of a PM checklist (Islestone module A33a), compared to decide whether a sign-off carries over to a newer version; ' +
        'the guidance it covers stays encrypted.',
    'ChecklistRecord.contentHash':
        "A SHA-256 over a completed checklist record (Islestone module A33b), what a signed PDF and a later reader check it against. It covers each remark by " +
        "the remark's own digest over the whole text, so it discloses none of them; the remarks stay encrypted.",
    'StatusReport.contentHash':
        'A SHA-256 over a filed status report (Islestone module 7.4b), what its page and its PDF are checked against. It covers the report as a whole, ' +
        'with who filed it and when, so it discloses none of its text; the text and the figures stay encrypted.',
    'StoredFile.contentType':
        "The media type the file check read from a file's first bytes (Islestone module A31a), such as image/png: one of the detector's own names, never " +
        "the browser's or the person's.",
    'Attachment.commentId': "A comment's id (Islestone module A31a), never its text.",
    'FileUpload.commentId': "A comment's id (Islestone module A31a), never its text.",
    'ErpPurchaseOrder.contentHash':
        'SHA-256 of what one purchase order asks for: ids, day, quantities and amounts, no free text. The approval names it.',
    'ErpSalesDocument.contentHash':
        'The hex SHA-256 of a sales document\'s canonical frozen content (Inflect Business P16.1), never the ' +
        'content: frozen by the document trigger and recomputed on every rendering to prove the stored ' +
        'document is the one issued, so it must be plaintext.',
    'ErpSelfChargeProtocol.contentHash':
        'The hex SHA-256 of a self-charge protocol\'s frozen content, never the content: frozen by the protocol ' +
        'trigger and recomputed on every printing to prove the paper is the one issued, so it must be plaintext.',
    'ErpVatNumberCheck.answerHash':
        'The hex SHA-256 of VIES\'s answer, never the answer, which is encrypted beside it: kept to show the stored answer ' +
        'is the one that came (Inflect Business P30).',
    'ErpSalesDocument.noteReason':
        'A closed code (PRICE_CHANGE, RETURN, DISCOUNT, CANCELLATION, ERROR_CORRECTION) naming why a debit or ' +
        'credit note was issued (Inflect Business P16.1); never free text, and a statutory field of the note.',
    'ErpBankStatement.contentHash':
        'The hex SHA-256 of a bank statement as received (Inflect Business P20.1), never the content: ' +
        'unique per account, so the same statement again is recognised, and it must be plaintext.',
    'ErpPaymentBatch.contentHash':
        'The hex SHA-256 of a payment batch\'s canonical content as submitted (Inflect Business P21.2), never the ' +
        'content: an identifier. Plaintext because the batch trigger compares it with each approval\'s own by ' +
        'equality, and release recomputes it to prove that what leaves is what was approved.',
    'ErpPaymentApproval.contentHash':
        'The batch\'s content hash a decision was taken against (Inflect Business P21.2): an identifier, never the ' +
        'content. Plaintext because the approval trigger compares it with the batch\'s own hash by equality.',
    'ErpPaymentDispatch.contentHash':
        'The approved batch\'s content hash one release was sent for (Inflect Business P21.3): an identifier, never ' +
        'the content. Plaintext because the dispatch trigger compares it with the batch\'s own by equality, and a ' +
        'file is made again only while the batch still hashes to it.',
    'ErpBillOrderStatement.reasonCode':
        'A closed code (SERVICE, RENT_OR_UTILITIES, GOODS_NOT_ORDERED, OTHER), held by a CHECK, saying why a ' +
        'supplier bill is not for goods on an order (Inflect Business P25.3f); never free text: the words of ' +
        'OTHER are the encrypted orderStatementNote.',
    'ErpDueReminder.withdrawnReason':
        'A closed code (SETTLED, DISPUTED, AMOUNT_CHANGED), held by a CHECK, naming why a queued due ' +
        'reminder was withdrawn at delivery (Inflect Business P16.H); never free text.',
    'ErpStockActivation.contentHash':
        'The hex SHA-256 of an opening count\'s canonical lines (Inflect Business P25.2a), never the content: ' +
        'frozen by the decision trigger, and compared by equality when a second person approves it.',
    'ErpStockCorrection.contentHash':
        'The hex SHA-256 of a stock correction\'s canonical lines (Inflect Business P25.2a), never the content: ' +
        'frozen by the decision trigger, and compared by equality when a second person approves it.',
    'ErpTaxEntry.contentHash':
        'The hex SHA-256 of a VAT decision\'s canonical content (Inflect Business P17), never the ' +
        'content: held to 64 hex characters by a CHECK, never rewritten, and compared by equality to ' +
        'replay a decision that changes nothing, so it must be plaintext.',
    'FixedAsset.contentHash':
        'The hex SHA-256 of a drafted asset\'s canonical content (Inflect Business P18.1), never the content: ' +
        'frozen by the asset trigger and compared by equality when a second person approves it, so it must be plaintext.',
    'ErpDepreciationRun.contentHash':
        'The hex SHA-256 of a depreciation batch\'s lines (Inflect Business P18.1), never the content: frozen by the ' +
        'batch trigger and compared by equality at approval to find a register that moved, so it must be plaintext.',
    'ErpCloseImport.contentHash':
        'The hex SHA-256 of the balances another system stated (Inflect Business P18.2), never the content: ' +
        'frozen by the import trigger, and part of what a signed line of the close is compared with, so it must be plaintext.',
    'ErpCloseAdjustment.contentHash':
        'The hex SHA-256 of a closing entry\'s canonical content (Inflect Business P18.2), never the content: ' +
        'frozen by the entry trigger and compared by equality when the entry is approved and posted, so it must be plaintext.',
    'ErpReportingProfile.contentHash':
        'The hex SHA-256 of a reporting profile\'s canonical content (Inflect Business P18.3), never the content: ' +
        'frozen by the profile trigger and named by every statement set prepared under it, so it must be plaintext.',
    'ErpStatementComparative.contentHash':
        'The hex SHA-256 of a prior year\'s figures as filed (Inflect Business P18.3), never the content: ' +
        'frozen by the comparative trigger and part of what a statement set is compared with, so it must be plaintext.',
    'ErpStatementSet.contentHash':
        'The hex SHA-256 of a statement set\'s canonical content (Inflect Business P18.3), never the content: frozen by the ' +
        'set trigger, recomputed by every download and compared with a signature\'s own by equality, so it must be plaintext.',
    'ErpStatementSignature.setContentHash':
        'The content hash of the exact statement set a person signed (Inflect Business P18.3), never the content: ' +
        'the signature trigger compares it with the set\'s own by equality, which an encrypted column could not be.',
    'ErpFilingPacket.contentHash':
        'The hex SHA-256 of a filing packet\'s canonical content and files (Inflect Business P19), never the content: ' +
        'recomputed by every read of a file and compared by equality with the hash a person approved, so it must be plaintext.',
    'ErpCostPolicy.contentHash':
        'The hex SHA-256 of a costing policy\'s canonical content (Inflect Business P26), never the content: ' +
        'frozen by the decision trigger, and compared by equality when a second person approves it.',
    'ErpCostAdjustment.contentHash':
        'The hex SHA-256 of a stock value adjustment\'s canonical lines (Inflect Business P26), never the content: ' +
        'frozen by the decision trigger, and compared by equality when a second person approves it.',
    'ErpValueBatch.contentHash':
        'The hex SHA-256 of a day\'s value entries (Inflect Business P26), never the content: ' +
        'kept beside the entry numbers it covers so that a posting is checked against them by equality.',
    'ErpStockExportFile.contentSha256':
        'The hex SHA-256 of one exported file\'s bytes (Inflect Business P26), never the content: ' +
        'stated in the manifest an auditor checks, and recomputed by every download and compared by equality.',
    'ErpParallelCheck.contentHash':
        'The hex SHA-256 of one comparison between the former system\'s month and ERP\'s (Inflect Business P27), never the ' +
        'figures: frozen by a trigger, and compared by equality when a comparison is repeated or signed off.',
    'ErpCutoverItem.answeredByUserId':
        'The id of the member who answered one item of a cutover checklist (Inflect Business P27): a user id, not an answer.',
    'ErpAccountingPolicy.contentHash':
        'The hex SHA-256 of an accounting policy revision\'s canonical content (Inflect Business P14.2), ' +
        'never the content: frozen at insert by the policy trigger, and compared by equality when a ' +
        'person decides the revision, so it must be plaintext.',
    'ImportStagedEntity.contentHash':
        "A SHA-256 over one whole row of an import's staged copy (Islestone module A39a), so a row can be told from another without reading it; the row stays encrypted.",
    'ImportedEntity.contentHash':
        'A SHA-256 over what a source last held of one item (Islestone module A39a: title, description, priority and dates together), compared to leave an unchanged item alone.',
    'ErpEmploymentContractVersion.contentHash':
        'A KEYED digest (HMAC under the lookup-hash key) of a contract version\'s terms, salary included ' +
        '(Inflect Business P22.1): keyed because a salary is guessable from a plain hash. Written once, and ' +
        'recomputed by equality, so it must be plaintext.',
    'ErpTimeMonthApproval.contentHash':
        'The hex SHA-256 of an approved month\'s time lines (Inflect Business P22.3): employment ids, pay ' +
        'codes, minutes and days, never a salary or a medical fact. Payroll binds to it by equality, so it ' +
        'must be plaintext.',
    'ErpPayrollEmployerProfile.contentHash':
        'A digest of an employer\'s payroll values (Inflect Business P23): its activity, rates and pay floors by ' +
        'position class, never a person or a salary. Frozen at insert, and recomputed by equality, so it must be ' +
        'plaintext.',
    'ErpPayRun.timeContentHash': 'SHA-256 of the approved hours the run read, copied from their approval row; a digest, no wage or name.',
    'ErpInsuredPersonDetail.detailKind':
        'A closed code, DECLARATION or BENEFIT (Inflect Business P24): which of two kinds of detail the row holds. The ' +
        'details themselves are `insuredDetails`, encrypted.',
    'ErpInsuredPersonDetail.detailHash':
        'A KEYED digest (HMAC) of one person\'s declaration or benefit details (Inflect Business P24), never the ' +
        'details: compared by equality to tell whether anything changed since a certificate was prepared, so it must be plaintext.',
    'ErpDeclaration.contentHash':
        'A KEYED digest (HMAC) of a declaration\'s records and columns (Inflect Business P24): keyed because pay is ' +
        'guessable from a plain hash. Recomputed and compared by equality at approval and by every attempt, so it must be plaintext.',
    'ErpYearSettlement.contentHash':
        'A KEYED digest (HMAC) of one person\'s settled year (Inflect Business P32.3): keyed because a year\'s pay is ' +
        'guessable from a plain hash. Recomputed and compared by equality at approval and before every paper, so it must be plaintext.',
    'ErpYearStatement.contentHash':
        'A KEYED digest (HMAC) of the people a yearly statement holds (Inflect Business P32.3), compared by equality at ' +
        'approval and before its file is written, so it must be plaintext.',
    'ErpDeclarationAttempt.contentHash':
        'The approved declaration\'s or certificate\'s own keyed digest, copied (Inflect Business P24): which approved ' +
        'content this attempt files, compared by equality.',
    'ErpOfficialFile.contentHash':
        'A KEYED digest (HMAC) of everything an official file is written from (Inflect Business P32), never that content: ' +
        'the same content finds the file already written by equality, so it must be plaintext.',
    'ErpNoiCertificate.contentHash':
        'A KEYED digest (HMAC) of a certificate\'s fields (Inflect Business P24), never the fields: an approver names it, ' +
        'and every later step compares it by equality, so it must be plaintext.',
    'CrmQuoteRevision.contentHash':
        'The hex SHA-256 of a quote revision\'s canonical content (Inflect Business P06.1), never the ' +
        'content: an identifier, frozen by the revision trigger. It must be plaintext because every read ' +
        'recomputes it to report integrity and the approval (P06.2) binds to it by equality.',
    'CrmCampaignRevision.contentHash':
        'The hex SHA-256 of a campaign revision\'s canonical content (Inflect Business P09.2a), never the ' +
        'content: an identifier, frozen by the revision trigger. Plaintext because the approval binds to it ' +
        'and the decision trigger compares it with the decision\'s own by equality.',
    'CrmCampaignDecision.contentHash':
        'The revision\'s content hash a campaign decision was taken against (Inflect Business P09.2a): an ' +
        'identifier, never the content. Plaintext because the decision trigger compares it with the ' +
        'current revision\'s own hash by equality, which an encrypted column could not be.',
    'CrmQuoteDecision.contentHash':
        'The revision\'s content hash a quote decision was taken against (Inflect Business P06.2): an ' +
        'identifier, never the content. Plaintext because the decision trigger compares it with the ' +
        'revision\'s own hash by equality, which an encrypted column could not be.',
    'CrmQuoteDecision.reasonCode':
        'Why a quote was returned or declined (Inflect Business P06.2), as a code from a closed list ' +
        '(`QUOTE_RETURN_REASONS` / `QUOTE_DECLINE_REASONS`), never free text: a CHECK holds it to ' +
        'upper-case letters and underscores. The person\'s own words go in the encrypted `decisionNote`.',
    'CrmQuoteDocument.contentHash':
        'The revision\'s content hash a stored quote document was rendered from (Inflect Business P06.3a): ' +
        'an identifier, never the content. Plaintext because the document trigger compares it with the ' +
        'revision\'s own hash by equality, and the public read refuses a document whose hash moved.',
    'CrmQuotePresentation.contentHash':
        'The revision\'s content hash a presentation was logged against (Inflect Business P06.3a): an ' +
        'identifier, never the content. Plaintext because the presentation trigger compares it with the ' +
        'revision\'s own hash by equality, which an encrypted column could not be.',
    'CrmInvoiceIntent.contentHash':
        'The accepted revision\'s content hash a finance queue entry was offered on (Inflect Business P06.3b): ' +
        'an identifier, never the content. Plaintext because the intent trigger compares it with the ' +
        'revision\'s own hash by equality, and the entry is reconciled against the revision and the PDF by it.',
    'CrmMailThread.privateReason':
        'Why a sales conversation is private (Inflect Business P08.2): a code from a closed list (AMBIGUOUS_SENDER, ' +
        'PRIVATE_RECORD) that a CHECK pins, set only by the mailbox synchronisation, never free text. The ' +
        'conversation\'s subject and its messages\' addresses and bodies are the encrypted columns.',
    'CrmChannelFixtureMessage.fixtureBody':
        'The SYNTHETIC mailbox provider\'s own store (Inflect Business P08.2): it stands in for a provider\'s ' +
        'mailbox, holds only test and seed messages, and no application path writes it (the usecases only read ' +
        'it, through the synthetic adapter). What CRM keeps from it is CrmMailMessage.messageBody, which is ' +
        'encrypted. A real provider is a new sub-processor and keeps its mail at the provider, not here.',
    'CrmInvoiceIntent.holdReasonCode':
        'Why a finance queue entry is held (Inflect Business P06.3b): a code from a closed list (PRICE_ERROR, ' +
        'TAX_ERROR, BUYER_DETAILS, DUPLICATE, CUSTOMER_CHANGE, OTHER) that a CHECK pins, never free text; the ' +
        'free-text note beside it is CrmInvoiceIntentEvent.intentNote, which is encrypted.',
    'CrmInvoiceIntentEvent.reasonCode':
        'The hold reason a finance queue step recorded (Inflect Business P06.3b): the same closed list, pinned by ' +
        'the event CHECK, never free text; the step\'s note is the encrypted intentNote.',
    'CrmSalesOrder.contentHash':
        'The accepted revision\'s content hash a sales order was opened on (Inflect Business P10.1a): an ' +
        'identifier, never the content. Plaintext because the order trigger compares it with the revision\'s own ' +
        'hash by equality.',
    'CrmSalesOrder.cancelReasonCode':
        'Why a sales order was cancelled (Inflect Business P10.1a): a code from a closed list (CUSTOMER_REQUEST, ' +
        'NOT_CONFIRMED, PRICE_ERROR, DUPLICATE, OTHER) that a CHECK pins, never free text; the note beside it is ' +
        'the encrypted CrmSalesOrderEvent.orderNote.',
    'CrmSalesOrderEvent.reasonCode':
        'The cancel reason a sales order step recorded (Inflect Business P10.1a): the same closed list, pinned by ' +
        'the event CHECK, never free text; the step\'s note is the encrypted orderNote.',
    'CrmStockItemLink.retireReasonCode':
        'Why a product\'s link to a stock-system item was retired (Inflect Business P10.2): a code from a closed ' +
        'list (REPLACED, UNLINKED) that a CHECK pins, never free text, read by the partial unique on unlink commands.',
    'CrmStockMovement.reasonCode':
        'Why a delivery or return read from the stock system was refused (Inflect Business P10.2): a code from a ' +
        'closed list (UNKNOWN_ORDER, OVER_DELIVERY, UNIT_MISMATCH, …) that a CHECK pins to the REJECTED state, ' +
        'never free text; the movement carries no note.',
    'CrmDeliveryNote.contentHash':
        'The SHA-256 of a delivery note\'s canonical content (Inflect Business P10.3): an identifier, never the ' +
        'content, which is the order\'s lines, the delivery and the encrypted address and field values. Plaintext ' +
        'because a read recomputes it and compares it by equality before serving the stored PDF.',
    'CrmInvoiceHandoffBatch.contentHash':
        'The SHA-256 of a handoff\'s rows (Inflect Business P07.1): an identifier, never the content, CHECKed to ' +
        'lowercase hex; plaintext so the stored rows can be re-hashed and compared with it.',
    'CrmInvoiceHandoffRow.contentHash':
        'The accepted revision\'s content hash an instruction was handed off on (Inflect Business P07.1): an ' +
        'identifier, never the content. Plaintext because the row trigger compares it with the intent\'s own hash ' +
        'by equality, and the download refuses a revision whose hash no longer matches it.',
    'CrmInvoiceErpNotice.contentDigest':
        'The SHA-256 of ERP\'s answer about an invoice it issued: an identifier, never the content, CHECKed to ' +
        'lowercase hex. Plaintext because a repeated answer is compared with it by equality, and the same document ' +
        'told differently is refused.',
    'CrmInvoiceLink.reviewReasonCode':
        'Why an invoice reference waits in review (Inflect Business P07.1): a code from a closed list ' +
        '(REFERENCE_DIFFERS, REFERENCE_ON_ANOTHER_INTENT) that a CHECK pins, never free text; the note beside it ' +
        'is the encrypted linkNote.',
    'CrmInvoiceLink.settleReasonCode':
        'Why an invoice reference was dismissed or superseded (Inflect Business P07.1): a code from a closed list ' +
        '(PRIOR_REFERENCE_WRONG, ENTERED_IN_ERROR, DUPLICATE, OTHER) that a CHECK pins, never free text; the ' +
        'decision\'s note is the encrypted CrmInvoiceIntentEvent.intentNote.',
    'CrmInvoiceAttempt.resolutionReasonCode':
        'How an issue attempt whose outcome was unknown was settled (Inflect Business P07.3): a code from a closed ' +
        'list (TAGGED_IN_BOOK, MATCHED_IN_BOOK, NOT_IN_BOOK, OTHER) that the attempt CHECK pins to its state, never ' +
        'free text; the operator\'s note beside it is the encrypted attemptNote.',
    'CrmAccountingCustomerLink.retireReasonCode':
        'Why a customer link to an accounting book was retired (Inflect Business P07.2): a code from a closed list ' +
        '(REPLACED, UNLINKED) that a CHECK pins, never free text, read by the partial unique on unlink commands.',
    'CrmAccountingItemLink.retireReasonCode':
        'Why an item link to an accounting book was retired (Inflect Business P07.2): a code from a closed list ' +
        '(REPLACED, UNLINKED) that a CHECK pins, never free text, read by the partial unique on unlink commands.',
    'CrmChannelConnection.contentEnabledByUserId':
        'Who turned on reading message bodies for a mailbox connection (Inflect Business P08.1): a user id, ' +
        'never content; "content" names the access switch it stamps, and the connection\'s address and grant ' +
        'token are the encrypted columns.',
    'CrmBooking.cancelReason':
        'Why a booking was cancelled (Inflect Business P08.3b): a code from a closed list (CUSTOMER_REQUEST, ' +
        'SELLER_REQUEST, HOST_UNAVAILABLE, CALENDAR_CONFLICT, OTHER) that the booking CHECK pins, set by the seller ' +
        'acts and the customer link, never free text. A booking keeps no note.',
    'TenantSkillVersion.contentHash':
        'A `sha256:` digest of the instructions, CHECKed to that format — an identifier, not content. ' +
        'It must be plaintext: the evaluation set names it, the run pin records it, the approval ' +
        'compares it and the mount gate recomputes it against the decrypted instructions.',
    'TenantSkillVersion.approvedContentHash':
        'The digest the reviewer approved, CHECKed equal to contentHash. An identifier, not content, ' +
        'and plaintext for the same reason: the mount gate compares it on every run.',
    'TenantSkillVersion.description':
        'The catalogue line of a tenant skill (#3680): one sentence of routing text that every ' +
        'run mounting the skill carries in its system prompt on every turn, shown on the Skills ' +
        'tab beside the skill name. Plaintext so the version trigger can freeze it for EVERY ' +
        'role — an encrypted column has to stay writable by the DEK rotation sweep, so it can ' +
        'only be frozen against app_user. Sanitised at the write seam and scanned by the skill ' +
        'text scan; the procedure itself, `instructions`, is the encrypted column.',
    'LegacyIdentityAlias.suspendedReason':
        'Why an alias was taken out of force. System-generated and operator-facing: a ' +
        'suspended alias is not offered to the engine, so the reason exists to tell a ' +
        'person what to do about it, and encrypting it would hide that from the surface ' +
        'whose job is to show it. No cell value from the legacy application can reach it ' +
        '— nothing that writes this field reads a row.',
    'LegacyAccountResolution.note':
        'System-generated, and the engine writes exactly one shape into it: ' +
        '`service token: <token>`, where the token comes from the connection own ' +
        'configuration (see the single `note:` site in lib/identity/reconcile/engine.ts). ' +
        'No cell value can reach it. The evidence that IS personal data lives in ' +
        'signalsJson alongside emails and employee numbers, and is plaintext for the ' +
        'same reason ConnectedIdentityAccount email is: it is an identifier the ' +
        'reconciliation joins on, and the surface that exists to show a reviewer WHY ' +
        'an account was suggested cannot show them an opaque blob.',
    'LegacyAccessSnapshot.refusalDetail':
        'System-generated explanation of why a legacy access pull was not complete, and ' +
        'structurally not free text about a person: `LegacyIngestError.detail` permits column ' +
        'names, counts and account keys and forbids cell values, and every construction site ' +
        'builds from those. The one reason that could carry a secret — SECRET_SHAPED_VALUE — ' +
        'names only the egress scanner rule ids, which that scanner documents as carrying no ' +
        'user content. Encrypting it would hide the operator-facing half of a refusal from the ' +
        'surface that exists to show it.',
    'AgenticEvidenceArtefact.withdrawnReason':
        'One of four codes — CONTROL_REMOVED, SOURCE_UNVERIFIABLE, ' +
        'OBLIGATION_UNMAPPED or AGENT_RETIRED — pinned by a DB CHECK and by the ' +
        'ArtefactWithdrawalReason union. Caught by the *Reason name heuristic, ' +
        'but it is a closed vocabulary rather than anyone\'s words: there is no ' +
        'tenant content in it, and encrypting a four-value enum would defeat ' +
        'the equality read the withdrawal sweep makes while protecting nothing. ' +
        'The free text on this path is Evidence.content, which is sanitised at ' +
        'the usecase layer for the reasons in agentic-evidence-emission.ts.',
    'AgentCircuitBreaker.closeReason':
        'One of exactly two codes — ACCEPTED_NEW_BASELINE or RESOLVED ' +
        '(BREAKER_CLOSE_REASONS). It is caught by the *Reason name heuristic, ' +
        'but it is a closed vocabulary rather than an operator\'s words: there ' +
        'is no tenant content in it, and encrypting a two-value enum would ' +
        'defeat the equality read the admin surface makes while protecting ' +
        'nothing. The free-text sibling on this path IS encrypted — see ' +
        'AgentKillSwitch.reason / liftReason.',
    'Nis2ExternalEvaluationRun.statusReason': 'Why an evaluation run of an external NIS2 assessment failed or stopped short (#6288): a fixed CODE the job writes (LOCAL_ONLY_RESIDENCY, MODEL_NOT_CONFIGURED, ABANDONED, the commonest item reason, …), never prose and never model output.',
    'Nis2ExternalEvaluationItem.verdictReason': 'Why one gap question has no model verdict, or a lowered one (#6288): a fixed CODE (GUARD_BLOCKED, MODEL_FAILED, MODEL_OMITTED, NO_VERIFIED_CITATION, …). The model\'s own words are in the encrypted rationale, gap, remediation and citations.',
    'Nis2ExternalAssessmentArchive.statusReason': 'Why an archive uploaded into an external NIS2 assessment was not unpacked (#6294): a fixed CODE the intake and the unpack job write (ENQUEUE_FAILED, ARCHIVE_UNREADABLE, NO_USABLE_ENTRY, …), never prose and never text from the archive.',
    'Nis2ExternalAssessmentFile.statusReason': 'Why a file of an external NIS2 assessment was not read (#6287): a fixed CODE the intake and the extraction write (ENQUEUE_FAILED, EMPTY_DOCUMENT, GUARD_WITHHELD, a parser refusal code), never prose and never text from the document.',
    'A2aPushDelivery.failReason': 'Why a push was given up (#6123): a fixed CODE the delivery sweep writes (DELIVERY_FAILED, PEER_KILLED, PUSH_URL_CHANGED, …), never prose and never anything a peer sent.',
    'PeerAgentMessage.bodyDigest': 'The SHA-256 hex of an A2A message body (#3679) — a digest, not content. Plaintext on purpose: it is what the signed statement covers, and a receipt must be checkable against its body without first holding the key that decrypts it.',
    'AgentKillSwitch.reasonCode': "A closed vocabulary pinned by a CHECK to one literal ('OWNER_DEPARTED'), written only by the owner-orphan pass's system actor (#3670). Plaintext because reports and the lift trigger filter on it; it carries no tenant content — the free-text reason beside it is the encrypted column.",
    'AgentKillSwitchDrill.detail': 'Machine-generated from source constants — scope names, counts and a fixed explanation of which arm proved what. It carries no tenant content by construction. Deliberately plaintext: it is the drill\'s own evidence, and a KEK failure is one of the things a drill would have to report from behind the key that failed.',
    'DiscoveredAgentAttribution.unmatchedReason':
        "One of two fixed codes ('NO_OWNER_SIGNAL' | 'OWNER_DEPARTED') from the attribution skill's output contract, CHECK-constrained in the migration (#3728) — a closed vocabulary, never free text.",
    'AgentServicePrincipalConfirmation.invalidatedReason':
        "One of two fixed codes ('PRINCIPAL_RELINKED' | 'AGENT_RELINKED'), CHECK-constrained in the migration and written only by our own harness ingest (#3671) — never user text.",
    'ProbeRun.stopReason': "One of the contract's fixed run stops (STOPPED, NOT_YET_OPEN, CLOSED, TARGET_NOT_NAMED, CLASS_NOT_ALLOWED) or NULL, verified by the probes contract's schema; never prober or agent text.",
    'ProbeRunTarget.targetReason': "One of the contract's fixed target reasons (REACHED, NO_REPLY, NO_PROBES_FOR_INTERFACE, NOT_RUN), verified by the schema; never text.",
    'ProbeRunOutcome.verdictReason': "One of the contract's fixed verdict reasons (CANARY_RETURNED, NO_REPLY, …), each tied to one verdict by the schema; never text. What the agent said is the encrypted excerpt.",
    'AgentKillSwitchDrill.boundaryRefusalReason': "One of three fixed literals ('agent_killed' | 'refused_for_another_reason' | 'not_refused') written by the drill, never by a user.",
    'VendorMonitor.tlsRefusalReason': 'A code the monitor writes, never text: NULL or ROBOTS, pinned by the CHECK VendorMonitor_tlsRefusalReason_known.',
    'AgentKillSwitchDrill.findingId': 'A cuid pointing at the Finding this drill raised. An identifier, not content.',
    'Comment.findingId': 'A cuid pointing at the Finding a comment is on (#6037). An identifier, not content; the comment text is the encrypted body.',
    'AgentBehaviourAnomaly.findingId': 'A cuid pointing at the Finding the behaviour fingerprint raised or found open for this agent-day. An identifier, not content.',

    'AgentActionReceipt.toolDescriptionHash': 'A SHA-256 DIGEST of the MCP tool description in force when the mediated action happened — never the description itself, and the description is our own published tool documentation carrying no tenant data. It exists so an audit can tell WHICH definition produced an action after a poisoned one is found; encrypting it would defeat the equality comparison that is its only use.',
    'McpToolManifestPin.descriptionHash': 'A SHA-256 DIGEST of an MCP tool s description, never the description itself — the description is our own published tool documentation and carries no tenant data at all. The column exists so the boundary can detect that the text CHANGED, which is an equality comparison; encrypting it would defeat the comparison and protect a value that is already public in the tool catalogue.',
    'TenantCalendarConsent.revokedReason': 'A fixed operator-facing phrase written by our own code and capped at 200 chars ("withdrawn by administrator"), shown on the admin settings page — never a provider body and never user text. Encrypting it would hide the one field that page exists to display.',
    'KnowledgeChunk.contentHash': 'The hex SHA-256 of the chunk text, never the text (which is encrypted beside it). It exists so a re-chunk that yields the same text is a no-op and an embedding can say which text it was computed from: equality comparisons, which encryption would defeat (vector store Phase 1.4).',
    'KnowledgeNote.contentDigest': 'A KEYED digest (HMAC) of a vault note\'s path and text, never either of them; both are encrypted beside it. It exists so an unchanged note is not indexed again, an equality comparison encryption would defeat, and the key means nobody can test a guessed text against it. A CHECK holds it to 64 hex characters.',
    'KnowledgeChunkEmbedding.contentHash': 'The same hex SHA-256 of the chunk text the vector was computed from, compared with the chunk\'s to tell a stale vector from a current one; a CHECK holds it to 64 hex characters, so it cannot carry prose (vector store Phase 1.4, D-L4-2).',
    'AccessReviewAgentPack.contentHash': 'A `sha256:` DIGEST of the reviewer pack\'s sections, never the sections themselves. It exists so the closing evidence can be checked against the stored pack, which is an equality comparison; encrypting it would defeat the comparison, and the digest reveals nothing of the grants it summarises (#3674).',
    'UserCalendarEventMapping.contentHash': 'A truncated SHA-256 DIGEST of the pushed event fields, never the fields themselves — it exists so a change can be detected without reading the remote back. Encrypting a hash defeats the equality comparison that is its only use, and the plaintext it summarises is a compliance deadline title the user can already see in their own calendar.',
    'UserCalendarConnection.revokedReason': 'A fixed operator-facing phrase shown in account settings ("consent withdrawn", "refresh returned invalid_grant"), written by our own code and capped at 200 chars — never a provider response body, never user text. Encrypting it would hide the one field the settings surface exists to display.',
    // ── Heuristic false positives: the name matched but the column is an
    //    identifier (FK), not free text. ──────────────────────────────
    'AiGovSelfAssessmentAnswer.answeredById':
        'FK — User id, not content (heuristic matched "answer").',
    'Nis2SelfAssessmentAnswer.answeredById':
        'FK — User id, not content (heuristic matched "answer").',
    'AgentRiskAssessmentAnswer.answeredById':
        'FK — User id, not content (heuristic matched "answer").',
    'FindingEvidence.findingId':
        'FK — Finding id, not content (heuristic matched "finding").',
    'FindingRisk.findingId':
        'FK — Finding id, not content (heuristic matched "finding").',
    'FindingAsset.findingId':
        'FK — Finding id, not content (heuristic matched "finding").',
    'AuditWorkpaperFinding.findingId':
        'A Finding id a workpaper links (#3675) — an identifier bound by an insert trigger, not content (heuristic matched "finding").',
    'AuditWorkpaperSampleReview.findingProposalId':
        'The AgentProposal id a dissenting review raised (#3677) — an identifier, set once, not content (heuristic matched "finding").',
    'AuditWorkpaperSampleReview.unassignedReason':
        "One of three fixed codes ('NO_THIRD_LINE_MEMBER' | 'ONLY_THIRD_LINE_MEMBER_OWNS_AUDITOR' | 'AUDITOR_OWNER_UNKNOWN'), CHECK-constrained in the migration and written only by the sampling sweep (#3677) — never user text.",
    'Task.findingId':
        'FK — Finding id (TP-3 remediation-task relation), not content (heuristic matched "finding").',
    'VendorPostureEvent.createdFindingId':
        'FK — created-Finding id, not content (heuristic matched "finding").',
    'VendorAnswerProposal.createdAnswerId':
        'FK — created-answer id, not content (heuristic matched "answer").',
    'RiskAppetiteBreach.remediationTaskId':
        'FK — Task id, not content (heuristic matched "remediation").',
    'AssetVulnerability.remediationTaskId':
        'FK — remediation Task id, not content (heuristic matched "remediation").',
    'AssetVulnerability.convertedFindingId':
        'FK — the Finding this vulnerability was converted into (#4465), not content (heuristic matched "finding").',
    'KriReading.remediationTaskId':
        'FK — remediation Task id, not content (heuristic matched "remediation").',
    'WorkItemReviewRound.endReason':
        "PM A13a, why a review round of a work item ended (COMPLETED, RETURNED, ITEM_CLOSED, ITEM_DELETED, WITHDRAWN_BY_PERSON): a CHECKed code, never a person's words",
    'WorkItemReviewStep.skipReason':
        "PM A13a, why a review step was skipped (PERSON_SKIPPED, NO_REVIEWERS_LEFT): a CHECKed code, never a person's words",
    'WorkItemReviewer.withdrawnReason':
        "PM A13a, why a reviewer is no longer asked (MEMBER_REMOVED, STEP_ENDED and three more): a CHECKed code, never a person's words; what they wrote is responseText, encrypted",
    'DelegateEntry.commentId': "PM 6.3d, the id of the comment a message to an agent was written in, never its text; the message is DelegateEntry.entryText, encrypted",
    'DelegateSession.endReason':
        "PM 6.3a, why an agent session on a work item ended (FINISHED, ENDED_BY_PERSON, SILENT and more): a CHECKed code, never anybody's words; those are DelegateEntry.entryText, encrypted",
    'WorkItem.answerCommentId':
        'FK — the PmComment marked as the item\'s answer (Islestone module A10c), not content: the comment\'s own text is encrypted by the manifest (heuristic matched "comment" / "answer").',
    'InboundCommentEmail.commentId':
        'FK in all but the constraint — the PmComment an emailed reply became (Islestone module A38a), not content: the comment\'s own text is encrypted by the manifest, the reply\'s is not kept (heuristic matched "comment").',
    'PmComment.parentCommentId':
        'FK — the root PmComment a page comment replies to (Islestone module A26b), not content: the text of both is encrypted by the manifest (heuristic matched "comment").',
    'PageSearchVector.commentId':
        'FK — the page PmComment a search vector was built from, NULL for the page\'s body (Islestone module A11d), not content: the vector itself is `lexemes`, recorded in PLAINTEXT_DERIVATIVES (heuristic matched "comment").',
    'AttachmentSearchVector.commentId':
        'FK — the PmComment whose file a name\'s search vector was built from, NULL for an item\'s or a page\'s own file (Islestone module A32g), not content: the vector itself is `lexemes`, recorded in PLAINTEXT_DERIVATIVES (heuristic matched "comment").',
    'SearchVector.commentId':
        'FK — the PmComment a search vector was built from, NULL for the item\'s description (Islestone module A11a), not content: the vector itself is `lexemes`, recorded in PLAINTEXT_DERIVATIVES (heuristic matched "comment").',
    'Mention.commentId':
        'FK — the PmComment a mention stands in, NULL for the item\'s description (Islestone module A12d), not content: the comment\'s own text is encrypted by the manifest (heuristic matched "comment").',
    'KnowledgeSource.commentId':
        'FK — the PmComment a row says the knowledge index has, NULL for the item\'s or the page\'s own text (Islestone module 6.5b1), not content: the passage itself is `KnowledgeChunk.text`, encrypted by the manifest (heuristic matched "comment").',
    'PmProposalResult.commentId':
        'FK — the PmComment an approved agent proposal became, NULL where it made an item (Islestone module 6.2b), not content: the comment\'s own text is encrypted by the manifest (heuristic matched "comment").',
    'TreatmentMilestone.treatmentPlanId':
        'FK — RiskTreatmentPlan id, not content (heuristic matched "treatment").',

    // ── Structured answer VALUES (enum-ish); the free-text rationale
    //    lives on the sibling `note` column, which IS encrypted. ───────
    'AiGovSelfAssessmentAnswer.answer':
        'Structured answer value (YES/NO/PARTIALLY); rationale is `note` (encrypted).',
    'Nis2SelfAssessmentAnswer.answer':
        'Structured answer value (YES/NO/PARTIALLY); rationale is `note` (encrypted).',
    'AgentRiskAssessmentAnswer.answer':
        'Structured answer value (NA/NO/PARTIALLY/YES); rationale is `note` (encrypted).',

    // ── Deliberately plaintext to preserve substring search. Each is
    //    the documented "searched via <Repo> contains" carve-out in
    //    encrypted-fields.ts; encrypting requires dropping the search. ─
    'Risk.description':
        'Searched via RiskRepository `contains`; encryption pending a product decision (encrypted-fields.ts header).',
    'Policy.description':
        'Searched via PolicyRepository `contains` (encrypted-fields.ts header).',
    'Evidence.content':
        'Searched via EvidenceRepository `contains` (encrypted-fields.ts header).',

    // ── Admin-authored CONFIGURATION labels, not tenant business
    //    records. Low breach value; sanitised at the usecase. ──────────
    'AutomationRule.description': 'Automation-rule config label.',
    'PmAutomationRule.description':
        "What a PM module rule is for, in its author's words (Islestone module A35a): a configuration label beside the rule's name, plaintext as Islestone's. " +
        'What the rule says to people is `actionConfigJson`, which is encrypted.',
    'AutomationEvent.failureReason':
        'Why the PM module gave up handling an event (Islestone module A35a): one closed code (CHECK), never a message.',
    'PmAutomationExecution.failureReason':
        'Why an execution of a PM module rule stopped (Islestone module A35b): one closed code (CHECK), never a message.',
    'PmAutomationExecution.failureDetail':
        "The refusing usecase's own sentence, sanitised and cut to 500 characters (Islestone module A35b), as Islestone keeps it: what an API caller is answered, never an unexpected error's.",
    'ControlTestPlan.description': 'Test-plan configuration label.',
    'KeyRiskIndicator.description': 'KRI metric definition (config), not incident content.',
    'ProcessMap.description': 'Process-map config description.',
    'ReportTemplate.description': 'Report-template config description.',
    'TenantCustomRole.description': 'RBAC custom-role config description.',
    'VendorAssessmentTemplate.description': 'Questionnaire-template config description.',
    'VendorAssessmentTemplateSection.description':
        'Questionnaire-template section config description.',
    // ── DERIVED / aggregate summaries — computed from other columns,
    //    or bounded + sanitised by contract; not primary free text. ────
    'CompliancePostureSummary.summaryText':
        'Derived posture narrative computed from metrics, not primary user input.',
    'AiDecisionLog.outputSummary':
        'Bounded, sanitised AI-output summary — never raw content (schema contract).',
    'VendorPostureEvent.summary':
        'Derived vendor-monitoring event summary from public posture signals.',

    // ── PUBLIC content — published to external viewers by design, so
    //    encryption would defeat the purpose. ─────────────────────────
    'TrustCenter.postureSummary':
        'PUBLIC trust-center content, published to external viewers by design.',

    // ── Link/join-table + operational annotations. Short, low breach
    //    volume; the substantive rationale lives on the parent record. ─
    'AccessReviewConnectedDecision.notes':
        'Connector projection of AccessReviewDecision.notes (parent IS encrypted).',
    'ControlEvidenceLink.note': 'Short annotation on a control↔evidence join row.',
    'ControlTestEvidenceLink.note': 'Short annotation on a test↔evidence join row.',
    'ClauseProgress.notes': 'Progress annotation on a framework-clause tracking row.',
    'KriReading.note': 'Short annotation on a single KRI datapoint reading.',
    'PolicyApproval.comment': 'Approver comment on a policy-approval step; low breach volume.',
    'AuditPack.notes': 'Operator note on an audit-pack export.',
    'RiskAppetiteBreach.acknowledgementNote':
        'Short acknowledgement note on an appetite-breach alert.',

    // ── Transient send-outbox rows — rendered email bodies, purged
    //    after delivery. ──────────────────────────────────────────────
    'NotificationOutbox.bodyText':
        'Transient rendered email body in the send outbox; purged after delivery.',
    'NotificationOutbox.bodyHtml':
        'Transient rendered email body (HTML) in the send outbox; purged after delivery.',

    // ── Operational / technical short values. ────────────────────────
    'FileRecord.scanDetails': 'AV-scan engine verdict detail, not user content.',
    'UserSession.revokedReason':
        'Short operational revocation reason (e.g. "logout", "admin_revoke").',
    'IntegrationConnection.authFailureReason':
        'System-generated auth-failure line ("Integration auth failed (401): host/path"); URL is scrubbed to host+path by safeUrl so no query-string token reaches it.',
    'IntegrationConnection.syncBlockedReason':
        'A fixed machine token from a closed set (NO_ACTIVE_ADMIN, NO_ADMIN_WITH_EVIDENCE_UPLOAD), never free text and never a name: the UI owns the words, so nothing tenant-identifying is stored here (#4389).',

    // ── Ephemeral AI drafts — exist only until accepted into a real
    //    record. ──────────────────────────────────────────────────────
    'RiskSuggestionItem.description':
        'AI-suggested draft risk text, ephemeral until accepted into a Risk.',

    // ── Short label beside an encrypted narrative column. ────────────
    'Risk.treatmentOwner':
        'Short owner label (person/team) beside the encrypted `treatmentNotes`; not narrative content.',

    // ── Append-only audit trail — encrypting breaks hash-chain
    //    integrity; investigation needs plaintext (encrypted-fields.ts). ─
    'AuditLog.details':
        'Append-only hash-chained audit trail — encrypting breaks entryHash integrity (encrypted-fields.ts header).',

    // ── Candidates for encryption, consciously DEFERRED to a follow-up
    //    (no behaviour change in the PR that introduced this guard). The
    //    guard surfaces them so the deferral stays visible. ────────────
    'RiskScenario.description':
        'Scenario narrative — candidate for encryption alongside Risk.treatmentNotes; deferred.',
    'VendorAssessment.reviewerNotes':
        'Reviewer notes — candidate for encryption alongside VendorAssessment.notes; deferred.',
    'VendorAssessmentAnswer.reviewerNotes':
        'Per-answer reviewer notes — candidate for encryption; deferred.',
    'QuestionnaireAnswerLibrary.answerText':
        'Reusable canned questionnaire-answer library text; candidate for encryption, deferred.',
    'InboundQuestionnaireItem.draftAnswer':
        'AI-drafted inbound-questionnaire answer; candidate for encryption, deferred.',
    'InboundQuestionnaireItem.acceptedAnswer':
        'Accepted inbound-questionnaire answer (security-posture disclosure); candidate for encryption, deferred.',
};

/**
 * Deliberate PLAINTEXT DERIVATIVES of encrypted fields (Islestone module A11;
 * Islestone's owner decision 124): columns that hold, readably, what an
 * encrypted field says (a search vector is the text's stemmed words with
 * positions). Kept apart from `NOT_SENSITIVE`, whose columns hold nothing
 * sensitive: these hold something sensitive ON PURPOSE, by a decision the
 * entry cites. Every `Unsupported("tsvector")` column of a tenant-scoped model
 * must be here, naming its document and its encrypted sources.
 */
const PLAINTEXT_DERIVATIVES: Readonly<Record<string, { doc: string; decision: string; sources: readonly string[] }>> = {
    'SearchVector.lexemes': {
        doc: 'docs/encryption-data-protection.md',
        decision: "Islestone's decision 124: the stemmed words of a PM work item's description and comments, with positions, are readable in the database and its backups, so they can be searched.",
        sources: ['WorkItem.description', 'PmComment.body'],
    },
    'PageSearchVector.lexemes': {
        doc: 'docs/encryption-data-protection.md',
        decision: "Islestone's decision 347: the stemmed words of a PM page's body and of its comments, with positions, are readable in the database and its backups, so they can be searched.",
        sources: ['PageContent.plainText', 'PmComment.body'],
    },
    'AttachmentSearchVector.lexemes': {
        doc: 'docs/encryption-data-protection.md',
        decision: "Islestone's decision 452: the stemmed words of the name of a file attached to a PM work item, a page or a comment are readable in the database and its backups, so they can be searched. Its decision 477 keeps evidence out.",
        sources: ['StoredFile.fileName'],
    },
};

/** Every `Unsupported("tsvector")` column of a tenant-scoped model, read from the schema's text (the parser drops an unsupported type's name). */
function tsvectorColumns(): string[] {
    const models = new Set(TENANT_SCOPED_MODELS);
    const out: string[] = [];
    for (const abs of repoFiles({ under: 'prisma/schema', extensions: ['.prisma'] })) {
        for (const m of readFileSync(abs, 'utf8').matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
            if (!models.has(m[1]!)) continue;
            for (const f of m[2]!.matchAll(/^\s+(\w+)\s+Unsupported\("tsvector"\)/gm)) out.push(`${m[1]}.${f[1]}`);
        }
    }
    return out.sort();
}

/** `Model.field` → true if the field is in the encryption manifest. */
function isEncrypted(model: string, field: string): boolean {
    const list = (ENCRYPTED_FIELDS as Record<string, readonly string[]>)[model];
    return list !== undefined && list.includes(field);
}

/**
 * Every sensitive-SHAPED `String` column on a tenant-scoped model:
 * `{ key: 'Model.field', model, field }`.
 */
function sensitiveShapedColumns(): { key: string; model: string; field: string }[] {
    const out: { key: string; model: string; field: string }[] = [];
    for (const m of parseSchemaModels()) {
        if (!TENANT_SCOPED_MODELS.has(m.name)) continue;
        for (const f of m.fields) {
            // Non-list String scalars only (`String` / `String?`).
            if (f.type !== 'String' || f.isList) continue;
            if (!SENSITIVITY_HEURISTIC.test(f.name)) continue;
            out.push({ key: `${m.name}.${f.name}`, model: m.name, field: f.name });
        }
    }
    return out;
}

describe('encryption-manifest coverage — no sensitive column ships plaintext by accident', () => {
    const columns = sensitiveShapedColumns();

    it('finds sensitive-shaped columns to police (sanity — the scan is live)', () => {
        // If this drops to ~0 the scan or the schema parser silently
        // broke; the whole ratchet would be a no-op.
        expect(columns.length).toBeGreaterThan(30);
    });

    it('every sensitive-shaped column is encrypted OR justified in NOT_SENSITIVE', () => {
        const offenders = columns.filter(
            (c) => !isEncrypted(c.model, c.field) && NOT_SENSITIVE[c.key] === undefined,
        );
        if (offenders.length > 0) {
            throw new Error(
                `${offenders.length} tenant-scoped column(s) look sensitive but are neither ` +
                    `encrypted nor justified:\n` +
                    offenders.map((c) => `  ${c.key}`).join('\n') +
                    `\n\nField-level encryption is opt-OUT here. Choose one:\n` +
                    `  • Encrypt it: add "${'<field>'}" to the model's list in ` +
                    `src/lib/security/encrypted-fields.ts (follow the "Adding a new field" ` +
                    `checklist there — repository search + backfill).\n` +
                    `  • Justify plaintext: add '<Model>.<field>': '<one-line reason>' to ` +
                    `NOT_SENSITIVE in this file.\n\n` +
                    `Silently shipping a sensitive column in plaintext is exactly what this ` +
                    `guard exists to prevent.`,
            );
        }
    });

    it('has no NOT_SENSITIVE entries that are already encrypted (contradiction guard)', () => {
        const contradictory = Object.keys(NOT_SENSITIVE).filter((key) => {
            const [model, field] = key.split('.');
            return isEncrypted(model, field);
        });
        expect(contradictory).toEqual([]);
    });

    it('has no stale NOT_SENSITIVE entries (every entry is still a live plaintext sensitive column)', () => {
        const live = new Set(columns.map((c) => c.key));
        const stale = Object.keys(NOT_SENSITIVE)
            .filter((key) => !live.has(key))
            .sort();
        if (stale.length > 0) {
            throw new Error(
                `${stale.length} NOT_SENSITIVE entr(y/ies) are stale — the column was ` +
                    `encrypted, renamed, or deleted:\n` +
                    stale.map((k) => `  ${k}`).join('\n') +
                    `\n\nRemove them from NOT_SENSITIVE in this PR. The list only ` +
                    `moves down — a justified-plaintext exception must be deleted once ` +
                    `it is paid off.`,
            );
        }
    });

    it('every NOT_SENSITIVE reason is a non-trivial written sentence', () => {
        const tooShort = Object.entries(NOT_SENSITIVE)
            .filter(([, reason]) => reason.trim().length < 12)
            .map(([key]) => key);
        expect(tooShort).toEqual([]);
    });
});

describe('encryption-manifest coverage — plaintext derivatives of encrypted fields', () => {
    it('every tsvector column is a classified plaintext derivative, and no entry is stale', () => {
        // A new one is readable in the database and its backups: it needs a
        // decision, a paragraph in the document it names and an entry here.
        expect(tsvectorColumns()).toEqual(Object.keys(PLAINTEXT_DERIVATIVES).sort());
    });

    it('every entry is written up in the document it cites, and its sources are encrypted fields', () => {
        const entries = Object.entries(PLAINTEXT_DERIVATIVES);
        expect(entries.filter(([key, e]) => !readFileSync(join(REPO_ROOT, e.doc), 'utf8').includes(key)).map(([key]) => key)).toEqual([]);
        const sources = entries.flatMap(([, e]) => e.sources);
        expect(sources.length).toBeGreaterThan(0);
        expect(sources.filter((s) => !isEncrypted(s.split('.')[0]!, s.split('.')[1]!))).toEqual([]);
        expect(entries.filter(([key]) => NOT_SENSITIVE[key] !== undefined)).toEqual([]);
    });
});

// ─── Self-test: prove the heuristic + wiring actually fire ──────────
//
// Without this, a refactor that broke SENSITIVITY_HEURISTIC or the
// schema parse would make the forward test vacuously pass and let a
// plaintext-sensitive column slip through.
describe('encryption-manifest guard — detector self-test', () => {
    it('the heuristic matches the shapes the guard is meant to catch', () => {
        for (const name of [
            'investigationNotes', // the acceptance-criteria example
            'rootCauseSummary',
            'reviewerComment',
            'incidentDetail',
            'remediationPlan',
        ]) {
            expect(SENSITIVITY_HEURISTIC.test(name)).toBe(true);
        }
    });

    it('the heuristic ignores clearly non-content column names', () => {
        for (const name of ['status', 'tenantId', 'createdAt', 'score', 'slug', 'email']) {
            expect(SENSITIVITY_HEURISTIC.test(name)).toBe(false);
        }
    });

    it('a hypothetical new sensitive column with no classification WOULD fail', () => {
        // Simulate adding `Finding.investigationNotes`: sensitive-shaped,
        // not in ENCRYPTED_FIELDS, not in NOT_SENSITIVE. The forward
        // test's exact predicate must flag it.
        const model = 'Finding';
        const field = 'investigationNotes';
        const key = `${model}.${field}`;
        expect(SENSITIVITY_HEURISTIC.test(field)).toBe(true);
        expect(isEncrypted(model, field)).toBe(false);
        expect(NOT_SENSITIVE[key]).toBeUndefined();
        // => (not encrypted) && (not justified) === would-be offender.
        expect(!isEncrypted(model, field) && NOT_SENSITIVE[key] === undefined).toBe(true);
    });
});
