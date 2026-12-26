/**
 * The pin of a skill a run was taught with, and its reading back from the row.
 *
 * Apart from the mount gate, which judges a skill and for that loads the
 * evaluation format with every module's checks: a page that only shows the pins
 * of a finished run needs none of it.
 */

/** What a run records about each repository skill it mounted: enough to say what it was taught. */
export interface RepositorySkillPin {
    readonly name: string;
    readonly version: string;
    /** `sha256:` over the instructions exactly as the run received them. */
    readonly contentHash: string;
}

/**
 * What a run records about each TENANT-AUTHORED skill it mounted (#3680): the
 * same three facts, plus `origin: 'tenant'` and the version row's id, so the pin
 * says which tenant version taught the run and can never be read as a
 * repository skill. A repository pin carries neither key, which keeps every pin
 * written before tenant skills existed byte-identical to what a run resuming
 * today would compute.
 */
export interface TenantSkillPin extends RepositorySkillPin {
    readonly origin: 'tenant';
    readonly versionId: string;
}

export type MountedSkillPin = RepositorySkillPin | TenantSkillPin;

export function isTenantSkillPin(p: MountedSkillPin): p is TenantSkillPin {
    return (p as Partial<TenantSkillPin>).origin === 'tenant';
}

/** What the Tool Runner answers when a skill is activated: its instructions, fenced and labelled with its pin. Here so that an evaluation can write it without the engine. */
export function activatedSkillText(document: { readonly instructions: string }, pin: MountedSkillPin): string {
    return [
        `<skill name="${pin.name}" version="${pin.version}" content_hash="${pin.contentHash}">`,
        document.instructions,
        '</skill>',
    ].join('\n');
}

/**
 * A pin as the row stores it. A type alias rather than an interface, so Prisma
 * accepts it as a JSON value without a cast.
 */
export type StoredSkillPin =
    | { readonly name: string; readonly version: string; readonly contentHash: string }
    | {
        readonly name: string;
        readonly version: string;
        readonly contentHash: string;
        readonly origin: 'tenant';
        readonly versionId: string;
    };

/**
 * A pin exactly as `WorkflowRun.mountedSkills` stores it, and as the drift check
 * compares it: the three repository keys, and the two tenant keys only on a
 * tenant pin. Never an extra key a caller's object happened to carry.
 */
export function pinForRow(p: MountedSkillPin): StoredSkillPin {
    const base = { name: p.name, version: p.version, contentHash: p.contentHash };
    return isTenantSkillPin(p) ? { ...base, origin: 'tenant' as const, versionId: p.versionId } : base;
}

/**
 * A `WorkflowRun.mountedSkills` value, read back. Null when the row predates the
 * pin. A value the database holds but that is not a list of pins reads as null
 * too: a surface must not present a malformed pin as a record of what a run was
 * taught.
 */
export function parseMountedSkillPins(value: unknown): MountedSkillPin[] | null {
    if (!Array.isArray(value)) return null;
    const pins: MountedSkillPin[] = [];
    for (const v of value) {
        if (!v || typeof v !== 'object') return null;
        const { name, version, contentHash, origin, versionId } = v as Record<string, unknown>;
        if (typeof name !== 'string' || typeof version !== 'string' || typeof contentHash !== 'string') return null;
        if (origin === undefined && versionId === undefined) {
            pins.push({ name, version, contentHash });
            continue;
        }
        // A tenant pin carries both keys, and no other origin exists. A value
        // claiming an origin this code does not know is malformed, not a
        // repository pin with an extra key.
        if (origin !== 'tenant' || typeof versionId !== 'string') return null;
        pins.push({ name, version, contentHash, origin, versionId });
    }
    return pins;
}
