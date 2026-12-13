/**
 * The register's second record of which discovered agent a register row is:
 * the Entra agent identity Inflect itself created for the row (Microsoft Agent
 * 365, Step 2; `AgentEntraIdentity`). Step 4 of
 * docs/microsoft-agent-365-integration-design.md, owner decision 2026-12-13:
 * a scan reporting that identity links it to its agent automatically, under
 * the rule the registration intake's link already follows (#3712).
 *
 * PURE. The ingest reads the rows; this decides. The result is handed to the
 * scanner package's planner as INTAKE CLAIMS, so the planner applies the one
 * rule it already applies to the intake's record:
 *   - a report naming a live register row wins over the register's record,
 *     and the ingest audits the disagreement;
 *   - only a live row in a linkable status links (`isIntakeClaimLinkable`);
 *   - such a link closes SHADOW_AGENT on a complete scan and holds it on an
 *     incomplete one.
 *
 * Keyed on the service principal's OBJECT id, which is what the harness speaks
 * in for Entra (`entra:sp:<objectId>`; `servicePrincipalObjectIdOf`). An agent
 * identity IS a service principal, so the scanner reports it under that one
 * id whatever source found it.
 *
 * When the register's two records disagree — the intake registered the
 * discovered agent into one row, and Inflect created this identity for another
 * — neither links. Picking one would be the register inventing a rule; the
 * disagreement is returned for the ingest to audit, and a person settles it.
 */
import {
    isIntakeClaimLinkable,
    type IntakeClaim,
} from '@rodnapamet/scanent-contract/harness-findings';

import { servicePrincipalObjectIdOf } from './service-principal-disable';

/** One ACTIVE `AgentEntraIdentity`, with its register row's standing. */
export interface OwnEntraIdentityRow {
    readonly registeredAgentId: string;
    /** As stored; compared case-insensitively. */
    readonly entraObjectId: string;
    /** The register row's `AgentStatus`. */
    readonly agentStatus: string;
    /** The register row is soft-deleted. */
    readonly agentDeleted: boolean;
}

/** The register's two records name different rows for one reported principal. */
export interface OwnRecordConflict {
    readonly discoveredId: string;
    readonly identityRegisteredAgentId: string;
    readonly intakeRegisteredAgentId: string;
}

export interface RegisterClaims {
    /** Every claim the planner may link by, keyed by the report's `discoveredId`. */
    readonly claims: ReadonlyMap<string, IntakeClaim>;
    /** The discoveredIds whose claim is the Entra identity's, not the intake's. */
    readonly byIdentity: ReadonlySet<string>;
    /** The disagreements that left a principal with no claim at all. */
    readonly conflicts: readonly OwnRecordConflict[];
}

/**
 * The object ids a scan reports, each to the ONE discoveredId that names it.
 * An object id two of the report's ids name (two spellings of one GUID) maps
 * to nothing: which of them the identity is would be a guess.
 */
export function reportedObjectIds(discoveredIds: readonly string[]): ReadonlyMap<string, string> {
    const seen = new Map<string, string | null>();
    for (const id of discoveredIds) {
        const oid = servicePrincipalObjectIdOf(id);
        if (oid === null) continue;
        seen.set(oid, seen.has(oid) && seen.get(oid) !== id ? null : id);
    }
    const out = new Map<string, string>();
    for (const [oid, id] of seen) if (id !== null) out.set(oid, id);
    return out;
}

/**
 * The intake's claims, joined with the claims Inflect's own Entra identities
 * make, for the principals this scan reports.
 */
export function registerClaimsFor(
    discoveredIds: readonly string[],
    intakeClaims: ReadonlyMap<string, IntakeClaim>,
    identities: readonly OwnEntraIdentityRow[],
): RegisterClaims {
    const claims = new Map(intakeClaims);
    const byIdentity = new Set<string>();
    const conflicts: OwnRecordConflict[] = [];
    const reported = reportedObjectIds(discoveredIds);

    // One object id held by two identity rows cannot happen through the one
    // writer (a GUID names one principal), but if the rows say so, neither is
    // believed.
    const rowsByOid = new Map<string, OwnEntraIdentityRow[]>();
    for (const row of identities) {
        const oid = row.entraObjectId.trim().toLowerCase();
        rowsByOid.set(oid, [...(rowsByOid.get(oid) ?? []), row]);
    }

    for (const [oid, rows] of rowsByOid) {
        const discoveredId = reported.get(oid);
        if (discoveredId === undefined) continue;
        const agents = new Set(rows.map((r) => r.registeredAgentId));
        if (agents.size !== 1) continue;
        const row = rows[0];
        const identityClaim: IntakeClaim = {
            registeredAgentId: row.registeredAgentId,
            status: row.agentStatus,
            deleted: row.agentDeleted,
        };
        if (!isIntakeClaimLinkable(identityClaim)) continue;

        const intake = claims.get(discoveredId);
        if (intake !== undefined && isIntakeClaimLinkable(intake)) {
            if (intake.registeredAgentId === row.registeredAgentId) continue;
            claims.delete(discoveredId);
            conflicts.push({
                discoveredId,
                identityRegisteredAgentId: row.registeredAgentId,
                intakeRegisteredAgentId: intake.registeredAgentId,
            });
            continue;
        }
        claims.set(discoveredId, identityClaim);
        byIdentity.add(discoveredId);
    }
    return { claims, byIdentity, conflicts };
}
