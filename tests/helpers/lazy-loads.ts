/**
 * How a module loads another (Islestone modules A29 and A36d): through
 * `next/dynamic` with `ssr: false`, so it is in no route's first load, or any other
 * way. Read from the syntax tree, so prose and type imports do not count.
 */
import ts from 'typescript';

/** How a file loads `spec`: `dynamic` (an argument of `dynamic(() => import(…), { ssr: false })`), or `other`. */
export function loadsOf(source: string, spec: string): Array<'dynamic' | 'other'> {
    const file = ts.createSourceFile('x.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: Array<'dynamic' | 'other'> = [];
    const visit = (node: ts.Node): void => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === spec) {
            if (!(ts.isImportDeclaration(node) && node.importClause?.isTypeOnly)) found.push('other');
        }
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
            const [arg] = node.arguments;
            if (arg && ts.isStringLiteral(arg) && arg.text === spec) found.push(isLazy(node) ? 'dynamic' : 'other');
        }
        ts.forEachChild(node, visit);
    };
    visit(file);
    return found;
}

function isLazy(load: ts.Node): boolean {
    for (let node = load.parent; node; node = node.parent) {
        if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== 'dynamic') continue;
        const options = node.arguments[1];
        return Boolean(
            options &&
                ts.isObjectLiteralExpression(options) &&
                options.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === 'ssr' && p.initializer.kind === ts.SyntaxKind.FalseKeyword),
        );
    }
    return false;
}
