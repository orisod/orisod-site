/**
 * Smoke cases for the approved 2.0 fixes of the PDF tools for pages, conversion and comparison.
 * scripts/test_vendor_smoke.js runs them with its other cases (--group fixes) and passes its own helpers in. Every
 * case name starts with "2.0 fix: ".
 */
const WIDTHS = [390, 1280];
const JSZIP = "/assets/vendor/jszip/3.10.1/jszip.min.js";
const MAMMOTH = "/assets/vendor/mammoth/1.12.1/mammoth.browser.min.js";
const HTML2CANVAS = "/assets/vendor/html2canvas/1.4.1/html2canvas.min.js";

// A Letter PDF written by hand: one list of text lines per page.
function textPdf(pages) {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const kids = pages.map((lines) => {
    const body = lines.map((t, i) => `BT /F1 14 Tf 72 ${700 - i * 24} Td (${t}) Tj ET`).join("\n");
    objs.push(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objs.length} 0 R >>`);
    return `${objs.length} 0 R`;
  });
  objs[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages.length} >>`;
  let out = "%PDF-1.4\n";
  const at = objs.map((o, i) => { const n = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return n; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  return Buffer.from(`${out}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, "latin1");
}
const pdfFile = (name, pages) => ({ name, mimeType: "application/pdf", buffer: textPdf(pages) });
const numbered = (n) => Array.from({ length: n }, (_, i) => [`Page ${i + 1}`]);

export function pagesFixCases({ expect, mustFail, savedFrom, PDFJS, PDFJS_WORKER, PDFLIB, JSPDF }) {
  const same = (got, want, what) => expect(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
  // Every check of a case is made, and the failure names each one that didn't hold.
  const together = () => {
    const bad = [];
    return { check(fn) { try { return fn(); } catch (e) { bad.push(e.message); return ""; } }, end() { expect(!bad.length, bad.join("; ")); } };
  };
  const active = (page) => page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 30000 });
  // The frame has finished growing to its content, so places can be read.
  const settled = (page) => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
  const noScroll = async (page, what) => {
    const size = page.viewportSize();
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over === 0, `${what}: ${over} px sideways at ${width} px`);
    }
    await page.setViewportSize(size);
  };
  // What a PDF shows, read from its pages drawn with PDF.js at 2 pixels per CSS pixel of a page `cssWidth` wide: for
  // each page, the height of each run of rows holding the ink asked for, and whether one touches the page's top or bottom.
  const scan = async (page, bytes, cssWidth, ink) => {
    if (!(await page.evaluate(() => typeof window.pdfjsLib === "object"))) await page.addScriptTag({ url: PDFJS });
    return page.evaluate(async ([b64, worker, width, kind]) => {
      pdfjsLib.GlobalWorkerOptions.workerSrc = worker;
      const INK = { dark: (r, g, b) => r + g + b < 240 ? 1 : 0, colour: (r, g, b) => r > 150 && g < 90 && b < 90 ? 1 : b > 150 && r < 90 && g < 90 ? 2 : 0 }[kind];
      const pdf = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), isEvalSupported: false }).promise;
      const out = [];
      for (let n = 1; n <= pdf.numPages; n++) {
        const p = await pdf.getPage(n), viewport = p.getViewport({ scale: (width * 2) / p.getViewport({ scale: 1 }).width });
        const c = document.createElement("canvas");
        c.width = Math.round(viewport.width); c.height = Math.floor(viewport.height);
        const ctx = c.getContext("2d", { willReadFrequently: true });
        await p.render({ canvasContext: ctx, viewport }).promise;
        const { data } = ctx.getImageData(0, 0, c.width, c.height);
        const runs = [];
        let last = 0, from = 0;
        for (let y = 0; y <= c.height; y++) {
          let now = 0;
          if (y < c.height) for (let x = 0; x < c.width && !now; x++) { const i = (y * c.width + x) * 4; now = INK(data[i], data[i + 1], data[i + 2]); }
          if (now !== last) { if (last) runs.push((y - from) / 2); from = y; last = now; if (now && y === 0) runs.edge = "top"; if (!now && y === c.height) runs.edge = "bottom"; }
        }
        out.push({ runs: [...runs], edge: runs.edge || "" });
      }
      return out;
    }, [Buffer.from(bytes).toString("base64"), PDFJS_WORKER, cssWidth, ink]);
  };
  const expectWhole = (pages, { count, height, perPage = 1 }, what) => {
    const all = pages.flatMap((p) => p.runs);
    expect(pages.length > 1, `${what}: only ${pages.length} page, so nothing could be cut`);
    // Coloured rows and pictures may fill a page to its edge: a cut one shows in the count and the heights.
    expect(height || pages.every((p) => !p.edge), `${what}: cut at the ${pages.find((p) => p.edge)?.edge} of page ${pages.findIndex((p) => p.edge) + 1}`);
    expect(all.length === count, `${what}: ${all.length} on the pages, not ${count} (by page: ${pages.map((p) => p.runs.length).join(", ")})`);
    if (height) expect(all.every((h) => Math.abs(h - height) <= 2), `${what}: heights ${[...new Set(all)].join(", ")}, not ${height}`);
    expect(pages.every((p) => p.runs.length % perPage === 0), `${what}: split between pages (by page: ${pages.map((p) => p.runs.length).join(", ")}, in groups of ${perPage})`);
    return `${what}: ${count} whole on ${pages.length} pages`;
  };
  const convert = async (page) => {
    await page.click("#convertBtn");
    const link = page.locator("#result a[download]");
    await link.waitFor({ timeout: 60000 });
    return (await savedFrom(page, () => link.click())).bytes;
  };

  const A1 = { en: (n) => `This PDF has ${n} pages. Enter page numbers from 1 to ${n}.`, es: (n) => `Este PDF tiene ${n} páginas. Escribe números de página del 1 al ${n}.` };
  const A1B = { en: "This PDF has only one page.", es: "Este PDF tiene una sola página." };

  // The space between two things, one under the other, at both widths.
  const gap = (page, above, below) => page.evaluate(([a, b]) => document.querySelector(b).getBoundingClientRect().top - document.querySelector(a).getBoundingClientRect().bottom, [above, below]);

  const sizeLineCase = (tool, slug, extra) => ({
    name: `2.0 fix: ${tool} (space around the size line)`,
    page: `/${slug}/`,
    vendor: [PDFJS, PDFJS_WORKER, PDFLIB],
    async run(page, lang) {
      const line = slug === "rotate-pdf" ? "#pageInfo" : "#sizeReadout";
      const out = [], t = together();
      await page.setInputFiles("#fileInput", pdfFile("three.pdf", numbered(3)));
      await active(page);
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await settled(page);
        const over = await gap(page, "#fileStatus", line), under = await gap(page, line, "#editor");
        t.check(() => expect(over >= 8 && under >= 12, `at ${width} px: ${over} px over the line and ${under} px under it`));
        out.push(`${width} px: ${over} over, ${under} under`);
        if (extra) out.push(await extra(page, lang, width, t));
      }
      t.end();
      await noScroll(page, tool);
      return out.join("; ");
    },
  });
  const downloadGapCase = (tool, slug) => ({
    name: `2.0 fix: ${tool} (space over the Download button)`,
    page: `/${slug}/`,
    vendor: [JSPDF],
    async run(page) {
      const jpg = await page.evaluate(() => { const c = document.createElement("canvas"); c.width = 300; c.height = 200; c.getContext("2d").fillRect(0, 0, 300, 200); return c.toDataURL("image/jpeg").split(",")[1]; });
      await page.setInputFiles("#fileInput", { name: "photo.jpg", mimeType: "image/jpeg", buffer: Buffer.from(jpg, "base64") });
      await page.locator("#convertBtn:not([disabled])").click();
      await page.locator("#result a[download]").waitFor({ timeout: 30000 });
      const out = [];
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        const space = await gap(page, "#result .result-card", "#result a[download]");
        expect(space >= 12 && space <= 24, `at ${width} px the Download button is ${space} px under the result card`);
        out.push(`${width} px: ${space}`);
      }
      await noScroll(page, tool);
      return `space over Download: ${out.join(", ")}`;
    },
  });

  return [
    {
      name: "2.0 fix: PDF to JPG (pages past the end)",
      page: "/pdf-to-jpg/",
      vendor: [PDFJS, PDFJS_WORKER],
      async run(page, lang) {
        await page.setInputFiles("#fileInput", pdfFile("three.pdf", numbered(3)));
        await page.click("#convertBtn");
        await page.locator("#selectionControls").waitFor({ state: "visible", timeout: 30000 });
        const apply = async (raw) => {
          await page.fill("#rangeInput", raw);
          await page.click("#applyRangeBtn");
          return page.evaluate(() => ({ error: document.getElementById("errorMsg").textContent, ticked: [...document.querySelectorAll("#resultsGrid .select-check")].flatMap((c, i) => (c.checked ? [i + 1] : [])) }));
        };
        for (const [raw, error, ticked] of [["9", A1[lang](3), []], ["2, 9", A1[lang](3), [2]], ["2-5", A1[lang](3), [2, 3]], ["0", A1[lang](3), []],
          ["1-3", "", [1, 2, 3]], ["x", lang === "es" ? "Número de página no válido: “x”" : "Invalid page number: “x”", []]])
          same(await apply(raw), { error, ticked }, `"${raw}"`);
        await apply("9");
        await noScroll(page, "with the message");
        return `9, 2-5 and 0 on a 3-page PDF say "${A1[lang](3)}" and tick only real pages`;
      },
    },
    {
      name: "2.0 fix: Delete PDF Pages (pages past the end, one page left)",
      page: "/delete-pdf-pages/",
      vendor: [PDFLIB],
      async run(page, lang) {
        const type = async (raw) => {
          await page.fill("#rangeField", raw);
          return page.evaluate(() => { const p = document.getElementById("rangePreview"); return { text: p.textContent, warn: p.classList.contains("warn"), save: !document.getElementById("saveBtn").disabled }; });
        };
        await page.setInputFiles("#fileInput", pdfFile("three.pdf", numbered(3)));
        await active(page);
        const t = together();
        const typed = async (raw, want, what) => { const got = await type(raw); t.check(() => same(got, want, what)); };
        for (const raw of ["9", "2, 9", "2-5", "0"]) await typed(raw, { text: A1[lang](3), warn: true, save: false }, `"${raw}"`);
        await noScroll(page, "with the message");
        await typed("1-2", { text: lang === "es" ? "Se eliminarán 2 de 3 páginas. Quedará 1 página." : "This will delete 2 of 3 pages. 1 page will remain.", warn: false, save: true }, "one page left");
        await typed("1", { text: lang === "es" ? "Se eliminarán 1 de 3 páginas. Quedarán 2 páginas." : "This will delete 1 of 3 pages. 2 pages will remain.", warn: false, save: true }, "two pages left");
        await page.click("#startOverBtn");
        await page.setInputFiles("#fileInput", pdfFile("one.pdf", numbered(1)));
        await active(page);
        await typed("2", { text: A1B[lang], warn: true, save: false }, "page 2 of a one-page PDF");
        t.end();
        return `pages past the end say "${A1[lang](3)}" or "${A1B[lang]}" and keep the button off; one page left reads right`;
      },
    },
    {
      name: "2.0 fix: PDF Page Organizer (move buttons)",
      page: "/pdf-page-organizer/",
      vendor: [PDFJS, PDFJS_WORKER, PDFLIB],
      async run(page, lang) {
        const P = lang === "es" ? "Página" : "Page";
        const names = (n) => lang === "es" ? [`Eliminar ${P} ${n}`, `Subir ${P} ${n}`, `Bajar ${P} ${n}`] : [`Remove ${P} ${n}`, `Move ${P} ${n} up`, `Move ${P} ${n} down`];
        const state = () => page.evaluate(() => ({
          order: [...document.querySelectorAll("#pagesGrid .page-card")].map((c) => +c.dataset.originalIndex + 1).join(),
          off: [...document.querySelectorAll("#pagesGrid .page-card button")].filter((b) => b.disabled).map((b) => b.getAttribute("aria-label")).join(),
          focus: document.activeElement.getAttribute("aria-label"), result: document.getElementById("result").children.length }));
        await page.setInputFiles("#fileInput", pdfFile("four.pdf", numbered(4)));
        await page.locator("#saveBtn:not([disabled])").waitFor({ timeout: 30000 });
        for (const n of [1, 2, 3, 4]) for (const name of names(n)) expect(await page.getByRole("button", { name, exact: true }).count() === 1, `no button named "${name}"`);
        const sizes = [];
        for (const width of [320, ...WIDTHS]) {
          await page.setViewportSize({ width, height: 900 });
          const small = await page.evaluate(() => [...document.querySelectorAll("#pagesGrid .page-card")].flatMap((c) => {
            const card = c.getBoundingClientRect();
            return [...c.querySelectorAll("button")].map((b) => b.getBoundingClientRect())
              .filter((r) => r.width < 32 || r.height < 32 || r.left < card.left || r.right > card.right || r.bottom > card.bottom).map((r) => `${r.width}x${r.height}`);
          }));
          expect(!small.length, `at ${width} px, buttons under 32 px or outside their card: ${small.join(", ")}`);
          sizes.push(width);
        }
        // By touch or mouse, then by keyboard: focus goes with the page.
        const button = (n, i) => page.getByRole("button", { name: names(n)[i], exact: true });
        await button(2, 2).click();
        same(await state(), { order: "1,3,2,4", off: [names(1)[1], names(4)[2]].join(), focus: names(2)[2], result: 0 }, "page 2 moved later");
        await page.keyboard.press("Enter");
        same(await state(), { order: "1,3,4,2", off: [names(1)[1], names(2)[2]].join(), focus: names(2)[1], result: 0 }, "and again with Enter, to the end");
        await page.click("#saveBtn");
        await page.locator("#result a[download]").waitFor({ timeout: 30000 });
        const first = await savedFrom(page, () => page.click("#result a[download]"));
        await button(3, 1).press("Space");
        same(await state(), { order: "3,1,4,2", off: [names(3)[1], names(2)[2]].join(), focus: names(3)[2], result: 0 }, "page 3 moved to the start with Space (the saved copy goes)");
        await page.click("#saveBtn");
        await page.locator("#result a[download]").waitFor({ timeout: 30000 });
        const second = await savedFrom(page, () => page.click("#result a[download]"));
        const order = (bytes) => page.evaluate(async (b64) => {
          const pdf = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), isEvalSupported: false }).promise, out = [];
          for (let n = 1; n <= pdf.numPages; n++) out.push((await (await pdf.getPage(n)).getTextContent()).items.map((i) => i.str).join("").replace("Page ", ""));
          return out.join();
        }, bytes.toString("base64"));
        same([await order(first.bytes), await order(second.bytes)], ["1,3,4,2", "3,1,4,2"], "the saved PDFs hold pages");
        await button(3, 0).click();
        same(await state(), { order: "1,4,2", off: [names(1)[1], names(2)[2]].join(), focus: names(1)[0], result: 0 }, "the first page removed");
        await noScroll(page, "with the pages");
        return `pages moved by click, Enter and Space with focus kept, saved as 1,3,4,2 and 3,1,4,2; buttons of 32 px or more inside their cards at ${sizes.join(", ")} px`;
      },
    },
    sizeLineCase("Rotate PDF", "rotate-pdf", async (page, lang, width, t) => {
      const field = await page.evaluate(() => {
        const f = document.getElementById("pagesInput"), s = getComputedStyle(f), ctx = document.createElement("canvas").getContext("2d");
        ctx.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
        return { needs: Math.ceil(ctx.measureText(f.placeholder).width), has: f.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) };
      });
      t.check(() => expect(field.has >= field.needs, `at ${width} px the placeholder needs ${field.needs} px and has ${field.has}`));
      return `the placeholder (${field.needs} px) fits in ${field.has}`;
    }),
    sizeLineCase("Crop PDF Pages", "crop-pdf-pages"),
    sizeLineCase("Resize PDF Pages", "resize-pdf-pages", async (page, lang, width, t) => {
      const line = await page.textContent("#sizeReadout"), want = lang === "es" ? "(Carta)" : "(Letter)";
      t.check(() => expect(line.includes(want), `the size line says "${line}", without ${want}`));
      return `"${line}"`;
    }),
    {
      name: "2.0 fix: Compress PDF (the quality label)",
      page: "/compress-pdf/",
      vendor: [PDFLIB],
      async run(page, lang) {
        const word = lang === "es" ? "Calidad" : "Quality";
        await page.setInputFiles("#fileInput", pdfFile("three.pdf", numbered(3)));
        await active(page);
        await page.locator('input[name="compressMode"][value="strong"]').check();
        const label = () => page.evaluate(() => document.querySelector('label[for="quality"]').textContent.trim());
        same(await label(), `${word}: 60`, "the slider's label");
        await page.locator("#quality").fill("85");
        same(await label(), `${word}: 85`, "the slider's label at 85");
        await noScroll(page, "with the slider");
        return `"${await label()}"`;
      },
    },
    {
      name: "2.0 fix: Word to PDF (page breaks cut nothing)",
      page: "/word-to-pdf/",
      vendor: [MAMMOTH, HTML2CANVAS, JSPDF],
      async run(page) {
        await page.addScriptTag({ url: JSZIP });
        const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
        const para = (t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
        const docx = async (body, pictures = false) => Buffer.from(await page.evaluate(async ([xml, withPicture]) => {
          const zip = new JSZip(), head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
          const types = "http://schemas.openxmlformats.org/package/2006/content-types", rels = "http://schemas.openxmlformats.org/package/2006/relationships", office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
          zip.file("[Content_Types].xml", `${head}<Types xmlns="${types}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
          zip.file("_rels/.rels", `${head}<Relationships xmlns="${rels}"><Relationship Id="r1" Type="${office}/officeDocument" Target="word/document.xml"/></Relationships>`);
          if (withPicture) {
            const c = document.createElement("canvas"); c.width = 400; c.height = 330;
            const ctx = c.getContext("2d"); ctx.fillStyle = "#cc0000"; ctx.fillRect(0, 0, 400, 330);
            zip.file("word/media/p.png", c.toDataURL().split(",")[1], { base64: true });
            zip.file("word/_rels/document.xml.rels", `${head}<Relationships xmlns="${rels}"><Relationship Id="p1" Type="${office}/image" Target="media/p.png"/></Relationships>`);
          }
          zip.file("word/document.xml", head + xml);
          return zip.generateAsync({ type: "base64" });
        }, [`<w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}</w:body></w:document>`, pictures]), "base64");
        const picture = '<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="p"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="p1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
        const cell = (lines) => `<w:tc>${lines.map(para).join("")}</w:tc>`;
        const files = {
          lines: await docx(Array.from({ length: 24 }, (_, i) => `<w:p><w:r>${Array.from({ length: 5 }, (_, j) => `<w:t>Spring ${i + 1}.${j + 1}</w:t>`).join("<w:br/>")}</w:r></w:p>`).join("")),
          rows: await docx(`<w:tbl>${Array.from({ length: 18 }, (_, i) => `<w:tr>${cell([`Joy ${i + 1}`, "Jug", "Jig", "Jag"])}${cell(["Jog"])}</w:tr>`).join("")}</w:tbl>`),
          pictures: await docx(Array.from({ length: 6 }, () => picture).join(""), true),
        };
        const out = [], t = together();
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 });
          const made = {};
          for (const name of Object.keys(files)) {
            await page.setInputFiles("#fileInput", { name: `${name}.docx`, mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: files[name] });
            await active(page);
            made[name] = await scan(page, await convert(page), 700, name === "pictures" ? "colour" : "dark");
          }
          out.push(t.check(() => expectWhole(made.lines, { count: 120 }, `lines at ${width} px`)),
            // Five lines a row: the other cell's one line sits between the second and the third.
            t.check(() => expectWhole(made.rows, { count: 90, perPage: 5 }, `lines of table rows, 5 a row, at ${width} px`)),
            t.check(() => expectWhole(made.pictures, { count: 6, height: 330 }, `pictures at ${width} px`)));
        }
        t.end();
        return out.join("; ");
      },
    },
    {
      name: "2.0 fix: HTML to PDF (page breaks, and the same PDF on a phone)",
      page: "/html-to-pdf/",
      vendor: [HTML2CANVAS, JSPDF],
      async run(page) {
        const green = (c, h) => `<img width="300" height="${h}" style="display:block;margin:0 0 37px" src="data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="${h}"><rect width="300" height="${h}" fill="${c}"/></svg>`)}">`;
        const files = {
          // Text that wraps: the number of lines depends on the width it's laid out at.
          lines: [`<body style="margin:0">${Array.from({ length: 30 }, (_, i) => `<p style="font:17px/26px Arial;margin:0 0 11px">${`Spring ${i} jogging by. `.repeat(14)}</p>`).join("")}</body>`, "dark"],
          tight: [`<body style="margin:0;font:20px/20px Arial">${Array.from({ length: 130 }, (_, i) => `<div>Hxo ${i}</div>`).join("")}</body>`, "dark", { count: 130 }],
          rows: [`<body style="margin:0"><table style="border-collapse:collapse;width:100%">${Array.from({ length: 40 }, (_, i) => `<tr style="height:67px;background:${i % 2 ? "#dd0000" : "#0000dd"}"><td style="padding:0">&nbsp;</td></tr>`).join("")}</table></body>`, "colour", { count: 40, height: 67 }],
          pictures: [`<body style="margin:0">${Array.from({ length: 8 }, (_, i) => green(i % 2 ? "#dd0000" : "#0000dd", 290)).join("")}</body>`, "colour", { count: 8, height: 290 }],
          // More pages than one drawing holds, so it's drawn in parts.
          long: [`<body style="margin:0;font:18px/25px Arial">${Array.from({ length: 430 }, (_, i) => `<div>Hxo ${i}</div>`).join("")}</body>`, "dark", { count: 430 }],
          // Taller than a page: it has to be cut, and nothing is lost.
          tall: [`<body style="margin:0">${green("#dd0000", 2600)}</body>`, "colour"],
        };
        const made = {}, out = [], t = together();
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 });
          made[width] = {};
          for (const [name, [html, ink]] of Object.entries(files)) {
            await page.fill("#htmlInput", html);
            await page.waitForFunction((n) => (document.getElementById("previewFrame").contentDocument.body?.childElementCount || 0) > 0 && document.getElementById("previewFrame").srcdoc.length === n, html.length, { timeout: 10000 });
            made[width][name] = await scan(page, await convert(page), 794, ink);
          }
          const { lines, tall } = made[width];
          const total = lines.reduce((n, p) => n + p.runs.length, 0);
          out.push(t.check(() => expectWhole(lines, { count: total - (total % 30) }, `wrapped lines at ${width} px`)));
          for (const name of ["tight", "rows", "pictures", "long"]) out.push(t.check(() => expectWhole(made[width][name], files[name][2], `${name} at ${width} px`)));
          const red = tall.reduce((n, p) => n + p.runs.reduce((a, b) => a + b, 0), 0);
          t.check(() => expect(tall.length === 3 && Math.abs(red - 2600) <= 4, `a picture of 2600 px: ${red} px of it on ${tall.length} pages`));
        }
        const gist = (m) => Object.entries(m).map(([k, pages]) => `${k}: ${pages.map((p) => p.runs.length).join("/")}`).join("; ");
        t.check(() => same(gist(made[390]), gist(made[1280]), "a phone's PDF against a desktop's"));
        t.end();
        expect(await page.locator("body > iframe").count() === 0, "the page laid out on paper was left behind");
        await noScroll(page, "with the result");
        return `${out.join("; ")}; the same at both widths (${gist(made[390])})`;
      },
    },
    {
      name: "2.0 fix: HTML to PDF (nothing to convert)",
      page: "/html-to-pdf/",
      vendor: [],
      async run(page, lang) {
        const want = lang === "es" ? "Añade código HTML antes de convertir." : "Add some HTML before converting.";
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 });
          for (const empty of ["", "  \n "]) {
            await page.fill("#htmlInput", empty);
            await page.click("#convertBtn");
            await page.waitForFunction(() => !document.getElementById("convertBtn").disabled && (document.getElementById("errorMsg").textContent || document.getElementById("result").children.length), null, { timeout: 30000 });
            same(await page.evaluate(() => ({ error: document.getElementById("errorMsg").textContent, result: document.getElementById("result").children.length, focus: document.activeElement.id })),
              { error: want, result: 0, focus: "htmlInput" }, `Convert with ${JSON.stringify(empty)} at ${width} px`);
            expect(await page.evaluate(() => { const r = document.getElementById("errorMsg").getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), `at ${width} px the message is out of sight`);
          }
        }
        await noScroll(page, "with the message");
        return `"${want}", in sight, with focus in the box`;
      },
    },
    {
      name: "2.0 fix: Compare PDFs (ignore whitespace)",
      page: "/compare-pdfs/",
      vendor: [PDFJS, PDFJS_WORKER],
      async run(page, lang) {
        const es = lang === "es";
        await page.setInputFiles("#fileInputA", pdfFile("a.pdf", [["Total 500 USD", "Only in A", "Same line"]]));
        await page.setInputFiles("#fileInputB", pdfFile("b.pdf", [["Total 500USD", "Same line", "Only in B"]]));
        await active(page);
        const read = async () => {
          await page.waitForFunction(() => !document.getElementById("compareBtn").disabled && document.querySelectorAll("#diffLines .diff-line").length > 0, null, { timeout: 30000 });
          return page.evaluate(() => ({ summary: document.getElementById("diffSummary").textContent, lines: [...document.querySelectorAll("#diffLines .diff-line:not(.page-marker)")].map((l) => l.textContent.trim()) }));
        };
        await page.click("#compareBtn");
        const strict = await read();
        same(strict.summary, es ? "+2 añadidas · −2 eliminadas" : "+2 added · −2 removed", "the spaces count when the box isn't ticked");
        await page.check("#ignoreWsCheckbox");
        same(await read(), { summary: es ? "+1 añadida · −1 eliminada" : "+1 added · −1 removed", lines: ["Total 500 USD", "- Only in A", "Same line", "+ Only in B"] }, "with the box ticked");
        await noScroll(page, "with the comparison");
        return `"500 USD" and "500USD" match only when whitespace is ignored; "${(await read()).summary}"`;
      },
    },
    downloadGapCase("JPG to PDF", "jpg-to-pdf"),
    downloadGapCase("Image to PDF", "image-to-pdf"),
    {
      name: "2.0 fix: Alternate & Mix Pages (the extra pages notice)",
      page: "/alternate-mix-pages/",
      vendor: [PDFJS, PDFJS_WORKER],
      async run(page, lang) {
        const es = lang === "es", out = [];
        for (const [a, b, want] of [
          [4, 2, es ? "2 páginas extra del Archivo A se añadirán al final." : "2 extra pages from File A"],
          [2, 3, es ? "1 página extra del Archivo B se añadirá al final." : "1 extra page from File B"]]) {
          await page.setInputFiles("#fileInputA", pdfFile("a.pdf", numbered(a)));
          await page.setInputFiles("#fileInputB", pdfFile("b.pdf", numbered(b)));
          await active(page);
          const note = await page.textContent("#warnNote");
          expect(note.includes(want) && !note.includes("de el "), `${a} and ${b} pages: "${note}"`);
          out.push(note);
          await noScroll(page, "with the notice");
          await page.click("#startOverBtn");
        }
        return out.join(" / ");
      },
    },
  ];
}
