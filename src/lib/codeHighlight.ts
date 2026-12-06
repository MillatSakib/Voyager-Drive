export type CodeTokenKind =
  | "plain"
  | "comment"
  | "string"
  | "keyword"
  | "number"
  | "constant"
  | "property"
  | "tag";

export interface CodeToken {
  kind: CodeTokenKind;
  value: string;
}

export interface ParsedNotebookOutput {
  type: "stream" | "error" | "display";
  name?: string;
  text?: string;
  images?: Array<{ mime: string; base64: string }>;
  tableRows?: string[][];
  hasTableHeader?: boolean;
  ename?: string;
  evalue?: string;
  traceback?: string[];
}

export interface ParsedNotebookCell {
  id: string;
  cellType: "code" | "markdown" | "raw";
  source: string;
  executionCount: number | null;
  outputs: ParsedNotebookOutput[];
}

export interface ParsedNotebook {
  language: string;
  nbformat: string;
  cells: ParsedNotebookCell[];
}

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  ipynb: "Jupyter Notebook",
  py: "Python",
  pyw: "Python",
  pyi: "Python",
  pyx: "Cython",
  js: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  jsx: "JSX",
  ts: "TypeScript",
  mts: "TypeScript",
  cts: "TypeScript",
  tsx: "TSX",
  html: "HTML",
  htm: "HTML",
  xhtml: "XHTML",
  css: "CSS",
  scss: "SCSS",
  sass: "Sass",
  less: "Less",
  vue: "Vue",
  svelte: "Svelte",
  astro: "Astro",
  json: "JSON",
  jsonc: "JSONC",
  json5: "JSON5",
  jsonl: "JSON Lines",
  ndjson: "NDJSON",
  md: "Markdown",
  mdx: "MDX",
  markdown: "Markdown",
  rmd: "R Markdown",
  qmd: "Quarto",
  c: "C",
  h: "C/C++ Header",
  cc: "C++",
  cpp: "C++",
  cxx: "C++",
  hpp: "C++ Header",
  hh: "C++ Header",
  hxx: "C++ Header",
  cs: "C#",
  csx: "C# Script",
  java: "Java",
  kt: "Kotlin",
  kts: "Kotlin",
  scala: "Scala",
  groovy: "Groovy",
  gradle: "Gradle",
  go: "Go",
  rs: "Rust",
  rb: "Ruby",
  php: "PHP",
  swift: "Swift",
  dart: "Dart",
  r: "R",
  jl: "Julia",
  lua: "Lua",
  pl: "Perl",
  ex: "Elixir",
  exs: "Elixir",
  erl: "Erlang",
  hs: "Haskell",
  ml: "OCaml",
  elm: "Elm",
  zig: "Zig",
  nim: "Nim",
  sol: "Solidity",
  cu: "CUDA",
  cuh: "CUDA Header",
  wgsl: "WGSL",
  hlsl: "HLSL",
  glsl: "GLSL",
  sql: "SQL",
  psql: "PostgreSQL",
  mysql: "MySQL",
  prisma: "Prisma",
  graphql: "GraphQL",
  gql: "GraphQL",
  proto: "Protobuf",
  sh: "Shell",
  bash: "Bash",
  zsh: "Zsh",
  fish: "Fish",
  ps1: "PowerShell",
  bat: "Batch",
  cmd: "Batch",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  ini: "INI",
  cfg: "Config",
  conf: "Config",
  env: "Dotenv",
  properties: "Properties",
  xml: "XML",
  tex: "LaTeX",
  bib: "BibTeX",
  csv: "CSV",
  tsv: "TSV",
  txt: "Plain Text",
  log: "Log",
  diff: "Diff",
  patch: "Patch",
  tf: "Terraform",
  hcl: "HCL",
  nix: "Nix",
  cmake: "CMake",
  dockerfile: "Dockerfile",
};

export function detectCodeLanguageLabel(filename: string, mime?: string): string {
  const clean = filename.split("?")[0].split("#")[0];
  const base = (clean.split("/").pop() || clean).toLowerCase().trim();
  if (base === "dockerfile" || base === "containerfile") return "Dockerfile";
  if (base === "makefile" || base === "gnumakefile") return "Makefile";
  if (base === ".env" || base.startsWith(".env.")) return "Dotenv";
  if (base === ".gitignore" || base === ".dockerignore") return "Ignore Rules";
  const dotIdx = base.lastIndexOf(".");
  const ext = dotIdx > 0 ? base.slice(dotIdx + 1) : "";
  if (ext && EXTENSION_LANGUAGE_MAP[ext]) return EXTENSION_LANGUAGE_MAP[ext];
  if (mime === "application/x-ipynb+json") return "Jupyter Notebook";
  if (mime === "application/json") return "JSON";
  if (mime === "text/markdown") return "Markdown";
  if (mime === "text/csv") return "CSV";
  if (mime && mime.startsWith("text/")) return "Text";
  return "Source Code";
}

export function isNotebookFilename(filename: string, mime?: string): boolean {
  const lower = filename.toLowerCase().split("?")[0];
  return lower.endsWith(".ipynb") || mime === "application/x-ipynb+json";
}

export function isMarkdownFilename(filename: string): boolean {
  const lower = filename.toLowerCase().split("?")[0];
  return lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".mdx");
}

export function isCsvFilename(filename: string): "csv" | "tsv" | null {
  const lower = filename.toLowerCase().split("?")[0];
  if (lower.endsWith(".csv")) return "csv";
  if (lower.endsWith(".tsv")) return "tsv";
  return null;
}

export function stripAnsiCodes(input: string): string {
  return input.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

function normalizeCellSource(raw: unknown): string {
  if (Array.isArray(raw)) {
    return raw.map((item) => (typeof item === "string" ? item : String(item ?? ""))).join("");
  }
  return typeof raw === "string" ? raw : "";
}

function parseSafeHtmlTable(html: string): { rows: string[][]; hasHeader: boolean } | null {
  if (typeof DOMParser === "undefined" || !/<table[\s>]/i.test(html)) return null;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");
    const table = doc.querySelector("table");
    if (!table) return null;
    const rows: string[][] = [];
    let hasHeader = false;

    const trEls = Array.from(table.querySelectorAll("tr")).slice(0, 60);
    for (let idx = 0; idx < trEls.length; idx++) {
      const tr = trEls[idx];
      const cellEls = Array.from(tr.children).filter(
        (el) => el.tagName === "TH" || el.tagName === "TD"
      );
      if (cellEls.length === 0) continue;
      if (idx === 0 && cellEls.some((el) => el.tagName === "TH") && tr.closest("thead")) {
        hasHeader = true;
      } else if (idx === 0 && cellEls.every((el) => el.tagName === "TH")) {
        hasHeader = true;
      }
      rows.push(cellEls.slice(0, 25).map((el) => (el.textContent || "").replace(/\s+/g, " ").trim()));
    }
    return rows.length > 0 ? { rows, hasHeader } : null;
  } catch {
    return null;
  }
}

export function parseJupyterNotebook(rawText: string): ParsedNotebook | null {
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.cells)) {
      return null;
    }

    const kernelLang =
      parsed.metadata?.kernelspec?.language ||
      parsed.metadata?.language_info?.name ||
      "python";
    const nbformat =
      typeof parsed.nbformat === "number"
        ? `${parsed.nbformat}.${parsed.nbformat_minor ?? 0}`
        : "4.0";

    const cells: ParsedNotebookCell[] = parsed.cells.map(
      (rawCell: Record<string, unknown>, idx: number) => {
        const cellTypeRaw = rawCell?.cell_type;
        const cellType: ParsedNotebookCell["cellType"] =
          cellTypeRaw === "code" || cellTypeRaw === "markdown" ? cellTypeRaw : "raw";
        const source = normalizeCellSource(rawCell?.source);
        const executionCount =
          typeof rawCell?.execution_count === "number" ? rawCell.execution_count : null;

        const outputs: ParsedNotebookOutput[] = [];
        if (Array.isArray(rawCell?.outputs)) {
          for (const outRaw of rawCell.outputs) {
            if (!outRaw || typeof outRaw !== "object") continue;
            const out = outRaw as Record<string, unknown>;
            const outType = out.output_type;
            if (outType === "stream") {
              const text = normalizeCellSource(out.text);
              if (text) {
                outputs.push({
                  type: "stream",
                  name: out.name === "stderr" ? "stderr" : "stdout",
                  text: stripAnsiCodes(text),
                });
              }
            } else if (outType === "error") {
              const tb = Array.isArray(out.traceback)
                ? out.traceback.map((line: unknown) => stripAnsiCodes(String(line ?? "")))
                : [];
              outputs.push({
                type: "error",
                ename: typeof out.ename === "string" ? out.ename : "Error",
                evalue: typeof out.evalue === "string" ? stripAnsiCodes(out.evalue) : "",
                traceback: tb,
              });
            } else if (outType === "execute_result" || outType === "display_data") {
              const data =
                out.data && typeof out.data === "object"
                  ? (out.data as Record<string, unknown>)
                  : {};
              const images: Array<{ mime: string; base64: string }> = [];
              for (const mime of ["image/png", "image/jpeg", "image/webp", "image/gif"]) {
                const rawImg = data[mime];
                if (rawImg) {
                  const joined = normalizeCellSource(rawImg).replace(/\s+/g, "");
                  if (/^[A-Za-z0-9+/=]+$/.test(joined) && joined.length > 0) {
                    images.push({ mime, base64: joined });
                  }
                }
              }
              let tableRows: string[][] | undefined;
              let hasTableHeader: boolean | undefined;
              const rawHtml = data["text/html"] ? normalizeCellSource(data["text/html"]) : "";
              if (rawHtml) {
                const parsedTable = parseSafeHtmlTable(rawHtml);
                if (parsedTable) {
                  tableRows = parsedTable.rows;
                  hasTableHeader = parsedTable.hasHeader;
                }
              }
              const plainText = data["text/plain"]
                ? stripAnsiCodes(normalizeCellSource(data["text/plain"]))
                : "";
              if (images.length > 0 || tableRows || plainText) {
                outputs.push({
                  type: "display",
                  images: images.length > 0 ? images : undefined,
                  tableRows,
                  hasTableHeader,
                  text: plainText || undefined,
                });
              }
            }
          }
        }

        return {
          id: typeof rawCell?.id === "string" && rawCell.id ? rawCell.id : `cell-${idx}`,
          cellType,
          source,
          executionCount,
          outputs,
        };
      }
    );

    return {
      language: String(kernelLang),
      nbformat,
      cells,
    };
  } catch {
    return null;
  }
}

export function parseCsvRows(rawText: string, delimiter: "," | "\t", maxRows = 500): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < rawText.length; i++) {
    const ch = rawText[i];
    if (delimiter === ",") {
      if (inQuotes) {
        if (ch === '"' && rawText[i + 1] === '"') {
          field += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          field += ch;
        }
        continue;
      }
      if (ch === '"') {
        inQuotes = true;
        continue;
      }
    }

    if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r" && rawText[i + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
      if (rows.length >= maxRows) return rows;
    } else if (ch === "\n" || ch === "\r") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      if (rows.length >= maxRows) return rows;
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const KEYWORD_SET = new Set([
  // Common across Python, JS/TS, C/C++, Java, Go, Rust, SQL, Bash
  "import", "from", "export", "default", "as", "package", "module", "use", "using", "namespace", "include",
  "def", "fn", "func", "function", "class", "struct", "enum", "interface", "type", "trait", "impl", "extends", "implements",
  "const", "let", "var", "val", "mut", "pub", "public", "private", "protected", "static", "final", "readonly", "async", "await", "yield",
  "return", "if", "elif", "else", "for", "while", "do", "loop", "break", "continue", "switch", "case", "match", "try", "catch", "except", "finally", "raise", "throw", "with", "lambda", "pass", "in", "is", "not", "and", "or", "new", "delete", "typeof", "instanceof", "sizeof", "defer", "go", "select",
  "SELECT", "FROM", "WHERE", "JOIN", "LEFT", "RIGHT", "INNER", "ON", "GROUP", "BY", "ORDER", "LIMIT", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "TABLE", "ALTER", "DROP", "AS", "AND", "OR", "NOT", "IN", "IS", "NULL", "ASC", "DESC",
  "fi", "then", "done", "esac", "echo", "local",
]);

const CONSTANT_SET = new Set([
  "true", "false", "null", "undefined", "NaN", "Infinity",
  "True", "False", "None", "self", "cls", "this", "super", "nil",
  "TRUE", "FALSE", "NULL",
]);

export function tokenizeCodeLine(line: string, languageHint: string): CodeToken[] {
  if (!line) return [];
  const lowerLang = languageHint.toLowerCase();
  const isHashCommentLang =
    lowerLang.includes("python") ||
    lowerLang.includes("shell") ||
    lowerLang.includes("bash") ||
    lowerLang.includes("zsh") ||
    lowerLang.includes("yaml") ||
    lowerLang.includes("toml") ||
    lowerLang.includes("ruby") ||
    lowerLang.includes("r") ||
    lowerLang.includes("docker") ||
    lowerLang.includes("make") ||
    lowerLang.includes("dotenv") ||
    lowerLang.includes("config") ||
    lowerLang.includes("ini") ||
    lowerLang.includes("perl") ||
    lowerLang.includes("julia");
  const isSql = lowerLang.includes("sql");
  const isMarkup = lowerLang.includes("html") || lowerLang.includes("xml") || lowerLang.includes("svg");
  const isJson = lowerLang.includes("json");

  const tokens: CodeToken[] = [];
  let i = 0;

  const pushPlain = (text: string) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === "plain") {
      prev.value += text;
    } else {
      tokens.push({ kind: "plain", value: text });
    }
  };

  while (i < line.length) {
    const ch = line[i];

    // Comments
    if (
      (!isMarkup && !isJson && ch === "/" && line[i + 1] === "/") ||
      (isHashCommentLang && ch === "#") ||
      (isSql && ch === "-" && line[i + 1] === "-") ||
      (ch === "/" && line[i + 1] === "*" && line.indexOf("*/", i + 2) === -1)
    ) {
      tokens.push({ kind: "comment", value: line.slice(i) });
      break;
    }

    if (ch === "/" && line[i + 1] === "*") {
      const closeIdx = line.indexOf("*/", i + 2);
      if (closeIdx !== -1) {
        tokens.push({ kind: "comment", value: line.slice(i, closeIdx + 2) });
        i = closeIdx + 2;
        continue;
      }
    }

    if (isMarkup && line.startsWith("<!--", i)) {
      const closeIdx = line.indexOf("-->", i + 4);
      const end = closeIdx === -1 ? line.length : closeIdx + 3;
      tokens.push({ kind: "comment", value: line.slice(i, end) });
      i = end;
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'" || (!isSql && !isMarkup && ch === "`")) {
      const quote = ch;
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === "\\" && j + 1 < line.length) {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      const strVal = line.slice(i, j);
      // JSON property detection when followed by ':'
      const restTrimmed = line.slice(j).trimStart();
      if ((isJson || lowerLang.includes("type") || lowerLang.includes("script")) && restTrimmed.startsWith(":")) {
        tokens.push({ kind: "property", value: strVal });
      } else {
        tokens.push({ kind: "string", value: strVal });
      }
      i = j;
      continue;
    }

    // Markup tags
    if (isMarkup && ch === "<") {
      const match = line.slice(i).match(/^<\/?[A-Za-z][A-Za-z0-9:_-]*/);
      if (match) {
        tokens.push({ kind: "tag", value: match[0] });
        i += match[0].length;
        continue;
      }
    }

    // Decorators / attributes
    if (ch === "@" && /[A-Za-z_]/.test(line[i + 1] || "")) {
      let j = i + 1;
      while (j < line.length && /[A-Za-z0-9_.]/.test(line[j])) j++;
      tokens.push({ kind: "tag", value: line.slice(i, j) });
      i = j;
      continue;
    }

    // Numbers
    if (
      /[0-9]/.test(ch) &&
      (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))
    ) {
      const match = line.slice(i).match(/^(0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(\.[\d_]+)?([eE][+-]?\d+)?)/);
      if (match) {
        tokens.push({ kind: "number", value: match[0] });
        i += match[0].length;
        continue;
      }
    }

    // Identifiers / keywords
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /[A-Za-z0-9_$]/.test(line[j])) j++;
      const word = line.slice(i, j);
      if (CONSTANT_SET.has(word)) {
        tokens.push({ kind: "constant", value: word });
      } else if (KEYWORD_SET.has(word) || (isSql && KEYWORD_SET.has(word.toUpperCase()))) {
        tokens.push({ kind: "keyword", value: word });
      } else {
        pushPlain(word);
      }
      i = j;
      continue;
    }

    pushPlain(ch);
    i++;
  }

  return tokens;
}
