"use client";

import katex from "katex";
import "katex/dist/katex.min.css";

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderInlineRichText(input: string): string {
  const segments = input.split(
    /(\$\$[\s\S]+?\$\$|\$(?!\s)(?:\\.|[^$\n])+?(?<!\s)\$)/g
  );

  return segments
    .map((segment) => {
      if (
        segment.startsWith("$$") &&
        segment.endsWith("$$") &&
        segment.length > 4
      ) {
        const expr = segment.slice(2, -2).trim();
        try {
          return katex.renderToString(expr, {
            displayMode: true,
            throwOnError: false,
          });
        } catch {
          return escapeHtml(segment);
        }
      }

      if (
        segment.startsWith("$") &&
        segment.endsWith("$") &&
        segment.length > 2
      ) {
        const expr = segment.slice(1, -1).trim();
        try {
          return katex.renderToString(expr, {
            displayMode: false,
            throwOnError: false,
          });
        } catch {
          return escapeHtml(segment);
        }
      }

      return escapeHtml(segment)
        .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
        .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
    })
    .join("");
}

type Block =
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "paragraph"; lines: string[] };

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = trimmed
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|");
  return cells.length > 0 && cells.every((c) => /^\s*:?-{2,}:?\s*$/.test(c));
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function parseBlocks(content: string): Block[] {
  const rawLines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paraBuffer: string[] = [];

  const flushParagraph = () => {
    if (paraBuffer.length > 0) {
      blocks.push({ type: "paragraph", lines: paraBuffer });
      paraBuffer = [];
    }
  };

  let i = 0;
  while (i < rawLines.length) {
    const line = rawLines[i];
    const nextLine = rawLines[i + 1];

    if (
      line.includes("|") &&
      nextLine !== undefined &&
      isTableSeparator(nextLine)
    ) {
      flushParagraph();
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < rawLines.length && rawLines[i].trim().includes("|")) {
        rows.push(splitTableRow(rawLines[i]));
        i++;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    if (line.trim() === "") {
      flushParagraph();
    } else {
      paraBuffer.push(line);
    }
    i++;
  }

  flushParagraph();
  return blocks;
}

interface Props {
  content: string;
  className?: string;
  inline?: boolean;
}

export default function QuestionContent({
  content,
  className = "",
  inline = false,
}: Props) {
  if (!content) return null;

  if (inline) {
    return (
      <span
        className={className}
        dangerouslySetInnerHTML={{ __html: renderInlineRichText(content) }}
      />
    );
  }

  const blocks = parseBlocks(content);

  return (
    <div className={`space-y-2.5 ${className}`}>
      {blocks.map((block, bIdx) => {
        if (block.type === "table") {
          return (
            <div
              key={bIdx}
              className="overflow-x-auto rounded-lg border border-slate-300"
            >
              <table className="min-w-full border-collapse text-sm">
                <thead className="bg-slate-100">
                  <tr>
                    {block.headers.map((h, hIdx) => (
                      <th
                        key={hIdx}
                        className="border border-slate-300 px-3 py-1.5 text-left font-semibold text-slate-800"
                        dangerouslySetInnerHTML={{
                          __html: renderInlineRichText(h),
                        }}
                      />
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr
                      key={rIdx}
                      className="odd:bg-white even:bg-slate-50/60"
                    >
                      {row.map((cell, cIdx) => (
                        <td
                          key={cIdx}
                          className="border border-slate-300 px-3 py-1.5 text-slate-800"
                          dangerouslySetInnerHTML={{
                            __html: renderInlineRichText(cell),
                          }}
                        />
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        return (
          <p key={bIdx} className="leading-relaxed">
            {block.lines.map((line, lIdx) => (
              <span key={lIdx}>
                {lIdx > 0 && <br />}
                <span
                  dangerouslySetInnerHTML={{
                    __html: renderInlineRichText(line),
                  }}
                />
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}
