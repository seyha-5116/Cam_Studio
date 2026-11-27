const { chromium } = require("C:/Users/MSI/AppData/Local/Temp/opencode/gotmp/opencode/node_modules/playwright");
const fs = require("fs");
const outDir = "D:/Cam_Studio/run-logs/screenshots";
const esc = (v) => JSON.stringify(v).replace(/[^\x20-\x7E]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
const log = (l, v) => console.log(l + " " + esc(v));
const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };

(async () => {
  const browser = await chromium.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true, args: ["--no-sandbox", "--disable-gpu"] });
  for (const width of [1280, 1920]) {
    const ctx = await browser.newContext({ viewport: { width, height: 1080 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(120000);
    await page.goto("http://127.0.0.1:3000/projects/prj_c85abdf055/editor", { waitUntil: "domcontentloaded" });
    await page.locator('button[aria-label="បង្ហាញតួអង្គទាំងអស់"]').waitFor({ state: "visible" });
    await page.waitForTimeout(2000);
    const structure = await page.evaluate(() => {
      const r = (el) => { const x = el.getBoundingClientRect(); return { x: Math.round(x.x), y: Math.round(x.y), w: Math.round(x.width), h: Math.round(x.height) }; };
      const grid = Array.from(document.querySelectorAll("div")).find((d) => (d.className || "").includes("grid-cols-[18rem"));
      const asides = Array.from(document.querySelectorAll("aside")).map((a) => ({ cls: a.className.slice(0, 100), rect: r(a), text: a.innerText.slice(0, 80) }));
      const mains = Array.from(document.querySelectorAll("main")).map((m) => ({ cls: m.className.slice(0, 100), rect: r(m) }));
      const tabs = Array.from(document.querySelectorAll('[role="tab"]')).map((t) => ({ text: t.innerText.slice(0, 40), selected: t.getAttribute("aria-selected") }));
      return { gridClass: grid ? grid.className : null, gridTemplate: grid ? getComputedStyle(grid).gridTemplateColumns : null, gridRect: grid ? r(grid) : null, asides, mains, tabs };
    });
    log(`W ${width} structure`, structure);

    const ticks = await page.evaluate(() => {
      const slider = document.querySelector('[role="slider"]');
      const labels = Array.from(slider.querySelectorAll(":scope > span")).map((t) => t.querySelector("span")).filter(Boolean).map((s) => { const r = s.getBoundingClientRect(); return { text: s.textContent.trim(), x: r.x, right: r.right, w: r.width }; });
      const gaps = [];
      for (let i = 1; i < labels.length; i++) gaps.push({ pair: [labels[i - 1].text, labels[i].text], edgeGap: labels[i].x - labels[i - 1].right, centerGap: (labels[i].x + labels[i].w / 2) - (labels[i - 1].x + labels[i - 1].w / 2) });
      return { labels, gaps };
    });
    log(`W ${width} ticks`, ticks);

    await page.locator('button[aria-label="បង្ហាញតួអង្គទាំងអស់"]').click();
    await page.waitForTimeout(300);
    const pop = await page.evaluate(() => {
      const panel = document.querySelector(".panel.relative.h-full");
      const p = Array.from(panel.querySelectorAll("div")).find((d) => (d.className || "").includes("max-h-[10.5rem]"));
      if (!p) return { found: false };
      const r = (el) => { const x = el.getBoundingClientRect(); return { x: Math.round(x.x), y: Math.round(x.y), w: Math.round(x.width), h: Math.round(x.height), bottom: Math.round(x.bottom) }; };
      const slider = panel.querySelector('[role="slider"]');
      return { found: true, cls: p.className, rect: r(p), sliderRect: r(slider), children: p.querySelector(".grid-cols-2") ? p.querySelector(".grid-cols-2").children.length : -1, scrolls: p.scrollHeight > p.clientHeight, textTail: p.innerText.slice(-60) };
    });
    log(`W ${width} popover`, pop);
    await page.keyboard.press("Escape");

    await page.locator('[role="tab"]').filter({ hasText: "Captions" }).click();
    await page.waitForTimeout(400);
    const captions = await page.evaluate(() => {
      const r = (el) => { if (!el) return null; const x = el.getBoundingClientRect(); return { x: Math.round(x.x), y: Math.round(x.y), w: Math.round(x.width), h: Math.round(x.height) }; };
      const sections = Array.from(document.querySelectorAll("section")).map((s) => ({ text: s.innerText.slice(0, 70), rect: r(s), selects: s.querySelectorAll("select").length, ranges: s.querySelectorAll('input[type="range"]').length, colors: s.querySelectorAll('input[type="color"]').length }));
      const tabs = Array.from(document.querySelectorAll('[role="tab"]')).map((t) => ({ text: t.innerText.slice(0, 40), selected: t.getAttribute("aria-selected") }));
      return { sections, tabs };
    });
    log(`W ${width} captions`, captions);
    await ctx.close();
  }
  await browser.close();
})().catch((e) => { console.error("FATAL " + String(e && e.stack || e).slice(0, 2000)); process.exit(1); });
