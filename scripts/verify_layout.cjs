const { chromium } = require("C:/Users/MSI/AppData/Local/Temp/opencode/gotmp/opencode/node_modules/playwright");
const fs = require("fs");
const path = require("path");

const outDir = "D:/Cam_Studio/run-logs/screenshots";
fs.mkdirSync(outDir, { recursive: true });
const url = "http://127.0.0.1:3000/projects/prj_c85abdf055/editor";
const esc = (value) => JSON.stringify(value).replace(/[^\x20-\x7E]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
const log = (label, value) => console.log(label + " " + esc(value));

const measure = () => {
  const panel = document.querySelector(".panel.relative.h-full");
  const chip = panel ? panel.querySelector('button[aria-label="បង្ហាញតួអង្គទាំងអស់"]') : null;
  const header = chip ? chip.parentElement : null;
  const timeSpan = header ? Array.from(header.querySelectorAll("span")).find((s) => /^\d+:\d+(?::\d+)?\s*\//.test(s.textContent.trim())) : null;
  const slider = panel ? panel.querySelector('[role="slider"]') : null;
  const tickLabels = slider ? Array.from(slider.querySelectorAll(":scope > span")).map((tick) => tick.querySelector("span")).filter(Boolean).map((s) => { const r = s.getBoundingClientRect(); return { text: s.textContent.trim(), x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; }) : [];
  let minGap = Infinity;
  let tickOverlaps = 0;
  for (let i = 1; i < tickLabels.length; i++) {
    const a = tickLabels[i - 1], b = tickLabels[i];
    minGap = Math.min(minGap, (b.x + b.w / 2) - (a.x + a.w / 2));
    if (a.right > b.x + 0.5 && b.right > a.x + 0.5 && a.bottom > b.y + 0.5 && b.bottom > a.y + 0.5) tickOverlaps++;
  }
  const blocks = panel ? Array.from(panel.querySelectorAll("button.timeline-block")) : [];
  const rows = new Map();
  for (const b of blocks) {
    const parent = b.parentElement;
    if (!rows.has(parent)) rows.set(parent, []);
    rows.get(parent).push(b.getBoundingClientRect());
  }
  let blockOverlaps = 0;
  let maxBlockOverlapPx = 0;
  for (const rects of rows.values()) {
    rects.sort((a, b) => a.left - b.left);
    for (let i = 1; i < rects.length; i++) {
      const a = rects[i - 1], b = rects[i];
      if (a.right > b.left + 0.5 && b.right > a.left + 0.5) {
        blockOverlaps++;
        maxBlockOverlapPx = Math.max(maxBlockOverlapPx, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      }
    }
  }
  const asides = Array.from(document.querySelectorAll("aside"));
  const main = document.querySelector("main");
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
  return {
    innerWidth: window.innerWidth,
    docScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    panelRect: rect(panel),
    headerRect: rect(header),
    timeText: timeSpan ? timeSpan.textContent.trim() : null,
    timeClipped: timeSpan ? timeSpan.scrollWidth > timeSpan.clientWidth + 1 : null,
    timeRect: rect(timeSpan),
    chipRect: rect(chip),
    chipText: chip ? chip.textContent.trim() : null,
    sliderRect: rect(slider),
    tickCount: tickLabels.length,
    tickLabels: tickLabels.map((t) => t.text),
    minTickCenterGap: minGap === Infinity ? null : minGap,
    tickOverlaps,
    blockCount: blocks.length,
    blockOverlaps,
    maxBlockOverlapPx,
    leftPanelWidth: asides[0] ? asides[0].getBoundingClientRect().width : null,
    rightPanelWidth: asides[1] ? asides[1].getBoundingClientRect().width : null,
    centerWidth: main ? main.getBoundingClientRect().width : null,
  };
};

const measurePopover = () => {
  const panel = document.querySelector(".panel.relative.h-full");
  const pop = panel ? Array.from(panel.querySelectorAll("div")).find((d) => (d.className || "").includes("grid-cols-2") && d.closest(".panel.relative.h-full")) : null;
  const list = pop ? pop.querySelector(".grid-cols-2") : null;
  const slider = panel ? panel.querySelector('[role="slider"]') : null;
  const r = (el) => { if (!el) return null; const x = el.getBoundingClientRect(); return { x: x.left, y: x.top, w: x.width, h: x.height, right: x.right, bottom: x.bottom }; };
  return {
    popRect: r(pop),
    sliderRect: r(slider),
    speakerCount: list ? list.children.length : 0,
    scrolls: pop ? pop.scrollHeight > pop.clientHeight + 1 : null,
    coversRuler: Boolean(pop && slider && r(pop).y < r(slider).bottom - 1 && r(pop).bottom > r(slider).y + 1),
  };
};

const measureCaptions = () => {
  const aside = document.querySelectorAll("aside")[0];
  const sections = aside ? Array.from(aside.querySelectorAll("section")) : [];
  const branding = sections.find((s) => s.textContent.includes("រចនាអក្សររត់")) || null;
  const panelContentWidth = branding ? branding.getBoundingClientRect().width - 32 : null;
  const r = (el) => { if (!el) return null; const x = el.getBoundingClientRect(); return { x: x.left, y: x.top, w: x.width, right: x.right, bottom: x.bottom }; };
  const selects = branding ? Array.from(branding.querySelectorAll("select")) : [];
  const ranges = branding ? Array.from(branding.querySelectorAll('input[type="range"]')) : [];
  const colors = branding ? Array.from(branding.querySelectorAll('input[type="color"]')) : [];
  const buttons = branding ? Array.from(branding.querySelectorAll("button")) : [];
  const creditButtons = buttons.filter((b) => b.textContent.includes("Credit/Logo"));
  const allControls = [...selects, ...ranges, ...colors];
  return {
    brandingRect: r(branding),
    panelContentWidth,
    controls: allControls.map((el) => ({ tag: el.tagName, type: el.type || null, rect: r(el), parentRect: r(el.parentElement), scrollW: el.scrollWidth, clientW: el.clientWidth })),
    colorValues: colors.map((el) => el.parentElement.textContent.trim().slice(0, 24)),
    creditButtons: creditButtons.map((b) => ({ text: b.textContent.trim(), rect: r(b) })),
    asideScrollWidth: aside ? aside.scrollWidth : null,
    asideClientWidth: aside ? aside.clientWidth : null,
  };
};

(async () => {
  const browser = await chromium.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true, args: ["--no-sandbox", "--disable-gpu"] });
  const results = {};
  for (const width of [1280, 1536, 1920]) {
    const context = await browser.newContext({ viewport: { width, height: 1080 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.setDefaultTimeout(120000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });
    await page.locator('button[aria-label="បង្ហាញតួអង្គទាំងអស់"]').waitFor({ state: "visible", timeout: 120000 });
    await page.waitForTimeout(2500);
    results[width] = { base: await page.evaluate(measure), errors };
    await page.screenshot({ path: path.join(outDir, `editor-${width}.png`) });

    await page.locator('button[aria-label="បង្ហាញតួអង្គទាំងអស់"]').click();
    await page.waitForTimeout(400);
    results[width].popover = await page.evaluate(measurePopover);
    await page.screenshot({ path: path.join(outDir, `speakers-${width}.png`) });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    results[width].popoverClosedByEscape = (await page.evaluate(measurePopover)).popRect === null;
    await page.locator('button[aria-label="បង្ហាញតួអង្គទាំងអស់"]').click();
    await page.locator("button.fixed.inset-0").click({ position: { x: 5, y: 5 } });
    await page.waitForTimeout(200);
    results[width].popoverClosedByOutside = (await page.evaluate(measurePopover)).popRect === null;

    await page.getByRole("tab", { name: /Captions/ }).click();
    await page.waitForTimeout(500);
    results[width].captions = await page.evaluate(measureCaptions);
    await page.screenshot({ path: path.join(outDir, `captions-${width}.png`) });

    const playLabelBefore = await page.locator("header button[title*='Space']").getAttribute("aria-label");
    await page.keyboard.press("Space");
    await page.waitForTimeout(150);
    const playLabelAfter = await page.locator("header button[title*='Space']").getAttribute("aria-label");
    const muteBefore = await page.locator('button[aria-label="Mute A1 Dub"]').getAttribute("aria-pressed");
    await page.keyboard.press("m");
    await page.waitForTimeout(150);
    const muteAfter = await page.locator('button[aria-label="Mute A1 Dub"]').getAttribute("aria-pressed");
    await page.keyboard.press("Space");
    await page.keyboard.press("m");
    results[width].shortcuts = { playLabelBefore, playLabelAfter, muteBefore, muteAfter };
    await context.close();
  }
  fs.writeFileSync(path.join(outDir, "results.json"), JSON.stringify(results, null, 2));
  for (const [w, r] of Object.entries(results)) {
    log(`WIDTH ${w} base`, {
      innerWidth: r.base.innerWidth, docOverflow: r.base.docScrollWidth - r.base.innerWidth, bodyOverflow: r.base.bodyScrollWidth - r.base.innerWidth,
      timeText: r.base.timeText, timeClipped: r.base.timeClipped, chipText: r.base.chipText,
      panel: r.base.panelRect, header: r.base.headerRect, chip: r.base.chipRect, time: r.base.timeRect,
      leftPanel: r.base.leftPanelWidth, rightPanel: r.base.rightPanelWidth, center: r.base.centerWidth,
      ticks: r.base.tickCount, minTickCenterGap: r.base.minTickCenterGap, tickOverlaps: r.base.tickOverlaps,
      blockCount: r.base.blockCount, blockOverlaps: r.base.blockOverlaps, maxBlockOverlapPx: r.base.maxBlockOverlapPx,
      errors: r.errors,
    });
    log(`WIDTH ${w} popover`, { ...r.popover, closedByEscape: r.popoverClosedByEscape, closedByOutside: r.popoverClosedByOutside });
    const c = r.captions;
    log(`WIDTH ${w} captions`, {
      brandingWidth: c.brandingRect ? c.brandingRect.w : null,
      panelContentWidth: c.panelContentWidth,
      controlWidths: c.controls.map((x) => x.rect.w),
      controlTops: c.controls.map((x) => Math.round(x.rect.y)),
      colors: c.colorValues,
      creditButtons: c.creditButtons.map((b) => ({ text: b.text, x: Math.round(b.rect.x), right: Math.round(b.rect.right), w: Math.round(b.rect.w) })),
      asideScrollWidth: c.asideScrollWidth, asideClientWidth: c.asideClientWidth,
    });
    log(`WIDTH ${w} shortcuts`, r.shortcuts);
  }
  await browser.close();
})().catch((e) => { console.error("FATAL " + String(e && e.stack || e).slice(0, 2000)); process.exit(1); });
