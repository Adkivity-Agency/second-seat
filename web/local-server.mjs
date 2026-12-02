// Local mode: the same Second Seat app on http://localhost:4321, with the AI
// running through the Claude Code CLI you are signed into (your Claude plan),
// not the API. For the owner's own use on their own computer only. Anthropic's
// terms don't allow a personal plan to serve other people, so the public link
// stays on the API.
//
// Run:  node local-server.mjs      then open http://localhost:4321
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { KNOWLEDGE } from "./api/_knowledge.js";
import { RESEARCH_SYSTEM, buildResearchForm } from "./api/research.js";
import { crmSnapshot, CrmError } from "./api/_crm.js";
import { readDrive, DriveError, DRIVE_SYSTEM } from "./api/_drive.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4321);
const CLAUDE = process.env.CLAUDE_BIN || "claude";
const MODEL = process.env.SS_LOCAL_MODEL || "claude-opus-5-5";
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/app.css": ["app.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "application/javascript; charset=utf-8"],
  "/privacy.html": ["privacy.html", "text/html; charset=utf-8"],
  "/terms.html": ["terms.html", "text/html; charset=utf-8"],
  "/accessibility.html": ["accessibility.html", "text/html; charset=utf-8"],
};

const LOCAL_NOTES = `

## Running in local mode

- To save a lasting fact to the owner's notes, put it on its own line at the very end of your reply, in exactly this form, one fact per line:
  SAVE_NOTE[section]: the fact as one short sentence
  where section is one of business, offers, voice, numbers, decisions, competitors, sops, people. The app removes these lines and shows "Saved to your notes" instead. Never save passwords, keys, card or bank numbers, or customers' personal details.
- To add to the owner's money-found ledger, put a line at the very end of your reply in exactly this form:
  MONEY[found]: 12000 | Unsigned estimates since June | 8 open estimates x 10% x $15,000, an estimate
  Use found only for a specific opportunity in this business with a dollar estimate and the math. Use MONEY[recovered] only when the owner reports real money that came in. Never log the same item twice.
- Don't narrate your searches ("Let me look that up"). Just research quietly and answer.
- Files the owner attaches are in your working folder. Read them with the Read tool.`;

function readBody(req, limit = 25_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error("too big")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function saveFiles(dir, files = []) {
  const names = [];
  for (const f of (Array.isArray(files) ? files : []).slice(0, 5)) {
    if (!f || typeof f.data !== "string") continue;
    const safe = String(f.name || "file").replace(/[^\w.\- ]+/g, "_").slice(0, 80) || "file";
    fs.writeFileSync(path.join(dir, safe), Buffer.from(f.data, "base64"));
    names.push(safe);
  }
  return names;
}

// Filters SAVE_NOTE lines out of streamed text and turns them into note events.
function noteFilter(emitText, emitNote, emitMoney = () => {}) {
  let atLineStart = true;
  let holding = false;
  let hold = "";
  const KEYS = ["SAVE_NOTE", "MONEY"];
  const finishLine = (line) => {
    const m = line.match(/^\s*SAVE_NOTE\[(\w+)\]:\s*(.+?)\s*$/);
    const g = line.match(/^\s*MONEY\[(found|recovered)\]:\s*\$?([\d,]+)\s*\|\s*([^|]+?)\s*\|\s*(.+?)\s*$/);
    if (m) emitNote(m[1], m[2]);
    else if (g) emitMoney(g[1], Number(g[2].replace(/,/g, "")), g[3], g[4]);
    else emitText(line);
  };
  return {
    push(text) {
      let out = "";
      for (const c of text) {
        if (holding) {
          hold += c;
          if (c === "\n") { if (out) { emitText(out); out = ""; } finishLine(hold); hold = ""; holding = false; atLineStart = true; }
          else if (!KEYS.some((K) => K.startsWith(hold) || hold.startsWith(K))) { out += hold; hold = ""; holding = false; atLineStart = false; }
        } else if (atLineStart && (c === "S" || c === "M")) {
          holding = true; hold = c;
        } else {
          out += c;
          atLineStart = c === "\n";
        }
      }
      if (out) emitText(out);
    },
    end() { if (holding && hold) finishLine(hold); },
  };
}

function runClaude({ res, req, system, prompt, cwd, filterNotes }) {
  const send = (obj) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`); };
  if (!res.headersSent) res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform" });

  const args = [
    "-p", prompt,
    "--output-format", "stream-json", "--verbose", "--include-partial-messages",
    "--system-prompt", system,
    "--model", MODEL,
    "--setting-sources", "project",
    "--strict-mcp-config",
    "--tools", "WebSearch", "WebFetch", "Read",
    "--allowedTools", "WebSearch", "WebFetch", "Read",
    "--max-turns", "40",
  ];
  // Use the signed-in Claude plan, never an API key that may be in this shell.
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  const child = spawn(CLAUDE, args, { cwd, env });
  const killer = setTimeout(() => child.kill("SIGTERM"), 8 * 60_000);
  req.on("close", () => { if (!res.writableEnded) child.kill("SIGTERM"); });

  const tools = new Map();
  const filter = filterNotes
    ? noteFilter((t) => send({ t: "text", text: t }), (section, note) => send({ t: "note", section, note }),
        (kind, amount, title, math) => send({ t: "money", kind, amount, title: title.slice(0, 120), math: math.slice(0, 300) }))
    : { push: (t) => send({ t: "text", text: t }), end() {} };
  let buf = "";
  let gotText = false;
  let errText = "";

  child.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (e.type === "stream_event") {
        const ev = e.event || {};
        if (ev.type === "content_block_start" && ev.content_block?.type === "tool_use") {
          tools.set(ev.index, { name: ev.content_block.name, json: "" });
          send({ t: "status", text: ev.content_block.name === "WebFetch" ? "Reading a page" : ev.content_block.name === "Read" ? "Reading your file" : "Searching the web" });
        } else if (ev.type === "content_block_delta" && ev.delta?.type === "input_json_delta" && tools.has(ev.index)) {
          tools.get(ev.index).json += ev.delta.partial_json || "";
        } else if (ev.type === "content_block_stop" && tools.has(ev.index)) {
          const tl = tools.get(ev.index);
          tools.delete(ev.index);
          try {
            const input = JSON.parse(tl.json || "{}");
            if (tl.name === "WebSearch" && input.query) send({ t: "status", text: `Searching: ${String(input.query).slice(0, 90)}` });
            if (tl.name === "WebFetch" && input.url) send({ t: "status", text: `Reading: ${String(input.url).replace(/^https?:\/\//, "").slice(0, 70)}` });
          } catch { /* status only */ }
        } else if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") {
          gotText = true;
          filter.push(ev.delta.text);
        } else if (ev.type === "message_start") {
          tools.clear();
        }
      } else if (e.type === "result" && e.is_error) {
        errText = String(e.result || e.subtype || "");
      }
    }
  });
  let stderr = "";
  child.stderr.on("data", (c) => { stderr += c.toString("utf8"); });
  child.on("error", () => {
    send({ t: "error", text: "Couldn't start Claude Code. Make sure the claude command works in your terminal and you're signed in." });
  });
  child.on("close", (code) => {
    clearTimeout(killer);
    filter.end();
    if (!gotText || code !== 0) {
      const why = `${errText} ${stderr}`;
      if (/log ?in|auth|credential/i.test(why)) send({ t: "error", text: "Claude Code isn't signed in. Run claude in your terminal, sign in, then try again." });
      else if (/limit|quota|usage/i.test(why)) send({ t: "error", text: "You've hit your Claude plan's usage limit for now. Try again later." });
      else if (!gotText) send({ t: "error", text: "Claude Code stopped before answering. Try again." });
      if (why.trim()) console.error("claude:", why.trim().slice(0, 400));
    }
    send({ t: "done" });
    res.end();
    fs.rm(cwd, { recursive: true, force: true }, () => {});
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "GET" && /^\/assets\/[\w.-]+\.(woff2|webp|png|svg)$/.test(url.pathname)) {
    const file = path.join(here, url.pathname);
    if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    const type = { woff2: "font/woff2", webp: "image/webp", png: "image/png", svg: "image/svg+xml" }[url.pathname.split(".").pop()];
    res.writeHead(200, { "content-type": type, "cache-control": "public, max-age=86400" });
    fs.createReadStream(file).pipe(res);
    return;
  }

  if (req.method === "GET" && STATIC[url.pathname]) {
    const [file, type] = STATIC[url.pathname];
    res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
    fs.createReadStream(path.join(here, file)).pipe(res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/crm") {
    const json = (status, obj) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(obj)); };
    try {
      const body = JSON.parse(await readBody(req, 100_000));
      json(200, await crmSnapshot(body || {}));
    } catch (err) {
      if (err instanceof CrmError) json(400, { error: err.message });
      else { console.error("crm:", err?.message); json(502, { error: "Couldn't reach the CRM. Try again in a minute." }); }
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/drive") {
    let body;
    try { body = JSON.parse(await readBody(req, 100_000)); } catch { body = {}; }
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform" });
    const send = (obj) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`); };
    let result;
    try {
      result = await readDrive(String(body.links || "").slice(0, 5000), (text) => send({ t: "status", text }));
    } catch (err) {
      send({ t: "error", text: err instanceof DriveError ? err.message : "Couldn't open those links. Try again." });
      send({ t: "done" });
      res.end();
      return;
    }
    send({ t: "files", read: result.files.map((f) => f.name), skipped: result.skipped });
    if (!result.files.length) {
      send({ t: "error", text: "Nothing could be read. Make sure the folder or files are shared as \"Anyone with the link can view\"." });
      send({ t: "done" });
      res.end();
      return;
    }
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "second-seat-drive-"));
    const names = result.files.map((f, i) => {
      const base = `${String(i + 1).padStart(2, "0")} ${f.name}`.replace(/[^\w.\- ]+/g, "_").slice(0, 80);
      const file = f.type === "pdf" ? (base.endsWith(".pdf") ? base : `${base}.pdf`) : `${base}.txt`;
      fs.writeFileSync(path.join(cwd, file), f.type === "pdf" ? Buffer.from(f.base64, "base64") : f.text);
      return file;
    });
    send({ t: "status", text: `Reading ${names.length} document${names.length === 1 ? "" : "s"} closely` });
    const prompt = `The owner's documents are in your working folder: ${names.join(", ")}. Read every one with the Read tool, then write the digest.`;
    runClaude({ res, req, system: DRIVE_SYSTEM, prompt, cwd, filterNotes: false });
    return;
  }

  if (req.method === "POST" && (url.pathname === "/api/research" || url.pathname === "/api/chat")) {
    let body;
    try { body = JSON.parse(await readBody(req)); } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "That request didn't come through right. Try again." }));
      return;
    }
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "second-seat-"));
    const files = saveFiles(cwd, body.files);
    const fileLine = files.length ? `\n\nThe owner attached these files in your working folder: ${files.join(", ")}. Read them.` : "";

    if (url.pathname === "/api/research") {
      const built = buildResearchForm(body);
      if (built.error) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: built.error }));
        return;
      }
      const prompt = `The owner filled this in:\n\n${built.form}${fileLine}\n\nThe current year is ${new Date().getFullYear()}. Research this company and write the notes.`;
      runClaude({ res, req, system: RESEARCH_SYSTEM, prompt, cwd, filterNotes: false });
      // First status line, same as the hosted version.
      res.write(`data: ${JSON.stringify({ t: "status", text: `Starting on ${built.company}` })}\n\n`);
      return;
    }

    const history = (Array.isArray(body.messages) ? body.messages : []).slice(-30)
      .filter((m) => m && ["user", "assistant"].includes(m.role) && String(m.content || "").trim());
    const last = history.pop();
    if (!last || last.role !== "user") {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Type a question first." }));
      return;
    }
    const today = new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "America/New_York" });
    const brain = String(body.brain || "").slice(0, 60_000);
    const system = `${KNOWLEDGE}${LOCAL_NOTES}\n\n# The owner's notes (read these before answering)\n\n${brain || "None yet. Ask what you need as you go."}\n\nToday is ${today}.`;
    const transcript = history.map((m) => `${m.role === "user" ? "Owner" : "You"}: ${String(m.content).slice(0, 12_000)}`).join("\n\n");
    const prompt = `${transcript ? `Our conversation so far:\n\n${transcript}\n\n` : ""}The owner's new message:\n\n${String(last.content).slice(0, 12_000)}${fileLine}`;
    runClaude({ res, req, system, prompt, cwd, filterNotes: true });
    return;
  }

  res.writeHead(404, { "content-type": "text/plain" });
  res.end("Not found");
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Second Seat (local mode, runs on your Claude plan) is at http://localhost:${PORT}`);
});
