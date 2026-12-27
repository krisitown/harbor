import {
  MAX_ATTEMPTS,
  buildSubmissionFormData,
  extractRequest,
  formatStatusCopy,
  normalizeConfig,
  renderMarkdown,
  validateFileChoice,
} from "./lib.js";

const ACTIVE_STATUSES = new Set(["Accepted", "Screening", "Queued", "Analyzing"]);
const STORAGE_KEYS = Object.freeze({
  accessToken: "harbor.access_token",
  refreshToken: "harbor.refresh_token",
  email: "harbor.email",
});

const isBrowser = typeof window !== "undefined" && typeof document !== "undefined";

// Keeping all DOM work behind this guard lets Node import app.js for syntax checks.
if (isBrowser) {
  const state = {
    config: normalizeConfig(window.HARBOR_CONFIG),
    session: { accessToken: "", refreshToken: "", email: "" },
    request: null,
    reportMarkdown: "",
    mode: "upload",
    file: null,
    turnstileTokens: { signin: "", submit: "" },
    turnstileWidgets: {},
    turnstilePromise: null,
    pollTimer: null,
    pollInFlight: false,
  };

  const byId = (id) => document.getElementById(id);

  function readSession() {
    try {
      return {
        accessToken: window.sessionStorage.getItem(STORAGE_KEYS.accessToken) || "",
        refreshToken: window.sessionStorage.getItem(STORAGE_KEYS.refreshToken) || "",
        email: window.sessionStorage.getItem(STORAGE_KEYS.email) || "",
      };
    } catch {
      return { accessToken: "", refreshToken: "", email: "" };
    }
  }

  function saveSession(session) {
    state.session = {
      accessToken: session.accessToken || "",
      refreshToken: session.refreshToken || "",
      email: session.email || state.session.email || "",
    };
    try {
      for (const [key, value] of Object.entries({
        [STORAGE_KEYS.accessToken]: state.session.accessToken,
        [STORAGE_KEYS.refreshToken]: state.session.refreshToken,
        [STORAGE_KEYS.email]: state.session.email,
      })) {
        if (value) window.sessionStorage.setItem(key, value);
        else window.sessionStorage.removeItem(key);
      }
    } catch {
      // The in-memory session still works when storage is unavailable.
    }
  }

  function clearSession() {
    state.session = { accessToken: "", refreshToken: "", email: "" };
    try {
      Object.values(STORAGE_KEYS).forEach((key) => window.sessionStorage.removeItem(key));
    } catch {
      // Ignore storage restrictions; the in-memory session is cleared above.
    }
  }

  function showNotice(message, isError = false) {
    const notice = byId("status-notice");
    notice.textContent = message;
    notice.classList.toggle("error-notice", isError);
    notice.hidden = !message;
  }

  function showView(view) {
    for (const name of ["signin", "submit", "status"]) {
      byId(`view-${name}`).hidden = name !== view;
    }
    byId("sign-out-button").hidden = !state.session.accessToken;
    if (view !== "signin") byId("email-otp").value = "";
    if (state.config.TURNSTILE_SITE_KEY && (view === "signin" || view === "submit")) {
      void loadTurnstile();
    }
  }

  function authConfigured() {
    return Boolean(state.config.SUPABASE_URL && state.config.SUPABASE_PUBLISHABLE_KEY);
  }

  async function responseData(response) {
    const body = await response.text();
    if (!body) return {};
    try {
      return JSON.parse(body);
    } catch {
      return { message: body };
    }
  }

  function errorMessage(data, fallback) {
    return data?.error_hint || data?.message || data?.error_description || data?.msg || data?.error || fallback;
  }

  async function supabaseFetch(path, payload) {
    return fetch(`${state.config.SUPABASE_URL}/auth/v1/${path}`, {
      method: "POST",
      headers: {
        apikey: state.config.SUPABASE_PUBLISHABLE_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      credentials: "omit",
    });
  }

  async function refreshAccessToken() {
    if (!authConfigured() || !state.session.refreshToken) return false;
    try {
      const response = await supabaseFetch("token?grant_type=refresh_token", {
        refresh_token: state.session.refreshToken,
      });
      if (!response.ok) return false;
      const data = await responseData(response);
      if (!data.access_token) return false;
      saveSession({
        ...state.session,
        accessToken: data.access_token,
        refreshToken: data.refresh_token || state.session.refreshToken,
      });
      return true;
    } catch {
      return false;
    }
  }

  async function authorizedFetch(path, options = {}, mayRefresh = true) {
    const headers = { ...(options.headers || {}) };
    if (state.session.accessToken) {
      headers.Authorization = `Bearer ${state.session.accessToken}`;
    }
    const response = await fetch(`${state.config.API_BASE_URL}${path}`, {
      ...options,
      headers,
      credentials: "omit",
    });

    if (response.status === 401 && mayRefresh && state.session.refreshToken) {
      if (await refreshAccessToken()) return authorizedFetch(path, options, false);
    }
    return response;
  }

  function handleUnauthorized() {
    clearSession();
    stopPolling();
    state.request = null;
    state.reportMarkdown = "";
    byId("report-content").replaceChildren();
    showView("signin");
    showNotice("Your session has expired. Please sign in again.", true);
  }

  async function sendEmailCode() {
    const email = byId("signin-email").value.trim();
    if (!email || !byId("signin-email").checkValidity()) {
      showNotice("Enter a valid email address.", true);
      byId("signin-email").focus();
      return;
    }
    if (!authConfigured()) {
      showNotice("Supabase sign-in is not configured yet. You can still inspect this preview.", true);
      return;
    }

    const button = byId("send-code-button");
    button.disabled = true;
    try {
      const captchaToken = state.turnstileTokens.signin;
      const response = await supabaseFetch("otp", {
        email,
        create_user: true,
        ...(captchaToken ? { captcha_token: captchaToken } : {}),
      });
      const data = await responseData(response);
      if (!response.ok) throw new Error(errorMessage(data, "Could not send the email code."));
      showNotice("Email code sent. Check your inbox.");
      byId("email-otp").focus();
    } catch (error) {
      showNotice(error.message || "Could not send the email code.", true);
    } finally {
      button.disabled = false;
    }
  }

  async function verifyEmailCode() {
    const email = byId("signin-email").value.trim();
    const token = byId("email-otp").value.trim();
    if (!email || !/^\d{6}$/.test(token)) {
      showNotice("Enter your email address and the 6-digit code.", true);
      return;
    }
    if (!authConfigured()) {
      showNotice("Supabase sign-in is not configured yet. You can still inspect this preview.", true);
      return;
    }

    const button = byId("verify-code-button");
    button.disabled = true;
    try {
      const response = await supabaseFetch("verify", { email, token, type: "email" });
      const data = await responseData(response);
      if (!response.ok || !data.access_token) {
        throw new Error(errorMessage(data, "The email code could not be verified."));
      }
      saveSession({
        accessToken: data.access_token,
        refreshToken: data.refresh_token || "",
        email,
      });
      showNotice("Signed in successfully.");
      showView("submit");
      await loadMyRequest();
    } catch (error) {
      showNotice(error.message || "The email code could not be verified.", true);
    } finally {
      button.disabled = false;
    }
  }

  function signOut() {
    clearSession();
    stopPolling();
    state.request = null;
    state.reportMarkdown = "";
    state.file = null;
    byId("file-input").value = "";
    byId("file-selection").textContent = "";
    byId("report-content").replaceChildren();
    byId("resubmit-banner").hidden = true;
    showView("signin");
    showNotice("Signed out.");
  }

  function reportFromRequest(request) {
    const report = request?.report_markdown ?? request?.markdown ?? request?.report_md ?? request?.report ?? "";
    if (typeof report === "string") return report;
    return report?.markdown || "";
  }

  function renderResubmit(request) {
    const attempts = Number.isFinite(Number(request.screening_attempts))
      ? Number(request.screening_attempts)
      : 0;
    byId("resubmit-error").textContent = request.error_hint || "Please review the holdings and try again.";
    byId("resubmit-attempts").textContent = `Attempts used: ${attempts} of ${MAX_ATTEMPTS}. Remaining: ${Math.max(MAX_ATTEMPTS - attempts, 0)}.`;
    byId("resubmit-banner").hidden = false;
  }

  function renderStatus(request) {
    const status = request.status || "Unknown";
    const badge = byId("status-badge");
    badge.textContent = status;
    badge.className = `status-pill status-${String(status).toLowerCase()}`;
    byId("status-copy").textContent = formatStatusCopy(request);

    const queuePosition = Number(request.queue_position);
    const showQueue = status === "Queued" && Number.isFinite(queuePosition) && queuePosition > 0;
    byId("queue-position").hidden = !showQueue;
    byId("queue-position").textContent = showQueue ? `Position #${queuePosition} in queue` : "";

    const showError = status === "Rejected" || status === "Failed";
    byId("request-error").hidden = !showError;
    byId("request-error").textContent = showError ? request.error_hint || "Please contact support if the problem continues." : "";

    const ready = status === "Ready";
    byId("email-delivery").hidden = !ready;
    byId("report-actions").hidden = !ready;
    byId("report-card").hidden = !ready;
    if (ready) {
      const emailStatus = request.email_status || "pending";
      const emailBadge = byId("email-status");
      emailBadge.textContent = emailStatus;
      emailBadge.className = `status-pill status-${String(emailStatus).toLowerCase()}`;
      state.reportMarkdown = reportFromRequest(request);
      byId("report-content").innerHTML = renderMarkdown(state.reportMarkdown);
    } else {
      state.reportMarkdown = "";
      byId("report-content").replaceChildren();
    }
  }

  function renderRequest(request) {
    state.request = request || {};
    if (state.request.status === "NeedsResubmit") {
      renderResubmit(state.request);
      showView("submit");
    } else {
      byId("resubmit-banner").hidden = true;
      renderStatus(state.request);
      showView("status");
    }
    schedulePolling();
  }

  function stopPolling() {
    if (state.pollTimer !== null) window.clearInterval(state.pollTimer);
    state.pollTimer = null;
  }

  function schedulePolling() {
    stopPolling();
    if (!state.session.accessToken || !ACTIVE_STATUSES.has(state.request?.status)) return;
    state.pollTimer = window.setInterval(() => {
      if (!state.pollInFlight) void loadMyRequest({ silent: true });
    }, 10_000);
  }

  async function loadMyRequest({ silent = false } = {}) {
    if (!state.session.accessToken || state.pollInFlight) return;
    state.pollInFlight = true;
    try {
      const response = await authorizedFetch("/api/requests/me");
      if (response.status === 401) {
        handleUnauthorized();
        return;
      }
      if (response.status === 404) {
        state.request = null;
        stopPolling();
        showView("submit");
        if (!silent) showNotice("No portfolio request yet. Submit your holdings below.");
        return;
      }
      if (!response.ok) {
        const data = await responseData(response);
        throw new Error(errorMessage(data, "Could not load the portfolio request."));
      }
      const data = await responseData(response);
      const request = extractRequest(data);
      if (!request) {
        state.request = null;
        stopPolling();
        byId("resubmit-banner").hidden = true;
        showView("submit");
        if (!silent) showNotice("No portfolio request yet. Submit your holdings below.");
        return;
      }
      renderRequest(request);
    } catch (error) {
      if (!silent) showNotice(error.message || "Could not load the portfolio request.", true);
    } finally {
      state.pollInFlight = false;
      schedulePolling();
    }
  }

  function switchMode(mode) {
    state.mode = mode;
    const upload = mode === "upload";
    byId("upload-tab").setAttribute("aria-selected", String(upload));
    byId("paste-tab").setAttribute("aria-selected", String(!upload));
    byId("upload-tab").tabIndex = upload ? 0 : -1;
    byId("paste-tab").tabIndex = upload ? -1 : 0;
    byId("upload-panel").hidden = !upload;
    byId("paste-panel").hidden = upload;
  }

  function selectFile(file) {
    if (!file) return;
    const result = validateFileChoice(file);
    if (!result.valid) {
      state.file = null;
      byId("file-input").value = "";
      byId("file-selection").textContent = result.error;
      showNotice(result.error, true);
      return;
    }
    state.file = file;
    byId("file-selection").textContent = `${file.name} · ${(file.size / 1024 / 1024).toFixed(2)} MiB`;
    showNotice("");
  }

  async function submitPortfolio() {
    if (!state.session.accessToken) {
      showView("signin");
      showNotice("Sign in before submitting a portfolio.", true);
      return;
    }
    const uploading = state.mode === "upload";
    const choice = uploading ? state.file : byId("holdings-text").value;
    const validation = validateFileChoice(choice);
    if (!validation.valid) {
      showNotice(validation.error, true);
      return;
    }

    const button = byId("submit-portfolio-button");
    button.disabled = true;
    showNotice("");
    try {
      const form = buildSubmissionFormData({
        turnstileToken: state.turnstileTokens.submit,
        question: byId("focus-question").value.trim(),
        file: uploading ? state.file : null,
        text: uploading ? "" : byId("holdings-text").value,
      });
      const response = await authorizedFetch("/api/requests", { method: "POST", body: form });
      if (response.status === 401) {
        handleUnauthorized();
        return;
      }
      const data = await responseData(response);
      if (!response.ok) throw new Error(errorMessage(data, "Could not submit the portfolio."));
      const request = extractRequest(data);
      if (request && request.status) renderRequest(request);
      else await loadMyRequest();
      showNotice("Portfolio submitted for review.");
      state.file = null;
      byId("file-input").value = "";
      byId("file-selection").textContent = "";
      byId("holdings-text").value = "";
      byId("focus-question").value = "";
      if (state.request?.status !== "NeedsResubmit") byId("resubmit-banner").hidden = true;
    } catch (error) {
      showNotice(error.message || "Could not submit the portfolio.", true);
    } finally {
      button.disabled = false;
    }
  }

  async function copyMarkdown() {
    if (!state.reportMarkdown) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(state.reportMarkdown);
      } else {
        const temporary = document.createElement("textarea");
        temporary.value = state.reportMarkdown;
        temporary.style.position = "fixed";
        temporary.style.opacity = "0";
        document.body.appendChild(temporary);
        temporary.select();
        document.execCommand("copy");
        temporary.remove();
      }
      showNotice("Markdown copied to the clipboard.");
    } catch {
      showNotice("Could not copy Markdown. Use Download .md instead.", true);
    }
  }

  function downloadMarkdown() {
    if (!state.reportMarkdown) return;
    const url = URL.createObjectURL(new Blob([state.reportMarkdown], { type: "text/markdown;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "harbor-report.md";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function renderTurnstileWidgets() {
    if (!window.turnstile || !state.config.TURNSTILE_SITE_KEY) return;
    for (const [name, id] of [["signin", "turnstile-signin"], ["submit", "turnstile-submit"]]) {
      const container = byId(id);
      if (container.dataset.rendered === "true") continue;
      try {
        state.turnstileWidgets[name] = window.turnstile.render(container, {
          sitekey: state.config.TURNSTILE_SITE_KEY,
          callback: (token) => { state.turnstileTokens[name] = token; },
          "expired-callback": () => { state.turnstileTokens[name] = ""; },
          "error-callback": () => { state.turnstileTokens[name] = ""; },
        });
        container.dataset.rendered = "true";
      } catch {
        // A later view change or script reload can retry the widget.
      }
    }
  }

  function loadTurnstile() {
    if (!state.config.TURNSTILE_SITE_KEY) return Promise.resolve(false);
    if (window.turnstile) {
      renderTurnstileWidgets();
      return Promise.resolve(true);
    }
    if (state.turnstilePromise) return state.turnstilePromise;

    state.turnstilePromise = new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      script.onload = () => {
        renderTurnstileWidgets();
        resolve(true);
      };
      script.onerror = () => {
        state.turnstilePromise = null;
        resolve(false);
      };
      document.head.appendChild(script);
    });
    return state.turnstilePromise;
  }

  function bindEvents() {
    byId("signin-form").addEventListener("submit", (event) => {
      event.preventDefault();
      void verifyEmailCode();
    });
    byId("send-code-button").addEventListener("click", () => void sendEmailCode());
    byId("verify-code-button").addEventListener("click", () => void verifyEmailCode());
    byId("sign-out-button").addEventListener("click", signOut);
    byId("refresh-button").addEventListener("click", () => void loadMyRequest());
    byId("submit-portfolio-button").addEventListener("click", () => void submitPortfolio());
    byId("copy-markdown-button").addEventListener("click", () => void copyMarkdown());
    byId("download-markdown-button").addEventListener("click", downloadMarkdown);
    byId("print-report-button").addEventListener("click", () => window.print());

    for (const tab of [byId("upload-tab"), byId("paste-tab")]) {
      tab.addEventListener("click", () => switchMode(tab.dataset.mode));
      tab.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const nextMode = state.mode === "upload" ? "paste" : "upload";
        switchMode(nextMode);
        byId(nextMode === "upload" ? "upload-tab" : "paste-tab").focus();
      });
    }

    const dropZone = byId("drop-zone");
    const fileInput = byId("file-input");
    fileInput.addEventListener("change", () => selectFile(fileInput.files?.[0]));
    dropZone.addEventListener("click", (event) => {
      if (event.target !== fileInput) fileInput.click();
    });
    dropZone.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        fileInput.click();
      }
    });
    for (const eventName of ["dragenter", "dragover"]) {
      dropZone.addEventListener(eventName, (event) => {
        event.preventDefault();
        dropZone.classList.add("is-dragover");
      });
    }
    for (const eventName of ["dragleave", "drop"]) {
      dropZone.addEventListener(eventName, (event) => {
        event.preventDefault();
        dropZone.classList.remove("is-dragover");
      });
    }
    dropZone.addEventListener("drop", (event) => selectFile(event.dataTransfer?.files?.[0]));
  }

  function init() {
    state.config = normalizeConfig(window.HARBOR_CONFIG);
    state.session = readSession();
    byId("setup-banner").hidden = authConfigured();
    bindEvents();
    if (state.session.accessToken) {
      showView("submit");
      void loadMyRequest();
    } else {
      showView("signin");
    }
    if (state.config.TURNSTILE_SITE_KEY) void loadTurnstile();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
}
