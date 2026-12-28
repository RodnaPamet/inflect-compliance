/**
 * The rules an entry of somebody else's ZIP is judged by before it is unpacked
 * (Epic 43.3), each branch on its own.
 */

import {
    isUnsafeZipEntryPath,
    safeBasename,
    isLikelyZipBombEntry,
    MAX_RATIO,
} from '@/lib/archive/entry-rules';

describe('isUnsafeZipEntryPath', () => {
    it.each([
        ['../etc/passwd', 'parent traversal'],
        ['nested/../escape.pdf', 'mid-path traversal'],
        ['/absolute/leak.pdf', 'leading slash'],
        ['\\windows\\evil.exe', 'leading backslash'],
        ['C:\\Windows\\System32\\foo.dll', 'drive prefix'],
        ['c:/Users/foo.pdf', 'drive prefix lowercase'],
        ['mixed\\slashes\\bad.pdf', 'embedded backslash'],
        ['null\0byte.pdf', 'NUL byte'],
        ['', 'empty string'],
    ])('rejects %p (%s)', (input) => {
        expect(isUnsafeZipEntryPath(input)).toBe(true);
    });

    it.each([
        ['report.pdf'],
        ['nested/folder/report.pdf'],
        ['deep/three/levels/notes.txt'],
        ['simple.png'],
    ])('accepts %p', (input) => {
        expect(isUnsafeZipEntryPath(input)).toBe(false);
    });
});

describe('safeBasename', () => {
    it('returns the basename for a clean nested path', () => {
        expect(safeBasename('a/b/c/report.pdf')).toBe('report.pdf');
    });
    it('returns the input unchanged for a top-level name', () => {
        expect(safeBasename('report.pdf')).toBe('report.pdf');
    });
    it('returns null for traversal paths', () => {
        expect(safeBasename('../../etc/passwd')).toBeNull();
    });
    it('returns null for trailing-slash dir entries', () => {
        expect(safeBasename('folder/')).toBeNull();
    });
    it('returns null for "." and ".." literal basenames', () => {
        expect(safeBasename('a/.')).toBeNull();
        expect(safeBasename('a/..')).toBeNull();
    });
});

describe('isLikelyZipBombEntry', () => {
    it.each([
        ['a tiny entry, even at an extreme ratio', 1, 200, false],
        ['a real-sized entry past the ratio', 2048, 1_073_741_824, true],
        ['an ordinary 5:1 CSV', 100_000, 500_000, false],
        ['an empty entry', 0, 0, false],
        ['an entry exactly at the ratio', 2048, 2048 * MAX_RATIO, false],
    ])('%s', (_label, packedBytes, sizeBytes, expected) => {
        expect(isLikelyZipBombEntry({ packedBytes, sizeBytes })).toBe(expected);
    });

    it('the ratio is 100', () => {
        expect(MAX_RATIO).toBe(100);
    });
});
