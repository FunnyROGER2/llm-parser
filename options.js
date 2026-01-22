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

const endpointEl = document.getElementById("endpoint");
const modelEl = document.getElementById("model");
const temperatureEl = document.getElementById("temperature");
const topKEl = document.getElementById("topK");
const timeoutSecEl = document.getElementById("timeoutSec");
const historyLimitEl = document.getElementById("historyLimit");
const systemPromptEl = document.getElementById("systemPrompt");
const statusEl = document.getElementById("status");
const saveButton = document.getElementById("save");

const loadSettings = async () => {
  const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  endpointEl.value = stored.llmEndpoint;
  modelEl.value = stored.model;
  temperatureEl.value = stored.temperature;
  topKEl.value = stored.topK;
  timeoutSecEl.value = stored.timeoutSec;
  historyLimitEl.value = stored.historyLimit;
  systemPromptEl.value = stored.systemPrompt;
};

const saveSettings = async () => {
  const settings = {
    llmEndpoint: endpointEl.value.trim(),
    model: modelEl.value.trim(),
    temperature: Number(temperatureEl.value),
    topK: Number(topKEl.value),
    timeoutSec: Number(timeoutSecEl.value),
    historyLimit: Number(historyLimitEl.value),
    systemPrompt: systemPromptEl.value.trim()
  };

  await chrome.storage.sync.set(settings);
  statusEl.textContent = "Сохранено.";
  setTimeout(() => {
    statusEl.textContent = "";
  }, 1500);
};

saveButton.addEventListener("click", saveSettings);
loadSettings();
