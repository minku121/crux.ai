export type TechStack = 'auto' | 'html' | 'react' | 'nextjs' | 'node';
export type ConcreteStack = Exclude<TechStack, 'auto'>;

export interface ProjectFile {
  content: string;
  language: string;
}

export type ProjectFiles = Record<string, ProjectFile>;

export interface ParsedArtifactResult {
  files: ProjectFiles;
  shellCommands: string[];
  summaryText: string;
  title?: string;
  stack?: ConcreteStack;
}

export const STACK_LABELS: Record<TechStack, string> = {
  auto: 'Auto (AI Decides)',
  html: 'HTML / CSS / JS',
  react: 'React + Vite',
  nextjs: 'Next.js',
  node: 'Node.js / Express',
};

const EXT_LANGUAGE_MAP: Record<string, string> = {
  tsx: 'typescript',
  ts: 'typescript',
  jsx: 'javascript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  html: 'html',
  css: 'css',
  scss: 'scss',
  md: 'markdown',
  svg: 'xml',
  xml: 'xml',
  yml: 'yaml',
  yaml: 'yaml',
  sh: 'shell',
  env: 'plaintext',
  txt: 'plaintext',
};

export function getLanguageFromPath(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  return EXT_LANGUAGE_MAP[ext] || 'plaintext';
}

function stripOuterCodeFence(content: string): string {
  const trimmed = content.trim();
  const fenceMatch = trimmed.match(/^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/);
  if (fenceMatch) {
    return fenceMatch[1];
  }
  return trimmed;
}

function normalizeFilePath(filePath: string): string {
  return filePath
    .trim()
    .replace(/^\/home\/project\/?/, '')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

function normalizeStackName(raw?: string): ConcreteStack | undefined {
  if (!raw) return undefined;
  const val = raw.trim().toLowerCase();
  if (val === 'html' || val === 'vanilla' || val === 'html-css-js') return 'html';
  if (val === 'react' || val === 'vite' || val === 'react-vite') return 'react';
  if (val === 'next' || val === 'nextjs' || val === 'next.js') return 'nextjs';
  if (val === 'node' || val === 'nodejs' || val === 'express') return 'node';
  return undefined;
}

export function detectProjectStack(files: ProjectFiles): ConcreteStack {
  const paths = Object.keys(files);

  const pkgFile = files['package.json'];
  if (pkgFile) {
    try {
      const pkg = JSON.parse(pkgFile.content);
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (deps.next) return 'nextjs';
      if (deps.react || deps.vite) return 'react';
      if (
        deps.express ||
        deps.fastify ||
        deps.koa ||
        deps.hono ||
        pkg.scripts?.start?.includes('node ') ||
        pkg.main
      ) {
        return 'node';
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  if (
    paths.some(
      (p) =>
        p === 'app/page.tsx' ||
        p === 'src/app/page.tsx' ||
        p === 'next.config.mjs' ||
        p === 'next.config.ts'
    )
  ) {
    return 'nextjs';
  }
  if (
    paths.some(
      (p) =>
        p === 'src/App.tsx' ||
        p === 'src/App.jsx' ||
        p === 'vite.config.ts' ||
        p === 'vite.config.js'
    )
  ) {
    return 'react';
  }
  if (paths.some((p) => p === 'server.js' || p === 'server.ts' || (p === 'index.js' && !paths.includes('index.html')))) {
    return 'node';
  }
  if (paths.some((p) => p.endsWith('.html'))) {
    return 'html';
  }

  return 'react';
}

export function parseBoltArtifactResponse(rawInput: string): ParsedArtifactResult {
  let raw = rawInput || '';

  try {
    const parsedJson = JSON.parse(raw);
    if (parsedJson && typeof parsedJson.text === 'string') {
      raw = parsedJson.text;
    } else if (parsedJson && typeof parsedJson.response === 'string') {
      raw = parsedJson.response;
    }
  } catch {
    // Plain text / XML response
  }

  const files: ProjectFiles = {};
  const shellCommands: string[] = [];

  const titleMatch = raw.match(/<boltArtifact[^>]*\btitle=["']([^"']+)["'][^>]*>/i);
  const title = titleMatch?.[1];

  const stackMatch = raw.match(/<boltArtifact[^>]*\bstack=["']([^"']+)["'][^>]*>/i);
  const explicitStack = normalizeStackName(stackMatch?.[1]);

  // Match <boltAction ...>...</boltAction> regardless of attribute ordering or quote style
  const actionRegex = /<boltAction\b([^>]*)>([\s\S]*?)<\/boltAction>/gi;
  let match: RegExpExecArray | null;

  while ((match = actionRegex.exec(raw)) !== null) {
    const attrs = match[1];
    const body = match[2];

    const typeMatch = attrs.match(/\btype=["']([^"']+)["']/i);
    const filePathMatch = attrs.match(/\bfilePath=["']([^"']+)["']/i);
    const actionType = typeMatch?.[1]?.toLowerCase();

    if (actionType === 'file' && filePathMatch?.[1]) {
      const normalizedPath = normalizeFilePath(filePathMatch[1]);
      if (!normalizedPath) continue;
      files[normalizedPath] = {
        content: stripOuterCodeFence(body),
        language: getLanguageFromPath(normalizedPath),
      };
    } else if (actionType === 'shell') {
      const lines = body
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'));
      shellCommands.push(...lines);
    }
  }

  // Fallback: if model returned fenced code blocks with file headers instead of <boltAction>
  if (Object.keys(files).length === 0) {
    const namedBlockRegex =
      /(?:^|\n)(?:#{1,4}\s*`?([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+)`?|\*\*`?([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+)`?\*\*)\s*\n```[a-zA-Z0-9_-]*\n([\s\S]*?)```/g;
    let blockMatch: RegExpExecArray | null;
    while ((blockMatch = namedBlockRegex.exec(raw)) !== null) {
      const filePath = normalizeFilePath(blockMatch[1] || blockMatch[2] || '');
      const content = blockMatch[3].trim();
      if (filePath && content) {
        files[filePath] = {
          content,
          language: getLanguageFromPath(filePath),
        };
      }
    }
  }

  // Fallback for standalone HTML code block
  if (Object.keys(files).length === 0) {
    const htmlMatch = raw.match(/```html\n([\s\S]*?<!doctype html[\s\S]*?)```/i);
    if (htmlMatch?.[1]) {
      files['index.html'] = {
        content: htmlMatch[1].trim(),
        language: 'html',
      };
    }
  }

  // Extract human-readable summary outside <boltArtifact>...</boltArtifact>
  const summaryText = raw
    .replace(/<boltArtifact\b[^>]*>[\s\S]*?<\/boltArtifact>/gi, '')
    .replace(/<boltArtifact\b[^>]*>[\s\S]*/gi, '')
    .trim();

  const inferredStack =
    explicitStack || (Object.keys(files).length > 0 ? detectProjectStack(files) : undefined);

  return {
    files,
    shellCommands,
    summaryText,
    title,
    stack: inferredStack,
  };
}

export function pickPrimaryFile(files: ProjectFiles): string | null {
  const keys = Object.keys(files).filter((k) => !k.endsWith('/.folder') && !k.startsWith('__'));
  if (keys.length === 0) return null;

  const preferredOrder = [
    'src/App.tsx',
    'src/App.jsx',
    'app/page.tsx',
    'src/app/page.tsx',
    'pages/index.tsx',
    'server.js',
    'server.ts',
    'index.js',
    'index.html',
    'public/index.html',
    'src/pages/Home.tsx',
    'src/main.tsx',
    'src/main.jsx',
    'styles.css',
    'script.js',
    'src/index.css',
    'package.json',
  ];

  for (const candidate of preferredOrder) {
    if (files[candidate]) return candidate;
  }

  const firstSrc = keys.find((k) => k.startsWith('src/') && (k.endsWith('.tsx') || k.endsWith('.jsx')));
  if (firstSrc) return firstSrc;

  return keys[0];
}
