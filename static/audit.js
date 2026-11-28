// Audit report interactions: copy-to-clipboard, print, and light event tracking.

function track(name, params) {
  if (typeof window.gtag === "function") {
    window.gtag("event", name, params || {});
  }
}

async function copyValue(button) {
  const value = button.dataset.copyValue || "";
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    const original = button.textContent;
    button.textContent = "Copied";
    button.classList.add("is-done");
    track("audit_copy_record", { value_length: value.length });
    setTimeout(() => {
      button.textContent = original;
      button.classList.remove("is-done");
    }, 1600);
  } catch {
    button.textContent = "Copy failed";
    setTimeout(() => {
      button.textContent = "Copy";
    }, 1600);
  }
}

document.addEventListener("click", (event) => {
  const copyButton = event.target.closest("[data-copy-value]");
  if (copyButton) {
    copyValue(copyButton);
    return;
  }

  const printButton = event.target.closest("[data-print]");
  if (printButton) {
    track("audit_export_pdf", { domain: document.querySelector(".audit-headline h2")?.textContent || "" });
    window.print();
  }
});

// A completed report is the strongest conversion signal on this page.
window.addEventListener("DOMContentLoaded", () => {
  const headline = document.querySelector(".audit-headline h2");
  if (!headline) return;
  track("audit_report_viewed", { domain: headline.textContent.trim() });
});