"use strict";

(function () {
  const form = document.getElementById("form");
  const urlInput = document.getElementById("url");
  const recent = document.getElementById("recent");
  const printerSelect = document.getElementById("printer");
  const message = document.getElementById("message");
  const saveButton = document.getElementById("save");

  function show(text, kind) {
    message.textContent = text;
    message.className = "message" + (kind ? " " + kind : "");
  }

  function addOption(value, label) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    printerSelect.appendChild(option);
  }

  async function load() {
    const data = await window.saqrSettings.load();
    if (!data) return;
    urlInput.value = data.url;

    const addresses = [data.url, ...data.recentUrls, data.defaultUrl];
    for (const address of [...new Set(addresses)]) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.textContent = address;
      chip.addEventListener("click", () => {
        urlInput.value = address;
        urlInput.focus();
      });
      recent.appendChild(chip);
    }

    for (const p of data.printers) {
      addOption(p.name, p.isDefault ? `${p.displayName} (الافتراضية)` : p.displayName);
    }
    if (data.printer) {
      if (!data.printers.some((p) => p.name === data.printer)) {
        addOption(data.printer, `${data.printer} (مش متوصلة دلوقتي)`);
      }
      printerSelect.value = data.printer;
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    saveButton.disabled = true;
    show("بنتأكد من العنوان…");
    try {
      const result = await window.saqrSettings.save(urlInput.value, printerSelect.value || null);
      if (result && result.ok) {
        show("اتحفظ.", "ok");
        setTimeout(() => window.close(), 700);
        return;
      }
      show((result && result.error) || "حصلت مشكلة.", "error");
    } catch {
      show("حصلت مشكلة.", "error");
    }
    saveButton.disabled = false;
  });

  document.getElementById("cancel").addEventListener("click", () => window.close());

  load().catch(() => show("مقدرناش نقرا الإعدادات.", "error"));
})();
