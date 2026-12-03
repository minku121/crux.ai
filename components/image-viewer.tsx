'use client';

import { useState, useEffect } from 'react';
import { Download, ZoomIn, ZoomOut, Code2, Link2, Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { extractBase64FromDataUrl, toImageDataUrl } from '@/lib/parse-artifact';

interface ImageViewerProps {
  filePath: string;
  content: string;
  onEditSvgSource?: () => void;
}

function estimateByteSize(content: string): number {
  const b64 = extractBase64FromDataUrl(content);
  if (b64) {
    const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
  }
  return new Blob([content]).size;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ImageViewer({ filePath, content, onEditSvgSource }: ImageViewerProps) {
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  const [uploadingUrl, setUploadingUrl] = useState(false);
  const [hostedUrl, setHostedUrl] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const src = toImageDataUrl(filePath, content);
  const ext = (filePath.split('.').pop() || 'png').toUpperCase();
  const isSvg = ext === 'SVG';
  const sizeLabel = formatBytes(estimateByteSize(content));

  useEffect(() => {
    setDimensions(null);
    setZoom('fit');
    setHostedUrl(null);
    setCopiedUrl(false);
  }, [filePath, content]);

  const handleDownload = () => {
    const link = document.createElement('a');
    link.href = src;
    link.download = filePath.split('/').pop() || 'image.png';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleGetImgbbUrl = async () => {
    if (hostedUrl) {
      await navigator.clipboard?.writeText(hostedUrl).catch(() => {});
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
      return;
    }

    setUploadingUrl(true);
    try {
      let savedImgbb = '';
      try {
        savedImgbb = localStorage.getItem('crux_imgbb_api_key') || '';
      } catch {
        // Ignore storage errors
      }
      const res = await fetch('/api/upload-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          image: src,
          name: filePath.split('/').pop(),
          imgbbApiKey: savedImgbb.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (res.ok && data?.url) {
        setHostedUrl(data.url);
        await navigator.clipboard?.writeText(data.url).catch(() => {});
        setCopiedUrl(true);
        setTimeout(() => setCopiedUrl(false), 2000);
      }
    } finally {
      setUploadingUrl(false);
    }
  };

  return (
    <div className="h-full w-full flex flex-col bg-background/60">
      <div className="h-8 border-b border-border/50 px-3 flex items-center justify-between gap-2 bg-background/40 shrink-0">
        <div className="flex items-center gap-2 text-[11px] font-mono text-muted-foreground min-w-0">
          <span>{ext}</span>
          {dimensions && (
            <>
              <span>·</span>
              <span>
                {dimensions.width} × {dimensions.height}
              </span>
            </>
          )}
          <span>·</span>
          <span>{sizeLabel}</span>
          {hostedUrl && (
            <>
              <span>·</span>
              <a
                href={hostedUrl}
                target="_blank"
                rel="noreferrer"
                className="text-primary hover:underline truncate max-w-[180px]"
                title={hostedUrl}
              >
                {hostedUrl}
              </a>
            </>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {!isSvg && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px] gap-1"
              onClick={handleGetImgbbUrl}
              disabled={uploadingUrl}
              title={hostedUrl ? 'Copy ImgBB URL' : 'Upload to ImgBB & copy URL'}
            >
              {uploadingUrl ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : copiedUrl ? (
                <Check className="h-3 w-3 text-emerald-500" />
              ) : (
                <Link2 className="h-3 w-3" />
              )}
              {copiedUrl ? 'Copied' : hostedUrl ? 'Copy URL' : 'ImgBB URL'}
            </Button>
          )}
          {isSvg && onEditSvgSource && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px] gap-1"
              onClick={onEditSvgSource}
              title="Edit SVG source"
            >
              <Code2 className="h-3 w-3" />
              Source
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-6 w-6 p-0"
            onClick={() => setZoom((z) => (z === 'fit' ? 100 : Math.max(25, z - 25)))}
            title="Zoom out"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant={zoom === 'fit' ? 'secondary' : 'ghost'}
            size="sm"
            className="h-6 px-2 text-[11px] font-mono"
            onClick={() => setZoom((z) => (z === 'fit' ? 100 : 'fit'))}
            title="Toggle fit / actual size"
          >
            {zoom === 'fit' ? 'Fit' : `${zoom}%`}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 w-6 p-0"
            onClick={() => setZoom((z) => (z === 'fit' ? 125 : Math.min(300, z + 25)))}
            title="Zoom in"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 w-6 p-0"
            onClick={handleDownload}
            title="Download image"
          >
            <Download className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <div
        className="flex-1 overflow-auto flex items-center justify-center p-6"
        style={{
          backgroundImage:
            'linear-gradient(45deg, hsl(var(--muted) / 0.35) 25%, transparent 25%), linear-gradient(-45deg, hsl(var(--muted) / 0.35) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, hsl(var(--muted) / 0.35) 75%), linear-gradient(-45deg, transparent 75%, hsl(var(--muted) / 0.35) 75%)',
          backgroundSize: '16px 16px',
          backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
        }}
      >
        <img
          src={src}
          alt={filePath}
          onLoad={(e) => {
            const target = e.currentTarget;
            if (target.naturalWidth && target.naturalHeight) {
              setDimensions({ width: target.naturalWidth, height: target.naturalHeight });
            }
          }}
          style={
            zoom === 'fit'
              ? undefined
              : {
                  width: dimensions ? `${(dimensions.width * zoom) / 100}px` : `${zoom}%`,
                  maxWidth: 'none',
                  maxHeight: 'none',
                }
          }
          className={
            zoom === 'fit'
              ? 'max-w-full max-h-full object-contain rounded border border-border/50 shadow-sm'
              : 'object-contain rounded border border-border/50 shadow-sm'
          }
        />
      </div>
    </div>
  );
}
