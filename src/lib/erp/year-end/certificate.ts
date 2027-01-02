/**
 * The certificate of income from employment (чл. 45, ал. 1 ЗДДФЛ) as a PDF
 * (Inflect Business P32.3): form № 1 for taxable income and, where there is
 * any, form № 1а for untaxed income. In Bulgarian, as the forms are. The rows,
 * their numbers and words are the published forms' (order ЗМФ-1099 of
 * 28.11.2025), which serve income paid in 2026 in euro.
 *
 * It is built from an approved settlement and nothing else. Its date and
 * signature are left for the employer's hand. Server only (PDFKit).
 */
import { REHEARSAL_MARK } from '@/lib/erp/cutover/test-mark';
import { printedAmount } from '@/lib/erp/documents/format';
import { SAFE_BOTTOM_Y } from '@/lib/pdf/layout';
import { BRAND, CONTENT_WIDTH, createPdfDocument, FONT, MARGINS, PAGE_HEIGHT } from '@/lib/pdf/pdfKitFactory';
import { renderTable } from '@/lib/pdf/table';
import { DONATION_CODES, type DonationCode, type UntaxedCode, type YearFigures } from './contract';
import { differenceDoneMinor, taxWithheld } from './statement';

export interface CertificateInput {
    readonly taxYear: number;
    readonly figures: YearFigures;
    readonly differenceDone: boolean;
    readonly contentHash: string;
    readonly approvedAt: Date;
    readonly rehearsal: boolean;
}

export interface CertificateRow { readonly no: string; readonly label: string; readonly amount: string }
export interface CertificateModel {
    readonly employerId: string;
    readonly employerName: string;
    readonly mainEmployer: 'ДА' | 'НЕ';
    readonly title: string;
    readonly name: string;
    readonly identifier: string;
    readonly statement: string;
    readonly incomes: ReadonlyArray<Readonly<Record<'no' | 'code' | 'employer' | 'name' | 'income' | 'withheld' | 'abroad' | 'tax', string>>>;
    readonly rows: readonly CertificateRow[];
    readonly untaxed: { readonly title: string; readonly statement: string; readonly rows: readonly CertificateRow[] } | null;
}

const UNTAXED_WORDS: Readonly<Record<UntaxedCode, string>> = {
    '104': 'Ваучери за храна, получени в размера и по реда на Закона за корпоративното подоходно облагане, освободени от облагане на основание чл. 24, ал. 2, т. 1, б. „е“ от ЗДДФЛ.',
    '105': 'Обезщетения, освободени от облагане на основание чл. 24, ал. 2, т. 8 от ЗДДФЛ.',
    '106': 'Еднократни помощи, предоставени от работодателя за сметка на социалните разходи при: раждане или осиновяване на дете, сключване на граждански брак или смърт на член от семейството, освободени от облагане на основание чл. 24, ал. 2, т. 11 от ЗДДФЛ.',
    '107': 'Обезщетения и помощи по част първа от Кодекса за социално осигуряване, включително изплатените на основание чл. 40, ал. 5 от същия кодекс, освободени от облагане на основание чл. 24, ал. 2, т. 14 от ЗДДФЛ.',
    '108': 'Парични и предметни награди, получени на основание и по реда на нормативен акт, освободени от облагане на основание чл. 24, ал. 2, т. 15 от ЗДДФЛ.',
    '109': 'Компенсационни суми, които са освободени от облагане на основание чл. 24, ал. 2, т. 7 от ЗДДФЛ; парични средства и помощи, освободени от облагане на основание чл. 24, ал. 2, т. 16 и 17 от ЗДДФЛ, когато не са предоставени в натура; средства за пътуване и престой, които са освободени от облагане на основание чл. 24, ал. 5 от ЗДДФЛ.',
    '110': 'Стойност на дневните командировъчни пари, освободени от облагане на основание чл. 24, ал. 2, т. 5, б. „б“ от ЗДДФЛ, когато годишният размер на дохода, изплатен на физическо лице, превишава 1000 лв.',
    '111': 'Направени от работодателя социални разходи за вноски/премии за допълнително доброволно осигуряване, доброволно здравно осигуряване и/или застраховка „Живот“, освободени от облагане на основание чл. 24, ал. 2, т. 12 от ЗДДФЛ.',
};
const DONATION_SHARE: Readonly<Record<DonationCode, string>> = { '01': '5%', '02': '15%', '03': '50%' };

/** The words and figures of the certificate. Pure. */
export function certificateModel({ taxYear, figures: f, differenceDone }: CertificateInput): CertificateModel {
    const amount = (minor: number) => printedAmount(minor, 'EUR', 'bg');
    const own = f.incomes[0];
    const s = f.settled;
    // A row the form leaves to the other kind of employer stays empty, never zero.
    const main = (pick: (settled: NonNullable<typeof s>) => number) => (s === null ? '' : amount(pick(s)));
    const either = (relief: 'capacity' | 'insurance' | 'lifeHealth' | 'children' | 'disabledChildren') => amount(s ? s.reliefs[relief] : f.monthly[relief]);
    const done = differenceDoneMinor({ settled: s, differenceDone });
    const row = (no: string, label: string, value: string): CertificateRow => ({ no, label, amount: value });
    return {
        employerId: own.employerId, employerName: own.name, mainEmployer: f.mainEmployer ? 'ДА' : 'НЕ',
        title: `за облагаеми доходи от трудови правоотношения, изплатени през ${taxYear} г. (по чл. 45, ал. 1 от ЗДДФЛ)`,
        name: [f.person.firstName, f.person.middleName, f.person.familyName].filter((n) => n !== '').join(' '), identifier: f.person.identifier,
        statement: `в уверение на това, че през ${taxYear} година е придобил/а облагаеми доходи от трудови правоотношения, както следва:`,
        incomes: f.incomes.map((i, n) => ({
            no: `1.${n + 1}`, code: '101', employer: i.employerId, name: i.name, income: amount(i.taxableMinor), withheld: amount(i.contributionsMinor), abroad: amount(i.abroadMinor), tax: amount(i.taxMinor),
        })),
        rows: [
            row('2', 'Годишна данъчна основа за доходите с код 101', main((x) => x.baseMinor)),
            row('6', 'Годишна данъчна основа по чл. 49, ал. 1 от ЗДДФЛ (ред 2 + ред 5)', main((x) => x.baseMinor)),
            row('7', 'Данъчно облекчение за лица с намалена работоспособност по чл. 18, ал. 1 или ал. 2 от ЗДДФЛ', either('capacity')),
            row('8', 'Данъчно облекчение за лични вноски за доброволно осигуряване по чл. 19, ал. 1 или ал. 2 от ЗДДФЛ', either('insurance')),
            row('9', 'Данъчно облекчение за лични вноски за доброволно здравно осигуряване и за застраховки „Живот“ по чл. 19, ал. 1 или ал. 2 от ЗДДФЛ', either('lifeHealth')),
            row('10', 'Данъчно облекчение за лични вноски за осигурителен стаж при пенсиониране по чл. 20 от ЗДДФЛ', main((x) => x.reliefs.retirement)),
            ...DONATION_CODES.map((d, n) => row(`11.${n + 1}`, `Суми за дарения, удържани при изплащане на дохода: дарения в полза на лица с код ${d}`, s === null ? amount(f.donationsWithheld[d]) : '')),
            ...DONATION_CODES.map((d, n) => row(`12.${n + 1}`, `Данъчно облекчение за дарения по чл. 22 от ЗДДФЛ: дарения в полза на лица с код ${d} (до ${DONATION_SHARE[d]} от ред 6)`, main((x) => x.donations[d]))),
            row('13', 'Данъчно облекчение за деца по чл. 22в от ЗДДФЛ', either('children')),
            row('14', 'Данъчно облекчение за деца с увреждания по чл. 22г от ЗДДФЛ', either('disabledChildren')),
            row('15', 'Годишна данъчна основа по чл. 49, ал. 1 от ЗДДФЛ след намаленията', main((x) => x.reducedBaseMinor)),
            row('16', 'Дължим годишен данък, определен по реда на чл. 49 от ЗДДФЛ (ред 15 х 10 %)', main((x) => x.taxMinor)),
            row('17', 'Разлика между ред 16 и сбора от сумите на авансовия данък за доходите с код 101 и 103', main((x) => x.differenceMinor)),
            row('18', 'Сума по ред 17, удържана от лицето до 31 януари на следващата година', main(() => Math.max(0, done))),
            row('19', 'Сума по ред 17, възстановена на лицето до 31 януари на следващата година', main(() => Math.max(0, -done))),
            row('20', 'Общ размер на удържания данък за доходите от трудови правоотношения (авансов данък + ред 18 – ред 19)', amount(taxWithheld({ withheldMinor: f.withheldMinor, settled: s, differenceDone }))),
        ],
        untaxed: f.untaxed.length === 0 ? null : {
            title: `за необлагаеми доходи от трудови правоотношения, изплатени през ${taxYear} г. (по чл. 45, ал. 1 от ЗДДФЛ)`,
            statement: `в уверение на това, че през ${taxYear} година е придобил/а необлагаеми доходи от трудови правоотношения, както следва:`,
            rows: f.untaxed.map((u) => row(u.code, UNTAXED_WORDS[u.code], amount(u.amountMinor))),
        },
    };
}

const LEFT = MARGINS.left;
const TABLE = { fontSize: 7, rowPadding: 3, wrapHeader: true, columnLines: true } as const;

export function renderIncomeCertificate(input: CertificateInput): Promise<Buffer> {
    const m = certificateModel(input);
    const doc = createPdfDocument({ reportTitle: 'СЛУЖЕБНА БЕЛЕЖКА', reportSubtitle: m.employerName, tenantName: m.employerName, generatedAt: input.approvedAt.toISOString(), madeWith: null });
    const chunks: Buffer[] = [];
    const made = new Promise<Buffer>((resolve, reject) => {
        doc.on('data', (c: Buffer) => chunks.push(c));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });
    let y = MARGINS.top;
    const line = (text: string, size = 8.5, bold = false, align: 'left' | 'center' = 'left') => {
        doc.font(bold ? FONT.bold : FONT.regular).fontSize(size).fillColor(BRAND.navy).text(text, LEFT, y, { width: CONTENT_WIDTH, align });
        y = doc.y + 4;
    };
    const head = (form: string, title: string, statement: string) => {
        line(form, 7.5);
        line(`Данни за работодателя: ${m.employerName}, ЕИК/Служебен № от регистъра на НАП ${m.employerId}`);
        if (form === 'Образец № 1') line(`Работодател по основно трудово правоотношение към 31 декември на данъчната година: ${m.mainEmployer}`);
        y += 6;
        line('СЛУЖЕБНА БЕЛЕЖКА', 15, true, 'center');
        line(title, 9, true, 'center');
        y += 4;
        line(`Настоящата служебна бележка се издава на: ${m.name}, ЕГН/ЛН/ЛНЧ/Сл. № от регистъра на НАП ${m.identifier},`);
        line(statement);
        y += 4;
    };
    const sign = () => {
        if (y + 40 > SAFE_BOTTOM_Y) { doc.addPage(); y = MARGINS.top; }
        y += 18;
        line('Дата на предоставяне: ........................          Подпис на представляващия: ........................................');
    };
    const rows = (list: readonly CertificateRow[], no: string) => {
        y = renderTable(doc, [{ key: 'no', header: no, width: 36 }, { key: 'label', header: 'Наименование', width: CONTENT_WIDTH - 126 }, { key: 'amount', header: 'Размер', width: 90, align: 'right' }], list.map((r) => ({ ...r })), { ...TABLE, startY: y }) + 4;
    };
    head('Образец № 1', m.title, m.statement);
    y = renderTable(doc, [
        { key: 'no', header: '№', width: 24 }, { key: 'code', header: 'Код', width: 28 }, { key: 'employer', header: 'ЕИК/Сл. № от регистъра на НАП', width: 62 }, { key: 'name', header: 'Наименование/име', width: CONTENT_WIDTH - 394 },
        { key: 'income', header: 'Облагаем доход', width: 70, align: 'right' }, { key: 'withheld', header: 'Осигурителни вноски, удържани по реда на КСО и ЗЗО', width: 72, align: 'right' },
        { key: 'abroad', header: 'Вноски, внесени в чужбина', width: 64, align: 'right' }, { key: 'tax', header: 'Авансов данък по чл. 42 от ЗДДФЛ', width: 74, align: 'right' },
    ], m.incomes.map((i) => ({ ...i })), { ...TABLE, startY: y }) + 8;
    rows(m.rows, '№');
    sign();
    if (m.untaxed) {
        doc.addPage();
        y = MARGINS.top;
        head('Образец № 1а', m.untaxed.title, m.untaxed.statement);
        rows(m.untaxed.rows, 'Код');
        sign();
    }
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i);
        doc.font(FONT.regular).fontSize(6.5).fillColor(BRAND.slate).text(`Контролна сума: ${input.contentHash}`, LEFT, PAGE_HEIGHT - 30, { lineBreak: false, height: 12 });
        if (input.rehearsal) for (const at of [16, PAGE_HEIGHT - 16]) doc.font(FONT.bold).fontSize(8).fillColor(BRAND.red).text(REHEARSAL_MARK, LEFT, at, { width: CONTENT_WIDTH, align: 'center', lineBreak: false, height: 10 });
    }
    doc.end();
    return made;
}
