// CRM snapshot: reads a CRM with the owner's key and returns totals only
// (lead counts by month, source and tag; pipeline stages; win rate; values).
// No names, phones or emails leave this function. The key is used for these
// calls and never stored.

const GHL = "https://services.leadconnectorhq.com";

export class CrmError extends Error {}

async function ghl(path, key, init = {}) {
  const res = await fetch(GHL + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${key}`,
      Version: "2021-07-28",
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  if (res.status === 401 || res.status === 403) {
    throw new CrmError("GoHighLevel didn't accept that key. Check it's a Private Integration key for this sub-account with read access to contacts and opportunities.");
  }
  if (res.status === 404) throw new CrmError("GoHighLevel couldn't find that Location ID. Copy it from Settings, Business Profile in the sub-account.");
  if (res.status === 429) throw new CrmError("GoHighLevel says we're asking too fast. Wait a minute and try again.");
  if (!res.ok) throw new CrmError(`GoHighLevel returned an error (${res.status}). Try again in a minute.`);
  return res.json();
}

const monthKey = (d) => {
  const t = new Date(d);
  return isNaN(t) ? null : `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}`;
};
const monthName = (k) => new Date(`${k}-15T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const tally = (map, k, n = 1) => { if (k) map.set(k, (map.get(k) || 0) + n); };
const top = (map, n) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
const money = (n) => `$${Math.round(n).toLocaleString("en-US")}`;

export async function ghlSnapshot({ key, locationId, maxRecords = 1000 }) {
  if (!key || !locationId) throw new CrmError("Add both the API key and the Location ID.");
  const loc = encodeURIComponent(locationId);

  // Contacts: newest first, only the fields we count.
  const contacts = [];
  let total = 0;
  for (let page = 1; contacts.length < maxRecords && page <= 10; page++) {
    const d = await ghl("/contacts/search", key, {
      method: "POST",
      body: JSON.stringify({
        locationId,
        page,
        pageLimit: 100,
        sort: [{ field: "dateAdded", direction: "desc" }],
        projection: ["id", "source", "tags", "dateAdded", "type"],
      }),
    });
    total = d.total ?? total;
    const batch = Array.isArray(d.contacts) ? d.contacts : [];
    contacts.push(...batch);
    if (batch.length < 100) break;
  }

  // Pipelines, for stage names.
  const pipes = (await ghl(`/opportunities/pipelines?locationId=${loc}`, key)).pipelines || [];
  const stageName = new Map();
  const pipeName = new Map();
  for (const p of pipes) {
    pipeName.set(p.id, p.name);
    for (const s of p.stages || []) stageName.set(s.id, s.name);
  }

  // Opportunities: newest first, follow the cursor.
  const opps = [];
  let oppTotal = 0;
  let cursor = "";
  for (let i = 0; opps.length < maxRecords && i < 10; i++) {
    const d = await ghl(`/opportunities/search?locationId=${loc}&limit=100&status=all${cursor}`, key);
    oppTotal = d.meta?.total ?? oppTotal;
    const batch = Array.isArray(d.opportunities) ? d.opportunities : [];
    // Keep only what we count. Drop contact details right here.
    for (const o of batch) {
      opps.push({ status: o.status, value: Number(o.monetaryValue) || 0, pipelineId: o.pipelineId, stageId: o.pipelineStageId, source: o.source, createdAt: o.createdAt });
    }
    if (batch.length < 100 || !d.meta?.startAfterId) break;
    cursor = `&startAfter=${encodeURIComponent(d.meta.startAfter)}&startAfterId=${encodeURIComponent(d.meta.startAfterId)}`;
  }

  // ---- tallies ----
  const byMonth = new Map(), bySource = new Map(), byTag = new Map(), byType = new Map();
  for (const c of contacts) {
    tally(byMonth, monthKey(c.dateAdded));
    tally(bySource, (c.source || "").trim() || "(no source set)");
    for (const t of c.tags || []) tally(byTag, String(t).trim().toLowerCase());
    tally(byType, c.type || "unknown");
  }
  const months = [...byMonth.keys()].sort().slice(-6);

  const status = new Map(), statusValue = new Map(), stageCount = new Map(), stageValue = new Map(), oppSource = new Map(), wonBySource = new Map();
  for (const o of opps) {
    tally(status, o.status);
    tally(statusValue, o.status, o.value);
    if (o.status === "open") {
      const k = `${pipeName.get(o.pipelineId) || "Pipeline"} / ${stageName.get(o.stageId) || "Unknown stage"}`;
      tally(stageCount, k);
      tally(stageValue, k, o.value);
    }
    const src = (o.source || "").trim() || "(no source set)";
    tally(oppSource, src);
    if (o.status === "won") tally(wonBySource, src);
  }
  const won = status.get("won") || 0;
  const lost = status.get("lost") || 0;
  const winRate = won + lost ? Math.round((won / (won + lost)) * 100) : null;
  const avgWon = won ? (statusValue.get("won") || 0) / won : 0;

  const today = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });
  const lines = [
    `## From your CRM (GoHighLevel, read ${today})`,
    `Totals from the CRM. Breakdowns use the newest ${contacts.length.toLocaleString()} contacts and ${opps.length.toLocaleString()} opportunities.`,
    "",
    `- Contacts in the CRM: ${Number(total).toLocaleString()}`,
    `- New contacts by month: ${months.map((m) => `${monthName(m)} ${byMonth.get(m)}`).join(", ") || "none"}`,
    `- Contact types: ${top(byType, 5).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}`,
    `- Top lead sources: ${top(bySource, 10).map(([k, v]) => `${k} (${v})`).join(", ") || "none"}`,
    `- Most used tags: ${top(byTag, 15).map(([k, v]) => `${k} (${v})`).join(", ") || "none"}`,
    "",
    `- Opportunities in the CRM: ${Number(oppTotal).toLocaleString()}`,
    `- By status: ${top(status, 6).map(([k, v]) => `${k} ${v} (${money(statusValue.get(k) || 0)})`).join(", ") || "none"}`,
    `- Win rate (won vs lost): ${winRate === null ? "not enough closed deals" : `${winRate}%`}`,
    `- Average won deal: ${won ? money(avgWon) : "no won deals with a value"}`,
    `- Open deals by stage: ${top(stageCount, 12).map(([k, v]) => `${k}: ${v} (${money(stageValue.get(k) || 0)})`).join("; ") || "none"}`,
    `- Deals by source: ${top(oppSource, 8).map(([k, v]) => `${k} (${v}${wonBySource.get(k) ? `, ${wonBySource.get(k)} won` : ""})`).join(", ") || "none"}`,
    `- Pipelines: ${pipes.map((p) => `${p.name} (${(p.stages || []).map((s) => s.name).join(" > ")})`).join("; ") || "none"}`,
  ];
  return { markdown: lines.join("\n"), counts: { contacts: contacts.length, opportunities: opps.length } };
}

export async function crmSnapshot({ provider, key, locationId }) {
  if (provider === "ghl") return ghlSnapshot({ key: String(key || "").trim(), locationId: String(locationId || "").trim() });
  throw new CrmError("That CRM isn't supported yet.");
}
