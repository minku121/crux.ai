'use client';

import React, { type ReactNode } from 'react';

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRegex = /(`[^`]+`|\*\*[^*\n]+?\*\*|__[^_\n]+?__|\*[^*\n]+?\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let partIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const token = match[0];
    const key = `${keyPrefix}-${partIdx++}`;

    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key}
          className="font-mono text-[11px] px-1 py-0.5 rounded bg-background/80 border border-border/50 text-foreground"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (
      (token.startsWith('**') && token.endsWith('**')) ||
      (token.startsWith('__') && token.endsWith('__'))
    ) {
      nodes.push(
        <strong key={key} className="font-semibold text-foreground">
          {renderInline(token.slice(2, -2), `${key}-b`)}
        </strong>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key} className="italic">
          {renderInline(token.slice(1, -1), `${key}-i`)}
        </em>
      );
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
      if (linkMatch) {
        nodes.push(
          <a
            key={key}
            href={linkMatch[2]}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2 text-primary hover:opacity-80"
          >
            {linkMatch[1]}
          </a>
        );
      } else {
        nodes.push(token);
      }
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function renderProseBlock(block: string, blockKey: string): ReactNode[] {
  const lines = block.split(/\r?\n/);
  const elements: ReactNode[] = [];
  let i = 0;
  let elIdx = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Heading (#, ##, ###, ####)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      elements.push(
        <p key={`${blockKey}-${elIdx++}`} className="font-semibold text-foreground pt-1">
          {renderInline(headingMatch[2], `${blockKey}-h-${elIdx}`)}
        </p>
      );
      i++;
      continue;
    }

    // Bullet list (-, *, •)
    if (/^(?:[-*•])\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^(?:[-*•])\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^(?:[-*•])\s+/, ''));
        i++;
      }
      elements.push(
        <ul key={`${blockKey}-${elIdx++}`} className="list-disc pl-4 space-y-1">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `${blockKey}-ul-${elIdx}-${idx}`)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list (1., 2., ...)
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      elements.push(
        <ol key={`${blockKey}-${elIdx++}`} className="list-decimal pl-4 space-y-1">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `${blockKey}-ol-${elIdx}-${idx}`)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // Blockquote (> ...)
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      elements.push(
        <blockquote
          key={`${blockKey}-${elIdx++}`}
          className="border-l-2 border-border pl-2.5 text-muted-foreground italic"
        >
          {renderInline(quoteLines.join(' '), `${blockKey}-q-${elIdx}`)}
        </blockquote>
      );
      continue;
    }

    // Horizontal rule
    if (/^[-*_]{3,}$/.test(trimmed)) {
      elements.push(<hr key={`${blockKey}-${elIdx++}`} className="border-border/50 my-1" />);
      i++;
      continue;
    }

    // Regular paragraph lines until blank line or block element
    const paraLines: string[] = [];
    while (i < lines.length) {
      const t = lines[i].trim();
      if (
        !t ||
        /^(#{1,4})\s+/.test(t) ||
        /^(?:[-*•])\s+/.test(t) ||
        /^\d+\.\s+/.test(t) ||
        t.startsWith('>') ||
        /^[-*_]{3,}$/.test(t)
      ) {
        break;
      }
      paraLines.push(t);
      i++;
    }

    elements.push(
      <p key={`${blockKey}-${elIdx++}`}>
        {renderInline(paraLines.join(' '), `${blockKey}-p-${elIdx}`)}
      </p>
    );
  }

  return elements;
}

export function MarkdownText({ content }: { content: string }) {
  const segments = content.split(/(```[\s\S]*?```)/g);

  return (
    <div className="space-y-2 text-xs leading-relaxed break-words">
      {segments.map((segment, idx) => {
        if (!segment) return null;

        if (segment.startsWith('```') && segment.endsWith('```')) {
          const inner = segment.slice(3, -3);
          const newlineIdx = inner.indexOf('\n');
          const codeBody = newlineIdx >= 0 ? inner.slice(newlineIdx + 1) : inner;
          return (
            <pre
              key={`code-${idx}`}
              className="overflow-x-auto rounded-md border border-border/50 bg-background/80 p-2.5 font-mono text-[11px] leading-relaxed"
            >
              <code>{codeBody.trimEnd()}</code>
            </pre>
          );
        }

        return <React.Fragment key={`prose-${idx}`}>{renderProseBlock(segment, `b-${idx}`)}</React.Fragment>;
      })}
    </div>
  );
}
