"use strict";

// Shown when the site fails to load. Every 10 s, when Windows says the network is back,
// or when "جرّب دلوقتي" is pressed, it checks the site answers and then goes back to the
// last page. The app only lets this page navigate to the configured site.
(function () {
  const RETRY_MS = 10000;
  const target = new URLSearchParams(location.search).get("target");
  const status = document.getElementById("status");
  const button = document.getElementById("retry");
  let busy = false;

  function validTarget() {
    try {
      const url = new URL(target);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch {
      return false;
    }
  }

  async function retry() {
    if (busy || !validTarget()) return;
    busy = true;
    button.disabled = true;
    status.textContent = "بنحاول…";
    try {
      // An opaque response is enough: it means the server answered.
      await fetch(target, { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(8000) });
      location.replace(target);
      return;
    } catch {
      status.textContent = "لسه مفيش اتصال.";
    }
    busy = false;
    button.disabled = false;
  }

  button.addEventListener("click", retry);
  window.addEventListener("online", retry);
  setInterval(retry, RETRY_MS);
})();
