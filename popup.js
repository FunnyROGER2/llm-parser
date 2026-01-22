const statusEl = document.getElementById("status");
const sampleEl = document.getElementById("sample");
const instructionEl = document.getElementById("instruction");
const runButton = document.getElementById("run");
const stopButton = document.getElementById("stop");
const restartButton = document.getElementById("restart");
const clearButton = document.getElementById("clear");
const clearHistoryButton = document.getElementById("clearHistory");
const scriptEl = document.getElementById("script");
const resultEl = document.getElementById("result");
const historyListEl = document.getElementById("historyList");
const STORAGE_KEYS = {
  sample: "parser.sample",
  instruction: "parser.instruction",
  script: "parser.script",
  result: "parser.result"
};
const POLL_INTERVAL_MS = 1000;
let pollTimer = null;

const setStatus = (text) => {
  statusEl.textContent = text;
};

const withActiveTab = async (fn) => {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tabs[0]?.id) {
    throw new Error("Активная вкладка не найдена.");
  }
  return fn(tabs[0]);
};

const sendToBackground = (message) =>
  new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve(response);
    });
  });

const saveLocal = (key, value) =>
  chrome.storage.local.set({ [key]: value });

const loadLocal = (key, fallback = "") =>
  chrome.storage.local.get(key).then((data) =>
    Object.prototype.hasOwnProperty.call(data, key) ? data[key] : fallback
  );

const formatJson = (data) => {
  try {
    return JSON.stringify(data, null, 2);
  } catch (error) {
    return String(data);
  }
};

const formatElapsed = (start, end = Date.now()) => {
  if (!start) {
    return "";
  }
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes > 0 ? `${minutes}м ${rest}с` : `${rest}с`;
};

const startJob = async (payload) => {
  const response = await sendToBackground({
    type: "START_JOB",
    payload
  });

  if (!response?.ok) {
    throw new Error(response?.error || "Не удалось запустить задачу.");
  }
};

const stopJob = async () => {
  const response = await sendToBackground({ type: "STOP_JOB" });
  if (!response?.ok) {
    throw new Error(response?.error || "Не удалось остановить задачу.");
  }
};

const clearHistory = async () => {
  const response = await sendToBackground({ type: "CLEAR_HISTORY" });
  if (!response?.ok) {
    throw new Error(response?.error || "Не удалось очистить историю.");
  }
};

const fetchState = async () => {
  const response = await sendToBackground({ type: "GET_STATE" });
  if (!response?.ok) {
    throw new Error(response?.error || "Не удалось получить статус.");
  }
  return response.state;
};

const setButtonsState = (state) => {
  const isRunning = state?.status === "running";
  runButton.disabled = isRunning;
  stopButton.disabled = !isRunning;
  restartButton.disabled = false;
};

const statusFromPhase = (state) => {
  if (!state) {
    return "";
  }
  if (state.status === "running") {
    const phaseMap = {
      collecting: "Сбор страницы",
      generating: "Генерация скрипта",
      parsing: "Парсинг"
    };
    const label = phaseMap[state.phase] || "Выполняется";
    const elapsed = formatElapsed(state.startedAt);
    return `${label}${elapsed ? ` · ${elapsed}` : ""}`;
  }
  if (state.status === "complete") {
    return "Готово.";
  }
  if (state.status === "cancelled") {
    return state.error || "Остановлено.";
  }
  if (state.status === "error") {
    return state.error || "Ошибка выполнения.";
  }
  return "";
};

const renderHistory = (history) => {
  if (!historyListEl) {
    return;
  }
  if (!history || history.length === 0) {
    historyListEl.innerHTML = '<div class="history-item">История пуста.</div>';
    return;
  }
  historyListEl.innerHTML = history
    .map((entry) => {
      const started = entry.startedAt
        ? new Date(entry.startedAt).toLocaleString()
        : "—";
      const duration = entry.startedAt && entry.finishedAt
        ? formatElapsed(entry.startedAt, entry.finishedAt)
        : "";
      const title = entry.title || entry.url || "Без названия";
      const status = entry.status || "unknown";
      return `
        <div class="history-item" data-id="${entry.id}">
          <div><strong>${title}</strong></div>
          <div class="history-meta">
            <span>${started}</span>
            <span>${status}${duration ? ` · ${duration}` : ""}</span>
          </div>
          <div class="history-actions">
            <button class="secondary small" data-action="apply">Показать</button>
          </div>
        </div>
      `;
    })
    .join("");
};

const applyState = (state) => {
  if (state?.script) {
    scriptEl.value = state.script;
    saveLocal(STORAGE_KEYS.script, state.script);
  }
  if (state?.result !== undefined && state?.result !== null) {
    const formatted =
      typeof state.result === "string" ? state.result : formatJson(state.result);
    resultEl.value = formatted;
    saveLocal(STORAGE_KEYS.result, formatted);
  }
  setStatus(statusFromPhase(state));
  setButtonsState(state);
  renderHistory(state?.history || []);
};

const stopPolling = () => {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
};

const startPolling = () => {
  stopPolling();
  pollTimer = setInterval(async () => {
    try {
      const state = await fetchState();
      applyState(state);
      if (state?.status !== "running") {
        stopPolling();
        runButton.disabled = false;
      }
    } catch (error) {
      stopPolling();
      setStatus(error.message);
      runButton.disabled = false;
    }
  }, POLL_INTERVAL_MS);
};

const restoreInputs = async () => {
  sampleEl.value = await loadLocal(STORAGE_KEYS.sample, "");
  instructionEl.value = await loadLocal(STORAGE_KEYS.instruction, "");
  scriptEl.value = await loadLocal(STORAGE_KEYS.script, "");
  resultEl.value = await loadLocal(STORAGE_KEYS.result, "");
};

const bindPersistence = () => {
  sampleEl.addEventListener("input", () => {
    saveLocal(STORAGE_KEYS.sample, sampleEl.value);
  });
  instructionEl.addEventListener("input", () => {
    saveLocal(STORAGE_KEYS.instruction, instructionEl.value);
  });
};

const runFlow = async ({ restart = false } = {}) => {
  const sample = sampleEl.value.trim();
  const instruction = instructionEl.value.trim();

  if (!sample) {
    setStatus("Добавьте образец ожидаемых данных.");
    return;
  }

  if (restart) {
    await stopJob();
  }

  scriptEl.value = "";
  resultEl.value = "";

  try {
    const payload = await withActiveTab(async (tab) => ({
      tabId: tab.id,
      sample: instruction ? `${sample}\n\nИнструкция: ${instruction}` : sample
    }));

    setStatus("Запускаю задачу...");
    await startJob(payload);
    setButtonsState({ status: "running" });
    startPolling();
  } catch (error) {
    setStatus(error.message);
  }
};

runButton.addEventListener("click", async () => {
  runButton.disabled = true;
  await runFlow();
});

stopButton.addEventListener("click", async () => {
  try {
    await stopJob();
    stopPolling();
    setStatus("Остановлено.");
  } catch (error) {
    setStatus(error.message);
  }
});

restartButton.addEventListener("click", async () => {
  runButton.disabled = true;
  await runFlow({ restart: true });
});

clearButton.addEventListener("click", async () => {
  sampleEl.value = "";
  instructionEl.value = "";
  scriptEl.value = "";
  resultEl.value = "";
  await chrome.storage.local.remove(Object.values(STORAGE_KEYS));
  setStatus("Очищено.");
});

clearHistoryButton.addEventListener("click", async () => {
  try {
    await clearHistory();
    renderHistory([]);
    setStatus("История очищена.");
  } catch (error) {
    setStatus(error.message);
  }
});

if (historyListEl) {
  historyListEl.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) {
      return;
    }
    const item = button.closest(".history-item");
    const id = item?.dataset?.id;
    if (!id) {
      return;
    }
    fetchState()
      .then((state) => {
        const entry = (state.history || []).find((h) => h.id === id);
        if (!entry) {
          return;
        }
        if (entry.script) {
          scriptEl.value = entry.script;
        }
        if (entry.result !== undefined && entry.result !== null) {
          resultEl.value =
            typeof entry.result === "string"
              ? entry.result
              : formatJson(entry.result);
        }
      })
      .catch((error) => {
        setStatus(error.message);
      });
  });
}

restoreInputs().then(async () => {
  bindPersistence();
  try {
    const state = await fetchState();
    applyState(state);
    if (state?.status === "running") {
      startPolling();
    }
  } catch (error) {
    setStatus(error.message);
  }
});
