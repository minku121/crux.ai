'use client';

import React, { useState, useRef, useEffect, FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Send,
  FileDown,
  KeyRound,
  Check,
  AlertCircle,
  Settings2,
  Trash2,
  ChevronRight,
  ChevronDown,
  ImagePlus,
  X,
} from 'lucide-react';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { MarkdownText } from '@/components/markdown-text';
import { MODEL_OPTIONS, getModelLabel } from '@/lib/models';
import { cn } from '@/lib/utils';
import {
  parseCruxArtifactResponse,
  isImageFile,
  isDataUrl,
  isRasterImageFile,
  toImageDataUrl,
  ProjectFiles,
  TechStack,
  ConcreteStack,
  STACK_LABELS,
} from '@/lib/parse-artifact';

class AssistantApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssistantApiError';
  }
}

interface DecisionItem {
  id: string;
  label: string;
  detail?: string;
}

interface ImageAttachment {
  id: string;
  name: string;
  mimeType: string;
  data: string;
  previewUrl: string;
}

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  rawContent?: string;
  images?: ImageAttachment[];
  hostedImageUrls?: Array<{ name: string; url: string }>;
  generatedPaths?: string[];
  generatedImagePreviews?: Array<{ path: string; url: string; hostedUrl?: string }>;
  shellCommands?: string[];
  stack?: ConcreteStack;
  decisions?: DecisionItem[];
  modelUsed?: string;
  durationMs?: number;
  isError?: boolean;
  timestamp: Date;
}

const MAX_IMAGES_PER_PROMPT = 4;

function readImageAsAttachment(file: File): Promise<ImageAttachment | null> {
  if (!file.type.startsWith('image/')) return Promise.resolve(null);

  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onerror = () => resolve(null);
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) {
        resolve(null);
        return;
      }

      const img = new Image();
      img.onerror = () => {
        const commaIdx = dataUrl.indexOf(',');
        const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
        resolve(
          base64
            ? {
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              name: file.name || 'image.png',
              mimeType: file.type || 'image/png',
              data: base64,
              previewUrl: dataUrl,
            }
            : null
        );
      };

      img.onload = () => {
        const maxDim = 1600;
        const needsResize = img.width > maxDim || img.height > maxDim;

        if (!needsResize && dataUrl.length <= 2_000_000) {
          const commaIdx = dataUrl.indexOf(',');
          const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
          resolve(
            base64
              ? {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                name: file.name || 'image.png',
                mimeType: file.type || 'image/png',
                data: base64,
                previewUrl: dataUrl,
              }
              : null
          );
          return;
        }

        const scale = needsResize ? Math.min(maxDim / img.width, maxDim / img.height) : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const outMime = file.type === 'image/png' && canvas.width * canvas.height <= 1_200_000 ? 'image/png' : 'image/jpeg';
        const outUrl = canvas.toDataURL(outMime, 0.88);
        const commaIdx = outUrl.indexOf(',');
        const base64 = commaIdx >= 0 ? outUrl.slice(commaIdx + 1) : '';
        resolve(
          base64
            ? {
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              name: file.name || 'reference.jpg',
              mimeType: outMime,
              data: base64,
              previewUrl: outUrl,
            }
            : null
        );
      };

      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

function formatCharProgress(chars: number): string {
  if (chars >= 1000) return `${(chars / 1000).toFixed(1)}k chars`;
  return `${chars} chars`;
}

function DecisionLog({
  decisions,
  isLive,
  chars = 0,
  elapsedMs = 0,
  modelUsed,
}: {
  decisions: DecisionItem[];
  isLive: boolean;
  chars?: number;
  elapsedMs?: number;
  modelUsed?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const latest = decisions[decisions.length - 1];
  const seconds = (elapsedMs / 1000).toFixed(1);

  const summaryLabel = isLive
    ? latest?.label || 'Sending request...'
    : `${decisions.length} decision${decisions.length === 1 ? '' : 's'}`;

  const rightMeta = isLive
    ? chars > 0
      ? `${formatCharProgress(chars)} · ${seconds}s`
      : `waiting · ${seconds}s`
    : [seconds !== '0.0' ? `${seconds}s` : null, modelUsed].filter(Boolean).join(' · ');

  return (
    <div className="border border-border/60 rounded-lg bg-background/50 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-muted/40 transition-colors"
      >
        <span className="flex items-center gap-2 min-w-0">
          {isLive ? (
            <span
              className={cn(
                'w-1.5 h-1.5 rounded-full shrink-0',
                chars > 0 ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500 animate-pulse'
              )}
            />
          ) : (
            <Check className="h-3 w-3 text-muted-foreground shrink-0" />
          )}
          <span className="text-[11px] font-medium text-foreground/90 truncate">{summaryLabel}</span>
        </span>

        <span className="flex items-center gap-1.5 shrink-0 text-[10px] font-mono text-muted-foreground">
          {rightMeta && <span>{rightMeta}</span>}
          {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        </span>
      </button>

      {expanded && decisions.length > 0 && (
        <div className="border-t border-border/50 px-2.5 py-2 space-y-1.5 bg-muted/20">
          {decisions.map((item, idx) => {
            const isCurrentLive = isLive && idx === decisions.length - 1;
            return (
              <div key={item.id} className="flex items-start justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={cn(
                      'w-1 h-1 rounded-full shrink-0',
                      isCurrentLive ? 'bg-emerald-500 animate-pulse' : 'bg-muted-foreground/60'
                    )}
                  />
                  <span className={cn('truncate', isCurrentLive ? 'text-foreground' : 'text-muted-foreground')}>
                    {item.label}
                  </span>
                </div>
                {item.detail && (
                  <span className="font-mono text-[10px] text-muted-foreground/80 truncate max-w-[45%] shrink-0">
                    {item.detail}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface AIChatProps {
  files: ProjectFiles;
  selectedStack: TechStack;
  onStackChange: (stack: TechStack) => void;
  onGenerateFiles: (files: ProjectFiles, shellCommands?: string[], detectedStack?: ConcreteStack) => void;
  onSelectFile?: (path: string) => void;
}

const QUICK_PROMPTS_BY_STACK: Record<TechStack, string[]> = {
  auto: [
    'Build an interactive Pomodoro timer & focus app',
    'Create a sleek personal portfolio website with animations',
    'Build a REST API with Express and a status dashboard',
    'Create a Next.js SaaS pricing & feature showcase',
  ],
  html: [
    'Build a retro arcade Snake game using HTML Canvas, CSS, and JS',
    'Create a glassmorphism weather & clock landing page',
    'Build an interactive CSS gradient generator tool',
  ],
  react: [
    'Build a modern Todo app with categories and priority filters',
    'Create a Kanban task board with column counters',
    'Build a real-time Markdown notes app with live preview',
  ],
  nextjs: [
    'Build a Next.js SaaS landing page with interactive pricing toggle',
    'Create a Next.js developer blog & docs starter UI',
    'Build an analytics dashboard with filterable metrics',
  ],
  node: [
    'Build an Express REST API for notes with an interactive HTML frontend',
    'Create a Node.js URL shortener server with live stats UI',
    'Build a mock JSON API server with health & user endpoints',
  ],
};

const STACK_OPTIONS: Array<{ id: TechStack; short: string }> = [
  { id: 'auto', short: 'Auto (AI)' },
  { id: 'html', short: 'HTML/JS' },
  { id: 'react', short: 'React' },
  { id: 'nextjs', short: 'Next.js' },
  { id: 'node', short: 'Node.js' },
];

const API_KEY_STORAGE = 'crux_gemini_api_key';
const IMGBB_KEY_STORAGE = 'crux_imgbb_api_key';
const MODEL_STORAGE = 'crux_gemini_model';

export function AIChat({ files, selectedStack, onStackChange, onGenerateFiles, onSelectFile }: AIChatProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [attachedImages, setAttachedImages] = useState<ImageAttachment[]>([]);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [loading, setLoading] = useState(false);
  const [streamDecisions, setStreamDecisions] = useState<DecisionItem[]>([]);
  const [streamChars, setStreamChars] = useState(0);
  const [streamElapsedMs, setStreamElapsedMs] = useState(0);
  const [appliedMessageIds, setAppliedMessageIds] = useState<Set<string>>(new Set());
  const [apiKey, setApiKey] = useState('');
  const [imgbbKey, setImgbbKey] = useState('');
  const [model, setModel] = useState('gemini-3.5-flash-lite');
  const [showSettings, setShowSettings] = useState(false);
  const [needsKeyHint, setNeedsKeyHint] = useState(false);

  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      const savedKey = localStorage.getItem(API_KEY_STORAGE) || '';
      const savedImgbb = localStorage.getItem(IMGBB_KEY_STORAGE) || '';
      const savedModel = localStorage.getItem(MODEL_STORAGE) || 'gemini-3.5-flash-lite';
      if (savedKey) setApiKey(savedKey);
      if (savedImgbb) setImgbbKey(savedImgbb);
      const validIds = new Set(MODEL_OPTIONS.map((m) => m.id));
      setModel(validIds.has(savedModel) ? savedModel : 'gemini-3.5-flash-lite');
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    const el = scrollAreaRef.current?.querySelector('[data-radix-scroll-area-viewport]') as HTMLElement | null;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, loading, streamDecisions.length]);

  useEffect(() => {
    if (!loading) return;
    const startedAt = Date.now();
    setStreamElapsedMs(0);
    const interval = setInterval(() => {
      setStreamElapsedMs(Date.now() - startedAt);
    }, 100);
    return () => clearInterval(interval);
  }, [loading]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const saveApiKey = (val: string) => {
    setApiKey(val);
    setNeedsKeyHint(false);
    try {
      if (val.trim()) {
        localStorage.setItem(API_KEY_STORAGE, val.trim());
      } else {
        localStorage.removeItem(API_KEY_STORAGE);
      }
    } catch {
      // Ignore storage errors
    }
  };

  const saveImgbbKey = (val: string) => {
    setImgbbKey(val);
    try {
      if (val.trim()) {
        localStorage.setItem(IMGBB_KEY_STORAGE, val.trim());
      } else {
        localStorage.removeItem(IMGBB_KEY_STORAGE);
      }
    } catch {
      // Ignore storage errors
    }
  };

  const saveModel = (val: string) => {
    setModel(val);
    try {
      localStorage.setItem(MODEL_STORAGE, val);
    } catch {
      // Ignore storage errors
    }
  };

  const addImageFiles = async (fileList: FileList | File[]) => {
    const filesArray = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
    if (filesArray.length === 0) return;

    const remainingSlots = Math.max(0, MAX_IMAGES_PER_PROMPT - attachedImages.length);
    if (remainingSlots === 0) return;

    const processed = await Promise.all(filesArray.slice(0, remainingSlots).map(readImageAsAttachment));
    const valid = processed.filter((item): item is ImageAttachment => item !== null);
    if (valid.length > 0) {
      setAttachedImages((prev) => [...prev, ...valid].slice(0, MAX_IMAGES_PER_PROMPT));
    }
  };

  const removeAttachedImage = (id: string) => {
    setAttachedImages((prev) => prev.filter((img) => img.id !== id));
  };

  const sendPrompt = async (promptText: string, imagesOverride?: ImageAttachment[]) => {
    const trimmed = promptText.trim();
    const imagesToSend = imagesOverride ?? attachedImages;
    if ((!trimmed && imagesToSend.length === 0) || loading) return;

    const userMessageId = Date.now().toString();
    const userMessage: Message = {
      id: userMessageId,
      role: 'user',
      content: trimmed || `Build from reference image${imagesToSend.length > 1 ? 's' : ''}`,
      images: imagesToSend.length > 0 ? imagesToSend : undefined,
      timestamp: new Date(),
    };

    setMessages((prev) => [...prev, userMessage]);
    if (!imagesOverride) {
      setInput('');
      setAttachedImages([]);
    }
    setStreamDecisions([]);
    setStreamChars(0);
    setStreamElapsedMs(0);
    setLoading(true);
    const startedAt = Date.now();
    const collectedDecisions: DecisionItem[] = [];

    const lightweightFiles: Record<string, { content: string; language?: string }> = {};
    for (const [path, file] of Object.entries(files)) {
      if (path.includes('node_modules/') || path.endsWith('package-lock.json') || path.endsWith('/.folder')) {
        continue;
      }
      if (isDataUrl(file.content) || isRasterImageFile(path)) {
        lightweightFiles[path] = { content: '[image-asset]', language: file.language };
      } else {
        lightweightFiles[path] = file;
      }
    }

    try {
      const res = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: trimmed,
          images: imagesToSend.map((img) => ({
            name: img.name,
            mimeType: img.mimeType,
            data: img.data,
          })),
          stack: selectedStack,
          history: messages
            .filter((m) => !m.isError)
            .slice(-8)
            .map((m) => ({
              role: m.role,
              content:
                (m.rawContent
                  ? m.rawContent.replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+/g, '[generated-image-data]')
                  : null) ||
                (m.images?.length
                  ? `${m.content}\n[${m.images.length} reference image(s) attached${m.hostedImageUrls?.length
                    ? ': ' + m.hostedImageUrls.map((u) => `${u.name}=${u.url}`).join(', ')
                    : ''
                  }]`
                  : m.content),
            })),
          currentFiles: lightweightFiles,
          apiKey: apiKey.trim() || undefined,
          imgbbApiKey: imgbbKey.trim() || undefined,
          model,
          stream: true,
        }),
      });

      const contentType = res.headers.get('content-type') || '';

      if (!res.ok || !contentType.includes('application/x-ndjson') || !res.body) {
        let data: { error?: string; code?: string } | null = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }
        if (data?.code === 'MISSING_API_KEY' || data?.code === 'INVALID_API_KEY') {
          setNeedsKeyHint(true);
          setShowSettings(true);
        }
        if (res.status === 413) {
          throw new AssistantApiError(
            'Request is too large. Try removing attachments or starting a fresh chat.'
          );
        }
        if (res.status === 504 || res.status === 502) {
          throw new AssistantApiError(
            'The server timed out while generating. Try a smaller or more focused prompt.'
          );
        }
        throw new AssistantApiError(
          data?.error || 'Unable to complete this request right now. Please try again.'
        );
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let rawContent = '';
      let streamedText = '';
      let receivedDone = false;
      let modelUsed: string | undefined;
      let generatedImageLinks: Array<{ path: string; url: string }> = [];

      const handleEvent = (line: string) => {
        const trimmedLine = line.trim();
        if (!trimmedLine) return;
        const evt = JSON.parse(trimmedLine) as
          | { type: 'decision'; id: string; label: string; detail?: string }
          | { type: 'progress'; chars: number }
          | { type: 'chunk'; delta: string }
          | { type: 'reset' }
          | { type: 'uploaded_images'; images: Array<{ name: string; url: string }> }
          | {
            type: 'done';
            text: string;
            model: string;
            generatedImageLinks?: Array<{ path: string; url: string }>;
          }
          | { type: 'error'; error: string; code?: string };

        if (evt.type === 'decision') {
          const item: DecisionItem = { id: evt.id, label: evt.label, detail: evt.detail };
          collectedDecisions.push(item);
          setStreamDecisions([...collectedDecisions]);
        } else if (evt.type === 'progress') {
          setStreamChars(evt.chars);
        } else if (evt.type === 'chunk') {
          streamedText += evt.delta;
        } else if (evt.type === 'reset') {
          streamedText = '';
        } else if (evt.type === 'uploaded_images') {
          setMessages((prev) =>
            prev.map((m) => (m.id === userMessageId ? { ...m, hostedImageUrls: evt.images } : m))
          );
        } else if (evt.type === 'done') {
          receivedDone = true;
          rawContent = evt.text || '';
          modelUsed = evt.model ? (MODEL_OPTIONS.some((m) => m.label === evt.model) ? evt.model : getModelLabel(evt.model)) : undefined;
          generatedImageLinks = evt.generatedImageLinks || [];
        } else if (evt.type === 'error') {
          if (evt.code === 'MISSING_API_KEY' || evt.code === 'INVALID_API_KEY') {
            setNeedsKeyHint(true);
            setShowSettings(true);
          }
          throw new AssistantApiError(
            evt.error || 'Unable to complete this request right now. Please try again.'
          );
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          handleEvent(line);
        }
      }

      if (buffer.trim()) {
        handleEvent(buffer);
      }

      if (!receivedDone) {
        const trimmedStreamed = streamedText.trim();
        if (
          trimmedStreamed.length > 0 &&
          (/<(?:crux|bolt)Artifact\b/i.test(trimmedStreamed) || trimmedStreamed.length >= 200)
        ) {
          rawContent = streamedText;
          if (/<cruxArtifact\b/i.test(rawContent) && !/<\/cruxArtifact>/i.test(rawContent)) {
            rawContent += '\n</cruxArtifact>';
          }
          modelUsed = getModelLabel(model);
        } else {
          throw new AssistantApiError(
            'Response timed out before finishing. Try a smaller prompt or split the request into steps.'
          );
        }
      }

      const parsed = parseCruxArtifactResponse(rawContent);
      const generatedPaths = Object.keys(parsed.files);
      const hostedMap = new Map(generatedImageLinks.map((l) => [l.path, l.url]));
      const generatedImagePreviews = generatedPaths
        .filter((p) => isImageFile(p))
        .map((p) => ({
          path: p,
          url: toImageDataUrl(p, parsed.files[p].content),
          hostedUrl: hostedMap.get(p),
        }));

      let displayContent = parsed.summaryText;
      if (!displayContent) {
        displayContent =
          generatedPaths.length > 0
            ? `Generated ${generatedPaths.length} file${generatedPaths.length === 1 ? '' : 's'}${parsed.title ? ` for "${parsed.title}"` : ''}.`
            : rawContent.trim() || 'Done.';
      }

      const assistantId = (Date.now() + 1).toString();
      const assistantMessage: Message = {
        id: assistantId,
        role: 'assistant',
        content: displayContent,
        rawContent,
        generatedPaths,
        generatedImagePreviews: generatedImagePreviews.length > 0 ? generatedImagePreviews : undefined,
        shellCommands: parsed.shellCommands,
        stack: parsed.stack,
        decisions: collectedDecisions,
        modelUsed,
        durationMs: Date.now() - startedAt,
        timestamp: new Date(),
      };

      setMessages((prev) => [...prev, assistantMessage]);

      if (generatedPaths.length > 0 || parsed.shellCommands.length > 0) {
        onGenerateFiles(parsed.files, parsed.shellCommands, parsed.stack);
        setAppliedMessageIds((prev) => new Set([...prev, assistantId]));
      }
    } catch (err: unknown) {
      const errorMsg =
        err instanceof AssistantApiError
          ? err.message
          : 'Unable to reach the assistant right now. Please try again.';
      setMessages((prev) => [
        ...prev,
        {
          id: (Date.now() + 1).toString(),
          role: 'assistant',
          content: errorMsg,
          decisions: collectedDecisions.length > 0 ? collectedDecisions : undefined,
          durationMs: Date.now() - startedAt,
          isError: true,
          timestamp: new Date(),
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await sendPrompt(input);
  };

  const handleApplyMessageFiles = (message: Message) => {
    const parsed = parseCruxArtifactResponse(message.rawContent || message.content);
    if (Object.keys(parsed.files).length === 0 && parsed.shellCommands.length === 0) return;
    onGenerateFiles(parsed.files, parsed.shellCommands, parsed.stack);
    setAppliedMessageIds((prev) => new Set([...prev, message.id]));
  };

  const quickPrompts = QUICK_PROMPTS_BY_STACK[selectedStack] || QUICK_PROMPTS_BY_STACK.auto;

  return (
    <div className="flex flex-col h-full bg-background">
      <div className="h-9 px-3 border-b border-border/50 flex items-center justify-between gap-2 shrink-0">
        <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Assistant</span>
        <div className="flex items-center gap-1">
          <Select value={selectedStack} onValueChange={(val) => onStackChange(val as TechStack)}>
            <SelectTrigger
              aria-label="Target stack"
              title="Target stack"
              className="h-6 w-auto min-w-[92px] gap-1 rounded border border-border/50 bg-background px-2 py-0 text-[11px] font-mono text-muted-foreground hover:text-foreground focus:ring-1 focus:ring-ring focus:ring-offset-0"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end" className="min-w-[130px]">
              {STACK_OPTIONS.map((opt) => (
                <SelectItem key={opt.id} value={opt.id} className="text-xs font-mono">
                  {opt.short}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {messages.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
              title="Clear conversation"
              onClick={() => {
                setMessages([]);
                setAppliedMessageIds(new Set());
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          )}
          <Button
            variant={showSettings || needsKeyHint ? 'secondary' : 'ghost'}
            size="sm"
            className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
            onClick={() => setShowSettings((prev) => !prev)}
            title="AI Model & API Key Settings"
            aria-label="AI Model & API Key Settings"
          >
            <Settings2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {showSettings && (
        <div className="p-3 border-b bg-muted/40 space-y-2.5 text-xs">
          <div className="space-y-1">
            <label className="font-medium flex items-center gap-1.5 text-foreground">
              <KeyRound className="h-3.5 w-3.5 text-primary" />
              Gemini API Key {apiKey ? '(Saved locally)' : '(Optional if set in .env.local)'}
            </label>
            <Input
              type="password"
              value={apiKey}
              onChange={(e) => saveApiKey(e.target.value)}
              placeholder="AIza..."
              className="h-8 text-xs"
            />
            {needsKeyHint && (
              <p className="text-[11px] text-amber-500">
                Enter your Google AI Studio Gemini API key above (or set GEMINI_API_KEY in .env.local) to generate code.
              </p>
            )}
          </div>
          <div className="space-y-1">
            <label className="font-medium text-foreground">ImgBB API Key {imgbbKey ? '(Saved locally)' : '(Optional if set in .env)'}</label>
            <Input
              type="password"
              value={imgbbKey}
              onChange={(e) => saveImgbbKey(e.target.value)}
              placeholder="Optional ImgBB key..."
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <label className="font-medium text-foreground">Model</label>
            <Select value={model} onValueChange={saveModel}>
              <SelectTrigger className="h-8 w-full text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MODEL_OPTIONS.map((opt) => (
                  <SelectItem key={opt.id} value={opt.id} className="text-xs">
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      )}

      <ScrollArea className="flex-1 p-3" ref={scrollAreaRef}>
        <div className="space-y-3">
          {messages.length === 0 ? (
            <div className="py-2 space-y-2">
              <p className="text-[10px] font-mono text-muted-foreground uppercase tracking-wider px-1">
                Try
              </p>
              <div className="divide-y divide-border/40">
                {quickPrompts.slice(0, 3).map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => sendPrompt(q)}
                    disabled={loading}
                    className="w-full text-left text-xs px-1 py-2 text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((message) => {
              const isApplied = appliedMessageIds.has(message.id);
              const filePaths = message.generatedPaths || [];

              return (
                <div
                  key={message.id}
                  className={cn(
                    'flex flex-col p-3 rounded-lg text-sm',
                    message.role === 'user'
                      ? 'ml-auto max-w-[85%] bg-primary text-primary-foreground'
                      : message.isError
                        ? 'mr-auto max-w-[95%] bg-destructive/10 border border-destructive/30 text-destructive'
                        : 'mr-auto max-w-[95%] bg-muted/80'
                  )}
                >
                  {message.isError && (
                    <div className="flex items-center gap-1.5 font-medium text-xs mb-1">
                      <AlertCircle className="h-3.5 w-3.5" />
                      <span>AI Error</span>
                    </div>
                  )}

                  {message.role === 'assistant' && message.decisions && message.decisions.length > 0 && (
                    <div className="mb-2">
                      <DecisionLog
                        decisions={message.decisions}
                        isLive={false}
                        elapsedMs={message.durationMs}
                        modelUsed={message.modelUsed}
                      />
                    </div>
                  )}

                  {message.role === 'assistant' && !message.isError && message.stack && (
                    <div className="mb-1.5">
                      <span className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
                        {message.stack}
                      </span>
                    </div>
                  )}

                  {message.images && message.images.length > 0 && (
                    <div className="mb-2 space-y-1.5">
                      <div className="flex flex-wrap gap-1.5">
                        {message.images.map((img) => (
                          <img
                            key={img.id}
                            src={img.previewUrl}
                            alt={img.name}
                            className="h-16 w-16 rounded-md object-cover border border-white/20"
                          />
                        ))}
                      </div>
                      {message.hostedImageUrls && message.hostedImageUrls.length > 0 && (
                        <div className="flex flex-col gap-0.5">
                          {message.hostedImageUrls.map((h) => (
                            <a
                              key={h.url}
                              href={h.url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[10px] font-mono underline underline-offset-2 opacity-90 truncate hover:opacity-100"
                            >
                              {h.url}
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {message.role === 'assistant' && !message.isError ? (
                    <MarkdownText content={message.content} />
                  ) : (
                    <div className="whitespace-pre-wrap break-words text-xs leading-relaxed">
                      {message.content}
                    </div>
                  )}

                  {message.generatedImagePreviews && message.generatedImagePreviews.length > 0 && (
                    <div className="mt-2.5 grid grid-cols-2 gap-1.5">
                      {message.generatedImagePreviews.map((img) => (
                        <div
                          key={img.path}
                          className="rounded-md border border-border/60 bg-background/70 overflow-hidden"
                        >
                          <button
                            type="button"
                            onClick={() => onSelectFile?.(img.path)}
                            title={`Open ${img.path} in IDE`}
                            className="group w-full text-left hover:opacity-95 transition-opacity"
                          >
                            <img
                              src={img.url}
                              alt={img.path}
                              className="w-full h-24 object-cover bg-muted/30"
                            />
                            <div className="px-1.5 py-1 text-[10px] font-mono text-muted-foreground truncate group-hover:text-foreground">
                              {img.path}
                            </div>
                          </button>
                          {img.hostedUrl && (
                            <a
                              href={img.hostedUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="block px-1.5 pb-1 text-[10px] font-mono text-primary truncate hover:underline"
                              title={img.hostedUrl}
                            >
                              {img.hostedUrl}
                            </a>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {filePaths.length > 0 && (
                    <div className="mt-2.5 pt-2 border-t border-border/50 flex flex-wrap gap-1">
                      {filePaths.map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => onSelectFile?.(p)}
                          className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-background/80 border border-border/50 text-muted-foreground hover:text-foreground hover:border-border transition-colors"
                        >
                          {p}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="mt-2 text-[11px] opacity-75 flex justify-between items-center gap-2">
                    <span>
                      {message.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                    {message.role === 'assistant' && !message.isError && filePaths.length > 0 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 px-2 text-xs"
                        onClick={() => handleApplyMessageFiles(message)}
                      >
                        {isApplied ? (
                          <>
                            <Check className="h-3 w-3 mr-1 text-green-500" />
                            Applied
                          </>
                        ) : (
                          <>
                            <FileDown className="h-3 w-3 mr-1" />
                            Apply Files
                          </>
                        )}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })
          )}

          {loading && (
            <DecisionLog
              decisions={streamDecisions}
              isLive={true}
              chars={streamChars}
              elapsedMs={streamElapsedMs}
            />
          )}
        </div>
      </ScrollArea>

      <form
        onSubmit={handleSubmit}
        onDragOver={(e) => {
          e.preventDefault();
          if (!loading) setIsDraggingImage(true);
        }}
        onDragLeave={() => setIsDraggingImage(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDraggingImage(false);
          if (!loading && e.dataTransfer.files?.length) {
            void addImageFiles(e.dataTransfer.files);
          }
        }}
        className={cn(
          'p-2.5 border-t border-border/50 bg-background space-y-2 transition-colors',
          isDraggingImage && 'bg-primary/5 border-primary/50'
        )}
      >
        {attachedImages.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {attachedImages.map((img) => (
              <div key={img.id} className="relative group">
                <img
                  src={img.previewUrl}
                  alt={img.name}
                  className="h-11 w-11 rounded-md object-cover border border-border/60"
                />
                <button
                  type="button"
                  onClick={() => removeAttachedImage(img.id)}
                  aria-label={`Remove ${img.name}`}
                  className="absolute -top-1.5 -right-1.5 h-4 w-4 rounded-full bg-background border border-border text-foreground flex items-center justify-center shadow-sm hover:bg-destructive hover:text-destructive-foreground transition-colors"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) {
              void addImageFiles(e.target.files);
            }
            e.target.value = '';
          }}
        />

        <div className="flex items-center gap-1 rounded-lg border border-border/60 bg-muted/20 px-1.5 py-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={loading || attachedImages.length >= MAX_IMAGES_PER_PROMPT}
            onClick={() => fileInputRef.current?.click()}
            title="Attach reference image (or paste/drop)"
            aria-label="Attach reference image"
            className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground"
          >
            <ImagePlus className="h-3.5 w-3.5" />
          </Button>
          <Input
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => {
              const items = e.clipboardData?.items;
              if (!items) return;
              const pastedImages: File[] = [];
              for (let i = 0; i < items.length; i++) {
                if (items[i].type.startsWith('image/')) {
                  const file = items[i].getAsFile();
                  if (file) pastedImages.push(file);
                }
              }
              if (pastedImages.length > 0) {
                e.preventDefault();
                void addImageFiles(pastedImages);
              }
            }}
            placeholder={
              attachedImages.length > 0
                ? 'Instructions for image(s)...'
                : 'Message or attach image...'
            }
            disabled={loading}
            className="h-7 flex-1 border-0 bg-transparent px-1 text-xs shadow-none focus-visible:ring-0"
          />
          <Button
            type="submit"
            size="icon"
            disabled={loading || (!input.trim() && attachedImages.length === 0)}
            aria-label="Send message"
            className="h-7 w-7 shrink-0"
          >
            <Send className="h-3.5 w-3.5" />
          </Button>
        </div>
      </form>
    </div>
  );
}
