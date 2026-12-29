#!/usr/bin/env node
/**
 * A type check that forgets: what `tsc --noEmit` reports, in less memory.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY NOT PLAIN `tsc --noEmit`
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `tsc` keeps every type it makes until it ends. Loading this project's files
 * takes less than half of the memory; the rest is types, and most of those are
 * asked for by one file and never again. So the need grows with every file, and
 * the check ends with exit 134 and no type error once it meets its heap ceiling
 * (.github/workflows/ci.yml, the Typecheck job, tells of the times it did).
 *
 * Here the files are read, parsed and bound once, and checked one after another.
 * When the checker holds as many types as the heap has room for, it is dropped
 * with all of them, and the next file gets a new one. So a program of any number
 * of files fits, as long as loading them does.
 *
 * What is checked does not change: the same `tsconfig.json`, every file of the
 * program once, the compiler's own diagnostics. A type that many files use is
 * made again by each checker, so a larger heap (`--max-old-space-size`), which
 * means fewer checkers, saves some work.
 *
 *     node scripts/typecheck.mjs                          the root program
 *     node scripts/typecheck.mjs path/to/tsconfig.json    another one
 *
 * Exit codes: 0 clean; 1 errors, or a program with no file to check.
 */
import path from 'node:path';
import process from 'node:process';
import v8 from 'node:v8';

import ts from 'typescript';

import { PRISMA_TYPES, sayOnce } from './prisma-types.mjs';

/**
 * How many types a checker may hold: what is left of the heap once the files are
 * read and bound, less a third for what waits to be collected, at about 3 KB for
 * a type and all that hangs on it. The test sets the number itself, so low that
 * every file gets a checker of its own.
 */
function typesPerChecker(taken) {
    if (process.env.TYPES_PER_CHECKER) return Number(process.env.TYPES_PER_CHECKER);
    const room = v8.getHeapStatistics().heap_size_limit - taken;
    return Math.max(250_000, Math.round((room * 2) / 3 / 3000));
}

const inMB = (bytes) => Math.round(bytes / 2 ** 20);

/** Nothing is written, not even a build record: `incremental` keeps one for a single program and checker. */
const NO_OUTPUT = { noEmit: true, incremental: false, composite: false, tsBuildInfoFile: undefined };

/** What `tsc --noEmit -p <configPath>` would report. `say` is told how the check goes. */
function typecheck(configPath, say) {
    const diagnostics = [];
    const config = ts.getParsedCommandLineOfConfigFile(configPath, NO_OUTPUT, {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    if (!config) return { diagnostics, checked: 0 };

    const host = ts.createCompilerHost(config.options);
    // As `tsc` does: JSDoc is parsed only where it can change a type.
    host.jsDocParsingMode = ts.JSDocParsingMode.ParseForTypeErrors;
    // Two thirds of the generated Prisma client are copies of types it holds already (scripts/prisma-types.mjs).
    const readFile = host.readFile.bind(host);
    host.readFile = (name) => {
        const written = readFile(name);
        if (written === undefined || !PRISMA_TYPES.test(name)) return written;
        const { text, copies } = sayOnce(written);
        say(`the Prisma client: ${copies} copied types read as what they copy, ${inMB(written.length)} to ${inMB(text.length)} MB of text`);
        return text;
    };
    // Every program is given the same parsed files, so they are parsed and bound once.
    const parsed = new Map();
    const read = host.getSourceFile.bind(host);
    host.getSourceFile = (name, ...rest) => {
        if (!parsed.has(name)) parsed.set(name, read(name, ...rest));
        return parsed.get(name);
    };
    // A new program over the old one's files has a checker of its own, and does not keep the old one's.
    const programOver = (oldProgram) =>
        ts.createProgram({
            rootNames: config.fileNames,
            options: config.options,
            projectReferences: config.projectReferences,
            configFileParsingDiagnostics: ts.getConfigFileParsingDiagnostics(config),
            host,
            oldProgram,
        });

    const loaded = programOver(undefined);
    const files = loaded.getSourceFiles();
    // In the order of `tsc`, which stops at the first kind that finds something.
    diagnostics.push(...loaded.getConfigFileParsingDiagnostics(), ...loaded.getSyntacticDiagnostics());
    // The first checker binds every file, and what that takes stays for all of them.
    if (diagnostics.length === 0) diagnostics.push(...loaded.getOptionsDiagnostics(), ...loaded.getGlobalDiagnostics());

    const taken = process.memoryUsage().heapUsed;
    const most = typesPerChecker(taken);
    say(`${files.length} files loaded: ${inMB(taken)} of ${inMB(v8.getHeapStatistics().heap_size_limit)} MB; a checker may hold ${most} types`);
    if (diagnostics.length > 0) return { diagnostics, checked: files.length };

    // One checker, from this file until it is full. A function of its own, whose end lets go of all of it: with one
    // variable for them all, the last checker was still in memory after the next program had been made.
    const checkFrom = (first) => {
        const program = programOver(loaded);
        let next = first;
        do diagnostics.push(...program.getSemanticDiagnostics(files[next++]));
        while (next < files.length && program.getTypeCount() <= most);
        diagnostics.push(...program.getGlobalDiagnostics());
        return { next, types: program.getTypeCount() };
    };
    let types = 0;
    let checkers = 0;
    for (let next = 0; next < files.length; checkers += 1) {
        const part = checkFrom(next);
        next = part.next;
        types += part.types;
    }
    say(`${files.length} files checked by ${checkers} ${checkers === 1 ? 'checker' : 'checkers'}, ${types} types`);
    return { diagnostics, checked: files.length };
}

const started = Date.now();
const say = (line) => console.log(`${String(Math.round((Date.now() - started) / 1000)).padStart(4)} s  ${line}`);

const result = typecheck(path.resolve(process.argv[2] ?? 'tsconfig.json'), say);
const diagnostics = ts.sortAndDeduplicateDiagnostics(result.diagnostics);
if (diagnostics.length > 0) {
    const format = { getCanonicalFileName: (name) => name, getCurrentDirectory: () => process.cwd(), getNewLine: () => '\n' };
    console.log(process.stdout.isTTY ? ts.formatDiagnosticsWithColorAndContext(diagnostics, format) : ts.formatDiagnostics(diagnostics, format));
    say(`${diagnostics.length} type ${diagnostics.length === 1 ? 'error' : 'errors'}`);
    process.exit(1);
}
// A check of nothing is not a clean check.
if (result.checked === 0) {
    say('no file to check');
    process.exit(1);
}
