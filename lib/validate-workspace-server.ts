import type { ProjectFiles } from '@/lib/parse-artifact';
import {
  validateWorkspaceFilesBasic,
  type WorkspaceDiagnostic,
} from '@/lib/validate-workspace';

function extractLinesSnippet(content: string, lineOneBased: number): string {
  const lines = content.split(/\r?\n/);
  const start = Math.max(0, lineOneBased - 4);
  const end = Math.min(lines.length, lineOneBased + 3);
  return lines
    .slice(start, end)
    .map((text, idx) => `${start + idx + 1}${start + idx + 1 === lineOneBased ? ' >' : '  '} | ${text}`)
    .join('\n');
}

/**
 * Server-side workspace validator combining TypeScript's real AST/JSX parser
 * (when available in Node) with Sucrase + cross-file import checks.
 */
export async function validateWorkspaceFilesServer(
  files: ProjectFiles
): Promise<WorkspaceDiagnostic[]> {
  const basicDiagnostics = validateWorkspaceFilesBasic(files);

  let tsMod: typeof import('typescript') | null = null;
  try {
    tsMod = await import('typescript');
  } catch {
    tsMod = null;
  }

  if (!tsMod) {
    return basicDiagnostics;
  }

  const ts = tsMod;
  const nonSyntaxDiagnostics = basicDiagnostics.filter((d) => d.source !== 'syntax');
  const astDiagnostics: WorkspaceDiagnostic[] = [];

  for (const [filePath, file] of Object.entries(files)) {
    if (!file || typeof file.content !== 'string') continue;
    if (filePath.includes('node_modules/') || filePath.endsWith('.d.ts')) continue;
    if (!/\.(tsx|ts|jsx|js|mjs|cjs)$/.test(filePath)) continue;

    const ext = filePath.split('.').pop()?.toLowerCase();
    const scriptKind =
      ext === 'tsx'
        ? ts.ScriptKind.TSX
        : ext === 'ts'
          ? ts.ScriptKind.TS
          : ext === 'jsx'
            ? ts.ScriptKind.JSX
            : ts.ScriptKind.JS;

    const sourceFile = ts.createSourceFile(
      filePath,
      file.content,
      ts.ScriptTarget.Latest,
      true,
      scriptKind
    );

    const parseErrors = (
      sourceFile as unknown as { parseDiagnostics?: Array<import('typescript').DiagnosticWithLocation> }
    ).parseDiagnostics;

    if (Array.isArray(parseErrors) && parseErrors.length > 0) {
      const firstErr = parseErrors[0];
      const pos = sourceFile.getLineAndCharacterOfPosition(firstErr.start ?? 0);
      const line = pos.line + 1;
      const column = pos.character + 1;
      astDiagnostics.push({
        severity: 'error',
        source: 'syntax',
        filePath,
        line,
        column,
        message: ts.flattenDiagnosticMessageText(firstErr.messageText, ' '),
        snippet: extractLinesSnippet(file.content, line),
      });
    }
  }

  return [...astDiagnostics, ...nonSyntaxDiagnostics];
}
