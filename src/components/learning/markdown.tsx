import { Fragment, type ReactNode } from "react";

/**
 * Minimal, safe Markdown for coach messages: paragraphs, line breaks, "-"/"*" and "1." lists,
 * "#"/"##"/"###" headings, bold (double asterisks), italic (single asterisk or underscore) and
 * inline code (backticks). Produces React elements
 * only (never raw HTML), so model output cannot inject markup. Tolerates partial text while
 * streaming (an unclosed ** simply renders as text).
 */
export function Markdown({ text }: { text: string }) {
  const blocks = text.replace(/\r\n/g, "\n").split(/\n{2,}/);
  return (
    <div className="space-y-2">
      {blocks.map((block, i) => (
        <Block key={i} block={block} />
      ))}
    </div>
  );
}

function Block({ block }: { block: string }) {
  const lines = block.split("\n");
  const bullet = /^\s*[-*•]\s+/;
  const ordered = /^\s*\d+[.)]\s+/;
  if (lines.every((l) => bullet.test(l) || !l.trim()) && lines.some((l) => bullet.test(l))) {
    return (
      <ul className="list-disc space-y-1 pl-5">
        {lines.filter((l) => l.trim()).map((l, i) => (
          <li key={i}>{inline(l.replace(bullet, ""))}</li>
        ))}
      </ul>
    );
  }
  if (lines.every((l) => ordered.test(l) || !l.trim()) && lines.some((l) => ordered.test(l))) {
    return (
      <ol className="list-decimal space-y-1 pl-5">
        {lines.filter((l) => l.trim()).map((l, i) => (
          <li key={i}>{inline(l.replace(ordered, ""))}</li>
        ))}
      </ol>
    );
  }
  const heading = /^(#{1,3})\s+(.*)$/.exec(lines[0] ?? "");
  if (heading && lines.length === 1) {
    return <p className="font-semibold">{inline(heading[2]!)}</p>;
  }
  return (
    <p className="whitespace-pre-wrap">
      {lines.map((l, i) => (
        <Fragment key={i}>
          {i > 0 && <br />}
          {inline(l)}
        </Fragment>
      ))}
    </p>
  );
}

/**
 * Inline formatting: inline code, bold, italic, and links to manager screens (`[texto](/gerente/…)`).
 * Any other link target stays plain text, so model output can never add external links.
 */
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\[[^\]\n]+\]\(\/gerente\/[A-Za-z0-9_\-/?=&%:]*\)|`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|_[^_\n]+_)/g;
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(re)) {
    const tok = m[0];
    if (m.index! > last) out.push(text.slice(last, m.index));
    if (tok.startsWith("[")) {
      const close = tok.indexOf("](");
      out.push(
        <a key={k++} href={tok.slice(close + 2, -1)} className="font-semibold underline underline-offset-2">
          {tok.slice(1, close)}
        </a>,
      );
    } else if (tok.startsWith("`")) {
      out.push(
        <code key={k++} className="rounded bg-black/5 px-1 font-mono text-[0.85em]">
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("**")) out.push(<strong key={k++}>{tok.slice(2, -2)}</strong>);
    else out.push(<em key={k++}>{tok.slice(1, -1)}</em>);
    last = m.index! + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
