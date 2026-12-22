/**
 * Type detection (Islestone module A31a; Islestone's `src/lib/files/detect.ts`,
 * sub-phase 4.4a, same licensor; its owner decision 454 and ADR 0017 "detected
 * types"). The type is read from the bytes with `file-type` and never taken
 * from the browser or the name; the stored type is the detected one.
 *
 *   - `file-type` reads the first `DETECTION_HEAD_BYTES` (4,100) bytes;
 *   - nothing detected, and valid UTF-8 with no control bytes but tab, CR and
 *     LF: `text/plain` (an HTML page or an SVG is text to Islestone: never
 *     previewed, always downloaded);
 *   - otherwise `application/octet-stream`.
 *
 * Refused (decision 454): executables and scripts, detected from the bytes or
 * named by the extension — Windows and Linux executables, installers, shell,
 * batch and PowerShell scripts, JAR and APK (`refusedFile`).
 */

/** The bytes `file-type` needs at most (its documented sample size). */
export const DETECTION_HEAD_BYTES = 4100;

export const TEXT_PLAIN = 'text/plain';
export const OCTET_STREAM = 'application/octet-stream';

/** Detected types that are programs or installers (decision 454). */
export const REFUSED_CONTENT_TYPES: ReadonlySet<string> = new Set([
    'application/x-msdownload', // Windows PE: .exe, .dll, .scr, .sys
    'application/x-elf', // Linux and other Unix executables
    'application/x-mach-binary', // macOS executables
    'application/x-apple-diskimage', // macOS installers (.dmg)
    'application/vnd.android.package-archive', // APK
    'application/java-archive', // JAR
    'application/java-vm', // compiled Java classes
    'application/x-deb', // Debian packages
    'application/x-rpm', // RPM packages
    'application/x-xpinstall', // browser extension installers
]);

/**
 * Extensions refused whatever the bytes say (decision 454): a script is text
 * to `file-type`, and a Windows installer is an OLE container it cannot tell
 * from an old Word file.
 */
export const REFUSED_EXTENSIONS: ReadonlySet<string> = new Set([
    // Windows executables and installers
    'exe', 'dll', 'com', 'scr', 'cpl', 'sys', 'msi', 'msix', 'msixbundle', 'msp', 'appx', 'appxbundle',
    // Windows batch, PowerShell and Script Host scripts
    'bat', 'cmd', 'ps1', 'psm1', 'psd1', 'vbs', 'vbe', 'wsf', 'wsh', 'hta',
    // Linux and macOS executables, packages and shell scripts
    'sh', 'bash', 'zsh', 'csh', 'ksh', 'run', 'appimage', 'deb', 'rpm', 'dmg', 'pkg', 'command',
    // Java and Android
    'jar', 'class', 'apk', 'aab',
]);

/** The name's last extension, lower case, or `''`. */
export function extensionOf(fileName: string): string {
    const base = fileName.split(/[\\/]/).pop() ?? '';
    const dot = base.lastIndexOf('.');
    return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : '';
}

/** Valid UTF-8 with no control bytes but tab, LF and CR (a cut multi-byte tail is fine). */
export function looksLikeText(head: Uint8Array): boolean {
    if (head.length === 0) return false;
    for (const byte of head) {
        if ((byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) || byte === 0x7f) return false;
    }
    try {
        // `stream: true` lets the head end inside a character.
        new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
        return true;
    } catch {
        return false;
    }
}

type FileTypeModule = { fileTypeFromBuffer(input: Uint8Array): Promise<{ mime: string } | undefined> };

/** The detected type of a file whose first bytes are `head`. */
export async function detectContentType(head: Uint8Array): Promise<string> {
    // file-type is ESM-only; a dynamic import keeps this module loadable from
    // CommonJS (the worker's bundle, Jest).
    const { fileTypeFromBuffer } = (await import('file-type')) as FileTypeModule;
    const detected = await fileTypeFromBuffer(head.subarray(0, DETECTION_HEAD_BYTES));
    if (detected?.mime) return detected.mime;
    return looksLikeText(head) ? TEXT_PLAIN : OCTET_STREAM;
}

/** Why a file is refused (decision 454), or `null` when it may be stored. */
export function refusedFile(input: { contentType: string; fileName: string; head: Uint8Array }): 'TYPE' | 'EXTENSION' | 'SCRIPT' | null {
    if (REFUSED_CONTENT_TYPES.has(input.contentType)) return 'TYPE';
    if (REFUSED_EXTENSIONS.has(extensionOf(input.fileName))) return 'EXTENSION';
    // A shebang names an interpreter: a script, whatever it is called.
    if (input.head.length >= 2 && input.head[0] === 0x23 && input.head[1] === 0x21) return 'SCRIPT';
    return null;
}
