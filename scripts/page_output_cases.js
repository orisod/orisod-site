/**
 * Smoke cases for the tools that put whole pages in a new PDF or crop them (Crop PDF Pages, Resize PDF Pages, N-Up
 * PDF, PDF Booklet Maker), for PDF to Word's reading order and for PDF Editor's buttons after a scan: each page comes
 * out as it's shown, upright and without what its crop hides, also when it's turned, cropped or not at 0,0.
 * scripts/test_vendor_smoke.js runs them with its other cases and passes its own helpers in.
 *
 * The PDF has every kind of page in SHAPES (page_geometry_cases.js). Everything a crop hides is red, so red in a
 * download is something that should have stayed hidden.
 */
import { LINE, SECOND, SHAPES, geometryPdf, openGeo, setUpGeo } from "./page_geometry_cases.js";

const PT = 72 / 25.4; // points in a millimetre
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const r1 = (v) => Math.round(v * 10) / 10;
const firstIs = (i) => [...SHAPES.slice(i), ...SHAPES.slice(0, i)];

export function pageOutputCases({ expect, mustFail, savedFrom, docxLines, PDFJS, PDFJS_WORKER, PDFLIB, DOCX }) {
  const setUp = (page) => setUpGeo(page, { PDFJS, PDFJS_WORKER });
  const upload = async (page, bytes, shown, name = "shapes.pdf") => {
    await page.setInputFiles("#fileInput", { name, mimeType: "application/pdf", buffer: bytes });
    await page.locator(shown).waitFor({ state: "visible", timeout: 30000 });
  };
  const save = async (page, button) => {
    await page.evaluate(() => { document.getElementById("result").innerHTML = ""; });
    await page.click(button);
    const link = page.locator("#result a[download]");
    await link.waitFor({ timeout: 30000 }).catch(async () => { throw new Error(`no download; the page says "${await page.textContent("#errorMsg")}"`); });
    return (await savedFrom(page, () => link.click())).bytes;
  };
  const download = async (page, button) => {
    await openGeo(page, "after", await save(page, button));
    const pages = await page.evaluate(() => window.geo.texts("after"));
    const reds = await page.evaluate(async (n) => {
      const out = [];
      for (let i = 1; i <= n; i++) out.push(window.geo.reds(await window.geo.sheet("after", i, 1)));
      return out;
    }, pages.length);
    pages.forEach((p, i) => { p.reds = reds[i]; });
    return pages;
  };

  // A source page s drawn at `scale` with its top left corner at x, y of the page `got` (as shown): its lines of text
  // are where they have to be, upright and of the right size.
  function expectPageAt(got, s, { x, y, scale }, label) {
    for (const line of [LINE, SECOND]) {
      const want = [x + line.x * scale, y + line.y * scale];
      const text = got.items.filter((t) => t.text === line.text).sort((a, b) => Math.hypot(a.x - want[0], a.y - want[1]) - Math.hypot(b.x - want[0], b.y - want[1]))[0];
      expect(text, `${label}: "${line.text}" isn't on the page`);
      expect(text.angle === 0, `${label}: "${line.text}" reads at ${text.angle} degrees`);
      expect(near(text.x, want[0], 0.3) && near(text.y, want[1], 0.3), `${label}: "${line.text}" is at ${r1(text.x)}, ${r1(text.y)}, not ${want.map(r1)}`);
      expect(near(text.size, line.size * scale, 0.05), `${label}: "${line.text}" is ${r1(text.size)} pt, not ${r1(line.size * scale)}`);
    }
    expectNoRed(got, label);
  }
  const expectNoRed = (got, label) => expect(got.reds === 0, `${label}: ${got.reds} pixels show something that the page's crop hides`);
  const expectSize = (got, [w, h], label) => expect(near(got.w, w, 0.1) && near(got.h, h, 0.1), `${label}: the page is ${r1(got.w)} x ${r1(got.h)} pt, not ${r1(w)} x ${r1(h)}`);
  function expectAlike({ apart, turned }, label) {
    expect(apart < 6 && apart < turned / 3, `${label}: the preview and the download look different (${r1(apart)} apart, ${r1(turned)} with one of them upside down)`);
  }
  const notAt = (got, s, at) => [
    mustFail("a page on its side", () => expectPageAt({ ...got, items: got.items.map((t) => ({ ...t, angle: 90 })) }, s, at, "negative")),
    mustFail("a stretched page", () => expectPageAt({ ...got, items: got.items.map((t) => ({ ...t, y: t.y * 1.1 })) }, s, at, "negative")),
    mustFail("hidden content showing", () => expectPageAt({ ...got, reds: 50 }, s, at, "negative")),
    mustFail("a preview upside down", () => expectAlike({ apart: 30, turned: 2 }, "negative")),
  ].join("; ");
  const ROUNDS = [[1280, SHAPES.map((_, i) => i)], [390, [1, 7]]];
  const KINDS = `${SHAPES.length} kinds of page`;

  async function runCrop(page) {
    const set = async (mm) => { for (const side of Object.keys(mm)) await page.fill(`#${side}Field`, String(mm[side])); };
    let last;
    for (const [width, firsts] of ROUNDS) {
      await page.setViewportSize({ width, height: 900 });
      await setUp(page);
      for (const first of firsts) {
        const shapes = firstIs(first), pdf = geometryPdf(shapes, { marks: true });
        await openGeo(page, "before", pdf);
        const before = await page.evaluate(() => window.geo.texts("before"));
        await upload(page, pdf, "#editor");
        // No margins at all on one of them: what was hidden stays hidden.
        for (const mm of [...(first === firsts[1] ? [{ top: 0, bottom: 0, left: 0, right: 0 }] : []), { top: 10, bottom: 20, left: 5, right: 15 }]) {
          await set(mm);
          const s0 = shapes[0], label0 = `${s0.label} page at ${width} px, margins ${Object.values(mm)}`;
          const readout = await page.textContent("#sizeReadout");
          expect(readout.includes(`${Math.round(s0.w / PT)} × ${Math.round(s0.h / PT)} mm`), `${label0}: the page says "${readout}"`);
          await page.waitForFunction(() => document.getElementById("previewImg").complete);
          const guide = await page.evaluate(() => {
            const g = document.getElementById("cropGuide").getBoundingClientRect(), img = document.getElementById("previewImg"), i = img.getBoundingClientRect();
            return [(g.left - i.left) / i.width, (g.top - i.top) / i.height, g.width / i.width, g.height / i.height, i.width, i.height];
          });
          const want = [mm.left * PT / s0.w, mm.top * PT / s0.h, 1 - (mm.left + mm.right) * PT / s0.w, 1 - (mm.top + mm.bottom) * PT / s0.h];
          expect(want.every((v, k) => near(guide[k] * guide[4 + k % 2], v * guide[4 + k % 2], 1.6)), `${label0}: the preview's frame is at ${guide.slice(0, 4).map((v) => r1(v * 100))}%, not ${want.map((v) => r1(v * 100))}%`);
          const after = await download(page, "#saveBtn");
          shapes.forEach((s, i) => {
            const label = `${label0}, page ${i + 1} (${s.label})`;
            expect(after[i].rotate === before[i].rotate, `${label}: its turn changed`);
            expectSize(after[i], [s.w - (mm.left + mm.right) * PT, s.h - (mm.top + mm.bottom) * PT], label);
            const at = { x: -mm.left * PT, y: -mm.top * PT, scale: 1 };
            expectPageAt(after[i], s, at, label);
            last = { got: after[i], s, at };
          });
          expectAlike(await page.evaluate(async (part) => window.geo.apart(document.getElementById("previewImg"), part, await window.geo.sheet("after", 1, 1), [0, 0, 1, 1]), want), label0);
        }
      }
    }
    return `${KINDS}, each one first in turn, with four different margins and with none, at 1280 and 390 px: the margins come off the sides as shown, the preview's frame matches the download and nothing hidden shows; ` + notAt(last.got, last.s, last.at);
  }

  async function runResize(page) {
    const SIZES = { a4: [210, 297], legal: [215.9, 355.6], custom: [300, 200] };
    let last;
    for (const [width, firsts] of ROUNDS) {
      await page.setViewportSize({ width, height: 900 });
      await setUp(page);
      for (const first of firsts) {
        const shapes = firstIs(first);
        await upload(page, geometryPdf(shapes, { marks: true }), "#editor");
        for (const size of first < 2 ? Object.keys(SIZES) : ["a4"]) {
          await page.selectOption("#sizeSelect", size);
          if (size === "custom") { await page.fill("#customW", "300"); await page.fill("#customH", "200"); }
          const sheetFor = (s) => (s.w > s.h && size !== "custom" ? [...SIZES[size]].reverse() : SIZES[size]).map((v) => v * PT);
          const after = await download(page, "#saveBtn");
          expect(after.length === shapes.length, `the download has ${after.length} pages`);
          const place = shapes.map((s) => {
            const [W, H] = sheetFor(s), scale = Math.min(W / s.w, H / s.h);
            return { W, H, scale, x: (W - s.w * scale) / 2, y: (H - s.h * scale) / 2 };
          });
          shapes.forEach((s, i) => {
            const label = `${size} at ${width} px, page ${i + 1} (${s.label})`;
            expectSize(after[i], [place[i].W, place[i].H], label);
            expectPageAt(after[i], s, place[i], label);
            last = { got: after[i], s, at: place[i] };
          });
          const label0 = `${size} at ${width} px, ${shapes[0].label} page`, { W, H } = place[0];
          const stat = await page.textContent("#result .result-stat");
          expect(stat.includes(`${Math.round(W / PT)} × ${Math.round(H / PT)} mm`), `${label0}: the result says "${stat}"`);
          // The preview: a sheet of the same shape, with the picture in proportion and centred on it.
          const sheet = await page.evaluate(() => {
            const e = document.getElementById("resizePreviewWrap"), img = document.getElementById("previewImg"), i = img.getBoundingClientRect(), b = e.getBoundingClientRect();
            const w = e.clientWidth, h = e.clientHeight, fit = getComputedStyle(img).objectFit === "contain" ? Math.min(i.width / img.naturalWidth, i.height / img.naturalHeight) : 0;
            const size = fit ? [img.naturalWidth * fit, img.naturalHeight * fit] : [i.width, i.height];
            return { w, h, part: [(i.left - b.left - e.clientLeft + (i.width - size[0]) / 2) / w, (i.top - b.top - e.clientTop + (i.height - size[1]) / 2) / h, size[0] / w, size[1] / h] };
          });
          expect(near(sheet.w / sheet.h, W / H, 0.02), `${label0}: the preview's sheet is ${sheet.w} x ${sheet.h} px, the download's page ${r1(W)} x ${r1(H)} pt`);
          const { x, y, scale } = place[0], part = [x / W, y / H, shapes[0].w * scale / W, shapes[0].h * scale / H];
          expect(part.every((v, k) => near(sheet.part[k] * sheet[k % 2 ? "h" : "w"], v * sheet[k % 2 ? "h" : "w"], 1.5)), `${label0}: the preview's picture is at ${sheet.part.map((v) => r1(v * 100))}% of its sheet, the download's at ${part.map((v) => r1(v * 100))}%`);
          expectAlike(await page.evaluate(async (part) => window.geo.apart(document.getElementById("previewImg"), [0, 0, 1, 1], await window.geo.sheet("after", 1, 1), part), part), label0);
        }
      }
    }
    return `${KINDS}, each one first in turn, to A4, Legal and 300 x 200 mm, at 1280 and 390 px: in proportion, centred, on a landscape sheet for a landscape page, like the preview; ` + notAt(last.got, last.s, last.at);
  }

  // A preview cell against the same page's place in the download (x, y, width, height from 0 to 1 of its cell).
  const expectCell = async (page, cell, part, out, sheetPart, label) => {
    const got = await cell.evaluate(async (c, [out, sheetPart]) => {
      const box = c.getBoundingClientRect(), canvas = c.querySelector("canvas"), i = canvas.getBoundingClientRect();
      return { place: [(i.left - box.left) / box.width, (i.top - box.top) / box.height, i.width / box.width, i.height / box.height], w: box.width, h: box.height,
        look: window.geo.apart(canvas, [0, 0, 1, 1], await window.geo.sheet("after", out, 1), sheetPart) };
    }, [out, sheetPart]);
    expect(part.every((v, k) => near(got.place[k] * (k % 2 ? got.h : got.w), v * (k % 2 ? got.h : got.w), 2)), `${label}: in the preview it's at ${got.place.map((v) => r1(v * 100))}% of its cell, in the download at ${part.map((v) => r1(v * 100))}%`);
    expectAlike(got.look, label);
  };
  const SHEETS = { a4: [595.28, 841.89], letter: [612, 792] };
  const inCell = (s, w, h) => { const scale = Math.min((w - 12) / s.w, (h - 12) / s.h); return { scale, x: (w - s.w * scale) / 2, y: (h - s.h * scale) / 2 }; };

  async function runNUp(page) {
    let last;
    for (const [width] of ROUNDS) {
      await page.setViewportSize({ width, height: 900 });
      await setUp(page);
      await upload(page, geometryPdf(SHAPES, { marks: true }), "#combineBtn");
      for (const size of width === 390 ? ["letter"] : ["a4", "letter"]) for (const [n, cols, rows] of [[2, 2, 1], [4, 2, 2], [6, 2, 3], [9, 3, 3]]) {
        const ready = () => page.waitForFunction((n) => document.querySelectorAll("#previewSheet .preview-cell").length === n && document.querySelectorAll("#previewSheet canvas").length === n, n);
        await page.selectOption("#pageSizeSelect", size);
        await page.waitForTimeout(150);
        await page.click(`#layoutRow [data-n="${n}"]`);
        await ready();
        const [W, H] = n === 2 ? [...SHEETS[size]].reverse() : SHEETS[size], cw = W / cols, ch = H / rows;
        const after = await download(page, "#combineBtn");
        expect(after.length === Math.ceil(SHAPES.length / n), `${n}-up: ${after.length} sheets`);
        // Every page in the download first, then the first sheet against its preview.
        const cells = [];
        for (const [i, s] of SHAPES.entries()) {
          const col = i % n % cols, row = Math.floor(i % n / cols), sheet = Math.floor(i / n), c = inCell(s, cw, ch), label = `${n}-up on ${size} at ${width} px, ${s.label} page`;
          const at = { ...c, x: col * cw + c.x, y: row * ch + c.y };
          expectSize(after[sheet], [W, H], label);
          expectPageAt(after[sheet], s, at, label);
          if (!sheet) cells.push([page.locator("#previewSheet .preview-cell").nth(i), [c.x / cw, c.y / ch, s.w * c.scale / cw, s.h * c.scale / ch], 1,
            [at.x / W, at.y / H, s.w * c.scale / W, s.h * c.scale / H], label]);
          last = { got: after[sheet], s, at };
        }
        for (const cell of cells) await expectCell(page, ...cell);
      }
    }
    return `${KINDS}, 2, 4, 6 and 9 to a sheet, A4 and Letter, at 1280 and 390 px: each page upright and in proportion in its cell, as in the preview, with nothing hidden showing; ` + notAt(last.got, last.s, last.at);
  }

  async function runBooklet(page) {
    let last;
    for (const [width, firsts] of [[1280, [0, 2, 4, 6, 8]], [390, [1]]]) {
      await page.setViewportSize({ width, height: 900 });
      await setUp(page);
      for (const first of firsts) for (const size of first ? ["a4"] : ["letter", "a4"]) {
        const shapes = firstIs(first);
        const ready = () => page.waitForFunction(() => document.querySelectorAll("#previewBack .preview-cell").length === 2);
        await page.evaluate(() => { document.getElementById("previewBack").innerHTML = ""; });
        await upload(page, geometryPdf(shapes, { marks: true }), "#createBtn");
        await ready();
        await page.selectOption("#pageSizeSelect", size);
        await page.waitForTimeout(150);
        await ready();
        const after = await download(page, "#createBtn");
        const [H, W] = SHEETS[size], half = W / 2;
        // 9 pages make 12 with 3 blank ones: 12|1, 2|11, 10|3, 4|9, 8|5, 6|7.
        const ORDER = [[12, 1], [2, 11], [10, 3], [4, 9], [8, 5], [6, 7]];
        expect(after.length === ORDER.length, `the booklet has ${after.length} sides`);
        const cells = [];
        for (const [side, pair] of ORDER.entries()) for (const [k, n] of pair.entries()) {
          const s = shapes[n - 1], label = `${size} at ${width} px, page ${n} (${s?.label})`;
          expectSize(after[side], [W, H], label);
          if (!s) continue;
          const c = inCell(s, half, H), at = { ...c, x: k * half + c.x };
          expectPageAt(after[side], s, at, label);
          if (side < 2) cells.push([page.locator(`${side ? "#previewBack" : "#previewFront"} .preview-cell`).nth(k), [c.x / half, c.y / H, s.w * c.scale / half, s.h * c.scale / H], side + 1,
            [at.x / W, at.y / H, s.w * c.scale / W, s.h * c.scale / H], label]);
          last = { got: after[side], s, at };
        }
        for (const cell of cells) await expectCell(page, ...cell);
      }
    }
    return `${KINDS} in a booklet on A4 and Letter, at 1280 and 390 px: each page upright and in proportion in its half, as in the preview, with nothing hidden showing; ` + notAt(last.got, last.s, last.at);
  }

  // PDF to Word: the lines of every kind of page come out as those of the normal one.
  async function runWord(page) {
    const texts = [LINE, SECOND, { text: "Left cell", x: 60, y: 170, size: 12 }, { text: "Right cell", x: 250, y: 170, size: 12 }, { text: "one", x: 60, y: 200, size: 12 },
      { text: "two", x: 85, y: 200, size: 12 }, { text: "The last line", x: 60, y: 300, size: 12 }];
    // Written from the last to the first, so the order in the file doesn't help.
    const want = [LINE.text, SECOND.text, "Left cell    Right cell", "one two", "The last line"];
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await upload(page, geometryPdf(SHAPES, { texts: [...texts].reverse() }), "#convertBtn");
      const lines = docxLines(await save(page, "#convertBtn"));
      SHAPES.forEach((s, i) => {
        const got = lines.slice(i * want.length, (i + 1) * want.length);
        expect(JSON.stringify(got) === JSON.stringify(want), `${s.label} page at ${width} px: the lines are ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
      });
      expect(lines.length === SHAPES.length * want.length, `${lines.length} lines in all`);
    }
    return `${KINDS}: the same lines in the same order on each, a table row as one line; ` + mustFail("lines in another order", () => expect(JSON.stringify([...want].reverse()) === JSON.stringify(want), "x"));
  }

  // PDF Editor: a scan turns the text buttons off, and a PDF with text turns them on again.
  async function runEditorAfterScan(page) {
    const modes = ["highlight", "underline", "strikethrough"];
    const off = () => page.evaluate((modes) => modes.filter((m) => document.querySelector(`[data-mode="${m}"]`).disabled), modes);
    const openPdf = async (name, options) => {
      await upload(page, geometryPdf([SHAPES[0]], options), "#editorWorkspace", name);
      await page.waitForFunction((name) => document.getElementById("dropzoneText").textContent.includes(name) && document.getElementById("downloadBtn").style.display !== "none", name);
    };
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const round of [1, 2]) {
        await openPdf(`scan-${round}.pdf`, { texts: [], marks: true });
        expect((await off()).length === 3 && (await page.locator("#disclaimer").isVisible()), `a scan at ${width} px: only ${await off()} are off`);
        await openPdf(`text-${round}.pdf`);
        expect(!(await off()).length && !(await page.locator("#disclaimer").isVisible()), `a PDF with text after a scan, at ${width} px: ${await off()} stay off`);
      }
      for (const mode of modes) {
        await page.click(`[data-mode="${mode}"]`);
        const words = page.locator(".pdf-text-layer span", { hasText: LINE.text });
        await words.scrollIntoViewIfNeeded();
        const b = await words.boundingBox();
        await page.mouse.move(b.x + 2, b.y + b.height / 2); await page.mouse.down();
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2); await page.mouse.up();
      }
      const marks = await page.evaluate(() => [".hl-mark", ".ul-mark", ".st-mark"].map((c) => document.querySelectorAll(c).length));
      expect(marks.every((n) => n > 0), `after a scan, at ${width} px: the marks made are ${marks}`);
    }
    return `off for a scan, on again and working for the next PDF with text, twice, at 1280 and 390 px`;
  }

  const NAME = (tool) => `${tool} (turned and cropped pages)`;
  return [
    { name: NAME("Crop PDF Pages"), page: "/crop-pdf-pages/", vendor: [PDFJS, PDFLIB], run: runCrop },
    { name: NAME("Resize PDF Pages"), page: "/resize-pdf-pages/", vendor: [PDFJS, PDFLIB], run: runResize },
    { name: NAME("N-Up PDF"), page: "/n-up-pdf/", vendor: [PDFJS, PDFLIB], run: runNUp },
    { name: NAME("PDF Booklet Maker"), page: "/pdf-booklet-maker/", vendor: [PDFJS, PDFLIB], run: runBooklet },
    { name: NAME("PDF to Word"), page: "/pdf-to-word/", vendor: [PDFJS, DOCX], run: runWord },
    { name: "PDF Editor (a PDF with text after a scan)", page: "/pdf-editor/", vendor: [PDFJS, PDFLIB], run: runEditorAfterScan },
  ];
}
