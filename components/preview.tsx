'use client';

import { useEffect, useState, useCallback, type ReactNode } from 'react';
import { RefreshCw, Maximize2, Minimize2, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { transform } from 'sucrase';
import {
  ProjectFiles,
  detectProjectStack,
  isImageFile,
  toImageDataUrl,
} from '@/lib/parse-artifact';

function buildAssetFiles(files: ProjectFiles): {
  exactAssets: Record<string, string>;
  assetLookup: Record<string, string>;
} {
  const exactAssets: Record<string, string> = {};
  const assetLookup: Record<string, string> = {};
  const basenameCounts: Record<string, number> = {};

  for (const [path, file] of Object.entries(files)) {
    if (!isImageFile(path)) continue;
    const dataUrl = toImageDataUrl(path, file.content);
    exactAssets[path] = dataUrl;
    const base = path.split('/').pop() || path;
    basenameCounts[base] = (basenameCounts[base] || 0) + 1;
  }

  for (const [path, dataUrl] of Object.entries(exactAssets)) {
    const clean = path.replace(/^\/+/, '');
    const withoutPublic = clean.replace(/^public\//, '');
    assetLookup[clean] = dataUrl;
    assetLookup['/' + clean] = dataUrl;
    assetLookup['./' + clean] = dataUrl;
    assetLookup[withoutPublic] = dataUrl;
    assetLookup['/' + withoutPublic] = dataUrl;
    assetLookup['./' + withoutPublic] = dataUrl;

    const base = clean.split('/').pop() || clean;
    if (basenameCounts[base] === 1 && !assetLookup[base]) {
      assetLookup[base] = dataUrl;
    }
  }

  return { exactAssets, assetLookup };
}

function resolveAssetRef(rawRef: string, assetLookup: Record<string, string>): string | null {
  const trimmed = rawRef.trim();
  if (!trimmed || /^(?:https?:|data:|blob:|mailto:|tel:|#)/i.test(trimmed)) return null;
  const noQuery = trimmed.split(/[?#]/)[0];
  const candidates = [
    noQuery,
    noQuery.replace(/^\.\//, ''),
    noQuery.replace(/^\/+/, ''),
    'public/' + noQuery.replace(/^\/+/, '').replace(/^\.\//, ''),
  ];
  for (const candidate of candidates) {
    if (assetLookup[candidate]) return assetLookup[candidate];
  }
  const base = noQuery.split('/').pop();
  if (base && assetLookup[base]) return assetLookup[base];
  return null;
}

function rewriteCssAssetUrls(css: string, assetLookup: Record<string, string>): string {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote, ref) => {
    const resolved = resolveAssetRef(ref, assetLookup);
    return resolved ? `url(${quote || '"'}${resolved}${quote || '"'})` : full;
  });
}

function rewriteHtmlAssetRefs(html: string, assetLookup: Record<string, string>): string {
  let out = html.replace(
    /\b(src|href|poster)=(["'])([^"']+)\2/gi,
    (full, attr, quote, val) => {
      const resolved = resolveAssetRef(val, assetLookup);
      return resolved ? `${attr}=${quote}${resolved}${quote}` : full;
    }
  );
  out = rewriteCssAssetUrls(out, assetLookup);
  return out;
}

interface PreviewProps {
  files: ProjectFiles;
  headerLeft?: ReactNode;
  onRuntimeReport?: (report: { status: 'ok' | 'error'; error?: string; filePath?: string; updatedAt: number }) => void;
}

function buildLocalModuleImportMap(files: ProjectFiles, scopePrefix = ''): string {
  const imports: Record<string, string> = {};
  for (const [path, file] of Object.entries(files)) {
    if (!path.endsWith('.js') && !path.endsWith('.mjs')) continue;
    if (path.endsWith('.config.js') || path.endsWith('.config.mjs')) continue;
    if (scopePrefix && !path.startsWith(scopePrefix)) continue;

    const rel = scopePrefix ? path.slice(scopePrefix.length) : path;
    const dataUri = `data:text/javascript;charset=utf-8,${encodeURIComponent(file.content)}`;
    imports[rel] = dataUri;
    imports['./' + rel] = dataUri;
    imports['/' + rel] = dataUri;
  }
  if (Object.keys(imports).length === 0) return '';
  const serialized = JSON.stringify({ imports }).replace(/<\/script>/gi, '<\\/script>');
  return `<script type="importmap">${serialized}</script>`;
}

function inlineStaticAssetsIntoHtml(
  initialHtml: string,
  files: ProjectFiles,
  assetLookup: Record<string, string>,
  scopePrefix = ''
): string {
  let html = initialHtml;
  const resolveScopedFile = (rawRef: string): string | null => {
    const clean = rawRef.replace(/^\.?\//, '');
    if (scopePrefix) {
      if (files[scopePrefix + clean]) return scopePrefix + clean;
      if (files[clean]) return clean;
      return null;
    }
    return files[clean] ? clean : null;
  };

  const inlinedCssPaths = new Set<string>();
  html = html.replace(/<link\b([^>]*)>/gi, (full, attrs) => {
    if (!/\brel=["']stylesheet["']/i.test(attrs)) return full;
    const hrefMatch = attrs.match(/\bhref=["']([^"']+)["']/i);
    const href = hrefMatch?.[1];
    if (!href || /^(?:https?:|data:|blob:)/i.test(href)) return full;
    const matchedPath = resolveScopedFile(href);
    if (matchedPath) {
      inlinedCssPaths.add(matchedPath);
      return `<style>\n${rewriteCssAssetUrls(files[matchedPath].content, assetLookup)}\n</style>`;
    }
    return full;
  });

  const remainingCss = Object.entries(files)
    .filter(([path]) => (!scopePrefix || path.startsWith(scopePrefix)) && path.endsWith('.css') && !inlinedCssPaths.has(path))
    .map(([, f]) => rewriteCssAssetUrls(f.content, assetLookup))
    .join('\n');

  if (remainingCss) {
    if (html.includes('</head>')) {
      html = html.replace('</head>', `<style>\n${remainingCss}\n</style></head>`);
    } else {
      html = `<style>\n${remainingCss}\n</style>` + html;
    }
  }

  const importMapTag = buildLocalModuleImportMap(files, scopePrefix);
  if (importMapTag) {
    if (html.includes('<head>')) {
      html = html.replace('<head>', `<head>\n${importMapTag}`);
    } else if (html.includes('</head>')) {
      html = html.replace('</head>', `${importMapTag}</head>`);
    } else {
      html = `${importMapTag}\n${html}`;
    }
  }

  const inlinedJsPaths = new Set<string>();
  html = html.replace(/<script\b([^>]*)>\s*<\/script>/gi, (full, attrs) => {
    const srcMatch = attrs.match(/\bsrc=["']([^"']+)["']/i);
    const src = srcMatch?.[1];
    if (!src || /^(?:https?:|data:|blob:)/i.test(src)) return full;
    const matchedPath = resolveScopedFile(src);
    if (matchedPath) {
      inlinedJsPaths.add(matchedPath);
      const isModule = /\btype=["']module["']/i.test(attrs) || /\b(?:import|export)\s+/.test(files[matchedPath].content);
      return `<script${isModule ? ' type="module"' : ''}>\n${files[matchedPath].content}\n</script>`;
    }
    return full;
  });

  const remainingJsTags = Object.entries(files)
    .filter(
      ([path]) =>
        (!scopePrefix || path.startsWith(scopePrefix)) &&
        (path.endsWith('.js') || path.endsWith('.mjs')) &&
        !inlinedJsPaths.has(path) &&
        !path.endsWith('.config.js') &&
        !path.endsWith('.config.mjs')
    )
    .map(([, f]) => {
      const isModule = /\b(?:import|export)\s+/.test(f.content);
      return `<script${isModule ? ' type="module"' : ''}>\n${f.content}\n</script>`;
    })
    .join('\n');

  if (remainingJsTags) {
    if (html.includes('</body>')) {
      html = html.replace('</body>', `${remainingJsTags}</body>`);
    } else {
      html += remainingJsTags;
    }
  }

  return rewriteHtmlAssetRefs(html, assetLookup);
}

function buildStaticHtmlPreview(files: ProjectFiles): string | null {
  const stack = detectProjectStack(files);
  const htmlEntry = files['index.html'] || files['public/index.html'];
  const { assetLookup } = buildAssetFiles(files);

  if (stack === 'node') {
    if (files['public/index.html']) {
      return inlineStaticAssetsIntoHtml(files['public/index.html'].content, files, assetLookup, 'public/');
    }

    return `<!DOCTYPE html>
<html lang="en">
  <head><meta charset="UTF-8" /></head>
  <body style="margin:0;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#09090b;color:#e4e4e7;">
    <div style="text-align:center;max-width:420px;padding:24px;border:1px solid #27272a;border-radius:12px;background:#18181b;">
      <h2 style="margin:0 0 8px;font-size:18px;">Node.js Project</h2>
      <p style="margin:0;font-size:13px;color:#a1a1aa;line-height:1.5;">
        Backend Node.js / Express code executes inside <strong>WebContainer</strong>. Switch to the <strong>Container</strong> tab above or use the Terminal below to run your server.
      </p>
    </div>
  </body>
</html>`;
  }

  if (stack === 'html' && htmlEntry) {
    return inlineStaticAssetsIntoHtml(htmlEntry.content, files, assetLookup);
  }

  return null;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildReactRuntimePreview(
  files: ProjectFiles,
  previewId = 0
): { html: string; compileError?: { filePath: string; error: string } } {
  const { exactAssets, assetLookup } = buildAssetFiles(files);

  const cssContent = rewriteCssAssetUrls(
    Object.entries(files)
      .filter(([path]) => path.endsWith('.css'))
      .map(([, f]) =>
        f.content
          .replace(/@tailwind\s+[^;]+;/g, '')
          .replace(/@import\s+["']tailwindcss[^"']*["'];?/g, '')
      )
      .join('\n'),
    assetLookup
  );

  const sourceFiles: Record<string, string> = {};
  const compiledModules: Record<string, string> = {};
  const jsonModules: Record<string, string> = {};

  for (const [path, file] of Object.entries(files)) {
    if (
      path.endsWith('.d.ts') ||
      path.endsWith('.config.ts') ||
      path.endsWith('.config.js') ||
      path.endsWith('.config.mjs') ||
      path.endsWith('eslint.config.js') ||
      path === 'package.json' ||
      path === 'package-lock.json' ||
      path.startsWith('tsconfig')
    ) {
      continue;
    }

    if (path.endsWith('.json')) {
      jsonModules[path] = file.content;
      continue;
    }

    if (/\.(tsx|ts|jsx|js|mjs)$/.test(path)) {
      sourceFiles[path] = file.content;
      try {
        const cleaned = file.content.replace(/^(['"])use (?:client|server)\1;?\s*/m, '');
        const result = transform(cleaned, {
          filePath: path,
          transforms: ['typescript', 'jsx', 'imports'],
          jsxRuntime: 'classic',
          production: true,
        });
        compiledModules[path] = result.code;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          compileError: { filePath: path, error: msg },
          html: `<!DOCTYPE html>
<html lang="en">
  <head><meta charset="UTF-8" /></head>
  <body style="margin:0;padding:24px;font-family:ui-monospace,Menlo,monospace;background:#0f172a;color:#fecaca;">
    <h3 style="margin:0 0 8px;color:#f87171;font-size:15px;">Compile Error in ${escapeHtml(path)}</h3>
    <pre style="white-space:pre-wrap;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.35);padding:14px;border-radius:8px;font-size:12px;">${escapeHtml(msg)}</pre>
  </body>
</html>`,
        };
      }
    }
  }

  const entryCandidates = ['src/main.tsx', 'src/main.jsx', 'src/index.tsx', 'src/index.jsx'];
  const appCandidates = [
    'src/App.tsx',
    'src/App.jsx',
    'App.tsx',
    'App.jsx',
    'app/page.tsx',
    'app/page.jsx',
    'src/app/page.tsx',
    'pages/index.tsx',
    'pages/index.jsx',
  ];

  const entryFile = entryCandidates.find((p) => compiledModules[p]) || null;
  const appFile = appCandidates.find((p) => compiledModules[p]) || Object.keys(compiledModules)[0] || null;

  if (!appFile && !entryFile) {
    const imageEntries = Object.entries(exactAssets);
    if (imageEntries.length > 0) {
      const cards = imageEntries
        .map(
          ([path, url]) => `
            <figure style="margin:0;border:1px solid #27272a;border-radius:10px;overflow:hidden;background:#18181b;">
              <img src="${url}" alt="${escapeHtml(path)}" style="display:block;width:100%;max-height:360px;object-fit:contain;background:#09090b;" />
              <figcaption style="padding:8px 12px;font-family:ui-monospace,monospace;font-size:12px;color:#a1a1aa;">${escapeHtml(path)}</figcaption>
            </figure>`
        )
        .join('');
      return {
        html: `<!DOCTYPE html>
<html lang="en">
  <head><meta charset="UTF-8" /></head>
  <body style="margin:0;padding:24px;background:#09090b;color:#e4e4e7;font-family:system-ui,sans-serif;">
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px;max-width:960px;margin:0 auto;">
      ${cards}
    </div>
  </body>
</html>`,
      };
    }

    return {
      html: `<!DOCTYPE html>
<html lang="en">
  <head><meta charset="UTF-8" /></head>
  <body style="margin:0;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#0f172a;color:#e2e8f0;">
    <div style="text-align:center;max-width:380px;padding:24px;">
      <h2 style="margin:0 0 8px;font-size:18px;">No Previewable Files Yet</h2>
      <p style="margin:0;font-size:14px;color:#94a3b8;">Ask the AI Assistant to generate an app or create an <code>index.html</code> / <code>src/App.tsx</code> file.</p>
    </div>
  </body>
</html>`,
    };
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
      if (
        !builtinPkgs.has(pkg) &&
        !pkg.startsWith('@/') &&
        !pkg.startsWith('/') &&
        !/\.(?:png|jpe?g|webp|gif|svg|ico|bmp|avif|css|scss)$/i.test(pkg)
      ) {
        extraImports.push(pkg);
      }
    }
  }
  extraImports = Array.from(new Set(extraImports));

  const htmlShell = files['index.html']?.content || '';
  const titleMatch = htmlShell.match(/<title>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1] || 'Crux.ai Live Preview';
  const htmlClassMatch = htmlShell.match(/<html\b[^>]*\bclass=["']([^"']+)["']/i);
  const htmlClassAttr = htmlClassMatch ? ` class="${escapeHtml(htmlClassMatch[1])}"` : '';
  const bodyClassMatch = htmlShell.match(/<body\b[^>]*\bclass=["']([^"']+)["']/i);
  const bodyClassAttr = bodyClassMatch ? ` class="${escapeHtml(bodyClassMatch[1])}"` : '';
  const externalHeadLinks = Array.from(
    htmlShell.matchAll(/<link\b[^>]*\bhref=["']https?:\/\/[^"']+["'][^>]*\/?>/gi)
  )
    .map((m) => m[0])
    .join('\n    ');
  const tailwindInlineConfig = Array.from(
    htmlShell.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)
  )
    .filter((m) => /tailwind\.config\s*=/.test(m[1]))
    .map((m) => `<script>${m[1]}</script>`)
    .join('\n    ');
  const hasTailwindApply = /@apply\s+/.test(cssContent);

  const serializedModules = JSON.stringify(compiledModules).replace(/<\/script>/gi, '<\\/script>');
  const serializedJson = JSON.stringify(jsonModules).replace(/<\/script>/gi, '<\\/script>');
  const serializedAssets = JSON.stringify(exactAssets).replace(/<\/script>/gi, '<\\/script>');
  const serializedAssetLookup = JSON.stringify(assetLookup).replace(/<\/script>/gi, '<\\/script>');
  const serializedExtraImports = JSON.stringify(extraImports);
  const targetEntry = JSON.stringify(entryFile || '');
  const targetApp = JSON.stringify(appFile || '');
  const preferEntry = Boolean(
    entryFile &&
      sourceFiles[entryFile] &&
      /(?:Provider|Router|StrictMode)\b/.test(sourceFiles[entryFile]) &&
      /createRoot|ReactDOM\.render/.test(sourceFiles[entryFile])
  );

  return {
    html: `<!DOCTYPE html>
<html lang="en"${htmlClassAttr}>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(title)}</title>
    ${externalHeadLinks}
    <script src="https://unpkg.com/tailwindcss-cdn@3.4.10/tailwindcss.js" crossorigin="anonymous"></script>
    ${tailwindInlineConfig}
    <style${hasTailwindApply ? ' type="text/tailwindcss"' : ''}>
      ${cssContent}
    </style>
    <style>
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
  <body${bodyClassAttr}>
    <div id="root"></div>
    <div id="__preview_error__">
      <h3 style="margin:0 0 12px;color:#f87171;font-size:16px;">Preview Runtime Error</h3>
      <pre id="__preview_error_msg__"></pre>
    </div>
    <script type="module">
      const __PREVIEW_ID__ = ${previewId};
      const reportParent = (status, error) => {
        try {
          window.parent?.postMessage(
            { source: 'crux-instant-preview', previewId: __PREVIEW_ID__, status, error },
            '*'
          );
        } catch {}
      };
      const showError = (err) => {
        const box = document.getElementById('__preview_error__');
        const msg = document.getElementById('__preview_error_msg__');
        const text = err instanceof Error ? (err.stack || err.message) : String(err);
        if (box && msg) {
          box.style.display = 'block';
          msg.textContent = text;
        }
        reportParent('error', text);
        console.error(err);
      };

      window.addEventListener('error', (e) => showError(e.error || e.message));
      window.addEventListener('unhandledrejection', (e) => showError(e.reason));

      async function importWithFallback(primaryUrl, fallbackUrl) {
        try {
          return await import(primaryUrl);
        } catch (err) {
          if (fallbackUrl) {
            return await import(fallbackUrl);
          }
          throw err;
        }
      }

      try {
        const [ReactMod, ReactDOMClient, ReactJSXRuntime, LucideReact] = await Promise.all([
          importWithFallback('https://cdn.jsdelivr.net/npm/react@18.3.1/+esm', 'https://esm.sh/react@18.3.1'),
          importWithFallback('https://cdn.jsdelivr.net/npm/react-dom@18.3.1/client/+esm', 'https://esm.sh/react-dom@18.3.1/client?deps=react@18.3.1'),
          importWithFallback('https://cdn.jsdelivr.net/npm/react@18.3.1/jsx-runtime/+esm', 'https://esm.sh/react@18.3.1/jsx-runtime'),
          importWithFallback('https://cdn.jsdelivr.net/npm/lucide-react@0.454.0/+esm', 'https://esm.sh/lucide-react@0.454.0?deps=react@18.3.1'),
        ]);

        const React = ReactMod.default || ReactMod;
        window.React = React;

        const assetFiles = ${serializedAssets};
        const assetLookup = ${serializedAssetLookup};

        function resolveRuntimeAsset(raw) {
          if (typeof raw !== 'string') return raw;
          const trimmed = raw.trim();
          if (!trimmed || /^(?:https?:|data:|blob:|#)/i.test(trimmed)) return raw;
          const noQuery = trimmed.split(/[?#]/)[0];
          const candidates = [
            noQuery,
            noQuery.replace(/^\\.\\//, ''),
            noQuery.replace(/^\\/+/, ''),
            'public/' + noQuery.replace(/^\\/+/, '').replace(/^\\.\\//, ''),
          ];
          for (const c of candidates) {
            if (assetLookup[c]) return assetLookup[c];
          }
          const base = noQuery.split('/').pop();
          if (base && assetLookup[base]) return assetLookup[base];
          return raw;
        }

        const WrappedReact = Object.assign({}, React, {
          createElement(type, props, ...children) {
            if (props && typeof props === 'object') {
              let nextProps = props;
              if ((type === 'img' || type === 'source') && typeof props.src === 'string') {
                const resolvedSrc = resolveRuntimeAsset(props.src);
                if (resolvedSrc !== props.src) {
                  nextProps = Object.assign({}, nextProps, { src: resolvedSrc });
                }
              }
              if (props.style && typeof props.style.backgroundImage === 'string') {
                const nextBg = props.style.backgroundImage.replace(
                  /url\\(\\s*(['"]?)([^'")]+)\\1\\s*\\)/gi,
                  (full, q, ref) => {
                    const resolved = resolveRuntimeAsset(ref);
                    return resolved !== ref ? 'url(' + (q || '"') + resolved + (q || '"') + ')' : full;
                  }
                );
                if (nextBg !== props.style.backgroundImage) {
                  nextProps = Object.assign({}, nextProps, {
                    style: Object.assign({}, props.style, { backgroundImage: nextBg }),
                  });
                }
              }
              return React.createElement(type, nextProps, ...children);
            }
            return React.createElement(type, props, ...children);
          },
        });

        const NextLink = ({ href, children, ...rest }) =>
          WrappedReact.createElement('a', { href: typeof href === 'string' ? href : '#', ...rest }, children);
        const NextImage = ({ src, alt, ...rest }) =>
          WrappedReact.createElement('img', {
            src: typeof src === 'string' ? resolveRuntimeAsset(src) : src?.src || '',
            alt: alt || '',
            ...rest,
          });

        const externalCache = {
          'react': Object.assign({}, ReactMod, { default: React, __esModule: true }),
          'react-dom': Object.assign({}, ReactDOMClient, { __esModule: true }),
          'react-dom/client': Object.assign({}, ReactDOMClient, { default: ReactDOMClient, __esModule: true }),
          'react/jsx-runtime': Object.assign({}, ReactJSXRuntime, { __esModule: true }),
          'lucide-react': Object.assign({}, LucideReact, { __esModule: true }),
          'next/link': { default: NextLink, __esModule: true },
          'next/image': { default: NextImage, __esModule: true },
          'next/head': { default: ({ children }) => children || null, __esModule: true },
          'next/navigation': {
            __esModule: true,
            useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
            usePathname: () => '/',
            useSearchParams: () => new URLSearchParams(),
          },
        };

        const extraPkgs = ${serializedExtraImports};
        await Promise.all(
          extraPkgs.map(async (pkg) => {
            try {
              const mod = await importWithFallback(
                'https://esm.sh/' + pkg + '?deps=react@18.3.1,react-dom@18.3.1',
                'https://cdn.jsdelivr.net/npm/' + pkg + '/+esm'
              );
              externalCache[pkg] = Object.assign({}, mod, { default: mod.default || mod, __esModule: true });
            } catch (err) {
              console.warn('Could not load external package:', pkg, err);
            }
          })
        );

        const modules = ${serializedModules};
        const jsonFiles = ${serializedJson};
        const moduleCache = {};

        function resolveFilePath(fromPath, request) {
          const candidateList = [];
          if (request.startsWith('@/')) {
            const stripped = request.slice(2);
            candidateList.push('src/' + stripped, stripped);
          } else if (request.startsWith('/')) {
            const stripped = request.slice(1);
            candidateList.push(stripped, 'src/' + stripped);
          } else if (request.startsWith('.')) {
            const baseParts = fromPath.split('/').slice(0, -1);
            for (const part of request.split('/')) {
              if (part === '.' || part === '') continue;
              if (part === '..') baseParts.pop();
              else baseParts.push(part);
            }
            candidateList.push(baseParts.join('/'));
          } else {
            candidateList.push(request);
          }

          for (const candidate of candidateList) {
            const tries = [
              candidate,
              candidate + '.tsx',
              candidate + '.ts',
              candidate + '.jsx',
              candidate + '.js',
              candidate + '.mjs',
              candidate + '.json',
              candidate + '/index.tsx',
              candidate + '/index.ts',
              candidate + '/index.jsx',
              candidate + '/index.js',
              candidate + '/index.mjs',
            ];

            for (const t of tries) {
              if (Object.prototype.hasOwnProperty.call(modules, t) || Object.prototype.hasOwnProperty.call(jsonFiles, t)) {
                return t;
              }
            }
          }
          return null;
        }

        function loadModule(filePath) {
          if (moduleCache[filePath]) return moduleCache[filePath].exports;

          if (Object.prototype.hasOwnProperty.call(jsonFiles, filePath)) {
            const parsed = JSON.parse(jsonFiles[filePath]);
            moduleCache[filePath] = { exports: parsed };
            return parsed;
          }

          const compiled = modules[filePath];
          if (typeof compiled !== 'string') {
            throw new Error('Module not found: ' + filePath);
          }

          const module = { exports: {} };
          moduleCache[filePath] = module;

          const localRequire = (req) => {
            if (/\\.(?:png|jpe?g|webp|gif|svg|ico|bmp|avif)(?:[?#].*)?$/i.test(req)) {
              const direct = resolveRuntimeAsset(req);
              if (direct !== req) return direct;
              if (req.startsWith('.')) {
                const baseParts = filePath.split('/').slice(0, -1);
                for (const part of req.split('/')) {
                  if (part === '.' || part === '') continue;
                  if (part === '..') baseParts.pop();
                  else baseParts.push(part);
                }
                const rel = baseParts.join('/');
                if (assetFiles[rel]) return assetFiles[rel];
                if (assetLookup[rel]) return assetLookup[rel];
              } else if (req.startsWith('@/')) {
                const stripped = req.slice(2);
                const srcKey = 'src/' + stripped;
                if (assetFiles[srcKey]) return assetFiles[srcKey];
                if (assetFiles[stripped]) return assetFiles[stripped];
              }
              return '';
            }
            if (req.endsWith('.css') || req.endsWith('.scss')) {
              return {};
            }
            if (externalCache[req]) return externalCache[req];
            const resolved = resolveFilePath(filePath, req);
            if (resolved) return loadModule(resolved);
            throw new Error('Cannot resolve import "' + req + '" from "' + filePath + '"');
          };

          const fn = new Function('require', 'module', 'exports', 'React', compiled);
          fn(localRequire, module, module.exports, WrappedReact);
          return module.exports;
        }

        const entry = ${targetEntry};
        const app = ${targetApp};
        const preferEntry = ${preferEntry ? 'true' : 'false'};
        const rootEl = document.getElementById('root');

        let renderedByEntry = false;
        if (preferEntry && entry && modules[entry]) {
          try {
            loadModule(entry);
            renderedByEntry = true;
          } catch (entryErr) {
            if (!app || !modules[app]) throw entryErr;
          }
        }

        if (!renderedByEntry && app && modules[app]) {
          const appExports = loadModule(app);
          const AppComponent = appExports.default || appExports.App || Object.values(appExports)[0];
          if (rootEl && AppComponent) {
            if (AppComponent.constructor && AppComponent.constructor.name === 'AsyncFunction') {
              Promise.resolve(AppComponent({})).then((el) => {
                ReactDOMClient.createRoot(rootEl).render(el);
                reportParent('ok');
              }).catch(showError);
            } else {
              ReactDOMClient.createRoot(rootEl).render(React.createElement(AppComponent));
              reportParent('ok');
            }
          }
        } else if (!renderedByEntry && entry && modules[entry]) {
          loadModule(entry);
          reportParent('ok');
        } else if (renderedByEntry) {
          reportParent('ok');
        }
      } catch (err) {
        showError(err);
      }
    </script>
  </body>
</html>`,
  };
}

export function Preview({ files, headerLeft, onRuntimeReport }: PreviewProps) {
  const [previewContent, setPreviewContent] = useState('');
  const [renderKey, setRenderKey] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || data.source !== 'crux-instant-preview') return;
      onRuntimeReport?.({
        status: data.status === 'error' ? 'error' : 'ok',
        error: typeof data.error === 'string' ? data.error : undefined,
        updatedAt: Date.now(),
      });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [onRuntimeReport]);

  const generatePreview = useCallback(() => {
    setIsLoading(true);
    const nextKey = Date.now();
    const staticHtml = buildStaticHtmlPreview(files);
    if (staticHtml !== null) {
      setPreviewContent(staticHtml);
      setRenderKey((k) => k + 1);
      onRuntimeReport?.({ status: 'ok', updatedAt: Date.now() });
    } else {
      const built = buildReactRuntimePreview(files, nextKey);
      setPreviewContent(built.html);
      setRenderKey((k) => k + 1);
      if (built.compileError) {
        onRuntimeReport?.({
          status: 'error',
          error: built.compileError.error,
          filePath: built.compileError.filePath,
          updatedAt: Date.now(),
        });
      }
    }
    setTimeout(() => setIsLoading(false), 150);
  }, [files, onRuntimeReport]);

  useEffect(() => {
    const timer = setTimeout(() => {
      generatePreview();
    }, 150);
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
      <div className="h-8 border-b border-border/50 flex items-center justify-between px-2.5 bg-background shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          {headerLeft ?? (
            <span className="text-[11px] font-mono text-muted-foreground">preview</span>
          )}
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
