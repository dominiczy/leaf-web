import { createElement, Fragment, useMemo, type ReactNode } from 'react';
import { toHtml } from '../../lib/beeper';

const ALLOWED = new Set(
  'b strong i em s del strike u code pre br p ul ol li blockquote h1 h2 h3 hr table thead tbody tr th td'.split(' '),
);
const VOID = new Set(['br', 'hr']);
const URL_RE = /https?:\/\/[^\s<>]+[^\s<>.,;:!?)\]'"]/g;

const link = (href: string, children: ReactNode, key?: number) => (
  <a key={key} href={href} target="_blank" rel="noreferrer noopener">
    {children}
  </a>
);

function linkify(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(URL_RE)) {
    out.push(text.slice(at, m.index), link(m[0], m[0], m.index));
    at = m.index + m[0].length;
  }
  out.push(text.slice(at));
  return out;
}

/** Rebuilds message HTML from an allowlist, so nothing from a message is inserted as raw HTML. */
function render(node: Node, inLink = false): ReactNode[] {
  return [...node.childNodes].map((child, i) => {
    if (child.nodeType === Node.TEXT_NODE) {
      return <Fragment key={i}>{inLink ? child.textContent : linkify(child.textContent || '')}</Fragment>;
    }
    if (!(child instanceof Element)) return null;
    const tag = child.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'mx-reply') return null;
    const children = render(child, inLink || tag === 'a');
    if (tag === 'a') {
      const href = child.getAttribute('href') || '';
      if (/matrix\.to\/#\/(@|%40)/i.test(href)) {
        return (
          <span key={i} className="msg-mention">
            {child.textContent?.startsWith('@') ? '' : '@'}
            {children}
          </span>
        );
      }
      if (/^(https?:|mailto:|tel:)/i.test(href)) return link(href, children, i);
    }
    if (ALLOWED.has(tag)) return createElement(tag, { key: i }, ...(VOID.has(tag) ? [] : children));
    return <Fragment key={i}>{children}</Fragment>;
  });
}

export function RichText({ text }: { text: string }) {
  const content = useMemo(() => render(new DOMParser().parseFromString(toHtml(text), 'text/html').body), [text]);
  return <>{content}</>;
}
