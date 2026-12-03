'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { setupConnect } from '@webcontainer/api/connect';
import { Button } from '@/components/ui/button';

export default function WebContainerConnectPage() {
  const initializedRef = useRef(false);
  const [status, setStatus] = useState<'connecting' | 'no-opener' | 'error'>('connecting');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;

    if (!window.opener) {
      setStatus('no-opener');
      return;
    }

    try {
      setupConnect();
    } catch (err) {
      setStatus('error');
      setErrorMessage(err instanceof Error ? err.message : 'Failed to connect to WebContainer.');
    }
  }, []);

  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-6">
      <div className="max-w-sm w-full border border-border/70 rounded-xl p-6 space-y-3 bg-background">
        {status === 'connecting' && (
          <>
            <div className="flex items-center gap-2 text-xs font-mono text-muted-foreground">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>webcontainer bridge</span>
            </div>
            <h1 className="text-base font-medium">Connecting preview tab...</h1>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Handshaking with the running WebContainer runtime. This window will close automatically once connected.
            </p>
          </>
        )}

        {status === 'no-opener' && (
          <>
            <p className="text-xs font-mono text-muted-foreground">webcontainer bridge</p>
            <h1 className="text-base font-medium">Open from a preview tab</h1>
            <p className="text-xs text-muted-foreground leading-relaxed">
              This route is opened automatically by the WebContainer preview tab to establish a connection. Launch or
              open the preview from the IDE first.
            </p>
            <div className="pt-2">
              <Link href="/ide">
                <Button size="sm" className="h-8 text-xs">
                  Return to IDE
                </Button>
              </Link>
            </div>
          </>
        )}

        {status === 'error' && (
          <>
            <p className="text-xs font-mono text-destructive">connection error</p>
            <h1 className="text-base font-medium">Could not connect preview</h1>
            <p className="text-xs text-muted-foreground leading-relaxed">{errorMessage}</p>
            <div className="pt-2">
              <Link href="/ide">
                <Button size="sm" variant="outline" className="h-8 text-xs">
                  Return to IDE
                </Button>
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
