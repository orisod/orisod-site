/**
 * Smoke cases for the approved 2.0 fixes of the image tools, Collage Maker, calendar, handwriting worksheets and Excel to PDF.
 * scripts/test_vendor_smoke.js runs them with its other cases (--group fixes) and passes its own helpers in. Every
 * case name starts with "2.0 fix: ".
 */
import { openGeo, setUpGeo } from "./page_geometry_cases.js";

const r1 = (v) => Math.round(v * 10) / 10;
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// A picture of one colour (or what `draw`, the text of a function (ctx, w, h), paints) as a file.
async function picture(page, { w, h, type = "image/png", color = "#336699", draw = null }) {
  return Buffer.from(await page.evaluate(async ({ w, h, type, color, draw }) => {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d");
    ctx.fillStyle = color; ctx.fillRect(0, 0, w, h);
    if (draw) new Function(`return (${draw})`)()(ctx, w, h);
    return c.toDataURL(type, 0.95).split(",")[1];
  }, { w, h, type, color, draw: draw && draw.toString() }), "base64");
}
// An EXIF block (TIFF, little-endian) with a camera name and a place: 40.5 N, 73.75 W.
function exifTiff(make = "TestCam") {
  const b = Buffer.alloc(200);
  b.write("II", 0); b.writeUInt16LE(42, 2); b.writeUInt32LE(8, 4);
  const entry = (at, tag, type, count, value) => { b.writeUInt16LE(tag, at); b.writeUInt16LE(type, at + 2); b.writeUInt32LE(count, at + 4); if (Buffer.isBuffer(value)) value.copy(b, at + 8); else b.writeUInt32LE(value, at + 8); };
  b.writeUInt16LE(2, 8);
  entry(10, 0x010f, 2, make.length + 1, 40);
  entry(22, 0x8825, 4, 1, 60);
  b.write(make, 40, "latin1");
  b.writeUInt16LE(4, 60);
  entry(62, 1, 2, 2, Buffer.from("N\0"));
  entry(74, 2, 5, 3, 120);
  entry(86, 3, 2, 2, Buffer.from("W\0"));
  entry(98, 4, 5, 3, 150);
  [[40, 1], [30, 1], [0, 1]].forEach(([n, d], i) => { b.writeUInt32LE(n, 120 + i * 8); b.writeUInt32LE(d, 124 + i * 8); });
  [[73, 1], [45, 1], [0, 1]].forEach(([n, d], i) => { b.writeUInt32LE(n, 150 + i * 8); b.writeUInt32LE(d, 154 + i * 8); });
  return b;
}
function crc32(buf) {
  let c = ~0;
  for (const byte of buf) { c ^= byte; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); }
  return ~c >>> 0;
}
// The same picture with that block: after IHDR in a PNG, as an EXIF chunk (with the header it needs) in a WEBP, in APP1 in a JPG.
function withExif(file, type, tiff) {
  const u32 = (n, le) => { const b = Buffer.alloc(4); if (le) b.writeUInt32LE(n); else b.writeUInt32BE(n); return b; };
  if (type === "png") {
    const body = Buffer.concat([Buffer.from("eXIf"), tiff]);
    return Buffer.concat([file.subarray(0, 33), u32(tiff.length), body, u32(crc32(body)), file.subarray(33)]);
  }
  if (type === "webp") {
    const chunk = Buffer.concat([Buffer.from("EXIF"), u32(tiff.length, true), tiff, Buffer.alloc(tiff.length & 1)]);
    let chunks = file.subarray(12);
    if (chunks.toString("latin1", 0, 4) !== "VP8X") {
      const w = chunks.readUInt16LE(14) & 0x3fff, h = chunks.readUInt16LE(16) & 0x3fff;
      const x = Buffer.alloc(18);
      x.write("VP8X"); x.writeUInt32LE(10, 4); x.writeUIntLE(w - 1, 12, 3); x.writeUIntLE(h - 1, 15, 3);
      chunks = Buffer.concat([x, chunks]);
    }
    chunks = Buffer.from(chunks);
    chunks[8] |= 8;
    const all = Buffer.concat([Buffer.from("WEBP"), chunks, chunk]);
    return Buffer.concat([Buffer.from("RIFF"), u32(all.length, true), all]);
  }
  const len = Buffer.alloc(2);
  len.writeUInt16BE(tiff.length + 8);
  return Buffer.concat([file.subarray(0, 2), Buffer.from([0xff, 0xe1]), len, Buffer.from("Exif\0\0"), tiff, file.subarray(2)]);
}
const MIME = { png: "image/png", webp: "image/webp", jpg: "image/jpeg" };
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const LONG = "a-very-long-file-name-without-any-space-that-has-to-wrap-inside-its-own-card-".repeat(2) + "end";

export function imageFixCases({ expect, mustFail, savedFrom, PDFJS, PDFJS_WORKER, PDFLIB, JSPDF }) {
  const noScroll = async (page, what, widths = [320, 360, 390]) => {
    const was = page.viewportSize();
    for (const width of widths) {
      await page.setViewportSize({ width, height: 844 });
      const over = await sideways(page);
      expect(over <= 0, `${what} at ${width} px: the page scrolls ${over} px sideways`);
    }
    await page.setViewportSize(was);
  };
  const atWidths = async (page, widths, run) => {
    const out = [];
    for (const width of widths) { await page.setViewportSize({ width, height: 844 }); out.push(await run(width)); }
    return out;
  };
  const loaded = (page) => page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 15000 });
  const idle = (page) => page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "idle", null, { timeout: 15000 });
  const load = async (page, file) => { await page.setInputFiles("#fileInput", file); await loaded(page); };
  const box = (page, selector) => page.locator(selector).first().evaluate((e) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, r: b.right, b: b.bottom }; });
  // A download's pixels, read back in the page by `read`, a function (image data, w, h).
  const readImage = (page, bytes, read) => page.evaluate(async ({ b64, read }) => {
    const bmp = await createImageBitmap(await (await fetch("data:image/png;base64," + b64)).blob());
    const c = document.createElement("canvas");
    c.width = bmp.width; c.height = bmp.height;
    const ctx = c.getContext("2d");
    ctx.drawImage(bmp, 0, 0);
    return new Function(`return (${read})`)()(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
  }, { b64: bytes.toString("base64"), read: read.toString() });

  const converters = ["webp-to-png", "avif-to-jpg-png", "bmp-to-jpg-png"].map((slug) => ({
    name: `2.0 fix: ${slug} (a Download button, and long names wrap)`,
    page: `/${slug}/`,
    vendor: [],
    async run(page) {
      const buffer = await picture(page, { w: 300, h: 200, type: MIME.webp }); // the AVIF and BMP tools take any picture the browser opens
      const ext = slug.split("-")[0], mime = { avif: "image/avif", bmp: "image/bmp" }[ext] || MIME[ext];
      await load(page, { name: `${LONG}.${ext}`, mimeType: mime, buffer });
      await page.click("#convertBtn");
      const link = page.locator("#results a[download]");
      await link.waitFor({ timeout: 15000 });
      const look = await atWidths(page, [320, 390, 1280], async (width) => {
        const a = await box(page, "#results a[download]");
        const card = await box(page, "#results > *");
        const inside = await page.$$eval("#results > *, #results > * *", (els) => { const c = els[0].getBoundingClientRect(); return els.every((e) => e.getBoundingClientRect().right <= c.right + 0.5 && e.scrollWidth <= e.clientWidth + 1 || !e.clientWidth); });
        expect(a.h >= 44 && a.w >= 80, `at ${width} px the download is ${r1(a.w)} x ${r1(a.h)} px`);
        expect(await link.getAttribute("class") === "o-btn o-btn-secondary", `the download isn't the family's button (${await link.getAttribute("class")})`);
        expect(inside && a.r <= card.r, `at ${width} px something sticks out of the card`);
        return `${r1(a.w)} x ${r1(a.h)}`;
      });
      await noScroll(page, "with a long name");
      const saved = await savedFrom(page, () => link.click());
      expect(saved.bytes.length > 100, "the download is empty");
      return `a ${look.join(", ")} px button at 320, 390 and 1280 px; a ${LONG.length}-letter name stays in its card`;
    },
  }));

  return [
    ...converters,
    {
      name: "2.0 fix: exif-remover (the button saves the clean photo, a smaller preview)",
      page: "/exif-remover/",
      vendor: [],
      async run(page, lang) {
        const jpg = withExif(await picture(page, { w: 1500, h: 2000, type: "image/jpeg" }), "jpg", exifTiff());
        const heights = await atWidths(page, [390, 1280], async (width) => {
          await page.setInputFiles("#fileInput", { name: "trip.jpg", mimeType: "image/jpeg", buffer: jpg });
          await page.locator("#removeBtn:not([disabled])").waitFor({ timeout: 10000 });
          const direct = page.waitForEvent("download", { timeout: 5000 }).catch(() => null);
          await page.click("#removeBtn");
          const link = page.locator("#result a[download]");
          await link.waitFor({ timeout: 10000 });
          const d = await direct;
          expect(d, `at ${width} px the button saved nothing by itself`);
          const byLink = await savedFrom(page, () => link.click());
          const word = lang === "es" ? "sin-exif" : "no-exif";
          expect(d.suggestedFilename() === `trip-${word}-orisod.jpg` && byLink.name === d.suggestedFilename(), `the button saved ${d.suggestedFilename()}, the link ${byLink.name}`);
          expect(byLink.bytes.indexOf("TestCam") < 0 && byLink.bytes[0] === 0xff, "the clean copy still has the camera's name");
          const img = await box(page, "#result img");
          expect(img.h <= 250 && img.h > 100 && near(img.w / img.h, 0.75, 0.02), `at ${width} px the preview is ${r1(img.w)} x ${r1(img.h)} px`);
          return r1(img.h);
        });
        await noScroll(page, "with the clean photo");
        return `the button saves the same file as the link under the ${heights.join(" and ")} px preview`;
      },
    },
    {
      name: "2.0 fix: exif-remover (metadata of a PNG and a WEBP)",
      page: "/exif-remover/",
      vendor: [],
      async run(page) {
        for (const type of ["png", "webp", "jpg"]) {
          const plain = await picture(page, { w: 300, h: 200, type: MIME[type] });
          for (const prefix of type === "jpg" ? [false] : [false, true]) {
            const tiff = prefix ? Buffer.concat([Buffer.from("Exif\0\0"), exifTiff()]) : exifTiff();
            await page.setInputFiles("#fileInput", { name: `place.${type}`, mimeType: MIME[type], buffer: withExif(plain, type, tiff) });
            await page.locator("#removeBtn:not([disabled])").waitFor({ timeout: 10000 });
            const shown = await page.$$eval("#metadataList li.found", (els) => els.map((e) => e.textContent));
            expect(shown.some((t) => t.includes("TestCam")) && shown.some((t) => t.includes("40.50000, -73.75000")), `a ${type.toUpperCase()} with GPS shows ${JSON.stringify(shown)}`);
          }
          await page.click("#removeBtn");
          const link = page.locator("#result a[download]");
          await link.waitFor({ timeout: 10000 });
          const clean = await page.evaluate(async (u) => Array.from(new Uint8Array(await (await fetch(u)).arrayBuffer()), (b) => String.fromCharCode(b)).join(""), await link.getAttribute("href"));
          expect(!clean.includes("TestCam"), `the clean ${type} still has the camera's name`);
          await page.setInputFiles("#fileInput", { name: `plain.${type}`, mimeType: MIME[type], buffer: plain });
          await page.locator("#removeBtn:not([disabled])").waitFor({ timeout: 10000 });
          expect(await page.locator("#metadataList li.none").count() === 1, `a ${type} without metadata doesn't say so`);
          // Cut off in the middle of its metadata: read without an error (the browser may refuse the picture itself).
          const cut = await page.evaluate((b) => { try { parseExif(new Uint8Array(b).buffer); return true; } catch (e) { return e instanceof RangeError; } }, [...withExif(plain, type, exifTiff()).subarray(0, 60)]);
          expect(cut, `a cut-off ${type} broke the reader`);
        }
        return "a PNG, a WEBP and a JPG show the camera and 40.50000, -73.75000; the clean copies don't have it; plain ones say so";
      },
    },
    {
      name: "2.0 fix: color-picker-from-image (bigger Copy buttons)",
      page: "/color-picker-from-image/",
      vendor: [],
      async run(page) {
        await load(page, { name: "white.png", mimeType: "image/png", buffer: await picture(page, { w: 300, h: 200, color: "#ffffff" }) });
        await page.click("#imgCanvas");
        await page.locator("[data-copy=hex]").waitFor();
        const sizes = await atWidths(page, [390, 1280], async (width) => {
          const a = await box(page, "[data-copy=hex]"), b = await box(page, "[data-copy=rgb]");
          expect(a.h >= 40 && b.h >= 40 && a.w >= 60, `at ${width} px the Copy buttons are ${r1(a.w)} x ${r1(a.h)} px`);
          expect(b.y >= a.b + 4, `at ${width} px the Copy buttons are ${r1(b.y - a.b)} px apart`);
          return `${r1(a.w)} x ${r1(a.h)}`;
        });
        await noScroll(page, "with a colour picked");
        return `Copy is ${sizes.join(" and ")} px at 390 and 1280 px`;
      },
    },
    {
      name: "2.0 fix: image-metadata-viewer (a taller map link)",
      page: "/image-metadata-viewer/",
      vendor: [],
      async run(page) {
        await load(page, { name: "place.jpg", mimeType: "image/jpeg", buffer: withExif(await picture(page, { w: 300, h: 200, type: "image/jpeg" }), "jpg", exifTiff()) });
        const sizes = await atWidths(page, [390, 1280], async (width) => {
          const a = await box(page, 'a[href^="https://www.google.com/maps"]');
          expect(a.h >= 44, `at ${width} px the map link is ${r1(a.h)} px tall`);
          return r1(a.h);
        });
        await noScroll(page, "with a place");
        return `the map link is ${sizes.join(" and ")} px tall at 390 and 1280 px`;
      },
    },
    {
      name: "2.0 fix: social-media-crop (sizes in two columns on phones)",
      page: "/social-media-crop/",
      vendor: [],
      async run(page) {
        const columns = () => page.$$eval(".preset-btn", (els) => new Set(els.map((e) => Math.round(e.getBoundingClientRect().left))).size);
        for (const width of [320, 360, 390]) {
          await page.setViewportSize({ width, height: 844 });
          const n = await columns();
          expect(n === 2, `at ${width} px the sizes are in ${n} column(s)`);
          expect(await page.$$eval(".preset-btn", (els) => els.every((e) => e.scrollWidth <= e.clientWidth + 1)), `at ${width} px a name is wider than its button`);
        }
        await noScroll(page, "with the sizes");
        await page.setViewportSize({ width: 1280, height: 844 });
        const wide = await columns();
        expect(wide > 2, `at 1280 px the sizes are in ${wide} columns`);
        return `2 columns at 320, 360 and 390 px, ${wide} at 1280 px`;
      },
    },
    ...[["watermark-adder", "#sizeSlider", "#opacitySlider"], ["add-border-to-image", "#widthSlider", "#radiusSlider"]].map(([slug, main, other]) => ({
      name: `2.0 fix: ${slug} (the same setting looks the same on small and large photos)`,
      page: `/${slug}/`,
      vendor: [],
      async run(page) {
        const border = slug === "add-border-to-image";
        // What the setting drew, as a share of the picture's longer side.
        const share = async (w, h, setting) => {
          await load(page, { name: `p${w}.png`, mimeType: "image/png", buffer: await picture(page, { w, h, color: "#000000" }) });
          await page.waitForFunction((n) => document.getElementById("fileStatus").textContent.includes(n), `p${w}.png`);
          await page.locator(main).fill(String(setting));
          if (!border) { await page.locator("#textInput").fill("HHHH"); await page.locator(other).fill("100"); }
          const saved = await savedFrom(page, () => page.click("#downloadBtn"));
          const lit = await readImage(page, saved.bytes, (d, w, h) => { let top = h, bottom = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4] > 128) { top = Math.min(top, y); bottom = Math.max(bottom, y); break; } return { w, h, ink: bottom - top + 1 }; });
          return border ? (lit.w - w) / 2 / Math.max(w, h) : lit.ink / Math.max(w, h);
        };
        const small = await share(600, 400, 60), large = await share(3000, 2000, 60), tall = await share(1000, 1500, 60);
        for (const [what, v] of [["600 x 400", small], ["3000 x 2000", large], ["1000 x 1500", tall]])
          expect(near(v, large, 0.003), `at 60, ${what} gets ${r1(v * 100)}% of its longer side and 3000 x 2000 gets ${r1(large * 100)}%`);
        if (border) expect(near(large, 0.06, 0.001), `a width of 60 is ${r1(large * 1000)} thousandths of the longer side`);
        if (border) {
          // The corner radius too: where the top edge starts, as a share of the longer side.
          const corner = async (w, h) => {
            await load(page, { name: `r${w}.png`, mimeType: "image/png", buffer: await picture(page, { w, h, color: "#000000" }) });
            await page.waitForFunction((n) => document.getElementById("fileStatus").textContent.includes(n), `r${w}.png`);
            await page.locator(main).fill("0");
            await page.locator(other).fill("50");
            const saved = await savedFrom(page, () => page.click("#downloadBtn"));
            return (await readImage(page, saved.bytes, (d, w) => { let x = 0; while (x < w && d[x * 4 + 3] < 128) x++; return x; })) / Math.max(w, h);
          };
          const a = await corner(600, 400), b = await corner(3000, 2000);
          expect(b > 0.02 && near(a, b, 0.01), `a radius of 50 rounds ${r1(a * 100)}% of 600 x 400 and ${r1(b * 100)}% of 3000 x 2000`);
          await page.locator(other).fill("0");
        }
        // The unit stays next to its number, and the number next to its slider.
        for (const width of [320, 360, 390, 1280]) {
          await page.setViewportSize({ width, height: 844 });
          for (const s of [main, other]) {
            await page.locator(s).evaluate((e) => { e.value = e.max; e.dispatchEvent(new Event("input", { bubbles: true })); });
            const at = await page.evaluate((s) => {
              const slider = document.querySelector(s), number = document.getElementById(s.slice(1).replace("Slider", "Value"));
              let unit = number.nextSibling || number.parentNode.nextSibling;
              const r = document.createRange();
              r.selectNodeContents(unit);
              const u = [...r.getClientRects()].find((b) => b.width > 0), n = number.getBoundingClientRect(), t = slider.getBoundingClientRect();
              return { unit: unit.textContent.trim(), gap: u.left - n.right, rows: Math.max(Math.abs(u.top - n.top), Math.abs((t.top + t.bottom) / 2 - (n.top + n.bottom) / 2)), slider: t.width };
            }, s);
            expect(at.rows < 6 && at.gap >= -1 && at.gap < 6, `at ${width} px "${at.unit}" of ${s} isn't next to its number (${JSON.stringify(at)})`);
            expect(at.slider >= 80, `at ${width} px ${s} is ${r1(at.slider)} px wide`);
          }
        }
        await noScroll(page, "with a picture");
        return `60 gives ${r1(small * 100)}%, ${r1(large * 100)}% and ${r1(tall * 100)}% of the longer side on 600 x 400, 3000 x 2000 and 1000 x 1500; the units stay with their numbers at 320 to 1280 px`;
      },
    })),
    {
      name: "2.0 fix: collage-maker (the download's corners as in the preview)",
      page: "/collage-maker/",
      vendor: [],
      async run(page) {
        const photo = async (name, color) => ({ name, mimeType: "image/png", buffer: await picture(page, { w: 600, h: 400, color }) });
        await page.setInputFiles("#fileInput", [await photo("a.png", "#ff0000"), await photo("b.png", "#ff0000"), await photo("c.png", "#ff0000")]);
        await page.locator("#workspace.active .collage-cell img").nth(2).waitFor({ timeout: 15000 });
        const rows = [];
        for (const [width, aspect, radius, res] of [[1280, "square", 12, "1080"], [1280, "square", 12, "3000"], [390, "story", 8, "1600"], [1280, "a4", 5, "2400"]]) {
          await page.setViewportSize({ width, height: 844 });
          await page.click(`.aspect-btn[data-aspect=${aspect}]`);
          await page.locator("#radiusSlider").fill(String(radius));
          await page.selectOption("#resSelect", res);
          const cells = await page.$$eval(".collage-cell", (els) => els.map((e) => { const W = e.parentElement.clientWidth; return { x: parseFloat(e.style.left) / W, y: parseFloat(e.style.top) / W, r: Math.min(parseFloat(getComputedStyle(e).borderTopLeftRadius), parseFloat(e.style.width) / 2, parseFloat(e.style.height) / 2) / W }; }));
          const saved = await savedFrom(page, () => page.click("#downloadBtn"));
          // From each cell's corner along the diagonal, the photo starts after r * (1 - 1 / sqrt(2)).
          const got = await page.evaluate(async ({ b64, cells }) => {
            const bmp = await createImageBitmap(await (await fetch("data:image/png;base64," + b64)).blob());
            const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
            const ctx = c.getContext("2d"); ctx.drawImage(bmp, 0, 0);
            return { w: bmp.width, r: cells.map((cell) => {
              const x = Math.round(cell.x * bmp.width), y = Math.round(cell.y * bmp.width);
              let k = 0;
              while (k < bmp.width / 2 && ctx.getImageData(x + k, y + k, 1, 1).data[0] < 128) k++;
              return k / (1 - Math.SQRT1_2) / bmp.width;
            }) };
          }, { b64: saved.bytes.toString("base64"), cells });
          expect(got.w === Number(res), `the download is ${got.w} px wide, not ${res}`);
          got.r.forEach((r, i) => expect(near(r, cells[i].r, 0.005), `${aspect}, ${radius}%, ${res} px: cell ${i + 1} has corners of ${r1(r * 100)}% of the width, the preview ${r1(cells[i].r * 100)}%`));
          rows.push(`${aspect} ${res} px ${r1(got.r[0] * 100)}%`);
        }
        return `corners as in the preview: ${rows.join(", ")} of the width`;
      },
    },
    {
      name: "2.0 fix: collage-maker (one photo, custom size)",
      page: "/collage-maker/",
      vendor: [],
      async run(page, lang) {
        const es = lang === "es";
        const ONE = es ? "Añade al menos una foto más para empezar tu collage." : "Add at least one more photo to start your collage.";
        const SIZE = es ? "Escribe un ancho y un alto de entre 100 y 6000 px." : "Enter a width and height from 100 to 6000 px.";
        const BAD = es ? "No se pudo leer uno de los archivos seleccionados." : "Could not read one of the selected files.";
        const photo = async (name) => ({ name, mimeType: "image/png", buffer: await picture(page, { w: 300, h: 200 }) });
        const upload = () => page.textContent("#uploadError");
        const says = (text, id = "uploadError") => page.waitForFunction(([id, t]) => document.getElementById(id).textContent === t, [id, text], { timeout: 5000 })
          .catch(async () => { throw new Error(`#${id} says "${await page.textContent("#" + id)}", not "${text}"`); });
        await page.setInputFiles("#fileInput", await photo("one.png"));
        await says(ONE);
        for (const bad of [{ name: "bad.png", mimeType: "image/png", buffer: Buffer.from("not a picture") }, { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("text") }]) {
          await page.setInputFiles("#fileInput", bad);
          await says(BAD);
        }
        await noScroll(page, "with one photo");
        await page.setInputFiles("#fileInput", await photo("two.png"));
        await page.locator("#workspace.active").waitFor();
        expect(await upload() === "", `with two photos the page still says "${await upload()}"`);
        await page.click(".aspect-btn[data-aspect=custom]");
        let downloads = 0;
        page.on("download", () => { downloads++; });
        for (const width of [390, 1280]) {
          await page.setViewportSize({ width, height: 844 });
          for (const [w, h] of [["99", "1000"], ["1000", "6001"], ["", "1000"], ["-5", "1000"]]) {
            await page.fill("#customW", w); await page.fill("#customH", h); await page.locator("#customH").press("Tab");
            await says(SIZE, "exportError");
            await page.click("#downloadBtn");
            expect(await page.locator("#downloadBtn").isEnabled() && await page.textContent("#exportError") === SIZE, `${w || "nothing"} x ${h} started a download`);
          }
          for (const [w, h] of [["100", "100"], ["6000", "6000"], ["1000", "500"]]) {
            await page.fill("#customW", w); await page.fill("#customH", h);
            await says("", "exportError");
          }
        }
        expect(downloads === 0, `${downloads} downloads with a size out of range`);
        expect(await page.locator("#customDims [aria-invalid]").count() === 0, "a good size is still marked as wrong");
        const ratio = await box(page, "#collageCanvas");
        expect(near(ratio.w / ratio.h, 2, 0.05), `1000 x 500 shows ${r1(ratio.w)} x ${r1(ratio.h)}`);
        // Another shape doesn't use the size: no message, and the download works.
        await page.fill("#customW", "50"); await page.locator("#customW").press("Tab");
        await says(SIZE, "exportError");
        await page.click(".aspect-btn[data-aspect=square]");
        await says("", "exportError");
        const saved = await savedFrom(page, () => page.click("#downloadBtn"));
        expect(saved.bytes.length > 1000, "no collage");
        await noScroll(page, "with two photos");
        return `"${ONE}", "${BAD}" and "${SIZE}" where they belong; 100 and 6000 are fine`;
      },
    },
    {
      name: "2.0 fix: calendar-generator (a photo that can't be read)",
      page: "/calendar-generator/",
      vendor: [],
      async run(page, lang) {
        const TEXT = lang === "es" ? "No se pudo leer esta foto. Prueba con un archivo JPG, PNG o WEBP." : "This photo couldn't be read. Try a JPG, PNG or WEBP file.";
        const slot = (i) => page.locator("#photoGrid .photo-slot").nth(i);
        const choose = async (i, file) => { const [c] = await Promise.all([page.waitForEvent("filechooser"), slot(i).click()]); await c.setFiles(file); };
        const good = { name: "good.png", mimeType: "image/png", buffer: await picture(page, { w: 300, h: 200 }) };
        for (const width of [390, 1280]) {
          await page.setViewportSize({ width, height: 844 });
          for (const bad of [{ name: "broken.jpg", mimeType: "image/jpeg", buffer: Buffer.from([0xff, 0xd8, 0xff, 0, 1, 2]) }, { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("text") }]) {
            await choose(0, good);
            await slot(0).locator("img").waitFor();
            await page.waitForFunction(() => document.getElementById("genError").textContent === "");
            const before = await slot(0).locator("img").getAttribute("src");
            await choose(0, bad);
            await page.waitForFunction((t) => document.getElementById("genError").textContent === t, TEXT, { timeout: 5000 })
              .catch(async () => { throw new Error(`${bad.name}: the page says "${await page.textContent("#genError")}"`); });
            expect(await slot(0).locator("img").getAttribute("src") === before, `${bad.name} took the month's photo away`);
          }
        }
        await noScroll(page, "with the message");
        return `a broken JPG and a text file show "${TEXT}" and the month keeps its photo`;
      },
    },
    {
      name: "2.0 fix: calendar-generator (long names in the PDF)",
      page: "/calendar-generator/",
      vendor: [PDFLIB, PDFJS, PDFJS_WORKER],
      worker: PDFJS_WORKER,
      async run(page, lang) {
        const es = lang === "es";
        await setUpGeo(page, { PDFJS, PDFJS_WORKER });
        await page.selectOption("#yearSelect", "2030"); // Ramadan begins twice
        await page.locator("label.switch:has(#tglIslamic)").click();
        const LONG_NAME = "Family dinner at grandmother's house in Springfield with everyone and the neighbours from next door";
        const FITS = "School summer concert and prize giving", SHORT = "Dentist";
        const add = async (date, name) => { await page.fill("#manualDate", date); await page.fill("#manualName", name); await page.click("#manualAddBtn"); };
        await add("2030-03-12", LONG_NAME); await add("2030-03-13", FITS); await add("2030-03-14", SHORT); await add("2030-03-15", "W".repeat(40));
        for (const name of [LONG_NAME, FITS, SHORT]) await add("2030-03-20", name);
        const COL = 540 / 7;
        const lines = async (photo) => {
          const saved = await savedFrom(page, () => page.click("#downloadBtn"));
          await openGeo(page, "cal", saved.bytes);
          const sheets = await page.evaluate(() => window.geo.texts("cal"));
          const out = {};
          sheets.forEach((s, m) => {
            const days = s.items.filter((t) => /^\d{1,2}$/.test(t.text) && near(t.size, 10, 0.1));
            for (const t of s.items.filter((t) => near(t.size, 6, 0.1))) {
              const col = Math.floor((t.x - 36) / COL);
              const day = days.filter((d) => Math.floor((d.x - 36) / COL) === col && d.y < t.y).sort((a, b) => b.y - a.y)[0];
              (out[`${m + 1}-${day.text}`] ||= []).push(t);
              const under = days.filter((d) => Math.floor((d.x - 36) / COL) === col && d.y > t.y).sort((a, b) => a.y - b.y)[0];
              expect(!under || t.y < under.y - 12, `${photo}: "${t.text}" runs into the day below`);
              expect(t.x + t.length <= 36 + (col + 1) * COL, `${photo}: "${t.text}" sticks out of its day`);
            }
          });
          return out;
        };
        const words = (list) => (list || []).map((t) => t.text).join("|");
        const check = (got, photo) => {
          expect((got["3-12"] || []).length === 3 && words(got["3-12"]).endsWith("…"), `${photo}: the long name is "${words(got["3-12"])}"`);
          expect((got["3-13"] || []).length >= 2 && words(got["3-13"]).replace(/\|/g, " ") === FITS, `${photo}: "${FITS}" is "${words(got["3-13"])}"`);
          expect(words(got["3-14"]) === SHORT, `${photo}: "${SHORT}" is "${words(got["3-14"])}"`);
          expect(words(got["3-20"]).endsWith(SHORT), `${photo}: three events on a day: "${words(got["3-20"])}"`);
          const marked = Object.entries(got).filter(([, list]) => /Ramad|Eid|Isl/.test(words(list)));
          expect(marked.length >= 4, `${photo}: ${marked.length} Islamic dates`);
          for (const [day, list] of marked) expect(words(list).endsWith(" *"), `${photo}: ${day} "${words(list)}" has no asterisk`);
          return marked.map(([, list]) => words(list));
        };
        const marked = check(await lines("no photo"), "no photo");
        if (es) expect(marked.includes("Comienzo del Ramadán *"), `Ramadan is ${JSON.stringify(marked)}`);
        // A photo on top leaves lower days, and Hebrew dates take a line more.
        const [c] = await Promise.all([page.waitForEvent("filechooser"), page.locator("#photoGrid .photo-slot").nth(2).click()]);
        await c.setFiles({ name: "p.png", mimeType: "image/png", buffer: await picture(page, { w: 300, h: 200 }) });
        await page.locator("#photoGrid .photo-slot").nth(2).locator("img").waitFor();
        const tight = await lines("with a photo");
        check(tight, "with a photo");
        await page.locator("label.switch:has(#tglJewish)").click();
        await lines("with a photo and Hebrew dates");
        return `up to three lines inside the day (${words(tight["3-13"])}; ${words(tight["3-12"])}), ${marked.join(", ")}`;
      },
    },
    {
      name: "2.0 fix: calendar-generator (whole names in the preview)",
      page: "/calendar-generator/",
      vendor: [],
      async run(page, lang) {
        for (const id of ["tglChristian", "tglHindu", "tglIslamic"]) await page.locator(`label.switch:has(#${id})`).click();
        await page.selectOption("#countrySelect", "US");
        await page.selectOption("#yearSelect", "2027");
        await page.locator("#monthPreview .evt").first().waitFor();
        const looked = [];
        for (const width of [320, 360, 390, 1280]) {
          await page.setViewportSize({ width, height: 844 });
          const seen = await page.evaluate(() => {
            const out = [];
            for (let m = 0; m < 12; m++) {
              for (const e of document.querySelectorAll("#monthPreview .evt")) {
                const cell = e.parentElement.getBoundingClientRect(), r = document.createRange();
                r.selectNodeContents(e);
                const over = Math.max(...[...r.getClientRects()].map((b) => b.right)) - cell.right;
                const words = e.textContent.split(" ").filter((w) => { const at = e.textContent.indexOf(w), q = document.createRange(); q.setStart(e.firstChild, at); q.setEnd(e.firstChild, at + w.length); return new Set([...q.getClientRects()].map((b) => Math.round(b.top))).size > 1; });
                out.push({ name: e.textContent, over: Math.max(over, e.scrollWidth - e.clientWidth), size: parseFloat(getComputedStyle(e).fontSize), broken: words });
              }
              document.getElementById("nextMonthBtn").click();
            }
            return out;
          });
          expect(seen.length > 15, `${seen.length} names`);
          const cut = seen.filter((s) => s.over > 0);
          expect(!cut.length, `at ${width} px these are cut: ${cut.map((s) => `${s.name} (${r1(s.over)} px)`).join(", ")}`);
          expect(seen.every((s) => s.size >= 6), `at ${width} px a name is ${Math.min(...seen.map((s) => s.size))} px`);
          const name = seen.find((s) => s.name === (lang === "es" ? "Comienzo de Navratri" : "Ash Wednesday"));
          expect(name, "the name to look for isn't there");
          if (width >= 360) expect(!name.broken.length, `at ${width} px "${name.name}" breaks in the middle of ${name.broken}`);
          looked.push(`${width} px: ${name.size} px letters, ${[...new Set(seen.flatMap((s) => s.broken))].length} words broken`);
        }
        await noScroll(page, "with the dates");
        return looked.join("; ");
      },
    },
    {
      name: "2.0 fix: calendar-generator (Labor Day in the United States only)",
      page: "/calendar-generator/",
      vendor: [],
      async run(page, lang) {
        const es = lang === "es";
        const names = async (country, month) => {
          await page.selectOption("#countrySelect", country);
          return page.evaluate((month) => {
            for (let m = 0; m < 12; m++) {
              if (m === month) { const out = [...document.querySelectorAll("#monthPreview .evt")].map((e) => e.textContent); for (; m < 12; m++) document.getElementById("nextMonthBtn").click(); return out; }
              document.getElementById("nextMonthBtn").click();
            }
          }, month);
        };
        await page.locator("#monthPreview .mp-cell").first().waitFor();
        await page.evaluate((first) => { for (let i = 0; i < 12 && !document.getElementById("previewMonthLabel").textContent.startsWith(first); i++) document.getElementById("nextMonthBtn").click(); }, es ? "Enero" : "January");
        await page.selectOption("#yearSelect", "2027");
        const us = await names("US", 8), ca = await names("CA", 8), nz = await names("NZ", 9), de = await names("DE", 4);
        expect(us.includes(es ? "Día del Trabajador" : "Labor Day"), `the United States in September: ${us.join(", ")}`);
        for (const [what, list] of [["Canada", ca], ["New Zealand", nz], ["Germany", de]]) expect(list.includes(es ? "Día del Trabajador" : "Labour Day"), `${what}: ${list.join(", ")}`);
        return `US ${us.join(", ")}; Canada, New Zealand and Germany ${es ? "Día del Trabajador" : "Labour Day"}`;
      },
    },
    {
      name: "2.0 fix: handwriting-worksheets (long words fit their row)",
      page: "/handwriting-worksheets/",
      vendor: [PDFLIB, PDFJS, PDFJS_WORKER],
      worker: PDFJS_WORKER,
      async run(page) {
        await setUpGeo(page, { PDFJS, PDFJS_WORKER });
        const inks = [];
        for (const [word, preset, paper] of [["electroencephalographically", "preschool", "a4"], ["the quick brown fox jumps over the lazy dog today", "kindergarten", "letter"], ["cat", "grade", "a4"]]) {
          await page.fill("#wordsInput", word);
          await page.fill("#cyclesInput", "1");
          await page.click(`.preset-btn[data-preset=${preset}]`);
          await page.click(`.paper-btn[data-paper=${paper}]`);
          await page.click("#generateBtn");
          await page.locator("#result a[download]").waitFor({ timeout: 30000 });
          const saved = await savedFrom(page, () => page.click("#result a[download]"));
          // The grey dotted letters of each of the two traced rows: where they end, in points from the row's left end.
          const ink = await page.evaluate(async ({ b64, row }) => {
            const doc = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }).promise;
            const p = await doc.getPage(1), v = p.getViewport({ scale: 3 });
            const c = document.createElement("canvas"); c.width = v.width; c.height = v.height;
            await p.render({ canvasContext: c.getContext("2d"), viewport: v }).promise;
            const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
            return { room: v.width / 3 - 100, ends: [0, 1].map((n) => {
              let last = 0;
              for (let y = Math.round((50 + n * row) * 3); y < (50 + (n + 1) * row) * 3; y++) for (let x = 150; x < c.width; x++) { const i = (y * c.width + x) * 4; if (d[i] > 100 && d[i] < 200 && Math.abs(d[i] - d[i + 2]) < 40 && x > last) last = x; }
              return last / 3 - 50;
            }) };
          }, { b64: saved.bytes.toString("base64"), row: { preschool: 120, kindergarten: 85, grade: 55 }[preset] });
          for (const end of ink.ends) {
            expect(end < ink.room - 1.5, `"${word}" runs to ${r1(end)} of the ${r1(ink.room)} pt of its row: it's cut`);
            expect(end > ink.room * 0.8, `"${word}" only takes ${r1(end)} of the ${r1(ink.room)} pt of its row`);
          }
          inks.push(`"${word}" ends at ${r1(ink.ends[0])} of ${r1(ink.room)} pt`);
        }
        return inks.join(", ");
      },
    },
    {
      name: "2.0 fix: handwriting-worksheets (5 cycles at most, the note's size, the result above the trust line)",
      page: "/handwriting-worksheets/",
      vendor: [PDFLIB],
      async run(page) {
        for (const typed of ["6", "12", "99"]) {
          await page.fill("#cyclesInput", "");
          await page.locator("#cyclesInput").pressSequentially(typed);
          const shown = await page.inputValue("#cyclesInput");
          expect(shown === "5", `after typing ${typed} the box shows ${shown}`);
        }
        await page.fill("#cyclesInput", "");
        await page.fill("#wordsInput", "sol");
        await page.click("#generateBtn");
        await page.locator("#result a[download]").waitFor({ timeout: 30000 });
        expect(await page.inputValue("#cyclesInput") === "1", "an empty box made one cycle and doesn't show it");
        await atWidths(page, [390, 1280], async (width) => {
          const size = await page.locator(".option-card p").evaluate((e) => getComputedStyle(e).fontSize);
          expect(size === "13px", `at ${width} px the note on cycles is ${size}, not the 13px of the other tools' cards`);
          const link = await box(page, "#result a[download]"), trust = await box(page, ".trust-strip");
          expect(link.b <= trust.y, `at ${width} px the download ends ${r1(link.b - trust.y)} px below the top of the trust line`);
        });
        await noScroll(page, "with a worksheet");
        return "6, 12 and 99 become 5, an empty box 1; the note is 13px; the result sits above the trust line";
      },
    },
    {
      name: "2.0 fix: excel-to-pdf (a damaged or fake workbook)",
      page: "/excel-to-pdf/",
      vendor: [JSPDF],
      async run(page, lang) {
        const TEXT = lang === "es" ? "No se pudo leer este archivo como libro de Excel. Puede estar dañado." : "This file couldn't be read as an Excel workbook. It may be damaged.";
        const files = await page.evaluate(() => {
          const wb = XLSX.utils.book_new(), b64 = (u) => { let s = ""; for (const b of u) s += String.fromCharCode(b); return btoa(s); };
          XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(Array.from({ length: 200 }, (_, i) => [`Name ${i}`, i * 3, `City ${i * 7919 % 101}`])), "One");
          const make = (bookType) => new Uint8Array(XLSX.write(wb, { bookType, type: "array", compression: true }));
          const xlsx = make("xlsx"), xls = make("biff8");
          const good = { "book.xlsx": xlsx, "book.xls": xls, "old.xls": make("biff2"), "xml.xls": make("xlml"), "web.xls": make("html"), "binary.xlsx": make("xlsb") };
          // One byte of a cell's text changed inside the sheet, stored without compression so that it still unpacks.
          const plain = new Uint8Array(XLSX.write(wb, { bookType: "xlsx", type: "array", compression: false }));
          const text = new TextDecoder("latin1").decode(plain), at = text.indexOf("City 41");
          const changed = plain.slice(); changed[at] = 0x58;
          // A ZIP that holds something else.
          const other = XLSX.CFB.utils.cfb_new();
          XLSX.CFB.utils.cfb_add(other, "/word/document.xml", new TextEncoder().encode("<w:document/>"));
          XLSX.CFB.utils.cfb_add(other, "/[Content_Types].xml", new TextEncoder().encode("<Types/>"));
          const bad = { "letter.xlsx": new TextEncoder().encode("Dear all,\nthis is a letter, not a workbook.\n"), "cut.xlsx": xlsx.slice(0, xlsx.length * 0.6 | 0), "changed.xlsx": changed, "cut.xls": xls.slice(0, xls.length >> 1), "empty.xlsx": new Uint8Array(),
            "paper.xls": new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<</Type /Catalog>>\n"),
            "zeros.xlsx": new Uint8Array(3000), "letter-in-word.xlsx": new Uint8Array(XLSX.CFB.write(other, { type: "array", fileType: "zip" })) };
          return { found: at > 0, good: Object.entries(good).map(([n, f]) => [n, b64(f)]), bad: Object.entries(bad).map(([n, f]) => [n, b64(f)]) };
        });
        expect(files.found, "the cell to damage isn't in the file");
        for (const width of [390, 1280]) {
          await page.setViewportSize({ width, height: 844 });
          for (const [name, b64] of files.bad) {
            await load(page, { name, mimeType: "application/octet-stream", buffer: Buffer.from(b64, "base64") });
            await page.click("#convertBtn");
            await page.waitForFunction(() => document.getElementById("errorMsg").textContent || document.querySelector("#result a") || document.getElementById("warnNote").textContent, null, { timeout: 15000 });
            const s = await page.evaluate(() => ({ error: document.getElementById("errorMsg").textContent, links: document.querySelectorAll("#result a").length, note: document.getElementById("warnNote").textContent, busy: document.getElementById("convertBtn").disabled }));
            expect(s.error === TEXT && !s.links && !s.note && !s.busy, `${name}: ${JSON.stringify(s)}`);
          }
        }
        await noScroll(page, "with the message");
        for (const [name, b64] of files.good) {
          await load(page, { name, mimeType: "application/octet-stream", buffer: Buffer.from(b64, "base64") });
          await page.click("#convertBtn");
          await page.locator("#result a[download]").waitFor({ timeout: 15000 }).catch(async () => { throw new Error(`${name} isn't read any more: "${await page.textContent("#errorMsg")}"`); });
        }
        return `${files.bad.map(([n]) => n).join(", ")} show "${TEXT}"; ${files.good.map(([n]) => n).join(", ")} still convert`;
      },
    },
  ];
}
