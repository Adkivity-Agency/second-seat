// POST /api/drive: read shared Google Drive links and stream back a digest
// for the owner's notes.
import { guard, jsonError, sse, runLoop } from "./_lib.js";
import { readDrive, DriveError, DRIVE_SYSTEM } from "./_drive.js";

export async function POST(request) {
  const blocked = guard(request);
  if (blocked) return jsonError(blocked, 429);
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonError("That request didn't come through right. Try again.");
  }
  const links = String(body.links || "").slice(0, 5000);

  return sse(async (send) => {
    let result;
    try {
      result = await readDrive(links, (text) => send({ t: "status", text }));
    } catch (err) {
      send({ t: "error", text: err instanceof DriveError ? err.message : "Couldn't open those links. Try again." });
      return;
    }
    send({ t: "files", read: result.files.map((f) => f.name), skipped: result.skipped });
    if (!result.files.length) {
      send({ t: "error", text: "Nothing could be read. Make sure the folder or files are shared as \"Anyone with the link can view\"." });
      return;
    }
    send({ t: "status", text: `Reading ${result.files.length} document${result.files.length === 1 ? "" : "s"} closely` });
    const content = [];
    for (const f of result.files) {
      if (f.type === "pdf") content.push({ type: "document", title: f.name, source: { type: "base64", media_type: "application/pdf", data: f.base64 } });
      else content.push({ type: "document", title: f.name, source: { type: "text", media_type: "text/plain", data: f.text } });
    }
    content.push({ type: "text", text: "Write the digest of these documents." });
    await runLoop({ system: DRIVE_SYSTEM, messages: [{ role: "user", content }], tools: [], effort: "medium", maxTokens: 32000, send, maxIters: 2 });
  });
}
