/**
 * Place CRM's restore hold in a workspace after a database restore (Inflect
 * Business P13.2a). Run once the restored database is up, before any worker
 * or web process starts on it.
 *
 *   npx tsx scripts/crm-restore-hold.ts --tenant <slug> --restored-from <ISO time> --manifest <file.json> [--confirm]
 *
 * Without `--confirm` it parses the manifest and prints what it would hold,
 * writing nothing. The manifest (`crm-restore-manifest/1`, see
 * `src/lib/crm/restore-hold.ts`) names record ids and keyed lookup hashes
 * only. It prints ids and counts, never a person's details.
 *
 * Releasing is not this script's: a sales manager runs the restore checks
 * and releases the hold in CRM (`POST /api/t/<slug>/crm/restore-hold/release`).
 * See docs/runbooks/crm-pilot.md.
 */
import { readFileSync } from 'node:fs';
import { CrmRestoreManifestError, manifestCounts, parseCrmRestoreManifest } from '@/lib/crm/restore-hold';

interface Args {
    tenant: string;
    restoredFrom: Date;
    manifestPath: string;
    confirm: boolean;
}

function parseArgs(argv: readonly string[]): Args | string {
    const value = (flag: string): string | undefined => {
        const at = argv.indexOf(flag);
        return at >= 0 ? argv[at + 1] : undefined;
    };
    const tenant = value('--tenant');
    const restoredFrom = value('--restored-from');
    const manifestPath = value('--manifest');
    if (!tenant || !restoredFrom || !manifestPath) return 'usage: --tenant <slug> --restored-from <ISO time> --manifest <file> [--confirm]';
    const at = new Date(restoredFrom);
    if (Number.isNaN(at.getTime())) return 'The restore point is not a time.';
    return { tenant, restoredFrom: at, manifestPath, confirm: argv.includes('--confirm') };
}

export async function main(argv: readonly string[]): Promise<number> {
    const args = parseArgs(argv);
    if (typeof args === 'string') {
        process.stderr.write(`${args}\n`);
        return 2;
    }
    let manifest;
    try {
        manifest = parseCrmRestoreManifest(JSON.parse(readFileSync(args.manifestPath, 'utf8')));
    } catch (err) {
        process.stderr.write(`${err instanceof CrmRestoreManifestError ? err.message : 'The manifest could not be read as JSON.'}\n`);
        return 2;
    }
    const plan = { tenant: args.tenant, restoredFrom: args.restoredFrom.toISOString(), ...manifestCounts(manifest) };
    if (!args.confirm) {
        process.stdout.write(`${JSON.stringify({ preflight: true, ...plan })}\n`);
        return 0;
    }
    const { placeCrmRestoreHold } = await import('@/app-layer/usecases/crm/restore-hold');
    const placed = await placeCrmRestoreHold({ tenantSlug: args.tenant, restoredFromAt: args.restoredFrom, manifest });
    process.stdout.write(`${JSON.stringify({ placed: true, holdId: placed.holdId, repliesMadeUncertain: placed.repliesMadeUncertain, ...plan })}\n`);
    return 0;
}

if (require.main === module) {
    void main(process.argv.slice(2)).then(
        (code) => process.exit(code),
        (err: unknown) => {
            process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
            process.exit(1);
        },
    );
}
