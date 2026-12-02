// Second Seat web. No accounts: each browser keeps its own company profile,
// notes ("brain") and chat in localStorage. The server is stateless.
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const KEY = "secondseat.v1";
  const MAX_FILE = 3 * 1024 * 1024;

  let state = load() || {};
  // Move older single-chat saves into the chat history.
  if (Array.isArray(state.chat)) {
    if (state.chat.length) {
      const first = state.chat.find((m) => m.role === "user");
      state.chats = [{ id: uid(), title: titleFrom(first ? first.content : "Chat"), updated: Date.now(), messages: state.chat }];
      state.currentId = state.chats[0].id;
    }
    delete state.chat;
  }
  state = { profile: null, brain: "", chats: [], currentId: null, crm: null, drive: null, ledger: [], ...state };
  let busy = false;
  let pendingStartFiles = [];
  let pendingChatFiles = [];

  // ---------- storage ----------
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function titleFrom(text) {
    const t = String(text || "").replace(/\s+/g, " ").trim();
    return t.length > 60 ? `${t.slice(0, 57)}...` : t || "New chat";
  }
  function load() {
    try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; }
  }
  function save() {
    state.chats = state.chats.slice(0, 50);
    for (const c of state.chats) c.messages = c.messages.slice(-60);
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch {
      // Storage full: drop the oldest chats until it fits.
      while (state.chats.length > 1) {
        state.chats.pop();
        try { localStorage.setItem(KEY, JSON.stringify(state)); return; } catch { /* keep trimming */ }
      }
    }
  }

  // ---------- views ----------
  function show(view) {
    for (const v of ["start", "signup", "learning", "chat"]) $(v).hidden = v !== view;
    document.body.classList.toggle("in-chat", view === "chat");
    $("menuBtn").hidden = view !== "chat";
    if (typeof setVoiceBtn === "function") setVoiceBtn();
    closeDrawer();
    window.scrollTo(0, 0);
  }

  // ---------- markdown (escape first, then a small safe subset) ----------
  function esc(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function inline(s) {
    s = esc(s);
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
    return s;
  }
  function md(src) {
    const lines = String(src || "").replace(/\r/g, "").split("\n");
    let html = "", list = null, para = [];
    const flushPara = () => { if (para.length) { html += `<p>${para.map(inline).join("<br>")}</p>`; para = []; } };
    const flushList = () => { if (list) { html += `</${list}>`; list = null; } };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const t = line.trim();
      if (!t) { flushPara(); flushList(); continue; }
      let m;
      if ((m = t.match(/^(#{1,4})\s+(.*)$/))) {
        flushPara(); flushList();
        const lvl = Math.min(m[1].length + 0, 3);
        html += `<h${lvl}>${inline(m[2])}</h${lvl}>`;
      } else if (/^\|.*\|$/.test(t) && i + 1 < lines.length && /^\|?\s*:?-{2,}/.test(lines[i + 1].trim())) {
        flushPara(); flushList();
        const row = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        const head = row(t);
        i += 1;
        let body = "";
        while (i + 1 < lines.length && /^\|.*\|$/.test(lines[i + 1].trim())) {
          i += 1;
          body += `<tr>${row(lines[i]).map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`;
        }
        html += `<div class="table"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>`;
      } else if ((m = t.match(/^[-*]\s+(.*)$/))) {
        flushPara();
        if (list !== "ul") { flushList(); html += "<ul>"; list = "ul"; }
        html += `<li>${inline(m[1])}</li>`;
      } else if ((m = t.match(/^\d+[.)]\s+(.*)$/))) {
        flushPara();
        if (list !== "ol") { flushList(); html += "<ol>"; list = "ol"; }
        html += `<li>${inline(m[1])}</li>`;
      } else if ((m = t.match(/^>\s?(.*)$/))) {
        flushPara(); flushList();
        html += `<blockquote>${inline(m[1])}</blockquote>`;
      } else if (/^(-{3,}|\*{3,})$/.test(t)) {
        flushPara(); flushList();
      } else {
        flushList();
        para.push(t);
      }
    }
    flushPara(); flushList();
    return html;
  }

  // ---------- streaming ----------
  async function stream(url, payload, onEvent) {
    let res;
    try {
      res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    } catch {
      onEvent({ t: "error", text: "Couldn't reach the server. Check your connection and try again." });
      return;
    }
    if (!res.ok || !res.body) {
      let text = "Something went wrong. Try again.";
      try { const j = await res.json(); if (j.error) text = j.error; } catch { /* keep default */ }
      if (res.status === 413) text = "Those files are too big together. Try one at a time, under 3 MB.";
      onEvent({ t: "error", text });
      return;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        for (const line of chunk.split("\n")) {
          if (line.startsWith("data: ")) {
            try { onEvent(JSON.parse(line.slice(6))); } catch { /* skip bad line */ }
          }
        }
      }
    }
  }

  // ---------- files ----------
  function readFile(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve({ name: file.name, type: file.type || guessType(file.name), data: String(r.result).split(",")[1] || "" });
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }
  function guessType(name) {
    if (/\.md$/i.test(name)) return "text/markdown";
    if (/\.csv$/i.test(name)) return "text/csv";
    if (/\.txt$/i.test(name)) return "text/plain";
    return "";
  }
  async function addFiles(input, list, target, errorEl) {
    const files = [...input.files];
    input.value = "";
    for (const f of files) {
      if (f.size > MAX_FILE) { if (errorEl) { errorEl.textContent = `${f.name} is over 3 MB. Try a smaller copy.`; errorEl.hidden = false; } continue; }
      if (target.length >= 5) break;
      try { target.push(await readFile(f)); } catch { /* skip unreadable file */ }
    }
    renderChips(list, target);
  }
  function renderChips(list, target) {
    list.innerHTML = "";
    target.forEach((f, i) => {
      const li = document.createElement("li");
      li.innerHTML = `<span>${esc(f.name)}</span><button type="button" aria-label="Remove ${esc(f.name)}">&times;</button>`;
      li.querySelector("button").onclick = () => { target.splice(i, 1); renderChips(list, target); };
      list.appendChild(li);
    });
  }

  // ---------- 1. start ----------
  $("startFiles").addEventListener("change", (e) => addFiles(e.target, $("startFileList"), pendingStartFiles, $("startError")));
  $("startForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const profile = Object.fromEntries([...f.entries()].map(([k, v]) => [k, String(v).trim()]));
    const missing = [];
    if (!profile.company) missing.push("company name");
    if (!profile.trade) missing.push("trade");
    if (!profile.city) missing.push("city and state");
    if (missing.length) {
      $("startError").textContent = `Add your ${missing.join(", ")} to start.`;
      $("startError").hidden = false;
      return;
    }
    $("startError").hidden = true;
    state.profile = profile;
    save();
    // Hosted trial: save the lead before the research starts. Local mode is the owner's own.
    if (!state.trial && !LOCAL) { show("signup"); $("suName").focus(); return; }
    learn();
  });

  // ---------- 1b. trial sign-up ----------
  const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const TRIAL_DAYS = 30;
  const OFFER_DAY = 21;
  const CALL = "tel:+13526052016";
  let signupTries = 0;

  $("moreBtn").addEventListener("click", () => {
    const open = $("moreBtn").getAttribute("aria-expanded") !== "true";
    $("moreBtn").setAttribute("aria-expanded", String(open));
    $("morePanel").hidden = !open;
  });
  $("signupBack").addEventListener("click", () => show("start"));
  $("signupForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("signupError");
    err.hidden = true;
    const name = $("suName").value.trim();
    const email = $("suEmail").value.trim();
    if (!name || !/^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$/.test(email)) {
      err.textContent = !name ? "Add your name." : "Add a real email address.";
      err.hidden = false;
      return;
    }
    const btn = $("signupBtn");
    btn.disabled = true;
    const q = new URLSearchParams(location.search);
    let saved = false;
    try {
      const res = await fetch("/api/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name, email, phone: $("suPhone").value.trim(),
          company: state.profile.company, trade: state.profile.trade, city: state.profile.city,
          sms_transactional: $("suSmsT").checked, sms_marketing: $("suSmsM").checked,
          hp_x9: $("suHp").value, page_url: location.href.split("#")[0],
          utm_source: q.get("utm_source"), utm_medium: q.get("utm_medium"), utm_campaign: q.get("utm_campaign"),
          gclid: q.get("gclid"), fbclid: q.get("fbclid"),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) saved = true;
      else if (res.status === 400) { err.textContent = data.error || "Check your details."; err.hidden = false; btn.disabled = false; return; }
    } catch { /* network: handled below */ }
    btn.disabled = false;
    signupTries++;
    if (!saved && signupTries < 2) {
      err.textContent = "We couldn't save that just now. Press the button again.";
      err.hidden = false;
      return;
    }
    // Never block the owner from their trial because our save failed twice.
    state.trial = { start: Date.now(), name, email, saved };
    save();
    learn();
  });

  function trialInfo() {
    if (LOCAL) return null;
    if (!state.trial && state.profile) { state.trial = { start: Date.now(), saved: false }; save(); }
    if (!state.trial) return null;
    const day = Math.floor((Date.now() - state.trial.start) / 86400000) + 1;
    return { day, left: Math.max(0, TRIAL_DAYS - day + 1), over: day > TRIAL_DAYS };
  }
  function renderTrial() {
    const t = trialInfo();
    const box = $("trialBox");
    if (!t) { box.hidden = true; return; }
    box.hidden = false;
    const pitch = t.over || t.day >= OFFER_DAY
      ? `<p class="trial-pitch">Want all 7 systems built and running in your business? Book a strategy call.</p><a class="btn primary trial-cta" href="${CALL}">Call (352) 605-2016</a>`
      : "";
    box.innerHTML = t.over
      ? `<p class="trial-days"><b>Your free 30 days are up.</b> Your notes are saved.</p>${pitch}`
      : `<p class="trial-days">Free trial: <b>${t.left} day${t.left === 1 ? "" : "s"} left</b></p>${pitch}`;
  }

  // ---------- 2. learning ----------
  async function learn() {
    show("learning");
    $("learnCompany").textContent = state.profile.company;
    $("steps").innerHTML = "";
    $("brainOut").hidden = true;
    $("brainOut").innerHTML = "";
    $("learnError").hidden = true;
    $("learnActions").hidden = true;
    $("learnLead").textContent = "This takes 1 to 3 minutes. It's reading your site, your reviews and your market. Keep this page open.";
    $("learnOrb").classList.add("thinking");
    $("learnProgress").hidden = false;

    let text = "";
    let raf = 0;
    const addStep = (label) => {
      const prev = $("steps").querySelector(".now");
      if (prev) prev.classList.remove("now");
      const li = document.createElement("li");
      li.className = "now";
      li.textContent = label;
      $("steps").appendChild(li);
      const all = $("steps").children;
      if (all.length > 8) all[0].remove();
    };
    addStep("Getting started");

    await stream("/api/research", { ...state.profile, files: pendingStartFiles }, (ev) => {
      if (ev.t === "status") addStep(ev.text);
      if (ev.t === "text") {
        text += ev.text;
        $("brainOut").hidden = false;
        if (!raf) raf = requestAnimationFrame(() => { raf = 0; $("brainOut").innerHTML = md(text.slice(text.indexOf("#") >= 0 ? text.indexOf("#") : 0)); });
      }
      if (ev.t === "error") { $("learnError").textContent = ev.text; $("learnError").hidden = false; }
    });

    const prev = $("steps").querySelector(".now");
    if (prev) prev.classList.remove("now");
    $("learnOrb").classList.remove("thinking");
    $("learnProgress").hidden = true;
    const start = text.indexOf("#");
    const brain = (start >= 0 ? text.slice(start) : text).trim();
    if (brain) {
      state.brain = brain;
      state.researched = true;
      state.currentId = null;
      pendingStartFiles = [];
      save();
      $("brainOut").innerHTML = md(brain);
      $("learnLead").textContent = "Here's what it learned. You can fix anything later under Your notes.";
      $("toChat").textContent = "Looks right, let's talk";
    } else {
      $("learnLead").textContent = "It couldn't finish learning this time.";
      $("toChat").textContent = "Skip and chat anyway";
      state.researched = false;
      if (!state.brain) state.brain = profileNotes();
      save();
    }
    $("learnActions").hidden = false;
    $("toChat").focus();
  }
  function profileNotes() {
    const p = state.profile || {};
    return [`# ${p.company || "My company"}: from the start form`, "## Business",
      `- Trade: ${p.trade || "unknown"}`, `- City: ${p.city || "unknown"}`, `- Website: ${p.website || "unknown"}`,
      `- Revenue: ${p.revenue || "unknown"}`, `- Team: ${p.team || "unknown"}`, p.notes ? `- From the owner: ${p.notes}` : ""].filter(Boolean).join("\n");
  }
  $("toChat").addEventListener("click", () => openChat());
  $("redo").addEventListener("click", () => { show("start"); $("company").focus(); });

  // ---------- 3. chat ----------
  function current() { return state.chats.find((c) => c.id === state.currentId) || null; }
  function messages() { return current()?.messages || []; }

  function openChat() {
    show("chat");
    renderTrial();
    renderMoney();
    renderReport();
    renderList();
    renderThread();
    $("input").focus();
  }

  function startNewChat() {
    if (busy) return;
    voice.stop();
    state.currentId = null;
    save();
    renderList();
    renderThread();
    closeDrawer();
    $("input").focus();
  }

  function openExisting(id) {
    if (busy) return;
    voice.stop();
    state.currentId = id;
    save();
    renderList();
    renderThread();
    closeDrawer();
    $("input").focus();
  }

  function when(ts) {
    const d = new Date(ts);
    const now = new Date();
    const days = Math.floor((now.setHours(0, 0, 0, 0) - new Date(ts).setHours(0, 0, 0, 0)) / 86400000);
    if (days <= 0) return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    if (days === 1) return "Yesterday";
    if (days < 7) return d.toLocaleDateString("en-US", { weekday: "long" });
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }

  const TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 11v6M14 11v6M7 7l1 13h8l1-13M9 7V4h6v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function renderList() {
    const list = $("chatList");
    list.innerHTML = "";
    const chats = [...state.chats].sort((a, b) => b.updated - a.updated);
    if (!chats.length) {
      const li = document.createElement("li");
      li.className = "chat-empty";
      li.textContent = "Your chats will show up here.";
      list.appendChild(li);
      return;
    }
    for (const c of chats) {
      const li = document.createElement("li");
      if (c.id === state.currentId) li.className = "active";
      const open = document.createElement("button");
      open.type = "button";
      open.className = "chat-open";
      if (c.id === state.currentId) open.setAttribute("aria-current", "true");
      open.innerHTML = `<span class="t">${esc(c.title)}</span><span class="d">${esc(when(c.updated))}</span>`;
      open.onclick = () => openExisting(c.id);
      const del = document.createElement("button");
      del.type = "button";
      del.className = "chat-del";
      del.innerHTML = `${TRASH}<span class="sr">Delete chat: ${esc(c.title)}</span>`;
      del.onclick = () => {
        li.innerHTML = "";
        const box = document.createElement("div");
        box.className = "chat-confirm";
        box.innerHTML = `<span>Delete this chat?</span>`;
        const yes = document.createElement("button");
        yes.type = "button";
        yes.className = "btn danger-btn";
        yes.textContent = "Delete";
        yes.onclick = () => {
          state.chats = state.chats.filter((x) => x.id !== c.id);
          if (state.currentId === c.id) state.currentId = null;
          save();
          renderList();
          renderThread();
        };
        const no = document.createElement("button");
        no.type = "button";
        no.className = "btn soft";
        no.textContent = "Keep";
        no.onclick = () => renderList();
        box.append(yes, no);
        li.appendChild(box);
        no.focus();
      };
      li.append(open, del);
      list.appendChild(li);
    }
  }

  // Drawer on phones.
  function openDrawer() {
    document.body.classList.add("drawer-open");
    $("scrim").hidden = false;
    $("menuBtn").setAttribute("aria-expanded", "true");
    $("newChatBtn").focus();
  }
  function closeDrawer() {
    if (!document.body.classList.contains("drawer-open")) return;
    document.body.classList.remove("drawer-open");
    $("scrim").hidden = true;
    $("menuBtn").setAttribute("aria-expanded", "false");
  }
  $("menuBtn").addEventListener("click", () => (document.body.classList.contains("drawer-open") ? closeDrawer() : openDrawer()));
  $("scrim").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.body.classList.contains("drawer-open")) { closeDrawer(); $("menuBtn").focus(); } });

  function suggestions() {
    const p = state.profile || {};
    const s = [
      "What should I fix first to make more money?",
      "Write the text my techs send to ask for a Google review",
      `What should we post this week for ${p.trade ? p.trade.toLowerCase() : "the business"}?`,
      "Who's my toughest competitor and how do I beat them?",
    ];
    if (state.crm?.readAt) s.unshift("Look at my CRM numbers. Where are we leaking leads?");
    else s.push("Are we priced right? Walk me through it");
    if (state.drive?.readAt) s.splice(2, 0, "Based on my documents, who should our ads target?");
    return s.slice(0, 5);
  }

  function renderThread() {
    const thread = $("thread");
    thread.innerHTML = "";
    const name = state.profile?.company || "your business";
    const opener = state.researched === false
      ? `I couldn't finish reading up on ${name} yet, so I'm working from what you told me. Ask me anything`
      : `I've read up on ${name}. Ask me anything`;
    const hello = { role: "assistant", content: `${opener}: leads, reviews, pricing, hiring, what to post, a tough customer. Tell me when something changes and I'll remember it.\n\nI'm an AI, so double-check anything big before you act on it.` };
    thread.appendChild(msgEl(hello, false));
    for (const m of messages()) thread.appendChild(msgEl(m, true));
    renderSuggest();
    scrollDown();
  }
  function renderSuggest() {
    const box = $("suggest");
    box.innerHTML = "";
    if (messages().length) return;
    for (const s of suggestions()) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = s;
      b.onclick = () => { $("input").value = s; send(); };
      box.appendChild(b);
    }
  }

  function msgEl(m, withTools) {
    const el = document.createElement("div");
    if (m.role === "user") {
      el.className = "msg user";
      el.textContent = m.content;
      if (m.files?.length) {
        const a = document.createElement("div");
        a.className = "att";
        a.textContent = `Attached: ${m.files.join(", ")}`;
        el.appendChild(a);
      }
      return el;
    }
    el.className = "msg ai";
    el.innerHTML = WHO;
    const body = document.createElement("div");
    body.className = "md";
    body.innerHTML = md(m.content);
    el.appendChild(body);
    if (m.error) {
      const e = document.createElement("p");
      e.className = "err";
      e.textContent = m.error;
      el.appendChild(e);
    }
    for (const n of m.notes || []) {
      const s = document.createElement("div");
      s.className = "saved";
      s.textContent = `Saved to your notes: ${n}`;
      el.appendChild(s);
    }
    for (const g of m.money || []) {
      const x = document.createElement("div");
      x.className = "money-add";
      x.textContent = g.kind === "recovered" ? `Added to money recovered: ${usd(g.amount)} (${g.title})` : `Added to money found: ${usd(g.amount)} estimated (${g.title})`;
      el.appendChild(x);
    }
    if (m.sources?.length) el.appendChild(sourcesEl(m.sources));
    if (m.content && withTools) el.appendChild(toolsEl(m));
    return aiRow(el);
  }
  const ORB = '<div class="orb" aria-hidden="true"><span class="bars"><i></i><i></i><i></i><i></i><i></i></span></div>';
  const WHO = '<div class="who"><b>Second Seat</b><span class="ai-tag">AI</span></div>';
  function aiRow(el) {
    const row = document.createElement("div");
    row.className = "row-ai";
    row.innerHTML = ORB;
    row.appendChild(el);
    return row;
  }
  function sourcesEl(items) {
    const d = document.createElement("details");
    d.className = "sources";
    d.innerHTML = `<summary>Sources (${items.length})</summary><ol>${items.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a></li>`).join("")}</ol>`;
    return d;
  }
  function toolsEl(m) {
    const row = document.createElement("div");
    row.className = "msg-tools";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "btn soft";
    copy.textContent = "Copy";
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(m.content); copy.textContent = "Copied"; } catch { copy.textContent = "Couldn't copy"; }
      setTimeout(() => (copy.textContent = "Copy"), 1800);
    };
    row.appendChild(copy);
    if (voice.supported) {
      const listen = document.createElement("button");
      listen.type = "button";
      listen.className = "btn soft";
      listen.textContent = "Listen";
      listen.onclick = () => {
        if (voice.speakingBtn === listen) { voice.stop(); return; }
        voice.stop();
        voice.speakingBtn = listen;
        listen.textContent = "Stop";
        voice.say(m.content, listen.closest(".row-ai")?.querySelector(".orb"), () => { listen.textContent = "Listen"; if (voice.speakingBtn === listen) voice.speakingBtn = null; });
      };
      row.appendChild(listen);
    }
    return row;
  }

  // ---------- voice: reads answers out loud in an AI voice ----------
  const voice = (() => {
    const synth = window.speechSynthesis;
    const supported = Boolean(synth && window.SpeechSynthesisUtterance);
    let chosen = null;
    let pending = 0;
    let orb = null;
    const pick = () => {
      if (!supported) return;
      const list = synth.getVoices().filter((v) => /^en(-|_)US/i.test(v.lang) || /^en/i.test(v.lang));
      const pref = [/Natural/i, /Premium/i, /Enhanced/i, /Google US English/i, /Samantha/i, /Ava/i, /Allison/i, /Aaron/i];
      for (const p of pref) { const v = list.find((x) => p.test(x.name)); if (v) { chosen = v; return; } }
      chosen = list[0] || null;
    };
    if (supported) { pick(); synth.onvoiceschanged = pick; }
    const clean = (t) => String(t || "")
      .replace(/```[\s\S]*?```/g, " ")
      .split("\n").filter((l) => !/^\s*\|/.test(l)).join("\n")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/https?:\/\/\S+/g, "")
      .replace(/[#>*_`]/g, "")
      .replace(/^\s*[-\u2022]\s+/gm, "")
      .replace(/\s+/g, " ")
      .trim();
    const setOrb = (o, on) => { if (o) o.classList.toggle("talking", on); };
    function speakChunk(text, o, done) {
      const t = clean(text);
      if (!supported || !t) { if (done) done(); return; }
      const u = new SpeechSynthesisUtterance(t);
      if (chosen) u.voice = chosen;
      u.rate = 1.04;
      u.pitch = 1;
      pending++;
      orb = o || orb;
      u.onstart = () => setOrb(orb, true);
      const end = () => { pending = Math.max(0, pending - 1); if (!pending) { setOrb(orb, false); if (done) done(); } };
      u.onend = end;
      u.onerror = end;
      synth.speak(u);
    }
    return {
      supported,
      speakingBtn: null,
      // A silent first call from a tap lets phones play speech later.
      unlock() { if (supported && !this._unlocked) { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; synth.speak(u); this._unlocked = true; } },
      say(text, o, done) { speakChunk(text, o, done); },
      // Streamed: speak each finished sentence as it arrives.
      stream(o) {
        let spoken = 0;
        return {
          push(full) {
            const plain = full.replace(/```[\s\S]*?```/g, " ");
            const re = /[.!?:](?=\s|$)|\n\n/g;
            let last = -1, m;
            while ((m = re.exec(plain))) if (m.index + 1 > spoken) last = m.index + 1;
            if (last > spoken) { speakChunk(plain.slice(spoken, last), o); spoken = last; }
          },
          finish(full) { const plain = full.replace(/```[\s\S]*?```/g, " "); if (plain.length > spoken) speakChunk(plain.slice(spoken), o); spoken = plain.length; },
        };
      },
      stop() {
        if (!supported) return;
        synth.cancel();
        pending = 0;
        document.querySelectorAll(".orb.talking").forEach((x) => x.classList.remove("talking"));
        if (this.speakingBtn) { this.speakingBtn.textContent = "Listen"; this.speakingBtn = null; }
      },
    };
  })();

  function setVoiceBtn() {
    const b = $("voiceBtn");
    b.hidden = !voice.supported || !document.body.classList.contains("in-chat");
    b.setAttribute("aria-pressed", state.voice === false ? "false" : "true");
  }
  $("voiceBtn").addEventListener("click", () => {
    state.voice = state.voice === false;
    if (!state.voice) voice.stop();
    else voice.unlock();
    save();
    setVoiceBtn();
  });
  function scrollDown() {
    requestAnimationFrame(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }));
  }

  async function send() {
    const input = $("input");
    const text = input.value.trim();
    if (!text || busy) return;
    const ti = trialInfo();
    if (ti && ti.over) {
      const row = aiRow(Object.assign(document.createElement("div"), { className: "msg ai", innerHTML: `${WHO}<p>Your free 30 days are up, so I can't take new questions. Your notes and chats are still here. To keep me working, or to get all 7 systems installed, call Adkivity at <a href="${CALL}">(352) 605-2016</a>.</p>` }));
      $("thread").appendChild(row);
      scrollDown();
      return;
    }
    busy = true;
    $("sendBtn").disabled = true;
    input.value = "";
    autosize();
    $("suggest").innerHTML = "";

    let chat = current();
    if (!chat) {
      chat = { id: uid(), title: titleFrom(text), updated: Date.now(), messages: [] };
      state.chats.unshift(chat);
      state.currentId = chat.id;
    }

    const files = pendingChatFiles;
    pendingChatFiles = [];
    renderChips($("chatFileList"), pendingChatFiles);

    const userMsg = { role: "user", content: text, files: files.map((f) => f.name) };
    chat.messages.push(userMsg);
    chat.updated = Date.now();
    save();
    renderList();
    $("thread").appendChild(msgEl(userMsg, true));

    const ai = { role: "assistant", content: "", sources: [], notes: [] };
    const el = document.createElement("div");
    el.className = "msg ai";
    el.innerHTML = `${WHO}<div class="working"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="status-line">Reading your notes</span></div><div class="shimmer" aria-hidden="true"><i></i><i></i><i></i></div><div class="md"></div>`;
    const row = aiRow(el);
    $("thread").appendChild(row);
    scrollDown();
    const orb = row.querySelector(".orb");
    orb.classList.add("thinking");
    const working = el.querySelector(".working");
    const statusLine = el.querySelector(".status-line");
    const shimmer = el.querySelector(".shimmer");
    const body = el.querySelector(".md");
    let raf = 0;
    let gotStatus = false;
    const setStatus = (t) => {
      const span = document.createElement("span");
      span.className = "status-line";
      span.textContent = t;
      working.querySelector(".status-line").replaceWith(span);
    };
    // Until the server says what it's doing, show what a person would be doing.
    const idle = ["Reading your notes", "Thinking it through", "Checking what matters most", "Putting it in plain words"];
    let idleAt = 0;
    const idleTimer = setInterval(() => { if (!gotStatus && !ai.content) setStatus(idle[++idleAt % idle.length]); }, 2600);
    const speak = state.voice !== false && voice.supported ? voice.stream(orb) : null;
    if (speak) { voice.stop(); voice.unlock(); }

    const history = chat.messages.map((m) => ({ role: m.role, content: m.content })).filter((m) => m.content);
    await stream("/api/chat", { brain: state.brain, messages: history, files }, (ev) => {
      if (ev.t === "status") { gotStatus = true; setStatus(ev.text); }
      if (ev.t === "text") {
        if (!ai.content) { shimmer.remove(); working.hidden = true; orb.classList.remove("thinking"); }
        ai.content += ev.text;
        if (speak) speak.push(ai.content);
        if (!raf) raf = requestAnimationFrame(() => { raf = 0; body.innerHTML = md(ai.content) + '<span class="caret" aria-hidden="true"></span>'; });
      }
      if (ev.t === "sources") ai.sources.push(...ev.items);
      if (ev.t === "note") { ai.notes.push(ev.note); addNote(ev.section, ev.note); }
      if (ev.t === "money") { (ai.money = ai.money || []).push(ev); addMoney(ev); }
      if (ev.t === "error") ai.error = ev.text;
    });

    clearInterval(idleTimer);
    if (speak && ai.content) speak.finish(ai.content);
    if (ai.content) {
      chat.messages.push(ai);
    } else {
      // Nothing came back: drop the question so they can retry.
      chat.messages.pop();
      if (!chat.messages.length) {
        state.chats = state.chats.filter((c) => c.id !== chat.id);
        state.currentId = null;
      }
      input.value = text;
    }
    chat.updated = Date.now();
    save();
    renderList();
    const done = msgEl(ai, Boolean(ai.content));
    // Keep the live badge so it can keep talking.
    done.querySelector(".orb").replaceWith(orb);
    orb.classList.remove("thinking");
    row.replaceWith(done);
    busy = false;
    $("sendBtn").disabled = false;
    scrollDown();
    input.focus();
  }

  function addNote(section, note) {
    const date = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    const head = "## Notes from our chats";
    if (!state.brain.includes(head)) state.brain = `${state.brain.trim()}\n\n${head}`;
    state.brain = `${state.brain}\n- ${date} (${section}): ${note}`;
    save();
  }

  // Replace a "## From your ..." block in the notes, or add it.
  function setBrainSection(prefix, markdown) {
    const lines = state.brain.split("\n");
    const out = [];
    let skipping = false;
    for (const line of lines) {
      if (/^## (?!#)/.test(line)) skipping = line.startsWith(`## ${prefix}`);
      if (!skipping) out.push(line);
    }
    state.brain = `${out.join("\n").trim()}\n\n${markdown.trim()}\n`;
    save();
  }

  $("composer").addEventListener("submit", (e) => { e.preventDefault(); send(); });
  $("input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && window.matchMedia("(pointer: fine)").matches) {
      e.preventDefault();
      send();
    }
  });
  function autosize() {
    const t = $("input");
    t.style.height = "auto";
    t.style.height = `${Math.min(t.scrollHeight, 180)}px`;
  }
  $("input").addEventListener("input", autosize);
  $("chatFiles").addEventListener("change", (e) => addFiles(e.target, $("chatFileList"), pendingChatFiles, null));

  // Voice input, where the browser supports it.
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR) {
    const mic = $("micBtn");
    mic.hidden = false;
    let rec = null;
    mic.addEventListener("click", () => {
      if (rec) { rec.stop(); return; }
      rec = new SR();
      rec.lang = "en-US";
      rec.interimResults = true;
      const base = $("input").value ? `${$("input").value.trim()} ` : "";
      rec.onresult = (e) => {
        $("input").value = base + [...e.results].map((r) => r[0].transcript).join("");
        autosize();
      };
      rec.onend = () => { rec = null; mic.setAttribute("aria-pressed", "false"); $("input").focus(); };
      mic.setAttribute("aria-pressed", "true");
      rec.start();
    });
  }

  // ---------- sidebar buttons + notes ----------
  $("newChatBtn").addEventListener("click", startNewChat);
  $("notesBtn").addEventListener("click", () => {
    closeDrawer();
    $("brainEdit").value = state.brain || "";
    $("eraseConfirm").hidden = true;
    $("notesPanel").showModal();
  });
  $("closeNotes").addEventListener("click", () => $("notesPanel").close());
  $("saveNotes").addEventListener("click", () => {
    state.brain = $("brainEdit").value;
    save();
    $("saveNotes").textContent = "Saved";
    setTimeout(() => { $("saveNotes").textContent = "Save notes"; $("notesPanel").close(); }, 700);
  });
  $("eraseBtn").addEventListener("click", () => { $("eraseConfirm").hidden = false; $("eraseConfirm").focus(); });
  $("eraseConfirm").addEventListener("click", () => {
    localStorage.removeItem(KEY);
    state = { profile: null, brain: "", chats: [], currentId: null, crm: null, drive: null, ledger: [] };
    $("notesPanel").close();
    $("startForm").reset();
    show("start");
  });

  // ---------- money-found ledger ----------
  const usd = (n) => `$${Math.round(Number(n) || 0).toLocaleString("en-US")}`;
  function addMoney(ev) {
    const key = `${ev.kind}:${ev.title.toLowerCase()}`;
    if (state.ledger.some((x) => `${x.kind}:${x.title.toLowerCase()}` === key)) return;
    state.ledger.unshift({ id: uid(), kind: ev.kind, title: ev.title, amount: ev.amount, math: ev.math, at: Date.now(), chatId: state.currentId });
    save();
    renderMoney(true);
  }
  function totals() {
    let found = 0, won = 0;
    for (const x of state.ledger) { if (x.kind === "recovered") won += x.amount; else found += x.amount; }
    let drafts = 0;
    for (const c of state.chats) for (const m of c.messages) if (m.role === "assistant" && /^>\s/m.test(m.content || "")) drafts++;
    return { found, won, drafts };
  }
  function renderMoney(bump) {
    const t = totals();
    const el = $("moneyFound");
    el.textContent = usd(t.found);
    if (bump) { el.classList.remove("bump"); void el.offsetWidth; el.classList.add("bump"); }
    $("moneySub").textContent = state.ledger.length
      ? `${t.won ? `${usd(t.won)} recovered. ` : ""}${t.drafts} draft${t.drafts === 1 ? "" : "s"} written`
      : "Ask it what to fix first";
  }
  function renderLedger() {
    const t = totals();
    $("mpFound").textContent = usd(t.found);
    $("mpWon").textContent = usd(t.won);
    $("mpDrafts").textContent = String(t.drafts);
    const list = $("ledgerList");
    list.innerHTML = "";
    if (!state.ledger.length) {
      list.innerHTML = '<li class="ledger-empty">Nothing yet. Ask "What should I fix first to make more money?" and the finds land here.</li>';
      return;
    }
    for (const x of state.ledger) {
      const li = document.createElement("li");
      const when = new Date(x.at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
      li.innerHTML = `<span class="l-title">${esc(x.title)}</span><span class="l-amt ${x.kind === "recovered" ? "ok" : ""}">${usd(x.amount)}</span><span class="l-math">${esc(x.math)}</span><span class="l-meta">${x.kind === "recovered" ? "Recovered, you reported it" : "Found, an estimate"} on ${when}</span>`;
      const drop = document.createElement("button");
      drop.type = "button";
      drop.className = "l-del";
      drop.textContent = "Take off";
      drop.setAttribute("aria-label", `Take ${x.title} off the list`);
      drop.onclick = () => { state.ledger = state.ledger.filter((y) => y.id !== x.id); save(); renderLedger(); renderMoney(); };
      li.appendChild(drop);
      list.appendChild(li);
    }
  }
  $("moneyBtn").addEventListener("click", () => { closeDrawer(); renderLedger(); $("moneyPanel").showModal(); });
  $("closeMoney").addEventListener("click", () => $("moneyPanel").close());

  // ---------- Monday report ----------
  function reportDue() {
    if (!state.profile || !state.brain) return false;
    const last = state.lastReport || state.trial?.start || 0;
    const now = new Date();
    const days = (Date.now() - last) / 86400000;
    if (!state.lastReport && days < 1) return false;
    return (now.getDay() === 1 && new Date(last).toDateString() !== now.toDateString()) || days >= 7;
  }
  function renderReport() {
    const due = reportDue();
    $("reportBanner").hidden = !due;
    $("reportDot").hidden = !due;
  }
  async function runReport() {
    if (busy) return;
    closeDrawer();
    const btn = $("reportRun");
    btn.disabled = true;
    // Fresh CRM numbers first, when the key is remembered.
    if (state.crm?.key && state.crm?.locationId) {
      try {
        const res = await fetch("/api/crm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: state.crm.provider || "ghl", key: state.crm.key, locationId: state.crm.locationId }) });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.markdown) {
          setBrainSection("From your CRM", data.markdown);
          state.crm.readAt = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
          state.crm.counts = data.counts;
          save();
        }
      } catch { /* the report runs on the last snapshot */ }
    }
    const t = totals();
    const recent = state.ledger.slice(0, 8).map((x) => `- ${x.kind}: ${x.title}, ${usd(x.amount)} (${x.math})`).join("\n") || "- nothing logged yet";
    const date = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
    state.currentId = null;
    state.lastReport = Date.now();
    save();
    renderReport();
    renderThread();
    $("input").value = `Run my Monday report for ${date}.${state.crm?.readAt ? ` My CRM numbers were refreshed ${state.crm.readAt}.` : " My CRM isn't connected, so ask me for the numbers you need."}\n\nMoney ledger so far: ${usd(t.found)} found, ${usd(t.won)} recovered, ${t.drafts} draft${t.drafts === 1 ? "" : "s"} written.\n${recent}`;
    btn.disabled = false;
    send();
  }
  $("reportRun").addEventListener("click", runReport);
  $("reportBtn").addEventListener("click", runReport);

  // ---------- connections ----------
  const today = () => new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  function renderConn() {
    const crm = state.crm;
    const cs = $("crmStatus");
    if (crm?.readAt) {
      cs.textContent = `Connected to GoHighLevel. Last read ${crm.readAt}${crm.counts ? `: ${crm.counts.contacts.toLocaleString()} contacts and ${crm.counts.opportunities.toLocaleString()} deals looked at` : ""}.`;
      cs.className = "conn-status ok";
      $("crmRead").textContent = "Read again";
      $("crmForget").hidden = false;
      $("crmLoc").value = crm.locationId || "";
      $("crmRemember").checked = Boolean(crm.key);
      $("crmKey").placeholder = crm.key ? "Saved in this browser" : "Paste your key again to read again";
    } else {
      cs.textContent = "Not connected.";
      cs.className = "conn-status";
      $("crmRead").textContent = "Connect and read";
      $("crmForget").hidden = true;
    }
    const dr = state.drive;
    const ds = $("driveStatus");
    if (dr?.readAt) {
      ds.textContent = `Read ${dr.read.length} document${dr.read.length === 1 ? "" : "s"} on ${dr.readAt}. They're summed up in your notes.`;
      ds.className = "conn-status ok";
      $("driveRead").textContent = "Read again";
      if (!$("driveLinks").value) $("driveLinks").value = dr.links || "";
    } else {
      ds.textContent = "Nothing read yet.";
      ds.className = "conn-status";
    }
    $("connDot").hidden = !(crm?.readAt || dr?.readAt);
  }
  $("connBtn").addEventListener("click", () => {
    closeDrawer();
    $("crmError").hidden = true;
    $("driveError").hidden = true;
    renderConn();
    $("connPanel").showModal();
  });
  $("closeConn").addEventListener("click", () => $("connPanel").close());

  $("crmRead").addEventListener("click", async () => {
    const err = $("crmError");
    err.hidden = true;
    const key = $("crmKey").value.trim() || state.crm?.key || "";
    const locationId = $("crmLoc").value.trim();
    if (!key || !locationId) {
      err.textContent = "Add the API key and the Location ID.";
      err.hidden = false;
      return;
    }
    const btn = $("crmRead");
    btn.disabled = true;
    btn.textContent = "Reading your CRM";
    try {
      const res = await fetch("/api/crm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: $("crmProvider").value, key, locationId }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.markdown) throw new Error(data.error || "Couldn't read the CRM. Try again.");
      setBrainSection("From your CRM", data.markdown);
      state.crm = { provider: $("crmProvider").value, locationId, readAt: today(), counts: data.counts, key: $("crmRemember").checked ? key : undefined };
      save();
      $("crmKey").value = "";
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
    } finally {
      btn.disabled = false;
      renderConn();
    }
  });
  $("crmForget").addEventListener("click", () => {
    state.crm = null;
    setBrainSection("From your CRM", "");
    $("crmKey").value = "";
    $("crmLoc").value = "";
    save();
    renderConn();
  });

  $("driveRead").addEventListener("click", async () => {
    const err = $("driveError");
    err.hidden = true;
    const links = $("driveLinks").value.trim();
    if (!/google\.com/.test(links)) {
      err.textContent = "Paste a Google Drive folder or file link.";
      err.hidden = false;
      return;
    }
    const btn = $("driveRead");
    btn.disabled = true;
    btn.textContent = "Reading";
    const steps = $("driveSteps");
    steps.innerHTML = "";
    const step = (t) => {
      const prev = steps.querySelector(".now");
      if (prev) prev.classList.remove("now");
      const li = document.createElement("li");
      li.className = "now";
      li.textContent = t;
      steps.appendChild(li);
      if (steps.children.length > 6) steps.children[0].remove();
    };
    let digest = "";
    let read = [];
    let skipped = [];
    await stream("/api/drive", { links }, (ev) => {
      if (ev.t === "status") step(ev.text);
      if (ev.t === "files") { read = ev.read || []; skipped = ev.skipped || []; }
      if (ev.t === "text") digest += ev.text;
      if (ev.t === "error") { err.textContent = ev.text; err.hidden = false; }
    });
    const start = digest.indexOf("## From your Drive");
    if (start >= 0) {
      const body = digest.slice(start).replace("## From your Drive", `## From your Drive (read ${today()})`);
      setBrainSection("From your Drive", body);
      state.drive = { links, readAt: today(), read };
      save();
      steps.innerHTML = "";
      step(`Read ${read.length}: ${read.join(", ")}`);
    }
    for (const s of skipped) step(`Skipped ${s.name}: ${s.skip}`);
    const prev = steps.querySelector(".now");
    if (prev) prev.classList.remove("now");
    btn.disabled = false;
    renderConn();
  });

  // ---------- boot ----------
  if (state.profile && state.brain) openChat();
  else show("start");
})();
