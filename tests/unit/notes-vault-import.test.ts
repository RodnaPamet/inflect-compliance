/** Folders and ticks on the notes vault page, and what an import names. */
import {
    foldersToName,
    folderTree,
    inTooManyFolders,
    largestFolders,
    notesIn,
    outerFolder,
    retick,
    sentFolders,
    tick,
    tickOf,
    tooManyFolders,
    ZIP_MAX_FOLDERS,
    type Folder,
} from '@/app/t/[tenantSlug]/(app)/admin/notes-vault/notes-vault-import';
import { isInsideFolders, NOTES_VAULT_MAX_FOLDERS } from '@/lib/knowledge/notes-vault';

const PATHS = ['top.md', 'Work/plan.md', 'Work/Old/a.md', 'Work/Old/b.md', 'Work/Private/c.md', 'Home/Letters/d.md', 'Home/Bills/e.md'];
const main = folderTree(PATHS);
const at = (path: string, from: Folder = main): Folder =>
    from.path === path ? from : from.folders.map((f) => (path === f.path || path.startsWith(`${f.path}/`) ? at(path, f) : null)).find((f) => f !== null)!;
const none: ReadonlySet<string> = new Set();

it('counts the notes of a folder with those under it', () => {
    expect([main.own, main.all, at('Work').own, at('Work').all, at('Home').own, at('Home').all]).toEqual([1, 7, 1, 4, 0, 2]);
    expect(main.folders.map((f) => f.name)).toEqual(['Home', 'Work']);
    expect(folderTree([])).toMatchObject({ all: 0, folders: [] });
});

it('takes the subfolders with a folder, and shows a folder half ticked once one is left out', () => {
    const all = tick(at('Work'), none, true);
    expect(tickOf(at('Work'), all)).toBe(true);
    expect(tickOf(at('Home'), all)).toBe(false);
    const without = tick(at('Work/Private'), all, false);
    expect(tickOf(at('Work'), without)).toBe('indeterminate');
    expect(tickOf(at('Work/Old'), without)).toBe(true);
    expect(tick(at('Work'), without, false).size).toBe(0);
});

it('shows a folder with no notes of its own as unticked once nothing under it is', () => {
    const bills = tick(at('Home/Letters'), tick(at('Home'), none, true), false);
    expect(tickOf(at('Home'), bills)).toBe('indeterminate');
    expect(tickOf(at('Home'), tick(at('Home/Bills'), bills, false))).toBe(false);
});

it('names the highest ticked folders, and the main folder only when it is ticked itself', () => {
    expect(foldersToName(main, none)).toEqual([]);
    expect(foldersToName(main, new Set(['']))).toEqual(['']);
    expect(foldersToName(main, tick(at('Work'), new Set(['']), true))).toEqual(['', 'Work']);
    expect(foldersToName(main, tick(at('Home/Bills'), none, true))).toEqual(['Home/Bills']);
    expect(foldersToName(main, tick(at('Home'), none, true))).toEqual(['Home']);
});

it('names folders that hold every ticked note, whatever is ticked', () => {
    const own = ['', 'Work', 'Work/Old', 'Work/Private', 'Home/Letters', 'Home/Bills'];
    for (let mask = 0; mask < 1 << own.length; mask++) {
        const ticked = new Set(own.filter((_, i) => mask & (1 << i)));
        const named = foldersToName(main, ticked);
        for (const path of PATHS.filter((p) => ticked.has(p.slice(0, Math.max(0, p.lastIndexOf('/')))))) {
            expect(isInsideFolders(path, named)).toBe(true);
        }
        expect(new Set(named).size).toBe(named.length);
    }
});

it('keeps the ticks when the outer folder is taken off and put back', () => {
    const ticked = new Set(['Vault', 'Vault/Work', 'Vault/Work/Old']);
    const off = retick(ticked, 'Vault', true);
    expect([...off]).toEqual(['', 'Work', 'Work/Old']);
    expect(retick(off, 'Vault', false)).toEqual(ticked);
});

it('ticks the same folders after the outer one is taken off, also when the ZIP writes й as two characters', () => {
    const files = ['Моят сейф/Работа/a.md', 'Моят сейф/Лично/b.md', 'Моят сейф/аРабота/c.md'].map((name) => ({ name: name.normalize('NFD') }));
    const outer = outerFolder(files.map((f) => f.name))!.name;
    expect(outer).not.toBe(outer.normalize('NFC'));
    expect(notesIn(files, outer).notes.map((n) => n.path)).toEqual(['Работа/a.md', 'Лично/b.md', 'аРабота/c.md']);
    for (const folder of ['Работа', 'Лично', 'аРабота']) {
        const ticked = new Set([`Моят сейф/${folder}`]);
        const off = retick(ticked, outer, true);
        expect([...off]).toEqual([folder]);
        expect(retick(off, outer, false)).toEqual(ticked);
    }
});

it('tells which folders inside a sent one are held back', () => {
    const work = tick(at('Work'), none, true);
    expect(sentFolders(main, work)).toEqual([{ path: 'Work', without: [] }]);
    expect(sentFolders(main, tick(at('Work/Private'), new Set([...work, '']), false))).toEqual([
        { path: '', without: [] },
        { path: 'Work', without: ['Work/Private'] },
    ]);
    // Home holds no notes itself, so there is nothing of it to send but the ticked subfolder.
    expect(sentFolders(main, tick(at('Home/Bills'), none, true))).toEqual([{ path: 'Home/Bills', without: [] }]);
    const deep = folderTree(['A/1.md', 'A/B/2.md', 'A/B/C/3.md', 'A/B/D/4.md', 'A/E/F/5.md', 'A/E/G/6.md']);
    expect(sentFolders(deep, new Set(['A', 'A/B/C', 'A/E/F']))).toEqual([
        { path: 'A', without: ['A/B', 'A/E/G'] },
        { path: 'A/B/C', without: [] },
    ]);
});

it('tells every note as sent or held back, whatever is ticked', () => {
    const own = ['', 'Work', 'Work/Old', 'Work/Private', 'Home/Letters', 'Home/Bills'];
    for (let mask = 0; mask < 1 << own.length; mask++) {
        const ticked = new Set(own.filter((_, i) => mask & (1 << i)));
        const told = sentFolders(main, ticked);
        const holds = (folder: string, path: string) => (folder === '' ? !path.includes('/') : path.startsWith(`${folder}/`));
        for (const path of PATHS) {
            const sent = told.some((f) => holds(f.path, path) && !f.without.some((w) => holds(w, path)));
            expect(sent).toBe(ticked.has(path.slice(0, Math.max(0, path.lastIndexOf('/')))));
        }
    }
});

it('keeps the names of the notes it cannot use', () => {
    const names = ['Work/A -> B.md', 'Work/Й.md'.normalize('NFC'), 'Work/Й.md'.normalize('NFD'), 'Work/x.png', '.trash/a.md'];
    expect(notesIn(names.map((name) => ({ name })), null).leftOut).toEqual({
        notNotes: 1,
        hidden: 1,
        badNames: ['Work/A -> B.md'],
        sameName: ['Work/Й.md'.normalize('NFD')],
    });
});

it('stops at a ZIP whose notes lie in too many folders, and counts nothing else', () => {
    const deep = (count: number, end = 'a.md') => Array.from({ length: count }, (_, i) => `${i}/${'d/'.repeat(49)}${end}`);
    expect(inTooManyFolders(deep(ZIP_MAX_FOLDERS / 50))).toBe(false);
    expect(inTooManyFolders([...deep(ZIP_MAX_FOLDERS / 50), 'one/more.md'])).toBe(true);
    expect(inTooManyFolders([...deep(1000, 'a.png'), ...deep(1000).map((name) => `.trash/${name}`)])).toBe(false);
});

it('finds the largest folders by notes and by size', () => {
    const notes = [
        { path: 'A/1.md', bytes: 1 },
        { path: 'A/2.md', bytes: 1 },
        { path: 'B/1.md', bytes: 9 },
        { path: 'top.md', bytes: 3 },
    ];
    expect(largestFolders(notes, 'count')[0]).toEqual({ path: 'A', count: 2, bytes: 2 });
    expect(largestFolders(notes, 'bytes', 2).map((f) => f.path)).toEqual(['B', '']);
});

it('knows when an import would name too many folders', () => {
    const names = Array.from({ length: NOTES_VAULT_MAX_FOLDERS }, (_, i) => `F${i}`);
    expect(tooManyFolders(names)).toBe(false);
    expect(tooManyFolders([...names, 'one more'])).toBe(true);
});
