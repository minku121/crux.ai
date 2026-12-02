'use client';

import { useState, useEffect } from 'react';
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from '@/components/ui/resizable';
import { MonacoEditor } from '@/components/monaco-editor';
import { Preview } from '@/components/preview';
import { WebContainerPreview, PreviewStatus } from '@/components/webcontainer-preview';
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
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ProjectFiles, ConcreteStack } from '@/lib/parse-artifact';

interface CodeEditorProps {
  files: ProjectFiles;
  activeFile: string | null;
  activeStack?: ConcreteStack | null;
  shellCommands?: string[];
  onFileChange: (path: string, content: string) => void;
}

type ViewMode = 'code' | 'split' | 'preview';
type PreviewEngine = 'instant' | 'webcontainer';

export function CodeEditor({ files, activeFile, activeStack = null, shellCommands, onFileChange }: CodeEditorProps) {
  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [previewEngine, setPreviewEngine] = useState<PreviewEngine>('instant');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showTerminal, setShowTerminal] = useState(false);
  const [previewStatus, setPreviewStatus] = useState<PreviewStatus>('idle');
  const [webContainerLogs, setWebContainerLogs] = useState<string[]>([]);

  useEffect(() => {
    if (activeStack === 'node') {
      setPreviewEngine('webcontainer');
      setShowTerminal(true);
    } else {
      setPreviewEngine('instant');
    }
  }, [activeStack]);

  const hasFiles = Object.keys(files).length > 0;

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

  if (!hasFiles) {
    return (
      <div className="h-full flex items-center justify-center bg-background/30 backdrop-blur-sm">
        <div className="text-center text-muted-foreground max-w-sm px-4 space-y-2">
          <Code className="h-12 w-12 mx-auto mb-2 opacity-40" />
          <p className="font-medium text-foreground">Blank Project</p>
          <p className="text-xs leading-relaxed">
            Your workspace starts empty. Ask the AI Assistant to build something (or choose a stack) and generated files + live preview will appear here.
          </p>
        </div>
      </div>
    );
  }

  const editorPane =
    activeFile && files[activeFile] ? (
      <MonacoEditor
        value={files[activeFile].content}
        language={files[activeFile].language}
        onChange={(value) => onFileChange(activeFile, value)}
      />
    ) : (
      <div className="h-full flex items-center justify-center text-muted-foreground text-sm">
        Select a file from the Explorer to edit
      </div>
    );

  const previewPane = (
    <div className="h-full flex flex-col">
      <div className="h-8 border-b border-border/50 bg-background/40 px-2 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-1">
          <Button
            variant={previewEngine === 'instant' ? 'secondary' : 'ghost'}
            size="sm"
            className="h-6 px-2 text-[11px] gap-1"
            onClick={() => setPreviewEngine('instant')}
          >
            <Zap className="h-3 w-3 text-green-500" />
            Instant
          </Button>
          <Button
            variant={previewEngine === 'webcontainer' ? 'secondary' : 'ghost'}
            size="sm"
            className="h-6 px-2 text-[11px] gap-1"
            onClick={() => {
              setPreviewEngine('webcontainer');
              setShowTerminal(true);
            }}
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
            shellCommands={shellCommands}
            onStatusChange={setPreviewStatus}
            onLogsChange={setWebContainerLogs}
            onSwitchToInstant={() => setPreviewEngine('instant')}
          />
        </div>
      </div>
    </div>
  );

  const mainWorkspace =
    viewMode === 'code' ? (
      editorPane
    ) : viewMode === 'preview' ? (
      previewPane
    ) : (
      <ResizablePanelGroup direction="horizontal" className="h-full">
        <ResizablePanel defaultSize={52} minSize={25}>
          {editorPane}
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel defaultSize={48} minSize={25}>
          {previewPane}
        </ResizablePanel>
      </ResizablePanelGroup>
    );

  return (
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 bg-background flex flex-col'
          : 'h-full flex flex-col bg-background/30 backdrop-blur-sm'
      }
    >
      <div className="border-b border-border/50 bg-background/50 shrink-0">
        <div className="flex items-center justify-between px-3 py-1.5 gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Code className="h-4 w-4 shrink-0 text-primary" />
            <span className="text-xs font-medium truncate">{activeFile || 'Workspace'}</span>
          </div>

          <div className="flex items-center gap-1">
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

      {showTerminal ? (
        <ResizablePanelGroup direction="vertical" className="flex-1 overflow-hidden">
          <ResizablePanel defaultSize={72} minSize={30}>
            {mainWorkspace}
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel defaultSize={28} minSize={15} maxSize={55}>
            <div className="h-full flex flex-col border-t border-border/50">
              <div className="h-7 bg-background/50 border-b border-border/50 flex items-center px-3 shrink-0">
                <TerminalIcon className="h-3.5 w-3.5 mr-2" />
                <span className="text-xs font-medium">Terminal</span>
              </div>
              <div className="flex-1 overflow-hidden">
                <Terminal
                  webContainerLogs={webContainerLogs}
                  filePaths={Object.keys(files).filter((p) => !p.endsWith('/.folder'))}
                />
              </div>
            </div>
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : (
        <div className="flex-1 overflow-hidden">{mainWorkspace}</div>
      )}
    </div>
  );
}
