/**
 * The module's side of Platform's malware scanner (Islestone module A31a;
 * Islestone's `src/lib/files/{clamd,scanner,scanner-health}.ts`, sub-phase
 * 4.4a, same licensor; its owner decisions 450, 462 and 463; ADR 0017 "one
 * mode, strict").
 *
 * The clamd client is Platform's `scanBuffer` (decision 826: one ClamAV). What
 * the module adds is how it reads the answer:
 *
 *   - FOUND is QUARANTINED, unless the "signature" is one of clamd's own
 *     alerts that it could not look inside (`Heuristics.Limits.Exceeded…`,
 *     `Heuristics.Encrypted.…`) or the stream passed clamd's size limit: such a
 *     file was not found to be malware, it could not be checked;
 *   - no scanner, a failure or Platform's `AV_SCAN_MODE=disabled` is no answer.
 *     A file is never called clean unless clamd said so.
 */
import { env } from '@/env';
import { isClamavAvailable, scanBuffer, type ScanResult } from '@/lib/storage/av-scan';

/** A check's answer, with the engine that gave it. */
export type ScanVerdict =
    | { kind: 'CLEAN'; engine: string }
    | { kind: 'FOUND'; engine: string; signature: string }
    | { kind: 'UNCHECKABLE'; engine: string; signature: string }
    | { kind: 'ERROR'; detail: string };

/** A malware scanner. `scan` never throws: a failure is `ERROR`. */
export interface FileScanner {
    scan(bytes: Buffer): Promise<ScanVerdict>;
}

/** A scan's time limit: 30 seconds, and one more for every MB. */
export function scanTimeoutMs(byteCount: number): number {
    return 30_000 + Math.ceil(byteCount / (1024 * 1024)) * 1_000;
}

/** Read Platform's scan result as the module's verdict. */
export function verdictOf(result: ScanResult): ScanVerdict {
    if (result.status === 'INFECTED') {
        const signature = result.threat ?? 'unknown';
        const kind = /^Heuristics\.(Limits\.Exceeded|Encrypted\.)/.test(signature) ? 'UNCHECKABLE' : 'FOUND';
        return { kind, engine: result.engine, signature };
    }
    if (/INSTREAM size limit exceeded/i.test(result.rawOutput ?? '')) return { kind: 'UNCHECKABLE', engine: result.engine, signature: 'INSTREAM size limit exceeded' };
    // `AV_SCAN_MODE=disabled` answers CLEAN without a scan: that is no answer here.
    if (result.status === 'CLEAN' && result.engine !== 'disabled') return { kind: 'CLEAN', engine: result.engine };
    return { kind: 'ERROR', detail: result.rawOutput ?? 'no answer' };
}

const clamd: FileScanner = {
    scan: async (bytes) => verdictOf(await scanBuffer(bytes, { timeoutMs: scanTimeoutMs(bytes.length) })),
};

/** The deployment's scanner; `null` when it names none. */
export function resolveScanner(): FileScanner | null {
    return env.CLAMAV_HOST ? clamd : null;
}

export const SCANNER_PING_CACHE_MS = 30_000;
let cached: { at: number; ok: boolean } | null = null;

/**
 * Whether the scanner answered its last PING, at most 30 seconds old. A start
 * asks before it reserves anything: with no scanner a file could never be
 * finished, so new uploads are refused and everything else goes on.
 */
export async function scannerAnswers(now: number = Date.now()): Promise<boolean> {
    if (!env.CLAMAV_HOST) return false;
    if (cached && now - cached.at < SCANNER_PING_CACHE_MS) return cached.ok;
    const ok = await isClamavAvailable();
    cached = { at: now, ok };
    return ok;
}

/** Tests only: forget the cached answer. */
export function resetScannerHealthForTests(): void {
    cached = null;
}
