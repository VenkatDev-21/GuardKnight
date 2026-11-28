/**
 * Runtime configuration for the landing page.
 *
 * Served as JavaScript so a plain <script> tag can read it: the analytics id and
 * the contact links come from Vercel environment variables, which means nothing
 * has to be edited in the HTML and no secret reaches the markup. Only a public
 * GA4 measurement id (already visible in every page load) is exposed here.
 */
export default function handler(request, response) {
  const gaId = (process.env.GA_MEASUREMENT_ID || "").trim();
  const payload = {
    gaId: /^G-[A-Z0-9]+$/i.test(gaId) ? gaId : "",
    contactEmail: (process.env.CONTACT_EMAIL || "").trim(),
    contactWhatsapp: (process.env.CONTACT_WHATSAPP || "").replace(/[^\d+]/g, ""),
  };

  response.setHeader("Content-Type", "application/javascript; charset=utf-8");
  response.setHeader("Cache-Control", "public, max-age=300, s-maxage=300");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.status(200).send(`window.GK_CONFIG=${JSON.stringify(payload)};`);
}