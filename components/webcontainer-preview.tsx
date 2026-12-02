'use client';

import { useState, useEffect } from 'react';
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
import { Badge } from '@/components/ui/badge';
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
  onFileChange,
  onStatusChange,
  onLogsChange,
  onSwitchToInstant,
}: WebContainerPreviewProps) {
  const [runtime, setRuntime] = useState<WebContainerRuntimeState>(() => getWebContainerRuntimeState());
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    return subscribeWebContainerRuntime((next) => {
      setRuntime(next);
      onStatusChange?.(next.status);
      onLogsChange?.(next.logs);
    });
  }, [onStatusChange, onLogsChange]);

  // Reset container session when workspace is cleared
  useEffect(() => {
    if (Object.keys(files).length === 0) {
      resetWebContainerSession();
    }
  }, [files]);

  // Ensure server is running when WebContainer view is active; if already running, reconciles files cleanly without restarting!
  useEffect(() => {
    if (!isActive || Object.keys(files).length === 0) return;
    if (webContainerLoading || !webContainer) return;

    ensureWebContainerRunning({
      files,
      shellCommands,
      shellBatchId,
      onFileChange,
    });
  }, [isActive, files, webContainer, webContainerLoading, shellCommands, shellBatchId, onFileChange]);

  const effectiveError = runtime.error || webContainerError?.message || null;
  const effectiveStatus = webContainerError ? 'error' : runtime.status;

  return (
    <div
      className={
        isFullscreen ? 'fixed inset-0 z-50 bg-background flex flex-col' : 'h-full flex flex-col bg-background/20'
      }
    >
      <div className="h-9 border-b border-border/50 flex items-center justify-between px-3 bg-background/40 shrink-0">
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="text-[11px] capitalize">
            {webContainerLoading ? 'booting' : effectiveStatus}
          </Badge>
          {runtime.appType && (
            <Badge variant="secondary" className="text-[11px]">
              {runtime.appType.toUpperCase()}
            </Badge>
          )}
          <span className="text-xs font-medium">WebContainer Runtime</span>
        </div>
        <div className="flex items-center gap-1">
          {effectiveStatus === 'running' || effectiveStatus === 'booting' || effectiveStatus === 'installing' ? (
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs gap-1" onClick={() => stopWebContainerServer()}>
              <Square className="w-3 h-3" />
              Stop
            </Button>
          ) : (
            <Button
              variant="default"
              size="sm"
              className="h-7 px-2.5 text-xs gap-1"
              onClick={() =>
                ensureWebContainerRunning({
                  files,
                  shellCommands,
                  shellBatchId,
                  forceRestart: true,
                  onFileChange,
                })
              }
              disabled={Object.keys(files).length === 0 || webContainerLoading}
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
              ensureWebContainerRunning({
                files,
                shellCommands,
                shellBatchId,
                forceRestart: true,
                forceInstall: true,
                onFileChange,
              })
            }
            title="Reinstall & Restart WebContainer"
            disabled={Object.keys(files).length === 0 || webContainerLoading}
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${effectiveStatus === 'installing' || effectiveStatus === 'booting' ? 'animate-spin' : ''}`}
            />
          </Button>
          {runtime.url && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-7 p-0"
              onClick={() => window.open(runtime.url!, '_blank', 'noopener')}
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
        {runtime.url && !effectiveError ? (
          <iframe
            src={runtime.url}
            className="w-full h-full border-0"
            allow="cross-origin-isolated; accelerometer; camera; encrypted-media; geolocation; gyroscope; microphone; midi; payment; usb; xr-spatial-tracking"
            title="WebContainer Preview"
          />
        ) : (
          <div className="h-full flex items-center justify-center bg-background text-muted-foreground p-6">
            <div className="text-center space-y-3 max-w-sm">
              {(webContainerLoading || effectiveStatus === 'booting' || effectiveStatus === 'installing' || effectiveStatus === 'running') && (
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
                  : 'Running AI shell commands automatically. Live logs appear in the Terminal.'}
              </p>
              {effectiveStatus === 'idle' && !webContainerLoading && (
                <div className="flex items-center justify-center gap-2 pt-1">
                  <Button
                    size="sm"
                    onClick={() =>
                      ensureWebContainerRunning({
                        files,
                        shellCommands,
                        shellBatchId,
                        forceRestart: true,
                        onFileChange,
                      })
                    }
                    disabled={Object.keys(files).length === 0}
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
