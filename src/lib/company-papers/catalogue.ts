/**
 * The papers a company with employees in Bulgaria keeps about its workplace,
 * its personal data and its yearly checks (Inflect Business P38): the STARTER
 * LIST, and nothing else. Each paper becomes an ordinary Task of the workspace
 * (`usecases/company-papers.ts`); there is no record type of its own.
 *
 * ═══ WHAT THE LIST IS NOT ═══
 *
 * It is not advice, and no lawyer has read it (`COMPANY_PAPERS_REVIEW`). It
 * says which act names the paper, where that act was read and when, and how
 * sure the reading is. A finished task is a record of what somebody did, never
 * proof that the law is met, and no text built from here may say it is
 * (`tests/unit/company-papers/wording.test.ts`).
 *
 * Deadlines owed to an authority (НАП, НОИ, НСИ, the registers) are not here:
 * ERP's filing calendar owns those.
 *
 * The words are in `messages/<locale>.json` under `companyPapers.papers.<key>`.
 * A change to a paper, a source or a period raises `COMPANY_PAPERS_VERSION`:
 * each task records the version it was written from.
 *
 * Pure and client-safe.
 */

export const COMPANY_PAPERS_VERSION = 'BG/2027.1' as const;

/** Nobody qualified has checked the list yet. Only a lawyer's recorded answer changes this. */
export const COMPANY_PAPERS_REVIEW = 'NOT_REVIEWED' as const;

export const PAPER_GROUPS = ['WORKPLACE', 'PRIVACY', 'YEARLY'] as const;
export type PaperGroup = (typeof PAPER_GROUPS)[number];

/**
 * How a source was read.
 *   LAW        in the act's own text, in a copy a state body publishes
 *   SECONDARY  somewhere else, so it still has to be checked against the act
 */
export type SourceGrade = 'LAW' | 'SECONDARY';

export interface PaperSource {
    /** The act and article, in the language it is written in. */
    readonly act: string;
    readonly url: string;
    readonly grade: SourceGrade;
    /** The last State Gazette issue the copy includes, where it says so. */
    readonly edition: string | null;
    /** The day it was read, `YYYY-MM-DD`. */
    readonly readOn: string;
}

export interface CompanyPaper {
    readonly key: string;
    readonly group: PaperGroup;
    /** Months from the day it was last done to the day it is due again. */
    readonly renewMonths: number;
    /** Who set that period: the act, or this list (a suggestion a company may change). */
    readonly renewBasis: 'LAW' | 'SUGGESTED';
    /** Days from setting up the list to the first due date. This list's own suggestion. */
    readonly firstDueDays: number;
    /** The paper is asked only from this many people on. */
    readonly fromPeople?: number;
    readonly sources: readonly PaperSource[];
}

const LAW_COPIES = {
    safety: {
        url: 'https://www.mlsp.government.bg/uploads/37/politiki/trud/zakonodatelstvo/2024/zzbut24.pdf',
        edition: 'ДВ 27/2024',
        readOn: '2027-01-01',
    },
    labour: { url: 'https://www.noi.bg/wp-content/uploads/KT-2.pdf', edition: 'ДВ 69/2026', readOn: '2026-12-30' },
    gdpr: {
        url: 'https://www.registryagency.bg/media/filer_public/2026/08/01/reglament_es_2016_679_na_evropeiskiia_parlament_i_na_sveta_ot_27_april_2016_godina_otnosno_zashchitata_na_fizicheskite_litsa_vv_vrzka_s_obrabotvaneto_na_lichni_danni_i_otnosno_svobodnoto_dvizhenie_na_takiva_danni.pdf',
        edition: null,
        readOn: '2026-12-30',
    },
    personalData: {
        url: 'https://www.registryagency.bg/media/filer_public/2026/08/01/zakon_za_zashchita_na_lichnite_danni.pdf',
        edition: 'ДВ 69/2026',
        readOn: '2026-12-30',
    },
    owners: { url: 'https://www.registryagency.bg/media/filer_public/2026/01/08/zmip.pdf', edition: 'ДВ 54/2025', readOn: '2026-12-30' },
} as const;

const inLaw = (copy: keyof typeof LAW_COPIES, act: string): PaperSource => ({ act, grade: 'LAW', ...LAW_COPIES[copy] });

export const COMPANY_PAPERS = [
    {
        key: 'riskAssessment',
        group: 'WORKPLACE',
        renewMonths: 12,
        renewBasis: 'SUGGESTED',
        firstDueDays: 30,
        sources: [
            inLaw('safety', 'Закон за здравословни и безопасни условия на труд, чл. 16 ал. 1 т. 1'),
            {
                act: 'Наредба № 5 от 1999 г. за оценка на риска, чл. 11',
                url: 'https://www.mlsp.government.bg/uploads/37/politiki/trud/zakonodatelstvo/n5or.pdf',
                grade: 'LAW',
                edition: 'ДВ 100/2020',
                readOn: '2027-01-01',
            },
        ],
    },
    {
        key: 'safetyInstruction',
        group: 'WORKPLACE',
        renewMonths: 12,
        renewBasis: 'LAW',
        firstDueDays: 14,
        sources: [
            inLaw('safety', 'Закон за здравословни и безопасни условия на труд, чл. 26'),
            {
                act: 'Наредба № РД-07-2 от 2009 г., чл. 11б и чл. 14',
                url: 'https://kik-info.com/normativna-baza/naredbi/rd-07-2/',
                grade: 'SECONDARY',
                edition: 'ДВ 54/2024',
                readOn: '2027-01-01',
            },
        ],
    },
    {
        key: 'safetyOfficer',
        group: 'WORKPLACE',
        renewMonths: 12,
        renewBasis: 'SUGGESTED',
        firstDueDays: 14,
        sources: [inLaw('safety', 'Закон за здравословни и безопасни условия на труд, чл. 24')],
    },
    {
        key: 'occupationalHealth',
        group: 'WORKPLACE',
        renewMonths: 12,
        renewBasis: 'SUGGESTED',
        firstDueDays: 30,
        sources: [inLaw('safety', 'Закон за здравословни и безопасни условия на труд, чл. 25')],
    },
    {
        key: 'workingConditionsGroup',
        group: 'WORKPLACE',
        renewMonths: 12,
        renewBasis: 'SUGGESTED',
        firstDueDays: 30,
        fromPeople: 5,
        sources: [inLaw('safety', 'Закон за здравословни и безопасни условия на труд, чл. 27 и чл. 28')],
    },
    {
        key: 'workRules',
        group: 'WORKPLACE',
        renewMonths: 12,
        renewBasis: 'SUGGESTED',
        firstDueDays: 30,
        sources: [inLaw('labour', 'Кодекс на труда, чл. 181 ал. 1, чл. 127')],
    },
    {
        key: 'remoteWorkers',
        group: 'WORKPLACE',
        renewMonths: 12,
        renewBasis: 'SUGGESTED',
        firstDueDays: 30,
        sources: [inLaw('labour', 'Кодекс на труда, чл. 107з ал. 10')],
    },
    {
        key: 'processingRecord',
        group: 'PRIVACY',
        renewMonths: 12,
        renewBasis: 'SUGGESTED',
        firstDueDays: 45,
        sources: [inLaw('gdpr', 'Регламент (ЕС) 2016/679, чл. 30 т. 1 и т. 5')],
    },
    {
        key: 'privacyNotices',
        group: 'PRIVACY',
        renewMonths: 12,
        renewBasis: 'SUGGESTED',
        firstDueDays: 45,
        sources: [inLaw('gdpr', 'Регламент (ЕС) 2016/679, чл. 13')],
    },
    {
        key: 'processorContracts',
        group: 'PRIVACY',
        renewMonths: 12,
        renewBasis: 'SUGGESTED',
        firstDueDays: 60,
        sources: [inLaw('gdpr', 'Регламент (ЕС) 2016/679, чл. 28 т. 3')],
    },
    {
        key: 'processorDuties',
        group: 'PRIVACY',
        renewMonths: 12,
        renewBasis: 'SUGGESTED',
        firstDueDays: 60,
        sources: [inLaw('gdpr', 'Регламент (ЕС) 2016/679, чл. 30 т. 2 и чл. 28 т. 3')],
    },
    {
        key: 'attendanceRules',
        group: 'PRIVACY',
        renewMonths: 12,
        renewBasis: 'SUGGESTED',
        firstDueDays: 45,
        sources: [inLaw('personalData', 'Закон за защита на личните данни, чл. 25и')],
    },
    {
        key: 'personalNumberLogin',
        group: 'PRIVACY',
        renewMonths: 12,
        renewBasis: 'SUGGESTED',
        firstDueDays: 30,
        sources: [inLaw('personalData', 'Закон за защита на личните данни, чл. 25ж ал. 2')],
    },
    {
        key: 'applicantsData',
        group: 'PRIVACY',
        renewMonths: 6,
        renewBasis: 'LAW',
        firstDueDays: 30,
        sources: [inLaw('personalData', 'Закон за защита на личните данни, чл. 25к')],
    },
    {
        key: 'beneficialOwners',
        group: 'YEARLY',
        renewMonths: 12,
        renewBasis: 'SUGGESTED',
        firstDueDays: 60,
        sources: [inLaw('owners', 'Закон за мерките срещу изпирането на пари, чл. 61 ал. 1 и чл. 63 ал. 6')],
    },
    {
        key: 'marketingRefusals',
        group: 'YEARLY',
        renewMonths: 12,
        renewBasis: 'SUGGESTED',
        firstDueDays: 60,
        sources: [
            {
                act: 'Закон за електронната търговия, чл. 6 ал. 4',
                url: 'https://kzp.bg/bg/proverka-na-e-adres',
                grade: 'LAW',
                edition: 'ДВ 55/2026',
                readOn: '2026-12-30',
            },
            {
                act: 'Закон за електронните съобщения, чл. 261',
                url: 'https://alhathaway.net/2026/11/24/cold-calling-freelancers-consent-c-528-25/',
                grade: 'SECONDARY',
                edition: null,
                readOn: '2027-01-01',
            },
        ],
    },
    {
        key: 'whistleblowing',
        group: 'YEARLY',
        renewMonths: 12,
        renewBasis: 'SUGGESTED',
        firstDueDays: 30,
        fromPeople: 50,
        sources: [
            {
                act: 'Закон за защита на лицата, подаващи сигнали, чл. 12 ал. 1 т. 2',
                url: 'https://dv.parliament.bg/DVWeb/showMaterialDV.jsp?idMat=185482',
                grade: 'LAW',
                edition: 'ДВ 11/2023',
                readOn: '2026-12-30',
            },
        ],
    },
] as const satisfies readonly CompanyPaper[];

export type CompanyPaperKey = (typeof COMPANY_PAPERS)[number]['key'];

export const COMPANY_PAPER_KEYS = COMPANY_PAPERS.map((p) => p.key) as readonly CompanyPaperKey[];

const BY_KEY: ReadonlyMap<string, CompanyPaper> = new Map(COMPANY_PAPERS.map((p) => [p.key, p]));

/** The paper of this key, or null when this build's list has none. */
export function companyPaper(key: string): (CompanyPaper & { key: CompanyPaperKey }) | null {
    return (BY_KEY.get(key) as (CompanyPaper & { key: CompanyPaperKey }) | undefined) ?? null;
}
