/**
 * What a script run by hand checks before its first write: that the database
 * is the one it is meant for, and that the key is the deployment's own.
 *
 * @module scripts/lib/write-target
 */
import { DEV_FALLBACK_DATA_ENCRYPTION_KEY } from '../../src/lib/security/encryption-constants';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Refuse production and any database off loopback (the inspect-seed rule), for
 * a script that writes accounts with a well-known password. Every database URL
 * the process holds is checked.
 */
export function assertLoopbackDatabase(script: string, env: NodeJS.ProcessEnv): void {
    if (env.NODE_ENV === 'production') throw new Error(`${script} refuses to run with NODE_ENV=production.`);
    if (!env.DATABASE_URL) throw new Error(`${script} needs DATABASE_URL (a local database).`);
    for (const name of ['DATABASE_URL', 'DIRECT_DATABASE_URL'] as const) {
        const url = env[name];
        if (!url) continue;
        let host: string;
        try {
            host = new URL(url).hostname;
        } catch {
            throw new Error(`${script}: ${name} is not a URL it can read.`);
        }
        if (!LOOPBACK.has(host)) throw new Error(`${script} refuses ${name} on host "${host}": loopback only.`);
    }
}

/**
 * Refuse `--execute` under the development key, unless `--allow-dev-key` says
 * the database is a local one whose app runs on it too.
 *
 * With `DATA_ENCRYPTION_KEY` missing or too short, `encryption.ts` falls back
 * to that key outside production and only warns. A backfill of a deployment's
 * data would then finish without an error, under a key the deployment does not
 * hold. The 32 is the length `encryption.ts` asks for.
 */
export function assertWriteKey(args: readonly string[], env: NodeJS.ProcessEnv): void {
    if (!args.includes('--execute') || args.includes('--allow-dev-key')) return;
    const key = env.DATA_ENCRYPTION_KEY;
    if (key && key.length >= 32 && key !== DEV_FALLBACK_DATA_ENCRYPTION_KEY) return;
    throw new Error(
        '--execute would write under the development key: DATA_ENCRYPTION_KEY is unset, shorter than 32 characters, '
        + "or the development key itself. Set the deployment's own key, or add --allow-dev-key for a local database.",
    );
}
