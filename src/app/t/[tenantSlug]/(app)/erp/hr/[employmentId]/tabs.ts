/** The sections of an employment's page, named by `?tab=` (Inflect Business P22). */
export const EMPLOYMENT_TABS = ['overview', 'contracts', 'register', 'pay', 'leave', 'steps'] as const;
export type EmploymentTab = (typeof EMPLOYMENT_TABS)[number];

export function employmentTabOf(raw: string | null | undefined): EmploymentTab {
    return EMPLOYMENT_TABS.find((tab) => tab === raw) ?? 'overview';
}
