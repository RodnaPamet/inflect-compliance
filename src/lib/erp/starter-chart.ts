/**
 * A starting chart of accounts for a services company, under the codes of НАП's
 * own list (`saft/codes-accounts.ts`), with the statement line each feeds.
 * Client-safe. Data, not an opinion: the company's accountant adds, renames
 * and closes accounts as in any other chart.
 */
import type { ErpAccountNatureValue, ErpControlKindValue } from './ledger';

export interface StarterAccount {
    readonly code: string;
    readonly label: string;
    readonly nature: ErpAccountNatureValue;
    readonly controlKind: ErpControlKindValue;
    readonly statementLine: string | null;
}

const debit = (code: string, label: string, statementLine: string | null, controlKind: ErpControlKindValue = 'NONE'): StarterAccount =>
    ({ code, label, nature: 'DEBIT', controlKind, statementLine });
const credit = (code: string, label: string, statementLine: string | null, controlKind: ErpControlKindValue = 'NONE'): StarterAccount =>
    ({ code, label, nature: 'CREDIT', controlKind, statementLine });

export const ERP_STARTER_CHART: readonly StarterAccount[] = [
    credit('101', 'Основен капитал, изискващ регистрация', 'BS.C.I'),
    credit('117', 'Резерви, формирани от печалбата', 'BS.C.IV'),
    debit('121', 'Непокрита загуба от минали години', 'BS.C.V'),
    credit('122', 'Неразпределена печалба от минали години', 'BS.C.V'),
    credit('123', 'Печалби и загуби от текущата година', 'BS.C.VI'),
    credit('151', 'Получени краткосрочни заеми', 'BS.E.2'),
    credit('152', 'Получени дългосрочни заеми', 'BS.E.2'),
    debit('205', 'Машини и оборудване', 'BS.A.II.2'),
    debit('207', 'Офис обзавеждане', 'BS.A.II.3'),
    debit('209', 'Други дълготрайни материални активи', 'BS.A.II.3'),
    debit('212', 'Програмни продукти', 'BS.A.I.2'),
    credit('241', 'Амортизация на дълготрайни материални активи', 'BS.A.II.3'),
    credit('242', 'Амортизация на дълготрайни нематериални активи', 'BS.A.I.2'),
    credit('401', 'Задължения към доставчици', 'BS.E.4', 'PAYABLE'),
    debit('402', 'Вземания от доставчици по аванси', 'BS.B.II.4'),
    debit('411', 'Вземания от клиенти', 'BS.B.II.1', 'RECEIVABLE'),
    credit('412', 'Задължения към клиенти по аванси', 'BS.E.3'),
    credit('421', 'Задължения към персонал', 'BS.E.8.1'),
    debit('422', 'Разчети с подотчетни лица', 'BS.B.II.4'),
    credit('452', 'Разчети за корпоративен данък', 'BS.E.8.3'),
    debit('4531', 'Начислен данък върху добавената стойност за покупките', 'BS.B.II.4', 'VAT'),
    credit('4532', 'Начислен данък върху добавената стойност за продажбите', 'BS.E.8.3', 'VAT'),
    debit('4538', 'Данък върху добавената стойност за възстановяване', 'BS.B.II.4'),
    credit('4539', 'Данък върху добавената стойност за внасяне', 'BS.E.8.3'),
    credit('454', 'Разчети за данъци върху доходи на физически лица', 'BS.E.8.3'),
    credit('459', 'Други данъчни разчети с бюджета', 'BS.E.8.3'),
    credit('461', 'Разчети за задължително социално осигуряване', 'BS.E.8.2'),
    credit('463', 'Разчети за здравно осигуряване', 'BS.E.8.2'),
    credit('493', 'Разчети със собственици', 'BS.E.8.4'),
    debit('498', 'Други дебитори', 'BS.B.II.4'),
    credit('499', 'Други кредитори', 'BS.E.8.4'),
    debit('501', 'Каса в местна валута', 'BS.B.IV.1'),
    debit('503', 'Разплащателна сметка в местна валута', 'BS.B.IV.2', 'BANK'),
    debit('504', 'Разплащателна сметка във валута', 'BS.B.IV.2', 'BANK'),
    debit('601', 'Разходи за материали', 'PL.10'),
    debit('602', 'Разходи за външни услуги', 'PL.11'),
    debit('603', 'Разходи за амортизации', 'PL.14'),
    debit('604', 'Разходи за заплати (възнаграждения)', 'PL.12'),
    debit('605', 'Разходи за осигуровки', 'PL.13'),
    debit('609', 'Други разходи', 'PL.15'),
    debit('621', 'Разходи за лихви', 'PL.16'),
    debit('624', 'Разходи от валутни операции', 'PL.16'),
    debit('629', 'Други финансови разходи', 'PL.16'),
    debit('651', 'Нефинансови разходи за бъдещи периоди', 'BS.X'),
    credit('703', 'Приходи от продажби на услуги', 'PL.1'),
    credit('709', 'Други приходи от дейността', 'PL.4'),
    credit('721', 'Приходи от лихви', 'PL.5'),
    credit('724', 'Приходи от валутни операции', 'PL.5'),
    credit('729', 'Други финансови приходи', 'PL.5'),
    credit('751', 'Нефинансови приходи за бъдещи периоди', 'BS.F'),
];
