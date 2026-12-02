// Landing page motion: the hero demo plays a short conversation on a loop, the
// list rises in as it scrolls into view, and the copy buttons copy the commands.
// Under reduced motion the demo shows the finished answer and stays still.
(() => {
  "use strict";
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const $ = (id) => document.getElementById(id);
  const demo = document.querySelector(".demo");
  const userBox = $("dUser");
  const userText = $("dUserText");
  const status = $("dStatus");
  const statusText = $("dStatusText");
  const answer = $("dAnswer");

  const QUESTION = "What should I fix first to make more money this winter?";
  const STATUS = ["Reading your notes", "Searching: roofing demand Central Florida 2026", "Reading your Google reviews", "Checking your open estimates"];
  const ANSWER = [
    "<b>Fix first: the estimates you gave that never got signed.</b> ",
    "Those homeowners already let you on the roof and saw your price, so they're the fastest money this winter. ",
    "40 open estimates at 10% and a $15,000 ticket is about $60,000 (an estimate; your numbers will replace it). ",
    '<span class="quote">"Hi Maria, it\'s Dave with the roofing crew. I looked at your roof in October. Want me to send an updated quote?"</span>',
  ];

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let visible = true;

  async function play() {
    if (reduce) {
      userBox.classList.add("on");
      userText.textContent = QUESTION;
      answer.innerHTML = ANSWER.join("");
      return;
    }
    for (;;) {
      while (!visible) await wait(400);
      demo.classList.remove("talking", "thinking");
      userBox.classList.remove("on");
      status.classList.remove("on");
      userText.textContent = "";
      answer.innerHTML = "";
      await wait(600);
      // The owner types.
      userBox.classList.add("on");
      for (const ch of QUESTION) { userText.textContent += ch; await wait(32); }
      await wait(400);
      // It thinks and searches.
      demo.classList.add("thinking");
      status.classList.add("on");
      for (const s of STATUS) { statusText.textContent = s; await wait(1100); }
      status.classList.remove("on");
      demo.classList.remove("thinking");
      // It writes and talks.
      demo.classList.add("talking");
      let html = "";
      for (const part of ANSWER) {
        if (part.startsWith("<span")) { html += part; answer.innerHTML = html + '<span class="caret"></span>'; await wait(700); continue; }
        const words = part.split(/(\s+)/);
        let i = 0;
        while (i < words.length) {
          // Keep tags whole while typing word by word.
          if (words[i].startsWith("<")) { html += words[i]; i++; continue; }
          html += words[i++];
          answer.innerHTML = html + '<span class="caret"></span>';
          await wait(45);
        }
      }
      answer.innerHTML = html;
      await wait(2200);
      demo.classList.remove("talking");
      await wait(3500);
    }
  }

  // Pause the demo when it's off screen.
  if ("IntersectionObserver" in window) {
    new IntersectionObserver((es) => { visible = es[0].isIntersecting; }, { threshold: 0.15 }).observe(demo);
    const io = new IntersectionObserver((es) => {
      for (const e of es) if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
    }, { threshold: 0.2 });
    document.querySelectorAll(".does li").forEach((li, n) => { li.style.transitionDelay = `${n * 80}ms`; io.observe(li); });
    const term = document.querySelector(".term");
    new IntersectionObserver((es, o) => { if (es[0].isIntersecting) { setTimeout(() => term.classList.add("done"), 900); o.disconnect(); } }, { threshold: 0.5 }).observe(term);
  } else {
    document.querySelectorAll(".does li").forEach((li) => li.classList.add("in"));
  }
  document.addEventListener("visibilitychange", () => { visible = !document.hidden; });

  // Copy buttons.
  document.querySelectorAll(".copy").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const text = $(btn.dataset.copy).textContent.trim();
      try { await navigator.clipboard.writeText(text); btn.textContent = "Copied"; } catch { btn.textContent = "Select it"; }
      setTimeout(() => (btn.textContent = "Copy"), 1800);
    });
  });

  play();
})();
