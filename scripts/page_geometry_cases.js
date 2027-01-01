/**
 * Smoke cases for the six tools that draw on a PDF's pages (PDF Editor, Sign PDF, Add Stamps, Watermark PDF, Add
 * Page Numbers, PDF Header & Footer): what the person sees is what they get, on turned and cropped pages too.
 * scripts/test_vendor_smoke.js runs them with its other cases and passes its own helpers in.
 *
 * geometryPdf() builds one PDF with every kind of page in SHAPES. Each tool runs on it at 1280 and 390 px, and the
 * download is read back with the site's own PDF.js, as the page is shown: where each new text starts, how big it
 * is and which way it reads, and which pixels are new. Those are compared with the place that was picked and with
 * the tool's own preview.
 */
import { inflateSync } from "node:zlib";

// The page kinds. box is the part that shows, w x h its size as shown, turn how far it's turned (clockwise).
export const SHAPES = [
  { label: "normal", media: [0, 0, 612, 792] },
  { label: "turned 90", media: [0, 0, 612, 792], rotate: 90 },
  { label: "turned 180", media: [0, 0, 612, 792], rotate: 180 },
  { label: "turned 270", media: [0, 0, 612, 792], rotate: 270 },
  { label: "landscape", media: [0, 0, 792, 612] },
  { label: "cropped", media: [0, 0, 612, 792], crop: [100, 150, 500, 700] },
  { label: "not starting at 0,0", media: [50, 100, 662, 892] },
  { label: "turned 90 (as 450) and cropped", media: [0, 0, 612, 792], crop: [100, 150, 500, 700], rotate: 450 },
  // Both come from the page's parent, the turn is negative, and the crop reaches outside the page.
  { label: "inherited turn of -90 and crop", media: [0, 0, 612, 792], crop: [-20, 40, 380, 900], rotate: -90, inherited: true },
].map((s) => {
  const c = s.crop || s.media, m = s.media;
  const box = [Math.max(c[0], m[0]), Math.max(c[1], m[1]), Math.min(c[2], m[2]), Math.min(c[3], m[3])];
  const turn = (((s.rotate || 0) % 360) + 360) % 360, size = [box[2] - box[0], box[3] - box[1]];
  return { ...s, box, turn, w: size[turn % 180 ? 1 : 0], h: size[turn % 180 ? 0 : 1] };
});

// Text every page holds, placed as shown: x and y from the top left corner, to the text's baseline.
export const LINE = { text: "Mark this line of text", x: 60, y: 110, size: 14 };
export const SECOND = { text: "and the one below it", x: 60, y: 130, size: 14 };
const SIDEWAYS = { text: "Sideways words", x: 330, y: 240, size: 14, up: true }; // reads upwards

// The same with these texts instead. With `marks`, also a black block near the top left corner and a grey one at the
// bottom right, as shown, and everything the crop hides is red.
const MARKS = (s) => `0 g 20 ${s.h - 80} 60 60 re f 0.5 g ${s.w - 110} 20 90 30 re f 0 g`;
const RED = ({ media: m, box: b }) => `1 0 0 rg ${m[0]} ${m[1]} ${m[2] - m[0]} ${m[3] - m[1]} re f 1 g ${b[0]} ${b[1]} ${b[2] - b[0]} ${b[3] - b[1]} re f 0 g `;
export function geometryPdf(shapes = SHAPES, { texts = [LINE, SECOND, SIDEWAYS], marks = false } = {}) {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const add = (o) => { objs.push(o); return `${objs.length} 0 R`; };
  const kids = shapes.map((s) => {
    const [l, b, r, t] = s.box;
    // From the page as shown (points from its bottom left corner) to the page as stored.
    const cm = { 0: [1, 0, 0, 1, l, b], 90: [0, 1, -1, 0, r, b], 180: [-1, 0, 0, -1, r, t], 270: [0, -1, 1, 0, l, t] }[s.turn];
    const text = ({ text, x, y, size, up }) => `BT /F1 ${size} Tf ${up ? "0 1 -1 0" : "1 0 0 1"} ${x} ${s.h - y} Tm (${text}) Tj ET`;
    const content = `${marks ? RED(s) : ""}q ${cm.join(" ")} cm ${marks ? MARKS(s) + " " : ""}${texts.map(text).join(" ")} Q`;
    const stream = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    const boxes = `/MediaBox [${s.media.join(" ")}]${s.crop ? ` /CropBox [${s.crop.join(" ")}]` : ""}${s.rotate ? ` /Rotate ${s.rotate}` : ""}`;
    const page = (parent, own) => `<< /Type /Page /Parent ${parent} ${own} /Resources << /Font << /F1 3 0 R >> >> /Contents ${stream} >>`;
    if (!s.inherited) return add(page("2 0 R", boxes));
    const parent = `${objs.length + 2} 0 R`, kid = add(page(parent, ""));
    return add(`<< /Type /Pages /Parent 2 0 R /Kids [${kid}] /Count 1 ${boxes} >>`);
  });
  objs[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${shapes.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets = objs.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

// A click, or a finger's tap.
export async function tap(page, x, y, touch) {
  if (!touch) return page.mouse.click(x, y);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

// In the page: window.geo reads PDFs with PDF.js, as they're shown.
export async function setUpGeo(page, { PDFJS, PDFJS_WORKER }) {
  if (!(await page.evaluate(() => typeof window.pdfjsLib === "object"))) await page.addScriptTag({ url: PDFJS });
  await page.evaluate((worker) => {
    pdfjsLib.GlobalWorkerOptions.workerSrc = worker;
    const docs = {}, kept = {};
    const pixels = (key, n, scale) => (kept[key][`${n} ${scale}`] ||= draw(key, n, scale));
    const draw = async (key, n, scale) => {
      const p = await docs[key].getPage(n), viewport = p.getViewport({ scale });
      const c = document.createElement("canvas");
      c.width = viewport.width; c.height = viewport.height;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      await p.render({ canvasContext: ctx, viewport }).promise;
      return ctx.getImageData(0, 0, c.width, c.height);
    };
    const KINDS = {
      dark: (r, g, b) => r + g + b < 600 && Math.max(r, g, b) - Math.min(r, g, b) < 40,
      red: (r, g, b) => r - g > 40 && r - b > 40,
      yellow: (r, g, b) => r - b > 60 && g - b > 60,
    };
    window.geo = {
      async open(key, b64) {
        docs[key] = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), isEvalSupported: false }).promise;
        kept[key] = {};
      },
      // Every text of every page: where it starts (points from the top left corner of the page as shown), its angle
      // (0 upright, counterclockwise), length and size.
      async texts(key) {
        const out = [];
        for (let n = 1; n <= docs[key].numPages; n++) {
          const p = await docs[key].getPage(n), v = p.getViewport({ scale: 1 });
          const items = (await p.getTextContent()).items.filter((i) => i.str.trim());
          out.push({ w: v.width, h: v.height, rotate: p.rotate, view: p.view, items: items.map((i) => {
            const [a, b, , , e, f] = pdfjsLib.Util.transform(v.transform, i.transform);
            return { text: i.str, x: e, y: f, angle: Math.round(Math.atan2(-b, a) * 1800 / Math.PI) / 10, size: Math.hypot(a, b), length: i.width };
          }) });
        }
        return out;
      },
      pixels,
      // The new pixels of one colour, compared with a picture of the page before: the box around them (as parts of
      // the page) and how they're spread over it, in a 10 x 10 grid.
      ink(now, before, kind) {
        const { width: w, height: h, data: d } = now, o = before.data, is = KINDS[kind];
        let x0 = w, y0 = h, x1 = -1, y1 = -1;
        const hits = [];
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          if (Math.abs(d[i] - o[i]) + Math.abs(d[i + 1] - o[i + 1]) + Math.abs(d[i + 2] - o[i + 2]) < 40 || !is(d[i], d[i + 1], d[i + 2])) continue;
          hits.push(x, y);
          x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
        }
        if (x1 < 0) return null;
        const grid = Array(100).fill(0);
        for (let i = 0; i < hits.length; i += 2)
          grid[Math.floor((hits[i + 1] - y0) * 10 / (y1 - y0 + 1)) * 10 + Math.floor((hits[i] - x0) * 10 / (x1 - x0 + 1))] += 200 / hits.length;
        return { x: x0 / w, y: y0 / h, right: (x1 + 1) / w, bottom: (y1 + 1) / h, grid };
      },
      // A page drawn on a canvas; fields is PDF.js's annotationMode (1 draws the form fields' looks, 0 leaves them out).
      async sheet(key, n, scale, fields = 1) {
        const p = await docs[key].getPage(n), viewport = p.getViewport({ scale });
        const c = document.createElement("canvas");
        c.width = Math.round(viewport.width); c.height = Math.round(viewport.height);
        await p.render({ canvasContext: c.getContext("2d", { willReadFrequently: true }), viewport, annotationMode: fields }).promise;
        return c;
      },
      // How different two pictures, or parts of them ([x, y, width, height] from 0 to 1), look: the mean difference per
      // pixel (0 to 255), and the same with the second one upside down.
      apart(a, partA, b, partB) {
        const w = 80, size = (s) => [s.naturalWidth || s.width, s.naturalHeight || s.height], [aw, ah] = size(a);
        const h = Math.max(1, Math.round(w * partA[3] * ah / (partA[2] * aw)));
        const data = (s, [x, y, pw, ph], turned) => {
          const c = document.createElement("canvas"), ctx = c.getContext("2d", { willReadFrequently: true }), [sw, sh] = size(s);
          c.width = w; c.height = h;
          ctx.imageSmoothingQuality = "high";
          ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
          if (turned) ctx.setTransform(-1, 0, 0, -1, w, h);
          ctx.drawImage(s, x * sw, y * sh, pw * sw, ph * sh, 0, 0, w, h);
          return ctx.getImageData(0, 0, w, h).data;
        };
        const mean = (p, q) => p.reduce((sum, v, i) => sum + Math.abs(v - q[i]), 0) / (w * h * 3);
        const shown = data(a, partA);
        return { apart: mean(shown, data(b, partB)), turned: mean(shown, data(b, partB, true)) };
      },
      // How many pixels of a picture are clearly red.
      reds(c) {
        const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] - d[i + 1] > 110 && d[i] - d[i + 2] > 110) n++;
        return n;
      },
      canvas: (id) => { const c = document.getElementById(id); return c.getContext("2d").getImageData(0, 0, c.width, c.height); },
    };
  }, PDFJS_WORKER);
}
export const openGeo = (page, key, bytes) => page.evaluate(([k, b]) => window.geo.open(k, b), [key, bytes.toString("base64")]);

export function geometryCases({ expect, mustFail, savedFrom, PDFJS, PDFJS_WORKER, PDFLIB }) {
  const near = (a, b, tol) => Math.abs(a - b) <= tol;
  const r1 = (v) => Math.round(v * 10) / 10;

  const setUp = (page) => setUpGeo(page, { PDFJS, PDFJS_WORKER }), open = openGeo;
  const upload = async (page, bytes, shown) => {
    await page.setInputFiles("#fileInput", { name: "shapes.pdf", mimeType: "application/pdf", buffer: bytes });
    await page.locator(shown).waitFor({ state: "visible", timeout: 30000 });
  };
  const save = async (page, button) => {
    await page.evaluate(() => { document.getElementById("result").innerHTML = ""; });
    await page.click(button);
    const link = page.locator("#result a[download]");
    await link.waitFor({ timeout: 30000 }).catch(async () => { throw new Error(`no download; the page says "${await page.textContent("#errorMsg")}"`); });
    return (await savedFrom(page, () => link.click())).bytes;
  };

  // The pages themselves stay as they were: turn, size and visible part.
  function expectSamePages(got, before) {
    expect(got.length === before.length, `the download has ${got.length} pages, not ${before.length}`);
    got.forEach((p, i) => expect(p.rotate === before[i].rotate && p.view.join() === before[i].view.join(), `page ${i + 1}: its turn or boxes changed (${p.rotate}, ${p.view} from ${before[i].rotate}, ${before[i].view})`));
  }
  // One new text, against where it should start (from the page's left and bottom edges, as shown) and all inside the page.
  function expectText(got, want, label) {
    expect(got, `${label}: the text "${want.text}" isn't on the page`);
    expect(near(got.angle, want.angle || 0, 0.2), `${label}: the text reads at ${got.angle} degrees, not ${want.angle || 0}`);
    if (want.x !== undefined) expect(near(got.x, want.x, 0.6) && near(got.y, want.y, 0.6), `${label}: the text starts at ${r1(got.x)}, ${r1(got.y)}, not ${r1(want.x)}, ${r1(want.y)}`);
    if (want.size) expect(near(got.size, want.size, 0.05), `${label}: the text is ${r1(got.size)} pt, not ${r1(want.size)}`);
  }
  function expectInside(got, { w, h }, label) {
    const a = got.angle * Math.PI / 180, foot = /[^A-Z0-9 ]/.test(got.text) ? -0.21 : 0; // plain capitals sit on the line
    for (const along of [0, got.length]) for (const up of [foot * got.size, 0.72 * got.size]) {
      const x = got.x + along * Math.cos(a) - up * Math.sin(a), y = got.y - along * Math.sin(a) - up * Math.cos(a);
      expect(x > -0.5 && y > -0.5 && x < w + 0.5 && y < h + 0.5, `${label}: "${got.text}" runs off the page (${r1(x)}, ${r1(y)} on ${w} x ${h})`);
    }
  }
  // What's new in the download against what the preview showed: same place, and the same shape the same way up. `alike`
  // is how far apart the two may look. Without it they only have to be closer than with one of them upside down: the
  // letters of a watermark's preview come from the device's fonts, so on Linux they differ from the PDF's a little.
  function expectSameInk(got, want, size, label, tol = 2, alike = 0) {
    expect(want, `${label}: nothing in the preview`);
    expect(got, `${label}: nothing of it shows in the download`);
    const box = (i) => `${r1(i.x * size.w)}, ${r1(i.y * size.h)} to ${r1(i.right * size.w)}, ${r1(i.bottom * size.h)}`;
    expect(["x", "right"].every((k) => near(got[k] * size.w, want[k] * size.w, tol)) && ["y", "bottom"].every((k) => near(got[k] * size.h, want[k] * size.h, tol)),
      `${label}: it's at ${box(got)} in the download and at ${box(want)} in the preview`);
    const from = (grid) => got.grid.reduce((sum, v, i) => sum + Math.abs(v - grid[i]), 0) / 2;
    const apart = from(want.grid), most = alike || from(flipped(want).grid);
    expect(apart < most, `${label}: it's in the right place but looks different (${r1(apart)}% apart, not under ${r1(most)}%), as if turned`);
  }
  // Everything a PDF draws, as text (its fonts get a random name each time).
  const drawnOn = (bytes) => {
    const raw = bytes.toString("latin1");
    return [...raw.matchAll(/stream\r?\n/g)].filter((m) => raw.slice(m.index - 3, m.index) !== "end").map((m) => {
      const data = bytes.subarray(m.index + m[0].length, raw.indexOf("endstream", m.index));
      try { return inflateSync(data).toString("latin1"); } catch { return data.toString("latin1"); }
    }).filter((s) => / (Tm|re|l|cm)\s/.test(s)).join("\n").replace(/-\d+/g, (n) => (n.length > 6 ? "" : n));
  };
  const flipped = (ink) => ({ ...ink, grid: [...ink.grid].reverse() });

  const WIDTHS = [[1280, 900], [390, 844]];

  // Add Page Numbers: every position, on every page.
  async function runPageNumbers(page) {
    const pdf = geometryPdf(), margin = 24, size = 11;
    await setUp(page);
    await open(page, "before", pdf);
    const before = await page.evaluate(() => window.geo.texts("before"));
    let last;
    for (const [width, height] of WIDTHS) {
      await page.setViewportSize({ width, height });
      await upload(page, pdf, "#numberOptions");
      for (const position of ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"]) {
        await page.click(`[data-pos="${position}"]`);
        await open(page, "after", await save(page, "#addNumbersBtn"));
        const after = await page.evaluate(() => window.geo.texts("after"));
        expectSamePages(after, before);
        SHAPES.forEach((s, i) => {
          const got = after[i].items.find((t) => t.text === String(i + 1)), label = `${s.label} page, ${position}`;
          const x = position.endsWith("left") ? margin : position.endsWith("right") ? s.w - margin - (got?.length || 0) : (s.w - (got?.length || 0)) / 2;
          const want = { text: String(i + 1), x, y: position.startsWith("top") ? margin + size : s.h - margin, size };
          expectText(got, want, label);
          expectInside(got, s, label);
          last = { got, want, after };
        });
      }
    }
    return `${SHAPES.length} kinds of page, 6 positions, at 1280 and 390 px: each number upright at its place on the page as shown; ` + [
      mustFail("a number on its side", () => expectText({ ...last.got, angle: 90 }, last.want, "negative")),
      mustFail("a page whose turn was changed", () => expectSamePages(last.after.map((p) => ({ ...p, rotate: 0 })), before)),
    ].join("; ");
  }

  // PDF Header & Footer: every position of both, on every page.
  async function runHeaderFooter(page) {
    const pdf = geometryPdf(), margin = 30, size = 10;
    await setUp(page);
    await open(page, "before", pdf);
    const before = await page.evaluate(() => window.geo.texts("before"));
    let last;
    for (const [width, height] of WIDTHS) {
      await page.setViewportSize({ width, height });
      await page.reload({ waitUntil: "load" });
      await setUp(page);
      await upload(page, pdf, "#hfOptions");
      await page.check("#headerEnable");
      await page.fill("#headerText", "Head of {page}");
      await page.fill("#footerText", "Foot of {page}");
      for (const align of ["left", "center", "right"]) {
        await page.click(`[data-target="header"][data-align="${align}"]`);
        await page.click(`[data-target="footer"][data-align="${align}"]`);
        await open(page, "after", await save(page, "#applyBtn"));
        const after = await page.evaluate(() => window.geo.texts("after"));
        expectSamePages(after, before);
        SHAPES.forEach((s, i) => {
          for (const [word, y] of [["Head", margin + size], ["Foot", s.h - margin]]) {
            const text = `${word} of ${i + 1}`, got = after[i].items.find((t) => t.text === text), label = `${s.label} page, ${word === "Head" ? "header" : "footer"} ${align}`;
            const x = align === "left" ? margin : align === "right" ? s.w - margin - (got?.length || 0) : (s.w - (got?.length || 0)) / 2;
            const want = { text, x, y, size };
            expectText(got, want, label);
            expectInside(got, s, label);
            last = { got, want };
          }
        });
      }
    }
    return `${SHAPES.length} kinds of page, header and footer at left, centre and right, at 1280 and 390 px: upright at their place on the page as shown; ` +
      mustFail("a header at the wrong edge", () => expectText({ ...last.got, y: last.got.y - 700 }, last.want, "negative"));
  }

  // Sign PDF and Add Stamps: where it starts out, and where a click or a tap puts it, on every page.
  const placedCase = ({ button, prepare, kind, widthPt, aspect, alike }) => async (page) => {
    const pdf = geometryPdf();
    let last, clearest; // clearest: the placement where upside down would show most, for the negative check
    for (const [width, height] of WIDTHS) {
      await page.setViewportSize({ width, height });
      await page.reload({ waitUntil: "load" });
      await setUp(page);
      await open(page, "before", pdf);
      const before = await page.evaluate(() => window.geo.texts("before"));
      await upload(page, pdf, "#placementCanvas");
      await prepare(page);
      for (const [i, s] of SHAPES.entries()) {
        const scale = Math.min(1, 650 / s.w);
        // The page is there once its own text is drawn on the canvas again (the size is set before that).
        if ((await page.inputValue("#pageInput")) !== String(i + 1)) {
          await page.evaluate(() => { document.getElementById("placementCanvas").width = 1; });
          await page.fill("#pageInput", String(i + 1));
          await page.press("#pageInput", "Enter");
        }
        await page.waitForFunction(([w, h]) => {
          const c = document.getElementById("placementCanvas");
          return c.width === w && c.height === h && c.getContext("2d").getImageData(0, 0, w, h).data.some((v, k) => k % 4 === 0 && v < 60);
        }, [Math.floor(s.w * scale), Math.floor(s.h * scale)], { timeout: 10000 });
        // At its first place on the phone, moved by a click on the computer and by a tap on the phone.
        const moves = width === 1280 ? ["click"] : i % 2 ? [null, "tap"] : [];
        if (!moves.length) continue;
        for (const move of moves) {
          const label = `${s.label} page at ${width} px, ${move || "where it starts out"}`;
          let at = [0.5, 0.8];
          if (move) {
            const canvas = page.locator("#placementCanvas");
            // While the 2.0 frame grows for a result, bringing the link into view scrolls inside it, and the canvas slides back as it finishes.
            await page.waitForFunction(() => !document.querySelector(".o-resizing"), null, { timeout: 10000 });
            await canvas.scrollIntoViewIfNeeded();
            await canvas.evaluate((c, fy) => { const r = c.getBoundingClientRect(); window.scrollBy(0, r.top + r.height * fy - innerHeight / 2); }, at[1]);
            const b = await canvas.boundingBox();
            // On a whole pixel, and expected exactly there: the browser drops a tap's fraction of a pixel, which on a phone's small canvas is up to 2 points.
            const [x, y] = [Math.round(b.x + b.width * at[0]), Math.round(b.y + b.height * at[1])];
            at = [(x - b.x) / b.width, (y - b.y) / b.height];
            await tap(page, x, y, move === "tap");
            await page.waitForTimeout(30);
          }
          await open(page, "after", await save(page, button));
          const [got, preview] = await page.evaluate(async ([n, scale, kind]) => {
            const was = await window.geo.pixels("before", n, scale);
            return [window.geo.ink(await window.geo.pixels("after", n, scale), was, kind), window.geo.ink(window.geo.canvas("placementCanvas"), was, kind)];
          }, [i + 1, scale, kind]);
          expectSameInk(got, preview, s, label, 2, alike);
          if (move) expect(near((got.x + got.right) / 2, at[0], 3 / s.w) && near((got.y + got.bottom) / 2, at[1], 3 / s.h), `${label}: its middle is at ${r1(got.x * 50 + got.right * 50)}%, ${r1(got.y * 50 + got.bottom * 50)}%, not ${at.map((v) => r1(v * 100) + "%")}`);
          const size = [(got.right - got.x) * s.w, (got.bottom - got.y) * s.h];
          expect(near(size[0], widthPt, 3) && near(size[1], widthPt * aspect, 3), `${label}: it's ${size.map(r1).join(" x ")} pt, not ${r1(widthPt)} x ${r1(widthPt * aspect)}`);
          const upside = flipped(got).grid.reduce((sum, v, k) => sum + Math.abs(v - preview.grid[k]), 0);
          last = { got, preview, s, upside };
          if (!clearest || upside > clearest.upside) clearest = last;
        }
      }
      await open(page, "after", await save(page, button));
      expectSamePages(await page.evaluate(() => window.geo.texts("after")), before);
    }
    return `${SHAPES.length} kinds of page: the same place, size and way up in the download as in the preview, where it starts out and after a click (1280 px) and a tap (390 px); ` + [
      mustFail("upside down", () => expectSameInk(flipped(clearest.got), clearest.preview, clearest.s, "negative", 2, alike)),
      mustFail("10 points away", () => expectSameInk({ ...last.got, x: last.got.x + 10 / last.s.w }, last.preview, last.s, "negative", 2, alike)),
      mustFail("nothing on the page", () => expectSameInk(null, last.preview, last.s, "negative", 2, alike)),
    ].join("; ");
  };
  // An "F" on the signature pad, so a turned or mirrored copy looks different.
  async function drawSignature(page) {
    const pad = page.locator("#sigCanvas");
    await page.evaluate(() => { const el = document.getElementById("sizeSlider"); el.value = "300"; el.dispatchEvent(new Event("input", { bubbles: true })); });
    await pad.scrollIntoViewIfNeeded();
    const b = await pad.boundingBox();
    for (const line of [[[0.2, 0.15], [0.2, 0.85]], [[0.2, 0.15], [0.8, 0.15]], [[0.2, 0.45], [0.5, 0.45]]]) {
      await page.mouse.move(b.x + b.width * line[0][0], b.y + b.height * line[0][1]);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width * line[1][0], b.y + b.height * line[1][1], { steps: 4 });
      await page.mouse.up();
    }
  }

  // Watermark PDF. The preview shows page 1, so the kinds of page take turns being first.
  async function runWatermark(page) {
    const LONG = "CONFIDENTIAL COPY FOR THE FINANCE DEPARTMENT", POSITIONS = ["top", "middle", "bottom"].flatMap((v) => ["left", "center", "right"].map((h) => `${v}-${h}`));
    const set = (id, v) => page.evaluate(([id, v]) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); }, [id, String(v)]);
    let checked = 0, last;
    const check = async (shapes, { text, angle, size, position, shrunk }, label) => {
      await set("textInput", text); await set("rotationSlider", angle); await set("sizeSlider", size);
      await page.click(`[data-pos="${position}"]`);
      await open(page, "after", await save(page, "#downloadBtn"));
      const after = await page.evaluate(() => window.geo.texts("after"));
      expectSamePages(after, await page.evaluate(() => window.geo.texts("before")));
      shapes.forEach((s, i) => {
        const got = after[i].items.find((t) => t.text === text), at = `${label}, page ${i + 1} (${s.label}), ${position}, ${angle} degrees, ${size} pt`;
        expectText(got, { text, angle }, at);
        expectInside(got, s, at);
        expect(got.size <= size + 0.01 && (shrunk || near(got.size, size, 0.05)), `${at}: the text is ${r1(got.size)} pt`);
      });
      const s = shapes[0], scale = Math.min(1, 650 / s.w);
      const read = () => page.evaluate(async (scale) => {
        const was = await window.geo.pixels("before", 1, scale);
        return [window.geo.ink(await window.geo.pixels("after", 1, scale), was, "red"), window.geo.ink(window.geo.canvas("previewCanvas"), was, "red")];
      }, scale);
      await page.waitForTimeout(60);
      const [got, preview] = await read();
      expectSameInk(got, preview, s, `${label}, page 1 (${s.label}), ${position}, ${angle} degrees, ${size} pt`, 3);
      checked++;
      last = { got, preview, s, text: after[0].items.find((t) => t.text === text) };
    };
    for (const [width, height] of WIDTHS) {
      await page.setViewportSize({ width, height });
      await setUp(page);
      const phone = width === 390;
      for (const first of phone ? [7] : SHAPES.keys()) {
        const shapes = [...SHAPES.slice(first), ...SHAPES.slice(0, first)], pdf = geometryPdf(shapes);
        await open(page, "before", pdf);
        await upload(page, pdf, "#editor");
        await page.waitForTimeout(100);
        const where = `at ${width} px`;
        await check(shapes, { text: "DRAFT", angle: 45, size: 48, position: "middle-center" }, where);
        if (first === 0 || first > 6) await check(shapes, { text: LONG, angle: 0, size: 48, position: "bottom-right", shrunk: true }, where);
        if (!phone && first === 0) for (const [i, position] of POSITIONS.entries()) {
          if (i % 2) await check(shapes, { text: LONG, angle: [30, -90, 90, -45][(i - 1) / 2], size: 120, position, shrunk: true }, where);
          else await check(shapes, { text: "CONFIDENTIAL", angle: [90, -90, 45, 90, -45][i / 2], size: 36, position }, where);
        }
      }
    }
    // A normal page, where the text always fitted: exactly the place and size it always had.
    const n = SHAPES[0], pdf = geometryPdf([n]);
    await open(page, "before", pdf);
    await upload(page, pdf, "#editor");
    await check([n], { text: "CONFIDENTIAL", angle: 45, size: 48, position: "middle-center" }, "normal page");
    expectText(last.text, { text: "CONFIDENTIAL", angle: 45, x: (n.w - last.text.length) / 2, y: n.h / 2, size: 48 }, "the default watermark on a normal page");
    return `${checked} downloads, each kind of page first in turn: the whole text on every page as shown, reading at the chosen angle, shrunk only when it can't fit, and page 1 as in the preview; ` + [
      mustFail("text off the page", () => expectInside({ ...last.text, x: last.text.x + 300 }, n, "negative")),
      mustFail("a preview upside down", () => expectSameInk(last.got, flipped(last.preview), n, "negative", 3)),
      mustFail("a preview somewhere else", () => expectSameInk(last.got, { ...last.preview, y: last.preview.y + 0.05 }, n, "negative", 3)),
    ].join("; ");
  }

  // PDF Editor: every way to mark a page, on every kind of page, with a mouse and a finger.
  async function runEditor(page) {
    const pdf = geometryPdf();
    const texts = { size: 15, box: "Typed here" };
    let last, marks = 0;
    const drag = async ([x0, y0], [x1, y1], touch) => {
      if (!touch) {
        await page.mouse.move(x0, y0); await page.mouse.down();
        await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2); await page.mouse.move(x1, y1); await page.mouse.up();
        return;
      }
      const cdp = await page.context().newCDPSession(page);
      const send = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
      await send("touchStart", [{ x: x0, y: y0 }]);
      for (let k = 1; k <= 6; k++) await send("touchMove", [{ x: x0 + (x1 - x0) * k / 6, y: y0 + (y1 - y0) * k / 6 }]);
      await send("touchEnd", []);
      await cdp.detach();
    };
    for (const [width, height, width2, height2] of [[1280, 900, 700, 900], [390, 844, 844, 390]]) {
      const phone = width === 390;
      await page.setViewportSize({ width, height });
      await page.reload({ waitUntil: "load" });
      await setUp(page);
      await open(page, "before", pdf);
      const before = await page.evaluate(() => window.geo.texts("before"));
      await upload(page, pdf, "#editorWorkspace");
      const wraps = page.locator(".editor-page-wrap");
      // A place on page i (points from its top left corner, as shown) on the screen, scrolled into view.
      const spot = async (i, x, y) => {
        await wraps.nth(i).evaluate((w, fy) => { const r = w.getBoundingClientRect(); window.scrollBy(0, r.top + r.height * fy - innerHeight / 2); }, y / SHAPES[i].h);
        const b = await wraps.nth(i).boundingBox(), k = b.width / SHAPES[i].w;
        return (px, py) => [b.x + px * k, b.y + py * k];
      };
      const typed = [];
      for (const [i, s] of SHAPES.entries()) {
        for (const mode of ["highlight", "underline", "strikethrough"]) {
          await page.click(`[data-mode="${mode}"]`);
          // Both lines, the first line, and the words that read upwards. A finger may run past the end of the words;
          // with a mouse the browser itself picks the text, and past their end it can pick more or nothing.
          if (mode === "highlight") { const at = await spot(i, 60, 110); await drag(at(62, 105), at(196, 125), phone); }
          if (mode === "underline") { const at = await spot(i, 60, 110); await drag(at(61, 105), at(phone ? 260 : 183.5, 105), phone); }
          if (mode === "strikethrough") { const at = await spot(i, 330, 200); await drag(at(326, 238), at(326, phone ? 120 : 141), phone); }
          marks++;
          expect((await page.locator(".annotation-item").count()) === typed.length + marks, `${s.label} page at ${width} px: a ${phone ? "finger" : "mouse"} drag with ${mode} added nothing`);
        }
        await page.click('[data-mode="text"]');
        const at = await spot(i, s.w * 0.35, s.h * 0.6);
        await tap(page, ...at(s.w * 0.35, s.h * 0.6), phone);
        const input = page.locator(".textbox-input");
        await input.waitFor({ timeout: 5000 }).catch(() => { throw new Error(`${s.label} page at ${width} px: a ${phone ? "tap" : "click"} opened no text box`); });
        await input.fill(`${texts.box} ${i + 1}`);
        await input.press("Enter");
        typed.push(`${texts.box} ${i + 1}`);
      }
      // The marks as the page shows them, as parts of the page, then again after a resize or a turn of the phone.
      const shown = () => page.evaluate(() => [...document.querySelectorAll(".editor-page-wrap")].map((w) => {
        const p = w.getBoundingClientRect();
        const box = (rects) => rects.length ? { x: (Math.min(...rects.map((r) => r.left)) - p.left) / p.width, y: (Math.min(...rects.map((r) => r.top)) - p.top) / p.height,
          right: (Math.max(...rects.map((r) => r.right)) - p.left) / p.width, bottom: (Math.max(...rects.map((r) => r.bottom)) - p.top) / p.height } : null;
        const of = (sel) => box([...w.querySelectorAll(sel)].map((e) => e.getBoundingClientRect()));
        const range = document.createRange(), text = w.querySelector(".textbox-mark");
        if (text) range.selectNodeContents(text);
        return { highlight: of(".hl-mark"), underline: of(".ul-mark"), strike: of(".st-mark"), text: text && box([...range.getClientRects()]) };
      }));
      const first = await shown();
      const files = [await save(page, "#downloadBtn")];
      await page.setViewportSize({ width: width2, height: height2 });
      await page.waitForTimeout(200);
      const second = await shown();
      files.push(await save(page, "#downloadBtn"));
      expect(drawnOn(files[0]) === drawnOn(files[1]) && / Tj/.test(drawnOn(files[0])), `at ${width} px the download changed after a resize to ${width2} px`);
      await open(page, "after", files[1]);
      const after = await page.evaluate(() => window.geo.texts("after"));
      expectSamePages(after, before);
      for (const [i, s] of SHAPES.entries()) {
        const label = `${s.label} page at ${width} px`;
        const inks = await page.evaluate(async (n) => {
          const was = await window.geo.pixels("before", n, 1), now = await window.geo.pixels("after", n, 1);
          return { highlight: window.geo.ink(now, was, "yellow"), red: window.geo.ink(now, was, "red") };
        }, i + 1);
        const expectBox = (got, want, what, tol = 2.5) => {
          expect(got && want, `${label}: no ${what} in the ${got ? "preview" : "download"}`);
          expect(near(got.x * s.w, want.x * s.w, tol) && near(got.right * s.w, want.right * s.w, tol) && near(got.y * s.h, want.y * s.h, tol) && near(got.bottom * s.h, want.bottom * s.h, tol),
            `${label}: the ${what} is at ${[got.x * s.w, got.y * s.h, got.right * s.w, got.bottom * s.h].map(r1)}, not ${[want.x * s.w, want.y * s.h, want.right * s.w, want.bottom * s.h].map(r1)}`);
        };
        for (const seen of [first, second]) {
          expectBox(inks.highlight, seen[i].highlight, "highlight");
          const { underline: u, strike: k } = seen[i];
          expect(u && k, `${label}: the underline or the strikethrough doesn't show`);
          expectBox(inks.red, { x: Math.min(u.x, k.x), y: Math.min(u.y, k.y), right: Math.max(u.right, k.right), bottom: Math.max(u.bottom, k.bottom) }, "underline and strikethrough together");
          // On the words they were drawn over: under the first line, through the words that read upwards.
          const len = before[i].items.map((t) => t.length);
          const line = { x: 60 / s.w, right: (60 + len[0]) / s.w, y: 111.5 / s.h, bottom: 113.5 / s.h }, side = { x: 325 / s.w, right: 327 / s.w, y: (240 - len[2]) / s.h, bottom: 240 / s.h };
          expectBox(u, line, "underline, against its line of text,", 5); // a letter at the end may be missed
          expectBox(k, side, "strikethrough, against its words,", 5);
          expect(near(seen[i].highlight.y * s.h, 98, 4) && near(seen[i].highlight.bottom * s.h, 134, 4), `${label}: the highlight covers ${r1(seen[i].highlight.y * s.h)} to ${r1(seen[i].highlight.bottom * s.h)}, not the two lines`);
        }
        const text = after[i].items.find((t) => t.text === typed[i]), scale = Math.min(1, 760 / s.w), size = texts.size / scale;
        const want = { text: typed[i], x: s.w * 0.35, y: s.h * 0.6 + size, size };
        // A pointer lands on a whole pixel of the screen: up to 2 points on a page shown at half its size.
        expect(text && near(text.x, want.x, phone ? 2.5 : 1.1) && near(text.y, want.y, phone ? 2.5 : 1.1), `${label}: the text box is at ${text && [text.x, text.y].map(r1)}, not ${[want.x, want.y].map(r1)}`);
        expectText(text, { ...want, x: undefined }, label);
        for (const seen of [first, second]) expect(near(seen[i].text.x * s.w, text.x, 1.5) && near(seen[i].text.y * s.h, text.y - 0.93 * size, 2.5) && near((seen[i].text.right - seen[i].text.x) * s.w, text.length, 0.06 * text.length + 1),
          `${label}: the text box shows at ${[seen[i].text.x * s.w, seen[i].text.y * s.h, seen[i].text.right * s.w].map(r1)}, and is at ${[text.x, text.y - 0.93 * size, text.x + text.length].map(r1)} in the download`);
        last = { text, want };
      }
      // No sideways scroll, with the marks on and a text box open at the page's right edge.
      for (const w of phone ? [320, 360, 390] : [1280]) {
        await page.setViewportSize({ width: w, height: 844 });
        await page.waitForTimeout(80);
        const at = await spot(0, SHAPES[0].w - 8, 500);
        await tap(page, ...at(SHAPES[0].w - 8, 500), phone);
        await page.locator(".textbox-input").waitFor({ timeout: 5000 });
        const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        expect(over <= 0, `at ${w} px the page scrolls ${over} px sideways`);
        await page.locator(".textbox-input").press("Enter");
      }
      marks = 0;
    }
    return `${SHAPES.length} kinds of page, text box, highlight over two lines, underline and strikethrough (along words that read upwards), mouse at 1280 px and finger at 390 px, before and after a resize: the download matches the preview and the words marked; no sideways scroll at 320, 360 and 390 px; ` + [
      mustFail("text at half its place", () => expectText({ ...last.text, x: last.text.x / 2 }, { ...last.want, x: last.want.x }, "negative")),
      mustFail("text on its side", () => expectText({ ...last.text, angle: -90 }, { ...last.want, x: undefined }, "negative")),
    ].join("; ");
  }

  const NAME = (tool) => `${tool} (turned and cropped pages)`;
  return [
    { name: NAME("PDF Editor"), page: "/pdf-editor/", vendor: [PDFJS, PDFLIB], run: runEditor },
    { name: NAME("Sign PDF"), page: "/sign-pdf/", vendor: [PDFJS, PDFLIB],
      // The "F" takes 60% of the signature's 300 points and 70% of its 100, plus a line 1.5 wide.
      run: placedCase({ button: "#downloadBtn", prepare: drawSignature, kind: "dark", widthPt: 181.5, aspect: 71.5 / 181.5, alike: 20 }) },
    { name: NAME("Add Stamps"), page: "/add-stamps/", vendor: [PDFJS, PDFLIB],
      // The frame is 276 x 72 with a 6 wide line, slanted 15 degrees, on a stamp 300 wide: all of it has to show.
      run: placedCase({ button: "#downloadBtn", prepare: (page) => page.fill("#customText", "WWWW...."), kind: "red", widthPt: 170 * 292 / 300, aspect: 147 / 292, alike: 12 }) },
    { name: NAME("Watermark PDF"), page: "/watermark-pdf/", vendor: [PDFJS, PDFLIB], run: runWatermark },
    { name: NAME("Add Page Numbers"), page: "/add-page-numbers/", vendor: [PDFLIB], run: runPageNumbers },
    { name: NAME("PDF Header & Footer"), page: "/pdf-header-footer/", vendor: [PDFLIB], run: runHeaderFooter },
  ];
}
