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

export interface RunContainerOptions {
  files: ProjectFiles;
  shellCommands?: string[];
  shellBatchId?: number;
  aiBatchId?: number;
  forceRestart?: boolean;
  forceInstall?: boolean;
  onFileChange?: (path: string, content: string) => void;
}

type StateListener = (state: WebContainerRuntimeState) => void;

interface SingleContainerStore {
  bootPromise: Promise<WebContainer> | null;
  instance: WebContainer | null;
  listenersBound: boolean;
  activeProcess: WebContainerProcess | null;
  isBusy: boolean;
  opQueue: Promise<void>;
  pendingRunOpts: RunContainerOptions | null;
  installedDepsSig: string | null;
  lastHandledShellBatchId: number;
  lastHandledAiBatchId: number;
  lastSyncedFiles: ProjectFiles;
  activeAppType: AppType;
  pendingServerRestart: boolean;
  pendingPreviewReload: boolean;
  listeners: Set<StateListener>;
  runtimeState: WebContainerRuntimeState;
}

const GLOBAL_STORE_KEY = '__crux_single_webcontainer_v2__';

function getStore(): SingleContainerStore {
  const g = globalThis as typeof globalThis & { [GLOBAL_STORE_KEY]?: SingleContainerStore };
  if (!g[GLOBAL_STORE_KEY]) {
    g[GLOBAL_STORE_KEY] = {
      bootPromise: null,
      instance: null,
      listenersBound: false,
      activeProcess: null,
      isBusy: false,
      opQueue: Promise.resolve(),
      pendingRunOpts: null,
      installedDepsSig: null,
      lastHandledShellBatchId: 0,
      lastHandledAiBatchId: 0,
      lastSyncedFiles: {},
      activeAppType: null,
      pendingServerRestart: false,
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

function enqueueOp<T>(fn: () => Promise<T>): Promise<T> {
  const store = getStore();
  const next = store.opQueue.then(fn, fn);
  store.opQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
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
    logs: [...store.runtimeState.logs.slice(-119), formatted],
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

export function bumpWebContainerReload(): void {
  const store = getStore();
  setRuntimeState({ reloadToken: store.runtimeState.reloadToken + 1 });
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

export function registerExternalServerProcess(proc: WebContainerProcess | null) {
  const store = getStore();
  store.activeProcess = proc;
}

function bindContainerListeners(wc: WebContainer) {
  const store = getStore();
  if (store.listenersBound) return;
  store.listenersBound = true;

  wc.on('server-ready', (_port, serverUrl) => {
    const finalUrl = serverUrl.startsWith('http') ? serverUrl : `http://${serverUrl}`;
    const s = getStore();
    setRuntimeState({
      url: finalUrl,
      status: 'running',
      error: null,
      reloadToken: s.runtimeState.reloadToken + 1,
    });
    appendRuntimeLog(`Server ready at ${finalUrl}`);
  });

  wc.on('error', (err) => {
    setRuntimeState({ status: 'error', error: err.message });
    appendRuntimeLog(`Container error: ${err.message}`);
  });
}

export async function getSharedWebContainer(): Promise<WebContainer> {
  const store = getStore();

  if (store.instance) {
    bindContainerListeners(store.instance);
    return store.instance;
  }

  const staticInstance = (WebContainer as unknown as { _instance?: WebContainer | null })._instance;
  if (staticInstance) {
    store.instance = staticInstance;
    bindContainerListeners(staticInstance);
    return staticInstance;
  }

  if (typeof window !== 'undefined' && !window.crossOriginIsolated) {
    throw new Error(
      'Cross-origin isolation is disabled (window.crossOriginIsolated = false). Ensure COOP/COEP headers are active and open via localhost or HTTPS.'
    );
  }

  if (!store.bootPromise) {
    store.bootPromise = WebContainer.boot({ coep: 'require-corp' })
      .then((wc) => {
        store.instance = wc;
        bindContainerListeners(wc);
        return wc;
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        const recovered = (WebContainer as unknown as { _instance?: WebContainer | null })._instance;
        if (msg.includes('single WebContainer instance') && recovered) {
          store.instance = recovered;
          bindContainerListeners(recovered);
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

export function prepareWebContainerFiles(rawFiles: ProjectFiles): ProjectFiles {
  const files: ProjectFiles = { ...rawFiles };
  const pkgFile = files['package.json'];
  if (!pkgFile) return files;

  let pkg: Record<string, any> | null = null;
  try {
    pkg = JSON.parse(pkgFile.content);
  } catch {
    return files;
  }
  if (!pkg || typeof pkg !== 'object') return files;

  const deps = (pkg.dependencies || {}) as Record<string, string>;
  const devDeps = (pkg.devDependencies || {}) as Record<string, string>;
  const hasTwV4Plugin = Boolean(
    devDeps['@tailwindcss/vite'] ||
      deps['@tailwindcss/vite'] ||
      devDeps['@tailwindcss/postcss'] ||
      deps['@tailwindcss/postcss']
  );

  const cssEntries = Object.entries(files).filter(
    ([p]) => p.endsWith('.css') && !p.includes('node_modules/')
  );
  let usesTwV3 = cssEntries.some(([, f]) =>
    /@tailwind\s+(base|components|utilities)\b/.test(f.content)
  );
  const usesTwV4 = cssEntries.some(([, f]) =>
    /@import\s+["']tailwindcss["']/.test(f.content)
  );

  const tailwindSpec = (devDeps.tailwindcss || deps.tailwindcss || '').trim();
  const isDeclaredV3 = /^\^?3\./.test(tailwindSpec);

  // Align Tailwind v4 CSS import if project declares Tailwind v3 (or no v4 plugin)
  if (usesTwV4 && (isDeclaredV3 || (!hasTwV4Plugin && !tailwindSpec))) {
    for (const [cssPath, cssFile] of cssEntries) {
      if (/@import\s+["']tailwindcss["']/.test(cssFile.content)) {
        files[cssPath] = {
          ...cssFile,
          content: cssFile.content.replace(
            /@import\s+["']tailwindcss["'];?/g,
            '@tailwind base;\n@tailwind components;\n@tailwind utilities;'
          ),
        };
        usesTwV3 = true;
      }
    }
  }

  // Synthesize missing PostCSS + Tailwind config and align package versions when using Tailwind v3
  if (usesTwV3 && !hasTwV4Plugin) {
    const isEsm = pkg.type === 'module';
    const hasPostcss = ['postcss.config.js', 'postcss.config.cjs', 'postcss.config.mjs', 'postcss.config.ts'].some(
      (p) => Boolean(files[p])
    );
    const hasTailwind = [
      'tailwind.config.js',
      'tailwind.config.cjs',
      'tailwind.config.mjs',
      'tailwind.config.ts',
    ].some((p) => Boolean(files[p]));

    if (!hasPostcss) {
      files['postcss.config.js'] = {
        content: isEsm
          ? `export default {\n  plugins: {\n    tailwindcss: {},\n    autoprefixer: {},\n  },\n};\n`
          : `module.exports = {\n  plugins: {\n    tailwindcss: {},\n    autoprefixer: {},\n  },\n};\n`,
        language: 'javascript',
      };
    }

    if (!hasTailwind) {
      files['tailwind.config.js'] = {
        content: isEsm
          ? `/** @type {import('tailwindcss').Config} */\nexport default {\n  content: [\n    './index.html',\n    './src/**/*.{js,ts,jsx,tsx}',\n    './app/**/*.{js,ts,jsx,tsx}',\n    './pages/**/*.{js,ts,jsx,tsx}',\n    './components/**/*.{js,ts,jsx,tsx}',\n  ],\n  theme: { extend: {} },\n  plugins: [],\n};\n`
          : `/** @type {import('tailwindcss').Config} */\nmodule.exports = {\n  content: [\n    './index.html',\n    './src/**/*.{js,ts,jsx,tsx}',\n    './app/**/*.{js,ts,jsx,tsx}',\n    './pages/**/*.{js,ts,jsx,tsx}',\n    './components/**/*.{js,ts,jsx,tsx}',\n  ],\n  theme: { extend: {} },\n  plugins: [],\n};\n`,
        language: 'javascript',
      };
    }

    let pkgUpdated = false;
    const nextDevDeps = { ...devDeps };
    if (!tailwindSpec || /^\^?4\./.test(tailwindSpec) || tailwindSpec === 'latest' || tailwindSpec === '*') {
      if (deps.tailwindcss) {
        pkg.dependencies = { ...deps, tailwindcss: '^3.4.14' };
      } else {
        nextDevDeps.tailwindcss = '^3.4.14';
      }
      pkgUpdated = true;
    }
    if (!deps.postcss && !nextDevDeps.postcss) {
      nextDevDeps.postcss = '^8.4.47';
      pkgUpdated = true;
    }
    if (!deps.autoprefixer && !nextDevDeps.autoprefixer) {
      nextDevDeps.autoprefixer = '^10.4.20';
      pkgUpdated = true;
    }
    if (pkgUpdated) {
      pkg.devDependencies = nextDevDeps;
      files['package.json'] = {
        ...pkgFile,
        content: JSON.stringify(pkg, null, 2) + '\n',
      };
    }
  }

  // Ensure CSS entry is imported so Vite/Next bundles styles inside WebContainer
  const hasCssImport = Object.entries(files).some(
    ([p, f]) => /\.(tsx|ts|jsx|js)$/.test(p) && /['"][^'"]*\.css['"]/.test(f.content)
  );
  if (!hasCssImport) {
    const mainEntry = ['src/main.tsx', 'src/main.jsx'].find((p) => Boolean(files[p]));
    if (mainEntry && files['src/index.css']) {
      files[mainEntry] = {
        ...files[mainEntry],
        content: `import './index.css';\n${files[mainEntry].content}`,
      };
    } else if (files['app/layout.tsx'] && files['app/globals.css']) {
      files['app/layout.tsx'] = {
        ...files['app/layout.tsx'],
        content: `import './globals.css';\n${files['app/layout.tsx'].content}`,
      };
    } else if (files['src/app/layout.tsx'] && files['src/app/globals.css']) {
      files['src/app/layout.tsx'] = {
        ...files['src/app/layout.tsx'],
        content: `import './globals.css';\n${files['src/app/layout.tsx'].content}`,
      };
    }
  }

  return files;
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

async function applyPreparedFilesToFs(
  wc: WebContainer,
  preparedFiles: ProjectFiles
): Promise<{
  changedPaths: string[];
  deletedPaths: string[];
  requiresRestart: boolean;
}> {
  const store = getStore();
  const changedPaths: string[] = [];
  const deletedPaths: string[] = [];

  if (Object.keys(store.lastSyncedFiles).length === 0) {
    const tree = convertFilesToTree(preparedFiles);
    if (Object.keys(tree).length > 0) {
      await wc.mount(tree);
    }
    for (const [path, file] of Object.entries(preparedFiles)) {
      if (!path.includes('node_modules/') && !path.endsWith('/.folder') && !path.startsWith('__')) {
        changedPaths.push(path);
      }
      void file;
    }
    store.lastSyncedFiles = preparedFiles;
    return { changedPaths, deletedPaths, requiresRestart: false };
  }

  for (const oldPath of Object.keys(store.lastSyncedFiles)) {
    if (oldPath.includes('node_modules/') || oldPath.endsWith('/.folder') || oldPath.startsWith('__')) continue;
    if (!preparedFiles[oldPath]) {
      try {
        await wc.fs.rm(oldPath, { force: true });
        deletedPaths.push(oldPath);
      } catch {
        // Ignore missing path
      }
    }
  }

  for (const [path, file] of Object.entries(preparedFiles)) {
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

  store.lastSyncedFiles = preparedFiles;

  const effectiveType = store.activeAppType || detectAppType(preparedFiles);
  const touched = [...changedPaths, ...deletedPaths];
  const backendChanged =
    effectiveType === 'node' &&
    touched.some((p) => /\.(js|mjs|cjs|ts)$/.test(p) && !p.startsWith('public/'));
  const configChanged = touched.some((p) =>
    /^(?:vite\.config|next\.config|tailwind\.config|postcss\.config|\.env|tsconfig)/.test(p)
  );

  if (backendChanged || configChanged) {
    store.pendingServerRestart = true;
  }
  if (touched.length > 0) {
    store.pendingPreviewReload = true;
  }

  return {
    changedPaths,
    deletedPaths,
    requiresRestart: backendChanged || configChanged || store.pendingServerRestart,
  };
}

export async function syncFilesToWebContainer(_wc: WebContainer, filesObj: ProjectFiles): Promise<void> {
  return enqueueOp(async () => {
    const store = getStore();
    const wc = store.instance || (await getSharedWebContainer());
    const preparedFiles = prepareWebContainerFiles(filesObj);
    const { changedPaths, deletedPaths } = await applyPreparedFilesToFs(wc, preparedFiles);
    const effectiveType = store.activeAppType || detectAppType(preparedFiles);

    if (effectiveType === 'html' && store.runtimeState.url && (changedPaths.length > 0 || deletedPaths.length > 0)) {
      bumpWebContainerReload();
    }
  });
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
    // Ignore already exited
  }
}

export async function stopWebContainerServer(): Promise<void> {
  return enqueueOp(async () => {
    await killActiveServerProcess();
    setRuntimeState({ status: 'idle', url: null });
  });
}

export async function resetWebContainerSession(): Promise<void> {
  return enqueueOp(async () => {
    const store = getStore();
    store.pendingRunOpts = null;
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

    store.installedDepsSig = null;
    store.lastHandledShellBatchId = 0;
    store.lastHandledAiBatchId = 0;
    store.lastSyncedFiles = {};
    store.activeAppType = null;
    store.pendingServerRestart = false;
    store.pendingPreviewReload = false;
    setRuntimeState({ status: 'idle', url: null, appType: null, error: null, reloadToken: 0 });
  });
}

async function runNpmInstallWithRecovery(
  wc: WebContainer,
  initialPkgContent: string,
  extraArgs: string[] = [],
  onFileChange?: (path: string, content: string) => void
): Promise<string> {
  let currentPkg = initialPkgContent;

  for (let attempt = 0; attempt < 4; attempt++) {
    let outputBuf = '';
    const args = ['install', ...extraArgs.filter((a) => a !== '--yes' && a !== '-y')];
    if (!args.includes('--no-fund')) args.push('--no-fund');
    if (!args.includes('--no-audit')) args.push('--no-audit');
    if (!args.includes('--no-progress')) args.push('--no-progress');
    if (!args.includes('--loglevel=error')) args.push('--loglevel=error');

    const proc = await wc.spawn('npm', args);
    const pipe = proc.output.pipeTo(
      new WritableStream({
        write(chunk) {
          outputBuf += stripAnsi(chunk);
          appendRuntimeLog(chunk);
        },
      })
    );

    const exitCode = await proc.exit;
    await pipe.catch(() => {});

    if (exitCode === 0) {
      try {
        const updatedPkg = await wc.fs.readFile('package.json', 'utf-8');
        if (updatedPkg && updatedPkg !== currentPkg) {
          currentPkg = updatedPkg;
          onFileChange?.('package.json', updatedPkg);
        }
      } catch {
        // ignore
      }
      return currentPkg;
    }

    if (outputBuf.includes('ETARGET') || outputBuf.includes('No matching version found')) {
      const fixed = fixPackageJsonForETarget(currentPkg, outputBuf);
      if (fixed) {
        currentPkg = fixed.updatedContent;
        await wc.fs.writeFile('package.json', currentPkg);
        onFileChange?.('package.json', currentPkg);
        const list = fixed.fixedPackages.map((p) => `${p.name} (${p.from} -> ${p.to})`).join(', ');
        appendRuntimeLog(`Fixed invalid npm version(s): ${list}. Retrying install...`);
        continue;
      }
    }

    throw new Error(`npm ${args.join(' ')} failed with exit code ${exitCode}`);
  }

  throw new Error('npm install failed after automatic version recovery attempts.');
}

function buildCommandPlan(
  projectFiles: ProjectFiles,
  detected: AppType,
  shellCommands: string[],
  forceInstall: boolean
): { plan: string[][]; hasCustomNonServerCommands: boolean } {
  const store = getStore();
  const parsedCmds: string[][] = [];

  for (const rawLine of shellCommands) {
    for (const seg of rawLine.split('&&')) {
      const args = splitCommandArgs(seg);
      if (args.length > 0) parsedCmds.push(args);
    }
  }

  const depsSig = getDependencySignature(projectFiles);
  const hasPkg = Boolean(projectFiles['package.json']);
  let hasDeps = false;
  if (hasPkg) {
    try {
      const parsed = JSON.parse(projectFiles['package.json'].content);
      hasDeps =
        Object.keys(parsed.dependencies || {}).length > 0 ||
        Object.keys(parsed.devDependencies || {}).length > 0;
    } catch {
      hasDeps = true;
    }
  }

  const needsInstall = forceInstall || (hasPkg && hasDeps && store.installedDepsSig !== depsSig);

  if (parsedCmds.length > 0) {
    const plan: string[][] = [];
    const hasExplicitInstall = parsedCmds.some((c) => c[0] === 'npm' && (c[1] === 'install' || c[1] === 'i'));

    if (needsInstall && !hasExplicitInstall) {
      plan.push(['npm', 'install']);
    }

    let hasCustomNonServerCommands = false;
    for (const cmd of parsedCmds) {
      const isBareInstall = cmd[0] === 'npm' && (cmd[1] === 'install' || cmd[1] === 'i') && cmd.length === 2;
      if (isBareInstall && !needsInstall) continue;

      if (!isBareInstall && !isServerCommand(cmd)) {
        hasCustomNonServerCommands = true;
      }

      if (detected === 'vite' && cmd[0] === 'npm' && cmd[1] === 'run' && cmd[2] === 'dev' && !cmd.includes('--host')) {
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
          "const http=require('http'),fs=require('fs'),path=require('path');const mime={'.html':'text/html','.css':'text/css','.js':'application/javascript','.mjs':'application/javascript','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp'};http.createServer((req,res)=>{let p=path.join(process.cwd(),req.url==='/'?'index.html':req.url.split('?')[0]);if(!fs.existsSync(p)||fs.statSync(p).isDirectory())p=path.join(process.cwd(),'index.html');res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type',mime[path.extname(p)]||'text/plain');fs.createReadStream(p).pipe(res);}).listen(4173,()=>console.log('Static server running on 4173'));",
        ],
      ],
      hasCustomNonServerCommands: false,
    };
  }

  const plan: string[][] = [];
  if (needsInstall) plan.push(['npm', 'install']);
  if (detected === 'vite') plan.push(['npm', 'run', 'dev', '--', '--host']);
  else if (detected === 'next') plan.push(['npm', 'run', 'dev']);
  else if (detected === 'node') {
    const pkg = hasPkg ? JSON.parse(projectFiles['package.json'].content) : null;
    if (pkg?.scripts?.dev) plan.push(['npm', 'run', 'dev']);
    else if (pkg?.scripts?.start) plan.push(['npm', 'start']);
    else plan.push(['node', pkg?.main || (projectFiles['server.js'] ? 'server.js' : 'index.js')]);
  }

  return { plan, hasCustomNonServerCommands: false };
}

export async function ensureWebContainerRunning(opts: RunContainerOptions): Promise<void> {
  const store = getStore();
  if (Object.keys(opts.files).length === 0) return;

  if (store.isBusy) {
    const prev = store.pendingRunOpts;
    store.pendingRunOpts = {
      ...opts,
      shellBatchId: Math.max(prev?.shellBatchId || 0, opts.shellBatchId || 0),
      aiBatchId: Math.max(prev?.aiBatchId || 0, opts.aiBatchId || 0),
      forceRestart: Boolean(prev?.forceRestart || opts.forceRestart),
      forceInstall: Boolean(prev?.forceInstall || opts.forceInstall),
    };
    return;
  }

  store.isBusy = true;

  try {
    await enqueueOp(async () => {
      const {
        files,
        shellCommands = [],
        shellBatchId = 0,
        aiBatchId = 0,
        forceRestart = false,
        forceInstall = false,
        onFileChange,
      } = opts;

      const preparedFiles = prepareWebContainerFiles(files);
      const detected = detectAppType(preparedFiles);
      const depsSig = getDependencySignature(preparedFiles);
      const depsChanged = store.installedDepsSig !== null && store.installedDepsSig !== depsSig;
      const stackChanged = store.activeAppType !== null && detected !== store.activeAppType;
      const hasNewShellBatch = shellBatchId > store.lastHandledShellBatchId && shellCommands.length > 0;
      const hasNewAiBatch = aiBatchId > store.lastHandledAiBatchId;
      const isServerAlive = Boolean(
        (store.activeProcess || store.runtimeState.url) &&
          (store.runtimeState.status === 'running' || Boolean(store.runtimeState.url))
      );

      if (isServerAlive && !forceRestart && !forceInstall && !depsChanged && !stackChanged) {
        const wc = store.instance || (await getSharedWebContainer());
        const { changedPaths, deletedPaths, requiresRestart } = await applyPreparedFilesToFs(wc, preparedFiles);
        const { hasCustomNonServerCommands } = buildCommandPlan(preparedFiles, detected, shellCommands, false);

        if (!requiresRestart && !(hasNewShellBatch && hasCustomNonServerCommands)) {
          store.lastHandledShellBatchId = Math.max(store.lastHandledShellBatchId, shellBatchId);
          store.lastHandledAiBatchId = Math.max(store.lastHandledAiBatchId, aiBatchId);

          const hasDelta = changedPaths.length > 0 || deletedPaths.length > 0;
          if (hasDelta) {
            appendRuntimeLog(`Synced ${changedPaths.length + deletedPaths.length} file change(s) to container.`);
          }

          if (
            store.runtimeState.url &&
            ((detected === 'html' && (hasDelta || store.pendingPreviewReload)) ||
              hasNewShellBatch ||
              (hasNewAiBatch && (hasDelta || store.pendingPreviewReload)))
          ) {
            store.pendingPreviewReload = false;
            await new Promise((r) => setTimeout(r, 320));
            bumpWebContainerReload();
          } else if (!hasDelta) {
            store.pendingPreviewReload = false;
          }
          return;
        }
      }

      store.pendingServerRestart = false;
      store.pendingPreviewReload = false;

      try {
        await killActiveServerProcess();
        setRuntimeState({ status: 'booting', error: null, url: null, appType: detected, logs: [] });
        appendRuntimeLog('Booting WebContainer runtime...');

        const wc = await getSharedWebContainer();

        if (!detected) {
          throw new Error('No runnable Vite, Next.js, Node.js, or HTML entry found in workspace.');
        }
        store.activeAppType = detected;

        await applyPreparedFilesToFs(wc, preparedFiles);
        store.pendingServerRestart = false;
        store.pendingPreviewReload = false;
        appendRuntimeLog(`Workspace mounted (${detected.toUpperCase()}).`);

        const { plan } = buildCommandPlan(preparedFiles, detected, shellCommands, forceInstall);
        if (plan.length === 0) {
          throw new Error('No startup command could be determined for this project.');
        }

        appendRuntimeLog(`Running: ${plan.map((c) => c.join(' ')).join(' -> ')}`);

        let effectivePkg = preparedFiles['package.json']?.content || '';
        const lastIdx = plan.length - 1;

        for (let i = 0; i < plan.length; i++) {
          const cmd = plan[i];
          const isFinalServer = i === lastIdx && isServerCommand(cmd);

          if (cmd[0] === 'npm' && (cmd[1] === 'install' || cmd[1] === 'i')) {
            setRuntimeState({ status: 'installing' });
            appendRuntimeLog(`$ ${cmd.join(' ')}`);
            effectivePkg = await runNpmInstallWithRecovery(wc, effectivePkg, cmd.slice(2), onFileChange);
            try {
              const parsed = JSON.parse(effectivePkg);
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
            store.lastHandledShellBatchId = Math.max(store.lastHandledShellBatchId, shellBatchId);
            store.lastHandledAiBatchId = Math.max(store.lastHandledAiBatchId, aiBatchId);
            appendRuntimeLog(`$ ${cmd.join(' ')}`);
            const devProc = await wc.spawn(cmd[0], cmd.slice(1), {
              env: { NODE_ENV: 'development' },
            });
            store.activeProcess = devProc;
            devProc.output.pipeTo(new WritableStream({ write: (d) => appendRuntimeLog(d) })).catch(() => {});
            void devProc.exit.then((exitCode) => {
              const s = getStore();
              if (s.activeProcess === devProc) {
                s.activeProcess = null;
                if (exitCode !== 0) {
                  const errMsg = `Server process "${cmd.join(' ')}" exited with code ${exitCode}`;
                  setRuntimeState({ status: 'error', error: errMsg });
                  appendRuntimeLog(`Error: ${errMsg}`);
                }
              }
            });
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

        store.lastHandledShellBatchId = Math.max(store.lastHandledShellBatchId, shellBatchId);
        store.lastHandledAiBatchId = Math.max(store.lastHandledAiBatchId, aiBatchId);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        setRuntimeState({ status: 'error', error: msg });
        appendRuntimeLog(`Error: ${msg}`);
      }
    });
  } finally {
    store.isBusy = false;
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
