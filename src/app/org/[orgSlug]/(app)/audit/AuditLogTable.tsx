'use client';

import { useOrgEdition } from '@/lib/org-context-provider';
import { orgRoleLabel, tenantRoleLabel } from '@/lib/edition/roles';
import { startsWithCiphertext } from '@/lib/security/ciphertext-start';
import type { ModuleOfferId } from '@/lib/billing/module-plans';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ScrollText } from 'lucide-react';

import { ListPageShell } from '@/components/layout/ListPageShell';
import { DataTable, createColumns, TableEmptyState } from '@/components/ui/table';
import { StatusBadge } from '@/components/ui/status-badge';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { Heading } from '@/components/ui/typography';

interface UserRef {
    id: string;
    email: string | null;
    name: string | null;
}

/** Every `OrgAuditAction` the log stores (#4849): the page knew five. */
export const ORG_AUDIT_ACTIONS = [
    'ORG_MEMBER_ADDED',
    'ORG_MEMBER_REMOVED',
    'ORG_MEMBER_ROLE_CHANGED',
    'ORG_ADMIN_PROVISIONED_TO_TENANTS',
    'ORG_ADMIN_DEPROVISIONED_FROM_TENANTS',
    'ORG_INVITE_CREATED',
    'ORG_INVITE_REDEEMED',
    'ORG_INVITE_REVOKED',
    'ORG_THREAT_LEVEL_SET',
    'ORG_MATURITY_RATING_SET',
    'ORG_INITIATIVE_CREATED',
    'ORG_INITIATIVE_STATUS_CHANGED',
    'ORG_AUTHZ_DENIED',
    'ORG_TENANT_DELETED',
    'ORG_AGENT_SWITCHES_CHANGED',
    'ORG_AGENT_TURN_CAPS_CHANGED',
    'ORG_EVAL_NIGHTLY_SWITCHED',
    'ORG_PRODUCT_EDITION_CHANGED',
    'ORG_MODULE_GRANTED',
    'ORG_MODULE_REVOKED',
    'ORG_MODULE_WORKSPACE_OPTED_OUT',
    'ORG_MODULE_WORKSPACE_OPTED_IN',
    'ORG_MODULE_POLICY_EXPLICIT',
    'ORG_REQUEST_FIELDS_CHANGED',
    'ORG_CRM_RULE_TEMPLATE_CHANGED',
    'ORG_MODULE_SUBSCRIPTION_CHANGED',
    'ORG_MODULE_SEAT_CHANGED',
] as const;

export type OrgAuditActionValue = (typeof ORG_AUDIT_ACTIONS)[number];

interface AuditRow {
    id: string;
    occurredAt: string;
    /** A value this build does not know still renders, as "Other event". */
    action: string;
    actorType: string;
    actor: UserRef | null;
    target: UserRef | null;
    detailsJson: unknown;
    /**
     * The invitee of an invite row, resolved by the read from the invite id
     * the row carries (#5950). Optional: a row the read did not resolve, or a
     * fixture that predates the field, has none.
     */
    invitee?: { email: string } | null;
    requestId: string | null;
    entryHash: string;
    previousHash: string | null;
    version: number;
}

interface Props {
    orgSlug: string;
    initialRows: AuditRow[];
    initialNextCursor: string | null;
}

const ACTION_LABEL_KEY: Record<OrgAuditActionValue, string> = {
    ORG_MEMBER_ADDED: 'audit.actionMemberAdded',
    ORG_MEMBER_REMOVED: 'audit.actionMemberRemoved',
    ORG_MEMBER_ROLE_CHANGED: 'audit.actionRoleChanged',
    ORG_ADMIN_PROVISIONED_TO_TENANTS: 'audit.actionProvisioned',
    ORG_ADMIN_DEPROVISIONED_FROM_TENANTS: 'audit.actionDeprovisioned',
    ORG_INVITE_CREATED: 'audit.actionInviteCreated',
    ORG_INVITE_REDEEMED: 'audit.actionInviteRedeemed',
    ORG_INVITE_REVOKED: 'audit.actionInviteRevoked',
    ORG_THREAT_LEVEL_SET: 'audit.actionThreatLevelSet',
    ORG_MATURITY_RATING_SET: 'audit.actionMaturityRated',
    ORG_INITIATIVE_CREATED: 'audit.actionInitiativeCreated',
    ORG_INITIATIVE_STATUS_CHANGED: 'audit.actionInitiativeStatusChanged',
    ORG_AUTHZ_DENIED: 'audit.actionAccessRefused',
    ORG_TENANT_DELETED: 'audit.actionWorkspaceDeleted',
    ORG_AGENT_SWITCHES_CHANGED: 'audit.actionAgentSwitchesChanged',
    ORG_AGENT_TURN_CAPS_CHANGED: 'audit.actionAgentTurnCapsChanged',
    ORG_EVAL_NIGHTLY_SWITCHED: 'audit.actionEvalNightlySwitched',
    ORG_PRODUCT_EDITION_CHANGED: 'audit.actionProductEditionChanged',
    ORG_MODULE_GRANTED: 'audit.actionModuleGranted',
    ORG_MODULE_REVOKED: 'audit.actionModuleRevoked',
    ORG_MODULE_WORKSPACE_OPTED_OUT: 'audit.actionModuleWorkspaceOptedOut',
    ORG_MODULE_WORKSPACE_OPTED_IN: 'audit.actionModuleWorkspaceOptedIn',
    ORG_MODULE_POLICY_EXPLICIT: 'audit.actionModulePolicyExplicit',
    ORG_REQUEST_FIELDS_CHANGED: 'audit.actionRequestFieldsChanged',
    ORG_CRM_RULE_TEMPLATE_CHANGED: 'audit.actionCrmRuleTemplateChanged',
    ORG_MODULE_SUBSCRIPTION_CHANGED: 'audit.actionModuleSubscriptionChanged',
    ORG_MODULE_SEAT_CHANGED: 'audit.actionModuleSeatChanged',
};

type OrgTranslate = ReturnType<typeof useTranslations>;

const ACTION_VARIANT: Record<OrgAuditActionValue, 'success' | 'error' | 'info' | 'warning' | 'neutral'> = {
    ORG_MEMBER_ADDED: 'success',
    ORG_MEMBER_REMOVED: 'error',
    ORG_MEMBER_ROLE_CHANGED: 'warning',
    ORG_ADMIN_PROVISIONED_TO_TENANTS: 'info',
    ORG_ADMIN_DEPROVISIONED_FROM_TENANTS: 'info',
    ORG_INVITE_CREATED: 'info',
    ORG_INVITE_REDEEMED: 'success',
    ORG_INVITE_REVOKED: 'warning',
    ORG_THREAT_LEVEL_SET: 'info',
    ORG_MATURITY_RATING_SET: 'info',
    ORG_INITIATIVE_CREATED: 'success',
    ORG_INITIATIVE_STATUS_CHANGED: 'info',
    ORG_AUTHZ_DENIED: 'error',
    ORG_TENANT_DELETED: 'error',
    ORG_AGENT_SWITCHES_CHANGED: 'warning',
    ORG_AGENT_TURN_CAPS_CHANGED: 'warning',
    ORG_EVAL_NIGHTLY_SWITCHED: 'warning',
    ORG_PRODUCT_EDITION_CHANGED: 'warning',
    ORG_MODULE_GRANTED: 'success',
    ORG_MODULE_REVOKED: 'warning',
    ORG_MODULE_WORKSPACE_OPTED_OUT: 'warning',
    ORG_MODULE_WORKSPACE_OPTED_IN: 'info',
    ORG_MODULE_POLICY_EXPLICIT: 'warning',
    ORG_REQUEST_FIELDS_CHANGED: 'info',
    ORG_CRM_RULE_TEMPLATE_CHANGED: 'info',
    ORG_MODULE_SUBSCRIPTION_CHANGED: 'info',
    ORG_MODULE_SEAT_CHANGED: 'info',
};

function isKnownAction(action: string): action is OrgAuditActionValue {
    return (ORG_AUDIT_ACTIONS as readonly string[]).includes(action);
}

/** Organization roles as words: a stored ORG_ADMIN is "Org admin". */
const ORG_ROLE_LABEL_KEY: Record<string, string> = {
    ORG_OWNER: 'members.roleOrgOwner',
    ORG_ADMIN: 'members.roleOrgAdmin',
    ORG_READER: 'members.roleOrgReader',
};
/** Workspace roles the provisioning fan-out writes. */
const WORKSPACE_ROLE_LABEL_KEY: Record<string, string> = {
    OWNER: 'audit.workspaceRole.OWNER',
    ADMIN: 'audit.workspaceRole.ADMIN',
    AUDITOR: 'audit.workspaceRole.AUDITOR',
};
const THREAT_TIER_KEY: Record<string, string> = {
    GUARDED: 'widgets.tierGuarded',
    LOW: 'widgets.tierLow',
    ELEVATED: 'widgets.tierElevated',
    HIGH: 'widgets.tierHigh',
    SEVERE: 'widgets.tierSevere',
};
const MATURITY_LEVEL_KEY: Record<string, string> = {
    INITIAL: 'widgets.levelInitial',
    REPEATABLE: 'widgets.levelRepeatable',
    DEFINED: 'widgets.levelDefined',
    MANAGED: 'widgets.levelManaged',
    OPTIMIZING: 'widgets.levelOptimizing',
};
const MATURITY_DOMAIN_KEY: Record<string, string> = {
    GOVERN: 'widgets.domainGovern',
    IDENTIFY: 'widgets.domainIdentify',
    PROTECT: 'widgets.domainProtect',
    DETECT: 'widgets.domainDetect',
    RESPOND: 'widgets.domainRespond',
    RECOVER: 'widgets.domainRecover',
};
const INITIATIVE_STATUS_KEY: Record<string, string> = {
    PLANNED: 'widgets.statusPlanned',
    IN_PROGRESS: 'widgets.statusInProgress',
    BLOCKED: 'widgets.statusBlocked',
    COMPLETED: 'widgets.statusCompleted',
    CANCELLED: 'widgets.statusCancelled',
};
const AGENT_SWITCH_LABEL_KEY: Record<string, string> = {
    agentProfiles: 'settings.agentSwitches.agentProfiles.label',
    toolRunner: 'settings.agentSwitches.toolRunner.label',
};
/** The organization's per-turn ceilings (#4594), by the key the audit row stores. */
const TURN_CAP_LABEL_KEY: Record<string, string> = {
    delegationsPerTurn: 'settings.agentSwitches.turnCaps.delegationsPerTurn.label',
    toolCallsPerTurn: 'settings.agentSwitches.turnCaps.toolCallsPerTurn.label',
};

/** The LLM evaluation nightlies (owner decision 2026-11-27), by the key the audit row stores. */
const EVAL_NIGHTLY_LABEL_KEY: Record<string, string> = {
    ragas: 'audit.evalNightly.ragas',
    garak: 'audit.evalNightly.garak',
    inspect: 'audit.evalNightly.inspect',
};

/** The product editions (Infleqt Audit 0b), by the value the audit row stores. */
const PRODUCT_EDITION_LABEL_KEY: Record<string, string> = {
    COMPLIANCE: 'audit.productEditionCompliance',
    AUDIT: 'audit.productEditionAudit',
};
/** The granted modules a module row names (Inflect Business P02.1). */
const GRANTED_MODULE_LABEL_KEY: Record<GrantedModuleId, string> = {
    CRM: 'audit.moduleCrm',
    ERP: 'audit.moduleErp',
    PM: 'audit.modulePm',
};

/**
 * A stored value as words, through `keys`. A value this build has no word for
 * is shown as stored rather than dropped: the log is a record, and a blank
 * would hide what it says.
 */
function word(t: OrgTranslate, keys: Record<string, string>, value: unknown): string {
    const v = typeof value === 'string' ? value : '';
    if (!v) return '—';
    return keys[v] ? t(keys[v]) : v;
}

/**
 * Defensive renderer — strips PII ciphertext envelopes that may leak
 * through if the read-side decryption fails. Same pattern as
 * `user-combobox.tsx::readableField` (PR #82).
 */
function readableField(value: string | null | undefined): string | null {
    const trimmed = value?.trim();
    if (!trimmed) return null;
    if (startsWithCiphertext(trimmed)) return null;
    return trimmed;
}

function userLabel(t: OrgTranslate, u: UserRef | null): string {
    if (!u) return '—';
    const name = readableField(u.name);
    const email = readableField(u.email);
    if (name && email) return `${name} (${email})`;
    if (name) return name;
    if (email) return email;
    return t('audit.userFallback', { id: u.id.slice(0, 8) });
}

function onOff(t: OrgTranslate, value: unknown): string {
    return value === true ? t('audit.switchOn') : value === false ? t('audit.switchOff') : '—';
}

/**
 * Compact, human-readable summary of the row's `detailsJson`, for every
 * action the log stores (#4849). Each action shape carries different fields —
 * the details payload is authoritative; this is just a glance-friendly
 * projection, with stored role, level and status values put into words.
 */
/**
 * How the summary names roles. The page's own words by default; an audit firm
 * passes its own (Partner, Manager, Auditor — Infleqt Audit 1c).
 */
export interface RoleWords {
    org(role: unknown): string;
    workspace(role: unknown): string;
}

function pageRoleWords(t: OrgTranslate): RoleWords {
    return {
        org: (role) => word(t, ORG_ROLE_LABEL_KEY, role),
        workspace: (role) => word(t, WORKSPACE_ROLE_LABEL_KEY, role),
    };
}

export function summarize(t: OrgTranslate, row: AuditRow, roles: RoleWords = pageRoleWords(t)): string {
    const d = row.detailsJson as Record<string, unknown> | null;
    if (!d) return '';
    switch (row.action) {
        case 'ORG_MEMBER_ADDED':
            return t('audit.roleSummary', { role: roles.org(d.role) }) +
                (typeof d.provisionedTenantCount === 'number' && d.provisionedTenantCount > 0
                    ? t('audit.provisionedSuffix', { count: d.provisionedTenantCount })
                    : '');
        case 'ORG_MEMBER_REMOVED':
            return t('audit.wasSummary', { role: roles.org(d.previousRole) }) +
                (typeof d.deprovisionedTenantCount === 'number' && d.deprovisionedTenantCount > 0
                    ? t('audit.deprovisionedSuffix', { count: d.deprovisionedTenantCount })
                    : '');
        case 'ORG_MEMBER_ROLE_CHANGED':
            return `${roles.org(d.previousRole)} → ${roles.org(d.newRole)}`;
        case 'ORG_ADMIN_PROVISIONED_TO_TENANTS':
        case 'ORG_ADMIN_DEPROVISIONED_FROM_TENANTS':
            return typeof d.tenantCount === 'number'
                ? t('audit.tenantCountSummary', {
                      count: d.tenantCount,
                      role: roles.workspace(d.role ?? 'ADMIN'),
                  })
                : '';
        case 'ORG_INVITE_CREATED':
        case 'ORG_INVITE_REVOKED':
            // A row written since #5950 names the invite, never its address:
            // the read resolves the invite while it exists. A row written
            // before keeps the address it holds; the trail is immutable.
            return t('audit.inviteSummary', {
                email:
                    readableField(row.invitee?.email ?? null) ??
                    readableField(typeof d.email === 'string' ? d.email : null) ??
                    '—',
                role: roles.org(d.role),
            });
        case 'ORG_INVITE_REDEEMED':
            return t('audit.joinedAsSummary', { role: roles.org(d.role) });
        case 'ORG_THREAT_LEVEL_SET':
            return t('audit.levelSummary', { level: word(t, THREAT_TIER_KEY, d.level) });
        case 'ORG_MATURITY_RATING_SET':
            return `${word(t, MATURITY_DOMAIN_KEY, d.domain)}: ${word(t, MATURITY_LEVEL_KEY, d.level)}`;
        case 'ORG_INITIATIVE_CREATED':
            return typeof d.title === 'string' ? d.title : '';
        case 'ORG_INITIATIVE_STATUS_CHANGED':
            return `${word(t, INITIATIVE_STATUS_KEY, d.from)} → ${word(t, INITIATIVE_STATUS_KEY, d.to)}`;
        case 'ORG_AUTHZ_DENIED':
            if (d.reason === 'OWNER_MEMBERSHIP_NEEDS_OWNER') return t('audit.deniedOwnerMembership');
            if (d.reason === 'EVALS_SWITCH_NOT_OPERATOR_ORG') return t('audit.deniedEvalsSwitchNotOperator');
            return typeof d.path === 'string'
                ? t('audit.deniedRequestSummary', {
                      role: word(t, ORG_ROLE_LABEL_KEY, d.orgRole),
                      request: `${typeof d.method === 'string' ? d.method : ''} ${d.path}`.trim(),
                  })
                : '';
        case 'ORG_TENANT_DELETED':
            return t('audit.workspaceDeletedSummary', {
                name: typeof d.name === 'string' ? d.name : '—',
                slug: typeof d.slug === 'string' ? d.slug : '—',
                count: typeof d.revokedMemberships === 'number' ? d.revokedMemberships : 0,
            });
        case 'ORG_AGENT_SWITCHES_CHANGED': {
            const changes = (d.changes ?? {}) as Record<string, { before?: unknown; after?: unknown }>;
            return Object.entries(changes)
                .map(([key, c]) => `${word(t, AGENT_SWITCH_LABEL_KEY, key)}: ${onOff(t, c?.before)} → ${onOff(t, c?.after)}`)
                .join('; ');
        }
        case 'ORG_AGENT_TURN_CAPS_CHANGED': {
            const changes = (d.changes ?? {}) as Record<string, { before?: unknown; after?: unknown }>;
            const n = (v: unknown) => (typeof v === 'number' ? String(v) : '—');
            return Object.entries(changes)
                .map(([key, c]) => `${word(t, TURN_CAP_LABEL_KEY, key)}: ${n(c?.before)} → ${n(c?.after)}`)
                .join('; ');
        }
        case 'ORG_EVAL_NIGHTLY_SWITCHED':
            return `${word(t, EVAL_NIGHTLY_LABEL_KEY, d.nightly)}: ${onOff(t, d.before)} → ${onOff(t, d.after)}`;
        case 'ORG_PRODUCT_EDITION_CHANGED':
            return `${word(t, PRODUCT_EDITION_LABEL_KEY, d.before)} → ${word(t, PRODUCT_EDITION_LABEL_KEY, d.after)}`;
        case 'ORG_MODULE_GRANTED':
        case 'ORG_MODULE_REVOKED':
            return word(t, GRANTED_MODULE_LABEL_KEY, d.module);
        case 'ORG_MODULE_WORKSPACE_OPTED_OUT':
        case 'ORG_MODULE_WORKSPACE_OPTED_IN':
            return `${word(t, GRANTED_MODULE_LABEL_KEY, d.module)} · ${typeof d.tenantSlug === 'string' ? d.tenantSlug : '—'}`;
        case 'ORG_REQUEST_FIELDS_CHANGED': {
            // The kind of change and the slot; the row names no label (4Ug).
            const change = typeof d.change === 'string' ? d.change : '';
            const slot = typeof d.slot === 'number' ? d.slot : '—';
            return t('audit.requestFieldsChangedSummary', { change: word(t, REQUEST_FIELD_CHANGE_LABEL_KEY, change), slot });
        }
        case 'ORG_CRM_RULE_TEMPLATE_CHANGED': {
            // What changed and the version; the row carries no template text (P11.3b).
            const event = typeof d.event === 'string' ? d.event : '';
            if (event === 'crm_rule_template_status_changed') {
                return word(t, CRM_RULE_TEMPLATE_STATUS_LABEL_KEY, d.toStatus);
            }
            return t('audit.crmRuleTemplateChangedSummary', {
                change: word(t, CRM_RULE_TEMPLATE_CHANGE_LABEL_KEY, event),
                version: typeof d.version === 'number' ? d.version : '—',
            });
        }
        case 'ORG_MODULE_SUBSCRIPTION_CHANGED':
            // The offer and the status it moved between (P12.1a); the row names no price.
            return t('audit.moduleSubscriptionChangedSummary', {
                offer: word(t, MODULE_OFFER_LABEL_KEY, d.offer),
                from: word(t, MODULE_SUBSCRIPTION_STATUS_LABEL_KEY, d.from),
                to: word(t, MODULE_SUBSCRIPTION_STATUS_LABEL_KEY, d.to),
            });
        case 'ORG_MODULE_SEAT_CHANGED':
            // Whether a seat was given or taken back, and of which module (P12.1c);
            // the person is the row's target, by id only.
            return `${word(t, MODULE_SEAT_ACT_LABEL_KEY, d.act)} · ${word(t, GRANTED_MODULE_LABEL_KEY, d.module)}`;
        default:
            return '';
    }
}

/** A module offer (P12.1a), as words. */
const MODULE_OFFER_LABEL_KEY: Readonly<Record<ModuleOfferId, string>> = {
    CRM: 'audit.moduleCrm',
    ERP: 'audit.moduleErp',
    BUSINESS: 'audit.moduleBusiness',
    PM: 'audit.modulePm',
};

/** What an organization admin did to a module seat (P12.1c), as words. */
const MODULE_SEAT_ACT_LABEL_KEY: Record<string, string> = {
    ASSIGNED: 'audit.moduleSeatAct.ASSIGNED',
    RELEASED: 'audit.moduleSeatAct.RELEASED',
};

/** A module subscription's status (P12.1a), as words. */
const MODULE_SUBSCRIPTION_STATUS_LABEL_KEY: Record<string, string> = {
    TRIALING: 'audit.moduleSubscriptionStatus.TRIALING',
    ACTIVE: 'audit.moduleSubscriptionStatus.ACTIVE',
    PAST_DUE: 'audit.moduleSubscriptionStatus.PAST_DUE',
    SUSPENDED: 'audit.moduleSubscriptionStatus.SUSPENDED',
    ENDED: 'audit.moduleSubscriptionStatus.ENDED',
};

/** The changes to an organization's CRM rule template (P11.3b), as words. */
const CRM_RULE_TEMPLATE_CHANGE_LABEL_KEY: Record<string, string> = {
    crm_rule_template_created: 'audit.crmRuleTemplateChange.created',
    crm_rule_template_versioned: 'audit.crmRuleTemplateChange.versioned',
};

/** A CRM rule template's status after a change (P11.3b), as words. */
const CRM_RULE_TEMPLATE_STATUS_LABEL_KEY: Record<string, string> = {
    ACTIVE: 'audit.crmRuleTemplateStatus.ACTIVE',
    RETIRED: 'audit.crmRuleTemplateStatus.RETIRED',
};

/** The kinds of change to a firm's request fields (4Ug), as words. */
const REQUEST_FIELD_CHANGE_LABEL_KEY: Record<string, string> = {
    FIELD_NAMED: 'audit.requestFieldChange.FIELD_NAMED',
    FIELD_CLEARED: 'audit.requestFieldChange.FIELD_CLEARED',
    VALUE_ADDED: 'audit.requestFieldChange.VALUE_ADDED',
    VALUE_RENAMED: 'audit.requestFieldChange.VALUE_RENAMED',
    VALUE_RETIRED: 'audit.requestFieldChange.VALUE_RETIRED',
    VALUE_RESTORED: 'audit.requestFieldChange.VALUE_RESTORED',
};

export function AuditLogTable({ orgSlug, initialRows, initialNextCursor }: Props) {
    const t = useTranslations('org');
    const tOrgRoles = useTranslations('orgRoles');
    const tRoles = useTranslations('roles');
    const edition = useOrgEdition();
    // An audit firm's log names its roles Partner, Manager and Auditor (1c).
    const roleWords = useMemo<RoleWords | undefined>(() => {
        if (edition !== 'AUDIT') return undefined;
        const asText = (role: unknown) => (typeof role === 'string' && role ? role : '');
        return {
            org: (role) => (asText(role) ? orgRoleLabel(tOrgRoles, edition, asText(role)) : '—'),
            workspace: (role) => (asText(role) ? tenantRoleLabel(tRoles, edition, asText(role)) : '—'),
        };
    }, [edition, tOrgRoles, tRoles]);
    const [rows, setRows] = useState<AuditRow[]>(initialRows);
    const [cursor, setCursor] = useState<string | null>(initialNextCursor);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // The action filter (#4849). The API took `action` all along; the page
    // offered no way to pass it. Empty is every action.
    const [action, setAction] = useState<OrgAuditActionValue | ''>('');

    const actionOptions = useMemo<ComboboxOption[]>(
        () => [
            { value: '', label: t('audit.allActions') },
            ...ORG_AUDIT_ACTIONS.map((a) => ({ value: a, label: t(ACTION_LABEL_KEY[a]) })),
        ],
        [t],
    );

    /** One page of entries; `from` is the cursor to continue from, or none. */
    const fetchPage = useCallback(
        async (forAction: OrgAuditActionValue | '', from: string | null) => {
            const params = new URLSearchParams({ limit: '20' });
            if (from) params.set('cursor', from);
            if (forAction) params.set('action', forAction);
            const res = await fetch(`/api/org/${orgSlug}/audit-log?${params.toString()}`);
            if (!res.ok) throw new Error('fetch failed');
            return (await res.json()) as { rows: AuditRow[]; nextCursor: string | null };
        },
        [orgSlug],
    );

    // Every request takes a generation; a response is applied only while it
    // is still the latest (#5313). Without it, a 'Load older' that returns
    // after the filter changed appended the old filter's rows to the new
    // list and left the cursor continuing the old stream.
    const generation = useRef(0);

    const loadMore = useCallback(async () => {
        if (!cursor || loading) return;
        const mine = ++generation.current;
        setLoading(true);
        setError(null);
        try {
            const data = await fetchPage(action, cursor);
            if (mine !== generation.current) return;
            setRows((prev) => [...prev, ...data.rows]);
            setCursor(data.nextCursor);
        } catch {
            if (mine !== generation.current) return;
            // Never the HTTP status or a JavaScript message: neither is
            // something a person can act on.
            setError(t('audit.fetchFailed'));
        } finally {
            if (mine === generation.current) setLoading(false);
        }
    }, [action, cursor, loading, fetchPage, t]);

    const chooseAction = useCallback(
        async (next: OrgAuditActionValue | '') => {
            const mine = ++generation.current;
            setAction(next);
            setLoading(true);
            setError(null);
            try {
                const data = await fetchPage(next, null);
                if (mine !== generation.current) return;
                setRows(data.rows);
                setCursor(data.nextCursor);
            } catch {
                if (mine !== generation.current) return;
                setError(t('audit.fetchFailed'));
            } finally {
                if (mine === generation.current) setLoading(false);
            }
        },
        [fetchPage, t],
    );

    const columns = useMemo(
        () =>
            createColumns<AuditRow>([
                {
                    id: 'occurredAt',
                    header: t('audit.colTime'),
                    cell: ({ row }) => (
                        <span
                            className="font-mono text-xs text-content-muted"
                            data-testid={`org-audit-time-${row.original.id}`}
                        >
                            {formatDateTime(row.original.occurredAt)}
                        </span>
                    ),
                },
                {
                    id: 'action',
                    header: t('audit.colAction'),
                    cell: ({ row }) => {
                        const a = row.original.action;
                        // An action a newer deploy wrote is named, never a
                        // missing translation key.
                        return isKnownAction(a) ? (
                            <StatusBadge variant={ACTION_VARIANT[a]}>{t(ACTION_LABEL_KEY[a])}</StatusBadge>
                        ) : (
                            <StatusBadge variant="neutral">{t('audit.actionOther')}</StatusBadge>
                        );
                    },
                },
                {
                    id: 'actor',
                    header: t('audit.colActor'),
                    cell: ({ row }) => (
                        <span className="text-sm text-content-default">
                            {userLabel(t, row.original.actor)}
                        </span>
                    ),
                },
                {
                    id: 'target',
                    header: t('audit.colTarget'),
                    cell: ({ row }) => (
                        <span className="text-sm text-content-default">
                            {userLabel(t, row.original.target)}
                        </span>
                    ),
                },
                {
                    id: 'summary',
                    header: t('audit.colSummary'),
                    cell: ({ row }) => (
                        <span className="text-sm text-content-muted">
                            {summarize(t, row.original, roleWords)}
                        </span>
                    ),
                },
            ]),
        [t, roleWords],
    );

    return (
        <ListPageShell>
            <ListPageShell.Header>
                <div className="flex items-start justify-between gap-default">
                    <div>
                        <Heading level={1} className="flex items-center gap-tight">
                            <ScrollText className="w-5 h-5" aria-hidden="true" />
                            {t('audit.title')}
                        </Heading>
                        <p className="text-sm text-content-muted mt-1">
                            {t('audit.subtitle')}
                        </p>
                    </div>
                    <div className="w-full sm:w-64">
                        <Combobox
                            hideSearch
                            id="org-audit-action-filter"
                            selected={actionOptions.find((o) => o.value === action) ?? null}
                            setSelected={(opt) => {
                                void chooseAction((opt?.value ?? '') as OrgAuditActionValue | '');
                            }}
                            options={actionOptions}
                            placeholder={t('audit.allActions')}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full', 'aria-label': t('audit.filterLabel') }}
                        />
                    </div>
                </div>
            </ListPageShell.Header>
            <ListPageShell.Body>
                {rows.length === 0 ? (
                    <TableEmptyState
                        title={action ? t('audit.emptyFilteredTitle') : t('audit.emptyTitle')}
                        description={action ? t('audit.emptyFilteredDesc') : t('audit.emptyDesc')}
                    />
                ) : (
                    <DataTable
                        fillBody
                        data={rows}
                        columns={columns}
                        getRowId={(r) => r.id}
                    />
                )}
                {error && (
                    <p
                        role="alert"
                        className="mt-3 text-sm text-status-error"
                        data-testid="org-audit-error"
                    >
                        {error}
                    </p>
                )}
                {cursor && (
                    <div className="mt-4 flex justify-center">
                        <Button
                            variant="secondary"
                            onClick={loadMore}
                            disabled={loading}
                            data-testid="org-audit-load-more"
                        >
                            {loading ? t('common.loading') : t('audit.loadOlder')}
                        </Button>
                    </div>
                )}
            </ListPageShell.Body>
        </ListPageShell>
    );
}
