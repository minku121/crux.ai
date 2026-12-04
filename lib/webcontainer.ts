import { WebContainer, WebContainerProcess } from '@webcontainer/api';
import {
  ProjectFiles,
  extractBase64FromDataUrl,
  isDataUrl,
  isRasterImageFile,
} from '@/lib/parse-artifact';

export type PreviewStatus = 'idle' | 'booting' | 'installing' | 'running' | 'error';
export type AppType = 'next' | 'vite' | 'node' | 'html' | null;

export interface WebContainerRuntimeState {
  status: PreviewStatus;
  url: string | null;
  appType: AppType;
  error: string | null;
  logs: string[];
  reloadToken: number;
}

export interface EnsureWebContainerOptions {
  files: ProjectFiles;
  shellCommands?: string[];
  shellBatchId?: number;
  aiBatchId?: number;
  forceRestart?: boolean;
  forceInstall?: boolean;
  onFileChange?: (path: string, content: string) => void;
}

type StateListener = (state: WebContainerRuntimeState) => void;

interface GlobalWebContainerStore {
  bootPromise: Promise<WebContainer> | null;
  instance: WebContainer | null;
  listenersBound: boolean;
  activeProcess: WebContainerProcess | null;
  isStarting: boolean;
  pendingRunOpts: EnsureWebContainerOptions | null;
  installedDepsSig: string | null;
  lastHandledBatchId: number;
  lastHandledAiBatchId: number;
  lastSyncedFiles: ProjectFiles;
  activeProjectStack: AppType;
  pendingBackendRestart: boolean;
  pendingConfigRestart: boolean;
  pendingPreviewReload: boolean;
  listeners: Set<StateListener>;
  runtimeState: WebContainerRuntimeState;
}

const GLOBAL_STORE_KEY = '__crux_webcontainer_store__';

function getStore(): GlobalWebContainerStore {
  const g = globalThis as typeof globalThis & { [GLOBAL_STORE_KEY]?: GlobalWebContainerStore };
  if (!g[GLOBAL_STORE_KEY]) {
    g[GLOBAL_STORE_KEY] = {
      bootPromise: null,
      instance: null,
      listenersBound: false,
      activeProcess: null,
      isStarting: false,
      pendingRunOpts: null,
      installedDepsSig: null,
      lastHandledBatchId: 0,
      lastHandledAiBatchId: 0,
      lastSyncedFiles: {},
      activeProjectStack: null,
      pendingBackendRestart: false,
      pendingConfigRestart: false,
      pendingPreviewReload: false,
      listeners: new Set<StateListener>(),
      runtimeState: {
        status: 'idle',
        url: null,
        appType: null,
        error: null,
        logs: [],
        reloadToken: 0,
      },
    };
  }
  return g[GLOBAL_STORE_KEY]!;
}

export function isWebContainerStarting(): boolean {
  return getStore().isStarting;
}

export function bumpWebContainerReload(): void {
  const store = getStore();
  setRuntimeState({ reloadToken: store.runtimeState.reloadToken + 1 });
}

function emitState() {
  const store = getStore();
  const snapshot: WebContainerRuntimeState = {
    ...store.runtimeState,
    logs: [...store.runtimeState.logs],
  };
  store.listeners.forEach((listener) => listener(snapshot));
}

function setRuntimeState(patch: Partial<WebContainerRuntimeState>) {
  const store = getStore();
  store.runtimeState = { ...store.runtimeState, ...patch };
  emitState();
}

export function appendRuntimeLog(rawMsg: string) {
  const store = getStore();
  const cleaned = stripAnsi(rawMsg).trimEnd();
  if (!cleaned || isSpinnerChunk(cleaned)) return;
  const formatted = `${new Date().toLocaleTimeString()}: ${cleaned}`;
  store.runtimeState = {
    ...store.runtimeState,
    logs: [...store.runtimeState.logs.slice(-99), formatted],
  };
  emitState();
}

export function getWebContainerRuntimeState(): WebContainerRuntimeState {
  const store = getStore();
  return {
    ...store.runtimeState,
    logs: [...store.runtimeState.logs],
  };
}

export function subscribeWebContainerRuntime(listener: StateListener): () => void {
  const store = getStore();
  store.listeners.add(listener);
  listener(getWebContainerRuntimeState());
  return () => {
    store.listeners.delete(listener);
  };
}

export function setExternalServerUrl(serverUrl: string) {
  const store = getStore();
  setRuntimeState({
    url: serverUrl,
    status: 'running',
    error: null,
    reloadToken: store.runtimeState.reloadToken + 1,
  });
}

function bindWebContainerEvents(wc: WebContainer) {
  const store = getStore();
  if (store.listenersBound) return;
  store.listenersBound = true;

  wc.on('server-ready', (_port, serverUrl) => {
    const finalUrl = serverUrl.startsWith('http') ? serverUrl : `http://${serverUrl}`;
    setRuntimeState({ url: finalUrl, status: 'running', error: null });
    appendRuntimeLog(`Server ready at ${finalUrl}`);
  });

  wc.on('error', (err) => {
    setRuntimeState({ status: 'error', error: err.message });
    appendRuntimeLog(`Container Error: ${err.message}`);
  });
}

export async function getSharedWebContainer(): Promise<WebContainer> {
  const store = getStore();

  // Reuse existing instance across Next.js HMR / Fast Refresh reloads
  if (store.instance) {
    bindWebContainerEvents(store.instance);
    return store.instance;
  }

  const existingStaticInstance = (WebContainer as unknown as { _instance?: WebContainer | null })._instance;
  if (existingStaticInstance) {
    store.instance = existingStaticInstance;
    bindWebContainerEvents(existingStaticInstance);
    return existingStaticInstance;
  }

  if (typeof window !== 'undefined' && !window.crossOriginIsolated) {
    throw new Error(
      'Cross-origin isolation is not enabled (window.crossOriginIsolated is false). Ensure COOP/COEP headers are active and open on localhost or HTTPS.'
    );
  }

  if (!store.bootPromise) {
    store.bootPromise = WebContainer.boot({ coep: 'require-corp' })
      .then((wc) => {
        store.instance = wc;
        bindWebContainerEvents(wc);
        return wc;
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        const recovered = (WebContainer as unknown as { _instance?: WebContainer | null })._instance;
        if (msg.includes('single WebContainer instance') && recovered) {
          store.instance = recovered;
          bindWebContainerEvents(recovered);
          return recovered;
        }
        store.bootPromise = null;
        throw err;
      });
  }

  return store.bootPromise;
}

export function getCachedWebContainer(): WebContainer | null {
  return getStore().instance;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toWebContainerFileContents(path: string, content: string): string | Uint8Array {
  if (isDataUrl(content)) {
    const b64 = extractBase64FromDataUrl(content);
    if (b64) {
      try {
        return base64ToUint8Array(b64);
      } catch {
        return content;
      }
    }
  }
  if (isRasterImageFile(path) && /^[A-Za-z0-9+/=\s]+$/.test(content.trim()) && content.trim().length > 24) {
    try {
      return base64ToUint8Array(content.trim());
    } catch {
      return content;
    }
  }
  return content;
}

export function convertFilesToTree(filesObj: ProjectFiles): Record<string, any> {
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
        current[part] = { file: { contents: toWebContainerFileContents(path, content) } };
      } else {
        current[part] = current[part] || { directory: {} };
        current = current[part].directory;
      }
    }
  });

  return tree;
}

export async function syncFilesToWebContainer(wc: WebContainer, filesObj: ProjectFiles): Promise<void> {
  const store = getStore();
  if (store.isStarting) return;

  if (Object.keys(store.lastSyncedFiles).length === 0) {
    const tree = convertFilesToTree(filesObj);
    if (Object.keys(tree).length > 0) {
      await wc.mount(tree);
    }
    store.lastSyncedFiles = filesObj;
    return;
  }

  const { changedPaths, deletedPaths } = await reconcileFilesToWebContainer(filesObj);
  if (
    store.activeProjectStack === 'html' &&
    store.runtimeState.url &&
    (changedPaths.length > 0 || deletedPaths.length > 0)
  ) {
    bumpWebContainerReload();
  }
}

/**
 * Incrementally reconciles added, modified, and deleted IDE files with the running WebContainer FS
 * without touching unchanged files (preserving Vite HMR and avoiding unnecessary restarts).
 */
export async function reconcileFilesToWebContainer(
  nextFiles: ProjectFiles
): Promise<{
  changedPaths: string[];
  deletedPaths: string[];
  backendCodeChanged: boolean;
  configChanged: boolean;
}> {
  const store = getStore();
  const wc = store.instance;
  if (!wc) {
    return {
      changedPaths: [],
      deletedPaths: [],
      backendCodeChanged: false,
      configChanged: false,
    };
  }

  const changedPaths: string[] = [];
  const deletedPaths: string[] = [];

  for (const oldPath of Object.keys(store.lastSyncedFiles)) {
    if (oldPath.includes('node_modules/') || oldPath.endsWith('/.folder') || oldPath.startsWith('__')) continue;
    if (!nextFiles[oldPath]) {
      try {
        await wc.fs.rm(oldPath, { force: true });
        deletedPaths.push(oldPath);
      } catch {
        // Ignore if already absent
      }
    }
  }

  for (const [path, file] of Object.entries(nextFiles)) {
    if (path.includes('node_modules/') || path.endsWith('/.folder') || path.startsWith('__')) continue;
    if (file.content.startsWith('// Binary file:') && !path.endsWith('.ico')) continue;

    if (!store.lastSyncedFiles[path] || store.lastSyncedFiles[path].content !== file.content) {
      const dirPath = path.split('/').slice(0, -1).join('/');
      if (dirPath) {
        await wc.fs.mkdir(dirPath, { recursive: true });
      }
      await wc.fs.writeFile(path, toWebContainerFileContents(path, file.content));
      changedPaths.push(path);
    }
  }

  store.lastSyncedFiles = nextFiles;

  const effectiveStack = store.activeProjectStack || detectAppType(nextFiles);
  const touched = [...changedPaths, ...deletedPaths];
  const backendCodeChanged =
    effectiveStack === 'node' &&
    touched.some((p) => /\.(js|mjs|cjs|ts)$/.test(p) && !p.startsWith('public/'));
  const configChanged = touched.some((p) =>
    /^(?:vite\.config|next\.config|tailwind\.config|postcss\.config|\.env)/.test(p)
  );

  if (backendCodeChanged) {
    store.pendingBackendRestart = true;
  }
  if (configChanged) {
    store.pendingConfigRestart = true;
  }
  if (touched.length > 0) {
    store.pendingPreviewReload = true;
  }

  return {
    changedPaths,
    deletedPaths,
    backendCodeChanged: backendCodeChanged || store.pendingBackendRestart,
    configChanged: configChanged || store.pendingConfigRestart,
  };
}

export function detectAppType(projectFiles: ProjectFiles): AppType {
  try {
    const pkgPath = Object.keys(projectFiles).find((p) => p === 'package.json' || p.endsWith('/package.json'));
    if (pkgPath) {
      const pkg = JSON.parse(projectFiles[pkgPath].content);
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (deps?.next) return 'next';
      if (deps?.vite || deps?.react) return 'vite';
      if (deps?.express || deps?.fastify || pkg.scripts?.start || pkg.scripts?.dev || pkg.main) return 'node';
    }
    if (projectFiles['server.js'] || (projectFiles['index.js'] && !projectFiles['index.html'])) return 'node';
    if (Object.keys(projectFiles).some((p) => p.endsWith('.html'))) return 'html';
    return null;
  } catch {
    return null;
  }
}

export function getDependencySignature(files: ProjectFiles): string {
  const pkg = files['package.json']?.content;
  if (!pkg) return 'no-pkg';
  try {
    const parsed = JSON.parse(pkg);
    return JSON.stringify({
      d: parsed.dependencies || {},
      dd: parsed.devDependencies || {},
      s: parsed.scripts || {},
    });
  } catch {
    return pkg;
  }
}

function isServerCommand(cmd: string[]): boolean {
  if (cmd.length === 0) return false;
  const joined = cmd.join(' ').toLowerCase();
  if (
    cmd[0] === 'npm' &&
    (cmd[1] === 'start' || (cmd[1] === 'run' && (cmd[2] === 'dev' || cmd[2] === 'start' || cmd[2] === 'preview')))
  ) {
    return true;
  }
  if (cmd[0] === 'npx' && (joined.includes('vite') || joined.includes('next') || joined.includes('serve'))) {
    return true;
  }
  if (cmd[0] === 'node' && cmd[1] && !cmd[1].startsWith('-')) {
    return true;
  }
  return joined.includes('vite') || joined.includes('next dev');
}

async function killActiveServerProcess(): Promise<void> {
  const store = getStore();
  if (!store.activeProcess) return;
  const proc = store.activeProcess;
  store.activeProcess = null;
  try {
    proc.kill();
    await Promise.race([proc.exit, new Promise((resolve) => setTimeout(resolve, 750))]);
    appendRuntimeLog('Stopped previous server process.');
  } catch {
    // Ignore
  }
}

export async function stopWebContainerServer(): Promise<void> {
  await killActiveServerProcess();
  setRuntimeState({ status: 'idle', url: null });
}

export async function resetWebContainerSession(): Promise<void> {
  const store = getStore();
  await killActiveServerProcess();
  if (store.instance && Object.keys(store.lastSyncedFiles).length > 0) {
    for (const oldPath of Object.keys(store.lastSyncedFiles)) {
      if (oldPath.includes('node_modules/') || oldPath.endsWith('/.folder') || oldPath.startsWith('__')) continue;
      try {
        await store.instance.fs.rm(oldPath, { force: true });
      } catch {
        // Ignore
      }
    }
  }
  store.pendingRunOpts = null;
  store.installedDepsSig = null;
  store.lastHandledBatchId = 0;
  store.lastHandledAiBatchId = 0;
  store.lastSyncedFiles = {};
  store.activeProjectStack = null;
  store.pendingBackendRestart = false;
  store.pendingConfigRestart = false;
  store.pendingPreviewReload = false;
  setRuntimeState({ status: 'idle', url: null, appType: null, error: null, reloadToken: 0 });
}

async function runNpmInstallWithRetry(
  wc: WebContainer,
  initialPkgContent: string,
  extraInstallArgs: string[] = [],
  onFileChange?: (path: string, content: string) => void
): Promise<string> {
  let currentPkgContent = initialPkgContent;

  for (let attempt = 0; attempt < 4; attempt++) {
    let outputBuffer = '';
    const baseArgs = ['install', ...extraInstallArgs.filter((a) => a !== '--yes' && a !== '-y')];
    if (!baseArgs.includes('--no-fund')) baseArgs.push('--no-fund');
    if (!baseArgs.includes('--no-audit')) baseArgs.push('--no-audit');
    if (!baseArgs.includes('--no-progress')) baseArgs.push('--no-progress');
    if (!baseArgs.includes('--loglevel=error')) baseArgs.push('--loglevel=error');

    const installProcess = await wc.spawn('npm', baseArgs);

    const installPipe = installProcess.output.pipeTo(
      new WritableStream({
        write(data) {
          outputBuffer += stripAnsi(data);
          appendRuntimeLog(data);
        },
      })
    );

    const exitCode = await installProcess.exit;
    await installPipe.catch(() => {});

    if (exitCode === 0) {
      try {
        const diskPkg = await wc.fs.readFile('package.json', 'utf-8');
        if (diskPkg && diskPkg !== currentPkgContent) {
          currentPkgContent = diskPkg;
          onFileChange?.('package.json', diskPkg);
        }
      } catch {
        // Ignore if package.json not present
      }
      return currentPkgContent;
    }

    if (outputBuffer.includes('ETARGET') || outputBuffer.includes('No matching version found')) {
      const fixed = fixPackageJsonForETarget(currentPkgContent, outputBuffer);
      if (fixed) {
        currentPkgContent = fixed.updatedContent;
        await wc.fs.writeFile('package.json', currentPkgContent);
        onFileChange?.('package.json', currentPkgContent);
        const summary = fixed.fixedPackages.map((p) => `${p.name} (${p.from} -> ${p.to})`).join(', ');
        appendRuntimeLog(`Auto-fixed invalid package version(s): ${summary}. Retrying npm install...`);
        continue;
      }
    }

    throw new Error(`npm ${baseArgs.join(' ')} failed with exit code ${exitCode}`);
  }

  throw new Error('npm install failed after multiple ETARGET recovery attempts.');
}

function buildCommandPlan(
  projectFiles: ProjectFiles,
  detected: AppType,
  shellCommands: string[],
  forceInstall: boolean
): { plan: string[][]; hasCustomNonServerCommands: boolean } {
  const store = getStore();
  const parsedFromAI: string[][] = [];
  for (const rawLine of shellCommands) {
    for (const segment of rawLine.split('&&')) {
      const args = splitCommandArgs(segment);
      if (args.length > 0) parsedFromAI.push(args);
    }
  }

  const depsSig = getDependencySignature(projectFiles);
  const hasPkg = Boolean(projectFiles['package.json']);
  let hasDeps = false;
  if (hasPkg) {
    try {
      const pkg = JSON.parse(projectFiles['package.json'].content);
      hasDeps =
        Object.keys(pkg.dependencies || {}).length > 0 ||
        Object.keys(pkg.devDependencies || {}).length > 0;
    } catch {
      hasDeps = true;
    }
  }

  const needsInstall = forceInstall || (hasPkg && hasDeps && store.installedDepsSig !== depsSig);

  if (parsedFromAI.length > 0) {
    const plan: string[][] = [];
    const aiHasAnyInstall = parsedFromAI.some((c) => c[0] === 'npm' && (c[1] === 'install' || c[1] === 'i'));

    if (needsInstall && !aiHasAnyInstall) {
      plan.push(['npm', 'install']);
    }

    let hasCustomNonServerCommands = false;
    for (const cmd of parsedFromAI) {
      const isBareInstall = cmd[0] === 'npm' && (cmd[1] === 'install' || cmd[1] === 'i') && cmd.length === 2;
      if (isBareInstall && !needsInstall) {
        continue;
      }

      if (!isBareInstall && !isServerCommand(cmd)) {
        hasCustomNonServerCommands = true;
      }

      if (
        detected === 'vite' &&
        cmd[0] === 'npm' &&
        cmd[1] === 'run' &&
        cmd[2] === 'dev' &&
        !cmd.includes('--host')
      ) {
        plan.push(['npm', 'run', 'dev', '--', '--host']);
      } else {
        plan.push(cmd);
      }
    }

    if (!plan.some(isServerCommand)) {
      if (detected === 'vite') plan.push(['npm', 'run', 'dev', '--', '--host']);
      else if (detected === 'next') plan.push(['npm', 'run', 'dev']);
      else if (detected === 'node') {
        const pkg = hasPkg ? JSON.parse(projectFiles['package.json'].content) : null;
        if (pkg?.scripts?.dev) plan.push(['npm', 'run', 'dev']);
        else if (pkg?.scripts?.start) plan.push(['npm', 'start']);
        else plan.push(['node', pkg?.main || (projectFiles['server.js'] ? 'server.js' : 'index.js')]);
      }
    }

    return { plan, hasCustomNonServerCommands };
  }

  if (detected === 'html') {
    return {
      plan: [
        [
          'node',
          '-e',
          "const http=require('http'),fs=require('fs'),path=require('path');const mime={'.html':'text/html','.css':'text/css','.js':'application/javascript','.json':'application/json','.svg':'image/svg+xml'};http.createServer((req,res)=>{let p=path.join(process.cwd(),req.url==='/'?'index.html':req.url.split('?')[0]);if(!fs.existsSync(p))p=path.join(process.cwd(),'index.html');res.setHeader('Content-Type',mime[path.extname(p)]||'text/plain');fs.createReadStream(p).pipe(res);}).listen(4173,()=>console.log('Static server running on 4173'));",
        ],
      ],
      hasCustomNonServerCommands: false,
    };
  }

  const plan: string[][] = [];
  if (needsInstall) {
    plan.push(['npm', 'install']);
  }

  if (detected === 'vite') {
    plan.push(['npm', 'run', 'dev', '--', '--host']);
  } else if (detected === 'next') {
    plan.push(['npm', 'run', 'dev']);
  } else if (detected === 'node') {
    const pkg = hasPkg ? JSON.parse(projectFiles['package.json'].content) : null;
    if (pkg?.scripts?.dev) plan.push(['npm', 'run', 'dev']);
    else if (pkg?.scripts?.start) plan.push(['npm', 'start']);
    else plan.push(['node', pkg?.main || (projectFiles['server.js'] ? 'server.js' : 'index.js')]);
  }

  return { plan, hasCustomNonServerCommands: false };
}

export async function ensureWebContainerRunning(opts: EnsureWebContainerOptions): Promise<void> {
  const {
    files,
    shellCommands = [],
    shellBatchId = 0,
    aiBatchId = 0,
    forceRestart = false,
    forceInstall = false,
    onFileChange,
  } = opts;

  const store = getStore();
  if (Object.keys(files).length === 0) return;

  if (store.isStarting) {
    const prevPending = store.pendingRunOpts;
    store.pendingRunOpts = {
      ...opts,
      shellBatchId: Math.max(prevPending?.shellBatchId || 0, shellBatchId),
      aiBatchId: Math.max(prevPending?.aiBatchId || 0, aiBatchId),
      forceRestart: Boolean(prevPending?.forceRestart || forceRestart),
      forceInstall: Boolean(prevPending?.forceInstall || forceInstall),
    };
    return;
  }

  const detected = detectAppType(files);
  const depsSig = getDependencySignature(files);
  const depsChanged = store.installedDepsSig !== null && store.installedDepsSig !== depsSig;
  const stackChanged = store.activeProjectStack !== null && detected !== store.activeProjectStack;
  const hasNewShellBatch = shellBatchId > store.lastHandledBatchId && shellCommands.length > 0;
  const hasNewAiBatch = aiBatchId > store.lastHandledAiBatchId;
  const isAlreadyRunning = Boolean(
    store.activeProcess && (store.runtimeState.status === 'running' || store.runtimeState.url)
  );
  const isExternalServerRunning = Boolean(
    !store.activeProcess && store.runtimeState.url && store.runtimeState.status === 'running'
  );

  if ((isAlreadyRunning || isExternalServerRunning) && !forceRestart && !forceInstall && !depsChanged && !stackChanged) {
    const { changedPaths, deletedPaths, backendCodeChanged, configChanged } = await reconcileFilesToWebContainer(files);
    const { hasCustomNonServerCommands } = buildCommandPlan(files, detected, shellCommands, false);

    if (!backendCodeChanged && !configChanged && !(hasNewShellBatch && hasCustomNonServerCommands)) {
      store.lastHandledBatchId = Math.max(store.lastHandledBatchId, shellBatchId);
      store.lastHandledAiBatchId = Math.max(store.lastHandledAiBatchId, aiBatchId);
      const hasFileDelta = changedPaths.length > 0 || deletedPaths.length > 0;
      if (hasFileDelta) {
        appendRuntimeLog(`Synced ${changedPaths.length + deletedPaths.length} file change(s) to running container.`);
      }

      const shouldReloadIframe =
        Boolean(store.runtimeState.url) &&
        ((detected === 'html' && (hasFileDelta || store.pendingPreviewReload)) ||
          hasNewShellBatch ||
          (hasNewAiBatch && (hasFileDelta || store.pendingPreviewReload)));

      if (shouldReloadIframe) {
        store.pendingPreviewReload = false;
        // Brief pause lets Vite/Next compile newly written files on disk before iframe reloads
        await new Promise((resolve) => setTimeout(resolve, 300));
        bumpWebContainerReload();
      } else if (!hasFileDelta) {
        store.pendingPreviewReload = false;
      }
      return;
    }
  }

  store.isStarting = true;
  store.pendingBackendRestart = false;
  store.pendingConfigRestart = false;
  store.pendingPreviewReload = false;

  try {
    await killActiveServerProcess();

    setRuntimeState({ status: 'booting', error: null, url: null, appType: detected });
    appendRuntimeLog('Initializing WebContainer...');

    const wc = await getSharedWebContainer();

    if (!detected) {
      throw new Error('No runnable Vite, Next.js, Node.js, or HTML entry found in workspace.');
    }
    store.activeProjectStack = detected;

    // Ensure latest file snapshot is synced to WebContainer FS cleanly (even if lastSyncedFiles existed)
    if (Object.keys(store.lastSyncedFiles).length === 0) {
      const tree = convertFilesToTree(files);
      if (Object.keys(tree).length > 0) {
        await wc.mount(tree);
      }
      store.lastSyncedFiles = files;
    } else {
      await reconcileFilesToWebContainer(files);
    }
    appendRuntimeLog(`Mounted project files (${detected.toUpperCase()}).`);

    const { plan } = buildCommandPlan(files, detected, shellCommands, forceInstall);
    if (plan.length === 0) {
      throw new Error('No shell command found to start the project.');
    }

    appendRuntimeLog(`Execution plan: ${plan.map((c) => c.join(' ')).join(' -> ')}`);

    let effectivePkgContent = files['package.json']?.content || '';
    const lastIndex = plan.length - 1;

    for (let i = 0; i < plan.length; i++) {
      const cmd = plan[i];
      const isFinalServer = i === lastIndex && isServerCommand(cmd);

      if (cmd[0] === 'npm' && (cmd[1] === 'install' || cmd[1] === 'i')) {
        setRuntimeState({ status: 'installing' });
        appendRuntimeLog(`$ ${cmd.join(' ')}`);
        effectivePkgContent = await runNpmInstallWithRetry(wc, effectivePkgContent, cmd.slice(2), onFileChange);
        try {
          const parsed = JSON.parse(effectivePkgContent);
          store.installedDepsSig = JSON.stringify({
            d: parsed.dependencies || {},
            dd: parsed.devDependencies || {},
            s: parsed.scripts || {},
          });
        } catch {
          store.installedDepsSig = depsSig;
        }
        continue;
      }

      if (isFinalServer) {
        setRuntimeState({ status: 'running' });
        store.lastHandledBatchId = Math.max(store.lastHandledBatchId, shellBatchId);
        store.lastHandledAiBatchId = Math.max(store.lastHandledAiBatchId, aiBatchId);
        appendRuntimeLog(`$ ${cmd.join(' ')}`);
        const devProc = await wc.spawn(cmd[0], cmd.slice(1), {
          env: { NODE_ENV: 'development' },
        });
        store.activeProcess = devProc;
        devProc.output.pipeTo(new WritableStream({ write: (d) => appendRuntimeLog(d) })).catch(() => {});
        break;
      }

      setRuntimeState({ status: 'installing' });
      appendRuntimeLog(`$ ${cmd.join(' ')}`);
      const proc = await wc.spawn(cmd[0], cmd.slice(1), {
        env: { NODE_ENV: 'development' },
      });
      const pipe = proc.output.pipeTo(new WritableStream({ write: (d) => appendRuntimeLog(d) }));
      const exitCode = await proc.exit;
      await pipe.catch(() => {});
      if (exitCode !== 0) {
        throw new Error(`Command "${cmd.join(' ')}" exited with code ${exitCode}`);
      }
    }

    store.lastHandledBatchId = Math.max(store.lastHandledBatchId, shellBatchId);
    store.lastHandledAiBatchId = Math.max(store.lastHandledAiBatchId, aiBatchId);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    setRuntimeState({ status: 'error', error: msg });
    appendRuntimeLog(`Error: ${msg}`);
  } finally {
    store.isStarting = false;
    const queued = store.pendingRunOpts;
    store.pendingRunOpts = null;
    if (queued) {
      void ensureWebContainerRunning(queued);
    }
  }
}

export function splitCommandArgs(cmdLine: string): string[] {
  const cmdRegex = /(?:[^\s'"]+|"[^"]*"|'[^']*')+/g;
  const matches = cmdLine.trim().match(cmdRegex) || [];
  return matches.map((arg) => {
    if ((arg.startsWith('"') && arg.endsWith('"')) || (arg.startsWith("'") && arg.endsWith("'"))) {
      return arg.slice(1, -1);
    }
    return arg;
  });
}

export function stripAnsi(text: string): string {
  return text
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\x1b\][^\x07]*\x07/g, '')
    .replace(/\r/g, '');
}

export function isSpinnerChunk(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  return /^[|\\/\-]+$/.test(trimmed);
}

export function fixPackageJsonForETarget(
  packageJsonContent: string,
  npmOutput: string
): { updatedContent: string; fixedPackages: Array<{ name: string; from: string; to: string }> } | null {
  try {
    const pkg = JSON.parse(packageJsonContent);
    const fixedPackages: Array<{ name: string; from: string; to: string }> = [];

    const matches = Array.from(npmOutput.matchAll(/No matching version found for ([^\s]+)/gi));

    const relaxVersion = (currentSpec: string): string => {
      const majorMatch = currentSpec.match(/(\d+)\./);
      const major = majorMatch?.[1];
      if (major && major !== '0' && currentSpec !== `^${major}.0.0`) {
        return `^${major}.0.0`;
      }
      return 'latest';
    };

    for (const m of matches) {
      const rawSpec = m[1].replace(/[.,;:]+$/, '');
      const atIdx = rawSpec.lastIndexOf('@');
      if (atIdx <= 0) continue;

      const pkgName = rawSpec.slice(0, atIdx);
      const badVersion = rawSpec.slice(atIdx + 1);

      for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const) {
        if (pkg[section] && typeof pkg[section][pkgName] === 'string') {
          const prev = pkg[section][pkgName];
          const next = relaxVersion(prev || badVersion);
          if (next !== prev) {
            pkg[section][pkgName] = next;
            fixedPackages.push({ name: pkgName, from: prev, to: next });
          }
        }
      }
    }

    if (fixedPackages.length === 0) return null;
    return {
      updatedContent: JSON.stringify(pkg, null, 2) + '\n',
      fixedPackages,
    };
  } catch {
    return null;
  }
}
