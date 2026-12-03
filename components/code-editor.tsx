'use client';

import { useState, useEffect } from 'react';
import type { WebContainer } from '@webcontainer/api';
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from '@/components/ui/resizable';
import { MonacoEditor } from '@/components/monaco-editor';
import { Preview } from '@/components/preview';
import { WebContainerPreview, PreviewStatus } from '@/components/webcontainer-preview';
import { setExternalServerUrl } from '@/lib/webcontainer';
import { Terminal } from '@/components/terminal';
import {
  Code,
  TerminalIcon,
  Maximize2,
  Minimize2,
  Zap,
  Columns2,
  Box,
  ChevronDown,
  ChevronUp,
  Play,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ProjectFiles, ConcreteStack } from '@/lib/parse-artifact';

interface CodeEditorProps {
  files: ProjectFiles;
  activeFile: string | null;
  activeStack?: ConcreteStack | null;
  shellCommands?: string[];
  shellBatchId?: number;
  webContainer?: WebContainer;
  webContainerLoading?: boolean;
  webContainerError?: Error | null;
  onFileChange: (path: string, content: string) => void;
}

type ViewMode = 'code' | 'split' | 'preview';
type PreviewEngine = 'instant' | 'webcontainer';

export function CodeEditor({
  files,
  activeFile,
  activeStack = null,
  shellCommands = [],
  shellBatchId = 0,
  webContainer,
  webContainerLoading = false,
  webContainerError = null,
  onFileChange,
}: CodeEditorProps) {
  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [previewEngine, setPreviewEngine] = useState<PreviewEngine>('instant');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showTerminal, setShowTerminal] = useState(false);
  const [previewStatus, setPreviewStatus] = useState<PreviewStatus>('idle');
  const [webContainerLogs, setWebContainerLogs] = useState<string[]>([]);
  const [manualRunBatchId, setManualRunBatchId] = useState(0);

  useEffect(() => {
    if (activeStack === 'node') {
      setPreviewEngine('webcontainer');
      setShowTerminal(true);
    } else if (activeStack === 'html') {
      setPreviewEngine('instant');
    }
  }, [activeStack]);

  const hasFiles = Object.keys(files).length > 0;
  const isWebContainerActive =
    previewEngine === 'webcontainer' && (viewMode === 'split' || viewMode === 'preview');

  const getPreviewStatusColor = (status: PreviewStatus) => {
    switch (status) {
      case 'booting':
        return 'bg-blue-500';
      case 'installing':
        return 'bg-yellow-500';
      case 'running':
        return 'bg-green-500';
      case 'error':
        return 'bg-red-500';
      default:
        return 'bg-gray-400';
    }
  };

  const editorPane = (
    <div className="h-full flex flex-col rounded-lg border border-border/50 bg-background/80 overflow-hidden">
      {!hasFiles ? (
        <div className="h-full flex items-center justify-center bg-background/30">
          <div className="text-center text-muted-foreground max-w-xs px-4 space-y-1.5">
            <p className="text-xs font-mono uppercase tracking-wider text-foreground/80">Empty Workspace</p>
            <p className="text-xs leading-relaxed">
              Create a file in the Explorer, prompt the assistant, or open the terminal below.
            </p>
          </div>
        </div>
      ) : activeFile && files[activeFile] ? (
        <MonacoEditor
          value={files[activeFile].content}
          language={files[activeFile].language}
          onChange={(value) => onFileChange(activeFile, value)}
        />
      ) : (
        <div className="h-full flex items-center justify-center text-muted-foreground text-sm">
          Select a file from the Explorer to edit
        </div>
      )}
    </div>
  );

  const previewPane = (
    <div className="h-full flex flex-col rounded-lg border border-border/50 bg-background/80 overflow-hidden">
      <div className="h-8 border-b border-border/50 bg-background/40 px-2 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-1">
          <Button
            variant={previewEngine === 'instant' ? 'secondary' : 'ghost'}
            size="sm"
            className="h-6 px-2 text-[11px] gap-1"
            onClick={() => setPreviewEngine('instant')}
            title="Instant Browser Preview (HTML/CSS/JS, React & Next.js)"
          >
            <Zap className="h-3 w-3 text-green-500" />
            Instant Preview
          </Button>
          <Button
            variant={previewEngine === 'webcontainer' ? 'secondary' : 'ghost'}
            size="sm"
            className="h-6 px-2 text-[11px] gap-1"
            onClick={() => {
              setPreviewEngine('webcontainer');
              setShowTerminal(true);
            }}
            title="Node.js WebContainer (npm install + npm run dev -- --host)"
          >
            <Box className="h-3 w-3" />
            WebContainer
            <span className={`w-1.5 h-1.5 rounded-full ${getPreviewStatusColor(previewStatus)}`} />
          </Button>
        </div>
      </div>
      <div className="flex-1 overflow-hidden relative">
        <div className={previewEngine === 'instant' ? 'h-full w-full' : 'hidden'}>
          <Preview files={files} />
        </div>
        <div className={previewEngine === 'webcontainer' ? 'h-full w-full' : 'hidden'}>
          <WebContainerPreview
            files={files}
            webContainer={webContainer}
            webContainerLoading={webContainerLoading}
            webContainerError={webContainerError}
            isActive={isWebContainerActive}
            shellCommands={shellCommands}
            shellBatchId={shellBatchId}
            onFileChange={onFileChange}
            onStatusChange={setPreviewStatus}
            onLogsChange={setWebContainerLogs}
            onSwitchToInstant={() => setPreviewEngine('instant')}
          />
        </div>
      </div>
    </div>
  );

  const mainWorkspace = !hasFiles ? (
    editorPane
  ) : viewMode === 'code' ? (
    editorPane
  ) : viewMode === 'preview' ? (
    previewPane
  ) : (
    <ResizablePanelGroup direction="horizontal" className="h-full">
      <ResizablePanel defaultSize={50} minSize={25}>
        {editorPane}
      </ResizablePanel>
      <ResizableHandle withHandle className="w-1.5" />
      <ResizablePanel defaultSize={50} minSize={25}>
        {previewPane}
      </ResizablePanel>
    </ResizablePanelGroup>
  );

  return (
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 bg-background flex flex-col'
          : 'h-full flex flex-col'
      }
    >
      <div className="border-b border-border/50 bg-background/50 shrink-0">
        <div className="flex items-center justify-between px-3 py-1.5 gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Code className="h-4 w-4 shrink-0 text-primary" />
            <span className="text-xs font-medium truncate">{activeFile || 'Workspace'}</span>
          </div>

          <div className="flex items-center gap-1">
            {hasFiles && (
              <div className="flex items-center rounded-md border border-border/60 p-0.5 bg-background/60">
                <Button
                  variant={viewMode === 'code' ? 'secondary' : 'ghost'}
                  size="sm"
                  className="h-6 px-2 text-xs gap-1"
                  onClick={() => setViewMode('code')}
                >
                  <Code className="h-3 w-3" />
                  Code
                </Button>
                <Button
                  variant={viewMode === 'split' ? 'secondary' : 'ghost'}
                  size="sm"
                  className="h-6 px-2 text-xs gap-1"
                  onClick={() => setViewMode('split')}
                >
                  <Columns2 className="h-3 w-3" />
                  Split
                </Button>
                <Button
                  variant={viewMode === 'preview' ? 'secondary' : 'ghost'}
                  size="sm"
                  className="h-6 px-2 text-xs gap-1"
                  onClick={() => setViewMode('preview')}
                >
                  <Zap className="h-3 w-3" />
                  Preview
                </Button>
              </div>
            )}

            <Button
              variant={showTerminal ? 'secondary' : 'ghost'}
              size="sm"
              className="h-7 px-2 text-xs gap-1"
              onClick={() => setShowTerminal((prev) => !prev)}
              title="Toggle terminal"
            >
              <TerminalIcon className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">Terminal</span>
              {showTerminal ? <ChevronDown className="h-3 w-3" /> : <ChevronUp className="h-3 w-3" />}
            </Button>

            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 p-0"
              onClick={() => setIsFullscreen((prev) => !prev)}
              title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen editor'}
            >
              {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </Button>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-hidden p-1.5 bg-muted/20">
        {showTerminal ? (
          <ResizablePanelGroup direction="vertical" className="h-full">
            <ResizablePanel defaultSize={72} minSize={30}>
              {mainWorkspace}
            </ResizablePanel>
            <ResizableHandle withHandle className="data-[panel-group-direction=vertical]:h-1.5" />
            <ResizablePanel defaultSize={28} minSize={15} maxSize={55}>
              <div className="h-full flex flex-col rounded-lg border border-border/50 bg-background/80 overflow-hidden">
                <div className="h-7 bg-background/50 border-b border-border/50 flex items-center justify-between px-3 shrink-0">
                  <div className="flex items-center">
                    <TerminalIcon className="h-3.5 w-3.5 mr-2" />
                    <span className="text-xs font-medium">Terminal (WebContainer)</span>
                  </div>
                  {shellCommands.length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-5 px-2 text-[11px] gap-1"
                      onClick={() => setManualRunBatchId((id) => Math.max(id, shellBatchId) + 1)}
                      title={`Run: ${shellCommands.join(' && ')}`}
                    >
                      <Play className="h-2.5 w-2.5" />
                      Run AI Commands
                    </Button>
                  )}
                </div>
                <div className="flex-1 overflow-hidden">
                  <Terminal
                    files={files}
                    webContainerLogs={webContainerLogs}
                    autoCommands={shellCommands}
                    autoCommandsBatch={manualRunBatchId}
                    shouldAutoRun={manualRunBatchId > 0}
                    onFileChange={onFileChange}
                    onServerReady={(url) => {
                      setExternalServerUrl(url);
                      setPreviewEngine('webcontainer');
                    }}
                  />
                </div>
              </div>
            </ResizablePanel>
          </ResizablePanelGroup>
        ) : (
          <div className="h-full">{mainWorkspace}</div>
        )}
      </div>
    </div>
  );
}
