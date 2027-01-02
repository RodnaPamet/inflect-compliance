/**
 * The file layouts Inflect writes, each pinned to the authority's own document
 * (Inflect Business P32). Client-safe.
 *
 * A layout is used only as it was published: the stored schema's bytes, or the
 * digest of the field table read from the document, must be the ones below, or
 * nothing is exported. A layout typed from memory passes every test its author
 * writes, so a new or changed one starts from a newly downloaded document.
 *
 * `acceptedBy` is the authority's own program or service taking a file of this
 * layout. Nobody has shown that for any of them yet, so every file is for
 * checking there first. It is set from the checker's report, in review, never
 * because our own check passed.
 */
export const SCHEMA_LAYOUT_CODES = ['NOI_ANNEX_9', 'NOI_ANNEX_10', 'NAP_EMPLOYMENT_RECORD', 'NAP_ART_73_6'] as const;
export type SchemaLayoutCode = (typeof SCHEMA_LAYOUT_CODES)[number];
export const TABLE_LAYOUT_CODES = ['NAP_D1', 'NAP_D6'] as const;
export type TableLayoutCode = (typeof TABLE_LAYOUT_CODES)[number];
export const OFFICIAL_LAYOUT_CODES = [...SCHEMA_LAYOUT_CODES, ...TABLE_LAYOUT_CODES] as const;
export type OfficialLayoutCode = (typeof OFFICIAL_LAYOUT_CODES)[number];

export interface LayoutAcceptance {
    readonly program: string;
    readonly version: string;
    readonly on: string;
    readonly reportSha256: string;
}

export interface LayoutPin {
    readonly code: OfficialLayoutCode;
    readonly authority: 'NOI' | 'NAP';
    /** The document the layout was read from, and where it was published. */
    readonly document: string;
    readonly source: string;
    readonly fetchedOn: string;
    /** SHA-256 of the published bytes: the schema's, or the document's a table was read from. */
    readonly sha256: string;
    /** SHA-256 of the field table as it stands in the code; null for a schema. */
    readonly tableSha256: string | null;
    /** The first day or month a file of this layout is about. */
    readonly appliesFrom: string;
    readonly encoding: 'utf-8' | 'windows-1251';
    readonly acceptedBy: LayoutAcceptance | null;
}

const NOI = 'https://www.noi.bg/wp-content/uploads/';
const NAP = 'https://nra.web.egov.bg/upload/';
const common = { fetchedOn: '2027-01-02', acceptedBy: null } as const;

export const LAYOUT_PINS: { readonly [C in OfficialLayoutCode]: LayoutPin & { readonly code: C } } = {
    NOI_ANNEX_9: {
        ...common, code: 'NOI_ANNEX_9', authority: 'NOI', document: 'Schemas_082022.zip / Pril9.xsd', source: `${NOI}Schemas_082022.zip`,
        sha256: '0bdd7b4c850fb576a634046b6851119ac35abbe2b6f028d32afbef76b0e87243', tableSha256: null, appliesFrom: '2019-06-28', encoding: 'utf-8',
    },
    NOI_ANNEX_10: {
        ...common, code: 'NOI_ANNEX_10', authority: 'NOI', document: 'Schemas_082022.zip / Pril10.xsd', source: `${NOI}Schemas_082022.zip`,
        sha256: '1755d86eaf71e9e22dca1be2b5a77f547d2469f2638b1d010aede87acee56298', tableSha256: null, appliesFrom: '2022-08-04', encoding: 'utf-8',
    },
    NAP_EMPLOYMENT_RECORD: {
        ...common, code: 'NAP_EMPLOYMENT_RECORD', authority: 'NAP', document: 'etz_employ_restrict.xsd (order З-ЦУ-30-1072 of 22.06.2026)',
        source: `${NAP}1584/bdadce51a49a97e046a065f927a001304766a6ea/etz_employ_restrict.xsd`,
        sha256: '2e3a74621be01f909d14535bd3039c34f4940a64d998a132e829019e885f4c80', tableSha256: null, appliesFrom: '2026-06-22', encoding: 'windows-1251',
    },
    NAP_ART_73_6: {
        ...common, code: 'NAP_ART_73_6', authority: 'NAP', document: 'dec73_6_publish.xsd (orders З-ЦУ-15 of 03.01.2024 and З-ЦУ-2625 of 18.12.2024)',
        source: `${NAP}1597/18f0cde135149595e76ea4ab32bea7979313f753/dec73_6_publish.xsd`,
        sha256: 'f810062f9f6cd0dbdd0db8bd8e873f89b350271776f2eb9357e73eb802b05c32', tableSha256: null, appliesFrom: '2024-01-01', encoding: 'windows-1251',
    },
    NAP_D1: {
        ...common, code: 'NAP_D1', authority: 'NAP', document: 'Файлов_формат_Д1_2021.docx',
        source: `${NAP}1612/614dfdf50d667421a7bae781fd4ea6d6ad581e6f/%D0%A4%D0%B0%D0%B9%D0%BB%D0%BE%D0%B2_%D1%84%D0%BE%D1%80%D0%BC%D0%B0%D1%82_%D0%941_2021.docx`,
        sha256: 'bace2a88269fd7a5683e704ca2e25bc4f47b1ef8e44e235a990cb34821e00732',
        tableSha256: '56a59ff98c10e5f0d6fc89164a906bd864f0a3a75a7227ff53c01e58aeb552fa', appliesFrom: '2021-01', encoding: 'windows-1251',
    },
    NAP_D6: {
        ...common, code: 'NAP_D6', authority: 'NAP', document: 'file_3906.doc (order ЗЦУ-8 of 02.01.2013)',
        source: `${NAP}1618/2b8802512fb81fd237420fc80c93ede8a872b839/file_3906.doc`,
        sha256: '4152751fe9c27f37ad3c2d70d09b54e18b66caf0a29722e92a7d2c0fa1e179cb',
        tableSha256: '1a6207d8687105660e2773e464108dd8bdd0c63394b76b8d15b65f714a55d238', appliesFrom: '2013-01', encoding: 'windows-1251',
    },
};
