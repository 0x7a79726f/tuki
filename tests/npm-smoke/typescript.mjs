import ts from 'typescript-js';
import fs from 'node:fs';

const output = process.argv[2] ?? '/tmp/ts-result.json';

const configPath = ts.findConfigFile(process.cwd(), ts.sys.fileExists, 'tsconfig.json');

const config = ts.readConfigFile(configPath, ts.sys.readFile);

const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());

const start = performance.now();

const program = ts.createProgram(parsed.fileNames, {
    ...parsed.options,
    noEmit: true,
});

const diagnostics = ts.getPreEmitDiagnostics(program);

const result = {
    version: ts.version,
    rootFiles: program.getRootFileNames().length,
    sourceFiles: program.getSourceFiles().length,
    diagnostics: diagnostics.length,
    nodes: program.getNodeCount(),
    identifiers: program.getIdentifierCount(),
    symbols: program.getSymbolCount(),
    types: program.getTypeCount(),
    instantiations: program.getInstantiationCount(),
    elapsed: performance.now() - start,
    errors: diagnostics.map((d) => ({
        code: d.code,
        file: d.file?.fileName,
        start: d.start,
        message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
    })),
};

fs.writeFileSync(output, JSON.stringify(result, null, 2));

console.log('Completed:', result.elapsed, 'ms');
