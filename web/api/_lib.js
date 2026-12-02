// Shared server code for Second Seat web: Claude client, streaming loop,
// friendly errors, and a light abuse guard. Files starting with _ are not routes.
import Anthropic from "@anthropic-ai/sdk";

export const MODEL = process.env.SS_MODEL || "claude-opus-5-5";
const client = new Anthropic({ maxRetries: 1 });

// ---------- abuse guard (best effort, per server instance) ----------
const hits = new Map();
const LIMIT_PER_HOUR = Number(process.env.SS_LIMIT_PER_HOUR || 60);

export function guard(request) {
  if (process.env.SS_DISABLED === "1") {
    return "This test is paused right now. Try again later.";
  }
  const ip = (request.headers.get("x-forwarded-for") || "local").split(",")[0].trim();
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 3600_000);
  if (list.length >= LIMIT_PER_HOUR) {
    return "You've hit the hourly limit for this test. Give it a bit and try again.";
  }
  list.push(now);
  hits.set(ip, list);
  return null;
}

export function jsonError(text, status = 400) {
  return new Response(JSON.stringify({ error: text }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// ---------- server-sent events ----------
export function sse(run) {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj) => controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`));
      // Keep the connection alive during long searches.
      const ping = setInterval(() => controller.enqueue(enc.encode(": ping\n\n")), 15000);
      try {
        await run(send);
      } catch (err) {
        console.error("second-seat error", err?.status, err?.message);
        send({ t: "error", text: friendlyError(err) });
      } finally {
        clearInterval(ping);
        send({ t: "done" });
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}

export function friendlyError(err) {
  const msg = String(err?.message || "");
  if (/credit balance/i.test(msg)) {
    return "The AI is out of credits right now, so it can't answer. Whoever runs this test needs to add API credits.";
  }
  if (err instanceof Anthropic.RateLimitError || err?.status === 429) {
    return "Lots of people are asking at once. Wait a minute and try again.";
  }
  if (err?.status === 529 || /overloaded/i.test(msg)) {
    return "The AI is busy right now. Try again in a minute.";
  }
  if (err instanceof Anthropic.AuthenticationError) {
    return "This test isn't connected to the AI correctly. Whoever runs it needs to check the API key.";
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return "Couldn't reach the AI. Check your connection and try again.";
  }
  return "Something broke on our side. Try again, and if it keeps happening, start a new chat.";
}

// ---------- attachments -> content blocks ----------
const MAX_FILE_B64 = 4_000_000;
export function attachmentBlocks(files = []) {
  const blocks = [];
  for (const f of files.slice(0, 5)) {
    if (!f || typeof f.data !== "string" || f.data.length > MAX_FILE_B64) continue;
    const type = String(f.type || "");
    const title = String(f.name || "file").slice(0, 120);
    if (type === "application/pdf") {
      blocks.push({ type: "document", title, source: { type: "base64", media_type: "application/pdf", data: f.data } });
    } else if (/^image\/(png|jpeg|gif|webp)$/.test(type)) {
      blocks.push({ type: "image", source: { type: "base64", media_type: type, data: f.data } });
    } else if (/^text\/|csv|markdown|json/.test(type) || /\.(txt|md|csv)$/i.test(title)) {
      const text = Buffer.from(f.data, "base64").toString("utf8").slice(0, 200_000);
      blocks.push({ type: "document", title, source: { type: "text", media_type: "text/plain", data: text } });
    }
  }
  return blocks;
}

// ---------- the streaming loop ----------
// Streams text to the browser, shows what it is searching or reading, collects
// sources, resumes pause_turn, and answers client tool calls via onToolUse.
export async function runLoop({ system, messages, tools, effort, maxTokens, send, onToolUse, maxIters = 6 }) {
  let msgs = [...messages];
  let useFallbacks = process.env.SS_FALLBACKS !== "0";
  const seen = new Set();
  let finalText = "";

  for (let i = 0; i < maxIters; i++) {
    const params = {
      model: MODEL,
      max_tokens: maxTokens,
      system,
      messages: msgs,
      ...(tools && tools.length ? { tools } : {}),
      thinking: { type: "adaptive" },
      output_config: { effort },
      cache_control: { type: "ephemeral" },
    };
    if (useFallbacks) {
      params.betas = ["server-side-fallback-2026-07-01"];
      params.fallbacks = "default";
    }

    let msg;
    try {
      msg = await streamOnce(params, send, (t) => (finalText += t));
    } catch (err) {
      // If fallbacks are not available on this account, run once without them.
      if (useFallbacks && err?.status === 400 && /fallback/i.test(String(err?.message))) {
        useFallbacks = false;
        i--;
        continue;
      }
      throw err;
    }

    const sources = [];
    for (const b of msg.content) {
      if (b.type === "text" && Array.isArray(b.citations)) {
        for (const c of b.citations) {
          if (c.type === "web_search_result_location" && c.url && !seen.has(c.url)) {
            seen.add(c.url);
            sources.push({ url: c.url, title: c.title || c.url });
          }
        }
      }
    }
    if (sources.length) send({ t: "sources", items: sources });

    if (msg.stop_reason === "refusal") {
      send({ t: "text", text: "\n\nI can't help with that one. Try asking it a different way." });
      break;
    }
    if (msg.stop_reason === "pause_turn") {
      msgs = [...msgs, { role: "assistant", content: msg.content }];
      continue;
    }
    if (msg.stop_reason === "tool_use" && onToolUse) {
      const results = [];
      for (const b of msg.content) {
        if (b.type === "tool_use") results.push(await onToolUse(b));
      }
      msgs = [...msgs, { role: "assistant", content: msg.content }, { role: "user", content: results }];
      continue;
    }
    if (msg.stop_reason === "max_tokens") {
      send({ t: "text", text: "\n\n(I ran out of room there. Say \"keep going\" and I'll finish.)" });
    }
    break;
  }
  return finalText;
}

async function streamOnce(params, send, onText) {
  const stream = client.beta.messages.stream(params);
  const pending = new Map(); // index -> { name, json }
  for await (const ev of stream) {
    if (ev.type === "content_block_start" && ev.content_block.type === "server_tool_use") {
      pending.set(ev.index, { name: ev.content_block.name, json: "" });
      send({ t: "status", text: ev.content_block.name === "web_fetch" ? "Reading a page" : "Searching the web" });
    } else if (ev.type === "content_block_delta") {
      if (ev.delta.type === "text_delta") {
        send({ t: "text", text: ev.delta.text });
        onText(ev.delta.text);
      } else if (ev.delta.type === "input_json_delta" && pending.has(ev.index)) {
        pending.get(ev.index).json += ev.delta.partial_json;
      }
    } else if (ev.type === "content_block_stop" && pending.has(ev.index)) {
      const p = pending.get(ev.index);
      pending.delete(ev.index);
      try {
        const input = JSON.parse(p.json || "{}");
        if (p.name === "web_search" && input.query) send({ t: "status", text: `Searching: ${String(input.query).slice(0, 90)}` });
        if (p.name === "web_fetch" && input.url) send({ t: "status", text: `Reading: ${String(input.url).replace(/^https?:\/\//, "").slice(0, 70)}` });
      } catch {
        /* status line only; ignore partial input */
      }
    }
  }
  return stream.finalMessage();
}

export const WEB_TOOLS = (searches, fetches) => [
  { type: "web_search_20260209", name: "web_search", max_uses: searches },
  { type: "web_fetch_20260209", name: "web_fetch", max_uses: fetches },
];
