/**
 * The payment file a bank reads (Inflect Business P21.3): an ISO 20022 credit
 * transfer initiation, `pain.001.001.03`, as Bulgarian banks document it for
 * SEPA credit transfers in euro (UBB's bulk payment guide of 16 April 2026
 * takes this version alone: names of 35 and 70 characters, one line of
 * remittance of 1 to 140, charges shared, Latin letters, digits, spaces and
 * `/ . - +`).
 *
 * The same batch writes the same bytes, so a file downloaded twice is the
 * file that was released, and is not a second payment.
 *
 * While live payments are off the file is a TEST file: its paying account and
 * bank are a test bank's that no bank serves, and its message id and
 * initiating party say so. Taxes to the state budget use another layout that
 * carries a payment code; no bank here confirmed one, so they are not
 * exported.
 *
 * @module lib/erp/payment-file
 */
import { minorAsText } from './ledger';

export const PAYMENT_FILE_FORMAT = 'pain.001.001.03';
export const TEST_DEBTOR_BIC = 'TESTBGS0';
export const TEST_INITIATOR = 'TEST FILE NOT FOR PAYMENT';

/** Bulgaria's official transliteration, letter by letter. */
const LATIN: Readonly<Record<string, string>> = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's',
    т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sht', ъ: 'a', ь: 'y', ю: 'yu', я: 'ya', "№": 'No',
};

/** Text in the characters a bank file takes, at most `max` long, or '' when nothing is left. */
export function toBankText(raw: string, max: number): string {
    let out = '';
    for (const ch of raw.normalize('NFC')) {
        const lower = ch.toLowerCase();
        const latin = LATIN[lower];
        if (latin === undefined) out += ch;
        else out += lower === ch ? latin : latin.charAt(0).toUpperCase() + latin.slice(1);
    }
    return out.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9 /.+-]/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, max).trim();
}

/** An IBAN without spaces, in capitals, or null when its check digits do not hold. */
export function checkedIban(raw: string): string | null {
    const iban = raw.replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(iban)) return null;
    if (iban.startsWith('BG') && !/^BG[0-9]{2}[A-Z]{4}[0-9]{6}[A-Z0-9]{8}$/.test(iban)) return null;
    let rest = 0;
    for (const ch of iban.slice(4) + iban.slice(0, 4)) {
        const n = ch >= 'A' ? ch.charCodeAt(0) - 55 : Number(ch);
        rest = (rest * (n > 9 ? 100 : 10) + n) % 97;
    }
    return rest === 1 ? iban : null;
}

/** A BIC of 8 or 11 characters in capitals, or null. */
export function checkedBic(raw: string): string | null {
    const bic = raw.replace(/\s+/g, '').toUpperCase();
    return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic) ? bic : null;
}

/** An account in the test bank `TEST`, which no bank serves, with valid check digits. */
export function testDebtorIban(): string {
    const body = 'TEST00000000000000';
    let rest = 0;
    for (const ch of `${body}BG00`) {
        const n = ch >= 'A' ? ch.charCodeAt(0) - 55 : Number(ch);
        rest = (rest * (n > 9 ? 100 : 10) + n) % 97;
    }
    return `BG${String(98 - rest).padStart(2, '0')}${body}`;
}

export interface PaymentFileLine {
    readonly endToEndRef: string;
    readonly amountMinor: number;
    readonly payeeName: string;
    readonly payeeAccount: string;
    readonly payeeBic: string;
    readonly remittance: string;
}
export interface PaymentFileInput {
    /** At most 30 characters: a test file puts `TEST-` before it. */
    readonly messageRef: string;
    readonly releasedAt: Date;
    readonly executionDay: string;
    readonly currency: string;
    readonly debtorName: string;
    readonly debtorIban: string;
    readonly debtorBic: string;
    readonly live: boolean;
    readonly lines: readonly PaymentFileLine[];
}
export type PaymentFileProblem = 'CURRENCY' | 'NO_LINES' | 'DEBTOR' | 'PAYEE' | 'AMOUNT' | 'REFERENCE';

function xml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The file, or the first line it cannot say in the bank's format. */
export function paymentFile(input: PaymentFileInput): { ok: true; name: string; body: string } | { ok: false; problem: PaymentFileProblem; line: number | null } {
    if (input.currency !== 'EUR') return { ok: false, problem: 'CURRENCY', line: null };
    if (input.lines.length === 0) return { ok: false, problem: 'NO_LINES', line: null };
    const messageId = `${input.live ? '' : 'TEST-'}${input.messageRef}`;
    const debtorName = input.live ? toBankText(input.debtorName, 35) : TEST_INITIATOR;
    const debtorIban = input.live ? checkedIban(input.debtorIban) : testDebtorIban();
    const debtorBic = input.live ? checkedBic(input.debtorBic) : TEST_DEBTOR_BIC;
    if (!debtorName || !debtorIban || !debtorBic || messageId.length > 35 || !/^[A-Za-z0-9-]+$/.test(messageId)) return { ok: false, problem: 'DEBTOR', line: null };
    const rows: string[] = [];
    let total = 0;
    for (const [i, l] of input.lines.entries()) {
        const name = toBankText(l.payeeName, 70);
        const iban = checkedIban(l.payeeAccount);
        const bic = checkedBic(l.payeeBic);
        const reason = toBankText(l.remittance, 140);
        if (!name || !iban || !bic) return { ok: false, problem: 'PAYEE', line: i + 1 };
        if (!Number.isInteger(l.amountMinor) || l.amountMinor < 1) return { ok: false, problem: 'AMOUNT', line: i + 1 };
        if (!reason || !/^[A-Z0-9-]{8,35}$/.test(l.endToEndRef)) return { ok: false, problem: 'REFERENCE', line: i + 1 };
        total += l.amountMinor;
        rows.push(
            `      <CdtTrfTxInf>
        <PmtId><EndToEndId>${l.endToEndRef}</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="EUR">${minorAsText(l.amountMinor)}</InstdAmt></Amt>
        <CdtrAgt><FinInstnId><BIC>${bic}</BIC></FinInstnId></CdtrAgt>
        <Cdtr><Nm>${xml(name)}</Nm></Cdtr>
        <CdtrAcct><Id><IBAN>${iban}</IBAN></Id></CdtrAcct>
        <RmtInf><Ustrd>${xml(reason)}</Ustrd></RmtInf>
      </CdtTrfTxInf>`,
        );
    }
    const sum = minorAsText(total);
    const at = input.releasedAt.toISOString().slice(0, 19);
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>${messageId}</MsgId>
      <CreDtTm>${at}</CreDtTm>
      <NbOfTxs>${rows.length}</NbOfTxs>
      <CtrlSum>${sum}</CtrlSum>
      <InitgPty><Nm>${xml(debtorName)}</Nm></InitgPty>
    </GrpHdr>
    <PmtInf>
      <PmtInfId>${messageId}</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <NbOfTxs>${rows.length}</NbOfTxs>
      <CtrlSum>${sum}</CtrlSum>
      <PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl></PmtTpInf>
      <ReqdExctnDt>${input.executionDay}</ReqdExctnDt>
      <Dbtr><Nm>${xml(debtorName)}</Nm><PstlAdr><Ctry>BG</Ctry></PstlAdr></Dbtr>
      <DbtrAcct><Id><IBAN>${debtorIban}</IBAN></Id></DbtrAcct>
      <DbtrAgt><FinInstnId><BIC>${debtorBic}</BIC></FinInstnId></DbtrAgt>
      <ChrgBr>SLEV</ChrgBr>
${rows.join('\n')}
    </PmtInf>
  </CstmrCdtTrfInitn>
</Document>
`;
    return { ok: true, name: `${messageId}.xml`, body };
}
