export const MAX_FILE_SIZE = 10 * 1024 * 1024;
export const MAX_TEXT_SIZE = 64 * 1024;
export const MAX_ATTEMPTS = 3;

export const ALLOWED_FILE_EXTENSIONS = Object.freeze([
  ".csv",
  ".tsv",
  ".xlsx",
  ".pdf",
  ".json",
  ".txt",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
]);

export const DEFAULT_CONFIG = Object.freeze({
  API_BASE_URL: "http://127.0.0.1:18130",
  SUPABASE_URL: "",
  SUPABASE_PUBLISHABLE_KEY: "",
  TURNSTILE_SITE_KEY: "",
});

const HTML_ESCAPES = Object.freeze({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
});

/** Escape text before it is used in HTML. */
export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);
}

/** Extract a portfolio request without treating an explicit null as a fallback. */
export function extractRequest(data) {
  if (!data || typeof data !== "object") return null;
  if (Object.prototype.hasOwnProperty.call(data, "request")) return data.request ?? null;
  if (Object.prototype.hasOwnProperty.call(data, "data")) return data.data ?? null;
  if (data.status || data.id || data.request_id) return data;
  return null;
}

function inlineMarkdown(value) {
  const codeSpans = [];
  let result = value.replace(/`([^`\n]+)`/g, (_match, code) => {
    const index = codeSpans.push(`<code>${code}</code>`) - 1;
    // Private-use sentinels keep code spans out of the other inline transforms.
    return `\uE000${index}\uE001`;
  });

  result = result
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(/_([^_]+)_/g, "<em>$1</em>");

  return result.replace(/\uE000(\d+)\uE001/g, (_match, index) => codeSpans[Number(index)] ?? "");
}

function splitTableRow(line) {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|")) row = row.slice(0, -1);
  return row.split("|").map((cell) => cell.trim());
}

function tableAlignments(line) {
  const cells = splitTableRow(line);
  if (cells.length === 0 || !cells.every((cell) => /^:?-{3,}:?$/.test(cell))) return null;
  return cells.map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return "";
  });
}

function isTableStart(lines, index) {
  if (index + 1 >= lines.length || !lines[index].includes("|")) return false;
  const alignments = tableAlignments(lines[index + 1]);
  if (!alignments) return false;
  return splitTableRow(lines[index]).length === alignments.length;
}

function isBlockStart(lines, index) {
  const line = lines[index];
  if (/^\s*&gt;\s?/.test(line)) return true;
  if (/^\s*(?:`{3,}|~{3,})/.test(line)) return true;
  if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return true;
  if (/^\s*#{1,6}\s+/.test(line)) return true;
  if (/^\s*(?:[-+*]\s+|\d+[.)]\s+)/.test(line)) return true;
  return isTableStart(lines, index);
}

function tableHtml(lines, startIndex, alignments) {
  const headers = splitTableRow(lines[startIndex]);
  const headerCells = headers
    .map((cell, index) => {
      const alignment = alignments[index] ? ` class="align-${alignments[index]}"` : "";
      return `<th${alignment}>${inlineMarkdown(cell)}</th>`;
    })
    .join("");
  const rows = [];
  let index = startIndex + 2;

  while (index < lines.length && lines[index].trim() && lines[index].includes("|")) {
    const cells = splitTableRow(lines[index]);
    const bodyCells = headers
      .map((_header, cellIndex) => {
        const alignment = alignments[cellIndex] ? ` class="align-${alignments[cellIndex]}"` : "";
        return `<td${alignment}>${inlineMarkdown(cells[cellIndex] ?? "")}</td>`;
      })
      .join("");
    rows.push(`<tr>${bodyCells}</tr>`);
    index += 1;
  }

  return {
    html: `<div class="table-wrap"><table><thead><tr>${headerCells}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`,
    nextIndex: index,
  };
}

/**
 * Render the small, safe Markdown subset used by Harbor reports.
 * Raw HTML is escaped before any Markdown-to-HTML transformation.
 */
export function renderMarkdown(markdown) {
  const source = escapeHtml(markdown).replace(/\r\n?/g, "\n");
  const lines = source.split("\n");
  const output = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      const marker = fence[1][0];
      const minimumLength = fence[1].length;
      const closingFence = new RegExp(`^\\s*${marker}{${minimumLength},}\\s*$`);
      const codeLines = [];
      index += 1;
      while (index < lines.length && !closingFence.test(lines[index])) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      const trailingNewline = codeLines.length > 0 ? "\n" : "";
      output.push(`<pre><code>${codeLines.join("\n")}${trailingNewline}</code></pre>`);
      continue;
    }

    if (/^\s*&gt;\s?(.*)$/.test(line)) {
      const quoteLines = [];
      while (index < lines.length) {
        const quoteLine = lines[index].match(/^\s*&gt;\s?(.*)$/);
        if (!quoteLine) break;
        quoteLines.push(quoteLine[1]);
        index += 1;
      }
      output.push(`<blockquote><p>${inlineMarkdown(quoteLines.join(" "))}</p></blockquote>`);
      continue;
    }

    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      output.push("<hr>");
      index += 1;
      continue;
    }

    const heading = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      output.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }

    if (isTableStart(lines, index)) {
      const alignments = tableAlignments(lines[index + 1]);
      const table = tableHtml(lines, index, alignments);
      output.push(table.html);
      index = table.nextIndex;
      continue;
    }

    const bullet = line.match(/^\s*[-+*]\s+(.+)$/);
    const numbered = line.match(/^\s*(\d+)[.)]\s+(.+)$/);
    if (bullet || numbered) {
      const ordered = Boolean(numbered);
      const start = numbered ? Number(numbered[1]) : 1;
      const items = [];
      while (index < lines.length) {
        const item = lines[index].match(ordered ? /^\s*\d+[.)]\s+(.+)$/ : /^\s*[-+*]\s+(.+)$/);
        if (!item) break;
        items.push(`<li>${inlineMarkdown(item[1])}</li>`);
        index += 1;
      }
      const tag = ordered ? "ol" : "ul";
      const startAttribute = ordered && start !== 1 ? ` start="${start}"` : "";
      output.push(`<${tag}${startAttribute}>${items.join("")}</${tag}>`);
      continue;
    }

    const paragraph = [line.trim()];
    index += 1;
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines, index)) {
      paragraph.push(lines[index].trim());
      index += 1;
    }
    output.push(`<p>${inlineMarkdown(paragraph.join(" "))}</p>`);
  }

  return output.join("\n");
}

/** Normalize browser configuration without retaining unknown or unsafe values. */
export function normalizeConfig(config = {}) {
  const source = config && typeof config === "object" ? config : {};
  const cleanUrl = (value, fallback = "") => {
    if (typeof value !== "string") return fallback;
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    return trimmed.replace(/\/+$/, "");
  };

  return Object.freeze({
    API_BASE_URL: cleanUrl(source.API_BASE_URL, DEFAULT_CONFIG.API_BASE_URL),
    SUPABASE_URL: cleanUrl(source.SUPABASE_URL),
    SUPABASE_PUBLISHABLE_KEY: typeof source.SUPABASE_PUBLISHABLE_KEY === "string"
      ? source.SUPABASE_PUBLISHABLE_KEY.trim()
      : "",
    TURNSTILE_SITE_KEY: typeof source.TURNSTILE_SITE_KEY === "string"
      ? source.TURNSTILE_SITE_KEY.trim()
      : "",
  });
}

function validationResult(valid, error = "") {
  return { valid, ok: valid, error };
}

function utf8Length(value) {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(value).length;
  return new Blob([value]).size;
}

/**
 * Validate either a File-like object, a text value, or { file, text }.
 * The returned object contains `valid` (and an alias `ok`) plus a safe error message.
 */
export function validateFileChoice(choice, text = "") {
  let file = null;
  let textValue = text;

  if (
    choice &&
    typeof choice === "object" &&
    !("name" in choice) &&
    (Object.prototype.hasOwnProperty.call(choice, "file") ||
      Object.prototype.hasOwnProperty.call(choice, "text"))
  ) {
    file = choice.file ?? null;
    textValue = choice.text ?? "";
  } else if (typeof choice === "string") {
    textValue = choice;
  } else if (choice) {
    file = choice;
  }

  if (file) {
    const name = typeof file.name === "string" ? file.name : "";
    const extension = name.includes(".") ? `.${name.split(".").pop().toLowerCase()}` : "";
    if (!ALLOWED_FILE_EXTENSIONS.includes(extension)) {
      return validationResult(false, "Choose a CSV, TSV, XLSX, PDF, JSON, TXT, PNG, JPG, JPEG, or WebP file.");
    }
    if (!Number.isFinite(Number(file.size)) || Number(file.size) < 0) {
      return validationResult(false, "The selected file could not be read.");
    }
    if (Number(file.size) > MAX_FILE_SIZE) {
      return validationResult(false, "Files must be 10 MiB or smaller.");
    }
    return validationResult(true);
  }

  if (typeof textValue !== "string" || textValue.length === 0) {
    return validationResult(false, "Choose a file or paste your holdings.");
  }
  if (utf8Length(textValue) > MAX_TEXT_SIZE) {
    return validationResult(false, "Pasted holdings must be 64 KiB or smaller.");
  }
  return validationResult(true);
}

/** Build the multipart body shared by the browser and Node tests. */
export function buildSubmissionFormData(options = {}, questionArgument, fileArgument, textArgument) {
  const settings = typeof options === "string"
    ? { turnstileToken: options, question: questionArgument, file: fileArgument, text: textArgument }
    : options ?? {};
  const form = new FormData();
  const token = settings.turnstileToken ?? settings.turnstile_token ?? settings.token ?? "";
  const question = settings.question ?? "";
  const file = settings.file ?? null;
  const text = settings.text ?? "";

  form.append("turnstile_token", String(token));
  form.append("question", String(question));
  if (file) form.append("file", file);
  else form.append("text", String(text));
  return form;
}

/** Return user-facing copy for every portfolio status, including resubmission. */
export function formatStatusCopy(statusOrRequest, details = {}) {
  const request = statusOrRequest && typeof statusOrRequest === "object"
    ? statusOrRequest
    : {
        ...(details && typeof details === "object" ? details : {}),
        ...(typeof details === "number" ? { queue_position: details } : {}),
        status: statusOrRequest,
      };
  const status = request.status;
  const hint = typeof request.error_hint === "string" && request.error_hint ? ` ${request.error_hint}` : "";
  const attempts = Number.isFinite(Number(request.screening_attempts))
    ? Number(request.screening_attempts)
    : null;

  switch (status) {
    case "Accepted":
      return "Portfolio accepted for review.";
    case "Screening":
      return "Your portfolio is being screened.";
    case "NeedsResubmit": {
      const attemptCopy = attempts === null
        ? ""
        : ` Attempts used: ${attempts} of ${MAX_ATTEMPTS}; ${Math.max(MAX_ATTEMPTS - attempts, 0)} remaining.`;
      return `Additional information is needed. Please resubmit.${hint}${attemptCopy}`;
    }
    case "Queued": {
      const position = Number(request.queue_position);
      return Number.isFinite(position) && position > 0
        ? `Position #${position} in queue`
        : "You are in the review queue.";
    }
    case "Analyzing":
      return "Your portfolio is being analyzed.";
    case "Ready":
      return "Your portfolio report is ready.";
    case "Rejected":
      return `Your portfolio was rejected.${hint}`;
    case "Failed":
      return `Something went wrong while processing your portfolio.${hint}`;
    default:
      return "Status unavailable. Please refresh and try again.";
  }
}
