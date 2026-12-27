import test from "node:test";
import assert from "node:assert/strict";

import {
  ALLOWED_FILE_EXTENSIONS,
  MAX_FILE_SIZE,
  MAX_TEXT_SIZE,
  buildSubmissionFormData,
  escapeHtml,
  extractRequest,
  formatStatusCopy,
  normalizeConfig,
  renderMarkdown,
  validateFileChoice,
} from "../lib.js";

test("escapeHtml escapes every HTML metacharacter", () => {
  assert.equal(escapeHtml(`&<>"'`), "&amp;&lt;&gt;&quot;&#39;");
});

test("extractRequest handles wrapped and explicit null responses", () => {
  assert.equal(extractRequest({ email: "qa@example.test", request: null }), null);
  const request = { id: "1", status: "Ready" };
  assert.equal(extractRequest({ email: "qa@example.test", request }), request);
  assert.equal(extractRequest({ data: null }), null);
  const queued = { status: "Queued" };
  assert.equal(extractRequest(queued), queued);
});

test("renderMarkdown neutralizes raw HTML and renders safe Markdown", () => {
  const html = renderMarkdown(`# Hello

<script>alert(1)</script>
<img src=x onerror="alert(1)">

**bold** and *italic* with \`inline <code>\`

- first
- second

1. one
2. two

\`\`\`js
const value = "<tag>";
\`\`\`

---

| Asset | Quantity |
| :--- | ---: |
| BTC | 2 |`);

  assert.match(html, /<h1>Hello<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<code>inline &lt;code&gt;<\/code>/);
  assert.match(html, /<ul><li>first<\/li><li>second<\/li><\/ul>/);
  assert.match(html, /<ol><li>one<\/li><li>two<\/li><\/ol>/);
  assert.match(html, /<pre><code>const value = &quot;&lt;tag&gt;&quot;;\n<\/code><\/pre>/);
  assert.match(html, /<hr>/);
  assert.match(html, /<div class="table-wrap"><table>/);
  assert.match(html, /class="align-left"/);
  assert.match(html, /class="align-right"/);
  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /<img/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
});

test("renderMarkdown renders blockquotes without raw HTML", () => {
  const html = renderMarkdown("> **Informational Notice:** <script>x</script>");
  assert.equal(
    html,
    "<blockquote><p><strong>Informational Notice:</strong> &lt;script&gt;x&lt;/script&gt;</p></blockquote>",
  );
  assert.doesNotMatch(html, /<script>/i);
});

test("buildSubmissionFormData creates file and text multipart choices", () => {
  const file = new File(["AAPL,10\n"], "holdings.csv", { type: "text/csv" });
  const fileForm = buildSubmissionFormData({
    turnstileToken: "captcha-token",
    question: "Review my options",
    file,
  });
  assert.ok(fileForm instanceof FormData);
  assert.equal(fileForm.get("turnstile_token"), "captcha-token");
  assert.equal(fileForm.get("question"), "Review my options");
  assert.equal(fileForm.get("file").name, "holdings.csv");
  assert.equal(fileForm.get("text"), null);

  const textForm = buildSubmissionFormData({
    turnstile_token: "another-token",
    text: "BTC 2\nUSD 100",
  });
  assert.equal(textForm.get("turnstile_token"), "another-token");
  assert.equal(textForm.get("text"), "BTC 2\nUSD 100");
  assert.equal(textForm.get("file"), null);
  assert.equal(textForm.get("question"), "");
});

test("validateFileChoice accepts supported files and enforces size limits", () => {
  for (const extension of ALLOWED_FILE_EXTENSIONS) {
    const result = validateFileChoice({ name: `holdings${extension.toUpperCase()}`, size: 12 });
    assert.equal(result.valid, true, extension);
  }
  assert.equal(validateFileChoice({ name: "holdings.csv", size: MAX_FILE_SIZE }).valid, true);
  assert.equal(validateFileChoice({ name: "holdings.exe", size: 12 }).valid, false);
  assert.equal(validateFileChoice({ name: "holdings.csv", size: MAX_FILE_SIZE + 1 }).valid, false);
  assert.equal(validateFileChoice("BTC 2").valid, true);
  assert.equal(validateFileChoice("x".repeat(MAX_TEXT_SIZE + 1)).valid, false);
  assert.equal(validateFileChoice({ file: null, text: "" }).valid, false);
});

test("formatStatusCopy handles all portfolio statuses", () => {
  const statuses = [
    "Accepted",
    "Screening",
    "NeedsResubmit",
    "Queued",
    "Analyzing",
    "Ready",
    "Rejected",
    "Failed",
  ];
  for (const status of statuses) {
    assert.equal(typeof formatStatusCopy(status), "string", status);
    assert.ok(formatStatusCopy(status).length > 0, status);
  }
  assert.equal(formatStatusCopy("Queued", { queue_position: 2 }), "Position #2 in queue");
  assert.match(formatStatusCopy({ status: "Queued" }), /review queue/);
  assert.match(
    formatStatusCopy({ status: "NeedsResubmit", screening_attempts: 1, error_hint: "Add cash" }),
    /Add cash.*Attempts used: 1 of 3; 2 remaining/,
  );
});

test("normalizeConfig supplies safe local defaults and trims URLs", () => {
  assert.deepEqual(normalizeConfig(), {
    API_BASE_URL: "http://127.0.0.1:18130",
    SUPABASE_URL: "",
    SUPABASE_PUBLISHABLE_KEY: "",
    TURNSTILE_SITE_KEY: "",
  });
  const config = normalizeConfig({
    API_BASE_URL: "https://api.example.com/",
    SUPABASE_URL: "https://example.supabase.co/",
    SUPABASE_PUBLISHABLE_KEY: " public-key ",
  });
  assert.equal(config.API_BASE_URL, "https://api.example.com");
  assert.equal(config.SUPABASE_URL, "https://example.supabase.co");
  assert.equal(config.SUPABASE_PUBLISHABLE_KEY, "public-key");
});
