// POST /api/signup: a free-trial sign-up. Forwards to Adkivity's site-lead edge
// function, which saves the lead in Adkivity's database FIRST, then upserts the
// GoHighLevel contact with tags site-lead, site-second-seat-trial, src-site and
// fires the approved "every opt-in alerts Ryan" workflow. Nothing is emailed or
// texted to the prospect from here.
import { jsonError } from "./_lib.js";

const SITE_LEAD = "https://dtcfyldtmpesfxxjjprj.supabase.co/functions/v1/site-lead";
export const INTENT = "second-seat-trial";

export async function POST(request) {
  let b;
  try {
    b = await request.json();
  } catch {
    return jsonError("That didn't come through right. Try again.");
  }
  const s = (v, n) => String(v ?? "").trim().slice(0, n);
  const trade = s(b.trade, 40);
  const city = s(b.city, 60);
  const body = {
    intent: INTENT,
    name: s(b.name, 120),
    email: s(b.email, 254),
    phone: s(b.phone, 30),
    company: s(b.company, 120),
    sms_transactional: b.sms_transactional === true,
    sms_marketing: b.sms_marketing === true,
    detail: [trade, city].filter(Boolean).join(" in ").slice(0, 80),
    page_url: s(b.page_url, 500) || "https://second-seat-five.vercel.app/",
    utm_source: s(b.utm_source, 100),
    utm_medium: s(b.utm_medium, 100),
    utm_campaign: s(b.utm_campaign, 150),
    gclid: s(b.gclid, 200),
    fbclid: s(b.fbclid, 300),
    hp_x9: s(b.hp_x9, 50),
  };
  try {
    // ?dry=1 checks the whole path without saving or calling GoHighLevel.
    const dry = new URL(request.url).searchParams.get("dry") === "1";
    const res = await fetch(SITE_LEAD + (dry ? "?dry=1" : ""), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return jsonError(out.error || "We couldn't save your sign-up. Try again.", res.status === 400 ? 400 : 502);
    return new Response(JSON.stringify({ ok: true, dry: out.dry === true }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch (err) {
    console.error("signup relay failed", err?.message);
    return jsonError("We couldn't save your sign-up. Try again in a minute.", 502);
  }
}
