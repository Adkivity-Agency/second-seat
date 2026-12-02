# Second Seat

An AI advisor for home service business owners. One chat, one advisor, and it knows your business.

Ask it what you'd ask a sharp partner riding in the passenger seat:

- "Leads went quiet this week. What do I do?"
- "Write the text my techs send to ask for a review."
- "Are we charging enough for water heater installs?"
- "What should we post this week?"
- "Who's beating us in Google Maps and why?"

It answers with your numbers, in your voice, and hands you a draft ready to send. You stay in control: it never sends, posts or publishes anything without your yes.

Landing page: [second-seat-five.vercel.app/free](https://second-seat-five.vercel.app/free)

## Try it in your browser

No sign-up: [second-seat-five.vercel.app](https://second-seat-five.vercel.app). Type your company name, trade and city. It reads your website, your reviews, your competitors and your market, then you chat with it. Your notes and every chat stay in your browser, listed in the sidebar.

Under Connections you can also:

- Connect GoHighLevel with a Private Integration key. It reads totals only (leads by month and source, tags, pipeline stages, win rate, deal values), never customer names or phone numbers.
- Paste Google Drive links shared as "Anyone with the link can view." It reads your Docs, Sheets, Slides and PDFs (offers, contracts, service agreements, SOPs) and keeps a summary in your notes, so its messaging and targeting stay consistent with them.

## Use it inside Claude Code

### What you need

- A paid Claude plan (Pro or Max)
- Claude Code, in the Claude desktop app or the terminal

### Install (2 minutes)

In Claude Code, type:

```
/plugin marketplace add Adkivity-Agency/second-seat
/plugin install second-seat@second-seat
```

Restart Claude Code, then type:

```
/second-seat:setup
```

Setup is a 15-minute interview about your business: services, area, prices, where leads come from, and how you sound. After that, just talk to it.

## What it helps with

| Area | What you get |
|---|---|
| Speed to lead | Missed-call texts, call scripts and a follow-up plan, so paid leads stop going cold |
| Reviews | The ask, the text, the timing, and replies to every review, including the bad ones |
| Google Maps | A scorecard of your Google Business Profile against the companies beating you, and a weekly routine |
| Content | A weekly post plan built from your real jobs, with captions in your voice and a filming list for the crew |
| Past customers | Seasonal, referral, review and membership emails to the list you already have |
| Numbers | A weekly check-in that finds where money leaked and the one move to fix it |
| Pricing | Margin math, good-better-best options, memberships, and how to raise prices |
| Hiring | Job ads, screening questions, working interviews and a 30-day onboarding plan |
| Research | Competitor and market answers with a link on every fact |

## Three commands to remember

- `/second-seat:setup` teaches it your business (run it again anytime to update)
- `/second-seat:checkin` is the weekly numbers check-in
- `/second-seat:plan-week` gives you a one-page plan for the week, with drafts

Everything else, just ask.

## Your data

Your notes live in a folder on your computer (`~/SecondSeat/brain`) as plain text files you can open, edit or delete. Second Seat never asks for passwords or card numbers and won't save them.

## Run it on your own Claude plan (local mode)

If you have Claude Code signed in on your computer, you can run the same web app locally with no API key. The AI runs through your Claude plan.

```
cd web
npm install
npm run local
```

Then open http://localhost:4321. This is for your own use on your own computer. A personal Claude plan can't power the app for other people, so a shared link needs the API version below.

## Run your own copy of the web app

The `web` folder is a small Vercel app (plain HTML and two serverless functions on the Claude API). Deploy that folder to Vercel and set `ANTHROPIC_API_KEY` in the project's environment variables. The advisor's playbooks live in `plugins/second-seat`; after editing them, run `npm run build:knowledge` in `web` so the web app uses the same ones.

## Want it set up for you?

Book a setup call with Adkivity and we'll install it with you, connect your email and calendar, and tune it to your business. [Link coming]

## License and name

The code is MIT licensed (see LICENSE), so you can use it, change it and build on it. "Second Seat" and "Adkivity" are trademarks of Adkivity. The code is MIT; the name isn't, so please don't call your copy Second Seat.
