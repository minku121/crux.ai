import { BASE_PROMPT, CONTINUE_PROMPT, getSystemPrompt } from '@/prompts/system-prompt';
import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenerativeAI, type Part } from '@google/generative-ai';
import { deflateSync } from 'zlib';
import {
  extractPartialArtifactCheckpoint,
  isDataUrl,
  isRasterImageFile,
  mergeArtifactResponses,
  type PartialArtifactCheckpoint,
  type TechStack,
} from '@/lib/parse-artifact';
import { uploadBase64ToImgBB } from '@/lib/imgbb';

type WorkspaceFileMap = Record<string, { content: string; language?: string }>;

interface ChatHistoryItem {
  role: 'user' | 'assistant' | 'model';
  content: string;
}

interface ImageAttachment {
  name?: string;
  mimeType: string;
  data: string;
}

interface HostedImageLink {
  path: string;
  url: string;
}

interface RequestBody {
  prompt?: string;
  images?: ImageAttachment[];
  history?: ChatHistoryItem[];
  currentFiles?: WorkspaceFileMap;
  partialResponse?: string;
  resumeAttempt?: number;
  stack?: TechStack;
  apiKey?: string;
  imgbbApiKey?: string;
  model?: string;
  stream?: boolean;
}

type StreamEvent =
  | { type: 'decision'; id: string; label: string; detail?: string }
  | { type: 'progress'; chars: number }
  | { type: 'heartbeat'; elapsedMs: number }
  | { type: 'partial'; text: string; completedFilesCount: number; chars: number }
  | { type: 'retry'; attempt: number; maxAttempts: number; code: string; message: string }
  | { type: 'uploaded_images'; images: Array<{ name: string; url: string }> }
  | {
      type: 'done';
      text: string;
      model: string;
      requestedStack: TechStack;
      generatedImageLinks?: HostedImageLink[];
    }
  | {
      type: 'error';
      error: string;
      code?: string;
      retryable?: boolean;
      partialText?: string;
    };

class StreamStallError extends Error {
  constructor(message = 'stream_stalled: AI stream paused with no response data') {
    super(message);
    this.name = 'StreamStallError';
  }
}

const NON_RETRYABLE_ERROR_CODES = new Set([
  'MISSING_API_KEY',
  'INVALID_API_KEY',
  'CONTENT_BLOCKED',
  'REQUEST_TOO_LARGE',
  'CLIENT_ABORTED',
]);

const FIRST_CHUNK_TIMEOUT_MS = 38_000;
const INTER_CHUNK_STALL_TIMEOUT_MS = 22_000;
const HEARTBEAT_INTERVAL_MS = 4_000;

function isFallbackEligibleError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('404') ||
    msg.includes('503') ||
    msg.includes('not found') ||
    msg.includes('not supported') ||
    msg.includes('no longer available') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded')
  );
}

function classifyError(error: unknown): { message: string; code: string; status: number } {
  if (error instanceof StreamStallError) {
    return {
      message: 'Response paused while generating. Keeping completed code and retrying...',
      code: 'STREAM_STALLED',
      status: 504,
    };
  }

  const raw = (error instanceof Error ? error.message : String(error || '')).toLowerCase();

  if (raw.includes('stream_stalled')) {
    return {
      message: 'Response paused while generating. Keeping completed code and retrying...',
      code: 'STREAM_STALLED',
      status: 504,
    };
  }

  if (
    raw.includes('api_key_invalid') ||
    raw.includes('api key not valid') ||
    raw.includes('401') ||
    raw.includes('403') ||
    raw.includes('permission_denied') ||
    raw.includes('unauthenticated')
  ) {
    return {
      message: 'Access key is missing or invalid. Please check your key in Settings.',
      code: 'INVALID_API_KEY',
      status: 401,
    };
  }

  if (
    raw.includes('429') ||
    raw.includes('resource_exhausted') ||
    raw.includes('quota') ||
    raw.includes('rate limit') ||
    raw.includes('too many requests')
  ) {
    return {
      message: 'Usage limit reached. Please wait a moment and try again.',
      code: 'RATE_LIMIT',
      status: 429,
    };
  }

  if (
    raw.includes('503') ||
    raw.includes('502') ||
    raw.includes('504') ||
    raw.includes('unavailable') ||
    raw.includes('overloaded') ||
    raw.includes('high demand') ||
    raw.includes('timeout') ||
    raw.includes('timed out') ||
    raw.includes('fetch failed') ||
    raw.includes('econnreset') ||
    raw.includes('epipe') ||
    raw.includes('socket') ||
    raw.includes('network')
  ) {
    return {
      message: 'Crux AI is temporarily busy. Please try again in a few seconds.',
      code: 'SERVICE_BUSY',
      status: 503,
    };
  }

  if (
    raw.includes('safety') ||
    raw.includes('recitation') ||
    raw.includes('prohibited') ||
    raw.includes('blocked')
  ) {
    return {
      message: 'Unable to fulfill that request. Please rephrase and try again.',
      code: 'CONTENT_BLOCKED',
      status: 400,
    };
  }

  if (raw.includes('413') || raw.includes('too large') || raw.includes('context length')) {
    return {
      message: 'Request is too large. Try shortening your prompt or removing extra attachments.',
      code: 'REQUEST_TOO_LARGE',
      status: 400,
    };
  }

  return {
    message: 'Something went wrong while generating your response. Please try again.',
    code: 'AI_ERROR',
    status: 500,
  };
}

function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function buildRetryNoticeMessage(code: string, completedFileCount: number, attempt: number, maxAttempts: number): string {
  const savedLabel =
    completedFileCount > 0
      ? `Saved ${completedFileCount} completed file${completedFileCount === 1 ? '' : 's'}`
      : 'Preserving partial progress';

  if (code === 'STREAM_STALLED') {
    return `AI stream paused with no response — ${savedLabel}. Retrying from checkpoint (${attempt}/${maxAttempts})...`;
  }
  if (code === 'RATE_LIMIT') {
    return `AI rate limit hit — ${savedLabel}. Waiting briefly and continuing (${attempt}/${maxAttempts})...`;
  }
  return `AI connection interrupted — ${savedLabel}. Retrying remaining code (${attempt}/${maxAttempts})...`;
}

function buildResumeInstruction(
  originalPrompt: string,
  checkpoint: PartialArtifactCheckpoint,
  stack: TechStack,
  filesContextStr: string,
  hostedUserImages: Array<{ name: string; url: string }>
): string {
  const completedList =
    checkpoint.completedFilePaths.length > 0
      ? checkpoint.completedFilePaths.map((p) => `- ${p}`).join('\n')
      : '(none completed yet)';

    const interruptedSection = checkpoint.incompleteAction
    ? `\nInterrupted action in progress:\n- type: ${checkpoint.incompleteAction.type}${
        checkpoint.incompleteAction.filePath ? `\n- filePath: ${checkpoint.incompleteAction.filePath}` : ''
      }\nTail of partial content already drafted before interruption:\n\`\`\`\n${checkpoint.incompleteAction.snippet}\n\`\`\`\nPlease write the complete, valid version of that interrupted file (if needed) along with all remaining files.`
    : '\nNo incomplete file tail remained; continue with the remaining files and setup steps.';

  const hostedList =
    hostedUserImages.length > 0
      ? '\nHosted ImgBB URLs for the attached image(s):\n' +
        hostedUserImages.map((img, idx) => `- Image ${idx + 1} (${img.name}): ${img.url}`).join('\n')
      : '';

  return `${filesContextStr}Requested stack mode: ${stack}${hostedList}

Original user request:
${originalPrompt}

CONTINUATION / RECOVERY MODE:
Your earlier generation pass was interrupted before finishing.
The following completed files have ALREADY been saved into <current_workspace_files>:
${completedList}
${interruptedSection}

INSTRUCTIONS FOR THIS CONTINUATION PASS:
1. Do NOT regenerate already-completed files unless a fix/update is strictly required (for example wiring imports to new components).
2. Divide any large remaining UI or logic into clean, focused files so generation finishes reliably without timing out.
3. Wrap ONLY the remaining/updated <cruxAction> blocks inside a single <cruxArtifact id="project-update" title="${
    checkpoint.title || 'Project Continuation'
  }" stack="${checkpoint.stack || stack}">...</cruxArtifact>.
4. Close every <cruxAction> and close </cruxArtifact>, followed by a short summary.`;
}

const CRUX_MODEL_TIERS: Record<string, { label: string; models: string[] }> = {
  'crux-fast': {
    label: 'Crux Fast',
    models: ['gemini-3.5-flash-lite', 'gemini-flash-latest', 'gemini-3.5-flash'],
  },
  'crux-simple': {
    label: 'Crux Simple',
    models: ['gemini-3.5-flash', 'gemini-3.6-flash', 'gemini-flash-latest'],
  },
  'crux-advance': {
    label: 'Crux Advance',
    models: ['gemini-pro-latest', 'gemini-3.6-flash', 'gemini-3.5-flash'],
  },
};

function resolveModelTier(requested?: string): { tierId: string; label: string; models: string[] } {
  const key = requested?.trim().toLowerCase() || '';
  if (key && CRUX_MODEL_TIERS[key]) {
    return { tierId: key, ...CRUX_MODEL_TIERS[key] };
  }
  return { tierId: 'crux-simple', ...CRUX_MODEL_TIERS['crux-simple'] };
}

const IMAGE_GENERATION_MODELS = [
  'gemini-2.5-flash-image',
  'gemini-3.1-flash-image-preview',
  'gemini-2.0-flash-exp-image-generation',
];

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createFallbackGradientPng(seedText: string): string {
  const width = 512;
  const height = 320;
  let hash = 2166136261;
  for (let i = 0; i < seedText.length; i++) {
    hash ^= seedText.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const r1 = 35 + ((hash >>> 0) % 90);
  const g1 = 45 + ((hash >>> 8) % 95);
  const b1 = 95 + ((hash >>> 16) % 120);
  const r2 = 120 + ((hash >>> 4) % 110);
  const g2 = 70 + ((hash >>> 12) % 110);
  const b2 = 150 + ((hash >>> 20) % 90);

  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0; // filter type None
    const ty = y / (height - 1);
    for (let x = 0; x < width; x++) {
      const tx = x / (width - 1);
      const t = tx * 0.65 + ty * 0.35;
      const px = rowOffset + 1 + x * 3;
      raw[px] = Math.round(r1 + (r2 - r1) * t);
      raw[px + 1] = Math.round(g1 + (g2 - g1) * t);
      raw[px + 2] = Math.round(b1 + (b2 - b1) * t);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const pngBuffer = Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', deflateSync(raw)),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${pngBuffer.toString('base64')}`;
}

async function generateImageWithGemini(
  apiKey: string,
  imagePrompt: string
): Promise<{ dataUrl: string; modelUsed?: string; isFallback: boolean }> {
  for (const imgModel of IMAGE_GENERATION_MODELS) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${imgModel}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: imagePrompt }] }],
            generationConfig: {
              responseModalities: ['TEXT', 'IMAGE'],
            },
          }),
        }
      );

      if (!res.ok) continue;
      const json = await res.json();
      const parts = json?.candidates?.[0]?.content?.parts;
      if (!Array.isArray(parts)) continue;

      for (const part of parts) {
        const inline = part?.inlineData;
        if (inline?.data && typeof inline.data === 'string') {
          const mime =
            typeof inline.mimeType === 'string' && inline.mimeType.startsWith('image/')
              ? inline.mimeType
              : 'image/png';
          return {
            dataUrl: `data:${mime};base64,${inline.data}`,
            modelUsed: imgModel,
            isFallback: false,
          };
        }
      }
    } catch {
      // Try next image-capable model
    }
  }

  return {
    dataUrl: createFallbackGradientPng(imagePrompt),
    isFallback: true,
  };
}

async function resolveImageActionsInText(
  rawText: string,
  apiKey: string,
  imgbbKey: string,
  onDecision?: (label: string, detail?: string) => void
): Promise<{ text: string; hostedLinks: HostedImageLink[] }> {
  const imageTagRegex = /<(?:crux|bolt)Action\b([^>]*\btype=["']image["'][^>]*)>([\s\S]*?)<\/(?:crux|bolt)Action>/gi;
  const matches = Array.from(rawText.matchAll(imageTagRegex));
  if (matches.length === 0) return { text: rawText, hostedLinks: [] };

  let updated = rawText;
  const hostedLinks: HostedImageLink[] = [];

  for (const match of matches.slice(0, 6)) {
    const fullTag = match[0];
    const attrs = match[1];
    const promptBody = match[2].trim();
    const pathMatch = attrs.match(/\bfilePath=["']([^"']+)["']/i);
    const filePath = pathMatch?.[1]?.trim() || 'public/images/generated.png';

    onDecision?.(`Generating image ${filePath}`);
    const generated = await generateImageWithGemini(apiKey, promptBody || `Visual asset for ${filePath}`);
    onDecision?.(
      generated.isFallback ? `Prepared fallback visual ${filePath}` : `Generated image ${filePath}`
    );

    if (imgbbKey && !generated.isFallback) {
      const uploaded = await uploadBase64ToImgBB(generated.dataUrl, imgbbKey, filePath.split('/').pop());
      if (uploaded) {
        hostedLinks.push({ path: filePath, url: uploaded.url });
        onDecision?.(`Hosted ${filePath} on ImgBB`, uploaded.url);
      }
    }

    const replacement = `<cruxAction type="file" filePath="${filePath}" encoding="base64">${generated.dataUrl}</cruxAction>`;
    updated = updated.replace(fullTag, replacement);
  }

  return { text: updated, hostedLinks };
}

function getStackInstruction(stack: TechStack = 'auto'): string {
  switch (stack) {
    case 'html':
      return `TARGET STACK: Vanilla HTML + CSS + JavaScript ONLY.
- Set stack="html" on the <cruxArtifact> tag: <cruxArtifact id="..." title="..." stack="html">.
- Do NOT use React, Vite, TypeScript, JSX, or npm/package.json.
- Generate clean, self-contained vanilla files: index.html, styles.css, script.js (linked via <link rel="stylesheet" href="styles.css"> and <script src="script.js"></script>).`;

    case 'react':
      return `TARGET STACK: React + Vite + TypeScript + Tailwind CSS.
- Set stack="react" on the <cruxArtifact> tag: <cruxArtifact id="..." title="..." stack="react">.
- Use React 18 functional components, Tailwind CSS classes, and lucide-react icons.
- Use ONLY real, verified npm version ranges in package.json (for example: "react": "^18.3.1", "react-dom": "^18.3.1", "lucide-react": "^0.454.0", "vite": "^5.4.2", "@vitejs/plugin-react": "^4.3.1", "@types/react": "^18.3.0", "@types/react-dom": "^18.3.0", "tailwindcss": "^3.4.14", "postcss": "^8.4.47", "autoprefixer": "^10.4.20", "typescript": "^5.5.3"). NEVER guess nonexistent patch versions like .12 on @types/react-dom.
- ALWAYS include postcss.config.js, tailwind.config.js (with content covering ./index.html and ./src/**/*.{js,ts,jsx,tsx}), src/index.css (@tailwind base; @tailwind components; @tailwind utilities;), and import './index.css' in src/main.tsx so styles work in WebContainer.
- Include package.json ("scripts": { "dev": "vite --host", "build": "vite build" }), vite.config.ts, index.html, src/main.tsx, src/index.css, and src/App.tsx (plus modular src/components/* files).
- Include clean shell commands at the end:
  <cruxAction type="shell">npm install</cruxAction>
  <cruxAction type="shell">npm run dev</cruxAction>`;

    case 'nextjs':
      return `TARGET STACK: Next.js (App Router) + TypeScript + Tailwind CSS.
- Set stack="nextjs" on the <cruxArtifact> tag: <cruxArtifact id="..." title="..." stack="nextjs">.
- Include package.json (with next, react, react-dom, "tailwindcss": "^3.4.14", "postcss": "^8.4.47", "autoprefixer": "^10.4.20", lucide-react, "scripts": { "dev": "next dev", "build": "next build", "start": "next start" }), postcss.config.js, tailwind.config.js, app/layout.tsx (importing './globals.css'), app/globals.css, and app/page.tsx (plus any components or app/api/* routes).
- Mark interactive client components with 'use client'; at the top.
- Include clean shell commands:
  <cruxAction type="shell">npm install</cruxAction>
  <cruxAction type="shell">npm run dev</cruxAction>`;

    case 'node':
      return `TARGET STACK: Node.js (+ Express if web/API server).
- Set stack="node" on the <cruxArtifact> tag: <cruxArtifact id="..." title="..." stack="node">.
- Use pure-JS packages compatible with WebContainer (e.g., express, cors, uuid — NEVER sqlite3/bcrypt/sharp native bindings).
- Include package.json with dependencies and "scripts": { "dev": "node server.js", "start": "node server.js" }, plus server.js (or index.js), and public/index.html if the app has a web frontend.
- ALWAYS include explicit shell commands at the end (one command per tag):
  <cruxAction type="shell">npm install</cruxAction>
  <cruxAction type="shell">npm start</cruxAction>`;

    case 'auto':
    default:
      return `TARGET STACK: AUTO (You decide the best stack for the user's request!).
- Choose the single best stack from: "html", "react", "nextjs", or "node":
  - Choose "html" (vanilla index.html, styles.css, script.js) for simple static sites, portfolios, animations, canvas games, or lightweight pages where no framework is needed.
  - Choose "react" (Vite + React + TypeScript + Tailwind) for interactive single-page web apps, dashboards, tools, or UI-rich apps.
  - Choose "nextjs" (Next.js App Router + Tailwind) when the user asks for Next.js, multi-page SSR/App Router apps, or full-stack React with API routes.
  - Choose "node" (Node.js / Express) when the user asks for a backend server, REST API, CLI tool, or Node.js script (include public/index.html if a UI is helpful).
- If the user is asking for an incremental change to the existing <current_workspace_files>, keep the existing stack unless they ask to switch.
- ALWAYS declare your chosen stack on the opening tag: <cruxArtifact id="..." title="..." stack="html|react|nextjs|node">.
- ALWAYS output all root entry files required for your chosen stack (including postcss.config.js + tailwind.config.js + CSS imports when using Tailwind) AND clean <cruxAction type="shell"> commands (npm install, npm run dev / npm start) when using package.json.`;
  }
}

function buildSystemInstruction(stack: TechStack): string {
  return `${getSystemPrompt('/home/project')}

${BASE_PROMPT}

${getStackInstruction(stack)}

CRITICAL RESPONSE RULES:
- Wrap all generated or updated files and shell commands inside a single <cruxArtifact id="project-update" title="..." stack="...">...</cruxArtifact>.
- Every code/text/SVG file must use <cruxAction type="file" filePath="relative/path.ext">FULL_FILE_CONTENT</cruxAction>.
- For raster images (banners, photos, artwork, avatars, textures, or standalone image requests), emit <cruxAction type="image" filePath="public/images/example.png">Detailed visual prompt for the image</cruxAction> (for plain HTML projects, use "images/example.png") and reference that path in your HTML/CSS/React code (e.g. "/images/example.png" or "./images/example.png").
- For vector logos, icons, and diagrams, emit <cruxAction type="file" filePath="public/logo.svg">...</cruxAction> with inline SVG markup.
- Never put markdown \`\`\` fences inside <cruxAction> tags.
- Always provide complete, runnable code with no TODOs or truncated placeholders.
- Keep explanations concise outside the <cruxArtifact> tag.`;
}

function buildFilesContext(currentFiles?: Record<string, { content: string; language?: string }>): string {
  if (!currentFiles) return '';
  const entries = Object.entries(currentFiles).filter(
    ([path]) =>
      !path.includes('node_modules/') &&
      !path.endsWith('package-lock.json') &&
      !path.endsWith('/.folder') &&
      !path.startsWith('__')
  );
  if (entries.length === 0) return '';

  const maxTotalChars = 35000;
  let total = 0;
  const parts: string[] = [];

  for (const [path, file] of entries) {
    const content = file?.content ?? '';
    if (isDataUrl(content) || isRasterImageFile(path)) {
      parts.push(`--- ${path} (image asset available in workspace) ---`);
      continue;
    }
    if (total + content.length > maxTotalChars) {
      parts.push(`--- ${path} (truncated, ${content.length} chars) ---`);
      continue;
    }
    total += content.length;
    parts.push(`--- ${path} ---\n${content}`);
  }

  return `\n\n<current_workspace_files>\n${parts.join('\n\n')}\n</current_workspace_files>\n`;
}

function normalizeHistory(history: ChatHistoryItem[] = []) {
  const formatted: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

  for (const msg of history) {
    const text = typeof msg?.content === 'string' ? msg.content.trim() : '';
    if (!text) continue;

    const role: 'user' | 'model' = msg.role === 'user' ? 'user' : 'model';

    if (formatted.length === 0 && role !== 'user') continue;

    const prev = formatted[formatted.length - 1];
    if (prev && prev.role === role) {
      prev.parts[0].text += `\n\n${text}`;
    } else {
      formatted.push({ role, parts: [{ text }] });
    }
  }

  if (formatted.length > 0 && formatted[formatted.length - 1].role === 'user') {
    formatted.pop();
  }

  return formatted;
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as RequestBody;
    const prompt = body.prompt?.trim() || '';
    const stack: TechStack = body.stack || 'auto';
    const validImages = (Array.isArray(body.images) ? body.images : [])
      .slice(0, 4)
      .map((img) => ({
        name: img?.name,
        mimeType: typeof img?.mimeType === 'string' && img.mimeType.startsWith('image/') ? img.mimeType : 'image/png',
        data: typeof img?.data === 'string' ? img.data.replace(/^data:[^;]+;base64,/, '').trim() : '',
      }))
      .filter((img) => img.data.length > 0);

    if (!prompt && validImages.length === 0) {
      return NextResponse.json({ error: 'Prompt or image is required.' }, { status: 400 });
    }

    const resolvedApiKey = process.env.GEMINI_API_KEY?.trim() || body.apiKey?.trim() || '';
    const resolvedImgbbKey = process.env.IMGBB_API_KEY?.trim() || body.imgbbApiKey?.trim() || '';
    if (!resolvedApiKey) {
      return NextResponse.json(
        {
          error: 'Access key is not configured. Add your key in Settings to continue.',
          code: 'MISSING_API_KEY',
        },
        { status: 400 }
      );
    }

    const genAI = new GoogleGenerativeAI(resolvedApiKey);
    const systemInstruction = buildSystemInstruction(stack);
    const formattedHistory = normalizeHistory(body.history);
    const initialCheckpoint = body.partialResponse?.trim()
      ? extractPartialArtifactCheckpoint(body.partialResponse)
      : null;

    const baseFiles: WorkspaceFileMap = {
      ...(body.currentFiles || {}),
      ...(initialCheckpoint?.completedFiles || {}),
    };

    const effectivePrompt =
      prompt ||
      'Implement or replicate the UI, layout, typography, color palette, and interactive behavior shown in the attached reference image(s).';

    const buildUserParts = (
      hostedUserImages: Array<{ name: string; url: string }>,
      filesForPrompt: WorkspaceFileMap = baseFiles,
      checkpoint?: PartialArtifactCheckpoint | null
    ): Array<string | Part> => {
      const dynamicFilesContext = buildFilesContext(filesForPrompt);
      if (checkpoint && (checkpoint.completedFilePaths.length > 0 || checkpoint.incompleteAction || checkpoint.hasArtifactTag)) {
        const resumeText = buildResumeInstruction(
          effectivePrompt,
          checkpoint,
          stack,
          dynamicFilesContext,
          hostedUserImages
        );
        return [
          resumeText,
          ...validImages.map((img) => ({
            inlineData: {
              mimeType: img.mimeType,
              data: img.data,
            },
          })),
        ];
      }

      let imageInstruction = '';
      if (validImages.length > 0) {
        const hostedList =
          hostedUserImages.length > 0
            ? '\nHosted ImgBB URLs for the attached image(s):\n' +
              hostedUserImages.map((img, idx) => `- Image ${idx + 1} (${img.name}): ${img.url}`).join('\n') +
              '\nIf the user asks to use, embed, display, or reference their attached image in the website/app (e.g. hero image, avatar, logo, product card, CSS background), use these exact ImgBB URL(s) directly in <img src="..."> or CSS url(...).'
            : '';
        imageInstruction = `\nReference image(s) attached (${validImages.length}): analyze the visual hierarchy, layout, colors, spacing, and components carefully.${hostedList}`;
      }
      const text = `${dynamicFilesContext}Requested stack mode: ${stack}${imageInstruction}\nUser request: ${effectivePrompt}`;
      return [
        text,
        ...validImages.map((img) => ({
          inlineData: {
            mimeType: img.mimeType,
            data: img.data,
          },
        })),
      ];
    };

    const selectedTier = resolveModelTier(body.model);
    const candidateModels = selectedTier.models;

    if (body.stream) {
      const encoder = new TextEncoder();
      const workspaceFileCount = Object.keys(baseFiles).filter(
        (p) => !p.endsWith('/.folder') && !p.startsWith('__') && !p.includes('node_modules/')
      ).length;

      const readable = new ReadableStream({
        async start(controller) {
          const emit = (event: StreamEvent) => {
            if (req.signal.aborted) return;
            try {
              controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
            } catch {
              // Stream controller already closed
            }
          };

          let decisionSeq = 0;
          const emitDecision = (label: string, detail?: string) => {
            decisionSeq += 1;
            emit({ type: 'decision', id: `d-${decisionSeq}`, label, detail });
          };

          let accumulatedRaw = initialCheckpoint?.completedRawPrefix || '';
          let workingFiles: WorkspaceFileMap = { ...baseFiles };

          try {
            const contextParts = [
              workspaceFileCount > 0 ? `${workspaceFileCount} files` : 'blank workspace',
              validImages.length > 0 ? `${validImages.length} image${validImages.length === 1 ? '' : 's'}` : null,
              `mode ${stack}`,
            ].filter(Boolean);
            emitDecision('Prepared workspace context', contextParts.join(' · '));

            if (initialCheckpoint && initialCheckpoint.completedFilePaths.length > 0) {
              emitDecision(
                'Resuming from checkpoint',
                `${initialCheckpoint.completedFilePaths.length} saved file${
                  initialCheckpoint.completedFilePaths.length === 1 ? '' : 's'
                }`
              );
            }

            const uploadedUserImages: Array<{ name: string; url: string }> = [];
            if (validImages.length > 0 && resolvedImgbbKey) {
              for (let idx = 0; idx < validImages.length; idx++) {
                const img = validImages[idx];
                const imgName = img.name || `image-${idx + 1}`;
                emitDecision(`Uploading ${imgName} to ImgBB`);
                const uploaded = await uploadBase64ToImgBB(img.data, resolvedImgbbKey, imgName);
                if (uploaded) {
                  uploadedUserImages.push({ name: imgName, url: uploaded.url });
                  emitDecision(`ImgBB ready: ${imgName}`, uploaded.url);
                }
              }
              if (uploadedUserImages.length > 0) {
                emit({ type: 'uploaded_images', images: uploadedUserImages });
              }
            }

            emitDecision('Selected model', selectedTier.label);

            let lastError: unknown = null;
            let modelIdx = 0;
            const maxAttempts = Math.max(candidateModels.length, 3);
            let activeCheckpoint: PartialArtifactCheckpoint | null = initialCheckpoint;
            const streamStartTime = Date.now();
            let lastPartialFileCount = initialCheckpoint?.completedFilePaths.length || 0;

            for (let attempt = 0; attempt < maxAttempts; attempt++) {
              if (req.signal.aborted) {
                throw new Error('client_aborted');
              }

              const modelName = candidateModels[Math.min(modelIdx, candidateModels.length - 1)];
              let passText = '';
              let detectedArtifact = false;
              const seenFiles = new Set<string>(Object.keys(workingFiles));
              let seenShellCommands = 0;
              let lastProgressEmit = 0;

              const scanDecisions = () => {
                if (!detectedArtifact) {
                  const artifactMatch = passText.match(/<(?:crux|bolt)Artifact\b([^>]*)>/i);
                  if (artifactMatch) {
                    detectedArtifact = true;
                    const attrs = artifactMatch[1];
                    const stackMatch = attrs.match(/stack=["']([^"']+)["']/i);
                    const titleMatch = attrs.match(/title=["']([^"']+)["']/i);
                    emitDecision(
                      stackMatch ? `Selected stack: ${stackMatch[1]}` : 'Structuring workspace update',
                      titleMatch?.[1]
                    );
                  }
                }

                const fileRegex = /<(?:crux|bolt)Action\b[^>]*type=["'](?:file|image)["'][^>]*>/gi;
                let match: RegExpExecArray | null;
                while ((match = fileRegex.exec(passText)) !== null) {
                  const pathMatch = match[0].match(/(?:filePath|path)=["']([^"']+)["']/i);
                  const filePath = pathMatch?.[1];
                  if (filePath && !seenFiles.has(filePath)) {
                    seenFiles.add(filePath);
                    const isImgTag = /type=["']image["']/i.test(match[0]);
                    emitDecision(isImgTag ? `Planned image ${filePath}` : `Writing ${filePath}`);
                  }
                }

                const shellMatches = passText.match(
                  /<(?:crux|bolt)Action\b[^>]*type=["']shell["'][^>]*>([\s\S]*?)<\/(?:crux|bolt)Action>/gi
                );
                if (shellMatches && shellMatches.length > seenShellCommands) {
                  for (let s = seenShellCommands; s < shellMatches.length; s++) {
                    const cmd = shellMatches[s].replace(/<\/?(?:crux|bolt)Action[^>]*>/gi, '').trim();
                    if (cmd) {
                      emitDecision('Queued shell command', cmd);
                    }
                  }
                  seenShellCommands = shellMatches.length;
                }

                // Emit incremental partial checkpoints whenever a new </cruxAction> closes
                const combinedSoFar = accumulatedRaw ? mergeArtifactResponses(accumulatedRaw, passText) : passText;
                const closedCount = (combinedSoFar.match(/<\/(?:crux|bolt)Action>/gi) || []).length;
                if (closedCount > lastPartialFileCount) {
                  const snap = extractPartialArtifactCheckpoint(combinedSoFar);
                  if (snap.completedFilePaths.length > lastPartialFileCount) {
                    lastPartialFileCount = snap.completedFilePaths.length;
                    emit({
                      type: 'partial',
                      text: snap.completedRawPrefix,
                      completedFilesCount: snap.completedFilePaths.length,
                      chars: combinedSoFar.length,
                    });
                  }
                }
              };

              try {
                const model = genAI.getGenerativeModel({
                  model: modelName,
                  systemInstruction,
                });

                const chat = model.startChat({
                  history: formattedHistory,
                });

                const consumeStream = async (messageInput: string | Array<string | Part>) => {
                  let streamTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
                  const heartbeatTimer = setInterval(() => {
                    emit({ type: 'heartbeat', elapsedMs: Date.now() - streamStartTime });
                  }, HEARTBEAT_INTERVAL_MS);

                  const sendWithInitialTimeout = Promise.race([
                    chat.sendMessageStream(messageInput),
                    new Promise<never>((_, reject) => {
                      streamTimeoutTimer = setTimeout(() => {
                        reject(new StreamStallError('stream_stalled: Timed out waiting for AI stream start'));
                      }, FIRST_CHUNK_TIMEOUT_MS);
                    }),
                  ]);

                  let streamResult: Awaited<ReturnType<typeof chat.sendMessageStream>>;
                  try {
                    streamResult = await sendWithInitialTimeout;
                  } finally {
                    if (streamTimeoutTimer) {
                      clearTimeout(streamTimeoutTimer);
                      streamTimeoutTimer = null;
                    }
                  }

                  const iterator = streamResult.stream[Symbol.asyncIterator]();
                  let hasReceivedChunk = false;

                  try {
                    while (true) {
                      if (req.signal.aborted) {
                        throw new Error('client_aborted');
                      }

                      const waitMs = hasReceivedChunk ? INTER_CHUNK_STALL_TIMEOUT_MS : FIRST_CHUNK_TIMEOUT_MS;
                      const nextResult = await Promise.race([
                        iterator.next(),
                        new Promise<never>((_, reject) => {
                          streamTimeoutTimer = setTimeout(() => {
                            reject(new StreamStallError());
                          }, waitMs);
                        }),
                      ]);

                      if (streamTimeoutTimer) {
                        clearTimeout(streamTimeoutTimer);
                        streamTimeoutTimer = null;
                      }

                      if (nextResult.done) break;

                      const chunkText = nextResult.value.text();
                      if (!chunkText) continue;

                      hasReceivedChunk = true;
                      passText += chunkText;
                      scanDecisions();

                      const now = Date.now();
                      if (now - lastProgressEmit >= 120) {
                        lastProgressEmit = now;
                        const totalChars = accumulatedRaw.length + passText.length;
                        emit({ type: 'progress', chars: totalChars });
                      }
                    }

                    emit({ type: 'progress', chars: accumulatedRaw.length + passText.length });
                    return await Promise.race([
                      streamResult.response,
                      new Promise<never>((_, reject) => {
                        streamTimeoutTimer = setTimeout(() => {
                          reject(new StreamStallError('stream_stalled: Timed out finalizing AI response'));
                        }, INTER_CHUNK_STALL_TIMEOUT_MS);
                      }),
                    ]);
                  } catch (innerErr) {
                    try {
                      await iterator.return?.(undefined as never);
                    } catch {
                      // Ignore cleanup failure on aborted iterator
                    }
                    throw innerErr;
                  } finally {
                    if (streamTimeoutTimer) clearTimeout(streamTimeoutTimer);
                    clearInterval(heartbeatTimer);
                  }
                };

                const inputParts = buildUserParts(uploadedUserImages, workingFiles, activeCheckpoint);
                let response = await consumeStream(inputParts);

                let continues = 0;
                const maxContinues = 3;
                while (
                  continues < maxContinues &&
                  (response.candidates?.[0]?.finishReason === 'MAX_TOKENS' ||
                    (/<(?:crux|bolt)Artifact\b/i.test(passText) && !/<\/(?:crux|bolt)Artifact>/i.test(passText)))
                ) {
                  emitDecision('Continuing output', `pass ${continues + 2}`);
                  const prevLen = passText.length;
                  response = await consumeStream(CONTINUE_PROMPT);
                  if (passText.length === prevLen) break;
                  continues++;
                }

                let mergedFullText = accumulatedRaw
                  ? mergeArtifactResponses(accumulatedRaw, passText)
                  : passText;

                const resolvedImgResult = await resolveImageActionsInText(
                  mergedFullText,
                  resolvedApiKey,
                  resolvedImgbbKey,
                  emitDecision
                );
                mergedFullText = resolvedImgResult.text;

                emit({
                  type: 'done',
                  text: mergedFullText,
                  model: selectedTier.label,
                  requestedStack: stack,
                  generatedImageLinks:
                    resolvedImgResult.hostedLinks.length > 0 ? resolvedImgResult.hostedLinks : undefined,
                });
                controller.close();
                return;
              } catch (err: unknown) {
                lastError = err;
                if (req.signal.aborted) {
                  controller.close();
                  return;
                }

                // Merge whatever arrived before the failure into our persistent checkpoint
                if (passText.trim()) {
                  accumulatedRaw = accumulatedRaw
                    ? mergeArtifactResponses(accumulatedRaw, passText)
                    : passText;
                }

                const checkpoint = extractPartialArtifactCheckpoint(accumulatedRaw);
                if (checkpoint.completedFilePaths.length > 0) {
                  workingFiles = { ...workingFiles, ...checkpoint.completedFiles };
                  emit({
                    type: 'partial',
                    text: checkpoint.completedRawPrefix,
                    completedFilesCount: checkpoint.completedFilePaths.length,
                    chars: accumulatedRaw.length,
                  });
                }

                const { message, code } = classifyError(err);
                const isRetryable = !NON_RETRYABLE_ERROR_CODES.has(code);

                if (isRetryable && attempt + 1 < maxAttempts) {
                  if (isFallbackEligibleError(err) && modelIdx + 1 < candidateModels.length) {
                    modelIdx += 1;
                    emitDecision('Adjusting capacity', selectedTier.label);
                  }

                  activeCheckpoint =
                    accumulatedRaw.trim().length > 0 ? checkpoint : activeCheckpoint;

                  const retryMsg = buildRetryNoticeMessage(
                    code,
                    checkpoint.completedFilePaths.length,
                    attempt + 2,
                    maxAttempts
                  );

                  emit({
                    type: 'retry',
                    attempt: attempt + 2,
                    maxAttempts,
                    code,
                    message: retryMsg,
                  });
                  emitDecision(
                    'Recovering response',
                    checkpoint.completedFilePaths.length > 0
                      ? `${checkpoint.completedFilePaths.length} files preserved`
                      : `attempt ${attempt + 2}/${maxAttempts}`
                  );

                  // Persist clean prefix only before retrying next chunk
                  if (checkpoint.completedRawPrefix) {
                    accumulatedRaw = checkpoint.completedRawPrefix;
                  }

                  const delayMs = code === 'RATE_LIMIT' ? 2500 : 1200;
                  await waitWithAbort(delayMs, req.signal);
                  continue;
                }

                // Out of server retries or non-retryable error
                if (isRetryable && accumulatedRaw.trim().length > 0) {
                  emit({
                    type: 'error',
                    error: message,
                    code,
                    retryable: true,
                    partialText: checkpoint.completedRawPrefix || accumulatedRaw,
                  });
                  controller.close();
                  return;
                }

                throw err;
              }
            }

            const finalErr = classifyError(lastError || new Error('All configured models failed.'));
            const finalCheckpoint = extractPartialArtifactCheckpoint(accumulatedRaw);
            emit({
              type: 'error',
              error: finalErr.message,
              code: finalErr.code,
              retryable: !NON_RETRYABLE_ERROR_CODES.has(finalErr.code),
              partialText:
                accumulatedRaw.trim().length > 0
                  ? finalCheckpoint.completedRawPrefix || accumulatedRaw
                  : undefined,
            });
            controller.close();
          } catch (error: unknown) {
            if (req.signal.aborted) {
              try {
                controller.close();
              } catch {
                // ignore
              }
              return;
            }
            console.error('Assistant streaming error:', error);
            const { message, code } = classifyError(error);
            const isRetryable = !NON_RETRYABLE_ERROR_CODES.has(code);
            const checkpoint = accumulatedRaw.trim()
              ? extractPartialArtifactCheckpoint(accumulatedRaw)
              : null;
            emit({
              type: 'error',
              error: message,
              code,
              retryable: isRetryable,
              partialText:
                checkpoint && accumulatedRaw.trim().length > 0
                  ? checkpoint.completedRawPrefix || accumulatedRaw
                  : undefined,
            });
            controller.close();
          }
        },
      });

      return new Response(readable, {
        headers: {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
        },
      });
    }

    const uploadedUserImages: Array<{ name: string; url: string }> = [];
    if (validImages.length > 0 && resolvedImgbbKey) {
      for (let idx = 0; idx < validImages.length; idx++) {
        const img = validImages[idx];
        const imgName = img.name || `image-${idx + 1}`;
        const uploaded = await uploadBase64ToImgBB(img.data, resolvedImgbbKey, imgName);
        if (uploaded) {
          uploadedUserImages.push({ name: imgName, url: uploaded.url });
        }
      }
    }
    const nonStreamUserParts = buildUserParts(uploadedUserImages);

    let lastError: unknown = null;

    for (const modelName of candidateModels) {
      try {
        const model = genAI.getGenerativeModel({
          model: modelName,
          systemInstruction,
        });

        const chat = model.startChat({
          history: formattedHistory,
        });

        let result = await chat.sendMessage(nonStreamUserParts);
        let response = result.response;
        let text = response.text();
        let fullText = text;

        let continues = 0;
        const maxContinues = 3;
        while (
          continues < maxContinues &&
          (response.candidates?.[0]?.finishReason === 'MAX_TOKENS' ||
            (/<(?:crux|bolt)Artifact\b/i.test(fullText) && !/<\/(?:crux|bolt)Artifact>/i.test(fullText)))
        ) {
          result = await chat.sendMessage(CONTINUE_PROMPT);
          response = result.response;
          text = response.text();
          if (!text.trim()) break;
          fullText += '\n' + text;
          continues++;
        }

        const resolvedImgResult = await resolveImageActionsInText(fullText, resolvedApiKey, resolvedImgbbKey);
        fullText = resolvedImgResult.text;

        return NextResponse.json({
          text: fullText,
          model: selectedTier.label,
          requestedStack: stack,
          uploadedImages: uploadedUserImages,
          generatedImageLinks: resolvedImgResult.hostedLinks,
        });
      } catch (err: unknown) {
        lastError = err;
        if (isFallbackEligibleError(err)) {
          continue;
        }
        throw err;
      }
    }

    throw lastError || new Error('All configured models failed.');
  } catch (error: unknown) {
    console.error('Assistant API error:', error);
    const { message, code, status } = classifyError(error);

    return NextResponse.json(
      {
        error: message,
        code,
      },
      { status }
    );
  }
}
