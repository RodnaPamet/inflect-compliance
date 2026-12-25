/**
 * SIXTY REQUESTS, LABELLED (roadmap 7.2a): what "Similar" on an intake request
 * is measured on. Made up, half in English and half in Bulgarian, as people
 * write to an office that keeps software, buildings and orders going.
 *
 * `about` names what a request asks for. Two requests are similar when it is the
 * same: a person who triages would merge one into the other. Null stands alone.
 *
 * WRITTEN TO BE HARD, and before the comparison was: so a number measured here
 * is not a promise about a workspace, only something a change can be held to.
 *
 *   - Some of the same are nearly word for word, some share two or three words,
 *     and some share none ("cannot sign in" and "says my password is wrong"),
 *     which no comparison of words can find.
 *   - One request came in both languages. Words cannot find that either.
 *   - Those that stand alone speak of the same things as the others: another
 *     fault of the same printer, another wish about invoices.
 *   - Greetings, signatures and "please" are in them, as they are in real ones.
 *
 * Changing a text or a label moves the measured numbers: measure again
 * (`tests/integration/pm-intake-similar-measured.test.ts` prints them) and say so.
 */
export interface LabelledRequest {
    readonly lang: 'en' | 'bg';
    readonly about: string | null;
    readonly title: string;
    readonly body: string | null;
}

const en = (about: string | null, title: string, body: string | null = null): LabelledRequest => ({ lang: 'en', about, title, body });
const bg = (about: string | null, title: string, body: string | null = null): LabelledRequest => ({ lang: 'bg', about, title, body });

export const LABELLED_REQUESTS: readonly LabelledRequest[] = [
    // ── English ──
    en('invoice-blank', 'Invoice PDF opens empty', 'Hello,\nwhen I open the PDF of an invoice from last week, all pages are blank. Other files open fine.\n\nKind regards,\nMartha'),
    en('invoice-blank', 'Blank pages in the invoice PDF', 'Two of our customers called because the invoice they got by email is a blank PDF.'),
    en('invoice-blank', 'Customers receive empty invoices', 'The attached document has the right number of pages but nothing on them. It started on Monday.'),
    en('reset-email', 'Password reset email never arrives', 'I asked for a new password three times since this morning and got no email. I also looked in spam.'),
    en('reset-email', 'No email after "forgot password"', 'Hi, I press the forgot password link and it says an email was sent, but nothing arrives. Please help.'),
    en('reset-email', 'Reset link for my password is not coming', null),
    en('sign-in', 'Cannot sign in since the update', 'After the update on Sunday I am thrown back to the start page every time.'),
    en('sign-in', 'Says my credentials are wrong although they are right', 'Nobody on our team gets into the system today.'),
    en('excel-columns', 'Export to Excel leaves out the last column', 'The Excel file of the orders list ends before the "Delivered" column.'),
    en('excel-columns', 'Missing column in the Excel export of orders', 'We need the delivery date, it is on the screen but not in the exported file.'),
    en('room-double', 'Meeting room was booked twice', 'Today two teams stood in front of the large meeting room at 10:00, both with a booking.'),
    en('room-double', 'Double booking of the large meeting room', 'The calendar let two people book the same room for the same hour.'),
    en('vpn-drops', 'VPN disconnects every few minutes', 'When I work from home the VPN connection drops and I have to connect again.'),
    en('vpn-drops', 'VPN connection keeps dropping at home', 'Since the new router. About every ten minutes.\n\nSent from my phone'),
    en('dark-mode', 'Dark mode, please', 'My eyes hurt in the evening. A dark theme would help.'),
    en('dark-mode', 'Add a dark theme', null),
    en('heating', 'It is freezing in the workshop', 'The heating in the workshop has not worked since Friday. We work in coats.'),
    en('heating', 'Workshop heating broken again', 'The radiators are cold. Urgent please.'),
    en('lift', 'The lift is stuck between the second and the third floor', 'Nobody is inside. The display shows an error.'),
    en(null, 'Put our VAT number on the invoice', 'Our accountant refuses invoices without the VAT number of the customer. Please add it to the PDF.'),
    en(null, 'Password rules are too strict', 'Twelve characters with a symbol is too much for a till that is used all day.'),
    en(null, 'Import from Excel skips rows with a comma', 'If a name has a comma in it, the row is missing after the import.'),
    en(null, 'Projector in the large meeting room does not turn on', 'We tried another cable. The meeting is tomorrow at 9.'),
    en(null, 'VPN access for a contractor', 'Please give Peter from the design agency access to the VPN until the end of March.'),
    en(null, 'Workshop door does not close', 'The door to the yard stays open and the wind blows in.'),
    en(null, 'New laptop for a colleague who starts in January', 'Same model as the last one, please.'),
    en(null, 'Change the delivery address of order 4417', 'The goods should go to our second shop instead.'),
    en(null, 'Stop sending me the newsletter', 'I have unsubscribed twice and it still comes every week.'),
    en(null, 'Price list for next year', 'Could you please send us the new price list? We plan our orders now.'),
    en(null, 'Orders list is slow in the evening', 'It takes almost a minute to open the list of orders after six o’clock.'),
    // ── Bulgarian ──
    bg('lift', 'Асансьорът заседна между втория и третия етаж', 'Вътре няма никого. На дисплея пише грешка.'),
    bg('printer-streaks', 'Принтерът на втория етаж печата с черни линии', 'Здравейте,\nот вчера всяка страница излиза с черни линии отстрани.\n\nПоздрави,\nИван'),
    bg('printer-streaks', 'Черни линии по страниците от принтера', 'Принтерът до счетоводството цапа листовете. Моля да се почисти или смени барабанът.'),
    bg('printer-streaks', 'Лошо качество на печата', 'Документите излизат на ивици и не можем да ги дадем на клиент.'),
    bg('order-status', 'Клиентите не получават имейл, когато поръчката е изпратена', 'Няколко души звъняха да питат къде им е поръчката. Преди идваше имейл.'),
    bg('order-status', 'Не идва имейл за изпратена поръчка', 'Поръчката ми е изпратена, но не получих имейл с номера на пратката.'),
    bg('order-status', 'Липсва известие при изпращане', null),
    bg('wrong-total', 'Грешна сума в офертата при отстъпка', 'Като въведа отстъпка 10%, общата сума в офертата не се променя.'),
    bg('wrong-total', 'Отстъпката не се приспада от сумата на офертата', 'Офертата показва отстъпката на отделен ред, но крайната сума е без нея.'),
    bg('wifi', 'Няма безжичен интернет в склада', 'В склада телефоните губят мрежата и не можем да сканираме стоката.'),
    bg('wifi', 'Слаб Wi-Fi в склада', 'Скенерите в склада постоянно губят връзка с мрежата.'),
    bg('parking', 'Бариерата на паркинга не се вдига', 'Картата ми светва зелено, но бариерата на паркинга остава долу.'),
    bg('parking', 'Не мога да вляза в паркинга с картата си', 'Тази сутрин бариерата не се вдигна и оставих колата на улицата.'),
    bg('search-names', 'Търсенето не намира клиенти на кирилица', 'Ако напиша името на клиента на кирилица, няма резултати. На латиница работи.'),
    bg('search-names', 'Да може да се търси клиент и на кирилица', 'В момента търсенето намира само имена на латиница.'),
    bg('invoice-copy', 'Искам копие от фактура', 'Моля, изпратете ми копие от фактурата за ноември. Загубих си оригинала.'),
    bg('invoice-copy', 'Моля за дубликат на ноемврийската фактура', 'Счетоводителят ни я иска до петък.'),
    bg('phone-forward', 'Пренасочване на телефона по време на отпуска', 'Моля обажданията до мен да отиват при Мария от 5 до 16 януари.'),
    bg('phone-forward', 'Обажданията ми да се пренасочат към колега', 'В отпуска съм две седмици през януари.'),
    bg(null, 'Принтерът на втория етаж няма тонер', 'Свърши черният тонер. Имаме ли резервен?'),
    bg(null, 'Смяна на адреса във фактурите', 'Фирмата ни се премести. Моля новият адрес да излиза във всяка фактура.'),
    bg(null, 'Валутата в офертата да е евро', 'От януари всички оферти трябва да са в евро.'),
    bg(null, 'Нов рафт в склада', 'Трябва ни още един рафт за тежката стока до вратата на склада.'),
    bg(null, 'Карта за паркинга за нов колега', 'Колегата започва на 11 януари и ще идва с кола.'),
    bg(null, 'Имейл подписът да е с новото лого', 'Моля всички имейли на фирмата да излизат с новото лого.'),
    bg(null, 'Климатикът в залата капе', 'Под климатика в голямата зала има вода всяка сутрин.'),
    bg(null, 'Как да добавя нов клиент?', 'Нова съм и не намирам бутона. Има ли инструкция?'),
    bg(null, 'Поръчка от сайта не може да се плати с карта', 'Картата ми е наред, но плащането на поръчката спира на последната стъпка.'),
    bg(null, 'Отчет за продажбите по месеци', 'Може ли отчетът да показва и миналата година до тази?'),
    bg(null, 'Обучение за новата система', 'Кога ще има обучение за колегите от магазините?'),
];
