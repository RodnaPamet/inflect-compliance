/** What a company paper's evidence may not say about a person. The numbers are made up. */
import { privateTextIn } from '@/lib/company-papers/private-text';
import { isValidEgn, textHoldsEgn } from '@/lib/personal-number/egn';

/** A well-formed number for a birth day nobody here has. */
const EGN = '0001010019';

it('knows a well-formed personal number from ten other digits', () => {
    const made = Array.from({ length: 10 }, (_, d) => `000101001${d}`).filter(isValidEgn);
    expect(made).toEqual([EGN]);
    expect(isValidEgn('0013010010')).toBe(false);
    expect(textHoldsEgn(`log ${EGN.slice(0, 6)} ${EGN.slice(6)}.pdf`)).toBe(true);
    // Part of a longer number, such as an IBAN or an order number, is not one.
    expect(textHoldsEgn(`99${EGN}`)).toBe(false);
    expect(textHoldsEgn('BG80BNBG96611020345678')).toBe(false);
});

it.each([
    [`Инструктаж ${EGN}.pdf`, 'PERSONAL_NUMBER'],
    ['Болничен лист Иванов.pdf', 'SICK_PAPER'],
    ['БОЛНИЧНИ март.zip', 'SICK_PAPER'],
    ['medical_certificate.pdf', 'SICK_PAPER'],
    ['Решение на ТЕЛК', 'SICK_PAPER'],
    ['sick-note-2027.jpg', 'SICK_PAPER'],
    ['sick leave Ivanov', 'SICK_PAPER'],
    ['Медицинско свидетелство.pdf', 'SICK_PAPER'],
    [`log_${EGN.slice(0, 6)}_${EGN.slice(6)}.pdf`, 'PERSONAL_NUMBER'],
])('refuses %s', (text, kind) => expect(privateTextIn([null, text])).toBe(kind));

it.each(['Договор със служба по трудова медицина.pdf', 'Договор с болнично заведение', 'болнични_заведения.xlsx', 'Sick leave policy.pdf', 'Оценка на риска 2027', 'Книга за инструктаж, стр. 4', 'telkom-contract.pdf', 'Фактура 0000001234'])('takes %s', (text) =>
    expect(privateTextIn([text, undefined])).toBeNull(),
);
