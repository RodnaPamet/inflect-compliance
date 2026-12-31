/**
 * Client-safe half of the download gate for evidence UI (R5-P2 #1).
 *
 * Mirrors the server's `isDownloadAllowed` (src/lib/storage/av-scan.ts), whose
 * module opens sockets and cannot be bundled: a file an earlier virus check
 * found infected is never served, and every other file is. The surfaces badge
 * the infected one rather than offer a download the server would refuse.
 */
export function isScanInfected(scanStatus: string | null | undefined): boolean {
    return scanStatus === 'INFECTED';
}
