const DEFAULT_SETTINGS = {
  llmEndpoint: "http://localhost:11434/api/generate",
  model: "llama3.1",
  temperature: 0.2,
  topK: 40,
  timeoutSec: 120,
  historyLimit: 10,
  systemPrompt:
    "Ты пишешь JS-скрипт для парсинга HTML страницы. " +
    "Никаких сетевых запросов, только чтение DOM. " +
    "Верни только JS-код без пояснений. " +
    "Код должен объявить функцию parse(context, helpers) и вернуть массив объектов."
};

const getSettings = async () => {
  const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS, ...stored };
};

const buildPrompt = ({ sample, page }) => {
  return [
    "ДАННЫЕ СТРАНИЦЫ:",
    `URL: ${page.url}`,
    `TITLE: ${page.title}`,
    "HTML:",
    page.html,
    "",
    "ОБРАЗЕЦ ОЖИДАЕМЫХ ДАННЫХ:",
    sample,
    "",
    "ТРЕБОВАНИЯ К КОДУ:",
    "- Напиши только JS-код без Markdown.",
    "- Объяви функцию parse(context, helpers).",
    "- context содержит: url, title, html, document.",
    "- helpers содержит: text(el), attr(el, name), selectAll(root, selector).",
    "- Верни массив объектов."
  ].join("\n");
};

const extractCode = (raw) => {
  const trimmed = raw.trim();
  const codeBlock = trimmed.match(/```(?:js|javascript)?\s*([\s\S]*?)```/i);
  if (codeBlock) {
    return codeBlock[1].trim();
  }
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed.code === "string") {
        return parsed.code.trim();
      }
    } catch (error) {
      return trimmed;
    }
  }
  return trimmed;
};

const callLocalLlm = async ({ prompt, settings, signal }) => {
  const payload = {
    model: settings.model,
    prompt,
    system: settings.systemPrompt,
    stream: false,
    options: {
      temperature: settings.temperature,
      top_k: settings.topK
    }
  };

  const response = await fetch(settings.llmEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`LLM error ${response.status}: ${text}`);
  }

  const data = await response.json();
  if (typeof data.response !== "string") {
    throw new Error("LLM response is missing `response` field.");
  }

  return data.response;
};

const STORAGE_KEYS = {
  state: "parser.jobState",
  history: "parser.history"
};

let jobState = {
  status: "idle",
  phase: "idle",
  script: "",
  result: "",
  error: "",
  startedAt: null,
  finishedAt: null,
  tabId: null,
  updatedAt: Date.now(),
  history: []
};

let currentJob = {
  controller: null,
  timeoutId: null,
  cancelled: false
};
let currentSettings = { ...DEFAULT_SETTINGS };

const loadPersistedState = async () => {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.state,
    STORAGE_KEYS.history
  ]);
  if (stored[STORAGE_KEYS.state]) {
    jobState = { ...jobState, ...stored[STORAGE_KEYS.state] };
  }
  if (Array.isArray(stored[STORAGE_KEYS.history])) {
    jobState.history = stored[STORAGE_KEYS.history];
  }
};

loadPersistedState();

const updateState = (patch) => {
  jobState = { ...jobState, ...patch, updatedAt: Date.now() };
  try {
    chrome.storage.local.set({
      [STORAGE_KEYS.state]: jobState,
      [STORAGE_KEYS.history]: jobState.history
    });
  } catch (_error) {
    // Ignore storage serialization errors to keep worker alive.
  }
};

const formatResult = (value) => {
  if (value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch (_error) {
    return String(value);
  }
};

const addHistoryEntry = (entry, limit) => {
  const next = [entry, ...(jobState.history || [])].slice(0, limit);
  updateState({ history: next });
};

const clearHistory = () => {
  updateState({ history: [] });
};

const executeInTab = async (tabId, func, args = []) => {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func,
      args
    });
    return results?.[0]?.result;
  } catch (error) {
    throw new Error(error?.message || "Не удалось выполнить скрипт на странице.");
  }
};

const ensureTabUrl = async (tabId) => {
  const tab = await chrome.tabs.get(tabId);
  const url = tab?.url || "";
  if (url.startsWith("chrome://") || url.startsWith("edge://")) {
    throw new Error("Нельзя запускать на системных страницах браузера.");
  }
  if (url.startsWith("file://")) {
    throw new Error(
      "Для file:// включите доступ к файлам в настройках расширения."
    );
  }
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    throw new Error("Страница не поддерживается для парсинга.");
  }
  return url;
};

const requestPage = async (tabId) => {
  await ensureTabUrl(tabId);
  return executeInTab(tabId, () => {
    const MAX_HTML_LENGTH = 200000;
    const clone = document.documentElement.cloneNode(true);
    clone.querySelectorAll("script, style, noscript").forEach((node) => {
      node.remove();
    });
    const html = clone.outerHTML || "";
    const safeHtml = html.length > MAX_HTML_LENGTH ? html.slice(0, MAX_HTML_LENGTH) : html;
    return {
      ok: true,
      page: {
        url: location.href,
        title: document.title,
        html: safeHtml
      }
    };
  });
};

const runParser = async (tabId, code) => {
  await ensureTabUrl(tabId);
  return executeInTab(
    tabId,
    (parserCode) => {
      const helpers = {
        text: (el) => (el ? el.textContent.trim() : ""),
        attr: (el, name) => (el ? el.getAttribute(name) || "" : ""),
        selectAll: (root, selector) =>
          Array.from((root || document).querySelectorAll(selector))
      };

      const context = {
        url: location.href,
        title: document.title,
        html: document.documentElement.outerHTML,
        document
      };

      const safeFormat = (value) => {
        if (value === undefined) {
          return "";
        }
        if (typeof value === "string") {
          return value;
        }
        try {
          return JSON.stringify(value, null, 2);
        } catch (_error) {
          return String(value);
        }
      };

      try {
        const runner = new Function(
          "context",
          "helpers",
          `"use strict";\n${parserCode}\nreturn typeof parse === "function" ? parse(context, helpers) : null;`
        );
        const output = runner(context, helpers);
        return { ok: true, resultText: safeFormat(output) };
      } catch (error) {
        return { ok: false, error: error?.message || "Ошибка выполнения скрипта." };
      }
    },
    [code]
  );
};

const cancelJob = (reason) => {
  if (currentJob.controller) {
    currentJob.cancelled = true;
    currentJob.controller.abort();
  }
  if (currentJob.timeoutId) {
    clearTimeout(currentJob.timeoutId);
    currentJob.timeoutId = null;
  }
  currentJob.controller = null;
  updateState({
    status: "cancelled",
    phase: "idle",
    error: reason || "Остановлено пользователем.",
    finishedAt: Date.now()
  });
};

const startJob = async ({ tabId, sample }) => {
  if (jobState.status === "running") {
    cancelJob("Остановлено для перезапуска.");
  }

  const settings = await getSettings();
  currentSettings = settings;
  currentJob = {
    controller: new AbortController(),
    timeoutId: null,
    cancelled: false
  };
  if (settings.timeoutSec > 0) {
    currentJob.timeoutId = setTimeout(() => {
      cancelJob("Превышен таймаут выполнения.");
    }, settings.timeoutSec * 1000);
  }

  updateState({
    status: "running",
    phase: "collecting",
    error: "",
    result: "",
    script: "",
    startedAt: Date.now(),
    finishedAt: null,
    tabId
  });
  const page = await requestPage(tabId);
  if (!page?.ok) {
    throw new Error(page?.error || "Не удалось получить страницу.");
  }

  if (currentJob.cancelled) {
    throw new Error("Остановлено пользователем.");
  }

  updateState({ phase: "generating" });
  const prompt = buildPrompt({ sample, page: page.page });
  let raw = "";
  try {
    raw = await callLocalLlm({
      prompt,
      settings,
      signal: currentJob.controller.signal
    });
  } catch (error) {
    if (error.name === "AbortError") {
      if (!currentJob.cancelled) {
        throw new Error("Запрос к LLM был отменен.");
      }
      throw new Error("Остановлено пользователем.");
    }
    throw error;
  }
  const code = extractCode(raw);
  updateState({ script: code });

  if (currentJob.cancelled) {
    throw new Error("Остановлено пользователем.");
  }

  updateState({ phase: "parsing" });
  const parsed = await runParser(tabId, code);
  if (!parsed?.ok) {
    throw new Error(parsed?.error || "Скрипт вернул ошибку.");
  }

  const finishedAt = Date.now();
  const resultText = parsed.resultText || "";
  updateState({
    status: "complete",
    phase: "complete",
    result: resultText,
    finishedAt
  });
  addHistoryEntry(
    {
      id: `${finishedAt}-${Math.random().toString(16).slice(2)}`,
      status: "complete",
      startedAt: jobState.startedAt,
      finishedAt,
      url: page.page.url,
      title: page.page.title,
      sample,
      script: code,
      result: resultText
    },
    currentSettings.historyLimit
  );
  if (currentJob.timeoutId) {
    clearTimeout(currentJob.timeoutId);
    currentJob.timeoutId = null;
  }
  currentJob.controller = null;
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message?.type) {
    return false;
  }

  if (message.type === "GET_STATE") {
    sendResponse({ ok: true, state: jobState });
    return false;
  }

  if (message.type === "START_JOB") {
    const payload = message.payload;
    sendResponse({ ok: true });
    (async () => {
      await startJob(payload);
    })().catch((error) => {
      const finishedAt = Date.now();
      updateState({
        status: jobState.status === "cancelled" ? "cancelled" : "error",
        phase: "idle",
        error: error.message,
        finishedAt
      });
      addHistoryEntry(
        {
          id: `${finishedAt}-${Math.random().toString(16).slice(2)}`,
          status: jobState.status === "cancelled" ? "cancelled" : "error",
          startedAt: jobState.startedAt,
          finishedAt,
          url: "",
          title: "",
          sample: payload?.sample || "",
          script: jobState.script || "",
          result: jobState.result
        },
        currentSettings.historyLimit
      );
      if (currentJob.timeoutId) {
        clearTimeout(currentJob.timeoutId);
        currentJob.timeoutId = null;
      }
      currentJob.controller = null;
    });
    return false;
  }

  if (message.type === "STOP_JOB") {
    cancelJob("Остановлено пользователем.");
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "CLEAR_HISTORY") {
    clearHistory();
    updateState({
      status: "idle",
      phase: "idle",
      error: "",
      script: "",
      result: "",
      startedAt: null,
      finishedAt: null
    });
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "GENERATE_SCRIPT") {
    (async () => {
      const settings = await getSettings();
      const prompt = buildPrompt(message.payload);
      const raw = await callLocalLlm({ prompt, settings });
      const code = extractCode(raw);
      sendResponse({ ok: true, code });
    })().catch((error) => {
      sendResponse({ ok: false, error: error.message });
    });
    return true;
  }

  return false;
});
