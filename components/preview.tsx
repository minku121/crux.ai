'use client';

import { useEffect, useState, useCallback } from 'react';
import { RefreshCw, Maximize2, Minimize2, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ProjectFiles, detectProjectStack } from '@/lib/parse-artifact';

interface PreviewProps {
  files: ProjectFiles;
}

function buildStaticHtmlPreview(files: ProjectFiles): string | null {
  const stack = detectProjectStack(files);
  const htmlEntry = files['index.html'] || files['public/index.html'];

  if (stack === 'node') {
    if (files['public/index.html']) {
      let html = files['public/index.html'].content;
      const cssContent = Object.entries(files)
        .filter(([p]) => p.startsWith('public/') && p.endsWith('.css'))
        .map(([, f]) => f.content)
        .join('\n');
      if (cssContent && html.includes('</head>')) {
        html = html.replace('</head>', `<style>${cssContent}</style></head>`);
      }
      return html;
    }

    return `<!DOCTYPE html>
<html lang="en">
  <head><meta charset="UTF-8" /></head>
  <body style="margin:0;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#09090b;color:#e4e4e7;">
    <div style="text-align:center;max-width:420px;padding:24px;border:1px solid #27272a;border-radius:12px;background:#18181b;">
      <h2 style="margin:0 0 8px;font-size:18px;">Node.js Project</h2>
      <p style="margin:0;font-size:13px;color:#a1a1aa;line-height:1.5;">
        Backend Node.js / Express code executes inside <strong>WebContainer</strong>. Switch to the <strong>WebContainer</strong> tab above and click <strong>Run</strong> to start the server and view output in the Terminal.
      </p>
    </div>
  </body>
</html>`;
  }

  // Only treat as pure HTML/CSS/JS if stack is 'html' (not React/Next.js)
  if (stack === 'html' && htmlEntry) {
    let html = htmlEntry.content;

    // Inline local CSS links & collect remaining CSS
    const inlinedCssPaths = new Set<string>();
    html = html.replace(/<link[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*\/?>/gi, (full, href) => {
      const cleanPath = href.replace(/^\.?\//, '');
      if (files[cleanPath]) {
        inlinedCssPaths.add(cleanPath);
        return `<style>\n${files[cleanPath].content}\n</style>`;
      }
      return full;
    });

    const remainingCss = Object.entries(files)
      .filter(([path]) => path.endsWith('.css') && !inlinedCssPaths.has(path))
      .map(([, f]) => f.content)
      .join('\n');

    if (remainingCss) {
      if (html.includes('</head>')) {
        html = html.replace('</head>', `<style>\n${remainingCss}\n</style></head>`);
      } else {
        html = `<style>\n${remainingCss}\n</style>` + html;
      }
    }

    // Inline local script tags & collect remaining JS
    const inlinedJsPaths = new Set<string>();
    html = html.replace(/<script[^>]*src=["']([^"']+)["'][^>]*><\/script>/gi, (full, src) => {
      if (/^https?:\/\//i.test(src)) return full;
      const cleanPath = src.replace(/^\.?\//, '');
      if (files[cleanPath]) {
        inlinedJsPaths.add(cleanPath);
        return `<script>\n${files[cleanPath].content}\n</script>`;
      }
      return full;
    });

    const remainingJs = Object.entries(files)
      .filter(
        ([path]) =>
          (path.endsWith('.js') || path.endsWith('.mjs')) &&
          !inlinedJsPaths.has(path) &&
          !path.endsWith('.config.js')
      )
      .map(([, f]) => f.content)
      .join('\n');

    if (remainingJs) {
      if (html.includes('</body>')) {
        html = html.replace('</body>', `<script>\n${remainingJs}\n</script></body>`);
      } else {
        html += `<script>\n${remainingJs}\n</script>`;
      }
    }

    return html;
  }

  return null;
}

function buildReactRuntimePreview(files: ProjectFiles): string {
  const cssContent = Object.entries(files)
    .filter(([path]) => path.endsWith('.css'))
    .map(([, f]) =>
      f.content
        .replace(/@tailwind\s+[^;]+;/g, '')
        .replace(/@import\s+["']tailwindcss[^"']*["'];?/g, '')
    )
    .join('\n');

  const sourceFiles: Record<string, string> = {};
  for (const [path, file] of Object.entries(files)) {
    if (
      /\.(tsx|ts|jsx|js)$/.test(path) &&
      !path.endsWith('.d.ts') &&
      !path.endsWith('.config.ts') &&
      !path.endsWith('.config.js') &&
      !path.endsWith('.config.mjs') &&
      !path.endsWith('eslint.config.js')
    ) {
      sourceFiles[path] = file.content;
    }
  }

  const entryCandidates = ['src/main.tsx', 'src/main.jsx', 'src/index.tsx', 'src/index.jsx'];
  const appCandidates = [
    'src/App.tsx',
    'src/App.jsx',
    'App.tsx',
    'App.jsx',
    'app/page.tsx',
    'src/app/page.tsx',
    'pages/index.tsx',
  ];

  const entryFile = entryCandidates.find((p) => sourceFiles[p]) || null;
  const appFile = appCandidates.find((p) => sourceFiles[p]) || Object.keys(sourceFiles)[0] || null;

  if (!appFile && !entryFile) {
    return `<!DOCTYPE html>
<html lang="en">
  <head><meta charset="UTF-8" /></head>
  <body style="margin:0;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#0f172a;color:#e2e8f0;">
    <div style="text-align:center;max-width:380px;padding:24px;">
      <h2 style="margin:0 0 8px;font-size:18px;">No Previewable Files Yet</h2>
      <p style="margin:0;font-size:14px;color:#94a3b8;">Ask the AI Assistant to generate an app or create an <code>index.html</code> / <code>src/App.tsx</code> file.</p>
    </div>
  </body>
</html>`;
  }

  let extraImports: string[] = [];
  const builtinPkgs = new Set([
    'react',
    'react-dom',
    'react-dom/client',
    'react/jsx-runtime',
    'lucide-react',
    'next/link',
    'next/image',
    'next/navigation',
    'next/head',
  ]);
  const importRegex = /(?:import\s+(?:[\s\S]*?from\s+)?|require\s*\(\s*)["']([^"'.][^"']*)["']/g;
  for (const content of Object.values(sourceFiles)) {
    let m: RegExpExecArray | null;
    while ((m = importRegex.exec(content)) !== null) {
      const pkg = m[1];
      if (!builtinPkgs.has(pkg) && !pkg.startsWith('@/')) {
        extraImports.push(pkg);
      }
    }
  }
  extraImports = Array.from(new Set(extraImports));

  const htmlShell = files['index.html']?.content || '';
  const titleMatch = htmlShell.match(/<title>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1] || 'Crux.ai Live Preview';

  const serializedFiles = JSON.stringify(sourceFiles).replace(/<\/script>/gi, '<\\/script>');
  const serializedExtraImports = JSON.stringify(extraImports);
  const targetEntry = JSON.stringify(entryFile || '');
  const targetApp = JSON.stringify(appFile || '');

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${title.replace(/</g, '&lt;')}</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <script src="https://unpkg.com/@babel/standalone/babel.min.js"></script>
    <style>
      ${cssContent}
      body { margin: 0; }
      #__preview_error__ {
        display: none;
        position: fixed;
        inset: 0;
        background: rgba(15, 23, 42, 0.96);
        color: #fecaca;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        padding: 24px;
        overflow: auto;
        z-index: 99999;
      }
      #__preview_error__ pre {
        white-space: pre-wrap;
        word-break: break-word;
        background: rgba(239, 68, 68, 0.12);
        border: 1px solid rgba(239, 68, 68, 0.35);
        border-radius: 8px;
        padding: 16px;
        font-size: 13px;
        line-height: 1.5;
      }
    </style>
  </head>
  <body>
    <div id="root"></div>
    <div id="__preview_error__">
      <h3 style="margin:0 0 12px;color:#f87171;font-size:16px;">Preview Runtime Error</h3>
      <pre id="__preview_error_msg__"></pre>
    </div>
    <script type="module">
      const showError = (err) => {
        const box = document.getElementById('__preview_error__');
        const msg = document.getElementById('__preview_error_msg__');
        if (box && msg) {
          box.style.display = 'block';
          msg.textContent = err instanceof Error ? (err.stack || err.message) : String(err);
        }
        console.error(err);
      };

      window.addEventListener('error', (e) => showError(e.error || e.message));
      window.addEventListener('unhandledrejection', (e) => showError(e.reason));

      try {
        const ReactMod = await import('https://esm.sh/react@18.3.1');
        const ReactDOMClient = await import('https://esm.sh/react-dom@18.3.1/client?deps=react@18.3.1');
        const ReactJSXRuntime = await import('https://esm.sh/react@18.3.1/jsx-runtime');
        const LucideReact = await import('https://esm.sh/lucide-react@0.454.0?deps=react@18.3.1');

        const React = ReactMod.default || ReactMod;
        window.React = React;

        // Lightweight Next.js browser shims so Next.js pages render in Instant Preview
        const NextLink = ({ href, children, ...rest }) =>
          React.createElement('a', { href: typeof href === 'string' ? href : '#', ...rest }, children);
        const NextImage = ({ src, alt, ...rest }) =>
          React.createElement('img', { src: typeof src === 'string' ? src : '', alt: alt || '', ...rest });

        const externalCache = {
          'react': Object.assign({}, ReactMod, { default: React }),
          'react-dom': ReactDOMClient,
          'react-dom/client': Object.assign({}, ReactDOMClient, { default: ReactDOMClient }),
          'react/jsx-runtime': ReactJSXRuntime,
          'lucide-react': LucideReact,
          'next/link': { default: NextLink },
          'next/image': { default: NextImage },
          'next/head': { default: ({ children }) => children || null },
          'next/navigation': {
            useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
            usePathname: () => '/',
            useSearchParams: () => new URLSearchParams(),
          },
        };

        const extraPkgs = ${serializedExtraImports};
        await Promise.all(
          extraPkgs.map(async (pkg) => {
            try {
              const mod = await import('https://esm.sh/' + pkg + '?deps=react@18.3.1,react-dom@18.3.1');
              externalCache[pkg] = mod;
            } catch (err) {
              console.warn('Could not load external package:', pkg, err);
            }
          })
        );

        const files = ${serializedFiles};
        const moduleCache = {};

        function resolveFilePath(fromPath, request) {
          let candidate = request;
          if (request.startsWith('@/')) {
            const stripped = request.slice(2);
            candidate = Object.keys(files).some((k) => k.startsWith('src/')) ? 'src/' + stripped : stripped;
          } else if (request.startsWith('.')) {
            const baseParts = fromPath.split('/').slice(0, -1);
            for (const part of request.split('/')) {
              if (part === '.' || part === '') continue;
              if (part === '..') baseParts.pop();
              else baseParts.push(part);
            }
            candidate = baseParts.join('/');
          }

          const tries = [
            candidate,
            candidate + '.tsx',
            candidate + '.ts',
            candidate + '.jsx',
            candidate + '.js',
            candidate + '/index.tsx',
            candidate + '/index.ts',
            candidate + '/index.jsx',
            candidate + '/index.js',
          ];

          for (const t of tries) {
            if (Object.prototype.hasOwnProperty.call(files, t)) return t;
          }
          return null;
        }

        function loadModule(filePath) {
          if (moduleCache[filePath]) return moduleCache[filePath].exports;

          const source = files[filePath];
          if (typeof source !== 'string') {
            throw new Error('Module not found: ' + filePath);
          }

          const module = { exports: {} };
          moduleCache[filePath] = module;

          const cleanedSource = source.replace(/^(['"])use client\\1;?/m, '');

          const transformed = window.Babel.transform(cleanedSource, {
            filename: filePath,
            presets: [
              ['react', { runtime: 'classic' }],
              ['typescript', { isTSX: filePath.endsWith('x') || filePath.endsWith('.js'), allExtensions: true }],
            ],
            plugins: ['transform-modules-commonjs'],
          }).code;

          const localRequire = (req) => {
            if (req.endsWith('.css') || req.endsWith('.scss') || req.endsWith('.svg') || req.endsWith('.png')) {
              return {};
            }
            if (externalCache[req]) return externalCache[req];
            const resolved = resolveFilePath(filePath, req);
            if (resolved) return loadModule(resolved);
            throw new Error('Cannot resolve import "' + req + '" from "' + filePath + '"');
          };

          const fn = new Function('require', 'module', 'exports', 'React', transformed);
          fn(localRequire, module, module.exports, React);
          return module.exports;
        }

        const entry = ${targetEntry};
        const app = ${targetApp};

        if (entry && files[entry]) {
          loadModule(entry);
        } else if (app && files[app]) {
          const appExports = loadModule(app);
          const AppComponent = appExports.default || appExports.App || Object.values(appExports)[0];
          const rootEl = document.getElementById('root');
          if (rootEl && AppComponent) {
            ReactDOMClient.createRoot(rootEl).render(React.createElement(AppComponent));
          }
        }
      } catch (err) {
        showError(err);
      }
    </script>
  </body>
</html>`;
}

export function Preview({ files }: PreviewProps) {
  const [previewContent, setPreviewContent] = useState('');
  const [renderKey, setRenderKey] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const generatePreview = useCallback(() => {
    setIsLoading(true);
    const staticHtml = buildStaticHtmlPreview(files);
    const html = staticHtml ?? buildReactRuntimePreview(files);
    setPreviewContent(html);
    setRenderKey((k) => k + 1);
    setTimeout(() => setIsLoading(false), 200);
  }, [files]);

  useEffect(() => {
    const timer = setTimeout(() => {
      generatePreview();
    }, 250);
    return () => clearTimeout(timer);
  }, [generatePreview]);

  const openInNewTab = () => {
    if (!previewContent) return;
    const blob = new Blob([previewContent], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <div
      className={
        isFullscreen ? 'fixed inset-0 z-50 bg-background flex flex-col' : 'h-full flex flex-col bg-background/20'
      }
    >
      <div className="h-9 border-b border-border/50 flex items-center justify-between px-3 bg-background/40 shrink-0">
        <div className="flex items-center gap-2">
          <span className="inline-block w-2 h-2 rounded-full bg-green-500" />
          <span className="text-xs font-medium">Instant Browser Preview</span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0"
            onClick={generatePreview}
            disabled={isLoading}
            title="Refresh preview"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0"
            onClick={openInNewTab}
            title="Open preview in new tab"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0"
            onClick={() => setIsFullscreen((prev) => !prev)}
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen preview'}
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </div>

      <div className="flex-1 bg-white overflow-hidden">
        {previewContent ? (
          <iframe
            key={renderKey}
            srcDoc={previewContent}
            className="w-full h-full border-0"
            sandbox="allow-scripts allow-forms allow-modals allow-popups"
            title="Crux.ai Live Preview"
          />
        ) : (
          <div className="h-full flex items-center justify-center text-muted-foreground">
            <RefreshCw className="h-6 w-6 animate-spin opacity-50" />
          </div>
        )}
      </div>
    </div>
  );
}
