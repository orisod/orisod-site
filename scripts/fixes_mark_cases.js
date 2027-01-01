/**
 * Smoke cases for the approved 2.0 fixes of the PDF tools that place, edit or mark.
 * scripts/test_vendor_smoke.js runs them with its other cases (--group fixes) and passes its own helpers in. Every
 * case name starts with "2.0 fix: ".
 */
import { inflateSync } from "node:zlib";
import { SHAPES, geometryPdf, openGeo, setUpGeo } from "./page_geometry_cases.js";
import { formPdf } from "./form_cases.js";

// The approved messages, word for word.
const TEXT = {
  en: {
    cannot: (c) => `These characters can't be added to the PDF: ${c}. Remove them or replace them.`,
    noChange: "Make at least one change before downloading.",
    locked: "This PDF is password-protected. Remove the password with a program that can open it, then try again.",
    damaged: "This PDF couldn't be read. It may be damaged.",
    noPages: "No pages could be recovered from this file.",
  },
  es: {
    cannot: (c) => `Estos caracteres no se pueden añadir al PDF: ${c}. Quítalos o cámbialos por otros.`,
    noChange: "Haz al menos un cambio antes de descargar.",
    locked: "Este PDF está protegido con contraseña. Quítala con un programa que pueda abrirlo e inténtalo de nuevo.",
    damaged: "No se pudo leer este PDF. Puede estar dañado.",
    noPages: "No se pudo recuperar ninguna página de este archivo.",
  },
};
const WIDTHS = [1280, 390];
const E_ACUTE = "e" + String.fromCodePoint(0x301), HIDDEN = String.fromCodePoint(0x200b), FAMILY = [0x1f468, 0x200d, 0x1f469].map((c) => String.fromCodePoint(c)).join("");
const SHALOM = [0x5e9, 0x5dc, 0x5d5, 0x5dd].map((c) => String.fromCodePoint(c));
// A mix of letters Helvetica has and has not: the check marks once, an emoji of several parts whole. And a text with
// nothing wrong in it, though it holds an accent typed apart, a tab and a mark nobody sees, as pasted texts do.
const BAD = `Año \u2713 ${SHALOM.join("")} 5\u20ac \u2713 ${FAMILY}`, BAD_LIST = ["\u2713", ...SHALOM, FAMILY].join(" ");
const GOOD = `Caf${E_ACUTE}${HIDDEN}\t5\u20ac`, GOOD_READS = "Café 5\u20ac";

const pdfFile = (name, buffer) => ({ name, mimeType: "application/pdf", buffer: Buffer.from(buffer) });
const PORTRAIT = [SHAPES[0]];
const onePage = (name = "page.pdf") => pdfFile(name, geometryPdf(PORTRAIT));
// Files that parse, or almost, and have no page in them.
const NO_PAGES = {
  "only a header": "%PDF-1.4\n%%EOF\n",
  "a page list with nothing in it": "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\ntrailer\n<< /Root 1 0 R /Size 3 >>\nstartxref\n0\n%%EOF\n",
  "a page that isn't in the file": "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\ntrailer\n<< /Root 1 0 R /Size 4 >>\nstartxref\n0\n%%EOF\n",
  "not a PDF": "not a pdf at all",
};
// Everything a PDF holds, its compressed parts opened.
function unpacked(bytes) {
  const raw = bytes.toString("latin1");
  let out = raw;
  for (const m of raw.matchAll(/stream\r?\n/g)) {
    try { out += "\n" + inflateSync(bytes.subarray(m.index + m[0].length), { finishFlush: 2 }).toString("latin1"); } catch { /* not compressed */ }
  }
  return out;
}

export function markFixCases({ expect, mustFail, PDFJS, PDFJS_WORKER, PDFLIB, JSPDF }) {
  const geo = { PDFJS, PDFJS_WORKER };
  const lib = [PDFLIB], both = [PDFJS, PDFJS_WORKER, PDFLIB];
  const size = (page, width) => page.setViewportSize({ width, height: 844 });
  const load = async (page, file, ready = () => document.getElementById("toolFrame").dataset.state === "active") => {
    await page.setInputFiles("#fileInput", file);
    await page.waitForFunction(ready, null, { timeout: 30000 });
  };
  const LINK = "#result a[download]";
  // Presses the button and waits for what comes of it: a download link or a message.
  const press = async (page, button) => {
    await page.click(button);
    await page.waitForFunction((link) => document.querySelector(link) || document.getElementById("errorMsg").textContent, LINK, { timeout: 30000 });
    return page.evaluate((link) => ({ message: document.getElementById("errorMsg").textContent, link: !!document.querySelector(link) }), LINK);
  };
  const expectRefused = (got, message, what) => expect(got.message === message && !got.link, `${what}: the message is "${got.message}"${got.link ? " and there is a download" : ""}, not "${message}"`);
  // The bytes the download link gives (the browser's own download is tested in the tools' other cases).
  const download = async (page, button, what) => {
    const got = await press(page, button);
    expect(got.link && !got.message, `${what}: the message is "${got.message}", with ${got.link ? "a" : "no"} download`);
    return Buffer.from(await page.evaluate(async (link) => {
      const bytes = new Uint8Array(await (await fetch(document.querySelector(link).href)).arrayBuffer());
      let s = "";
      for (const b of bytes) s += String.fromCharCode(b);
      return btoa(s);
    }, LINK), "base64");
  };
  const wordsOf = async (page, bytes, key = "after") => {
    await openGeo(page, key, bytes);
    return page.evaluate((key) => window.geo.texts(key), key);
  };
  const infoOf = (page, bytes) => page.evaluate(async (b64) => {
    const doc = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), isEvalSupported: false }).promise, m = await doc.getMetadata();
    return { title: m.info.Title, author: m.info.Author || "", keywords: m.info.Keywords, xmp: !!m.metadata, pages: doc.numPages };
  }, bytes.toString("base64"));
  const noSideways = async (page, what) => {
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over <= 0, `${what}: the page scrolls ${over} px sideways`);
  };
  const lockedPdf = async (page) => {
    await page.addScriptTag({ url: JSPDF });
    return pdfFile("locked.pdf", Buffer.from(await page.evaluate(() => {
      const d = new window.jspdf.jsPDF({ encryption: { userPassword: "secret", ownerPassword: "owner", userPermissions: ["print"] } });
      d.text("Locked", 20, 20);
      return btoa(Array.from(new Uint8Array(d.output("arraybuffer")), (b) => String.fromCharCode(b)).join(""));
    }), "base64"));
  };

  // Characters the font can't write. fill(page, text) puts the text in the tool.
  const charactersCase = ({ tool, slug, button, vendor, file = () => onePage(), ready, fill }) => ({
    name: `2.0 fix: ${tool} (characters the font can't write)`,
    page: `/${slug}/`,
    vendor,
    async run(page, lang) {
      await setUpGeo(page, geo);
      const want = TEXT[lang].cannot(BAD_LIST);
      let got;
      for (const width of WIDTHS) {
        await size(page, width);
        await load(page, file(), ready);
        await fill(page, BAD);
        got = await press(page, button);
        expectRefused(got, want, `${width} px, "${BAD}"`);
        expect(await page.locator(button).isEnabled(), `${width} px: the button stays off after the message`);
        await noSideways(page, `${width} px, with the message`);
        await page.click("#startOverBtn");
        await load(page, file(), ready);
        await fill(page, GOOD);
        const text = (await wordsOf(page, await download(page, button, `${width} px, "${GOOD_READS}"`)))[0].items.map((i) => i.text).join("|");
        expect(text.includes(GOOD_READS), `${width} px: the PDF reads "${text}", without "${GOOD_READS}"`);
        await page.click("#startOverBtn");
      }
      return `"${got.message}", no file made, at 1280 and 390 px; a text with its accent apart, a tab and a hidden mark is written as "${GOOD_READS}"; ` +
        mustFail("another message", () => expectRefused({ message: "WinAnsi cannot encode", link: false }, want, "test"));
    },
  });

  const addTextBox = async (page, text) => {
    await page.locator(".editor-page-wrap").first().click({ position: { x: 60, y: 300 } });
    await page.locator(".textbox-input").fill(text);
    await page.locator(".textbox-input").blur();
  };
  const editorReady = () => !document.getElementById("editorWorkspace").hidden;
  const formReady = () => !document.getElementById("formWorkspace").hidden && !document.getElementById("downloadBtn").disabled;
  const at = (y) => [20, y, 300, 24];

  // A signature or a stamp placed by a corner of the page, then enlarged: all of it is still on the page.
  const enlargeCase = ({ tool, slug, kind, aspect, part, prepare }) => ({
    name: `2.0 fix: ${tool} (enlarged by the edge of the page)`,
    page: `/${slug}/`,
    vendor: both,
    async run(page) {
      await setUpGeo(page, geo);
      await openGeo(page, "before", geometryPdf(PORTRAIT));
      const out = [];
      const expectWhole = (b, want, what) => expect(b && Math.abs(b.right - b.x - want.w) < 0.012 && Math.abs(b.bottom - b.y - want.h) < 0.012,
        `${what}: ${b ? `${Math.round((b.right - b.x) * 612)} x ${Math.round((b.bottom - b.y) * 792)} pt show` : "nothing shows"}, not ${Math.round(want.w * 612)} x ${Math.round(want.h * 792)}`);
      const want = { w: 300 * part[0] / 612, h: 300 * aspect * part[1] / 792 };
      let last;
      for (const width of WIDTHS) {
        await size(page, width);
        await load(page, onePage());
        const clean = await page.evaluate(() => { window.__clean = window.geo.canvas("placementCanvas"); return true; });
        if (clean) await prepare(page);
        await page.evaluate(() => { const s = document.getElementById("sizeSlider"); s.value = 100; s.dispatchEvent(new Event("input", { bubbles: true })); });
        for (const [corner, fx, fy] of [["bottom right", 0.9, 0.96], ["top left", 0.09, 0.035]]) {
          const canvas = page.locator("#placementCanvas");
          const box = await canvas.boundingBox();
          await canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
          await page.evaluate(() => { const s = document.getElementById("sizeSlider"); s.value = 300; s.dispatchEvent(new Event("input", { bubbles: true })); });
          // The page's own picture without the mark is the first page drawn before anything was placed.
          const preview = await page.evaluate(async (kind) => {
            const now = window.geo.canvas("placementCanvas"), sheet = await window.geo.sheet("before", 1, now.width / 612);
            const c = document.createElement("canvas"); c.width = now.width; c.height = now.height;
            const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(sheet, 0, 0, now.width, now.height);
            return window.geo.ink(now, x.getImageData(0, 0, c.width, c.height), kind);
          }, kind);
          const what = `${width} px, ${corner}`;
          expectWhole(preview, want, `${what}, in the preview`);
          await openGeo(page, "after", await download(page, "#downloadBtn", what));
          last = await page.evaluate(async (kind) => window.geo.ink(await window.geo.pixels("after", 1, 1), await window.geo.pixels("before", 1, 1), kind), kind);
          expectWhole(last, want, `${what}, in the PDF`);
          expect(Math.abs(last.x - preview.x) < 0.01 && Math.abs(last.y - preview.y) < 0.01, `${what}: the preview shows it at ${preview.x.toFixed(3)}, ${preview.y.toFixed(3)} and the PDF at ${last.x.toFixed(3)}, ${last.y.toFixed(3)}`);
          await page.evaluate(() => { const s = document.getElementById("sizeSlider"); s.value = 100; s.dispatchEvent(new Event("input", { bubbles: true })); });
        }
        out.push(`${width} px`);
        await page.click("#startOverBtn");
      }
      return `from 100 to 300 pt by the bottom right and top left corners, whole in the preview and the PDF and in the same place (${out.join(", ")}); ` +
        mustFail("one cut at the edge", () => expectWhole({ ...last, right: last.right - 0.1 }, want, "test"));
    },
  });

  // The unit stays by its number and the value by its slider, one line each, and the rows are evenly apart.
  const unitsCase = ({ tool, slug, values }) => ({
    name: `2.0 fix: ${tool} (values and units on phones)`,
    page: `/${slug}/`,
    vendor: both,
    async run(page) {
      await size(page, 1280);
      await load(page, onePage());
      const expectRow = (r, what) => {
        expect(r.unit !== "" && Math.abs(r.unitTop - r.numberTop) < 2 && r.gap < 4, `${what}: "${r.unit}" is ${Math.round(r.unitTop - r.numberTop)} px under and ${Math.round(r.gap)} px after its number`);
        expect(r.numberMid > r.sliderTop && r.numberMid < r.sliderBottom, `${what}: the value isn't on its slider's line`);
        expect(r.slider >= 70, `${what}: the slider is ${Math.round(r.slider)} px wide`);
        expect(r.right <= r.rowRight + 1, `${what}: the value sticks out ${Math.round(r.right - r.rowRight)} px`);
      };
      let rows;
      for (const width of [1280, 390, 360, 320]) {
        await size(page, width);
        await page.evaluate((ids) => { for (const id of ids) { const s = document.getElementById(id.replace("Value", "Slider")); s.value = s.max; s.dispatchEvent(new Event("input", { bubbles: true })); } }, values);
        await page.waitForFunction((w) => innerWidth === w, width);
        rows = await page.evaluate((ids) => ids.map((id) => {
          const number = document.getElementById(id), slider = document.getElementById(id.replace("Value", "Slider")).getBoundingClientRect(), row = number.closest(".opt-row").getBoundingClientRect();
          const range = document.createRange(); range.selectNodeContents(number.nextSibling);
          const u = range.getBoundingClientRect(), n = number.getBoundingClientRect();
          return { id, unit: number.nextSibling.textContent.trim(), unitTop: u.top, numberTop: n.top, gap: u.left - n.right, numberMid: (n.top + n.bottom) / 2, sliderTop: slider.top, sliderBottom: slider.bottom, slider: slider.width, right: u.right, rowRight: row.right };
        }), values);
        for (const r of rows) expectRow(r, `${width} px, ${r.id}`);
        const gaps = await page.evaluate(() => { const r = [...document.querySelectorAll(".opt-row")].map((e) => e.getBoundingClientRect()); return r.slice(1).map((b, i) => Math.round(b.top - r[i].bottom)); });
        expect(Math.max(...gaps) - Math.min(...gaps) <= 1, `${width} px: the rows are ${gaps.join(", ")} px apart`);
        const buttons = await page.evaluate(() => { const b = (id) => document.getElementById(id).getBoundingClientRect(), s = b("startOverBtn"), d = b("downloadBtn"); return s.top === d.top ? d.left - s.right : d.top - s.bottom; });
        expect(Math.abs(buttons - 12) < 1, `${width} px: the buttons are ${buttons} px apart`);
        await noSideways(page, `${width} px`);
      }
      return `${rows.map((r) => r.unit).join(", ")} by the number and on the slider's line at 1280, 390, 360 and 320 px, rows evenly apart, no sideways scroll; ` +
        mustFail("a unit on the next line", () => expectRow({ ...rows[0], unitTop: rows[0].numberTop + 20 }, "test"));
    },
  });

  return [
    charactersCase({ tool: "Watermark PDF", slug: "watermark-pdf", button: "#downloadBtn", vendor: both, fill: (page, text) => page.fill("#textInput", text) }),
    charactersCase({
      tool: "PDF Header & Footer", slug: "pdf-header-footer", button: "#applyBtn", vendor: lib,
      fill: async (page, text) => { await page.check("#headerEnable"); await page.fill("#headerText", text); await page.fill("#footerText", text + " {page}"); },
    }),
    charactersCase({ tool: "PDF Editor", slug: "pdf-editor", button: "#downloadBtn", vendor: both, ready: editorReady, fill: addTextBox }),
    charactersCase({
      tool: "Fill PDF Forms", slug: "fill-pdf-forms", button: "#downloadBtn", vendor: both, ready: formReady,
      file: () => pdfFile("form.pdf", formPdf(PORTRAIT, [{ id: "typed", kind: "text", at: at(40), value: null, look: "" }, { id: "kept", kind: "text", at: at(80), value: "Kept text", look: "Kept text" }])),
      fill: (page, text) => page.locator(".field-overlay input").first().fill(text),
    }),
    {
      // Nobody typed it, so there's nothing to remove: the answer is kept and the form stays a form, as with other values the font can't draw.
      name: "2.0 fix: Fill PDF Forms (a choice the font can't write)",
      page: "/fill-pdf-forms/",
      vendor: both,
      async run(page) {
        await setUpGeo(page, geo);
        const word = SHALOM.join("");
        const form = pdfFile("choice.pdf", Buffer.from(await page.evaluate(async (word) => {
          const doc = await PDFLib.PDFDocument.create(), d = doc.getForm().createDropdown("greeting");
          d.addOptions(["Hello", word]);
          d.addToPage(doc.addPage([612, 792]), { x: 72, y: 600, width: 200, height: 24 });
          return doc.saveAsBase64();
        }, word), "base64"));
        const valueOf = async (bytes) => page.evaluate(async (b64) => {
          const doc = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), isEvalSupported: false }).promise;
          return (await (await doc.getPage(1)).getAnnotations()).map((a) => [a.fieldValue].flat().join()).join("|");
        }, bytes.toString("base64"));
        const expectKept = (value) => expect(value === word, `the saved form holds "${value}", not "${word}"`);
        for (const width of WIDTHS) {
          await size(page, width);
          await load(page, form, formReady);
          await page.locator(".field-overlay select").selectOption({ label: word });
          expectKept(await valueOf(await download(page, "#downloadBtn", `${width} px, a Hebrew choice`)));
          expect(/-(filled|rellenado)-editable-/.test(await page.getAttribute(LINK, "download")), `${width} px: saved as ${await page.getAttribute(LINK, "download")}`);
          await page.click("#startOverBtn");
        }
        return `a Hebrew choice of the form's own is saved as its value in a form that stays editable, at 1280 and 390 px; ${mustFail("an empty answer", () => expectKept(""))}`;
      },
    },
    {
      name: "2.0 fix: PDF Editor (download without changes)",
      page: "/pdf-editor/",
      vendor: both,
      async run(page, lang) {
        for (const width of WIDTHS) {
          await size(page, width);
          await load(page, onePage(), editorReady);
          expectRefused(await press(page, "#downloadBtn"), TEXT[lang].noChange, `${width} px, nothing added`);
          await noSideways(page, `${width} px, with the message`);
          await addTextBox(page, "Now there is one");
          await download(page, "#downloadBtn", `${width} px, one change`);
          await page.locator("#annotationsList button").click();
          expectRefused(await press(page, "#downloadBtn"), TEXT[lang].noChange, `${width} px, the only change deleted`);
          await page.click("#startOverBtn");
        }
        return `"${TEXT[lang].noChange}", no file, before a change and after deleting it, at 1280 and 390 px; with one change it saves; ` +
          mustFail("a file without changes", () => expectRefused({ message: "", link: true }, TEXT[lang].noChange, "test"));
      },
    },
    enlargeCase({
      tool: "Sign PDF", slug: "sign-pdf", kind: "dark", aspect: 200 / 600, part: [0.8, 0.8],
      prepare: async (page) => {
        await page.locator("#sigCanvas").scrollIntoViewIfNeeded();
        const b = await page.locator("#sigCanvas").boundingBox(), go = (x, y, o) => page.mouse.move(b.x + b.width * x, b.y + b.height * y, o);
        await go(0.1, 0.1); await page.mouse.down();
        await go(0.9, 0.9, { steps: 6 }); await go(0.9, 0.1, { steps: 4 }); await go(0.1, 0.9, { steps: 6 });
        await page.mouse.up();
      },
    }),
    // The stamp's slanted frame: 276 x 72 in a picture of 300 x 150, with a line 6 wide, turned 15 degrees.
    enlargeCase({ tool: "Add Stamps", slug: "add-stamps", kind: "red", aspect: 0.5, part: [(282 * Math.cos(Math.PI / 12) + 78 * Math.sin(Math.PI / 12)) / 300, (282 * Math.sin(Math.PI / 12) + 78 * Math.cos(Math.PI / 12)) / 150],
      prepare: (page) => page.click('.stamp-btn[data-preset="confidential"]') }),
    {
      name: "2.0 fix: PDF Header & Footer (long text fits the page)",
      page: "/pdf-header-footer/",
      vendor: lib,
      async run(page) {
        await setUpGeo(page, geo);
        const LONG = "Annual report of the committee for the protection of rivers and forests, draft number {page} of {pages}, for internal use only until it is approved", shapes = [SHAPES[0], SHAPES[4], SHAPES[1]];
        const expectInside = (i, p, what) => expect(i.x >= 29 && i.x + i.length <= p.w - 29 && i.angle === 0, `${what}: the text runs from ${Math.round(i.x)} to ${Math.round(i.x + i.length)} pt of a page ${p.w} pt wide`);
        const sizes = [];
        let last;
        for (const width of WIDTHS) {
          await size(page, width);
          for (const align of ["left", "center", "right"]) {
            await load(page, pdfFile("long.pdf", geometryPdf(shapes, { texts: [] })));
            await page.check("#headerEnable");
            await page.fill("#headerText", LONG);
            await page.fill("#footerText", "Short");
            await page.fill("#fontSizeInput", "14");
            for (const target of ["header", "footer"]) await page.click(`.align-btn[data-target="${target}"][data-align="${align}"]`);
            const pages = await wordsOf(page, await download(page, "#applyBtn", `${width} px, ${align}`));
            pages.forEach((p, n) => {
              const what = `${width} px, ${align}, ${shapes[n].label} page`;
              // PDF.js may read the line in parts: they're joined from the first one's start to the last one's end.
              const parts = p.items.filter((i) => i.y < p.h / 2).sort((a, b) => a.x - b.x), end = parts.at(-1);
              const line = { ...parts[0], text: parts.map((i) => i.text).join(" "), length: end.x + end.length - parts[0].x };
              expect(line.text.replace(/\s+/g, " ").endsWith("until it is approved"), `${what}: the header reads "${line.text}"`);
              expectInside(line, p, what);
              expect(line.size < 14 && line.size > 7, `${what}: the long header is ${line.size.toFixed(1)} pt`);
              expect(line.length > p.w - 62, `${what}: the header takes ${Math.round(line.length)} of ${p.w - 60} pt, smaller than it has to be`);
              if (align === "center" && width === 1280) sizes.push(line.size.toFixed(1));
              const short = p.items.find((i) => i.text === "Short");
              expect(Math.abs(short.size - 14) < 0.01 && Math.abs(short.y - (p.h - 30)) < 0.5, `${what}: the short footer is ${short.size} pt, ${Math.round(p.h - short.y)} pt from the foot`);
              const place = { left: 30, center: (p.w - short.length) / 2, right: p.w - 30 - short.length }[align];
              expect(Math.abs(short.x - place) < 1, `${what}: the short footer starts at ${short.x.toFixed(1)}, not ${place.toFixed(1)}`);
              last = [line, p];
            });
            await page.click("#startOverBtn");
          }
        }
        return `a 150-letter header at 14 pt shrinks to ${sizes.join(", ")} pt (612, 792 and 792 pt wide, turned too), inside the margins left, centred and right; a short footer keeps its size and place; ` +
          mustFail("a text past the edge", () => expectInside({ ...last[0], length: 900 }, last[1], "test"));
      },
    },
    unitsCase({ tool: "Watermark PDF", slug: "watermark-pdf", values: ["rotationValue", "sizeValue", "opacityValue"] }),
    unitsCase({ tool: "Sign PDF", slug: "sign-pdf", values: ["sizeValue"] }),
    unitsCase({ tool: "Add Stamps", slug: "add-stamps", values: ["sizeValue"] }),
    {
      name: "2.0 fix: Edit PDF Metadata (damaged files)",
      page: "/edit-pdf-metadata/",
      vendor: lib,
      async run(page, lang) {
        const locked = await lockedPdf(page);
        const message = async (file) => {
          await page.setInputFiles("#fileInput", file);
          await page.waitForFunction(() => document.getElementById("errorMsg").textContent || document.getElementById("toolFrame").dataset.state === "active");
          return page.evaluate(() => ({ message: document.getElementById("errorMsg").textContent, link: document.getElementById("toolFrame").dataset.state === "active" }));
        };
        for (const width of WIDTHS) {
          await size(page, width);
          for (const [what, file] of Object.entries(NO_PAGES)) {
            const got = await message(pdfFile("bad.pdf", file));
            expect(!got.link, `${width} px, ${what}: the tool opened it`);
            expectRefused(got, TEXT[lang].damaged, `${width} px, ${what}`);
            await noSideways(page, `${width} px, ${what}`);
          }
          // A protected file isn't called damaged: it keeps the message that says so.
          const got = await message(locked);
          expect(!got.link && /password|contrase/.test(got.message), `${width} px, a protected file: "${got.message}"`);
        }
        return `${Object.keys(NO_PAGES).length} damaged files refused with "${TEXT[lang].damaged}", at 1280 and 390 px; ` +
          mustFail("a damaged file that opens", () => expectRefused({ message: "", link: true }, TEXT[lang].damaged, "test"));
      },
    },
    {
      name: "2.0 fix: Edit PDF Metadata (keywords with commas)",
      page: "/edit-pdf-metadata/",
      vendor: lib,
      async run(page) {
        await setUpGeo(page, geo);
        const KEYWORDS = "invoices 2027, García, S.A., tax", expectKept = (value, what) => expect(value === KEYWORDS, `${what}: the keywords are "${value}"`);
        for (const width of WIDTHS) {
          await size(page, width);
          await load(page, onePage());
          await page.fill("#keywordsField", KEYWORDS);
          const bytes = await download(page, "#saveBtn", `${width} px`);
          expectKept((await infoOf(page, bytes)).keywords, `${width} px, saved`);
          await load(page, pdfFile("again.pdf", bytes), () => document.getElementById("fileStatus").textContent.includes("again"));
          expectKept(await page.inputValue("#keywordsField"), `${width} px, opened again`);
          await page.click("#startOverBtn");
        }
        return `"${KEYWORDS}" saved and read back as typed, at 1280 and 390 px; ${mustFail("keywords without commas", () => expectKept(KEYWORDS.replaceAll(",", ""), "test"))}`;
      },
    },
    {
      name: "2.0 fix: Edit PDF Metadata (no old values left)",
      page: "/edit-pdf-metadata/",
      vendor: lib,
      async run(page) {
        await setUpGeo(page, geo);
        const OLD = "Old secret";
        // A PDF saved twice: the first title and its XMP are still in the file, replaced by newer ones.
        const xmp = (n, title) => { const x = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">${title}</rdf:li></rdf:Alt></dc:title></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`; return `${n} 0 obj\n<< /Type /Metadata /Subtype /XML /Length ${x.length} >>\nstream\n${x}\nendstream\nendobj\n`; };
        const old = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 8 0 R /Resources << >> >>\nendobj\n" +
          "8 0 obj\n<< /Length 18 >>\nstream\n100 100 50 50 re f\nendstream\nendobj\n" +
          xmp(4, `${OLD} first`) + `5 0 obj\n<< /Title (${OLD} first) /Author (${OLD} author) >>\nendobj\ntrailer\n<< /Root 1 0 R /Info 5 0 R /Size 9 >>\nstartxref\n0\n%%EOF\n` +
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Metadata 6 0 R >>\nendobj\n" + xmp(6, `${OLD} second`) +
          `7 0 obj\n<< /Title (${OLD} second) /Author (${OLD} author) /Keywords (red, green apples, blue) >>\nendobj\ntrailer\n<< /Root 1 0 R /Info 7 0 R /Size 9 >>\nstartxref\n0\n%%EOF\n`, "latin1");
        const expectGone = (bytes, what) => {
          const all = unpacked(bytes), hex = [...OLD].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
          expect(!all.includes(OLD) && !all.toLowerCase().includes(hex) && !/\/Metadata\b/.test(all), `${what}: the saved file still holds ${(all.match(/Old secret \w+/g) || ["an old value or its XMP"]).join(", ")}`);
        };
        for (const width of WIDTHS) {
          await size(page, width);
          await load(page, pdfFile("old.pdf", old));
          expect(await page.inputValue("#titleField") === `${OLD} second`, `${width} px: the title shown is "${await page.inputValue("#titleField")}"`);
          await page.fill("#titleField", "New title");
          await page.fill("#authorField", "");
          const bytes = await download(page, "#saveBtn", `${width} px`);
          const info = await infoOf(page, bytes);
          expect(info.title === "New title" && info.author === "" && info.pages === 1 && !info.xmp, `${width} px: the saved file says ${JSON.stringify(info)}`);
          expectGone(bytes, `${width} px`);
          expect(unpacked(bytes).includes("100 100 50 50 re"), `${width} px: the page lost its content`);
          await page.click("#startOverBtn");
        }
        return `a PDF saved twice before, with two titles and two XMP copies, keeps none of them, and its page is whole, at 1280 and 390 px; ${mustFail("the file as it was", () => expectGone(old, "test"))}`;
      },
    },
    {
      name: "2.0 fix: Flatten PDF (protected and damaged files)",
      page: "/flatten-pdf/",
      vendor: lib,
      async run(page, lang) {
        const locked = await lockedPdf(page);
        for (const width of WIDTHS) {
          await size(page, width);
          for (const [what, file, want] of [["a protected file", locked, TEXT[lang].locked], ...Object.entries(NO_PAGES).map(([k, v]) => [k, pdfFile("bad.pdf", v), TEXT[lang].damaged])]) {
            await page.setInputFiles("#fileInput", file);
            await page.waitForFunction(() => document.getElementById("errorMsg").textContent || document.getElementById("infoMsg").textContent, null, { timeout: 30000 });
            const got = await page.evaluate(() => ({ message: document.getElementById("errorMsg").textContent || document.getElementById("infoMsg").textContent, link: !!document.querySelector("#result a"), frame: document.getElementById("toolFrame").dataset.state }));
            expectRefused(got, want, `${width} px, ${what}`);
            expect(got.frame === "idle", `${width} px, ${what}: the frame stayed open`);
            await noSideways(page, `${width} px, ${what}`);
          }
        }
        return `"${TEXT[lang].locked}" and, for ${Object.keys(NO_PAGES).length} damaged files, "${TEXT[lang].damaged}", at 1280 and 390 px; ` +
          mustFail("the library's own message", () => expectRefused({ message: "Input document to `PDFDocument.load` is encrypted.", link: false }, TEXT[lang].locked, "test"));
      },
    },
    {
      name: "2.0 fix: Repair PDF (protected files and files without pages)",
      page: "/repair-pdf/",
      vendor: lib,
      async run(page, lang) {
        const locked = await lockedPdf(page);
        const expectVerdict = (got, want, what) => expect(got.text === want && !got.button && !/state-(clean|repairable)/.test(got.state) && got.focus === "startOverBtn",
          `${what}: "${got.text}" (${got.state}), ${got.button ? "with" : "without"} the repair button, focus on ${got.focus}`);
        let got;
        for (const width of WIDTHS) {
          await size(page, width);
          for (const [what, file, want] of [["a protected file", locked, TEXT[lang].locked], ...Object.entries(NO_PAGES).map(([k, v]) => [k, pdfFile("bad.pdf", v), TEXT[lang].noPages])]) {
            await load(page, file);
            got = await page.evaluate(() => { const d = document.getElementById("diagnosis"); return { text: d.textContent, state: d.className, button: !document.getElementById("repairBtn").hidden, focus: document.activeElement.id }; });
            expectVerdict(got, want, `${width} px, ${what}`);
            await noSideways(page, `${width} px, ${what}`);
            await page.click("#startOverBtn");
          }
          await load(page, onePage());
          expect(await page.locator("#diagnosis.state-clean").count() === 1, `${width} px: a good PDF isn't reported as healthy`);
          await page.click("#startOverBtn");
        }
        return `"${TEXT[lang].locked}" and, for ${Object.keys(NO_PAGES).length} files without pages, "${TEXT[lang].noPages}", no repair button; a good PDF is still healthy; at 1280 and 390 px; ` +
          mustFail("a healthy verdict", () => expectVerdict({ ...got, state: "diagnosis state-clean" }, TEXT[lang].noPages, "test"));
      },
    },
  ];
}
