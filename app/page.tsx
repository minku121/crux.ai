"use client"

import Link from "next/link"
import { ArrowUpRight, Code2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ThemeToggle } from "@/components/theme-toggle"
import { CodeSimulation } from "@/components/code-simulation"

const CAPABILITIES = [
  {
    index: "01",
    title: "Monaco Editor",
    detail: "Syntax highlighting, diagnostics, and multi-file editing across TypeScript, JSX, CSS, JSON, and HTML.",
  },
  {
    index: "02",
    title: "WebContainer Runtime",
    detail: "Run npm install, Vite, Next.js, or Node.js servers directly inside an isolated browser container.",
  },
  {
    index: "03",
    title: "Instant & Container Preview",
    detail: "Switch between zero-install browser transpilation for static/React code and live dev-server output.",
  },
  {
    index: "04",
    title: "Integrated Shell",
    detail: "Execute terminal commands, inspect build output, and sync generated files back into the workspace.",
  },
  {
    index: "05",
    title: "Folder Import & Zip Export",
    detail: "Load an existing local project directory from disk, edit files in place, and download the bundle anytime.",
  },
  {
    index: "06",
    title: "14 Workspace Themes",
    detail: "Light and dark surface palettes across Neutral, Blue, Purple, Green, Orange, Rose, and Slate.",
  },
]

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      {/* Header */}
      <header className="sticky top-0 z-50 border-b border-border/60 bg-background/90 backdrop-blur-sm">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-6">
            <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight text-sm">
              <span className="w-6 h-6 rounded-md bg-foreground text-background flex items-center justify-center">
                <Code2 className="h-3.5 w-3.5" />
              </span>
              <span>crux.ai</span>
            </Link>

            <nav className="hidden sm:flex items-center gap-5 text-sm text-muted-foreground">
              <Link href="#capabilities" className="hover:text-foreground transition-colors">
                Capabilities
              </Link>
              <Link href="/get-started" className="hover:text-foreground transition-colors">
                Import Folder
              </Link>
            </nav>
          </div>

          <div className="flex items-center gap-2">
            <ThemeToggle />
            <Link href="/get-started" className="hidden sm:inline-flex">
              <Button variant="ghost" size="sm" className="h-8 text-xs">
                Templates
              </Button>
            </Link>
            <Link href="/ide">
              <Button size="sm" className="h-8 text-xs px-3.5">
                Open IDE
              </Button>
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero */}
        <section className="max-w-5xl mx-auto px-4 sm:px-6 pt-14 pb-12 md:pt-20 md:pb-16">
          <div className="max-w-2xl">
            <p className="font-mono text-xs uppercase tracking-wider text-muted-foreground mb-4">
              Browser Workspace / Monaco + WebContainers
            </p>
            <h1 className="text-3xl sm:text-5xl font-semibold tracking-tight text-foreground leading-[1.12] mb-5">
              Write, run, and preview code in one tab.
            </h1>
            <p className="text-base sm:text-lg text-muted-foreground leading-relaxed mb-7">
              A browser-based IDE with Monaco editing, instant HTML and React transpilation, a Node.js WebContainer
              shell, and more... using generative ai models.
            </p>

            <div className="flex flex-wrap items-center gap-3">
              <Link href="/ide">
                <Button size="default" className="h-10 px-5 text-sm">
                  Open IDE
                  <ArrowUpRight className="ml-1.5 h-4 w-4" />
                </Button>
              </Link>
              <Link href="/get-started">
                <Button variant="outline" size="default" className="h-10 px-5 text-sm">
                  Upload local folder
                </Button>
              </Link>
              <span className="text-xs text-muted-foreground font-mono sm:ml-2">
                No sign-up required
              </span>
            </div>
          </div>

          <div className="mt-12">
            <CodeSimulation />
          </div>
        </section>

        {/* Capabilities */}
        <section id="capabilities" className="border-t border-border/60">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 py-16">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-10">
              <div>
                <p className="font-mono text-xs uppercase tracking-wider text-muted-foreground mb-2">
                  Architecture
                </p>
                <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight">
                  Built for real project files
                </h2>
              </div>
              <p className="text-sm text-muted-foreground max-w-sm">
                Everything runs in your browser session with persistent theme preferences and zip export.
              </p>
            </div>

            <div className="grid md:grid-cols-2 border-t border-l border-border/60 rounded-xl overflow-hidden">
              {CAPABILITIES.map((item) => (
                <div
                  key={item.index}
                  className="p-6 border-r border-b border-border/60 bg-background hover:bg-muted/30 transition-colors"
                >
                  <div className="flex items-baseline gap-3 mb-2">
                    <span className="font-mono text-xs text-muted-foreground">{item.index}</span>
                    <h3 className="text-base font-medium text-foreground">{item.title}</h3>
                  </div>
                  <p className="text-sm text-muted-foreground leading-relaxed pl-7">{item.detail}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Bottom strip */}
        <section className="border-t border-border/60">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 py-12 flex flex-col sm:flex-row sm:items-center justify-between gap-6">
            <div>
              <h2 className="text-lg font-medium mb-1">Start with an empty workspace or bring a folder.</h2>
              <p className="text-sm text-muted-foreground">
                Supports HTML/JS, React, Next.js, and Node.js Express projects.
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <Link href="/get-started">
                <Button variant="outline" size="sm" className="h-9 px-4 text-xs">
                  Upload Folder
                </Button>
              </Link>
              <Link href="/ide">
                <Button size="sm" className="h-9 px-4 text-xs">
                  Launch IDE
                </Button>
              </Link>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-border/60">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-muted-foreground">
          <span>© 2025 Crux.ai · Created by Minku Singh</span>
          <div className="flex items-center gap-5">
            <Link href="/ide" className="hover:text-foreground transition-colors">
              IDE
            </Link>
            <Link href="/get-started" className="hover:text-foreground transition-colors">
              Import
            </Link>
            <Link href="#capabilities" className="hover:text-foreground transition-colors">
              Capabilities
            </Link>
          </div>
        </div>
      </footer>
    </div>
  )
}
