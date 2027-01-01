/**
 * Smoke cases for the approved 2.0 fixes that several tools share: the tool title, the frame while it opens, the
 * buttons inside lists, and the names of buttons and download links.
 * scripts/test_vendor_smoke.js runs them with its other cases (--group fixes) and passes its own helpers in. Every
 * case name starts with "2.0 fix: ".
 */
import { readFileSync } from "node:fs";
import { SITE } from "./browser_check_lib.js";

const tools = [...new Set([...readFileSync(new URL("../tools/index.html", import.meta.url), "utf8").matchAll(/class="card tool-card" href="\/([a-z0-9-]+)\/"/g)].map((m) => m[1]))];
const WIDTHS = [[1280, 900], [390, 844]];
// What a button that makes a file and then shows its link says (the brief's section D), plus the two calendar and interleave names.
const NAMES = {
  "add-page-numbers": ["Add page numbers", "Añadir números de página"], "add-stamps": ["Add stamp", "Añadir sello"],
  "alternate-mix-pages": ["Interleave pages", "Intercalar páginas"], "crop-pdf-pages": ["Crop pages", "Recortar páginas"],
  "delete-pdf-pages": ["Delete pages", "Eliminar páginas"], "edit-pdf-metadata": ["Save changes", "Guardar cambios"],
  "fill-pdf-forms": ["Flatten form", "Aplanar formulario"], "handwriting-worksheets": ["Generate worksheet", "Generar ficha"],
  "n-up-pdf": ["Combine pages", "Combinar páginas"], "pdf-booklet-maker": ["Create booklet", "Crear folleto"],
  "pdf-color-filters": ["Apply filter", "Aplicar filtro"], "pdf-editor": ["Save changes", "Guardar cambios"],
  "pdf-header-footer": ["Apply header and footer", "Aplicar encabezado y pie de página"], "repair-pdf": ["Repair PDF", "Reparar PDF"],
  "resize-pdf-pages": ["Resize pages", "Redimensionar páginas"], "sign-pdf": ["Sign PDF", "Firmar PDF"],
  "watermark-pdf": ["Add watermark", "Añadir marca de agua"], "calendar-generator": ["Download 12-month PDF calendar", "Descargar calendario PDF de 12 meses"],
};
// Words that keep a capital in the middle of a name.
const KEEPS = /^(?:[A-Z0-9]{2,}s?|PDFs|WebP|WhatsApp|Base64|Markdown|Word|Excel|PowerPoint|A–Z)$/;
// Case Converter's buttons show the case they write, and so it is left out; hebrew-calendar-generator is not in the 2.0 work.
const extraCapital = (text) => {
  const words = text.replace(/^[^\p{L}\d]+/u, "").split(/\s+/);
  return words.slice(1).find((w) => /^[\p{Lu}]/u.test(w.replace(/^[^\p{L}\d]+/u, "")) && !KEEPS.test(w.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, ""))) || null;
};

export function sharedFixCases({ expect, mustFail, PDFJS, PDFLIB }) {
  const expectTitle = (t, what) => {
    expect(t.size === "32px" && t.align === "center" && t.icon >= 51 && t.icon <= 53, `${what}: the title is ${JSON.stringify(t)}, not 32 px, centred, with its icon`);
    expect(t.column ? t.apart <= 2 : t.beside, `${what}: the icon isn't ${t.column ? "centred over" : "beside"} the title: ${JSON.stringify(t)}`);
  };
  const expectButtons = (list, what) => {
    expect(list.length > 0, `${what}: no button found in the list`);
    for (const b of list) expect(b.h >= 32, `${what}: "${b.text}" is ${b.h} px tall`);
    for (const b of list) expect(b.gap === null || b.gap >= 8, `${what}: "${b.text}" is ${b.gap} px from the text beside it`);
  };
  const buttonsIn = (page, selector) => page.evaluate((sel) => [...document.querySelectorAll(sel)].filter((b) => b.getClientRects().length).map((b) => {
    const r = b.getBoundingClientRect(), before = b.previousElementSibling && b.previousElementSibling.getBoundingClientRect();
    return { text: (b.getAttribute("aria-label") || b.textContent).trim(), h: Math.round(r.height * 10) / 10, gap: before && before.right <= r.left + 1 ? Math.round(r.left - before.right) : null };
  }), selector);
  const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

  return [
    {
      name: "2.0 fix: every tool (the same title style)", page: "/case-converter/", vendor: [],
      async run(page) {
        const es = (await page.evaluate(() => document.documentElement.lang)).startsWith("es");
        const html = await page.evaluate(async (list) => Object.fromEntries(await Promise.all(list.map(async (u) => [u, await (await fetch(u)).text()]))), tools.map((t) => `${es ? "/es" : ""}/${t}/`));
        // The page's own title and styles in a frame without its scripts: the title needs no script.
        const measure = (w) => page.evaluate(async ([pages, width]) => {
          const out = {};
          for (const [url, text] of Object.entries(pages)) {
            const f = document.createElement("iframe");
            f.sandbox = "allow-same-origin"; f.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:600px;border:0`;
            f.srcdoc = text.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<link[^>]*>/g, "").replace(/<img[^>]*>/g, "");
            await new Promise((ok) => { f.onload = ok; document.body.append(f); });
            const d = f.contentDocument, h = d.querySelector("h1"), icon = h.parentElement.querySelector(":scope > .icon-box"), s = f.contentWindow.getComputedStyle(h);
            const range = d.createRange(); range.selectNodeContents(h);
            const t = range.getBoundingClientRect(), i = icon ? icon.getBoundingClientRect() : { width: 0, left: 0, right: 0, bottom: 0 };
            out[url] = { size: s.fontSize, align: s.textAlign, icon: i.width, column: width < 600, apart: Math.round(Math.abs((t.left + t.right) / 2 - width / 2)), beside: !!icon && i.right <= t.left && i.right > t.left - 200 };
            f.remove();
          }
          return out;
        }, [html, w]);
        for (const [w] of WIDTHS) for (const [url, t] of Object.entries(await measure(w))) expectTitle(t, `${url} at ${w} px`);
        return `${tools.length} tools at 1280 and 390 px: 32 px, centred, with a 52 px icon; ` + mustFail("a 48 px title", () => expectTitle({ size: "48px", align: "center", icon: 52, column: true, apart: 0 }, "x"));
      },
    },
    {
      name: "2.0 fix: page frame (nothing slides while it opens)", page: "/edit-pdf-metadata/", vendor: [],
      async run(page) {
        const moved = [];
        for (const [width, height] of WIDTHS) {
          await page.setViewportSize({ width, height });
          moved.push(await page.evaluate(async () => {
            const frame = document.getElementById("toolFrame"), body = frame.querySelector(".o-frame-body");
            oFrameState("idle");
            await new Promise((ok) => setTimeout(ok, 700));
            const tall = document.createElement("div"); tall.style.height = "900px";
            const last = document.createElement("button"); last.type = "button"; last.textContent = "x";
            body.append(tall, last);
            while (!frame.classList.contains("o-resizing")) await new Promise(requestAnimationFrame);
            last.focus(); last.scrollIntoView({ block: "nearest" });
            let inner = 0, grew = 0; const from = frame.getBoundingClientRect().height;
            while (frame.classList.contains("o-resizing")) { inner = Math.max(inner, frame.scrollTop); grew = frame.getBoundingClientRect().height - from; await new Promise(requestAnimationFrame); }
            const end = frame.getBoundingClientRect().height - from;
            tall.remove(); last.remove();
            return { inner, grew: Math.round(Math.max(grew, end)) };
          }));
        }
        for (const m of moved) expect(m.inner === 0 && m.grew > 400, `the frame scrolled inside itself while it grew: ${JSON.stringify(m)}`);
        return `focused and brought into view while the frame grew: nothing scrolled inside it (${moved.map((m) => m.grew + " px").join(" and ")} of growth, still animated)`;
      },
    },
    {
      name: "2.0 fix: JPG to PDF and Image to PDF (buttons in the file list)", page: "/jpg-to-pdf/", vendor: ["/assets/vendor/jspdf/4.2.1/jspdf.umd.min.js"],
      async run(page) {
        const es = (await page.evaluate(() => document.documentElement.lang)).startsWith("es"), word = es ? "Quitar" : "Remove";
        for (const tool of ["jpg-to-pdf", "image-to-pdf"]) {
          await page.goto(`${SITE}${es ? "/es" : ""}/${tool}/`);
          const bytes = Buffer.from(await page.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 40; c.getContext("2d").fillRect(0, 0, 40, 40); return c.toDataURL("image/jpeg").split(",")[1]; }), "base64");
          await page.setInputFiles("#fileInput", ["a.jpg", `a-${"very-long-name-without-a-space".repeat(4)}.jpg`, "c.jpg"].map((name) => ({ name, mimeType: "image/jpeg", buffer: bytes })));
          await page.waitForFunction(() => document.querySelectorAll(".file-row button").length === 3);
          for (const width of [1280, 390, 360, 320]) {
            await page.setViewportSize({ width, height: 844 });
            const list = await buttonsIn(page, ".file-row button");
            expectButtons(list, `${tool} at ${width} px`);
            expect(list.every((b) => b.text === word), `${tool}: the buttons say ${list.map((b) => b.text)}`);
            expect(await sideways(page) <= 0, `${tool}: the page scrolls sideways at ${width} px`);
          }
        }
        return `three files each, one with a long name: every button says "${word}", is at least 32 px tall and 8 px from the name, at 1280, 390, 360 and 320 px; ` + mustFail("a 23 px button", () => expectButtons([{ text: "x", h: 23, gap: 12 }], "x"));
      },
    },
    {
      name: "2.0 fix: calendar, PDF Editor and Collage Maker (remove buttons in lists)", page: "/pdf-editor/", vendor: [PDFLIB, PDFJS],
      async run(page) {
        const es = (await page.evaluate(() => document.documentElement.lang)).startsWith("es"), out = [];
        const check = async (tool, selector, count) => {
          for (const width of [1280, 390, 360, 320]) {
            await page.setViewportSize({ width, height: 844 });
            const list = await buttonsIn(page, selector);
            expect(list.length === count, `${tool} at ${width} px: ${list.length} remove buttons, not ${count}`);
            expectButtons(list, `${tool} at ${width} px`);
            // PDF Editor redraws its pages a moment after the window changes size, so the width is read once it settles.
            await page.waitForFunction(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth, null, { timeout: 5000 }).catch(() => {});
            expect(await sideways(page) <= 0, `${tool}: the page scrolls sideways at ${width} px`);
          }
          out.push(`${tool} (${count})`);
        };
        const pdf = Buffer.from(await page.evaluate(async () => { const d = await PDFLib.PDFDocument.create(); d.addPage([500, 500]); return d.saveAsBase64(); }), "base64");
        await page.setInputFiles("#fileInput", { name: "a.pdf", mimeType: "application/pdf", buffer: pdf });
        await page.waitForFunction(() => !document.getElementById("editorWorkspace").hidden);
        for (const [i, y] of [40, 120].entries()) {
          await page.locator(".editor-page-wrap").first().click({ position: { x: 40, y } });
          await page.locator(".textbox-input").fill("A long note for the list of changes ".repeat(3));
          await page.locator(".textbox-input").blur();
          await page.waitForFunction((n) => document.querySelectorAll(".annotation-item").length === n, i + 1);
        }
        await check("pdf-editor", ".annotation-item button", 2);
        const photo = Buffer.from(await page.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 60; c.getContext("2d").fillRect(0, 0, 60, 60); return c.toDataURL("image/jpeg").split(",")[1]; }), "base64");
        const file = (name) => ({ name, mimeType: "image/jpeg", buffer: photo });
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(`${SITE}${es ? "/es" : ""}/collage-maker/`);
        await page.locator('input[type="file"]').first().setInputFiles([file("a.jpg"), file("b.jpg")]);
        await page.waitForFunction(() => document.querySelectorAll(".cell-remove").length === 2);
        await check("collage-maker", ".cell-remove", 2);
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(`${SITE}${es ? "/es" : ""}/calendar-generator/`);
        const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.locator(".photo-slot").first().click()]);
        await chooser.setFiles(file("a.jpg"));
        await page.waitForFunction(() => document.querySelectorAll(".remove-x").length === 1);
        await page.fill("#manualDate", `${await page.inputValue("#yearInput").catch(() => new Date().getFullYear())}-03-04`);
        await page.fill("#manualName", "A long event name for the list");
        await page.click("#manualAddBtn");
        await page.waitForFunction(() => document.querySelectorAll(".manual-item button").length === 1);
        await check("calendar-generator, photos", ".remove-x", 1);
        await check("calendar-generator, events", ".manual-item button", 1);
        return `at least 32 px tall at 1280, 390, 360 and 320 px: ${out.join(", ")}`;
      },
    },
    {
      name: "2.0 fix: buttons and download links (names and sentence case)", page: "/case-converter/", vendor: [],
      async run(page) {
        const es = (await page.evaluate(() => document.documentElement.lang)).startsWith("es"), caps = [], old = [];
        let count = 0;
        for (const tool of tools.filter((t) => t !== "case-converter" && t !== "hebrew-calendar-generator")) {
          const url = `${es ? "/es" : ""}/${tool}/`;
          const { buttons, literals } = await page.evaluate(async (u) => {
            const text = await (await fetch(u)).text(), d = new DOMParser().parseFromString(text, "text/html");
            d.querySelectorAll("header, footer, .share-list, .share, .o-share").forEach((n) => n.remove());
            const main = d.querySelector("main") || d.body, said = (n) => n.textContent.replace(/\s+/g, " ").trim();
            const scripts = [...d.querySelectorAll("script:not([type])")].map((s) => s.textContent).join("\n");
            return { buttons: [...main.querySelectorAll("button, a[download], a.o-btn")].map(said).filter(Boolean),
              literals: [...scripts.matchAll(/(["'`])((?:Download|Descargar|Save|Guardar|Add|Añadir|Apply|Aplicar|Create|Crear|Crop|Recortar) [^"'`\n$]{2,60})\1/g)].map((m) => m[2]).filter((t) => !/[.:!?]$/.test(t)) };
          }, url);
          for (const t of [...buttons, ...literals]) { count++; const w = extraCapital(t); if (w) caps.push(`${url} "${t}"`); if (/& |\/Pie|\/Footer/.test(t) && /download|descargar/i.test(t)) old.push(`${url} "${t}"`); }
          if (NAMES[tool]) expect(buttons.includes(NAMES[tool][es ? 1 : 0]), `${url}: no button says "${NAMES[tool][es ? 1 : 0]}", only ${buttons.join(", ")}`);
        }
        expect(!caps.length, `capitals in the middle of a name: ${caps.join("; ")}`);
        expect(!old.length, `old names: ${old.join("; ")}`);
        return `${count} names in sentence case, ${Object.keys(NAMES).length} with their approved words; ` + mustFail("a name in title case", () => expect(!extraCapital("Download Cropped PDF"), "x"));
      },
    },
  ];
}
