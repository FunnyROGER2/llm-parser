const MAX_HTML_LENGTH = 200000;

const sanitizeHtml = () => {
  const clone = document.documentElement.cloneNode(true);
  const scripts = clone.querySelectorAll("script, style, noscript");
  scripts.forEach((node) => node.remove());
  const html = clone.outerHTML;
  return html.length > MAX_HTML_LENGTH ? html.slice(0, MAX_HTML_LENGTH) : html;
};

const helpers = {
  text: (el) => (el ? el.textContent.trim() : ""),
  attr: (el, name) => (el ? el.getAttribute(name) || "" : ""),
  selectAll: (root, selector) =>
    Array.from((root || document).querySelectorAll(selector))
};

const runParserCode = (code) => {
  const context = {
    url: location.href,
    title: document.title,
    html: document.documentElement.outerHTML,
    document
  };

  const runner = new Function(
    "context",
    "helpers",
    `"use strict";\n${code}\nreturn typeof parse === "function" ? parse(context, helpers) : null;`
  );

  return runner(context, helpers);
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "COLLECT_PAGE") {
    sendResponse({
      ok: true,
      page: {
        url: location.href,
        title: document.title,
        html: sanitizeHtml()
      }
    });
    return false;
  }

  if (message?.type === "RUN_PARSER") {
    try {
      const result = runParserCode(message.payload.code);
      sendResponse({ ok: true, result });
    } catch (error) {
      sendResponse({ ok: false, error: error.message });
    }
    return false;
  }

  return false;
});
