/** The sections of a declaration's page, named by `?tab=` (Inflect Business P24). */
export const DECLARATION_TABS = ['overview', 'records', 'columns', 'filing', 'payments'] as const;
export type DeclarationTab = (typeof DECLARATION_TABS)[number];

export function declarationTabOf(raw: string | null | undefined): DeclarationTab {
    return DECLARATION_TABS.find((tab) => tab === raw) ?? 'overview';
}
