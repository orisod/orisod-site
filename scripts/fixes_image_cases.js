/**
 * Smoke cases for the approved 2.0 fixes of the image tools, Collage Maker, calendar, handwriting worksheets and Excel to PDF.
 * scripts/test_vendor_smoke.js runs them with its other cases (--group fixes) and passes its own helpers in. Every
 * case name starts with "2.0 fix: ".
 */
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
  ];
}
