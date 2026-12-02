// POST /api/crm: read a CRM with the owner's key and return a totals-only
// snapshot for their notes. The key is used for this request only.
import { guard, jsonError } from "./_lib.js";
import { crmSnapshot, CrmError } from "./_crm.js";

export async function POST(request) {
  const blocked = guard(request);
  if (blocked) return jsonError(blocked, 429);
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonError("That request didn't come through right. Try again.");
  }
  try {
    const snap = await crmSnapshot(body || {});
    return new Response(JSON.stringify(snap), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch (err) {
    if (err instanceof CrmError) return jsonError(err.message, 400);
    console.error("crm error", err?.message);
    return jsonError("Couldn't reach the CRM. Try again in a minute.", 502);
  }
}
