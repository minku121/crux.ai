'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import { FileExplorer } from '@/components/file-explorer';
import { CodeEditor } from '@/components/code-editor';
import { Button } from '@/components/ui/button';
import { Download, Code2, Trash2 } from 'lucide-react';
import { ThemeToggle } from '@/components/theme-toggle';
import { AIChat } from '@/components/ai-chat';
import JSZip from 'jszip';
import { saveAs } from 'file-saver';
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from '@/components/ui/resizable';
import {
  getLanguageFromPath,
  pickPrimaryFile,
  detectProjectStack,
  extractBase64FromDataUrl,
  isDataUrl,
  ProjectFiles,
  TechStack,
  ConcreteStack,
  STACK_LABELS,
} from '@/lib/parse-artifact';
import { useWebContainer } from '@/hooks/use-webcontainer';
import {
  resetWebContainerSession,
  subscribeWebContainerRuntime,
  syncFilesToWebContainer,
} from '@/lib/webcontainer';
import type { RuntimeDiagnosticsSnapshot } from '@/lib/validate-workspace';

function loadUploadedProject(): Promise<ProjectFiles | null> {
  return new Promise((resolve) => {
    try {
      const method = sessionStorage.getItem('uploadedProject_method');
      if (method === 'sessionStorage') {
        const chunkCount = Number.parseInt(sessionStorage.getItem('uploadedProject_chunks') || '0', 10);
        if (chunkCount > 0) {
          let raw = '';
          for (let i = 0; i < chunkCount; i++) {
            raw += sessionStorage.getItem(`uploadedProject_chunk_${i}`) || '';
          }
          resolve(JSON.parse(raw));
          return;
        }
      } else if (method === 'indexedDB') {
        const req = indexedDB.open('ModernIDE', 1);
        req.onerror = () => resolve(null);
        req.onsuccess = (event) => {
          const db = (event.target as IDBOpenDBRequest).result;
          if (!db.objectStoreNames.contains('projects')) {
            resolve(null);
            return;
          }
          const tx = db.transaction(['projects'], 'readonly');
          const getReq = tx.objectStore('projects').get('uploadedProject');
          getReq.onsuccess = () => resolve(getReq.result?.data || null);
          getReq.onerror = () => resolve(null);
        };
        return;
      }
      resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export default function IDEPage() {
  const [selectedStack, setSelectedStack] = useState<TechStack>('auto');
  const [workspaceStack, setWorkspaceStack] = useState<ConcreteStack | null>(null);
  const [files, setFiles] = useState<ProjectFiles>({});
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [shellCommands, setShellCommands] = useState<string[]>([]);
  const [shellBatchId, setShellBatchId] = useState(0);
  const [aiBatchId, setAiBatchId] = useState(0);
  const [isAiGenerating, setIsAiGenerating] = useState(false);
  const [webContainerDiag, setWebContainerDiag] = useState<
    RuntimeDiagnosticsSnapshot['webContainer']
  >({ status: 'idle', recentLogs: [] });
  const [terminalEntries, setTerminalEntries] = useState<
    Array<{ command: string; output: string; type: 'success' | 'error' | 'info' }>
  >([]);
  const workspaceStackRef = useRef<ConcreteStack | null>(null);
  const filesRef = useRef<ProjectFiles>({});
  workspaceStackRef.current = workspaceStack;
  filesRef.current = files;

  useEffect(() => {
    return subscribeWebContainerRuntime((next) => {
      setWebContainerDiag({
        status: next.status,
        url: next.url,
        error: next.error,
        recentLogs: next.logs.slice(-50),
      });
    });
  }, []);

  const {
    webcontainer,
    loading: webContainerLoading,
    error: webContainerError,
  } = useWebContainer();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('source') === 'upload') {
      loadUploadedProject().then((uploaded) => {
        if (uploaded && Object.keys(uploaded).length > 0) {
          setFiles(uploaded);
          setActiveFile(pickPrimaryFile(uploaded));
          setWorkspaceStack(detectProjectStack(uploaded));
        }
      });
    }
  }, []);

  // Reconcile IDE file changes with WebContainer FS once AI writing completes
  useEffect(() => {
    if (!webcontainer || isAiGenerating || Object.keys(files).length === 0) return;

    const timer = setTimeout(() => {
      syncFilesToWebContainer(webcontainer, files).catch((err) =>
        console.error('WebContainer sync error:', err)
      );
    }, 250);

    return () => clearTimeout(timer);
  }, [files, webcontainer, isAiGenerating]);

  const handleGenerateFromAI = useCallback(
    (generatedFiles: ProjectFiles, commands?: string[], detectedStack?: ConcreteStack) => {
      if (commands && commands.length > 0) {
        setShellCommands(commands);
        setShellBatchId((prev) => prev + 1);
      }

      if (!generatedFiles || Object.keys(generatedFiles).length === 0) {
        return;
      }

      const prevFiles = filesRef.current;
      const prevStack = workspaceStackRef.current;
      const combined = { ...prevFiles, ...generatedFiles };
      const nextStack = detectedStack || detectProjectStack(combined);
      const stackChanged = prevStack !== null && nextStack !== prevStack;
      const hasRootEntry = Boolean(
        generatedFiles['index.html'] ||
          generatedFiles['package.json'] ||
          generatedFiles['server.js'] ||
          generatedFiles['app/page.tsx']
      );

      const shouldReplaceProject =
        Object.keys(prevFiles).length === 0 ||
        (stackChanged && hasRootEntry && Boolean(commands && commands.length > 0));

      const nextFiles = shouldReplaceProject ? generatedFiles : combined;
      filesRef.current = nextFiles;
      workspaceStackRef.current = nextStack;

      setFiles(nextFiles);
      setWorkspaceStack(nextStack);
      setAiBatchId((prev) => prev + 1);

      const primary = pickPrimaryFile(nextFiles);
      if (primary) {
        setActiveFile(primary);
      }
    },
    []
  );

  const handleClearWorkspace = () => {
    filesRef.current = {};
    workspaceStackRef.current = null;
    setFiles({});
    setActiveFile(null);
    setWorkspaceStack(null);
    setShellCommands([]);
    setAiBatchId(0);
    setTerminalEntries([]);
    resetWebContainerSession();
  };

  const handleDownloadZip = async () => {
    const exportableEntries = Object.entries(files).filter(
      ([path]) => !path.endsWith('/.folder') && !path.startsWith('__')
    );

    if (exportableEntries.length === 0) {
      alert('No files to download');
      return;
    }

    try {
      const zip = new JSZip();

      exportableEntries.forEach(([path, { content }]) => {
        const pathParts = path.split('/').filter(Boolean);
        const fileName = pathParts.pop();
        if (!fileName) return;
        const folderPath = pathParts.join('/');
        let folder: JSZip | null = zip;

        if (folderPath) {
          folderPath.split('/').forEach((p) => {
            folder = folder?.folder(p) || folder;
          });
        }

        if (isDataUrl(content)) {
          const b64 = extractBase64FromDataUrl(content);
          if (b64) {
            folder?.file(fileName, b64, { base64: true });
            return;
          }
        }
        folder?.file(fileName, content);
      });

      const zipContent = await zip.generateAsync({ type: 'blob' });
      saveAs(zipContent, `crux-${workspaceStack || 'blank'}-project.zip`);
    } catch (err) {
      console.error('Zip error:', err);
      alert('Error creating zip');
    }
  };

  const handleFileSelect = (path: string) => setActiveFile(path);

  const handleFileChange = (path: string, content: string) => {
    setFiles((prev) => ({
      ...prev,
      [path]: {
        content,
        language: prev[path]?.language || getLanguageFromPath(path),
      },
    }));
  };

  const handleFileCreate = (path: string, content: string) => {
    const nextFiles = {
      ...files,
      [path]: { content, language: getLanguageFromPath(path) },
    };
    setFiles(nextFiles);
    setActiveFile(path);
    setWorkspaceStack(detectProjectStack(nextFiles));
  };

  const handleFileDelete = (path: string) => {
    const newFiles = { ...files };
    delete newFiles[path];
    setFiles(newFiles);
    if (Object.keys(newFiles).length === 0) {
      setActiveFile(null);
      setWorkspaceStack(null);
    } else if (activeFile === path) {
      setActiveFile(pickPrimaryFile(newFiles));
    }
  };

  const handleFileRename = (oldPath: string, newPath: string) => {
    const newFiles = { ...files };
    if (newFiles[oldPath]) {
      newFiles[newPath] = {
        ...newFiles[oldPath],
        language: getLanguageFromPath(newPath),
      };
      delete newFiles[oldPath];
    }
    setFiles(newFiles);

    if (activeFile === oldPath) {
      setActiveFile(newPath);
    }
  };

  const handleFolderCreate = (path: string) => {
    const folderExists = Object.keys(files).some((file) => file.startsWith(`${path}/`));
    if (!folderExists) {
      setFiles((prev) => ({
        ...prev,
        [`${path}/.folder`]: {
          content: '// folder placeholder',
          language: 'plaintext',
        },
      }));
    }
  };

  const handleFolderDelete = (path: string) => {
    const newFiles = { ...files };
    for (const key of Object.keys(newFiles)) {
      if (key.startsWith(`${path}/`)) delete newFiles[key];
    }
    setFiles(newFiles);
    if (Object.keys(newFiles).length === 0) {
      setActiveFile(null);
      setWorkspaceStack(null);
    } else if (activeFile?.startsWith(`${path}/`)) {
      setActiveFile(pickPrimaryFile(newFiles));
    }
  };

  return (
    <div className="flex flex-col h-screen overflow-hidden bg-muted/30 p-1.5 gap-1.5">
      <header className="h-10 px-3 rounded-xl border border-border/50 flex justify-between items-center bg-background shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Link href="/" className="flex items-center gap-2 hover:opacity-80 transition-opacity">
            <Code2 className="h-4 w-4 text-foreground" />
            <span className="font-medium tracking-tight text-xs">crux.ai</span>
          </Link>
          <span className="text-border/80 select-none">/</span>
          <span className="text-xs font-mono text-muted-foreground truncate">
            {workspaceStack ? STACK_LABELS[workspaceStack] : 'blank'}
          </span>
          <span
            className="hidden sm:inline-flex items-center gap-1.5 text-[11px] font-mono text-muted-foreground/80 ml-1.5 pl-2 border-l border-border/50"
            title={
              webcontainer
                ? 'WebContainer ready'
                : webContainerLoading
                  ? 'Booting WebContainer'
                  : 'WebContainer offline'
            }
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                webcontainer
                  ? 'bg-emerald-500'
                  : webContainerLoading
                    ? 'bg-amber-500 animate-pulse'
                    : 'bg-rose-500'
              }`}
            />
            {webcontainer ? 'ready' : webContainerLoading ? 'booting' : 'offline'}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <ThemeToggle />
          <Button
            onClick={handleClearWorkspace}
            disabled={!Object.keys(files).length}
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
            title="Clear workspace"
            aria-label="Clear workspace"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
          <Button
            onClick={handleDownloadZip}
            disabled={!Object.keys(files).length}
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
            title="Download zip"
            aria-label="Download zip"
          >
            <Download className="h-3.5 w-3.5" />
          </Button>
        </div>
      </header>

      <ResizablePanelGroup direction="horizontal" className="flex-1 overflow-hidden">
        <ResizablePanel
          defaultSize={17}
          minSize={13}
          maxSize={28}
          className="rounded-xl border border-border/50 bg-background overflow-hidden"
        >
          <FileExplorer
            files={files}
            activeFile={activeFile}
            onFileSelect={handleFileSelect}
            onFileCreate={handleFileCreate}
            onFileDelete={handleFileDelete}
            onFileRename={handleFileRename}
            onFolderCreate={handleFolderCreate}
            onFolderDelete={handleFolderDelete}
          />
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel
          defaultSize={58}
          minSize={35}
          className="rounded-xl border border-border/50 bg-background overflow-hidden"
        >
          <CodeEditor
            files={files}
            activeFile={activeFile}
            activeStack={workspaceStack}
            shellCommands={shellCommands}
            shellBatchId={shellBatchId}
            aiBatchId={aiBatchId}
            isGenerating={isAiGenerating}
            webContainer={webcontainer}
            webContainerLoading={webContainerLoading}
            webContainerError={webContainerError}
            onFileChange={handleFileChange}
            onTerminalEntriesChange={setTerminalEntries}
          />
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel
          defaultSize={25}
          minSize={20}
          maxSize={40}
          className="rounded-xl border border-border/50 bg-background overflow-hidden"
        >
          <AIChat
            files={files}
            selectedStack={selectedStack}
            runtimeDiagnostics={{
              webContainer: webContainerDiag,
              terminal: { recentEntries: terminalEntries },
            }}
            onStackChange={setSelectedStack}
            onGenerateFiles={handleGenerateFromAI}
            onSelectFile={handleFileSelect}
            onGeneratingChange={setIsAiGenerating}
          />
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}
