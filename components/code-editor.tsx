'use client';

import { useState, useEffect, useRef } from 'react';
import type { WebContainer } from '@webcontainer/api';
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from '@/components/ui/resizable';
import { MonacoEditor } from '@/components/monaco-editor';
import { ImageViewer } from '@/components/image-viewer';
import { Preview } from '@/components/preview';
import { WebContainerPreview, PreviewStatus } from '@/components/webcontainer-preview';
import { setExternalServerUrl } from '@/lib/webcontainer';
import { Terminal } from '@/components/terminal';
import {
  TerminalIcon,
  Maximize2,
  Minimize2,
  Play,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ProjectFiles, ConcreteStack, isImageFile } from '@/lib/parse-artifact';

interface CodeEditorProps {
  files: ProjectFiles;
  activeFile: string | null;
  activeStack?: ConcreteStack | null;
  shellCommands?: string[];
  shellBatchId?: number;
  aiBatchId?: number;
  isGenerating?: boolean;
  webContainer?: WebContainer;
  webContainerLoading?: boolean;
  webContainerError?: Error | null;
  onFileChange: (path: string, content: string) => void;
  onPreviewReport?: (report: { status: 'ok' | 'error'; error?: string; filePath?: string; updatedAt: number }) => void;
  onTerminalEntriesChange?: (
    entries: Array<{ command: string; output: string; type: 'success' | 'error' | 'info' }>
  ) => void;
}

type ViewMode = 'code' | 'split' | 'preview';
type PreviewEngine = 'instant' | 'webcontainer';

export function CodeEditor({
  files,
  activeFile,
  activeStack = null,
  shellCommands = [],
  shellBatchId = 0,
  aiBatchId = 0,
  isGenerating = false,
  webContainer,
  webContainerLoading = false,
  webContainerError = null,
  onFileChange,
  onPreviewReport,
  onTerminalEntriesChange,
}: CodeEditorProps) {
  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [previewEngine, setPreviewEngine] = useState<PreviewEngine>('instant');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showTerminal, setShowTerminal] = useState(false);
  const [previewStatus, setPreviewStatus] = useState<PreviewStatus>('idle');
  const [webContainerLogs, setWebContainerLogs] = useState<string[]>([]);
  const [manualRunBatchId, setManualRunBatchId] = useState(0);
  const [terminalAutoSync, setTerminalAutoSync] = useState(false);
  const [svgShowSource, setSvgShowSource] = useState(false);
  const lastTerminalBatchRef = useRef(0);

  useEffect(() => {
    setSvgShowSource(false);
  }, [activeFile]);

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

  useEffect(() => {
    if (
      terminalAutoSync &&
      !isWebContainerActive &&
      shellBatchId > lastTerminalBatchRef.current &&
      shellCommands.length > 0
    ) {
      lastTerminalBatchRef.current = shellBatchId;
      setManualRunBatchId((prev) => Math.max(prev, shellBatchId) + 1);
    }
  }, [shellBatchId, shellCommands, terminalAutoSync, isWebContainerActive]);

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
        isImageFile(activeFile) && (!activeFile.toLowerCase().endsWith('.svg') || !svgShowSource) ? (
          <ImageViewer
            filePath={activeFile}
            content={files[activeFile].content}
            onEditSvgSource={
              activeFile.toLowerCase().endsWith('.svg') ? () => setSvgShowSource(true) : undefined
            }
          />
        ) : (
          <MonacoEditor
            value={files[activeFile].content}
            language={files[activeFile].language}
            onChange={(value) => onFileChange(activeFile, value)}
          />
        )
      ) : (
        <div className="h-full flex items-center justify-center text-muted-foreground text-sm">
          Select a file from the Explorer to edit
        </div>
      )}
    </div>
  );

  const previewEngineToggle = (
    <div className="flex items-center gap-0.5 rounded-md bg-muted/40 p-0.5">
      <button
        type="button"
        onClick={() => setPreviewEngine('instant')}
        title="Instant Browser Preview"
        className={`px-2 py-0.5 rounded text-[11px] transition-colors ${
          previewEngine === 'instant'
            ? 'bg-background text-foreground shadow-sm'
            : 'text-muted-foreground hover:text-foreground'
        }`}
      >
        Instant
      </button>
      <button
        type="button"
        onClick={() => {
          setPreviewEngine('webcontainer');
          setShowTerminal(true);
        }}
        title="Node.js WebContainer"
        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] transition-colors ${
          previewEngine === 'webcontainer'
            ? 'bg-background text-foreground shadow-sm'
            : 'text-muted-foreground hover:text-foreground'
        }`}
      >
        Container
        <span className={`w-1.5 h-1.5 rounded-full ${getPreviewStatusColor(previewStatus)}`} />
      </button>
    </div>
  );

  const previewPane = (
    <div className="h-full flex flex-col rounded-lg border border-border/50 bg-background overflow-hidden">
      <div className="flex-1 overflow-hidden relative">
        <div className={previewEngine === 'instant' ? 'h-full w-full' : 'hidden'}>
          <Preview files={files} headerLeft={previewEngineToggle} onRuntimeReport={onPreviewReport} />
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
            aiBatchId={aiBatchId}
            isGenerating={isGenerating}
            headerLeft={previewEngineToggle}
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
      <div className="h-9 border-b border-border/50 bg-background px-3 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-mono text-foreground/90 truncate">{activeFile || 'workspace'}</span>
          {activeFile?.toLowerCase().endsWith('.svg') && svgShowSource && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px]"
              onClick={() => setSvgShowSource(false)}
            >
              Preview
            </Button>
          )}
        </div>

        <div className="flex items-center gap-1">
          {hasFiles && (
            <div className="flex items-center rounded-md bg-muted/40 p-0.5">
              {(['code', 'split', 'preview'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setViewMode(mode)}
                  className={`px-2 py-0.5 rounded text-[11px] capitalize transition-colors ${
                    viewMode === mode
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>
          )}

          <Button
            variant={showTerminal ? 'secondary' : 'ghost'}
            size="sm"
            className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
            onClick={() => setShowTerminal((prev) => !prev)}
            title="Toggle terminal"
            aria-label="Toggle terminal"
          >
            <TerminalIcon className="h-3.5 w-3.5" />
          </Button>

          <Button
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
            onClick={() => setIsFullscreen((prev) => !prev)}
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen editor'}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen editor'}
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-hidden p-1.5 bg-muted/15">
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
                      onClick={() => {
                        setTerminalAutoSync(true);
                        lastTerminalBatchRef.current = Math.max(lastTerminalBatchRef.current, shellBatchId);
                        setManualRunBatchId((id) => Math.max(id, shellBatchId) + 1);
                      }}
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
                    onEntriesChange={onTerminalEntriesChange}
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
