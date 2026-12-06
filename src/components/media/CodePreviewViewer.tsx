"use client";

import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import {
  Code2,
  Copy,
  Check,
  WrapText,
  Maximize2,
  Minimize2,
  RefreshCw,
  AlertCircle,
  BookOpen,
  FileCode,
  Table as TableIcon,
  Download,
} from "lucide-react";
import {
  downloadFile,
  looksLikeUtf8TextBytes,
} from "@/lib/utils";
import {
  getInitialTextWrapPreference,
  saveTextWrapPreference,
} from "@/lib/mediaPreference";
import { fetchProtectedStreamUrl } from "@/lib/useProtectedStreamUrl";
import {
  detectCodeLanguageLabel,
  isNotebookFilename,
  isMarkdownFilename,
  isCsvFilename,
  parseJupyterNotebook,
  parseCsvRows,
  tokenizeCodeLine,
  CodeTokenKind,
  ParsedNotebookCell,
} from "@/lib/codeHighlight";

interface CodePreviewViewerProps {
  src: string;
  filename: string;
  mime?: string;
  fileSize?: number;
  allowDownload: boolean;
  downloadUrl?: string;
  streamTicketUrl?: string;
  persistWrapPreference?: boolean;
  fitParent?: boolean;
  sniffBinary?: boolean;
  onUnsupportedBinary?: () => void;
}

const MAX_DISPLAY_CHARS_TEXT = 512 * 1024;
const MAX_SYNTAX_HIGHLIGHT_CHARS = 220 * 1024;
const MAX_SYNTAX_HIGHLIGHT_LINES = 4000;

function tokenClassName(kind: CodeTokenKind): string {
  switch (kind) {
    case "comment":
      return "text-slate-400 dark:text-zinc-500 italic";
    case "string":
      return "text-emerald-700 dark:text-emerald-400";
    case "keyword":
      return "text-rose-600 dark:text-rose-400 font-medium";
    case "number":
      return "text-amber-600 dark:text-amber-400";
    case "constant":
      return "text-orange-600 dark:text-orange-300";
    case "property":
      return "text-sky-700 dark:text-sky-300";
    case "tag":
      return "text-blue-600 dark:text-blue-400";
    default:
      return "";
  }
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\[[^\]]+\]\([^)]+\)|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code
          key={key++}
          className="px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-white/10 font-mono text-[11px] text-rose-700 dark:text-rose-300"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (
      (token.startsWith("**") && token.endsWith("**")) ||
      (token.startsWith("__") && token.endsWith("__"))
    ) {
      parts.push(
        <strong key={key++} className="font-semibold text-slate-900 dark:text-white">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith("[")) {
      const sepIdx = token.indexOf("](");
      const label = token.slice(1, sepIdx);
      const href = token.slice(sepIdx + 2, -1).trim();
      const safeHref =
        href.startsWith("https://") || href.startsWith("http://") ? href : null;
      if (safeHref) {
        parts.push(
          <a
            key={key++}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-red-600 dark:text-red-400 underline underline-offset-2 hover:text-red-500"
          >
            {label}
          </a>
        );
      } else {
        parts.push(label);
      }
    } else if (token.startsWith("*") && token.endsWith("*")) {
      parts.push(<em key={key++}>{token.slice(1, -1)}</em>);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function SafeMarkdownView({ source, canSelect }: { source: string; canSelect: boolean }) {
  const blocks = useMemo(() => {
    const lines = source.split(/\r?\n/);
    const out: Array<
      | { kind: "heading"; level: number; text: string }
      | { kind: "code"; lang: string; code: string }
      | { kind: "quote"; text: string }
      | { kind: "list"; items: string[]; ordered: boolean }
      | { kind: "hr" }
      | { kind: "paragraph"; text: string }
    > = [];

    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i++;
        continue;
      }

      if (trimmed.startsWith("```")) {
        const lang = trimmed.slice(3).trim() || "text";
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith("```")) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        out.push({ kind: "code", lang, code: codeLines.join("\n") });
        continue;
      }

      if (/^---+$/.test(trimmed) || /^\*\*\*+$/.test(trimmed)) {
        out.push({ kind: "hr" });
        i++;
        continue;
      }

      const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        out.push({ kind: "heading", level: hMatch[1].length, text: hMatch[2] });
        i++;
        continue;
      }

      if (trimmed.startsWith("> ")) {
        const quoteLines: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith("> ")) {
          quoteLines.push(lines[i].trim().slice(2));
          i++;
        }
        out.push({ kind: "quote", text: quoteLines.join(" ") });
        continue;
      }

      if (/^[-*+]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
        const ordered = /^\d+\.\s+/.test(trimmed);
        const items: string[] = [];
        while (i < lines.length) {
          const cur = lines[i].trim();
          const m = ordered ? cur.match(/^\d+\.\s+(.+)$/) : cur.match(/^[-*+]\s+(.+)$/);
          if (!m) break;
          items.push(m[1]);
          i++;
        }
        out.push({ kind: "list", items, ordered });
        continue;
      }

      const paraLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (
          !cur ||
          cur.startsWith("```") ||
          /^#{1,4}\s+/.test(cur) ||
          cur.startsWith("> ") ||
          /^[-*+]\s+/.test(cur) ||
          /^\d+\.\s+/.test(cur)
        ) {
          break;
        }
        paraLines.push(lines[i]);
        i++;
      }
      out.push({ kind: "paragraph", text: paraLines.join(" ") });
    }
    return out;
  }, [source]);

  return (
    <div
      className={`space-y-3 text-sm leading-relaxed text-slate-700 dark:text-zinc-300 ${
        canSelect ? "select-text" : "select-none"
      }`}
    >
      {blocks.map((block, idx) => {
        if (block.kind === "heading") {
          const sizes: Record<number, string> = {
            1: "text-lg sm:text-xl font-semibold text-slate-900 dark:text-white pt-1 border-b border-black/[0.06] dark:border-white/[0.08] pb-1.5",
            2: "text-base sm:text-lg font-semibold text-slate-900 dark:text-white pt-1",
            3: "text-sm sm:text-base font-semibold text-slate-800 dark:text-zinc-100",
            4: "text-sm font-semibold text-slate-800 dark:text-zinc-200",
          };
          return (
            <div key={idx} className={sizes[block.level] || sizes[4]}>
              {renderInlineMarkdown(block.text)}
            </div>
          );
        }
        if (block.kind === "code") {
          return (
            <pre
              key={idx}
              className="p-3 rounded-xl bg-slate-100 dark:bg-black border border-black/[0.06] dark:border-white/10 font-mono text-xs text-slate-800 dark:text-zinc-200 overflow-x-auto"
            >
              {block.code}
            </pre>
          );
        }
        if (block.kind === "quote") {
          return (
            <blockquote
              key={idx}
              className="pl-3.5 border-l-2 border-red-500/60 text-slate-600 dark:text-zinc-400"
            >
              {renderInlineMarkdown(block.text)}
            </blockquote>
          );
        }
        if (block.kind === "list") {
          const Tag = block.ordered ? "ol" : "ul";
          return (
            <Tag
              key={idx}
              className={`pl-5 space-y-1 ${block.ordered ? "list-decimal" : "list-disc"}`}
            >
              {block.items.map((item, liIdx) => (
                <li key={liIdx}>{renderInlineMarkdown(item)}</li>
              ))}
            </Tag>
          );
        }
        if (block.kind === "hr") {
          return <hr key={idx} className="border-black/[0.08] dark:border-white/10 my-2" />;
        }
        return (
          <p key={idx} className="break-words">
            {renderInlineMarkdown(block.text)}
          </p>
        );
      })}
    </div>
  );
}

function HighlightedCodeBlock({
  code,
  language,
  isWrapped,
  canSelect,
  startLine = 1,
}: {
  code: string;
  language: string;
  isWrapped: boolean;
  canSelect: boolean;
  startLine?: number;
}) {
  const lines = useMemo(() => code.split(/\r?\n/), [code]);
  const enableSyntaxColors =
    code.length <= MAX_SYNTAX_HIGHLIGHT_CHARS && lines.length <= MAX_SYNTAX_HIGHLIGHT_LINES;

  const tokenizedLines = useMemo(() => {
    if (!enableSyntaxColors) return null;
    return lines.map((line) => tokenizeCodeLine(line, language));
  }, [lines, language, enableSyntaxColors]);

  return (
    <div
      className={`font-mono text-xs leading-relaxed text-slate-800 dark:text-slate-200 ${
        canSelect ? "select-text" : "select-none"
      }`}
    >
      <div className="min-w-full w-fit">
        {lines.map((line, idx) => {
          const lineNo = startLine + idx;
          const tokens = tokenizedLines ? tokenizedLines[idx] : null;
          return (
            <div
              key={idx}
              className="flex hover:bg-black/[0.025] dark:hover:bg-white/[0.03] px-3 sm:px-4"
            >
              <span className="select-none shrink-0 w-10 sm:w-12 pr-3 text-right text-[11px] tabular-nums text-slate-400 dark:text-zinc-600">
                {lineNo}
              </span>
              <span
                className={`flex-1 min-w-0 ${
                  isWrapped
                    ? "whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
                    : "whitespace-pre"
                }`}
              >
                {tokens
                  ? tokens.length > 0
                    ? tokens.map((tok, tIdx) =>
                        tok.kind === "plain" ? (
                          <React.Fragment key={tIdx}>{tok.value}</React.Fragment>
                        ) : (
                          <span key={tIdx} className={tokenClassName(tok.kind)}>
                            {tok.value}
                          </span>
                        )
                      )
                    : "\u00A0"
                  : line || "\u00A0"}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface WebkitDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => void;
}

interface WebkitElement extends HTMLDivElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

export const CodePreviewViewer: React.FC<CodePreviewViewerProps> = ({
  src,
  filename,
  mime,
  fileSize,
  allowDownload,
  downloadUrl,
  streamTicketUrl,
  persistWrapPreference = true,
  fitParent = false,
  sniffBinary = false,
  onUnsupportedBinary,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [retryKey, setRetryKey] = useState(0);
  const fetchKey = `${src}|${allowDownload}|${streamTicketUrl || ""}|${retryKey}`;
  const [loadResult, setLoadResult] = useState<{
    key: string;
    content: string | null;
    error: string | null;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [isWrapped, setIsWrapped] = useState<boolean>(() => getInitialTextWrapPreference());
  const [isFullscreen, setIsFullscreen] = useState(false);

  const isLoading = Boolean(src) && loadResult?.key !== fetchKey;
  const content = loadResult?.key === fetchKey ? loadResult.content : null;
  const loadError = loadResult?.key === fetchKey ? loadResult.error : null;

  const isNotebook = isNotebookFilename(filename, mime);
  const isMarkdown = isMarkdownFilename(filename);
  const csvKind = isCsvFilename(filename);
  const languageLabel = useMemo(() => detectCodeLanguageLabel(filename, mime), [filename, mime]);

  const defaultTab: "rich" | "raw" = isNotebook || isMarkdown || Boolean(csvKind) ? "rich" : "raw";
  const [tabOverride, setTabOverride] = useState<{
    forFile: string;
    tab: "rich" | "raw";
  } | null>(null);
  const viewTab: "rich" | "raw" =
    tabOverride && tabOverride.forFile === filename ? tabOverride.tab : defaultTab;

  useEffect(() => {
    const handleWrapChange = (e: Event) => {
      const detail = (e as CustomEvent<{ isWrapped?: boolean }>).detail;
      if (detail && typeof detail.isWrapped === "boolean") {
        setIsWrapped(detail.isWrapped);
      }
    };
    window.addEventListener("text-wrap-preference-change", handleWrapChange);
    return () => window.removeEventListener("text-wrap-preference-change", handleWrapChange);
  }, []);

  const handleToggleWrap = () => {
    const nextVal = !isWrapped;
    setIsWrapped(nextVal);
    saveTextWrapPreference(nextVal, persistWrapPreference);
  };

  useEffect(() => {
    const webkitDoc = document as WebkitDocument;
    const handleFullscreenChange = () => {
      const fsEl = document.fullscreenElement || webkitDoc.webkitFullscreenElement;
      if (containerRef.current) {
        setIsFullscreen(fsEl === containerRef.current);
      } else {
        setIsFullscreen(Boolean(fsEl));
      }
    };
    const handleFullscreenError = () => {
      setIsFullscreen(true);
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    document.addEventListener("webkitfullscreenchange", handleFullscreenChange);
    document.addEventListener("fullscreenerror", handleFullscreenError);
    document.addEventListener("webkitfullscreenerror", handleFullscreenError);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", handleFullscreenChange);
      document.removeEventListener("fullscreenerror", handleFullscreenError);
      document.removeEventListener("webkitfullscreenerror", handleFullscreenError);
    };
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current as WebkitElement | null;
    if (!el) return;

    const webkitDoc = document as WebkitDocument;
    const fsEl = document.fullscreenElement || webkitDoc.webkitFullscreenElement;
    if (!fsEl && !isFullscreen) {
      const canUseNative =
        typeof document.fullscreenEnabled === "boolean" ? document.fullscreenEnabled : true;
      if (canUseNative && el.requestFullscreen) {
        try {
          el.requestFullscreen().catch(() => setIsFullscreen(true));
        } catch {
          setIsFullscreen(true);
        }
      } else if (el.webkitRequestFullscreen) {
        try {
          const maybePromise = el.webkitRequestFullscreen();
          if (maybePromise && typeof maybePromise.catch === "function") {
            maybePromise.catch(() => setIsFullscreen(true));
          }
        } catch {
          setIsFullscreen(true);
        }
      } else {
        setIsFullscreen(true);
      }
    } else {
      if (fsEl && document.exitFullscreen) {
        try {
          document.exitFullscreen().catch(() => setIsFullscreen(false));
        } catch {
          setIsFullscreen(false);
        }
      } else if (fsEl && webkitDoc.webkitExitFullscreen) {
        try {
          webkitDoc.webkitExitFullscreen();
        } catch {
          setIsFullscreen(false);
        }
      } else {
        setIsFullscreen(false);
      }
    }
  }, [isFullscreen]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isFullscreen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        toggleFullscreen();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isFullscreen, toggleFullscreen]);

  const onUnsupportedBinaryRef = useRef(onUnsupportedBinary);
  useEffect(() => {
    onUnsupportedBinaryRef.current = onUnsupportedBinary;
  });

  useEffect(() => {
    if (!src) return;
    let active = true;
    const controller = new AbortController();

    fetchProtectedStreamUrl(src, allowDownload, streamTicketUrl, controller.signal)
      .then((finalUrl) =>
        fetch(finalUrl, {
          signal: controller.signal,
          credentials: "same-origin",
          headers: { "X-Voyager-Preview": "text" },
        })
      )
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Failed to load preview (${res.status})`);
        }
        const buf = await res.arrayBuffer();
        if (!active || controller.signal.aborted) return;
        const bytes = new Uint8Array(buf);
        if (!looksLikeUtf8TextBytes(bytes)) {
          if (sniffBinary && onUnsupportedBinaryRef.current) {
            onUnsupportedBinaryRef.current();
            return;
          }
          throw new Error("Binary file cannot be rendered as inline source code.");
        }
        const decoded = new TextDecoder("utf-8").decode(bytes);
        setLoadResult({ key: fetchKey, content: decoded, error: null });
      })
      .catch((err) => {
        if (!active || err?.name === "AbortError" || controller.signal.aborted) return;
        setLoadResult({
          key: fetchKey,
          content: null,
          error: err?.message || "Failed to load file preview.",
        });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [src, allowDownload, streamTicketUrl, sniffBinary, fetchKey]);

  const parsedNotebook = useMemo(() => {
    if (!isNotebook || content === null) return null;
    return parseJupyterNotebook(content);
  }, [isNotebook, content]);

  const parsedCsv = useMemo(() => {
    if (!csvKind || content === null) return null;
    return parseCsvRows(content, csvKind === "tsv" ? "\t" : ",", 400);
  }, [csvKind, content]);

  const truncatedRawContent = useMemo(() => {
    if (content === null) return "";
    if (content.length <= MAX_DISPLAY_CHARS_TEXT) return content;
    return content.slice(0, MAX_DISPLAY_CHARS_TEXT);
  }, [content]);

  const isTruncatedRaw = Boolean(content && content.length > MAX_DISPLAY_CHARS_TEXT);
  const totalLines = useMemo(() => {
    if (!content) return 0;
    return content.split(/\r?\n/).length;
  }, [content]);

  const handleCopyText = (text: string, key = "all") => {
    if (!allowDownload || !text) return;
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 2000);
  };

  const showRichTab =
    (isNotebook && Boolean(parsedNotebook)) ||
    isMarkdown ||
    Boolean(csvKind && parsedCsv && parsedCsv.length > 0);

  return (
    <div
      ref={containerRef}
      onCopy={(e) => {
        if (!allowDownload) e.preventDefault();
      }}
      onContextMenu={(e) => {
        if (!allowDownload) e.preventDefault();
      }}
      className={`flex flex-col bg-slate-50 dark:bg-zinc-950 overflow-hidden ${
        isFullscreen
          ? "fixed inset-0 z-[99999] w-screen h-[100dvh] rounded-none border-0 p-3 sm:p-5"
          : fitParent
          ? "relative w-full h-full flex-1 min-h-0 p-3 sm:p-4"
          : "relative w-full h-[70dvh] md:h-[76dvh] min-h-[340px] rounded-2xl border border-slate-200 dark:border-white/10 shadow-lg p-3 sm:p-4"
      }`}
    >
      {/* Top Toolbar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-slate-200 dark:border-white/10 text-xs text-slate-600 dark:text-zinc-400">
        <div className="flex items-center gap-2 min-w-0">
          <div className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 shrink-0">
            <Code2 className="w-3.5 h-3.5" />
          </div>
          <span className="font-semibold text-slate-800 dark:text-zinc-200 truncate">
            {languageLabel}
          </span>
          {isNotebook && parsedNotebook && (
            <span className="px-2 py-0.5 rounded-md bg-slate-200/70 dark:bg-white/[0.06] font-mono text-[11px] tabular-nums shrink-0">
              {parsedNotebook.cells.length} cells
            </span>
          )}
          {!isNotebook && content !== null && (
            <span className="px-2 py-0.5 rounded-md bg-slate-200/70 dark:bg-white/[0.06] font-mono text-[11px] tabular-nums shrink-0">
              {totalLines.toLocaleString()} {totalLines === 1 ? "line" : "lines"}
            </span>
          )}
        </div>

        <div className="flex items-center flex-wrap gap-1.5 sm:gap-2">
          {showRichTab && (
            <div className="flex items-center bg-slate-200/70 dark:bg-white/[0.06] p-0.5 rounded-xl border border-slate-200 dark:border-white/10">
              <button
                type="button"
                onClick={() => setTabOverride({ forFile: filename, tab: "rich" })}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                  viewTab === "rich"
                    ? "bg-white dark:bg-zinc-900 text-slate-900 dark:text-white shadow-sm"
                    : "text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                {csvKind ? (
                  <TableIcon className="w-3 h-3" />
                ) : (
                  <BookOpen className="w-3 h-3" />
                )}
                <span>
                  {isNotebook ? "Notebook" : csvKind ? "Table" : "Rendered"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setTabOverride({ forFile: filename, tab: "raw" })}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                  viewTab === "raw"
                    ? "bg-white dark:bg-zinc-900 text-slate-900 dark:text-white shadow-sm"
                    : "text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                <FileCode className="w-3 h-3" />
                <span>{isNotebook ? "Raw JSON" : "Code"}</span>
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={handleToggleWrap}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
              isWrapped
                ? "bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30 hover:bg-red-500/20"
                : "bg-white dark:bg-white/5 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-white/10 hover:text-slate-900 dark:hover:text-white"
            }`}
            title={isWrapped ? "Disable word wrap" : "Enable word wrap"}
          >
            <WrapText className="w-3.5 h-3.5" />
            <span>Wrap: {isWrapped ? "On" : "Off"}</span>
          </button>

          {allowDownload && content !== null && (
            <button
              type="button"
              onClick={() => handleCopyText(content, "all")}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium border border-slate-200 dark:border-white/10 bg-white hover:bg-red-500/10 hover:text-red-600 dark:bg-white/5 dark:hover:bg-red-500/10 dark:hover:text-red-400 hover:border-red-500/25 text-slate-700 dark:text-slate-300 transition-colors cursor-pointer"
            >
              {copiedKey === "all" ? (
                <Check className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedKey === "all" ? "Copied" : "Copy"}</span>
            </button>
          )}

          {allowDownload && downloadUrl && isFullscreen && (
            <button
              type="button"
              onClick={() => downloadFile(downloadUrl, filename, fileSize)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium border border-slate-200 dark:border-white/10 bg-white dark:bg-white/5 hover:bg-slate-100 dark:hover:bg-white/10 text-slate-700 dark:text-slate-300 transition-colors cursor-pointer"
              title="Download"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={toggleFullscreen}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
              isFullscreen
                ? "bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30"
                : "bg-white dark:bg-white/5 text-slate-700 dark:text-zinc-300 border-slate-200 dark:border-white/10 hover:bg-slate-100 dark:hover:bg-white/10"
            }`}
            title={isFullscreen ? "Exit Fullscreen (Esc)" : "Enter Fullscreen"}
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
            <span className="hidden sm:inline">
              {isFullscreen ? "Exit" : "Full Screen"}
            </span>
          </button>
        </div>
      </div>

      {/* Main Viewer Body */}
      <div className="flex-1 min-h-0 rounded-xl bg-white dark:bg-[#0b0c0e] border border-slate-200 dark:border-white/10 overflow-auto">
        {isLoading ? (
          <div className="h-full min-h-[200px] flex flex-col items-center justify-center gap-3 text-slate-500 dark:text-zinc-400">
            <RefreshCw className="w-6 h-6 text-red-500 animate-spin" />
            <span className="text-xs font-medium">Loading code preview...</span>
          </div>
        ) : loadError ? (
          <div className="h-full min-h-[200px] flex flex-col items-center justify-center gap-3 p-6 text-center">
            <AlertCircle className="w-8 h-8 text-amber-500" />
            <p className="text-xs text-slate-600 dark:text-zinc-400 max-w-sm">
              {loadError}
            </p>
            <button
              type="button"
              onClick={() => setRetryKey((k) => k + 1)}
              className="px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-medium transition-colors cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : isNotebook && parsedNotebook && viewTab === "rich" ? (
          <div className="p-3 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-black/[0.06] dark:border-white/[0.08] text-xs text-slate-500 dark:text-zinc-400">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-slate-800 dark:text-zinc-200">
                  Jupyter Notebook
                </span>
                <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-white/[0.08]">
                  kernel: {parsedNotebook.language}
                </span>
                <span className="font-mono text-[11px] hidden sm:inline">
                  nbformat {parsedNotebook.nbformat}
                </span>
              </div>
              <span className="font-mono text-[11px] tabular-nums">
                {parsedNotebook.cells.filter((c) => c.cellType === "code").length} code ·{" "}
                {parsedNotebook.cells.filter((c) => c.cellType === "markdown").length} markdown
              </span>
            </div>

            {parsedNotebook.cells.map((cell: ParsedNotebookCell, idx: number) => (
              <div
                key={`${cell.id}-${idx}`}
                className="rounded-xl border border-slate-200 dark:border-white/[0.08] bg-slate-50/70 dark:bg-zinc-900/50 overflow-hidden"
              >
                {cell.cellType === "markdown" ? (
                  <div className="p-4 sm:p-5 bg-white dark:bg-zinc-950/60">
                    <SafeMarkdownView source={cell.source} canSelect={allowDownload} />
                  </div>
                ) : (
                  <>
                    <div className="flex items-center justify-between px-3 py-1.5 bg-slate-100/80 dark:bg-white/[0.03] border-b border-slate-200/80 dark:border-white/[0.06] text-[11px] text-slate-500 dark:text-zinc-400">
                      <div className="flex items-center gap-2 font-mono tabular-nums">
                        <span className="text-red-600 dark:text-red-400 font-semibold">
                          In [{cell.executionCount ?? " "}]:
                        </span>
                        <span className="uppercase text-[10px]">
                          {cell.cellType === "raw" ? "raw" : parsedNotebook.language}
                        </span>
                      </div>
                      {allowDownload && cell.source.trim() && (
                        <button
                          type="button"
                          onClick={() => handleCopyText(cell.source, `cell-${idx}`)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.08] text-slate-600 dark:text-zinc-400 transition-colors cursor-pointer"
                          title="Copy cell source"
                        >
                          {copiedKey === `cell-${idx}` ? (
                            <Check className="w-3 h-3 text-emerald-500" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span>{copiedKey === `cell-${idx}` ? "Copied" : "Copy"}</span>
                        </button>
                      )}
                    </div>

                    <div className="py-2.5 overflow-x-auto bg-white dark:bg-[#090a0c]">
                      <HighlightedCodeBlock
                        code={cell.source}
                        language={parsedNotebook.language}
                        isWrapped={isWrapped}
                        canSelect={allowDownload}
                      />
                    </div>

                    {cell.outputs.length > 0 && (
                      <div className="border-t border-slate-200 dark:border-white/[0.08] bg-slate-50/90 dark:bg-black/60 p-3 space-y-2.5">
                        {cell.outputs.map((out, oIdx) => (
                          <div key={oIdx} className="space-y-2">
                            {out.type === "stream" && out.text && (
                              <pre
                                className={`p-2.5 rounded-lg font-mono text-[11px] leading-relaxed overflow-x-auto border ${
                                  out.name === "stderr"
                                    ? "bg-rose-500/10 border-rose-500/20 text-rose-700 dark:text-rose-300"
                                    : "bg-white dark:bg-zinc-950 border-black/[0.06] dark:border-white/[0.08] text-slate-700 dark:text-zinc-300"
                                } ${
                                  isWrapped ? "whitespace-pre-wrap break-words" : "whitespace-pre"
                                } ${allowDownload ? "select-text" : "select-none"}`}
                              >
                                {out.text}
                              </pre>
                            )}

                            {out.type === "error" && (
                              <pre
                                className={`p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/25 font-mono text-[11px] text-rose-700 dark:text-rose-300 overflow-x-auto ${
                                  allowDownload ? "select-text" : "select-none"
                                }`}
                              >
                                {[
                                  `${out.ename || "Error"}: ${out.evalue || ""}`,
                                  ...(out.traceback || []),
                                ].join("\n")}
                              </pre>
                            )}

                            {out.type === "display" && (
                              <>
                                {out.images?.map((img, iIdx) => (
                                  <div
                                    key={iIdx}
                                    className="p-2 rounded-lg bg-white border border-black/[0.08] inline-block max-w-full"
                                  >
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                      src={`data:${img.mime};base64,${img.base64}`}
                                      alt={`Cell ${idx + 1} output ${iIdx + 1}`}
                                      draggable={allowDownload}
                                      className="max-w-full h-auto block"
                                    />
                                  </div>
                                ))}

                                {out.tableRows && out.tableRows.length > 0 && (
                                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-zinc-950">
                                    <table className="w-full text-left border-collapse text-[11px] font-mono tabular-nums">
                                      {out.hasTableHeader && (
                                        <thead>
                                          <tr className="bg-slate-100 dark:bg-white/[0.05] border-b border-slate-200 dark:border-white/10 text-slate-700 dark:text-zinc-200">
                                            {out.tableRows[0].map((cellText, cIdx) => (
                                              <th key={cIdx} className="px-2.5 py-1.5 font-semibold whitespace-nowrap">
                                                {cellText}
                                              </th>
                                            ))}
                                          </tr>
                                        </thead>
                                      )}
                                      <tbody className="divide-y divide-slate-100 dark:divide-white/5 text-slate-700 dark:text-zinc-300">
                                        {(out.hasTableHeader ? out.tableRows.slice(1) : out.tableRows).map(
                                          (row, rIdx) => (
                                            <tr key={rIdx}>
                                              {row.map((cellText, cIdx) => (
                                                <td key={cIdx} className="px-2.5 py-1 whitespace-nowrap">
                                                  {cellText}
                                                </td>
                                              ))}
                                            </tr>
                                          )
                                        )}
                                      </tbody>
                                    </table>
                                  </div>
                                )}

                                {!out.tableRows && !out.images && out.text && (
                                  <pre
                                    className={`p-2.5 rounded-lg bg-white dark:bg-zinc-950 border border-black/[0.06] dark:border-white/[0.08] font-mono text-[11px] text-slate-700 dark:text-zinc-300 overflow-x-auto ${
                                      isWrapped ? "whitespace-pre-wrap break-words" : "whitespace-pre"
                                    } ${allowDownload ? "select-text" : "select-none"}`}
                                  >
                                    {out.text}
                                  </pre>
                                )}
                              </>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        ) : isMarkdown && viewTab === "rich" && content !== null ? (
          <div className="p-4 sm:p-6 max-w-4xl">
            <SafeMarkdownView source={truncatedRawContent} canSelect={allowDownload} />
          </div>
        ) : csvKind && parsedCsv && parsedCsv.length > 0 && viewTab === "rich" ? (
          <div className="overflow-auto">
            <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
              <thead>
                <tr className="sticky top-0 bg-slate-100 dark:bg-zinc-900 border-b border-slate-200 dark:border-white/10 text-slate-800 dark:text-zinc-200">
                  <th className="px-3 py-2 text-[11px] text-slate-400 dark:text-zinc-500 w-10 text-right select-none">
                    #
                  </th>
                  {parsedCsv[0].map((col, cIdx) => (
                    <th key={cIdx} className="px-3 py-2 font-semibold whitespace-nowrap">
                      {col || `Column ${cIdx + 1}`}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/5 text-slate-700 dark:text-zinc-300">
                {parsedCsv.slice(1).map((row, rIdx) => (
                  <tr key={rIdx} className="hover:bg-slate-50 dark:hover:bg-white/[0.02]">
                    <td className="px-3 py-1.5 text-[11px] text-slate-400 dark:text-zinc-600 text-right select-none">
                      {rIdx + 1}
                    </td>
                    {row.map((val, cIdx) => (
                      <td key={cIdx} className="px-3 py-1.5 whitespace-nowrap">
                        {val}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="py-3">
            {isTruncatedRaw && (
              <div className="mx-3 mb-3 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs text-amber-700 dark:text-amber-300">
                Showing first 512 KB of large file. Download to view full content.
              </div>
            )}
            <HighlightedCodeBlock
              code={truncatedRawContent}
              language={languageLabel}
              isWrapped={isWrapped}
              canSelect={allowDownload}
            />
          </div>
        )}
      </div>
    </div>
  );
};
