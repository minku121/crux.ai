'use client';

import React, { useState, useRef, useEffect, FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
  RotateCcw,
  Square,
  Loader2,
  Wrench,
} from 'lucide-react';
import { ScrollArea } from '@/components/ui/scroll-area';
import { ChatMarkdown } from '@/components/chat-markdown';
import { cn } from '@/lib/utils';
import {
  parseCruxArtifactResponse,
  extractPartialArtifactCheckpoint,
  isImageFile,
  toImageDataUrl,
  ProjectFiles,
  TechStack,
  ConcreteStack,
  STACK_LABELS,
} from '@/lib/parse-artifact';
import {
  collectRuntimeDiagnostics,
  formatDiagnosticsReport,
  type RuntimeDiagnosticsSnapshot,
} from '@/lib/validate-workspace';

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

interface RetryContext {
  prompt: string;
  images?: ImageAttachment[];
  partialRaw?: string;
}

interface RecoveryNotice {
  message: string;
  savedFilesCount: number;
  attempt?: number;
  maxAttempts?: number;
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
  retryContext?: RetryContext;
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
  onGeneratingChange?: (generating: boolean) => void;
  runtimeDiagnostics?: RuntimeDiagnosticsSnapshot;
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

const MODEL_OPTIONS = [
  { id: 'crux-fast', label: 'Crux Fast' },
  { id: 'crux-simple', label: 'Crux Simple' },
  { id: 'crux-advance', label: 'Crux Advance' },
  { id: 'crux-ember', label: 'Muse Ember 1.1' },
  { id: 'crux-nemotron-ultra', label: 'Nemotron 3 Ultra' },
  { id: 'crux-nemotron-super-vl', label: 'Nemotron 3.5 Super VL' },
  { id: 'crux-nemotron-lightning', label: 'Nemotron 3.5 Lightning' },
  { id: 'crux-nemotron-nano-omni', label: 'Nemotron 3 Nano Omni' },
  { id: 'crux-intellect-4', label: 'Intellect 4' },
];

const OPENROUTER_MODEL_IDS = new Set([
  'crux-ember',
  'crux-nemotron-ultra',
  'crux-nemotron-super-vl',
  'crux-nemotron-lightning',
  'crux-nemotron-nano-omni',
  'crux-intellect-4',
]);

const API_KEY_STORAGE = 'crux_gemini_api_key';
const OPENROUTER_KEY_STORAGE = 'crux_openrouter_api_key';
const IMGBB_KEY_STORAGE = 'crux_imgbb_api_key';
const MODEL_STORAGE = 'crux_model_tier';

const SAFE_ERROR_MESSAGES = new Set([
  'Usage limit reached. Please wait a moment and try again.',
  'Access key is missing or invalid. Please check your key in Settings.',
  'Access key is not configured. Add your key in Settings to continue.',
  'Crux AI is temporarily busy. Please try again in a few seconds.',
  'Unable to fulfill that request. Please rephrase and try again.',
  'Request is too large. Try shortening your prompt or removing extra attachments.',
  'Response paused while generating. Keeping completed code and retrying...',
  'Something went wrong while generating your response. Please try again.',
]);

const NON_RETRYABLE_CLIENT_CODES = new Set([
  'MISSING_API_KEY',
  'INVALID_API_KEY',
  'CONTENT_BLOCKED',
  'REQUEST_TOO_LARGE',
]);

const MAX_CLIENT_AUTO_RETRIES = 3;
const CLIENT_INITIAL_STALL_MS = 45_000;
const CLIENT_STREAM_STALL_MS = 28_000;

class StreamAttemptError extends Error {
  code?: string;
  retryable: boolean;
  partialText?: string;

  constructor(message: string, options?: { code?: string; retryable?: boolean; partialText?: string }) {
    super(message);
    this.name = 'StreamAttemptError';
    this.code = options?.code;
    this.retryable = options?.retryable ?? true;
    this.partialText = options?.partialText;
  }
}

function maskClientError(err: unknown): string {
  const msg = err instanceof Error ? err.message : '';
  if (SAFE_ERROR_MESSAGES.has(msg)) return msg;
  const lower = msg.toLowerCase();
  if (lower.includes('limit') || lower.includes('429') || lower.includes('quota')) {
    return 'Usage limit reached. Please wait a moment and try again.';
  }
  if (lower.includes('key') || lower.includes('401') || lower.includes('403')) {
    return 'Access key is missing or invalid. Please check your key in Settings.';
  }
  if (lower.includes('network') || lower.includes('fetch') || lower.includes('abort')) {
    return 'Connection interrupted. Please check your network and try again.';
  }
  return 'Something went wrong while generating your response. Please try again.';
}

export function AIChat({
  files,
  selectedStack,
  onStackChange,
  onGenerateFiles,
  onSelectFile,
  onGeneratingChange,
  runtimeDiagnostics,
}: AIChatProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [attachedImages, setAttachedImages] = useState<ImageAttachment[]>([]);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [loading, setLoading] = useState(false);
  const [streamDecisions, setStreamDecisions] = useState<DecisionItem[]>([]);
  const [streamChars, setStreamChars] = useState(0);
  const [streamElapsedMs, setStreamElapsedMs] = useState(0);
  const [recoveryNotice, setRecoveryNotice] = useState<RecoveryNotice | null>(null);
  const [appliedMessageIds, setAppliedMessageIds] = useState<Set<string>>(new Set());
  const [apiKey, setApiKey] = useState('');
  const [openrouterKey, setOpenrouterKey] = useState('');
  const [imgbbKey, setImgbbKey] = useState('');
  const [model, setModel] = useState('crux-simple');
  const [showSettings, setShowSettings] = useState(false);
  const [needsKeyHint, setNeedsKeyHint] = useState(false);

  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const userCancelledRef = useRef(false);
  const runtimeDiagnosticsRef = useRef(runtimeDiagnostics);
  runtimeDiagnosticsRef.current = runtimeDiagnostics;
  const autoRepairCountRef = useRef(0);
  const [pendingRuntimeCheck, setPendingRuntimeCheck] = useState(false);
  const sendPromptRef = useRef<typeof sendPrompt | null>(null);
  const onGenerateFilesRef = useRef(onGenerateFiles);
  onGenerateFilesRef.current = onGenerateFiles;

  useEffect(() => {
    onGeneratingChange?.(loading);
  }, [loading, onGeneratingChange]);

  useEffect(() => {
    try {
      const savedKey = localStorage.getItem(API_KEY_STORAGE) || '';
      const savedOpenrouter = localStorage.getItem(OPENROUTER_KEY_STORAGE) || '';
      const savedImgbb = localStorage.getItem(IMGBB_KEY_STORAGE) || '';
      const savedModel = localStorage.getItem(MODEL_STORAGE) || 'crux-simple';
      if (savedKey) setApiKey(savedKey);
      if (savedOpenrouter) setOpenrouterKey(savedOpenrouter);
      if (savedImgbb) setImgbbKey(savedImgbb);
      const validIds = new Set(MODEL_OPTIONS.map((m) => m.id));
      setModel(validIds.has(savedModel) ? savedModel : 'crux-simple');
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    const el = scrollAreaRef.current?.querySelector('[data-radix-scroll-area-viewport]') as HTMLElement | null;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, loading, streamDecisions.length, recoveryNotice]);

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

  const saveOpenrouterKey = (val: string) => {
    setOpenrouterKey(val);
    setNeedsKeyHint(false);
    try {
      if (val.trim()) {
        localStorage.setItem(OPENROUTER_KEY_STORAGE, val.trim());
      } else {
        localStorage.removeItem(OPENROUTER_KEY_STORAGE);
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

  const handleStopGeneration = () => {
    userCancelledRef.current = true;
    activeAbortRef.current?.abort();
  };

  const sendPrompt = async (
    promptText: string,
    imagesOverride?: ImageAttachment[],
    resumeOpts?: { partialRaw?: string; replaceErrorMessageId?: string; isAutoRepair?: boolean }
  ) => {
    const trimmed = promptText.trim();
    const imagesToSend = imagesOverride ?? attachedImages;
    if ((!trimmed && imagesToSend.length === 0) || loading) return;

    userCancelledRef.current = false;
    const isManualResume = Boolean(resumeOpts?.replaceErrorMessageId);
    const isAutoRepair = Boolean(resumeOpts?.isAutoRepair);
    if (!isAutoRepair) {
      autoRepairCountRef.current = 0;
    }
    setPendingRuntimeCheck(false);
    const userMessageId = Date.now().toString();

    const historySnapshot = messages
      .filter((m) => !m.isError)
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
      }));

    if (resumeOpts?.replaceErrorMessageId) {
      setMessages((prev) => prev.filter((m) => m.id !== resumeOpts.replaceErrorMessageId));
    } else {
      const userMessage: Message = {
        id: userMessageId,
        role: 'user',
        content: trimmed || `Build from reference image${imagesToSend.length > 1 ? 's' : ''}`,
        images: imagesToSend.length > 0 ? imagesToSend : undefined,
        timestamp: new Date(),
      };
      setMessages((prev) => [...prev, userMessage]);
    }

    if (!imagesOverride && !isManualResume) {
      setInput('');
      setAttachedImages([]);
    }
    setStreamDecisions([]);
    setStreamChars(0);
    setStreamElapsedMs(0);
    if (!isAutoRepair) {
      setRecoveryNotice(null);
    }
    setLoading(true);

    const startedAt = Date.now();
    const collectedDecisions: DecisionItem[] = [];
    let accumulatedPartialRaw = resumeOpts?.partialRaw || '';
    let workingFiles: ProjectFiles = { ...files };
    const turnGeneratedFiles: ProjectFiles = {};
    const turnShellCommands = new Set<string>();
    const appliedFileContentMap = new Map<string, string>();
    let lastInferredStack: ConcreteStack | undefined;

    const applyPartialCheckpoint = (candidateRaw: string) => {
      if (!candidateRaw.trim()) return null;
      const checkpoint = extractPartialArtifactCheckpoint(candidateRaw);
      if (checkpoint.stack) lastInferredStack = checkpoint.stack;

      const changedFiles: ProjectFiles = {};
      for (const [filePath, fileObj] of Object.entries(checkpoint.completedFiles)) {
        workingFiles[filePath] = fileObj;
        turnGeneratedFiles[filePath] = fileObj;
        if (appliedFileContentMap.get(filePath) !== fileObj.content) {
          appliedFileContentMap.set(filePath, fileObj.content);
          changedFiles[filePath] = fileObj;
        }
      }
      for (const cmd of checkpoint.completedShellCommands) {
        turnShellCommands.add(cmd);
      }

      if (Object.keys(changedFiles).length > 0) {
        // Apply all completed files generated in this turn so far; shell commands run once generation completes
        onGenerateFilesRef.current({ ...turnGeneratedFiles }, [], lastInferredStack || checkpoint.stack);
      }

      return checkpoint;
    };

    if (accumulatedPartialRaw) {
      applyPartialCheckpoint(accumulatedPartialRaw);
    }

    let completedRawContent = '';
    let finalModelUsed: string | undefined;
    let finalGeneratedImageLinks: Array<{ path: string; url: string }> = [];
    let finalError: unknown = null;
    let finishedSuccessfully = false;

    try {
      for (let clientAttempt = 0; clientAttempt <= MAX_CLIENT_AUTO_RETRIES; clientAttempt++) {
        if (userCancelledRef.current) break;

        const controller = new AbortController();
        activeAbortRef.current = controller;

        let stallTimedOut = false;
        let hasStreamProgress = false;
        let lastActivityAt = Date.now();

        const stallInterval = setInterval(() => {
          const timeoutLimit = hasStreamProgress ? CLIENT_STREAM_STALL_MS : CLIENT_INITIAL_STALL_MS;
          if (Date.now() - lastActivityAt > timeoutLimit) {
            stallTimedOut = true;
            controller.abort();
          }
        }, 1000);

        try {
          const res = await fetch('/api/assistant', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              prompt: trimmed,
              images: imagesToSend.map((img) => ({
                name: img.name,
                mimeType: img.mimeType,
                data: img.data,
              })),
              stack: selectedStack,
              history: historySnapshot,
              currentFiles: workingFiles,
              runtimeDiagnostics: runtimeDiagnosticsRef.current,
              partialResponse: accumulatedPartialRaw || undefined,
              resumeAttempt: clientAttempt,
              apiKey: apiKey.trim() || undefined,
              openrouterApiKey: openrouterKey.trim() || undefined,
              imgbbApiKey: imgbbKey.trim() || undefined,
              model,
              stream: true,
            }),
          });

          lastActivityAt = Date.now();
          const contentType = res.headers.get('content-type') || '';

          if (!res.ok || !contentType.includes('application/x-ndjson') || !res.body) {
            const data = await res.json().catch(() => null);
            if (data?.code === 'MISSING_API_KEY' || data?.code === 'INVALID_API_KEY') {
              setNeedsKeyHint(true);
              setShowSettings(true);
            }
            const errCode = data?.code || (res.status === 429 ? 'RATE_LIMIT' : res.status >= 500 ? 'SERVICE_BUSY' : undefined);
            const retryable = !NON_RETRYABLE_CLIENT_CODES.has(errCode || '') && (res.status === 429 || res.status >= 500);
            throw new StreamAttemptError(
              data?.error || 'Something went wrong while generating your response. Please try again.',
              { code: errCode, retryable }
            );
          }

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let passCompleted = false;

          const handleEvent = (line: string) => {
            const trimmedLine = line.trim();
            if (!trimmedLine) return;
            lastActivityAt = Date.now();

            const evt = JSON.parse(trimmedLine) as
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
                  generatedImageLinks?: Array<{ path: string; url: string }>;
                }
              | { type: 'error'; error: string; code?: string; retryable?: boolean; partialText?: string };

            if (evt.type === 'decision') {
              const item: DecisionItem = {
                id: `a${clientAttempt}-${evt.id}`,
                label: evt.label,
                detail: evt.detail,
              };
              collectedDecisions.push(item);
              setStreamDecisions([...collectedDecisions]);
            } else if (evt.type === 'heartbeat') {
              // Keeps client stall timer fresh while server actively waits/recovers
            } else if (evt.type === 'progress') {
              hasStreamProgress = true;
              setStreamChars(evt.chars);
            } else if (evt.type === 'partial') {
              hasStreamProgress = true;
              if (evt.text) {
                accumulatedPartialRaw = evt.text;
                const cp = applyPartialCheckpoint(accumulatedPartialRaw);
                if (cp && recoveryNotice) {
                  setRecoveryNotice((prev) =>
                    prev ? { ...prev, savedFilesCount: Object.keys(turnGeneratedFiles).length } : prev
                  );
                }
              }
            } else if (evt.type === 'retry') {
              hasStreamProgress = true;
              setRecoveryNotice({
                message: evt.message,
                savedFilesCount: Object.keys(turnGeneratedFiles).length,
                attempt: evt.attempt,
                maxAttempts: evt.maxAttempts,
              });
            } else if (evt.type === 'uploaded_images') {
              if (!isManualResume) {
                setMessages((prev) =>
                  prev.map((m) => (m.id === userMessageId ? { ...m, hostedImageUrls: evt.images } : m))
                );
              }
            } else if (evt.type === 'done') {
              passCompleted = true;
              completedRawContent = evt.text || '';
              finalModelUsed = evt.model;
              finalGeneratedImageLinks = evt.generatedImageLinks || [];
            } else if (evt.type === 'error') {
              if (evt.code === 'MISSING_API_KEY' || evt.code === 'INVALID_API_KEY') {
                setNeedsKeyHint(true);
                setShowSettings(true);
              }
              if (evt.partialText) {
                accumulatedPartialRaw = evt.partialText;
                applyPartialCheckpoint(accumulatedPartialRaw);
              }
              throw new StreamAttemptError(evt.error || 'Failed to process AI request.', {
                code: evt.code,
                retryable: evt.retryable ?? !NON_RETRYABLE_CLIENT_CODES.has(evt.code || ''),
                partialText: evt.partialText,
              });
            }
          };

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            lastActivityAt = Date.now();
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

          if (!passCompleted) {
            throw new StreamAttemptError('Connection ended before response completed.', {
              code: 'STREAM_DROPPED',
              retryable: true,
            });
          }

          finishedSuccessfully = true;
          clearInterval(stallInterval);
          break;
        } catch (err: unknown) {
          clearInterval(stallInterval);
          finalError = err;

          if (userCancelledRef.current) {
            break;
          }

          const errCode =
            err instanceof StreamAttemptError
              ? err.code
              : stallTimedOut
                ? 'STREAM_STALLED'
                : 'STREAM_INTERRUPTED';

          const isRetryable =
            stallTimedOut ||
            (err instanceof StreamAttemptError
              ? err.retryable && !NON_RETRYABLE_CLIENT_CODES.has(err.code || '')
              : true);

          if (isRetryable && clientAttempt < MAX_CLIENT_AUTO_RETRIES) {
            const savedCount = Object.keys(turnGeneratedFiles).length;
            const nextTry = clientAttempt + 2;
            const maxTries = MAX_CLIENT_AUTO_RETRIES + 1;
            const noticeMessage = stallTimedOut
              ? savedCount > 0
                ? `No response received for a while — saved ${savedCount} file${savedCount === 1 ? '' : 's'}. Retrying from checkpoint (${nextTry}/${maxTries})...`
                : `AI response stalled — retrying automatically (${nextTry}/${maxTries})...`
              : errCode === 'RATE_LIMIT'
                ? `Usage limit reached — ${savedCount > 0 ? `saved ${savedCount} files. ` : ''}Waiting briefly before continuing (${nextTry}/${maxTries})...`
                : `AI stream interrupted — ${savedCount > 0 ? `saved ${savedCount} file${savedCount === 1 ? '' : 's'}. ` : ''}Continuing from checkpoint (${nextTry}/${maxTries})...`;

            setRecoveryNotice({
              message: noticeMessage,
              savedFilesCount: savedCount,
              attempt: nextTry,
              maxAttempts: maxTries,
            });

            collectedDecisions.push({
              id: `c${clientAttempt}-recover`,
              label: stallTimedOut ? 'Stream timed out — retrying' : 'AI error — continuing from checkpoint',
              detail: savedCount > 0 ? `${savedCount} files kept · attempt ${nextTry}/${maxTries}` : `attempt ${nextTry}/${maxTries}`,
            });
            setStreamDecisions([...collectedDecisions]);

            const delayMs = errCode === 'RATE_LIMIT' ? 3000 : 1500;
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            continue;
          }

          break;
        } finally {
          if (activeAbortRef.current === controller) {
            activeAbortRef.current = null;
          }
        }
      }

      if (userCancelledRef.current) {
        const savedPaths = Object.keys(turnGeneratedFiles);
        if (savedPaths.length > 0) {
          const stoppedId = (Date.now() + 1).toString();
          setMessages((prev) => [
            ...prev,
            {
              id: stoppedId,
              role: 'assistant',
              content: `Generation stopped by you. Kept ${savedPaths.length} completed file${savedPaths.length === 1 ? '' : 's'} in the workspace.`,
              rawContent: accumulatedPartialRaw || undefined,
              generatedPaths: savedPaths,
              stack: lastInferredStack,
              decisions: collectedDecisions.length > 0 ? collectedDecisions : undefined,
              durationMs: Date.now() - startedAt,
              retryContext: {
                prompt: trimmed,
                images: imagesToSend.length > 0 ? imagesToSend : undefined,
                partialRaw: accumulatedPartialRaw || undefined,
              },
              timestamp: new Date(),
            },
          ]);
          setAppliedMessageIds((prev) => new Set([...prev, stoppedId]));
        }
        return;
      }

      if (finishedSuccessfully) {
        const parsed = parseCruxArtifactResponse(completedRawContent);
        const mergedFiles: ProjectFiles = {
          ...turnGeneratedFiles,
          ...parsed.files,
        };
        const mergedShellCommands = Array.from(
          new Set([...turnShellCommands, ...parsed.shellCommands])
        );
        const generatedPaths = Object.keys(mergedFiles);
        const hostedMap = new Map(finalGeneratedImageLinks.map((l) => [l.path, l.url]));
        const generatedImagePreviews = generatedPaths
          .filter((p) => isImageFile(p))
          .map((p) => ({
            path: p,
            url: toImageDataUrl(p, mergedFiles[p].content),
            hostedUrl: hostedMap.get(p),
          }));

        let displayContent = parsed.summaryText;
        if (!displayContent) {
          displayContent =
            generatedPaths.length > 0
              ? `Generated ${generatedPaths.length} file${generatedPaths.length === 1 ? '' : 's'}${parsed.title ? ` for "${parsed.title}"` : ''}.`
              : completedRawContent.trim() || 'Done.';
        }

        const assistantId = (Date.now() + 1).toString();
        const assistantMessage: Message = {
          id: assistantId,
          role: 'assistant',
          content: displayContent,
          rawContent: completedRawContent,
          generatedPaths,
          generatedImagePreviews: generatedImagePreviews.length > 0 ? generatedImagePreviews : undefined,
          shellCommands: mergedShellCommands,
          stack: parsed.stack || lastInferredStack,
          decisions: collectedDecisions,
          modelUsed: finalModelUsed,
          durationMs: Date.now() - startedAt,
          timestamp: new Date(),
        };

        setMessages((prev) => [...prev, assistantMessage]);

        if (generatedPaths.length > 0 || mergedShellCommands.length > 0) {
          onGenerateFilesRef.current(mergedFiles, mergedShellCommands, parsed.stack || lastInferredStack);
          setAppliedMessageIds((prev) => new Set([...prev, assistantId]));
          if (!isAutoRepair && generatedPaths.length > 0 && autoRepairCountRef.current < 1) {
            setPendingRuntimeCheck(true);
          }
        }
        return;
      }

      // All retries exhausted — surface masked error while keeping any saved partial files
      const savedPaths = Object.keys(turnGeneratedFiles);
      const maskedMsg = maskClientError(finalError);
      const errorMsg =
        savedPaths.length > 0
          ? `${maskedMsg} (${savedPaths.length} generated file${savedPaths.length === 1 ? ' was' : 's were'} kept in your workspace.)`
          : maskedMsg;
      const errCode = finalError instanceof StreamAttemptError ? finalError.code : undefined;
      const canManualResume = !NON_RETRYABLE_CLIENT_CODES.has(errCode || '');

      const errId = (Date.now() + 1).toString();
      setMessages((prev) => [
        ...prev,
        {
          id: errId,
          role: 'assistant',
          content: errorMsg,
          rawContent: accumulatedPartialRaw || undefined,
          generatedPaths: savedPaths.length > 0 ? savedPaths : undefined,
          decisions: collectedDecisions.length > 0 ? collectedDecisions : undefined,
          durationMs: Date.now() - startedAt,
          isError: true,
          retryContext: canManualResume
            ? {
                prompt: trimmed,
                images: imagesToSend.length > 0 ? imagesToSend : undefined,
                partialRaw: accumulatedPartialRaw || undefined,
              }
            : undefined,
          timestamp: new Date(),
        },
      ]);
    } catch (err: unknown) {
      const errorMsg = maskClientError(err);
      const savedPaths = Object.keys(turnGeneratedFiles);
      setMessages((prev) => [
        ...prev,
        {
          id: (Date.now() + 1).toString(),
          role: 'assistant',
          content: errorMsg,
          generatedPaths: savedPaths.length > 0 ? savedPaths : undefined,
          decisions: collectedDecisions.length > 0 ? collectedDecisions : undefined,
          durationMs: Date.now() - startedAt,
          isError: true,
          retryContext: {
            prompt: trimmed,
            images: imagesToSend.length > 0 ? imagesToSend : undefined,
            partialRaw: accumulatedPartialRaw || undefined,
          },
          timestamp: new Date(),
        },
      ]);
    } finally {
      activeAbortRef.current = null;
      setRecoveryNotice(null);
      setLoading(false);
    }
  };
  sendPromptRef.current = sendPrompt;

  useEffect(() => {
    if (!pendingRuntimeCheck || loading) return;
    const errors = collectRuntimeDiagnostics(runtimeDiagnostics).filter((d) => d.severity === 'error');
    if (errors.length > 0 && autoRepairCountRef.current < 1) {
      const timer = setTimeout(() => {
        const latestErrors = collectRuntimeDiagnostics(runtimeDiagnosticsRef.current).filter(
          (d) => d.severity === 'error'
        );
        if (latestErrors.length === 0 || autoRepairCountRef.current >= 1) {
          setPendingRuntimeCheck(false);
          return;
        }
        autoRepairCountRef.current = 1;
        setPendingRuntimeCheck(false);
        setRecoveryNotice({
          message: 'Detected WebContainer/Terminal error — diagnosing and deciding next fix...',
          savedFilesCount: Object.keys(files).length,
        });
        const report = formatDiagnosticsReport(latestErrors);
        void sendPromptRef.current?.(
          `WebContainer/Terminal reported error(s) after generation:\n${report}\n\nInspect the WebContainer and Terminal diagnostics above (ignore Instant Preview), decide the required next action (fix broken files/syntax/imports, update dependencies, and/or emit shell commands), and output the complete fix.`,
          undefined,
          { isAutoRepair: true }
        );
      }, 1500);
      return () => clearTimeout(timer);
    }

    const wcStatus = runtimeDiagnostics?.webContainer?.status;
    const wcWaitMs =
      wcStatus === 'booting' || wcStatus === 'installing'
        ? 18_000
        : wcStatus === 'running'
          ? 5_000
          : 2_500;
    const settleTimer = setTimeout(() => {
      setPendingRuntimeCheck(false);
    }, wcWaitMs);
    return () => clearTimeout(settleTimer);
  }, [pendingRuntimeCheck, loading, runtimeDiagnostics]);

  const activeRuntimeErrors = collectRuntimeDiagnostics(runtimeDiagnostics).filter(
    (d) => d.severity === 'error'
  );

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
          <Select value={selectedStack} onValueChange={(v) => onStackChange(v as TechStack)}>
            <SelectTrigger
              aria-label="Target stack"
              title="Target stack"
              className="h-6 w-auto min-w-[92px] gap-1.5 rounded border border-border/50 bg-background px-2 py-0 text-[11px] font-mono text-foreground shadow-none focus:ring-1"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end" className="min-w-[120px]">
              {STACK_OPTIONS.map((opt) => (
                <SelectItem key={opt.id} value={opt.id} className="text-xs font-mono py-1.5">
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
              Gemini API Key {apiKey ? '(Saved locally)' : '(Optional if set in .env)'}
            </label>
            <Input
              type="password"
              value={apiKey}
              onChange={(e) => saveApiKey(e.target.value)}
              placeholder="Enter Gemini API key..."
              className="h-8 text-xs"
            />
            {needsKeyHint && !OPENROUTER_MODEL_IDS.has(model) && (
              <p className="text-[11px] text-amber-500">
                Enter your Gemini API key above or configure GEMINI_API_KEY in .env to continue.
              </p>
            )}
          </div>
          <div className="space-y-1">
            <label className="font-medium flex items-center gap-1.5 text-foreground">
              <KeyRound className="h-3.5 w-3.5 text-primary" />
              OpenRouter API Key {openrouterKey ? '(Saved locally)' : '(Optional if set in .env)'}
            </label>
            <Input
              type="password"
              value={openrouterKey}
              onChange={(e) => saveOpenrouterKey(e.target.value)}
              placeholder="Enter OpenRouter key (sk-or-...)..."
              className="h-8 text-xs"
            />
            {needsKeyHint && OPENROUTER_MODEL_IDS.has(model) && (
              <p className="text-[11px] text-amber-500">
                Enter your OpenRouter API key above or configure OPENROUTER_API_KEY in .env to continue.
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
              <SelectTrigger className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground">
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

                  {message.role === 'user' ? (
                    <div className="whitespace-pre-wrap break-words text-xs leading-relaxed">
                      {message.content}
                    </div>
                  ) : (
                    <ChatMarkdown content={message.content} />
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
                    <div className="flex items-center gap-1">
                      {message.role === 'assistant' && message.retryContext && !loading && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-xs text-foreground hover:bg-background/60"
                          onClick={() =>
                            sendPrompt(
                              message.retryContext!.prompt,
                              message.retryContext!.images,
                              {
                                partialRaw: message.retryContext!.partialRaw,
                                replaceErrorMessageId: message.id,
                              }
                            )
                          }
                        >
                          <RotateCcw className="h-3 w-3 mr-1" />
                          Continue
                        </Button>
                      )}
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
                </div>
              );
            })
          )}

          {loading && recoveryNotice && (
            <div className="mr-auto max-w-[95%] rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300 flex items-start gap-2 shadow-sm animate-in fade-in duration-200">
              <Loader2 className="h-3.5 w-3.5 mt-0.5 shrink-0 animate-spin" />
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="font-medium leading-snug">{recoveryNotice.message}</div>
                {recoveryNotice.savedFilesCount > 0 && (
                  <div className="text-[10px] opacity-80 font-mono">
                    {recoveryNotice.savedFilesCount} generated file{recoveryNotice.savedFilesCount === 1 ? '' : 's'} added to workspace · waiting to finish remaining code
                  </div>
                )}
              </div>
            </div>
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

      {!loading && activeRuntimeErrors.length > 0 && (
        <div className="mx-2.5 mb-2 flex items-center justify-between gap-2 rounded-md border border-destructive/35 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
          <div className="flex items-center gap-1.5 min-w-0">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate font-medium">
              {activeRuntimeErrors[0].message.split('\n')[0]}
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            onClick={() =>
              void sendPrompt(
                `WebContainer/Terminal reported error(s):\n\n${formatDiagnosticsReport(
                  activeRuntimeErrors
                )}\n\nIgnore Instant Preview, inspect these WebContainer/Terminal errors, decide the required next action (code/config fix and/or shell commands), and output the complete fix.`
              )
            }
            className="h-6 px-2 text-[11px] gap-1 shrink-0"
          >
            <Wrench className="h-3 w-3" />
            Fix with AI
          </Button>
        </div>
      )}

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
          {loading ? (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              onClick={handleStopGeneration}
              title="Stop generation (keeps completed files)"
              aria-label="Stop generation"
              className="h-7 w-7 shrink-0 text-destructive hover:text-destructive hover:bg-destructive/10"
            >
              <Square className="h-3 w-3 fill-current" />
            </Button>
          ) : (
            <Button
              type="submit"
              size="icon"
              disabled={!input.trim() && attachedImages.length === 0}
              aria-label="Send message"
              className="h-7 w-7 shrink-0"
            >
              <Send className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
