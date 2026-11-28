// Landing-page runtime: GA4 (only when configured) and contact link wiring.

(function () {
  var config = window.GK_CONFIG || {};

  function track(name, params) {
    if (typeof window.gtag === "function") window.gtag("event", name, params || {});
  }

  function loadAnalytics() {
    var id = config.gaId;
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
    window.gtag("config", id, { anonymize_ip: true });
  }

  function wireContactLinks() {
    var email = config.contactEmail;
    var whatsapp = config.contactWhatsapp;

    // The anchors ship with a working fallback (the free audit), so nothing is
    // ever a dead link. Configured contact details only upgrade that target.
    document.querySelectorAll("[data-contact-email]").forEach(function (link) {
      if (!email) return;
      link.href =
        "mailto:" + email + "?subject=" + encodeURIComponent("Reviewed domain audit");
    });

    document.querySelectorAll("[data-contact-whatsapp]").forEach(function (link) {
      if (!whatsapp) return link.setAttribute("hidden", "");
      link.href =
        "https://wa.me/" +
        whatsapp.replace(/^\+/, "") +
        "?text=" +
        encodeURIComponent("Hi, I'd like a reviewed domain audit.");
      link.removeAttribute("hidden");
    });
  }

  function trackClicks() {
    document.addEventListener("click", function (event) {
      var link = event.target.closest("[data-track]");
      if (!link) return;
      track(link.dataset.track, { location: "landing" });
    });
  }

  loadAnalytics();
  wireContactLinks();
  trackClicks();
})();