import { BASE_PROMPT, CONTINUE_PROMPT, getSystemPrompt } from '@/prompts/system-prompt';
import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';
import type { TechStack } from '@/lib/parse-artifact';

interface ChatHistoryItem {
  role: 'user' | 'assistant' | 'model';
  content: string;
}

interface RequestBody {
  prompt?: string;
  history?: ChatHistoryItem[];
  currentFiles?: Record<string, { content: string; language?: string }>;
  stack?: TechStack;
  apiKey?: string;
  model?: string;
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
    const prompt = body.prompt?.trim();
    const stack: TechStack = body.stack || 'auto';

    if (!prompt) {
      return NextResponse.json({ error: 'Prompt is required.' }, { status: 400 });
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
    const userMessage = `${filesContext}Requested stack mode: ${stack}\nUser request: ${prompt}`;

    const candidateModels = body.model?.trim()
      ? [body.model.trim(), ...DEFAULT_MODELS.filter((m) => m !== body.model?.trim())]
      : DEFAULT_MODELS;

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

        let result = await chat.sendMessage(userMessage);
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
        const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
        if (
          msg.includes('404') ||
          msg.includes('503') ||
          msg.includes('not found') ||
          msg.includes('not supported') ||
          msg.includes('no longer available') ||
          msg.includes('unavailable') ||
          msg.includes('high demand') ||
          msg.includes('overloaded')
        ) {
          continue;
        }
        throw err;
      }
    }

    throw lastError || new Error('All configured Gemini models failed.');
  } catch (error: unknown) {
    console.error('Error in Gemini API call:', error);
    const message = error instanceof Error ? error.message : 'Failed to process AI request.';

    const isAuthError =
      message.includes('API_KEY_INVALID') ||
      message.includes('API key not valid') ||
      message.includes('401') ||
      message.includes('403');

    return NextResponse.json(
      {
        error: isAuthError
          ? 'Invalid Gemini API key. Please check your GEMINI_API_KEY or update it in AI settings.'
          : message,
        code: isAuthError ? 'INVALID_API_KEY' : 'AI_ERROR',
      },
      { status: isAuthError ? 401 : 500 }
    );
  }
}
