/**
 * The Bulgarian dictionary in the postgres-pgvector image is the file set
 * `docs/attributions.md` records, and nothing else (owner decision 813; the
 * Islestone module map, P7; carried over from Islestone's ADR 0007 E10 and its
 * owner decision 145).
 *
 * The licence gate reads npm packages; the dictionary is data copied into an
 * image, so this guard holds it instead:
 *
 *   - every file git lists in `deploy/postgres/tsearch_data/` is recorded in
 *     `deploy/postgres/dictionary.json`, and every recorded file exists, with
 *     the recorded sha256 (`null`: our own README, listed but not pinned);
 *   - the record's archive digest, source hashes, result hashes, copyright and
 *     licence are the ones `docs/attributions.md` states;
 *   - `deploy/postgres/Dockerfile` checks the same two hashes before it
 *     installs the files, and ships the licence beside them;
 *   - NOTICE carries the copyright and the licence.
 *
 * Changing the dictionary is therefore an owner decision recorded in the
 * attributions, never a file swap. The drift detector proves itself against a
 * planted repository.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { listGitFiles, REPO_ROOT } from '../helpers/repo-files';

const DIR = 'deploy/postgres/tsearch_data/';
const RECORD = 'deploy/postgres/dictionary.json';
const ATTRIBUTIONS = 'docs/attributions.md';
const DOCKERFILE = 'deploy/postgres/Dockerfile';
const HEADING = '## bgOffice Bulgarian spelling dictionary (MPL-2.0)';

interface DictionaryRecord {
    licence: string;
    upstreamLicence: string;
    record: string;
    copyright: string;
    archive: { url: string; sha512: string };
    sources: Record<string, string>;
    files: Record<string, string | null>;
}

const sha256 = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Differences between the files git lists under the directory and the record. */
function drift(root: string): string[] {
    const record = JSON.parse(fs.readFileSync(path.join(root, RECORD), 'utf8')) as DictionaryRecord;
    const listed = listGitFiles(root)
        .filter((rel) => rel.startsWith(DIR))
        .map((rel) => rel.slice(DIR.length));
    const out: string[] = [];
    for (const name of listed) if (!(name in record.files)) out.push(`unrecorded file: ${name}`);
    for (const [name, hash] of Object.entries(record.files)) {
        if (!listed.includes(name)) {
            out.push(`recorded but missing: ${name}`);
            continue;
        }
        if (hash !== null && sha256(path.join(root, DIR, name)) !== hash) out.push(`hash differs: ${name}`);
    }
    return out;
}

/** The dictionary's section of docs/attributions.md, up to the next `## `. */
function attributionSection(): string {
    const doc = fs.readFileSync(path.join(REPO_ROOT, ATTRIBUTIONS), 'utf8');
    const start = doc.indexOf(HEADING);
    if (start === -1) return '';
    const end = doc.indexOf('\n## ', start + HEADING.length);
    return doc.slice(start, end === -1 ? undefined : end);
}

/** Dockerfile instruction lines: comments dropped, continuations joined. */
function dockerfileInstructions(): string[] {
    return fs
        .readFileSync(path.join(REPO_ROOT, DOCKERFILE), 'utf8')
        .split('\n')
        .filter((l) => !/^\s*#/.test(l))
        .join('\n')
        .replace(/\\\n/g, ' ')
        .split('\n')
        .map((l) => l.trim().replace(/\s+/g, ' '))
        .filter((l) => l.length > 0);
}

describe('the Bulgarian dictionary is pinned to its record in docs/attributions.md', () => {
    const record = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, RECORD), 'utf8')) as DictionaryRecord;

    it('every file in tsearch_data/ is recorded, present and unchanged', () => {
        expect(drift(REPO_ROOT)).toEqual([]);
    });

    it('the dictionary files themselves are pinned (not just listed)', () => {
        expect(record.files['bulgarian.dict']).toMatch(/^[0-9a-f]{64}$/);
        expect(record.files['bulgarian.affix']).toMatch(/^[0-9a-f]{64}$/);
    });

    it('the record names the attributions file, which has the dictionary\'s section', () => {
        expect(record.record).toBe(ATTRIBUTIONS);
        expect(attributionSection()).not.toBe('');
    });

    it('the section states every hash, the archive digest, the copyright and the licence the record holds', () => {
        const section = attributionSection();
        expect(record.licence).toBe('MPL-2.0');
        expect(record.upstreamLicence).toBe('GPL-2.0-or-later OR LGPL-2.1-or-later OR MPL-1.1');
        const stated = [
            record.upstreamLicence,
            'MPL-2.0',
            record.archive.sha512,
            record.copyright.replace('Copyright (C) ', ''),
            ...Object.values(record.sources),
            record.files['bulgarian.dict'] as string,
            record.files['bulgarian.affix'] as string,
        ];
        expect(stated.filter((value) => !section.includes(value))).toEqual([]);
    });

    it('the Dockerfile checks the same two hashes before installing them, and ships the licence', () => {
        const lines = dockerfileInstructions();
        const install = lines.filter((l) => l.startsWith('RUN ') && l.includes('sha256sum -c -'));
        expect(install).toHaveLength(1);
        const steps = install[0].slice('RUN '.length).split('&&').map((s) => s.trim());
        const check = steps.find((s) => s.includes('sha256sum -c -')) ?? '';
        expect(check).toBe(
            `printf '%s %s\\n' ${record.files['bulgarian.dict']} bulgarian.dict ${record.files['bulgarian.affix']} bulgarian.affix | sha256sum -c -`,
        );
        // Checked before it is installed, in the same layer.
        expect(steps.findIndex((s) => s.startsWith('install '))).toBeGreaterThan(steps.indexOf(check));
        expect(
            lines.filter(
                (l) =>
                    l ===
                    'COPY tsearch_data/LICENSE-MPL-2.0.txt tsearch_data/Copyright_spell.txt tsearch_data/README.md /usr/share/doc/postgres-pgvector/bgoffice-bulgarian/',
            ),
        ).toHaveLength(1);
    });

    it('NOTICE carries the copyright and the licence', () => {
        const notice = fs.readFileSync(path.join(REPO_ROOT, 'NOTICE'), 'utf8');
        expect([record.copyright, 'Mozilla Public License'].filter((v) => !notice.includes(v))).toEqual([]);
    });

    it('.gitattributes keeps a checkout from rewriting the files\' line endings', () => {
        const attributes = fs.readFileSync(path.join(REPO_ROOT, '.gitattributes'), 'utf8').split('\n');
        expect(attributes).toContain(`${DIR}** -text`);
    });
});

describe('the drift detector, against a planted repository', () => {
    let root: string;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'inflect-dictionary-'));
        execFileSync('git', ['init', '-q'], { cwd: root });
        fs.mkdirSync(path.join(root, DIR), { recursive: true });
        for (const name of ['bulgarian.dict', 'bulgarian.affix', 'README.md']) {
            fs.writeFileSync(path.join(root, DIR, name), `${name}\n`);
        }
        const files = {
            'bulgarian.dict': sha256(path.join(root, DIR, 'bulgarian.dict')),
            'bulgarian.affix': sha256(path.join(root, DIR, 'bulgarian.affix')),
            'README.md': null,
        };
        fs.writeFileSync(path.join(root, RECORD), JSON.stringify({ files }));
    });

    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    it('passes the planted set as recorded', () => {
        expect(drift(root)).toEqual([]);
    });

    it('flags a changed, an added and a removed file', () => {
        fs.appendFileSync(path.join(root, DIR, 'bulgarian.dict'), 'нова дума\n');
        fs.writeFileSync(path.join(root, DIR, 'extra.dict'), 'x\n');
        fs.rmSync(path.join(root, DIR, 'bulgarian.affix'));
        expect(drift(root).sort()).toEqual([
            'hash differs: bulgarian.dict',
            'recorded but missing: bulgarian.affix',
            'unrecorded file: extra.dict',
        ]);
    });
});
