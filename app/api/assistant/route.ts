import { BASE_PROMPT, CONTINUE_PROMPT, getSystemPrompt } from '@/prompts/system-prompt';
import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenerativeAI, type Part } from '@google/generative-ai';
import { deflateSync } from 'zlib';
import {
  isDataUrl,
  isRasterImageFile,
  type TechStack,
} from '@/lib/parse-artifact';
import { uploadBase64ToImgBB } from '@/lib/imgbb';
import { getModelLabel } from '@/lib/models';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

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
  currentFiles?: Record<string, { content: string; language?: string }>;
  stack?: TechStack;
  apiKey?: string;
  imgbbApiKey?: string;
  model?: string;
  stream?: boolean;
}

type StreamEvent =
  | { type: 'decision'; id: string; label: string; detail?: string }
  | { type: 'progress'; chars: number }
  | { type: 'chunk'; delta: string }
  | { type: 'reset' }
  | { type: 'uploaded_images'; images: Array<{ name: string; url: string }> }
  | {
      type: 'done';
      text: string;
      model: string;
      requestedStack: TechStack;
      generatedImageLinks?: HostedImageLink[];
    }
  | { type: 'error'; error: string; code?: string };

function isFallbackEligibleError(err: unknown): boolean {
  const classified = classifyError(err);
  if (
    classified.code === 'INVALID_API_KEY' ||
    classified.code === 'CONTENT_BLOCKED' ||
    classified.code === 'CONTEXT_TOO_LARGE'
  ) {
    return false;
  }
  return true;
}

function classifyError(error: unknown): { message: string; code: string; status: number } {
  const raw = (error instanceof Error ? error.message : String(error)).toLowerCase();

  if (
    raw.includes('api_key_invalid') ||
    raw.includes('api key not valid') ||
    raw.includes('permission_denied') ||
    raw.includes('unauthenticated') ||
    raw.includes('401') ||
    raw.includes('403')
  ) {
    return {
      message: 'API key issue. Please check or update your Gemini API key in Settings.',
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
      message: 'Usage limit reached. Please wait a moment or try switching models in Settings.',
      code: 'RATE_LIMIT',
      status: 429,
    };
  }

  if (
    raw.includes('503') ||
    raw.includes('502') ||
    raw.includes('500') ||
    raw.includes('overloaded') ||
    raw.includes('unavailable') ||
    raw.includes('high demand') ||
    raw.includes('internal') ||
    raw.includes('bad gateway')
  ) {
    return {
      message: 'Service is temporarily busy. Please try again in a few seconds.',
      code: 'SERVICE_UNAVAILABLE',
      status: 503,
    };
  }

  if (
    raw.includes('404') ||
    raw.includes('not found') ||
    raw.includes('not supported') ||
    raw.includes('no longer available')
  ) {
    return {
      message: 'Selected model is currently unavailable. Try another model in Settings.',
      code: 'MODEL_UNAVAILABLE',
      status: 404,
    };
  }

  if (
    raw.includes('safety') ||
    raw.includes('recitation') ||
    raw.includes('prohibited') ||
    raw.includes('blocked')
  ) {
    return {
      message: 'This request could not be completed by content filters. Try rephrasing your prompt.',
      code: 'CONTENT_BLOCKED',
      status: 400,
    };
  }

  if (
    raw.includes('413') ||
    raw.includes('too large') ||
    raw.includes('token') ||
    raw.includes('context length') ||
    raw.includes('exceeds')
  ) {
    return {
      message: 'Request is too large for the current context. Try removing attachments or starting a new chat.',
      code: 'CONTEXT_TOO_LARGE',
      status: 413,
    };
  }

  if (
    raw.includes('timeout') ||
    raw.includes('timed out') ||
    raw.includes('504') ||
    raw.includes('aborted') ||
    raw.includes('terminated') ||
    raw.includes('error reading from the stream') ||
    raw.includes('failed to parse stream') ||
    raw.includes('error parsing json') ||
    raw.includes('socket') ||
    raw.includes('epipe') ||
    raw.includes('fetch failed') ||
    raw.includes('econn') ||
    raw.includes('enotfound') ||
    raw.includes('network')
  ) {
    return {
      message: 'Connection issue while contacting the assistant. Please try again.',
      code: 'NETWORK_ERROR',
      status: 504,
    };
  }

  return {
    message: 'Something went wrong while generating a response. Please try again.',
    code: 'AI_ERROR',
    status: 500,
  };
}

const DEFAULT_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-flash-latest',
  'gemini-3.6-flash',
];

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
  imagePrompt: string,
  timeoutMs = 10_000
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
          signal: AbortSignal.timeout(timeoutMs),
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
  onDecision?: (label: string, detail?: string) => void,
  deadlineAtMs?: number
): Promise<{ text: string; hostedLinks: HostedImageLink[] }> {
  const imageTagRegex = /<(?:crux|bolt)Action\b([^>]*\btype=["']image["'][^>]*)>([\s\S]*?)<\/(?:crux|bolt)Action>/gi;
  const matches = Array.from(rawText.matchAll(imageTagRegex)).slice(0, 3);
  if (matches.length === 0) return { text: rawText, hostedLinks: [] };

  const remainingMs = deadlineAtMs ? deadlineAtMs - Date.now() : 20_000;
  const skipRemoteImages = deadlineAtMs !== undefined && remainingMs < 5_000;
  const perImageTimeoutMs = deadlineAtMs
    ? Math.min(10_000, Math.max(3_000, remainingMs - 2_000))
    : 10_000;

  const results = await Promise.all(
    matches.map(async (match) => {
      const fullTag = match[0];
      const attrs = match[1];
      const promptBody = match[2].trim();
      const pathMatch = attrs.match(/\bfilePath=["']([^"']+)["']/i);
      const filePath = pathMatch?.[1]?.trim() || 'public/images/generated.png';

      onDecision?.(`Generating image ${filePath}`);
      const generated = skipRemoteImages
        ? { dataUrl: createFallbackGradientPng(promptBody || `Visual asset for ${filePath}`), isFallback: true }
        : await generateImageWithGemini(apiKey, promptBody || `Visual asset for ${filePath}`, perImageTimeoutMs);
      onDecision?.(
        generated.isFallback ? `Generated fallback image ${filePath}` : `Generated image ${filePath}`,
        generated.modelUsed ? getModelLabel(generated.modelUsed) : undefined
      );

      let hostedLink: HostedImageLink | null = null;
      const timeLeftForImgbb = deadlineAtMs ? deadlineAtMs - Date.now() : 15_000;
      if (imgbbKey && !generated.isFallback && timeLeftForImgbb > 3_500) {
        const uploaded = await uploadBase64ToImgBB(generated.dataUrl, imgbbKey, filePath.split('/').pop());
        if (uploaded) {
          hostedLink = { path: filePath, url: uploaded.url };
          onDecision?.(`Hosted ${filePath} on ImgBB`, uploaded.url);
        }
      }

      const replacement = `<cruxAction type="file" filePath="${filePath}" encoding="base64">${generated.dataUrl}</cruxAction>`;
      return { fullTag, replacement, hostedLink };
    })
  );

  let updated = rawText;
  const hostedLinks: HostedImageLink[] = [];
  for (const r of results) {
    updated = updated.replace(r.fullTag, r.replacement);
    if (r.hostedLink) hostedLinks.push(r.hostedLink);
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
- Use ONLY real, verified npm version ranges in package.json (for example: "react": "^18.3.1", "react-dom": "^18.3.1", "lucide-react": "^0.454.0", "vite": "^5.4.2", "@vitejs/plugin-react": "^4.3.1", "@types/react": "^18.3.0", "@types/react-dom": "^18.3.0", "tailwindcss": "^3.4.1", "postcss": "^8.4.35", "autoprefixer": "^10.4.18", "typescript": "^5.5.3"). NEVER guess nonexistent patch versions like .12 on @types/react-dom.
- Include package.json ("scripts": { "dev": "vite --host", "build": "vite build" }), vite.config.ts, index.html, src/main.tsx, src/index.css, and src/App.tsx (plus modular src/components/* files).
- Include clean shell commands at the end:
  <cruxAction type="shell">npm install</cruxAction>
  <cruxAction type="shell">npm run dev</cruxAction>`;

    case 'nextjs':
      return `TARGET STACK: Next.js (App Router) + TypeScript + Tailwind CSS.
- Set stack="nextjs" on the <cruxArtifact> tag: <cruxArtifact id="..." title="..." stack="nextjs">.
- Include package.json (with next, react, react-dom, tailwindcss, lucide-react, "scripts": { "dev": "next dev", "build": "next build", "start": "next start" }), app/layout.tsx, app/globals.css, and app/page.tsx (plus any components or app/api/* routes).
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
- ALWAYS output all root entry files required for your chosen stack AND clean <cruxAction type="shell"> commands (npm install, npm run dev / npm start) when using package.json.`;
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
          error:
            'No Gemini API key configured. Add GEMINI_API_KEY to .env.local or paste your key in the AI Assistant settings.',
          code: 'MISSING_API_KEY',
        },
        { status: 400 }
      );
    }

    const genAI = new GoogleGenerativeAI(resolvedApiKey);
    const systemInstruction = buildSystemInstruction(stack);
    const formattedHistory = normalizeHistory(body.history);
    const filesContext = buildFilesContext(body.currentFiles);
    const effectivePrompt =
      prompt ||
      'Implement or replicate the UI, layout, typography, color palette, and interactive behavior shown in the attached reference image(s).';

    const buildUserParts = (hostedUserImages: Array<{ name: string; url: string }>): Array<string | Part> => {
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
      const text = `${filesContext}Requested stack mode: ${stack}${imageInstruction}\nUser request: ${effectivePrompt}`;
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

    const candidateModels = body.model?.trim()
      ? [body.model.trim(), ...DEFAULT_MODELS.filter((m) => m !== body.model?.trim())]
      : DEFAULT_MODELS;

    if (body.stream) {
      const requestStartMs = Date.now();
      const SOFT_STREAM_DEADLINE_MS = 50_000;
      const FINALIZE_DEADLINE_MS = 55_000;
      const encoder = new TextEncoder();
      const workspaceFileCount = body.currentFiles
        ? Object.keys(body.currentFiles).filter(
            (p) => !p.endsWith('/.folder') && !p.startsWith('__') && !p.includes('node_modules/')
          ).length
        : 0;

      const readable = new ReadableStream({
        async start(controller) {
          const emit = (event: StreamEvent) => {
            controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
          };

          let latestProgressChars = 0;
          let streamClosed = false;
          const safeEmit = (event: StreamEvent) => {
            if (streamClosed) return;
            try {
              emit(event);
            } catch {
              streamClosed = true;
            }
          };

          let decisionSeq = 0;
          const emitDecision = (label: string, detail?: string) => {
            decisionSeq += 1;
            safeEmit({ type: 'decision', id: `d-${decisionSeq}`, label, detail });
          };

          const heartbeatTimer = setInterval(() => {
            safeEmit({ type: 'progress', chars: latestProgressChars });
          }, 2500);

          try {
            const contextParts = [
              workspaceFileCount > 0 ? `${workspaceFileCount} files` : 'blank workspace',
              validImages.length > 0 ? `${validImages.length} image${validImages.length === 1 ? '' : 's'}` : null,
              `mode ${stack}`,
            ].filter(Boolean);
            emitDecision('Prepared workspace context', contextParts.join(' · '));

            const uploadedUserImages: Array<{ name: string; url: string }> = [];
            if (validImages.length > 0 && resolvedImgbbKey) {
              emitDecision(`Uploading ${validImages.length} image${validImages.length === 1 ? '' : 's'} to ImgBB`);
              const uploads = await Promise.all(
                validImages.map(async (img, idx) => {
                  const imgName = img.name || `image-${idx + 1}`;
                  const uploaded = await uploadBase64ToImgBB(img.data, resolvedImgbbKey, imgName);
                  return uploaded ? { name: imgName, url: uploaded.url } : null;
                })
              );
              for (const u of uploads) {
                if (u) {
                  uploadedUserImages.push(u);
                  emitDecision(`ImgBB ready: ${u.name}`, u.url);
                }
              }
              if (uploadedUserImages.length > 0) {
                safeEmit({ type: 'uploaded_images', images: uploadedUserImages });
              }
            }

            const userParts = buildUserParts(uploadedUserImages);

            let lastError: unknown = null;

            for (let i = 0; i < candidateModels.length; i++) {
              if (streamClosed) return;
              const modelName = candidateModels[i];
              latestProgressChars = 0;
              if (i > 0) {
                safeEmit({ type: 'reset' });
              }
              emitDecision('Querying model', getModelLabel(modelName));

              try {
                const model = genAI.getGenerativeModel({
                  model: modelName,
                  systemInstruction,
                });

                const chat = model.startChat({
                  history: formattedHistory,
                });

                let fullText = '';
                let detectedArtifact = false;
                const seenFiles = new Set<string>();
                let seenShellCommands = 0;
                let lastProgressEmit = 0;

                const scanDecisions = () => {
                  if (!detectedArtifact) {
                    const artifactMatch = fullText.match(/<(?:crux|bolt)Artifact\b([^>]*)>/i);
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
                  while ((match = fileRegex.exec(fullText)) !== null) {
                    const pathMatch = match[0].match(/filePath=["']([^"']+)["']/i);
                    const filePath = pathMatch?.[1];
                    if (filePath && !seenFiles.has(filePath)) {
                      seenFiles.add(filePath);
                      const isImgTag = /type=["']image["']/i.test(match[0]);
                      emitDecision(isImgTag ? `Planned image ${filePath}` : `Writing ${filePath}`);
                    }
                  }

                  const shellMatches = fullText.match(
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
                };

                const consumeStream = async (messageInput: string | Array<string | Part>) => {
                  const remainingMs = requestStartMs + SOFT_STREAM_DEADLINE_MS - Date.now();
                  if (remainingMs <= 2_000 && fullText.length > 0) {
                    return null;
                  }

                  const streamAbort = new AbortController();
                  let abortedForDeadline = false;
                  let idleTimer: ReturnType<typeof setTimeout> | undefined;
                  const deadlineTimer = setTimeout(() => {
                    if (fullText.length > 0) {
                      abortedForDeadline = true;
                    }
                    streamAbort.abort();
                  }, Math.max(3_000, remainingMs));

                  const resetIdleTimer = (ms: number) => {
                    if (idleTimer) clearTimeout(idleTimer);
                    idleTimer = setTimeout(() => {
                      streamAbort.abort();
                    }, ms);
                  };

                  resetIdleTimer(22_000);
                  let pendingDelta = '';

                  const flushDelta = (force = false) => {
                    const now = Date.now();
                    if (!force && now - lastProgressEmit < 120) return;
                    lastProgressEmit = now;
                    if (pendingDelta) {
                      safeEmit({ type: 'chunk', delta: pendingDelta });
                      pendingDelta = '';
                    }
                    safeEmit({ type: 'progress', chars: fullText.length });
                  };

                  try {
                    const streamResult = await chat.sendMessageStream(messageInput, {
                      signal: streamAbort.signal,
                    });
                    for await (const chunk of streamResult.stream) {
                      if (streamClosed) break;
                      resetIdleTimer(18_000);
                      const chunkText = chunk.text();
                      if (!chunkText) continue;
                      fullText += chunkText;
                      pendingDelta += chunkText;
                      latestProgressChars = fullText.length;
                      scanDecisions();
                      flushDelta(false);
                    }
                    latestProgressChars = fullText.length;
                    flushDelta(true);
                    return await streamResult.response;
                  } catch (streamErr) {
                    flushDelta(true);
                    if (abortedForDeadline && fullText.length > 0) {
                      emitDecision('Finalizing generated output');
                      return null;
                    }
                    throw streamErr;
                  } finally {
                    if (idleTimer) clearTimeout(idleTimer);
                    clearTimeout(deadlineTimer);
                  }
                };

                let response = await consumeStream(userParts);
                let continues = 0;
                const maxContinues = 1;

                while (
                  response &&
                  continues < maxContinues &&
                  fullText.length < 35_000 &&
                  Date.now() - requestStartMs < 32_000 &&
                  (response.candidates?.[0]?.finishReason === 'MAX_TOKENS' ||
                    (/<(?:crux|bolt)Artifact\b/i.test(fullText) && !/<\/(?:crux|bolt)Artifact>/i.test(fullText)))
                ) {
                  emitDecision('Continuing output', `pass ${continues + 2}`);
                  const prevLen = fullText.length;
                  response = await consumeStream(CONTINUE_PROMPT);
                  if (fullText.length === prevLen) break;
                  continues++;
                }

                if (/<cruxArtifact\b/i.test(fullText) && !/<\/cruxArtifact>/i.test(fullText)) {
                  fullText += '\n</cruxArtifact>';
                }

                const resolvedImgResult = await resolveImageActionsInText(
                  fullText,
                  resolvedApiKey,
                  resolvedImgbbKey,
                  emitDecision,
                  requestStartMs + FINALIZE_DEADLINE_MS
                );
                fullText = resolvedImgResult.text;

                safeEmit({
                  type: 'done',
                  text: fullText,
                  model: getModelLabel(modelName) || 'Crux Model',
                  requestedStack: stack,
                  generatedImageLinks:
                    resolvedImgResult.hostedLinks.length > 0 ? resolvedImgResult.hostedLinks : undefined,
                });
                return;
              } catch (err: unknown) {
                lastError = err;
                console.error(`Model ${modelName} stream failed:`, err);
                const remainingBudget = requestStartMs + SOFT_STREAM_DEADLINE_MS - Date.now();
                if (
                  !streamClosed &&
                  remainingBudget > 10_000 &&
                  isFallbackEligibleError(err) &&
                  i + 1 < candidateModels.length
                ) {
                  emitDecision('Model unavailable, trying fallback', getModelLabel(candidateModels[i + 1]));
                  continue;
                }
                throw err;
              }
            }

            throw lastError || new Error('All configured Gemini models failed.');
          } catch (error: unknown) {
            console.error('Error in Gemini streaming API call:', error);
            const classified = classifyError(error);
            safeEmit({
              type: 'error',
              error: classified.message,
              code: classified.code,
            });
          } finally {
            clearInterval(heartbeatTimer);
            if (!streamClosed) {
              streamClosed = true;
              try {
                controller.close();
              } catch {
                // Already closed
              }
            }
          }
        },
      });

      return new Response(readable, {
        headers: {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no',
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

        let result = await chat.sendMessage(nonStreamUserParts, { timeout: 45_000 });
        let response = result.response;
        let text = response.text();
        let fullText = text;

        let continues = 0;
        const maxContinues = 1;
        while (
          continues < maxContinues &&
          fullText.length < 50_000 &&
          (response.candidates?.[0]?.finishReason === 'MAX_TOKENS' ||
            (/<(?:crux|bolt)Artifact\b/i.test(fullText) && !/<\/(?:crux|bolt)Artifact>/i.test(fullText)))
        ) {
          result = await chat.sendMessage(CONTINUE_PROMPT, { timeout: 45_000 });
          response = result.response;
          text = response.text();
          if (!text.trim()) break;
          fullText += '\n' + text;
          continues++;
        }

        if (/<cruxArtifact\b/i.test(fullText) && !/<\/cruxArtifact>/i.test(fullText)) {
          fullText += '\n</cruxArtifact>';
        }

        const resolvedImgResult = await resolveImageActionsInText(fullText, resolvedApiKey, resolvedImgbbKey);
        fullText = resolvedImgResult.text;

        return NextResponse.json({
          text: fullText,
          model: getModelLabel(modelName) || 'Crux Model',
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

    throw lastError || new Error('All configured Gemini models failed.');
  } catch (error: unknown) {
    console.error('Error in Gemini API call:', error);
    const classified = classifyError(error);

    return NextResponse.json(
      {
        error: classified.message,
        code: classified.code,
      },
      { status: classified.status }
    );
  }
}
