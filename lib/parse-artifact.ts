export type TechStack = 'auto' | 'html' | 'react' | 'nextjs' | 'node';
export type ConcreteStack = Exclude<TechStack, 'auto'>;

export interface ProjectFile {
  content: string;
  language: string;
}

export type ProjectFiles = Record<string, ProjectFile>;

const IMAGE_MIME_MAP: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  svg: 'image/svg+xml',
};

export function isImageFile(filePath: string): boolean {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  return ext in IMAGE_MIME_MAP;
}

export function isRasterImageFile(filePath: string): boolean {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  return ext in IMAGE_MIME_MAP && ext !== 'svg';
}

export function getImageMimeType(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  return IMAGE_MIME_MAP[ext] || 'image/png';
}

export function isDataUrl(content: string): boolean {
  return /^data:image\/[a-zA-Z0-9.+-]+;base64,/i.test(content.trim());
}

export function extractBase64FromDataUrl(content: string): string | null {
  const match = content.trim().match(/^data:[^;]+;base64,([\s\S]+)$/i);
  return match ? match[1].trim() : null;
}

export function toImageDataUrl(filePath: string, content: string): string {
  const trimmed = content.trim();
  if (trimmed.startsWith('data:image/')) {
    return trimmed;
  }
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  if (ext === 'svg') {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(content)}`;
  }
  return `data:${getImageMimeType(filePath)};base64,${trimmed}`;
}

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
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  webp: 'image',
  gif: 'image',
  bmp: 'image',
  ico: 'image',
  avif: 'image',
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

export function parseCruxArtifactResponse(rawInput: string): ParsedArtifactResult {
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

  const titleMatch = raw.match(/<(?:crux|bolt)Artifact[^>]*\btitle=["']([^"']+)["'][^>]*>/i);
  const title = titleMatch?.[1];

  const stackMatch = raw.match(/<(?:crux|bolt)Artifact[^>]*\bstack=["']([^"']+)["'][^>]*>/i);
  const explicitStack = normalizeStackName(stackMatch?.[1]);

  // Match <cruxAction ...>...</cruxAction> (and legacy <boltAction>) regardless of attribute ordering
  const actionRegex = /<(?:crux|bolt)Action\b([^>]*)>([\s\S]*?)<\/(?:crux|bolt)Action>/gi;
  let match: RegExpExecArray | null;

  while ((match = actionRegex.exec(raw)) !== null) {
    const attrs = match[1];
    const body = match[2];

    const typeMatch = attrs.match(/\btype=["']([^"']+)["']/i);
    const filePathMatch = attrs.match(/\b(?:filePath|path)=["']([^"']+)["']/i);
    const encodingMatch = attrs.match(/\bencoding=["']([^"']+)["']/i);
    const actionType = typeMatch?.[1]?.toLowerCase();
    const encoding = encodingMatch?.[1]?.toLowerCase();

    if (actionType === 'file' && filePathMatch?.[1]) {
      const normalizedPath = normalizeFilePath(filePathMatch[1]);
      if (!normalizedPath) continue;
      const stripped = stripOuterCodeFence(body);
      const isEncodedImage =
        isRasterImageFile(normalizedPath) && (encoding === 'base64' || isDataUrl(stripped));
      files[normalizedPath] = {
        content: isEncodedImage ? toImageDataUrl(normalizedPath, stripped) : stripped,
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

  // Extract human-readable summary outside <cruxArtifact>...</cruxArtifact> (or legacy <boltArtifact>)
  const summaryText = raw
    .replace(/<(?:crux|bolt)Artifact\b[^>]*>[\s\S]*?<\/(?:crux|bolt)Artifact>/gi, '')
    .replace(/<(?:crux|bolt)Artifact\b[^>]*>[\s\S]*/gi, '')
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

export const parseBoltArtifactResponse = parseCruxArtifactResponse;

export interface IncompleteActionInfo {
  type: string;
  filePath?: string;
  snippet: string;
}

export interface PartialArtifactCheckpoint {
  completedFiles: ProjectFiles;
  completedFilePaths: string[];
  completedShellCommands: string[];
  completedRawPrefix: string;
  incompleteAction: IncompleteActionInfo | null;
  hasArtifactTag: boolean;
  isCompleteArtifact: boolean;
  title?: string;
  stack?: ConcreteStack;
}

export function extractPartialArtifactCheckpoint(rawInput: string): PartialArtifactCheckpoint {
  const raw = rawInput || '';
  const openArtifactMatch = raw.match(/<(?:crux|bolt)Artifact\b[^>]*>/i);
  const hasArtifactTag = Boolean(openArtifactMatch);
  const hasClosedArtifact = /<\/(?:crux|bolt)Artifact>/i.test(raw);

  const actionMatches = Array.from(
    raw.matchAll(/<(?:crux|bolt)Action\b([^>]*)>[\s\S]*?<\/(?:crux|bolt)Action>/gi)
  );
  let completedRawPrefix = '';
  let trailing = '';

  if (actionMatches.length > 0) {
    const lastMatch = actionMatches[actionMatches.length - 1];
    const lastEnd = (lastMatch.index ?? 0) + lastMatch[0].length;
    completedRawPrefix = raw.slice(0, lastEnd);
    trailing = raw.slice(lastEnd);

    if (hasClosedArtifact && /<\/(?:crux|bolt)Artifact>/i.test(trailing)) {
      const closedIdx = raw.search(/<\/(?:crux|bolt)Artifact>/i);
      const closedTagLen = raw.slice(closedIdx).match(/^<\/(?:crux|bolt)Artifact>/i)?.[0].length || 15;
      const afterClose = raw.slice(closedIdx + closedTagLen);
      if (!/<(?:crux|bolt)Artifact\b/i.test(afterClose) && !/<(?:crux|bolt)Action\b/i.test(afterClose)) {
        completedRawPrefix = raw;
        trailing = '';
      }
    }
  } else if (openArtifactMatch && openArtifactMatch.index !== undefined) {
    const openEnd = openArtifactMatch.index + openArtifactMatch[0].length;
    completedRawPrefix = raw.slice(0, openEnd);
    trailing = raw.slice(openEnd);
  } else {
    completedRawPrefix = raw;
  }

  let incompleteAction: IncompleteActionInfo | null = null;
  if (trailing) {
    const unclosedMatch = trailing.match(/<(?:crux|bolt)Action\b([^>]*)>([\s\S]*)$/i);
    if (unclosedMatch) {
      const attrs = unclosedMatch[1] || '';
      const body = unclosedMatch[2] || '';
      const typeMatch = attrs.match(/\btype=["']([^"']+)["']/i);
      const filePathMatch = attrs.match(/\b(?:filePath|path)=["']([^"']+)["']/i);
      incompleteAction = {
        type: (typeMatch?.[1] || 'file').toLowerCase(),
        filePath: filePathMatch?.[1] ? normalizeFilePath(filePathMatch[1]) : undefined,
        snippet: body.length > 2500 ? body.slice(-2500) : body,
      };
    }
  }

  // Avoid triggering fenced HTML fallback on an incomplete <cruxArtifact> header alone
  const parsed =
    hasArtifactTag && actionMatches.length === 0
      ? {
          files: {},
          shellCommands: [],
          summaryText: '',
          title: openArtifactMatch?.[0].match(/\btitle=["']([^"']+)["']/i)?.[1],
          stack: normalizeStackName(openArtifactMatch?.[0].match(/\bstack=["']([^"']+)["']/i)?.[1]),
        }
      : parseCruxArtifactResponse(completedRawPrefix);

  const completedFilePaths = Object.keys(parsed.files);
  const isCompleteArtifact =
    !incompleteAction &&
    ((hasArtifactTag && hasClosedArtifact && /<\/(?:crux|bolt)Artifact>\s*[\s\S]*$/i.test(raw)) ||
      (!hasArtifactTag && !/<(?:crux|bolt)Action\b/i.test(raw) && raw.trim().length > 0));

  return {
    completedFiles: parsed.files,
    completedFilePaths,
    completedShellCommands: parsed.shellCommands,
    completedRawPrefix,
    incompleteAction,
    hasArtifactTag,
    isCompleteArtifact,
    title: parsed.title,
    stack: parsed.stack,
  };
}

export function mergeArtifactResponses(baseRaw: string, continuationRaw: string): string {
  const base = (baseRaw || '').trim();
  const cont = (continuationRaw || '').trim();
  if (!base) return cont;
  if (!cont) return base;

  const baseCheckpoint = extractPartialArtifactCheckpoint(base);
  const contOpenMatch = cont.match(/<(?:crux|bolt)Artifact\b[^>]*>/i);

  if (baseCheckpoint.hasArtifactTag) {
    let basePrefix = baseCheckpoint.completedRawPrefix
      .replace(/<\/(?:crux|bolt)Artifact>[\s\S]*$/i, '')
      .trimEnd();
    if (!/<(?:crux|bolt)Artifact\b/i.test(basePrefix) && contOpenMatch) {
      basePrefix = `${basePrefix}\n${contOpenMatch[0]}`.trim();
    }

    let contBody = cont;
    let postSummary = '';

    if (contOpenMatch && contOpenMatch.index !== undefined) {
      const start = contOpenMatch.index + contOpenMatch[0].length;
      const rest = cont.slice(start);
      const closeMatch = rest.match(/<\/(?:crux|bolt)Artifact>/i);
      if (closeMatch && closeMatch.index !== undefined) {
        contBody = rest.slice(0, closeMatch.index).trim();
        postSummary = rest.slice(closeMatch.index + closeMatch[0].length).trim();
      } else {
        contBody = rest.trim();
      }
    } else {
      const closeMatch = cont.match(/<\/(?:crux|bolt)Artifact>/i);
      if (closeMatch && closeMatch.index !== undefined) {
        contBody = cont.slice(0, closeMatch.index).trim();
        postSummary = cont.slice(closeMatch.index + closeMatch[0].length).trim();
      }
    }

    const contHasClose = /<\/(?:crux|bolt)Artifact>/i.test(cont);
    const closeTag = /<boltArtifact\b/i.test(basePrefix) ? '</boltArtifact>' : '</cruxArtifact>';
    const parts = [basePrefix];
    if (contBody) parts.push(contBody);
    if (contHasClose) parts.push(closeTag);
    if (postSummary) parts.push('', postSummary);
    return parts.join('\n');
  }

  return `${base}\n\n${cont}`;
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

  const firstCode = keys.find((k) => !isRasterImageFile(k));
  if (firstCode) return firstCode;

  return keys[0];
}
