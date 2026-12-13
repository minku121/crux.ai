'use client';

import type React from 'react';
import { useState, useRef, useEffect, useCallback } from 'react';
import type { WebContainerProcess } from '@webcontainer/api';
import { ProjectFiles } from '@/lib/parse-artifact';
import {
  fixPackageJsonForETarget,
  getSharedWebContainer,
  isSpinnerChunk,
  registerExternalServerProcess,
  stopWebContainerServer,
  subscribeWebContainerRuntime,
  syncFilesToWebContainer,
  splitCommandArgs,
  stripAnsi,
} from '@/lib/webcontainer';

interface TerminalEntry {
  id: string;
  command: string;
  output: string;
  type: 'success' | 'error' | 'info';
  running?: boolean;
}

interface TerminalProps {
  files?: ProjectFiles;
  webContainerLogs?: string[];
  autoCommands?: string[];
  autoCommandsBatch?: number;
  shouldAutoRun?: boolean;
  onFileChange?: (path: string, content: string) => void;
  onServerReady?: (url: string) => void;
  onEntriesChange?: (entries: Array<{ command: string; output: string; type: 'success' | 'error' | 'info' }>) => void;
}

export function Terminal({
  files = {},
  webContainerLogs = [],
  autoCommands = [],
  autoCommandsBatch = 0,
  shouldAutoRun = false,
  onFileChange,
  onServerReady,
  onEntriesChange,
}: TerminalProps) {
  const [history, setHistory] = useState<TerminalEntry[]>([
    {
      id: 'init',
      command: 'crux --info',
      output:
        'WebContainer shell ready. Run real commands like: npm install, npm run dev, node -v, ls, cat package.json. Press Ctrl+C to stop a running process.',
      type: 'info',
    },
  ]);
  const [currentCommand, setCurrentCommand] = useState('');
  const [commandHistory, setCommandHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [isRunning, setIsRunning] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const terminalRef = useRef<HTMLDivElement>(null);
  const syncedLogCountRef = useRef(0);
  const activeProcessRef = useRef<WebContainerProcess | null>(null);
  const lastNotifiedUrlRef = useRef<string | null>(null);
  const lastAutoBatchRef = useRef(0);

  useEffect(() => {
    return subscribeWebContainerRuntime((next) => {
      if (activeProcessRef.current && next.url && next.url !== lastNotifiedUrlRef.current) {
        lastNotifiedUrlRef.current = next.url;
        onServerReady?.(next.url);
      }
      if (!next.url) {
        lastNotifiedUrlRef.current = null;
      }
    });
  }, [onServerReady]);

  const appendOutputToEntry = useCallback((entryId: string, chunk: string) => {
    const cleaned = stripAnsi(chunk);
    if (!cleaned || isSpinnerChunk(cleaned)) return;
    setHistory((prev) =>
      prev.map((item) =>
        item.id === entryId ? { ...item, output: item.output + cleaned } : item
      )
    );
  }, []);

  const finishEntry = useCallback(
    (entryId: string, type: 'success' | 'error' | 'info', suffix = '') => {
      setHistory((prev) =>
        prev.map((item) =>
          item.id === entryId
            ? {
                ...item,
                type,
                running: false,
                output: suffix ? (item.output ? `${item.output}\n${suffix}` : suffix) : item.output,
              }
            : item
        )
      );
    },
    []
  );

  const stopActiveProcess = useCallback(() => {
    if (activeProcessRef.current) {
      try {
        activeProcessRef.current.kill();
      } catch {
        // Ignore kill error
      }
      activeProcessRef.current = null;
      registerExternalServerProcess(null);
      setIsRunning(false);
    }
  }, []);

  const runCommandLine = useCallback(
    async (rawCommand: string, filesSnapshot: ProjectFiles): Promise<number> => {
      const command = rawCommand.trim();
      if (!command) return 0;

      const entryId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setHistory((prev) => [
        ...prev,
        {
          id: entryId,
          command,
          output: '',
          type: 'info',
          running: true,
        },
      ]);

      try {
        const wc = await getSharedWebContainer();

        if (Object.keys(filesSnapshot).length > 0) {
          await syncFilesToWebContainer(wc, filesSnapshot);
        }

        const segments = command
          .split('&&')
          .map((s) => s.trim())
          .filter(Boolean);

        let finalExitCode = 0;

        for (const segment of segments) {
          const parts = splitCommandArgs(segment);
          if (parts.length === 0) continue;

          const [bin, ...args] = parts;
          const isNpmInstall = bin === 'npm' && (args[0] === 'install' || args[0] === 'i');
          const isLikelyServer =
            (bin === 'npm' &&
              (args[0] === 'start' ||
                (args[0] === 'run' && (args[1] === 'dev' || args[1] === 'start' || args[1] === 'preview')))) ||
            (bin === 'node' && Boolean(args[0]) && !args[0].startsWith('-')) ||
            (bin === 'npx' && (args.includes('vite') || args.includes('next')));
          const maxAttempts = isNpmInstall ? 3 : 1;

          if (isLikelyServer) {
            await stopWebContainerServer();
          }

          for (let attempt = 0; attempt < maxAttempts; attempt++) {
            const effectiveArgs =
              isNpmInstall && !args.includes('--no-progress') ? [...args, '--no-progress'] : args;
            let outputBuffer = '';

            const proc = await wc.spawn(bin, effectiveArgs, {
              env: { NODE_ENV: 'development' },
            });
            activeProcessRef.current = proc;
            if (isLikelyServer) {
              registerExternalServerProcess(proc);
            }

            const streamPromise = proc.output.pipeTo(
              new WritableStream({
                write(data) {
                  outputBuffer += stripAnsi(data);
                  appendOutputToEntry(entryId, data);
                },
              })
            );

            const exitCode = await proc.exit;
            await streamPromise.catch(() => {});
            activeProcessRef.current = null;
            if (isLikelyServer) {
              registerExternalServerProcess(null);
            }
            finalExitCode = exitCode;

            if (exitCode === 0) break;

            if (isNpmInstall && (outputBuffer.includes('ETARGET') || outputBuffer.includes('No matching version found'))) {
              try {
                const pkgText = await wc.fs.readFile('package.json', 'utf-8');
                const fixed = fixPackageJsonForETarget(pkgText, outputBuffer);
                if (fixed) {
                  await wc.fs.writeFile('package.json', fixed.updatedContent);
                  onFileChange?.('package.json', fixed.updatedContent);
                  const summary = fixed.fixedPackages.map((p) => `${p.name}: ${p.from} -> ${p.to}`).join(', ');
                  appendOutputToEntry(entryId, `\n[auto-fix] Relaxed invalid npm version (${summary}). Retrying...\n`);
                  continue;
                }
              } catch {
                // Ignore read failure
              }
            }
            break;
          }

          if (finalExitCode !== 0) {
            break;
          }
        }

        if (onFileChange && /\bnpm\b/.test(command)) {
          try {
            const updatedPkg = await wc.fs.readFile('package.json', 'utf-8');
            if (updatedPkg && updatedPkg !== filesSnapshot['package.json']?.content) {
              onFileChange('package.json', updatedPkg);
            }
          } catch {
            // package.json may not exist
          }
        }

        if (finalExitCode === 0) {
          finishEntry(entryId, 'success');
        } else {
          finishEntry(entryId, 'error', `Process exited with code ${finalExitCode}`);
        }

        return finalExitCode;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        finishEntry(entryId, 'error', msg);
        return 1;
      }
    },
    [appendOutputToEntry, finishEntry, onFileChange, onServerReady]
  );

  const runCommandBatch = useCallback(
    async (commands: string[], filesSnapshot: ProjectFiles) => {
      if (commands.length === 0) return;
      stopActiveProcess();
      setIsRunning(true);
      try {
        for (const cmd of commands) {
          const code = await runCommandLine(cmd, filesSnapshot);
          if (code !== 0) break;
        }
      } finally {
        activeProcessRef.current = null;
        setIsRunning(false);
      }
    },
    [runCommandLine, stopActiveProcess]
  );

  useEffect(() => {
    if (shouldAutoRun && autoCommandsBatch > lastAutoBatchRef.current && autoCommands.length > 0) {
      lastAutoBatchRef.current = autoCommandsBatch;
      runCommandBatch(autoCommands, files);
    }
  }, [shouldAutoRun, autoCommandsBatch, autoCommands, files, runCommandBatch]);

  const executeCommand = async (rawCommand: string) => {
    const command = rawCommand.trim();
    if (!command || isRunning) return;

    setCommandHistory((prev) => [command, ...prev.filter((cmd) => cmd !== command)].slice(0, 50));
    setCurrentCommand('');
    setHistoryIndex(-1);

    const lower = command.toLowerCase();
    if (lower === 'clear' || lower === 'cls') {
      setHistory([]);
      return;
    }

    if (lower === 'help') {
      setHistory((prev) => [
        ...prev,
        {
          id: Date.now().toString(),
          command,
          output:
            'Real WebContainer Shell — you can run:\n  npm install [pkg]   Install packages\n  npm run dev / start Run scripts\n  node <file>         Run Node.js files\n  ls, pwd, cat, mkdir File commands\n  clear               Clear terminal output\n  Ctrl+C              Stop active command',
          type: 'info',
        },
      ]);
      return;
    }

    setIsRunning(true);
    try {
      await runCommandLine(command, files);
    } finally {
      activeProcessRef.current = null;
      setIsRunning(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      if (isRunning) {
        stopActiveProcess();
        setHistory((prev) => [
          ...prev,
          { id: Date.now().toString(), command: '^C', output: 'Process interrupted.', type: 'error' },
        ]);
      } else {
        setCurrentCommand('');
      }
      return;
    }

    if (e.key === 'Enter') {
      executeCommand(currentCommand);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (historyIndex < commandHistory.length - 1) {
        const newIndex = historyIndex + 1;
        setHistoryIndex(newIndex);
        setCurrentCommand(commandHistory[newIndex]);
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIndex > 0) {
        const newIndex = historyIndex - 1;
        setHistoryIndex(newIndex);
        setCurrentCommand(commandHistory[newIndex]);
      } else if (historyIndex === 0) {
        setHistoryIndex(-1);
        setCurrentCommand('');
      }
    }
  };

  useEffect(() => {
    if (terminalRef.current) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
    }
    onEntriesChange?.(
      history
        .filter((item) => item.id !== 'init')
        .slice(-10)
        .map((item) => ({
          command: item.command,
          output: item.output,
          type: item.type,
        }))
    );
  }, [history, onEntriesChange]);

  useEffect(() => {
    if (webContainerLogs.length < syncedLogCountRef.current) {
      syncedLogCountRef.current = 0;
    }
    if (webContainerLogs.length > syncedLogCountRef.current) {
      const newLogs = webContainerLogs.slice(syncedLogCountRef.current);
      syncedLogCountRef.current = webContainerLogs.length;
      setHistory((prev) => [
        ...prev,
        ...newLogs.map((log, i) => ({
          id: `wc-${Date.now()}-${i}`,
          command: '[WebContainer]',
          output: log,
          type: (/(?:error:|failed|syntax ?error|unexpected token|cannot find|module not found|exited with code [1-9]|build error|\berr!\b)/i.test(
            log
          )
            ? 'error'
            : 'success') as 'error' | 'success',
        })),
      ]);
    }
  }, [webContainerLogs]);

  return (
    <div
      className="h-full bg-black/95 text-green-400 font-mono text-xs p-3 overflow-auto"
      ref={terminalRef}
      onClick={() => inputRef.current?.focus()}
    >
      {history.map((entry) => (
        <div key={entry.id} className="mb-2">
          <div className="flex items-center text-blue-400">
            <span className="text-green-400">user@crux</span>
            <span className="text-white">:</span>
            <span className="text-blue-400">~/project</span>
            <span className="text-white">$ </span>
            <span className="text-white">{entry.command}</span>
            {entry.running && <span className="ml-2 text-yellow-400 animate-pulse">(running...)</span>}
          </div>
          {entry.output && (
            <div
              className={`whitespace-pre-wrap break-words ${
                entry.type === 'error'
                  ? 'text-red-400'
                  : entry.type === 'info'
                  ? 'text-slate-300'
                  : 'text-gray-300'
              }`}
            >
              {entry.output}
            </div>
          )}
        </div>
      ))}

      <div className="flex items-center">
        <span className="text-green-400">user@crux</span>
        <span className="text-white">:</span>
        <span className="text-blue-400">~/project</span>
        <span className="text-white">$ </span>
        <input
          ref={inputRef}
          type="text"
          value={currentCommand}
          onChange={(e) => setCurrentCommand(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={isRunning ? 'Running... (Ctrl+C to stop)' : 'Type a command (e.g. npm install)...'}
          className="flex-1 bg-transparent border-0 outline-0 text-white caret-green-400 placeholder:text-zinc-600"
        />
        {isRunning && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              stopActiveProcess();
            }}
            className="ml-2 px-2 py-0.5 rounded bg-red-500/20 text-red-400 hover:bg-red-500/30 text-[10px]"
          >
            Stop
          </button>
        )}
      </div>
    </div>
  );
}
