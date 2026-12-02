'use client';

import React, { useState, useRef, useEffect, FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Send,
  Loader2,
  FileDown,
  KeyRound,
  Sparkles,
  Check,
  AlertCircle,
  Settings2,
  Trash2,
  Layers,
} from 'lucide-react';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';
import {
  parseBoltArtifactResponse,
  ProjectFiles,
  TechStack,
  ConcreteStack,
  STACK_LABELS,
} from '@/lib/parse-artifact';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  rawContent?: string;
  generatedPaths?: string[];
  shellCommands?: string[];
  stack?: ConcreteStack;
  isError?: boolean;
  timestamp: Date;
}

interface AIChatProps {
  files: ProjectFiles;
  selectedStack: TechStack;
  onStackChange: (stack: TechStack) => void;
  onGenerateFiles: (files: ProjectFiles, shellCommands?: string[], detectedStack?: ConcreteStack) => void;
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
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite (Fast)' },
  { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash' },
  { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
  { id: 'gemini-flash-latest', label: 'Gemini Flash Latest' },
  { id: 'gemini-pro-latest', label: 'Gemini Pro Latest' },
];

const API_KEY_STORAGE = 'crux_gemini_api_key';
const MODEL_STORAGE = 'crux_gemini_model';

export function AIChat({ files, selectedStack, onStackChange, onGenerateFiles }: AIChatProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [appliedMessageIds, setAppliedMessageIds] = useState<Set<string>>(new Set());
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('gemini-3.5-flash-lite');
  const [showSettings, setShowSettings] = useState(false);
  const [needsKeyHint, setNeedsKeyHint] = useState(false);

  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      const savedKey = localStorage.getItem(API_KEY_STORAGE) || '';
      const savedModel = localStorage.getItem(MODEL_STORAGE) || 'gemini-3.5-flash-lite';
      if (savedKey) setApiKey(savedKey);
      const validIds = new Set(MODEL_OPTIONS.map((m) => m.id));
      setModel(validIds.has(savedModel) ? savedModel : 'gemini-3.5-flash-lite');
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    const el = scrollAreaRef.current?.querySelector('[data-radix-scroll-area-viewport]') as HTMLElement | null;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, loading]);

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

  const saveModel = (val: string) => {
    setModel(val);
    try {
      localStorage.setItem(MODEL_STORAGE, val);
    } catch {
      // Ignore storage errors
    }
  };

  const sendPrompt = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || loading) return;

    const userMessage: Message = {
      id: Date.now().toString(),
      role: 'user',
      content: trimmed,
      timestamp: new Date(),
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput('');
    setLoading(true);

    try {
      const res = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: trimmed,
          stack: selectedStack,
          history: messages
            .filter((m) => !m.isError)
            .map((m) => ({
              role: m.role,
              content: m.rawContent || m.content,
            })),
          currentFiles: files,
          apiKey: apiKey.trim() || undefined,
          model,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        if (data?.code === 'MISSING_API_KEY' || data?.code === 'INVALID_API_KEY') {
          setNeedsKeyHint(true);
          setShowSettings(true);
        }
        throw new Error(data?.error || `Request failed with status ${res.status}`);
      }

      const rawContent: string = data.response || data.text || '';
      const parsed = parseBoltArtifactResponse(rawContent);
      const generatedPaths = Object.keys(parsed.files);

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
        shellCommands: parsed.shellCommands,
        stack: parsed.stack,
        timestamp: new Date(),
      };

      setMessages((prev) => [...prev, assistantMessage]);

      if (generatedPaths.length > 0 || parsed.shellCommands.length > 0) {
        onGenerateFiles(parsed.files, parsed.shellCommands, parsed.stack);
        setAppliedMessageIds((prev) => new Set([...prev, assistantId]));
      }
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : 'Something went wrong';
      setMessages((prev) => [
        ...prev,
        {
          id: (Date.now() + 1).toString(),
          role: 'assistant',
          content: errorMsg,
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
    const parsed = parseBoltArtifactResponse(message.rawContent || message.content);
    if (Object.keys(parsed.files).length === 0 && parsed.shellCommands.length === 0) return;
    onGenerateFiles(parsed.files, parsed.shellCommands, parsed.stack);
    setAppliedMessageIds((prev) => new Set([...prev, message.id]));
  };

  const quickPrompts = QUICK_PROMPTS_BY_STACK[selectedStack] || QUICK_PROMPTS_BY_STACK.auto;

  return (
    <div className="flex flex-col h-full border-l bg-background/60">
      <div className="p-3 border-b flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-primary" />
          <h3 className="text-sm font-semibold">AI Assistant</h3>
        </div>
        <div className="flex items-center gap-1">
          {messages.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 p-0"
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
            className="h-7 px-2 text-xs gap-1"
            onClick={() => setShowSettings((prev) => !prev)}
            title="AI Model & API Key Settings"
          >
            <Settings2 className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">Settings</span>
          </Button>
        </div>
      </div>

      {/* Stack selector bar */}
      <div className="px-3 py-2 border-b bg-muted/20 space-y-1.5">
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1 font-medium">
            <Layers className="h-3 w-3 text-primary" />
            Generation Stack
          </span>
          <span className="text-[10px]">{STACK_LABELS[selectedStack]}</span>
        </div>
        <div className="flex flex-wrap gap-1">
          {STACK_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => onStackChange(opt.id)}
              className={cn(
                'px-2 py-1 rounded text-[11px] font-medium transition-colors border',
                selectedStack === opt.id
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-background/70 text-muted-foreground border-border/60 hover:text-foreground hover:bg-accent'
              )}
            >
              {opt.short}
            </button>
          ))}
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
            <label className="font-medium text-foreground">Model</label>
            <select
              value={model}
              onChange={(e) => saveModel(e.target.value)}
              className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs"
            >
              {MODEL_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      <ScrollArea className="flex-1 p-3" ref={scrollAreaRef}>
        <div className="space-y-3">
          {messages.length === 0 ? (
            <div className="py-5 space-y-4">
              <div className="text-center text-muted-foreground space-y-1">
                <Sparkles className="h-7 w-7 mx-auto text-primary/70 mb-1.5" />
                <p className="text-sm font-medium text-foreground">Describe what you want to build</p>
                <p className="text-xs">
                  {selectedStack === 'auto'
                    ? 'AI automatically chooses HTML/JS, React, Next.js, or Node.js for your idea.'
                    : `Generating in ${STACK_LABELS[selectedStack]} mode.`}
                </p>
              </div>
              <div className="space-y-1.5">
                <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider px-1">
                  Try a prompt
                </p>
                {quickPrompts.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => sendPrompt(q)}
                    disabled={loading}
                    className="w-full text-left text-xs p-2.5 rounded-md border border-border/60 bg-background/60 hover:bg-accent hover:border-primary/40 transition-colors"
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

                  {message.role === 'assistant' && !message.isError && message.stack && (
                    <div className="mb-1.5">
                      <Badge variant="outline" className="text-[10px] uppercase tracking-wide px-1.5 py-0">
                        Stack: {message.stack}
                      </Badge>
                    </div>
                  )}

                  <div className="whitespace-pre-wrap break-words text-xs leading-relaxed">
                    {message.content}
                  </div>

                  {filePaths.length > 0 && (
                    <div className="mt-2.5 pt-2 border-t border-border/50 flex flex-wrap gap-1">
                      {filePaths.map((p) => (
                        <Badge key={p} variant="secondary" className="text-[10px] font-mono px-1.5 py-0.5">
                          {p}
                        </Badge>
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
            <div className="flex items-center gap-2 py-3 px-3 rounded-lg bg-muted/60 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <span>Generating code...</span>
            </div>
          )}
        </div>
      </ScrollArea>

      <form onSubmit={handleSubmit} className="p-3 border-t bg-background/80">
        <div className="flex gap-2">
          <Input
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              selectedStack === 'auto'
                ? 'Describe your app (AI picks stack)...'
                : `Build with ${STACK_LABELS[selectedStack]}...`
            }
            disabled={loading}
            className="flex-1 text-xs"
          />
          <Button type="submit" size="icon" disabled={loading || !input.trim()} aria-label="Send message">
            <Send className="h-4 w-4" />
          </Button>
        </div>
      </form>
    </div>
  );
}
