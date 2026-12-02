'use client';

import type React from 'react';
import { useState, useRef, useEffect } from 'react';

interface TerminalProps {
  webContainerLogs?: string[];
  filePaths?: string[];
}

export function Terminal({ webContainerLogs = [], filePaths = [] }: TerminalProps) {
  const [history, setHistory] = useState<Array<{ command: string; output: string; type: 'success' | 'error' }>>([
    {
      command: 'crux --status',
      output: 'IDE workspace ready. Type "help" for commands or switch to WebContainer to see live container logs.',
      type: 'success',
    },
  ]);
  const [currentCommand, setCurrentCommand] = useState('');
  const [commandHistory, setCommandHistory] = useState<string[]>(['help', 'ls']);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const terminalRef = useRef<HTMLDivElement>(null);
  const syncedLogCountRef = useRef(0);

  const executeCommand = (command: string) => {
    if (!command.trim()) return;

    let output = '';
    let type: 'success' | 'error' = 'success';

    switch (command.toLowerCase().trim()) {
      case 'help':
        output = 'Available commands: help, clear, ls, pwd';
        break;
      case 'clear':
        setHistory([]);
        setCurrentCommand('');
        return;
      case 'ls':
        output = filePaths.length > 0 ? filePaths.join('\n') : '(workspace is empty)';
        break;
      case 'pwd':
        output = '/home/project';
        break;
      default:
        output = `Command not found: ${command}`;
        type = 'error';
    }

    setHistory((prev) => [...prev, { command, output, type }]);
    setCommandHistory((prev) => [command, ...prev.filter((cmd) => cmd !== command)].slice(0, 50));
    setCurrentCommand('');
    setHistoryIndex(-1);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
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
  }, [history]);

  useEffect(() => {
    if (webContainerLogs.length < syncedLogCountRef.current) {
      syncedLogCountRef.current = 0;
    }
    if (webContainerLogs.length > syncedLogCountRef.current) {
      const newLogs = webContainerLogs.slice(syncedLogCountRef.current);
      syncedLogCountRef.current = webContainerLogs.length;
      setHistory((prev) => [
        ...prev,
        ...newLogs.map((log) => ({
          command: '[WebContainer]',
          output: log,
          type: (log.includes('Error') || log.includes('failed') ? 'error' : 'success') as 'error' | 'success',
        })),
      ]);
    }
  }, [webContainerLogs]);

  return (
    <div
      className="h-full bg-black/90 text-green-400 font-mono text-xs p-3 overflow-auto"
      ref={terminalRef}
      onClick={() => inputRef.current?.focus()}
    >
      {history.map((entry, index) => (
        <div key={index} className="mb-2">
          <div className="flex items-center text-blue-400">
            <span className="text-green-400">user@crux</span>
            <span className="text-white">:</span>
            <span className="text-blue-400">~/project</span>
            <span className="text-white">$ </span>
            <span className="text-white">{entry.command}</span>
          </div>
          <div className={`whitespace-pre-wrap ${entry.type === 'error' ? 'text-red-400' : 'text-gray-300'}`}>
            {entry.output}
          </div>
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
          className="flex-1 bg-transparent border-0 outline-0 text-white caret-green-400"
        />
      </div>
    </div>
  );
}
