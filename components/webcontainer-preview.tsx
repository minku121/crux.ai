'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { WebContainer, WebContainerProcess } from '@webcontainer/api';
import {
  RefreshCw,
  Maximize2,
  Minimize2,
  Play,
  Square,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ProjectFiles } from '@/lib/parse-artifact';

let webContainerPromise: Promise<WebContainer> | null = null;

interface WebContainerPreviewProps {
  files: ProjectFiles;
  shellCommands?: string[];
  onStatusChange?: (status: PreviewStatus) => void;
  onLogsChange?: (logs: string[]) => void;
  onSwitchToInstant?: () => void;
}

type AppType = 'next' | 'vite' | 'node' | 'html' | null;
export type PreviewStatus = 'idle' | 'booting' | 'installing' | 'running' | 'error';

function splitCommandArgs(cmdLine: string): string[] {
  const cmdRegex = /(?:[^\s'"]+|"[^"]*"|'[^']*')+/g;
  const matches = cmdLine.trim().match(cmdRegex) || [];
  return matches.map((arg) => {
    if ((arg.startsWith('"') && arg.endsWith('"')) || (arg.startsWith("'") && arg.endsWith("'"))) {
      return arg.slice(1, -1);
    }
    return arg;
  });
}

export function WebContainerPreview({
  files,
  shellCommands: propShellCommands,
  onStatusChange,
  onLogsChange,
  onSwitchToInstant,
}: WebContainerPreviewProps) {
  const [url, setUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<PreviewStatus>('idle');
  const [isUpdatingFiles, setIsUpdatingFiles] = useState(false);
  const [appType, setAppType] = useState<AppType>(null);
  const [error, setError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const webContainerRef = useRef<WebContainer | null>(null);
  const processRef = useRef<WebContainerProcess | null>(null);
  const logsRef = useRef<string[]>([]);
  const prevFilesRef = useRef<ProjectFiles>({});
  const hasStartedRef = useRef(false);

  const addLog = useCallback(
    (msg: string) => {
      const formattedLog = `${new Date().toLocaleTimeString()}: ${msg}`;
      const updatedLogs = [...logsRef.current.slice(-99), formattedLog];
      logsRef.current = updatedLogs;
      onLogsChange?.(updatedLogs);
    },
    [onLogsChange]
  );

  const updateStatus = useCallback(
    (newStatus: PreviewStatus) => {
      setStatus(newStatus);
      onStatusChange?.(newStatus);
    },
    [onStatusChange]
  );

  const convertToFileTree = (filesObj: ProjectFiles) => {
    const tree: Record<string, any> = {};
    Object.entries(filesObj).forEach(([path, { content }]) => {
      if (path.includes('node_modules/') || path.endsWith('/.folder') || path.startsWith('__')) return;
      if (content.startsWith('// Binary file:') && !path.endsWith('.ico')) return;

      const parts = path.split('/').filter(Boolean);
      let current = tree;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const isFile = i === parts.length - 1;
        if (isFile) {
          current[part] = { file: { contents: content } };
        } else {
          current[part] = current[part] || { directory: {} };
          current = current[part].directory;
        }
      }
    });
    return tree;
  };

  const detectAppType = (projectFiles: ProjectFiles): AppType => {
    try {
      const pkgPath = Object.keys(projectFiles).find((p) => p === 'package.json' || p.endsWith('/package.json'));
      if (pkgPath) {
        const pkg = JSON.parse(projectFiles[pkgPath].content);
        const deps = { ...pkg.dependencies, ...pkg.devDependencies };
        if (deps?.next) return 'next';
        if (deps?.vite) return 'vite';
        if (deps?.express || deps?.fastify || pkg.scripts?.start || pkg.scripts?.dev || pkg.main) return 'node';
      }
      if (projectFiles['server.js'] || (projectFiles['index.js'] && !projectFiles['index.html'])) return 'node';
      if (Object.keys(projectFiles).some((p) => p.endsWith('.html'))) return 'html';
      return null;
    } catch {
      return null;
    }
  };

  const buildCommandQueue = (projectFiles: ProjectFiles, detected: AppType): string[][] => {
    const commands: string[][] = [];

    if (propShellCommands && propShellCommands.length > 0) {
      for (const rawLine of propShellCommands) {
        for (const segment of rawLine.split('&&')) {
          const parsed = splitCommandArgs(segment);
          if (parsed.length > 0) commands.push(parsed);
        }
      }
    }

    if (commands.length === 0) {
      if (detected === 'html') {
        commands.push([
          'node',
          '-e',
          "const http=require('http'),fs=require('fs'),path=require('path');const mime={'.html':'text/html','.css':'text/css','.js':'application/javascript','.json':'application/json','.svg':'image/svg+xml'};http.createServer((req,res)=>{let p=path.join(process.cwd(),req.url==='/'?'index.html':req.url.split('?')[0]);if(!fs.existsSync(p))p=path.join(process.cwd(),'index.html');res.setHeader('Content-Type',mime[path.extname(p)]||'text/plain');fs.createReadStream(p).pipe(res);}).listen(4173,()=>console.log('Static server running on 4173'));",
        ]);
      } else if (detected === 'node') {
        const pkgFile = projectFiles['package.json'];
        if (pkgFile) {
          try {
            const pkg = JSON.parse(pkgFile.content);
            const hasDeps =
              Object.keys(pkg.dependencies || {}).length > 0 || Object.keys(pkg.devDependencies || {}).length > 0;
            if (hasDeps) {
              commands.push(['npm', 'install', '--no-fund', '--no-audit', '--loglevel=error']);
            }
            if (pkg.scripts?.dev) {
              commands.push(['npm', 'run', 'dev']);
            } else if (pkg.scripts?.start) {
              commands.push(['npm', 'start']);
            } else {
              commands.push(['node', pkg.main || (projectFiles['server.js'] ? 'server.js' : 'index.js')]);
            }
          } catch {
            commands.push(['node', projectFiles['server.js'] ? 'server.js' : 'index.js']);
          }
        } else {
          commands.push(['node', projectFiles['server.js'] ? 'server.js' : 'index.js']);
        }
      } else if (Object.keys(projectFiles).some((p) => p === 'package.json')) {
        commands.push(['npm', 'install', '--no-fund', '--no-audit', '--loglevel=error']);
        commands.push(['npm', 'run', 'dev']);
      }
    }

    return commands;
  };

  const stopPreview = async () => {
    if (processRef.current) {
      try {
        processRef.current.kill();
        addLog('Stopped running server process.');
      } catch {
        // Ignore kill error
      }
      processRef.current = null;
    }
    setUrl(null);
    updateStatus('idle');
  };

  const startPreview = useCallback(async () => {
    try {
      if (typeof window !== 'undefined' && !window.crossOriginIsolated) {
        const msg =
          'WebContainer requires crossOriginIsolated headers (COOP/COEP). Use Instant Preview or open directly in a modern Chromium/Firefox tab.';
        setError(msg);
        addLog(`Error: ${msg}`);
        updateStatus('error');
        return;
      }

      if (processRef.current) {
        try {
          processRef.current.kill();
        } catch {
          // Ignore
        }
        processRef.current = null;
      }

      setError(null);
      setUrl(null);
      logsRef.current = [];
      onLogsChange?.([]);
      updateStatus('booting');
      addLog('Starting WebContainer...');

      if (!webContainerRef.current) {
        if (!webContainerPromise) {
          webContainerPromise = WebContainer.boot({ coep: 'credentialless' });
        }
        webContainerRef.current = await webContainerPromise;

        webContainerRef.current.on('error', (err) => {
          addLog(`Container Error: ${err.message}`);
          updateStatus('error');
        });

        webContainerRef.current.on('server-ready', (_port, serverUrl) => {
          const finalUrl = serverUrl.startsWith('http') ? serverUrl : `http://${serverUrl}`;
          setUrl(finalUrl);
          updateStatus('running');
          addLog(`Server ready at ${finalUrl}`);
        });

        addLog('WebContainer booted.');
      }

      const wc = webContainerRef.current;
      const detected = detectAppType(files);
      setAppType(detected);
      addLog(`Detected app type: ${detected || 'unknown'}`);

      if (!detected) {
        throw new Error('No runnable Next.js, Vite, or HTML entry found in files.');
      }

      const tree = convertToFileTree(files);
      await wc.mount(tree);
      prevFilesRef.current = files;
      hasStartedRef.current = true;
      addLog('Project files mounted.');

      const commandsToExecute = buildCommandQueue(files, detected);
      if (commandsToExecute.length === 0) {
        throw new Error('No start command found for this project.');
      }

      updateStatus('installing');
      for (let i = 0; i < commandsToExecute.length - 1; i++) {
        const cmd = commandsToExecute[i];
        addLog(`Running: ${cmd.join(' ')}`);
        const proc = await wc.spawn(cmd[0], cmd.slice(1));
        proc.output.pipeTo(
          new WritableStream({
            write(data) {
              addLog(data);
            },
          })
        );
        const exitCode = await proc.exit;
        if (exitCode !== 0) {
          throw new Error(`Command "${cmd.join(' ')}" exited with code ${exitCode}`);
        }
      }

      const devCmd = commandsToExecute[commandsToExecute.length - 1];
      addLog(`Starting dev server: ${devCmd.join(' ')}`);
      const devProc = await wc.spawn(devCmd[0], devCmd.slice(1), {
        env: { NODE_ENV: 'development' },
      });
      processRef.current = devProc;
      devProc.output.pipeTo(
        new WritableStream({
          write(data) {
            addLog(data);
          },
        })
      );
      updateStatus('running');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      addLog(`Error: ${msg}`);
      updateStatus('error');
    }
  }, [files, propShellCommands, addLog, onLogsChange, updateStatus]);

  const updateMountedFiles = useCallback(async () => {
    if (!webContainerRef.current || !hasStartedRef.current || status === 'idle' || status === 'error') return;

    const prevFiles = prevFilesRef.current;
    const changedEntries: Array<[string, string]> = [];
    let dependencyChanged = false;

    for (const [path, file] of Object.entries(files)) {
      if (path.includes('node_modules/') || path.endsWith('/.folder') || path.startsWith('__')) continue;
      if (!prevFiles[path] || prevFiles[path].content !== file.content) {
        changedEntries.push([path, file.content]);
        if (path === 'package.json') {
          try {
            const prevPkg = prevFiles[path] ? JSON.parse(prevFiles[path].content) : {};
            const currPkg = JSON.parse(file.content);
            const prevDeps = JSON.stringify({ ...prevPkg.dependencies, ...prevPkg.devDependencies });
            const currDeps = JSON.stringify({ ...currPkg.dependencies, ...currPkg.devDependencies });
            if (prevDeps !== currDeps) dependencyChanged = true;
          } catch {
            // Ignore invalid intermediate JSON while typing
          }
        }
      }
    }

    if (changedEntries.length === 0) return;

    setIsUpdatingFiles(true);
    try {
      const wc = webContainerRef.current;
      for (const [path, content] of changedEntries) {
        const dirPath = path.split('/').slice(0, -1).join('/');
        if (dirPath) {
          await wc.fs.mkdir(dirPath, { recursive: true });
        }
        await wc.fs.writeFile(path, content);
      }
      prevFilesRef.current = files;
      addLog(`Synced ${changedEntries.length} file(s) to WebContainer.`);

      if (dependencyChanged) {
        addLog('Dependencies changed — restarting WebContainer...');
        await startPreview();
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      addLog(`Failed syncing files: ${msg}`);
    } finally {
      setIsUpdatingFiles(false);
    }
  }, [files, status, addLog, startPreview]);

  useEffect(() => {
    if (hasStartedRef.current && status === 'running') {
      const timer = setTimeout(() => {
        updateMountedFiles();
      }, 400);
      return () => clearTimeout(timer);
    }
  }, [files, status, updateMountedFiles]);

  return (
    <div
      className={
        isFullscreen ? 'fixed inset-0 z-50 bg-background flex flex-col' : 'h-full flex flex-col bg-background/20'
      }
    >
      <div className="h-9 border-b border-border/50 flex items-center justify-between px-3 bg-background/40 shrink-0">
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="text-[11px] capitalize">
            {status}
          </Badge>
          {appType && (
            <Badge variant="secondary" className="text-[11px]">
              {appType.toUpperCase()}
            </Badge>
          )}
          <span className="text-xs font-medium">WebContainer Runtime</span>
        </div>
        <div className="flex items-center gap-1">
          {status === 'running' || status === 'booting' || status === 'installing' ? (
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs gap-1" onClick={stopPreview}>
              <Square className="w-3 h-3" />
              Stop
            </Button>
          ) : (
            <Button
              variant="default"
              size="sm"
              className="h-7 px-2.5 text-xs gap-1"
              onClick={startPreview}
              disabled={Object.keys(files).length === 0}
            >
              <Play className="w-3 h-3" />
              Run
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0"
            onClick={startPreview}
            title="Restart WebContainer"
            disabled={isUpdatingFiles || Object.keys(files).length === 0}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isUpdatingFiles ? 'animate-spin' : ''}`} />
          </Button>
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

      {error && (
        <Alert variant="destructive" className="m-2">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription className="text-xs flex items-center justify-between gap-2">
            <span>{error}</span>
            {onSwitchToInstant && (
              <Button size="sm" variant="outline" className="h-7 text-xs shrink-0" onClick={onSwitchToInstant}>
                Use Instant Preview
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      <div className="flex-1 bg-white overflow-hidden">
        {url ? (
          <iframe
            src={url}
            className="w-full h-full border-0"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
            title="WebContainer Preview"
          />
        ) : (
          <div className="h-full flex items-center justify-center bg-background text-muted-foreground p-6">
            <div className="text-center space-y-3 max-w-sm">
              {(status === 'booting' || status === 'installing') && (
                <Loader2 className="h-7 w-7 mx-auto animate-spin text-primary" />
              )}
              {status === 'error' && <AlertCircle className="h-7 w-7 mx-auto text-destructive" />}
              {status === 'idle' && <Play className="h-7 w-7 mx-auto opacity-60" />}
              <p className="text-sm font-medium text-foreground">
                {status === 'idle'
                  ? 'WebContainer Ready'
                  : status === 'booting'
                  ? 'Booting Node.js WebContainer...'
                  : status === 'installing'
                  ? 'Installing npm dependencies...'
                  : status === 'running'
                  ? 'Waiting for dev server...'
                  : 'WebContainer encountered an error'}
              </p>
              <p className="text-xs text-muted-foreground">
                {status === 'idle'
                  ? 'Click Run to boot an in-browser Node.js environment and execute npm install + Vite.'
                  : 'Check the Terminal panel below for live logs.'}
              </p>
              {status === 'idle' && (
                <div className="flex items-center justify-center gap-2 pt-1">
                  <Button size="sm" onClick={startPreview} disabled={Object.keys(files).length === 0}>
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
