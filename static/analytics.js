// Loads Google Analytics 4 only when the server rendered a measurement id.
// Kept in a file (not inline) so the strict script-src CSP stays intact.

(function () {
  var meta = document.querySelector('meta[name="ga-measurement-id"]');
  var id = meta && meta.getAttribute("content");
  if (!id || !/^G-[A-Z0-9]+$/i.test(id)) return;

  var script = document.createElement("script");
  script.async = true;
  script.src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(id);
  document.head.appendChild(script);

  window.dataLayer = window.dataLayer || [];
  window.gtag = function () {
    window.dataLayer.push(arguments);
  };
  window.gtag("js", new Date());
  window.gtag("config", id, { anonymize_ip: true, send_page_view: true });
})();