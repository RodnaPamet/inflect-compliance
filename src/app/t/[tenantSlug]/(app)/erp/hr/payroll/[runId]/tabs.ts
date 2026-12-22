/** The tabs of a pay run (Inflect Business P23). */
export const PAY_RUN_TABS = ['overview', 'people', 'changes', 'checks', 'payment'] as const;
export type PayRunTab = (typeof PAY_RUN_TABS)[number];

export const payRunTabOf = (raw: string | null): PayRunTab => PAY_RUN_TABS.find((tab) => tab === raw) ?? 'overview';
