// Google Drive reader for links the owner shares as "anyone with the link can
// view". Reads Google Docs, Sheets and Slides as text, PDFs and text files as
// files, and lists the files in a shared folder. No Google account or key.

export class DriveError extends Error {}

const MAX_FILES = 15;
const MAX_TEXT = 80_000;
const MAX_PDF_BYTES = 8_000_000;

// Turn pasted links into items we know how to read.
export function parseLinks(input) {
  const items = [];
  const seen = new Set();
  const text = String(input || "");
  const patterns = [
    [/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]{10,})/g, "folder"],
    [/drive\.google\.com\/(?:open|embeddedfolderview)\?id=([\w-]{10,})/g, "unknown"],
    [/docs\.google\.com\/document\/d\/([\w-]{10,})/g, "doc"],
    [/docs\.google\.com\/spreadsheets\/d\/([\w-]{10,})/g, "sheet"],
    [/docs\.google\.com\/presentation\/d\/([\w-]{10,})/g, "slides"],
    [/drive\.google\.com\/file\/d\/([\w-]{10,})/g, "file"],
  ];
  for (const [re, kind] of patterns) {
    for (const m of text.matchAll(re)) {
      if (seen.has(m[1])) continue;
      seen.add(m[1]);
      items.push({ id: m[1], kind, name: "" });
    }
  }
  return items;
}

async function get(url) {
  const res = await fetch(url, { redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 SecondSeat/1.0" } });
  const finalUrl = res.url || url;
  // Private files bounce to the Google sign-in page.
  if (/accounts\.google\.com|ServiceLogin/i.test(finalUrl)) {
    throw new DriveError("not shared");
  }
  if (!res.ok) throw new DriveError(res.status === 404 ? "not found" : `error ${res.status}`);
  return res;
}

// List a shared folder (one level). Returns items with names.
export async function listFolder(id) {
  const res = await get(`https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(id)}`);
  const html = await res.text();
  const out = [];
  const entry = /<div class="flip-entry" id="entry-([\w-]+)"[\s\S]*?<a href="([^"]+)"[\s\S]*?<div class="flip-entry-title">([\s\S]*?)<\/div>/g;
  for (const m of html.matchAll(entry)) {
    const [, fid, href, rawName] = m;
    const name = rawName.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
    let kind = "file";
    if (/\/document\/d\//.test(href)) kind = "doc";
    else if (/\/spreadsheets\/d\//.test(href)) kind = "sheet";
    else if (/\/presentation\/d\//.test(href)) kind = "slides";
    else if (/\/folders\//.test(href)) kind = "folder";
    out.push({ id: fid, kind, name });
  }
  if (!out.length && !/flip-entry/.test(html)) throw new DriveError("not shared");
  return out;
}

// Read one item. Returns { name, type: "text" | "pdf", text?, base64? } or a skip reason.
export async function readItem(item) {
  const id = encodeURIComponent(item.id);
  try {
    if (item.kind === "doc") {
      const t = await (await get(`https://docs.google.com/document/d/${id}/export?format=txt`)).text();
      return { name: item.name || "Google Doc", type: "text", text: t.slice(0, MAX_TEXT) };
    }
    if (item.kind === "sheet") {
      const t = await (await get(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv`)).text();
      return { name: item.name || "Google Sheet", type: "text", text: t.slice(0, MAX_TEXT) };
    }
    if (item.kind === "slides") {
      const t = await (await get(`https://docs.google.com/presentation/d/${id}/export/txt`)).text();
      return { name: item.name || "Google Slides", type: "text", text: t.slice(0, MAX_TEXT) };
    }
    // Uploaded file: download and check what it is.
    const res = await get(`https://drive.google.com/uc?export=download&id=${id}`);
    const type = res.headers.get("content-type") || "";
    const disp = res.headers.get("content-disposition") || "";
    const fname = item.name || (disp.match(/filename="?([^";]+)"?/) || [])[1] || "Drive file";
    if (/text\/html/.test(type)) return { name: fname, skip: "too big to download without a sign-in, or not a readable file" };
    const buf = Buffer.from(await res.arrayBuffer());
    if (/pdf/.test(type) || /\.pdf$/i.test(fname)) {
      if (buf.length > MAX_PDF_BYTES) return { name: fname, skip: "PDF over 8 MB" };
      return { name: fname, type: "pdf", base64: buf.toString("base64") };
    }
    if (/^text\/|csv|json|markdown/.test(type) || /\.(txt|md|csv)$/i.test(fname)) {
      return { name: fname, type: "text", text: buf.toString("utf8").slice(0, MAX_TEXT) };
    }
    return { name: fname, skip: "file type it can't read yet (Word files: open in Google Docs or save as PDF)" };
  } catch (err) {
    if (err instanceof DriveError && err.message === "not shared") {
      return { name: item.name || "A linked file", skip: "not shared as \"anyone with the link\"" };
    }
    return { name: item.name || "A linked file", skip: "couldn't be read, or not shared as \"anyone with the link\"" };
  }
}

// Expand folders, then read up to MAX_FILES items. Reports progress with onStatus.
export async function readDrive(links, onStatus = () => {}) {
  const start = parseLinks(links);
  if (!start.length) throw new DriveError("Paste a Google Drive folder or file link.");
  const queue = [];
  const skipped = [];
  for (const it of start) {
    if (it.kind === "folder" || it.kind === "unknown") {
      onStatus("Opening the folder");
      try {
        const kids = await listFolder(it.id);
        for (const k of kids) {
          if (k.kind === "folder") {
            try { queue.push(...(await listFolder(k.id)).filter((x) => x.kind !== "folder")); } catch { skipped.push({ name: k.name, skip: "subfolder couldn't be opened" }); }
          } else queue.push(k);
        }
      } catch {
        skipped.push({ name: "Folder", skip: "not shared as \"anyone with the link\"" });
      }
    } else queue.push(it);
  }
  const files = [];
  for (const it of queue.slice(0, MAX_FILES)) {
    onStatus(`Reading: ${it.name || "a file"}`);
    const r = await readItem(it);
    if (r.skip) skipped.push(r);
    else if ((r.text && r.text.trim()) || r.base64) files.push(r);
    else skipped.push({ name: r.name, skip: "empty" });
  }
  if (queue.length > MAX_FILES) skipped.push({ name: `${queue.length - MAX_FILES} more files`, skip: `only the first ${MAX_FILES} are read at a time` });
  return { files, skipped };
}

export const DRIVE_SYSTEM = `You read a home service company's own documents (offers, price sheets, contracts, service agreements, SOPs, scripts, marketing plans, reports) so their AI advisor stays aligned with them.

Write ONLY a digest in this exact shape, nothing before the first heading. Plain words, short lines, no em dashes, no emojis. After each fact, name the document it came from in parentheses. Quote exact numbers, terms and promises. Never invent anything; if a section has nothing, write "Nothing in these files."

## From your Drive
### Documents read
(one line each: name and what it is)
### Services, offers and pricing
### Contract and agreement terms
(warranties, guarantees, payment terms, cancellation, what's excluded, anything a customer is promised)
### How the work gets done (SOPs)
### Messaging and positioning
(how they describe themselves, claims, phrases, tone)
### Audiences and targeting
(who they serve, areas, segments, any audience or ad targeting notes)
### Numbers and goals
### Rules to follow
(things the advisor must stay consistent with when writing messaging, offers or ads for them)
### Conflicts or gaps
(anything that contradicts other documents or looks out of date)`;
