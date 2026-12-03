import { BASE_PROMPT, CONTINUE_PROMPT, getSystemPrompt } from '@/prompts/system-prompt';
import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenerativeAI, type Part } from '@google/generative-ai';
import type { TechStack } from '@/lib/parse-artifact';

interface ChatHistoryItem {
  role: 'user' | 'assistant' | 'model';
  content: string;
}

interface ImageAttachment {
  name?: string;
  mimeType: string;
  data: string;
}

interface RequestBody {
  prompt?: string;
  images?: ImageAttachment[];
  history?: ChatHistoryItem[];
  currentFiles?: Record<string, { content: string; language?: string }>;
  stack?: TechStack;
  apiKey?: string;
  model?: string;
  stream?: boolean;
}

type StreamEvent =
  | { type: 'decision'; id: string; label: string; detail?: string }
  | { type: 'progress'; chars: number }
  | { type: 'done'; text: string; model: string; requestedStack: TechStack }
  | { type: 'error'; error: string; code?: string };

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

function classifyError(error: unknown): { message: string; isAuthError: boolean } {
  const rawMessage = error instanceof Error ? error.message : 'Failed to process AI request.';
  const isAuthError =
    rawMessage.includes('API_KEY_INVALID') ||
    rawMessage.includes('API key not valid') ||
    rawMessage.includes('401') ||
    rawMessage.includes('403');
  return {
    message: isAuthError
      ? 'Invalid Gemini API key. Please check your GEMINI_API_KEY or update it in AI settings.'
      : rawMessage,
    isAuthError,
  };
}

const DEFAULT_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-flash-latest',
  'gemini-3.6-flash',
];

function getStackInstruction(stack: TechStack = 'auto'): string {
  switch (stack) {
    case 'html':
      return `TARGET STACK: Vanilla HTML + CSS + JavaScript ONLY.
- Set stack="html" on the <boltArtifact> tag: <boltArtifact id="..." title="..." stack="html">.
- Do NOT use React, Vite, TypeScript, JSX, or npm/package.json.
- Generate clean, self-contained vanilla files: index.html, styles.css, script.js (linked via <link rel="stylesheet" href="styles.css"> and <script src="script.js"></script>).`;

    case 'react':
      return `TARGET STACK: React + Vite + TypeScript + Tailwind CSS.
- Set stack="react" on the <boltArtifact> tag: <boltArtifact id="..." title="..." stack="react">.
- Use React 18 functional components, Tailwind CSS classes, and lucide-react icons.
- Use ONLY real, verified npm version ranges in package.json (for example: "react": "^18.3.1", "react-dom": "^18.3.1", "lucide-react": "^0.454.0", "vite": "^5.4.2", "@vitejs/plugin-react": "^4.3.1", "@types/react": "^18.3.0", "@types/react-dom": "^18.3.0", "tailwindcss": "^3.4.1", "postcss": "^8.4.35", "autoprefixer": "^10.4.18", "typescript": "^5.5.3"). NEVER guess nonexistent patch versions like .12 on @types/react-dom.
- Include package.json ("scripts": { "dev": "vite --host", "build": "vite build" }), vite.config.ts, index.html, src/main.tsx, src/index.css, and src/App.tsx (plus modular src/components/* files).
- Include clean shell commands at the end:
  <boltAction type="shell">npm install</boltAction>
  <boltAction type="shell">npm run dev</boltAction>`;

    case 'nextjs':
      return `TARGET STACK: Next.js (App Router) + TypeScript + Tailwind CSS.
- Set stack="nextjs" on the <boltArtifact> tag: <boltArtifact id="..." title="..." stack="nextjs">.
- Include package.json (with next, react, react-dom, tailwindcss, lucide-react, "scripts": { "dev": "next dev", "build": "next build", "start": "next start" }), app/layout.tsx, app/globals.css, and app/page.tsx (plus any components or app/api/* routes).
- Mark interactive client components with 'use client'; at the top.
- Include clean shell commands:
  <boltAction type="shell">npm install</boltAction>
  <boltAction type="shell">npm run dev</boltAction>`;

    case 'node':
      return `TARGET STACK: Node.js (+ Express if web/API server).
- Set stack="node" on the <boltArtifact> tag: <boltArtifact id="..." title="..." stack="node">.
- Use pure-JS packages compatible with WebContainer (e.g., express, cors, uuid — NEVER sqlite3/bcrypt/sharp native bindings).
- Include package.json with dependencies and "scripts": { "dev": "node server.js", "start": "node server.js" }, plus server.js (or index.js), and public/index.html if the app has a web frontend.
- ALWAYS include explicit shell commands at the end (one command per tag):
  <boltAction type="shell">npm install</boltAction>
  <boltAction type="shell">npm start</boltAction>`;

    case 'auto':
    default:
      return `TARGET STACK: AUTO (You decide the best stack for the user's request!).
- Choose the single best stack from: "html", "react", "nextjs", or "node":
  - Choose "html" (vanilla index.html, styles.css, script.js) for simple static sites, portfolios, animations, canvas games, or lightweight pages where no framework is needed.
  - Choose "react" (Vite + React + TypeScript + Tailwind) for interactive single-page web apps, dashboards, tools, or UI-rich apps.
  - Choose "nextjs" (Next.js App Router + Tailwind) when the user asks for Next.js, multi-page SSR/App Router apps, or full-stack React with API routes.
  - Choose "node" (Node.js / Express) when the user asks for a backend server, REST API, CLI tool, or Node.js script (include public/index.html if a UI is helpful).
- If the user is asking for an incremental change to the existing <current_workspace_files>, keep the existing stack unless they ask to switch.
- ALWAYS declare your chosen stack on the opening tag: <boltArtifact id="..." title="..." stack="html|react|nextjs|node">.
- ALWAYS output all root entry files required for your chosen stack AND clean <boltAction type="shell"> commands (npm install, npm run dev / npm start) when using package.json.`;
  }
}

function buildSystemInstruction(stack: TechStack): string {
  return `${getSystemPrompt('/home/project')}

${BASE_PROMPT}

${getStackInstruction(stack)}

CRITICAL RESPONSE RULES:
- Wrap all generated or updated files and shell commands inside a single <boltArtifact id="project-update" title="..." stack="...">...</boltArtifact>.
- Every file must use <boltAction type="file" filePath="relative/path.ext">FULL_FILE_CONTENT</boltAction>.
- Never put markdown \`\`\` fences inside <boltAction> tags.
- Always provide complete, runnable code with no TODOs or truncated placeholders.
- Keep explanations concise outside the <boltArtifact> tag.`;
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
    const imageInstruction =
      validImages.length > 0
        ? `\nReference image(s) attached (${validImages.length}): analyze the visual hierarchy, layout, colors, spacing, and components carefully and build matching code.`
        : '';
    const userText = `${filesContext}Requested stack mode: ${stack}${imageInstruction}\nUser request: ${effectivePrompt}`;
    const userParts: Array<string | Part> = [
      userText,
      ...validImages.map((img) => ({
        inlineData: {
          mimeType: img.mimeType,
          data: img.data,
        },
      })),
    ];

    const candidateModels = body.model?.trim()
      ? [body.model.trim(), ...DEFAULT_MODELS.filter((m) => m !== body.model?.trim())]
      : DEFAULT_MODELS;

    if (body.stream) {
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

          let decisionSeq = 0;
          const emitDecision = (label: string, detail?: string) => {
            decisionSeq += 1;
            emit({ type: 'decision', id: `d-${decisionSeq}`, label, detail });
          };

          try {
            const contextParts = [
              workspaceFileCount > 0 ? `${workspaceFileCount} files` : 'blank workspace',
              validImages.length > 0 ? `${validImages.length} image${validImages.length === 1 ? '' : 's'}` : null,
              `mode ${stack}`,
            ].filter(Boolean);
            emitDecision('Prepared workspace context', contextParts.join(' · '));

            let lastError: unknown = null;

            for (let i = 0; i < candidateModels.length; i++) {
              const modelName = candidateModels[i];
              emitDecision('Querying model', modelName);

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
                    const artifactMatch = fullText.match(/<boltArtifact\b([^>]*)>/i);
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

                  const fileRegex = /<boltAction\b[^>]*type=["']file["'][^>]*>/gi;
                  let match: RegExpExecArray | null;
                  while ((match = fileRegex.exec(fullText)) !== null) {
                    const pathMatch = match[0].match(/filePath=["']([^"']+)["']/i);
                    const filePath = pathMatch?.[1];
                    if (filePath && !seenFiles.has(filePath)) {
                      seenFiles.add(filePath);
                      emitDecision(`Writing ${filePath}`);
                    }
                  }

                  const shellMatches = fullText.match(/<boltAction\b[^>]*type=["']shell["'][^>]*>([\s\S]*?)<\/boltAction>/gi);
                  if (shellMatches && shellMatches.length > seenShellCommands) {
                    for (let s = seenShellCommands; s < shellMatches.length; s++) {
                      const cmd = shellMatches[s].replace(/<\/?boltAction[^>]*>/gi, '').trim();
                      if (cmd) {
                        emitDecision('Queued shell command', cmd);
                      }
                    }
                    seenShellCommands = shellMatches.length;
                  }
                };

                const consumeStream = async (messageInput: string | Array<string | Part>) => {
                  const streamResult = await chat.sendMessageStream(messageInput);
                  for await (const chunk of streamResult.stream) {
                    const chunkText = chunk.text();
                    if (!chunkText) continue;
                    fullText += chunkText;
                    scanDecisions();
                    const now = Date.now();
                    if (now - lastProgressEmit >= 120) {
                      lastProgressEmit = now;
                      emit({ type: 'progress', chars: fullText.length });
                    }
                  }
                  emit({ type: 'progress', chars: fullText.length });
                  return await streamResult.response;
                };

                let response = await consumeStream(userParts);
                let continues = 0;
                const maxContinues = 3;

                while (
                  continues < maxContinues &&
                  (response.candidates?.[0]?.finishReason === 'MAX_TOKENS' ||
                    (fullText.includes('<boltArtifact') && !fullText.includes('</boltArtifact>')))
                ) {
                  emitDecision('Continuing output', `pass ${continues + 2}`);
                  const prevLen = fullText.length;
                  response = await consumeStream(CONTINUE_PROMPT);
                  if (fullText.length === prevLen) break;
                  continues++;
                }

                emit({
                  type: 'done',
                  text: fullText,
                  model: modelName,
                  requestedStack: stack,
                });
                controller.close();
                return;
              } catch (err: unknown) {
                lastError = err;
                if (isFallbackEligibleError(err) && i + 1 < candidateModels.length) {
                  emitDecision('Model unavailable, trying fallback', candidateModels[i + 1]);
                  continue;
                }
                throw err;
              }
            }

            throw lastError || new Error('All configured Gemini models failed.');
          } catch (error: unknown) {
            console.error('Error in Gemini streaming API call:', error);
            const { message, isAuthError } = classifyError(error);
            emit({
              type: 'error',
              error: message,
              code: isAuthError ? 'INVALID_API_KEY' : 'AI_ERROR',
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

        let result = await chat.sendMessage(userParts);
        let response = result.response;
        let text = response.text();
        let fullText = text;

        let continues = 0;
        const maxContinues = 3;
        while (
          continues < maxContinues &&
          (response.candidates?.[0]?.finishReason === 'MAX_TOKENS' ||
            (fullText.includes('<boltArtifact') && !fullText.includes('</boltArtifact>')))
        ) {
          result = await chat.sendMessage(CONTINUE_PROMPT);
          response = result.response;
          text = response.text();
          if (!text.trim()) break;
          fullText += '\n' + text;
          continues++;
        }

        return NextResponse.json({
          text: fullText,
          model: modelName,
          requestedStack: stack,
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
    const { message, isAuthError } = classifyError(error);

    return NextResponse.json(
      {
        error: message,
        code: isAuthError ? 'INVALID_API_KEY' : 'AI_ERROR',
      },
      { status: isAuthError ? 401 : 500 }
    );
  }
}
