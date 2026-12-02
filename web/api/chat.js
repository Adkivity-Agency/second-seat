// POST /api/chat: one advisor turn. The browser holds the owner's notes and
// history (no accounts), sends them each turn, and gets a stream back.
import { guard, jsonError, sse, runLoop, attachmentBlocks, WEB_TOOLS } from "./_lib.js";
import { KNOWLEDGE } from "./_knowledge.js";

const SECTIONS = ["business", "offers", "voice", "numbers", "decisions", "competitors", "sops", "people"];

const SAVE_NOTE = {
  name: "save_note",
  description:
    "Save one lasting fact about the owner's business to their notes, so you remember it next time. Use it when the owner tells you a price, a service, a number, a hire, a decision, a goal, a preference, or corrects something in the notes. One fact per call, written as a short plain sentence. Never save passwords, keys, card or bank numbers, or customers' personal details.",
  input_schema: {
    type: "object",
    properties: {
      section: { type: "string", enum: SECTIONS, description: "Which part of the notes this belongs in." },
      note: { type: "string", description: "The fact, as one short sentence." },
    },
    required: ["section", "note"],
    additionalProperties: false,
  },
  strict: true,
  eager_input_streaming: true,
};

const LOG_MONEY = {
  name: "log_money",
  description:
    "Add an item to the owner's money-found ledger. Use kind 'found' only when you have identified a specific money opportunity or leak in THIS business and given a dollar estimate with the math (for example unsigned estimates, slow call-backs, underpriced jobs). Use kind 'recovered' only when the owner tells you real money came in because of a move (a signed job, a recovered lead). Never log the same item twice, never log a guess with no math, and never log recovered money the owner did not report.",
  input_schema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["found", "recovered"] },
      title: { type: "string", description: "Short label, like 'Unsigned estimates since June'." },
      amount: { type: "number", description: "US dollars, a single number. For found, your middle estimate." },
      math: { type: "string", description: "One line showing how you got the number, and whether it is an estimate." },
    },
    required: ["kind", "title", "amount", "math"],
    additionalProperties: false,
  },
  strict: true,
  eager_input_streaming: true,
};

export async function POST(request) {
  const blocked = guard(request);
  if (blocked) return jsonError(blocked, 429);

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonError("That request didn't come through right. Try again.");
  }

  const brain = String(body.brain || "").slice(0, 60_000);
  const history = Array.isArray(body.messages) ? body.messages.slice(-30) : [];
  const files = Array.isArray(body.files) ? body.files : [];

  // Clean history: user/assistant text only, must start with the user.
  const messages = [];
  for (const m of history) {
    if (!m || !["user", "assistant"].includes(m.role)) continue;
    const text = String(m.content || "").slice(0, 12_000).trim();
    if (!text) continue;
    if (!messages.length && m.role !== "user") continue;
    const last = messages[messages.length - 1];
    if (last && last.role === m.role) last.content += `\n\n${text}`;
    else messages.push({ role: m.role, content: text });
  }
  if (!messages.length || messages[messages.length - 1].role !== "user") {
    return jsonError("Type a question first.");
  }
  const attach = attachmentBlocks(files);
  if (attach.length) {
    const last = messages[messages.length - 1];
    last.content = [...attach, { type: "text", text: last.content }];
  }

  const today = new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "America/New_York" });
  const system = [
    { type: "text", text: KNOWLEDGE, cache_control: { type: "ephemeral" } },
    {
      type: "text",
      text: brain
        ? `# The owner's notes (read these before answering)\n\n${brain}\n\nToday is ${today}.`
        : `# The owner's notes\n\nNone yet. Ask what you need as you go.\n\nToday is ${today}.`,
    },
  ];

  return sse(async (send) => {
    await runLoop({
      system,
      messages,
      tools: [...WEB_TOOLS(6, 4), SAVE_NOTE, LOG_MONEY],
      effort: "medium",
      maxTokens: 32000,
      send,
      onToolUse: async (block) => {
        if (block.name === "log_money") {
          const m = block.input || {};
          const ok = ["found", "recovered"].includes(m.kind) && typeof m.title === "string" && m.title.trim() && Number.isFinite(m.amount) && m.amount >= 0 && m.amount < 100_000_000 && typeof m.math === "string";
          if (!ok) return { type: "tool_result", tool_use_id: block.id, content: "INVALID_INPUT: need kind, title, a dollar amount and the math.", is_error: true };
          send({ t: "money", kind: m.kind, title: m.title.trim().slice(0, 120), amount: Math.round(m.amount), math: m.math.trim().slice(0, 300) });
          return { type: "tool_result", tool_use_id: block.id, content: "Added to the money-found ledger." };
        }
        if (block.name !== "save_note") {
          return { type: "tool_result", tool_use_id: block.id, content: "Unknown tool.", is_error: true };
        }
        const input = block.input || {};
        const ok = SECTIONS.includes(input.section) && typeof input.note === "string" && input.note.trim().length > 0;
        if (!ok) {
          return { type: "tool_result", tool_use_id: block.id, content: "INVALID_INPUT: need a section from the list and a one-sentence note.", is_error: true };
        }
        const note = input.note.trim().slice(0, 500);
        if (/\b(?:\d[ -]?){13,19}\b|password|passcode|sk-[a-z0-9]/i.test(note)) {
          return { type: "tool_result", tool_use_id: block.id, content: "Not saved: that looks like a password, key or card number. Tell the owner not to share it.", is_error: true };
        }
        send({ t: "note", section: input.section, note });
        return { type: "tool_result", tool_use_id: block.id, content: "Saved to the owner's notes." };
      },
    });
  });
}
