import { transform } from 'sucrase';
import type { ProjectFiles } from '@/lib/parse-artifact';

export interface WorkspaceDiagnostic {
  severity: 'error' | 'warning';
  source: 'syntax' | 'json' | 'import' | 'runtime' | 'webcontainer' | 'terminal';
  filePath?: string;
  line?: number;
  column?: number;
  message: string;
  snippet?: string;
}

export interface RuntimeDiagnosticsSnapshot {
  instantPreview?: {
    status: 'idle' | 'ok' | 'error';
    error?: string;
    filePath?: string;
    updatedAt?: number;
  };
  webContainer?: {
    status: 'idle' | 'booting' | 'installing' | 'running' | 'error';
    url?: string | null;
    error?: string | null;
    recentLogs?: string[];
  };
  terminal?: {
    recentEntries: Array<{
      command: string;
      output: string;
      type: 'success' | 'error' | 'info';
    }>;
  };
}

const NODE_BUILTINS = new Set([
  'assert',
  'buffer',
  'child_process',
  'cluster',
  'crypto',
  'dgram',
  'dns',
  'events',
  'fs',
  'fs/promises',
  'http',
  'https',
  'module',
  'net',
  'os',
  'path',
  'perf_hooks',
  'process',
  'querystring',
  'readline',
  'stream',
  'string_decoder',
  'timers',
  'tls',
  'tty',
  'url',
  'util',
  'v8',
  'vm',
  'worker_threads',
  'zlib',
]);

const STANDARD_FRAMEWORK_PACKAGES = new Set([
  'react',
  'react-dom',
  'next',
  'lucide-react',
]);

function extractLineSnippet(content: string, lineOneBased?: number): string | undefined {
  if (!lineOneBased || lineOneBased < 1) return undefined;
  const lines = content.split(/\r?\n/);
  const start = Math.max(0, lineOneBased - 3);
  const end = Math.min(lines.length, lineOneBased + 2);
  return lines
    .slice(start, end)
    .map((text, i) => `${start + i + 1}: ${text}`)
    .join('\n');
}

function resolveRelativeTarget(fromPath: string, spec: string, files: ProjectFiles): boolean {
  const candidates: string[] = [];

  if (spec.startsWith('@/')) {
    const stripped = spec.slice(2);
    candidates.push(stripped, `src/${stripped}`);
  } else if (spec.startsWith('/')) {
    const stripped = spec.slice(1);
    candidates.push(stripped, `src/${stripped}`, `public/${stripped}`);
  } else {
    const baseParts = fromPath.split('/').slice(0, -1);
    for (const part of spec.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') baseParts.pop();
      else baseParts.push(part);
    }
    candidates.push(baseParts.join('/'));
  }

  const exts = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.css', '.scss'];
  const indexExts = ['/index.ts', '/index.tsx', '/index.js', '/index.jsx', '/index.mjs'];

  for (const base of candidates) {
    for (const ext of exts) {
      if (files[`${base}${ext}`]) return true;
    }
    for (const idx of indexExts) {
      if (files[`${base}${idx}`]) return true;
    }
  }
  return false;
}

function getPackageRootName(spec: string): string {
  if (spec.startsWith('@')) {
    const parts = spec.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : spec;
  }
  return spec.split('/')[0];
}

export function validateWorkspaceFilesBasic(files: ProjectFiles): WorkspaceDiagnostic[] {
  const diagnostics: WorkspaceDiagnostic[] = [];

  let declaredPackages: Set<string> | null = null;
  if (files['package.json']) {
    try {
      const pkg = JSON.parse(files['package.json'].content);
      declaredPackages = new Set([
        ...Object.keys(pkg.dependencies || {}),
        ...Object.keys(pkg.devDependencies || {}),
        ...Object.keys(pkg.peerDependencies || {}),
      ]);
    } catch (err) {
      diagnostics.push({
        severity: 'error',
        source: 'json',
        filePath: 'package.json',
        message: `Invalid JSON in package.json: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  for (const [filePath, file] of Object.entries(files)) {
    if (!file || typeof file.content !== 'string') continue;
    if (filePath.includes('node_modules/') || filePath.endsWith('/.folder') || filePath.startsWith('__')) continue;

    if (filePath.endsWith('.json') && filePath !== 'package.json') {
      try {
        JSON.parse(file.content);
      } catch (err) {
        diagnostics.push({
          severity: 'error',
          source: 'json',
          filePath,
          message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      continue;
    }

    if (/\.(tsx|ts|jsx|js|mjs|cjs)$/.test(filePath) && !filePath.endsWith('.d.ts')) {
      try {
        const isTs = /\.(ts|tsx)$/.test(filePath);
        const isJsx = /\.(tsx|jsx)$/.test(filePath);
        const transforms: Array<'typescript' | 'jsx' | 'imports'> = ['imports'];
        if (isTs) transforms.unshift('typescript');
        if (isJsx || /\.(js)$/.test(filePath)) transforms.push('jsx');
        transform(file.content, { filePath, transforms, jsxRuntime: 'classic' });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const locMatch = msg.match(/\((\d+):(\d+)\)/);
        const line = locMatch ? Number(locMatch[1]) : undefined;
        const column = locMatch ? Number(locMatch[2]) : undefined;
        diagnostics.push({
          severity: 'error',
          source: 'syntax',
          filePath,
          line,
          column,
          message: msg,
          snippet: extractLineSnippet(file.content, line),
        });
      }

      // Cross-check local imports and package.json dependencies
      const importRegex = /(?:import\s+(?:[\s\S]*?from\s+)?|require\s*\(\s*)["']([^"']+)["']/g;
      let m: RegExpExecArray | null;
      while ((m = importRegex.exec(file.content)) !== null) {
        const spec = m[1].trim();
        if (!spec || /^(?:https?:|data:|blob:)/.test(spec)) continue;

        if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('@/')) {
          if (
            /\.(?:png|jpe?g|webp|gif|svg|ico|bmp|avif|css|scss|sass|less)$/i.test(spec)
          ) {
            continue;
          }
          if (!resolveRelativeTarget(filePath, spec, files)) {
            diagnostics.push({
              severity: 'error',
              source: 'import',
              filePath,
              message: `Unresolved local import "${spec}" in ${filePath}`,
            });
          }
        } else if (declaredPackages && !filePath.endsWith('.config.ts') && !filePath.endsWith('.config.js')) {
          const pkgRoot = getPackageRootName(spec);
          if (
            !spec.startsWith('node:') &&
            !NODE_BUILTINS.has(pkgRoot) &&
            !STANDARD_FRAMEWORK_PACKAGES.has(pkgRoot) &&
            !declaredPackages.has(pkgRoot)
          ) {
            diagnostics.push({
              severity: 'warning',
              source: 'import',
              filePath,
              message: `Package "${pkgRoot}" imported in ${filePath} is missing from package.json`,
            });
          }
        }
      }
    }
  }

  return diagnostics;
}

const RUNTIME_ERROR_LINE_RE =
  /(?:(?:^|\s)(?:error:|error\s+in|err!)|failed to compile|build error|syntaxerror|syntax error|referenceerror|typeerror|unexpected token|module not found|cannot find module|can't resolve|etarget|enoent|exited with code [1-9]|nonerroremittederror|failed to process|compilation failed|(?:^|\s)⨯)/i;

function extractWebContainerLogWindow(logs: string[]): string[] {
  let startIdx = 0;
  for (let i = logs.length - 1; i >= 0; i--) {
    if (
      logs[i].includes('Booting WebContainer runtime...') ||
      /Synced \d+ file change/.test(logs[i])
    ) {
      startIdx = i;
      break;
    }
  }
  return logs.slice(startIdx);
}

export function collectRuntimeDiagnostics(snapshot?: RuntimeDiagnosticsSnapshot): WorkspaceDiagnostic[] {
  if (!snapshot) return [];
  const items: WorkspaceDiagnostic[] = [];

  // Intentionally ignore Instant Preview errors and rely on real WebContainer & Terminal output.

  if (snapshot.webContainer) {
    if (snapshot.webContainer.status === 'error' && snapshot.webContainer.error) {
      items.push({
        severity: 'error',
        source: 'webcontainer',
        message: `WebContainer Error: ${snapshot.webContainer.error}`,
      });
    }
    const scopedLogs = extractWebContainerLogWindow(snapshot.webContainer.recentLogs || []);
    const firstErrIdx = scopedLogs.findIndex((line) => RUNTIME_ERROR_LINE_RE.test(line));
    if (firstErrIdx >= 0) {
      const contextStart = Math.max(0, firstErrIdx - 1);
      const errWindow = scopedLogs.slice(contextStart, contextStart + 25);
      items.push({
        severity: 'error',
        source: 'webcontainer',
        message: `WebContainer Output:\n${errWindow.join('\n')}`,
      });
    }
  }

  if (snapshot.terminal?.recentEntries?.length) {
    const failedTerminal = snapshot.terminal.recentEntries
      .filter(
        (e) =>
          e.command !== '[WebContainer]' &&
          (e.type === 'error' || RUNTIME_ERROR_LINE_RE.test(e.output))
      )
      .slice(-3);
    for (const entry of failedTerminal) {
      items.push({
        severity: 'error',
        source: 'terminal',
        message: `Terminal "$ ${entry.command}":\n${entry.output.slice(-1500)}`,
      });
    }
  }

  return items;
}

export function formatDiagnosticsReport(
  staticDiagnostics: WorkspaceDiagnostic[],
  runtimeSnapshot?: RuntimeDiagnosticsSnapshot
): string {
  const runtimeDiags = collectRuntimeDiagnostics(runtimeSnapshot);
  const all = [...staticDiagnostics, ...runtimeDiags];

  if (all.length === 0) {
    const wcStatus = runtimeSnapshot?.webContainer?.status || 'idle';
    return `No syntax, import, WebContainer, or Terminal errors detected (WebContainer: ${wcStatus}).`;
  }

  return all
    .map((d, idx) => {
      const loc = d.filePath
        ? `${d.filePath}${d.line ? `:${d.line}${d.column ? `:${d.column}` : ''}` : ''}`
        : d.source;
      return `[${idx + 1}] (${d.severity.toUpperCase()} / ${d.source}) ${loc}\n${d.message}${
        d.snippet ? `\n${d.snippet}` : ''
      }`;
    })
    .join('\n\n');
}
