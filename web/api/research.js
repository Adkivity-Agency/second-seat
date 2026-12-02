// POST /api/research: learn the owner's business from the web and their files,
// then stream back the notes ("brain") the advisor will use from now on.
import { guard, jsonError, sse, runLoop, attachmentBlocks, WEB_TOOLS } from "./_lib.js";

export const RESEARCH_SYSTEM = `You research one home service company so an AI advisor can coach its owner. Work like a sharp analyst with a day to prepare before meeting the owner.

Research, in this order, using web search and web fetch:
1. Their website: services, service area, offers, warranties, financing, about page, team, how they talk. Fetch the homepage and the most useful 2 to 4 pages.
2. Their reputation: Google rating and review count if findable, plus Yelp, BBB, Angi, Facebook. What customers praise and complain about, with 2 or 3 short real review quotes and where they came from.
3. Their local competition: the 3 to 5 companies most likely to win the same jobs in their city for their trade. For each: rating and review count if visible, what they lead with, and anything obvious they do better or worse.
4. Their market right now, for this trade, this region and a company of this size: demand and seasonality, pricing and cost pressure, labor and hiring, rules or equipment changes, and what is working in marketing and sales for similar companies this year. Prefer recent, primary sources.
5. Any files the owner attached (price sheets, SOPs, reports): pull out the facts that matter.

Rules:
- Facts only. Every fact from the web gets an inline markdown link to its source. Facts from the owner's form say "(from you)". Anything you could not confirm gets "(not found)" or "(guess, confirm)".
- Never invent reviews, ratings, numbers or credentials.
- Plain words, short lines, no em dashes, no emojis, no hype.
- If you cannot find the company online, say so plainly and work from the form, the trade and the city.

When the research is done, write ONLY the notes in this exact shape, nothing before the first heading:

# [Company name]: what I learned
## Business
## Services and offers
## Reputation
## Competitors
## Your market right now
## Voice
(how they sound on their site and in their replies, in 3 words plus 2 example lines)
## Numbers
(what the owner gave you; everything else "unknown")
## From your files
(only if files were attached)
## Gaps I need from you
(the 3 to 5 facts that would sharpen advice the most)
## First three moves
(numbered, specific to this business, each with the reason and the dollar or time upside where you can estimate it, labeled as an estimate)`;

export async function POST(request) {
  const blocked = guard(request);
  if (blocked) return jsonError(blocked, 429);

  let p;
  try {
    p = await request.json();
  } catch {
    return jsonError("That request didn't come through right. Try again.");
  }
  const built = buildResearchForm(p);
  if (built.error) return jsonError(built.error);
  const { company, form } = built;

  const files = attachmentBlocks(Array.isArray(p.files) ? p.files : []);
  const year = new Date().getFullYear();
  const content = [
    ...files,
    { type: "text", text: `The owner filled this in:\n\n${form}\n\nThe current year is ${year}. Research this company and write the notes.` },
  ];

  return sse(async (send) => {
    send({ t: "status", text: `Starting on ${company}` });
    await runLoop({
      system: RESEARCH_SYSTEM,
      messages: [{ role: "user", content }],
      tools: WEB_TOOLS(14, 8),
      effort: "high",
      maxTokens: 64000,
      send,
      maxIters: 8,
    });
  });
}

// Shared with local-server.mjs so both modes ask the same thing.
export function buildResearchForm(p) {
  const clip = (v, n = 300) => String(v || "").trim().slice(0, n);
  const company = clip(p.company, 120);
  const trade = clip(p.trade, 80);
  const city = clip(p.city, 120);
  if (!company || !trade || !city) return { error: "Company name, trade and city are needed to start." };

  const form = [
    `Company: ${company}`,
    `Trade: ${trade}`,
    `City and state: ${city}`,
    `Website: ${clip(p.website) || "not given"}`,
    `Google Business Profile or Maps link: ${clip(p.gbp) || "not given"}`,
    `Yearly revenue: ${clip(p.revenue, 60) || "not given"}`,
    `Team size: ${clip(p.team, 60) || "not given"}`,
    `Anything else from the owner: ${clip(p.notes, 2000) || "nothing"}`,
  ].join("\n");

  return { company, form };
}
