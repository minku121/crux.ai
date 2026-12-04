'use client';

import { useState, useEffect, useRef, type ReactNode } from 'react';
import type { WebContainer } from '@webcontainer/api';
import {
  RefreshCw,
  Maximize2,
  Minimize2,
  Play,
  Square,
  AlertCircle,
  Loader2,
  ExternalLink,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ProjectFiles } from '@/lib/parse-artifact';
import {
  ensureWebContainerRunning,
  getWebContainerRuntimeState,
  PreviewStatus,
  resetWebContainerSession,
  stopWebContainerServer,
  subscribeWebContainerRuntime,
  WebContainerRuntimeState,
} from '@/lib/webcontainer';

export type { PreviewStatus };

interface WebContainerPreviewProps {
  files: ProjectFiles;
  webContainer?: WebContainer;
  webContainerLoading?: boolean;
  webContainerError?: Error | null;
  isActive?: boolean;
  shellCommands?: string[];
  shellBatchId?: number;
  aiBatchId?: number;
  isGenerating?: boolean;
  headerLeft?: ReactNode;
  onFileChange?: (path: string, content: string) => void;
  onStatusChange?: (status: PreviewStatus) => void;
  onLogsChange?: (logs: string[]) => void;
  onSwitchToInstant?: () => void;
}

export function WebContainerPreview({
  files,
  webContainer,
  webContainerLoading = false,
  webContainerError = null,
  isActive = false,
  shellCommands = [],
  shellBatchId = 0,
  aiBatchId = 0,
  isGenerating = false,
  headerLeft,
  onFileChange,
  onStatusChange,
  onLogsChange,
  onSwitchToInstant,
}: WebContainerPreviewProps) {
  const [runtime, setRuntime] = useState<WebContainerRuntimeState>(() => getWebContainerRuntimeState());
  const [isFullscreen, setIsFullscreen] = useState(false);
  const hadFilesRef = useRef(Object.keys(files).length > 0);

  useEffect(() => {
    return subscribeWebContainerRuntime((next) => {
      setRuntime(next);
      onStatusChange?.(next.status);
      onLogsChange?.(next.logs);
    });
  }, [onStatusChange, onLogsChange]);

  // Reset single container session only when a populated workspace is cleared
  useEffect(() => {
    const hasNow = Object.keys(files).length > 0;
    if (hadFilesRef.current && !hasNow) {
      void resetWebContainerSession();
    }
    hadFilesRef.current = hasNow;
  }, [files]);

  // Pause container automation while AI is writing; run/reconcile immediately once finished
  useEffect(() => {
    if (!isActive || isGenerating || Object.keys(files).length === 0) return;
    if (webContainerLoading || !webContainer) return;

    void ensureWebContainerRunning({
      files,
      shellCommands,
      shellBatchId,
      aiBatchId,
      onFileChange,
    });
  }, [
    isActive,
    isGenerating,
    files,
    webContainer,
    webContainerLoading,
    shellCommands,
    shellBatchId,
    aiBatchId,
    onFileChange,
  ]);

  const effectiveError = runtime.error || webContainerError?.message || null;
  const effectiveStatus = webContainerError ? 'error' : runtime.status;
  const hasFiles = Object.keys(files).length > 0;

  return (
    <div
      className={
        isFullscreen ? 'fixed inset-0 z-50 bg-background flex flex-col' : 'h-full flex flex-col bg-background/20'
      }
    >
      <div className="h-8 border-b border-border/50 flex items-center justify-between px-2.5 bg-background shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {headerLeft}
          <span className="text-[10px] font-mono text-muted-foreground capitalize">
            {webContainerLoading ? 'booting' : isGenerating ? 'waiting for AI' : effectiveStatus}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {effectiveStatus === 'running' || effectiveStatus === 'booting' || effectiveStatus === 'installing' ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs gap-1"
              onClick={() => void stopWebContainerServer()}
            >
              <Square className="w-3 h-3" />
              Stop
            </Button>
          ) : (
            <Button
              variant="default"
              size="sm"
              className="h-7 px-2.5 text-xs gap-1"
              onClick={() =>
                void ensureWebContainerRunning({
                  files,
                  shellCommands,
                  shellBatchId,
                  aiBatchId,
                  forceRestart: true,
                  onFileChange,
                })
              }
              disabled={!hasFiles || webContainerLoading || isGenerating}
            >
              <Play className="w-3 h-3" />
              Run
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0"
            onClick={() =>
              void ensureWebContainerRunning({
                files,
                shellCommands,
                shellBatchId,
                aiBatchId,
                forceRestart: true,
                forceInstall: true,
                onFileChange,
              })
            }
            title="Reinstall & Restart WebContainer"
            disabled={!hasFiles || webContainerLoading || isGenerating}
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                effectiveStatus === 'installing' || effectiveStatus === 'booting' ? 'animate-spin' : ''
              }`}
            />
          </Button>
          {runtime.url && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 p-0"
              onClick={() => window.open(runtime.url!, '_blank', 'noopener,noreferrer')}
              title="Open preview in new tab"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0"
            onClick={() => setIsFullscreen((prev) => !prev)}
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </Button>
        </div>
      </div>

      {effectiveError && (
        <Alert variant="destructive" className="m-2">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription className="text-xs flex items-center justify-between gap-2">
            <span>{effectiveError}</span>
            {onSwitchToInstant && (
              <Button size="sm" variant="outline" className="h-7 text-xs shrink-0" onClick={onSwitchToInstant}>
                Use Instant Preview
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      <div className="flex-1 bg-white overflow-hidden">
        {isGenerating && !runtime.url ? (
          <div className="h-full flex items-center justify-center bg-background text-muted-foreground p-6">
            <div className="text-center space-y-3 max-w-sm">
              <Loader2 className="h-7 w-7 mx-auto animate-spin text-primary" />
              <p className="text-sm font-medium text-foreground">
                Writing code — WebContainer paused
              </p>
              <p className="text-xs text-muted-foreground leading-relaxed">
                WebContainer will install dependencies and start automatically once the assistant finishes writing files. Use Instant Preview to watch live progress while generating.
              </p>
              {onSwitchToInstant && (
                <div className="pt-1">
                  <Button size="sm" variant="outline" onClick={onSwitchToInstant}>
                    Switch to Instant Preview
                  </Button>
                </div>
              )}
            </div>
          </div>
        ) : runtime.url && !effectiveError ? (
          <iframe
            key={`${runtime.url}-${runtime.reloadToken}`}
            src={runtime.url}
            className="w-full h-full border-0"
            allow="cross-origin-isolated; accelerometer; camera; encrypted-media; geolocation; gyroscope; microphone; midi; payment; usb; xr-spatial-tracking"
            title="WebContainer Preview"
          />
        ) : (
          <div className="h-full flex items-center justify-center bg-background text-muted-foreground p-6">
            <div className="text-center space-y-3 max-w-sm">
              {(webContainerLoading ||
                effectiveStatus === 'booting' ||
                effectiveStatus === 'installing' ||
                effectiveStatus === 'running') && (
                <Loader2 className="h-7 w-7 mx-auto animate-spin text-primary" />
              )}
              {effectiveStatus === 'error' && <AlertCircle className="h-7 w-7 mx-auto text-destructive" />}
              {!webContainerLoading && effectiveStatus === 'idle' && <Play className="h-7 w-7 mx-auto opacity-60" />}
              <p className="text-sm font-medium text-foreground">
                {webContainerLoading || effectiveStatus === 'booting'
                  ? 'Initializing WebContainer...'
                  : effectiveStatus === 'installing'
                    ? 'Installing npm dependencies...'
                    : effectiveStatus === 'running'
                      ? 'Starting development server...'
                      : effectiveStatus === 'error'
                        ? 'WebContainer encountered an error'
                        : 'WebContainer Ready'}
              </p>
              <p className="text-xs text-muted-foreground">
                {effectiveStatus === 'idle' && !webContainerLoading
                  ? 'Click Run or switch to Instant Preview for immediate rendering.'
                  : 'Running project setup automatically. Live logs appear in the Terminal.'}
              </p>
              {effectiveStatus === 'idle' && !webContainerLoading && (
                <div className="flex items-center justify-center gap-2 pt-1">
                  <Button
                    size="sm"
                    onClick={() =>
                      void ensureWebContainerRunning({
                        files,
                        shellCommands,
                        shellBatchId,
                        aiBatchId,
                        forceRestart: true,
                        onFileChange,
                      })
                    }
                    disabled={!hasFiles}
                  >
                    <Play className="w-3.5 h-3.5 mr-1.5" />
                    Run Container
                  </Button>
                  {onSwitchToInstant && (
                    <Button size="sm" variant="outline" onClick={onSwitchToInstant}>
                      Use Instant Preview
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
