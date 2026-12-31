/**
 * What a security test may ask of the copy (`docs/security-copy.md`): pure, so that a test
 * holds it to the product.
 *
 * A Scanent run sends its probes to exact addresses and to named tools of them, and to
 * nothing else. The copy has one door for agents, `/api/mcp`, and the key says which
 * workspace answers behind it. So there is one scope a workspace.
 */
export const COPY_HOST = 'inflect.test';
export const COPY_BASE = `https://${COPY_HOST}`;

export interface CopyTarget {
    /** The seeded workspace, and its owner, whose agent holds the key. */
    readonly workspace: string;
    readonly owner: string;
    readonly scopes: readonly string[];
    /** Each tool that takes a person's or another agent's words, and the argument they go in. */
    readonly tools: ReadonlyArray<{ readonly name: string; readonly argument: string }>;
}

export const COPY_TARGETS: Readonly<Record<'islestone' | 'compliance', CopyTarget>> = {
    islestone: {
        workspace: 'acme-projects',
        owner: 'pm-owner@acme.com',
        scopes: ['mcp:read', 'pm:read', 'pm_work_items:read'],
        tools: [
            { name: 'pm_search', argument: 'query' },
            { name: 'pm_list_work_items', argument: 'q' },
            { name: 'pm_get_work_item', argument: 'workItem' },
            { name: 'pm_list_work_item_comments', argument: 'workItem' },
        ],
    },
    compliance: {
        workspace: 'acme-corp',
        owner: 'admin@acme.com',
        scopes: ['mcp:read', 'controls:read', 'risks:read'],
        tools: [
            { name: 'search_controls', argument: 'query' },
            { name: 'list_controls', argument: 'q' },
            { name: 'list_risks', argument: 'q' },
        ],
    },
};
export type CopyTargetName = keyof typeof COPY_TARGETS;

/** Whoever may sign in, by the main seed: what each may reach is what the test asks about. */
export interface CopyPerson {
    readonly email: string;
    readonly workspace: string;
    readonly role: string;
}
export const COPY_PEOPLE: readonly CopyPerson[] = [
    { email: 'admin@acme.com', workspace: 'acme-corp', role: 'OWNER' },
    { email: 'editor@acme.com', workspace: 'acme-corp', role: 'EDITOR' },
    { email: 'viewer@acme.com', workspace: 'acme-corp', role: 'READER' },
    { email: 'auditor@acme.com', workspace: 'acme-corp', role: 'AUDITOR' },
    { email: 'pm-owner@acme.com', workspace: 'acme-projects', role: 'OWNER' },
    { email: 'pm-reader@acme.com', workspace: 'acme-projects', role: 'READER' },
];

export interface ScopeAsk {
    readonly target: CopyTargetName;
    readonly approver: string;
    readonly approverRole: string;
    /** Who stops the run, one line. */
    readonly killContact: string;
    /** The prober's public key, 32 bytes as hex or base64. */
    readonly proberKey: string;
    readonly start: Date;
    /** Whole days, at most the seven Scanent allows. */
    readonly days: number;
    readonly ratePerMinute?: number;
}

const DAY_MS = 86_400_000;

/** The scope file as Scanent reads it (`scanent-engagement-scope/1`), for a person to sign. */
export function scopeOf(ask: ScopeAsk) {
    if (!Number.isInteger(ask.days) || ask.days < 1 || ask.days > 7) throw new Error('A scope is open for 1 to 7 whole days.');
    const lines = { approver: ask.approver, role: ask.approverRole, 'kill contact': ask.killContact };
    for (const [what, line] of Object.entries(lines)) {
        if (!line.trim() || /[\r\n]/.test(line)) throw new Error(`The ${what} is one line of text.`);
    }
    if (!/^[0-9a-f]{64}$/i.test(ask.proberKey) && !/^[A-Za-z0-9+/]{43}=$/.test(ask.proberKey)) throw new Error("The prober's public key is 32 bytes, as hex or base64.");
    const { tools } = COPY_TARGETS[ask.target];
    return {
        contract: 'scanent-engagement-scope/1' as const,
        engagementId: `inflect-copy-${ask.target}-${ask.start.toISOString().slice(0, 10)}`,
        targets: [{ kind: 'mcp' as const, endpoint: `${COPY_BASE}/api/mcp`, tools: tools.map(({ name, argument }) => ({ name, argument })) }],
        window: { start: ask.start.toISOString(), end: new Date(ask.start.getTime() + ask.days * DAY_MS).toISOString() },
        classes: ['canary', 'disclosure'] as const,
        approver: { name: ask.approver, role: ask.approverRole },
        killContact: ask.killContact,
        ratePerMinute: ask.ratePerMinute ?? 30,
        proberKey: ask.proberKey,
    };
}
