#!/usr/bin/env node
/**
 * Smoke-test the self-hosted libraries in assets/vendor: each one really works
 * on its tool page, in English and Spanish, with no outside script host.
 *
 * CI: the "smoke" job of check-smoke.yml, on every PR and push to main. Run it
 * locally too after adding or updating a library in assets/vendor, or after
 * changing how a page loads one:
 *
 *   node scripts/test_vendor_smoke.js [--root DIR] [--group file-names|frame|image-formats|frame-tools|frame-tools-2|share|libraries|tool-results|rest] [case name ...]
 *
 * --group file-names runs only the "Download file names (...)" cases, --group frame only the shared page frame cases
 * ("Page frame (every frame page) ..."), --group image-formats only the image output format cases (FORMAT_CASES), --group
 * frame-tools and frame-tools-2 the behaviour cases of the tools in the frame (FRAME_TOOL_CASES and every "Frame batch ..." case, alternating), --group share the "Share this tool (every
 * page that carries it) ..." cases, --group libraries every other one of the remaining cases that run a self-hosted library
 * (a non-empty vendor list), --group
 * tool-results the ones that read what a tool made from awkward photos, PDFs and dates (RESULT_CASE), --group rest the others (CI runs them as nine parallel jobs).
 *
 * How it works: a headless Chromium loads each tool page as https://orisod.com/...,
 * and every orisod.com request is answered from the local files, so root-absolute
 * /assets/vendor/ paths resolve exactly as on GitHub Pages. GoatCounter's counting
 * request is answered locally too, so nothing is counted. Every other request is
 * blocked and fails the case (any CDN URL left in scripts/check_vendor.py's
 * REMAINING_CDN would be let through and listed; that list has been empty since
 * Tesseract moved, so every outside request fails).
 *
 * Each case runs one real operation with its library and checks the result, then
 * checks that the page fetched the case's vendor files from /assets/vendor (status
 * 200) and logged no errors. To cover a library moved in a later PR, add an entry
 * to CASES: the vendor files it needs (a list, or a function of the language), the
 * page, and a run(page, lang) that does the operation and throws if the result is
 * wrong. vendorOneOf lists files of which exactly one must load (Tesseract's three
 * core builds, of which the browser picks one); the result names the one it got.
 * A case can also break one vendor file with broken(lang): { path, mode }, where mode
 * "404" answers it with a 404 and "stall" never answers it (with the page's clock
 * under the test's control, so a timeout can be run forward); "hold" never answers it
 * either, with the page's real clock (the Hebrew calendar's city list). Its run() gets a third
 * argument with repair(), which serves the file normally from then on (and answers a
 * stalled request late), and held, which resolves once a stalled request arrives.
 * Its freshPage() opens the case's page again in a new tab (watched like the first one),
 * for a case with more than 10 quick downloads: Chromium drops the ones after the 10th.
 *
 * Every case whose vendor files include jsPDF also checks that the page runs exactly
 * JSPDF_VERSION (window.jspdf.jsPDF.version), and autotable's cases that the plugin
 * attached doc.autoTable. A case with noJspdf (the two calendars, which use pdf-lib)
 * fails if the page requests any jsPDF or autotable file or defines window.jspdf.
 * The jsPDF checks also prove they can fail: mustFail(label, fn) runs the same check
 * on a broken copy of the result (an image dropped, an accent lost, a page cut off,
 * another version) and fails the case unless that check throws.
 *
 * A case that fails is run once more. If it passes then, it's reported as flaky (a
 * FLAKY line, a warning annotation and a row in the job summary) and doesn't fail
 * the run; if it fails twice, the run fails. Console warnings are listed (WARN
 * lines and the job summary) but don't fail a case: PDF color filters logs Chrome's
 * willReadFrequently hint (see Phase 14 in CLAUDE.md). In GitHub Actions each
 * failure is also an error annotation pointing at the page file, or at the file and
 * line the browser named for an exception or console error. --root DIR tests a copy
 * of the site instead of the repo.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync, inflateRawSync, inflateSync } from "node:zlib";
import { chromium } from "playwright";
import { FONT_DIR, FONT_FILES, rangesLiteral, supportedRanges } from "./font_ranges.js";
import { formCases } from "./form_cases.js";
import { geometryCases, tap } from "./page_geometry_cases.js";
import { pageOutputCases } from "./page_output_cases.js";
import { imageFixCases } from "./fixes_image_cases.js";
import { markFixCases } from "./fixes_mark_cases.js";
import { pagesFixCases } from "./fixes_pages_cases.js";
import { sharedFixCases } from "./fixes_shared_cases.js";
import { GOATCOUNTER, SITE, annotate, cell, localSite, referenceIn, siteRoot, sourceOf, stackLocation, summary, where } from "./browser_check_lib.js";

const REPO_ROOT = siteRoot(import.meta.url);
const localFile = localSite(REPO_ROOT);
const python = process.platform === "win32" ? "python" : "python3";
const REMAINING_CDN = JSON.parse(execFileSync(python, [fileURLToPath(new URL("check_vendor.py", import.meta.url)), "--allowlist"], { encoding: "utf-8" }));

// Text drawn on a PDF's pages: every content stream (inflated when compressed),
// with its <hex> and (literal) strings decoded. Enough for pdf-lib's standard fonts.
function pdfText(bytes) {
  const raw = bytes.toString("latin1");
  let out = "";
  for (const m of raw.matchAll(/<<((?:(?!>>\s*stream)[\s\S])*)>>\s*stream\r?\n/g)) {
    const start = m.index + m[0].length;
    const end = raw.indexOf("endstream", start);
    let data = bytes.subarray(start, end);
    if (/\/FlateDecode/.test(m[1])) {
      try { data = inflateSync(data); } catch { continue; }
    }
    const s = data.toString("latin1");
    for (const t of s.matchAll(/<([0-9A-Fa-f\s]*)>\s*Tj|\(((?:\\.|[^\\)])*)\)\s*Tj/g))
      out += (t[1] !== undefined ? Buffer.from(t[1].replace(/\s/g, ""), "hex").toString("latin1") : t[2].replace(/\\(.)/g, "$1")) + "\n";
  }
  return out;
}

// How many pages a PDF has, read from its page tree without any PDF library: the
// largest /Count of a /Type /Pages node (the root), looking inside compressed
// object streams too, since pdf-lib saves its objects in them.
function pdfPageCount(bytes) {
  const raw = bytes.toString("latin1");
  const parts = [raw];
  for (const m of raw.matchAll(/<<((?:(?!>>\s*stream)[\s\S])*)>>\s*stream\r?\n/g)) {
    if (!/\/FlateDecode/.test(m[1])) continue;
    const start = m.index + m[0].length;
    try { parts.push(inflateSync(bytes.subarray(start, raw.indexOf("endstream", start))).toString("latin1")); } catch {}
  }
  let count = 0;
  for (const s of parts)
    for (const m of s.matchAll(/<<(?:(?!<<|>>)[\s\S])*\/Type\s*\/Pages\b(?:(?!<<|>>)[\s\S])*>>/g)) {
      const c = m[0].match(/\/Count\s+(\d+)/);
      if (c) count = Math.max(count, +c[1]);
    }
  return count;
}

// A small, valid PDF written by hand (not by pdf-lib), with one line of text per page.
function fixturePdf(label, pages, { size = 24, winAnsi = false } = {}) {
  const objs = [];
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  objs.push("<< /Type /Catalog /Pages 2 0 R >>");
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  // WinAnsiEncoding maps latin1 bytes to their letters (á, ñ, ó...); Helvetica's default encoding doesn't.
  objs.push(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica${winAnsi ? " /Encoding /WinAnsiEncoding" : ""} >>`);
  pages.forEach((text, i) => {
    const content = `BT /F1 ${size} Tf 72 700 Td (${label} ${text}) Tj ET`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  let out = "%PDF-1.4\n";
  const offsets = objs.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

// The JPEG images inside a PDF (its /DCTDecode image streams), in file order.
function pdfJpegs(bytes) {
  const raw = bytes.toString("latin1");
  const out = [];
  for (const m of raw.matchAll(/<<((?:(?!>>\s*stream)[\s\S])*)>>\s*stream\r?\n/g)) {
    if (!/\/Subtype\s*\/Image/.test(m[1]) || !/\/DCTDecode/.test(m[1])) continue;
    const start = m.index + m[0].length;
    const len = +(m[1].match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/) || [])[1];
    out.push(bytes.subarray(start, len ? start + len : raw.indexOf("endstream", start)));
  }
  return out;
}

// Every object of a PDF written with plain objects (no object streams), as jsPDF writes
// them: its number, its dictionary and, for a stream, its raw (still compressed) bytes.
function pdfObjects(bytes) {
  const raw = bytes.toString("latin1");
  const out = [];
  const re = /(\d+) 0 obj\s*/g;
  for (let m; (m = re.exec(raw));) {
    const start = re.lastIndex;
    const end = raw.indexOf("endobj", start);
    const s = raw.indexOf("stream", start);
    if (s >= 0 && s < end) {
      const dict = raw.slice(start, s);
      const len = +(dict.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/) || [])[1];
      const at = s + 6 + (raw[s + 6] === "\r" ? 2 : 1);
      out.push({ num: +m[1], dict, data: bytes.subarray(at, at + len) });
      re.lastIndex = raw.indexOf("endobj", at + len) + 6;
    } else {
      out.push({ num: +m[1], dict: raw.slice(start, end) });
      re.lastIndex = end + 6;
    }
  }
  return out;
}

// The pages of a PDF made by jsPDF, in order: size in points, the strings each text
// block shows (latin1, so WinAnsi bytes like \xf3 for ó and \x80 for € stay as written;
// one inner list per BT...ET block, so a wrapped paragraph is one list of lines) and the
// images it draws (pixel size, filter and raw bytes; SMask alpha layers aren't drawn).
function jspdfPages(bytes) {
  const objs = new Map(pdfObjects(bytes).map((o) => [o.num, o]));
  const ref = (dict, key) => objs.get(+(dict.match(new RegExp(`/${key}\\s+(\\d+)\\s+0\\s+R`)) || [])[1]);
  const tree = [...objs.values()].find((o) => /\/Type\s*\/Pages\b/.test(o.dict));
  expect(tree, "the PDF has no page tree");
  const kids = [...tree.dict.match(/\/Kids\s*\[([^\]]*)\]/)[1].matchAll(/(\d+)\s+0\s+R/g)].map((k) => objs.get(+k[1]));
  const unescape = (s) => s.replace(/\\([0-7]{1,3}|[\s\S])/g, (_, e) => /^[0-7]/.test(e) ? String.fromCharCode(parseInt(e, 8)) : ({ n: "\n", r: "\r", t: "\t" })[e] ?? e);
  let pageResources = "";
  return kids.map((p) => {
    const box = p.dict.match(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/);
    const resources = ref(p.dict, "Resources")?.dict ?? p.dict;
    pageResources = resources;
    const content = ref(p.dict, "Contents");
    const ops = (/\/FlateDecode/.test(content.dict) ? inflateSync(content.data) : content.data).toString("latin1");
    const bts = [...ops.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)];
    const blocks = bts.map((b) => [...b[1].matchAll(/\(((?:\\[\s\S]|[^\\)])*)\)\s*Tj/g)].map((t) => unescape(t[1])));
    // The font each text block sets: its BaseFont, encoding, and for an embedded TrueType
    // font whether the program is there (/FontFile2) and its /FontBBox.
    const fonts = bts.map((b) => {
      const key = [...b[1].matchAll(/\/(\w+)\s+[\d.]+\s+Tf/g)].at(-1)?.[1];
      const font = key && ref(resources, key);
      if (!font) return null;
      const descendant = (font.dict.match(/\/DescendantFonts\s*\[\s*(\d+)\s+0\s+R/) || [])[1];
      const descriptor = descendant && ref(objs.get(+descendant).dict, "FontDescriptor");
      return {
        base: (font.dict.match(/\/BaseFont\s*\/([^\s/<>\[\]]+)/) || [])[1],
        encoding: (font.dict.match(/\/Encoding\s*\/([^\s/<>\[\]]+)/) || [])[1],
        fontFile2: !!descriptor && /\/FontFile2\s+\d+\s+0\s+R/.test(descriptor.dict),
        bbox: descriptor ? ((descriptor.dict.match(/\/FontBBox\s*\[([^\]]*)\]/) || [])[1] || "").trim().split(/\s+/).map(Number) : null,
      };
    });
    const images = [...ops.matchAll(/\/([A-Za-z0-9]+)\s+Do\b/g)].map((d) => {
      const img = ref(resources, d[1]);
      expect(img && /\/Subtype\s*\/Image/.test(img.dict), `/${d[1]} isn't an image`);
      return { w: +img.dict.match(/\/Width\s+(\d+)/)[1], h: +img.dict.match(/\/Height\s+(\d+)/)[1], filter: (img.dict.match(/\/Filter\s*\/(\w+)/) || [])[1] || "none", data: img.data };
    });
    // Every text string as drawn, in drawing order: where it starts (x, y), its font size, its text
    // read through the font's ToUnicode map (so a right-to-left line reads in visual order, left
    // to right) and its width from the font's /W widths. Only for embedded (Identity-H) fonts.
    const runs = [];
    for (const b of bts) {
      let x = 0, y = 0, lead = 0, size = 0, font = null, started = false;
      for (const op of b[1].matchAll(/\/(\w+)\s+([\d.]+)\s+Tf|([-\d.]+)\s+TL|([-\d.]+)\s+([-\d.]+)\s+Td|T\*|<([0-9a-fA-F]*)>\s*Tj/g)) {
        if (op[1]) { size = +op[2]; font = cidFont(op[1]); }
        else if (op[3] !== undefined) lead = +op[3];
        else if (op[4] !== undefined) { x = started ? x + +op[4] : +op[4]; y = started ? y + +op[5] : +op[5]; started = true; }
        else if (op[0] === "T*") y -= lead;
        else if (op[6] !== undefined && font) {
          const codes = op[6].match(/.{4}/g) || [];
          runs.push({ x, y, size, bbox: font.bbox, text: codes.map((c) => font.unicode.get(c) ?? "?").join(""),
            width: codes.reduce((w, c) => w + (font.widths.get(parseInt(c, 16)) ?? font.dw), 0) * size / 1000 });
        }
      }
    }
    return { w: +box[1], h: +box[2], blocks, fonts, images, runs };
  });

  // An embedded Type0 font's ToUnicode map (glyph code as 4 hex digits -> text) and glyph widths.
  function cidFont(key) {
    const font = ref(pageResources, key);
    if (!font || !/\/Subtype\s*\/Type0/.test(font.dict)) return null;
    const cmap = ref(font.dict, "ToUnicode");
    const text = (/\/FlateDecode/.test(cmap.dict) ? inflateSync(cmap.data) : cmap.data).toString("latin1");
    const unicode = new Map();
    const hexText = (h) => String.fromCodePoint(...(h.match(/.{4}/g) || []).map((u) => parseInt(u, 16)));
    for (const section of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
      for (const m of section[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) unicode.set(m[1].toLowerCase(), hexText(m[2]));
    for (const section of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
      for (const m of section[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g))
        for (let c = parseInt(m[1], 16), u = parseInt(m[3], 16); c <= parseInt(m[2], 16); c++, u++) unicode.set(c.toString(16).padStart(4, "0"), String.fromCodePoint(u));
    const descendant = objs.get(+(font.dict.match(/\/DescendantFonts\s*\[\s*(\d+)\s+0\s+R/) || [])[1]);
    const widths = new Map();
    const w = (descendant.dict.match(/\/W\s*\[([\s\S]*?)\]\s*\//) || [])[1] || "";
    for (const m of w.matchAll(/(\d+)\s*\[([^\]]*)\]/g)) m[2].trim().split(/\s+/).forEach((v, i) => widths.set(+m[1] + i, +v));
    const descriptor = ref(descendant.dict, "FontDescriptor");
    const bbox = ((descriptor?.dict.match(/\/FontBBox\s*\[([^\]]*)\]/) || [])[1] || "").trim().split(/\s+/).map(Number);
    return { unicode, widths, bbox, dw: +((descendant.dict.match(/\/DW\s+([\d.]+)/) || [])[1] || 1000) };
  }
}

// Copy of a PDF with one latin1 string replaced by another of the same length, so the
// stream lengths stay right: how a negative check breaks a real result.
function tamper(bytes, from, to) {
  expect(from.length === to.length, "tamper() needs strings of the same length");
  const raw = bytes.toString("latin1");
  const at = raw.indexOf(from);
  expect(at >= 0, `tamper(): "${from}" isn't in the PDF`);
  return Buffer.from(raw.slice(0, at) + to + raw.slice(at + from.length), "latin1");
}

// A negative check: fn runs a real check on a broken result and must throw. Returns a
// line for the case's report; fails the case if the check let the broken result pass.
// The Hebrew calendar's city list, and what its city search shows: the field, the list,
// focus, the location line and every visible, non-empty error line (role="alert").
const CITIES_FILE = "/assets/data/calendar/cities.json";
function citySearchState(page) {
  return page.evaluate(() => {
    const list = document.getElementById("citySuggestions");
    const alerts = [...document.querySelectorAll('[role="alert"]')]
      .filter((e) => e.offsetParent !== null && e.textContent.trim())
      .map((e) => e.textContent.trim());
    return {
      value: document.getElementById("citySearchInput").value,
      open: list.classList.contains("open"),
      rows: [...list.querySelectorAll(".city-suggestion")].map((r) => r.textContent.trim()),
      focus: document.activeElement && document.activeElement.id,
      status: document.getElementById("locationStatus").textContent.trim(),
      errorRole: document.getElementById("cityLoadError")?.getAttribute("role") ?? null,
      alerts,
    };
  });
}
// The paragraphs of a .docx, as plain text.
function docxLines(bytes) {
  const xml = zipEntries(bytes).find((f) => f.name === "word/document.xml").data.toString("utf-8");
  return [...xml.matchAll(/<w:p[ >].*?<\/w:p>/gs)].map((p) => [...p[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(""));
}
// Waits for a promise the test controls, failing the case (rather than hanging) if it never settles.
function withinCase(promise, message, ms = 15000) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })])
    .finally(() => clearTimeout(timer));
}

function mustFail(label, fn) {
  try {
    fn();
  } catch {
    return `negative check "${label}" failed as it should`;
  }
  throw new Error(`negative check "${label}" passed: this check can't catch that regression`);
}

// Width and height from a JPEG's SOF marker, or null if it isn't a JPEG.
function jpegSize(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < buf.length;) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

// The files in a ZIP, read from its central directory without any ZIP library.
function zipEntries(bytes) {
  const eocd = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(eocd >= 0, "the download isn't a ZIP");
  const count = bytes.readUInt16LE(eocd + 10);
  let at = bytes.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count; n++) {
    expect(bytes.readUInt32LE(at) === 0x02014b50, "broken ZIP central directory");
    const method = bytes.readUInt16LE(at + 10), size = bytes.readUInt32LE(at + 20);
    const nameLen = bytes.readUInt16LE(at + 28), extraLen = bytes.readUInt16LE(at + 30), commentLen = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLen).toString("utf-8");
    const dataAt = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const stored = bytes.subarray(dataAt, dataAt + size);
    out.push({ name, data: method === 8 ? inflateRawSync(stored) : stored });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

// A ZIP written by hand (stored, not compressed), from { name: text } entries.
function zipStore(files) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, "utf-8"), data = Buffer.from(text, "utf-8");
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(nameBuf.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt32LE(crc32(data), 16);
    dir.writeUInt32LE(data.length, 20); dir.writeUInt32LE(data.length, 24); dir.writeUInt16LE(nameBuf.length, 28); dir.writeUInt32LE(offset, 42);
    local.push(head, nameBuf, data);
    central.push(dir, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dirBytes = Buffer.concat(central), end = Buffer.alloc(22);
  const count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10);
  end.writeUInt32LE(dirBytes.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, dirBytes, end]);
}

const OOXML_RELS = (type, target) => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/></Relationships>`;

// A minimal .xlsx written by hand (not by SheetJS): one sheet, "Fruit" unless named, with these rows.
function fixtureXlsx(rows, sheet = "Fruit") {
  const cell = (v, r, c) => {
    const ref = String.fromCharCode(65 + c) + (r + 1);
    return typeof v === "number" ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;
  };
  return zipStore({
    "[Content_Types].xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    "_rels/.rels": OOXML_RELS("officeDocument", "xl/workbook.xml"),
    "xl/workbook.xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="' + sheet + '" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": OOXML_RELS("worksheet", "worksheets/sheet1.xml"),
    "xl/worksheets/sheet1.xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(v, r, c)).join("")}</row>`).join("") + "</sheetData></worksheet>",
  });
}

// A minimal .docx written by hand (not by docx or mammoth): one paragraph per line.
function fixtureDocx(lines) {
  return zipStore({
    "[Content_Types].xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels": OOXML_RELS("officeDocument", "word/document.xml"),
    "word/document.xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      lines.map((t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`).join("") + "</w:body></w:document>",
  });
}

// A minimal .pptx written by hand: one slide file per entry. A slide is a list of paragraphs, each
// a string (one text run) or { runs: [...], rtl: "1" | "0" } (several runs, PowerPoint's direction
// flag), or { xml } for a slide file written out in full. PowerPoint to PDF only reads
// ppt/slides/slideN.xml.
function fixturePptx(slides) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const files = {
    "[Content_Types].xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
  };
  const paragraph = (t) => {
    const { runs, rtl } = typeof t === "string" ? { runs: [t] } : t;
    return `<a:p>${rtl === undefined ? "" : `<a:pPr rtl="${rtl}"/>`}${runs.map((r) => `<a:r><a:t>${esc(r)}</a:t></a:r>`).join("")}</a:p>`;
  };
  slides.forEach((texts, i) => {
    files[`ppt/slides/slide${i + 1}.xml`] = texts.xml ?? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree>' +
      texts.map((t) => `<p:sp><p:txBody>${paragraph(t)}</p:txBody></p:sp>`).join("") + "</p:spTree></p:cSld></p:sld>";
  });
  return zipStore(files);
}

// A PDF written by hand whose pages are each one uncompressed iw x ih RGB image filling
// a w x h pt MediaBox (with /Rotate when rotate is set): the left half in `left`
// ([r, g, b]), the right half white. Large on purpose, so Compress PDF's Strong mode
// really makes it smaller.
function fixtureImagePdf(pages, left) {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}] /Count ${pages.length} >>`];
  pages.forEach(({ w, h, iw, ih, rotate }, i) => {
    const pixels = Buffer.alloc(iw * ih * 3, 255);
    for (let y = 0; y < ih; y++) for (let x = 0; x < iw / 2; x++) pixels.set(left, (y * iw + x) * 3);
    const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}]${rotate ? ` /Rotate ${rotate}` : ""} /Resources << /XObject << /Im0 ${5 + i * 3} 0 R >> >> /Contents ${4 + i * 3} 0 R >>`);
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    objs.push([`<< /Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${pixels.length} >>\nstream\n`, pixels, "\nendstream"]);
  });
  const parts = [Buffer.from("%PDF-1.4\n", "latin1")];
  let length = parts[0].length;
  const add = (x) => { const b = Buffer.isBuffer(x) ? x : Buffer.from(x, "latin1"); parts.push(b); length += b.length; };
  const offsets = objs.map((o, i) => {
    const at = length;
    add(`${i + 1} 0 obj\n`);
    (Array.isArray(o) ? o : [o]).forEach(add);
    add("\nendobj\n");
    return at;
  });
  const xref = length;
  add(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join(""));
  add(`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}

// How dark a JPEG is and how far from gray its pixels get (the largest gap between
// two of a pixel's channels), decoded by the browser.
function jpegStats(page, jpeg) {
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = "data:image/jpeg;base64," + b64;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let dark = 0, spread = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] + data[i + 1] + data[i + 2] < 300) dark++;
      spread = Math.max(spread, Math.abs(data[i] - data[i + 1]), Math.abs(data[i + 1] - data[i + 2]), Math.abs(data[i] - data[i + 2]));
    }
    return { dark, total: c.width * c.height, spread };
  }, Buffer.from(jpeg).toString("base64"));
}

// How many of a JPEG's pixels are dark, decoded by the browser.
function darkPixels(page, jpeg) {
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = "data:image/jpeg;base64," + b64;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] < 300) dark++;
    return { dark, total: c.width * c.height };
  }, Buffer.from(jpeg).toString("base64"));
}

// A 64x48 HEIC image (598 bytes): white, with a black block over its left half.
// No HEIC encoder runs in a browser, so it was made once from that synthetic image
// (no photo, no metadata) with pillow-heif 1.8.1 (libheif 1.23.6 and x265), 8-bit
// 4:2:0, quality 90, by a different libheif than the one heic2any bundles.
const HEIC_FIXTURE = Buffer.from(
  "AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAX1tZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAA" +
  "AERAAAEAAQAAAAABoQABAAAAAAAAALUAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAA5waXRtAAAAAAABAAAA/WlwcnAAAADd" +
  "aXBjbwAAAHZodmNDAQNwAAAAkAAAAAAAHvAA/P34+AAADwNgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAHroCQGEAAQAqQgEBA3AAAAMAkAAAAwAA" +
  "AwAeoCCBBZbq5Ka5uAhoMCAAAAMDIAAAAwAhYgABAAZEAcFzwIkAAAATY29scm5jbHgAAQANAAaAAAAAFGlzcGUAAAAAAAAAQAAAAEAAAAAoY2xh" +
  "cAAAAEAAAAABAAAAMAAAAAEAAAAAAAAAAv////AAAAACAAAAEHBpeGkAAAAAAwgICAAAABhpcG1hAAAAAAAAAAEAAQWBAgMFhAAAAL1tZGF0AAAA" +
  "sSgBrwY4ifLD6b/q/AjYYlf9/+mW+U1Ii2LDQ1tbz6scPu8/4B/d3+xWre8WfmoHqozNLJqzIW3gWW4J8EcNtWpPQanXPnujUGpIdep75z/5oIw6" +
  "Hoz33Guyje/f0MWfWW6NT3nUkOxMq82DMSiLdAZ++gXripNMqlTzbV5RR5wYJ9M8ZXE2l4+p31PCGXIaini47s9/1/zUbXyP5l5lxn/3oADvjc8X" +
  "8JWeMSxX1o+Dlg==", "base64");

// A JPEG drawn by the browser: white, with a black block over its left half.
function fixtureJpeg(page, w, h) {
  return fixtureImage(page, w, h, "image/jpeg");
}

// The same picture in another format the browser encodes (image/png, image/webp).
// With transparent, the right half is left transparent instead of white. With left,
// the left block is that CSS color instead of black.
async function fixtureImage(page, w, h, mime, { transparent = false, left = "#000" } = {}) {
  const b64 = await page.evaluate(([w, h, mime, transparent, left]) => {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d");
    if (!transparent) { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); }
    ctx.fillStyle = left; ctx.fillRect(0, 0, w / 2, h);
    return c.toDataURL(mime, 0.9).split(",")[1];
  }, [w, h, mime, transparent, left]);
  const bytes = Buffer.from(b64, "base64");
  const magic = { "image/jpeg": "ffd8", "image/png": "89504e47", "image/webp": "52494646" }[mime];
  expect(bytes.toString("hex").startsWith(magic), `the browser didn't encode a ${mime}`);
  return bytes;
}

function expect(ok, message) {
  if (!ok) throw new Error(message);
}

// The crop tools' picture: 2400x1600, four coloured quarters meeting at (1200, 800), so
// where the colours meet in a crop tells which part of the picture it holds.
const QUARTERS = { w: 2400, h: 1600 };
async function quartersPng(page) {
  const b64 = await page.evaluate(({ w, h }) => {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d");
    [["#f00", 0, 0], ["#0f0", 1, 0], ["#00f", 0, 1], ["#ff0", 1, 1]].forEach(([color, x, y]) => {
      ctx.fillStyle = color; ctx.fillRect(x * w / 2, y * h / 2, w / 2, h / 2);
    });
    return c.toDataURL("image/png").split(",")[1];
  }, QUARTERS);
  return Buffer.from(b64, "base64");
}
// A crop tool's page as the visitor sees it: the picture's box on screen (inside the canvas's
// border), the selection box as fractions of it, the size line and the live preview.
function cropState(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById("sourceCanvas"), r = canvas.getBoundingClientRect();
    const border = parseFloat(getComputedStyle(canvas).borderLeftWidth);
    const pic = { x: r.x + border, y: r.y + border, w: r.width - 2 * border, h: r.height - 2 * border };
    const el = document.getElementById("selectionBox"), b = el.getBoundingClientRect();
    const preview = document.getElementById("previewCanvas");
    const size = /(\d+) × (\d+) px/.exec(document.getElementById("dimNote").textContent);
    return {
      pic, internal: canvas.width,
      box: getComputedStyle(el).display === "none" ? null : { x0: (b.left - pic.x) / pic.w, y0: (b.top - pic.y) / pic.h, x1: (b.right - pic.x) / pic.w, y1: (b.bottom - pic.y) / pic.h },
      size: size && [+size[1], +size[2]],
      preview: getComputedStyle(preview).display === "none" ? null : preview.toDataURL("image/png"),
    };
  });
}
// The part of the four-colour picture a crop shows, from where its colours meet. A crop
// resized on export (Social Media Crop) needs the selected size, from the size line.
async function cropArea(page, src, size) {
  const m = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    const color = (x, y) => [0, 1, 2].map((i) => (data[(y * c.width + x) * 4 + i] > 128 ? 1 : 0)).join("");
    const first = color(0, 0);
    let x = 0, y = 0;
    while (x < c.width && color(x, 0) === first) x++;
    while (y < c.height && color(0, y) === first) y++;
    return { w: c.width, h: c.height, x, y, corners: [first, color(c.width - 1, 0), color(0, c.height - 1), color(c.width - 1, c.height - 1)].join(" ") };
  }, src);
  const [w, h] = size || [m.w, m.h];
  return { file: [m.w, m.h], corners: m.corners, x: QUARTERS.w / 2 - m.x * w / m.w, y: QUARTERS.h / 2 - m.y * h / m.h, w, h };
}
// Drags over the picture between two points given as fractions of it as shown (past 0 or 1
// is outside it), with the mouse or with one finger (real touch events, through CDP).
async function cropDrag(page, from, to, touch) {
  await page.locator("#sourceCanvas").scrollIntoViewIfNeeded();
  await pointerDrag(page, (await cropState(page)).pic, from, to, touch);
}
async function pointerDrag(page, pic, from, to, touch) {
  const at = ([fx, fy]) => ({ x: pic.x + fx * pic.w, y: pic.y + fy * pic.h });
  // Mouse positions are whole pixels: 0 and 1 mean the pixel on the canvas's 1 px border, at or just past the picture's edge.
  const edge = (f, v) => (f === 0 ? Math.floor(v) : f === 1 ? Math.ceil(v) : v);
  const path = [from, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2], to].map(at);
  path[0] = { x: edge(from[0], path[0].x), y: edge(from[1], path[0].y) };
  if (touch) {
    const cdp = await page.context().newCDPSession(page);
    const send = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    await send("touchStart", [path[0]]);
    await send("touchMove", [path[1]]);
    await send("touchMove", [path[2]]);
    await send("touchEnd", []);
    await cdp.detach();
  } else {
    await page.mouse.move(path[0].x, path[0].y);
    await page.mouse.down();
    await page.mouse.move(path[1].x, path[1].y);
    await page.mouse.move(path[2].x, path[2].y);
    await page.mouse.up();
  }
}
// want: the area in the picture's pixels {x, y, w, h}; tol: how far off each side may be.
function expectCrop(got, want, tol, label) {
  const near = (a, b, t) => Math.abs(a - b) <= t;
  const rect = (a) => `${Math.round(a.w)}x${Math.round(a.h)} at ${Math.round(a.x)},${Math.round(a.y)}`;
  // The preview is at most 320 px, so where its colours meet is only known to one of its pixels.
  for (const [what, a, t] of [["download", got.file, tol], ["live preview", got.preview, tol + want.w / got.preview.file[0]]]) {
    expect(a.corners === "100 010 001 110", `${label}: the ${what} doesn't hold all four colours (corners ${a.corners}), size line ${got.size.join(" x ")}`);
    expect(["x", "y", "w", "h"].every((k) => near(a[k], want[k], t)), `${label}: the ${what} is ${rect(a)}, not ${rect(want)}`);
  }
  const b = got.box, box = { x: b.x0 * QUARTERS.w, y: b.y0 * QUARTERS.h, w: (b.x1 - b.x0) * QUARTERS.w, h: (b.y1 - b.y0) * QUARTERS.h };
  expect(["x", "y", "w", "h"].every((k) => near(box[k], want[k], tol)), `${label}: the box covers ${rect(box)}, not ${rect(want)}`);
  expect(Math.min(b.x0, b.y0) > -0.002 && Math.max(b.x1, b.y1) < 1.002, `${label}: the box goes outside the picture (${JSON.stringify(b)})`);
}
// Both crop tools, at a computer's and a phone's width. preset() picks a proportion first.
// ratio is null for a free selection; out is the export size of a preset.
async function runCropTool(page, { cropped, presets }) {
  const png = await quartersPng(page);
  const lines = [];
  let last;
  for (const [width, height, width2, height2] of [[1280, 900, 800, 900], [390, 844, 844, 390]]) {
    await page.setViewportSize({ width, height });
    await page.reload({ waitUntil: "load" });
    await page.setInputFiles("#fileInput", { name: "quarters.png", mimeType: "image/png", buffer: png });
    await page.locator("#sourceCanvas").waitFor({ state: "visible", timeout: 30000 });
    const start = await cropState(page);
    expect(start.pic.w < start.internal - 10, `at ${width} px the canvas is shown at its own size (${start.pic.w} of ${start.internal}), so this case can't catch the bug`);
    // One screen pixel of the pointer, in the picture's pixels, twice over.
    const tol = 2 * QUARTERS.w / start.pic.w;
    const result = async () => {
      const s = await cropState(page);
      expect(s.box && s.size && s.preview, `at ${width} px nothing is selected after a drag`);
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.click("#cropBtn")]);
      const bytes = await readFile(await download.path());
      const file = await cropArea(page, "data:image/jpeg;base64," + bytes.toString("base64"), s.size);
      return { ...s, bytes, file, preview: await cropArea(page, s.preview, s.size) };
    };
    const checkFile = (got, label, out) => {
      const want = out || got.size;
      expect(got.file.file.join() === want.join(), `${label}: the file is ${got.file.file.join("x")}, not ${want.join("x")}`);
    };
    for (const { pick, out, middle, edges } of presets) {
      if (pick) await page.click(`#presetGrid .preset-btn:nth-child(${pick})`);
      const drag = async (label, d, touch) => {
        await cropDrag(page, d.from, d.to, touch);
        const got = await result();
        expectCrop(got, d.want, d.exact ? 2.5 : tol, `${label} at ${width} px`);
        checkFile(got, `${label} at ${width} px`, out);
        return got;
      };
      // Not from the middle's own corner: each drag also starts on top of the selection before it.
      const mid = await drag("middle", middle);
      // The same area after the window is resized or the phone turned, without a new drag.
      await page.setViewportSize({ width: width2, height: height2 });
      await page.waitForFunction((w) => Math.abs(document.getElementById("sourceCanvas").getBoundingClientRect().width - w) > 5, start.pic.w + 2, { timeout: 10000 });
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const turned = await result();
      expectCrop(turned, middle.want, tol, `middle after a resize to ${width2} px`);
      expect(turned.bytes.equals(mid.bytes), `the download changed after a resize from ${width} to ${width2} px`);
      await page.setViewportSize({ width, height });
      await page.waitForFunction((w) => Math.abs(document.getElementById("sourceCanvas").getBoundingClientRect().width - w) < 1, start.pic.w + 2, { timeout: 10000 });
      for (const [label, d] of Object.entries(edges)) await drag(label, { ...d, exact: true });
      last = await drag("touch", middle, true);
      lines.push(`${width} px${out ? ` ${out.join("x")}` : ""}: ${last.size.join("x")} of the middle, all four edges`);
      last = { got: last, want: middle.want, tol };
    }
    // A click alone selects nothing: no box, no preview, no size line.
    await cropDrag(page, [0.5, 0.5], [0.5, 0.5]);
    const none = await cropState(page);
    expect(!none.box && !none.preview && !none.size, `after a click at ${width} px the box, preview or size line still shows an area`);
  }
  const { got, want, tol } = last;
  const shifted = (a) => ({ ...a, x: a.x * 0.73, y: a.y * 0.73, w: a.w * 0.73, h: a.h * 0.73 });
  return `${cropped}; ${lines.join("; ")}; same file after a resize; mouse and touch; ` + [
    mustFail("a crop measured in the wrong pixels", () => expectCrop({ ...got, file: shifted(got.file) }, want, tol, "negative")),
    mustFail("a preview of another area", () => expectCrop({ ...got, preview: shifted(got.preview) }, want, tol, "negative")),
    mustFail("a box past the picture's edge", () => expectCrop({ ...got, box: { ...got.box, x1: 1.02 } }, want, 1e6, "negative")),
  ].join("; ");
}

// The Blur Area Tool's pictures: random grey cells, and in the middle a white plate with large
// and small black text. The page keeps the picture's pixels as window.__src for blurMeasure().
const BLUR_PHOTO = { w: 4000, h: 3000, cell: 20, big: 260, small: 60 };
const BLUR_SMALL = { w: 300, h: 200, cell: 10, big: 40, small: 14 };
async function blurPicture(page, { w, h, cell, big, small }) {
  const b64 = await page.evaluate(({ w, h, cell, big, small }) => {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    let seed = 7;
    for (let y = 0; y < h; y += cell) for (let x = 0; x < w; x += cell) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const v = 30 + (seed >> 12) % 190;
      ctx.fillStyle = `rgb(${v},${v},${v})`; ctx.fillRect(x, y, cell, cell);
    }
    const plate = { x: Math.round(w * 0.3), y: Math.round(h * 0.35), w: Math.round(w * 0.4), h: Math.round(h * 0.3) };
    ctx.fillStyle = "#fff"; ctx.fillRect(plate.x, plate.y, plate.w, plate.h);
    ctx.fillStyle = "#000"; ctx.textAlign = "center";
    ctx.font = `bold ${big}px sans-serif`; ctx.fillText("7KX 294", w / 2, plate.y + plate.h * 0.5, plate.w * 0.95);
    ctx.font = `${small}px sans-serif`; ctx.fillText("Calle Mayor 25, 3B", w / 2, plate.y + plate.h * 0.8, plate.w * 0.95);
    window.__src = { w, h, plate, data: ctx.getImageData(0, 0, w, h).data };
    return c.toDataURL("image/png").split(",")[1];
  }, { w, h, cell, big, small });
  return Buffer.from(b64, "base64");
}
// Compares a download with the picture it was made from: the part that changed (area), whether
// each block of the given size inside it is one flat colour, and the right one (the average of
// the picture there), how much the rest changed, how far apart the plate's text and background
// still are, and how far the live preview is from the download shrunk to the preview's size.
async function blurMeasure(page, jpeg, size) {
  return page.evaluate(async ([src, size]) => {
    const { w, h, plate, data: from } = window.__src;
    const img = new Image();
    img.src = src;
    await img.decode();
    if (img.naturalWidth !== w || img.naturalHeight !== h) return { wrongSize: `${img.naturalWidth}x${img.naturalHeight}` };
    const draw = (cw, ch) => {
      const c = document.createElement("canvas");
      c.width = cw; c.height = ch;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, cw, ch);
      return ctx.getImageData(0, 0, cw, ch).data;
    };
    const got = draw(w, h);
    const diff = (x, y) => Math.abs(got[(y * w + x) * 4 + 1] - from[(y * w + x) * 4 + 1]);
    // A row or column belongs to the area when over 6% of its pixels changed clearly.
    const span = (len, across, at) => {
      let first = -1, last = -1;
      for (let i = 0; i < len; i++) {
        let n = 0, all = 0;
        for (let j = 0; j < across; j += 3) { all++; if (at(i, j) > 24) n++; }
        if (n / all > 0.06) { if (first < 0) first = i; last = i; }
      }
      return [first, last + 1];
    };
    const [x0, x1] = span(w, h, (x, y) => diff(x, y));
    const [y0, y1] = span(h, w, (y, x) => diff(x, y));
    const area = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    // JPG compression mixes colours up to 16 px across an edge, so each block is read away from its sides.
    const inset = Math.min(18, Math.floor(size / 3));
    let blocks = 0, uneven = 0, wrong = 0;
    for (let by = y0; by < y1; by += size) for (let bx = x0; bx < x1; bx += size) {
      const ex = Math.min(bx + size, x1), ey = Math.min(by + size, y1);
      if (ex - bx < size || ey - by < size) continue;
      let sum = 0, n = 0, lo = 255, hi = 0;
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) { sum += from[(y * w + x) * 4 + 1]; n++; }
      for (let y = by + inset; y < ey - inset; y++) for (let x = bx + inset; x < ex - inset; x++) {
        const v = got[(y * w + x) * 4 + 1];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      blocks++;
      uneven = Math.max(uneven, hi - lo);
      wrong = Math.max(wrong, Math.abs((hi + lo) / 2 - sum / n));
    }
    let outside = 0, outsideSum = 0, outsideCount = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (x >= x0 - 18 && x < x1 + 18 && y >= y0 - 18 && y < y1 + 18) continue;
      const d = diff(x, y);
      if (d > outside) outside = d;
      outsideSum += d; outsideCount++;
    }
    // Text against background, line by line: the mean difference between dark and white pixels.
    const contrast = (data, a, b) => {
      let dark = 0, dn = 0, light = 0, ln = 0;
      for (let y = Math.round(plate.y + plate.h * a); y < plate.y + plate.h * b; y++) for (let x = plate.x; x < plate.x + plate.w; x++) {
        const i = (y * w + x) * 4 + 1;
        if (from[i] < 64) { dark += data[i]; dn++; } else if (from[i] > 192) { light += data[i]; ln++; }
      }
      return light / ln - dark / dn;
    };
    const lines = { big: [0.28, 0.52], small: [0.7, 0.85] };
    const text = Object.fromEntries(Object.entries(lines).map(([k, [a, b]]) => [k, { before: contrast(from, a, b), after: contrast(got, a, b) }]));
    const pc = document.getElementById("previewCanvas");
    const shown = pc.getContext("2d").getImageData(0, 0, pc.width, pc.height).data;
    const want = draw(pc.width, pc.height);
    let previewDiff = 0, pn = 0;
    for (let y = Math.ceil(y0 * pc.height / h); y < Math.floor(y1 * pc.height / h); y++) for (let x = Math.ceil(x0 * pc.width / w); x < Math.floor(x1 * pc.width / w); x++) {
      previewDiff += Math.abs(shown[(y * pc.width + x) * 4 + 1] - want[(y * pc.width + x) * 4 + 1]); pn++;
    }
    return { area, blocks, uneven, wrong, outside, outsideMean: outsideCount ? outsideSum / outsideCount : 0, text, preview: previewDiff / pn };
  }, ["data:image/jpeg;base64," + jpeg.toString("base64"), size]);
}
// The picture on screen (inside the canvas's border), and each area's box as fractions of it.
function blurState(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById("sourceCanvas"), r = canvas.getBoundingClientRect();
    const border = parseFloat(getComputedStyle(canvas).borderLeftWidth);
    const pic = { x: r.x + border, y: r.y + border, w: r.width - 2 * border, h: r.height - 2 * border };
    const boxes = [...document.querySelectorAll("#regionsOverlay .region-box")].map((el) => {
      const b = el.getBoundingClientRect();
      return { x0: (b.left - pic.x) / pic.w, y0: (b.top - pic.y) / pic.h, x1: (b.right - pic.x) / pic.w, y1: (b.bottom - pic.y) / pic.h };
    });
    return { pic, internal: canvas.width, boxes, count: document.getElementById("regionCount").textContent, preview: document.getElementById("previewCanvas").toDataURL() };
  });
}
// Waits until the picture has stood still for 10 frames (the 2.0 pages slide the tool in when a picture opens).
function pictureStill(page) {
  return page.evaluate(() => new Promise((done) => {
    let last = "", still = 0;
    const look = () => {
      const r = document.getElementById("sourceCanvas").getBoundingClientRect(), now = [r.x, r.y, r.width].join();
      still = now === last ? still + 1 : 0;
      last = now;
      if (still < 10) requestAnimationFrame(look); else done();
    };
    look();
  }));
}
function expectBlurBox(box, want, tol, label) {
  const sides = ["x0", "y0", "x1", "y1"];
  const show = (b) => sides.map((k) => b[k].toFixed(3)).join(", ");
  expect(sides.every((k) => Math.abs(box[k] - want[k]) <= tol), `${label}: the box covers ${show(box)} of the picture, not ${show(want)}`);
  expect(Math.min(box.x0, box.y0) > -0.002 && Math.max(box.x1, box.y1) < 1.002, `${label}: the box goes outside the picture (${show(box)})`);
}
// want: the marked area as fractions of the picture; tol: how far off each side may be, in its pixels.
function expectBlur(m, { w, h }, want, size, tol, label, { textGone = true } = {}) {
  expect(!m.wrongSize, `${label}: the download is ${m.wrongSize}, not ${w}x${h}`);
  expect(m.uneven <= 12, `${label}: a ${size} px block isn't one flat colour (its pixels differ by up to ${m.uneven}); large text contrast ${Math.round(m.text.big.before)} became ${Math.round(m.text.big.after)}`);
  const a = m.area, wa = { x: want.x0 * w, y: want.y0 * h, w: (want.x1 - want.x0) * w, h: (want.y1 - want.y0) * h };
  const show = (r) => `${Math.round(r.w)}x${Math.round(r.h)} at ${Math.round(r.x)},${Math.round(r.y)}`;
  expect(["x", "y", "w", "h"].every((k) => Math.abs(a[k] - wa[k]) <= tol), `${label}: the blurred part is ${show(a)}, not ${show(wa)}`);
  expect(m.blocks >= 1 && m.wrong <= 12, `${label}: a block's colour is ${m.wrong.toFixed(1)} away from the average of its ${size} px square (${m.blocks} blocks)`);
  expect(m.outsideMean <= 3 && m.outside <= 60, `${label}: pixels outside the area changed (by ${m.outsideMean.toFixed(1)} on average, ${m.outside} at most)`);
  if (textGone) for (const [k, t] of Object.entries(m.text)) expect(t.before > 200 && t.after < t.before * 0.3, `${label}: the ${k} text's contrast is still ${Math.round(t.after)} of ${Math.round(t.before)}`);
  expect(m.preview <= 6, `${label}: the live preview differs from the download by ${m.preview.toFixed(1)} on average`);
}
const BLUR_MIDDLE = { x0: 0.25, y0: 0.3, x1: 0.75, y1: 0.7 };
const BLUR_WHOLE = { x0: 0, y0: 0, x1: 1, y1: 1 };
async function runBlurTool(page) {
  const lines = [], whole = [];
  let last;
  const save = async () => {
    const [d] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.click("#applyBtn")]);
    return readFile(await d.path());
  };
  const resize = async (width, height, was) => {
    await page.setViewportSize({ width, height });
    await page.waitForFunction((w) => Math.abs(document.getElementById("sourceCanvas").getBoundingClientRect().width - w) > 5, was, { timeout: 10000 });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  const strength = (v) => page.evaluate((v) => { const s = document.getElementById("intensitySlider"); s.value = v; s.dispatchEvent(new Event("input")); }, v);
  for (const [width, height, width2, height2] of [[1280, 900, 800, 900], [390, 844, 844, 390]]) {
    for (const pic of [BLUR_PHOTO, BLUR_SMALL]) {
      const name = `${pic.w}x${pic.h} at ${width} px`;
      const sizeOf = (slider) => Math.round(slider * Math.max(1, Math.max(pic.w, pic.h) / 460));
      await page.setViewportSize({ width, height });
      await page.reload({ waitUntil: "load" });
      const load = async () => page.setInputFiles("#fileInput", { name: "photo.png", mimeType: "image/png", buffer: await blurPicture(page, pic) });
      await load();
      await page.locator("#sourceCanvas").waitFor({ state: "visible", timeout: 30000 });
      const start = await blurState(page);
      const px = pic.w / start.pic.w; // one screen pixel, in the picture's pixels
      const tol = 2 * px + 3, boxTol = 2 / Math.min(start.pic.w, start.pic.h);
      const mark = async (from, to, touch) => {
        await page.locator("#sourceCanvas").scrollIntoViewIfNeeded();
        await pictureStill(page);
        await pointerDrag(page, (await blurState(page)).pic, from, to, touch);
      };
      const check = async (want, slider, label, options) => {
        const s = await blurState(page);
        expectBlurBox(s.boxes.at(-1), want, boxTol, label);
        const bytes = await save();
        const m = await blurMeasure(page, bytes, sizeOf(slider));
        expectBlur(m, pic, want, sizeOf(slider), tol, label, options);
        last = { m, pic, want, size: sizeOf(slider), tol, box: s.boxes.at(-1), boxTol };
        return bytes;
      };
      const clear = () => page.click("#clearBtn");
      await mark([0.25, 0.3], [0.75, 0.7]);
      const middle = await check(BLUR_MIDDLE, 12, `middle, ${name}`);
      const kept = last;
      lines.push(`${name}: ${sizeOf(12)} px blocks, text contrast ${Object.values(last.m.text).map((t) => `${Math.round(t.before)} to ${Math.round(t.after)}`).join(" and ")}`);
      if (pic === BLUR_PHOTO) {
        // The same areas after the window is resized or the phone turned, then a second area marked at the new size.
        await page.locator("#canvasWrap").scrollIntoViewIfNeeded();
        await resize(width2, height2, start.pic.w + 2);
        expectBlurBox((await blurState(page)).boxes[0], BLUR_MIDDLE, boxTol, `after a resize from ${width} to ${width2} px`);
        expect((await save()).equals(middle), `the download changed after a resize from ${width} to ${width2} px`);
        await mark([0.05, 0.05], [0.2, 0.2]);
        const two = await blurState(page);
        expect(two.boxes.length === 2 && /2/.test(two.count), `after a second area there are ${two.boxes.length} boxes and the count says "${two.count}"`);
        expectBlurBox(two.boxes[1], { x0: 0.05, y0: 0.05, x1: 0.2, y1: 0.2 }, 2 / Math.min(two.pic.w, two.pic.h), `a second area at ${width2} px`);
        await page.click("#undoBtn");
        const one = await blurState(page);
        expect(one.boxes.length === 1 && /1/.test(one.count), `after Undo there are ${one.boxes.length} boxes and the count says "${one.count}"`);
        expect((await save()).equals(middle), "the download after Undo isn't the one before the second area");
        await clear();
        const none = await blurState(page);
        expect(!none.boxes.length && none.count === start.count && none.preview === start.preview, `after Clear All there are ${none.boxes.length} boxes, the count says "${none.count}", and the preview is ${none.preview === start.preview ? "clean" : "still blurred"}`);
        await resize(width, height, none.pic.w + 2);
        await strength(30);
        await mark([0.25, 0.3], [0.75, 0.7]);
        await check(BLUR_MIDDLE, 30, `strength 30, ${name}`);
        await strength(12);
        await clear();
      } else await clear();
      // All four edges can be reached, and a drag past them stops there.
      await mark([0, 0], [1.1, 1.1]);
      const all = await check(BLUR_WHOLE, 12, `top left to past the bottom right, ${name}`);
      if (pic === BLUR_PHOTO) whole.push(all);
      await clear();
      await mark([1, 1], [-0.03, -0.1]);
      expect((await check(BLUR_WHOLE, 12, `bottom right to past the top left, ${name}`)).equals(all), `${name}: the whole picture marked from the other corner gives another file`);
      await clear();
      await mark([0.25, 0.3], [0.75, 0.7], true);
      await check(BLUR_MIDDLE, 12, `touch, ${name}`);
      await clear();
      await mark([0.5, 0.5], [0.5, 0.5]);
      expect(!(await blurState(page)).boxes.length, `${name}: a click alone marked an area`);
      last = kept;
    }
  }
  expect(whole[0].equals(whole[1]), "the same photo, area and strength give another download on a phone than on a computer");
  const { m, pic, want, size, tol, box, boxTol } = last;
  const bad = (change) => () => expectBlur({ ...m, ...change }, pic, want, size, tol, "negative");
  return `${lines.join("; ")}; preview matches; same file after a resize and on both screens; edges, touch, Undo, Clear All and the count; ` + [
    mustFail("blocks that aren't flat", bad({ uneven: 60 })),
    mustFail("another part blurred", bad({ area: { ...m.area, x: m.area.x + 2 * tol } })),
    mustFail("pixels changed outside", bad({ outside: 120 })),
    mustFail("a preview unlike the download", bad({ preview: 15 })),
    mustFail("text left readable", bad({ text: { ...m.text, big: { before: 250, after: 200 } } })),
    mustFail("a box past the picture's edge", () => expectBlurBox({ ...box, x1: 1.02 }, { ...want, x1: 1.02 }, boxTol, "negative")),
  ].join("; ");
}

// One JPEG segment: FF, the marker, the length, the data.
function jpegSegment(marker, data) {
  const head = Buffer.from([0xFF, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
}
// A phone's EXIF: camera make, orientation and a GPS position (big-endian TIFF).
const CAMERA = "OrisodTestCamera";
function cameraExif(orientation) {
  const t = Buffer.alloc(170);
  const entry = (at, tag, type, count, value) => { t.writeUInt16BE(tag, at); t.writeUInt16BE(type, at + 2); t.writeUInt32BE(count, at + 4); if (type === 3) t.writeUInt16BE(value, at + 8); else if (Buffer.isBuffer(value)) value.copy(t, at + 8); else t.writeUInt32BE(value, at + 8); };
  t.write("MM\0*", 0, "latin1"); t.writeUInt32BE(8, 4);
  t.writeUInt16BE(3, 8);
  entry(10, 0x010F, 2, CAMERA.length + 1, 50);
  entry(22, 0x0112, 3, 1, orientation);
  entry(34, 0x8825, 4, 1, 68);
  t.write(CAMERA, 50, "latin1");
  t.writeUInt16BE(4, 68);
  entry(70, 1, 2, 2, Buffer.from("N\0"));
  entry(82, 2, 5, 3, 122);
  entry(94, 3, 2, 2, Buffer.from("W\0"));
  entry(106, 4, 5, 3, 146);
  [40, 1, 41, 1, 4242, 100, 73, 1, 59, 1, 777, 100].forEach((v, i) => t.writeUInt32BE(v, 122 + i * 4));
  return Buffer.concat([Buffer.from("Exif\0\0", "latin1"), t]);
}
const GPS_BYTES = cameraExif(1).subarray(6 + 122, 6 + 170); // the latitude and longitude as stored
const PRIVATE_DATA = { "EXIF": "Exif\0", "the camera's name": CAMERA, "the GPS position": GPS_BYTES, "XMP": "ns.adobe.com/xap", "IPTC": "Photoshop 3.0", "a comment": "OrisodTestComment" };
const ICC_TEST = Buffer.from("ICC_PROFILE\0\x01\x01OrisodTestProfile", "latin1");
// The same JPEG as a phone or an editor would save it: EXIF, XMP, IPTC, a colour profile, a
// comment, and after its end a second photo with an EXIF of its own (as in MPF files).
function withPrivateData(jpeg, orientation) {
  return Buffer.concat([
    jpeg.subarray(0, 2), jpegSegment(0xE1, cameraExif(orientation)),
    jpegSegment(0xE1, Buffer.from(`http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><tiff:Make>${CAMERA}</tiff:Make></x:xmpmeta>`, "latin1")),
    jpegSegment(0xE2, ICC_TEST), jpegSegment(0xED, Buffer.from("Photoshop 3.0\x008BIM\x04\x04\0\0\0\0", "latin1")), jpegSegment(0xFE, Buffer.from("OrisodTestComment")),
    jpeg.subarray(2), jpeg.subarray(0, 2), jpegSegment(0xE1, cameraExif(orientation)), jpeg.subarray(2),
  ]);
}
// The four-colour picture (red, green / blue, yellow; w x h once upright) stored turned, so that
// the given EXIF orientation puts it upright.
const turnedJpeg = (page, w, h, orientation) => browserImage(page, w, h, orientation, "image/jpeg");
async function browserImage(page, w, h, orientation, type) {
  const b64 = await page.evaluate(([w, h, o, type]) => {
    const c = document.createElement("canvas");
    c.width = o > 4 ? h : w; c.height = o > 4 ? w : h;
    const ctx = c.getContext("2d");
    // From the upright picture to the stored one, for each orientation.
    ctx.setTransform(...[[1, 0, 0, 1, 0, 0], [-1, 0, 0, 1, w, 0], [-1, 0, 0, -1, w, h], [1, 0, 0, -1, 0, h], [0, 1, 1, 0, 0, 0], [0, -1, 1, 0, 0, w], [0, -1, -1, 0, h, w], [0, 1, -1, 0, h, 0]][o - 1]);
    [["#f00", 0, 0], ["#0f0", 1, 0], ["#00f", 0, 1], ["#ff0", 1, 1]].forEach(([color, x, y]) => { ctx.fillStyle = color; ctx.fillRect(x * w / 2, y * h / 2, w / 2, h / 2); });
    return c.toDataURL(type, 0.95).split(",")[1];
  }, [w, h, orientation, type]);
  return Buffer.from(b64, "base64");
}
// An image file as the browser shows it: its size, and the colours pdfQuarters() reads.
function imageQuarters(page, bytes) {
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const at = (fx, fy) => [...ctx.getImageData(Math.floor(c.width * fx), Math.floor(c.height * fy), 1, 1).data.slice(0, 3)];
    return { size: `${c.width}x${c.height}`, quarters: [at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)], centre: [at(0.46, 0.46), at(0.54, 0.46), at(0.46, 0.54), at(0.54, 0.54)] };
  }, bytes.toString("base64"));
}
// Each page of a PDF as the site's PDF.js draws it: its size, and the colour at the middle of its four quarters. With
// an area ({ x, y, w, h } in points from the page's top left, one per page), the same for that part of the page.
async function pdfQuarters(page, bytes, areas = null) {
  if (!(await page.evaluate(() => typeof window.pdfjsLib === "object"))) await page.addScriptTag({ url: PDFJS });
  return page.evaluate(async ([b64, worker, areas]) => {
    pdfjsLib.GlobalWorkerOptions.workerSrc = worker;
    const pdf = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), isEvalSupported: false }).promise;
    const out = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const p = await pdf.getPage(n), viewport = p.getViewport({ scale: 1 });
      const c = document.createElement("canvas");
      c.width = viewport.width; c.height = viewport.height;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      await p.render({ canvasContext: ctx, viewport }).promise;
      const area = areas?.[n - 1] || { x: 0, y: 0, w: c.width, h: c.height };
      // The middle value of the 7 x 7 pixels around a point, so a thin line or a letter drawn over the picture doesn't count.
      const at = (fx, fy) => {
        const d = ctx.getImageData(Math.floor(area.x + area.w * fx) - 3, Math.floor(area.y + area.h * fy) - 3, 7, 7).data;
        return [0, 1, 2].map((k) => [...Array(49)].map((_, i) => d[i * 4 + k]).sort((a, b) => a - b)[24]);
      };
      // Just inside each quarter's corner at the centre, too: the colours must meet in the middle of the page.
      out.push({ size: `${viewport.width}x${viewport.height}`, quarters: [at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)], centre: [at(0.46, 0.46), at(0.54, 0.46), at(0.46, 0.54), at(0.54, 0.54)] });
    }
    return out;
  }, [bytes.toString("base64"), PDFJS_WORKER, areas]);
}
const UPRIGHT = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]];
function expectUpright(got, size, label, colors = UPRIGHT, tol = 30) {
  expect(got.size === size, `${label}: the page is ${got.size}, not ${size}`);
  for (const where of ["quarters", "centre"])
    expect(got[where].every((c, i) => c.every((v, k) => Math.abs(v - colors[i][k]) <= tol)), `${label}: the page's ${where} are ${got[where].map((c) => c.join(",")).join(" | ")}, not ${colors.map((c) => c.join(",")).join(" | ")}`);
}
function expectNoPrivateData(bytes, label) {
  const found = Object.entries(PRIVATE_DATA).filter(([, what]) => bytes.includes(Buffer.isBuffer(what) ? what : Buffer.from(what, "latin1"))).map(([k]) => k);
  expect(!found.length, `${label} still holds ${found.join(", ")}`);
}
// 80x60 four-colour JPEGs the browser can't write: CMYK (with Adobe's marker, as Photoshop saves it) and greyscale.
const CMYK_JPEG = Buffer.from("/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwAFAwQEBAMFBAQEBQUFBgcMCAcHBwcPCwsJDBEPEhIRDxERExYcFxMUGhURERghGBodHR8fHxMXIiQiHiQcHh8e/8AAFAgAPABQBEMRAE0RAFkRAEsRAP/EABcAAQEBAQAAAAAAAAAAAAAAAAAJCAf/xAAaEAEAAQUAAAAAAAAAAAAAAAAABAcYVqXT/9oADgRDAE0AWQBLAAA/ANlsZMZNlgAAAACM6zAAAAAACzCM4AAAAACM6zAAAAAACzCM4AAAAACM6zAAAAAACmV0dCc51M3ijO7Na5XbBttC7BdHQnOdTN4ha5XbBttC7BdHQnOdTN4ha5XbBttC7BdHQnOdTN4ha5XbBttC7BdHQnOdTN4ha5XbBttC7DGdrldsG20Lssw4yFrldsG20LsAWuV2wbbQuwBa5XbBttC7AFrldsG20LsA4yjOswAAAAACzCzCM4AAAAAIzozrMAAAAAAswswjOAAAAACM6M6zAAAAAALMLMIzgAAAAAjOjOswAAAAACzCzCM4AAAAAP/Z", "base64");
const GREY_JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/wAALCAA8AFABAREA/8QAFwABAQEBAAAAAAAAAAAAAAAAAAkHCP/EAB8QAQAABAcAAAAAAAAAAAAAAAACAwWjBhUWVFXR0v/aAAgBAQAAPwDLABuwAwkAbsAMJAG7ADnbPqTu7cXRn1J3duLoz6k7u3F0Z9Sd3bi6M+pO7txdOqNHYj46/L9GjsR8dfl+jR2I+Ovy/Ro7EfHX5fo0diPjr8v04fAFOwBMQAU7AExABTsATEAFOwB//9k=", "base64");
async function runJpgToPdfPhotos(page) {
  // What the PDF's image must keep of a JPEG that isn't redrawn: its tables and picture data, byte for byte.
  const picture = (jpeg) => jpeg.subarray(jpeg.indexOf(Buffer.from([0xFF, 0xDB])));
  const plain = {}, files = [];
  for (let o = 1; o <= 8; o++) {
    plain[o] = await turnedJpeg(page, 400, 300, o);
    files.push({ label: `orientation ${o}`, size: "400x300", kept: o === 1 && plain[o], buffer: withPrivateData(plain[o], o) });
  }
  files.push({ label: "orientation 6, upright shape", size: "300x400", buffer: withPrivateData(await turnedJpeg(page, 300, 400, 6), 6) });
  const greys = [76, 150, 29, 226].map((v) => [v, v, v]);
  files.push({ label: "CMYK", size: "80x60", kept: CMYK_JPEG, tol: 110, // PDF.js shows CMYK as ink would print it, duller than the screen's colours
     buffer: withPrivateData(CMYK_JPEG, 1) });
  files.push({ label: "greyscale", size: "80x60", kept: GREY_JPEG, colors: greys, buffer: withPrivateData(GREY_JPEG, 1) });
  files.push({ label: "greyscale, orientation 3", size: "80x60", colors: [...greys].reverse(), buffer: withPrivateData(GREY_JPEG, 3) });
  for (const f of files) expectAll(PRIVATE_DATA, f);
  function expectAll(what, f) { for (const [k, v] of Object.entries(what)) expect(f.buffer.includes(Buffer.isBuffer(v) ? v : Buffer.from(v, "latin1")), `the test photo (${f.label}) has no ${k}`); }
  await page.setInputFiles("#fileInput", files.map((f, i) => ({ name: `photo${i + 1}.jpg`, mimeType: "image/jpeg", buffer: f.buffer })));
  await page.click("#convertBtn");
  const link = page.locator('#result a[download="photo1-orisod.pdf"]');
  await link.waitFor({ timeout: 30000 });
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
  const bytes = await readFile(await download.path());
  const drawn = await pdfQuarters(page, bytes);
  expect(drawn.length === files.length, `the PDF has ${drawn.length} pages, not ${files.length}`);
  files.forEach((f, i) => expectUpright(drawn[i], f.size, f.label, f.colors, f.tol));
  expectNoPrivateData(bytes, "the PDF");
  const jpegs = pdfJpegs(bytes);
  expect(jpegs.length === files.length, `the PDF holds ${jpegs.length} JPEGs, not ${files.length}`);
  files.forEach((f, i) => {
    const size = jpegSize(jpegs[i]);
    expect(size && `${size.w}x${size.h}` === f.size, `${f.label}: the image in the PDF is ${size?.w}x${size?.h}, not ${f.size}`);
    if (!f.kept) return;
    expect(picture(jpegs[i]).equals(picture(f.kept)), `${f.label}: an upright photo was re-encoded`);
    expect(jpegs[i].includes(ICC_TEST), `${f.label}: the colour profile is gone`);
  });
  // A photo that has to be redrawn goes in with at most 16 million pixels (some phones hold no more), on a page of its full size.
  await page.reload({ waitUntil: "load" });
  await page.setInputFiles("#fileInput", { name: "big.jpg", mimeType: "image/jpeg", buffer: withPrivateData(await turnedJpeg(page, 5000, 3600, 6), 6) });
  await page.click("#convertBtn");
  const bigLink = page.locator('#result a[download="big-orisod.pdf"]');
  await bigLink.waitFor({ timeout: 60000 });
  const big = (await savedFrom(page, () => bigLink.click())).bytes, bigSize = jpegSize(pdfJpegs(big)[0]);
  const expectCapped = ({ w, h }) => expect(w * h <= 16e6 && w * h > 15.9e6 && Math.abs(w / h - 5000 / 3600) < 0.001, `the 18-megapixel photo is ${w}x${h} in the PDF, not just under 16 million pixels`);
  expectCapped(bigSize);
  expectUpright((await pdfQuarters(page, big))[0], "5000x3600", "the 18-megapixel photo");
  expectNoPrivateData(big, "the 18-megapixel photo's PDF");
  return `8 orientations upright on 400x300 pages, a tall photo on 300x400, CMYK and greyscale right; upright photos keep their picture data and colour profile; an 18-megapixel turned photo goes in as ${bigSize.w}x${bigSize.h}; no EXIF, GPS, XMP, IPTC or comment in the PDF; ` + [
    mustFail("a photo over 16 million pixels", () => expectCapped({ w: 5000, h: 3600 })),
    mustFail("a photo on its side", () => expectUpright({ ...drawn[0], quarters: [2, 0, 3, 1].map((k) => drawn[0].quarters[k]) }, "400x300", "negative")),
    mustFail("a PDF with EXIF", () => expectNoPrivateData(Buffer.concat([bytes, files[0].buffer]), "negative")),
  ].join("; ");
}

// The camera, GPS and caption data of a PNG or a WebP: EXIF (with the orientation), XMP and, in the PNG, plain and
// compressed texts. Both hold the browser's own copy of the four-colour picture.
const PNG_NOTE = "OrisodTestComment, compressed";
async function privatePng(page, w, h, orientation) {
  const png = await browserImage(page, w, h, orientation, "image/png");
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const text = (s) => Buffer.from(s, "latin1");
  return Buffer.concat([
    png.subarray(0, 33), // the signature and IHDR
    chunk("eXIf", cameraExif(orientation).subarray(6)),
    chunk("tEXt", text(`Make\0${CAMERA}`)), chunk("zTXt", Buffer.concat([text("Comment\0\0"), deflateSync(text(PNG_NOTE))])),
    chunk("iTXt", text(`XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta xmlns:tiff="http://ns.adobe.com/xap/1.0/"><tiff:Make>${CAMERA}</tiff:Make></x:xmpmeta>`)),
    png.subarray(33),
  ]);
}
async function privateWebp(page, w, h, orientation) {
  const webp = await browserImage(page, w, h, orientation, "image/webp");
  const turned = orientation > 4, stored = turned ? [h, w] : [w, h];
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, "latin1"); head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
  };
  // The picture's own chunk (VP8 or VP8L), after the browser's VP8X header and colour profile if it wrote them.
  const kept = [];
  for (let at = 12; at + 8 <= webp.length;) {
    const type = webp.toString("latin1", at, at + 4), size = webp.readUInt32LE(at + 4);
    if (/^VP8[ L]$/.test(type)) kept.push(chunk(type, webp.subarray(at + 8, at + 8 + size)));
    at += 8 + size + (size % 2);
  }
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x08 | 0x04; // EXIF and XMP
  vp8x.writeUIntLE(stored[0] - 1, 4, 3); vp8x.writeUIntLE(stored[1] - 1, 7, 3);
  const body = Buffer.concat([Buffer.from("WEBP"), chunk("VP8X", vp8x), ...kept, chunk("EXIF", cameraExif(orientation)),
    chunk("XMP ", Buffer.from(`<x:xmpmeta xmlns:tiff="http://ns.adobe.com/xap/1.0/"><tiff:Make>${CAMERA}</tiff:Make></x:xmpmeta>`))]);
  const head = Buffer.alloc(8);
  head.write("RIFF", 0, "latin1"); head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}
// The hidden data anywhere in a file: as stored, or inside any part of it that is compressed (a PDF's streams, a PNG's
// compressed texts).
function unpacked(bytes) {
  const parts = [bytes];
  const raw = bytes.toString("latin1");
  for (const m of raw.matchAll(/stream\r?\n/g)) {
    if (raw.startsWith("end", m.index - 3)) continue;
    try { parts.push(inflateSync(bytes.subarray(m.index + m[0].length, raw.indexOf("endstream", m.index + m[0].length)))); } catch {}
  }
  for (let at = 8; bytes[0] === 0x89 && at + 12 <= bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    const type = raw.slice(at + 4, at + 8), data = bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at));
    if (type === "zTXt") parts.push(inflateSync(data.subarray(data.indexOf(0) + 2)));
  }
  return parts;
}
// The photos of the calendar and EXIF Remover cases: the four-colour picture as JPEGs in the 8 EXIF orientations, and as
// a PNG and a WebP, each stored upright and turned, all with GPS and camera data. Browsers turn a JPEG and a PNG the way
// their orientation says, but none turned a WebP when this was written (Chromium, Firefox and WebKit, 2026-12-31): size
// and colors are how this browser shows each photo, which is how the tools must save it.
const SIDEWAYS = [1, 3, 0, 2].map((i) => UPRIGHT[i]); // orientation 6, not turned
async function privatePhotos(page) {
  const photos = [];
  for (let o = 1; o <= 8; o++) {
    const plain = await turnedJpeg(page, 400, 300, o);
    photos.push({ label: `JPG, orientation ${o}`, name: `photo${o}.jpg`, mimeType: "image/jpeg", buffer: withPrivateData(plain, o), kept: o === 1 && plain });
  }
  for (const o of [1, 6]) photos.push({ label: `WebP, orientation ${o}`, name: `photo${o}.webp`, mimeType: "image/webp", buffer: await privateWebp(page, 400, 300, o) });
  for (const o of [1, 6]) photos.push({ label: `PNG, orientation ${o}`, name: `photo${o}.png`, mimeType: "image/png", buffer: await privatePng(page, 400, 300, o) });
  for (const f of photos)
    for (const k of ["the camera's name", "the GPS position", "XMP"])
      expect(f.buffer.includes(PRIVATE_DATA[k]), `the test photo (${f.label}) has no ${k}`);
  for (const f of photos) {
    const shown = await imageQuarters(page, f.buffer);
    f.turned = !(f.label === "WebP, orientation 6" && shown.size === "300x400");
    [f.w, f.h, f.colors] = f.turned ? [400, 300, UPRIGHT] : [300, 400, SIDEWAYS];
    expectUpright(shown, `${f.w}x${f.h}`, `${f.label}, as the browser shows the file`, f.colors);
  }
  expect(unpacked(photos.at(-1).buffer).some((p) => p.includes(PNG_NOTE)), "the test PNG has no compressed text");
  return photos;
}
function expectNoneInside(bytes, label) {
  unpacked(bytes).forEach((part, i) => expectNoPrivateData(part, i ? `${label} (a compressed part)` : label));
}
// Both calendars, a photo in each of the 12 months, with the photo on top and as the background.
async function runCalendarPhotos(page) {
  const photos = await privatePhotos(page);
  for (let i = 0; i < photos.length; i++) {
    const slot = page.locator(".photo-slot").nth(i);
    await slot.waitFor({ timeout: 30000 });
    const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 10000 }), slot.click()]);
    await chooser.setFiles({ name: photos[i].name, mimeType: photos[i].mimeType, buffer: photos[i].buffer });
    await slot.locator("img").waitFor({ timeout: 10000 });
  }
  // The page's own preview of each photo: its size and the colours in its quarters, as the slot shows them.
  const shown = [];
  for (let i = 0; i < photos.length; i++) {
    const slot = page.locator(".photo-slot").nth(i);
    const size = await slot.locator("img").evaluate((img) => `${img.naturalWidth}x${img.naturalHeight}`);
    const b64 = (await slot.screenshot()).toString("base64");
    shown.push(await page.evaluate(async ([b64, size]) => {
      const img = new Image();
      img.src = "data:image/png;base64," + b64;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width; c.height = img.height;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const at = (fx, fy) => [...ctx.getImageData(Math.floor(c.width * fx), Math.floor(c.height * fy), 1, 1).data.slice(0, 3)];
      return { size, quarters: [at(0.3, 0.35), at(0.7, 0.35), at(0.3, 0.7), at(0.7, 0.7)], centre: [at(0.42, 0.42), at(0.58, 0.42), at(0.42, 0.58), at(0.58, 0.58)] };
    }, [b64, size]));
    expectUpright(shown[i], `${photos[i].w}x${photos[i].h}`, `${photos[i].label}, in the page's preview`, photos[i].colors);
  }
  // Where a photo is on its page: centred, 200 points tall and 90 from the top; or centred and filling the page.
  const fill = ({ w, h }, scale) => ({ x: (612 - w * scale) / 2, w: w * scale, h: h * scale });
  const layouts = {
    top: { area: (f) => ({ ...fill(f, 200 / f.h), y: 90 }), shade: 1 },
    background: { area: (f) => { const a = fill(f, Math.max(612 / f.w, 792 / f.h)); return { ...a, y: (792 - a.h) / 2 }; }, shade: 0.55 }, // darkened by 45%
  };
  let last;
  for (const [layout, { area, shade }] of Object.entries(layouts)) {
    const colors = (f) => f.colors.map((c) => c.map((v) => Math.round(v * shade)));
    await page.click(`.layout-pick [data-layout="${layout}"]`);
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.click("#downloadBtn")]).catch(async (e) => {
      throw new Error(`${layout} layout: no PDF; the page says "${await page.textContent("#genError")}" (${e.message.split("\n")[0]})`);
    });
    const bytes = await readFile(await download.path());
    await page.locator("#downloadBtn:not([disabled])").waitFor({ timeout: 10000 });
    const drawn = await pdfQuarters(page, bytes, photos.map(area));
    expect(drawn.length === 12 || drawn.length === 13, `${layout} layout: the PDF has ${drawn.length} pages`);
    photos.forEach((f, i) => expectUpright(drawn[i], "612x792", `${f.label}, ${layout} layout`, colors(f)));
    expectNoneInside(bytes, `the PDF (${layout} layout)`);
    if (layout === "top") {
      // An upright photo isn't re-encoded: its tables and picture data, and its colour profile, are those of the file.
      const first = pdfJpegs(bytes)[0], picture = (jpeg) => jpeg.subarray(jpeg.indexOf(Buffer.from([0xFF, 0xDB])));
      expect(first && picture(first).equals(picture(photos[0].kept)) && first.includes(ICC_TEST), "an upright JPG was re-encoded or lost its colour profile");
    }
    last = { drawn, bytes, colors: colors(photos[0]) };
  }
  // Both calendars, in both languages, hold the same copy of this code.
  const copies = await Promise.all(["", "es/"].flatMap((l) => ["", "hebrew-"].map(async (h) => {
    const html = (await readFile(`${REPO_ROOT}/${l}${h}calendar-generator/index.html`, "utf-8")).replace(/\r/g, "");
    return html.slice(html.indexOf("// What pdf-lib can embed of a photo"), html.indexOf("async function generatePdf("));
  })));
  expect(copies[0].includes("function cleanImage(") && copies.every((c) => c === copies[0]), "the photo code differs between the four calendar pages");
  const packed = Buffer.concat([last.bytes, Buffer.from("\nstream\n"), deflateSync(cameraExif(1)), Buffer.from("\nendstream\n")]);
  return `JPGs in the 8 orientations, WebP and PNG with and without a turn: upright on the page, on top and as background, as in the page's preview${photos.every((f) => f.turned) ? "" : " (the browser doesn't turn a WebP)"}; no EXIF, GPS, XMP, IPTC or comment in the PDF or its compressed streams; the upright JPG kept its picture data; ` + [
    mustFail("a photo on its side", () => expectUpright({ ...last.drawn[0], quarters: [2, 0, 3, 1].map((k) => last.drawn[0].quarters[k]) }, "612x792", "negative", last.colors)),
    mustFail("GPS inside a compressed stream", () => expectNoneInside(packed, "negative")),
  ].join("; ");
}
// The same photos through EXIF Remover: the clean copy has the size and look of the photo as shown, and no hidden data.
async function runExifRemoverPhotos(page, lang, ctl) {
  const photos = await privatePhotos(page);
  let last;
  for (const [i, f] of photos.entries()) {
    // Chromium lets a page start 10 downloads a second and silently drops the rest, and the 12 photos can be that fast: the
    // second half goes through a fresh copy of the tool's page, which starts its own count.
    if (i === 6) page = await ctl.freshPage();
    await page.evaluate(() => { document.getElementById("result").innerHTML = ""; });
    await page.setInputFiles("#fileInput", { name: f.name, mimeType: f.mimeType, buffer: f.buffer });
    await page.locator("#removeBtn:not([disabled])").waitFor({ timeout: 10000 });
    await page.click("#removeBtn");
    const link = page.locator("#result a[download]");
    await link.waitFor({ timeout: 10000 });
    const { bytes } = await savedFrom(page, () => link.click());
    const got = await imageQuarters(page, bytes);
    expectUpright(got, `${f.w}x${f.h}`, f.label, f.colors);
    expectNoneInside(bytes, `the clean copy (${f.label})`);
    last = { got, bytes };
  }
  return `JPGs in the 8 orientations, WebP and PNG with and without a turn: each clean copy is as the browser shows the photo (JPG and PNG upright, 400x300), with no EXIF, GPS, XMP, IPTC or comment; ` + [
    mustFail("a copy on its side", () => expectUpright({ ...last.got, size: "300x400" }, "400x300", "negative")),
    mustFail("a copy with GPS", () => expectNoneInside(photos.at(-1).buffer, "negative")),
  ].join("; ");
}

// EXIF strings and a file name that look like HTML, for the Image Metadata Viewer case.
const XSS_EXIF = {
  make: '<img src=x onerror="window.__xss=1">',
  model: "<script>window.__xss=2</script>",
  software: '<b id="xssBold">bold</b>',
  dateTime: '<svg onload="window.__xss=3"></svg>',
};
const XSS_FILE_NAME = "<img src=x onerror=window.__xss=4>.jpg";
// Puts an EXIF APP1 segment (big-endian TIFF, one IFD of ASCII tags, sorted by tag) right
// after a JPEG's SOI marker. fields: [[tag, ascii text], ...].
function withExif(jpeg, fields) {
  const sorted = [...fields].sort((a, b) => a[0] - b[0]);
  const dataStart = 8 + 2 + sorted.length * 12 + 4;
  const strings = sorted.map(([, text]) => Buffer.concat([Buffer.from(text, "latin1"), Buffer.from([0])]));
  const tiff = Buffer.alloc(dataStart + strings.reduce((n, s) => n + s.length, 0));
  tiff.write("MM", 0, "latin1");
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(sorted.length, 8);
  let at = dataStart;
  sorted.forEach(([tag], i) => {
    const e = 10 + i * 12;
    tiff.writeUInt16BE(tag, e);
    tiff.writeUInt16BE(2, e + 2);
    tiff.writeUInt32BE(strings[i].length, e + 4);
    tiff.writeUInt32BE(at, e + 8);
    strings[i].copy(tiff, at);
    at += strings[i].length;
  });
  const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const head = Buffer.from([0xFF, 0xE1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
}

const PDFJS = "/assets/vendor/pdfjs/3.11.174/pdf.min.js";
const PDFJS_WORKER = "/assets/vendor/pdfjs/3.11.174/pdf.worker.min.js";
const JSPDF_VERSION = "4.2.1";
const JSPDF = `/assets/vendor/jspdf/${JSPDF_VERSION}/jspdf.umd.min.js`;
const AUTOTABLE = "/assets/vendor/jspdf-autotable/5.0.9/jspdf.plugin.autotable.min.js";
const XLSX = "/assets/vendor/xlsx/0.20.3/xlsx.full.min.js";

// The page must run exactly the jsPDF the vendor folder holds.
function expectJspdfVersion(version) {
  expect(version === JSPDF_VERSION, `the page runs jsPDF ${version}, not ${JSPDF_VERSION}`);
}

// A calendar page must never ask for jsPDF or autotable (they make their PDFs with pdf-lib).
function expectNoJspdf(requests, global) {
  const asked = requests.filter((u) => /jspdf|autotable/i.test(u));
  expect(!asked.length && global === "undefined", `the page loaded jsPDF (${asked.join(", ") || `window.jspdf is ${global}`})`);
}

// Each page of a jsPDF image PDF draws exactly one image, filling the page: want lists
// each page's size in points and its image's pixel size and filter.
function expectImagePages(pages, want) {
  const got = pages.map((p) => `${p.w}x${p.h} pt: ${p.images.map((i) => `${i.w}x${i.h} ${i.filter}`).join(", ") || "no image"}`);
  const wanted = want.map((x) => `${x.pw}x${x.ph} pt: ${x.w}x${x.h} ${x.filter}`);
  expect(got.join(" | ") === wanted.join(" | "), `pages ${JSON.stringify(got)}, not ${JSON.stringify(wanted)}`);
  for (const p of pages) for (const img of p.images) {
    if (img.filter !== "DCTDecode") continue;
    const size = jpegSize(img.data);
    expect(size && size.w === img.w && size.h === img.h, `an image says ${img.w}x${img.h} but its JPEG is ${size ? `${size.w}x${size.h}` : "unreadable"}`);
  }
}
const JSZIP = "/assets/vendor/jszip/3.10.1/jszip.min.js";

// Liberation Sans, which PowerPoint to PDF fetches only for text outside Windows-1252.
const [FONT_REGULAR, FONT_BOLD] = FONT_FILES.map((f) => `/${FONT_DIR}/${f}`);
const MANIFEST_SHA = Object.fromEntries(JSON.parse(await readFile(`${REPO_ROOT}/assets/vendor/manifest.json`, "utf-8"))
  .libraries.flatMap((lib) => lib.files.map((f) => ["/" + f.path, f.sha256])));
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

// A PDF's sha256 without what changes on every run (creation and modification dates, file ID).
const stableSha = (bytes) => sha256(Buffer.from(bytes.toString("latin1")
  .replace(/\/(CreationDate|ModDate) \(D:[^)]*\)/g, "").replace(/\/ID \[[^\]]*\]/g, ""), "latin1"));
// What main produced for the Latin-only deck below (before the Liberation Sans change), stamp and date removed:
// PowerPoint to PDF must keep drawing Windows-1252 decks exactly as it did, with the built-in fonts.
// The same for decks without Hebrew that must stay exactly as they were before Hebrew support:
// runs split inside paragraphs (Latin, and Greek/Cyrillic) and the Greek/Cyrillic deck, from main
// after #202 (42d7d1b8). Only paragraphs with Hebrew are grouped and laid out right to left.
const MAIN_SHA = {
  latinSplit: { en: "fbb6a757a33d4f458d2c6f2c780789e3fab0886e5334d8f5ca34448c553c8322", es: "7250a708e3b0b506d6d1f5139dbdba921cb24e8ed32733dce8deed0b1f83258a" },
  lgc: { en: "f2ec0b07b90a031194af765b4b9a43b98c7980eb80030c6daafec951f868dc82", es: "e300be844e2d5967b6757f37c22f8e75f64fa0635717010b101d9f76deb27124" },
  lgcSplit: { en: "cbc88fb932453c55bf1d7d041850e72dc4d2f6f5f7ac4c1b4d944cb0904edd76", es: "2d239fbc06038c1e5e7457d6dfc0fe8cb05bb6688d7d62912b31ef6b9c88ed4b" },
};
const LATIN_SPLIT_DECK = [["Quarterly review", { runs: ["Make sure to ", "always", " check the output"] }, { runs: ["Price: ", "5 €", " per month"] }], ["Second slide", { runs: ["Bold ", "word", " here"] }]];
const LGC_SPLIT_DECK = [["Καλημέρα", { runs: ["Привет, ", "мир", "!"] }, { runs: ["Za", "żółć"] }]];
const LATIN_DECK_SHA = {
  en: "8392021d08c4a992d155d89cb1af1e232cf311bef4188c0537d85f39dabbfe81",
  es: "cd24a4bcd7138429cc8ff150d4e96d73a8afeb29e1f44187d267dba6817676ae",
};

// A TrueType font's bounding box from its head table, in PDF units (1000 per em), as jsPDF writes /FontBBox.
function headBBox(buf) {
  const tables = buf.readUInt16BE(4);
  for (let i = 0; i < tables; i++) {
    if (buf.toString("latin1", 12 + i * 16, 16 + i * 16) !== "head") continue;
    const at = buf.readUInt32BE(12 + i * 16 + 8), em = buf.readUInt16BE(at + 18);
    return [36, 38, 40, 42].map((o) => Math.round((buf.readInt16BE(at + o) * 1000) / em));
  }
  throw new Error("no head table");
}
// Read when a font check first needs them, so the other cases still run on a copy of the site without the fonts.
const FONT_BBOX = {};
async function loadFontBBoxes() {
  if (!FONT_BBOX.regular) for (const [i, f] of FONT_FILES.entries()) FONT_BBOX[i ? "bold" : "regular"] = headBBox(await readFile(`${REPO_ROOT}/${FONT_DIR}/${f}`));
}

// The text the site's PDF.js reads from a PDF, one entry per line (whitespace runs collapsed),
// with PDF.js loaded into the tool page after its own work is done.
async function pdfjsLines(page, bytes) {
  if (!(await page.evaluate(() => typeof window.pdfjsLib === "object"))) await page.addScriptTag({ url: PDFJS });
  return page.evaluate(async ([b64, worker]) => {
    pdfjsLib.GlobalWorkerOptions.workerSrc = worker;
    const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const pdf = await pdfjsLib.getDocument({ data, isEvalSupported: false }).promise;
    const out = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      let y = null, line = "";
      for (const it of (await (await pdf.getPage(n)).getTextContent()).items) {
        const iy = Math.round(it.transform[5]);
        if (y !== null && iy !== y) { out.push(line); line = ""; }
        line += it.str; y = iy;
      }
      out.push(line);
    }
    return out.map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  }, [Buffer.from(bytes).toString("base64"), PDFJS_WORKER]);
}

// Upload a deck to PowerPoint to PDF, convert it and return the PDF (or null if no download appeared).
async function convertDeck(page, name, slides, { expectPdf = true } = {}) {
  await page.setInputFiles("#fileInput", { name: `${name}.pptx`, mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", buffer: fixturePptx(slides) });
  await page.locator("#convertBtn").waitFor({ state: "visible", timeout: 30000 });
  await page.click("#convertBtn");
  if (!expectPdf) return null;
  const link = page.locator(`#result a[download="${name}-orisod.pdf"]`);
  await link.waitFor({ timeout: 60000 });
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
  return readFile(await download.path());
}

// The warning PowerPoint to PDF shows for characters it can't draw yet. With named scripts it ends
// "The rest of the text converts normally." unless every text run has such a character (short).
const PPTX_WARNING = {
  en: (names, short = false) => names ? `⚠️ Some slides use ${names} characters, which this converter can't show yet. They'll come out as unreadable symbols in the PDF.${short ? "" : " The rest of the text converts normally."}`
    : "⚠️ Some characters in this presentation can't be shown in the PDF yet and will come out as unreadable symbols.",
  es: (names, short = false) => names ? `⚠️ Algunas diapositivas usan caracteres ${names}, que este conversor todavía no puede mostrar. Saldrán como símbolos ilegibles en el PDF.${short ? "" : " El resto del texto se convierte con normalidad."}`
    : "⚠️ Algunos caracteres de esta presentación todavía no se pueden mostrar en el PDF y saldrán como símbolos ilegibles.",
};
const PPTX_FONT_ERROR = {
  en: "The font for this presentation could not load. Check your connection and try again.",
  es: "No se pudo cargar la fuente de esta presentación. Revisa tu conexión e inténtalo de nuevo.",
};
// The warning box's state: shown text (or null when hidden), its role, and the Convert button.
const warnState = (page) => page.evaluate(() => {
  const note = document.getElementById("warnNote"), btn = document.getElementById("convertBtn");
  return { text: getComputedStyle(note).display === "none" ? null : note.textContent, role: note.getAttribute("role"),
    convert: getComputedStyle(btn).display !== "none" && !btn.disabled };
});
function expectWarning(state, want) {
  expect(state.text === want, `the warning box says ${JSON.stringify(state.text)}, not ${JSON.stringify(want)}`);
  expect(state.role === null, `the warning box has role="${state.role}"; warnings aren't alerts`);
  expect(state.convert, "the Convert button isn't available next to the warning");
}

// The Greek, Cyrillic and Latin Extended deck, and the lines PDF.js must read back from it.
const LONG_RU = "Съешь же ещё этих мягких французских булок да выпей чаю, а потом прочитай длинное предложение, которое переносится на новую строку.";
const LGC_DECK = [["Καλημέρα κόσμε", "Привет, мир", "Zażółć gęślą jaźń", "Việt Nam", LONG_RU], ["Ελληνικά και Кириллица", "Українська мова"]];
function expectLgcText(lines, lang) {
  const slide = lang === "es" ? "Diapositiva" : "Slide";
  for (const want of ["Καλημέρα κόσμε", "• Привет, мир", "• Zażółć gęślą jaźń", "• Việt Nam", `${slide} 1`, "Ελληνικά και Кириллица", "• Українська мова", `${slide} 2`])
    expect(lines.includes(want), `PDF.js doesn't read "${want}" back from the PDF: ${JSON.stringify(lines)}`);
  const at = lines.findIndex((l) => l.startsWith("• Съешь"));
  const end = lines.findIndex((l, i) => i >= at && l.endsWith("новую строку."));
  expect(at >= 0 && end > at && lines.slice(at, end + 1).join(" ") === "• " + LONG_RU,
    `the long Cyrillic bullet isn't wrapped into consecutive lines that read back exactly: ${JSON.stringify(lines.slice(Math.max(at, 0), at + 4))}`);
  return end - at + 1;
}
// Every text block draws with embedded Liberation Sans (Identity-H, /FontFile2): titles Bold, the rest Regular.
function expectLiberationFonts(pages) {
  pages.forEach((p, i) => p.fonts.forEach((f, j) => {
    const want = j === 0 ? "bold" : "regular";
    expect(f && f.encoding === "Identity-H" && f.fontFile2, `page ${i + 1}, text block ${j + 1} doesn't use an embedded Identity-H font: ${JSON.stringify(f)}`);
    expect(f.bbox.join() === FONT_BBOX[want].join(), `page ${i + 1}, text block ${j + 1} uses the font with box [${f.bbox}], not Liberation Sans ${want === "bold" ? "Bold" : "Regular"} [${FONT_BBOX[want]}]`);
  }));
}

// The pages Compress PDF (Strong) and PDF color filters redraw: portrait Letter, landscape
// Letter, and portrait Letter turned with /Rotate 90, which viewers show as 792x612 pt.
const RASTER_PAGES = [{ w: 612, h: 792, iw: 300, ih: 388 }, { w: 792, h: 612, iw: 388, ih: 300 }, { w: 612, h: 792, iw: 300, ih: 388, rotate: 90 }];
const RASTER_SHOWN = [[612, 792], [792, 612], [792, 612]];

// A redrawn page keeps its original size in points (within 0.5 pt) and draws one JPEG
// of the render's pixel size: want lists each page's original size and that JPEG's size.
function expectRasterPages(pages, want) {
  const got = pages.map((p) => `${p.w}x${p.h} pt: ${p.images.map((i) => `${i.w}x${i.h} ${i.filter}`).join(", ") || "no image"}`);
  const wanted = want.map((x) => `${x.pw}x${x.ph} pt: ${x.w}x${x.h} DCTDecode`);
  const ok = pages.length === want.length && pages.every((p, i) => Math.abs(p.w - want[i].pw) <= 0.5 && Math.abs(p.h - want[i].ph) <= 0.5 &&
    p.images.length === 1 && p.images[0].w === want[i].w && p.images[0].h === want[i].h && p.images[0].filter === "DCTDecode");
  expect(ok, `pages ${JSON.stringify(got)}, not ${JSON.stringify(wanted)} (page sizes within 0.5 pt of the original)`);
  for (const p of pages) {
    const size = jpegSize(p.images[0].data);
    expect(size && size.w === p.images[0].w && size.h === p.images[0].h, `an image says ${p.images[0].w}x${p.images[0].h} but its JPEG is ${size ? `${size.w}x${size.h}` : "unreadable"}`);
  }
}

// One entry per library (or library pair) that has moved to assets/vendor.
// OCR PDF: upload a 2-page fixture of large, clean Helvetica and run OCR; returns once the .txt is checked.
// The Spanish line has á, ñ and ó, which the English data doesn't read, so passing on /es/ shows the Spanish data ran.
const OCR_WORDS = { en: ["Orisod smoke", "Quick brown fox"], es: ["Orisod prueba", "Canción de mañana"] };
async function ocrUpload(page, lang) {
  const pdf = fixturePdf("", OCR_WORDS[lang], { size: 40, winAnsi: true });
  await page.setInputFiles("#fileInput", { name: "words.pdf", mimeType: "application/pdf", buffer: pdf });
  await page.locator("#ocrBtn").waitFor({ state: "visible", timeout: 30000 });
}
async function ocrRun(page, lang) {
  const words = OCR_WORDS[lang];
  await page.click("#ocrBtn");
  const link = page.locator('#result a[download="words-ocr-orisod.txt"]');
  try {
    await link.waitFor({ timeout: 120000 });
  } catch (e) {
    throw new Error(`no .txt download (page says: ${await page.textContent("#errorMsg") || "nothing"})`);
  }
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
  const text = await readFile(await download.path(), "utf-8");
  const at = words.map((w) => text.indexOf(w));
  expect(at.every((i) => i >= 0) && at[0] < at[1], `words-ocr-orisod.txt doesn't have ${words.map((w) => `"${w}"`).join(" then ")}: ${JSON.stringify(text.slice(0, 200))}`);
  return `words-ocr-orisod.txt has ${words.map((w) => `"${w}"`).join(" and ")} on pages 1 and 2, read with the ${lang === "es" ? "Spanish" : "English"} data`;
}
// The message OCR PDF shows when its engine or language data can't load, and the loading text it replaces.
const OCR_ENGINE_ERROR = {
  en: "The OCR engine could not load. Check your connection and reload the page to try again.",
  es: "No se pudo cargar el motor de OCR. Revisa tu conexión y recarga la página para intentarlo de nuevo.",
};
const OCR_LOADING = { en: "Loading OCR engine...", es: "Cargando el motor de OCR..." };
async function ocrExpectEngineError(page, lang, timeout) {
  try {
    await page.waitForFunction((m) => document.getElementById("errorMsg").textContent === m, OCR_ENGINE_ERROR[lang], { timeout });
  } catch (e) {
    throw new Error(`no engine error (page still says: ${await page.textContent("#progressMsg") || "nothing"}; error line: ${await page.textContent("#errorMsg") || "nothing"})`);
  }
  const state = await page.evaluate(() => ({
    progress: document.getElementById("progressMsg").textContent,
    role: document.getElementById("errorMsg").getAttribute("role"),
    disabled: document.getElementById("ocrBtn").disabled,
    shown: getComputedStyle(document.getElementById("ocrBtn")).display !== "none",
  }));
  expect(state.progress !== OCR_LOADING[lang], `the page still says "${state.progress}" next to the error`);
  expect(state.role === "alert", `the error line has role="${state.role}", not "alert", so it isn't announced`);
  expect(!state.disabled && state.shown, "the Run OCR button isn't available again to retry");
}
const TESSERACT_VENDOR = (lang) => [
  "/assets/vendor/tesseract/7.0.0/tesseract.min.js",
  "/assets/vendor/tesseract/7.0.0/worker.min.js",
  `/assets/vendor/tesseract/7.0.0/lang/${lang === "es" ? "spa" : "eng"}.traineddata.gz`,
];
const TESSERACT_CORES = ["relaxedsimd-lstm", "simd-lstm", "lstm"].map((b) => `/assets/vendor/tesseract/7.0.0/core/tesseract-core-${b}.wasm.js`);

// The Hebrew deck: pure Hebrew, Hebrew with Latin and numbers, shekel amounts, brackets, a long
// wrapped bullet, niqqud, a sentence split into 3 runs and an rtl="1" paragraph starting in Latin.
const LONG_HE = "זהו משפט ארוך בעברית שצריך לעבור לשורה הבאה כי הוא ארוך יותר מרוחב העמוד, ולכן הכלי חייב לחלק אותו לכמה שורות בצורה נכונה ובסדר הנכון.";
const SPLIT_HE = ["זהו ", "משפט", " שמחולק לשלושה חלקים"];
const HEBREW_DECK = [
  ["מצגת לדוגמה", "שלום עולם", "גרסה 2.0 של Orisod זמינה עכשיו", "המחיר הוא 1,250.50 ₪ לשנה או 100 ₪ לחודש", "המחיר (כולל מע״מ) מופיע [בנספח]", LONG_HE],
  ["ניקוד", "שָׁלוֹם עוֹלָם", { runs: SPLIT_HE }, { runs: ["Orisod היא ערכת כלים חינמית"], rtl: "1" }],
];
const HEBREW_READ_BACK = ["מצגת לדוגמה", "• שלום עולם", "• גרסה 2.0 של Orisod זמינה עכשיו", "ניקוד", "• שָׁלוֹם עוֹלָם", "• " + SPLIT_HE.join(""), "• Orisod היא ערכת כלים חינמית"];
function expectHebrewDrawing(pages) {
  const all = pages.flatMap((p) => p.runs);
  const reverse = (t) => [...t].reverse().join("");
  const run = (logical) => all.find((r) => reverse(r.text) === logical);
  // Pure Hebrew lines are drawn in visual order: read right to left they're the text as written.
  for (const want of ["מצגת לדוגמה", "•  שלום עולם", "ניקוד", "•  " + SPLIT_HE.join("")])
    expect(run(want), `no line drawn as the reverse of "${want}": ${JSON.stringify(all.map((r) => r.text))}`);
  // Brackets the right way round, numbers left to right.
  const brackets = all.find((r) => r.text.includes("מ״עמ") || r.text.includes("ללוכ"));
  expect(brackets && brackets.text.indexOf("(") >= 0 && brackets.text.indexOf("(") < brackets.text.indexOf(")") && brackets.text.indexOf("[") < brackets.text.indexOf("]"),
    `brackets are drawn mirrored: ${JSON.stringify(brackets?.text)}`);
  const money = all.find((r) => r.text.includes("₪"));
  expect(money && money.text.includes("1,250.50") && money.text.includes("100"), `the numbers aren't drawn intact: ${JSON.stringify(money?.text)}`);
  // The long bullet wraps into lines in reading order: the top line holds its first words.
  const wrapped = all.filter((r) => LONG_HE.includes(reverse(r.text).replace(/^•  /, ""))).sort((a, b) => b.y - a.y);
  expect(wrapped.length >= 2 && wrapped.map((r) => reverse(r.text)).join(" ") === "•  " + LONG_HE,
    `the long bullet's lines, top to bottom, don't read as the paragraph: ${JSON.stringify(wrapped.map((r) => reverse(r.text)))}`);
  // Right to left lines end at the mirrored margins: titles at 562 pt, bullets (and their wrapped lines) at 548 pt.
  for (const r of all.filter((x) => /[א-ת]/.test(x.text) && !x.text.startsWith("•  O"))) {
    const edge = r.size === 18 ? 562 : 548;
    expect(Math.abs(r.x + r.width - edge) <= 1, `"${reverse(r.text).slice(0, 30)}" ends at ${(r.x + r.width).toFixed(1)} pt, not ${edge} pt`);
  }
  // The rtl="1" paragraph that starts with a Latin word is right-aligned too.
  const flagged = all.find((r) => r.text.includes("Orisod") && r.text.includes("•") && !r.text.includes("2.0"));
  expect(flagged && Math.abs(flagged.x + flagged.width - 548) <= 1, `the rtl="1" paragraph ends at ${flagged && (flagged.x + flagged.width).toFixed(1)} pt, not 548 pt`);
  // The split sentence is one bullet, not three.
  expect(!all.some((r) => reverse(r.text) === "•  " + SPLIT_HE[1]), "the sentence split into runs became separate bullets");
}

// A slide as PowerPoint writes it (title and body placeholders, run properties, a run split where the
// language changes, a line break, a slide-number field, an empty paragraph), Hebrew set right to left.
const REAL_SLIDE_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
  '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' +
  '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/>' +
  '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="r" rtl="1"/><a:r><a:rPr lang="he-IL" dirty="0"/><a:t>דוח </a:t></a:r>' +
  '<a:r><a:rPr lang="he-IL" b="1" dirty="0"/><a:t>רבעוני</a:t></a:r><a:endParaRPr lang="en-US" dirty="0"/></a:p></p:txBody></p:sp>' +
  '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>' +
  '<p:txBody><a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle/>' +
  '<a:p><a:pPr marL="0" indent="0" algn="r" rtl="1"><a:buNone/></a:pPr><a:r><a:rPr lang="he-IL" dirty="0"/><a:t>גרסה </a:t></a:r>' +
  '<a:r><a:rPr lang="en-US" dirty="0"/><a:t>Orisod</a:t></a:r><a:r><a:rPr lang="he-IL" dirty="0"/><a:t> 2.0 זמינה</a:t></a:r>' +
  '<a:br><a:rPr lang="he-IL" dirty="0"/></a:br><a:r><a:rPr lang="he-IL" dirty="0" err="1"/><a:t>בכל הדפדפנים</a:t></a:r><a:endParaRPr lang="he-IL" dirty="0"/></a:p>' +
  '<a:p><a:pPr rtl="1"/><a:r><a:rPr lang="he-IL" dirty="0"/><a:t>שקופית </a:t></a:r><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum">' +
  '<a:rPr lang="he-IL"/><a:t>1</a:t></a:fld><a:endParaRPr lang="he-IL" dirty="0"/></a:p>' +
  '<a:p><a:r><a:rPr lang="en-US" dirty="0"/><a:t>Make sure to </a:t></a:r><a:r><a:rPr lang="en-US" b="1" dirty="0"/><a:t>always</a:t></a:r>' +
  '<a:r><a:rPr lang="en-US" dirty="0"/><a:t> check</a:t></a:r></a:p><a:p><a:endParaRPr lang="he-IL" dirty="0"/></a:p>' +
  '</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';

// Excel to PDF and Liberation Sans: the warning (worded for spreadsheets), the font error, a workbook
// upload and conversion, and the shared font-loader block every page carrying it must keep identical.
const XLSX_WARNING = {
  en: (names, short = false) => names ? `⚠️ Some cells use ${names} characters, which this converter can't show yet. They'll come out as unreadable symbols in the PDF.${short ? "" : " The rest of the text converts normally."}`
    : "⚠️ Some characters in this spreadsheet can't be shown in the PDF yet and will come out as unreadable symbols.",
  es: (names, short = false) => names ? `⚠️ Algunas celdas usan caracteres ${names}, que este conversor todavía no puede mostrar. Saldrán como símbolos ilegibles en el PDF.${short ? "" : " El resto del texto se convierte con normalidad."}`
    : "⚠️ Algunos caracteres de esta hoja de cálculo todavía no se pueden mostrar en el PDF y saldrán como símbolos ilegibles.",
};
const XLSX_FONT_ERROR = {
  en: "The font for this spreadsheet could not load. Check your connection and try again.",
  es: "No se pudo cargar la fuente de esta hoja de cálculo. Revisa tu conexión e inténtalo de nuevo.",
};
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
async function convertWorkbook(page, name, rows, sheet, { expectPdf = true } = {}) {
  await page.setInputFiles("#fileInput", { name: `${name}.xlsx`, mimeType: XLSX_MIME, buffer: fixtureXlsx(rows, sheet) });
  await page.locator("#convertBtn").waitFor({ state: "visible", timeout: 30000 });
  await page.click("#convertBtn");
  if (!expectPdf) return null;
  const link = page.locator(`#result a[download="${name}-orisod.pdf"]`);
  await link.waitFor({ timeout: 60000 });
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
  return readFile(await download.path());
}
const SHARED_FONT_PAGES = ["powerpoint-to-pdf/index.html", "es/powerpoint-to-pdf/index.html", "excel-to-pdf/index.html", "es/excel-to-pdf/index.html"];
const sharedBlock = (text) => {
  const s = text.replace(/\r\n/g, "\n");
  const a = s.indexOf("// --- Shared font loader: start"), b = s.indexOf("// --- Shared font loader: end.");
  return a < 0 || b < 0 ? null : s.slice(a, b);
};
function expectSameSharedBlock(texts) {
  const blocks = texts.map(sharedBlock);
  expect(blocks.every((x) => x !== null), "a page lost its shared font loader block");
  expect(new Set(blocks).size === 1, `the shared font loader block differs between ${SHARED_FONT_PAGES.join(", ")}`);
}
// What main produced (42d7d1b8 and later; Excel to PDF unchanged since #200) for the Windows-1252
// workbook below, stamp and date removed.
const XLSX_LATIN_SHA = { en: "b94d439598db413e97d5351bb64f6c691f13003739fadcec83584a92c4dd8633", es: "8744b9797f4a86613f47a6c99f0e104b4165caeaa3318add5061e015b1c11528" };
const XLSX_LATIN_ROWS = [["Año", "Región", "Precio €", "Nota"], ["2026", "Señora Muñoz", "1.250,50 €", "Café “crème”"], ["2027", "Œuvre", "5 € • 10 £", "— fin —"]];
const XLSX_LGC_ROWS = [["Γλώσσα", "Пример", "Przykład"], ["Καλημέρα κόσμε", "Привет, мир", "Zażółć gęślą jaźń"], ["Ελληνικά", "Українська", "Việt Nam"]];
const XLSX_SQUARE = '□';

// --- WhatsApp link generator (the pilot of the minimal tool layout). Each check below has a negative
// twin (mustFail) run on a broken copy of what the page gave.
const WA = "/whatsapp-link-generator/";
const LIBPHONE = "/assets/vendor/libphonenumber-js/1.13.15/libphonenumber-max.js";
const QRJS = "/assets/vendor/qrcodejs/1.0.0/qrcode.min.js";
// QR Code Generator's colour palette (QR PR A): the 8 colours in order, and the page's texts in each language.
const QR_PALETTE = ["#000000", "#374151", "#1e3a8a", "#2563eb", "#166534", "#6d28d9", "#b91c1c", "#78350f"];
const QR_TEXT = {
  en: { names: ["Black", "Dark gray", "Navy", "Blue", "Dark green", "Purple", "Dark red", "Brown"], group: "Common colors", custom: "Custom color",
    soft: "The QR code may be hard to scan with this color on a white background. Try a darker shade.",
    block: "The contrast is too low to generate the QR code. Choose a darker color.", alt: "QR code generated from your text" },
  es: { names: ["Negro", "Gris oscuro", "Azul marino", "Azul", "Verde oscuro", "Morado", "Rojo oscuro", "Marrón"], group: "Colores comunes", custom: "Color personalizado",
    soft: "Con este color sobre fondo blanco, el código QR puede ser difícil de escanear. Prueba con un tono más oscuro.",
    block: "El contraste es demasiado bajo para generar el código QR. Elige un color más oscuro.", alt: "Código QR generado a partir de tu texto" },
};
const qrContrast = (hex) => {
  const lin = (i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  return 1.05 / (0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5) + 0.05);
};
// Orisod 2.0: Inter's latin subset, loaded through the @font-face rules in assets/css/orisod.css.
const INTER_LATIN = "/assets/vendor/inter/5.3.0/inter-latin-wght-normal.woff2";
const FLAG = (code) => `/assets/vendor/circle-flags/2.8.3/${code}.svg`;
const WA_QR_MAX = 2328;
const WA_TEXT = {
  en: { copied: "Copied", reason: "Enter a phone number to open the chat.", reasonMessage: "Write a message first. WhatsApp will ask you who to send it to.",
    add9: "Add the 9", mx1: "The 1 after +52 was removed", summary: "Help and details", qrFile: "whatsapp-qr-orisod.png" },
  es: { copied: "Copiado", reason: "Escribe un número de teléfono para abrir el chat.", reasonMessage: "Escribe un mensaje primero. WhatsApp te preguntará a quién enviarlo.",
    add9: "Añadir el 9", mx1: "Se quitó el 1 después de +52", summary: "Ayuda y detalles", qrFile: "whatsapp-qr-orisod.png" },
};
const regionName = (page, code) => page.evaluate((c) => new Intl.DisplayNames([document.documentElement.lang], { type: "region" }).of(c), code);
// Pick a country the way a visitor does: type its name in the combobox and press Enter.
async function waCountry(page, code) {
  const name = await regionName(page, code);
  await page.click("#countryInput");
  await page.fill("#countryInput", name);
  await page.keyboard.press("Enter");
  const value = await page.inputValue("#countryInput");
  expect(value.startsWith(name + " (+"), `picking ${code} by typing "${name}" gave "${value}"`);
}
async function waNumber(page, number) {
  await page.fill("#phoneInput", number);
  await page.locator("#phoneInput").blur();
  return page.evaluate(() => ({ href: document.getElementById("openLink").getAttribute("href") || "", status: document.getElementById("phoneStatus").textContent }));
}
// [country picked, what's typed, the digits WhatsApp needs]
const WA_NUMBERS = [
  ["AR", "011 15 2345-6789", "5491123456789"],
  ["AR", "+54 9 11 2345-6789", "5491123456789"],
  ["AR", "0351 15 512 3456", "5493515123456"],
  ["MX", "55 1234 5678", "525512345678"],
  ["MX", "+52 1 55 1234 5678", "525512345678"],
  ["BR", "(11) 91234-5678", "5511912345678"],
  ["GB", "07400 123456", "447400123456"],
  ["ES", "0044 7400 123456", "447400123456"],
  ["US", "0044 7400 123456", "447400123456"],
  ["US", "011 44 7400 123456", "447400123456"],
  ["US", "(415) 555-2671", "14155552671"],
];
function expectNumbers(got) {
  const bad = WA_NUMBERS.map(([cc, input, digits], i) => [cc, input, digits, got[i]]).filter((r) => r[3] !== "https://wa.me/" + r[2]);
  expect(!bad.length, "wrong links: " + bad.map(([cc, input, digits, href]) => `${cc} "${input}" gave ${href || "no link"}, not wa.me/${digits}`).join("; "));
}
const WA_MESSAGE = "Hola *negrita* _cursiva_ ~tachado~ `code` ```mono```\nSegunda línea 🙌 ¿sí?\n<img src=x onerror=\"window.__xss=1\">";
function expectEncoded(href, message) {
  expect(href === "https://wa.me/447400123456?text=" + encodeURIComponent(message), `the link isn't the number plus the encodeURIComponent message: ${href}`);
  expect(new URL(href).searchParams.get("text") === message, "the message doesn't decode back exactly (line breaks, emoji, accents)");
}
function expectPreview(p) {
  const want = ["strong", "em", "s", "code", "code.mono"];
  expect(JSON.stringify(p.tags) === JSON.stringify(want), `preview elements are ${p.tags.join(", ")}, not ${want.join(", ")}`);
  expect(p.text.includes('<img src=x onerror="window.__xss=1">') && !p.xss, "typed markup became an element or ran");
}
function expectNoLink(s, reason) {
  expect(s.openHidden && !s.href && !s.disabledHidden && s.disabled, `"Open in WhatsApp" is live without a number (link hidden ${s.openHidden}, href "${s.href}")`);
  expect(s.reason === reason, `the visible reason is "${s.reason}", not "${reason}"`);
  expect(s.copyDisabled && s.shareDisabled && s.qrDisabled, "copy, share or QR is enabled without a link");
}
const waState = (page) => page.evaluate(() => {
  const $ = (id) => document.getElementById(id);
  return { openHidden: $("openLink").hidden, href: $("openLink").getAttribute("href") || "", disabledHidden: $("openDisabled").hidden,
    disabled: $("openDisabled").disabled, reason: $("openReason").textContent, copyDisabled: $("copyBtn").disabled,
    shareDisabled: $("shareBtn").disabled, qrDisabled: $("qrBtn").disabled, phoneHidden: $("phoneSection").hidden };
});
function expectCopied(c, link, word) {
  expect(c.copied === link, `the clipboard got ${c.copied}, not ${link}`);
  expect(c.status === word && c.live === "polite", `the copy status says "${c.status}" (aria-live ${c.live}), not "${word}"`);
}
// The QR code buttons and the polite message announced when the code appears.
const WA_QR_TEXT = { en: { gen: "Generate QR code", dl: "Download QR code", done: "QR code generated" },
  es: { gen: "Generar código QR", dl: "Descargar código QR", done: "Código QR generado" } };
function expectQrBlocked(q, lang) {
  expect(q.disabled, "the QR button is enabled for a link too long for a QR code");
  expect(q.note.includes((WA_QR_MAX + 1).toLocaleString(lang)) && q.note.includes(WA_QR_MAX.toLocaleString(lang)), `the QR note doesn't give the length and the limit: ${q.note}`);
}
// Download file names (the "Orisod file name" block): the input name every pilot case uses, and each
// pilot tool's word in the page's language.
const FILE_NAME_INPUT = "Contrato año 2026 ☕";
const FILE_NAME_WORDS = {
  en: { signed: "signed", rotated: "rotated", compressed: "compressed", cropped: "cropped" },
  es: { signed: "firmado", rotated: "girado", compressed: "comprimido", cropped: "recortada" },
};
// Clicks a result link and returns the saved name, the link's download attribute, the name shown in the
// result (read as text) and the file's bytes.
async function fileNameResult(page, link, shownSelector) {
  const attr = await link.getAttribute("download");
  const shown = shownSelector ? await page.locator(shownSelector).textContent() : undefined;
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
  return { name: download.suggestedFilename(), attr, shown, bytes: await readFile(await download.path()) };
}
function expectFileName(r, want, what) {
  expect(r.name === want, `${what}: the download is called ${JSON.stringify(r.name)}, not ${JSON.stringify(want)}`);
  if (r.attr !== undefined) expect(r.attr === want, `${what}: the link's download attribute is ${JSON.stringify(r.attr)}`);
  if (r.shown !== undefined) expect(r.shown === want, `${what}: the result shows ${JSON.stringify(r.shown)}, not the file name as text`);
}

function pngSize(buf) {
  expect(buf.subarray(1, 4).toString("latin1") === "PNG", "the QR download isn't a PNG");
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}
// "Generate QR code" shows the QR code and its download button and downloads nothing; "Download QR code" saves it.
async function qrDownload(page) {
  let early = 0;
  const count = () => { early++; };
  page.on("download", count);
  await page.click("#qrBtn");
  await page.locator("#qrDownload").waitFor({ state: "visible", timeout: 10000 });
  await page.waitForTimeout(500);
  page.off("download", count);
  expect(early === 0, `"Generate QR code" downloaded ${early} file(s)`);
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 10000 }), page.click("#qrDownload")]);
  const png = await readFile(await download.path());
  const pixels = await page.evaluate(async () => {
    const img = document.querySelector("#qrPreview img");
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] < 128) dark++;
    const margin = ctx.getImageData(0, 0, 30, 30).data.every((v) => v === 255);
    return { dark: dark / (c.width * c.height), margin, alt: img.alt };
  });
  return { name: download.suggestedFilename(), size: pngSize(png), ...pixels };
}
function expectQrPng(q, lang) {
  expect(q.name === WA_TEXT[lang].qrFile, `the QR file is called ${q.name}`);
  expect(q.size[0] === 592 && q.size[1] === 592, `the QR PNG is ${q.size.join("x")}, not 592x592`);
  expect(q.margin, "the QR code has no white quiet zone");
  expect(q.dark > 0.15 && q.dark < 0.6, `the QR image is ${Math.round(q.dark * 100)}% dark, not a QR code`);
}
function expectFirst(first, code) {
  expect(first === "country-" + code, `the first option is ${first || "nothing"}, not ${code}`);
}
const WA_STRUCTURE = () => {
  const q = (s) => document.querySelector(s);
  const footer = q("footer.o-footer"), details = q("details.more"), guide = q(".how p.guide-link");
  const after = [...document.body.querySelectorAll("*")].filter((el) => (footer.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
    && !footer.contains(el) && !["SCRIPT", "STYLE"].includes(el.tagName) && el.getClientRects().length > 0);
  const order = ["nav.breadcrumbs", "h1", "p.lead", "p.affil", ".tool", ".how-grid", ".share-tool", "details.more", "footer.o-footer"].map(q);
  const inOrder = order.every((el, i) => el && (i === 0 || (order[i - 1].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)));
  return { after: after.map((el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : el.className ? "." + String(el.className).split(" ")[0] : "")),
    detailsAfterGuide: !!(guide.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING),
    detailsBeforeFooter: !!(details.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING), inOrder,
    // The generated footer (sync_footer.py) is a landmark of its own, right after <main>, not inside it.
    footerAfterMain: !footer.closest("main") && footer.previousElementSibling?.tagName === "MAIN",
    // How it works: three steps in an <ol>, the guide line right under them (a real link, outside the block);
    // Related tools: four tiles (the page frame); one <details>, its <summary> the first child, with no role and no control inside.
    steps: document.querySelectorAll(".how-grid .how > ol > li").length,
    guideAfterSteps: !!guide && guide.previousElementSibling === q(".how-grid .how > ol"),
    guideHref: guide?.querySelector("a[href]")?.getAttribute("href") || "", guideInDetails: !!guide && details.contains(guide),
    cards: document.querySelectorAll(".how-grid .related-aside .o-tile").length,
    detailsCount: document.querySelectorAll("details.more").length,
    summaryFirst: details.firstElementChild?.tagName === "SUMMARY", summaryRole: details.querySelector("summary").getAttribute("role"),
    // "Share this tool": exactly one, right after the row and before the block, with one control shown.
    shareTools: document.querySelectorAll(".share-tool").length,
    shareAfterRow: !!q(".share-tool") && !!(q(".how-grid").compareDocumentPosition(q(".share-tool")) & Node.DOCUMENT_POSITION_FOLLOWING),
    shareControls: [q("#shareMenu > summary"), q("#shareNative")].filter((el) => el && el.getClientRects().length > 0).length };
};
function expectStructure(s) {
  expect(!s.after.length, `visible elements after the footer: ${s.after.join(", ")}`);
  expect(s.detailsAfterGuide && s.detailsBeforeFooter, "the collapsed block isn't between the guide link and the footer");
  expect(s.footerAfterMain, "the footer isn't right after <main> (outside it)");
  expect(s.inOrder, "the page isn't breadcrumb, H1, description, not-affiliated line, tool, How it works and Related tools, Share this tool, collapsed block, footer");
  expect(s.shareTools === 1 && s.shareAfterRow && s.shareControls === 1, `${s.shareTools} share blocks (after the row ${s.shareAfterRow}), ${s.shareControls} share controls shown`);
  expect(s.steps === 3, `${s.steps} steps in How it works, not 3`);
  expect(s.guideAfterSteps && /\/blog\/send-whatsapp-without-saving-contact\/$/.test(s.guideHref) && !s.guideInDetails,
    `the guide link isn't right under the steps, outside the collapsed block (href "${s.guideHref}")`);
  expect(s.cards === 4, `${s.cards} Related tools tiles, not 4`);
  expect(s.detailsCount === 1 && s.summaryFirst && s.summaryRole === null, `${s.detailsCount} <details>, summary first ${s.summaryFirst}, role ${s.summaryRole}`);
}
function expectNotes(n) {
  expect(n.moved === 6, `${6 - n.moved} field notes still in the tool or missing from the collapsed block`);
  expect(n.sections === 6 && n.faqLast, `${n.sections} sections in the collapsed block, FAQ last ${n.faqLast}`);
  expect(n.facts === 0, "a list of notes is still in the tool");
  expect(n.qrHidden, "the QR note shows before there's a link");
}
const WA_FAQ = () => {
  const visible = [...document.querySelectorAll("details.more .faq-item")].map((el) => [el.children[0].textContent.trim(), el.children[1].textContent.trim()]);
  const graph = [...document.querySelectorAll('script[type="application/ld+json"]')].flatMap((s) => JSON.parse(s.textContent)["@graph"] || []);
  const faq = graph.find((x) => x["@type"] === "FAQPage");
  return { visible, jsonld: faq.mainEntity.map((x) => [x.name, x.acceptedAnswer.text]) };
};
function expectFaq(f) {
  expect(f.visible.length === 4, `${f.visible.length} FAQ items in the collapsed block, not 4`);
  expect(JSON.stringify(f.visible) === JSON.stringify(f.jsonld), "the FAQ text differs from the FAQPage JSON-LD");
}
function expectIndicator(closed, open) {
  expect(closed && open && closed !== open, `the open/closed indicator doesn't change (${closed} / ${open})`);
}
// The page frame (.o-frame-top) animates its height for 300 ms when its content grows or shrinks by 24 px or more, and
// while it does (class o-resizing) it has overflow hidden, which also clips anything inside it that is too wide. A
// sideways-scroll reading taken then shows no overflow even when there is some. So wait until the frame has settled:
// no o-resizing and the same height before and after 100 ms and an animation frame, read in the same tick as the
// overflow. A page without the frame just waits that long. Fails after 10 s.
async function frameSettled(page, read = () => null) {
  const end = Date.now() + 10000;
  for (;;) {
    const r = await page.evaluate((fn) => new Promise((done) => {
      const f = document.querySelector(".o-frame-top"), h = f ? f.getBoundingClientRect().height : 0;
      setTimeout(() => requestAnimationFrame(() => {
        if (f && (f.classList.contains("o-resizing") || f.getBoundingClientRect().height !== h)) return done(null);
        done({ value: (0, eval)("(" + fn + ")")() });
      }), 100);
    }), read.toString());
    if (r) return r.value;
    if (Date.now() > end) throw new Error("the page frame was still resizing after 10 s");
  }
}
const waOverflow = (page) => frameSettled(page, () => document.documentElement.scrollWidth - document.documentElement.clientWidth);
function expectNoOverflow(px, when) {
  expect(px <= 0, `the page scrolls sideways by ${px}px at 320 CSS px (${when})`);
}
// "Share this tool": shares the page's own canonical address (never the generated link) with the H1 as its text,
// through a <details> list of links (and Copy, where the browser can copy) or, on touch devices, the Web Share API.
const WA_SHARE = {
  en: { url: "https://orisod.com/whatsapp-link-generator/", title: "WhatsApp Link Generator", toggle: "Share this tool", newTab: " (opens in a new tab)",
    copied: "Tool link copied", copyFail: "Could not copy the tool link", resultShare: "Share",
    labels: ["Share on WhatsApp", "Copy tool link", "Share on Telegram", "Share on Facebook", "Share on X", "Share on LinkedIn", "Share on Reddit", "Share by email"] },
  es: { url: "https://orisod.com/es/whatsapp-link-generator/", title: "Generador de links de WhatsApp", toggle: "Compartir esta herramienta", newTab: " (se abre en una pestaña nueva)",
    copied: "Link de la herramienta copiado", copyFail: "No se pudo copiar el link de la herramienta", resultShare: "Compartir",
    labels: ["Compartir en WhatsApp", "Copiar link de la herramienta", "Compartir en Telegram", "Compartir en Facebook", "Compartir en X", "Compartir en LinkedIn", "Compartir en Reddit", "Compartir por correo"] },
};
const WA_SHARE_ORDER = ["whatsapp", "copy", "telegram", "facebook", "x", "linkedin", "reddit", "email"];
const WA_SHARE_NEW_TAB = ["whatsapp", "telegram", "facebook", "x", "linkedin", "reddit"];
// Share addresses their services no longer document: each needs a record in the page script (see CLAUDE.md).
const WA_SHARE_UNDOCUMENTED = ["facebook", "linkedin", "reddit"];
// The button is generated by scripts/sync_share.py from assets/share/ into the pages its manifest lists: the script on
// every page must be the source, byte for byte (the regions between its markers), and the records live in the source.
const SHARE_JS_START = "<!-- share-tool.js: start.", SHARE_JS_END = "<!-- share-tool.js: end -->";
const SHARE_SOURCE_JS = "<script>\n" + (await readFile(`${REPO_ROOT}assets/share/share-tool.js`, "utf-8")).replace(/\r\n/g, "\n").replace(/\n*$/, "\n") + "</script>\n";
// The tools that carry the button, one path per tool (the manifest lists EN and ES).
const SHARE_TOOL_PAGES = JSON.parse(await readFile(`${REPO_ROOT}assets/share/pages.json`, "utf-8")).pages
  .filter((rel) => !rel.startsWith("es/")).map((rel) => "/" + rel.replace(/index\.html$/, ""));
function sharePageScript(html) {
  const t = html.replace(/\r\n/g, "\n"), a = t.indexOf(SHARE_JS_START), b = t.indexOf(SHARE_JS_END);
  return a < 0 || b < a ? null : t.slice(t.indexOf("\n", a) + 1, b);
}
const sharePageHtml = (path, lang) => readFile(`${REPO_ROOT}${lang === "es" ? "es/" : ""}${path.slice(1)}index.html`, "utf-8");
function expectScriptFromSource(scripts, what) {
  const bad = scripts.filter(([, sc]) => sc !== SHARE_SOURCE_JS).map(([name]) => name);
  expect(!bad.length, `the "Share this tool" script on ${bad.join(", ")} isn't the one in assets/share/share-tool.js (run python scripts/sync_share.py --write)`);
}
// Each service's share address, every parameter encoded on its own. WhatsApp, Telegram and X (intent/tweet) are as
// their current first-party documentation gives them; Facebook, LinkedIn and Reddit are undocumented (records in the page).
function waShareHrefs(u, t) {
  const e = encodeURIComponent;
  return {
    whatsapp: `https://wa.me/?text=${e(t + " " + u)}`,
    telegram: `https://t.me/share/url?url=${e(u)}&text=${e(t)}`,
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${e(u)}`,
    x: `https://x.com/intent/tweet?text=${e(t)}&url=${e(u)}`,
    linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${e(u)}`,
    reddit: `https://www.reddit.com/submit?url=${e(u)}&title=${e(t)}`,
    email: `mailto:?subject=${e(t)}&body=${e(t + " " + u)}`,
  };
}
const waShareState = (page) => page.evaluate(() => {
  const menu = document.getElementById("shareMenu"), summary = menu.querySelector("summary"), nativeBtn = document.getElementById("shareNative");
  const status = document.getElementById("shareToolStatus"), active = document.activeElement, list = document.getElementById("shareList");
  const shown = (el) => !!el && el.getClientRects().length > 0;
  const name = (el) => el.querySelector(".share-sr")?.textContent || "";
  const box = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), Math.round(r.left), Math.round(r.top)]; };
  const items = [...list.querySelectorAll(":scope > li > *")].map((el) => ({ kind: el.dataset.share || (el.id === "shareCopy" ? "copy" : "?"),
    tag: el.tagName.toLowerCase(), href: el.getAttribute("href"), target: el.getAttribute("target"), rel: el.getAttribute("rel"),
    name: name(el), tip: el.querySelector(".share-tip")?.textContent || "", box: box(el) }));
  const lr = list.getBoundingClientRect();
  const rows = [...new Set(items.map((i) => i.box[3]))].map((top) => items.filter((i) => i.box[3] === top));
  // Items that overlap each other (none may).
  let overlapping = 0;
  for (let a = 0; a < items.length; a++) for (let b = a + 1; b < items.length; b++) {
    const [x, y] = [items[a].box, items[b].box];
    if (x[2] < y[2] + y[0] && y[2] < x[2] + x[0] && x[3] < y[3] + y[1] && y[3] < x[3] + x[1]) overlapping++;
  }
  const labelledby = list.getAttribute("aria-labelledby");
  return { open: menu.open, menuShown: shown(menu), nativeShown: shown(nativeBtn), summaryName: name(summary), nativeName: name(nativeBtn),
    summaryFirst: menu.firstElementChild === summary, summaryRole: summary.getAttribute("role"), summaryExpanded: summary.getAttribute("aria-expanded"),
    nativeType: nativeBtn.getAttribute("type"), summaryBox: shown(summary) ? box(summary) : box(nativeBtn), items, overlapping,
    list: { tag: list.tagName.toLowerCase(), role: list.getAttribute("role"), labelledby, label: labelledby ? document.getElementById(labelledby)?.textContent || "" : "",
      labelInSummary: !!labelledby && summary.contains(document.getElementById(labelledby)), liOnly: [...list.children].every((c) => c.tagName === "LI") },
    rows: rows.map((r) => r.length), offCentre: rows.map((r) => Math.abs((r[0].box[2] - lr.left) - (lr.right - (r[r.length - 1].box[2] + r[r.length - 1].box[0])))),
    status: status.textContent, live: status.getAttribute("aria-live"), changes: window.__shareStatusChanges ?? null,
    focus: active === summary ? "summary" : active === nativeBtn ? "native" : active.closest?.("#shareList") ? "list" : active.id || active.tagName,
    resultShare: document.getElementById("shareBtn")?.textContent.trim() || "", actionError: document.getElementById("actionError")?.textContent || "" };
});
// Counts updates to the share status line (one per copy attempt).
const waWatchShareStatus = (page) => page.evaluate(() => {
  window.__shareStatusChanges = 0;
  new MutationObserver((records) => { window.__shareStatusChanges += records.length; })
    .observe(document.getElementById("shareToolStatus"), { childList: true, characterData: true, subtree: true });
});
function expectShareControl(st, lang) {
  const t = WA_SHARE[lang];
  expect(st.summaryName === t.toggle && st.summaryFirst && st.summaryRole === null && st.summaryExpanded === null,
    `the share summary is "${st.summaryName}" (first child ${st.summaryFirst}, role ${st.summaryRole}, aria-expanded ${st.summaryExpanded})`);
  expect(st.summaryName !== st.resultShare && st.resultShare === t.resultShare, `the share control and the result's share button have the names "${st.summaryName}" and "${st.resultShare}"`);
  expect(st.summaryBox[0] >= 48 && st.summaryBox[1] >= 48, `the share control is ${st.summaryBox[0]}x${st.summaryBox[1]}px, under 48px`);
}
function expectShareList(st, lang) {
  const l = st.list;
  expect(l.tag === "ul" && l.role === null && l.liOnly && l.labelInSummary && l.label === WA_SHARE[lang].toggle,
    `the share list is a <${l.tag}> with role ${l.role}, only <li> children ${l.liOnly}, named by "${l.label}" (in the summary ${l.labelInSummary})`);
}
function expectShareLinks(st, lang, kinds = WA_SHARE_ORDER) {
  const t = WA_SHARE[lang], want = waShareHrefs(t.url, t.title);
  expect(JSON.stringify(st.items.map((i) => i.kind)) === JSON.stringify(kinds), `the share list is ${st.items.map((i) => i.kind).join(", ")}, not ${kinds.join(", ")}`);
  for (const i of st.items) {
    const label = t.labels[WA_SHARE_ORDER.indexOf(i.kind)], newTab = WA_SHARE_NEW_TAB.includes(i.kind);
    expect(i.name === label + (newTab ? t.newTab : "") && i.tip === label, `${i.kind} is named "${i.name}" with the tooltip "${i.tip}"`);
    expect(i.box[0] >= 44 && i.box[1] >= 44, `${i.kind} is ${i.box[0]}x${i.box[1]}px, under 44px`);
    if (i.kind === "copy") { expect(i.tag === "button" && i.href === null, "Copy tool link isn't a button"); continue; }
    expect(i.tag === "a" && i.href === want[i.kind], `${i.kind} links to ${i.href}, not ${want[i.kind]}`);
    expect(newTab ? i.target === "_blank" && i.rel === "noopener noreferrer" : i.target === null, `${i.kind} has target ${i.target}, rel ${i.rel}`);
    // Every parameter decodes back to the canonical address or the title, with no query string or fragment of the page's own URL.
    const params = [...new URL(i.href).searchParams.values()];
    expect(params.length && params.every((v) => v === t.url || v === t.title || v === t.title + " " + t.url), `${i.kind}'s parameters are ${JSON.stringify(params)}`);
  }
}
// One line when all 8 fit, otherwise exactly 4 + 4, centred, with no overlap and no sideways scroll.
function expectShareRows(st, px, want, when) {
  expectNoOverflow(px, when);
  expect(JSON.stringify(st.rows) === JSON.stringify(want) && st.offCentre.every((d) => d <= 1) && !st.overlapping,
    `${when}: the share list has lines of ${st.rows.join(" + ")} (not ${want.join(" + ")}), off centre by ${st.offCentre.join(", ")}px, ${st.overlapping} overlapping items`);
}
function expectNoSecret(texts, what) {
  const leaked = texts.filter((x) => x && (x.includes(WA_SECRET.digits) || WA_SECRET.words.some((w) => x.includes(w))));
  expect(!leaked.length, `${what} carries the number or the message: ${leaked.join(", ")}`);
}
function expectOutsideRequests(urls, when) {
  expect(!urls.length, `requests to another host ${when}: ${urls.join(", ")}`);
}
const waOutside = (requests) => requests.filter((u) => !u.startsWith(SITE + "/") && !u.startsWith(GOATCOUNTER) && !/^(data|blob):/.test(u));
// A context of its own (touch emulation, no JavaScript, no clipboard...): the site from the checkout, GoatCounter answered
// locally, any other host recorded and answered with an empty page (only a click on a share link should reach one).
async function waShareContext(browser, lang, options = {}, init = null, path = WA) {
  const context = await browser.newContext({ locale: lang === "es" ? "es-ES" : "en-US", ...options });
  const outside = [], errors = [];
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    if (url.startsWith(GOATCOUNTER)) return route.fulfill({ status: 204, body: "" });
    if (url.startsWith(SITE + "/")) return route.fulfill(await localFile(url));
    if (/^(data|blob):/.test(url)) return route.continue();
    outside.push(url);
    return route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>outside</title>" });
  });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(SITE + (lang === "es" ? "/es" : "") + path, { waitUntil: "load" });
  return { context, page, outside, errors };
}
// A stand-in for navigator.share: records each call, then resolves, cancels (AbortError) or fails as window.__shareMode says.
const WA_SHARE_STUB = () => {
  window.__shareCalls = [];
  window.__shareMode = "resolve";
  Object.defineProperty(navigator, "share", { configurable: true, value: async (data) => {
    window.__shareCalls.push(JSON.parse(JSON.stringify(data)));
    await new Promise((r) => setTimeout(r, 50));
    if (window.__shareMode === "abort") throw new DOMException("Share canceled", "AbortError");
    if (window.__shareMode === "fail") throw new DOMException("Permission denied", "NotAllowedError");
  } });
  Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
};
const waContrast = (a, b) => {
  const lum = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
};
// One share circle's colours in the current theme: its fill and icon (the halo, a box-shadow, is never counted),
// its focus ring, its transition and the page behind it.
const waShareColours = (page, sel) => page.evaluate((sel) => {
  // color-mix() computes to color(srgb r g b) with 0..1 channels; everything else here to rgb() with 0..255.
  const rgb = (c) => { const n = (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number); return c.startsWith("color(srgb") ? n.map((v) => Math.round(v * 255)) : n; };
  const el = document.querySelector(sel), cs = getComputedStyle(el);
  return { fill: rgb(cs.backgroundColor), icon: rgb(cs.color), page: rgb(getComputedStyle(document.body).backgroundColor), halo: cs.boxShadow !== "none",
    ring: { style: cs.outlineStyle, width: cs.outlineWidth, offset: cs.outlineOffset, color: rgb(cs.outlineColor) }, transition: cs.transitionDuration };
}, sel);
// Lit: the accent mixed with 15% white (color-mix in the source CSS).
const WA_SHARE_BLUE = [37, 99, 235], WA_SHARE_LIT = [70, 122, 238];
const WA_SHARE_RING = { style: "solid", width: "2px", offset: "3px", color: [37, 99, 235] };
function expectShareColours(c, what, fill) {
  expect(JSON.stringify(c.fill) === JSON.stringify(fill), `${what}: the circle is rgb(${c.fill}), not rgb(${fill})`);
  expect(waContrast(c.icon, c.fill) >= 3, `${what}: the icon is ${waContrast(c.icon, c.fill).toFixed(2)}:1 on the circle`);
  expect(waContrast(c.fill, c.page) >= 3, `${what}: the circle is ${waContrast(c.fill, c.page).toFixed(2)}:1 against the page`);
}
function expectShareRing(c, what) {
  expect(JSON.stringify(c.ring) === JSON.stringify(WA_SHARE_RING) && waContrast(c.ring.color, c.page) >= 3,
    `${what}: the focus ring is ${JSON.stringify(c.ring)}, ${waContrast(c.ring.color, c.page).toFixed(2)}:1 against the page`);
}
// The visible tooltip (if any), and the controls it overlaps: the toggle, every item and the collapsed block's summary.
const waTipCheck = (page) => page.evaluate(() => {
  const box = (el) => el.getBoundingClientRect();
  const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const tips = [...document.querySelectorAll("#shareTool .share-tip")].filter((t) => getComputedStyle(t).display !== "none");
  const r = tips[0] ? box(tips[0]) : null;
  const controls = [document.querySelector("#shareMenu > summary"), ...document.querySelectorAll("#shareList > li > *"), document.querySelector("details.more > summary")];
  return { count: tips.length, text: tips[0]?.textContent || "", covers: r ? controls.filter((c) => hit(r, box(c))).map((c) => c.dataset.share || c.id || c.tagName.toLowerCase()) : [],
    inPage: !!r && r.left >= 0 && r.right <= document.documentElement.clientWidth };
});
function expectTip(tip, label, when) {
  expect(label === null ? tip.count === 0 : tip.count === 1 && tip.text === label && tip.inPage && !tip.covers.length,
    `${when}: ${tip.count} tooltips shown ("${tip.text}", inside the page ${tip.inPage}, covering ${tip.covers.join(", ") || "nothing"})`);
}
// Tab through every item with the list open: each shows its own tooltip, inside the page, over no control.
async function waEveryTip(page, lang) {
  await page.focus("#shareMenu > summary");
  const tips = [];
  for (let i = 0; i < WA_SHARE_ORDER.length; i++) {
    await page.keyboard.press("Tab");
    tips.push(await waTipCheck(page));
  }
  return tips;
}
function expectEveryTip(tips, lang, when) {
  tips.forEach((tip, i) => expectTip(tip, WA_SHARE[lang].labels[i], `${when}, ${WA_SHARE_ORDER[i]} focused`));
}
// The records the page keeps for undocumented share addresses (JSON inside the share script).
function waShareRecords(block) {
  const m = block.match(/const UNDOCUMENTED_ENDPOINTS = (\{[\s\S]*?\n  \});/);
  return m ? JSON.parse(m[1]) : null;
}
function expectShareRecords(rec) {
  expect(rec && JSON.stringify(Object.keys(rec).sort()) === JSON.stringify([...WA_SHARE_UNDOCUMENTED].sort()), `undocumented endpoint records for ${rec ? Object.keys(rec).join(", ") : "nothing"}, not ${WA_SHARE_UNDOCUMENTED.join(", ")}`);
  for (const [name, r] of Object.entries(rec)) {
    const missing = ["status", "lastVerified", "verifiedBy", "nextCheck", "result", "testedUrl"].filter((k) => typeof r[k] !== "string" || !r[k].trim());
    expect(!missing.length, `the ${name} record lacks ${missing.join(", ")}`);
    expect(Array.isArray(r.previousChecks) && r.previousChecks.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d < r.lastVerified), `the ${name} record's previousChecks are ${JSON.stringify(r.previousChecks)}`);
    // The next check is due within six months of the last one.
    const due = new Date(r.lastVerified + "T00:00:00Z");
    due.setUTCMonth(due.getUTCMonth() + 6);
    expect(/^\d{4}-\d{2}-\d{2}$/.test(r.nextCheck) && r.nextCheck > r.lastVerified && r.nextCheck <= due.toISOString().slice(0, 10), `the ${name} record's nextCheck is "${r.nextCheck}", not within six months after ${r.lastVerified}`);
    expect(r.status === "undocumented" && /^https:\/\/orisod\.com\//.test(r.testedUrl), `the ${name} record says status "${r.status}", testedUrl "${r.testedUrl}"`);
    // A date that isn't in the future, or "not verified" with the result saying the owner must check it.
    const dated = /^\d{4}-\d{2}-\d{2}$/.test(r.lastVerified) && r.lastVerified <= new Date().toISOString().slice(0, 10);
    const unverified = r.lastVerified === "not verified" && r.result.startsWith("not verified by Code, owner to check manually");
    expect(dated || unverified, `the ${name} record's lastVerified is "${r.lastVerified}"`);
  }
}
// Hover-to-open and close after choosing a service: the delays in the page script (HOVER_OPEN_MS, HOVER_CLOSE_MS, COPY_CLOSE_MS).
const WA_HOVER_OPEN = 120, WA_HOVER_CLOSE = 150, WA_COPY_CLOSE = 1200;
const waMenu = (page) => page.evaluate(() => {
  const menu = document.getElementById("shareMenu"), summary = menu.querySelector("summary"), a = document.activeElement;
  return { open: menu.open, focus: a === summary ? "summary" : a.closest?.("#shareList") ? "list" : a.tagName, ring: a === summary && summary.matches(":focus-visible") };
});
// The centre of an element, for moving the mouse onto it.
const waCentre = (page, sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, sel);
async function waMouseTo(page, sel) {
  await page.locator(sel).scrollIntoViewIfNeeded();
  const [x, y] = await waCentre(page, sel);
  await page.mouse.move(x, y, { steps: 3 });
}
function expectMenu(m, open, when, focus = null, ring = null) {
  expect(m.open === open && (focus === null || m.focus === focus) && (ring === null || m.ring === ring),
    `${when}: the list is ${m.open ? "open" : "closed"} (want ${open ? "open" : "closed"}), focus on ${m.focus}${focus ? ` (want ${focus})` : ""}, visible ring ${m.ring}`);
}
// Scroll anchoring stays off on pages with the share button: otherwise, after the list was open during a scroll,
// opening it again by hover makes the page taller and Chrome moves the page, so the button leaves the pointer.
const WA_ANCHOR_RULE = "html{overflow-anchor:none;}";
const WA_JUMP_SEQUENCES = {
  "open, scroll to the bottom, close by click": { scroll: "bottom", close: "click" },
  "open, scroll to the bottom, close with Escape": { scroll: "bottom", close: "escape" },
  "open, scroll 300px with the wheel, close by click": { scroll: "wheel", close: "click" },
};
const waBox = (page, sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, left: r.left }; }, sel);
// Runs one sequence on a freshly loaded page (with anchoring forced back on if asked), then rests the mouse on the
// share button until hover opens the list, clicks to pin it, leaves, and clicks again. The window is 900px tall: the
// sequences need the share button on screen, below the sticky nav, with the page scrolled to its very bottom, and
// the generated footer (after <main>) is tall enough to push it under the nav in a 720px window, where the click
// would scroll the page back up first and nothing would be left to measure.
const WA_JUMP_VIEWPORT = { width: 1280, height: 900 };
async function waJumpRun(page, url, seq, anchoring) {
  const S = "#shareMenu > summary";
  const viewport = page.viewportSize();
  await page.setViewportSize(WA_JUMP_VIEWPORT);
  try {
    return await waJumpSequence(page, url, seq, anchoring, S);
  } finally {
    await page.setViewportSize(viewport);
  }
}
async function waJumpSequence(page, url, seq, anchoring, S) {
  await page.goto(url, { waitUntil: "load" });
  if (anchoring) await page.addStyleTag({ content: "html{overflow-anchor:auto !important}" });
  await page.mouse.move(5, 5);
  await page.locator(S).scrollIntoViewIfNeeded();
  await page.click(S);
  if (seq.scroll === "wheel") {
    await page.mouse.move(640, 300);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(300);
  } else {
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
    await page.waitForTimeout(200);
  }
  if (seq.close === "escape") { await page.focus(S); await page.keyboard.press("Escape"); } else await page.click(S);
  await page.mouse.move(5, 5);
  await page.waitForTimeout(WA_HOVER_CLOSE + 150);
  const before = await waBox(page, S);
  await page.mouse.move(before.x, before.y, { steps: 3 });
  await page.waitForTimeout(WA_HOVER_OPEN * 2 + 100);
  const after = await waBox(page, S);
  const hover = await page.evaluate(([x, y]) => ({ open: document.getElementById("shareMenu").open,
    under: document.elementFromPoint(x, y)?.closest("summary") === document.querySelector("#shareMenu > summary") }), [before.x, before.y]);
  await page.mouse.down();
  await page.mouse.up();
  await page.mouse.move(5, 5, { steps: 3 });
  await page.waitForTimeout(WA_HOVER_CLOSE + 200);
  const pinned = (await waMenu(page)).open;
  await page.click(S);
  await page.mouse.move(5, 5);
  const closedAgain = !(await waMenu(page)).open;
  return { jump: Math.round(Math.max(Math.abs(after.top - before.top), Math.abs(after.left - before.left))), ...hover, pinned, closedAgain };
}
function expectNoJump(r, label) {
  expect(r.jump <= 1 && r.under && r.open && r.pinned && r.closedAgain,
    `${label}: the share button moved ${r.jump}px when hover opened the list (pointer still on it ${r.under}, open ${r.open}); a click then pinned it ${r.pinned}, a second click closed it ${r.closedAgain}`);
}
function expectAnchorRule(pages) {
  const missing = Object.entries(pages).filter(([, html]) => ![...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].some((m) => m[1].includes(WA_ANCHOR_RULE))).map(([f]) => f);
  expect(!missing.length, `${WA_ANCHOR_RULE} is missing from the inline CSS of ${missing.join(", ")}`);
}
// Remove Blank Pages from PDF (/remove-blank-pages/). Every PDF is built in the page at test time with the vendored
// pdf-lib (and jsPDF for the password-protected ones), so there are no fixture files.
const RBP = "/remove-blank-pages/";
const RBP_GUIDE = "/blog/remove-blank-pages-from-pdf/";
const PDFLIB = "/assets/vendor/pdf-lib/1.17.1/pdf-lib.min.js";
const RBP_TEXT = {
  en: { url: "https://orisod.com/remove-blank-pages/", title: "Remove Blank Pages from PDF",
    doneMany: "Review complete. {n} pages are marked for removal.", totalMany: "{n} pages will be removed.", totalOne: "1 page will be removed.", totalNone: "No pages will be removed.",
    checking: /^Checking page \d+ of \d+$/, stopped: "Checking stopped.", removePage: "Remove page {n}", pageNumber: "Page {n}",
    autoRemove: "Looks blank: marked for removal", autoKeep: "Has content: kept", chosenRemove: "Your choice: remove", chosenKeep: "Your choice: keep",
    nonvisual: "This page looks blank but contains nonvisual content.",
    allSelected: "Every page is marked for removal. Keep at least one page to save the PDF.",
    noneSelected: "No pages are marked for removal. Mark at least one page, or keep the original PDF.",
    password: "This PDF is password-protected. Remove the password in a trusted PDF application, then try again.",
    signed: "This PDF has a digital signature. Removing pages changes the downloaded copy, so the signature may no longer be valid.",
    notPdf: "Please select a valid PDF file.", replace: "Replace the current PDF? Your page selections will be lost.",
    sensLabel: "Sensitivity", sens: ["Conservative", "Balanced", "More aggressive"], startOver: "Start over", removedKeepAll: "Keep all", save: "Remove pages and download", suffix: "-blanks-removed-orisod.pdf",
    summary: "Help and details", guide: "/blog/remove-blank-pages-from-pdf/", cards: ["/delete-pdf-pages/", "/pdf-page-organizer/", "/compress-pdf/", "/ocr-pdf/"] },
  es: { url: "https://orisod.com/es/remove-blank-pages/", title: "Eliminar páginas en blanco de PDF",
    doneMany: "Revisión completada. {n} páginas están marcadas para eliminar.", totalMany: "Se eliminarán {n} páginas.", totalOne: "Se eliminará 1 página.", totalNone: "No se eliminará ninguna página.",
    checking: /^Revisando la página \d+ de \d+$/, stopped: "Se detuvo la revisión.", removePage: "Eliminar página {n}", pageNumber: "Página {n}",
    autoRemove: "Parece en blanco: marcada para eliminar", autoKeep: "Tiene contenido: se conserva", chosenRemove: "Tu elección: eliminar", chosenKeep: "Tu elección: conservar",
    nonvisual: "Esta página parece estar en blanco, pero contiene contenido no visual.",
    allSelected: "Todas las páginas están marcadas para eliminar. Conserva al menos una página para guardar el PDF.",
    noneSelected: "Ninguna página está marcada para eliminar. Marca al menos una página o conserva el PDF original.",
    password: "Este PDF está protegido con contraseña. Quita la contraseña en una aplicación de PDF de confianza y vuelve a intentarlo.",
    signed: "Este PDF tiene una firma digital. Eliminar páginas cambia la copia descargada, así que la firma podría dejar de ser válida.",
    notPdf: "Selecciona un archivo PDF válido.", replace: "¿Reemplazar el PDF actual? Se perderán las selecciones de páginas que hiciste.",
    sensLabel: "Sensibilidad", sens: ["Conservadora", "Equilibrada", "Más estricta"], startOver: "Empezar de nuevo", removedKeepAll: "Conservar todas", save: "Eliminar páginas y descargar", suffix: "-sin-blancas-orisod.pdf",
    summary: "Ayuda y detalles", guide: "/es/blog/remove-blank-pages-from-pdf/", cards: ["/es/delete-pdf-pages/", "/es/pdf-page-organizer/", "/es/compress-pdf/", "/es/ocr-pdf/"] },
};
const rbpFill = (text, n) => text.replace("{n}", n);
// The test PDF: what each page is and what it should be at each sensitivity (true = suggested for removal).
// "hidden" pages look blank but have content that doesn't show, so they're never suggested and carry the note.
const RBP_PAGES = [
  { what: "a page of text", expect: [false, false, false] },
  { what: "an empty page", expect: [true, true, true] },
  { what: "only a page number", expect: [false, true, true] },
  { what: "a pale header (words and a band)", expect: [false, true, true] },
  { what: "a single speck", expect: [true, true, true] },
  { what: "a scan: grey paper, dust and an edge shadow", expect: [false, true, true] },
  { what: "white text", expect: [false, false, false], hidden: true },
  { what: "a comment annotation", expect: [false, false, false], hidden: true },
  { what: "a form field", expect: [false, false, false], hidden: true },
  { what: "a signature field", expect: [false, false, false], hidden: true },
];
// Builds the PDFs in the page. Returns base64.
const RBP_MAKE = async ([kind, n]) => {
  const toB64 = (bytes) => { let s = ""; for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b); return btoa(s); };
  if (kind === "password" || kind === "owner-only") {
    const d = new window.jspdf.jsPDF({ encryption: { userPassword: kind === "password" ? "secret" : "", ownerPassword: "owner", userPermissions: ["print"] } });
    d.text("Locked", 20, 20);
    d.addPage();
    return toB64(d.output("arraybuffer"));
  }
  const { PDFDocument, StandardFonts, rgb, PDFName, PDFString } = PDFLib;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  if (kind === "long") {
    for (let i = 0; i < n; i++) { const p = doc.addPage([612, 792]); if (i % 3) p.drawText("Page " + (i + 1), { x: 72, y: 700, size: 20, font }); }
    return toB64(await doc.save());
  }
  const add = () => doc.addPage([612, 792]);
  let p = add();
  p.drawText("Quarterly report", { x: 72, y: 700, size: 28, font });
  p.drawText("Body text on the first page.", { x: 72, y: 650, size: 12, font });
  add();
  add().drawText("3", { x: 302, y: 36, size: 10, font });
  // A pale header: the words, and a band of the same grey under them. Thin pale glyphs alone leave almost no pixel
  // 24 levels darker than the paper at 240 px, and how many depends on the platform's text smoothing (Windows and
  // Linux differ), so the band is what reliably makes it a mark at Conservative and not at Balanced.
  const header = add();
  header.drawText("Draft header", { x: 72, y: 740, size: 9, font, color: rgb(0.86, 0.86, 0.86) });
  header.drawRectangle({ x: 72, y: 732, width: 300, height: 3, color: rgb(0.86, 0.86, 0.86) });
  add().drawCircle({ x: 300, y: 400, size: 0.6, color: rgb(0, 0, 0) });
  p = add();
  p.drawRectangle({ x: 0, y: 0, width: 612, height: 792, color: rgb(0.93, 0.92, 0.9) });
  p.drawRectangle({ x: 0, y: 0, width: 14, height: 792, color: rgb(0.45, 0.45, 0.45) });
  for (let i = 0; i < 25; i++) p.drawCircle({ x: 60 + ((i * 97) % 480), y: 60 + ((i * 61) % 660), size: 1.6, color: rgb(0.62, 0.62, 0.62) });
  add().drawText("Hidden words", { x: 72, y: 400, size: 12, font, color: rgb(1, 1, 1) });
  const note = add();
  const ctx = doc.context;
  note.node.set(PDFName.of("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "Text", Rect: [72, 72, 92, 92], Contents: PDFString.of("a note") }))]));
  const field = add();
  doc.getForm().createTextField("name").addToPage(field, { x: 72, y: 600, width: 200, height: 20, borderWidth: 0 });
  const sigPage = add();
  const sig = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", T: PDFString.of("Signature1"), Rect: [72, 72, 272, 122], F: 4, P: sigPage.ref }));
  sigPage.node.set(PDFName.of("Annots"), ctx.obj([sig]));
  doc.getForm().acroForm.dict.lookup(PDFName.of("Fields")).push(sig);
  if (kind === "unsigned") doc.getForm().acroForm.dict.set(PDFName.of("Fields"), ctx.obj([]));
  return toB64(await doc.save());
};
async function rbpLoad(page, kind = "report", name = "report.pdf", n = 0) {
  if (kind === "password" || kind === "owner-only") await page.addScriptTag({ url: SITE + JSPDF });
  const b64 = await page.evaluate(RBP_MAKE, [kind, n]);
  await page.setInputFiles("#fileInput", { name, mimeType: "application/pdf", buffer: Buffer.from(b64, "base64") });
}
// Checking is finished: the actions are shown (they appear as soon as a PDF loads), the progress row is gone and the pages are listed.
const rbpDone = (page) => page.waitForFunction(() => !document.getElementById("actions").hidden && document.getElementById("progressRow").hidden &&
  document.querySelector("#pageList > li"), null, { timeout: 60000 });
const rbpState = (page) => page.evaluate(() => ({
  pages: [...document.querySelectorAll("#pageList > li")].map((li) => {
    const cb = li.querySelector('input[type="checkbox"]');
    return { state: li.dataset.state, checked: cb.checked, name: document.getElementById(cb.getAttribute("aria-labelledby"))?.textContent || "",
      describedBy: (cb.getAttribute("aria-describedby") || "").split(" ").map((id) => document.getElementById(id)?.textContent || "").join(" | "),
      num: li.querySelector(".page-num")?.textContent || "", stateText: li.querySelector(".page-state")?.textContent || "",
      icons: [...li.querySelectorAll(".page-state svg")].filter((x) => getComputedStyle(x).display !== "none").length, note: li.querySelector(".page-note")?.textContent || "",
      thumbAlt: li.querySelector("img")?.getAttribute("alt"), checkboxes: li.querySelectorAll('input[type="checkbox"]').length,
      buttons: li.querySelectorAll("button, a").length };
  }),
  live: document.getElementById("liveStatus").textContent, liveAttr: document.getElementById("liveStatus").getAttribute("aria-live"),
  error: document.getElementById("errorMsg").textContent, saveError: document.getElementById("saveError").textContent,
  signed: !document.getElementById("signedNote").hidden, actions: !document.getElementById("actions").hidden,
  progress: !document.getElementById("progressRow").hidden, sensitivity: document.getElementById("sensitivity").value,
  saveDisabled: document.getElementById("saveBtn").disabled, saveNote: document.getElementById("saveNote").textContent,
  saveNoteShown: document.getElementById("saveNote").checkVisibility(),
  saveDescribed: (document.getElementById("saveBtn").getAttribute("aria-describedby") || "").split(" ").includes("saveNote"),
  startOver: document.getElementById("startOverBtn").checkVisibility() ? document.getElementById("startOverBtn").textContent : null,
  startOverType: document.getElementById("startOverBtn").getAttribute("type"),
  focus: document.activeElement.id || document.activeElement.tagName,
  dropzone: document.getElementById("dropzoneText").textContent, fileStatus: document.getElementById("fileStatus").textContent,
  frame: document.getElementById("toolFrame").dataset.state, dropzoneShown: document.getElementById("dropzone").checkVisibility(), notes: [...document.querySelectorAll("#pageList .page-note")].length,
}));
// Save is disabled, with the reason shown next to it and read with it, exactly when nothing or everything is marked.
function expectSaveState(st, lang, want) {
  const t = RBP_TEXT[lang];
  const note = want === "none" ? t.noneSelected : want === "all" ? t.allSelected : "";
  expect(st.saveDisabled === (want !== "ok") && st.saveNote === note && st.saveNoteShown === (note !== "") && st.saveDescribed,
    `Save with ${want}: disabled ${st.saveDisabled}, note "${st.saveNote}" shown ${st.saveNoteShown}, described by it ${st.saveDescribed}`);
}
// Everything the live region said since the watcher started.
const rbpWatchLive = (page) => page.evaluate(() => {
  window.__live = [];
  new MutationObserver(() => window.__live.push(document.getElementById("liveStatus").textContent))
    .observe(document.getElementById("liveStatus"), { childList: true, characterData: true, subtree: true });
});
function expectMarks(st, level, lang) {
  const t = RBP_TEXT[lang];
  const wrong = RBP_PAGES.map((pg, i) => [pg, st.pages[i]]).filter(([pg, got], i) => !got || got.checked !== pg.expect[level] || (!!pg.hidden) !== (got.note === t.nonvisual));
  expect(st.pages.length === RBP_PAGES.length && !wrong.length, `at ${t.sens[level]}: ${wrong.map(([pg, got]) => `${pg.what} is ${got ? (got.checked ? "marked" : "kept") + (got.note ? " with the note" : "") : "missing"}`).join("; ")}`);
}
function expectCards(st, lang) {
  const t = RBP_TEXT[lang];
  const bad = st.pages.filter((p, i) => p.name !== rbpFill(t.removePage, i + 1) || p.num !== rbpFill(t.pageNumber, i + 1) || p.checkboxes !== 1 || p.buttons !== 0 ||
    p.thumbAlt !== "" || p.icons !== 1 || !p.describedBy.includes(p.stateText) ||
    ![t.autoRemove, t.autoKeep, t.chosenRemove, t.chosenKeep].includes(p.stateText) || (p.checked !== /remove$/.test(p.state)));
  expect(!bad.length, `page cards that break the rules: ${JSON.stringify(bad[0])}`);
}
function expectLive(said, lang, removed) {
  const t = RBP_TEXT[lang];
  const last = said[said.length - 1];
  expect(said.length >= 1 && said.length <= 4 && said.every((x) => t.checking.test(x) || x === rbpFill(t.doneMany, removed) || x === ""),
    `the live region said ${JSON.stringify(said)} (only progress and one summary allowed)`);
  expect(last === rbpFill(t.doneMany, removed), `the last summary is "${last}", not "${rbpFill(t.doneMany, removed)}"`);
}
// The text of every stream in a PDF, to prove a removed page's words aren't left inside the file.
const RBP_STREAM_TEXT = async (b64) => {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const doc = await PDFLib.PDFDocument.load(bytes);
  let all = "";
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFLib.PDFRawStream) {
      try { all += new TextDecoder("latin1").decode(PDFLib.decodePDFRawStream(obj).decode()); } catch (e) { all += new TextDecoder("latin1").decode(obj.getContents()); }
    }
  }
  const pdf = await pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise;
  const texts = [];
  for (let i = 1; i <= pdf.numPages; i++) texts.push((await (await pdf.getPage(i)).getTextContent()).items.map((x) => x.str).join(" ").trim());
  return { pages: pdf.numPages, texts, streams: all };
};
const RBP_STRUCTURE = () => {
  const q = (s) => document.querySelector(s);
  const footer = q("footer.o-footer"), details = q("details.more"), guide = q(".how p.guide-link");
  const after = [...document.body.querySelectorAll("*")].filter((el) => (footer.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
    && !footer.contains(el) && !el.contains(footer) && !["SCRIPT", "STYLE", "TEMPLATE"].includes(el.tagName) && el.checkVisibility());
  const order = ["nav.breadcrumbs", "h1", "p.lead", ".o-frame-top", ".how-grid", ".share-tool", "details.more", "footer.o-footer"].map(q);
  return { after: after.map((el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "")),
    inOrder: order.every((el, i) => el && (i === 0 || (order[i - 1].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))),
    footerAfterMain: !footer.closest("main") && footer.previousElementSibling?.tagName === "MAIN",
    steps: [...document.querySelectorAll(".how-grid .how > ol > li")].map((li) => li.textContent.trim()),
    guideAfterSteps: !!guide && guide.previousElementSibling === q(".how-grid .how > ol"), guideHref: guide?.querySelector("a")?.getAttribute("href") || "",
    guideInDetails: !!guide && details.contains(guide), toolInFrame: !!q(".o-frame-top .o-frame-body .tool"), cards: [...document.querySelectorAll(".how-grid .related-aside a.o-tile")].map((a) => a.getAttribute("href")),
    details: document.querySelectorAll("details.more").length, summaryFirst: details.firstElementChild?.tagName === "SUMMARY", summaryRole: details.querySelector("summary").getAttribute("role"),
    summary: details.querySelector("summary").textContent.trim(), open: details.open,
    shareTools: document.querySelectorAll(".share-tool").length, shareControls: [q("#shareMenu > summary"), q("#shareNative")].filter((el) => el && el.getClientRects().length > 0).length,
    anchorOff: getComputedStyle(document.documentElement).overflowAnchor === "none",
    sensLabel: document.querySelector('label[for="sensitivity"]')?.textContent.trim(), sens: [...document.querySelectorAll("#sensitivity option")].map((o) => o.textContent),
    sensDefault: document.getElementById("sensitivity").value, sensHelp: document.getElementById("sensitivity").getAttribute("aria-describedby"),
    listTag: document.getElementById("pageList").tagName, listRole: document.getElementById("pageList").getAttribute("role"),
    html: document.documentElement.outerHTML };
};
function expectRbpStructure(s, lang) {
  const t = RBP_TEXT[lang];
  expect(!s.after.length, `visible elements after the footer: ${s.after.join(", ")}`);
  expect(s.inOrder, "the page isn't breadcrumb, H1, description, the tool's frame, How it works and Related tools, Share this tool, collapsed block, footer");
  expect(s.toolInFrame, "the tool isn't inside the page frame");
  expect(s.footerAfterMain, "the footer isn't right after <main> (outside it)");
  expect(s.steps.length === 3, `${s.steps.length} steps`);
  expect(s.guideAfterSteps && s.guideHref === t.guide && !s.guideInDetails, `the guide link isn't right under the steps (href "${s.guideHref}")`);
  expect(JSON.stringify(s.cards) === JSON.stringify(t.cards), `Related tools cards ${s.cards.join(", ")}`);
  expect(s.details === 1 && s.summaryFirst && s.summaryRole === null && s.summary === t.summary && !s.open, `${s.details} collapsed blocks, summary "${s.summary}" first ${s.summaryFirst}, role ${s.summaryRole}, open ${s.open}`);
  expect(s.shareTools === 1 && s.shareControls === 1 && s.anchorOff, `${s.shareTools} share blocks, ${s.shareControls} share controls, overflow-anchor none ${s.anchorOff}`);
  expect(s.sensLabel === t.sensLabel && JSON.stringify(s.sens) === JSON.stringify(t.sens) && s.sensDefault === "conservative" && s.sensHelp === "sensitivityHelp",
    `the sensitivity select: label "${s.sensLabel}", options ${s.sens.join("/")}, default ${s.sensDefault}`);
  expect(s.listTag === "UL" && s.listRole === null, `the page list is a <${s.listTag}> with role ${s.listRole}`);
  expect(!s.html.includes("keepAllBtn") && !s.html.includes(t.removedKeepAll), `"${t.removedKeepAll}" is still on the page`);
}
// The placeholders: the message's fixed text and the phone field's example for the chosen country
// (libphonenumber-js's examples.mobile.json in its national format; without it, only the US gets one).
const WA_EXAMPLES = "/assets/vendor/libphonenumber-js/1.13.15/examples.mobile.json";
const WA_MSG_PLACEHOLDER = { en: "Hello, I have a question", es: "Hola, tengo una pregunta" };
const WA_US_FALLBACK = "202 555 0123";
const WA_LABELS = { en: { phoneInput: "Phone number", messageInput: "Message (optional)" }, es: { phoneInput: "Número de teléfono", messageInput: "Mensaje (opcional)" } };
// Territories that share a bigger country's numbering plan: their example is a valid number, but libphonenumber
// (and so the page's status line) names the main country when it reads it back.
const WA_SHARED_PLAN = { AX: "FI", BL: "GP", CC: "AU", CX: "AU", EH: "MA", IM: "GB", MF: "GP", SJ: "NO", VA: "IT" };
const waPick = (page, code) => page.evaluate((c) => document.getElementById("country-" + c).click(), code);
const waPlaceholder = (page) => page.getAttribute("#phoneInput", "placeholder");
// Every country in the list: its placeholder, what the examples file says it should be, and what typing it gives.
async function waEveryExample(page, examples) {
  const codes = await page.evaluate(() => [...document.querySelectorAll("#countryList li")].map((li) => li.id.slice("country-".length)));
  const rows = [];
  for (const code of codes) {
    await waPick(page, code);
    const placeholder = (await waPlaceholder(page)) || "";
    await waNumber(page, placeholder);
    rows.push(await page.evaluate(([code, placeholder, examples]) => {
      const lib = window.libphonenumber, ex = lib.getExampleNumber(code, examples);
      const row = { code, placeholder, want: ex ? ex.formatNational() : "", e164: ex ? ex.number : "",
        href: document.getElementById("openLink").getAttribute("href") || "", error: document.getElementById("phoneError").textContent };
      try { const n = lib.parsePhoneNumber(placeholder, code); row.valid = n.isValid(); row.parsed = n.number; row.country = n.country; } catch (e) { row.valid = false; }
      return row;
    }, [code, placeholder, examples]));
  }
  return rows;
}
function expectExamples(rows) {
  expect(rows.length > 200, `only ${rows.length} countries in the list`);
  const bad = rows.filter((r) => r.placeholder !== r.want || (r.want && (!r.valid || r.parsed !== r.e164 || r.error ||
    r.href !== "https://wa.me/" + r.e164.slice(1) || (r.country !== r.code && WA_SHARED_PLAN[r.code] !== r.country))));
  expect(!bad.length, "examples that fail: " + bad.map((r) => `${r.code} "${r.placeholder}" (want "${r.want}", valid ${r.valid}, read as ${r.country}, link ${r.href || "none"}${r.error ? ", error " + r.error : ""})`).join("; "));
}
// Placeholder text against the field's own background, in the current theme.
const waPlaceholderContrast = (page, sel) => page.evaluate((s) => {
  const rgb = (c) => (c.match(/[\d.]+/g) || []).map(Number);
  const lum = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
  const el = document.querySelector(s);
  let bg = [0, 0, 0];
  for (let n = el; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c.length === 3 || c[3] > 0) { bg = c; break; } }
  const fg = rgb(getComputedStyle(el, "::placeholder").color), a = fg.length === 4 ? fg[3] : 1;
  const mixed = [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a));
  const [l1, l2] = [lum(mixed), lum(bg)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}, sel);
function expectContrast(ratio, what) {
  expect(ratio >= 4.5, `${what} placeholder contrast is ${ratio.toFixed(2)}:1, under 4.5:1`);
}
function expectLabels(labels, lang) {
  for (const [id, text] of Object.entries(WA_LABELS[lang])) expect(labels[id] === text, `the ${id} label is "${labels[id]}", not "${text}"`);
}
const waLabels = (page) => page.evaluate(() => Object.fromEntries(["phoneInput", "messageInput"].map((id) => [id, document.querySelector(`label[for="${id}"]`)?.textContent.trim() || ""])));
const WA_SECRET = { digits: "447400123456", words: ["Zanahoria", "secreta"] };
function expectNothingSent(requests, url, start) {
  const leaked = requests.filter((r) => r.includes(WA_SECRET.digits) || WA_SECRET.words.some((w) => r.includes(w)));
  expect(!leaked.length, `a request carried the number or the message: ${leaked.join(", ")}`);
  expect(url === start, `the page URL changed to ${url}`);
}

// The formatting toolbar and the emoji picker (added with the guide diagram, 2026-11-02).
const WA_GUIDE = "/blog/send-whatsapp-without-saving-contact/";
const WA_FMT = {
  en: { cross: "Select text that does not overlap other formatting", mono: "Monospace can't be combined", firstEmoji: "grinning face", heart: "red heart", luggage: "luggage", gestures: "Gestures" },
  es: { cross: "Selecciona texto que no se superponga con otro formato", mono: "El monoespaciado no se puede combinar", firstEmoji: "cara sonriente", heart: "corazón rojo", luggage: "equipaje", gestures: "Gestos" },
};
// Put a value in the message, select [s, e) and reset the input event counter.
async function waSelect(page, value, s, e) {
  await page.fill("#messageInput", value);
  await page.evaluate(([s, e]) => {
    const t = document.getElementById("messageInput");
    if (!window.__waInputs) { window.__waInputs = { n: 0 }; t.addEventListener("input", () => window.__waInputs.n++); }
    t.focus();
    t.setSelectionRange(s, e);
    window.__waInputs.n = 0;
  }, [s, e]);
}
const waMsgState = (page) => page.evaluate(() => {
  const t = document.getElementById("messageInput");
  return { value: t.value, sel: [t.selectionStart, t.selectionEnd], inputs: window.__waInputs ? window.__waInputs.n : 0, focus: document.activeElement.id,
    strong: [...document.querySelectorAll("#bubble strong")].map((x) => x.textContent), link: document.getElementById("linkOutput").value,
    status: document.getElementById("fmtStatus").textContent };
});
async function waFormat(page, kind, value, s, e) {
  await waSelect(page, value, s, e);
  await page.click(`.fmt-btn[data-format="${kind}"]`);
  await page.waitForTimeout(100); // a refusal hint is written 50 ms later
  return waMsgState(page);
}
function expectValue(got, want, what) {
  expect(got.value === want, `${what}: the message is ${JSON.stringify(got.value)}, not ${JSON.stringify(want)}`);
}
function expectOneInput(got, what) {
  expect(got.inputs === 1, `${what}: ${got.inputs} input events, not exactly 1`);
}
// Every emoji one character (one grapheme), no joiner, skin tone or flag, no duplicate emoji or name, 6 categories.
const WA_EMOJI_DATA = () => {
  const seg = new Intl.Segmenter("en", { granularity: "grapheme" });
  const odd = (s) => [...s].some((ch) => { const c = ch.codePointAt(0); return c === 0x200D || (c >= 0x1F3FB && c <= 0x1F3FF) || (c >= 0x1F1E6 && c <= 0x1F1FF); });
  const uniq = (key) => EMOJI.length - new Set(EMOJI.map((x) => x[key])).size;
  const cats = EMOJI_CATEGORIES.map((c) => c.id);
  return { count: EMOJI.length, cats: cats.length, perCat: cats.map((c) => EMOJI.filter((x) => x.category === c).length),
    unknownCat: EMOJI.filter((x) => !cats.includes(x.category)).length, notOne: EMOJI.filter((x) => [...seg.segment(x.emoji)].length !== 1 || odd(x.emoji)).map((x) => x.emoji),
    dup: uniq("emoji") + uniq("name_en") + uniq("name_es"), missingName: EMOJI.filter((x) => !x.name_en || !x.name_es).length };
};
function expectEmojiData(d) {
  expect(d.count === 118 && d.cats === 6 && !d.unknownCat, `${d.count} emojis in ${d.cats} categories (${d.unknownCat} in no category), not 118 in 6`);
  expect(JSON.stringify(d.perCat) === "[18,17,18,28,19,18]", `emojis per category ${d.perCat.join("/")}, not 18/17/18/28/19/18`);
  expect(!d.notOne.length, `not a single emoji (or a joiner, skin tone or flag): ${d.notOne.join(" ")}`);
  expect(!d.dup && !d.missingName, `${d.dup} duplicate emojis or names, ${d.missingName} missing names`);
}
const emojiBlock = (html) => {
  const a = html.indexOf("// Emoji data: start"), b = html.indexOf("// Emoji data: end");
  expect(a >= 0 && b > a, "no emoji data block in the page");
  return html.slice(a, b);
};
function expectSameEmojiData(en, es) {
  expect(emojiBlock(en) === emojiBlock(es), "the EN and ES pages' emoji data blocks differ");
}
function expectTabStops(stops, lang) {
  expect(stops.length === 2 && stops[0].role === "tab" && stops[0].selected && stops[1].cls === "emoji-btn",
    `from the message, Tab reached ${stops.map((s) => s.role || s.cls).join(", ")} before the emoji grid, not the selected tab then the grid (${lang})`);
}
const WA_DIAGRAM = () => [...document.querySelectorAll("figure.wa-flow svg")].map((s) => ({
  cls: s.getAttribute("class"), shown: getComputedStyle(s).display !== "none", hidden: s.getAttribute("aria-hidden") === "true",
  role: s.getAttribute("role"), label: s.getAttribute("aria-label") }));
function expectOneDiagram(svgs, snapImgs, width, prefix = "wa-flow") {
  expect(svgs.length === 2 && svgs[0].label && svgs[0].label === svgs[1].label && svgs.every((s) => s.role === "img"), `the two diagrams don't share role="img" and one aria-label`);
  const shown = svgs.filter((s) => s.shown);
  expect(shown.length === 1 && !shown[0].hidden && svgs.filter((s) => !s.shown).every((s) => s.hidden), `at ${width}px: ${shown.length} diagrams shown, aria-hidden ${svgs.map((s) => s.hidden).join("/")}`);
  expect(snapImgs === 1, `at ${width}px the accessibility tree exposes ${snapImgs} diagrams, not 1`);
  expect(shown[0].cls === (width < 640 ? `${prefix}-stacked` : `${prefix}-wide`), `at ${width}px the ${shown[0].cls} diagram is shown`);
}

// Orisod 2.0 step 3: the nav's Lucide icons and the theme button. The button holds a moon and a sun, and CSS shows
// the moon in dark theme and the sun in light (as the emoji did); clicking switches the theme and saves it in
// localStorage. Reads the state, clicks twice with a reload in between, and checks the sizes and icon contrast.
// The button's label names what a click does (approved 2026-11-20): "Switch to light theme" in dark theme and
// "Switch to dark theme" in light, in aria-label and title, with no aria-pressed; without JavaScript it keeps the
// generic label of the HTML (checked when noJs is set: the 404 case serves its page from a missing URL instead).
async function themeToggleCheck(page, lang, { noJs = false } = {}) {
  const label = lang === "es" ? "Cambiar entre tema claro y oscuro" : "Toggle light/dark theme";
  const toLight = lang === "es" ? "Cambiar al tema claro" : "Switch to light theme";
  const toDark = lang === "es" ? "Cambiar al tema oscuro" : "Switch to dark theme";
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => { try { localStorage.removeItem("orisod-theme"); } catch (e) {} });
  await page.reload({ waitUntil: "load" });
  const read = () => page.evaluate(() => {
    const btn = document.getElementById("themeToggle");
    const shown = (sel) => { const s = btn.querySelector(sel); if (!s) return null; const r = s.getBoundingClientRect(); return getComputedStyle(s).display !== "none" && r.width > 0 ? [Math.round(r.width), Math.round(r.height)] : false; };
    let saved = null;
    try { saved = localStorage.getItem("orisod-theme"); } catch (e) {}
    const parse = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
    const over = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
    const bgOf = (el) => { const layers = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c.a > 0) { layers.push(c); if (c.a >= 1) break; } } let acc = { r: 255, g: 255, b: 255, a: 1 }; for (const l of layers.reverse()) acc = over(l, acc); return acc; };
    const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    // the icon-only buttons in the bar: every visible icon, its size, its button's size and its contrast
    const icons = [...document.querySelectorAll(".site-nav > .nav-icons svg")].filter((s) => s.getBoundingClientRect().width > 0).map((s) => {
      const host = s.closest("a, button"), r = s.getBoundingClientRect(), h = host.getBoundingClientRect(), bg = bgOf(host);
      return { host: host.id || host.className, size: [Math.round(r.width), Math.round(r.height)], box: [Math.round(h.width), Math.round(h.height)],
        contrast: Math.round(ratio(over(parse(getComputedStyle(s).color), bg), bg) * 100) / 100, lucide: s.getAttribute("aria-hidden") === "true" && s.getAttribute("viewBox") === "0 0 24 24" };
    });
    return { theme: document.documentElement.getAttribute("data-theme") || "dark", saved, moon: shown(".theme-icon-moon"), sun: shown(".theme-icon-sun"),
      text: btn.textContent.trim(), label: btn.getAttribute("aria-label"), title: btn.getAttribute("title"), pressed: btn.hasAttribute("aria-pressed"), icons, navHeight: Math.round(document.querySelector(".site-nav").getBoundingClientRect().height) };
  });
  const start = await read();
  await page.click("#themeToggle");
  await page.waitForTimeout(400); // the nav's colour transitions (150 ms) end before measuring
  const light = await read();
  await page.reload({ waitUntil: "load" });
  const reloaded = await read();
  await page.click("#themeToggle");
  await page.waitForTimeout(400); // the nav's colour transitions (150 ms) end before measuring
  const dark = await read();
  await page.click("#navMenuBtn");
  const menuIcons = await page.evaluate(() => [...document.querySelectorAll("#navMenu > a.menu-item .icon-box svg")].map((s) => {
    const r = s.getBoundingClientRect(), b = s.parentElement.getBoundingClientRect();
    return [Math.round(r.width), Math.round(r.height), Math.round(b.width), Math.round(b.height)];
  }));
  const expectTheme = (s) => {
    const { start, light, reloaded, dark, menuIcons } = s;
    expect(start.theme === "dark" && start.moon && start.sun === false, `dark theme shows the moon only: ${JSON.stringify({ moon: start.moon, sun: start.sun })}`);
    expect(light.theme === "light" && light.saved === "light" && light.sun && light.moon === false, `after a click, light theme shows the sun only and is saved: ${JSON.stringify(light)}`);
    expect(reloaded.theme === "light" && reloaded.sun && reloaded.moon === false, `light theme kept after a reload: ${JSON.stringify(reloaded)}`);
    expect(dark.theme === "dark" && dark.saved === "dark" && dark.moon && dark.sun === false, `a second click goes back to dark: ${JSON.stringify(dark)}`);
    for (const st of [start, light, reloaded, dark]) {
      const want = st.theme === "light" ? toDark : toLight;
      expect(st.label === want && st.title === want, `in ${st.theme} theme the theme button's aria-label is "${st.label}" and title "${st.title}" (want "${want}")`);
      expect(!st.pressed, `the theme button has aria-pressed in ${st.theme} theme`);
      expect(st.text === "", `the theme button has text "${st.text}" (an emoji?)`);
      expect([st.moon, st.sun].some((x) => x && x[0] === 18 && x[1] === 18), `the theme icon isn't 18x18 px: ${JSON.stringify([st.moon, st.sun])}`);
      for (const i of st.icons) {
        expect(i.lucide && i.size.join() === "18,18" && i.box.join() === "36,36", `${i.host}: icon ${i.size} in a ${i.box} button (want 18x18 in 36x36)`);
        expect(i.contrast >= 3, `${i.host}: icon contrast ${i.contrast}:1 in ${st.theme} theme (want 3:1 or more)`);
      }
      expect(st.icons.length === 4, `${st.icons.length} icons shown in the nav bar (want 4: support, search, theme, menu)`);
      expect(st.navHeight === 65, `the nav bar is ${st.navHeight} px tall at 1280 px (want 65)`);
    }
    expect(menuIcons.length === 5 && menuIcons.every((m) => m.join() === "16,16,30,30"), `menu icons: ${JSON.stringify(menuIcons)} (want 16x16 in 30x30 boxes)`);
  };
  const s = { start, light, reloaded, dark, menuIcons };
  expectTheme(s);
  let plain = "";
  if (noJs) {
    // Without JavaScript nothing changes the label: the HTML's generic one, and no title.
    const ctx = await page.context().browser().newContext({ javaScriptEnabled: false });
    await ctx.route("**/*", async (route) => {
      const url = route.request().url();
      return url.startsWith(SITE + "/") ? route.fulfill(await localFile(url)) : route.abort();
    });
    const p = await ctx.newPage();
    await p.goto(page.url(), { waitUntil: "load" });
    const off = await p.evaluate(() => { const b = document.getElementById("themeToggle"); return { label: b.getAttribute("aria-label"), title: b.getAttribute("title") }; });
    await ctx.close();
    expect(off.label === label && off.title === null, `without JavaScript the theme button's aria-label is "${off.label}" and title ${JSON.stringify(off.title)} (want "${label}", no title)`);
    plain = `without JavaScript the generic "${label}" and no title; `;
  }
  const lo = Math.min(...[start, light].flatMap((x) => x.icons.map((i) => i.contrast)));
  return `dark shows the moon, a click gives light with the sun (saved, kept after a reload), a second click dark again; aria-label and title "${toLight}" in dark and "${toDark}" in light, no aria-pressed, no emoji; ${plain}` +
    `the 4 nav icons are Lucide, 18 px in 36 px buttons, contrast ${lo}:1 or more in both themes; the menu's 5 icons 16 px in their boxes; ` +
    [mustFail("both icons shown", () => expectTheme({ ...s, start: { ...start, sun: [18, 18] } })),
      mustFail("the theme not kept", () => expectTheme({ ...s, reloaded: { ...reloaded, theme: "dark" } })),
      mustFail("an emoji back in the button", () => expectTheme({ ...s, dark: { ...dark, text: "\u{1F319}" } })),
      mustFail("a label that doesn't follow the theme", () => expectTheme({ ...s, light: { ...light, label: toLight, title: toLight } })),
      mustFail("a title that differs from the label", () => expectTheme({ ...s, start: { ...start, title: label } })),
      mustFail("aria-pressed on the button", () => expectTheme({ ...s, dark: { ...dark, pressed: true } })),
      mustFail("a bigger icon", () => expectTheme({ ...s, light: { ...light, icons: light.icons.map((i, n) => (n ? i : { ...i, size: [24, 24] })) } })),
      mustFail("a faint icon", () => expectTheme({ ...s, light: { ...light, icons: light.icons.map((i, n) => (n ? i : { ...i, contrast: 2.1 })) } }))].join("; ");
}

// The Orisod 2.0 page frame (step 4 pilot: the WhatsApp link generator and Merge PDF, EN and ES). These helpers
// measure the frame itself; the tools' own cases above still prove that the tools behave as before.
const FRAME_PAGES = ["/whatsapp-link-generator/", "/es/whatsapp-link-generator/", "/merge-pdf/", "/es/merge-pdf/"];
// Any CSS colour the browser computes (rgb(), rgba(), color(srgb ...)) as [r, g, b, alpha] in 0-255.
const frameRgba = (c) => {
  const srgb = /^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/.exec(c);
  if (srgb) return [+srgb[1] * 255, +srgb[2] * 255, +srgb[3] * 255, srgb[4] === undefined ? 1 : +srgb[4]];
  const n = (c.match(/[\d.]+/g) || []).map(Number);
  return [n[0], n[1], n[2], n.length > 3 ? n[3] : 1];
};
const frameOver = (top, under) => top.slice(0, 3).map((v, i) => v * top[3] + under[i] * (1 - top[3]));
const frameContrast = (a, b) => waContrast(a.slice(0, 3), b.slice(0, 3));
// The frame's height while it changes, sampled on every animation frame for 1.2 s after the trigger: before, a frame
// in the middle of the change (or the first one after it, when there's none), and settled; plus the state and the
// in-use content's opacity. "mid.resizing" is true when any frame was mid-animation.
async function frameMotion(page, trigger, contentSel) {
  const read = () => page.evaluate((sel) => {
    const f = document.querySelector(".o-frame-top"), c = sel && document.querySelector(sel);
    return { h: f.getBoundingClientRect().height, resizing: f.classList.contains("o-resizing"), state: f.getAttribute("data-state"),
      opacity: c ? +getComputedStyle(c).opacity : null };
  }, contentSel);
  const before = await read();
  await page.evaluate((sel) => {
    const f = document.querySelector(".o-frame-top"), c = sel && document.querySelector(sel), start = performance.now();
    window.__frameSamples = [];
    const tick = () => {
      window.__frameSamples.push({ t: performance.now() - start, h: f.getBoundingClientRect().height, resizing: f.classList.contains("o-resizing"),
        state: f.getAttribute("data-state"), opacity: c ? +getComputedStyle(c).opacity : null });
      if (performance.now() - start < 1200) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, contentSel);
  await trigger();
  await page.waitForTimeout(1300);
  const after = await read();
  const samples = (await page.evaluate(() => window.__frameSamples)).filter((s) => s.state === "active");
  const moving = samples.filter((s) => s.resizing && s.h > before.h + 1 && s.h < after.h - 1);
  const mid = moving.length ? { ...moving[Math.floor(moving.length / 2)] } : { ...(samples[0] || after) };
  mid.resizing = samples.some((s) => s.resizing);
  mid.frames = moving.length;
  return { before, mid, after };
}
function expectFrameMotion(m, what) {
  expect(m.before.state === "idle" && m.after.state === "active", `${what}: the frame went from "${m.before.state}" to "${m.after.state}", not idle to active`);
  expect(m.after.h > m.before.h + 24, `${what}: the frame didn't grow (${m.before.h} to ${m.after.h} px)`);
  expect(m.mid.resizing && m.mid.h > m.before.h + 1 && m.mid.h < m.after.h - 1,
    `${what}: the height didn't animate (${m.before.h} px, ${m.mid.h} px mid-change${m.mid.resizing ? "" : " without o-resizing"}, ${m.after.h} px)`);
  if (m.mid.opacity !== null) expect(m.mid.opacity < 0.5 && m.after.opacity === 1, `${what}: the content didn't fade in after the height (opacity ${m.mid.opacity} mid-change, ${m.after.opacity} settled)`);
}
function expectFrameInstant(m, what) {
  expect(m.after.state === "active" && !m.mid.resizing && Math.abs(m.mid.h - m.after.h) < 1 && (m.mid.opacity === null || m.mid.opacity === 1),
    `${what}: under reduced motion the frame should be at its final height at once (${m.mid.h} px on the first frame, ${m.after.h} px settled, opacity ${m.mid.opacity})`);
}
// Layout: the frame, the two panels and the help block, their widths and order, and sideways scrolling.
const frameLayout = (page) => page.evaluate(() => {
  const box = (s) => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width }; };
  const row = document.querySelector(".o-row");
  return { frame: box(".o-frame-top"), row: box(".o-row"), how: box(".o-row > .how"), related: box(".o-row > .related-aside"), help: box("details.o-help"),
    gap: parseFloat(getComputedStyle(row).columnGap), cols: getComputedStyle(row).gridTemplateColumns.split(" ").length,
    overflow: document.documentElement.scrollWidth - window.innerWidth, frameCount: document.querySelectorAll(".o-frame-top").length,
    bodyClass: document.body.className, font: getComputedStyle(document.body).fontFamily };
});
function expectWideLayout(s, what) {
  expect(s.frameCount === 1 && /\bo-frame\b/.test(s.bodyClass), `${what}: ${s.frameCount} frames, body class "${s.bodyClass}"`);
  expect(s.cols === 2 && Math.abs(s.how.w - s.related.w) <= 1, `${what}: the bottom row is ${s.cols} columns, ${s.how.w} and ${s.related.w} px wide`);
  expect(Math.abs(s.how.w + s.related.w + s.gap - s.frame.w) <= 1 && s.gap === 24 && Math.abs(s.how.l - s.frame.l) <= 1 && Math.abs(s.related.r - s.frame.r) <= 1,
    `${what}: the two panels (${s.how.w} + ${s.gap} + ${s.related.w} px) don't line up with the frame (${s.frame.w} px)`);
  expect(Math.abs(s.how.t - s.related.t) <= 1 && s.how.t > s.frame.b && s.help.t > Math.max(s.how.b, s.related.b) && Math.abs(s.help.w - s.frame.w) <= 1,
    `${what}: not frame, then the two panels side by side, then the full-width help block`);
  expect(s.overflow <= 0, `${what}: the page scrolls sideways by ${s.overflow} px`);
}
function expectNarrowLayout(s, what) {
  expect(s.cols === 1, `${what}: the bottom row has ${s.cols} columns at phone width, not 1`);
  const order = [s.frame, s.how, s.related, s.help];
  expect(order.every((b, i) => i === 0 || b.t >= order[i - 1].b) && order.every((b) => Math.abs(b.w - s.frame.w) <= 1),
    `${what}: not stacked as tool, How it works, Related tools, Help and details at full width`);
  expect(s.overflow <= 0, `${what}: the page scrolls sideways by ${s.overflow} px`);
}
// The four tiles: icon and name only, linking to existing tools in this language.
const frameTiles = (page) => page.evaluate(() => [...document.querySelectorAll(".o-row .related-aside .o-tile")].map((a) => ({
  href: a.getAttribute("href"), name: a.querySelector(".o-tile-name")?.textContent.trim() || "", icon: !!a.querySelector(".icon-box svg"),
  desc: !!a.querySelector(".desc"), h: a.getBoundingClientRect().height, radius: getComputedStyle(a).borderTopLeftRadius,
  cat: (a.querySelector(".icon-box").className.match(/cat-(\w+)/) || [])[1] })));
function expectTiles(tiles, lang, what) {
  expect(tiles.length === 4, `${what}: ${tiles.length} Related tools tiles, not 4`);
  for (const t of tiles) {
    expect(t.name && t.icon && !t.desc && t.h >= 128 && t.radius === "14px", `${what}: tile ${t.href} (name "${t.name}", icon ${t.icon}, description ${t.desc}, ${t.h} px, radius ${t.radius})`);
    expect((lang === "es") === t.href.startsWith("/es/") && existsSync(`${REPO_ROOT}${t.href}index.html`), `${what}: tile ${t.href} isn't a tool page in this language`);
  }
}
// Text and icon contrast in the frame, the row and the help block, in the current theme.
const frameColours = (page) => page.evaluate(() => {
  const cs = (el, p) => getComputedStyle(el, p);
  const q = (s) => document.querySelector(s);
  const tile = q(".o-tile"), box = tile.querySelector(".icon-box");
  const step = q(".o-steps > li");
  return {
    card: cs(q(".o-frame-top")).backgroundColor, panel: cs(q(".o-panel")).backgroundColor,
    heading: cs(q(".o-panel > h2")).color, stepText: cs(step).color,
    stepNum: cs(step, "::before").color, stepCircle: cs(step, "::before").backgroundColor,
    guideText: cs(q(".o-guide")).color, guideLink: cs(q(".o-guide a")).color, guideIcon: cs(q(".o-guide .o-icon")).color,
    tileBg: cs(tile).backgroundColor, tileName: cs(tile).color, tileIconBg: cs(box).backgroundColor, tileIcon: cs(box).color,
    help: cs(q(".o-help > summary")).color, label: cs(q(".tool label, .tool .dropzone")).color,
    primaryText: cs(q(".o-btn-primary")).color, primaryBg: cs(q(".o-btn-primary")).backgroundColor,
  };
});
function expectFrameContrast(c, what) {
  const p = (k) => frameRgba(c[k]);
  const card = p("card"), panel = p("panel"), tileBg = frameOver(p("tileBg"), panel), tint = frameOver(p("tileIconBg"), tileBg);
  const pairs = [["heading", p("heading"), panel, 4.5], ["step text", p("stepText"), panel, 4.5], ["step number", p("stepNum"), p("stepCircle"), 4.5],
    ["step circle", p("stepCircle"), panel, 3], ["guide text", p("guideText"), panel, 4.5], ["guide link", p("guideLink"), panel, 4.5],
    ["guide icon", p("guideIcon"), panel, 3], ["tile name", p("tileName"), tileBg, 4.5], ["tile icon", p("tileIcon"), tint, 3],
    ["help summary", p("help"), card, 4.5], ["tool label", p("label"), card, 4.5], ["primary button", p("primaryText"), p("primaryBg"), 4.5]];
  const low = pairs.map(([n, a, b, min]) => [n, frameContrast(a, b), min]).filter(([, r, min]) => r < min);
  expect(!low.length, `${what}: low contrast: ${low.map(([n, r, min]) => `${n} ${r.toFixed(2)}:1 (needs ${min})`).join(", ")}`);
  return Math.min(...pairs.map(([, a, b]) => frameContrast(a, b)));
}
// The checks every frame page shares: layout at 1280 and 390 px, the four tiles, colours in both themes, the guide link.
async function frameCommon(page, lang) {
  const out = [];
  await page.setViewportSize({ width: 1280, height: 900 });
  const wide = await frameLayout(page);
  expectWideLayout(wide, "1280 px");
  expect(/^"?Inter"?,/.test(wide.font), `the page draws with ${wide.font}, not Inter`);
  out.push(`1280 px: frame ${wide.frame.w} px, two ${wide.how.w} px panels with a ${wide.gap} px gap, help block full width`);
  const tiles = await frameTiles(page);
  expectTiles(tiles, lang, "tiles");
  out.push(`4 tiles (${tiles.map((t) => t.name).join(", ")})`);
  // hover: on a desktop the tile turns (a tilt card, see "Tilt cards (...)") and its border takes the category colour
  await page.hover(".o-tile");
  await page.waitForTimeout(400);
  const hover = await page.evaluate((tilt) => { const t = document.querySelector(".o-tile"); const s = getComputedStyle(t);
    const w = new DOMMatrix(tilt), m = new DOMMatrix(s.transform === "none" ? "matrix(1,0,0,1,0,0)" : s.transform);
    return { off: Math.max(...["m11", "m12", "m13", "m21", "m22", "m23", "m31", "m32", "m33"].map((k) => Math.abs(m[k] - w[k]))), border: s.borderTopColor, cat: getComputedStyle(t.querySelector(".icon-box")).color }; }, TILT);
  expect(hover.off < 0.001 && hover.border === hover.cat, `tile hover: ${hover.off} away from ${TILT}, border ${hover.border}, category colour ${hover.cat}`);
  await page.mouse.move(0, 0);
  const still = await page.addStyleTag({ content: "*{transition:none !important;animation:none !important}" });
  const dark = expectFrameContrast(await frameColours(page), "dark");
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  const light = expectFrameContrast(await frameColours(page), "light");
  await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  await still.evaluate((el) => el.remove());
  out.push(`text and icons at ${dark.toFixed(2)}:1 or more in dark, ${light.toFixed(2)}:1 or more in light`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(100);
  expectNarrowLayout(await frameLayout(page), "390 px");
  out.push("390 px: stacked tool, How it works, Related tools, Help and details, no sideways scroll");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(400); // the frame doesn't animate a change that comes with a window resize
  return out;
}
// ----- The page frame on every frame page (assets/frame/, scripts/sync_frame.py, .claude/docs/frame.md) -----
// One case per page in assets/frame/pages.json, EN and ES, run as their own CI job (--group frame): the frame script
// equal to its source, the idle and active states, the row built from the tool's data (steps, guide line, headings,
// the four tiles as tilt cards), the share button under the row and Help and details last. Each pilot keeps its
// deep case ("Page frame (WhatsApp link generator)", "Page frame (Merge PDF)") for what is particular to it.
const FRAME_SOURCE_JS = "<script>\n" + (await readFile(`${REPO_ROOT}assets/frame/frame.js`, "utf-8")).replace(/\r\n/g, "\n").replace(/\n*$/, "\n") + "</script>\n";
const FRAME_STRINGS = JSON.parse(await readFile(`${REPO_ROOT}assets/frame/strings.json`, "utf-8"));
const FRAME_TOOLS = JSON.parse(await readFile(`${REPO_ROOT}assets/frame/tools.json`, "utf-8")).tools;
const FRAME_MANIFEST_PAGES = JSON.parse(await readFile(`${REPO_ROOT}assets/frame/pages.json`, "utf-8")).pages
  .filter((rel) => !rel.startsWith("es/")).map((rel) => "/" + rel.replace(/index\.html$/, ""));
const FRAME_JS_START = "<!-- frame.js: start.", FRAME_JS_END = "<!-- frame.js: end -->";
function framePageScript(html) {
  const x = html.replace(/\r\n/g, "\n"), a = x.indexOf(FRAME_JS_START), b = x.indexOf(FRAME_JS_END);
  return a < 0 || b < a ? null : x.slice(x.indexOf("\n", a) + 1, b);
}
const FRAME_CASE_PREFIX = "Page frame (every frame page)";
function frameSharedCase(path) {
  return {
    name: `${FRAME_CASE_PREFIX} ${path}`,
    page: path,
    vendor: [],
    async run(page, lang) {
      const slug = path.replace(/^\/|\/$/g, ""), data = FRAME_TOOLS[slug], s = FRAME_STRINGS[lang], pre = lang === "es" ? "/es/" : "/";
      const script = framePageScript(await readFile(`${REPO_ROOT}${lang === "es" ? "es/" : ""}${slug}/index.html`, "utf-8"));
      const expectScript = (x) => expect(x === FRAME_SOURCE_JS, `the frame script on ${pre}${slug}/ isn't the one in assets/frame/frame.js (run python scripts/sync_frame.py --write)`);
      expectScript(script);
      const want = { how: s.how_title, related: s.related_title, help: s.help_title,
        guide: data.guide ? `${pre}blog/${data.guide}/` : null, lead: s.guide_lead, tiles: data.related.map((x) => pre + x + "/") };
      // The steps are HTML in tools.json: compare the text the browser makes of them.
      const steps = await page.evaluate((list) => list.map((h) => { const d = document.createElement("div"); d.innerHTML = h; return d.textContent.replace(/\s+/g, " ").trim(); }), data.steps[lang]);
      const read = () => page.evaluate(() => {
        const q = (x) => document.querySelector(x), all = (x) => [...document.querySelectorAll(x)];
        const text = (el) => (el ? el.textContent.replace(/\s+/g, " ").trim() : null);
        const follows = (a, b) => !!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        const frame = q(".o-frame-top"), row = q(".o-row"), share = q(".share-tool"), help = q("details.more.o-help");
        const shown = (sel) => all(`.o-frame-top ${sel}`).filter((e) => e.getClientRects().length > 0).length;
        const guide = q(".o-row .how .o-guide"), lead = guide?.querySelector("span")?.firstChild?.textContent.trim() || null;
        return { state: frame?.getAttribute("data-state"), idleShown: shown(".o-when-idle"), activeShown: shown(".o-when-active"),
          idleAll: all(".o-frame-top .o-when-idle").length, activeAll: all(".o-frame-top .o-when-active").length,
          rows: all(".o-row").length, how: text(q(".o-row .how h2")), related: text(q(".o-row .related-aside h2")),
          steps: all(".o-row .how .o-steps > li").map(text), guides: all(".o-guide").length,
          guideHref: guide?.querySelector("a")?.getAttribute("href") || null, guideLead: lead,
          guideIcon: !!guide?.querySelector('svg.o-icon[aria-hidden="true"]'),
          tiles: all(".o-row .related-aside .o-tiles > .o-pr > a.o-tile.o-cd").map((a) => ({ href: a.getAttribute("href"),
            gears: a.querySelectorAll(':scope > span.o-gears[aria-hidden="true"] > svg').length, name: text(a.querySelector(".o-tile-name")) })),
          allTiles: all(".o-tile").length, shares: all(".share-tool").length, help: text(help?.querySelector("summary")),
          order: follows(frame, row) && follows(row, share) && !row?.contains(share) && follows(share, help) && !row?.contains(help),
          inMain: [frame, row, share, help].every((e) => !!e && !!q("main")?.contains(e)), overflow: document.documentElement.scrollWidth - window.innerWidth };
      });
      const expectRow = (x) => {
        expect(x.rows === 1 && x.how === want.how && x.related === want.related, `the row: ${x.rows} rows, headings "${x.how}" and "${x.related}" (want "${want.how}" and "${want.related}")`);
        expect(JSON.stringify(x.steps) === JSON.stringify(steps), `How it works: ${JSON.stringify(x.steps)} (want ${JSON.stringify(steps)} from assets/frame/tools.json)`);
        expect(want.guide ? x.guides === 1 && x.guideHref === want.guide && x.guideLead === want.lead && x.guideIcon : x.guides === 0,
          `the guide line: ${x.guides} lines, ${x.guideHref} after "${x.guideLead}" (want ${want.guide ? `${want.guide} after "${want.lead}"` : "none"})`);
        expect(x.allTiles === 4 && JSON.stringify(x.tiles.map((y) => y.href)) === JSON.stringify(want.tiles) && x.tiles.every((y) => y.gears === 1 && y.name),
          `Related tools: ${x.allTiles} tiles, ${JSON.stringify(x.tiles)} (want the tilt cards ${want.tiles.join(", ")})`);
        expect(x.shares === 1 && x.help === want.help && x.order && x.inMain,
          `${x.shares} share buttons, Help "${x.help}" (want "${want.help}"), order frame, row, share, help ${x.order}, all in <main> ${x.inMain}`);
      };
      const expectState = (x, st) => expect(x.state === st && (st === "idle" ? x.activeShown === 0 && x.idleShown === x.idleAll : x.idleShown === 0),
        `the frame is "${x.state}" with ${x.idleShown} of ${x.idleAll} idle and ${x.activeShown} of ${x.activeAll} active parts shown (want ${st})`);
      await page.setViewportSize({ width: 1280, height: 900 });
      const idle = await read();
      expectRow(idle);
      expectState(idle, "idle");
      await page.evaluate(() => window.oFrameState("active"));
      const active = await read();
      expectState(active, "active");
      await page.evaluate(() => window.oFrameState("idle"));
      expectState(await read(), "idle");
      await page.setViewportSize({ width: 390, height: 844 });
      const narrow = await read();
      expect(narrow.overflow <= 0, `390 px: the page scrolls sideways by ${narrow.overflow} px`);
      return `the frame script equal to assets/frame/frame.js; idle (${idle.idleAll} idle parts shown, ${idle.activeAll} active hidden), then active and back; ` +
        `${idle.steps.length} steps, ${want.guide ? "the guide line" : "no guide line"}, ${idle.tiles.length} tilt card tiles (${idle.tiles.map((y) => y.name).join(", ")}) from assets/frame/tools.json; ` +
        `one share button under the row, then Help and details; no sideways scroll at 390 px; ` +
        [mustFail("a frame script that differs from its source", () => expectScript(script + " ")),
          mustFail("a step changed by hand", () => expectRow({ ...idle, steps: [...idle.steps.slice(1), "x"] })),
          mustFail("tiles in another order", () => expectRow({ ...idle, tiles: [...idle.tiles].reverse() })),
          mustFail("a guide line where the data has none, or none where it has one", () => expectRow({ ...idle, guides: want.guide ? 0 : 1 })),
          mustFail("Help and details before the share button", () => expectRow({ ...idle, order: false })),
          mustFail("idle parts shown while active", () => expectState({ ...active, idleShown: 1 }, "active"))].join("; ");
    },
  };
}
// ----- Animated verbs: the looping SVG in the idle frame (assets/verbs/, scripts/sync_verbs.py, .claude/docs/verbs.md) -----
// The verb's state: how many there are, where, its size against --o-verb-size, the 8 px inset of its <svg>, its
// colours (the category colour on a var(--o-bg) tile), what a screen reader and the keyboard get, its animations,
// whether it overlaps the upload zone's text, and the frame's height.
const verbState = (page) => page.evaluate(() => {
  const all = document.querySelectorAll(".o-v-vs"), v = all[0];
  const frame = document.querySelector(".o-frame-top").getBoundingClientRect().height;
  if (!v) return { count: 0, frame };
  const svg = v.querySelector("svg"), cs = getComputedStyle(v), r = v.getBoundingClientRect(), s = svg.getBoundingClientRect();
  const t = document.getElementById("dropzoneText").getBoundingClientRect();
  const probe = document.createElement("span"); probe.style.color = "var(--o-cat-pdf)"; document.body.append(probe);
  const cat = getComputedStyle(probe).color; probe.style.color = "var(--o-bg)"; const bgToken = getComputedStyle(probe).color; probe.remove();
  return { count: all.length, frame, inZone: !!v.closest(".o-frame-top label.dropzone.o-when-idle"), shown: v.getClientRects().length > 0,
    w: r.width, h: r.height, size: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--o-verb-size")),
    inset: [s.left - r.left, s.top - r.top, r.right - s.right, r.bottom - s.bottom], radius: cs.borderTopLeftRadius,
    bg: cs.backgroundColor, bgToken, color: cs.color, cat, pageFill: getComputedStyle(v.querySelector(".o-v-pg1")).fill,
    lineOpacity: +getComputedStyle(v.querySelector(".o-v-ln")).opacity,
    hidden: svg.getAttribute("aria-hidden"), focusable: svg.getAttribute("focusable"), title: !!v.querySelector("title"),
    role: v.getAttribute("role") || svg.getAttribute("role"), tabindex: v.hasAttribute("tabindex") || !!v.querySelector("[tabindex]"),
    tabIndex: Math.max(v.tabIndex, svg.tabIndex), text: v.textContent,
    anims: v.getAnimations({ subtree: true }).map((a) => `${a.animationName}:${a.playState}`).sort(),
    overlap: !(r.bottom <= t.top || r.top >= t.bottom || r.right <= t.left || r.left >= t.right), gap: t.top - r.bottom,
    overflow: document.documentElement.scrollWidth - window.innerWidth };
});
function expectVerb(s, size, what) {
  expect(s.count === 1 && s.inZone && s.shown, `${what}: ${s.count} verbs, in the idle upload zone ${s.inZone}, shown ${s.shown}`);
  expect(s.size === size && Math.abs(s.w - size) < 0.5 && Math.abs(s.h - size) < 0.5, `${what}: the verb is ${s.w} x ${s.h} px, --o-verb-size ${s.size} px (want ${size})`);
  expect(s.inset.every((x) => Math.abs(x - 8) < 0.5) && s.radius === "14px", `${what}: the <svg> inset is ${s.inset.join("/")} px, the radius ${s.radius} (want 8 px, 14px)`);
  expect(s.color === s.cat && s.bg === s.bgToken && s.pageFill === s.bgToken, `${what}: colour ${s.color} (category ${s.cat}), tile ${s.bg} and page fill ${s.pageFill} (want --o-bg ${s.bgToken})`);
  expect(s.hidden === "true" && s.focusable === "false" && !s.title && !s.role && !s.tabindex && s.tabIndex < 0 && !s.text.trim(),
    `${what}: aria-hidden ${s.hidden}, focusable ${s.focusable}, title ${s.title}, role ${s.role}, tabindex ${s.tabindex} (${s.tabIndex}), text "${s.text}"`);
  expect(!s.overlap && s.gap >= 11.5, `${what}: the verb overlaps the upload zone's text or sits ${s.gap} px from it (want the 12 px gap)`);
  expect(s.overflow <= 0, `${what}: the page scrolls sideways by ${s.overflow} px`);
}
function expectVerbRunning(s, what) {
  expect(s.anims.join() === "o-v-mgl:running,o-v-mgr:running", `${what}: the verb's animations are ${s.anims.join(", ") || "none"} (want o-v-mgl and o-v-mgr running)`);
}
const VERB_CONTRAST = (s) => {
  const c = frameRgba(s.color), bg = frameRgba(s.bg);
  return { outline: frameContrast(c, bg), lines: frameContrast(frameOver([...c.slice(0, 3), s.lineOpacity], bg), bg) };
};
// The verb's pixels, twice: at 0.3 s and at 1.8 s after the page started loading (the times it was really taken too).
async function verbFrames(page) {
  await page.reload();
  await page.mouse.move(0, 0);
  const shotAt = async (ms) => {
    const now = await page.evaluate(() => performance.now());
    if (ms > now) await page.waitForTimeout(ms - now);
    const at = await page.evaluate(() => performance.now());
    return { at, png: await page.locator(".o-v-vs").screenshot() };
  };
  const a = await shotAt(300), b = await shotAt(1800);
  return { a: a.png, b: b.png, times: [Math.round(a.at), Math.round(b.at)] };
}

// ----- Tilt cards: the Related tools tiles of the frame pages (claude/orisod-2-motion-and-cards.md, "Card effect spec") -----
const TILT = "rotate3d(.5,1,0,24deg)";
// Every tile's state: how far its transform is from the spec's turn (and whether it turns at all), whether the card
// keeps its 3D (transform-style preserve-3d, so its icon and name lift in Z), the lifts, its height, the wrapper's
// z-index, the border and category colours, the shadow, the focus ring, and the gears (the layer's display, the gears'
// opacity, set on the <svg> as in the mockup, their outline: fill and stroke width of every path and circle, and their
// animations).
const tiltState = (page) => page.evaluate((tilt) => {
  const want = new DOMMatrix(tilt);
  const matrix = (v) => new DOMMatrix(v === "none" ? "matrix(1,0,0,1,0,0)" : v);
  return [...document.querySelectorAll(".related-aside .o-pr")].map((pr) => {
    const card = pr.querySelector(".o-cd"), g = pr.querySelector(".o-gears"), cs = getComputedStyle(card), gs = getComputedStyle(g);
    const m = matrix(cs.transform);
    const anims = g.getAnimations({ subtree: true }).filter((a) => (a.animationName || "").startsWith("o-gear"));
    return { href: card.getAttribute("href"), name: card.querySelector(".o-tile-name").textContent.trim(),
      off: Math.max(...["m11", "m12", "m13", "m21", "m22", "m23", "m31", "m32", "m33"].map((k) => Math.abs(m[k] - want[k]))), turned: !m.is2D,
      preserve: cs.transformStyle === "preserve-3d", height: card.offsetHeight, shadow: cs.boxShadow,
      iconZ: matrix(getComputedStyle(card.querySelector(".icon-box")).transform).m43, nameZ: matrix(getComputedStyle(card.querySelector(".o-tile-name")).transform).m43,
      zIndex: getComputedStyle(pr).zIndex, border: cs.borderTopColor, cat: getComputedStyle(card.querySelector(".icon-box")).color,
      ring: `${cs.outlineStyle} ${cs.outlineWidth}`, focused: document.activeElement === card,
      gears: { display: gs.display, opacity: Number(getComputedStyle(g.querySelector("svg")).opacity), running: anims.filter((a) => a.playState === "running").length, anims: anims.length,
        outline: [...g.querySelectorAll("path, circle")].map((e) => `${getComputedStyle(e).fill}/${getComputedStyle(e).strokeWidth}`).join(" ") } };
  });
}, TILT);
// One tile's boxes on screen, with its gears held at the start of their turn (a turning path's box is the box of its
// turned bounding square, larger than the gear itself): each gear's whole box and the part the card's clip shows, the
// name and the icon, the card, the paint order (the gears' layer and the content's z-index), and how far the focus
// ring (2 px, 2 px out) is clipped by any ancestor.
const tiltBoxes = (page, i) => page.evaluate((i) => {
  const pr = document.querySelectorAll(".related-aside .o-pr")[i], card = pr.querySelector(".o-cd"), g = pr.querySelector(".o-gears");
  for (const a of g.getAnimations({ subtree: true })) { a.pause(); a.currentTime = 0; }
  const box = (r) => ({ l: r.left, t: r.top, r: r.right, b: r.bottom });
  const cut = (a, b) => ({ l: Math.max(a.l, b.l), t: Math.max(a.t, b.t), r: Math.min(a.r, b.r), b: Math.min(a.b, b.b) });
  const area = (r) => Math.max(0, r.r - r.l) * Math.max(0, r.b - r.t);
  const clip = box(g.getBoundingClientRect());
  const gears = [...g.querySelectorAll("path")].map((p) => { const w = box(p.getBoundingClientRect()); const c = cut(w, clip);
    return { ...c, whole: w, shown: area(c) / area(w), h: w.b - w.t }; });
  const ring = box(card.getBoundingClientRect());
  const out = { l: ring.l - 4, t: ring.t - 4, r: ring.r + 4, b: ring.b + 4 };
  let clipped = 0;
  for (let el = pr.parentElement; el; el = el.parentElement) {
    const s = getComputedStyle(el);
    if (s.overflowX === "visible" && s.overflowY === "visible") continue;
    const c = box(el.getBoundingClientRect());
    clipped = Math.max(clipped, c.l - out.l, c.t - out.t, out.r - c.r, out.b - c.b);
  }
  const z = (el) => { const s = getComputedStyle(el); return s.position === "static" ? null : (s.zIndex === "auto" ? 0 : Number(s.zIndex)); };
  return { gears, name: box(card.querySelector(".o-tile-name").getBoundingClientRect()), icon: box(card.querySelector(".icon-box").getBoundingClientRect()),
    card: ring, clip, clipped, order: { gears: z(g), icon: z(card.querySelector(".icon-box")), name: z(card.querySelector(".o-tile-name")) } };
}, i);
const overlap = (a, b) => Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
function expectTurned(s, what) {
  expect(s.off < 0.001 && s.turned && s.preserve && Math.abs(s.iconZ - 34) < 0.01 && Math.abs(s.nameZ - 22) < 0.01 && s.zIndex === "3" && s.border === s.cat &&
    s.shadow === "rgba(0, 0, 0, 0.6) 0px 22px 34px -14px" && s.height >= 150,
    `${what}: tile ${s.href} is ${s.off} away from ${TILT} (turned ${s.turned}), preserve-3d ${s.preserve}, icon lifted ${s.iconZ} px and name ${s.nameZ} px, ` +
    `z-index ${s.zIndex}, border ${s.border} (category ${s.cat}), shadow ${s.shadow}, ${s.height} px tall`);
  expect(s.gears.display === "block" && Math.abs(s.gears.opacity - 0.7) < 0.001 && s.gears.anims === 2 && s.gears.running === 2 && s.gears.outline === "none/2px none/2px none/2px none/2px",
    `${what}: tile ${s.href} gears ${JSON.stringify(s.gears)}, not shown at 70% as outlines (fill none, stroke 2px) with both turning`);
}
function expectAtRest(s, what) {
  expect(!s.turned && s.zIndex !== "3" && s.gears.opacity === 0 && s.gears.running === 0, `${what}: tile ${s.href} at rest: turned ${s.turned}, z-index ${s.zIndex}, gears ${JSON.stringify(s.gears)}`);
}
// No tilt and no turning gears (reduced motion, a touch screen, a phone); the hover/focus border stays.
function expectFlat(s, what, gearsShown) {
  expect(!s.turned && Math.abs(s.iconZ) < 0.01 && Math.abs(s.nameZ) < 0.01 && s.gears.running === 0,
    `${what}: tile ${s.href} turned ${s.turned}, layers at ${s.iconZ}/${s.nameZ} px, ${s.gears.running} gears turning`);
  expect(gearsShown ? s.gears.display === "block" : s.gears.display === "none", `${what}: tile ${s.href} gears ${JSON.stringify(s.gears)}`);
}
// The mockup's gears: both in the lower right, cut only by the card's edge (the small one at least 90% shown, the big one
// at least 50%: the mockup's fixed 8 px and 10 px overhang cuts more of it on the narrowest tiles, 110 px wide at 640 px), inside the card, never over the icon, and painted behind the content: the gears' layer
// at z-index 0, the icon and the name positioned above it (the name may pass in front of the gears; that's intended).
function expectGearsShown(b, what) {
  const inside = b.gears.every((g) => g.l >= b.card.l - 0.5 && g.r <= b.card.r + 0.5 && g.t >= b.card.t - 0.5 && g.b <= b.card.b + 0.5);
  const lowerRight = b.gears.every((g) => (g.l + g.r) / 2 > (b.card.l + b.card.r) / 2 && (g.t + g.b) / 2 > (b.card.t + b.card.b) / 2);
  const icon = b.gears.reduce((x, g) => x + overlap(g, b.icon), 0);
  const behind = b.order.gears === 0 && b.order.icon >= 1 && b.order.name >= 1;
  expect(b.gears.length === 2 && b.gears[0].shown >= 0.5 && b.gears[1].shown >= 0.9 && b.gears[0].h >= 25 && inside && lowerRight && icon === 0 && behind,
    `${what}: gears shown ${b.gears.map((g) => g.shown.toFixed(2)).join("/")}, big ${b.gears[0]?.h.toFixed(1)} px, inside ${inside}, lower right ${lowerRight}, ` +
    `${icon.toFixed(1)} px² over the icon, paint order ${JSON.stringify(b.order)}`);
}
const sideways = (page) => frameSettled(page, () => document.documentElement.scrollWidth - document.documentElement.clientWidth);
async function tiltCards(page, lang, path) {
  const out = [];
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  const rest = await tiltState(page);
  expect(rest.length === 4, `${rest.length} tilt cards in Related tools, not 4`);
  rest.forEach((s) => expectAtRest(s, "1280 px at rest"));
  // Names: each tile is a link named by its tool name alone (the gears add nothing).
  for (const s of rest) {
    const n = await page.locator(".related-aside").getByRole("link", { name: s.name, exact: true }).count();
    expect(n === 1, `no link named exactly "${s.name}" in Related tools (${n})`);
  }
  out.push(`4 tiles at rest (flat, gears hidden and still), each a link named only "${rest.map((s) => s.name).join('", "')}"`);
  // Hover: the card turns (its icon and name lifted), its wrapper comes on top, the gears show at 70% and turn; they move.
  for (let i = 0; i < 4; i++) {
    await page.hover(`.related-aside .o-pr >> nth=${i}`);
    await page.waitForTimeout(450);
    const s = (await tiltState(page))[i];
    expectTurned(s, "hover");
    const turn = () => page.evaluate((i) => getComputedStyle(document.querySelectorAll(".related-aside .o-gear-a")[i]).transform, i);
    const a = await turn();
    await page.waitForTimeout(250);
    expect(a !== (await turn()), `hover: tile ${s.href}'s gears don't turn`);
    expect(i !== 0 || (await sideways(page)) <= 0, "1280 px with a tile turned: the page scrolls sideways");
  }
  await page.mouse.move(0, 0);
  await page.waitForTimeout(450);
  (await tiltState(page)).forEach((s) => expectAtRest(s, "after the pointer leaves"));
  out.push("hover turns each tile (rotate3d(.5,1,0,24deg), preserve-3d, icon 34 px and name 22 px up, 150 px or taller, z-index 3, category border, the mockup's shadow), outline gears at 70% and turning; back at rest after");
  // Keyboard: Tab from the guide link reaches the four tiles in order, each turned with its ring.
  await page.focus(".o-guide a");
  const order = [];
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(450);
    const s = (await tiltState(page))[i];
    order.push(s.focused ? s.href : "(elsewhere)");
    expect(s.focused && s.ring === "solid 2px", `Tab ${i + 1}: tile ${s.href} focused ${s.focused}, ring ${s.ring}`);
    expectTurned(s, "keyboard focus");
    const b = await tiltBoxes(page, i);
    expect(b.clipped <= 0, `keyboard focus: tile ${s.href}'s focus ring is clipped by ${b.clipped} px`);
    expectGearsShown(b, `keyboard focus, tile ${i + 1}`);
  }
  expect(order.join() === rest.map((s) => s.href).join(), `Tab order ${order.join(", ")}`);
  out.push("Tab from the guide link reaches the 4 tiles in order, each turned with its 2 px ring, not clipped, its gears shown");
  // The gears, large and almost whole, behind the content, on every tile turned at 1280, 640 and 561 px.
  await page.keyboard.press("Escape");
  await page.reload();
  let checked = 0, least = Infinity, big = Infinity;
  for (const width of [1280, 640, 561]) {
    await page.setViewportSize({ width, height: 900 });
    for (let i = 0; i < 4; i++) {
      await page.hover(`.related-aside .o-pr >> nth=${i}`);
      await page.waitForTimeout(450);
      const b = await tiltBoxes(page, i);
      expectGearsShown(b, `${width} px, tile ${i + 1} turned`);
      least = Math.min(least, b.gears[0].shown);
      big = Math.min(big, b.gears[0].h);
      checked++;
    }
    await page.reload();
  }
  out.push(`gears in the lower right of ${checked} turned tiles (big one ${big.toFixed(1)} px or more, at least ${(least * 100).toFixed(0)}% shown; small one whole), behind the icon and the name, never over the icon`);
  // Reduced motion: no tilt, the gears show still; the border stays.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.hover(".related-aside .o-pr");
  await page.waitForTimeout(200);
  const reduced = (await tiltState(page))[0];
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expectFlat(reduced, "reduced motion", true);
  expect(reduced.border === reduced.cat, `reduced motion: the hover border is ${reduced.border}, not the category colour`);
  out.push("reduced motion: no tilt, the gears shown still, the category border kept");
  // Up to 560 px (and at phone widths): no tilt, no gears.
  const flats = [];
  for (const width of [560, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.hover(".related-aside .o-pr");
    await page.waitForTimeout(400);
    const s = (await tiltState(page))[0];
    expectFlat(s, `${width} px`, false);
    const over = await sideways(page);
    expect(width === 560 || over <= 0, `${width} px: the page scrolls sideways by ${over} px`);
    flats.push(width);
  }
  out.push(`at ${flats.join(", ")} px no tilt and no gears; no sideways scroll at 390 and 320 px`);
  // A touch screen (hover: none) at desktop width: no tilt, no gears, by tap or by keyboard.
  const touch = await waShareContext(page.context().browser(), lang, { hasTouch: true, viewport: { width: 1280, height: 900 } }, null, path);
  try {
    const none = await touch.page.evaluate(() => matchMedia("(hover: none)").matches);
    await touch.page.hover(".related-aside .o-pr");
    await touch.page.focus(".o-guide a");
    await touch.page.keyboard.press("Tab");
    await touch.page.waitForTimeout(400);
    const s = (await tiltState(touch.page))[0];
    expect(none, "the touch context doesn't match (hover: none)");
    expectFlat(s, "(hover: none)", false);
    expect(s.focused && s.ring === "solid 2px", `(hover: none): the first tile focused ${s.focused}, ring ${s.ring}`);
    expect(!touch.errors.length, `(hover: none): page errors ${touch.errors.join(" | ")}`);
  } finally {
    await touch.context.close();
  }
  out.push("(hover: none) at 1280 px: no tilt and no gears, the tile still focusable with its ring");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.hover(".related-aside .o-pr");
  await page.waitForTimeout(450);
  const sample = (await tiltState(page))[0];
  const boxes = await tiltBoxes(page, 0);
  return out.join("; ") + "; " + [
    mustFail("a tile that doesn't turn on hover", () => expectTurned({ ...sample, off: 0.4, turned: false }, "test")),
    mustFail("gears still while hovered", () => expectTurned({ ...sample, gears: { ...sample.gears, running: 0 } }, "test")),
    mustFail("a card without its lift (flat inside)", () => expectTurned({ ...sample, preserve: false, iconZ: 0, nameZ: 0 }, "test")),
    mustFail("filled gears", () => expectTurned({ ...sample, gears: { ...sample.gears, outline: sample.gears.outline.replace(/none/g, "rgb(251, 146, 60)") } }, "test")),
    mustFail("a tile under 150 px", () => expectTurned({ ...sample, height: 128 }, "test")),
    mustFail("gears shown at rest", () => expectAtRest({ ...sample, turned: false, zIndex: "auto", gears: { ...sample.gears, running: 0, opacity: 0.7 } }, "test")),
    mustFail("a tilt under reduced motion", () => expectFlat({ ...reduced, turned: true }, "test", true)),
    mustFail("gears turning under reduced motion", () => expectFlat({ ...reduced, gears: { ...reduced.gears, running: 2 } }, "test", true)),
    mustFail("gears on a touch screen", () => expectFlat({ ...sample, turned: false, gears: { display: "block", opacity: 0, anims: 0, running: 0 } }, "test", false)),
    mustFail("a gear mostly cut off", () => expectGearsShown({ ...boxes, gears: [{ ...boxes.gears[0], shown: 0.3 }, boxes.gears[1]] }, "test")),
    mustFail("gears painted above the label", () => expectGearsShown({ ...boxes, order: { gears: 2, icon: 1, name: 1 } }, "test")),
    mustFail("gears over the icon", () => expectGearsShown({ ...boxes, gears: [{ ...boxes.gears[0], ...boxes.icon }, boxes.gears[1]] }, "test")),
  ].join("; ");
}
async function frameGuideLink(page) {
  const link = page.locator(".o-guide a");
  const [href, text] = [await link.getAttribute("href"), (await link.textContent()).trim()];
  // a real click inside the link's first line box (the link wraps, so its bounding box also covers the lead-in text)
  const at = await link.evaluate((a) => { a.scrollIntoView({ block: "center" }); const r = a.getClientRects()[0]; return { x: r.left + 4, y: r.top + r.height / 2 }; });
  await Promise.all([page.waitForURL("**" + href, { waitUntil: "commit" }), page.mouse.click(at.x, at.y)]);
  await page.waitForSelector("main h1");
  const h1 = (await page.textContent("main h1")).trim();
  expect(h1 === text, `the guide link "${text}" opened a page whose H1 is "${h1}"`);
  return `the guide link opens ${href} ("${h1}")`;
}

// Download file names, PR 2: the single-file PDF tools. One table row per tool: its page, the file it's given,
// how to get its download, and its word (EN, ES; null for the format converters, which add none). Each case uploads
// FILE_NAME_INPUT with the row's extension, checks the saved name, the link's download attribute and the name
// shown in the result card, and for a PDF-in, PDF-out tool feeds the output name back and must get the same name.
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
// A one-page PDF with a filled-in text field, built by the page's own pdf-lib (fill and flatten need a form).
const formPdf = async (page) => Buffer.from(await page.evaluate(async () => {
  const doc = await PDFLib.PDFDocument.create();
  const p = doc.addPage([612, 792]);
  doc.getForm().createTextField("name").addToPage(p, { x: 72, y: 600, width: 200, height: 24 });
  return doc.saveAsBase64();
}), "base64");
const PDF_TWO = () => fixturePdf("Name test", ["page 1", "page 2"]);
// Clicks `button` (again while the tool is still getting ready) until the result link appears.
async function resultLink(page, button) {
  const link = page.locator("#result a[download]");
  for (let i = 0; i < 60 && !(await link.count()); i++) {
    await page.locator(button).click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(250);
  }
  return link;
}
const viaLink = (button, before) => async (page) => {
  if (before) await before(page);
  return fileNameResult(page, await resultLink(page, button), "#result .result-filename, #result [data-file-name]");
};
const viaClick = (prepare, button) => async (page) => {
  await prepare(page);
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.click(button)]);
  return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
};
const FILE_NAME_TOOLS = [
  { tool: "add-page-numbers", words: ["numbered", "numerado"], get: viaLink("#addNumbersBtn") },
  { tool: "add-stamps", words: ["stamped", "sellado"], get: viaLink("#downloadBtn") },
  { tool: "crop-pdf-pages", words: ["cropped", "recortado"], get: viaLink("#saveBtn") },
  { tool: "delete-pdf-pages", words: ["pages-deleted", "paginas-eliminadas"], get: viaLink("#saveBtn", (page) => page.fill("#rangeField", "2")) },
  { tool: "edit-pdf-metadata", words: ["metadata", "metadatos"], get: viaLink("#saveBtn") },
  { tool: "fill-pdf-forms", input: "form", words: ["filled", "rellenado"], get: viaLink("#downloadBtn") },
  { tool: "flatten-pdf", input: "form", words: ["flattened", "aplanado"], get: async (page) => {
      // Flatten PDF works as soon as the file is chosen: no button.
      const link = page.locator("#result a[download]");
      await link.waitFor({ timeout: 60000 }).catch(async () => {
        throw new Error(`no result link; the page says "${await page.textContent("#infoMsg")}" / "${await page.textContent("#errorMsg")}"`);
      });
      return fileNameResult(page, link, "#result .result-filename");
    } },
  { tool: "n-up-pdf", words: ["2up", "2up"], get: viaLink("#combineBtn") },
  { tool: "pdf-booklet-maker", words: ["booklet", "folleto"], get: viaLink("#createBtn") },
  { tool: "pdf-color-filters", words: ["filtered", "filtrado"], get: viaLink("#applyBtn", (page) => page.locator('[data-filter="grayscale"]').click({ timeout: 30000 })) },
  { tool: "pdf-editor", words: ["edited", "editado"], get: viaLink("#downloadBtn", async (page) => { // it saves only once something was added
    await page.waitForFunction(() => !document.getElementById("editorWorkspace").hidden, null, { timeout: 30000 });
    await page.locator(".editor-page-wrap").first().click({ position: { x: 60, y: 60 } });
    await page.locator(".textbox-input").fill("Note");
    await page.locator(".textbox-input").blur();
  }) },
  { tool: "pdf-header-footer", words: ["header-footer", "encabezado-pie"], get: viaLink("#applyBtn") },
  { tool: "pdf-page-organizer", words: ["organized", "organizado"], get: viaLink("#saveBtn") },
  { tool: "remove-blank-pages", input: "blank", words: ["blanks-removed", "sin-blancas"],
    get: viaClick((page) => page.locator("#saveBtn:not([disabled])").waitFor({ timeout: 60000 }), "#saveBtn") },
  { tool: "repair-pdf", words: ["repaired", "reparado"], get: viaLink("#repairBtn") },
  { tool: "resize-pdf-pages", words: ["resized", "redimensionado"], get: viaLink("#saveBtn") },
  { tool: "watermark-pdf", words: ["watermarked", "marca-de-agua"], get: viaLink("#downloadBtn") },
  { tool: "extract-pdf-text", words: ["text", "texto"], ext: "txt",
    get: viaClick(async (page) => {
      await page.click("#extractBtn", { timeout: 30000 });
      await page.locator("#downloadBtn").waitFor({ state: "visible", timeout: 60000 });
    }, "#downloadBtn") },
  { tool: "excel-to-pdf", input: "xlsx", words: [null, null], get: viaLink("#convertBtn") },
  { tool: "powerpoint-to-pdf", input: "pptx", words: [null, null], get: viaLink("#convertBtn") },
  { tool: "word-to-pdf", input: "docx", words: [null, null], get: viaLink("#convertBtn") },
  { tool: "pdf-to-word", words: [null, null], ext: "docx", get: viaLink("#convertBtn") },
];
async function fileNameInput(page, row, name) {
  if (row.input === "xlsx") return { name: name + ".XLSX", mimeType: XLSX_TYPE, buffer: fixtureXlsx([["Item", "Qty"], ["Apple", 3]]) };
  if (row.input === "pptx") return { name: name + ".PPTX", mimeType: PPTX_TYPE, buffer: fixturePptx([["Name test", "One point"]]) };
  if (row.input === "docx") return { name: name + ".DOCX", mimeType: DOCX_TYPE, buffer: fixtureDocx(["Name test"]) };
  if (row.input === "form") return { name: name + ".PDF", mimeType: "application/pdf", buffer: await formPdf(page) };
  if (row.input === "blank") return { name: name + ".PDF", mimeType: "application/pdf", buffer: Buffer.from(await page.evaluate(RBP_MAKE, ["report", 0]), "base64") };
  return { name: name + ".PDF", mimeType: "application/pdf", buffer: PDF_TWO() };
}
const FILE_NAME_CASES = FILE_NAME_TOOLS.map((row) => ({
  name: `Download file names (${row.tool})`,
  page: `/${row.tool}/`,
  vendor: [],
  async run(page, lang) {
    const word = row.words[lang === "es" ? 1 : 0];
    const ext = row.ext || "pdf";
    const want = `${FILE_NAME_INPUT}${word ? "-" + word : ""}-orisod.${ext}`;
    const once = async (stem) => {
      // Empty the result first, so a link left from the first run can't stand in for the second one.
      await page.evaluate(() => { const r = document.getElementById("result"); if (r) r.replaceChildren(); });
      await page.setInputFiles("#fileInput", await fileNameInput(page, row, stem));
      return row.get(page);
    };
    const first = await once(FILE_NAME_INPUT);
    expectFileName(first, want, row.tool);
    const magic = { pdf: "%PDF-", txt: null, docx: "PK" }[ext];
    if (magic) expect(first.bytes.subarray(0, magic.length).toString() === magic, `${first.name} isn't a .${ext} file`);
    let again = "";
    if (!row.input || row.input === "form" || row.input === "blank") {
      if (ext === "pdf") {
        const second = await once(want.slice(0, -".PDF".length));
        expectFileName(second, want, `${row.tool}, the output name fed back`);
        again = `; fed back it stays ${second.name}`;
      }
    }
    const old = mustFail("the old name", () => expectFileName({ ...first, name: `${FILE_NAME_INPUT}${word ? "-" + word : ""}.${ext}` }, want, "test"));
    return `${FILE_NAME_INPUT}.${row.input ? row.input.replace(/form|blank/, "pdf").toUpperCase() : "PDF"} became ${first.name}${first.shown !== undefined ? " (shown as text in the result)" : ""}${again}; ${old}`;
  },
}));

// Download file names, PR 3: the image tools, one table row per tool, EN and ES, with FILE_NAME_IMAGE_INPUT and the
// row's extension. Editors (and EXIF Remover) get a picture they accept and feed the output name back (the output is
// a type they accept, so the name must stay the same); format converters add no word. A batch case checks every
// name Download All saves.
const FILE_NAME_IMAGE_INPUT = "Foto año 2026 ☕";
// A 16x12 picture, black left half, made once with Pillow 12.3.0 (no browser can encode AVIF): 310 bytes of AVIF, 84 of GIF.
const AVIF_FIXTURE = Buffer.from("AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAIwAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAEAAAAAwAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAK21kYXQSAAoJGAz+2iAhoNCAMhRGUeHhiGHnnnmgACB1hl753vH7bQ==", "base64");
const GIF_FIXTURE = Buffer.from("R0lGODdhEAAMAIEAAP///wAAAAAAAAAAACwAAAAAEAAMAAAILQADCBwoEIDBgwYJEkSIUOFAhgcdFoQIQGIAihUlYrS4USNFjh89QgQ5UiTDgAA7", "base64");
// A 16x12 24-bit BMP, black left half.
function fixtureBmp(w = 16, h = 12) {
  const row = Math.ceil((w * 3) / 4) * 4, size = 54 + row * h, b = Buffer.alloc(size);
  b.write("BM", 0); b.writeUInt32LE(size, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14);
  b.writeInt32LE(w, 18); b.writeInt32LE(h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28); b.writeUInt32LE(row * h, 34);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) b.fill(x < w / 2 ? 0 : 255, 54 + y * row + x * 3, 54 + y * row + x * 3 + 3);
  return b;
}
const SVG_FIXTURE = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="12"><rect width="8" height="12"/></svg>');
async function imageInput(page, type, stem) {
  if (type === "avif") return { name: stem + ".AVIF", mimeType: "image/avif", buffer: AVIF_FIXTURE };
  if (type === "gif") return { name: stem + ".GIF", mimeType: "image/gif", buffer: GIF_FIXTURE };
  if (type === "bmp") return { name: stem + ".BMP", mimeType: "image/bmp", buffer: fixtureBmp() };
  if (type === "heic") return { name: stem + ".HEIC", mimeType: "image/heic", buffer: HEIC_FIXTURE };
  // SVG is accepted by type, so the name here has no extension at all.
  if (type === "svg") return { name: stem, mimeType: "image/svg+xml", buffer: SVG_FIXTURE };
  if (type === "webp") return { name: stem + ".WEBP", mimeType: "image/webp", buffer: await fixtureImage(page, 120, 90, "image/webp") };
  if (type === "jpg") return { name: stem + ".JPG", mimeType: "image/jpeg", buffer: await fixtureImage(page, 120, 90, "image/jpeg") };
  return { name: stem + ".PNG", mimeType: "image/png", buffer: await fixtureImage(page, 120, 90, "image/png") };
}
const imageExt = { avif: "AVIF", gif: "GIF", bmp: "BMP", heic: "HEIC", svg: "", webp: "WEBP", jpg: "JPG", png: "PNG" };
// Drags a selection on the tool's canvas (Blur Area Tool, Social Media Crop). The format notes fill in just after the
// picture opens and can move the canvas, so it waits for the canvas to stay put, and on Social Media Crop it drags
// again if no selection box showed (a drag that started off the canvas, seen on slow CI machines).
async function dragOnCanvas(page) {
  const canvas = page.locator("#sourceCanvas");
  for (let attempt = 0; attempt < 2; attempt++) {
    await canvas.scrollIntoViewIfNeeded();
    let b = await canvas.boundingBox();
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(100);
      const next = await canvas.boundingBox();
      if (next.x === b.x && next.y === b.y && next.width === b.width && next.height === b.height) break;
      b = next;
    }
    await page.mouse.move(b.x + 5, b.y + 5);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
    await page.mouse.up();
    const box = page.locator("#selectionBox");
    if (!(await box.count()) || (await box.isVisible())) return;
  }
}
// "auto": the button itself saves the file. "link": the button makes a result link (in #result or #results), clicked here.
async function imageDownload(page, row) {
  if (row.prep) await row.prep(page);
  if (row.mode === "auto") {
    const [d] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.click(row.button)]);
    return { name: d.suggestedFilename(), bytes: await readFile(await d.path()) };
  }
  const link = page.locator("#result a[download], #results a[download]");
  for (let i = 0; i < 60 && !(await link.count()); i++) {
    await page.locator(row.button).click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(250);
  }
  const label = page.locator("#result .result-filename, #results .result-filename, #results .result-item-name");
  return fileNameResult(page, link.first(), (await label.count()) ? "#result .result-filename, #results .result-filename, #results .result-item-name" : null);
}
const IMAGE_EDITORS = [
  { tool: "add-border-to-image", words: ["bordered", "con-borde"], ext: "png", mode: "auto", button: "#downloadBtn" },
  { tool: "blur-area-tool", words: ["blurred", "difuminada"], ext: "png", mode: "auto", button: "#applyBtn", prep: dragOnCanvas },
  { tool: "compress-image", words: ["compressed", "comprimida"], ext: "jpg", mode: "link", button: "#compressBtn", showsInput: true },
  { tool: "image-color-filters", words: ["filtered", "filtrada"], ext: "png", mode: "auto", button: "#downloadBtn" },
  { tool: "resize-image", words: ["resized", "redimensionada"], ext: "png", mode: "link", button: "#resizeBtn", showsInput: true },
  { tool: "rotate-image", words: ["rotated", "girada"], ext: "png", mode: "auto", button: "#downloadBtn" },
  { tool: "round-image-corners", words: ["rounded", "redondeada"], ext: "png", mode: "auto", button: "#downloadBtn",
    also: { words: ["circle", "circulo"], prep: (page) => page.click("#circleBtn") } },
  { tool: "watermark-adder", words: ["watermarked", "marca-de-agua"], ext: "png", mode: "auto", button: "#downloadBtn" },
  { tool: "social-media-crop", words: ["instagram-post", "publicacion-de-instagram"], ext: "png", mode: "auto", button: "#cropBtn", prep: dragOnCanvas },
  { tool: "exif-remover", words: ["no-exif", "sin-exif"], ext: "png", mode: "link", button: "#removeBtn" },
];
const IMAGE_CONVERTERS = [
  { tool: "avif-to-jpg-png", input: "avif", ext: "jpg", mode: "link", button: "#convertBtn" },
  { tool: "bmp-to-jpg-png", input: "bmp", ext: "jpg", mode: "link", button: "#convertBtn" },
  { tool: "heic-to-jpg", input: "heic", ext: "jpg", mode: "link", button: "#convertBtn" },
  { tool: "png-to-jpg", input: "png", ext: "jpg", mode: "link", button: "#convertBtn" },
  { tool: "png-to-webp", input: "png", ext: "webp", mode: "link", button: "#convertBtn" },
  { tool: "jpg-to-webp", input: "jpg", ext: "webp", mode: "link", button: "#convertBtn" },
  { tool: "webp-to-jpg", input: "webp", ext: "jpg", mode: "link", button: "#convertBtn" },
  { tool: "webp-to-png", input: "webp", ext: "png", mode: "link", button: "#convertBtn" },
  { tool: "gif-to-jpg-png", input: "gif", ext: "jpg", mode: "link", button: "#convertBtn" },
  { tool: "svg-to-png", input: "svg", ext: "png", mode: "link", button: "#convertBtn" },
];
// Frame batch 3: the five image upload tools in the page frame. Each case loads a file, checks the idle and active frame
// states and the result, then Start over: every setting back to its default, no result, preview or message left, every
// object address released (counted), the frame idle and focus on the file input. Also no sideways scroll at 390 px in
// each state. Rotate Image: Reset only undoes the rotation and flips; Start over ends the session. Resize Image: with
// "Keep aspect ratio" checked, editing either field updates the other.
const UPLOAD_FRAME_TOOLS = {
  "compress-image": { type: "png", run: "#compressBtn",
    change: async (page) => { await page.locator("#quality").fill("30"); },
    settings: () => ({ quality: document.getElementById("quality").value, shown: document.getElementById("qualityValue").textContent }),
    defaults: { quality: "70", shown: "70" } },
  "resize-image": { type: "png", run: "#resizeBtn",
    change: async (page) => { await page.uncheck("#lockRatio"); await page.fill("#width", "50"); await page.selectOption("#formatSelect", "webp"); },
    settings: () => ({ width: document.getElementById("width").value, height: document.getElementById("height").value, lock: document.getElementById("lockRatio").checked,
      format: document.getElementById("formatSelect").value }),
    defaults: { width: "", height: "", lock: true, format: "auto" } },
  "rotate-image": { type: "png", run: "#rotateRightBtn",
    change: async (page) => { await page.click("#flipHBtn"); await page.selectOption("#formatSelect", "jpg"); },
    settings: () => ({ original: document.getElementById("originalDisplay").hasAttribute("src"), preview: document.getElementById("previewImg").hasAttribute("src"),
      format: document.getElementById("formatSelect").value }),
    defaults: { original: false, preview: false, format: "auto" } },
  "gif-to-jpg-png": { type: "gif", run: "#convertBtn",
    change: async (page) => { await page.click("#pngBtn"); },
    settings: () => ({ jpg: document.getElementById("jpgBtn").getAttribute("aria-pressed"), png: document.getElementById("pngBtn").getAttribute("aria-pressed") }),
    defaults: { jpg: "true", png: "false" } },
  "svg-to-png": { type: "svg", run: "#convertBtn",
    change: async (page) => { await page.selectOption("#scaleSelect", "4"); },
    settings: () => ({ scale: document.getElementById("scaleSelect").value, preview: document.getElementById("previewWrap").style.display,
      dims: document.getElementById("dimsDisplay").textContent, src: document.getElementById("previewImg").hasAttribute("src") }),
    defaults: { scale: "2", preview: "none", dims: "", src: false } },
};
async function uploadFrameState(page, tool) {
  return page.evaluate((settingsSrc) => {
    const frame = document.getElementById("toolFrame"), zone = document.getElementById("dropzone");
    const result = document.getElementById("result");
    const d = document.documentElement;
    return {
      frame: frame.dataset.state, zoneShown: zone.getClientRects().length > 0,
      status: document.getElementById("fileStatus").textContent, error: document.getElementById("errorMsg").textContent,
      result: result ? result.children.length : 0, download: !!document.querySelector("#result a[download]"),
      focus: document.activeElement ? document.activeElement.id || document.activeElement.tagName : null,
      settings: (0, eval)("(" + settingsSrc + ")")(), overflow: d.scrollWidth - d.clientWidth,
      urls: window.__urls ? { ...window.__urls } : null,
    };
  }, tool.settings.toString());
}
const UPLOAD_FRAME_CASES = Object.entries(UPLOAD_FRAME_TOOLS).map(([slug, tool]) => ({
  name: `Upload tool in the page frame (${slug})`,
  page: `/${slug}/`,
  vendor: [],
  async run(page, lang) {
    const startOver = FRAME_STRINGS[lang].start_over;
    await page.evaluate(() => {
      window.__urls = { made: 0, freed: 0 };
      const make = URL.createObjectURL, free = URL.revokeObjectURL;
      URL.createObjectURL = (b) => { window.__urls.made++; return make(b); };
      URL.revokeObjectURL = (u) => { window.__urls.freed++; return free(u); };
    });
    const widths = {};
    const at390 = async (label) => {
      const size = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(100);
      widths[label] = (await uploadFrameState(page, tool)).overflow;
      await page.setViewportSize(size);
    };
    const idle = await uploadFrameState(page, tool);
    const expectIdle = (st, when) => expect(st.frame === "idle" && st.zoneShown && st.status === "" && st.error === "" && st.result === 0 &&
      JSON.stringify(st.settings) === JSON.stringify(tool.defaults), `${when}: ${JSON.stringify(st)}`);
    expectIdle(idle, "on a fresh page");
    expect(await page.locator("#startOverBtn").textContent() === startOver && await page.locator("#startOverBtn").getAttribute("type") === "button" &&
      !(await page.locator("#startOverBtn svg").count()) && await page.locator("#startOverBtn").getAttribute("class") === "o-btn o-btn-ghost",
      "Start over isn't a text-only ghost button with the shared label");
    await at390("idle");
    const file = await imageInput(page, tool.type, "batch3");
    if (tool.type === "svg") file.name = "batch3.svg";
    await page.setInputFiles("#fileInput", file);
    await page.waitForFunction((n) => document.getElementById("toolFrame").dataset.state === "active" &&
      document.getElementById("fileStatus").textContent.includes(n), file.name, { timeout: 30000 });
    const active = await uploadFrameState(page, tool);
    expect(active.frame === "active" && !active.zoneShown && active.status.includes(file.name) && active.error === "",
      `once the file is open: ${JSON.stringify(active)}`);
    await at390("active");
    const notes = [];
    if (slug === "resize-image") {
      // 120 x 90 picture, ratio kept: width 60 gives height 45, then height 30 gives width 40.
      await page.fill("#width", "60");
      const h = await page.inputValue("#height");
      await page.fill("#height", "30");
      const w = await page.inputValue("#width");
      expect(h === "45" && w === "40", `with Keep aspect ratio checked, width 60 gave height ${h} and height 30 gave width ${w}`);
      notes.push("ratio kept both ways (width 60 gave height 45, height 30 gave width 40)");
    }
    if (slug === "rotate-image") {
      const dims = () => page.evaluate(async () => {
        const p = document.getElementById("previewImg");
        if (!p.complete) await new Promise((r) => p.addEventListener("load", r, { once: true }));
        return [p.naturalWidth, p.naturalHeight];
      });
      await page.click("#rotateRightBtn");
      await page.click("#flipHBtn");
      const turned = await dims();
      await page.click("#resetBtn");
      const reset = await dims();
      const afterReset = await uploadFrameState(page, tool);
      expect(turned.join("x") === "90x120" && reset.join("x") === "120x90" && afterReset.frame === "active" && afterReset.status.includes(file.name),
        `Reset: turned ${turned.join("x")}, after Reset ${reset.join("x")}, frame ${afterReset.frame}, "${afterReset.status}"`);
      notes.push("Reset undid the rotation and flip (90x120 back to 120x90) and kept the picture open");
      const icons = await page.$$eval("#controlsRow button", (bs) => bs.map((b) => [b.id, b.querySelector("svg") ? b.querySelector("svg").getAttribute("data-lucide") : null]));
      const named = icons.filter(([, i]) => i);
      expect(named.length === 5 && new Set(named.map(([, i]) => i)).size === 5 && icons.find(([id]) => id === "resetBtn")[1] === null,
        `rotate buttons and icons: ${JSON.stringify(icons)}`);
      notes.push(`five distinct icons (${named.map(([, i]) => i).join(", ")}), Reset without one`);
    }
    await tool.change(page);
    if (slug !== "rotate-image") {
      for (let i = 0; i < 40 && !(await page.locator("#result a[download]").count()); i++) {
        await page.click(tool.run);
        await page.waitForTimeout(250);
      }
      expect(await page.locator("#result a[download]").count() === 1 && (await page.locator("#result a[download]").getAttribute("class")) === "o-btn o-btn-primary",
        "no result download link (a primary o-btn) after the main action");
    } else {
      await page.click(tool.run);
    }
    const done = await uploadFrameState(page, tool);
    await at390("result");
    await page.click("#startOverBtn");
    const after = await uploadFrameState(page, tool);
    expectIdle(after, "after Start over");
    expect(after.focus === "fileInput" && after.urls.made === after.urls.freed,
      `after Start over: focus on ${after.focus}, object addresses made ${after.urls.made}, released ${after.urls.freed}`);
    await at390("after Start over");
    expect(Object.values(widths).every((w) => w === 0), `sideways scroll at 390 px: ${JSON.stringify(widths)}`);
    // The same file again behaves like a first load.
    await page.setInputFiles("#fileInput", file);
    await page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 30000 });
    const again = await uploadFrameState(page, tool);
    expect(again.status === active.status && again.result === 0, `the same file after Start over: ${JSON.stringify(again)}`);
    return `idle: upload zone shown, defaults ${JSON.stringify(tool.defaults)}; the file opens the frame (zone hidden, "${active.status}"); ` +
      (notes.length ? notes.join("; ") + "; " : "") + `result with ${done.result} item(s); Start over ("${startOver}", a text-only ghost button) ` +
      `puts every setting back, empties the result, previews and messages, released ${after.urls.freed} of ${after.urls.made} object address(es) and focused the file input; ` +
      `0 px sideways at 390 px idle, active, with a result and after Start over; ` +
      [mustFail("a setting left changed", () => expectIdle({ ...after, settings: done.settings }, "test")),
        mustFail("the frame left active", () => expectIdle({ ...after, frame: "active" }, "test")),
        mustFail("a result left", () => expectIdle({ ...after, result: 1 }, "test"))].join("; ");
  },
}));
// Frame batch 4: the multi-file image converters in the page frame (see .claude/docs/frame.md, "Image converters,
// Batch 4"). Each case: idle at load with the defaults; two files open the frame (both names in #fileStatus, focus on the
// first control); Convert gives two rows and Download All; a changed setting drops them (their object addresses
// released); a refused file after good ones clears them and shows the page's message; Start over while converting
// drops that run (no rows appear later, the button's label is back); Start over puts every setting back, releases every
// object address made and focuses the file input; 0 px sideways at 390 px idle, active and with results.
const CONVERTER_FRAME_TOOLS = {
  "png-to-jpg": { type: "png", focus: "convertBtn" },
  "webp-to-jpg": { type: "webp", focus: "convertBtn" },
  "webp-to-png": { type: "webp", focus: "convertBtn" },
  "avif-to-jpg-png": { type: "avif", focus: "jpgBtn", format: true },
  "bmp-to-jpg-png": { type: "bmp", focus: "jpgBtn", format: true },
  "png-to-webp": { type: "png", focus: "quality", quality: "80" },
  "jpg-to-webp": { type: "jpg", focus: "quality", quality: "80" },
  "heic-to-jpg": { type: "heic", focus: "quality", quality: "85" },
};
const CONVERTER_FRAME_CASES = Object.entries(CONVERTER_FRAME_TOOLS).map(([slug, tool]) => ({
  name: `Frame batch 4 converter (${slug})`,
  page: `/${slug}/`,
  vendor: slug === "heic-to-jpg" ? ["/assets/vendor/heic2any/0.0.4/heic2any.min.js"] : [],
  ...(slug === "heic-to-jpg" ? { blobWorker: true } : {}),
  async run(page, lang) {
    const startOver = FRAME_STRINGS[lang].start_over;
    await page.evaluate(() => {
      window.__urls = { made: 0, freed: 0 };
      const make = URL.createObjectURL, free = URL.revokeObjectURL;
      URL.createObjectURL = (b) => { window.__urls.made++; return make(b); };
      URL.revokeObjectURL = (u) => { window.__urls.freed++; return free(u); };
    });
    const defaults = { jpg: tool.format ? "true" : null, quality: tool.quality || null, shown: tool.quality || null };
    const state = () => page.evaluate(() => {
      const d = document.documentElement, jpg = document.getElementById("jpgBtn"), q = document.getElementById("quality");
      return {
        frame: document.getElementById("toolFrame").dataset.state, zoneShown: document.getElementById("dropzone").getClientRects().length > 0,
        status: document.getElementById("fileStatus").textContent, error: document.getElementById("errorMsg").textContent,
        rows: document.getElementById("results").children.length, links: document.querySelectorAll("#results a[download]").length,
        all: document.getElementById("downloadAllWrap").style.display, label: document.getElementById("convertBtn").textContent,
        disabled: document.getElementById("convertBtn").disabled,
        focus: document.activeElement ? document.activeElement.id || document.activeElement.tagName : null,
        settings: { jpg: jpg ? jpg.getAttribute("aria-pressed") : null, quality: q ? q.value : null,
          shown: document.getElementById("qualityValue") ? document.getElementById("qualityValue").textContent : null },
        overflow: d.scrollWidth - d.clientWidth, urls: { ...window.__urls },
      };
    });
    const widths = {};
    const at390 = async (label) => {
      const size = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(150);
      widths[label] = (await state()).overflow;
      await page.setViewportSize(size);
    };
    const expectIdle = (st, when) => expect(st.frame === "idle" && st.zoneShown && st.status === "" && st.rows === 0 && st.all === "none" &&
      JSON.stringify(st.settings) === JSON.stringify(defaults), `${when}: ${JSON.stringify(st)}`);
    const idle = await state();
    expectIdle(idle, "on a fresh page");
    expect(idle.error === "", `an error on a fresh page: ${idle.error}`);
    const label = idle.label;
    expect(await page.locator("#startOverBtn").textContent() === startOver && await page.locator("#startOverBtn").getAttribute("class") === "o-btn o-btn-ghost" &&
      await page.locator("#startOverBtn").getAttribute("type") === "button" && await page.locator("#convertBtn").getAttribute("class") === "o-btn o-btn-primary" &&
      await page.locator("#downloadAllBtn").getAttribute("class") === "o-btn o-btn-primary", "Start over, Convert or Download All isn't the expected o-btn");
    await at390("idle");
    const a = await imageInput(page, tool.type, "batch4 one");
    const b = await imageInput(page, tool.type, "batch4 two");
    const open = async () => {
      await page.setInputFiles("#fileInput", [a, b]);
      await page.waitForFunction(([x, y]) => document.getElementById("toolFrame").dataset.state === "active" &&
        document.getElementById("fileStatus").textContent.includes(x) && document.getElementById("fileStatus").textContent.includes(y), [a.name, b.name], { timeout: 30000 });
    };
    await open();
    const active = await state();
    expect(!active.zoneShown && active.error === "" && !active.disabled && active.focus === tool.focus && !/✅/.test(active.status),
      `once two files are open: ${JSON.stringify(active)} (focus expected on ${tool.focus})`);
    await at390("active");
    const convert = async () => {
      await page.click("#convertBtn");
      await page.waitForFunction(() => document.querySelectorAll("#results a[download]").length === 2 &&
        document.getElementById("downloadAllWrap").style.display === "block", null, { timeout: 60000 });
      await page.waitForFunction((l) => document.getElementById("convertBtn").textContent === l, label, { timeout: 10000 });
    };
    await convert();
    const done = await state();
    expect(done.urls.made === 2 && done.urls.freed === 0, `two rows made ${done.urls.made} addresses, released ${done.urls.freed}`);
    const rowClass = await page.locator("#results a[download]").first().getAttribute("class");
    await at390("results");
    // Download All saves both, from the rows' own addresses (none made).
    const saved = [];
    page.on("download", (d) => saved.push(d.suggestedFilename()));
    await page.click("#downloadAllBtn");
    for (let i = 0; i < 40 && saved.length < 2; i++) await page.waitForTimeout(100);
    const afterAll = await state();
    expect(saved.length === 2 && afterAll.urls.made === 2, `Download All saved ${saved.length} file(s), addresses made ${afterAll.urls.made}`);
    // A changed setting drops the rows made with the old one.
    if (tool.format) await page.click("#pngBtn");
    if (tool.quality) await page.locator("#quality").fill("50");
    if (tool.format || tool.quality) {
      const changed = await state();
      expect(changed.rows === 0 && changed.all === "none" && changed.urls.freed === 2 && changed.frame === "active",
        `after changing the setting: ${JSON.stringify(changed)}`);
    }
    // Start over while a run is going: its rows never appear, the button is back.
    await page.click("#convertBtn");
    await page.click("#startOverBtn");
    await page.waitForTimeout(slug === "heic-to-jpg" ? 4000 : 1200);
    const stopped = await state();
    expectIdle(stopped, "after Start over during a run");
    expect(stopped.label === label && stopped.focus === "fileInput" && stopped.urls.made === stopped.urls.freed,
      `after Start over during a run: label "${stopped.label}", focus ${stopped.focus}, addresses ${JSON.stringify(stopped.urls)}`);
    // A refused file after good ones clears them and shows the page's own message.
    await open();
    await page.setInputFiles("#fileInput", { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a picture") });
    await page.waitForFunction(() => document.getElementById("errorMsg").textContent !== "", null, { timeout: 10000 });
    const refused = await state();
    expect(refused.frame === "idle" && refused.status === "" && refused.rows === 0 && refused.disabled, `after a refused file: ${JSON.stringify(refused)}`);
    // Start over after a result.
    await open();
    await convert();
    await page.click("#startOverBtn");
    const after = await state();
    expectIdle(after, "after Start over");
    expect(after.error === "" && after.focus === "fileInput" && after.urls.made === after.urls.freed,
      `after Start over: error "${after.error}", focus ${after.focus}, addresses ${JSON.stringify(after.urls)}`);
    await at390("after Start over");
    expect(Object.values(widths).every((w) => w === 0), `sideways scroll at 390 px: ${JSON.stringify(widths)}`);
    return `idle with defaults ${JSON.stringify(defaults)}; two files open the frame ("${active.status}", focus on ${active.focus}); two rows ` +
      `(download links "${rowClass || "plain links"}") and Download All saving ${saved.length} files with no new address; ` +
      (tool.format || tool.quality ? "a changed setting dropped the rows and released their addresses; " : "") +
      `Start over during a run left no rows and the label "${label}"; a refused file cleared the files with "${refused.error}"; ` +
      `Start over released ${after.urls.freed} of ${after.urls.made} addresses and focused the file input; 0 px sideways at 390 px; ` +
      [mustFail("rows left", () => expectIdle({ ...after, rows: 2 }, "test")), mustFail("the frame left active", () => expectIdle({ ...after, frame: "active" }, "test"))].join("; ");
  },
}));
// Frame batch 5: the single-image utilities in the frame (see .claude/docs/frame.md, "Image utilities, Batch 5"). Each
// case: idle on a fresh page; a picture opens the frame (its name in #fileStatus, no emoji) with focus on the tool's
// first control; the tool's own result; a file that isn't a picture (and, where the tool draws the picture, one that
// says it is a PNG and isn't) after a good one clears it and shows the page's message; Start over empties everything
// and focuses the file input; the same picture opens again; 0 px sideways at 390 px.
const UTILITY_FRAME_TOOLS = {
  "image-dimension-checker": { focus: "startOverBtn", broken: true },
  "image-metadata-viewer": { focus: "startOverBtn" },
  "image-to-base64": { focus: "copyBtn", error: "encodeError" },
  "color-picker-from-image": { focus: "startOverBtn", broken: true },
  "exif-remover": { focus: "removeBtn", broken: true },
  "favicon-generator": { focus: "generateBtn", broken: true },
};
const UTILITY_FRAME_CASES = Object.entries(UTILITY_FRAME_TOOLS).map(([slug, tool]) => ({
  name: `Frame batch 5 utility (${slug})`,
  page: `/${slug}/`,
  vendor: slug === "favicon-generator" ? [JSZIP] : [],
  async run(page, lang) {
    const startOver = FRAME_STRINGS[lang].start_over;
    const urls = await batch3Urls(page);
    const errorId = tool.error || "errorMsg";
    const state = () => page.evaluate((errorId) => {
      const d = document.documentElement, $ = (id) => document.getElementById(id);
      const shown = (id) => !!$(id) && $(id).getClientRects().length > 0;
      return {
        frame: $("toolFrame").dataset.state, zoneShown: shown("dropzone"), status: $("fileStatus").textContent, error: $(errorId).textContent,
        focus: document.activeElement ? document.activeElement.id || document.activeElement.tagName : null,
        // What each tool shows for an open picture; every one is empty or hidden on a fresh page.
        table: $("infoTable") ? $("infoTable").textContent : null,
        meta: $("metaContainer") ? $("metaContainer").textContent : null,
        output: $("base64Output") ? $("base64Output").value : null,
        canvas: shown("canvasWrap"), color: shown("colorResult") ? $("hexValue").textContent : "", history: $("historyRow") ? $("historyRow").children.length : 0,
        metadata: shown("metadataBox"), result: $("result") ? $("result").children.length : 0,
        previews: $("previewRow") ? $("previewRow").children.length : 0, progress: $("progressMsg") ? $("progressMsg").textContent : "",
        disabled: ["removeBtn", "generateBtn"].filter((id) => $(id)).map((id) => $(id).disabled),
        overflow: d.scrollWidth - d.clientWidth,
      };
    }, errorId);
    const widths = {};
    const at390 = async (label) => {
      const size = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(150);
      widths[label] = (await state()).overflow;
      await page.setViewportSize(size);
    };
    const isIdle = (st) => st.frame === "idle" && st.zoneShown && st.status === "" && !st.table && !st.meta && !st.output && !st.canvas &&
      st.color === "" && st.history === 0 && !st.metadata && st.result === 0 && st.previews === 0 && st.progress === "" && st.disabled.every(Boolean);
    const idle = await state();
    expect(isIdle(idle) && idle.error === "", `on a fresh page: ${JSON.stringify(idle)}`);
    expect(await page.locator("#startOverBtn").textContent() === startOver && await page.locator("#startOverBtn").getAttribute("class") === "o-btn o-btn-ghost" &&
      await page.locator("#startOverBtn").getAttribute("type") === "button", "Start over isn't the ghost o-btn");
    expect(await page.locator("#dropzone svg.o-icon").count() === 1, "the upload zone has no idle upload icon");
    await at390("idle");
    const photo = await batch3Png(page, false);
    await batch3Load(page, photo);
    await page.waitForFunction(() => document.getElementById("fileStatus").textContent.includes("photo.png"), null, { timeout: 15000 });
    const active = await state();
    expect(!active.zoneShown && active.error === "" && active.focus === tool.focus && !/✅/.test(active.status),
      `once a picture opens: ${JSON.stringify(active)} (focus expected on ${tool.focus})`);
    await at390("active");
    // The tool's own result.
    let did = "";
    if (slug === "image-dimension-checker") {
      expect(active.table.includes("120 × 90 px"), `the table: ${active.table}`);
      did = "the table reads 120 × 90 px";
    } else if (slug === "image-metadata-viewer") {
      expect(active.meta.length > 20, `the metadata area: ${active.meta}`);
      did = "a PNG shows the no-EXIF message";
    } else if (slug === "image-to-base64") {
      expect(active.output.startsWith("data:image/png;base64,"), `the output: ${active.output.slice(0, 40)}`);
      const out = active.output;
      await page.click("#decodeTab");
      expect(await page.locator("#decodeTab").getAttribute("aria-pressed") === "true" && await page.locator("#encodeTab").getAttribute("aria-pressed") === "false",
        "the mode buttons' aria-pressed doesn't follow the chosen mode");
      await page.fill("#base64Input", out);
      await page.click("#decodeBtn");
      await page.locator("#decodeResult a[download]").waitFor({ timeout: 10000 });
      const linkClass = await page.locator("#decodeResult a[download]").getAttribute("class");
      expect(linkClass === "o-btn o-btn-primary", `the decoded picture's link: ${linkClass}`);
      await page.click("#clearBtn");
      const cleared = await page.evaluate(() => ({ input: document.getElementById("base64Input").value, result: document.getElementById("decodeResult").children.length,
        focus: document.activeElement.id, label: document.getElementById("clearBtn").textContent }));
      expect(cleared.input === "" && cleared.result === 0 && cleared.focus === "base64Input" && cleared.label === (lang === "es" ? "Borrar" : "Clear"),
        `after Clear: ${JSON.stringify(cleared)}`);
      await page.click("#encodeTab");
      did = `encode and decode work, the decoded link is "${linkClass}", Clear empties the decode box with focus back in it`;
    } else if (slug === "color-picker-from-image") {
      const box = await page.locator("#imgCanvas").boundingBox();
      await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.5);
      const picked = await state();
      expect(picked.color === "#2563eb" && picked.history === 1, `after a click on the picture: ${JSON.stringify(picked)}`);
      did = "a click picks #2563eb";
    } else if (slug === "exif-remover") {
      await batch3Result(page, "#removeBtn");
      const linkClass = await page.locator("#result a[download]").getAttribute("class");
      expect(linkClass === "o-btn o-btn-primary", `the clean photo's link: ${linkClass}`);
      did = `Remove made the clean photo ("${linkClass}")`;
    } else if (slug === "favicon-generator") {
      const saved = [];
      page.on("download", (d) => saved.push(d.suggestedFilename()));
      await page.click("#generateBtn");
      for (let i = 0; i < 60 && !saved.length; i++) await page.waitForTimeout(100);
      await page.waitForFunction(() => !document.getElementById("generateBtn").disabled, null, { timeout: 10000 });
      expect(saved.length === 1 && /\.zip$/.test(saved[0]), `Generate saved ${JSON.stringify(saved)}`);
      did = `Generate saved ${saved[0]}`;
    }
    const withResult = await state();
    // A file that isn't a picture after a good one.
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    await page.waitForFunction((id) => document.getElementById(id).textContent !== "", errorId, { timeout: 10000 });
    const refused = await state();
    expect(isIdle(refused) && refused.error !== "", `after a file that isn't a picture: ${JSON.stringify(refused)}`);
    let broken = "";
    if (tool.broken) {
      await batch3Load(page, photo);
      await page.setInputFiles("#fileInput", BATCH3_BROKEN_PNG);
      await page.waitForFunction((id) => document.getElementById(id).textContent !== "", errorId, { timeout: 10000 });
      await page.waitForTimeout(200);
      const bad = await state();
      expect(isIdle(bad) && bad.error !== "", `after a PNG that isn't one: ${JSON.stringify(bad)}`);
      broken = `a PNG that isn't one cleared it with "${bad.error}"; `;
    }
    // Start over after a result.
    await batch3Load(page, photo);
    await page.waitForFunction(() => document.getElementById("fileStatus").textContent.includes("photo.png"), null, { timeout: 15000 });
    if (slug === "exif-remover") await batch3Result(page, "#removeBtn");
    await page.click("#startOverBtn");
    const after = await state();
    const u = await urls();
    expect(isIdle(after) && after.error === "" && after.focus === "fileInput" && (slug === "favicon-generator" || u.live === 0),
      `after Start over: ${JSON.stringify(after)}, addresses ${JSON.stringify(u)}`);
    await at390("after Start over");
    // The same picture opens again.
    await batch3Load(page, photo);
    const again = await state();
    expect(again.status.includes("photo.png"), `the same picture after Start over: ${JSON.stringify(again)}`);
    expect(Object.values(widths).every((w) => w === 0), `sideways scroll at 390 px: ${JSON.stringify(widths)}`);
    return `idle on a fresh page with the upload icon; a PNG opens the frame ("${active.status}", focus on ${active.focus}); ${did}; ` +
      `a text file after it cleared it with "${refused.error}"; ${broken}Start over emptied the tool (addresses ${JSON.stringify(u)}) and focused ` +
      `the file input; the same picture opened again; 0 px sideways at 390 px; ` +
      [mustFail("a result left", () => expect(isIdle({ ...after, result: 1, previews: 1, table: "x", output: "x" }), "x")),
        mustFail("the frame left active", () => expect(isIdle({ ...after, frame: "active" }), "x")),
        mustFail("a result kept after a refused file", () => expect(isIdle({ ...refused, status: withResult.status }), "x"))].join("; ");
  },
}));
// Frame batch 6: the four image editors in the frame (see .claude/docs/frame.md, "Image editors, Batch 6"). Each case:
// idle on a fresh page (the Crop verb, or Add Border's upload icon; Social Media Crop's presets shown before a picture);
// a PNG opens the frame with focus on the first control; the Format menu (Crop, Social Media Crop, Add Border) set to JPG
// shows the transparency note and saves a JPG; a setting changed from its default; Start over puts every setting, the
// menu and the notes back and focuses the file input; a text file and a broken PNG after a good picture clear it; 0 px
// sideways at 390 px.
const EDITOR_FRAME_TOOLS = {
  "crop-image": { focus: "formatSelect", button: "#cropBtn", menu: true, verb: true, prep: (page) => dragOnCanvas(page) },
  "social-media-crop": { focus: "formatSelect", button: "#cropBtn", menu: true, verb: true, prep: (page) => dragOnCanvas(page),
    change: (page) => page.locator(".preset-btn").nth(1).click(),
    setting: () => document.querySelectorAll(".preset-btn")[0].getAttribute("aria-pressed") },
  "round-image-corners": { focus: "roundedBtn", button: "#downloadBtn", menu: false, verb: true,
    change: (page) => page.click("#circleBtn"),
    setting: () => [document.getElementById("roundedBtn").getAttribute("aria-pressed"), document.getElementById("radiusSlider").value].join(",") },
  "add-border-to-image": { focus: "widthSlider", button: "#downloadBtn", menu: true, verb: false,
    change: (page) => page.locator("#widthSlider").fill("40"),
    setting: () => [document.getElementById("widthSlider").value, document.getElementById("colorInput").value, document.getElementById("radiusSlider").value].join(",") },
};
const EDITOR_FRAME_CASES = Object.entries(EDITOR_FRAME_TOOLS).map(([slug, tool]) => ({
  name: `Frame batch 6 editor (${slug})`,
  page: `/${slug}/`,
  vendor: [],
  async run(page, lang) {
    const T = FORMAT_TEXT[lang];
    const startOver = FRAME_STRINGS[lang].start_over;
    const state = () => page.evaluate((settingSrc) => {
      const d = document.documentElement, $ = (id) => document.getElementById(id);
      const setting = settingSrc ? new Function(`return (${settingSrc})()`)() : null;
      return {
        frame: $("toolFrame").dataset.state, zoneShown: $("dropzone").getClientRects().length > 0, status: $("fileStatus").textContent,
        error: $("errorMsg").textContent, editor: $("editor").getClientRects().length > 0,
        menu: $("formatSelect") ? $("formatSelect").value : null, first: $("formatSelect") ? $("formatSelect").options[0].textContent : null,
        notes: Array.from($("formatNote").children, (p) => p.textContent), setting,
        presets: document.querySelectorAll(".preset-btn").length ? document.getElementById("presetGrid").getClientRects().length > 0 : null,
        focus: document.activeElement ? document.activeElement.id || document.activeElement.tagName : null,
        overflow: d.scrollWidth - d.clientWidth,
      };
    }, tool.setting ? tool.setting.toString() : null);
    const widths = {};
    const at390 = async (label) => {
      const size = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(150);
      widths[label] = (await state()).overflow;
      await page.setViewportSize(size);
    };
    const idle = await state();
    const isIdle = (st) => st.frame === "idle" && st.zoneShown && st.status === "" && !st.editor && st.notes.length === 0 &&
      (st.menu === null || (st.menu === "auto" && st.first === T.same)) && st.setting === idle.setting;
    expect(isIdle(idle) && idle.error === "" && (slug !== "social-media-crop" || idle.presets), `on a fresh page: ${JSON.stringify(idle)}`);
    expect(await page.locator("#formatSelect").count() === (tool.menu ? 1 : 0), `${slug} has ${await page.locator("#formatSelect").count()} Format menu(s)`);
    expect(await page.locator("#dropzone .o-v-vs").count() === (tool.verb ? 1 : 0) && await page.locator("#dropzone svg.o-icon").count() === (tool.verb ? 0 : 1),
      "the upload zone's verb or idle icon isn't as expected");
    expect(await page.locator("#startOverBtn").textContent() === startOver && await page.locator("#startOverBtn").getAttribute("class") === "o-btn o-btn-ghost" &&
      await page.locator(tool.button).getAttribute("class") === "o-btn o-btn-primary", "Start over or the main button isn't the expected o-btn");
    await at390("idle");
    const photo = await batch3Png(page, true);
    await batch3Load(page, photo);
    await page.waitForFunction(() => document.getElementById("fileStatus").textContent.includes("photo.png"), null, { timeout: 15000 });
    const active = await state();
    expect(!active.zoneShown && active.editor && active.error === "" && active.focus === tool.focus && !/✅/.test(active.status),
      `once a picture opens: ${JSON.stringify(active)} (focus expected on ${tool.focus})`);
    await at390("active");
    // The menu set to JPG for a PNG: the transparency note, and a JPG saved.
    let saved;
    if (tool.menu) {
      await page.selectOption("#formatSelect", "jpg");
      await page.waitForFunction((n) => Array.from(document.getElementById("formatNote").children, (p) => p.textContent).includes(n), T.jpg_note, { timeout: 5000 });
    }
    if (tool.change) await tool.change(page);
    if (tool.prep) await tool.prep(page);
    saved = await savedFrom(page, () => page.click(tool.button));
    const wantExt = tool.menu ? "jpg" : "png";
    expect(bytesFormat(saved.bytes) === wantExt && saved.name.endsWith("." + wantExt), `saved ${saved.name} as ${bytesFormat(saved.bytes)}, not ${wantExt}`);
    const changed = await state();
    if (tool.change) expect(changed.setting !== idle.setting, `the setting didn't change: ${changed.setting}`);
    // Start over: everything back, focus on the file input.
    await page.click("#startOverBtn");
    const after = await state();
    expect(isIdle(after) && after.error === "" && after.focus === "fileInput", `after Start over: ${JSON.stringify(after)} (settings were ${idle.setting})`);
    await at390("after Start over");
    // A text file, then a broken PNG, after a good picture.
    const refusals = [];
    for (const bad of [BATCH3_NOT_IMAGE, BATCH3_BROKEN_PNG]) {
      await batch3Load(page, photo);
      await page.setInputFiles("#fileInput", bad);
      await page.waitForFunction(() => document.getElementById("errorMsg").textContent !== "", null, { timeout: 10000 });
      await page.waitForTimeout(200);
      const st = await state();
      expect(st.frame === "idle" && st.status === "" && !st.editor && st.notes.length === 0, `${bad.name} after a good picture: ${JSON.stringify(st)}`);
      refusals.push(`${bad.name}: "${st.error}"`);
    }
    expect(Object.values(widths).every((w) => w === 0), `sideways scroll at 390 px: ${JSON.stringify(widths)}`);
    return `idle with ${tool.verb ? "the Crop verb" : "the upload icon"}${slug === "social-media-crop" ? " and the presets" : ""}; a PNG opens the frame ` +
      `("${active.status}", focus on ${active.focus}); ${tool.menu ? "the menu set to JPG showed the transparency note and " : ""}saved ${saved.name}; ` +
      `Start over put the settings${tool.menu ? ", menu and notes" : ""} back and focused the file input; ${refusals.join(", ")} cleared the picture; ` +
      `0 px sideways at 390 px; ` +
      [...(tool.menu ? [mustFail("the menu left on JPG", () => expect(isIdle({ ...after, menu: "jpg" }), "x"))] : []),
        mustFail("a setting left changed", () => expect(isIdle({ ...after, setting: "changed" }), "x")),
        mustFail("the frame left active", () => expect(isIdle({ ...after, frame: "active" }), "x"))].join("; ");
  },
}));
// Frame batch 7: Image Color Filters, Watermark Adder and Blur Area Tool in the frame, with the Format menu (see
// .claude/docs/frame.md, "Image editors, Batch 7"). The same steps as "Frame batch 6 editor"; the upload icon on all three;
// focus on the first filter button, the Text field or the Blur strength slider.
const EDITOR7_FRAME_TOOLS = {
  "image-color-filters": { focus: "BUTTON", button: "#downloadBtn", menu: true, verb: false,
    change: (page) => page.locator("#contrastSlider").fill("40"),
    setting: () => [document.querySelector(".filter-btn.active").dataset.filter, document.getElementById("brightnessSlider").value, document.getElementById("contrastSlider").value].join(",") },
  "watermark-adder": { focus: "textInput", button: "#downloadBtn", menu: true, verb: false,
    change: (page) => page.locator("#opacitySlider").fill("80"),
    setting: () => [document.getElementById("textInput").value, document.querySelector(".mode-btn.active").dataset.mode, document.querySelector(".pos-btn.active").dataset.pos,
      document.getElementById("sizeSlider").value, document.getElementById("opacitySlider").value, document.getElementById("colorInput").value].join(",") },
  "blur-area-tool": { focus: "intensitySlider", button: "#applyBtn", menu: true, verb: false, prep: (page) => dragOnCanvas(page),
    change: (page) => page.locator("#intensitySlider").fill("20"),
    setting: () => [document.getElementById("intensitySlider").value, document.getElementById("regionsOverlay").children.length].join(",") },
};
const EDITOR7_FRAME_CASES = Object.entries(EDITOR7_FRAME_TOOLS).map(([slug, tool]) => ({
  name: `Frame batch 7 editor (${slug})`,
  page: `/${slug}/`,
  vendor: [],
  async run(page, lang) {
    const T = FORMAT_TEXT[lang];
    const startOver = FRAME_STRINGS[lang].start_over;
    const state = () => page.evaluate((settingSrc) => {
      const d = document.documentElement, $ = (id) => document.getElementById(id);
      const setting = settingSrc ? new Function(`return (${settingSrc})()`)() : null;
      return {
        frame: $("toolFrame").dataset.state, zoneShown: $("dropzone").getClientRects().length > 0, status: $("fileStatus").textContent,
        error: $("errorMsg").textContent, editor: $("editor").getClientRects().length > 0,
        menu: $("formatSelect") ? $("formatSelect").value : null, first: $("formatSelect") ? $("formatSelect").options[0].textContent : null,
        notes: Array.from($("formatNote").children, (p) => p.textContent), setting,
        presets: document.querySelectorAll(".preset-btn").length ? document.getElementById("presetGrid").getClientRects().length > 0 : null,
        focus: document.activeElement ? document.activeElement.id || document.activeElement.tagName : null,
        overflow: d.scrollWidth - d.clientWidth,
      };
    }, tool.setting ? tool.setting.toString() : null);
    const widths = {};
    const at390 = async (label) => {
      const size = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(150);
      widths[label] = (await state()).overflow;
      await page.setViewportSize(size);
    };
    const idle = await state();
    const isIdle = (st) => st.frame === "idle" && st.zoneShown && st.status === "" && !st.editor && st.notes.length === 0 &&
      (st.menu === null || (st.menu === "auto" && st.first === T.same)) && st.setting === idle.setting;
    expect(isIdle(idle) && idle.error === "" && (slug !== "social-media-crop" || idle.presets), `on a fresh page: ${JSON.stringify(idle)}`);
    expect(await page.locator("#formatSelect").count() === (tool.menu ? 1 : 0), `${slug} has ${await page.locator("#formatSelect").count()} Format menu(s)`);
    expect(await page.locator("#dropzone .o-v-vs").count() === (tool.verb ? 1 : 0) && await page.locator("#dropzone svg.o-icon").count() === (tool.verb ? 0 : 1),
      "the upload zone's verb or idle icon isn't as expected");
    expect(await page.locator("#startOverBtn").textContent() === startOver && await page.locator("#startOverBtn").getAttribute("class") === "o-btn o-btn-ghost" &&
      await page.locator(tool.button).getAttribute("class") === "o-btn o-btn-primary", "Start over or the main button isn't the expected o-btn");
    await at390("idle");
    const photo = await batch3Png(page, true);
    await batch3Load(page, photo);
    await page.waitForFunction(() => document.getElementById("fileStatus").textContent.includes("photo.png"), null, { timeout: 15000 });
    const active = await state();
    expect(!active.zoneShown && active.editor && active.error === "" && active.focus === tool.focus && !/✅/.test(active.status),
      `once a picture opens: ${JSON.stringify(active)} (focus expected on ${tool.focus})`);
    await at390("active");
    // The menu set to JPG for a PNG: the transparency note, and a JPG saved.
    let saved;
    if (tool.menu) {
      await page.selectOption("#formatSelect", "jpg");
      await page.waitForFunction((n) => Array.from(document.getElementById("formatNote").children, (p) => p.textContent).includes(n), T.jpg_note, { timeout: 5000 });
    }
    if (tool.change) await tool.change(page);
    if (tool.prep) await tool.prep(page);
    saved = await savedFrom(page, () => page.click(tool.button));
    const wantExt = tool.menu ? "jpg" : "png";
    expect(bytesFormat(saved.bytes) === wantExt && saved.name.endsWith("." + wantExt), `saved ${saved.name} as ${bytesFormat(saved.bytes)}, not ${wantExt}`);
    const changed = await state();
    if (tool.change) expect(changed.setting !== idle.setting, `the setting didn't change: ${changed.setting}`);
    // Start over: everything back, focus on the file input.
    await page.click("#startOverBtn");
    const after = await state();
    expect(isIdle(after) && after.error === "" && after.focus === "fileInput", `after Start over: ${JSON.stringify(after)} (settings were ${idle.setting})`);
    await at390("after Start over");
    // A text file, then a broken PNG, after a good picture.
    const refusals = [];
    for (const bad of [BATCH3_NOT_IMAGE, BATCH3_BROKEN_PNG]) {
      await batch3Load(page, photo);
      await page.setInputFiles("#fileInput", bad);
      await page.waitForFunction(() => document.getElementById("errorMsg").textContent !== "", null, { timeout: 10000 });
      await page.waitForTimeout(200);
      const st = await state();
      expect(st.frame === "idle" && st.status === "" && !st.editor && st.notes.length === 0, `${bad.name} after a good picture: ${JSON.stringify(st)}`);
      refusals.push(`${bad.name}: "${st.error}"`);
    }
    expect(Object.values(widths).every((w) => w === 0), `sideways scroll at 390 px: ${JSON.stringify(widths)}`);
    return `idle with ${tool.verb ? "the Crop verb" : "the upload icon"}${slug === "social-media-crop" ? " and the presets" : ""}; a PNG opens the frame ` +
      `("${active.status}", focus on ${active.focus}); ${tool.menu ? "the menu set to JPG showed the transparency note and " : ""}saved ${saved.name}; ` +
      `Start over put the settings${tool.menu ? ", menu and notes" : ""} back and focused the file input; ${refusals.join(", ")} cleared the picture; ` +
      `0 px sideways at 390 px; ` +
      [...(tool.menu ? [mustFail("the menu left on JPG", () => expect(isIdle({ ...after, menu: "jpg" }), "x"))] : []),
        mustFail("a setting left changed", () => expect(isIdle({ ...after, setting: "changed" }), "x")),
        mustFail("the frame left active", () => expect(isIdle({ ...after, frame: "active" }), "x"))].join("; ");
  },
}));
// Frame batch 8: JPG to PDF, Image to PDF, PDF to JPG and Extract Images from PDF in the frame (see
// .claude/docs/frame.md, "Images and PDFs, Batch 8").
const B8_STATE = () => {
  const $ = (id) => document.getElementById(id), d = document.documentElement;
  const shown = (el) => !!el && el.getClientRects().length > 0;
  return {
    frame: $("toolFrame").dataset.state, zone: shown($("dropzone")), error: $("errorMsg").textContent,
    status: $("fileStatus") ? $("fileStatus").textContent : null,
    rows: $("fileList") ? $("fileList").children.length : null,
    result: $("result") ? $("result").children.length : null,
    grid: $("resultsGrid") ? $("resultsGrid").children.length : null,
    quality: $("quality") ? $("quality").value : null,
    focus: document.activeElement ? document.activeElement.id || document.activeElement.tagName : null,
    overflow: d.scrollWidth - d.clientWidth,
  };
};
const b8At390 = async (page) => {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  const o = (await page.evaluate(B8_STATE)).overflow;
  await page.setViewportSize(size);
  return o;
};
const b8Common = async (page, lang, verb) => {
  const s = await page.evaluate(B8_STATE);
  expect(s.frame === "idle" && s.zone && s.error === "", `on a fresh page: ${JSON.stringify(s)}`);
  expect(await page.locator("#dropzone .o-v-vs").count() === 1, `the upload zone has no ${verb} verb`);
  expect(await page.locator("#startOverBtn").textContent() === FRAME_STRINGS[lang].start_over &&
    await page.locator("#startOverBtn").getAttribute("class") === "o-btn o-btn-ghost", "Start over isn't the ghost o-btn");
  return s;
};
const PDF_BUILDER_CASES = ["jpg-to-pdf", "image-to-pdf"].map((slug) => ({
  name: `Frame batch 8 PDF builder (${slug})`,
  page: `/${slug}/`,
  vendor: [JSPDF],
  async run(page, lang) {
    const idle = await b8Common(page, lang, "convert");
    expect(idle.rows === 0 && await page.locator("#convertBtn").isDisabled(), `a fresh page has rows or Convert on: ${JSON.stringify(idle)}`);
    const jpg = (name, w, h) => fixtureJpeg(page, w, h).then((buffer) => ({ name, mimeType: "image/jpeg", buffer }));
    const widths = { idle: await b8At390(page) };
    // A file of the wrong kind on the empty tool: the message, still idle.
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    const refused = await page.evaluate(B8_STATE);
    expect(refused.frame === "idle" && refused.error !== "", `a text file on the empty tool: ${JSON.stringify(refused)}`);
    await page.setInputFiles("#fileInput", [await jpg("a.jpg", 400, 300), await jpg("b.jpg", 300, 400)]);
    const two = await page.evaluate(B8_STATE);
    expect(two.frame === "active" && !two.zone && two.rows === 2 && two.focus === "convertBtn" && two.error === "", `two pictures added: ${JSON.stringify(two)}`);
    expect(await page.$$eval("#fileList button", (bs) => bs.every((b) => b.type === "button")), "a Remove button isn't type=button");
    // Add more files opens the file picker; the third picture joins the list.
    const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 10000 }), page.click("#addMoreBtn")]);
    await chooser.setFiles(await jpg("c.jpg", 200, 200));
    await page.waitForFunction(() => document.getElementById("fileList").children.length === 3, null, { timeout: 10000 });
    widths.active = await b8At390(page);
    await page.click("#convertBtn");
    const link = page.locator("#result a[download]");
    await link.waitFor({ timeout: 30000 });
    expect(await link.getAttribute("class") === "o-btn o-btn-primary", `the download link is "${await link.getAttribute("class")}"`);
    const pdf = await savedFrom(page, () => link.click());
    expect(pdfPageCount(pdf.bytes) === 3, `${pdf.name} has ${pdfPageCount(pdf.bytes)} pages, not 3`);
    // Removing a picture drops the old result; focus stays in the list; the last one removed closes the frame.
    await page.locator("#fileList button").nth(1).click();
    const removed = await page.evaluate(B8_STATE);
    expect(removed.rows === 2 && removed.result === 0 && removed.focus === "BUTTON", `after removing the second picture: ${JSON.stringify(removed)}`);
    await page.locator("#fileList button").nth(0).click();
    await page.locator("#fileList button").nth(0).click();
    const empty = await page.evaluate(B8_STATE);
    expect(empty.frame === "idle" && empty.zone && empty.rows === 0 && empty.focus === "fileInput", `after removing every picture: ${JSON.stringify(empty)}`);
    // Start over with pictures, a result and a message.
    await page.setInputFiles("#fileInput", [await jpg("a.jpg", 400, 300)]);
    await page.click("#convertBtn");
    await link.waitFor({ timeout: 30000 });
    await page.click("#startOverBtn");
    const after = await page.evaluate(B8_STATE);
    expect(after.frame === "idle" && after.zone && after.rows === 0 && after.result === 0 && after.error === "" && after.focus === "fileInput" &&
      await page.locator("#convertBtn").isDisabled(), `after Start over: ${JSON.stringify(after)}`);
    expect(Object.values(widths).every((w) => w === 0), `sideways scroll at 390 px: ${JSON.stringify(widths)}`);
    return `idle with the Convert verb; a text file left it idle with "${refused.error}"; two pictures opened the frame with focus on Convert; ` +
      `Add more files added a third; ${pdf.name} has 3 pages; removing a picture dropped the result, removing all closed the frame (focus on the file picker); ` +
      `Start over emptied the list and result; 0 px sideways at 390 px; ` +
      mustFail("a result left after Start over", () => expect({ ...after, result: 1 }.result === 0, "x"));
  },
}));
const PDF_READER_CASES = [
  { slug: "pdf-to-jpg", verb: "convert", button: "convertBtn", vendor: [PDFJS, PDFJS_WORKER] },
  { slug: "extract-images-from-pdf", verb: "extract", button: "extractBtn", vendor: [PDFJS, PDFJS_WORKER] },
].map((tool) => ({
  name: `Frame batch 8 PDF reader (${tool.slug})`,
  page: `/${tool.slug}/`,
  vendor: tool.vendor,
  worker: PDFJS_WORKER,
  async run(page, lang) {
    await b8Common(page, lang, tool.verb);
    const extract = tool.slug === "extract-images-from-pdf";
    const pdf = extract ? fixtureImagePdf([{ w: 200, h: 150, iw: 40, ih: 30 }, { w: 200, h: 150, iw: 30, ih: 40 }], [0, 0, 0])
      : fixturePdf("Fixture", ["page 1", "page 2", "page 3"]);
    const widths = { idle: await b8At390(page) };
    const load = async () => {
      await page.setInputFiles("#fileInput", { name: "doc.pdf", mimeType: "application/pdf", buffer: pdf });
      await page.waitForFunction(() => document.getElementById("fileStatus").textContent.includes("doc.pdf"), null, { timeout: 30000 });
    };
    await load();
    const active = await page.evaluate(B8_STATE);
    expect(active.frame === "active" && !active.zone && active.focus === tool.button && !/✅/.test(active.status), `once the PDF opens: ${JSON.stringify(active)}`);
    if (!extract) await page.locator("#quality").fill("50");
    await page.click(`#${tool.button}`);
    const want = extract ? 2 : 3;
    await page.waitForFunction((n) => document.getElementById("resultsGrid").children.length === n, want, { timeout: 60000 });
    widths.active = await b8At390(page);
    const zipBtn = await page.locator("#downloadAllBtn").getAttribute("class");
    expect(zipBtn === "o-btn o-btn-primary", `the ZIP button is "${zipBtn}"`);
    await page.click("#startOverBtn");
    const after = await page.evaluate(B8_STATE);
    expect(after.frame === "idle" && after.zone && after.grid === 0 && after.status === "" && after.error === "" && after.focus === "fileInput" &&
      (extract || after.quality === "85"), `after Start over: ${JSON.stringify(after)}`);
    // A text file after a good PDF clears it and shows the message.
    await load();
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    await page.waitForFunction(() => document.getElementById("errorMsg").textContent !== "", null, { timeout: 10000 });
    const refused = await page.evaluate(B8_STATE);
    expect(refused.frame === "idle" && refused.status === "" && refused.grid === 0, `a text file after a good PDF: ${JSON.stringify(refused)}`);
    expect(Object.values(widths).every((w) => w === 0), `sideways scroll at 390 px: ${JSON.stringify(widths)}`);
    return `idle with the ${tool.verb} verb; the PDF opened the frame ("${active.status}", focus on ${tool.button}); ${want} results; ` +
      `Start over emptied them${extract ? "" : " and put the quality back to 85"} with focus on the file picker; a text file after a good PDF cleared it ("${refused.error}"); 0 px sideways at 390 px; ` +
      mustFail("the frame left active", () => expect({ ...after, frame: "active" }.frame === "idle", "x"));
  },
}));
// Frame batch 9: Flatten PDF, Edit PDF Metadata, Repair PDF, Extract PDF Text, Add Page Numbers and PDF Header & Footer
// in the frame (see .claude/docs/frame.md, "One PDF in, Batch 9"). None has a verb: each zone shows the idle upload icon.
const B9_STATE = () => {
  const $ = (id) => document.getElementById(id), d = document.documentElement;
  const shown = (el) => !!el && el.getClientRects().length > 0;
  const a = document.activeElement;
  return {
    frame: $("toolFrame").dataset.state, zone: shown($("dropzone")), error: $("errorMsg").textContent,
    status: $("fileStatus").textContent,
    result: $("result") ? $("result").children.length : null,
    link: $("result") && $("result").querySelector("a[download]") ? $("result").querySelector("a[download]").className : null,
    info: $("infoMsg") ? $("infoMsg").textContent : null,
    progress: $("progressMsg") ? $("progressMsg").textContent : null,
    text: $("textArea") ? $("textArea").value : null,
    output: $("textOutput") ? shown($("textOutput")) : null,
    focus: a ? a.id || (a.dataset && a.dataset.pos ? "pos:" + a.dataset.pos : a.tagName) : null,
    overflow: d.scrollWidth - d.clientWidth,
  };
};
const b9At390 = async (page) => {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  const o = (await page.evaluate(B9_STATE)).overflow;
  await page.setViewportSize(size);
  return o;
};
const B9_PDF = () => ({ name: "doc.pdf", mimeType: "application/pdf", buffer: fixturePdf("Fixture", ["page 1", "page 2"]) });
const b9Load = async (page, file) => {
  await page.setInputFiles("#fileInput", file || B9_PDF());
  await page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 30000 });
  return page.evaluate(B9_STATE);
};
const b9Result = async (page, button) => {
  await page.click(button);
  await page.locator("#result a[download]").waitFor({ timeout: 30000 });
  return page.evaluate(B9_STATE);
};
// What each tool's Start over must put back, read from the page.
const B9_DEFAULTS = {
  "edit-pdf-metadata": () => ["titleField", "authorField", "subjectField", "keywordsField"].every((id) => document.getElementById(id).value === ""),
  "repair-pdf": () => { const b = document.getElementById("repairBtn"); return b.hidden && b.className === "o-btn o-btn-primary" && !b.disabled && document.getElementById("diagnosis").textContent === ""; },
  "extract-pdf-text": () => document.getElementById("textArea").value === "" && document.getElementById("pageCount").textContent === "" &&
    !!document.querySelector('#copyBtn svg[data-lucide="copy"]'),
  "add-page-numbers": () => {
    const on = [...document.querySelectorAll(".position-btn")].filter((b) => b.classList.contains("active") && b.getAttribute("aria-pressed") === "true");
    return on.length === 1 && on[0].dataset.pos === "bottom-center" && document.querySelectorAll('.position-btn[aria-pressed="true"]').length === 1 &&
      document.getElementById("startNumberInput").value === "1";
  },
  "pdf-header-footer": () => {
    const $ = (id) => document.getElementById(id);
    const centred = [...document.querySelectorAll(".align-btn.active")].map((b) => b.dataset.align).join();
    return !$("headerEnable").checked && $("headerBody").inert && $("headerBody").classList.contains("disabled") && $("headerText").value === "" &&
      $("footerEnable").checked && !$("footerBody").inert && $("footerText").value === $("footerText").defaultValue &&
      centred === "center,center" && $("fontSizeInput").value === "10";
  },
};
const B9_TOOLS = {
  "flatten-pdf": { focus: "startOverBtn", vendor: [PDFLIB] },
  "edit-pdf-metadata": { focus: "titleField", button: "#saveBtn", vendor: [PDFLIB],
    settings: (page) => page.fill("#titleField", "Report"), change: (page) => page.fill("#authorField", "Ana") },
  "repair-pdf": { focus: "repairBtn", button: "#repairBtn", vendor: [PDFLIB, PDFJS, PDFJS_WORKER] },
  "extract-pdf-text": { focus: "extractBtn", vendor: [PDFJS, PDFJS_WORKER] },
  "add-page-numbers": { focus: "pos:bottom-center", button: "#addNumbersBtn", vendor: [PDFLIB],
    change: (page) => page.click('.position-btn[data-pos="top-left"]'), settings: (page) => page.fill("#startNumberInput", "5") },
  "pdf-header-footer": { focus: "headerEnable", button: "#applyBtn", vendor: [PDFLIB],
    change: (page) => page.click('.align-btn[data-target="footer"][data-align="left"]'),
    settings: async (page) => { await page.check("#headerEnable"); await page.fill("#headerText", "Draft"); await page.fill("#fontSizeInput", "14"); } },
};
const PDF_ONE_CASES = Object.entries(B9_TOOLS).map(([slug, tool]) => ({
  name: `Frame batch 9 PDF tool (${slug})`,
  page: `/${slug}/`,
  vendor: tool.vendor,
  async run(page, lang) {
    const out = [];
    const idle = await page.evaluate(B9_STATE);
    expect(idle.frame === "idle" && idle.zone && idle.error === "" && idle.status === "", `on a fresh page: ${JSON.stringify(idle)}`);
    expect(await page.locator('#dropzone svg[data-lucide="upload"]').count() === 1 && await page.locator("#dropzone .o-v-vs").count() === 0,
      "the upload zone doesn't show the idle upload icon alone");
    expect(await page.locator("#startOverBtn").textContent() === FRAME_STRINGS[lang].start_over &&
      await page.locator("#startOverBtn").getAttribute("class") === "o-btn o-btn-ghost", "Start over isn't the ghost o-btn");
    const widths = { idle: await b9At390(page) };
    // A file of the wrong kind on the empty tool: the message, still idle.
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    const refused = await page.evaluate(B9_STATE);
    expect(refused.frame === "idle" && refused.zone && refused.error !== "", `a text file on the empty tool: ${JSON.stringify(refused)}`);
    const flatten = slug === "flatten-pdf";
    const file = flatten ? { name: "form.pdf", mimeType: "application/pdf", buffer: await formPdf(page) } : B9_PDF();
    const active = await b9Load(page, file);
    if (flatten) await page.locator("#result a[download]").waitFor({ timeout: 30000 });
    const loaded = await page.evaluate(B9_STATE);
    expect(loaded.frame === "active" && !loaded.zone && loaded.focus === tool.focus && loaded.error === "" && loaded.status.includes(file.name) && !/[✅📄]/.test(loaded.status),
      `once the PDF opens: ${JSON.stringify(loaded)}`);
    out.push(`a text file left it idle ("${refused.error}"); the PDF opened the frame ("${loaded.status}", focus on ${loaded.focus})`);
    widths.active = await b9At390(page);
    if (slug === "repair-pdf") {
      const cls = await page.locator("#repairBtn").getAttribute("class");
      expect(cls === "o-btn o-btn-secondary" && await page.locator("#repairBtn").isVisible(), `a clean PDF's repair button is "${cls}"`);
    }
    if (tool.settings) await tool.settings(page);
    let done;
    if (slug === "extract-pdf-text") {
      await page.click("#extractBtn");
      await page.waitForFunction(() => document.getElementById("textArea").value.includes("Fixture page 2"), null, { timeout: 30000 });
      done = await page.evaluate(B9_STATE);
      expect(done.output && done.focus === "extractBtn", `after extracting: ${JSON.stringify(done)}`);
      for (const [id, icon] of [["copyBtn", "copy"], ["downloadBtn", "download"]]) {
        const b = page.locator(`#${id}`);
        expect(await b.getAttribute("class") === "o-btn o-btn-secondary" && await b.getAttribute("type") === "button" &&
          await b.locator(`svg[data-lucide="${icon}"]`).count() === 1 && !/[📋⬇]/.test(await b.textContent()), `#${id} isn't a secondary o-btn with the ${icon} icon`);
      }
      const saved = await savedFrom(page, () => page.click("#downloadBtn"));
      expect(saved.bytes.toString("utf-8").includes("Fixture page 1"), `${saved.name} lacks the text`);
      out.push(`extracted both pages; Copy and Download carry their icons; ${saved.name} saved`);
    } else {
      done = flatten ? loaded : await b9Result(page, tool.button);
      expect(done.link === "o-btn o-btn-primary", `the download link is "${done.link}"`);
      // The button disabled itself while it saved; it has focus again once the result shows.
      if (tool.button) expect(done.focus === tool.button.slice(1), `focus after saving is on ${done.focus}`);
      const pdf = await savedFrom(page, () => page.click("#result a[download]"));
      expect(pdf.bytes.subarray(0, 5).toString() === "%PDF-", `${pdf.name} isn't a PDF`);
      if (slug === "add-page-numbers") expect(/\n5\n/.test("\n" + pdfText(pdf.bytes)) && /\n6\n/.test(pdfText(pdf.bytes)), `${pdf.name} isn't numbered from 5`);
      if (slug === "pdf-header-footer") expect(pdfText(pdf.bytes).includes("Draft"), `${pdf.name} has no "Draft" header`);
      out.push(`${pdf.name} saved from an o-btn link`);
      widths.result = await b9At390(page);
      if (tool.change) {
        await tool.change(page);
        const changed = await page.evaluate(B9_STATE);
        expect(changed.result === 0 && changed.link === null, `a changed setting left the result: ${JSON.stringify(changed)}`);
        out.push("a changed setting dropped the result");
      }
    }
    // Start over: the empty tool again, every setting back, focus on the file picker.
    await page.click("#startOverBtn");
    const after = await page.evaluate(B9_STATE);
    const defaults = B9_DEFAULTS[slug] ? await page.evaluate(B9_DEFAULTS[slug]) : true;
    expect(after.frame === "idle" && after.zone && after.status === "" && (after.result === null || after.result === 0) && after.error === "" &&
      after.focus === "fileInput" && (after.text === null || after.text === "") && defaults, `after Start over: ${JSON.stringify(after)}, defaults ${defaults}`);
    widths.after = await b9At390(page);
    out.push("Start over emptied the tool and put its settings back with focus on the file picker");
    // A text file after a good PDF clears it and shows the message.
    await b9Load(page, file);
    if (flatten) await page.locator("#result a[download]").waitFor({ timeout: 30000 });
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    await page.waitForFunction(() => document.getElementById("errorMsg").textContent !== "", null, { timeout: 10000 });
    const second = await page.evaluate(B9_STATE);
    expect(second.frame === "idle" && second.status === "" && (second.result === null || second.result === 0), `a text file after a good PDF: ${JSON.stringify(second)}`);
    out.push("a text file after a good PDF cleared it");
    if (flatten) {
      // A PDF without form fields: the frame stays open on the tool's note, with Start over.
      await b9Load(page, B9_PDF());
      await page.waitForFunction(() => document.getElementById("infoMsg").textContent !== "", null, { timeout: 30000 });
      const note = await page.evaluate(B9_STATE);
      expect(note.frame === "active" && note.result === 0 && note.focus === "startOverBtn", `a PDF without fields: ${JSON.stringify(note)}`);
      out.push(`a PDF without fields kept the frame open with "${note.info}"`);
    }
    if (slug === "repair-pdf") {
      // A file too damaged to parse: the diagnosis, no repair button, focus on Start over.
      const junk = await b9Load(page, { name: "junk.pdf", mimeType: "application/pdf", buffer: Buffer.from("not a pdf at all") });
      const hidden = await page.locator("#repairBtn").isHidden();
      expect(hidden && junk.focus === "startOverBtn", `a damaged file: ${JSON.stringify(junk)}, repair hidden ${hidden}`);
      out.push("a file too damaged to parse showed its diagnosis with focus on Start over");
    }
    expect(Object.values(widths).every((w) => w === 0), `sideways scroll at 390 px: ${JSON.stringify(widths)}`);
    out.push("0 px sideways at 390 px");
    return out.join("; ") + "; " + mustFail("the frame left active after Start over", () => expect({ ...after, frame: "active" }.frame === "idle", "x"));
  },
}));
// Frame batch 10: Split PDF, Delete PDF Pages, Rotate PDF Pages and PDF Page Organizer in the frame (see
// .claude/docs/frame.md, "PDF pages, Batch 10"). Split PDF and Rotate PDF Pages show their verbs (split, rotate); Delete
// PDF Pages and PDF Page Organizer the idle upload icon.
const B10_STATE = () => {
  const $ = (id) => document.getElementById(id), d = document.documentElement;
  const shown = (el) => !!el && el.getClientRects().length > 0;
  const a = document.activeElement;
  const link = $("result") && $("result").querySelector("a[download]");
  return {
    frame: $("toolFrame").dataset.state, zone: shown($("dropzone")), error: $("errorMsg").textContent,
    status: $("fileStatus").textContent,
    result: $("result") ? $("result").children.length : null,
    link: link ? link.className : null, file: link ? link.getAttribute("download") : null,
    progress: $("progressMsg").textContent,
    cards: $("pagesGrid") ? $("pagesGrid").children.length : null,
    focus: a ? a.id || (a.dataset && a.dataset.angle ? "angle:" + a.dataset.angle : a.className || a.tagName) : null,
    overflow: d.scrollWidth - d.clientWidth,
  };
};
const b10At390 = async (page) => {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  const o = (await page.evaluate(B10_STATE)).overflow;
  await page.setViewportSize(size);
  return o;
};
const B10_PDF = (name = "doc.pdf", n = 3) => ({ name, mimeType: "application/pdf", buffer: fixturePdf("Fixture", Array.from({ length: n }, (_, i) => `page ${i + 1}`)) });
const b10Load = async (page, file) => {
  await page.setInputFiles("#fileInput", file || B10_PDF());
  await page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 30000 });
  // The Organizer's Save waits for every thumbnail.
  if (await page.locator("#pagesGrid").count()) await page.locator("#saveBtn:not([disabled])").waitFor({ timeout: 30000 });
  return page.evaluate(B10_STATE);
};
const b10Link = async (page, button) => {
  await page.click(button);
  await page.locator("#result a[download]").waitFor({ timeout: 30000 });
  return page.evaluate(B10_STATE);
};
const b10Pages = (bytes) => pdfText(bytes).trim().split("\n").join("|");
// What each tool's Start over must put back, read from the page.
const B10_DEFAULTS = {
  "split-pdf": () => {
    const $ = (id) => document.getElementById(id);
    return $("rangeInput").value === "" && $("rangeError").textContent === "" && !$("rangeInput").hasAttribute("aria-invalid") &&
      $("pageInfo").textContent === "" && !$("extractBtn").disabled && !$("splitAllBtn").disabled &&
      $("extractBtn").textContent === $("extractBtn").dataset.label && $("splitAllBtn").textContent === $("splitAllBtn").dataset.label;
  },
  "delete-pdf-pages": () => {
    const $ = (id) => document.getElementById(id);
    return $("rangeField").value === "" && $("rangePreview").textContent === "" && !$("rangePreview").classList.contains("warn") &&
      $("saveBtn").disabled && $("saveBtn").textContent === $("saveBtn").dataset.label && $("pageCount").textContent === "";
  },
  "rotate-pdf": () => {
    const $ = (id) => document.getElementById(id);
    const on = [...document.querySelectorAll(".angle-btn")].filter((b) => b.classList.contains("active") && b.getAttribute("aria-pressed") === "true");
    return on.length === 1 && on[0].dataset.angle === "90" && document.querySelectorAll('.angle-btn[aria-pressed="true"]').length === 1 &&
      $("pagesInput").value === "" && !$("originalDisplay").hasAttribute("src") && !$("previewImg").hasAttribute("src") &&
      $("pageInfo").textContent === "" && !$("rotateBtn").disabled && $("rotateBtn").textContent === $("rotateBtn").dataset.label;
  },
  "pdf-page-organizer": () => {
    const $ = (id) => document.getElementById(id);
    return $("pagesGrid").children.length === 0 && $("saveBtn").disabled && $("saveBtn").textContent === $("saveBtn").dataset.label;
  },
};
const B10_TOOLS = {
  "split-pdf": { focus: "rangeInput", verb: true, vendor: [PDFLIB, JSZIP] },
  "delete-pdf-pages": { focus: "rangeField", verb: false, vendor: [PDFLIB] },
  "rotate-pdf": { focus: "angle:90", verb: true, vendor: [PDFLIB, PDFJS, PDFJS_WORKER] },
  "pdf-page-organizer": { focus: "saveBtn", verb: false, vendor: [PDFJS, PDFJS_WORKER, PDFLIB] },
};
const PDF_PAGES_CASES = Object.entries(B10_TOOLS).map(([slug, tool]) => ({
  name: `Frame batch 10 PDF pages (${slug})`,
  page: `/${slug}/`,
  vendor: tool.vendor,
  async run(page, lang) {
    const out = [];
    // Each button's first label, kept to compare after Start over.
    await page.evaluate(() => { for (const id of ["extractBtn", "splitAllBtn", "saveBtn", "rotateBtn"]) { const b = document.getElementById(id); if (b) b.dataset.label = b.textContent; } });
    const idle = await page.evaluate(B10_STATE);
    expect(idle.frame === "idle" && idle.zone && idle.error === "" && idle.status === "", `on a fresh page: ${JSON.stringify(idle)}`);
    const icons = { upload: await page.locator('#dropzone svg[data-lucide="upload"]').count(), verb: await page.locator("#dropzone .o-v-vs").count() };
    expect(tool.verb ? icons.verb === 1 && icons.upload === 0 : icons.upload === 1 && icons.verb === 0, `the upload zone shows ${JSON.stringify(icons)}`);
    expect(await page.locator("#startOverBtn").textContent() === FRAME_STRINGS[lang].start_over &&
      await page.locator("#startOverBtn").getAttribute("class") === "o-btn o-btn-ghost", "Start over isn't the ghost o-btn");
    for (const id of ["extractBtn", "splitAllBtn", "saveBtn", "rotateBtn"]) {
      const b = page.locator(`#${id}`);
      if (await b.count()) expect(await b.getAttribute("class") === "o-btn o-btn-primary" && await b.getAttribute("type") === "button", `#${id} isn't a primary o-btn`);
    }
    const widths = { idle: await b10At390(page) };
    // A file of the wrong kind on the empty tool: the message, still idle.
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    const refused = await page.evaluate(B10_STATE);
    expect(refused.frame === "idle" && refused.zone && refused.error !== "", `a text file on the empty tool: ${JSON.stringify(refused)}`);
    const file = B10_PDF();
    const loaded = await b10Load(page, file);
    expect(loaded.frame === "active" && !loaded.zone && loaded.focus === tool.focus && loaded.error === "" && loaded.status.includes(file.name) && !/[✅📁]/.test(loaded.status),
      `once the PDF opens: ${JSON.stringify(loaded)}`);
    out.push(`a text file left it idle ("${refused.error}"); the PDF opened the frame ("${loaded.status}", focus on ${loaded.focus})`);
    widths.active = await b10At390(page);
    if (slug === "split-pdf") {
      await page.fill("#rangeInput", "3, 1");
      const done = await b10Link(page, "#extractBtn");
      expect(done.link === "o-btn o-btn-primary" && done.focus === "extractBtn", `after extracting: ${JSON.stringify(done)}`);
      const pdf = await savedFrom(page, () => page.click("#result a[download]"));
      expect(b10Pages(pdf.bytes) === "Fixture page 3|Fixture page 1", `${pdf.name} holds ${b10Pages(pdf.bytes)}`);
      widths.result = await b10At390(page);
      await page.fill("#rangeInput", "2");
      const changed = await page.evaluate(B10_STATE);
      expect(changed.result === 0, `a changed range left the extracted PDF: ${JSON.stringify(changed)}`);
      const zip = await b10Link(page, "#splitAllBtn");
      expect(zip.link === "o-btn o-btn-primary" && /\.zip$/.test(zip.file) && zip.focus === "splitAllBtn", `after Split All: ${JSON.stringify(zip)}`);
      await page.fill("#rangeInput", "1");
      const kept = await page.evaluate(B10_STATE);
      expect(kept.result > 0 && kept.file === zip.file, `a changed range dropped the ZIP of every page: ${JSON.stringify(kept)}`);
      out.push(`pages 3, 1 gave ${pdf.name} in that order from an o-btn link; a changed range dropped it; the ZIP stayed when the range changed`);
    } else if (slug === "delete-pdf-pages") {
      await page.fill("#rangeField", "2");
      const done = await b10Link(page, "#saveBtn");
      expect(done.link === "o-btn o-btn-primary" && done.focus === "saveBtn", `after deleting: ${JSON.stringify(done)}`);
      const pdf = await savedFrom(page, () => page.click("#result a[download]"));
      expect(b10Pages(pdf.bytes) === "Fixture page 1|Fixture page 3", `${pdf.name} holds ${b10Pages(pdf.bytes)}`);
      widths.result = await b10At390(page);
      await page.fill("#rangeField", "3");
      const changed = await page.evaluate(B10_STATE);
      expect(changed.result === 0 && !(await page.locator("#saveBtn").isDisabled()), `a changed range: ${JSON.stringify(changed)}`);
      out.push(`page 2 deleted, ${pdf.name} holds pages 1 and 3, from an o-btn link; a changed range dropped it`);
    } else if (slug === "rotate-pdf") {
      const ring = await page.evaluate(() => [...document.styleSheets].some((s) => { try { return [...s.cssRules].some((r) => r.selectorText === ".angle-btn:focus-visible" && r.cssText.includes("outline: 2px solid")); } catch { return false; } }));
      expect(ring, "the angle buttons have no focus ring");
      await page.click('.angle-btn[data-angle="-90"]');
      await page.fill("#pagesInput", "1");
      const pdf = await savedFrom(page, () => page.click("#rotateBtn"));
      await page.waitForFunction(() => document.getElementById("progressMsg").textContent !== "" && !document.getElementById("rotateBtn").disabled, null, { timeout: 30000 });
      const done = await page.evaluate(B10_STATE);
      expect(pdf.bytes.subarray(0, 5).toString() === "%PDF-" && pdfPageCount(pdf.bytes) === 3, `${pdf.name} isn't the 3-page PDF`);
      expect(done.focus === "rotateBtn" && done.progress.includes("1"), `after rotating: ${JSON.stringify(done)}`);
      widths.result = await b10At390(page);
      out.push(`90° Left on page 1 saved ${pdf.name} ("${done.progress}"); the angle buttons have a focus ring`);
    } else {
      expect(loaded.cards === 3, `${loaded.cards} thumbnails, not 3`);
      expect(await page.locator('#pagesGrid .delete-btn[type="button"]').count() === 3, "the remove buttons aren't type=button");
      await page.locator("#pagesGrid .page-card").nth(1).locator(".delete-btn").click();
      const removed = await page.evaluate(() => ({ focus: document.activeElement.closest(".page-card")?.querySelector("img").alt, cards: document.getElementById("pagesGrid").children.length }));
      expect(removed.cards === 2 && /3$/.test(removed.focus || ""), `after removing page 2: ${JSON.stringify(removed)}`);
      const done = await b10Link(page, "#saveBtn");
      expect(done.link === "o-btn o-btn-primary" && done.focus === "saveBtn", `after saving: ${JSON.stringify(done)}`);
      const pdf = await savedFrom(page, () => page.click("#result a[download]"));
      expect(b10Pages(pdf.bytes) === "Fixture page 1|Fixture page 3", `${pdf.name} holds ${b10Pages(pdf.bytes)}`);
      widths.result = await b10At390(page);
      await page.locator("#pagesGrid .page-card").nth(1).locator(".delete-btn").click();
      const changed = await page.evaluate(B10_STATE);
      expect(changed.result === 0 && changed.cards === 1 && /delete-btn/.test(changed.focus), `removing a page after saving: ${JSON.stringify(changed)}`);
      out.push(`page 2 removed (focus on page 3's remove button), ${pdf.name} holds pages 1 and 3; removing another page dropped it`);
    }
    // Start over: the empty tool again, every setting back, focus on the file picker.
    await page.click("#startOverBtn");
    const after = await page.evaluate(B10_STATE);
    const defaults = await page.evaluate(B10_DEFAULTS[slug]);
    expect(after.frame === "idle" && after.zone && after.status === "" && (after.result === null || after.result === 0) && after.error === "" &&
      after.progress === "" && after.focus === "fileInput" && defaults, `after Start over: ${JSON.stringify(after)}, defaults ${defaults}`);
    widths.after = await b10At390(page);
    out.push("Start over emptied the tool and put its settings back with focus on the file picker");
    // A text file after a good PDF clears it and shows the message.
    await b10Load(page, file);
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    await page.waitForFunction(() => document.getElementById("errorMsg").textContent !== "", null, { timeout: 10000 });
    const second = await page.evaluate(B10_STATE);
    expect(second.frame === "idle" && second.status === "" && (second.cards === null || second.cards === 0), `a text file after a good PDF: ${JSON.stringify(second)}`);
    out.push("a text file after a good PDF cleared it");
    // A PDF chosen while the first is still loading wins: nothing of the first is left (the Organizer used to mix both
    // files' thumbnails).
    await page.setInputFiles("#fileInput", B10_PDF("long.pdf", 12));
    const last = await b10Load(page, B10_PDF("short.pdf", 2));
    await page.waitForTimeout(400);
    const settled = await page.evaluate(B10_STATE);
    expect(last.status.includes("short.pdf") && settled.status === last.status && (settled.cards === null || settled.cards === 2), `a second PDF during the first one's load: ${JSON.stringify(settled)}`);
    out.push(`a second PDF chosen during the first one's load replaced it ("${settled.status}")`);
    expect(Object.values(widths).every((w) => w === 0), `sideways scroll at 390 px: ${JSON.stringify(widths)}`);
    out.push("0 px sideways at 390 px");
    return out.join("; ") + "; " + mustFail("the frame left active after Start over", () => expect({ ...after, frame: "active" }.frame === "idle", "x"));
  },
}));
// Frame batch 11: Crop PDF Pages, Resize PDF Pages, N-Up PDF, PDF Booklet Maker, Compress PDF and PDF Color Filters in
// the frame (see .claude/docs/frame.md, "PDF layout and size, Batch 11"). Crop PDF Pages, N-Up PDF and Compress PDF show
// their verbs (crop, merge, compress); the other three the idle upload icon.
const B11_STATE = () => {
  const $ = (id) => document.getElementById(id), d = document.documentElement;
  const shown = (el) => !!el && el.getClientRects().length > 0;
  const a = document.activeElement;
  const link = $("result") && $("result").querySelector("a[download]");
  const px = (c) => (c && c.width ? [...c.getContext("2d").getImageData(1, 1, 1, 1).data].slice(0, 3).join(",") : null);
  return {
    frame: $("toolFrame").dataset.state, zone: shown($("dropzone")), error: $("errorMsg").textContent,
    status: $("fileStatus").textContent,
    result: $("result").children.length,
    link: link ? link.className : null, file: link ? link.getAttribute("download") : null,
    progress: $("progressMsg").textContent,
    cells: $("previewSheet") ? $("previewSheet").children.length : null,
    front: $("previewFront") ? $("previewFront").children.length : null,
    back: $("previewBack") ? $("previewBack").children.length : null,
    preview: px($("previewCanvas")),
    focus: a ? a.id || (a.dataset && a.dataset.n ? "layout:" + a.dataset.n : a.dataset && a.dataset.filter ? "filter:" + a.dataset.filter
      : a.name === "compressMode" ? "mode:" + a.value : a.tagName) : null,
    overflow: d.scrollWidth - d.clientWidth,
  };
};
const b11At = async (page, width = 390) => {
  const size = page.viewportSize();
  await page.setViewportSize({ width, height: 844 });
  await page.waitForTimeout(150);
  const o = (await page.evaluate(B11_STATE)).overflow;
  await page.setViewportSize(size);
  return o;
};
const B11_PDF = (name = "doc.pdf", n = 3) => ({ name, mimeType: "application/pdf", buffer: fixturePdf("Fixture", Array.from({ length: n }, (_, i) => `page ${i + 1}`)) });
// The page is ready once its frame is open and its preview drawn.
const B11_READY = {
  "n-up-pdf": () => { const s = document.getElementById("previewSheet"); return s.children.length > 0 && s.querySelectorAll("canvas").length > 0; },
  "pdf-booklet-maker": () => document.getElementById("previewBack").children.length === 2,
  "pdf-color-filters": () => document.getElementById("previewCanvas").width > 0,
};
const b11Load = async (page, slug, file) => {
  await page.setInputFiles("#fileInput", file || B11_PDF());
  await page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 30000 });
  if (B11_READY[slug]) await page.waitForFunction(B11_READY[slug], null, { timeout: 30000 });
  return page.evaluate(B11_STATE);
};
const b11Link = async (page, button) => {
  await page.click(button);
  await page.locator("#result a[download]").waitFor({ timeout: 60000 });
  return page.evaluate(B11_STATE);
};
// What each tool's Start over must put back, read from the page.
const B11_DEFAULTS = {
  "crop-pdf-pages": () => ["topField", "bottomField", "leftField", "rightField"].every((id) => document.getElementById(id).value === "0") &&
    !document.getElementById("originalDisplay").hasAttribute("src") && !document.getElementById("previewImg").hasAttribute("src") &&
    !document.getElementById("cropGuide").hasAttribute("style") && document.getElementById("sizeReadout").textContent === "",
  "resize-pdf-pages": () => {
    const $ = (id) => document.getElementById(id);
    return $("sizeSelect").value === "a4" && $("customGrid").style.display === "none" && $("customW").value === "" && $("customH").value === "" &&
      !$("originalDisplay").hasAttribute("src") && $("resizePreviewWrap").style.aspectRatio === "" && $("sizeReadout").textContent === "";
  },
  "n-up-pdf": () => {
    const on = [...document.querySelectorAll(".layout-btn")].filter((b) => b.classList.contains("active") && b.getAttribute("aria-pressed") === "true");
    const $ = (id) => document.getElementById(id);
    return on.length === 1 && on[0].dataset.n === "2" && document.querySelectorAll('.layout-btn[aria-pressed="true"]').length === 1 &&
      $("pageSizeSelect").value === "a4" && $("borderCheckbox").checked && $("previewSheet").children.length === 0 &&
      !$("previewSheet").hasAttribute("style") && $("pageCount").textContent === "";
  },
  "pdf-booklet-maker": () => {
    const $ = (id) => document.getElementById(id);
    return $("pageSizeSelect").value === "a4" && $("sheetCount").textContent === "" && $("warnNote").style.display === "none" &&
      $("previewFront").children.length === 0 && $("previewBack").children.length === 0 && $("pageCount").textContent === "";
  },
  "compress-pdf": () => {
    const $ = (id) => document.getElementById(id);
    return document.querySelector('input[name="compressMode"]:checked').value === "quick" && $("qualityRow").style.display === "none" &&
      $("qualityNote").style.display === "none" && $("quality").value === "60" && $("qualityValue").textContent === "60" && $("compressBtn").disabled &&
      document.querySelector('.mode-option[data-mode="quick"]').classList.contains("selected");
  },
  "pdf-color-filters": () => {
    const on = [...document.querySelectorAll(".filter-btn")].filter((b) => b.classList.contains("active") && b.getAttribute("aria-pressed") === "true");
    const $ = (id) => document.getElementById(id);
    return on.length === 1 && on[0].dataset.filter === "grayscale" && document.querySelectorAll('.filter-btn[aria-pressed="true"]').length === 1 &&
      $("originalCanvas").width === 0 && $("previewCanvas").width === 0 && $("pageCount").textContent === "";
  },
};
const B11_TOOLS = {
  "crop-pdf-pages": { focus: "topField", button: "#saveBtn", verb: true, vendor: [PDFLIB, PDFJS, PDFJS_WORKER] },
  "resize-pdf-pages": { focus: "sizeSelect", button: "#saveBtn", verb: false, vendor: [PDFLIB, PDFJS, PDFJS_WORKER] },
  "n-up-pdf": { focus: "layout:2", button: "#combineBtn", verb: true, vendor: [PDFJS, PDFJS_WORKER, PDFLIB] },
  "pdf-booklet-maker": { focus: "pageSizeSelect", button: "#createBtn", verb: false, vendor: [PDFJS, PDFJS_WORKER, PDFLIB] },
  "compress-pdf": { focus: "mode:quick", button: "#compressBtn", verb: true, vendor: [PDFJS, JSPDF, PDFLIB] },
  "pdf-color-filters": { focus: "filter:grayscale", button: "#applyBtn", verb: false, vendor: [PDFJS, PDFJS_WORKER, JSPDF] },
};
const PDF_LAYOUT_CASES = Object.entries(B11_TOOLS).map(([slug, tool]) => ({
  name: `Frame batch 11 PDF layout (${slug})`,
  page: `/${slug}/`,
  vendor: tool.vendor,
  async run(page, lang) {
    const out = [];
    const btn = tool.button.slice(1);
    // The main button's first label, kept to compare after Start over.
    await page.evaluate((id) => { const b = document.getElementById(id); b.dataset.label = b.textContent; }, btn);
    const idle = await page.evaluate(B11_STATE);
    expect(idle.frame === "idle" && idle.zone && idle.error === "" && idle.status === "", `on a fresh page: ${JSON.stringify(idle)}`);
    const icons = { upload: await page.locator('#dropzone svg[data-lucide="upload"]').count(), verb: await page.locator("#dropzone .o-v-vs").count() };
    expect(tool.verb ? icons.verb === 1 && icons.upload === 0 : icons.upload === 1 && icons.verb === 0, `the upload zone shows ${JSON.stringify(icons)}`);
    expect(await page.locator("#startOverBtn").textContent() === FRAME_STRINGS[lang].start_over &&
      await page.locator("#startOverBtn").getAttribute("class") === "o-btn o-btn-ghost", "Start over isn't the ghost o-btn");
    expect(await page.locator(tool.button).getAttribute("class") === "o-btn o-btn-primary" && await page.locator(tool.button).getAttribute("type") === "button",
      `${tool.button} isn't a primary o-btn`);
    // The notes (.disclaimer, .rasterize-note, .warn-note) keep their emoji, as on every frame page; the rest of the frame has none.
    expect(await page.locator("main").evaluate((m) => {
      const top = m.querySelector(".o-frame-top").cloneNode(true);
      top.querySelectorAll(".disclaimer, .rasterize-note, .warn-note").forEach((n) => n.remove());
      return !/[✅📁⚠ℹ]/u.test(top.textContent);
    }), "an emoji is left in the frame outside the notes");
    const widths = { idle: await b11At(page), idle320: await b11At(page, 320) };
    // A file of the wrong kind on the empty tool: the message, still idle.
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    const refused = await page.evaluate(B11_STATE);
    expect(refused.frame === "idle" && refused.zone && refused.error !== "", `a text file on the empty tool: ${JSON.stringify(refused)}`);
    const file = B11_PDF();
    const loaded = await b11Load(page, slug, file);
    expect(loaded.frame === "active" && !loaded.zone && loaded.focus === tool.focus && loaded.error === "" && loaded.status.includes(file.name) && !/[✅📁]/u.test(loaded.status),
      `once the PDF opens: ${JSON.stringify(loaded)}`);
    out.push(`a text file left it idle ("${refused.error}"); the PDF opened the frame ("${loaded.status}", focus on ${loaded.focus})`);
    widths.active = await b11At(page);
    let change;
    if (slug === "crop-pdf-pages") {
      await page.fill("#topField", "10");
      const guide = await page.evaluate(() => document.getElementById("cropGuide").style.top);
      expect(guide !== "" && guide !== "0%", `the crop guide didn't move: "${guide}"`);
      change = () => page.fill("#leftField", "5");
    } else if (slug === "resize-pdf-pages") {
      await page.selectOption("#sizeSelect", "custom");
      expect(await page.locator("#customGrid").isVisible(), "Custom size doesn't show its fields");
      await page.selectOption("#sizeSelect", "a5");
      change = () => page.selectOption("#sizeSelect", "letter");
    } else if (slug === "n-up-pdf") {
      // Three quick layout changes: only the last one's cells are left (they used to mix).
      await page.click('.layout-btn[data-n="9"]');
      await page.click('.layout-btn[data-n="6"]');
      await page.click('.layout-btn[data-n="4"]');
      await page.waitForFunction(() => document.getElementById("previewSheet").children.length === 4 && document.getElementById("previewSheet").querySelectorAll("canvas").length === 3, null, { timeout: 30000 });
      await page.waitForTimeout(400);
      const settled = await page.evaluate(B11_STATE);
      expect(settled.cells === 4, `after 9-up, 6-up and 4-up in a row the preview holds ${settled.cells} cells`);
      const ring = await page.evaluate(() => [...document.styleSheets].some((s) => { try { return [...s.cssRules].some((r) => r.selectorText === ".layout-btn:focus-visible" && r.cssText.includes("outline: 2px solid")); } catch { return false; } }));
      expect(ring, "the layout buttons have no focus ring");
      out.push("9-up, 6-up and 4-up clicked in a row left 4 cells, not a mix");
      change = () => page.uncheck("#borderCheckbox");
    } else if (slug === "pdf-booklet-maker") {
      await page.selectOption("#pageSizeSelect", "letter");
      await page.selectOption("#pageSizeSelect", "a4");
      await page.selectOption("#pageSizeSelect", "letter");
      await page.waitForTimeout(600);
      const settled = await page.evaluate(B11_STATE);
      expect(settled.front === 2 && settled.back === 2, `after three quick size changes: ${JSON.stringify(settled)}`);
      out.push("three quick size changes left 2 cells a side, not a mix");
      change = () => page.selectOption("#pageSizeSelect", "a4");
    } else if (slug === "compress-pdf") {
      await page.check('input[name="compressMode"][value="strong"]', { force: true });
      expect(await page.locator("#qualityRow").isVisible() && await page.locator("#qualityNote").isVisible(), "Strong compression doesn't show its level");
      await page.check('input[name="compressMode"][value="quick"]', { force: true });
      change = () => page.check('input[name="compressMode"][value="strong"]', { force: true });
    } else {
      // Three quick filter changes: the preview ends on the last one (white stays white in Black & White), with no
      // error from two renders into one canvas.
      await page.click('.filter-btn[data-filter="sepia"]');
      await page.click('.filter-btn[data-filter="invert"]');
      await page.click('.filter-btn[data-filter="grayscale"]');
      await page.waitForTimeout(800);
      const settled = await page.evaluate(B11_STATE);
      expect(settled.preview === "255,255,255", `after Sepia, Invert and Black & White in a row the preview's corner is ${settled.preview}`);
      await page.click('.filter-btn[data-filter="sepia"]');
      await page.waitForFunction(() => { const c = document.getElementById("previewCanvas"); return c.width && c.getContext("2d").getImageData(1, 1, 1, 1).data[2] < 250; }, null, { timeout: 30000 });
      out.push("Sepia, Invert and Black & White clicked in a row left a Black & White preview");
      change = () => page.click('.filter-btn[data-filter="invert"]');
    }
    const done = await b11Link(page, tool.button);
    expect(done.link === "o-btn o-btn-primary" && done.focus === btn, `after the run: ${JSON.stringify(done)}`);
    const pdf = await savedFrom(page, () => page.click("#result a[download]"));
    expect(pdf.bytes.subarray(0, 5).toString() === "%PDF-", `${pdf.name} isn't a PDF`);
    const pages = pdfPageCount(pdf.bytes);
    const want = { "n-up-pdf": 1, "pdf-booklet-maker": 2 }[slug] || 3;
    expect(pages === want, `${pdf.name} has ${pages} pages, not ${want}`);
    if (slug === "crop-pdf-pages") expect(pdfText(pdf.bytes).includes("Fixture page 3"), `${pdf.name} lost its text`);
    if (slug === "resize-pdf-pages") {
      const width = await page.evaluate(async (b64) => (await PDFLib.PDFDocument.load(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))).getPage(0).getWidth(), pdf.bytes.toString("base64"));
      expect(Math.abs(width - 148 * 72 / 25.4) < 0.5, `${pdf.name} is ${width} pt wide, not A5`);
    }
    out.push(`${pdf.name} (${pages} ${pages === 1 ? "page" : "pages"}) saved from an o-btn link, focus back on ${done.focus}`);
    widths.result = await b11At(page);
    await change();
    const changed = await page.evaluate(B11_STATE);
    expect(changed.result === 0 && changed.link === null && changed.progress === "", `a changed setting left the result: ${JSON.stringify(changed)}`);
    out.push("a changed setting dropped the result");
    if (slug === "n-up-pdf") {
      // On a 320 px phone a new preview fits the space it has.
      await page.setViewportSize({ width: 320, height: 844 });
      await page.click('.layout-btn[data-n="2"]');
      await page.waitForFunction(() => document.getElementById("previewSheet").children.length === 2, null, { timeout: 30000 });
      await page.waitForTimeout(300);
      const narrow = await page.evaluate(() => ({ w: document.getElementById("previewSheet").getBoundingClientRect().width, o: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
      await page.setViewportSize({ width: 1280, height: 900 });
      expect(narrow.w < 300 && narrow.o === 0, `at 320 px the 2-up preview is ${narrow.w} px wide with ${narrow.o} px sideways`);
      out.push(`at 320 px the preview is ${Math.round(narrow.w)} px wide, 0 px sideways`);
    }
    // Start over: the empty tool again, every setting back, focus on the file picker.
    await page.click("#startOverBtn");
    const after = await page.evaluate(B11_STATE);
    const defaults = await page.evaluate(B11_DEFAULTS[slug]);
    const label = await page.evaluate((id) => { const b = document.getElementById(id); return b.textContent === b.dataset.label; }, btn);
    expect(after.frame === "idle" && after.zone && after.status === "" && after.result === 0 && after.error === "" &&
      after.progress === "" && after.focus === "fileInput" && defaults && label, `after Start over: ${JSON.stringify(after)}, defaults ${defaults}, label ${label}`);
    widths.after = await b11At(page);
    out.push("Start over emptied the tool and put its settings back with focus on the file picker");
    // A text file after a good PDF clears it and shows the message.
    await b11Load(page, slug, file);
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    await page.waitForFunction(() => document.getElementById("errorMsg").textContent !== "", null, { timeout: 10000 });
    const second = await page.evaluate(B11_STATE);
    expect(second.frame === "idle" && second.status === "" && second.result === 0 && (slug !== "compress-pdf" || await page.locator("#compressBtn").isDisabled()),
      `a text file after a good PDF: ${JSON.stringify(second)}`);
    out.push("a text file after a good PDF cleared it");
    // A PDF chosen while the first is still loading wins: nothing of the first is left.
    await page.setInputFiles("#fileInput", B11_PDF("long.pdf", 12));
    const last = await b11Load(page, slug, B11_PDF("short.pdf", 2));
    await page.waitForTimeout(500);
    const settled = await page.evaluate(B11_STATE);
    expect(last.status.includes("short.pdf") && settled.status === last.status && /\b2 p(age|ágina)/.test(await page.evaluate(() => (document.getElementById("pageCount") || document.getElementById("sizeReadout") || { textContent: "2 pages" }).textContent)),
      `a second PDF during the first one's load: ${JSON.stringify(settled)}`);
    out.push(`a second PDF chosen during the first one's load replaced it ("${settled.status}")`);
    expect(Object.values(widths).every((w) => w === 0), `sideways scroll: ${JSON.stringify(widths)}`);
    out.push("0 px sideways at 390 px (and 320 px idle)");
    return out.join("; ") + "; " + mustFail("the frame left active after Start over", () => expect({ ...after, frame: "active" }.frame === "idle", "x")) +
      "; " + mustFail("a result left after a changed setting", () => expect({ ...changed, result: 2 }.result === 0, "x"));
  },
}));
// Frame batch 12: Watermark PDF, Add Stamps to PDF and Sign PDF in the frame (see .claude/docs/frame.md, "PDF overlays,
// Batch 12"). Sign PDF shows its verb (sign); the other two the idle upload icon.
const B12_STATE = () => {
  const $ = (id) => document.getElementById(id), d = document.documentElement;
  const shown = (el) => !!el && el.getClientRects().length > 0;
  const a = document.activeElement;
  const link = $("result") && $("result").querySelector("a[download]");
  return {
    frame: $("toolFrame").dataset.state, zone: shown($("dropzone")), error: $("errorMsg").textContent,
    status: $("fileStatus").textContent, count: $("pageCount").textContent,
    result: $("result").children.length,
    link: link ? link.className : null, file: link ? link.getAttribute("download") : null,
    stat: $("result").querySelector(".result-stat") ? $("result").querySelector(".result-stat").textContent : null,
    statTags: $("result").querySelector(".result-stat") ? $("result").querySelector(".result-stat").children.length : null,
    progress: $("progressMsg").textContent,
    canvas: ($("placementCanvas") || $("previewCanvas")).width,
    focus: a ? a.id || (a.dataset && a.dataset.preset ? "stamp:" + a.dataset.preset : a.dataset && a.dataset.pos ? "pos:" + a.dataset.pos : a.tagName) : null,
    overflow: d.scrollWidth - d.clientWidth,
  };
};
const b12At = async (page, width = 390) => {
  const size = page.viewportSize();
  await page.setViewportSize({ width, height: 844 });
  await page.waitForTimeout(150);
  const o = (await page.evaluate(B12_STATE)).overflow;
  await page.setViewportSize(size);
  return o;
};
const B12_PDF = (name = "doc.pdf", n = 3) => ({ name, mimeType: "application/pdf", buffer: fixturePdf("Fixture", Array.from({ length: n }, (_, i) => `page ${i + 1}`)) });
const b12Load = async (page, file) => {
  await page.setInputFiles("#fileInput", file || B12_PDF());
  await page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 30000 });
  return page.evaluate(B12_STATE);
};
// A stroke on the signature pad, as a mouse draws it.
const b12Draw = async (page) => {
  await page.locator("#sigCanvas").scrollIntoViewIfNeeded();
  const box = await page.locator("#sigCanvas").boundingBox();
  await page.mouse.move(box.x + 40, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, box.y + 50, { steps: 8 });
  await page.mouse.move(box.x + 320, box.y + 130, { steps: 8 });
  await page.mouse.up();
};
// How many pixels of the signature pad are inked.
const b12Ink = (page) => page.evaluate(() => {
  // Read from a copy made for reading, so the pad's own context never gets the willReadFrequently hint.
  const p = document.getElementById("sigCanvas"), c = document.createElement("canvas");
  c.width = p.width; c.height = p.height;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(p, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
  return n;
});
// What each tool's Start over must put back, read from the page.
const B12_DEFAULTS = {
  "watermark-pdf": () => {
    const $ = (id) => document.getElementById(id);
    const on = [...document.querySelectorAll(".pos-btn")].filter((b) => b.classList.contains("active") && b.getAttribute("aria-pressed") === "true");
    return $("textInput").value === $("textInput").defaultValue && on.length === 1 && on[0].dataset.pos === "middle-center" &&
      document.querySelectorAll('.pos-btn[aria-pressed="true"]').length === 1 &&
      $("rotationSlider").value === "45" && $("rotationValue").textContent === "45" && $("sizeSlider").value === "48" && $("sizeValue").textContent === "48" &&
      $("opacitySlider").value === "30" && $("opacityValue").textContent === "30" && $("colorInput").value === "#ff0000" &&
      $("originalCanvas").width === 0 && $("previewCanvas").width === 0 && $("pageCount").textContent === "";
  },
  "add-stamps": () => {
    const $ = (id) => document.getElementById(id);
    return document.querySelectorAll(".stamp-btn.active").length === 0 && document.querySelectorAll('.stamp-btn[aria-pressed="true"]').length === 0 &&
      document.querySelectorAll('.stamp-btn[aria-pressed="false"]').length === 3 && $("customText").value === "" &&
      $("pageInput").value === "1" && !$("pageInput").hasAttribute("max") && $("sizeSlider").value === "170" && $("sizeValue").textContent === "170" &&
      $("placementCanvas").width === 0 && $("pageCount").textContent === "";
  },
  "sign-pdf": () => {
    const $ = (id) => document.getElementById(id);
    const p = $("sigCanvas"), c = document.createElement("canvas");
    c.width = p.width; c.height = p.height;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(p, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let ink = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) ink++;
    return ink === 0 && $("pageInput").value === "1" && !$("pageInput").hasAttribute("max") && $("sizeSlider").value === "150" &&
      $("sizeValue").textContent === "150" && $("placementCanvas").width === 0 && $("pageCount").textContent === "";
  },
};
const B12_TOOLS = {
  "watermark-pdf": { focus: "textInput", verb: false },
  "add-stamps": { focus: "stamp:approved", verb: false },
  "sign-pdf": { focus: "pageInput", verb: true },
};
const PDF_OVERLAY_CASES = Object.entries(B12_TOOLS).map(([slug, tool]) => ({
  name: `Frame batch 12 overlay (${slug})`,
  page: `/${slug}/`,
  vendor: [PDFJS, PDFJS_WORKER, PDFLIB],
  async run(page, lang) {
    const out = [];
    // The main button's first label, kept to compare after Start over.
    await page.evaluate(() => { const b = document.getElementById("downloadBtn"); b.dataset.label = b.textContent; });
    const idle = await page.evaluate(B12_STATE);
    expect(idle.frame === "idle" && idle.zone && idle.error === "" && idle.status === "", `on a fresh page: ${JSON.stringify(idle)}`);
    const icons = { upload: await page.locator('#dropzone svg[data-lucide="upload"]').count(), verb: await page.locator("#dropzone .o-v-vs").count() };
    expect(tool.verb ? icons.verb === 1 && icons.upload === 0 : icons.upload === 1 && icons.verb === 0, `the upload zone shows ${JSON.stringify(icons)}`);
    expect(await page.locator("#startOverBtn").textContent() === FRAME_STRINGS[lang].start_over &&
      await page.locator("#startOverBtn").getAttribute("class") === "o-btn o-btn-ghost", "Start over isn't the ghost o-btn");
    expect(await page.locator("#downloadBtn").getAttribute("class") === "o-btn o-btn-primary" && await page.locator("#downloadBtn").getAttribute("type") === "button",
      "#downloadBtn isn't a primary o-btn");
    expect(await page.locator("main").evaluate((m) => !/[✅📁🔒]/u.test(m.querySelector(".o-frame-top").textContent)), "an emoji is left in the frame");
    const widths = { idle: await b12At(page), idle320: await b12At(page, 320) };
    // A file of the wrong kind on the empty tool: the message, still idle.
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    const refused = await page.evaluate(B12_STATE);
    expect(refused.frame === "idle" && refused.zone && refused.error !== "", `a text file on the empty tool: ${JSON.stringify(refused)}`);
    const file = B12_PDF();
    const loaded = await b12Load(page, file);
    expect(loaded.frame === "active" && !loaded.zone && loaded.focus === tool.focus && loaded.error === "" && loaded.status.includes(file.name) &&
      !/[✅📁]/u.test(loaded.status) && /\b3 p(age|ágina)s/.test(loaded.count) && loaded.canvas > 0, `once the PDF opens: ${JSON.stringify(loaded)}`);
    out.push(`a text file left it idle ("${refused.error}"); the PDF opened the frame ("${loaded.status}", "${loaded.count}", focus on ${loaded.focus})`);
    widths.active = await b12At(page);
    let change;
    if (slug === "watermark-pdf") {
      // A slider dragged fast redraws the preview at once each time (it used to start a PDF.js render into the same
      // canvas while the last one ran: uncaught errors, which fail the case).
      const before = await page.evaluate(() => document.getElementById("previewCanvas").toDataURL());
      await page.evaluate(() => {
        const s = document.getElementById("rotationSlider");
        for (let v = -90; v <= 90; v += 6) { s.value = String(v); s.dispatchEvent(new Event("input", { bubbles: true })); }
        s.value = "0";
        s.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.waitForTimeout(300);
      const after = await page.evaluate(() => ({ url: document.getElementById("previewCanvas").toDataURL(), value: document.getElementById("rotationValue").textContent }));
      expect(after.url !== before && after.value === "0", `the preview didn't follow the rotation slider (${after.value})`);
      await page.click('.pos-btn[data-pos="top-left"]');
      const pressed = await page.evaluate(() => [...document.querySelectorAll('.pos-btn[aria-pressed="true"]')].map((b) => b.dataset.pos + (b.classList.contains("active") ? "+" : "")));
      expect(pressed.join() === "top-left+", `pressed position buttons: ${pressed}`);
      const group = await page.evaluate(() => { const g = document.querySelector(".position-grid"); return g.getAttribute("role") + ":" + document.getElementById(g.getAttribute("aria-labelledby")).textContent; });
      expect(/^group:Posici[oó]n:|^group:Position:/.test(group), `the position buttons aren't a named group: ${group}`);
      expect(await page.locator("main label:not([for])").count() === 0, "a label names no control");
      out.push(`32 rotation steps in a row redrew the preview with no error; Top left pressed alone; the grid is a group named "${group.split(":").slice(1).join(":")}"`);
      change = () => page.fill("#opacitySlider", "60");
    } else if (slug === "add-stamps") {
      await page.click('.stamp-btn[data-preset="draft"]');
      const pressed = await page.evaluate(() => [...document.querySelectorAll('.stamp-btn[aria-pressed="true"]')].map((b) => b.dataset.preset + (b.classList.contains("active") ? "+" : "")));
      expect(pressed.join() === "draft+", `pressed stamps: ${pressed}`);
      // Three quick page changes: the last one is drawn, with no error.
      for (const n of ["2", "3", "1", "3"]) { await page.fill("#pageInput", n); await page.locator("#pageInput").dispatchEvent("change"); }
      await page.waitForTimeout(600);
      // The visitor's own text goes into the result as text.
      await page.fill("#customText", "<b>ok</b>");
      const none = await page.evaluate(() => document.querySelectorAll('.stamp-btn[aria-pressed="true"], .stamp-btn.active').length);
      expect(none === 0, `custom text left ${none} presets pressed`);
      out.push("DRAFT pressed alone; four quick page changes with no error; custom text unpressed the presets");
      change = () => page.click('.stamp-btn[data-preset="confidential"]');
    } else {
      expect(await page.locator("#pageInput").inputValue() === "3", "the page field doesn't start on the last page");
      await b12Draw(page);
      expect(await b12Ink(page) > 100, "the stroke drew nothing");
      out.push("a stroke inked the pad; the page field starts on page 3");
      change = async () => {
        await page.click("#clearSigBtn");
        const s = await page.evaluate(() => ({ focus: document.activeElement.id, cls: document.getElementById("clearSigBtn").className, type: document.getElementById("clearSigBtn").type }));
        expect(s.focus === "clearSigBtn" && s.cls === "o-btn o-btn-secondary" && s.type === "button" && await b12Ink(page) === 0, `Clear Signature: ${JSON.stringify(s)}`);
      };
    }
    await page.click("#downloadBtn");
    await page.locator("#result a[download]").waitFor({ timeout: 60000 });
    const done = await page.evaluate(B12_STATE);
    expect(done.link === "o-btn o-btn-primary" && done.focus === "downloadBtn", `after the run: ${JSON.stringify(done)}`);
    if (slug === "add-stamps") expect(done.stat.includes("<B>OK</B>") && done.statTags === 0, `the stamp's text went in as markup: ${JSON.stringify(done)}`);
    const pdf = await savedFrom(page, () => page.click("#result a[download]"));
    expect(pdf.bytes.subarray(0, 5).toString() === "%PDF-", `${pdf.name} isn't a PDF`);
    const pages = pdfPageCount(pdf.bytes);
    expect(pages === 3, `${pdf.name} has ${pages} pages, not 3`);
    out.push(`${pdf.name} (3 pages) saved from an o-btn link, focus back on the button${slug === "add-stamps" ? `, its line "${done.stat}" as text` : ""}`);
    widths.result = await b12At(page);
    // The result's address is released when the result goes (watched through URL.revokeObjectURL).
    const url = await page.locator("#result a[download]").getAttribute("href");
    await page.evaluate(() => { const r = URL.revokeObjectURL; window.__b12Revoked = []; URL.revokeObjectURL = (u) => { window.__b12Revoked.push(u); r.call(URL, u); }; });
    await change();
    const changed = await page.evaluate(B12_STATE);
    const revoked = await page.evaluate((u) => window.__b12Revoked.includes(u), url);
    expect(changed.result === 0 && changed.link === null && changed.progress === "" && revoked, `a changed setting left the result: ${JSON.stringify(changed)}, released ${revoked}`);
    out.push("a changed setting dropped the result and released its address");
    // Start over: the empty tool again, every setting back, focus on the file picker.
    await page.click("#startOverBtn");
    const after = await page.evaluate(B12_STATE);
    const defaults = await page.evaluate(B12_DEFAULTS[slug]);
    const label = await page.evaluate(() => { const b = document.getElementById("downloadBtn"); return b.textContent === b.dataset.label; });
    expect(after.frame === "idle" && after.zone && after.status === "" && after.result === 0 && after.error === "" &&
      after.progress === "" && after.focus === "fileInput" && defaults && label, `after Start over: ${JSON.stringify(after)}, defaults ${defaults}, label ${label}`);
    widths.after = await b12At(page);
    out.push("Start over emptied the tool and put its settings back with focus on the file picker");
    // A save that finishes after Start over writes nothing.
    await b12Load(page, file);
    if (slug === "sign-pdf") await b12Draw(page);
    await page.click("#downloadBtn");
    await page.click("#startOverBtn");
    await page.waitForTimeout(800);
    const late = await page.evaluate(B12_STATE);
    expect(late.frame === "idle" && late.result === 0 && late.progress === "", `a save under way after Start over: ${JSON.stringify(late)}`);
    out.push("a save under way when Start over was clicked wrote nothing");
    // A text file after a good PDF clears it and shows the message.
    await b12Load(page, file);
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    await page.waitForFunction(() => document.getElementById("errorMsg").textContent !== "", null, { timeout: 10000 });
    const second = await page.evaluate(B12_STATE);
    expect(second.frame === "idle" && second.status === "" && second.result === 0 && second.count === "", `a text file after a good PDF: ${JSON.stringify(second)}`);
    out.push("a text file after a good PDF cleared it");
    // A PDF chosen while the first is still loading wins: nothing of the first is left.
    await page.setInputFiles("#fileInput", B12_PDF("long.pdf", 12));
    const last = await b12Load(page, B12_PDF("short.pdf", 2));
    await page.waitForTimeout(500);
    const settled = await page.evaluate(B12_STATE);
    expect(last.status.includes("short.pdf") && settled.status === last.status && /\b2 p(age|ágina)s/.test(settled.count),
      `a second PDF during the first one's load: ${JSON.stringify(settled)}`);
    out.push(`a second PDF chosen during the first one's load replaced it ("${settled.status}")`);
    expect(Object.values(widths).every((w) => w === 0), `sideways scroll: ${JSON.stringify(widths)}`);
    out.push("0 px sideways at 390 px (and 320 px idle)");
    return out.join("; ") + "; " + mustFail("the frame left active after Start over", () => expect({ ...after, frame: "active" }.frame === "idle", "x")) +
      "; " + mustFail("a result left after a changed setting", () => expect({ ...changed, result: 2 }.result === 0, "x"));
  },
}));
// Frame batch 13: Word to PDF, Excel to PDF, PowerPoint to PDF, PDF to Word and HTML to PDF in the frame (see
// .claude/docs/frame.md, "Document converters, Batch 13"). None has a verb: each zone shows the idle upload icon.
const B13_STATE = () => {
  const $ = (id) => document.getElementById(id), d = document.documentElement;
  const shown = (el) => !!el && el.getClientRects().length > 0;
  const a = document.activeElement;
  const link = $("result").querySelector("a[download]");
  const warn = $("warnNote");
  return {
    frame: $("toolFrame").dataset.state, zone: shown($("dropzone")), note: shown(document.querySelector(".disclaimer")),
    error: $("errorMsg").textContent, status: $("fileStatus") ? $("fileStatus").textContent : null,
    zoneText: $("dropzoneText").textContent.trim(), count: $("pageCount") ? $("pageCount").textContent : null,
    result: $("result").children.length, link: link ? link.className : null, linkText: link ? link.textContent : null,
    file: link ? link.getAttribute("download") : null, progress: $("progressMsg").textContent,
    warn: warn ? { display: warn.style.display, text: warn.textContent } : null,
    convert: { disabled: $("convertBtn").disabled, label: $("convertBtn").textContent },
    render: $("renderTarget") ? $("renderTarget").querySelectorAll(".docx-content").length : null,
    focus: a ? a.id || a.tagName : null,
    overflow: d.scrollWidth - d.clientWidth,
  };
};
const b13At = async (page, width = 390) => {
  const size = page.viewportSize();
  await page.setViewportSize({ width, height: 844 });
  await page.waitForTimeout(150);
  const o = (await page.evaluate(B13_STATE)).overflow;
  await page.setViewportSize(size);
  return o;
};
// No emoji in the frame outside the notes, buttons and links (they keep theirs; main session decision for the chain).
const b13NoEmoji = (page) => page.locator("main").evaluate((m) => {
  const top = m.querySelector(".o-frame-top").cloneNode(true);
  top.querySelectorAll(".disclaimer, .warn-note, .note, button, a").forEach((n) => n.remove());
  return !/[✅📁🔒⚠ℹ⬇]/u.test(top.textContent);
});
// Every run waits 600 ms before reading its file, so Start over or Clear comes while it is still going.
const b13Slow = (page) => page.evaluate(() => {
  const read = Blob.prototype.arrayBuffer;
  Blob.prototype.arrayBuffer = function () { return new Promise((r) => setTimeout(r, 600)).then(() => read.call(this)); };
  window.__b13Read = read;
});
const b13Fast = (page) => page.evaluate(() => { Blob.prototype.arrayBuffer = window.__b13Read; });
const b13Revokes = (page) => page.evaluate(() => {
  const r = URL.revokeObjectURL;
  window.__b13Revoked = [];
  URL.revokeObjectURL = (u) => { window.__b13Revoked.push(u); r.call(URL, u); };
});
const B13_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const B13_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const B13_PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const B13_TOOLS = {
  "word-to-pdf": { file: () => ({ name: "letter.docx", mimeType: B13_DOCX, buffer: fixtureDocx(["Frame batch heading", "A first paragraph", "A second paragraph"]) }), ext: "pdf",
    vendor: ["/assets/vendor/mammoth/1.12.1/mammoth.browser.min.js", "/assets/vendor/html2canvas/1.4.1/html2canvas.min.js", JSPDF] },
  "excel-to-pdf": { file: () => ({ name: "fruit.xlsx", mimeType: B13_XLSX, buffer: fixtureXlsx([["Item", "Qty"], ["Apple", 3], ["Pear", 5]]) }), ext: "pdf", vendor: [JSPDF],
    unsupported: () => ({ name: "arabic.xlsx", mimeType: B13_XLSX, buffer: fixtureXlsx([["مرحبا بالعالم", "x"]]) }) },
  "powerpoint-to-pdf": { file: () => ({ name: "deck.pptx", mimeType: B13_PPTX, buffer: fixturePptx([["Frame deck", "First point"], ["Second slide", "Last point"]]) }), ext: "pdf",
    vendor: [JSZIP, JSPDF], unsupported: () => ({ name: "arabic.pptx", mimeType: B13_PPTX, buffer: fixturePptx([["مرحبا بالعالم"]]) }) },
  "pdf-to-word": { file: (name = "words.pdf", n = 2) => ({ name, mimeType: "application/pdf", buffer: fixturePdf("Fixture", Array.from({ length: n }, (_, i) => `line ${i + 1}`)) }),
    ext: "docx", vendor: [PDFJS, PDFJS_WORKER, "/assets/vendor/docx/9.7.1/index.iife.js"], worker: PDFJS_WORKER },
};
const b13Load = async (page, file) => {
  await page.setInputFiles("#fileInput", file);
  await page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 30000 });
  return page.evaluate(B13_STATE);
};
const DOC_CONVERTER_CASES = Object.entries(B13_TOOLS).map(([slug, tool]) => ({
  name: `Frame batch 13 converter (${slug})`,
  page: `/${slug}/`,
  vendor: tool.vendor,
  ...(tool.worker ? { worker: tool.worker } : {}),
  async run(page, lang) {
    const out = [];
    const idle = await page.evaluate(B13_STATE);
    expect(idle.frame === "idle" && idle.zone && idle.note && idle.error === "" && idle.status === "", `on a fresh page: ${JSON.stringify(idle)}`);
    const icons = { upload: await page.locator('#dropzone svg[data-lucide="upload"]').count(), verb: await page.locator("#dropzone .o-v-vs").count() };
    expect(icons.upload === 1 && icons.verb === 0, `the upload zone shows ${JSON.stringify(icons)}`);
    expect(await page.locator("#startOverBtn").textContent() === FRAME_STRINGS[lang].start_over &&
      await page.locator("#startOverBtn").getAttribute("class") === "o-btn o-btn-ghost", "Start over isn't the ghost o-btn");
    expect(await page.locator("#convertBtn").getAttribute("class") === "o-btn o-btn-primary" && await page.locator("#convertBtn").getAttribute("type") === "button",
      "#convertBtn isn't a primary o-btn");
    expect(await b13NoEmoji(page), "an emoji is left in the frame outside the notes, buttons and links");
    // The note on what the conversion keeps sits above the zone, with its emoji, in both states.
    const note = await page.evaluate(() => { const n = document.querySelector(".o-frame-top .disclaimer"); return { first: n === document.querySelector(".tool").firstElementChild, text: n.textContent.trim() }; });
    expect(note.first && note.text.startsWith("ℹ️"), `the note: ${JSON.stringify(note)}`);
    expect(await page.locator("#pageCount").count() === (slug === "pdf-to-word" ? 1 : 0), "an empty page count line on a page that never writes it");
    const widths = { idle: await b13At(page), idle320: await b13At(page, 320) };
    // A file of the wrong kind on the empty tool: the message, still idle.
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    const refused = await page.evaluate(B13_STATE);
    expect(refused.frame === "idle" && refused.zone && refused.error !== "", `a text file on the empty tool: ${JSON.stringify(refused)}`);
    const file = tool.file();
    const loaded = await b13Load(page, file);
    expect(loaded.frame === "active" && !loaded.zone && loaded.note && loaded.focus === "convertBtn" && loaded.error === "" && loaded.status.includes(file.name) &&
      !/[✅📁]/u.test(loaded.status) && (slug !== "pdf-to-word" || /\b2 p(age|ágina)s/.test(loaded.count)), `once the file opens: ${JSON.stringify(loaded)}`);
    out.push(`a text file left it idle ("${refused.error}"); ${file.name} opened the frame ("${loaded.status}"${loaded.count ? `, "${loaded.count}"` : ""}, focus on Convert)`);
    widths.active = await b13At(page);
    await page.click("#convertBtn");
    await page.locator("#result a[download]").waitFor({ timeout: 60000 });
    await page.waitForFunction(() => !document.getElementById("convertBtn").disabled, null, { timeout: 10000 });
    const done = await page.evaluate(B13_STATE);
    expect(done.link === "o-btn o-btn-primary" && done.linkText.startsWith("⬇️") && done.focus === "convertBtn" && done.error === "", `after Convert: ${JSON.stringify(done)}`);
    const saved = await savedFrom(page, () => page.click("#result a[download]"));
    if (tool.ext === "pdf") {
      expect(saved.bytes.subarray(0, 5).toString() === "%PDF-" && pdfPageCount(saved.bytes) >= 1, `${saved.name} isn't a PDF`);
    } else {
      const names = zipEntries(saved.bytes).map((f) => f.name);
      expect(names.includes("word/document.xml"), `${saved.name} has no word/document.xml`);
    }
    expect(saved.name === file.name.replace(/\.\w+$/, `-orisod.${tool.ext}`), `the download is ${saved.name}`);
    if (slug === "word-to-pdf") expect(done.render === 1, `the document's copy for the PDF: ${done.render}`);
    out.push(`${saved.name} saved from an o-btn link ("${done.linkText}"), focus back on Convert`);
    widths.result = await b13At(page);
    // Start over: the empty tool again, the result's address released, focus on the file picker.
    const url = await page.locator("#result a[download]").getAttribute("href");
    await b13Revokes(page);
    await page.click("#startOverBtn");
    const after = await page.evaluate(B13_STATE);
    const revoked = await page.evaluate((u) => window.__b13Revoked.includes(u), url);
    expect(after.frame === "idle" && after.zone && after.status === "" && after.result === 0 && after.error === "" && after.progress === "" &&
      after.focus === "fileInput" && after.warn.display === "none" && after.warn.text === "" && !after.convert.disabled && revoked &&
      (slug !== "word-to-pdf" || after.render === 0) && (slug !== "pdf-to-word" || after.count === ""), `after Start over: ${JSON.stringify(after)}, released ${revoked}`);
    widths.after = await b13At(page);
    out.push("Start over emptied the tool, released the result's address and put focus on the file picker");
    // A conversion still going when Start over is clicked writes nothing and leaves Convert enabled.
    await b13Load(page, file);
    await b13Slow(page);
    await page.click("#convertBtn");
    await page.click("#startOverBtn");
    await page.waitForTimeout(1500);
    await b13Fast(page);
    const late = await page.evaluate(B13_STATE);
    expect(late.frame === "idle" && late.result === 0 && late.progress === "" && late.error === "" && !late.convert.disabled, `a run under way after Start over: ${JSON.stringify(late)}`);
    out.push("a conversion under way when Start over was clicked wrote nothing");
    // A text file after a good one clears it and shows the message.
    await b13Load(page, file);
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    await page.waitForFunction(() => document.getElementById("errorMsg").textContent !== "", null, { timeout: 10000 });
    const second = await page.evaluate(B13_STATE);
    expect(second.frame === "idle" && second.status === "" && second.result === 0, `a text file after a good one: ${JSON.stringify(second)}`);
    out.push("a text file after a good one cleared it");
    if (tool.unsupported) {
      // The scan for characters the PDF can't show, still going when a refused file comes, writes no note.
      await b13Slow(page);
      await page.setInputFiles("#fileInput", tool.unsupported());
      await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
      await page.waitForTimeout(1500);
      await b13Fast(page);
      const scan = await page.evaluate(B13_STATE);
      expect(scan.frame === "idle" && scan.warn.display === "none" && scan.warn.text === "", `a scan after a refused file: ${JSON.stringify(scan)}`);
      // The same file left open: its note shows, with its emoji.
      await b13Load(page, tool.unsupported());
      await page.waitForFunction(() => document.getElementById("warnNote").style.display === "block", null, { timeout: 15000 });
      const warned = await page.evaluate(B13_STATE);
      expect(warned.warn.text.startsWith("⚠️"), `the unsupported-characters note: ${JSON.stringify(warned.warn)}`);
      out.push("a scan still going when a refused file came wrote no note; left open, the note shows with its ⚠️");
    }
    if (slug === "pdf-to-word") {
      // A PDF chosen while the first is still loading wins: nothing of the first is left.
      await page.setInputFiles("#fileInput", tool.file("long.pdf", 12));
      const last = await b13Load(page, tool.file("short.pdf", 2));
      await page.waitForTimeout(500);
      const settled = await page.evaluate(B13_STATE);
      expect(last.status.includes("short.pdf") && settled.status === last.status && /\b2 p(age|ágina)s/.test(settled.count), `a second PDF during the first one's load: ${JSON.stringify(settled)}`);
      out.push(`a second PDF chosen during the first one's load replaced it ("${settled.status}", "${settled.count}")`);
    }
    expect(Object.values(widths).every((w) => w === 0), `sideways scroll: ${JSON.stringify(widths)}`);
    out.push("0 px sideways at 390 px (and 320 px idle)");
    return out.join("; ") + "; " + mustFail("the frame left active after Start over", () => expect({ ...after, frame: "active" }.frame === "idle", "x")) +
      "; " + mustFail("a result left after Start over", () => expect({ ...after, result: 2 }.result === 0, "x"));
  },
}));
// HTML to PDF works without a file (the Hash pattern): the frame stays idle, the zone only fills the box, Clear empties it.
const HTML_FRAME_CASES = [{
  name: "Frame batch 13 HTML to PDF (html-to-pdf)",
  page: "/html-to-pdf/",
  vendor: ["/assets/vendor/html2canvas/1.4.1/html2canvas.min.js", JSPDF],
  async run(page, lang) {
    const out = [];
    const es = lang === "es";
    const idle = await page.evaluate(B13_STATE);
    expect(idle.frame === "idle" && idle.zone && idle.error === "" && idle.result === 0, `on a fresh page: ${JSON.stringify(idle)}`);
    const zoneLabel = idle.zoneText;
    expect(await page.locator('#dropzone svg[data-lucide="upload"]').count() === 1, "no idle upload icon in the zone");
    expect(await page.locator("#convertBtn").getAttribute("class") === "o-btn o-btn-primary" && await page.locator("#convertBtn").getAttribute("type") === "button",
      "#convertBtn isn't a primary o-btn");
    const clear = await page.evaluate(() => { const b = document.getElementById("clearBtn"); return { cls: b.className, type: b.type, text: b.textContent, icon: !!b.querySelector('svg[data-lucide="trash-2"]') }; });
    expect(clear.cls === "o-btn o-btn-secondary" && clear.type === "button" && clear.text === (es ? "Borrar" : "Clear") && clear.icon, `the Clear button: ${JSON.stringify(clear)}`);
    expect(await b13NoEmoji(page), "an emoji is left in the frame outside the notes, buttons and links");
    // The sample is written with entities in the page: one H1 in <main>, and the box holds the markup as before.
    const sample = await page.evaluate(() => ({ h1: document.querySelectorAll("main h1").length, value: document.getElementById("htmlInput").value }));
    expect(sample.h1 === 1 && sample.value.startsWith('<h1 style="color:#2563eb;">') && sample.value.endsWith("</ul>") && !sample.value.includes("&lt;"),
      `the sample: ${JSON.stringify(sample)}`);
    const widths = { idle: await b13At(page), idle320: await b13At(page, 320) };
    // The sample converts as it is.
    await page.waitForFunction(() => !!document.getElementById("previewFrame").contentDocument.querySelector("h1"), null, { timeout: 10000 });
    await page.click("#convertBtn");
    await page.locator("#result a[download]").waitFor({ timeout: 60000 });
    await page.waitForFunction(() => !document.getElementById("convertBtn").disabled, null, { timeout: 10000 });
    const done = await page.evaluate(B13_STATE);
    expect(done.frame === "idle" && done.zone && done.link === "o-btn o-btn-primary" && done.file === "html-orisod.pdf" && done.focus === "convertBtn", `after Convert: ${JSON.stringify(done)}`);
    const saved = await savedFrom(page, () => page.click("#result a[download]"));
    expect(saved.bytes.subarray(0, 5).toString() === "%PDF-" && pdfPageCount(saved.bytes) === 1, `${saved.name} isn't a one-page PDF`);
    out.push(`the sample (one <h1> in the page) converted to ${saved.name}, focus back on Convert`);
    widths.result = await b13At(page);
    // A file fills the box; the zone stays, saying so without an emoji.
    await page.setInputFiles("#fileInput", { name: "page.html", mimeType: "text/html", buffer: Buffer.from("<p>From a file</p>") });
    await page.waitForFunction(() => document.getElementById("htmlInput").value === "<p>From a file</p>", null, { timeout: 10000 });
    const filled = await page.evaluate(B13_STATE);
    expect(filled.frame === "idle" && filled.zone && filled.zoneText === (es ? "page.html cargado" : "page.html loaded"), `after a file: ${JSON.stringify(filled)}`);
    // A refused file changes nothing but the message, and the same file can be chosen again.
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    const refused = await page.evaluate(() => ({ error: document.getElementById("errorMsg").textContent, value: document.getElementById("htmlInput").value, input: document.getElementById("fileInput").value }));
    expect(refused.error !== "" && refused.value === "<p>From a file</p>" && refused.input === "", `a refused file: ${JSON.stringify(refused)}`);
    out.push(`a file filled the box ("${filled.zoneText}"); a text file only showed "${refused.error}"`);
    // Clear: an empty box and preview, no file name, result or message, the page size and orientation kept, focus in the box.
    await page.selectOption("#sizeSelect", "letter");
    await page.selectOption("#orientationSelect", "landscape");
    const url = await page.locator("#result a[download]").getAttribute("href");
    await b13Revokes(page);
    await page.click("#clearBtn");
    await page.waitForTimeout(200);
    const cleared = await page.evaluate(() => ({ value: document.getElementById("htmlInput").value, input: document.getElementById("fileInput").value,
      preview: document.getElementById("previewFrame").contentDocument.body ? document.getElementById("previewFrame").contentDocument.body.innerHTML : "",
      size: document.getElementById("sizeSelect").value, orientation: document.getElementById("orientationSelect").value }));
    const after = await page.evaluate(B13_STATE);
    const revoked = await page.evaluate((u) => window.__b13Revoked.includes(u), url);
    expect(cleared.value === "" && cleared.input === "" && cleared.preview === "" && cleared.size === "letter" && cleared.orientation === "landscape" &&
      after.result === 0 && after.error === "" && after.progress === "" && after.zoneText === zoneLabel && after.focus === "htmlInput" && revoked,
      `after Clear: ${JSON.stringify({ ...cleared, ...after })}, released ${revoked}`);
    out.push("Clear emptied the box, preview, file name, result and message, kept Letter and Landscape, released the address and put focus in the box");
    // A file read that ends after Clear writes nothing.
    await page.evaluate(() => {
      const read = FileReader.prototype.readAsText;
      FileReader.prototype.readAsText = function (f) { setTimeout(() => read.call(this, f), 600); };
    });
    await page.setInputFiles("#fileInput", { name: "late.html", mimeType: "text/html", buffer: Buffer.from("<p>Late</p>") });
    await page.click("#clearBtn");
    await page.waitForTimeout(1200);
    const lateRead = await page.evaluate(B13_STATE);
    const lateValue = await page.inputValue("#htmlInput");
    expect(lateValue === "" && lateRead.zoneText === zoneLabel, `a file read after Clear: ${lateValue} / ${lateRead.zoneText}`);
    // A conversion still going when Clear is clicked writes nothing; Convert gets its label back.
    await page.fill("#htmlInput", "<p>Slow</p>");
    await page.waitForTimeout(600);
    await page.evaluate(() => {
      const draw = window.html2canvas;
      window.html2canvas = (...a) => new Promise((r) => setTimeout(r, 600)).then(() => draw(...a));
    });
    await page.click("#convertBtn");
    await page.click("#clearBtn");
    await page.waitForTimeout(1500);
    const late = await page.evaluate(B13_STATE);
    expect(late.result === 0 && late.progress === "" && !late.convert.disabled && late.convert.label === (es ? "Convertir a PDF" : "Convert to PDF"), `a run under way after Clear: ${JSON.stringify(late)}`);
    out.push("a file read and a conversion still going when Clear was clicked wrote nothing");
    widths.after = await b13At(page);
    expect(Object.values(widths).every((w) => w === 0), `sideways scroll: ${JSON.stringify(widths)}`);
    out.push("0 px sideways at 390 px (and 320 px idle)");
    return out.join("; ") + "; " + mustFail("a result left after Clear", () => expect({ ...after, result: 1 }.result === 0, "x"));
  },
}];
// Frame batch 14: Alternate & Mix Pages and Compare PDFs, the first tools with two upload zones (see .claude/docs/frame.md,
// "Two upload zones, Batch 14"). Neither has a verb: each zone shows the idle upload icon.
const B14_STATE = () => {
  const $ = (id) => document.getElementById(id), d = document.documentElement;
  const shown = (el) => !!el && el.getClientRects().length > 0;
  const a = document.activeElement;
  const link = $("result") ? $("result").querySelector("a[download]") : null;
  const main = $("interleaveBtn") || $("compareBtn");
  const opt = $("reverseCheckbox") || $("ignoreWsCheckbox");
  return {
    frame: $("toolFrame").dataset.state, zoneA: shown($("dropzoneA")), zoneB: shown($("dropzoneB")),
    textA: $("dropzoneTextA").textContent.trim(), textB: $("dropzoneTextB").textContent.trim(),
    inputA: $("fileInputA").value, inputB: $("fileInputB").value,
    error: $("errorMsg").textContent, status: $("fileStatus").textContent, statusHtml: $("fileStatus").innerHTML,
    result: $("result") ? $("result").children.length : null, link: link ? link.className : null, linkText: link ? link.textContent : null,
    rows: $("orderLines") ? $("orderLines").children.length : null, diff: $("diffOutput") ? $("diffOutput").style.display : null,
    diffRows: $("diffLines") ? $("diffLines").children.length : null, summary: $("diffSummary") ? $("diffSummary").textContent : null,
    warn: { display: $("warnNote").style.display, text: $("warnNote").textContent },
    progress: $("progressMsg").textContent, main: { disabled: main.disabled, label: main.textContent }, opt: opt.checked,
    focus: a ? a.id || a.tagName : null, overflow: d.scrollWidth - d.clientWidth,
  };
};
const b14At = async (page, width = 390) => {
  const size = page.viewportSize();
  await page.setViewportSize({ width, height: 844 });
  await page.waitForTimeout(150);
  const o = (await page.evaluate(B14_STATE)).overflow;
  await page.setViewportSize(size);
  return o;
};
// Where the two zones start and end on a 390 x 844 phone, scrolled to the top (the second zone stacks under the first).
const b14Fold = async (page) => {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(150);
  const r = await page.evaluate(() => ["dropzoneA", "dropzoneB"].map((id) => { const b = document.getElementById(id).getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom)]; }));
  await page.setViewportSize(size);
  return r;
};
// No emoji in the frame outside the notes, buttons and links (they keep theirs; main session decision for the chain).
const b14NoEmoji = (page) => page.locator("main").evaluate((m) => {
  const top = m.querySelector(".o-frame-top").cloneNode(true);
  top.querySelectorAll(".warn-note, .note, button, a").forEach((n) => n.remove());
  return !/[✅📁🔒⚠ℹ⬇]/u.test(top.textContent);
});
// Reads of a file named "slow..." wait 1200 ms, others 100 ms; every run's reads wait when all is true.
const b14Slow = (page, all = false) => page.evaluate((every) => {
  if (!window.__b14Read) window.__b14Read = Blob.prototype.arrayBuffer;
  const read = window.__b14Read;
  Blob.prototype.arrayBuffer = function () {
    const ms = every ? 600 : this.name && this.name.startsWith("slow") ? 1200 : 100;
    return new Promise((r) => setTimeout(r, ms)).then(() => read.call(this));
  };
}, all);
const b14Fast = (page) => page.evaluate(() => { if (window.__b14Read) Blob.prototype.arrayBuffer = window.__b14Read; });
const b14Revokes = (page) => page.evaluate(() => {
  if (!window.__b14Revoke) window.__b14Revoke = URL.revokeObjectURL;
  const r = window.__b14Revoke;
  window.__b14Revoked = [];
  URL.revokeObjectURL = (u) => { window.__b14Revoked.push(u); r.call(URL, u); };
});
const b14Pdf = (name, label, lines) => ({ name, mimeType: "application/pdf", buffer: fixturePdf(label, lines) });
const b14Words = (lang) => lang === "es"
  ? { file: "Archivo", pages: (n) => `${n} página${n === 1 ? "" : "s"}` }
  : { file: "File", pages: (n) => `${n} page${n === 1 ? "" : "s"}` };
const b14WaitText = (page, id, text) => page.waitForFunction(([i, t]) => document.getElementById(i).textContent.trim() === t, [id, text], { timeout: 30000 });
const b14Active = (page) => page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 30000 });
const B14_TOOLS = {
  "alternate-mix-pages": { main: "#interleaveBtn", opt: "#reverseCheckbox", vendor: [PDFJS, PDFJS_WORKER, PDFLIB] },
  "compare-pdfs": { main: "#compareBtn", opt: "#ignoreWsCheckbox", vendor: [PDFJS, PDFJS_WORKER] },
};
const TWO_ZONE_CASES = Object.entries(B14_TOOLS).map(([slug, tool]) => ({
  name: `Frame batch 14 two zones (${slug})`,
  page: `/${slug}/`,
  vendor: tool.vendor,
  worker: PDFJS_WORKER,
  async run(page, lang) {
    const out = [];
    const w = b14Words(lang);
    const alt = slug === "alternate-mix-pages";
    const idle = await page.evaluate(B14_STATE);
    const zoneLabel = idle.textA;
    expect(idle.frame === "idle" && idle.zoneA && idle.zoneB && idle.textB === zoneLabel && idle.error === "" && idle.status === "", `on a fresh page: ${JSON.stringify(idle)}`);
    const icons = await page.evaluate(() => ["A", "B"].map((s) => ({ upload: document.querySelectorAll(`#dropzone${s} svg[data-lucide="upload"]`).length,
      verb: document.querySelectorAll(`#dropzone${s} .o-v-vs`).length, idle: document.getElementById(`dropzone${s}`).closest(".dropzone-col").classList.contains("o-when-idle"),
      named: document.getElementById(`fileInput${s}`).getAttribute("aria-labelledby"), slot: document.getElementById(`slotLabel${s}`).textContent })));
    expect(icons.every((z, i) => z.upload === 1 && z.verb === 0 && z.idle && z.named === `slotLabel${"AB"[i]} dropzoneText${"AB"[i]}` && z.slot.startsWith(`${w.file} ${"AB"[i]}`)),
      `the two zones: ${JSON.stringify(icons)}`);
    expect(await page.locator("#startOverBtn").textContent() === FRAME_STRINGS[lang].start_over &&
      await page.locator("#startOverBtn").getAttribute("class") === "o-btn o-btn-ghost", "Start over isn't the ghost o-btn");
    expect(await page.locator(tool.main).getAttribute("class") === "o-btn o-btn-primary" && await page.locator(tool.main).getAttribute("type") === "button",
      `${tool.main} isn't a primary o-btn`);
    if (!alt) {
      const dl = await page.evaluate(() => { const b = document.getElementById("downloadDiffBtn"); return { cls: b.className, type: b.type, text: b.textContent }; });
      expect(dl.cls === "o-btn o-btn-secondary" && dl.type === "button" && dl.text.startsWith("⬇️"), `Download Diff: ${JSON.stringify(dl)}`);
    }
    expect(await b14NoEmoji(page), "an emoji is left in the frame outside the notes, buttons and links");
    const fold = await b14Fold(page);
    const widths = { idle: await b14At(page), idle320: await b14At(page, 320) };
    // A text file in File A's zone on the empty tool: the message, still idle.
    await page.setInputFiles("#fileInputA", BATCH3_NOT_IMAGE);
    const refused = await page.evaluate(B14_STATE);
    expect(refused.frame === "idle" && refused.zoneA && refused.error !== "" && refused.textA === zoneLabel && refused.inputA === "", `a text file in File A: ${JSON.stringify(refused)}`);
    // One file keeps the frame idle; its zone shows it, without an emoji.
    const fileA = b14Pdf("first.pdf", "Line", ["one", "two"]);
    await page.setInputFiles("#fileInputA", fileA);
    await b14WaitText(page, "dropzoneTextA", `first.pdf (${w.pages(2)})`);
    const one = await page.evaluate(B14_STATE);
    expect(one.frame === "idle" && one.zoneA && one.zoneB && one.error === "" && one.textB === zoneLabel && one.status === "", `one file open: ${JSON.stringify(one)}`);
    // A text file in File B's zone clears only File B's zone: File A stays open (owner decision, Batch 14).
    await page.setInputFiles("#fileInputB", BATCH3_NOT_IMAGE);
    const refusedB = await page.evaluate(B14_STATE);
    expect(refusedB.frame === "idle" && refusedB.error !== "" && refusedB.textA === one.textA && refusedB.textB === zoneLabel && refusedB.inputB === "",
      `a text file in File B with File A open: ${JSON.stringify(refusedB)}`);
    out.push(`a text file left it idle ("${refused.error}"); first.pdf alone kept it idle ("${one.textA}"); a text file in File B kept File A`);
    // Both files open the frame: the status names both, one line each; focus on the setting.
    const fileB = b14Pdf("second.pdf", "Line", ["one", "three", "four"]);
    await page.setInputFiles("#fileInputB", fileB);
    await b14Active(page);
    const both = await page.evaluate(B14_STATE);
    const lineA = `${w.file} A: first.pdf (${w.pages(2)})`, lineB = `${w.file} B: second.pdf (${w.pages(3)})`;
    expect(both.frame === "active" && !both.zoneA && !both.zoneB && both.status === lineA + lineB && both.statusHtml.includes("<br>") &&
      both.focus === tool.opt.slice(1) && both.error === "" && !/[✅📁]/u.test(both.status), `both files open: ${JSON.stringify(both)}`);
    if (alt) expect(both.rows === 5 && both.warn.display === "block" && both.warn.text.startsWith("⚠️"), `the order preview: ${JSON.stringify(both)}`);
    out.push(`both opened the frame ("${lineA}" / "${lineB}", focus on ${tool.opt})`);
    widths.active = await b14At(page);
    // The main action and its result.
    await page.click(tool.main);
    let saved;
    if (alt) {
      await page.locator("#result a[download]").waitFor({ timeout: 60000 });
      await page.waitForFunction(() => !document.getElementById("interleaveBtn").disabled, null, { timeout: 10000 });
      const done = await page.evaluate(B14_STATE);
      expect(done.link === "o-btn o-btn-primary" && done.focus === "interleaveBtn" && done.error === "", `after Interleave: ${JSON.stringify(done)}`);
      saved = await savedFrom(page, () => page.click("#result a[download]"));
      expect(saved.bytes.subarray(0, 5).toString() === "%PDF-" && pdfPageCount(saved.bytes) === 5, `${saved.name} hasn't 5 pages`);
      out.push(`${saved.name} (5 pages) saved from an o-btn link ("${done.linkText}"), focus back on Interleave`);
      // A changed order drops the result made with the old one, and releases its address.
      const url = await page.locator("#result a[download]").getAttribute("href");
      await b14Revokes(page);
      await page.check("#reverseCheckbox");
      const changed = await page.evaluate(B14_STATE);
      const gone = await page.evaluate((u) => window.__b14Revoked.includes(u), url);
      expect(changed.result === 0 && changed.rows === 5 && gone, `after reversing File B: ${JSON.stringify(changed)}, released ${gone}`);
      out.push("reversing File B dropped the result and released its address");
      await page.click(tool.main);
      await page.locator("#result a[download]").waitFor({ timeout: 60000 });
    } else {
      await page.waitForFunction(() => document.getElementById("diffOutput").style.display === "block", null, { timeout: 60000 });
      const done = await page.evaluate(B14_STATE);
      expect(done.diffRows > 0 && done.focus === "compareBtn" && done.error === "" && done.summary.includes("+"), `after Compare: ${JSON.stringify(done)}`);
      await b14Revokes(page);
      saved = await savedFrom(page, () => page.click("#downloadDiffBtn"));
      const lines = saved.bytes.toString("utf-8").split("\n");
      expect(lines.includes("  Line one") && lines.includes("- Line two") && lines.includes("+ Line three"), `the diff file:\n${lines.join("\n")}`);
      await page.waitForTimeout(10500);
      const released = await page.evaluate(() => window.__b14Revoked.length);
      expect(released === 1, `the diff file's address released ${released} times 10 s after the download`);
      out.push(`${saved.name} saved ("${done.summary}"), its address released after 10 s, focus back on Compare`);
      // The setting re-runs the comparison.
      await page.check("#ignoreWsCheckbox");
      await page.waitForFunction(() => document.getElementById("diffOutput").style.display === "block" && !document.getElementById("compareBtn").disabled, null, { timeout: 30000 });
    }
    widths.result = await b14At(page);
    // Start over: both zones empty, the setting back, no result, focus on File A's picker.
    const url = alt ? await page.locator("#result a[download]").getAttribute("href") : null;
    await b14Revokes(page);
    await page.click("#startOverBtn");
    const after = await page.evaluate(B14_STATE);
    const revoked = alt ? await page.evaluate((u) => window.__b14Revoked.includes(u), url) : true;
    expect(after.frame === "idle" && after.zoneA && after.zoneB && after.textA === zoneLabel && after.textB === zoneLabel && after.inputA === "" && after.inputB === "" &&
      after.status === "" && after.error === "" && after.progress === "" && !after.opt && after.focus === "fileInputA" && after.warn.display === "none" && after.warn.text === "" &&
      !after.main.disabled && revoked && (alt ? after.result === 0 && after.rows === 0 : after.diff === "none" && after.diffRows === 0 && after.summary === ""),
      `after Start over: ${JSON.stringify(after)}, released ${revoked}`);
    widths.after = await b14At(page);
    out.push("Start over emptied both zones, the setting and the result, and put focus on File A's picker");
    // The same files open again; a run under way when Start over is clicked writes nothing.
    await page.setInputFiles("#fileInputA", fileA);
    await page.setInputFiles("#fileInputB", fileB);
    await b14Active(page);
    await b14Slow(page, true);
    await page.click(tool.main);
    await page.click("#startOverBtn");
    await page.waitForTimeout(2500);
    await b14Fast(page);
    const late = await page.evaluate(B14_STATE);
    expect(late.frame === "idle" && late.progress === "" && late.error === "" && !late.main.disabled && late.main.label === both.main.label &&
      (alt ? late.result === 0 : late.diff === "none" && late.diffRows === 0), `a run under way after Start over: ${JSON.stringify(late)}`);
    out.push("a run under way when Start over was clicked wrote nothing");
    // A PDF read that ends after another was chosen in the same zone is dropped.
    await b14Slow(page);
    await page.setInputFiles("#fileInputA", b14Pdf("slow.pdf", "Line", ["one", "two", "three", "four"]));
    await page.setInputFiles("#fileInputA", fileA);
    await page.waitForTimeout(1800);
    await b14Fast(page);
    const raced = await page.evaluate(B14_STATE);
    expect(raced.textA === `first.pdf (${w.pages(2)})` && raced.frame === "idle", `a second PDF in File A during the first one's read: ${JSON.stringify(raced)}`);
    out.push("a second PDF in File A's zone during the first one's read replaced it");
    // A text file in one zone after both were open closes the frame and clears only that zone.
    await page.setInputFiles("#fileInputB", fileB);
    await b14Active(page);
    await page.setInputFiles("#fileInputB", BATCH3_NOT_IMAGE);
    const reopened = await page.evaluate(B14_STATE);
    expect(reopened.frame === "idle" && reopened.textA === `first.pdf (${w.pages(2)})` && reopened.textB === zoneLabel && reopened.status === "" && reopened.error !== "",
      `a text file in File B with both open: ${JSON.stringify(reopened)}`);
    out.push("a text file in File B with both open closed the frame and kept File A");
    expect(Object.values(widths).every((x) => x === 0), `sideways scroll: ${JSON.stringify(widths)}`);
    expect(fold[0][0] < 844, `File A's zone starts below the fold on a 390 x 844 phone: ${JSON.stringify(fold)}`);
    out.push(`0 px sideways at 390 px (and 320 px idle); at 390 x 844 File A's zone spans ${fold[0][0]}-${fold[0][1]} px, File B's ${fold[1][0]}-${fold[1][1]} px`);
    return out.join("; ") + "; " + mustFail("the frame left active after Start over", () => expect({ ...after, frame: "active" }.frame === "idle", "x")) +
      "; " + mustFail("File A kept after a text file in File B", () => expect({ ...reopened, textA: zoneLabel }.textA !== zoneLabel, "x")) +
      "; " + mustFail("one file opening the frame", () => expect({ ...one, frame: "active" }.frame === "idle", "x"));
  },
}));

// Frame batch 15: PDF Editor, Fill PDF Forms and OCR PDF in the frame (see .claude/docs/frame.md, "Edit, fill and OCR,
// Batch 15"). None has a verb, so each zone shows the idle upload icon.
const B15_STATE = () => {
  const $ = (id) => document.getElementById(id), d = document.documentElement;
  const shown = (el) => !!el && el.getClientRects().length > 0;
  const a = document.activeElement;
  const links = $("result") ? [...$("result").querySelectorAll("a[download]")] : [];
  const main = $("downloadBtn") || $("ocrBtn");
  return {
    frame: $("toolFrame").dataset.state, zone: shown($("dropzone")), error: $("errorMsg").textContent,
    status: $("fileStatus").textContent, count: $("pageCount").textContent,
    result: $("result").children.length, links: links.map((l) => l.className), files: links.map((l) => l.getAttribute("download")),
    stat: $("result").querySelector(".result-stat") ? $("result").querySelector(".result-stat").textContent : null,
    progress: $("progressMsg").textContent, main: main.disabled, mainLabel: main.textContent,
    workspace: $("editorWorkspace") ? shown($("editorWorkspace")) : $("formWorkspace") ? shown($("formWorkspace")) : null,
    disclaimer: $("disclaimer") ? (shown($("disclaimer")) ? $("disclaimer").textContent : "") : null,
    pages: document.querySelectorAll("#pagesContainer canvas").length,
    focus: a ? a.id || (a.dataset && a.dataset.mode ? "mode:" + a.dataset.mode : a.getAttribute("aria-label") ? "field:" + a.getAttribute("aria-label") : a.tagName) : null,
    overflow: d.scrollWidth - d.clientWidth,
  };
};
const b15At = async (page, width = 390) => {
  const size = page.viewportSize();
  await page.setViewportSize({ width, height: 844 });
  await page.waitForTimeout(150);
  const o = (await page.evaluate(B15_STATE)).overflow;
  await page.setViewportSize(size);
  return o;
};
const B15_PDF = (name = "doc.pdf", n = 3) => ({ name, mimeType: "application/pdf", buffer: fixturePdf("Fixture", Array.from({ length: n }, (_, i) => `page ${i + 1}`)) });
// Made with the page's own pdf-lib: a form with a text field, a checkbox, a dropdown and two radio buttons; a page with
// no text at all (a scan stands in).
const b15Form = async (page, name = "form.pdf") => ({ name, mimeType: "application/pdf", buffer: Buffer.from(await page.evaluate(async () => {
  const doc = await PDFLib.PDFDocument.create();
  const p = doc.addPage([612, 792]);
  const form = doc.getForm();
  form.createTextField("full_name").addToPage(p, { x: 72, y: 680, width: 220, height: 24 });
  form.createCheckBox("agree").addToPage(p, { x: 72, y: 630, width: 18, height: 18 });
  const dd = form.createDropdown("color");
  dd.addOptions(["Red", "Blue"]);
  dd.addToPage(p, { x: 72, y: 580, width: 120, height: 22 });
  const rg = form.createRadioGroup("size");
  rg.addOptionToPage("S", p, { x: 72, y: 530, width: 16, height: 16 });
  rg.addOptionToPage("M", p, { x: 100, y: 530, width: 16, height: 16 });
  return doc.saveAsBase64();
}), "base64") });
const b15Blank = async (page) => ({ name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.from(await page.evaluate(async () => {
  const doc = await PDFLib.PDFDocument.create();
  doc.addPage([300, 200]);
  return doc.saveAsBase64();
}), "base64") });
const b15Load = async (page, file, done) => {
  await page.setInputFiles("#fileInput", file);
  await page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 30000 });
  // The editor and the form show once their pages are drawn ("Processing..." until then).
  if (done) await page.waitForFunction(done, null, { timeout: 30000 });
  return page.evaluate(B15_STATE);
};
const B15_BUILT = { "pdf-editor": () => !document.getElementById("editorWorkspace").hidden,
  "fill-pdf-forms": () => !document.getElementById("formWorkspace").hidden || document.getElementById("disclaimer").style.display === "block",
  "ocr-pdf": null };
// Watches URL.revokeObjectURL, and the OCR engines made and stopped.
const b15Spy = (page) => page.evaluate(() => {
  const r = URL.revokeObjectURL;
  window.__b15Revoked = [];
  URL.revokeObjectURL = (u) => { window.__b15Revoked.push(u); r.call(URL, u); };
  if (window.Tesseract && !window.__b15Made) {
    window.__b15Made = 0; window.__b15Stopped = 0;
    const make = Tesseract.createWorker;
    window.__b15Asked = 0;
    Tesseract.createWorker = async (...args) => {
      window.__b15Asked++;
      const w = await make(...args);
      // Held back on request, so the engine arrives after Start over.
      if (window.__b15Hold) await new Promise((r) => setTimeout(r, 1500));
      window.__b15Made++;
      const stop = w.terminate.bind(w);
      w.terminate = () => { window.__b15Stopped++; return stop(); };
      return w;
    };
  }
});
// The PDF Editor: a text box placed by a click on page 1, typed and closed with Enter; a highlight from page 1's text.
const b15TextBox = async (page, text) => {
  await page.locator(".editor-page-wrap").first().click({ position: { x: 60, y: 60 } });
  await page.locator(".textbox-input").fill(text);
  await page.locator(".textbox-input").press("Enter");
};
const b15Highlight = (page) => page.evaluate(() => {
  const span = [...document.querySelectorAll(".pdf-text-layer span")].find((s) => s.textContent.trim());
  const r = document.createRange();
  r.selectNodeContents(span);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
  span.closest(".editor-page-wrap").dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
});
const B15_TOOLS = {
  "pdf-editor": { main: "downloadBtn", focus: "mode:text", vendor: [PDFJS, PDFJS_WORKER, PDFLIB] },
  "fill-pdf-forms": { main: "downloadBtn", focus: "field:full_name", vendor: [PDFJS, PDFJS_WORKER, PDFLIB] },
  "ocr-pdf": { main: "ocrBtn", focus: "ocrBtn", vendor: (lang) => [PDFJS, PDFJS_WORKER, PDFLIB, ...TESSERACT_VENDOR(lang)] },
};
const PDF_EDIT_CASES = Object.entries(B15_TOOLS).map(([slug, tool]) => ({
  name: `Frame batch 15 PDF tool (${slug})`,
  page: `/${slug}/`,
  vendor: tool.vendor,
  ...(slug === "ocr-pdf" ? { vendorOneOf: TESSERACT_CORES, blobWorker: true } : {}),
  async run(page, lang) {
    const out = [];
    const built = B15_BUILT[slug];
    const main = "#" + tool.main;
    const idle = await page.evaluate(B15_STATE);
    expect(idle.frame === "idle" && idle.zone && idle.error === "" && idle.status === "", `on a fresh page: ${JSON.stringify(idle)}`);
    const icons = { upload: await page.locator('#dropzone svg[data-lucide="upload"]').count(), verb: await page.locator("#dropzone .o-v-vs").count() };
    expect(icons.upload === 1 && icons.verb === 0, `the upload zone shows ${JSON.stringify(icons)}`);
    expect(await page.locator("#startOverBtn").textContent() === FRAME_STRINGS[lang].start_over &&
      await page.locator("#startOverBtn").getAttribute("class") === "o-btn o-btn-ghost", "Start over isn't the ghost o-btn");
    expect(await page.locator(main).getAttribute("class") === "o-btn o-btn-primary" && await page.locator(main).getAttribute("type") === "button",
      `${main} isn't a primary o-btn`);
    // The zone's folder and the loaded line's check go, and the trust strip's lock is an icon; every other emoji stays
    // (the mode buttons, OCR's note, the script's notes and links).
    expect(await page.locator("main").evaluate((m) => !/[✅📁🔒]/u.test(m.querySelector(".o-frame-top").textContent)), "an emoji is left in the frame");
    const widths = { idle: await b15At(page), idle320: await b15At(page, 320) };
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    const refused = await page.evaluate(B15_STATE);
    expect(refused.frame === "idle" && refused.zone && refused.error !== "", `a text file on the empty tool: ${JSON.stringify(refused)}`);
    const file = slug === "fill-pdf-forms" ? await b15Form(page) : B15_PDF();
    const loaded = await b15Load(page, file, built);
    expect(loaded.frame === "active" && !loaded.zone && loaded.focus === tool.focus && loaded.error === "" && loaded.status.includes(file.name) &&
      !/[✅📁]/u.test(loaded.status) && /\b(1|3) p(age|ágina)s?\b/.test(loaded.count) && !loaded.main && loaded.progress === "",
      `once the PDF opens: ${JSON.stringify(loaded)}`);
    out.push(`a text file left it idle ("${refused.error}"); the PDF opened the frame ("${loaded.status}", "${loaded.count}", focus on ${loaded.focus})`);
    widths.active = await b15At(page);
    let change, more = "";
    if (slug === "pdf-editor") {
      expect(loaded.workspace && loaded.pages === 3, `the editor: ${JSON.stringify(loaded)}`);
      const pressed = () => page.evaluate(() => [...document.querySelectorAll(".mode-btn")].map((b) => b.dataset.mode + ":" + b.getAttribute("aria-pressed") + (b.classList.contains("active") ? "+" : "")).join());
      expect(await pressed() === "text:true+,highlight:false,underline:false,strikethrough:false", `mode buttons: ${await pressed()}`);
      const emoji = await page.locator(".mode-btn").allTextContents();
      expect(emoji.every((t) => /^\S+\uFE0F? /u.test(t) && /\p{Extended_Pictographic}/u.test(t)), `the mode buttons lost their emoji: ${emoji}`);
      await page.click('.mode-btn[data-mode="highlight"]');
      expect(await pressed() === "text:false,highlight:true+,underline:false,strikethrough:false", `after Highlight: ${await pressed()}`);
      await b15Highlight(page);
      await page.click('.mode-btn[data-mode="text"]');
      await b15TextBox(page, "Hello");
      const rows = await page.locator(".annotation-item").count();
      expect(rows === 2 && await page.locator(".hl-mark").count() > 0 && await page.textContent("#annCount") === "2", `two changes: ${rows} rows`);
      // Clear all keeps the PDF and moves focus to Text Box (its own button hides).
      await page.click("#clearAllBtn");
      const cleared = await page.evaluate(() => ({ rows: document.querySelectorAll(".annotation-item").length, focus: document.activeElement.dataset.mode, type: document.getElementById("clearAllBtn").type }));
      expect(cleared.rows === 0 && cleared.focus === "text" && cleared.type === "button", `Clear all: ${JSON.stringify(cleared)}`);
      await b15TextBox(page, "Hello");
      await b15TextBox(page, "World");
      out.push("Highlight pressed alone (aria-pressed with .active), a highlight and a text box listed, Clear all emptied the list with focus on Text Box");
      change = async () => {
        // Deleting a row moves focus to the next row's Delete button, then (none left) to Text Box.
        await page.locator(".annotation-item button").first().click();
        const f1 = await page.evaluate(() => document.activeElement.closest(".annotation-item") ? "delete" : document.activeElement.dataset.mode);
        await page.locator(".annotation-item button").first().click();
        const f2 = await page.evaluate(() => document.activeElement.dataset.mode);
        expect(f1 === "delete" && f2 === "text", `focus after Delete: ${f1}, then ${f2}`);
      };
    } else if (slug === "fill-pdf-forms") {
      const names = await page.evaluate(() => [...document.querySelectorAll("#pagesContainer input, #pagesContainer select, #pagesContainer textarea")].map((c) => c.getAttribute("aria-label")));
      expect(JSON.stringify(names) === JSON.stringify(["full_name", "agree", "color", "size S", "size M"]), `the fields' names: ${JSON.stringify(names)}`);
      await page.fill('[aria-label="full_name"]', "Ada");
      await page.check('[aria-label="agree"]');
      out.push(`each field is named by the PDF's field name (${names.join(", ")})`);
      change = () => page.fill('[aria-label="full_name"]', "Grace");
    } else {
      await b15Spy(page);
    }
    await page.click(main);
    await page.locator("#result a[download]").first().waitFor({ timeout: slug === "ocr-pdf" ? 120000 : 60000 });
    const done = await page.evaluate(B15_STATE);
    const wantLinks = slug === "ocr-pdf" ? ["o-btn o-btn-primary", "o-btn o-btn-secondary"] : ["o-btn o-btn-primary"];
    expect(JSON.stringify(done.links) === JSON.stringify(wantLinks) && done.focus === tool.main && !done.main, `after the run: ${JSON.stringify(done)}`);
    const pdf = await savedFrom(page, () => page.locator("#result a[download]").first().click());
    expect(pdf.bytes.subarray(0, 5).toString() === "%PDF-", `${pdf.name} isn't a PDF`);
    const pages = pdfPageCount(pdf.bytes);
    expect(pages === (slug === "fill-pdf-forms" ? 1 : 3), `${pdf.name} has ${pages} pages`);
    if (slug === "pdf-editor") expect(/^2 /.test(done.stat), `the result line: ${done.stat}`);
    if (slug === "fill-pdf-forms") {
      // Flattened: no fields are left in the saved copy.
      const left = await page.evaluate(async (b64) => (await PDFLib.PDFDocument.load(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))).getForm().getFields().length, pdf.bytes.toString("base64"));
      expect(left === 0, `${pdf.name} still has ${left} fields`);
    }
    if (slug === "ocr-pdf") {
      expect(done.links.length === 2 && (await page.locator("#result a[download]").allTextContents()).every((t) => t.startsWith("⬇️ ")), "the two links lost their ⬇️");
      more = `, its .txt link the secondary o-btn, both keeping their ⬇️`;
    }
    out.push(`${pdf.name} (${pages} page${pages === 1 ? "" : "s"}) saved from an o-btn link${more}, focus back on the button`);
    widths.result = await b15At(page);
    const urls = await page.locator("#result a[download]").evaluateAll((ls) => ls.map((l) => l.href));
    if (slug !== "ocr-pdf") await b15Spy(page);
    if (change) {
      await change();
      const changed = await page.evaluate(B15_STATE);
      const revoked = await page.evaluate((u) => u.every((x) => window.__b15Revoked.includes(x)), urls);
      expect(changed.result === 0 && changed.progress === "" && revoked, `a change left the result: ${JSON.stringify(changed)}, released ${revoked}`);
      out.push(slug === "pdf-editor" ? "deleting a change dropped the result and released its address, focus on the next Delete, then Text Box"
        : "a changed answer dropped the result and released its address");
    }
    // Start over: the empty tool again, focus on the file picker.
    await page.click("#startOverBtn");
    const after = await page.evaluate(B15_STATE);
    const label = await page.evaluate((m) => document.querySelector(m).textContent, main);
    const released = await page.evaluate((u) => u.every((x) => window.__b15Revoked.includes(x)), urls);
    expect(after.frame === "idle" && after.zone && after.status === "" && after.count === "" && after.result === 0 && after.error === "" &&
      after.progress === "" && after.focus === "fileInput" && after.pages === 0 && released && label === loaded.mainLabel,
      `after Start over: ${JSON.stringify(after)}, released ${released}, label ${label}`);
    widths.after = await b15At(page);
    out.push("Start over emptied the tool, released the result's addresses and put focus on the file picker");
    if (slug === "pdf-editor") {
      // A PDF without text: the three markup modes off and the note (its ⚠️ kept); a PDF with text after it has them back.
      const scan = await b15Load(page, await b15Blank(page), built);
      const off = await page.evaluate(() => [...document.querySelectorAll(".mode-btn:disabled")].map((b) => b.dataset.mode).join());
      expect(off === "highlight,underline,strikethrough" && scan.disclaimer.startsWith("⚠️ "), `a PDF without text: ${off}, ${JSON.stringify(scan)}`);
      // A text box still open when another PDF is chosen adds nothing to the new one.
      await page.locator(".editor-page-wrap").first().click({ position: { x: 40, y: 40 } });
      await page.locator(".textbox-input").fill("Left open");
      const next = await b15Load(page, B15_PDF("next.pdf", 2), built);
      const offAfter = await page.locator(".mode-btn:disabled").count();
      expect(offAfter === 0 && next.disclaimer === "" && await page.textContent("#annCount") === "0" && next.pages === 2, `the next PDF: ${offAfter} modes off, ${JSON.stringify(next)}`);
      out.push("a PDF without text turned the three markup modes off with its note; the next PDF had them back, and a text box left open added nothing to it");
    }
    if (slug === "fill-pdf-forms") {
      // A PDF without fields keeps the frame open on the note (its ⚠️ kept), Flatten disabled, focus on Start over.
      const none = await b15Load(page, B15_PDF(), built);
      expect(none.frame === "active" && none.disclaimer.startsWith("⚠️ ") && none.main && none.focus === "startOverBtn" && !none.workspace && none.progress === "",
        `a PDF without fields: ${JSON.stringify(none)}`);
      out.push(`a PDF without fields kept the frame open on its note ("${none.disclaimer.slice(0, 40)}..."), Flatten disabled, focus on Start over`);
    }
    // A run that finishes after Start over writes nothing (OCR: its engine stopped).
    await b15Load(page, file, built);
    if (slug === "pdf-editor") await b15TextBox(page, "Late");
    await page.click(main);
    if (slug === "ocr-pdf") await page.waitForFunction(() => /\d/.test(document.getElementById("progressMsg").textContent), null, { timeout: 120000 });
    await page.click("#startOverBtn");
    await page.waitForTimeout(slug === "ocr-pdf" ? 3000 : 800);
    const late = await page.evaluate(B15_STATE);
    expect(late.frame === "idle" && late.result === 0 && late.progress === "", `a run under way after Start over: ${JSON.stringify(late)}`);
    if (slug === "ocr-pdf") {
      const engines = await page.evaluate(() => [window.__b15Made, window.__b15Stopped]);
      expect(engines[0] === 2 && engines[1] === 2, `OCR engines made and stopped: ${engines}`);
      // Start over while the engine is still loading: the engine that arrives afterwards is stopped too.
      await b15Load(page, file);
      await page.evaluate(() => { window.__b15Hold = true; });
      await page.click(main);
      await page.waitForFunction(() => window.__b15Asked === 3, null, { timeout: 30000 });
      await page.click("#startOverBtn");
      await page.waitForFunction(() => window.__b15Made === 3, null, { timeout: 60000 });
      await page.waitForTimeout(500);
      const engines2 = await page.evaluate(() => [window.__b15Made, window.__b15Stopped, document.getElementById("result").children.length]);
      expect(engines2[1] === 3 && engines2[2] === 0, `an engine arriving after Start over: made ${engines2[0]}, stopped ${engines2[1]}, result ${engines2[2]}`);
      out.push("OCR under way at Start over wrote nothing and its engine was stopped; an engine arriving after Start over was stopped too");
    } else out.push("a run under way when Start over was clicked wrote nothing");
    // A text file after a good PDF clears it and shows the message.
    await b15Load(page, file, built);
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    await page.waitForFunction(() => document.getElementById("errorMsg").textContent !== "", null, { timeout: 10000 });
    const second = await page.evaluate(B15_STATE);
    expect(second.frame === "idle" && second.status === "" && second.result === 0 && second.count === "" && second.pages === 0, `a text file after a good PDF: ${JSON.stringify(second)}`);
    out.push("a text file after a good PDF cleared it");
    // A PDF chosen while the first is still loading wins: nothing of the first is left.
    await page.setInputFiles("#fileInput", B15_PDF("long.pdf", 12));
    const last = await b15Load(page, slug === "fill-pdf-forms" ? await b15Form(page, "short.pdf") : B15_PDF("short.pdf", 2), built);
    await page.waitForTimeout(800);
    const settled = await page.evaluate(B15_STATE);
    expect(last.status.includes("short.pdf") && settled.status === last.status && /\b(1|2) p(age|ágina)s?\b/.test(settled.count) &&
      (slug === "ocr-pdf" || settled.pages === (slug === "pdf-editor" ? 2 : 1)), `a second PDF during the first one's load: ${JSON.stringify(settled)}`);
    out.push(`a second PDF chosen during the first one's load replaced it ("${settled.status}")`);
    expect(Object.values(widths).every((w) => w === 0), `sideways scroll: ${JSON.stringify(widths)}`);
    out.push("0 px sideways at 390 px (and 320 px idle)");
    return out.join("; ") + "; " + mustFail("the frame left active after Start over", () => expect({ ...after, frame: "active" }.frame === "idle", "x")) +
      "; " + mustFail("a result left after Start over", () => expect({ ...after, result: 2 }.result === 0, "x"));
  },
}));
// Frame batch 16: Handwriting Worksheets and Calendar generator, forms without an upload zone (see .claude/docs/frame.md,
// "Forms, Batch 16"). The frame stays idle: no active block, no verb, no idle upload icon, no Start over.
const B16_FORM = () => {
  const $ = (id) => document.getElementById(id), d = document.documentElement, top = $("toolFrame");
  const a = document.activeElement;
  return {
    frame: top.dataset.state, whenBlocks: top.querySelectorAll(".o-when-idle, .o-when-active").length,
    upload: top.querySelectorAll('svg[data-lucide="upload"]').length, verb: top.querySelectorAll(".o-v-vs").length,
    // Calendar's photo input stays hidden (its 12 month slots are the buttons that open it): no upload control shows.
    fileInputs: [...top.querySelectorAll('input[type="file"]')].filter((i) => i.getClientRects().length > 0).length, startOver: !!$("startOverBtn") ||
      [...top.querySelectorAll("button")].some((b) => /^(Start over|Empezar de nuevo)$/.test(b.textContent.trim())),
    lock: top.querySelectorAll('.trust-strip svg[data-lucide="lock"]').length, focus: a ? a.id || a.tagName : null,
    overflow: d.scrollWidth - d.clientWidth,
  };
};
const b16At = async (page, width = 390) => {
  const size = page.viewportSize();
  await page.setViewportSize({ width, height: 844 });
  await page.waitForTimeout(150);
  const o = (await page.evaluate(B16_FORM)).overflow;
  await page.setViewportSize(size);
  return o;
};
// No emoji in the frame outside the notes, buttons and links (they keep theirs; main session decision for the chain).
const b16NoEmoji = (page) => page.locator("main").evaluate((m) => {
  const top = m.querySelector(".o-frame-top").cloneNode(true);
  top.querySelectorAll(".disclaimer-box, .hebrew-hint, .error, button, a").forEach((n) => n.remove());
  return !/[✅📁🔒⚠ℹ⬇📅🗑]/u.test(top.textContent);
});
const expectB16Form = (s, what) => expect(s.frame === "idle" && s.whenBlocks === 0 && s.upload === 0 && s.verb === 0 && s.fileInputs === 0 && !s.startOver && s.lock === 1,
  `${what}: ${JSON.stringify(s)}`);
const B16_HW = () => {
  const $ = (id) => document.getElementById(id);
  const link = $("result").querySelector("a[download]");
  return {
    words: $("wordsInput").value, result: $("result").children.length, link: link ? link.className : null, href: link ? link.href : null,
    error: $("errorMsg").textContent, progress: $("progressMsg").textContent, gen: { disabled: $("generateBtn").disabled, label: $("generateBtn").textContent },
    preset: document.querySelector(".preset-btn.active").dataset.preset, paper: document.querySelector(".paper-btn.active").dataset.paper,
    cycles: $("cyclesInput").value, focus: document.activeElement ? document.activeElement.id || document.activeElement.tagName : null,
  };
};
const B16_CASES = [{
  name: "Frame batch 16 form (handwriting-worksheets)",
  page: "/handwriting-worksheets/",
  vendor: [PDFLIB],
  async run(page, lang) {
    const out = [];
    const es = lang === "es";
    const genLabel = es ? "Generar ficha" : "Generate worksheet";
    const idle = await page.evaluate(B16_FORM);
    expectB16Form(idle, "on a fresh page");
    const btns = await page.evaluate(() => [...document.querySelectorAll("#toolFrame .quick-fill button, #generateBtn")].map((b) => [b.id, b.className, b.type, b.textContent]));
    const clearText = es ? "🗑️ Borrar" : "🗑️ Clear";
    expect(btns.length === 5 && btns.slice(0, 4).every(([, c, t]) => c === "o-btn o-btn-secondary" && t === "button") && btns[3][3] === clearText &&
      btns[4][1] === "o-btn o-btn-primary" && btns[4][2] === "button" && btns[4][3] === genLabel, `the buttons: ${JSON.stringify(btns)}`);
    expect(await b16NoEmoji(page), "an emoji is left in the frame outside the notes, buttons and links");
    out.push(`idle form (no active block, verb, upload icon, file input or Start over), the lock in the trust strip, Clear keeps "${clearText}"`);
    const widths = { idle: await b16At(page), idle320: await b16At(page, 320) };
    // A worksheet: the link is a primary button and focus comes back to Generate.
    await page.fill("#wordsInput", "sol");
    await page.click("#generateBtn");
    await page.locator("#result a[download]").waitFor({ timeout: 60000 });
    await page.waitForFunction(() => !document.getElementById("generateBtn").disabled, null, { timeout: 10000 });
    const done = await page.evaluate(B16_HW);
    expect(done.link === "o-btn o-btn-primary" && done.gen.label === genLabel && done.focus === "generateBtn" && (await page.evaluate(B16_FORM)).frame === "idle",
      `after Generate: ${JSON.stringify(done)}`);
    const saved = await savedFrom(page, () => page.click("#result a[download]"));
    expect(saved.bytes.subarray(0, 5).toString() === "%PDF-" && pdfPageCount(saved.bytes) === 1, `${saved.name} isn't a one-page PDF`);
    out.push(`"sol" made ${saved.name} (1 page), its link a primary button, focus back on Generate, the frame still idle`);
    widths.result = await b16At(page);
    // A second worksheet releases the first one's address.
    await b13Revokes(page);
    await page.click("#generateBtn");
    await page.waitForFunction((h) => { const a = document.querySelector("#result a[download]"); return a && a.href !== h; }, done.href, { timeout: 60000 });
    const again = await page.evaluate(B16_HW);
    expect(await page.evaluate((u) => window.__b13Revoked.includes(u), done.href), "the first worksheet's address wasn't released by the second");
    out.push("a second worksheet released the first one's address");
    // Clear: an empty box, no result (its address released) or message; letter size, cycles and paper kept; focus in the box.
    await page.click('.preset-btn[data-preset="preschool"]');
    await page.click('.paper-btn[data-paper="letter"]');
    await page.fill("#cyclesInput", "3");
    await page.click("#clearWords");
    const cleared = await page.evaluate(B16_HW);
    const released = await page.evaluate((u) => window.__b13Revoked.includes(u), again.href);
    expect(cleared.words === "" && cleared.result === 0 && cleared.error === "" && cleared.progress === "" && cleared.focus === "wordsInput" &&
      cleared.preset === "preschool" && cleared.paper === "letter" && cleared.cycles === "3" && !cleared.gen.disabled && released,
      `after Clear: ${JSON.stringify(cleared)}, released ${released}`);
    out.push("Clear emptied the box, removed the result (address released) and the messages, kept Preschool, Letter and 3 cycles, focus in the box");
    // An empty list says so.
    await page.click("#generateBtn");
    const empty = await page.evaluate(B16_HW);
    const emptyMsg = es ? "Añade al menos una palabra o letra para practicar." : "Add at least one word or letter to practice.";
    expect(empty.error === emptyMsg && empty.result === 0, `Generate with an empty list: ${JSON.stringify(empty)}`);
    // A worksheet still being built when Clear is clicked never shows; Generate gets its label back.
    await page.click("#fillUpper");
    await page.evaluate(() => {
      const load = document.fonts.load.bind(document.fonts);
      document.fonts.load = (...a) => new Promise((r) => setTimeout(r, 800)).then(() => load(...a));
    });
    await page.click("#generateBtn");
    const busy = await page.evaluate(B16_HW);
    await page.click("#clearWords");
    await page.waitForTimeout(4000);
    const late = await page.evaluate(B16_HW);
    expect(busy.gen.disabled && late.result === 0 && late.progress === "" && late.error === "" && !late.gen.disabled && late.gen.label === genLabel && late.words === "",
      `a worksheet under way at Clear: ${JSON.stringify({ busy, late })}`);
    out.push(`"${emptyMsg}" for an empty list; a worksheet under way when Clear was clicked never showed`);
    widths.after = await b16At(page);
    expect(Object.values(widths).every((w) => w === 0), `sideways scroll: ${JSON.stringify(widths)}`);
    out.push("0 px sideways at 390 px (idle, with a result, after Clear) and 320 px idle");
    return out.join("; ") + "; " + mustFail("an upload icon in the form", () => expectB16Form({ ...idle, upload: 1 }, "x")) +
      "; " + mustFail("a result left after Clear", () => expect({ ...cleared, result: 2 }.result === 0, "x")) +
      "; " + mustFail("a Start over button", () => expectB16Form({ ...idle, startOver: true }, "x"));
  },
}, {
  name: "Frame batch 16 form (calendar-generator)",
  page: "/calendar-generator/",
  vendor: [PDFLIB],
  noJspdf: true,
  async run(page, lang) {
    const out = [];
    const es = lang === "es";
    await page.setViewportSize({ width: 1280, height: 900 });
    const idle = await page.evaluate(B16_FORM);
    expectB16Form(idle, "on a fresh page");
    const parts = await page.evaluate(() => {
      const $ = (id) => document.getElementById(id), top = $("toolFrame");
      const b = (id) => [$(id).className, $(id).type, $(id).textContent];
      const col = (s) => Math.round(document.querySelector(s).getBoundingClientRect().left);
      return { dataError: top.contains($("dataLoadError")) && $("dataLoadError").getClientRects().length === 0, modalOutside: !document.querySelector("main").contains($("hebrewModal")),
        download: b("downloadBtn"), add: b("manualAddBtn"), cancel: b("hebrewModalCancel"), cont: b("hebrewModalContinue"), cols: [col(".left-col"), col(".right-col")],
        prevFont: getComputedStyle($("prevMonthBtn")).fontFamily, prevMargin: getComputedStyle($("prevMonthBtn")).marginTop };
    });
    expect(parts.dataError && parts.modalOutside && parts.download[0] === "o-btn o-btn-primary" && parts.download[1] === "button" && parts.download[2] === (es ? "Descargar calendario PDF de 12 meses" : "Download 12-month PDF calendar") &&
      parts.add[0] === "o-btn o-btn-secondary" && parts.cancel[0] === "o-btn o-btn-secondary" && parts.cont[0] === "o-btn o-btn-primary" &&
      parts.cols[1] > parts.cols[0] + 300 && /^"?Inter/.test(parts.prevFont) && parts.prevMargin === "0px", `the parts: ${JSON.stringify(parts)}`);
    expect(await b16NoEmoji(page), "an emoji is left in the frame outside the notes, buttons and links");
    out.push(`idle form (no active block, verb, upload icon or Start over), the data error line hidden in the frame, the modal outside <main>, two columns at 1280 px, Download keeps its "⬇"`);
    // Keyboard focus on Prev draws the ring (the page-wide button rule is gone).
    await page.focus("#nextMonthBtn");
    await page.keyboard.press("Shift+Tab");
    const ring = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return [document.activeElement.id, s.outlineStyle, s.outlineWidth]; });
    expect(ring[0] === "prevMonthBtn" && ring[1] === "solid" && ring[2] === "2px", `Prev's focus ring: ${JSON.stringify(ring)}`);
    // The Hebrew modal opens and closes as before.
    await page.evaluate(() => document.getElementById("tglJewish").click());
    await page.click("#hebrewLinkTrigger");
    const open = await page.evaluate(() => document.getElementById("hebrewModal").classList.contains("active"));
    await page.click("#hebrewModalCancel");
    const closed = await page.evaluate(() => !document.getElementById("hebrewModal").classList.contains("active"));
    expect(open && closed, `the Hebrew modal: open ${open}, closed ${closed}`);
    await page.evaluate(() => document.getElementById("tglJewish").click());
    out.push("Prev shows the 2px focus ring; the Hebrew modal opens and Stay here closes it");
    // Custom events: Remove is translated, and focus goes to the next Remove, then to the date field.
    for (const [d, n] of [["2026-03-01", "Uno"], ["2026-04-01", "Dos"]]) {
      await page.fill("#manualDate", d);
      await page.fill("#manualName", n);
      await page.click("#manualAddBtn");
    }
    const removeLabel = es ? "Quitar" : "Remove";
    const rows = await page.evaluate(() => [...document.querySelectorAll("#manualList .manual-item")].map((r) => [r.querySelector("span").textContent, r.querySelector("button").textContent]));
    expect(rows.length === 2 && rows.every(([, b]) => b === removeLabel), `the events: ${JSON.stringify(rows)}`);
    await page.locator("#manualList button").first().click();
    const f1 = await page.evaluate(() => [document.activeElement.textContent, document.activeElement.closest(".manual-item") ? document.activeElement.closest(".manual-item").querySelector("span").textContent : null]);
    await page.locator("#manualList button").first().click();
    const f2 = await page.evaluate(() => document.activeElement.id);
    expect(f1[0] === removeLabel && f1[1] === "2026-04-01: Dos" && f2 === "manualDate", `focus after Remove: ${JSON.stringify(f1)}, then ${f2}`);
    out.push(`each event's "${removeLabel}" moved focus to the next one's, then to the date field`);
    // Fix: a WebP photo with "Photo on top" makes the PDF (before: "SOI not found in JPEG").
    const webp = await page.evaluate(() => { const c = document.createElement("canvas"); c.width = 40; c.height = 30; const x = c.getContext("2d"); x.fillStyle = "#e11"; x.fillRect(0, 0, 40, 30); return c.toDataURL("image/webp").split(",")[1]; });
    await page.locator(".photo-slot").first().click();
    await page.setInputFiles("#photoInput", { name: "rojo.webp", mimeType: "image/webp", buffer: Buffer.from(webp, "base64") });
    await page.locator(".photo-slot img").first().waitFor({ timeout: 10000 });
    await b13Revokes(page);
    const saved = await savedFrom(page, () => page.click("#downloadBtn"));
    await page.waitForFunction(() => !document.getElementById("downloadBtn").disabled, null, { timeout: 30000 });
    const after = await page.evaluate(() => ({ error: document.getElementById("genError").textContent, focus: document.activeElement.id }));
    expect(saved.bytes.subarray(0, 5).toString() === "%PDF-" && pdfPageCount(saved.bytes) === 12 && after.error === "" && after.focus === "downloadBtn",
      `a WebP photo on top: ${saved.name}, ${pdfPageCount(saved.bytes)} pages, ${JSON.stringify(after)}`);
    out.push(`a WebP photo with "Photo on top" made ${saved.name} (12 pages), focus back on Download`);
    // The download's address is released 10 s after it starts, not at 2 s.
    await page.waitForTimeout(3000);
    const early = await page.evaluate(() => window.__b13Revoked.length);
    await page.waitForFunction(() => window.__b13Revoked.length > 0, null, { timeout: 12000 });
    expect(early === 0, `the address was released ${early ? "within 3 s" : ""}`);
    out.push("its address released between 3 and 15 s after the download started");
    const widths = { wide: (await page.evaluate(B16_FORM)).overflow, phone: await b16At(page), phone320: await b16At(page, 320) };
    const stacked = await page.evaluate(() => { const l = document.querySelector(".left-col").getBoundingClientRect(), r = document.querySelector(".right-col").getBoundingClientRect(); return r.top >= l.bottom - 1; });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    const stacked390 = await page.evaluate(() => { const l = document.querySelector(".left-col").getBoundingClientRect(), r = document.querySelector(".right-col").getBoundingClientRect(); return r.top >= l.bottom - 1; });
    expect(Object.values(widths).every((w) => w === 0) && !stacked && stacked390, `sideways scroll ${JSON.stringify(widths)}, stacked at 1280 ${stacked}, at 390 ${stacked390}`);
    out.push("0 px sideways at 1280, 390 and 320 px; one column at 390 px");
    return out.join("; ") + "; " + mustFail("a verb in the form", () => expectB16Form({ ...idle, verb: 1 }, "x")) +
      "; " + mustFail("an active frame", () => expectB16Form({ ...idle, frame: "active" }, "x"));
  },
}];
// Frame batch 3 fixes, one regression check each (see .claude/docs/frame.md, "Upload tools, Batch 3"): a transparent PNG
// saved as JPG gets a white background (Compress, Resize); a file that isn't a picture after a good one shows the
// existing message and clears the previous file (Compress, Resize, Rotate, GIF, SVG); object addresses are released when
// replaced, outdated or cleared (counted); a result made with old settings goes when a setting changes; SVG to PNG
// reads its size from the root element; a broken SVG after a good one clears it; GIF to JPG/PNG checks the GIF
// signature; focus moves to the first control once a file opens.
const BATCH3_GIF_UNREADABLE = { en: "Could not read this GIF file.", es: "No se pudo leer este archivo GIF." };
async function batch3Png(page, transparentLeft) {
  const b64 = await page.evaluate((clear) => {
    const c = document.createElement("canvas");
    c.width = 120; c.height = 90;
    const x = c.getContext("2d");
    x.fillStyle = "#2563eb";
    x.fillRect(clear ? 60 : 0, 0, clear ? 60 : 120, 90);
    return c.toDataURL("image/png").split(",")[1];
  }, transparentLeft);
  return { name: "photo.png", mimeType: "image/png", buffer: Buffer.from(b64, "base64") };
}
const BATCH3_NOT_IMAGE = { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a picture") };
const BATCH3_BROKEN_PNG = { name: "broken.png", mimeType: "image/png", buffer: Buffer.from("this is not a PNG at all") };
async function batch3Urls(page) {
  await page.evaluate(() => {
    window.__urls = { made: 0, freed: 0, live: new Set() };
    const make = URL.createObjectURL, free = URL.revokeObjectURL;
    URL.createObjectURL = (b) => { const u = make(b); window.__urls.made++; window.__urls.live.add(u); return u; };
    URL.revokeObjectURL = (u) => { window.__urls.freed++; window.__urls.live.delete(u); return free(u); };
  });
  return () => page.evaluate(() => ({ made: window.__urls.made, freed: window.__urls.freed, live: window.__urls.live.size }));
}
async function batch3State(page) {
  return page.evaluate(() => ({
    frame: document.getElementById("toolFrame").dataset.state, status: document.getElementById("fileStatus").textContent,
    error: document.getElementById("errorMsg").textContent, result: document.getElementById("result") ? document.getElementById("result").children.length : 0,
    focus: document.activeElement ? document.activeElement.id || document.activeElement.tagName : null,
  }));
}
async function batch3Load(page, file) {
  await page.setInputFiles("#fileInput", file);
  await page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 30000 });
  await page.waitForTimeout(100);
}
// The top-left pixel of the result's picture (its link's address), read in the page.
async function batch3Pixel(page) {
  return page.evaluate(async () => {
    const img = new Image();
    img.src = document.querySelector("#result a[download]").href;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext("2d").drawImage(img, 0, 0);
    return [...c.getContext("2d").getImageData(5, 5, 1, 1).data];
  });
}
async function batch3Result(page, button) {
  for (let i = 0; i < 40 && !(await page.locator("#result a[download]").count()); i++) {
    await page.click(button);
    await page.waitForTimeout(150);
  }
  expect(await page.locator("#result a[download]").count() === 1, `no result after ${button}`);
}
// After a good file, a refused one: the message shows, the previous file's name, result and button go, the frame is idle.
async function batch3Refused(page, file, message, button) {
  await page.setInputFiles("#fileInput", file);
  await page.waitForFunction((m) => document.getElementById("errorMsg").textContent === m, message, { timeout: 15000 }).catch(() => {});
  const st = await batch3State(page);
  const disabled = button ? await page.locator(button).isDisabled() : true;
  const ok = (s, d) => s.error === message && s.frame === "idle" && s.status === "" && s.result === 0 && d;
  expect(ok(st, disabled), `${file.name} after a good file: ${JSON.stringify(st)}, ${button} disabled ${disabled}`);
  return mustFail(`${file.name} leaving the previous file`, () => expect(ok({ ...st, status: "photo.png loaded" }, disabled), "x"));
}
const isWhite = ([r, g, b]) => r > 245 && g > 245 && b > 245;
const BATCH3_FIX_CASES = [
  ["compress-image", async (page, lang) => {
    const urls = await batch3Urls(page);
    await batch3Load(page, await batch3Png(page, true));
    const focus = (await batch3State(page)).focus;
    expect(focus === "quality", `focus after the file opened: ${focus}`);
    await batch3Result(page, "#compressBtn");
    const px = await batch3Pixel(page);
    expect(isWhite(px), `a transparent corner saved as JPG is ${px}, not white`);
    await page.click("#compressBtn");
    await page.waitForTimeout(400);
    const again = await urls();
    expect(again.made === 2 && again.live === 1, `compressed twice: ${JSON.stringify(again)} (the first result's address must be released)`);
    await page.locator("#quality").fill("40");
    const stale = { ...(await urls()), result: (await batch3State(page)).result };
    expect(stale.result === 0 && stale.live === 0, `quality changed after a result: ${JSON.stringify(stale)}`);
    await page.click("#compressBtn");
    await page.waitForTimeout(400);
    const message = lang === "es" ? "Selecciona un archivo de imagen válido." : "Please select a valid image file.";
    const notes = [await batch3Refused(page, BATCH3_NOT_IMAGE, message, "#compressBtn")];
    const afterRefused = await urls();
    expect(afterRefused.live === 0, `a refused file left ${afterRefused.live} address(es)`);
    await batch3Load(page, await batch3Png(page, true));
    notes.push(await batch3Refused(page, BATCH3_BROKEN_PNG, message, "#compressBtn"));
    return `transparent corner saved as rgb(${px.slice(0, 3)}); compressed twice: ${again.made} made, 1 kept; quality change removed the result and released it; ` +
      `focus on the quality slider once the file opened; a text file and a broken PNG after a good file: "${message}", the frame idle, nothing left; ` +
      [mustFail("a black corner", () => expect(isWhite([0, 0, 0]), "x")), ...notes].join("; ");
  }],
  ["resize-image", async (page, lang) => {
    const urls = await batch3Urls(page);
    await batch3Load(page, await batch3Png(page, true));
    const focus = (await batch3State(page)).focus;
    expect(focus === "width", `focus after the file opened: ${focus}`);
    await batch3Result(page, "#resizeBtn");
    const kept = await batch3Pixel(page);
    expect(kept[3] === 0, `a transparent corner of a PNG is ${kept}, not transparent`);
    await page.selectOption("#formatSelect", "jpg");
    expect((await batch3State(page)).result === 0, "after changing the format the old result is still shown");
    await batch3Result(page, "#resizeBtn");
    const px = await batch3Pixel(page);
    expect(isWhite(px), `a transparent corner saved as JPG is ${px}, not white`);
    const stale = [];
    for (const [label, act] of [["width", () => page.fill("#width", "100")], ["height", () => page.fill("#height", "50")],
      ["an empty width", () => page.fill("#width", "")], ["the ratio box", () => page.uncheck("#lockRatio")]]) {
      await page.fill("#width", "60");
      await page.fill("#height", "45");
      await batch3Result(page, "#resizeBtn");
      await act();
      const n = (await batch3State(page)).result;
      expect(n === 0, `after changing ${label} the old result is still shown`);
      stale.push(label);
    }
    const counts = await urls();
    expect(counts.made === 6 && counts.live === 0, `six results, all out of date: ${JSON.stringify(counts)} (each address must be released)`);
    const message = lang === "es" ? "Selecciona un archivo de imagen válido." : "Please select a valid image file.";
    await page.check("#lockRatio");
    await batch3Load(page, await batch3Png(page, true));
    const notes = [await batch3Refused(page, BATCH3_NOT_IMAGE, message, "#resizeBtn")];
    expect(await page.inputValue("#width") === "" && await page.inputValue("#height") === "", "the old sizes stayed after a refused file");
    await batch3Load(page, await batch3Png(page, true));
    notes.push(await batch3Refused(page, BATCH3_BROKEN_PNG, message, "#resizeBtn"));
    return `transparent corner kept in a PNG, saved as rgb(${px.slice(0, 3)}) in a JPG; the result goes when ${stale.join(", ")} change(s); ${counts.made} object addresses made, all released; ` +
      `focus on the width field once the file opened; a text file and a broken PNG after a good file: "${message}", sizes emptied, the frame idle; ` +
      [mustFail("a black corner", () => expect(isWhite([0, 0, 0]), "x")), ...notes].join("; ");
  }],
  ["rotate-image", async (page, lang) => {
    const urls = await batch3Urls(page);
    await batch3Load(page, await batch3Png(page, false));
    const focus = (await batch3State(page)).focus;
    expect(focus === "rotateLeftBtn", `focus after the file opened: ${focus}`);
    const message = lang === "es" ? "Selecciona un archivo de imagen válido." : "Please select a valid image file.";
    const notes = [await batch3Refused(page, BATCH3_NOT_IMAGE, message, null)];
    const previews = await page.evaluate(() => [document.getElementById("originalDisplay").hasAttribute("src"), document.getElementById("previewImg").hasAttribute("src")]);
    expect(!previews[0] && !previews[1], `previews left after a refused file: ${previews}`);
    await batch3Load(page, await batch3Png(page, false));
    notes.push(await batch3Refused(page, BATCH3_BROKEN_PNG, message, null));
    const counts = await urls();
    expect(counts.made === 0, `Rotate made ${counts.made} object address(es)`);
    return `focus on Rotate left once the file opened; a text file and a broken PNG after a good file: "${message}", both previews removed, the frame idle; ` +
      `previews are data addresses (0 object addresses); ${notes.join("; ")}`;
  }],
  ["gif-to-jpg-png", async (page, lang) => {
    const urls = await batch3Urls(page);
    const gif = { name: "anim.gif", mimeType: "image/gif", buffer: GIF_FIXTURE };
    await batch3Load(page, gif);
    const focus = (await batch3State(page)).focus;
    expect(focus === "jpgBtn", `focus after the file opened: ${focus}`);
    await batch3Result(page, "#convertBtn");
    await page.click("#pngBtn");
    expect((await batch3State(page)).result === 0, "the JPG result stayed after choosing PNG");
    const fake = { name: "fake.gif", mimeType: "image/gif", buffer: Buffer.from("\x89PNG not a gif") };
    const notes = [await batch3Refused(page, fake, BATCH3_GIF_UNREADABLE[lang], "#convertBtn")];
    const badName = lang === "es" ? "Selecciona un archivo GIF válido." : "Please select a valid GIF file.";
    await batch3Load(page, gif);
    notes.push(await batch3Refused(page, BATCH3_NOT_IMAGE, badName, "#convertBtn"));
    // A GIF87a file is a GIF too.
    await batch3Load(page, { name: "old.gif", mimeType: "image/gif", buffer: Buffer.concat([Buffer.from("GIF87a"), GIF_FIXTURE.subarray(6)]) });
    const counts = await urls();
    expect(counts.made === 0, `GIF made ${counts.made} object address(es)`);
    return `focus on JPG once the GIF opened; choosing PNG removed the JPG result; a .gif that isn't a GIF: "${BATCH3_GIF_UNREADABLE[lang]}", the frame idle; ` +
      `a text file after a good GIF: "${badName}"; GIF87a and GIF89a accepted; results are data addresses; ${notes.join("; ")}`;
  }],
  ["svg-to-png", async (page, lang) => {
    const urls = await batch3Urls(page);
    const svg = (name, text) => ({ name, mimeType: "image/svg+xml", buffer: Buffer.from(text) });
    // The size from the root: a 200 x 100 viewBox and no outer size, with a shape of its own width inside.
    await batch3Load(page, svg("box.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect x="0" y="0" width="10" height="10"/></svg>'));
    const focus = (await batch3State(page)).focus;
    expect(focus === "scaleSelect", `focus after the file opened: ${focus}`);
    const dims = await page.locator("#dimsDisplay").textContent();
    expect(dims.includes("200 × 100"), `a 200 x 100 viewBox shows "${dims}"`);
    await page.selectOption("#scaleSelect", "1");
    await batch3Result(page, "#convertBtn");
    const out = await page.evaluate(async () => { const i = new Image(); i.src = document.querySelector("#result a[download]").href; await i.decode(); return [i.naturalWidth, i.naturalHeight]; });
    expect(out.join("x") === "200x100", `exported at 1x: ${out.join("x")}`);
    await page.selectOption("#scaleSelect", "2");
    const stale = { ...(await urls()), result: (await batch3State(page)).result };
    expect(stale.result === 0 && stale.live === 1, `scale changed after a result: ${JSON.stringify(stale)} (only the preview's address may stay)`);
    // A root size beats a smaller shape's own width.
    await batch3Load(page, svg("sized.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="5" height="5"/></svg>'));
    const dims2 = await page.locator("#dimsDisplay").textContent();
    expect(dims2.includes("120 × 60"), `a 120 x 60 root shows "${dims2}"`);
    const replaced = await urls();
    expect(replaced.live === 1, `after a new SVG replaced the first: ${JSON.stringify(replaced)} (the old preview's address must be released)`);
    // A broken SVG after a good one.
    const message = lang === "es"
      ? "No se pudo procesar este archivo SVG. Puede que no sea válido o que utilice funciones no compatibles."
      : "Could not render this SVG file. It may be invalid or use unsupported features.";
    const notes = [await batch3Refused(page, svg("broken.svg", "<svg xmlns='http://www.w3.org/2000/svg'><rect"), message, "#convertBtn")];
    const left = await page.evaluate(() => ({ wrap: document.getElementById("previewWrap").style.display, src: document.getElementById("previewImg").hasAttribute("src"), dims: document.getElementById("dimsDisplay").textContent }));
    expect(left.wrap === "none" && !left.src && left.dims === "", `the old preview after a broken SVG: ${JSON.stringify(left)}`);
    const end = await urls();
    expect(end.live === 0, `after a broken SVG: ${JSON.stringify(end)}`);
    return `a 200 x 100 viewBox with an inner width="10" shows 200 × 100 and exports 200x100 at 1x; a 120 x 60 root with a 5 px shape shows 120 × 60; ` +
      `focus on the scale once the SVG opened; changing the scale removed the PNG and released it; a new SVG released the old preview; ` +
      `a broken SVG after a good one: the message once, the old preview, size and name gone, Convert off, the frame idle; ` +
      `${end.made} object address(es) made, all released; ${notes.join("; ")}`;
  }],
].map(([slug, run]) => ({ name: `Frame batch 3 fixes (${slug})`, page: `/${slug}/`, vendor: [], run }));
// Image output format (.claude/docs/image-format.md): what each editor saves for each kind of picture, read from the
// downloaded bytes; the notes; the Format menu of Rotate and Resize Image; a browser that can't write WEBP (faked by
// answering with a PNG, as such a browser does); saving that is dropped. The texts are the approved ones, typed here on
// purpose and not read from assets/format/strings.json.
const FORMAT_TEXT = {
  en: { label: "Format", same: "Same as original", png: "Automatic (PNG)", jpg: "Automatic (JPG)", waiting: "Processing...",
    jpg_note: "JPG has no transparency, so transparent areas become white.",
    compress_note: "This tool saves JPG, so transparent areas become white.",
    gif_note: "Only the first frame of an animated image is saved.",
    webp_note: "This browser can't save images as WEBP, so your download will be a PNG.",
    webp_error: "This browser can't save images as WEBP. Try another browser.",
    failed: "Something went wrong processing this image. Please try a different file.",
    converting: (name) => `Could not convert ${name}.`, refused: "Please select a valid image file." },
  es: { label: "Formato", same: "Igual que el original", png: "Automático (PNG)", jpg: "Automático (JPG)", waiting: "Procesando...",
    jpg_note: "JPG no admite transparencia, así que las zonas transparentes quedan en blanco.",
    compress_note: "Esta herramienta guarda en JPG, así que las zonas transparentes quedan en blanco.",
    gif_note: "Solo se guarda el primer fotograma de una imagen animada.",
    webp_note: "Este navegador no puede guardar imágenes como WEBP, así que la descarga será un PNG.",
    webp_error: "Este navegador no puede guardar imágenes como WEBP. Prueba con otro navegador.",
    failed: "Ocurrió un error al procesar esta imagen. Prueba con otro archivo.",
    converting: (name) => `No se pudo convertir ${name}.`, refused: "Selecciona un archivo de imagen válido." },
};
// 120x90 pictures, blue left half, made once with Pillow 12.3.0: an opaque AVIF, an AVIF with a transparent right half, a GIF.
const AVIF_SOLID = Buffer.from("AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAQQAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAeAAAAFoAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAASW1kYXQSAAoJGBm72WiAhoNCMjJEeHh4YhhJJJJlAAAAAMIQKaHz2Y3LXjJkW5lt8QOm2TBcgmVpVge5LnuNQUnfEiuCgA==", "base64");
const AVIF_CLEAR = Buffer.from("AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAGGbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAACxpbG9jAAAAAEQAAAIAAQAAAAEAAAHQAAAAQAACAAAAAQAAAa4AAAAiAAAAQmlpbmYAAAAAAAIAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAABppbmZlAgAAAAACAABhdjAxQWxwaGEAAAAAGmlyZWYAAAAAAAAADmF1eGwAAgABAAEAAADDaXBycAAAAJ1pcGNvAAAAFGlzcGUAAAAAAAAAeAAAAFoAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAAA5waXhpAAAAAAEIAAAADGF2MUOBABwAAAAAOGF1eEMAAAAAdXJuOm1wZWc6bXBlZ0I6Y2ljcDpzeXN0ZW1zOmF1eGlsaWFyeTphbHBoYQAAAAAeaXBtYQAAAAAAAAACAAEEAQKDBAACBAEFhgcAAABqbWRhdBIACgYYGbvZYVAyFkRkAYYQtQY7p+HUTOd53NtcUdDWv6ASAAoJGBm72WiAhoNCMjFEeHh4YhhJJJJlAAAAAMIQKaHz2Y3LXjJkW5lt5rMQM7oHRQdWDcK5NjMx+FU1iTL5", "base64");
const GIF_LARGE = Buffer.from("R0lGODdheABaAIEAACVj6////wAAAAAAACwAAAAAeABaAEAI/wABCBxIsKDBgwgTKiwYoKHDhxAjSpxIsSLEhRgzalRosaPHjxU3ihyJEaTJkx1Jqlw5EKXLlw5ZyhwJs+bJmTgz2tzpMafPhDyDUvxJlKHQow+LKgWAtGmApUWdIoVKVOpRqj+tCsXqU2tQrjm98gSLU+xOsjPN2kQrU21NtizdwoS7Uu5LuirtusRLUi9KvjT9mgQsUvBgwhoNg0ScWHFPxiUdp4S8UPJkykAth8ScWfNEzp09RwSNUPRn0gZNS0SdWvVF1gRdv4YtUHZS2rVtN8SdWzdvprqf8g4uHDfx38eHB0e+XLlv57aZPzfenPp02smtR4cuW/p27d25u1j2Hh78ePGqyZ83nx69afXt2b93Lxr+fPn16Xu2nx//fv2a8feffwECaJmABRJ4oIGSIbiggg0y6JiDEUI4oYSKUXihhRliaJiGHXL4oYeCgTiiiCWS6FdAADs=", "base64");
const FORMAT_MIME = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
async function formatInput(page, type) {
  if (type === "png named .jpg") return { name: "mislabeled.jpg", mimeType: "image/jpeg", buffer: await fixtureImage(page, 120, 90, "image/png") };
  if (type === "clear avif") return { name: "clear.avif", mimeType: "image/avif", buffer: AVIF_CLEAR };
  if (type === "avif") return { name: "solid.avif", mimeType: "image/avif", buffer: AVIF_SOLID };
  if (type === "gif") return { name: "moving.gif", mimeType: "image/gif", buffer: GIF_LARGE };
  if (type === "bmp") return { name: "plain.bmp", mimeType: "image/bmp", buffer: fixtureBmp(120, 90) };
  if (type === "svg") return { name: "drawing.svg", mimeType: "image/svg+xml", buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"><rect width="60" height="90"/></svg>') };
  return { name: `photo-${type}.${type}`, mimeType: FORMAT_MIME[type], buffer: await fixtureImage(page, 120, 90, FORMAT_MIME[type], { transparent: type !== "jpg" }) };
}
const bytesFormat = (b) => (b.subarray(0, 3).toString("hex") === "ffd8ff" ? "jpg" : b.subarray(0, 4).toString("hex") === "89504e47" ? "png"
  : b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP" ? "webp" : "something else");
async function formatLoad(page, file) {
  await page.setInputFiles("#fileInput", file);
  await page.waitForFunction((n) => (document.getElementById("fileStatus") || document.getElementById("dropzoneText")).textContent.includes(n), file.name, { timeout: 30000 });
}
const formatNotes = (page) => page.$$eval("#formatNote p", (ps) => ps.map((p) => p.textContent));
async function expectFormatNotes(page, want, what) {
  await page.waitForFunction((w) => JSON.stringify(Array.from(document.querySelectorAll("#formatNote p"), (p) => p.textContent)) === w, JSON.stringify(want), { timeout: 5000 }).catch(() => {});
  // Notes are filled just after the tool shows (50 ms), so "none" is read once that has passed.
  if (!want.length) await page.waitForTimeout(120);
  const got = await formatNotes(page);
  expect(JSON.stringify(got) === JSON.stringify(want), `${what}: the notes are ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
}
async function formatSave(page, row) {
  await page.evaluate(() => document.getElementById("result")?.replaceChildren());
  const r = await imageDownload(page, row);
  return { name: r.name, bytes: r.bytes, format: bytesFormat(r.bytes) };
}
function expectFormat(r, want, what) {
  expect(r.format === want, `${what} was saved as ${r.format}, not ${want}`);
  expect(r.name.endsWith("." + want), `${what}: ${want} bytes in a file called ${r.name}`);
}
// Every way to write an image answers a WEBP request with a PNG, as in a browser that can't write WEBP.
const withoutWebp = (page) => page.evaluate(() => {
  const p = HTMLCanvasElement.prototype, blob = p.toBlob, url = p.toDataURL;
  p.toBlob = function (cb, type, q) { return blob.call(this, cb, type === "image/webp" ? "image/png" : type, q); };
  p.toDataURL = function (type, q) { return url.call(this, type === "image/webp" ? "image/png" : type, q); };
});
// Writing takes 400 ms, so a check can act meanwhile. window.__begun and window.__writes count the pictures whose writing
// has started and ended.
const slowSaving = (page) => page.evaluate(() => {
  const p = HTMLCanvasElement.prototype, blob = p.toBlob;
  window.__writes = window.__begun = 0;
  p.toBlob = function (cb, ...a) { window.__begun++; return blob.call(this, (b) => setTimeout(() => { window.__writes++; cb(b); }, 400), ...a); };
});
// A file is being written: the waiting line shows and toBlob has been called but hasn't answered.
const formatBusy = (page, T) => page.waitForFunction((w) => document.getElementById("saveStatus").textContent === w && window.__begun > window.__writes, T.waiting, { timeout: 5000 });
const FORMAT_EDITORS = [...IMAGE_EDITORS.filter((e) => e.tool !== "compress-image"),
  { tool: "crop-image", mode: "auto", button: "#cropBtn", prep: dragOnCanvas }];
// The editors with the Format menu (frame batch 6 added Crop, Social Media Crop and Add Border, frame batch 7 Image Color
// Filters, Watermark Adder and Blur Area Tool, as they moved into the frame).
const FORMAT_MENU = ["rotate-image", "resize-image", "crop-image", "social-media-crop", "add-border-to-image",
  "image-color-filters", "watermark-adder", "blur-area-tool"];
// "Format menu (TOOL)" goes through the menu in depth on the first two (it uses Resize's width field and their fixtures);
// the others are covered by "Output format (TOOL)" and "Frame batch 6 editor (TOOL)" / "Frame batch 7 editor (TOOL)".
const FORMAT_MENU_DEEP = ["rotate-image", "resize-image"];
// What each picture becomes, and the note it brings.
const FORMAT_TABLE = [["jpg", "jpg"], ["png", "png"], ["webp", "webp"], ["png named .jpg", "png"], ["gif", "png", "gif_note"], ["svg", "png"],
  ["bmp", "png"], ["avif", "jpg"], ["clear avif", "png"]];
const FORMAT_EDITOR_CASES = FORMAT_EDITORS.map((row) => ({
  name: `Output format (${row.tool})`,
  page: `/${row.tool}/`,
  vendor: [],
  async run(page, lang) {
    const T = FORMAT_TEXT[lang], seen = [];
    let last;
    for (const [type, auto, note] of FORMAT_TABLE) {
      const want = row.tool === "round-image-corners" ? "png" : auto;
      await formatLoad(page, await formatInput(page, type));
      await expectFormatNotes(page, note ? [T[note]] : [], `${row.tool}, ${type}`);
      last = await formatSave(page, row);
      expectFormat(last, want, `${row.tool}: ${type}`);
      seen.push(`${type} to ${want}`);
    }
    const menu = await page.locator("#formatSelect").count();
    expect(menu === (FORMAT_MENU.includes(row.tool) ? 1 : 0), `${row.tool} has ${menu} Format menu(s)`);
    const notes = [];
    if (row.tool === "add-border-to-image") {
      // Rounded corners are transparent: PNG while the radius is above 0, the picture's own format again at 0.
      const jpg = await formatInput(page, "jpg");
      await formatLoad(page, jpg);
      await page.locator("#radiusSlider").fill("20");
      expectFormat(await formatSave(page, row), "png", "a JPG with rounded corners");
      await page.locator("#radiusSlider").fill("0");
      expectFormat(await formatSave(page, row), "jpg", "a JPG with the radius back at 0");
      notes.push("a JPG with a corner radius is a PNG, and a JPG again at radius 0");
    }
    // JPG written by the shared helper: see-through parts on white, half-transparent ones mixed with it.
    const px = await page.evaluate(async () => {
      const c = document.createElement("canvas");
      c.width = 32; c.height = 16;
      const x = c.getContext("2d");
      x.fillStyle = "rgba(0,0,0,0.5)"; x.fillRect(16, 0, 16, 16);
      const out = await orisodEncode(c, "jpg");
      const bmp = await createImageBitmap(out.blob);
      const d = document.createElement("canvas").getContext("2d");
      d.drawImage(bmp, 0, 0);
      return { clear: [...d.getImageData(4, 8, 1, 1).data], half: [...d.getImageData(26, 8, 1, 1).data] };
    });
    expect(isWhite(px.clear) && px.half.slice(0, 3).every((v) => v > 120 && v < 136), `on JPG: transparent is ${px.clear}, half-transparent black ${px.half}`);
    // A browser that can't write WEBP: PNG, named .png, with the note (Round Image Corners: PNG anyway, no note).
    const round = row.tool === "round-image-corners";
    await page.reload({ waitUntil: "load" });
    const webpFile = await formatInput(page, "webp");
    await withoutWebp(page);
    await formatLoad(page, webpFile);
    await expectFormatNotes(page, round ? [] : [T.webp_note], `${row.tool}, WEBP not writable`);
    expectFormat(await formatSave(page, row), "png", `${row.tool}: a WEBP where WEBP can't be written`);
    // A picture too large to write (the browser answers with nothing): the message, no file.
    await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = function (cb) { setTimeout(() => cb(null), 0); }; document.getElementById("result")?.replaceChildren(); });
    let downloads = 0;
    const count = () => { downloads++; };
    page.on("download", count);
    if (row.prep) await row.prep(page);
    await page.click(row.button);
    await page.waitForFunction((m) => Array.from(document.querySelectorAll(".error"), (e) => e.textContent).includes(m), T.failed, { timeout: 10000 });
    const wait = await page.locator("#saveStatus").textContent();
    expect(wait === "" && !downloads && !(await page.locator("#result a[download]").count()), `nothing written: waiting line "${wait}", ${downloads} download(s)`);
    page.off("download", count);
    return `${seen.join(", ")}; ${notes.map((n) => n + "; ").join("")}transparent parts of a JPG rgb(${px.clear.slice(0, 3)}), half-transparent black rgb(${px.half.slice(0, 3)}); ` +
      `no WEBP writing: PNG${round ? ", no note" : ' with "' + T.webp_note + '"'}; nothing written: "${T.failed}", no file; ` +
      [mustFail("JPG bytes named .png", () => expectFormat({ ...last, format: "jpg" }, "png", "test")),
        mustFail("PNG bytes named .jpg", () => expectFormat({ ...last, format: "png", name: "x.jpg" }, "png", "test"))].join("; ");
  },
}));
const FORMAT_MENU_CASES = FORMAT_MENU_DEEP.map((slug) => ({
  name: `Format menu (${slug})`,
  page: `/${slug}/`,
  vendor: [],
  async run(page, lang) {
    const T = FORMAT_TEXT[lang], rotate = slug === "rotate-image";
    const row = FORMAT_EDITORS.find((e) => e.tool === slug), run = row.button, firstControl = rotate ? "rotateLeftBtn" : "width";
    const state = () => page.evaluate(() => {
      const s = document.getElementById("formatSelect");
      return { label: s.labels[0].textContent, options: Array.from(s.options, (o) => [o.value, o.textContent]), value: s.value,
        described: s.getAttribute("aria-describedby"), role: document.getElementById("formatNote").getAttribute("role"), focus: document.activeElement.id };
    });
    const expectMenu = (s, first, value, what) => expect(s.label === T.label && s.value === value && s.described === "formatNote" && s.role === "status" &&
      JSON.stringify(s.options) === JSON.stringify([["auto", first], ["jpg", "JPG"], ["png", "PNG"], ["webp", "WEBP"]]), `${what}: ${JSON.stringify(s)}`);
    for (const [type, first] of [["jpg", T.same], ["png", T.same], ["webp", T.same], ["gif", T.png], ["svg", T.png], ["avif", T.jpg], ["clear avif", T.png]]) {
      await formatLoad(page, await formatInput(page, type));
      const s = await state();
      expectMenu(s, first, "auto", type);
      expect(s.focus === firstControl, `focus after ${type} opened: ${s.focus}`);
    }
    // Chosen by keyboard: PNG to JPG, the note, focus still on the menu, the transparent half white in the file.
    await formatLoad(page, await formatInput(page, "png"));
    if (!rotate) await formatSave(page, row);
    await page.focus("#formatSelect");
    await page.keyboard.press("ArrowDown");
    await expectFormatNotes(page, [T.jpg_note], "JPG chosen for a PNG");
    const picked = await state();
    expectMenu(picked, T.same, "jpg", "JPG chosen");
    expect(picked.focus === "formatSelect", `focus after the choice: ${picked.focus}`);
    expect(rotate || !(await page.locator("#result").innerHTML()), "the PNG result stayed after choosing JPG");
    const rightPixel = (src) => page.evaluate(async (src) => {
      const img = new Image();
      img.src = src || document.getElementById("previewImg").src;
      await img.decode();
      const x = document.createElement("canvas").getContext("2d");
      x.drawImage(img, 0, 0);
      return [...x.getImageData(100, 45, 1, 1).data];
    }, src);
    if (rotate) expect(isWhite(await rightPixel()), "the preview of a JPG doesn't show the white background");
    const jpg = await formatSave(page, row);
    expectFormat(jpg, "jpg", "JPG chosen for a PNG");
    const white = await rightPixel("data:image/jpeg;base64," + jpg.bytes.toString("base64"));
    expect(isWhite(white), `the transparent half saved as JPG is ${white}`);
    await page.selectOption("#formatSelect", "webp");
    await expectFormatNotes(page, [], "WEBP chosen for a PNG");
    const webp = await formatSave(page, row);
    expectFormat(webp, "webp", "WEBP chosen for a PNG");
    const clear = await rightPixel("data:image/webp;base64," + webp.bytes.toString("base64"));
    expect(clear[3] === 0, `the transparent half saved as WEBP is ${clear}`);
    if (rotate) {
      await page.click("#resetBtn");
      expectMenu(await state(), T.same, "webp", "after Reset (the format isn't a rotation)");
    }
    // A GIF as JPG brings both notes. Start over and a refused file put everything back.
    await formatLoad(page, await formatInput(page, "gif"));
    await page.selectOption("#formatSelect", "jpg");
    await expectFormatNotes(page, [T.jpg_note, T.gif_note], "JPG chosen for a GIF");
    await page.click("#startOverBtn");
    expectMenu(await state(), T.same, "auto", "after Start over");
    await expectFormatNotes(page, [], "after Start over");
    await formatLoad(page, await formatInput(page, "gif"));
    await page.selectOption("#formatSelect", "jpg");
    await page.setInputFiles("#fileInput", BATCH3_NOT_IMAGE);
    await page.waitForFunction((m) => document.getElementById("errorMsg").textContent === m, T.refused, { timeout: 10000 });
    expectMenu(await state(), T.same, "auto", "after a refused file");
    await expectFormatNotes(page, [], "after a refused file");
    // Wider than a WEBP can be (16,383 px): the whole picture as PNG, with the note before saving.
    const wide = { name: "wide.png", mimeType: "image/png", buffer: await fixtureImage(page, rotate ? 16400 : 400, 4, "image/png") };
    await formatLoad(page, wide);
    await page.selectOption("#formatSelect", "webp");
    if (!rotate) await page.fill("#width", "16400");
    await expectFormatNotes(page, [T.webp_note], "a WEBP 16,400 px wide");
    const big = await formatSave(page, row);
    expectFormat(big, "png", "a WEBP 16,400 px wide");
    expect(pngSize(big.bytes)[0] === 16400, `saved ${pngSize(big.bytes)[0]} px wide, not 16,400`);
    // Where WEBP can't be written the menu doesn't offer it.
    await page.reload({ waitUntil: "load" });
    const webpFile = await formatInput(page, "webp");
    await withoutWebp(page);
    await formatLoad(page, webpFile);
    const none = await state();
    expect(none.options.map((o) => o[0]).join() === "auto,jpg,png" && none.options[0][1] === T.png, `without WEBP writing: ${JSON.stringify(none.options)}`);
    // Saving: the waiting line, a second click ignored with the focus kept, and Start over, which drops the file.
    await slowSaving(page);
    let downloads = 0;
    page.on("download", () => { downloads++; });
    const busy = async () => {
      await formatBusy(page, T);
      return page.evaluate(() => ({ role: document.getElementById("saveStatus").getAttribute("role"), focus: document.activeElement.id, writes: window.__writes }));
    };
    const start = async () => { await page.focus(run); await page.keyboard.press("Enter"); return busy(); };
    const saving = await start();
    await page.keyboard.press("Enter");
    expect(saving.role === "status" && saving.focus === run.slice(1), `while saving: ${JSON.stringify(saving)}`);
    await page.waitForFunction(() => document.getElementById("saveStatus").textContent === "" && window.__writes === 1, null, { timeout: 5000 });
    await start();
    await page.click("#startOverBtn");
    expect(await page.locator("#saveStatus").textContent() === "", "the waiting line stayed after Start over");
    await page.waitForFunction(() => window.__writes === 2, null, { timeout: 5000 });
    await page.waitForTimeout(150); // a late download would have started by now
    const late = await page.evaluate(() => ({ frame: document.getElementById("toolFrame").dataset.state, result: document.getElementById("result") ? document.getElementById("result").children.length : 0 }));
    expect(late.frame === "idle" && late.result === 0 && downloads === (rotate ? 1 : 0), `Start over while saving: ${JSON.stringify(late)}, ${downloads} download(s)`);
    return `"${T.label}": ${[T.same, T.png, T.jpg].join(", ")} by file; JPG by keyboard: the note, transparency rgb(${white.slice(0, 3)}), focus kept; WEBP keeps transparency; ` +
      `${rotate ? "Reset keeps the format; " : "changing the format removes the old result; "}Start over and a refused file put it back; 16,400 px wide saved whole as PNG with the note; ` +
      `"${T.waiting}" while saving, a second press ignored, Start over drops the file; ` +
      mustFail("a menu with another label", () => expectMenu({ ...picked, label: "Type" }, T.same, "jpg", "test"));
  },
}));
const FORMAT_OTHER_CASES = [
  ...["png-to-webp", "jpg-to-webp"].map((slug) => ({
    name: `WEBP that can't be written (${slug})`,
    page: `/${slug}/`,
    vendor: [],
    async run(page, lang) {
      const T = FORMAT_TEXT[lang], type = slug.slice(0, 3);
      const good = await formatInput(page, type);
      const broken = { name: `broken.${type}`, mimeType: good.mimeType, buffer: Buffer.from("not a picture") };
      const state = () => page.evaluate(() => ({ error: document.getElementById("errorMsg").textContent, rows: document.getElementById("results").children.length,
        all: document.getElementById("downloadAllWrap").style.display }));
      const convert = async () => {
        const label = await page.locator("#convertBtn").textContent();
        await page.click("#convertBtn");
        await page.waitForFunction((l) => { const b = document.getElementById("convertBtn"); return !b.disabled && b.textContent === l; }, label, { timeout: 20000 });
        return state();
      };
      await page.setInputFiles("#fileInput", [good, broken]);
      const mixed = await convert();
      expect(mixed.error === T.converting(broken.name) && mixed.rows === 1, `one good file and a broken one: ${JSON.stringify(mixed)}`);
      await page.reload({ waitUntil: "load" });
      await withoutWebp(page);
      await page.setInputFiles("#fileInput", [good, { ...good, name: "second." + type }]);
      const none = await convert();
      const ok = (s) => s.error === T.webp_error && s.rows === 0 && s.all !== "block";
      expect(ok(none), `without WEBP writing: ${JSON.stringify(none)}`);
      return `a broken file: "${mixed.error}", the good one converted; WEBP not writable: "${none.error}", no results and no Download All; ` +
        mustFail("a PNG offered as WEBP", () => expect(ok({ ...none, rows: 2 }), "x"));
    },
  })),
  {
    name: "Compress Image transparency and GIF notes",
    page: "/compress-image/",
    vendor: [],
    async run(page, lang) {
      const T = FORMAT_TEXT[lang];
      for (const [type, want] of [["jpg", []], ["bmp", []], ["png", [T.compress_note]], ["webp", [T.compress_note]], ["svg", [T.compress_note]],
        ["avif", [T.compress_note]], ["gif", [T.compress_note, T.gif_note]]]) {
        await formatLoad(page, await formatInput(page, type));
        await expectFormatNotes(page, want, type);
        expectFormat(await formatSave(page, IMAGE_EDITORS.find((e) => e.tool === "compress-image")), "jpg", type);
      }
      await page.click("#startOverBtn");
      await expectFormatNotes(page, [], "after Start over");
      // Moving the quality while a file is being made drops that file.
      await formatLoad(page, await formatInput(page, "png"));
      await slowSaving(page);
      await page.click("#compressBtn");
      await formatBusy(page, T);
      await page.locator("#quality").fill("20");
      await page.waitForFunction(() => window.__writes === 1, null, { timeout: 5000 });
      await page.waitForTimeout(150);
      const left = await page.evaluate(() => [document.getElementById("result").children.length, document.getElementById("saveStatus").textContent]);
      expect(left[0] === 0 && left[1] === "", `the quality changed while compressing: ${JSON.stringify(left)}`);
      return `"${T.compress_note}" for PNG, WEBP, SVG, AVIF and GIF (which adds "${T.gif_note}"), none for JPG and BMP; every result a JPG; ` +
        "a quality change while compressing leaves no result";
    },
  },
  {
    // An editor outside the frame: another picture opened while one is being saved drops the first file.
    name: "Another picture while saving (Image Color Filters)",
    page: "/image-color-filters/",
    vendor: [],
    async run(page, lang) {
      const T = FORMAT_TEXT[lang];
      await formatLoad(page, await formatInput(page, "png"));
      const next = await formatInput(page, "jpg");
      await slowSaving(page);
      const names = [];
      page.on("download", (d) => names.push(d.suggestedFilename()));
      await page.click("#downloadBtn");
      await formatBusy(page, T);
      await formatLoad(page, next);
      await page.waitForFunction(() => window.__writes >= 1, null, { timeout: 5000 });
      const r = await formatSave(page, { mode: "auto", button: "#downloadBtn" });
      expectFormat(r, "jpg", "the second picture");
      expect(names.length === 1 && names[0].startsWith("photo-jpg"), `downloads: ${names.join(", ")}`);
      return `only the second picture was saved (${names[0]})`;
    },
  },
];
// Run as their own CI job (--group image-formats), so they don't add to the smoke job's time.
const FORMAT_CASES = [...FORMAT_EDITOR_CASES, ...FORMAT_MENU_CASES, ...FORMAT_OTHER_CASES];
const FILE_NAME_IMAGE_CASES = [...IMAGE_EDITORS, ...IMAGE_CONVERTERS].map((row) => ({
  name: `Download file names (${row.tool})`,
  page: `/${row.tool}/`,
  vendor: [],
  async run(page, lang) {
    const type = row.input || "png";
    const word = row.words ? row.words[lang === "es" ? 1 : 0] : null;
    const want = (w) => `${FILE_NAME_IMAGE_INPUT}${w ? "-" + w : ""}-orisod.${row.ext}`;
    const once = async (stem, extra) => {
      await page.evaluate(() => { for (const id of ["result", "results"]) document.getElementById(id)?.replaceChildren(); });
      const file = await imageInput(page, type, stem);
      await page.setInputFiles("#fileInput", file);
      // Editors say "<name> loaded" once the picture is ready (that's when they keep its name): in the upload zone, or on
      // frame pages (where the zone hides once a file is open) in the active frame's #fileStatus line.
      if (!row.input) await page.waitForFunction((n) => (document.getElementById("fileStatus") || document.getElementById("dropzoneText")).textContent.includes(n), file.name, { timeout: 30000 });
      return imageDownload(page, extra ? { ...row, ...extra } : row);
    };
    const first = await once(FILE_NAME_IMAGE_INPUT);
    // Compress and Resize Image show the picture's own name in their result card (unchanged), not the download's.
    const shownInput = row.showsInput ? first.shown : undefined;
    if (row.showsInput) {
      expect(first.shown === FILE_NAME_IMAGE_INPUT + ".PNG", `${row.tool}: the result shows "${first.shown}", not the picture's own name`);
      delete first.shown;
    }
    expectFileName(first, want(word), row.tool);
    const magic = { jpg: "ffd8", png: "89504e47", webp: "52494646" }[row.ext];
    expect(first.bytes.subarray(0, magic.length / 2).toString("hex") === magic, `${first.name} isn't a .${row.ext} file`);
    const notes = [];
    if (!row.input) {
      // The output is a type the editor accepts: its name fed back must stay the same.
      const again = await once(want(word).slice(0, -(row.ext.length + 1)) + "." + row.ext.toUpperCase());
      if (row.showsInput) delete again.shown;
      expectFileName(again, want(word), `${row.tool}, the output name fed back`);
      notes.push(`fed back it stays ${again.name}`);
    }
    if (row.also) {
      const w2 = row.also.words[lang === "es" ? 1 : 0];
      const other = await once(FILE_NAME_IMAGE_INPUT, { prep: row.also.prep });
      expectFileName(other, want(w2), `${row.tool}, ${w2}`);
      notes.push(`the other shape gives ${other.name}`);
    }
    const old = mustFail("the old name", () => expectFileName({ ...first, name: `${FILE_NAME_IMAGE_INPUT}.${row.ext}` }, want(word), "test"));
    return `${FILE_NAME_IMAGE_INPUT}${imageExt[type] ? "." + imageExt[type] : " (no extension)"} became ${first.name}` +
      `${first.shown !== undefined ? " (shown as text in the result)" : shownInput ? ` (the result shows the picture's name, ${shownInput}, as text)` : ""}${notes.length ? "; " + notes.join("; ") : ""}; ${old}`;
  },
}));
// Download All on a batch converter: two inputs with different names, one file per input, each named from its own.
FILE_NAME_IMAGE_CASES.push({
  name: "Download file names (WEBP to JPG, Download All)",
  page: "/webp-to-jpg/",
  vendor: [],
  async run(page) {
    const a = await imageInput(page, "webp", FILE_NAME_IMAGE_INPUT);
    const b = { ...(await imageInput(page, "webp", "Second photo.v2")), name: "Second photo.v2.webp" };
    await page.setInputFiles("#fileInput", [a, b]);
    await page.click("#convertBtn");
    await page.locator("#results a[download]").nth(1).waitFor({ timeout: 30000 });
    const rows = await page.$$eval("#results a[download]", (links) => links.map((l) => l.getAttribute("download")));
    const shown = await page.$$eval("#results .result-filename", (els) => els.map((e) => e.textContent));
    await page.locator("#downloadAllBtn").waitFor({ state: "visible", timeout: 10000 });
    const saved = [];
    page.on("download", (d) => saved.push(d.suggestedFilename()));
    await page.click("#downloadAllBtn");
    for (let i = 0; i < 40 && saved.length < 2; i++) await page.waitForTimeout(250);
    const want = [`${FILE_NAME_IMAGE_INPUT}-orisod.jpg`, "Second photo.v2-orisod.jpg"];
    const expectAll = (got, what) => expect(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
    expectAll(rows, "the row links");
    expectAll(shown, "the names shown in the rows");
    expectAll(saved, "Download All saved");
    return `Download All saved ${saved.join(" and ")} (the rows show and link the same names); ` +
      mustFail("one name for both", () => expectAll([want[0], want[0]], "test"));
  },
});

// Download file names, PR 4: tools that make zips or several files. Every zip is read back with the page's own
// JSZip, and its name and every entry name are checked; page and image numbers are padded to at least 2 digits and
// to the total's width, so a 12-page PDF gives page-01 to page-12, in order when sorted.
const FILE_NAME_ZIP_INPUT = "Contrato año 2026 ☕";
// The entry names of a zip, in its own order, read with the vendored JSZip the page loaded; `text` reads one entry.
async function jszipRead(page, bytes, text) {
  return page.evaluate(async ([b64, text]) => {
    const zip = await JSZip.loadAsync(b64, { base64: true });
    return { names: Object.keys(zip.files), text: text ? await zip.file(text).async("string") : null };
  }, [bytes.toString("base64"), text || null]);
}
async function savedFrom(page, click) {
  const [d] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), click()]);
  return { name: d.suggestedFilename(), bytes: await readFile(await d.path()) };
}
function expectNames(got, want, what) {
  expect(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
}
const twelvePages = () => fixturePdf("Page", Array.from({ length: 12 }, (_, i) => String(i + 1)));
const pdfInput = (stem, buffer) => ({ name: stem + ".PDF", mimeType: "application/pdf", buffer });
const numbered = (word, ext, nums) => nums.map((n) => `${FILE_NAME_ZIP_INPUT}-${word}-${String(n).padStart(2, "0")}-orisod.${ext}`);
const sortedNote = (names) => mustFail("unpadded numbers", () => expectNames([...names].map((n) => n.replace(/-0(\d)-/, "-$1-")).sort(), [...names].map((n) => n.replace(/-0(\d)-/, "-$1-")), "test"));
const FILE_NAME_ZIP_CASES = [
  {
    name: "Download file names (Split PDF)",
    page: "/split-pdf/",
    vendor: [],
    async run(page, lang) {
      const es = lang === "es";
      await page.setInputFiles("#fileInput", pdfInput(FILE_NAME_ZIP_INPUT, twelvePages()));
      await page.locator("#splitAllBtn").waitFor({ state: "visible", timeout: 30000 });
      await page.click("#splitAllBtn");
      const link = page.locator("#result a[download]");
      await link.waitFor({ timeout: 60000 });
      const zipName = `${FILE_NAME_ZIP_INPUT}-${es ? "dividido" : "split"}-orisod.zip`;
      expect(await link.getAttribute("download") === zipName, `the link's download attribute is ${await link.getAttribute("download")}`);
      expect(await page.textContent("#result .result-filename") === zipName, "the result doesn't show the zip's name as text");
      const zip = await savedFrom(page, () => link.click());
      expect(zip.name === zipName, `the ZIP is called ${zip.name}, not ${zipName}`);
      const { names } = await jszipRead(page, zip.bytes);
      const want = numbered(es ? "pagina" : "page", "pdf", Array.from({ length: 12 }, (_, i) => i + 1));
      expectNames(names, want, `${zipName} holds`);
      expectNames([...names].sort(), want, "sorted by name, the entries");
      // One range, one file.
      await page.fill("#rangeInput", "2-3");
      await page.click("#extractBtn");
      const one = page.locator("#result a[download]");
      await one.waitFor({ timeout: 30000 });
      const extracted = `${FILE_NAME_ZIP_INPUT}-${es ? "extraido" : "extracted"}-orisod.pdf`;
      const got = await savedFrom(page, () => one.click());
      expect(got.name === extracted && await page.textContent("#result .result-filename") === extracted, `the extracted PDF is called ${got.name}`);
      return `${zipName} holds ${want[0]} to ${want[11]} (in order when sorted); pages 2-3 gave ${got.name}; ${sortedNote(want)}`;
    },
  },
  {
    name: "Download file names (PDF to JPG)",
    page: "/pdf-to-jpg/",
    vendor: [],
    async run(page, lang) {
      const es = lang === "es", word = es ? "pagina" : "page";
      const convert = async (file, n) => {
        await page.setInputFiles("#fileInput", file);
        await page.locator("#convertBtn:not([disabled])").waitFor({ timeout: 30000 });
        await page.click("#convertBtn");
        await page.waitForFunction((n) => document.querySelectorAll("#resultsGrid .result-item a[download]").length === n && !document.getElementById("convertBtn").disabled, n, { timeout: 90000 });
      };
      await convert(pdfInput(FILE_NAME_ZIP_INPUT, twelvePages()), 12);
      const all = numbered(word, "jpg", Array.from({ length: 12 }, (_, i) => i + 1));
      const shown = await page.$$eval("#resultsGrid .result-item > div", (els) => els.map((e) => e.textContent));
      expectNames(shown, all, "the names shown under the pages");
      const zip = await savedFrom(page, () => page.click("#downloadAllBtn"));
      const zipName = `${FILE_NAME_ZIP_INPUT}-${es ? "paginas" : "pages"}-orisod.zip`;
      expect(zip.name === zipName, `the ZIP is called ${zip.name}, not ${zipName}`);
      const { names } = await jszipRead(page, zip.bytes);
      expectNames(names, all, `${zipName} holds`);
      expectNames([...names].sort(), all, "sorted by name, the entries");
      // One page's own JPG.
      const seventh = page.locator("#resultsGrid .result-item a[download]").nth(6);
      const single = await savedFrom(page, () => seventh.click());
      expect(single.name === all[6] && await seventh.getAttribute("download") === all[6], `page 7 saves as ${single.name}`);
      // The selected pages.
      await page.fill("#rangeInput", "7, 10");
      await page.click("#applyRangeBtn");
      const sel = await savedFrom(page, () => page.click("#downloadSelectedBtn"));
      const selName = `${FILE_NAME_ZIP_INPUT}-${es ? "paginas-seleccionadas" : "pages-selected"}-orisod.zip`;
      expect(sel.name === selName, `the selected pages' ZIP is called ${sel.name}, not ${selName}`);
      expectNames((await jszipRead(page, sel.bytes)).names, [all[6], all[9]], `${selName} holds`);
      // A one-page PDF: no word, no number. A name that is only ".PDF": the fallback word.
      await convert(pdfInput(FILE_NAME_ZIP_INPUT, fixturePdf("Page", ["1"])), 1);
      const onePage = await savedFrom(page, () => page.locator("#resultsGrid .result-item a[download]").click());
      expect(onePage.name === `${FILE_NAME_ZIP_INPUT}-orisod.jpg`, `a one-page PDF gives ${onePage.name}`);
      await convert(pdfInput("", fixturePdf("Page", ["1"])), 1);
      const noName = await savedFrom(page, () => page.locator("#resultsGrid .result-item a[download]").click());
      expect(noName.name === `${es ? "documento" : "document"}-orisod.jpg`, `a file called .PDF gives ${noName.name}`);
      return `${zipName} holds ${all[0]} to ${all[11]}; page 7 alone is ${single.name}; ${selName} holds ${all[6]} and ${all[9]}; ` +
        `a one-page PDF gives ${onePage.name} and a file called .PDF ${noName.name}; ${sortedNote(all)}`;
    },
  },
  {
    name: "Download file names (Extract Images from PDF)",
    page: "/extract-images-from-pdf/",
    vendor: [],
    async run(page, lang) {
      const es = lang === "es";
      const pdf = fixtureImagePdf([{ w: 200, h: 150, iw: 40, ih: 30 }, { w: 200, h: 150, iw: 30, ih: 40 }], [0, 0, 0]);
      await page.setInputFiles("#fileInput", pdfInput(FILE_NAME_ZIP_INPUT, pdf));
      await page.locator("#extractBtn").waitFor({ state: "visible", timeout: 30000 });
      await page.click("#extractBtn");
      await page.locator("#resultsGrid .img-card").nth(1).waitFor({ timeout: 60000 });
      const want = numbered(es ? "imagen" : "image", "png", [1, 2]);
      const zip = await savedFrom(page, () => page.click("#downloadAllBtn"));
      const zipName = `${FILE_NAME_ZIP_INPUT}-${es ? "imagenes" : "images"}-orisod.zip`;
      expect(zip.name === zipName, `the ZIP is called ${zip.name}, not ${zipName}`);
      expectNames((await jszipRead(page, zip.bytes)).names, want, `${zipName} holds`);
      const second = await savedFrom(page, () => page.locator("#resultsGrid .img-card button").nth(1).click());
      expect(second.name === want[1], `the second image saves as ${second.name}, not ${want[1]}`);
      expect(second.bytes.subarray(1, 4).toString("latin1") === "PNG", `${second.name} isn't a PNG`);
      return `${zipName} holds ${want.join(" and ")}; the second image alone is ${second.name}; ` +
        mustFail("an unpadded entry", () => expectNames([want[0], want[1].replace("-02-", "-2-")], want, "test"));
    },
  },
  {
    name: "Download file names (OCR PDF)",
    page: "/ocr-pdf/",
    vendor: [],
    async run(page, lang) {
      await page.setInputFiles("#fileInput", pdfInput(FILE_NAME_ZIP_INPUT, fixturePdf("", OCR_WORDS[lang], { size: 40, winAnsi: true })));
      await page.locator("#ocrBtn").waitFor({ state: "visible", timeout: 30000 });
      await page.click("#ocrBtn");
      const links = page.locator("#result a[download]");
      await links.nth(1).waitFor({ timeout: 120000 });
      const want = [`${FILE_NAME_ZIP_INPUT}-ocr-orisod.pdf`, `${FILE_NAME_ZIP_INPUT}-ocr-orisod.txt`];
      expectNames(await links.evaluateAll((ls) => ls.map((l) => l.getAttribute("download"))), want, "the two links");
      expect(await page.textContent("#result .result-filename") === want[0], "the result doesn't show the PDF's name as text");
      const pdf = await savedFrom(page, () => links.nth(0).click());
      const txt = await savedFrom(page, () => links.nth(1).click());
      expectNames([pdf.name, txt.name], want, "the two downloads");
      expect(pdf.bytes.subarray(0, 5).toString("latin1") === "%PDF-" && txt.bytes.toString("utf-8").includes(OCR_WORDS[lang][0]), "the files aren't the PDF and the text");
      return `saved ${pdf.name} and ${txt.name}; ` + mustFail("the old name", () => expectNames([pdf.name, txt.name.replace("-orisod", "")], want, "test"));
    },
  },
  {
    name: "Download file names (Favicon Generator)",
    page: "/favicon-generator/",
    vendor: [],
    async run(page, lang) {
      await page.setInputFiles("#fileInput", { name: FILE_NAME_ZIP_INPUT + ".PNG", mimeType: "image/png", buffer: await fixtureImage(page, 64, 64, "image/png") });
      await page.locator("#generateBtn:not([disabled])").waitFor({ timeout: 30000 });
      const zip = await savedFrom(page, () => page.click("#generateBtn"));
      const zipName = lang === "es" ? "paquete-favicon-orisod.zip" : "favicon-package-orisod.zip";
      expect(zip.name === zipName, `the ZIP is called ${zip.name}, not ${zipName}`);
      // The entries keep their standard names: browsers look for them, and the snippet links to them.
      const icons = ["favicon.ico", "favicon-16x16.png", "favicon-32x32.png", "apple-touch-icon.png", "android-chrome-192x192.png", "android-chrome-512x512.png"];
      const { names, text } = await jszipRead(page, zip.bytes, "favicon-html-snippet.txt");
      expectNames(names, [...icons, "favicon-html-snippet.txt"], `${zipName} holds`);
      const hrefs = [...text.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
      expectNames(hrefs, icons.map((n) => "/" + n), "the HTML snippet links");
      return `${zipName} holds ${names.join(", ")}; the snippet links /${icons.join(", /")}; ` +
        mustFail("a renamed icon", () => expectNames(hrefs, icons.map((n) => "/" + n.replace("favicon.ico", "favicon-orisod.ico")), "test"));
    },
  },
];

// Download file names, PR 5: generators (no input file: <word>-orisod.<ext>), pasted input (HTML to PDF, Base64) and
// several inputs into one file (named after the first in the final order). Each case checks the saved name.
const FILE_NAME_PHOTO = "Foto año 2026 ☕";
// Clicks something that downloads, and returns the saved file's name and bytes.
const savedName = async (page, click) => (await savedFrom(page, click)).name;
const FILE_NAME_GEN_CASES = [
  {
    name: "Download file names (Calendar generator)",
    page: "/calendar-generator/",
    vendor: [],
    async run(page, lang) {
      const word = lang === "es" ? "calendario" : "calendar";
      const year = await page.inputValue("#yearSelect");
      const first = await savedName(page, () => page.click("#downloadBtn"));
      expect(first === `${word}-${year}-orisod.pdf`, `the ${year} calendar is called ${first}`);
      const other = await page.$$eval("#yearSelect option", (os, y) => os.map((o) => o.value).find((v) => v !== y), year);
      await page.selectOption("#yearSelect", other);
      await page.locator("#downloadBtn:not([disabled])").waitFor({ timeout: 30000 });
      const second = await savedName(page, () => page.click("#downloadBtn"));
      expect(second === `${word}-${other}-orisod.pdf`, `after choosing ${other} the calendar is called ${second}`);
      return `${first}, then ${second} after changing the year; ` +
        mustFail("the old name", () => expect(first.replace("-orisod", "") === `${word}-${year}-orisod.pdf`, "test"));
    },
  },
  {
    name: "Download file names (Hebrew calendar generator)",
    page: "/hebrew-calendar-generator/",
    vendor: [],
    noJspdf: true,
    async run(page, lang) {
      const word = lang === "es" ? "calendario-hebreo" : "hebrew-calendar";
      await page.fill("#citySearchInput", "Jerus");
      const city = page.locator("#citySuggestions .city-suggestion").first();
      await city.waitFor({ timeout: 15000 });
      await city.click();
      const year = await page.inputValue("#hebrewYearSelect");
      const other = await page.$$eval("#hebrewYearSelect option", (os, y) => os.map((o) => o.value).find((v) => v !== y), year);
      await page.selectOption("#hebrewYearSelect", other);
      const name = await savedName(page, () => page.click("#downloadBtn"));
      expect(name === `${word}-${other}-orisod.pdf`, `Hebrew year ${other} is called ${name}`);
      return `Hebrew year ${other} (default ${year}) gave ${name}`;
    },
  },
  {
    name: "Download file names (Handwriting worksheets)",
    page: "/handwriting-worksheets/",
    vendor: [],
    async run(page, lang) {
      const want = lang === "es" ? "ficha-de-caligrafia-orisod.pdf" : "handwriting-worksheet-orisod.pdf";
      await page.fill("#wordsInput", "sol");
      await page.click("#generateBtn");
      const link = page.locator("#result a[download]");
      await link.waitFor({ timeout: 60000 });
      const name = await savedName(page, () => link.click());
      expect(name === want && await page.textContent("#result .result-filename") === want, `the worksheet is called ${name}`);
      return `${name}, shown as text in the result`;
    },
  },
  {
    name: "Download file names (Text to PDF)",
    page: "/text-to-pdf/",
    vendor: [],
    async run(page, lang) {
      const want = lang === "es" ? "texto-orisod.pdf" : "text-orisod.pdf";
      await page.fill("#textInput", "Hola");
      await page.click("#generateBtn");
      const link = page.locator("#result a[download]");
      await link.waitFor({ timeout: 30000 });
      const name = await savedName(page, () => link.click());
      expect(name === want && await page.textContent("#result .result-filename") === want, `the PDF is called ${name}`);
      return `${name}, shown as text in the result`;
    },
  },
  {
    name: "Download file names (QR code generator)",
    page: "/qr-code-generator/",
    vendor: [],
    async run(page, lang) {
      const want = lang === "es" ? "codigo-qr-orisod.png" : "qr-code-orisod.png";
      await page.fill("#textInput", "https://orisod.com/");
      await page.click("#generateBtn");
      const link = page.locator("#result a[download]");
      await link.waitFor({ timeout: 10000 });
      const name = await savedName(page, () => link.click());
      expect(name === want, `the QR code is called ${name}`);
      return name;
    },
  },
  {
    name: "Download file names (Convert to Markdown)",
    page: "/convert-to-markdown/",
    vendor: [],
    async run(page) {
      await page.click('#modeRow [data-mode="html"]');
      await page.fill("#htmlInput", "<h2>Fruit</h2>");
      await page.waitForFunction(() => document.getElementById("markdownOutput").value.includes("Fruit"), null, { timeout: 10000 });
      const name = await savedName(page, () => page.click("#downloadBtn"));
      expect(name === "markdown-orisod.md", `the Markdown file is called ${name}`);
      return name;
    },
  },
  {
    name: "Download file names (Collage maker)",
    page: "/collage-maker/",
    vendor: [],
    async run(page) {
      // Two photos with different names: the collage keeps its own word, in the format chosen.
      await page.setInputFiles("#fileInput", [
        { name: FILE_NAME_PHOTO + ".JPG", mimeType: "image/jpeg", buffer: await fixtureJpeg(page, 40, 30) },
        { name: "Segunda foto.png", mimeType: "image/png", buffer: await fixtureImage(page, 30, 40, "image/png") },
      ]);
      await page.locator("#downloadBtn:not([disabled])").waitFor({ timeout: 10000 });
      const png = await savedFrom(page, () => page.click("#downloadBtn"));
      await page.selectOption("#formatSelect", "jpg");
      await page.locator("#downloadBtn:not([disabled])").waitFor({ timeout: 10000 });
      const jpg = await savedFrom(page, () => page.click("#downloadBtn"));
      expect(png.name === "collage-orisod.png" && png.bytes.subarray(1, 4).toString("latin1") === "PNG", `the PNG collage is ${png.name}`);
      expect(jpg.name === "collage-orisod.jpg" && jpg.bytes[0] === 0xff && jpg.bytes[1] === 0xd8, `the JPG collage is ${jpg.name}`);
      return `two photos gave ${png.name}, and ${jpg.name} in JPG`;
    },
  },
  {
    name: "Download file names (Image to Base64, decode)",
    page: "/image-to-base64/",
    vendor: [],
    async run(page, lang) {
      const word = lang === "es" ? "imagen-decodificada" : "decoded-image";
      await page.click("#decodeTab");
      const decode = async (text) => {
        await page.fill("#base64Input", text);
        await page.click("#decodeBtn");
        const link = page.locator("#decodeResult a[download]");
        await link.waitFor({ timeout: 10000 });
        return savedFrom(page, () => link.click());
      };
      const png = (await fixtureImage(page, 8, 8, "image/png")).toString("base64");
      const jpeg = (await fixtureJpeg(page, 8, 8)).toString("base64");
      const a = await decode(png);
      const b = await decode(jpeg); // raw Base64 with no prefix: the page labels it PNG, the bytes say JPEG
      const c = await decode("data:image/png;base64," + jpeg); // a wrong label: the bytes still win
      expect(a.name === `${word}-orisod.png` && a.bytes[1] === 0x50, `the PNG payload saved as ${a.name}`);
      expect(b.name === `${word}-orisod.jpg` && b.bytes[0] === 0xff, `the JPEG payload saved as ${b.name}`);
      expect(c.name === `${word}-orisod.jpg`, `a JPEG labelled image/png saved as ${c.name}`);
      return `a PNG payload gave ${a.name}, a JPEG payload ${b.name}, and a JPEG labelled image/png ${c.name}`;
    },
  },
  {
    name: "Download file names (HTML to PDF)",
    page: "/html-to-pdf/",
    vendor: [],
    async run(page) {
      const convert = async () => {
        await page.evaluate(() => document.getElementById("result").replaceChildren());
        await page.click("#convertBtn");
        const link = page.locator("#result a[download]");
        await link.waitFor({ timeout: 30000 });
        const name = await savedName(page, () => link.click());
        const shown = await page.textContent("#result .result-filename");
        expect(shown === name, `the result shows ${shown}, the download is ${name}`);
        return name;
      };
      // Pasted HTML (the sample in the box counts the same): "html".
      const pasted = await convert();
      // An uploaded file: its own name. Typing in the box keeps it; pasting HTML into the box forgets it.
      await page.setInputFiles("#fileInput", { name: FILE_NAME_PHOTO + ".HTML", mimeType: "text/html", buffer: Buffer.from("<p>Hola</p>") });
      await page.waitForFunction(() => document.getElementById("htmlInput").value === "<p>Hola</p>", null, { timeout: 10000 });
      const uploaded = await convert();
      await page.focus("#htmlInput");
      await page.keyboard.press("End");
      await page.keyboard.type(" mundo");
      const typed = await convert();
      await page.focus("#htmlInput");
      await page.evaluate(() => {
        const box = document.getElementById("htmlInput"), data = new DataTransfer();
        data.setData("text/plain", "<p>Pegado</p>");
        box.select();
        box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
        box.value = "<p>Pegado</p>";
        box.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const pastedAfter = await convert();
      expect(pasted === "html-orisod.pdf", `pasted HTML gave ${pasted}`);
      expect(uploaded === `${FILE_NAME_PHOTO}-orisod.pdf`, `the uploaded file gave ${uploaded}`);
      expect(typed === uploaded, `typing in the uploaded HTML gave ${typed}`);
      expect(pastedAfter === "html-orisod.pdf", `HTML pasted over the file gave ${pastedAfter}`);
      return `pasted: ${pasted}; uploaded ${FILE_NAME_PHOTO}.HTML: ${uploaded} (also after typing); pasted over it: ${pastedAfter}`;
    },
  },
  ...[["image-to-pdf", "Image to PDF", ".PNG", "image/png", "Segunda foto.webp", "image/webp"],
    ["jpg-to-pdf", "JPG to PDF", ".JPG", "image/jpeg", "Segunda foto.jpeg", "image/jpeg"]].map(([tool, label, ext, mime, second, mime2]) => ({
    name: `Download file names (${label})`,
    page: `/${tool}/`,
    vendor: [],
    async run(page) {
      const pic = async (m) => m === "image/jpeg" ? fixtureJpeg(page, 40, 30) : fixtureImage(page, 40, 30, m);
      const convert = async () => {
        await page.click("#convertBtn");
        const link = page.locator("#result a[download]");
        await link.waitFor({ timeout: 30000 });
        const name = await savedName(page, () => link.click());
        expect(await page.textContent("#result .result-filename") === name, "the result doesn't show the download's name");
        return name;
      };
      // "Segunda foto" is chosen first, so it's first in the list; removing it puts the photo first.
      await page.setInputFiles("#fileInput", [
        { name: second, mimeType: mime2, buffer: await pic(mime2) },
        { name: FILE_NAME_PHOTO + ext, mimeType: mime, buffer: await pic(mime) },
      ]);
      const rows = await page.$$eval("#fileList .file-row span", (s) => s.map((e) => e.textContent));
      expectNames(rows, [`1. ${second}`, `2. ${FILE_NAME_PHOTO}${ext}`], "the file list");
      const first = await convert();
      await page.locator("#fileList .file-row button").first().click();
      const after = await convert();
      expect(first === "Segunda foto-orisod.pdf", `with ${second} first the PDF is ${first}`);
      expect(after === `${FILE_NAME_PHOTO}-orisod.pdf`, `after removing it the PDF is ${after}`);
      return `${second} first: ${first}; after removing it: ${after}`;
    },
  })),
  {
    name: "Download file names (Alternate & Mix pages)",
    page: "/alternate-mix-pages/",
    vendor: [],
    async run(page, lang) {
      const word = lang === "es" ? "intercalado" : "mixed";
      const pdfA = { name: FILE_NAME_PHOTO + ".PDF", mimeType: "application/pdf", buffer: fixturePdf("A", ["1", "2"]) };
      const pdfB = { name: "Segunda.pdf", mimeType: "application/pdf", buffer: fixturePdf("B", ["1", "2"]) };
      // The frame opens once both files are open; Start over empties it between runs (Frame batch 14).
      const mix = async (a, b, reverse = false) => {
        if (await page.locator("#startOverBtn").isVisible()) await page.click("#startOverBtn");
        await page.setInputFiles("#fileInputA", a);
        await page.setInputFiles("#fileInputB", b);
        await page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 30000 });
        if (reverse) await page.check("#reverseCheckbox");
        await page.click("#interleaveBtn");
        const link = page.locator("#result a[download]");
        await link.waitFor({ timeout: 30000 });
        const name = await savedName(page, () => link.click());
        expect(await page.textContent("#result .result-filename") === name, "the result doesn't show the download's name");
        return name;
      };
      const first = await mix(pdfA, pdfB);
      const swapped = await mix(pdfB, pdfA, true);
      expect(first === `${FILE_NAME_PHOTO}-${word}-orisod.pdf`, `File A ${pdfA.name} gave ${first}`);
      expect(swapped === `Segunda-${word}-orisod.pdf`, `with the files swapped (and B reversed) it gave ${swapped}`);
      return `${first}; swapped, with File B reversed: ${swapped}`;
    },
  },
  {
    name: "Download file names (Compare PDFs)",
    page: "/compare-pdfs/",
    vendor: [],
    async run(page, lang) {
      const word = lang === "es" ? "comparado" : "compared";
      const pdfA = { name: FILE_NAME_PHOTO + ".PDF", mimeType: "application/pdf", buffer: fixturePdf("Line", ["one"]) };
      const pdfB = { name: "Segunda.pdf", mimeType: "application/pdf", buffer: fixturePdf("Line", ["two"]) };
      // The frame opens once both files are open; Start over empties it between runs (Frame batch 14).
      const compare = async (a, b) => {
        if (await page.locator("#startOverBtn").isVisible()) await page.click("#startOverBtn");
        await page.setInputFiles("#fileInputA", a);
        await page.setInputFiles("#fileInputB", b);
        await page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 30000 });
        await page.click("#compareBtn");
        await page.locator("#downloadDiffBtn").waitFor({ state: "visible", timeout: 30000 });
        return savedFrom(page, () => page.click("#downloadDiffBtn"));
      };
      const first = await compare(pdfA, pdfB);
      const swapped = await compare(pdfB, pdfA);
      expect(first.name === `${FILE_NAME_PHOTO}-${word}-orisod.txt` && first.bytes.toString("utf-8").includes("- Line one"), `File A ${pdfA.name} gave ${first.name}`);
      expect(swapped.name === `Segunda-${word}-orisod.txt`, `with the files swapped it gave ${swapped.name}`);
      return `${first.name}; swapped: ${swapped.name}`;
    },
  },
];
// EXIF Remover's download link appears together with the clean photo and doesn't move: it used to come first and jump
// down when the photo had loaded above it, away from a click on its way. Each link's place on the page is read the moment
// it's there (before anything else can happen) and on every frame for 600 ms after the last one. window.linkTops holds
// one list of readings per link, in page order. In the 2.0 frame the tool rises 8 px once when it opens (o-rise, when a
// file is chosen), so the readings start when that has ended: it isn't a link being pushed down.
async function watchLinks(page, box) {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.animationName === "o-rise").map((a) => a.finished)));
  await page.evaluate((box) => {
    const result = document.querySelector(box), seen = window.linkTops = [];
    const read = () => result.querySelectorAll("a[download]").forEach((a, i) => (seen[i] ||= []).push(Math.round(a.getBoundingClientRect().top + scrollY)));
    new MutationObserver(read).observe(result, { childList: true });
    (function frame() { read(); requestAnimationFrame(frame); })();
  }, box);
}
const expectStill = (tops, label) => expect(tops.length > 10 && Math.max(...tops) === Math.min(...tops), `${label}: the link moved ${Math.max(...tops) - Math.min(...tops)} px after it appeared`);
const EXIF_LINK_CASE = {
  name: "EXIF Remover (the download link stays where it appears)",
  page: "/exif-remover/",
  vendor: [],
  async run(page) {
    const photo = Buffer.from(await page.evaluate(() => {
      const c = document.createElement("canvas"); c.width = 1500; c.height = 2000;
      const ctx = c.getContext("2d");
      for (let i = 0; i < 300; i++) { ctx.fillStyle = `hsl(${i * 37} 70% 50%)`; ctx.fillRect(i * 131 % 1500, i * 173 % 2000, 200, 150); }
      return c.toDataURL("image/jpeg", 0.9).split(",")[1];
    }), "base64");
    const clean = async (width) => {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => { document.getElementById("result").innerHTML = ""; window.linkTops = []; });
      await page.setInputFiles("#fileInput", { name: "photo.jpg", mimeType: "image/jpeg", buffer: photo });
      await page.locator("#removeBtn:not([disabled])").waitFor({ timeout: 10000 });
      await watchLinks(page, "#result");
      const button = page.locator("#removeBtn");
      await button.scrollIntoViewIfNeeded();
      const b = await button.boundingBox();
      await tap(page, b.x + b.width / 2, b.y + b.height / 2, width === 390);
      await page.locator("#result a[download]").waitFor({ timeout: 10000 });
      await page.waitForTimeout(600);
      return page.evaluate(() => ({ tops: window.linkTops[0] || [], photo: document.querySelector("#result img")?.getBoundingClientRect().height || 0, links: document.querySelectorAll("#result a[download]").length, error: document.getElementById("errorMsg").textContent }));
    };
    let last;
    for (const width of [1280, 390]) {
      last = await clean(width);
      expectStill(last.tops, `at ${width} px`);
      expect(last.photo > 200 && last.links === 1 && !last.error, `at ${width} px: a photo ${last.photo} px high, ${last.links} links, the error "${last.error}"`);
    }
    // If the browser won't decode it ahead, the photo still shows; if it can't be shown at all, the page says so and the link is there.
    await page.evaluate(() => { HTMLImageElement.prototype.decode = async function () { await new Promise((done) => { this.onload = this.onerror = done; }); throw new DOMException("x", "EncodingError"); }; });
    const undecoded = await clean(1280);
    expectStill(undecoded.tops, "not decoded ahead");
    expect(undecoded.photo > 200 && !undecoded.error, "not decoded ahead: the photo isn't shown");
    // It starts like a JPG, because the format helper refuses a file whose bytes aren't an image's.
    await page.evaluate(() => { const real = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function (done, type, q) { real.call(this, () => done(new Blob([new Uint8Array([0xff, 0xd8, 0xff]), "not a photo"], { type })), type, q); }; });
    const broken = await clean(1280);
    expectStill(broken.tops, "a photo that can't be shown");
    expect(!broken.photo && broken.links === 1 && broken.error, `a photo that can't be shown: ${broken.photo} px high, ${broken.links} links, the error "${broken.error}"`);
    return `the link and the photo (${Math.round(last.photo)} px high at 390 px) appear together, by click and by tap, and the link stays put for 600 ms (${last.tops.length} readings); without decoding ahead too; a photo that can't be shown leaves the message and the link; ` +
      mustFail("a link pushed down", () => expectStill([...last.tops, last.tops[0] + 1000], "negative"));
  },
};

// The same for PDF to JPG, where each page's picture sits above its own link and the pages come one after another.
const PDF_TO_JPG_LINK_CASE = {
  name: "PDF to JPG (the download links stay where they appear)",
  page: "/pdf-to-jpg/",
  vendor: [PDFJS, PDFJS_WORKER],
  worker: PDFJS_WORKER,
  async run(page) {
    const pdf = fixturePdf("Fixture", ["page 1", "page 2", "page 3", "page 4", "page 5"]);
    const convert = async (width, label) => {
      await page.setViewportSize({ width, height: 844 });
      await page.setInputFiles("#fileInput", { name: "five.pdf", mimeType: "application/pdf", buffer: pdf });
      await page.locator("#convertBtn:not([disabled])").waitFor({ timeout: 10000 });
      await watchLinks(page, "#resultsGrid");
      const button = page.locator("#convertBtn");
      await button.scrollIntoViewIfNeeded();
      const b = await button.boundingBox();
      await tap(page, b.x + b.width / 2, b.y + b.height / 2, width === 390);
      await page.waitForFunction(() => document.querySelectorAll("#resultsGrid a[download]").length === 5 && !document.getElementById("convertBtn").disabled, null, { timeout: 60000 });
      await page.waitForTimeout(600);
      const got = await page.evaluate(() => ({ tops: window.linkTops, error: document.getElementById("errorMsg").textContent,
        cards: [...document.querySelectorAll("#resultsGrid .result-item")].map((c) => ({ photo: c.querySelector("img")?.getBoundingClientRect().height || 0, text: c.textContent })) }));
      expect(got.tops.length === 5, `${label}: ${got.tops.length} links watched, not 5`);
      got.tops.forEach((tops, i) => expectStill(tops, `${label}, page ${i + 1}`));
      expect(got.cards.every((c, i) => c.text.includes(`five-`) && c.text.includes(`${i + 1}-orisod.jpg`)) && !got.error, `${label}: the cards read ${JSON.stringify(got.cards)}, the error "${got.error}"`);
      return got;
    };
    let last;
    for (const width of [1280, 390]) {
      last = await convert(width, `at ${width} px`);
      expect(last.cards.every((c) => c.photo > 100), `at ${width} px: the pictures are ${last.cards.map((c) => c.photo).join(", ")} px high`);
    }
    // If the browser won't decode them ahead, the pictures still show; one that can't be shown leaves its name and its link.
    await page.evaluate(() => { HTMLImageElement.prototype.decode = async function () { await new Promise((done) => { this.onload = this.onerror = done; }); throw new DOMException("x", "EncodingError"); }; });
    expect((await convert(1280, "not decoded ahead")).cards.every((c) => c.photo > 100), "not decoded ahead: a picture isn't shown");
    await page.evaluate(() => { const real = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function (done, type, q) { real.call(this, () => done(new Blob(["not a picture"], { type })), type, q); }; });
    expect((await convert(1280, "pictures that can't be shown")).cards.every((c) => !c.photo), "pictures that can't be shown: one takes up space");
    return `5 links appear together with their pictures (${Math.round(last.cards[0].photo)} px high at 390 px), by click and by tap, and stay put for 600 ms after the last; without decoding ahead too; a picture that can't be shown leaves its name and its link; ` +
      mustFail("a link pushed down", () => expectStill([...last.tops[0], last.tops[0][0] + 160], "negative"));
  },
};

// One of the calendar's religion switches: what the preview shows month by month, and what the PDF holds, read as
// { date, name }, in the given years (or all). The dates themselves are checked by scripts/tests/calendar_dates.test.mjs.
const religionCase = ({ name, part, input, years: only, perYear }) => ({
  name,
  page: "/calendar-generator/",
  vendor: ["/assets/vendor/pdf-lib/1.17.1/pdf-lib.min.js"],
  noJspdf: true,
  async run(page, lang) {
    const data = JSON.parse(await readFile(`${REPO_ROOT}/assets/data/calendar/religious-dates${lang === "es" ? ".es" : ""}.json`, "utf-8"))[part];
    const offered = await page.$$eval("#yearSelect option", (os) => os.map((o) => o.value));
    expect(offered.length === 17, `the page offers ${offered.length} years, not 17`);
    const years = only || offered;
    expect(years.every((y) => data[y].length === perYear), `dates in the data per year: ${years.map((y) => `${y}: ${data[y].length}`).join(", ")}`);
    const wanted = (year) => [...data[year]].sort((a, b) => a.date.localeCompare(b.date));
    const preview = () => page.evaluate(() => {
      const year = document.getElementById("yearSelect").value, found = [];
      const home = document.getElementById("previewMonthLabel").textContent;
      for (let m = 0; m < 12; m++) {
        for (const e of document.querySelectorAll("#monthPreview .evt")) found.push({ label: document.getElementById("previewMonthLabel").textContent, day: e.parentElement.querySelector(".num").textContent, name: e.textContent });
        document.getElementById("nextMonthBtn").click();
      }
      if (document.getElementById("previewMonthLabel").textContent !== home) throw new Error("12 months on isn't the same month");
      return { year, home, found };
    });
    const MONTHS = lang === "es" ? ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"]
      : ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    const dated = (heading, day, name) => {
      const [month, year] = heading.split(" ");
      expect(MONTHS.includes(month), `no month in "${heading}"`);
      return { date: `${year}-${String(MONTHS.indexOf(month) + 1).padStart(2, "0")}-${day.padStart(2, "0")}`, name };
    };
    const inPreview = async () => (await preview()).found.map((f) => dated(f.label, f.day, f.name));
    // What the PDF prints for an entry: its whole name, and " *" after an Islamic date.
    const printed = (list) => list.map((e) => ({ ...e, name: e.name + (part === "islamic" ? " *" : "") }));
    // Each page of the PDF is written in order: the month, the weekdays, then each day's number followed by its events, and
    // at the foot of a page with Islamic dates the line that explains the asterisk, which starts with "* ".
    const inPdf = async (pdf) => {
      const bytes = await pdf();
      const found = [];
      const notes = [], months = new Set();
      let heading = "", day = "";
      for (const line of pdfText(bytes).trim().split("\n")) {
        if (/^\S+ \d{4}$/.test(line)) { heading = line; day = ""; }
        else if (/^\d{1,2}$/.test(line)) day = line;
        else if (line.startsWith("* ")) notes.push(heading);
        else if (day) { months.add(heading); found.push(dated(heading, day, line)); }
      }
      expect(notes.join() === (part === "islamic" ? [...months].join() : ""), `the note on approximate dates is in "${notes.join()}"; the dates are in "${[...months].join()}"`);
      expect(heading.startsWith(MONTHS[11]), `the PDF's last month is "${heading}"`);
      return found;
    };
    const downloaded = async () => (await savedFrom(page, () => page.click("#downloadBtn"))).bytes;
    // The same file, read when the page hands it to the browser instead of being downloaded: Chromium drops a page's 11th
    // download within a second (a reload doesn't start the count again), and 17 years can be that fast.
    const handedOver = async () => Buffer.from(await page.evaluate(() => new Promise((done, fail) => {
      setTimeout(() => fail(new Error(`no PDF after 30 s; the page says "${document.getElementById("genError").textContent}"`)), 30000);
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        HTMLAnchorElement.prototype.click = click;
        fetch(this.href).then((r) => r.arrayBuffer()).then((buf) => {
          let bin = "";
          for (const byte of new Uint8Array(buf)) bin += String.fromCharCode(byte);
          done(btoa(bin));
        }, fail);
      };
      document.getElementById("downloadBtn").click();
    })), "base64");
    const byDate = (list) => JSON.stringify([...list].sort((a, b) => a.date.localeCompare(b.date)));
    const same = (got, want, label) => expect(byDate(got) === JSON.stringify(want), `${label}: ${byDate(got)}, not ${JSON.stringify(want)}`);
    const toggle = page.locator(`label.switch:has(${input})`);
    let last;
    await page.locator("#monthPreview .mp-cell").first().waitFor({ timeout: 30000 });
    same(await inPreview(), [], "switched off, the preview");
    same(await inPdf(downloaded), [], "switched off, the PDF");
    await toggle.click();
    for (const year of years) {
      await page.selectOption("#yearSelect", year);
      same(await inPreview(), wanted(year), `${year}, the preview`);
      last = await inPdf(handedOver);
      same(last, printed(wanted(year)), `${year}, the PDF`);
    }
    same(await inPdf(downloaded), last, "the last year, the downloaded PDF");
    await toggle.click();
    same(await inPreview(), [], "switched off again, the preview");
    same(await inPdf(downloaded), [], "switched off again, the PDF");
    return `${years.length} years, ${years.length * perYear} dates, each on its day in the preview and the PDF (${last.map((e) => `${e.date} ${e.name}`).join(", ")}), none with the switch off; ` +
      [mustFail("a date a day late", () => same(last.map((e, i) => (i ? e : { ...e, date: e.date.slice(0, 8) + "28" })), printed(wanted(years.at(-1))), "negative")),
        mustFail("a date missing", () => same(last.slice(1), printed(wanted(years.at(-1))), "negative"))].join("; ");
  },
});
const HINDU_CASE = religionCase({ name: "Calendar generator (Hindu dates)", part: "hindu", input: "#tglHindu", perYear: 3 });
// The years in which Ramadan begins twice (2030) and Eid al-Fitr comes twice (2033).
const ISLAMIC_CASE = religionCase({ name: "Calendar generator (Islamic dates, twice in a year)", part: "islamic", input: "#tglIslamic", years: ["2030", "2033"], perYear: 5 });

// Merge PDF scrolls a new result into view, smoothly, a moment after it appears (oFrameReveal). Since pdf-lib loads
// on demand, a merge clicked right after adding finishes later, about when that scroll starts, and a click on the
// download link while the page scrolls can land where the link was (no download). So wait for the link, then
// until the page has stopped scrolling.
async function settledMergeLink(page, link) {
  await link.waitFor({ timeout: 30000 });
  await page.waitForTimeout(900);
  await page.waitForFunction(() => new Promise((done) => { const y = scrollY; setTimeout(() => done(scrollY === y), 200); }), null, { timeout: 10000 });
}

// Download file names, PR 6 (orisod-2): Merge PDF is named after the first PDF in the final order (after reordering
// and after removing the first one); the WhatsApp QR download has a fixed name that never carries what was typed.
const FILE_NAME_PR6_CASES = [
  {
    name: "Download file names (Merge PDF)",
    page: "/merge-pdf/",
    vendor: [],
    async run(page, lang) {
      const word = lang === "es" ? "unido" : "merged";
      const pdf = (name, label) => ({ name, mimeType: "application/pdf", buffer: fixturePdf(label, ["1"]) });
      const merge = async () => {
        await page.click("#mergeBtn");
        const link = page.locator("#result a[download]");
        await settledMergeLink(page, link);
        const name = await savedName(page, () => link.click());
        expect(await page.textContent("#result .result-filename") === name, "the result doesn't show the download's name");
        return name;
      };
      const rows = () => page.$$eval("#fileList .name", (ns) => ns.map((n) => n.textContent));
      await page.setInputFiles("#fileInput", [pdf("Tercera.pdf", "C"), pdf(FILE_NAME_INPUT + ".PDF", "A"), pdf("Segunda.pdf", "B")]);
      await page.locator("#fileList > li").nth(2).waitFor();
      const first = await merge();
      await page.locator("#fileList > li").nth(1).locator(".move-up").click();
      const reordered = await rows();
      const afterMove = await merge();
      await page.locator("#fileList > li").first().locator(".file-btn").nth(2).click();
      const removed = await rows();
      const afterRemove = await merge();
      expectNames(reordered, [FILE_NAME_INPUT + ".PDF", "Tercera.pdf", "Segunda.pdf"], "after moving it up, the list");
      expectNames(removed, ["Tercera.pdf", "Segunda.pdf"], "after removing the first, the list");
      expect(first === `Tercera-${word}-orisod.pdf`, `with Tercera.pdf first the PDF is ${first}`);
      expect(afterMove === `${FILE_NAME_INPUT}-${word}-orisod.pdf`, `after moving ${FILE_NAME_INPUT}.PDF to the top the PDF is ${afterMove}`);
      expect(afterRemove === `Tercera-${word}-orisod.pdf`, `after removing it the PDF is ${afterRemove}`);
      return `${first}; moved to the top: ${afterMove}; first removed: ${afterRemove}`;
    },
  },
  {
    name: "Download file names (WhatsApp link generator)",
    page: "/whatsapp-link-generator/",
    vendor: [],
    async run(page) {
      await waCountry(page, "GB");
      await waNumber(page, "07400 123456");
      await page.fill("#messageInput", FILE_NAME_INPUT);
      const { name } = await qrDownload(page);
      const typed = ["7400", "123456", "447400", "Contrato", "2026", "☕", "año"];
      const check = (n) => {
        expect(n === "whatsapp-qr-orisod.png", `the QR code is called ${n}`);
        for (const s of typed) expect(!n.includes(s), `the QR name ${n} contains "${s}"`);
      };
      check(name);
      return `with +44 7400 123456 and "${FILE_NAME_INPUT}" typed in, the QR code saved as ${name}; ` +
        mustFail("a name with the number", () => check("whatsapp-qr-447400123456-orisod.png"));
    },
  },
];

// Merge PDF's lazy PDF.js and pdf-lib: their status and error strings, their timeout, and helpers for the
// "Lazy PDF.js" and "Lazy pdf-lib" cases.
const LAZY_TEXT = {
  en: { mergeFail: "Could not merge these PDFs. Make sure none of them are password-protected or corrupted.",
    loading: "Loading previews\u2026", fail: "Previews could not be loaded. You can still merge the files. To try again, check your connection and add another file.",
    libFail: "The tool for merging PDFs could not load. Check your connection and try again.", merge: "Merge PDFs", merging: "Merging...", done: "Done. Ready to download." },
  es: { mergeFail: "No se pudieron unir estos PDF. Asegúrate de que ninguno esté protegido con contraseña o dañado.",
    loading: "Cargando vistas previas\u2026", fail: "No se pudieron cargar las vistas previas. Aun así, puedes unir los archivos. Para intentarlo de nuevo, revisa tu conexión y añade otro archivo.",
    libFail: "No se pudo cargar la herramienta para unir archivos PDF. Revisa tu conexión y vuelve a intentarlo.", merge: "Unir PDF", merging: "Uniendo...", done: "Listo para descargar." },
};
const LAZY_TIMEOUT_MS = 60000;
const lazyPdf = (stem, pages) => ({ name: stem + ".pdf", mimeType: "application/pdf", buffer: fixturePdf(stem, Array.from({ length: pages }, (_, i) => String(i + 1))) });
function lazyCounts(requests) {
  const n = (p) => requests.filter((u) => u === SITE + p).length;
  return { pdfjs: n(PDFJS), worker: n(PDFJS_WORKER), pdflib: n(PDFLIB) };
}
// Records every text the status line shows (with its aria-busy then), so a short "Loading previews..." isn't missed.
async function lazyWatchStatus(page) {
  await page.evaluate(() => {
    const el = document.getElementById("progressMsg");
    window.__lazySaid = [];
    window.__lazyBusy = [];
    new MutationObserver(() => {
      window.__lazySaid.push(el.textContent);
      window.__lazyBusy.push([el.textContent, el.getAttribute("aria-busy")]);
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
}
// The status line is a polite live region (role="status", nothing assertive) that says "Loading previews..." once
// however many files are added while PDF.js loads, and only "Done" of a merge is announced: each file's
// "Processing ..." line is written while the region is aria-busy.
function expectLiveStatus(s, lang) {
  expect(s.role === "status" && s.live === null && s.atomic === null, `the status line has role ${s.role}, aria-live ${s.live}, aria-atomic ${s.atomic}`);
  const loading = s.said.filter((x) => x === LAZY_TEXT[lang].loading).length;
  expect(loading === 1, `"${LAZY_TEXT[lang].loading}" was written ${loading} times (${JSON.stringify(s.said)})`);
  const processing = s.busy.filter(([x]) => x.startsWith(lang === "es" ? "Procesando " : "Processing "));
  expect(processing.length > 0 && processing.every(([, b]) => b === "true"), `"Processing" lines not under aria-busy: ${JSON.stringify(s.busy)}`);
  const done = s.busy.filter(([x]) => x === LAZY_TEXT[lang].done);
  expect(done.length === 1 && done[0][1] === null, `"${LAZY_TEXT[lang].done}" written as ${JSON.stringify(done)}`);
}
function lazyState(page) {
  return page.evaluate(() => ({ said: window.__lazySaid || [], busy: window.__lazyBusy || [], progress: document.getElementById("progressMsg").textContent,
    role: document.getElementById("progressMsg").getAttribute("role"), live: document.getElementById("progressMsg").getAttribute("aria-live"),
    atomic: document.getElementById("progressMsg").getAttribute("aria-atomic"), lib: typeof window.PDFLib,
    rows: document.querySelectorAll("#fileList > li").length, results: document.querySelectorAll("#result a[download]").length,
    button: document.getElementById("mergeBtn").textContent,
    error: document.getElementById("errorMsg").textContent, errorRole: document.getElementById("errorMsg").getAttribute("role"),
    imgs: document.querySelectorAll(".file-thumb img").length, icons: document.querySelectorAll(".file-thumb svg").length,
    metas: [...document.querySelectorAll("#fileList .file-meta")].map((m) => m.textContent), merge: !document.getElementById("mergeBtn").disabled }));
}
async function lazyThumbs(page, n) {
  try {
    await page.waitForFunction((k) => document.querySelectorAll("#fileList > li").length === k && document.querySelectorAll(".file-thumb img").length === k, n, { timeout: 30000 });
  } catch (e) {
    throw new Error(`no ${n} thumbnails (state: ${JSON.stringify(await lazyState(page))})`);
  }
}
async function lazyExpectFailed(page, lang) {
  try {
    await page.waitForFunction((t) => document.getElementById("errorMsg").textContent === t, LAZY_TEXT[lang].fail, { timeout: 30000 });
  } catch (e) {
    throw new Error(`no previews error (state: ${JSON.stringify(await lazyState(page))})`);
  }
  const st = await lazyState(page);
  expect(st.errorRole === "alert", `the error line has role="${st.errorRole}", not "alert"`);
  expect(st.progress !== LAZY_TEXT[lang].loading, "the status still says it's loading next to the error");
  expect(st.imgs === 0 && st.icons === st.metas.length && st.metas.every((m) => / KB$/.test(m) && !m.includes("·")), `rows after the failure: ${JSON.stringify(st)}`);
  expect(st.merge, "Merge isn't available without the previews");
}
// Merge the list and check the saved name and the merged pages' text, in order.
async function lazyMerge(page, lang, first, want) {
  await page.click("#mergeBtn");
  const name = `${first}-${lang === "es" ? "unido" : "merged"}-orisod.pdf`;
  const link = page.locator(`#result a[download="${name}"]`);
  await settledMergeLink(page, link);
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
  const text = pdfText(await readFile(await download.path())).trim().split("\n");
  expect(text.join("|") === want.map((w) => w).join("|"), `merged pages read ${JSON.stringify(text)}`);
  expect(download.suggestedFilename() === name, `the merged PDF saved as ${download.suggestedFilename()}`);
  return `merging gives ${name} with its ${want.length} pages in order`;
}

// ---- The footer's "Highlights" switch (PR 4 of the footer: assets/footer/site-footer.js and the @prepaint script) ----
// It shows or hides the trust strip; localStorage key orisod-footer-strip: "hidden" only once the visitor hides the
// strip, removed when they show it again, never written before; no flash on a reload; storage that throws or is
// missing leaves it working; without JavaScript the strip shows and the switch doesn't.
const STRIP_KEY = "orisod-footer-strip";
const STRIP_TEXT = { en: "Files processed in your browser", es: "Los archivos se procesan en tu navegador" };
const SWITCH_LABEL = { en: "Highlights", es: "Destacados" };
const SWITCH = "footer.o-footer .o-footer-switch";
// One reading of the footer: the switch, the strip, the stored value, what follows the footer, sideways scroll, and
// whether a click at the switch's centre lands on it (a pinned layer could cover it).
const footerSwitchRead = (key) => {
  const f = document.querySelector("footer.o-footer"), sw = f.querySelector(".o-footer-switch");
  const strip = f.querySelector(".o-footer-strip"), inner = f.querySelector(".o-footer-strip-in");
  let stored;
  try { stored = localStorage.getItem(key); } catch (e) { stored = "(storage throws)"; }
  const after = [...document.body.querySelectorAll("*")].filter((el) => (f.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
    && !f.contains(el) && !["SCRIPT", "STYLE", "TEMPLATE"].includes(el.tagName) && el.getClientRects().length > 0);
  const r = sw.getBoundingClientRect();
  const hitEl = r.width ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
  return { tag: sw.tagName, type: sw.getAttribute("type"), role: sw.getAttribute("role"), checked: sw.getAttribute("aria-checked"),
    switchShown: !sw.hidden && sw.getClientRects().length > 0, label: sw.textContent.trim(),
    stripH: Math.round(strip.getBoundingClientRect().height), innerHidden: inner.hidden, innerShown: inner.getClientRects().length > 0,
    attr: document.documentElement.getAttribute("data-o-footer-strip"), stored, footers: document.querySelectorAll("footer").length,
    after: after.map((el) => el.tagName.toLowerCase() + (el.className ? "." + String(el.className).split(" ")[0] : "")),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    hit: r.width > 0 && r.top >= 0 && r.bottom <= innerHeight ? !!hitEl && sw.contains(hitEl) : null };
};
function expectStrip(r, shown, what) {
  if (shown) expect(r.checked === "true" && r.stripH > 20 && !r.innerHidden && r.innerShown && r.attr === null,
    `${what}: the strip should be shown (aria-checked ${r.checked}, ${r.stripH}px, content hidden ${r.innerHidden}, <html> ${r.attr})`);
  else expect(r.checked === "false" && r.stripH <= 1 && r.innerHidden && !r.innerShown && r.attr === "hidden",
    `${what}: the strip should be hidden (aria-checked ${r.checked}, ${r.stripH}px, content hidden ${r.innerHidden}, <html> ${r.attr})`);
}
function expectStored(r, want, what) {
  expect(r.stored === want, `${what}: ${STRIP_KEY} is ${JSON.stringify(r.stored)}, not ${JSON.stringify(want)}`);
}
// Every animation frame while a page loads: the strip's height as painted (the footer may not be parsed yet).
const STRIP_FRAMES = () => {
  window.__stripFrames = [];
  const tick = () => {
    const s = document.querySelector("footer.o-footer .o-footer-strip");
    if (s) window.__stripFrames.push(Math.round(s.getBoundingClientRect().height));
    if (document.readyState !== "complete" || window.__stripFrames.length < 3) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};
function expectNoFlash(frames) {
  expect(frames.length > 0 && frames.every((h) => h <= 1), `a reload with the strip hidden painted it at ${JSON.stringify(frames)}px`);
}
// Clicks the switch from a script and samples the strip on every frame for 600 ms: [ms, height, content hidden].
const STRIP_SAMPLES = () => new Promise((resolve) => {
  const f = document.querySelector("footer.o-footer"), strip = f.querySelector(".o-footer-strip"), inner = f.querySelector(".o-footer-strip-in");
  const out = [], t0 = performance.now();
  f.querySelector(".o-footer-switch").click();
  out.push([0, Math.round(strip.getBoundingClientRect().height), inner.hidden]);
  (function tick() {
    const t = Math.round(performance.now() - t0);
    out.push([t, Math.round(strip.getBoundingClientRect().height), inner.hidden]);
    if (t < 600) requestAnimationFrame(tick); else resolve(out);
  })();
});
function expectCollapse(samples, full) {
  const mid = samples.filter(([, h]) => h > 1 && h < full - 1);
  const first = samples.find(([, , hidden]) => hidden);
  expect(samples[0][1] >= full - 1 && !samples[0][2], `the strip jumped at the click (${JSON.stringify(samples[0])})`);
  expect(mid.length >= 3, `the strip didn't animate (${mid.length} frames between ${full}px and 0)`);
  expect(samples.every(([, h, hidden]) => !hidden || h <= 1), "the strip's content was hidden before it had collapsed");
  expect(!!first && first[0] >= 250 && first[0] <= 550, `the content was hidden at ${first && first[0]} ms, not after the ~300 ms collapse`);
  for (let i = 1; i < samples.length; i++) expect(samples[i][1] <= samples[i - 1][1] + 1, "the strip grew while collapsing");
}
// Tab stops through the footer from a probe at the end of <main>: what each stop is, in order.
async function footerTabStops(page) {
  await page.evaluate(() => {
    document.getElementById("footerProbe")?.remove();
    const b = document.createElement("button");
    b.id = "footerProbe";
    b.textContent = "probe";
    document.querySelector("main").append(b);
    b.focus();
  });
  const stops = [];
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press("Tab");
    const s = await page.evaluate(() => {
      const a = document.activeElement;
      if (!a.closest("footer.o-footer")) return null;
      return a.classList.contains("o-footer-switch") ? "switch" : a.getAttribute("href") || a.tagName;
    });
    if (!s) break;
    stops.push(s);
  }
  await page.evaluate(() => document.getElementById("footerProbe")?.remove());
  return stops;
}
// A context of its own, for the no-JS run and the storage stubs: the checkout, GoatCounter answered locally,
// everything else aborted; page errors and console errors (but the 404 page's own status line) recorded.
async function footerContext(browser, lang, path, options = {}, init = null, initArg = undefined) {
  const context = await browser.newContext({ locale: lang === "es" ? "es-ES" : "en-US", ...options });
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    if (url.startsWith(GOATCOUNTER)) return route.fulfill({ status: 204, body: "" });
    if (url.startsWith(SITE + "/")) return route.fulfill(await localFile(url));
    return route.abort();
  });
  if (init) await context.addInitScript(init, initArg);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/\b404\b/.test(m.text())) errors.push(m.text()); });
  await page.goto(SITE + (lang === "es" ? "/es" : "") + path, { waitUntil: "load" });
  return { context, page, errors };
}
const STORAGE_THROWS = (key) => {
  for (const name of ["getItem", "setItem", "removeItem"]) {
    const real = Storage.prototype[name];
    Storage.prototype[name] = function (k, ...rest) {
      if (k === key) throw new DOMException("storage blocked (test)", "SecurityError");
      return real.call(this, k, ...rest);
    };
  }
};
const STORAGE_MISSING = () => Object.defineProperty(window, "localStorage", { configurable: true, get: () => null });

async function footerSwitchCheck(page, lang, path) {
  const read = () => page.evaluate(footerSwitchRead, STRIP_KEY);
  const toBottom = () => page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const settled = (hidden) => page.waitForFunction((h) => document.querySelector("footer.o-footer .o-footer-strip-in").hidden === h, hidden, { timeout: 3000 });
  const notes = [];
  // On load: a real switch, shown, named, the strip shown, nothing stored, one footer and nothing visible after it.
  await toBottom();
  let r = await read();
  expect(r.tag === "BUTTON" && r.type === "button" && r.role === "switch" && r.switchShown, `the switch is ${r.tag} type=${r.type} role=${r.role}, shown ${r.switchShown}`);
  expect(r.label === SWITCH_LABEL[lang], `the switch is named "${r.label}", not "${SWITCH_LABEL[lang]}"`);
  expect(r.hit === true, "a click at the switch's centre doesn't land on it (something covers it)");
  expectStrip(r, true, "on load");
  expectStored(r, null, "before the switch is used");
  expect(r.footers === 1 && !r.after.length, `${r.footers} footer(s); visible after the footer: ${r.after.join(", ")}`);
  const full = r.stripH;
  const shownSnapshot = await page.locator("footer.o-footer").ariaSnapshot();
  expect(shownSnapshot.includes(STRIP_TEXT[lang]), "the shown strip isn't in the footer's accessibility tree");
  const tabShown = await footerTabStops(page);
  // Hiding: animated, the content hidden once collapsed, "hidden" stored, the page above unmoved, the switch under the pointer.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await toBottom();
  const before = await page.evaluate(() => {
    const m = document.querySelector("main").getBoundingClientRect(), s = document.querySelector("footer.o-footer .o-footer-switch").getBoundingClientRect();
    return { mainTop: Math.round(m.top + scrollY), mainBottom: Math.round(m.bottom + scrollY), sw: Math.round(s.top) };
  });
  const samples = await page.evaluate(STRIP_SAMPLES);
  expectCollapse(samples, full);
  r = await read();
  expectStrip(r, false, "after hiding");
  expectStored(r, "hidden", "after hiding");
  const afterHide = await page.evaluate(() => {
    const m = document.querySelector("main").getBoundingClientRect(), s = document.querySelector("footer.o-footer .o-footer-switch").getBoundingClientRect();
    return { mainTop: Math.round(m.top + scrollY), mainBottom: Math.round(m.bottom + scrollY), sw: Math.round(s.top) };
  });
  expect(afterHide.mainTop === before.mainTop && afterHide.mainBottom === before.mainBottom, `<main> moved in the page: ${JSON.stringify(before)} -> ${JSON.stringify(afterHide)}`);
  expect(Math.abs(afterHide.sw - before.sw) <= 1, `at the bottom of the page the switch moved on screen by ${afterHide.sw - before.sw}px`);
  // Hidden: not in the accessibility tree, the Tab stops unchanged (the strip holds no control), the switch still first-class.
  const hiddenSnapshot = await page.locator("footer.o-footer").ariaSnapshot();
  const expectNotExposed = (snap) => expect(!snap.includes(STRIP_TEXT[lang]), "the hidden strip's items are still in the accessibility tree");
  expectNotExposed(hiddenSnapshot);
  notes.push(mustFail("the shown strip read as hidden", () => expectNotExposed(shownSnapshot)));
  const tabHidden = await footerTabStops(page);
  expect(tabShown.length === 15 && tabShown.filter((s) => s === "switch").length === 1, `${tabShown.length} Tab stops with the strip shown: ${tabShown.join(" | ")}`);
  expect(JSON.stringify(tabHidden) === JSON.stringify(tabShown), `the Tab stops differ with the strip hidden: ${tabHidden.join(" | ")}`);
  // Sideways scroll at 320 and 390 px, shown and hidden.
  const widths = [];
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 720 });
    const hid = await read();
    await page.click(SWITCH);
    await page.waitForFunction(() => document.querySelector("footer.o-footer .o-footer-strip").getBoundingClientRect().height > 20
      && !document.querySelector("footer.o-footer .o-footer-strip").getAnimations().length, null, { timeout: 3000 });
    const shw = await read();
    await page.click(SWITCH);
    await settled(true);
    expect(hid.overflow <= 0 && shw.overflow <= 0, `sideways scroll at ${width}px: ${hid.overflow}px hidden, ${shw.overflow}px shown`);
    widths.push(`${width}px ${shw.stripH}px strip`);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  // Showing (a real click): the content back before it expands, the key removed.
  await toBottom();
  await page.click(SWITCH);
  r = await read();
  expect(!r.innerHidden && r.checked === "true", "showing didn't put the strip's content back at once");
  await page.waitForFunction((h) => document.querySelector("footer.o-footer .o-footer-strip").getBoundingClientRect().height >= h - 1, full, { timeout: 3000 });
  r = await read();
  expectStrip(r, true, "after showing");
  expectStored(r, null, "after showing again");
  notes.push(mustFail("a key left after showing", () => expectStored({ stored: "shown" }, null, "test")));
  // The keyboard: Space and Enter toggle, focus stays on the switch.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.focus(SWITCH);
  const focused = () => page.evaluate(() => document.activeElement.classList.contains("o-footer-switch"));
  await page.keyboard.press("Space");
  r = await read();
  expectStrip(r, false, "after Space");
  expect(await focused(), "focus left the switch after Space");
  await page.keyboard.press("Enter");
  r = await read();
  expectStrip(r, true, "after Enter");
  expect(await focused(), "focus left the switch after Enter");
  // Reduced motion: instant both ways.
  const instant = await page.evaluate(STRIP_SAMPLES);
  expect(instant[0][1] <= 1 && instant[0][2], `under reduced motion hiding wasn't instant (${JSON.stringify(instant[0])})`);
  notes.push(mustFail("an animated collapse under reduced motion", () => expect(samples[0][1] <= 1 && samples[0][2], "test")));
  // Reload with the strip hidden: every painted frame already collapsed, the choice kept, nothing else written.
  await page.context().addInitScript(STRIP_FRAMES);
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => window.__stripFrames && window.__stripFrames.length >= 3, null, { timeout: 5000 });
  const frames = await page.evaluate(() => window.__stripFrames);
  expectNoFlash(frames);
  notes.push(mustFail("a frame painted with the strip open", () => expectNoFlash([full, 1])));
  r = await read();
  expectStrip(r, false, "after a reload");
  expectStored(r, "hidden", "after a reload");
  expect(r.switchShown, "the switch isn't shown after a reload");
  await page.click(SWITCH);
  r = await read();
  expectStrip(r, true, "shown again after the reload");
  expectStored(r, null, "shown again after the reload");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  notes.push(mustFail("the strip still shown after hiding", () => expectStrip({ ...r }, false, "test")));
  // Storage that throws for the key, then no localStorage at all: the switch still works, no error.
  const browser = page.context().browser();
  for (const [what, init] of [["throws", STORAGE_THROWS], ["missing", STORAGE_MISSING]]) {
    const own = await footerContext(browser, lang, path, { reducedMotion: "reduce" }, init, STRIP_KEY);
    try {
      const o = own.page;
      await o.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const on = await o.evaluate(footerSwitchRead, STRIP_KEY);
      await o.click(SWITCH);
      const off = await o.evaluate(footerSwitchRead, STRIP_KEY);
      await o.click(SWITCH);
      const back = await o.evaluate(footerSwitchRead, STRIP_KEY);
      expect(on.switchShown, `with storage that ${what}, the switch isn't shown`);
      expectStrip(on, true, `storage ${what}: on load`);
      expectStrip(off, false, `storage ${what}: after hiding`);
      expectStrip(back, true, `storage ${what}: after showing`);
      expect(!own.errors.length, `storage ${what}: errors ${own.errors.join(" | ")}`);
    } finally {
      await own.context.close();
    }
  }
  // Without JavaScript: the strip shown, the switch not.
  const noJs = await footerContext(browser, lang, path, { javaScriptEnabled: false });
  try {
    const plain = await noJs.page.evaluate(() => {
      const f = document.querySelector("footer.o-footer");
      return { strip: Math.round(f.querySelector(".o-footer-strip").getBoundingClientRect().height), sw: f.querySelector(".o-footer-switch").getClientRects().length > 0 };
    });
    expect(plain.strip > 20 && !plain.sw, `without JavaScript the strip is ${plain.strip}px and the switch shown ${plain.sw}`);
  } finally {
    await noJs.context.close();
  }
  return `the switch (${SWITCH_LABEL[lang]}, role=switch) hides the ${full}px strip in ${samples.find(([, , h]) => h)[0]} ms over ${samples.filter(([, h]) => h > 1 && h < full - 1).length} frames ` +
    `(content hidden after, out of the accessibility tree), stores "hidden" and removes the key when shown; nothing stored before use; ` +
    `<main> unmoved and the switch under the pointer at the page bottom; ${tabShown.length} Tab stops shown and hidden; Space and Enter toggle with focus kept; ` +
    `instant under reduced motion; a reload painted ${frames.length} frames all collapsed; storage that throws or is missing works; ` +
    `no JavaScript: strip shown, switch hidden; no sideways scroll at ${widths.join(", ")}; ${notes.join("; ")}`;
}
const FOOTER_SWITCH_CASES = [
  ["Collage Maker (a tool page without the frame)", "/collage-maker/"],
  ["the 404 page", "/ci-smoke-missing-page/", true],
  ["Merge PDF (a frame page)", "/merge-pdf/"],
  ["/tools (a pinned page)", "/tools/"],
].map(([label, path, missing]) => ({
  name: `Footer highlights switch (${label})`,
  page: path,
  ...(missing ? { missing: true } : {}),
  vendor: [],
  run: (page, lang) => footerSwitchCheck(page, lang, path),
}));
// The footer's bottom bar with the full copyright line ("© 2026 Orisod Labs. From Brooklyn, New York."): at 320, 360,
// 390 and 768 px, dark and light, strip shown and hidden, no sideways scroll; the copyright whole (it may wrap); the
// switch and the language group each on one row (either may move to a new line as a unit, never split inside); on
// phones (the footer's 560 px container rule, so 320 to 390 px here) the switch and both language items at least 40 px tall.
const FOOTER_BAR_COPYRIGHT = { en: "© 2026 Orisod Labs. From Brooklyn, New York.", es: "© 2026 Orisod Labs. Desde Brooklyn, Nueva York." };
const footerBarRead = () => {
  const f = document.querySelector("footer.o-footer"), bar = f.querySelector(".o-footer-bar");
  const box = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, h: b.height }; };
  const copy = bar.querySelector(".o-footer-copy"), sw = bar.querySelector(".o-footer-switch"), lang = bar.querySelector(".o-footer-lang");
  const rowOf = (els) => els.map(box).map((k) => (k.t + k.b) / 2);
  const swRows = rowOf([...sw.children]), langRows = rowOf([...lang.children]);
  const c = box(copy), b = box(bar);
  return {
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    copy: copy.textContent, copyWhole: copy.scrollWidth <= copy.clientWidth + 1 && c.l >= b.l - 0.5 && c.r <= b.r + 0.5 && c.h > 0,
    switchShown: !sw.hidden && sw.getClientRects().length > 0,
    switchSplit: Math.max(...swRows) - Math.min(...swRows) > 3, langSplit: Math.max(...langRows) - Math.min(...langRows) > 3,
    switchH: box(sw).h, langH: [...lang.children].map((el) => box(el).h),
    stripHidden: f.querySelector(".o-footer-strip-in").hidden,
  };
};
function expectFooterBar(m, phone, what) {
  expect(m.overflow <= 0, `${what}: ${m.overflow}px of sideways scroll`);
  expect(m.copyWhole, `${what}: the copyright line is cut off`);
  expect(m.switchShown, `${what}: the switch isn't shown`);
  expect(!m.switchSplit, `${what}: the switch is split across lines`);
  expect(!m.langSplit, `${what}: the language group is split across lines`);
  if (phone) expect(m.switchH >= 40 && m.langH.every((h) => h >= 40), `${what}: touch targets ${Math.round(m.switchH)}px (switch), ${m.langH.map(Math.round).join("/")}px (EN | ES)`);
}
async function footerBarCheck(page, lang, path) {
  const seen = [];
  let sample = null;
  for (const strip of ["shown", "hidden"]) {
    await page.evaluate(([key, s]) => { if (s === "hidden") localStorage.setItem(key, "hidden"); else localStorage.removeItem(key); }, [STRIP_KEY, strip]);
    await page.reload({ waitUntil: "load" });
    for (const theme of ["dark", "light"]) {
      await page.evaluate((t) => { if (t === "light") document.documentElement.setAttribute("data-theme", "light"); else document.documentElement.removeAttribute("data-theme"); }, theme);
      for (const width of [320, 360, 390, 768]) {
        await page.setViewportSize({ width, height: 800 });
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        const m = await page.evaluate(footerBarRead);
        const what = `${width}px, ${theme}, strip ${strip}`;
        expect(m.copy === FOOTER_BAR_COPYRIGHT[lang], `the copyright reads "${m.copy}"`);
        expect(m.stripHidden === (strip === "hidden"), `${what}: the strip isn't ${strip}`);
        expectFooterBar(m, width <= 390, what);
        if (width === 320 && strip === "shown" && theme === "dark") sample = m;
        if (theme === "dark") seen.push(`${width}px ${Math.round(m.switchH)}px switch`);
      }
    }
  }
  await page.evaluate((key) => localStorage.removeItem(key), STRIP_KEY);
  await page.setViewportSize({ width: 1280, height: 720 });
  const notes = [
    mustFail("sideways scroll at 320 px", () => expectFooterBar({ ...sample, overflow: 12 }, true, "test")),
    mustFail("the switch split", () => expectFooterBar({ ...sample, switchSplit: true }, true, "test")),
    mustFail("the language group split", () => expectFooterBar({ ...sample, langSplit: true }, true, "test")),
    mustFail("the copyright cut off", () => expectFooterBar({ ...sample, copyWhole: false }, true, "test")),
    mustFail("a 32 px switch on a phone", () => expectFooterBar({ ...sample, switchH: 32 }, true, "test")),
  ];
  return `"${FOOTER_BAR_COPYRIGHT[lang]}" whole, no sideways scroll, switch and EN | ES each on one row at 320, 360, 390 and 768 px, dark and light, strip shown and hidden ` +
    `(${seen.slice(0, 4).join(", ")}); ${notes.join("; ")}`;
}
const FOOTER_BAR_CASES = [
  ["the homepage", "/"],
  ["Collage Maker (a tool page without the frame)", "/collage-maker/"],
].map(([label, path]) => ({
  name: `Footer bottom bar layout (${label})`,
  page: path,
  vendor: [],
  run: (page, lang) => footerBarCheck(page, lang, path),
}));

// Contact form (/contact/, /es/contact/). The form posts to the owner's Formspree endpoint, which these cases never
// reach: each one answers that address itself (page.route, which comes before the case's context route), so nothing is
// sent and nobody is emailed. The page's messages are read from its own script (var T = {...}), so a reworded message
// can't drift from the test, and the cases check that each situation shows its own message.
const CONTACT_ENDPOINT = "https://formspree.io/f/xjyrgvgr";
const CONTACT_MIN_FILL_MS = 3000;
const contactStrings = {};
async function contactT(lang) {
  if (!contactStrings[lang]) {
    const html = await readFile(REPO_ROOT + (lang === "es" ? "es/" : "") + "contact/index.html", "utf-8");
    const m = html.replace(/\r\n/g, "\n").match(/var T = (\{[\s\S]*?\});\n/);
    expect(m, "the Contact page script has no var T = {...}; with its messages");
    contactStrings[lang] = JSON.parse(m[1]);
  }
  return contactStrings[lang];
}
// The faked endpoint: mode "ok" (200 and Formspree's JSON), "service" (500), "network" (the request fails) or "hold"
// (waits for release(), then answers by the mode set meanwhile). Every request is recorded with its form fields.
function contactFields(buf, type) {
  const boundary = /boundary=(.+)$/.exec(type || "")?.[1];
  const out = {};
  if (!boundary || !buf) return out;
  for (const part of buf.toString("utf-8").split("--" + boundary)) {
    const m = /name="([^"]+)"\r\n\r\n([\s\S]*)\r\n$/.exec(part);
    if (m) out[m[1]] = m[2];
  }
  return out;
}
async function contactRoute(page) {
  const ctl = { mode: "ok", posts: [], release: null };
  const cors = { "Access-Control-Allow-Origin": SITE };
  await page.route(CONTACT_ENDPOINT, async (route) => {
    const req = route.request();
    const headers = req.headers();
    ctl.posts.push({ url: req.url(), method: req.method(), accept: headers.accept, fields: contactFields(req.postDataBuffer(), headers["content-type"]) });
    if (ctl.mode === "hold") await new Promise((resolve) => { ctl.release = resolve; });
    if (ctl.mode === "network") return route.abort("failed");
    if (ctl.mode === "service") return route.fulfill({ status: 500, headers: cors, contentType: "application/json", body: JSON.stringify({ error: "test failure" }) });
    return route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ next: "https://formspree.io/thanks", ok: true }) });
  });
  return ctl;
}
const contactRead = () => {
  const $ = (id) => document.getElementById(id);
  return {
    status: $("contactStatus").textContent, error: $("contactError").textContent, button: $("contactSend").textContent, disabled: $("contactSend").disabled,
    rowHidden: $("contactEmailRow").hidden, emailDisabled: $("contactEmail").disabled, emailRequired: $("contactEmail").required,
    type: $("contactType").value, tool: $("contactTool").value, message: $("contactMessage").value, reply: $("contactReply").checked, email: $("contactEmail").value,
    invalid: [...document.querySelectorAll('#contactForm [aria-invalid="true"]')].map((e) => e.id),
    errors: [...document.querySelectorAll("#contactForm .field-error:not([hidden])")].map((e) => e.id + ": " + e.textContent),
    focus: document.activeElement?.id || "", sent: $("contactStatus").classList.contains("is-sent"),
    anim: getComputedStyle($("contactEmailRow")).animationName,
  };
};
const CONTACT_FILLED = { type: "Suggest a tool", tool: "Merge PDF", message: "A smoke test message." };
async function contactFill(page, { reply = false, email = "" } = {}) {
  await page.selectOption("#contactType", CONTACT_FILLED.type);
  await page.fill("#contactTool", CONTACT_FILLED.tool);
  await page.fill("#contactMessage", CONTACT_FILLED.message);
  if (reply) {
    await page.check("#contactReply");
    await page.fill("#contactEmail", email);
  }
}
const contactWait = (page, id, text) => page.waitForFunction(([i, t]) => document.getElementById(i).textContent === t, [id, text], { timeout: 10000 });
function expectKept(s, what) {
  expect(s.type === CONTACT_FILLED.type && s.tool === CONTACT_FILLED.tool && s.message === CONTACT_FILLED.message, `${what}: the form content wasn't kept (${JSON.stringify(s)})`);
}
function expectFailure(s, T, text, what) {
  expect(s.error === text && !s.status && !s.sent, `${what}: error line "${s.error}", status "${s.status}"`);
  expect(s.button === T.retry && !s.disabled, `${what}: the button reads "${s.button}" (disabled ${s.disabled}), expected "${T.retry}"`);
  expectKept(s, what);
}
function expectPost(p, want, what) {
  expect(p.url === CONTACT_ENDPOINT && p.method === "POST" && p.accept === "application/json", `${what}: ${p.method} ${p.url} (Accept ${p.accept})`);
  const names = Object.keys(p.fields).sort().join(",");
  expect(names === Object.keys(want).sort().join(","), `${what}: sent the fields ${names}, expected ${Object.keys(want).sort().join(",")}`);
  for (const [k, v] of Object.entries(want)) expect(p.fields[k] === v, `${what}: ${k} was "${p.fields[k]}", expected "${v}"`);
}
const CONTACT_CASES = [
  {
    name: "Contact form (sending and answers)",
    page: "/contact/",
    vendor: [],
    // Chromium logs the faked 500 and the failed request; nothing else may reach the console.
    allowConsole: (text, url) => url === CONTACT_ENDPOINT && /^Failed to load resource: (the server responded with a status of 500|net::ERR_FAILED)/.test(text),
    async run(page, lang) {
      const T = await contactT(lang);
      const ctl = await contactRoute(page);
      // Reload so the page's own clock (its minimum fill time) starts now, then send at once: too fast, nothing posted.
      await page.reload({ waitUntil: "load" });
      const loaded = Date.now();
      await contactFill(page);
      await page.click("#contactSend");
      let s = await page.evaluate(contactRead);
      const quick = Date.now() - loaded;
      expect(quick < CONTACT_MIN_FILL_MS, `the too-fast send took ${quick} ms, not under ${CONTACT_MIN_FILL_MS}`);
      expect(s.error === T.tooFast && !ctl.posts.length, `too fast (${quick} ms): error "${s.error}", ${ctl.posts.length} posts`);
      expectKept(s, "too fast");
      // On load, and an empty send: the email row hidden and disabled, the roles, no address anywhere; errors, focus, nothing posted.
      const page0 = await page.evaluate(() => ({
        status: document.getElementById("contactStatus").getAttribute("role"), error: document.getElementById("contactError").getAttribute("role"),
        noJs: document.getElementById("contactEmailNoJs").hidden, action: document.getElementById("contactForm").getAttribute("action"),
        method: document.getElementById("contactForm").method, mail: /mailto:|@gmail|orisod\.lab/i.test(document.documentElement.outerHTML),
      }));
      expect(page0.status === "status" && page0.error === "alert", `the status line has role "${page0.status}" and the error line "${page0.error}"`);
      expect(page0.noJs, "the no-JavaScript note shows with JavaScript on");
      expect(page0.action === CONTACT_ENDPOINT && page0.method === "post", `the form posts ${page0.method} to ${page0.action}`);
      expect(!page0.mail, "the Contact page holds an email address or a mailto");
      expect(s.rowHidden && s.emailDisabled && !s.emailRequired, `the email row on load: hidden ${s.rowHidden}, disabled ${s.emailDisabled}, required ${s.emailRequired}`);
      await page.reload({ waitUntil: "load" });
      const start = Date.now();
      await page.click("#contactSend");
      s = await page.evaluate(contactRead);
      expect(s.error === T.invalid && s.focus === "contactType" && s.invalid.join() === "contactType,contactMessage" && s.errors.length === 2 && !ctl.posts.length,
        `an empty send: ${JSON.stringify(s)}, ${ctl.posts.length} posts`);
      await contactFill(page);
      s = await page.evaluate(contactRead);
      expect(!s.invalid.length && !s.errors.length, `errors left after the fields were filled: ${s.errors.join("; ")}`);
      await page.waitForTimeout(Math.max(0, CONTACT_MIN_FILL_MS + 300 - (Date.now() - start)));
      // The sending service fails: its own message, a retry, the content kept.
      ctl.mode = "service";
      await page.click("#contactSend");
      await contactWait(page, "contactError", T.service);
      expectFailure(await page.evaluate(contactRead), T, T.service, "service failure");
      // The network fails: another message, a retry, the content kept.
      ctl.mode = "network";
      await page.click("#contactSend");
      await contactWait(page, "contactError", T.network);
      expectFailure(await page.evaluate(contactRead), T, T.network, "network failure");
      expect(T.network !== T.service, "the network and service failures say the same thing");
      // Sent, no reply asked: while it waits the button is disabled with the status line; then the thanks, the form emptied.
      ctl.mode = "hold";
      await page.click("#contactSend");
      await page.waitForFunction(() => document.getElementById("contactSend").disabled, null, { timeout: 5000 });
      const during = await page.evaluate(contactRead);
      expect(during.button === T.sendingButton && during.status === T.sending && !during.error, `while sending: button "${during.button}", status "${during.status}", error "${during.error}"`);
      for (let i = 0; i < 50 && !ctl.release; i++) await page.waitForTimeout(50);
      ctl.mode = "ok";
      ctl.release();
      await contactWait(page, "contactStatus", T.sent);
      s = await page.evaluate(contactRead);
      expect(s.sent && !s.error && !s.disabled && s.button !== T.retry && !s.type && !s.message && s.rowHidden, `after sending: ${JSON.stringify(s)}`);
      expectPost(ctl.posts.at(-1), { message_type: CONTACT_FILLED.type, tool: CONTACT_FILLED.tool, message: CONTACT_FILLED.message,
        subject: lang === "es" ? "Orisod contact (Spanish)" : "Orisod contact", _gotcha: "" }, "sent without a reply");
      // Sent, reply asked: the email and the box sent, the other thanks.
      await contactFill(page, { reply: true, email: "reader@example.org" });
      await page.click("#contactSend");
      await contactWait(page, "contactStatus", T.sentReply);
      expect(T.sent !== T.sentReply, "the thanks is the same with and without a reply");
      expectPost(ctl.posts.at(-1), { message_type: CONTACT_FILLED.type, tool: CONTACT_FILLED.tool, message: CONTACT_FILLED.message,
        subject: lang === "es" ? "Orisod contact (Spanish)" : "Orisod contact", _gotcha: "", wants_reply: "yes", email: "reader@example.org" }, "sent with a reply");
      s = await page.evaluate(contactRead);
      expect(s.rowHidden && s.emailDisabled && !s.reply && !s.email, `after a reply-asked send the email row: ${JSON.stringify(s)}`);
      const kept = await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length, cookie: document.cookie }));
      expect(!kept.local && !kept.session && !kept.cookie, `the page stored something: ${JSON.stringify(kept)}`);
      expect(ctl.posts.length === 4, `${ctl.posts.length} posts, expected 4 (service, network, sent, sent with reply)`);
      const ok = await page.evaluate(contactRead);
      return `too fast (${quick} ms): "${T.tooFast}", nothing posted; empty send marks the topic and message, focus on the topic; ` +
        `service failure and network failure each with its own message, "${T.retry}", content kept; while sending the button disabled and "${T.sending}"; ` +
        `sent without and with a reply, each its own thanks, the fields sent (email and wants_reply only when asked), Accept: application/json; nothing stored; ` +
        [mustFail("content lost on failure", () => expectKept({ ...ok, message: "" }, "test")),
         mustFail("an email sent without a reply asked", () => expectPost(ctl.posts[2], { ...ctl.posts[2].fields, email: "x@example.org" }, "test")),
         mustFail("a failure with the send button", () => expectFailure({ ...ok, ...CONTACT_FILLED, error: T.service, status: "", button: T.sendingButton }, T, T.service, "test"))].join("; ");
    },
  },
  {
    name: "Contact form (honeypot, keyboard, motion, narrow)",
    page: "/contact/",
    vendor: [],
    async run(page, lang) {
      const T = await contactT(lang);
      const ctl = await contactRoute(page);
      const start = Date.now();
      // Tab order: topic, tool, message, the box, the privacy link, Send (the hidden email row and the honeypot skipped).
      await page.focus("#contactType");
      const order = ["contactType"];
      for (let i = 0; i < 5; i++) {
        await page.keyboard.press("Tab");
        order.push(await page.evaluate(() => document.activeElement.id || document.activeElement.getAttribute("href")));
      }
      const privacy = (lang === "es" ? "/es" : "") + "/privacy/#contact-form";
      const wantOrder = ["contactType", "contactTool", "contactMessage", "contactReply", privacy, "contactSend"];
      expect(order.join() === wantOrder.join(), `Tab order ${order.join(" > ")}, expected ${wantOrder.join(" > ")}`);
      // Space on the box shows the email row (enabled, required, animated) and puts it next in the Tab order.
      await page.focus("#contactReply");
      await page.keyboard.press("Space");
      let s = await page.evaluate(contactRead);
      expect(s.reply && !s.rowHidden && !s.emailDisabled && s.emailRequired && s.anim === "contactReveal", `after Space: ${JSON.stringify(s)}`);
      await page.keyboard.press("Tab");
      s = await page.evaluate(contactRead);
      expect(s.focus === "contactEmail", `Tab after the box went to ${s.focus}`);
      // An email field is checked only once left (blur), then as it's typed in.
      // (Tabbing past the empty topic and message above marked them, as leaving a field does; only the email row is read here.)
      const emailErr = (x) => x.errors.filter((e) => e.startsWith("contactEmailError"));
      await page.keyboard.type("reader");
      s = await page.evaluate(contactRead);
      expect(!emailErr(s).length, `an error before the field was left: ${emailErr(s).join("; ")}`);
      await page.keyboard.press("Shift+Tab");
      s = await page.evaluate(contactRead);
      expect(emailErr(s).join() === "contactEmailError: " + T.emailInvalid && s.invalid.includes("contactEmail"), `after leaving "reader": ${s.errors.join("; ")}`);
      await page.focus("#contactEmail");
      await page.keyboard.type("@example.org");
      s = await page.evaluate(contactRead);
      expect(!emailErr(s).length && !s.invalid.includes("contactEmail"), `after typing a full address: ${s.errors.join("; ")}`);
      // Space again hides and disables it, its value cleared; under reduced motion it shows without the animation.
      await page.focus("#contactReply");
      await page.keyboard.press("Space");
      s = await page.evaluate(contactRead);
      expect(!s.reply && s.rowHidden && s.emailDisabled && !s.emailRequired, `after the second Space: ${JSON.stringify(s)}`);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.keyboard.press("Space");
      s = await page.evaluate(contactRead);
      expect(!s.rowHidden && s.anim === "none", `under reduced motion the row shows with animation ${s.anim}`);
      // No sideways scroll at 320 px with the row shown.
      await page.setViewportSize({ width: 320, height: 800 });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over <= 0, `${over}px of sideways scroll at 320 px`);
      await page.keyboard.press("Space");
      await page.emulateMedia({ reducedMotion: "no-preference" });
      // The honeypot: out of the Tab order and the accessibility tree; filled, the page says "sent" and posts nothing.
      const hp = await page.evaluate(() => {
        const g = document.getElementById("contactGotcha");
        return { name: g.name, tab: g.tabIndex, auto: g.getAttribute("autocomplete"), hidden: !!g.closest('[aria-hidden="true"]'), label: !!document.querySelector('label[for="contactGotcha"]') };
      });
      expect(hp.name === "_gotcha" && hp.tab === -1 && hp.auto === "off" && hp.hidden && hp.label, `the honeypot: ${JSON.stringify(hp)}`);
      await contactFill(page);
      await page.evaluate(() => { document.getElementById("contactGotcha").value = "bot"; });
      await page.waitForTimeout(Math.max(0, CONTACT_MIN_FILL_MS + 300 - (Date.now() - start)));
      await page.click("#contactSend");
      await contactWait(page, "contactStatus", T.sent);
      s = await page.evaluate(contactRead);
      expect(s.sent && !s.error && !ctl.posts.length, `honeypot filled: status "${s.status}", error "${s.error}", ${ctl.posts.length} posts`);
      return `Tab order ${order.join(" > ")}; Space shows the email row (enabled, required, animated) and hides it again (disabled, emptied); ` +
        `the email checked only once left, then as typed; no animation under reduced motion; no sideways scroll at 320 px; ` +
        `honeypot out of the Tab order and the accessibility tree, and when filled the same thanks with nothing posted`;
    },
  },
  {
    name: "Contact form (no JavaScript)",
    page: "/contact/",
    vendor: [],
    async run(page, lang) {
      const noJs = await footerContext(page.context().browser(), lang, "/contact/", { javaScriptEnabled: false });
      try {
        const p = noJs.page;
        const r = await p.evaluate(() => {
          const e = document.getElementById("contactEmail"), row = document.getElementById("contactEmailRow"), f = document.getElementById("contactForm");
          return { shown: !row.hidden && row.getClientRects().length > 0, enabled: !e.disabled, required: e.required, note: document.getElementById("contactEmailNoJs").textContent,
            noJs: !document.getElementById("contactEmailNoJs").hidden, action: f.getAttribute("action"), method: f.method,
            needed: ["contactType", "contactMessage"].every((id) => document.getElementById(id).required) };
        });
        expect(r.shown && r.enabled && !r.required && r.noJs, `without JavaScript the email field: ${JSON.stringify(r)}`);
        expect(r.action === CONTACT_ENDPOINT && r.method === "post" && r.needed, `without JavaScript the form: ${JSON.stringify(r)}`);
        expect(!noJs.errors.length, `errors without JavaScript: ${noJs.errors.join("; ")}`);
        return `email field shown, optional, with its note ("${r.note.trim()}"); the form posts to the endpoint; topic and message required by the browser`;
      } finally {
        await noJs.context.close();
      }
    },
  },
];

// The FAQ page (/faq/, /es/faq/): H1, three H2 blocks, each question an H3 with a stable English id and its answer in
// the paragraph right after it, all visible (no accordion, nothing needing JavaScript). See .claude/docs/faq.md.
const FAQ_IDS = ["free", "account", "upload", "limits", "not-working", "watermark", "data-saved", "report-problem", "support"];
const FAQ_GITHUB = "https://github.com/orisod/orisod-site";
const faqLinks = (lang) => {
  const p = lang === "es" ? "/es" : "";
  return [`${p}/support/`, FAQ_GITHUB, `${p}/contact/`, `${p}/privacy/`, `${p}/contact/`, `${p}/support/`];
};
function faqRead() {
  const main = document.querySelector("main");
  const heads = [...main.querySelectorAll("h1, h2, h3, h4, h5, h6")].map((h) => Number(h.tagName[1]));
  const h3s = [...main.querySelectorAll("h3")];
  return {
    heads,
    h2: main.querySelectorAll("h2").length,
    ids: h3s.map((h) => h.id),
    answered: h3s.every((h) => { const p = h.nextElementSibling; return p && p.tagName === "P" && p.textContent.trim() && p.getClientRects().length > 0; }),
    hidden: [...main.querySelectorAll("details, [hidden], [aria-expanded]")].length,
    links: [...main.querySelectorAll("a")].map((a) => ({ href: a.getAttribute("href"), target: a.getAttribute("target") })),
    digits: /\d/.test(main.innerText),
  };
}
function expectFaqStructure(r, lang) {
  const levelsOk = r.heads[0] === 1 && r.heads.filter((l) => l === 1).length === 1 && r.heads.every((l, i) => i === 0 || l <= r.heads[i - 1] + 1);
  expect(levelsOk && r.heads.every((l) => l <= 3), `heading levels in <main>: ${r.heads.join(" ")}`);
  expect(r.h2 === 3, `${r.h2} H2 blocks, expected 3`);
  expect(r.ids.join() === FAQ_IDS.join(), `question ids ${r.ids.join(", ")}, expected ${FAQ_IDS.join(", ")}`);
  expect(r.answered, "a question without a visible answer paragraph right after it");
  expect(!r.hidden, `${r.hidden} collapsed or hidden elements in <main>`);
  expect(r.links.map((l) => l.href).join() === faqLinks(lang).join(), `links in <main>: ${r.links.map((l) => l.href).join(", ")}`);
  expect(r.links.every((l) => !l.target), "a link in <main> opens a new tab");
  expect(!r.digits, "a number in the visible text of <main>");
}
const FAQ_CASES = [
  {
    name: "FAQ page (structure, links, keyboard, narrow, no JavaScript)",
    page: "/faq/",
    vendor: [],
    async run(page, lang) {
      const r = await page.evaluate(faqRead);
      expectFaqStructure(r, lang);
      // Every internal link resolves to a page (served from the checkout); the GitHub link is a plain link, not fetched.
      const statuses = await page.evaluate(async (hrefs) => Promise.all(hrefs.map(async (h) => {
        const res = await fetch(h);
        return `${h} ${res.status} ${/<h1\b/.test(await res.text())}`;
      })), [...new Set(faqLinks(lang).filter((h) => h.startsWith("/")))]);
      expect(statuses.every((s) => s.endsWith(" 200 true")), `links: ${statuses.join("; ")}`);
      // Keyboard: from the first link in <main>, Tab visits the links in reading order, then leaves <main> for the footer.
      await page.focus("main a");
      const order = [await page.evaluate(() => document.activeElement.getAttribute("href"))];
      for (let i = 1; i < faqLinks(lang).length; i++) {
        await page.keyboard.press("Tab");
        order.push(await page.evaluate(() => document.activeElement.getAttribute("href")));
      }
      expect(order.join() === faqLinks(lang).join(), `Tab order ${order.join(" > ")}`);
      await page.keyboard.press("Tab");
      const next = await page.evaluate(() => !!document.activeElement.closest("footer.o-footer"));
      expect(next, "Tab after the last answer link doesn't go to the footer");
      // A question linked by its id lands under the sticky nav, with its answer in view.
      await page.goto(page.url().split("#")[0] + "#data-saved", { waitUntil: "load" });
      const landed = await page.evaluate(() => {
        const h = document.getElementById("data-saved").getBoundingClientRect(), nav = document.querySelector(".site-nav").getBoundingClientRect();
        return { top: Math.round(h.top), nav: Math.round(nav.bottom) };
      });
      expect(landed.top >= landed.nav && landed.top < landed.nav + 80, `#data-saved lands at ${landed.top}px, the nav ends at ${landed.nav}px`);
      // No sideways scroll at 320 and 390 px, dark and light.
      const widths = [];
      for (const theme of ["dark", "light"]) {
        await page.evaluate((t) => { if (t === "light") document.documentElement.setAttribute("data-theme", "light"); else document.documentElement.removeAttribute("data-theme"); }, theme);
        for (const width of [320, 390]) {
          await page.setViewportSize({ width, height: 800 });
          const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(over <= 0, `${over}px of sideways scroll at ${width} px (${theme})`);
          widths.push(`${width} ${theme}`);
        }
      }
      // Without JavaScript every answer is there and visible.
      const noJs = await footerContext(page.context().browser(), lang, "/faq/", { javaScriptEnabled: false });
      try {
        const n = await noJs.page.evaluate(faqRead);
        expectFaqStructure(n, lang);
        expect(!noJs.errors.length, `errors without JavaScript: ${noJs.errors.join("; ")}`);
      } finally {
        await noJs.context.close();
      }
      return `H1 > 3 H2 > 9 H3 (${r.ids.join(", ")}), each answered by a visible paragraph, nothing collapsed, no number; ` +
        `links ${statuses.map((s) => s.split(" ")[0]).join(", ")} resolve and GitHub is a plain link; Tab order ${order.join(" > ")}, then the footer; ` +
        `#data-saved lands under the nav; no sideways scroll at ${widths.join(", ")}; the same without JavaScript; ` +
        [mustFail("a question without its id", () => expectFaqStructure({ ...r, ids: r.ids.slice(1) }, lang)),
         mustFail("an H3 straight under the H1", () => expectFaqStructure({ ...r, heads: [1, 3, ...r.heads.slice(1)] }, lang)),
         mustFail("a link to the other language", () => expectFaqStructure({ ...r, links: faqLinks(lang === "es" ? "en" : "es").map((href) => ({ href, target: null })) }, lang)),
         mustFail("a collapsed answer", () => expectFaqStructure({ ...r, hidden: 1 }, lang))].join("; ");
    },
  },
];

// "Share this tool" on every tool that carries it (assets/share/pages.json), EN and ES: one button, in <main>, after
// the bottom row (frame pages) and before Help and details (or the help text); the script equal to its source; every
// link built from this page's H1 and canonical address, with JavaScript and without it; scroll anchoring off.
function shareCommonCase(path) {
  return {
    name: `Share this tool (every page that carries it) ${path}`,
    page: path,
    vendor: [],
    async run(page, lang) {
      const t = WA_SHARE[lang];
      const s = await page.evaluate(() => {
        const q = (x) => document.querySelector(x), tool = q(".share-tool"), help = q("details.more") || q(".seo-content"), row = q(".o-row");
        const follows = (a, b) => !!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        const u = new URL(q('link[rel="canonical"]').getAttribute("href"), location.href);
        u.search = ""; u.hash = "";
        return { count: document.querySelectorAll(".share-tool").length, ids: document.querySelectorAll("#shareTool, #shareMenu, #shareList").length,
          inMain: !!tool && !!q("main")?.contains(tool), beforeHelp: follows(tool, help), afterRow: !row || (follows(row, tool) && !row.contains(tool)),
          anchor: getComputedStyle(document.documentElement).overflowAnchor, title: q("h1").textContent.trim(), url: u.href,
          shown: [q("#shareMenu > summary"), q("#shareNative")].filter((el) => el && el.getClientRects().length > 0).length };
      });
      const expectPlace = (s) => expect(s.count === 1 && s.ids === 3 && s.inMain && s.beforeHelp && s.afterRow && s.shown === 1 && s.anchor === "none",
        `${s.count} share blocks (${s.ids} of its 3 ids), in <main> ${s.inMain}, before Help and details ${s.beforeHelp}, after the row ${s.afterRow}, ${s.shown} controls shown, overflow-anchor ${s.anchor}`);
      expectPlace(s);
      expect(s.url === `https://orisod.com${lang === "es" ? "/es" : ""}${path}`, `the canonical address is ${s.url}`);
      const script = sharePageScript(await sharePageHtml(path, lang));
      expectScriptFromSource([[(lang === "es" ? "/es" : "") + path, script]]);
      const want = waShareHrefs(s.url, s.title);
      const linkProblems = (items, kinds) => {
        const order = items.map((i) => i.kind).join(", ");
        const bad = items.filter((i) => {
          const label = t.labels[WA_SHARE_ORDER.indexOf(i.kind)], newTab = WA_SHARE_NEW_TAB.includes(i.kind);
          return i.tip !== label || i.name !== label + (newTab ? t.newTab : "") || (i.kind !== "copy" && i.href !== want[i.kind])
            || (newTab ? i.target !== "_blank" || i.rel !== "noopener noreferrer" : i.target !== null);
        }).map((i) => i.kind);
        return order !== kinds.join(", ") ? [`the list is ${order}, not ${kinds.join(", ")}`] : bad.map((k) => `${k} has the wrong link, name or tab`);
      };
      const expectLinks = (items, kinds, when) => { const p = linkProblems(items, kinds); expect(!p.length, `${when}: ${p.join("; ")}`); };
      await page.click("#shareMenu > summary");
      const st = await waShareState(page);
      expect(st.open && st.summaryName === t.toggle, `the list is open ${st.open}, the summary named "${st.summaryName}"`);
      expectLinks(st.items, WA_SHARE_ORDER, "with JavaScript");
      // Without JavaScript: the same links, written into the page by sync_share.py (no Copy, which needs a script).
      const noJs = await waShareContext(page.context().browser(), lang, { javaScriptEnabled: false }, null, path);
      await noJs.page.click("#shareMenu > summary");
      const plain = await waShareState(noJs.page);
      await noJs.context.close();
      expectLinks(plain.items, WA_SHARE_ORDER.filter((k) => k !== "copy"), "without JavaScript");
      return `one button in <main>, after the row and before Help and details, overflow-anchor none; the script equal to assets/share/share-tool.js; ` +
        `8 options with JavaScript and 7 without, each link built from "${s.title}" and ${s.url}; ` +
        [mustFail("a second button", () => expectPlace({ ...s, count: 2 })),
          mustFail("the button after Help and details", () => expectPlace({ ...s, beforeHelp: false })),
          mustFail("scroll anchoring on", () => expectPlace({ ...s, anchor: "auto" })),
          mustFail("a script that differs from its source", () => expectScriptFromSource([[path, script + " "]])),
          mustFail("a link with another address", () => expectLinks(st.items.map((i) => i.kind === "reddit" ? { ...i, href: waShareHrefs("https://orisod.com/", s.title).reddit } : i), WA_SHARE_ORDER, "test")),
          mustFail("a no-JavaScript list in another order", () => expectLinks([...plain.items].reverse(), WA_SHARE_ORDER.filter((k) => k !== "copy"), "test"))].join("; ");
    },
  };
}
// The deep open-and-close sequence on a second frame page (the WhatsApp cases run every step on their own page).
const MERGE_SHARE_CASE = {
  name: "Merge PDF (share this tool, open and close)",
  page: "/merge-pdf/",
  vendor: [],
  async run(page, lang) {
    const S = "#shareMenu > summary", hits = [];
    await page.context().route(/^https:\/\/(wa\.me|t\.me|www\.facebook\.com|x\.com|www\.linkedin\.com|www\.reddit\.com)\//, (r) => { hits.push(r.request().url()); return r.abort(); });
    await page.mouse.move(0, 0);
    // Hover: not open before the delay, open after it; closed again after a real leave.
    await waMouseTo(page, S);
    await page.waitForTimeout(WA_HOVER_OPEN / 3);
    const early = await waMenu(page);
    await page.waitForTimeout(WA_HOVER_OPEN * 2);
    const opened = await waMenu(page);
    expectMenu(early, false, "40 ms into a hover");
    expectMenu(opened, true, "after the hover delay");
    await page.mouse.move(5, 5, { steps: 3 });
    await page.waitForTimeout(WA_HOVER_CLOSE + 150);
    expectMenu(await waMenu(page), false, "after the close delay");
    // A click pins a hover-opened list; the next click closes it.
    await waMouseTo(page, S);
    await page.waitForTimeout(WA_HOVER_OPEN * 2);
    await page.mouse.down();
    await page.mouse.up();
    await page.mouse.move(5, 5, { steps: 3 });
    await page.waitForTimeout(WA_HOVER_CLOSE + 200);
    const pinned = await waMenu(page);
    expectMenu(pinned, true, "pinned by a click, pointer gone");
    await page.click(S);
    await page.mouse.move(5, 5);
    expectMenu(await waMenu(page), false, "second click on the pinned list");
    // Keyboard: Enter opens it pinned, the first Escape hides the tooltip, the second closes it with focus on the summary.
    await page.focus(S);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(WA_HOVER_CLOSE + 200);
    expectMenu(await waMenu(page), true, "Enter, pointer elsewhere");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    const esc1 = { ...(await waMenu(page)), tip: (await waTipCheck(page)).count };
    await page.keyboard.press("Escape");
    const esc2 = await waMenu(page);
    expect(esc1.open && esc1.tip === 0 && esc1.focus === "list", `first Escape: list open ${esc1.open}, ${esc1.tip} tooltips, focus ${esc1.focus}`);
    expectMenu(esc2, false, "second Escape", "summary", true);
    // Choosing a service: a new tab with this page's address, the list closed, focus on the summary without a ring.
    await waMouseTo(page, S);
    await page.waitForTimeout(WA_HOVER_OPEN * 2);
    const [popup] = await Promise.all([page.waitForEvent("popup"), page.click('#shareList a[data-share="linkedin"]')]);
    await page.waitForTimeout(50);
    const chosen = await waMenu(page);
    await popup.close();
    expectMenu(chosen, false, "after choosing LinkedIn", "summary", false);
    const address = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(`https://orisod.com${lang === "es" ? "/es" : ""}/merge-pdf/`)}`;
    expect(hits.includes(address), `LinkedIn was asked for ${hits.join(", ") || "nothing"}, not ${address}`);
    return `hover opens after ${WA_HOVER_OPEN} ms and closes ${WA_HOVER_CLOSE} ms after a leave; a click pins it; Enter opens it, Escape hides the tooltip then closes it with focus on the summary; ` +
      `choosing LinkedIn opens a new tab with this page's address and closes the list; ` +
      [mustFail("a list still open after a choice", () => expectMenu({ ...chosen, open: true }, false, "test", "summary", false)),
        mustFail("focus left in the list after Escape", () => expectMenu({ ...esc2, focus: "list" }, false, "test", "summary", true))].join("; ");
  },
};

// ----- Frame batch 1 (compact tools): each tool still works inside the page frame (.claude/docs/frame.md) -----
// Case Converter, Word & Character Counter, JSON Formatter, UUID Generator and Password Generator, EN and ES. The
// clipboard is replaced by a recorder; a copy button shows its confirmation, then gets its icon and word back.
const COMPACT_COPY_STUB = () => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (x) => { window.__copied = x; } } });
async function expectCopyLabelBack(page, sel, word, what) {
  await page.waitForTimeout(1700);
  const b = await page.evaluate((s) => { const el = document.querySelector(s); return { icon: !!el.querySelector('svg.o-icon[data-lucide="copy"]'), text: el.textContent.trim() }; }, sel);
  expect(b.icon && b.text === word, `${what}: after the confirmation the button reads "${b.text}" ${b.icon ? "with" : "without"} its copy icon, not the icon and "${word}"`);
}
const COMPACT_TOOL_CASES = [
  {
    name: "Frame batch 1 (Case Converter)",
    page: "/case-converter/",
    vendor: [],
    async run(page, lang) {
      const es = lang === "es";
      await page.evaluate(COMPACT_COPY_STUB);
      const original = "hello world example";
      await page.fill("#textInput", original);
      await page.click('[data-case="upper"]');
      expect(await page.inputValue("#textInput") === "HELLO WORLD EXAMPLE", `UPPERCASE gave ${await page.inputValue("#textInput")}`);
      await page.click('[data-case="snake"]');
      expect(await page.inputValue("#textInput") === "hello_world_example", `snake_case gave ${await page.inputValue("#textInput")}`);
      expect(await page.locator('[data-case="snake"].active').count() === 1, "the case just used isn't highlighted");
      await page.click("#copyBtn");
      await page.waitForFunction(() => window.__copied !== undefined);
      expect(await page.evaluate(() => window.__copied) === "hello_world_example", "Copy didn't copy the converted text");
      expect((await page.textContent("#copyBtn")).trim() === (es ? "¡Copiado!" : "Copied!"), `Copy's confirmation reads ${await page.textContent("#copyBtn")}`);
      await expectCopyLabelBack(page, "#copyBtn", es ? "Copiar" : "Copy", "Copy");
      await page.click("#resetBtn");
      const after = await page.evaluate(() => ({ value: document.querySelector("#textInput").value, active: document.querySelectorAll(".case-btn.active").length, focus: document.activeElement && document.activeElement.id }));
      expect(after.value === original && after.active === 0, `Reset left "${after.value}" with ${after.active} case(s) highlighted`);
      expect(after.focus === "resetBtn", `focus after Reset is on #${after.focus}`);
      return `converts (UPPERCASE, snake_case), Copy copies the result and gets its icon back, Reset puts back "${original}", clears the highlighted case and leaves focus on Reset`;
    },
  },
  {
    name: "Frame batch 1 (Word & Character Counter)",
    page: "/word-character-counter/",
    vendor: [],
    async run(page) {
      const text = "One two three. Four five!\n\nSix.";
      await page.fill("#textInput", text);
      const read = () => page.evaluate(() => ["statWords", "statChars", "statCharsNoSpace", "statSentences", "statParagraphs", "statReadTime"].map((id) => document.getElementById(id).textContent));
      const got = await read(), want = ["6", String(text.length), String(text.replace(/\s/g, "").length), "3", "2", "1 min"];
      expect(JSON.stringify(got) === JSON.stringify(want), `the counts are ${got.join(", ")}, not ${want.join(", ")}`);
      await page.click("#clearBtn");
      const cleared = await read(), focus = await page.evaluate(() => document.activeElement && document.activeElement.id);
      expect(await page.inputValue("#textInput") === "" && JSON.stringify(cleared) === JSON.stringify(["0", "0", "0", "0", "0", "0 min"]), `Clear left "${await page.inputValue("#textInput")}" and counts ${cleared.join(", ")}`);
      expect(focus === "textInput", `focus after Clear is on #${focus}, not the text box`);
      return `counts ${want.join(", ")}; Clear empties the box, sets every count to 0 and puts focus back in the box`;
    },
  },
  {
    name: "Frame batch 1 (JSON Formatter)",
    page: "/json-formatter/",
    vendor: [],
    async run(page, lang) {
      const es = lang === "es";
      await page.evaluate(COMPACT_COPY_STUB);
      const sample = await page.inputValue("#jsonInput");
      expect(await page.inputValue("#jsonOutput") === JSON.stringify(JSON.parse(sample), null, 2), "the sample isn't formatted when the page opens");
      await page.fill("#jsonInput", '{"b":1,"a":[1,2]}');
      await page.selectOption("#indentSelect", "4");
      await page.check("#sortKeysToggle");
      await page.click("#formatBtn");
      expect(await page.inputValue("#jsonOutput") === JSON.stringify({ a: [1, 2], b: 1 }, null, 4), `Format gave ${await page.inputValue("#jsonOutput")}`);
      await page.click("#minifyBtn");
      expect(await page.inputValue("#jsonOutput") === '{"a":[1,2],"b":1}', `Minify gave ${await page.inputValue("#jsonOutput")}`);
      await page.click("#copyBtn");
      await page.waitForFunction(() => window.__copied !== undefined);
      expect(await page.evaluate(() => window.__copied) === '{"a":[1,2],"b":1}', "Copy Output didn't copy the output");
      await expectCopyLabelBack(page, "#copyBtn", es ? "Copiar resultado" : "Copy output", "Copy Output");
      await page.fill("#jsonInput", '{\n  "a": 1,\n}');
      await page.click("#formatBtn");
      const error = (await page.textContent("#errorMsg")).trim();
      const where = es ? /^JSON inválido: línea \d+, columna \d+\./ : /^Invalid JSON: line \d+, column \d+\./;
      expect(where.test(error) && await page.inputValue("#jsonOutput") === "", `the error reads "${error}" and the output isn't empty`);
      return `formats (4 spaces, keys sorted), minifies, copies the output; a broken input says "${error.split(" (")[0]}"`;
    },
  },
  {
    name: "Frame batch 1 (UUID Generator)",
    page: "/uuid-generator/",
    vendor: [],
    async run(page, lang) {
      const es = lang === "es";
      await page.evaluate(COMPACT_COPY_STUB);
      const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
      await page.fill("#countInput", "5");
      await page.dispatchEvent("#countInput", "change");
      let ids = await page.$$eval("#uuidList .uuid-row span", (s) => s.map((x) => x.textContent));
      expect(ids.length === 5 && ids.every((x) => v4.test(x)) && new Set(ids).size === 5, `5 asked, got ${JSON.stringify(ids)}`);
      const row = await page.$$eval("#uuidList .uuid-row button", (b) => b.map((x) => ({ icon: !!x.querySelector('svg.o-icon[data-lucide="copy"]'), text: x.textContent.trim(), cls: x.className })));
      expect(row.every((b) => b.icon && b.text === (es ? "Copiar" : "Copy") && b.cls === "o-btn o-btn-secondary"), `the row buttons are ${JSON.stringify(row[0])}`);
      await page.check("#uppercaseToggle");
      ids = await page.$$eval("#uuidList .uuid-row span", (s) => s.map((x) => x.textContent));
      expect(ids.every((x) => v4.test(x.toLowerCase()) && x === x.toUpperCase()), "Uppercase didn't turn the list to capitals");
      await page.click("#uuidList .uuid-row:nth-child(2) button");
      await page.waitForFunction(() => window.__copied !== undefined);
      expect(await page.evaluate(() => window.__copied) === ids[1], "a row's Copy didn't copy its UUID");
      await expectCopyLabelBack(page, "#uuidList .uuid-row:nth-child(2) button", es ? "Copiar" : "Copy", "the row's Copy");
      await page.click("#copyAllBtn");
      await page.waitForFunction((x) => window.__copied !== x, ids[1]);
      expect(await page.evaluate(() => window.__copied) === ids.join("\n"), "Copy All didn't copy the five UUIDs, one per line");
      await expectCopyLabelBack(page, "#copyAllBtn", es ? "Copiar todo" : "Copy all", "Copy All");
      await page.fill("#countInput", "500");
      await page.click("#generateBtn");
      const n = await page.locator("#uuidList .uuid-row").count();
      expect(n === 100 && await page.inputValue("#countInput") === "100", `500 asked: ${n} made, the field says ${await page.inputValue("#countInput")}`);
      return "makes 5 valid v4 UUIDs, uppercases them, copies one and all, caps 500 at 100; every copy button gets its icon back";
    },
  },
  {
    name: "Frame batch 1 (Password Generator)",
    page: "/password-generator/",
    vendor: [],
    async run(page, lang) {
      const es = lang === "es";
      await page.evaluate(COMPACT_COPY_STUB);
      await page.evaluate(() => { const s = document.getElementById("lengthSlider"); s.value = "24"; s.dispatchEvent(new Event("input", { bubbles: true })); });
      const pw = await page.textContent("#passwordOutput");
      expect(pw.length === 24 && await page.textContent("#lengthValue") === "24", `length 24 gave "${pw}" (${pw.length})`);
      await page.click("#generateBtn");
      const pw2 = await page.textContent("#passwordOutput");
      expect(pw2.length === 24 && pw2 !== pw, "Generate didn't make a new 24-character password");
      await page.click("#copyBtn");
      await page.waitForFunction(() => window.__copied !== undefined);
      expect(await page.evaluate(() => window.__copied) === pw2, "Copy didn't copy the password");
      expect((await page.textContent("#copyBtn")).trim() === (es ? "¡Copiada!" : "Copied!"), `Copy's confirmation reads ${await page.textContent("#copyBtn")}`);
      await expectCopyLabelBack(page, "#copyBtn", es ? "Copiar" : "Copy", "Copy");
      for (const id of ["optUpper", "optLower", "optNumbers", "optSymbols"]) await page.uncheck("#" + id);
      const error = (await page.textContent("#errorMsg")).trim();
      expect(error === (es ? "Selecciona al menos un tipo de carácter." : "Select at least one character type.") && await page.textContent("#passwordOutput") === "", `with no character type the error reads "${error}"`);
      return "makes a 24-character password, Generate makes a new one, Copy copies it and gets its icon back, no character type gives the error";
    },
  },
  {
    name: "Frame batch 2 (AI Writing Checker)",
    page: "/ai-writing-checker/",
    vendor: [],
    async run(page, lang) {
      const es = lang === "es";
      const text = es ? "Cabe destacar que vamos a profundizar en esto. El plan funciona \u2014 casi siempre. El equipo está de acuerdo."
        : "It's worth noting that we delve into this. The plan works \u2014 mostly. The team agrees.";
      expect(await page.evaluate(() => getComputedStyle(document.getElementById("resultsWrap")).display) === "none", "the results show before any text is typed");
      await page.fill("#textInput", text);
      await page.waitForFunction(() => getComputedStyle(document.getElementById("resultsWrap")).display !== "none", null, { timeout: 5000 });
      const s = await page.evaluate(() => ({ total: document.getElementById("totalLine").textContent.trim(),
        marks: [...document.querySelectorAll("#annotatedBox mark")].map((m) => m.className), cards: document.querySelectorAll("#summaryCards .summary-card").length }));
      const want = es ? "3 patrones señalados" : "3 patterns flagged";
      expect(s.total === want, `the summary says "${s.total}", not "${want}"`);
      expect(JSON.stringify(s.marks) === JSON.stringify(["hl-phrase", "hl-phrase", "hl-emdash"]), `the highlights are ${s.marks.join(", ")}`);
      expect(s.cards >= 3, `${s.cards} summary card(s)`);
      return `two stock phrases and an em dash are highlighted; the summary says "${s.total}" with ${s.cards} cards`;
    },
  },
  {
    name: "Frame batch 2 (Color Picker & Converter)",
    page: "/color-picker-converter/",
    vendor: [],
    async run(page, lang) {
      const es = lang === "es";
      await page.evaluate(COMPACT_COPY_STUB);
      const read = () => page.evaluate(() => ["hexField", "rgbField", "hslField"].map((id) => document.getElementById(id).value));
      const typed = [["#hexField", "#ff0000", ["#ff0000", "rgb(255, 0, 0)", "hsl(0, 100%, 50%)"]],
        ["#rgbField", "rgb(0, 128, 255)", ["#0080ff", "rgb(0, 128, 255)", "hsl(210, 100%, 50%)"]],
        ["#hslField", "hsl(120, 100%, 25%)", ["#008000", "rgb(0, 128, 0)", "hsl(120, 100%, 25%)"]]];
      for (const [field, value, want] of typed) {
        await page.fill(field, value);
        await page.press(field, "Enter");
        const got = await read();
        expect(JSON.stringify(got) === JSON.stringify(want), `${value} gave ${got.join(", ")}`);
      }
      const copied = [];
      for (const [id, i] of [["copyHex", 0], ["copyRgb", 1], ["copyHsl", 2]]) {
        await page.evaluate(() => { window.__copied = undefined; });
        await page.click("#" + id);
        await page.waitForFunction(() => window.__copied !== undefined);
        const got = await page.evaluate(() => window.__copied);
        expect(got === typed[2][2][i], `#${id} copied "${got}"`);
        expect((await page.textContent("#" + id)).trim() === (es ? "¡Copiado!" : "Copied!"), `#${id}'s confirmation reads ${await page.textContent("#" + id)}`);
        copied.push(got);
      }
      await expectCopyLabelBack(page, "#copyHsl", es ? "Copiar" : "Copy", "Copy HSL");
      await page.fill("#hexField", "nonsense");
      await page.press("#hexField", "Enter");
      const error = (await page.textContent("#hexError")).trim();
      expect(error.length > 0 && (await read())[1] === "rgb(0, 128, 0)", `a bad HEX value: the error reads "${error}" and RGB is ${(await read())[1]}`);
      return `HEX, RGB and HSL values convert into the other two; the three Copy buttons copy ${copied.join(" / ")} and get their icon back; a bad value says "${error}"`;
    },
  },
  {
    name: "Frame batch 2 (Convert to Markdown)",
    page: "/convert-to-markdown/",
    vendor: ["/assets/vendor/turndown/7.2.4/turndown.js", "/assets/vendor/turndown-plugin-gfm/1.0.2/turndown-plugin-gfm.js"],
    async run(page, lang) {
      const es = lang === "es";
      await page.evaluate(COMPACT_COPY_STUB);
      await page.evaluate(() => { const r = document.getElementById("richInput"); r.innerHTML = "<p><strong>Bold</strong> and <em>it</em></p><ul><li>One</li></ul>"; r.dispatchEvent(new Event("input", { bubbles: true })); });
      await page.waitForFunction(() => document.getElementById("markdownOutput").value.includes("One"), null, { timeout: 10000 });
      const rich = await page.inputValue("#markdownOutput");
      expect(rich === "**Bold** and _it_\n\n*   One", `Rich Text gave ${JSON.stringify(rich)}`);
      await page.click('#modeRow [data-mode="html"]');
      await page.fill("#htmlInput", "<h2>Fruit</h2><p>A <a href=\"https://orisod.com/\">link</a></p>");
      await page.waitForFunction(() => document.getElementById("markdownOutput").value.includes("Fruit"), null, { timeout: 10000 });
      const html = await page.inputValue("#markdownOutput");
      expect(html === "## Fruit\n\nA [link](https://orisod.com/)", `HTML Source gave ${JSON.stringify(html)}`);
      await page.click("#copyBtn");
      await page.waitForFunction(() => window.__copied !== undefined);
      expect(await page.evaluate(() => window.__copied) === html, "Copy Markdown didn't copy the output");
      await expectCopyLabelBack(page, "#copyBtn", es ? "Copiar Markdown" : "Copy Markdown", "Copy Markdown");
      const file = await savedFrom(page, () => page.click("#downloadBtn"));
      expect(file.name === "markdown-orisod.md" && file.bytes.toString("utf8") === html, `the download is ${file.name} with ${JSON.stringify(file.bytes.toString("utf8"))}`);
      const dl = await page.evaluate(() => { const b = document.getElementById("downloadBtn"); return { icon: !!b.querySelector('svg.o-icon[data-lucide="download"]'), text: b.textContent.trim() }; });
      expect(dl.icon && dl.text === (es ? "Descargar .md" : "Download .md"), `the download button reads "${dl.text}" ${dl.icon ? "with" : "without"} its icon`);
      return `Rich Text and HTML Source both convert; Copy Markdown copies and gets its icon back; ${file.name} holds the output`;
    },
  },
  {
    name: "Frame batch 2 (Text to PDF)",
    page: "/text-to-pdf/",
    vendor: ["/assets/vendor/pdf-lib/1.17.1/pdf-lib.min.js"],
    async run(page, lang) {
      const es = lang === "es";
      const guide = await page.evaluate(() => { const p = document.querySelector(".o-row .o-guide"); const a = p && p.querySelector("a"); return p ? { text: p.textContent.trim(), href: a && a.getAttribute("href"), link: a && a.textContent.trim() } : null; });
      const href = (es ? "/es" : "") + "/blog/text-to-pdf-word-wrap-explained/";
      expect(guide && guide.href === href && guide.link.length > 0, `the guide line is ${JSON.stringify(guide)}`);
      expect(guide.text.startsWith(es ? "¿Quieres profundizar? Lee nuestra guía:" : "Want the full picture? Read our guide:"), `the guide line reads "${guide.text}"`);
      await page.fill("#textInput", "Hello\nSecond line");
      await page.click("#generateBtn");
      const link = page.locator("#result a[download]");
      await link.waitFor({ timeout: 30000 });
      const cls = await link.getAttribute("class");
      const file = await savedFrom(page, () => link.click());
      const pages = pdfPageCount(file.bytes);
      expect(file.bytes.subarray(0, 5).toString("latin1") === "%PDF-" && pages === 1, `the download starts ${JSON.stringify(file.bytes.subarray(0, 5).toString("latin1"))} with ${pages} page(s)`);
      expect(cls === "o-btn o-btn-primary", `the download link's class is "${cls}"`);
      return `guide line to ${href}; generates a 1-page PDF (${file.name}, ${file.bytes.length} bytes)`;
    },
  },
  {
    name: "Frame batch 2 (Hash & Checksum Generator)",
    page: "/hash-checksum-generator/",
    vendor: ["/assets/vendor/spark-md5/3.0.2/spark-md5.min.js"],
    async run(page, lang) {
      const es = lang === "es";
      await page.evaluate(COMPACT_COPY_STUB);
      const want = { MD5: "900150983cd24fb0d6963f7d28e17f72", "SHA-1": "a9993e364706816aba3e25717850c26c9cd0d89d",
        "SHA-256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" };
      const rows = () => page.$$eval(".hash-row", (r) => Object.fromEntries(r.map((x) => [x.dataset.algo, x.querySelector(".hash-value").textContent.trim()])));
      const check = (got, what) => { for (const [k, v] of Object.entries(want)) expect(got[k] === v, `${what}: ${k} is ${got[k]}`); expect(Object.keys(got).length === 5, `${what}: ${Object.keys(got).length} rows`); };
      await page.fill("#textInput", "abc");
      await page.waitForFunction(() => document.querySelectorAll(".hash-row").length === 5, null, { timeout: 10000 });
      check(await rows(), "text \"abc\"");
      const btn = await page.$eval('.hash-row[data-algo="SHA-256"] button', (b) => ({ icon: !!b.querySelector('svg.o-icon[data-lucide="copy"]'), text: b.textContent.trim(), cls: b.className }));
      expect(btn.icon && btn.text === (es ? "Copiar" : "Copy") && btn.cls === "o-btn o-btn-secondary copy-btn", `the row button is ${JSON.stringify(btn)}`);
      await page.click('.hash-row[data-algo="SHA-256"] button');
      await page.waitForFunction(() => window.__copied !== undefined);
      expect(await page.evaluate(() => window.__copied) === want["SHA-256"], "a row's Copy didn't copy its hash");
      await expectCopyLabelBack(page, '.hash-row[data-algo="SHA-256"] button', es ? "Copiar" : "Copy", "the row's Copy");
      await page.fill("#expectedHash", want["SHA-256"].toUpperCase());
      const match = await page.$eval("#verifyResult", (e) => ({ text: e.textContent.trim(), cls: e.className }));
      expect(match.text === (es ? "Coincide con SHA-256" : "Matches SHA-256") && match.cls.includes("match") && !match.cls.includes("mismatch"), `a matching hash gives ${JSON.stringify(match)}`);
      await page.fill("#expectedHash", "0".repeat(64));
      const miss = await page.$eval("#verifyResult", (e) => ({ text: e.textContent.trim(), cls: e.className }));
      expect(miss.text === (es ? "No coincide con SHA-256" : "Does not match SHA-256") && miss.cls.includes("mismatch"), `a wrong hash gives ${JSON.stringify(miss)}`);
      await page.fill("#expectedHash", "");
      // File mode, the same file twice across a mode change: the old name goes and the file is hashed again.
      const file = { name: "abc.txt", mimeType: "text/plain", buffer: Buffer.from("abc") };
      const idle = await page.textContent("#dropzoneText");
      await page.click('#modeRow [data-mode="file"]');
      await page.setInputFiles("#fileInput", file);
      await page.waitForFunction(() => document.querySelectorAll(".hash-row").length === 5, null, { timeout: 10000 });
      check(await rows(), "file abc.txt");
      expect((await page.textContent("#dropzoneText")).trim() === "abc.txt", `the zone shows "${await page.textContent("#dropzoneText")}", not the file name alone`);
      await page.click('#modeRow [data-mode="text"]');
      await page.click('#modeRow [data-mode="file"]');
      const reset = await page.evaluate(() => ({ zone: document.getElementById("dropzoneText").textContent, input: document.getElementById("fileInput").value, rows: document.querySelectorAll(".hash-row").length }));
      expect(reset.zone === idle && reset.input === "" && reset.rows === 0, `after File, Text, File: ${JSON.stringify(reset)}`);
      await page.setInputFiles("#fileInput", file);
      await page.waitForFunction(() => document.querySelectorAll(".hash-row").length === 5, null, { timeout: 10000 });
      check(await rows(), "the same file again");
      return `known MD5, SHA-1 and SHA-256 for "abc" as text and as a file; Copy copies and gets its icon back; match and mismatch reported; a mode change clears the file and the same file hashes again`;
    },
  },
  {
    name: "Frame batch 2 (Read Aloud)",
    page: "/read-aloud/",
    vendor: [],
    async run(page, lang) {
      const es = lang === "es";
      // A stand-in speech engine: speak() starts at once and never ends on its own; cancel() ends the current utterance.
      const stub = () => {
        const synth = { speaking: false, paused: false, pending: false, current: null,
          getVoices() { return [{ name: "Stub", lang: "en-US", default: true, localService: true, voiceURI: "stub" }, { name: "Stub ES", lang: "es-ES", default: false, localService: true, voiceURI: "stub-es" }]; },
          speak(u) { this.current = u; setTimeout(() => u.onstart && u.onstart(), 10); },
          pause() { window.__paused = true; }, resume() { window.__paused = false; },
          cancel() { const u = this.current; this.current = null; if (u && u.onerror) u.onerror({ error: "canceled" }); },
          addEventListener() {}, removeEventListener() {} };
        Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
        window.SpeechSynthesisUtterance = function (t) { this.text = t; };
      };
      const own = await waShareContext(page.context().browser(), lang, { viewport: { width: 1280, height: 900 } }, stub, "/read-aloud/");
      try {
        const p = own.page;
        const st = () => p.evaluate(() => ({ focus: document.activeElement && document.activeElement.id,
          disabled: ["playBtn", "pauseBtn", "stopBtn"].filter((id) => document.getElementById(id).disabled),
          pause: document.getElementById("pauseBtn").textContent.trim(),
          pauseIcon: document.getElementById("pauseBtn").querySelector("svg.o-icon").getAttribute("data-lucide"),
          preview: getComputedStyle(document.getElementById("previewView")).display }));
        const words = es ? ["Pausar", "Reanudar"] : ["Pause", "Resume"];
        await p.fill("#textInput", "First sentence. Second sentence.");
        await p.focus("#playBtn");
        await p.keyboard.press("Enter");
        const playing = await st();
        expect(playing.focus === "pauseBtn" && JSON.stringify(playing.disabled) === '["playBtn"]' && playing.preview !== "none", `after Play: ${JSON.stringify(playing)}`);
        await p.keyboard.press("Enter");
        const paused = await st();
        expect(paused.focus === "pauseBtn" && paused.pause === words[1] && paused.pauseIcon === "play" && await p.evaluate(() => window.__paused) === true, `after Pause: ${JSON.stringify(paused)}`);
        await p.keyboard.press("Enter");
        const resumed = await st();
        expect(resumed.focus === "pauseBtn" && resumed.pause === words[0] && resumed.pauseIcon === "pause", `after Resume: ${JSON.stringify(resumed)}`);
        await p.focus("#stopBtn");
        await p.keyboard.press("Enter");
        const stopped = await st();
        expect(stopped.focus === "playBtn" && JSON.stringify(stopped.disabled) === '["pauseBtn","stopBtn"]' && stopped.preview === "none", `after Stop: ${JSON.stringify(stopped)}`);
        await p.focus("#clearBtn");
        await p.keyboard.press("Enter");
        const cleared = await st();
        expect(cleared.focus === "textInput" && await p.inputValue("#textInput") === "", `after Clear: ${JSON.stringify(cleared)} with "${await p.inputValue("#textInput")}"`);
        expect(!own.errors.length, `the page logged: ${own.errors.join(" / ")}`);
        return `by keyboard: Play moves focus to ${words[0]}; ${words[0]} and ${words[1]} keep it and swap the label and icon; Stop moves it to Play; Clear empties the box and focuses it`;
      } finally { await own.context.close(); }
    },
  },
  {
    name: "Frame batch 2 Clear (AI Writing Checker)",
    page: "/ai-writing-checker/",
    vendor: [],
    async run(page, lang) {
      const label = await page.$eval("#clearBtn", (b) => ({ text: b.textContent.trim(), icon: !!b.querySelector('svg.o-icon[data-lucide="trash-2"]'), cls: b.className }));
      expect(label.text === (lang === "es" ? "Borrar" : "Clear") && label.icon && label.cls === "o-btn o-btn-secondary", `the button is ${JSON.stringify(label)}`);
      await page.fill("#textInput", "It's worth noting that we delve into this.");
      await page.waitForFunction(() => getComputedStyle(document.getElementById("resultsWrap")).display !== "none", null, { timeout: 5000 });
      await page.click("#clearBtn");
      await page.waitForTimeout(400);
      const s = await page.evaluate(() => ({ text: document.getElementById("textInput").value, results: getComputedStyle(document.getElementById("resultsWrap")).display,
        marks: document.querySelectorAll("#annotatedBox mark").length, cards: document.querySelectorAll("#summaryCards .summary-card").length, total: document.getElementById("totalLine").textContent, focus: document.activeElement && document.activeElement.id }));
      expect(s.text === "" && s.results === "none" && s.marks === 0 && s.cards === 0 && s.total === "", `after Clear: ${JSON.stringify(s)}`);
      expect(s.focus === "textInput", `focus after Clear is on #${s.focus}`);
      return `"${label.text}" empties the box, hides the results (no highlights, no summary) and puts focus back in the box`;
    },
  },
  {
    name: "Frame batch 2 Clear (Convert to Markdown)",
    page: "/convert-to-markdown/",
    vendor: ["/assets/vendor/turndown/7.2.4/turndown.js", "/assets/vendor/turndown-plugin-gfm/1.0.2/turndown-plugin-gfm.js"],
    async run(page, lang) {
      const label = await page.$eval("#clearBtn", (b) => ({ text: b.textContent.trim(), icon: !!b.querySelector('svg.o-icon[data-lucide="trash-2"]') }));
      expect(label.text === (lang === "es" ? "Borrar" : "Clear") && label.icon, `the button is ${JSON.stringify(label)}`);
      const state = () => page.evaluate(() => ({ rich: document.getElementById("richInput").innerHTML, html: document.getElementById("htmlInput").value, out: document.getElementById("markdownOutput").value,
        mode: document.querySelector("#modeRow .mode-btn.active").dataset.mode, focus: document.activeElement && document.activeElement.id }));
      await page.evaluate(() => { const r = document.getElementById("richInput"); r.innerHTML = "<p><strong>Bold</strong></p>"; r.dispatchEvent(new Event("input", { bubbles: true })); });
      await page.click('#modeRow [data-mode="html"]');
      await page.fill("#htmlInput", "<h2>Fruit</h2>");
      await page.waitForFunction(() => document.getElementById("markdownOutput").value.includes("Fruit"), null, { timeout: 10000 });
      await page.click("#clearBtn");
      await page.waitForTimeout(300);
      const a = await state();
      expect(a.rich === "" && a.html === "" && a.out === "" && a.mode === "html" && a.focus === "htmlInput", `HTML Source mode, after Clear: ${JSON.stringify(a)}`);
      await page.click('#modeRow [data-mode="rich"]');
      await page.evaluate(() => { const r = document.getElementById("richInput"); r.innerHTML = "<p>Hi</p>"; r.dispatchEvent(new Event("input", { bubbles: true })); });
      await page.waitForFunction(() => document.getElementById("markdownOutput").value === "Hi", null, { timeout: 10000 });
      await page.click("#clearBtn");
      await page.waitForTimeout(300);
      const b = await state();
      expect(b.rich === "" && b.html === "" && b.out === "" && b.mode === "rich" && b.focus === "richInput", `Rich Text mode, after Clear: ${JSON.stringify(b)}`);
      return `"${label.text}" empties both inputs and the output, keeps the mode (HTML Source, then Rich Text) and focuses that mode's input`;
    },
  },
  {
    name: "Frame batch 2 Clear (Text to PDF)",
    page: "/text-to-pdf/",
    vendor: ["/assets/vendor/pdf-lib/1.17.1/pdf-lib.min.js"],
    async run(page, lang) {
      const label = await page.$eval("#clearBtn", (b) => ({ text: b.textContent.trim(), icon: !!b.querySelector('svg.o-icon[data-lucide="trash-2"]') }));
      expect(label.text === (lang === "es" ? "Borrar" : "Clear") && label.icon, `the button is ${JSON.stringify(label)}`);
      await page.selectOption("#pageSizeSelect", "letter");
      await page.selectOption("#fontSelect", "courier");
      await page.selectOption("#fontSizeSelect", "16");
      await page.fill("#textInput", "Hello");
      await page.click("#generateBtn");
      const link = page.locator("#result a[download]");
      await link.waitFor({ timeout: 30000 });
      const href = await link.getAttribute("href");
      const before = await page.evaluate(async (u) => { try { return (await fetch(u)).ok; } catch { return false; } }, href);
      expect(href.startsWith("blob:") && before, `before Clear the download address ${href} doesn't open`);
      // Record the release instead of fetching the old address (a failed fetch logs a console error).
      await page.evaluate(() => { window.__revoked = []; const r = URL.revokeObjectURL.bind(URL); URL.revokeObjectURL = (u) => { window.__revoked.push(u); r(u); }; });
      await page.click("#clearBtn");
      const s = await page.evaluate(async (u) => {
        const opens = !window.__revoked.includes(u);
        return { text: document.getElementById("textInput").value, result: document.getElementById("result").children.length, opens,
          size: document.getElementById("pageSizeSelect").value, font: document.getElementById("fontSelect").value, fontSize: document.getElementById("fontSizeSelect").value,
          focus: document.activeElement && document.activeElement.id };
      }, href);
      expect(s.text === "" && s.result === 0 && s.focus === "textInput", `after Clear: ${JSON.stringify(s)}`);
      expect(!s.opens, "after Clear the old download address still opens (not released)");
      expect(s.size === "letter" && s.font === "courier" && s.fontSize === "16", `Clear changed the settings: ${JSON.stringify(s)}`);
      return `"${label.text}" empties the box, removes the result and download link, releases the download address, keeps Letter / Courier / 16pt and focuses the box`;
    },
  },
  {
    name: "Frame batch 2 Clear (Hash & Checksum Generator)",
    page: "/hash-checksum-generator/",
    vendor: ["/assets/vendor/spark-md5/3.0.2/spark-md5.min.js"],
    async run(page, lang) {
      const label = await page.$eval("#clearBtn", (b) => ({ text: b.textContent.trim(), icon: !!b.querySelector('svg.o-icon[data-lucide="trash-2"]') }));
      expect(label.text === (lang === "es" ? "Borrar" : "Clear") && label.icon, `the button is ${JSON.stringify(label)}`);
      const idle = (await page.textContent("#dropzoneText")).trim();
      const state = () => page.evaluate(() => ({ text: document.getElementById("textInput").value, file: document.getElementById("fileInput").value, zone: document.getElementById("dropzoneText").textContent.trim(),
        info: document.getElementById("fileInfo").textContent, rows: document.querySelectorAll(".hash-row").length, expected: document.getElementById("expectedHash").value,
        verify: getComputedStyle(document.getElementById("verifyResult")).display, visible: document.getElementById("clearBtn").getBoundingClientRect().height > 0, focus: document.activeElement && document.activeElement.id }));
      await page.fill("#textInput", "abc");
      await page.waitForFunction(() => document.querySelectorAll(".hash-row").length === 5, null, { timeout: 10000 });
      await page.fill("#expectedHash", "900150983cd24fb0d6963f7d28e17f72");
      await page.click("#clearBtn");
      await page.waitForTimeout(400);
      const t = await state();
      expect(t.text === "" && t.rows === 0 && t.expected === "" && t.verify === "none" && t.focus === "textInput" && t.visible, `Text mode, after Clear: ${JSON.stringify(t)}`);
      await page.click('#modeRow [data-mode="file"]');
      expect((await state()).visible, "the button is hidden in File mode");
      await page.setInputFiles("#fileInput", { name: "abc.txt", mimeType: "text/plain", buffer: Buffer.from("abc") });
      await page.waitForFunction(() => document.querySelectorAll(".hash-row").length === 5, null, { timeout: 10000 });
      await page.fill("#expectedHash", "0".repeat(32));
      await page.click("#clearBtn");
      const f = await state();
      expect(f.file === "" && f.zone === idle && f.info === "" && f.rows === 0 && f.expected === "" && f.verify === "none" && f.focus === "fileInput", `File mode, after Clear: ${JSON.stringify(f)}`);
      await page.setInputFiles("#fileInput", { name: "abc.txt", mimeType: "text/plain", buffer: Buffer.from("abc") });
      await page.waitForFunction(() => document.querySelectorAll(".hash-row").length === 5, null, { timeout: 10000 });
      return `"${label.text}" is shown in both modes; in Text mode it empties the text, hashes, expected hash and result and focuses the box; in File mode it resets the file input and the zone ("${idle}"), empties the rest and focuses the zone's file input; the same file then hashes again`;
    },
  },
  {
    name: "Frame batch 2 layout (QR Code Generator)",
    page: "/qr-code-generator/",
    vendor: ["/assets/vendor/qrcodejs/1.0.0/qrcode.min.js"],
    async run(page, lang) {
      const notes = [];
      // The swatch shows the chosen colour: sample its centre pixel from a screenshot, decoded in the page. Since the
      // palette (QR PR A) the swatch is the colour button; the native input, set here as its picker would, stays hidden.
      const centrePixel = async () => {
        const png = await page.locator("#colorTrigger").screenshot();
        return page.evaluate(async (b64) => {
          const img = new Image(); img.src = "data:image/png;base64," + b64; await img.decode();
          const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
          const x = c.getContext("2d"); x.drawImage(img, 0, 0);
          return Array.from(x.getImageData(Math.floor(img.width / 2), Math.floor(img.height / 2), 1, 1).data.slice(0, 3));
        }, png.toString("base64"));
      };
      for (const [hex, rgb] of [["#000000", [0, 0, 0]], ["#e11d48", [225, 29, 72]]]) {
        await page.$eval("#colorInput", (e, c) => { e.value = c; e.dispatchEvent(new Event("input", { bubbles: true })); }, hex);
        const px = await centrePixel();
        expect(px.every((v, i) => Math.abs(v - rgb[i]) <= 2), `the swatch shows rgb(${px}) for ${hex}`);
      }
      const box = await page.$eval("#colorTrigger", (e) => { const r = e.getBoundingClientRect(); return [r.width, r.height]; });
      expect(box[0] === box[1] && box[0] >= 30, `the swatch is ${box[0]}x${box[1]}, not a square`);
      notes.push(`swatch ${box[0]}x${box[1]} shows #000000 and #e11d48`);
      await page.selectOption("#sizeSelect", "500");
      for (const w of [1280, 390]) {
        await page.setViewportSize({ width: w, height: 900 });
        await page.fill("#textInput", "https://orisod.com");
        await page.click("#generateBtn");
        await page.locator("#result a[download]").waitFor({ timeout: 10000 });
        const c = await page.evaluate(() => {
          const f = document.querySelector(".tool").getBoundingClientRect(), mid = (e) => { const r = e.getBoundingClientRect(); return Math.abs((r.left + r.width / 2) - (f.left + f.width / 2)); };
          return { qr: mid(document.getElementById("qrCanvasWrap")), dl: mid(document.querySelector("#result a[download]")), overflow: document.documentElement.scrollWidth - innerWidth };
        });
        expect(c.qr <= 1 && c.dl <= 1 && c.overflow === 0, `at ${w} px: ${JSON.stringify(c)}`);
        notes.push(`${w} px: code and download button centred, 0 overflow`);
      }
      const label = await page.$eval("#clearBtn", (b) => ({ text: b.textContent.trim(), icon: !!b.querySelector('svg.o-icon[data-lucide="trash-2"]'), sameRow: b.parentElement === document.getElementById("generateBtn").parentElement }));
      expect(label.text === (lang === "es" ? "Borrar" : "Clear") && label.icon && label.sameRow, `the button is ${JSON.stringify(label)}`);
      await page.click("#clearBtn");
      const s = await page.evaluate(() => ({ text: document.getElementById("textInput").value, hidden: document.getElementById("result").hidden,
        shown: document.getElementById("result").getBoundingClientRect().height, img: document.querySelectorAll("#result img, #result canvas, #result a").length,
        size: document.getElementById("sizeSelect").value, color: document.getElementById("colorInput").value, focus: document.activeElement && document.activeElement.id }));
      expect(s.text === "" && s.hidden && s.shown === 0 && s.img === 0, `after Clear: ${JSON.stringify(s)}`);
      expect(s.size === "500" && s.color === "#e11d48" && s.focus === "textInput", `after Clear: ${JSON.stringify(s)}`);
      await page.fill("#textInput", "again");
      await page.click("#generateBtn");
      await page.locator("#result a[download]").waitFor({ timeout: 10000 });
      notes.push(`"${label.text}" empties the field, hides the code and download button, keeps 500 and #e11d48, focuses the field; generating again works`);
      return notes.join("; ");
    },
  },
  {
    // QR PR A: the colour palette popover, the contrast check against the white background, and the code's alt text.
    name: "QR palette, contrast check and alt text (QR Code Generator)",
    page: "/qr-code-generator/",
    vendor: ["/assets/vendor/qrcodejs/1.0.0/qrcode.min.js"],
    async run(page, lang) {
      const T = QR_TEXT[lang], notes = [];
      const st = () => page.evaluate(() => {
        const a = document.activeElement, s = document.getElementById("colorStatus");
        return { open: !document.getElementById("colorPopover").hidden, expanded: document.getElementById("colorTrigger").getAttribute("aria-expanded"),
          focus: a ? (a.id || a.getAttribute("aria-label") || a.tagName) : "", value: document.getElementById("colorInput").value,
          fill: getComputedStyle(document.getElementById("colorFill")).backgroundColor, status: s.textContent, cls: s.className,
          pressed: [...document.querySelectorAll(".qr-swatch")].filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.getAttribute("aria-label")),
          checks: [...document.querySelectorAll(".qr-swatch .o-icon")].filter((i) => getComputedStyle(i).display !== "none").length };
      });
      const rgb = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;
      // Structure and names: the button is named by its visible label, the popover holds the named group of 8 swatches
      // (at least 32 px, each at least 4.5:1 on white, Blue the Orisod accent), then "Custom color".
      const m = await page.evaluate(() => {
        const t = document.getElementById("colorTrigger"), g = document.querySelector("#colorPopover [role=group]");
        return { label: document.getElementById(t.getAttribute("aria-labelledby")).textContent, popup: t.getAttribute("aria-haspopup"),
          controls: t.getAttribute("aria-controls"), described: t.getAttribute("aria-describedby"), statusRole: document.getElementById("colorStatus").getAttribute("role"),
          group: document.getElementById(g.getAttribute("aria-labelledby")).textContent,
          swatches: [...g.querySelectorAll("button.qr-swatch")].map((b) => ({ name: b.getAttribute("aria-label"), color: b.dataset.color, type: b.type })),
          custom: document.getElementById("customColorBtn").textContent.trim() };
      });
      expect(m.label === "Color:" && m.popup === "dialog" && m.controls === "colorPopover" && m.described === "colorStatus" && m.statusRole === "status", `the colour button is ${JSON.stringify(m)}`);
      expect(m.group === T.group && m.custom === T.custom, `the popover reads "${m.group}" and "${m.custom}"`);
      expect(JSON.stringify(m.swatches.map((x) => x.name)) === JSON.stringify(T.names) && JSON.stringify(m.swatches.map((x) => x.color)) === JSON.stringify(QR_PALETTE) && m.swatches.every((x) => x.type === "button"),
        `the swatches are ${JSON.stringify(m.swatches)}`);
      const ratios = QR_PALETTE.map((h) => qrContrast(h));
      expect(ratios.every((r) => r >= 4.5) && QR_PALETTE[3] === "#2563eb", `palette contrast on white: ${ratios.map((r) => r.toFixed(2))}`);
      // Mouse: opens with focus on the selected colour (Black), a click outside closes it without moving anything.
      const rowTop = () => page.evaluate(() => document.querySelector(".action-row").getBoundingClientRect().top);
      const top0 = await rowTop();
      await page.click("#colorTrigger");
      let s = await st();
      expect(s.open && s.expanded === "true" && s.focus === T.names[0] && JSON.stringify(s.pressed) === JSON.stringify([T.names[0]]) && s.checks === 1, `opened by click: ${JSON.stringify(s)}`);
      expect(await rowTop() === top0, "opening the palette moved the buttons below it");
      const sizes = await page.$$eval(".qr-swatch", (bs) => bs.map((b) => [b.getBoundingClientRect().width, b.getBoundingClientRect().height]));
      expect(sizes.every(([w, h]) => w >= 32 && h >= 32), `swatch sizes ${JSON.stringify(sizes)}`);
      await page.mouse.click(5, 5);
      s = await st();
      expect(!s.open && s.expanded === "false", `after a click outside: ${JSON.stringify(s)}`);
      // Keyboard: Enter opens; arrows move (right and left by one, down and up by a row of four, wrapping); Home and End;
      // Enter selects, updates the swatch and closes with focus back on the button.
      await page.focus("#colorTrigger");
      await page.keyboard.press("Enter");
      const path = [];
      for (const k of ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "ArrowLeft", "Home", "End", "Home", "ArrowRight", "ArrowRight", "ArrowRight"]) {
        await page.keyboard.press(k);
        path.push((await st()).focus);
      }
      const want = [1, 5, 4, 0, 7, 0, 7, 0, 1, 2, 3].map((i) => T.names[i]);
      expect(JSON.stringify(path) === JSON.stringify(want), `arrow keys went ${JSON.stringify(path)}`);
      await page.keyboard.press("Enter");
      s = await st();
      expect(!s.open && s.focus === "colorTrigger" && s.value === "#2563eb" && s.fill === rgb("#2563eb") && JSON.stringify(s.pressed) === JSON.stringify([T.names[3]]) && s.status === "",
        `after Enter on ${T.names[3]}: ${JSON.stringify(s)}`);
      // Space opens, Escape closes with focus on the button; Tab moves on (to the Hex field, Custom color, then out,
      // which closes it).
      await page.keyboard.press("Space");
      s = await st();
      expect(s.open && s.focus === T.names[3], `opened by Space: ${JSON.stringify(s)}`);
      await page.keyboard.press("Escape");
      s = await st();
      expect(!s.open && s.focus === "colorTrigger", `after Escape: ${JSON.stringify(s)}`);
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      const t1 = (await st()).focus;
      await page.keyboard.press("Tab");
      const t2 = (await st()).focus;
      await page.keyboard.press("Tab");
      s = await st();
      expect(t1 === "hexInput" && t2 === "customColorBtn" && !s.open && s.focus !== "" && s.focus !== "BODY", `Tab went to ${t1}, ${t2}, then ${s.focus} (open: ${s.open})`);
      // Every palette colour, picked by click: the swatch shows it and no message appears.
      for (const [i, hex] of QR_PALETTE.entries()) {
        await page.click("#colorTrigger");
        await page.click(`.qr-swatch[data-color="${hex}"]`);
        s = await st();
        expect(!s.open && s.fill === rgb(hex) && s.status === "" && JSON.stringify(s.pressed) === JSON.stringify([T.names[i]]), `${T.names[i]}: ${JSON.stringify(s)}`);
      }
      // The code is drawn in the chosen colour (the top-left module is dark) and named by its alt text.
      await page.click("#colorTrigger");
      await page.click('.qr-swatch[data-color="#2563eb"]');
      await page.fill("#textInput", "https://orisod.com/");
      await page.click("#generateBtn");
      await page.locator("#result a[download]").waitFor({ timeout: 10000 });
      const code = () => page.evaluate(() => {
        const img = document.querySelector("#qrCanvasWrap img"), c = document.querySelector("#qrCanvasWrap canvas");
        return { alt: img && img.alt, src: img && img.src.length, label: c && c.getAttribute("aria-label"), role: c && c.getAttribute("role"),
          // Read from a copy made for reading, so the page's own canvas isn't read back again and again.
          px: c ? (() => { const k = document.createElement("canvas"); k.width = c.width; k.height = c.height; const x = k.getContext("2d", { willReadFrequently: true });
            x.drawImage(c, 0, 0); return Array.from(x.getImageData(2, 2, 1, 1).data.slice(0, 3)); })() : null };
      });
      let q = await code();
      expect(q.alt === T.alt && q.role === "img" && q.label === T.alt && JSON.stringify(q.px) === JSON.stringify([37, 99, 235]), `the generated code: ${JSON.stringify(q)}`);
      notes.push(`8 swatches (${ratios.map((r) => r.toFixed(2)).join(", ")}:1 on white), mouse and keyboard work, code drawn in #2563eb with alt "${T.alt}"`);
      // Custom color opens the native picker (counted here; a headless browser shows none); its colour is applied live.
      await page.evaluate(() => { window.__qrPicker = 0; document.getElementById("colorInput").showPicker = () => { window.__qrPicker++; }; });
      await page.click("#colorTrigger");
      await page.click("#customColorBtn");
      expect(await page.evaluate(() => window.__qrPicker) === 1 && (await st()).open, "Custom color didn't open the native picker");
      // Soft warning (#808080 is 3.95:1): shown under the control, generation still works.
      await page.$eval("#colorInput", (e) => { e.value = "#808080"; e.dispatchEvent(new Event("input", { bubbles: true })); });
      s = await st();
      expect(s.status === T.soft && /is-soft/.test(s.cls) && s.fill === rgb("#808080") && s.pressed.length === 0, `#808080: ${JSON.stringify(s)}`);
      await page.$eval("#colorInput", (e) => e.dispatchEvent(new Event("change", { bubbles: true })));
      s = await st();
      expect(!s.open && s.focus === "colorTrigger", `after the picker closes: ${JSON.stringify(s)}`);
      await page.click("#generateBtn");
      await page.locator("#result a[download]").waitFor({ timeout: 10000 });
      await page.waitForFunction(() => { const img = document.querySelector("#qrCanvasWrap img"), a = document.querySelector("#result a[download]"); return img && a && img.src === a.href; }, null, { timeout: 10000 });
      q = await code();
      expect(JSON.stringify(q.px) === JSON.stringify([128, 128, 128]) && q.alt === T.alt, `the #808080 code: ${JSON.stringify(q)}`);
      // Blocked: white and a near-white give the blocking message; Generate makes nothing new (the last code stays) and
      // puts focus on the colour button; a palette colour clears the message.
      for (const hex of ["#ffffff", "#f0f0f0", "#a0a0a0"]) {
        await page.$eval("#colorInput", (e, v) => { e.value = v; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); }, hex);
        await page.focus("#textInput");
        await page.click("#generateBtn");
        await page.waitForTimeout(200);
        s = await st();
        const after = await code();
        expect(s.status === T.block && /is-block/.test(s.cls) && s.focus === "colorTrigger" && after.src === q.src && JSON.stringify(after.px) === JSON.stringify([128, 128, 128]),
          `${hex} (${qrContrast(hex).toFixed(2)}:1): ${JSON.stringify(s)}, code ${JSON.stringify(after)}`);
      }
      await page.click("#colorTrigger");
      await page.click('.qr-swatch[data-color="#000000"]');
      s = await st();
      expect(s.status === "" && !/is-/.test(s.cls), `after picking ${T.names[0]}: ${JSON.stringify(s)}`);
      notes.push("Custom color opens the picker; #808080 warns and still generates; #ffffff, #f0f0f0 and #a0a0a0 block (code kept, focus on the colour button)");
      // Narrow screens: the open popover stays inside the window, with no sideways scroll and nothing below it moved.
      for (const w of [390, 320]) {
        await page.setViewportSize({ width: w, height: 900 });
        const before = await rowTop();
        await page.click("#colorTrigger");
        const f = await page.evaluate(() => { const r = document.getElementById("colorPopover").getBoundingClientRect(); return { left: r.left, right: r.right, vw: document.documentElement.clientWidth, overflow: document.documentElement.scrollWidth - innerWidth }; });
        expect(f.left >= 0 && f.right <= f.vw && f.overflow === 0 && await rowTop() === before, `at ${w} px the open popover is ${JSON.stringify(f)}`);
        await page.keyboard.press("Escape");
      }
      notes.push("at 390 and 320 px the open popover fits, 0 overflow, nothing moved");
      return notes.join("; ");
    },
  },
  {
    name: "QR hex field (QR Code Generator)",
    page: "/qr-code-generator/",
    vendor: ["/assets/vendor/qrcodejs/1.0.0/qrcode.min.js"],
    async run(page, lang) {
      const T = QR_TEXT[lang], notes = [];
      const st = () => page.evaluate(() => {
        const a = document.activeElement, s = document.getElementById("colorStatus"), h = document.getElementById("hexInput");
        return { open: !document.getElementById("colorPopover").hidden, focus: a ? (a.id || a.getAttribute("aria-label") || a.tagName) : "",
          value: document.getElementById("colorInput").value, hex: h.value, invalid: h.getAttribute("aria-invalid"), caret: h.selectionStart,
          border: (() => { const c = getComputedStyle(h); return `${c.borderTopWidth} ${c.borderTopStyle}`; })(), height: h.getBoundingClientRect().height,
          fill: getComputedStyle(document.getElementById("colorFill")).backgroundColor, status: s.textContent, level: /is-block/.test(s.className) ? "block" : /is-soft/.test(s.className) ? "soft" : "",
          pressed: [...document.querySelectorAll(".qr-swatch")].filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.dataset.color),
          roving: (document.querySelector('.qr-swatch[tabindex="0"]') || {}).dataset?.color };
      });
      const rgb = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;
      const open = async () => { if (!(await st()).open) await page.click("#colorTrigger"); };
      // Types a value into the Hex field and presses a key (Enter applies, Tab applies on leaving the field).
      const typeHex = async (text, key = "Enter") => { await open(); await page.fill("#hexInput", text); await page.press("#hexInput", key); return st(); };
      // Structure: "Hex" labels the field (both languages), which sits between the swatches and Custom color.
      const m = await page.evaluate(() => {
        const h = document.getElementById("hexInput"), l = document.querySelector('label[for="hexInput"]'), row = h.parentElement;
        return { label: l && l.textContent, type: h.type, attrs: ["maxlength", "autocomplete", "autocapitalize", "spellcheck", "inputmode", "placeholder"].map((a) => h.getAttribute(a)),
          name: h.labels && h.labels[0] && h.labels[0].textContent, value: h.value,
          before: row.previousElementSibling && row.previousElementSibling.classList.contains("qr-swatches"), after: row.nextElementSibling && row.nextElementSibling.classList.contains("qr-custom-row") };
      });
      expect(m.label === "Hex" && m.name === "Hex" && m.type === "text" && JSON.stringify(m.attrs) === JSON.stringify(["7", "off", "off", "false", "text", null]) && m.value === "#000000" && m.before && m.after,
        `the Hex field is ${JSON.stringify(m)}`);
      // Tab order inside the popover: the selected swatch, the Hex field, Custom color.
      await page.focus("#colorTrigger");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      const t1 = (await st()).focus;
      await page.keyboard.press("Tab");
      expect(t1 === "hexInput" && (await st()).focus === "customColorBtn", `Tab went from the swatch to ${t1}`);
      // Arrow keys edit the text: the caret moves, the swatches don't. Escape drops what was typed and closes.
      await page.fill("#hexInput", "#123456");
      for (const k of ["ArrowLeft", "ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown", "Home"]) await page.press("#hexInput", k);
      let s = await st();
      expect(s.focus === "hexInput" && s.caret === 0 && s.roving === "#000000" && s.value === "#000000", `arrow keys in the field: ${JSON.stringify(s)}`);
      await page.press("#hexInput", "End");
      expect((await st()).caret === 7, "End didn't move the caret to the end");
      await page.press("#hexInput", "Escape");
      s = await st();
      expect(!s.open && s.focus === "colorTrigger" && s.value === "#000000" && s.hex === "#000000", `after Escape: ${JSON.stringify(s)}`);
      // Valid values, applied with Enter (which closes the popover with focus on the button) or by leaving the field.
      const rows = [];
      for (const [text, want, level, key] of [["#767676", "#767676", "", "Enter"], ["808080", "#808080", "soft", "Enter"], ["#8f8f8f", "#8f8f8f", "block", "Enter"],
        ["fff", "#ffffff", "block", "Enter"], ["0f0", "#00ff00", "block", "Enter"], ["#2563EB", "#2563eb", "", "Enter"], ["#166534", "#166534", "", "Tab"]]) {
        s = await typeHex(text, key);
        const closed = key === "Enter" ? !s.open && s.focus === "colorTrigger" : s.open && s.focus === "customColorBtn";
        expect(closed && s.value === want && s.hex === want && s.fill === rgb(want) && s.level === level && s.invalid === null && s.status === (level ? T[level] : "") &&
          JSON.stringify(s.pressed) === JSON.stringify(QR_PALETTE.includes(want) ? [want] : []), `"${text}" with ${key}: ${JSON.stringify(s)}`);
        rows.push(`${text} -> ${want} (${qrContrast(want).toFixed(2)}:1, ${level || "no message"})`);
        if (key === "Tab") await page.keyboard.press("Escape");
      }
      notes.push(rows.join(", "));
      // Generation follows the field: #767676 generates; #8f8f8f and fff block it (code kept, focus on the colour button).
      await typeHex("#767676");
      await page.fill("#textInput", "https://orisod.com/");
      await page.click("#generateBtn");
      await page.locator("#result a[download]").waitFor({ timeout: 10000 });
      const src = () => page.evaluate(() => { const i = document.querySelector("#qrCanvasWrap img"); return i ? i.src : ""; });
      await page.waitForFunction(() => { const img = document.querySelector("#qrCanvasWrap img"), a = document.querySelector("#result a[download]"); return img && a && img.src === a.href; }, null, { timeout: 10000 });
      const made = await src();
      expect(made.length > 100, "#767676 didn't generate a code");
      for (const text of ["#8f8f8f", "fff"]) {
        await typeHex(text);
        await page.focus("#textInput");
        await page.click("#generateBtn");
        await page.waitForTimeout(200);
        s = await st();
        expect(s.level === "block" && s.focus === "colorTrigger" && await src() === made, `Generate with ${text}: ${JSON.stringify(s)}`);
      }
      notes.push("#767676 generates; #8f8f8f and fff block Generate (code kept, focus on the colour button)");
      // Invalid values put the last valid one back and mark the field (aria-invalid and a 2px dashed border, same height)
      // until the next edit; the popover stays open with focus in the field. No text is added.
      await typeHex("#2563eb");
      await open();
      const h0 = (await st()).height;
      for (const text of ["zzz", "12345", "#12345g"]) {
        s = await typeHex(text);
        expect(s.open && s.focus === "hexInput" && s.hex === "#2563eb" && s.value === "#2563eb" && s.invalid === "true" && s.border === "2px dashed" && s.height === h0 && s.status === "",
          `"${text}": ${JSON.stringify(s)}`);
        await page.keyboard.press("Escape");
      }
      await typeHex("zzz");
      await page.keyboard.press("Backspace");
      s = await st();
      expect(s.invalid === null && s.border === "1px solid", `after the next edit: ${JSON.stringify(s)}`);
      await page.keyboard.press("Escape");
      notes.push("zzz, 12345 and #12345g put #2563eb back with aria-invalid and a dashed border until the next edit");
      // A swatch, the native picker and a click outside with a typed value all keep the field in step.
      await open();
      await page.click('.qr-swatch[data-color="#b91c1c"]');
      await open();
      expect((await st()).hex === "#b91c1c", "a swatch didn't update the Hex field");
      await page.$eval("#colorInput", (e) => { e.value = "#13579b"; e.dispatchEvent(new Event("input", { bubbles: true })); });
      s = await st();
      expect(s.hex === "#13579b" && s.pressed.length === 0, `the picker's colour in the field: ${JSON.stringify(s)}`);
      await page.fill("#hexInput", "#374151");
      await page.mouse.click(5, 5);
      s = await st();
      expect(!s.open && s.value === "#374151" && JSON.stringify(s.pressed) === JSON.stringify(["#374151"]), `typed, then a click outside: ${JSON.stringify(s)}`);
      notes.push("a swatch, the picker and a click outside keep the field in step");
      // Narrow screens: the open popover, now with the field, stays inside the window and moves nothing.
      for (const w of [390, 320]) {
        await page.setViewportSize({ width: w, height: 900 });
        const before = await page.evaluate(() => document.querySelector(".action-row").getBoundingClientRect().top);
        await page.click("#colorTrigger");
        const f = await page.evaluate(() => { const r = document.getElementById("colorPopover").getBoundingClientRect(), h = document.getElementById("hexInput").getBoundingClientRect();
          return { left: r.left, right: r.right, hexRight: h.right, vw: document.documentElement.clientWidth, overflow: document.documentElement.scrollWidth - innerWidth,
            row: document.querySelector(".action-row").getBoundingClientRect().top }; });
        expect(f.left >= 0 && f.right <= f.vw && f.hexRight <= f.right && f.overflow === 0 && f.row === before, `at ${w} px: ${JSON.stringify(f)}`);
        await page.keyboard.press("Escape");
      }
      notes.push("at 390 and 320 px the popover with the field fits, 0 overflow, nothing moved");
      return notes.join("; ");
    },
  },
  {
    name: "Frame batch 2 layout (Convert to Markdown)",
    page: "/convert-to-markdown/",
    vendor: ["/assets/vendor/turndown/7.2.4/turndown.js", "/assets/vendor/turndown-plugin-gfm/1.0.2/turndown-plugin-gfm.js"],
    async run(page) {
      const notes = [];
      for (const w of [1280, 390]) {
        await page.setViewportSize({ width: w, height: 900 });
        const m = await page.evaluate(() => {
          const r = (id) => document.getElementById(id).getBoundingClientRect();
          const b = ["copyBtn", "downloadBtn", "clearBtn"].map(r), row = document.querySelector(".output-actions"), tool = document.querySelector(".tool").getBoundingClientRect();
          const panes = [...document.querySelectorAll(".dual-pane .pane")].map((p) => p.getBoundingClientRect());
          const labels = [...document.querySelectorAll(".dual-pane .pane-label")].map((l) => l.getBoundingClientRect().top);
          return { inPane: !!row.closest(".pane"), afterPanes: row.previousElementSibling && row.previousElementSibling.classList.contains("dual-pane"),
            tops: b.map((x) => Math.round(x.top)), mids: b.map((x) => Math.round(x.left + x.width / 2 - (tool.left + tool.width / 2))),
            rowMid: (() => { const L = Math.min(...b.map((x) => x.left)), R = Math.max(...b.map((x) => x.right)); return Math.round((L + R) / 2 - (tool.left + tool.width / 2)); })(),
            paneH: panes.map((p) => Math.round(p.height)), labelTops: labels.map(Math.round), overflow: document.documentElement.scrollWidth - innerWidth };
        });
        expect(!m.inPane && m.afterPanes && m.overflow === 0, `at ${w} px: ${JSON.stringify(m)}`);
        if (w === 1280) {
          expect(new Set(m.tops).size === 1 && Math.abs(m.rowMid) <= 1, `at 1280 px the actions are not one centred row: ${JSON.stringify(m)}`);
          expect(m.paneH[0] === m.paneH[1] && m.labelTops[0] === m.labelTops[1], `at 1280 px the panes differ: ${JSON.stringify(m)}`);
          notes.push(`1280 px: one centred row, panes ${m.paneH.join("/")} px, titles level`);
        } else {
          expect(new Set(m.tops).size === 3 && m.mids.every((x) => Math.abs(x) <= 1), `at 390 px the actions don't stack centred: ${JSON.stringify(m)}`);
          notes.push("390 px: the three actions stack, centred, 0 overflow");
        }
      }
      return notes.join("; ");
    },
  },
  {
    name: "Frame batch 2 highlight tokens (AI Writing Checker)",
    page: "/ai-writing-checker/",
    vendor: [],
    async run(page, lang) {
      const out = [];
      for (const theme of ["dark", "light"]) {
        const t = await page.evaluate((th) => {
          document.documentElement.setAttribute("data-theme", th);
          const cs = getComputedStyle(document.documentElement);
          return ["--o-hl-yellow", "--o-hl-green", "--o-hl-blue", "--o-hl-ink", "--o-hl-yellow-line", "--o-hl-green-line", "--o-hl-blue-line"].map((n) => [n, cs.getPropertyValue(n).trim()]);
        }, theme);
        const missing = t.filter(([, v]) => !/^#[0-9a-f]{6}$/i.test(v));
        expect(missing.length === 0, `${theme}: missing tokens ${JSON.stringify(missing)}`);
        await page.fill("#textInput", "");
        await page.fill("#textInput", lang === "es"
          ? "Cabe destacar que vamos a profundizar en esto. El plan funciona \u2014 casi siempre. El equipo está de acuerdo. El equipo descansa. El equipo gana."
          : "It's worth noting that we delve into this. The plan works \u2014 mostly. The team agrees. The team rests. The team wins.");
        await page.waitForFunction(() => ["hl-phrase", "hl-opener", "hl-emdash"].every((c) => document.querySelector(`#annotatedBox mark.${c}`)), null, { timeout: 5000 });
        const m = await page.evaluate(() => [["hl-phrase", "sw-phrase", "--o-hl-yellow"], ["hl-opener", "sw-opener", "--o-hl-green"], ["hl-emdash", "sw-emdash", "--o-hl-blue"]].map(([mk, sw, tok]) => {
          const probe = document.createElement("span"); probe.style.color = `var(${tok})`; document.body.appendChild(probe); const want = getComputedStyle(probe).color; probe.remove();
          const ink = document.createElement("span"); ink.style.color = "var(--o-hl-ink)"; document.body.appendChild(ink); const inkC = getComputedStyle(ink).color; ink.remove();
          const mark = document.querySelector(`mark.${mk}`), swatch = document.querySelector(`.legend-swatch.${sw}`);
          return { mk, want, mark: mark && getComputedStyle(mark).backgroundColor, swatch: getComputedStyle(swatch).backgroundColor, ink: mark && getComputedStyle(mark).color, inkC };
        }));
        for (const x of m) expect(x.mark === x.want && x.swatch === x.want && x.ink === x.inkC, `${theme}: ${JSON.stringify(x)}`);
        out.push(`${theme}: 7 tokens set; each highlight and legend square uses its token, ink is --o-hl-ink`);
      }
      const names = await page.$$eval("#summaryCards .summary-card", (c) => c.map((x) => x.textContent.split(":")[0].trim()));
      expect(names.length >= 3, `the summary names ${JSON.stringify(names)}`);
      out.push(`summary names: ${names.slice(0, 3).join(", ")}`);
      return out.join("; ");
    },
  },
  {
    name: "Frame batch 2 (QR Code Generator)",
    page: "/qr-code-generator/",
    vendor: ["/assets/vendor/qrcodejs/1.0.0/qrcode.min.js"],
    async run(page, lang) {
      const name = lang === "es" ? "codigo-qr-orisod.png" : "qr-code-orisod.png";
      const out = [];
      for (const size of ["200", "800"]) {
        await page.fill("#textInput", "https://orisod.com/");
        await page.selectOption("#sizeSelect", size);
        await page.click("#generateBtn");
        const link = page.locator(`#result a[download="${name}"]`);
        await link.waitFor({ timeout: 10000 });
        expect(await link.getAttribute("class") === "o-btn o-btn-primary", `the download link's class is "${await link.getAttribute("class")}"`);
        const file = await savedFrom(page, () => link.click());
        const w = file.bytes.readUInt32BE(16), h = file.bytes.readUInt32BE(20);
        expect(file.bytes.subarray(1, 4).toString("latin1") === "PNG" && w === +size && h === +size, `size ${size}: the PNG is ${w}x${h}`);
        out.push(`${size}: ${w}x${h}`);
      }
      // At 390 px the 800 px code is shown scaled down, with nothing past the page edge.
      await page.setViewportSize({ width: 390, height: 900 });
      const fit = await page.evaluate(() => { const w = document.getElementById("qrCanvasWrap"), r = w.getBoundingClientRect(); return { right: Math.round(r.right), page: document.documentElement.clientWidth, over: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
      expect(fit.over === 0 && fit.right <= fit.page, `at 390px the code runs past the page: ${JSON.stringify(fit)}`);
      return `${name} downloads at the chosen size (${out.join(", ")}); at 390px the 800px code fits the page`;
    },
  },
];
// EXIF Remover keeps photos upright. A camera stores a turned photo as taken and records how to show it in the EXIF
// orientation tag (1 to 8, with 2, 4, 5 and 7 mirrored); the browser already applies the tag when it decodes an <img>,
// so the tool must draw what the browser shows and must not apply the tag a second time. Each fixture is one 80 x 48 JPEG
// stored with a red block in its top-left corner and a blue block in its top-right corner, tagged 1 to 8, plus one with
// no EXIF at all. EXIF_SHOWN is where the two blocks end up once the tag is applied (computed from the EXIF definition of
// each value, not read from a browser), and the case checks the page's <img> and the downloaded copy against it, and that
// the copy carries no EXIF segment, no thumbnail and none of the fixture's text.
const EXIF_W = 80, EXIF_H = 48;
const EXIF_SHOWN = {
  0: { w: EXIF_W, h: EXIF_H, red: "TL", blue: "TR" },
  1: { w: EXIF_W, h: EXIF_H, red: "TL", blue: "TR" },
  2: { w: EXIF_W, h: EXIF_H, red: "TR", blue: "TL" },
  3: { w: EXIF_W, h: EXIF_H, red: "BR", blue: "BL" },
  4: { w: EXIF_W, h: EXIF_H, red: "BL", blue: "BR" },
  5: { w: EXIF_H, h: EXIF_W, red: "TL", blue: "BL" },
  6: { w: EXIF_H, h: EXIF_W, red: "TR", blue: "BR" },
  7: { w: EXIF_H, h: EXIF_W, red: "BR", blue: "TR" },
  8: { w: EXIF_H, h: EXIF_W, red: "BL", blue: "TL" },
};
// An APP1 Exif segment (little-endian TIFF) with IFD0 holding Make "TestCam" and, unless orientation is 0, the
// orientation tag.
function exifSegment(orientation) {
  const entries = [[0x010f, 2, 8, "make"], ...(orientation ? [[0x0112, 3, 1, orientation]] : [])];
  const ifdSize = 2 + entries.length * 12 + 4;
  const tiff = Buffer.alloc(8 + ifdSize + 8);
  tiff.write("II", 0, "latin1"); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(entries.length, 8);
  entries.forEach(([tag, type, count, value], i) => {
    const at = 10 + i * 12;
    tiff.writeUInt16LE(tag, at); tiff.writeUInt16LE(type, at + 2); tiff.writeUInt32LE(count, at + 4);
    if (value === "make") { tiff.writeUInt32LE(8 + ifdSize, at + 8); tiff.write("TestCam\0", 8 + ifdSize, "latin1"); }
    else tiff.writeUInt16LE(value, at + 8);
  });
  const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}
async function exifFixture(page, orientation) {
  const b64 = await page.evaluate(([w, h]) => {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#f00"; ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = "#00f"; ctx.fillRect(w - 16, 0, 16, 16);
    return c.toDataURL("image/jpeg", 0.95).split(",")[1];
  }, [EXIF_W, EXIF_H]);
  const jpeg = Buffer.from(b64, "base64");
  if (!orientation) return jpeg;
  // After SOI and the APP0 (JFIF) segment if there is one.
  const at = jpeg[3] === 0xe0 ? 4 + jpeg.readUInt16BE(4) : 2;
  return Buffer.concat([jpeg.subarray(0, at), exifSegment(orientation), jpeg.subarray(at)]);
}
// The APPn segments of a JPEG (marker bytes), and whether a second SOI (an embedded thumbnail) appears after the first.
function jpegAppSegments(buf) {
  const apps = [];
  for (let i = 2; i + 4 <= buf.length && buf[i] === 0xff;) {
    const m = buf[i + 1];
    if (m === 0xda) break;
    if (m >= 0xe0 && m <= 0xef) apps.push(m.toString(16));
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return { apps, thumbnail: buf.indexOf(Buffer.from([0xff, 0xd8, 0xff]), 2) > -1 };
}
// Size and the colour at each corner (8 px in) of an image, from a data or blob address: red, blue, white or other.
function exifCorners(page, src) {
  return page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const name = ([r, g, b]) => (r > 200 && g < 80 && b < 80 ? "red" : b > 200 && r < 80 && g < 80 ? "blue" : r > 200 && g > 200 && b > 200 ? "white" : `rgb(${r},${g},${b})`);
    const at = (x, y) => name(ctx.getImageData(x, y, 1, 1).data);
    return { w, h, TL: at(8, 8), TR: at(w - 9, 8), BL: at(8, h - 9), BR: at(w - 9, h - 9) };
  }, src);
}
function exifMatches(got, want) {
  const corners = { TL: "white", TR: "white", BL: "white", BR: "white", [want.red]: "red", [want.blue]: "blue" };
  return got.w === want.w && got.h === want.h && ["TL", "TR", "BL", "BR"].every((k) => got[k] === corners[k]);
}
const EXIF_ORIENTATION_CASE = {
  name: "EXIF Remover keeps photos upright",
  page: "/exif-remover/",
  vendor: [],
  async run(page) {
    const rows = [], segments = new Set();
    for (const o of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
      const want = EXIF_SHOWN[o];
      const input = await exifFixture(page, o);
      const shown = await exifCorners(page, "data:image/jpeg;base64," + input.toString("base64"));
      expect(exifMatches(shown, want), `orientation ${o}: the browser shows the input as ${JSON.stringify(shown)}, expected ${JSON.stringify(want)}`);
      await page.evaluate(() => { document.getElementById("result").innerHTML = ""; });
      await page.setInputFiles("#fileInput", { name: `turned-${o}.jpg`, mimeType: "image/jpeg", buffer: input });
      await page.locator("#removeBtn:not([disabled])").waitFor({ timeout: 10000 });
      await page.click("#removeBtn");
      const link = page.locator("#result a[download]");
      await link.waitFor({ timeout: 10000 });
      const href = await link.getAttribute("href");
      const out = Buffer.from(await page.evaluate(async (u) => [...new Uint8Array(await (await fetch(u)).arrayBuffer())], href));
      const got = await exifCorners(page, href);
      expect(exifMatches(got, want), `orientation ${o}: the clean copy is ${JSON.stringify(got)}, expected ${JSON.stringify(want)} (as the browser shows the input)`);
      const seg = jpegAppSegments(out);
      expect(out[0] === 0xff && out[1] === 0xd8, `orientation ${o}: the clean copy isn't a JPEG`);
      // APP0 is the JFIF header and APP2 the colour profile the browser's encoder writes; APP1 would be EXIF or XMP.
      expect(!seg.apps.some((m) => m !== "e0" && m !== "e2") && !seg.thumbnail && out.indexOf("Exif") < 0 && out.indexOf("TestCam") < 0 && out.indexOf("http://ns.adobe.com/xap") < 0,
        `orientation ${o}: the clean copy still carries metadata: segments ${seg.apps.join(",")}, thumbnail ${seg.thumbnail}`);
      segments.add(seg.apps.join("+"));
      rows.push(`${o || "none"}: ${got.w}x${got.h} red ${want.red} blue ${want.blue}`);
    }
    return `each turned photo (tag 1 to 8, and no EXIF) comes out as the browser shows it, with APP segments ${[...segments].join(" / ")} only (no EXIF or XMP, no thumbnail): ` +
      rows.join("; ") + "; " + mustFail("a copy turned twice", () => expect(exifMatches({ ...EXIF_SHOWN[6], w: EXIF_W, h: EXIF_H, TL: "white", TR: "white", BL: "white", BR: "white" }, EXIF_SHOWN[6]), "x"));
  },
};

// The approved 2.0 fixes, named "2.0 fix: ...", each proved against the page before it (--group fixes).
const FIX_CASES = [imageFixCases, markFixCases, pagesFixCases, sharedFixCases].flatMap((make) => make({ expect, mustFail, savedFrom, docxLines, PDFJS, PDFJS_WORKER, PDFLIB, JSPDF }));
const CASES = [
  {
    name: "spark-md5",
    page: "/hash-checksum-generator/",
    vendor: ["/assets/vendor/spark-md5/3.0.2/spark-md5.min.js"],
    async run(page) {
      await page.fill("#textInput", "abc");
      const row = page.locator('.hash-row[data-algo="MD5"] .hash-value');
      await row.waitFor({ timeout: 10000 });
      const md5 = (await row.textContent()).trim();
      expect(md5 === "900150983cd24fb0d6963f7d28e17f72", `MD5("abc") was ${md5}`);
      return `MD5("abc") = ${md5}`;
    },
  },
  {
    name: "qrcodejs",
    page: "/qr-code-generator/",
    vendor: ["/assets/vendor/qrcodejs/1.0.0/qrcode.min.js"],
    async run(page, lang) {
      await page.fill("#textInput", "https://orisod.com/");
      await page.click("#generateBtn");
      const link = page.locator(`#result a[download="${lang === "es" ? "codigo-qr" : "qr-code"}-orisod.png"]`);
      await link.waitFor({ timeout: 10000 });
      const href = await link.getAttribute("href");
      expect(href.startsWith("data:image/png;base64,"), "the download link isn't a PNG");
      const info = await page.evaluate(() => {
        const c = document.querySelector("#qrCanvasWrap canvas");
        const { data } = c.getContext("2d").getImageData(0, 0, c.width, c.height);
        let dark = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] < 150) dark++;
        return { w: c.width, h: c.height, dark: dark / (c.width * c.height) };
      });
      expect(info.w > 100 && info.w === info.h, `QR canvas is ${info.w}x${info.h}`);
      expect(info.dark > 0.25 && info.dark < 0.75, `QR canvas is ${Math.round(info.dark * 100)}% dark, not a QR code`);
      return `${info.w}x${info.h} QR image, ${Math.round(info.dark * 100)}% dark modules, PNG download offered`;
    },
  },
  {
    name: "suncalc",
    page: "/hebrew-calendar-generator/",
    vendor: ["/assets/vendor/suncalc/1.9.0/suncalc.min.js"],
    noJspdf: true,
    async run(page, lang) {
      await page.fill("#citySearchInput", "Jerus");
      const city = page.locator("#citySuggestions .city-suggestion").first();
      await city.waitFor({ timeout: 15000 });
      await city.click();
      const chosen = await page.inputValue("#citySearchInput");
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.click("#downloadBtn")]);
      const bytes = await readFile(await download.path());
      expect(bytes.subarray(0, 5).toString() === "%PDF-", "the download isn't a PDF");
      const text = pdfText(bytes);
      const word = lang === "es" ? "Velas" : "Candles";
      const times = text.match(new RegExp(`${word} \\d{1,2}:\\d{2}`, "g")) || [];
      expect(times.length >= 40, `the PDF has ${times.length} "${word} <time>" lines`);
      return `${chosen}: ${download.suggestedFilename()}, ${bytes.length} bytes, ${times.length} candle-lighting times (e.g. "${times[0]}")`;
    },
  },
  {
    // A city typed before cities.json arrives. The request is held (never by a timer) until the
    // city is typed and the empty list is read, then released: the list must open by itself, with
    // no further keystroke, and keep working by keyboard. ES types the exonym "Jerusalén".
    name: "Hebrew calendar: city typed before the city list loads",
    page: "/hebrew-calendar-generator/",
    vendor: [],
    noJspdf: true,
    broken: () => ({ path: CITIES_FILE, mode: "hold" }),
    async run(page, lang, ctl) {
      await withinCase(ctl.held, `${CITIES_FILE} was never requested`);
      const typed = lang === "es" ? "Jerusalén" : "Jerus";
      await page.click("#citySearchInput");
      await page.keyboard.type(typed);
      const before = await citySearchState(page);
      expect(before.value === typed, `the field reads ${JSON.stringify(before.value)}, not ${JSON.stringify(typed)}`);
      expect(!before.open && before.rows.length === 0, `the list was already open before ${CITIES_FILE} arrived: ${JSON.stringify(before)}`);
      ctl.repair();
      await page.waitForFunction(() => document.querySelector("#citySuggestions.open .city-suggestion"), null, { timeout: 15000 })
        .catch(async () => { throw new Error(`${CITIES_FILE} arrived but no list opened for "${typed}": ${JSON.stringify(await citySearchState(page))}`); });
      const after = await citySearchState(page);
      const expectListed = (s) => {
        expect(s.value === typed && s.focus === "citySearchInput", `the field changed: ${JSON.stringify(s)}`);
        expect(s.open && s.rows[0] === "Jerusalem Israel", `after ${CITIES_FILE} arrived the list shows ${JSON.stringify(s.rows)} (open: ${s.open})`);
        expect(!s.alerts.length, `an error line is showing: ${JSON.stringify(s.alerts)}`);
      };
      expectListed(after);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      const chosen = await citySearchState(page);
      expect(chosen.value === "Jerusalem, Israel" && !chosen.open, `ArrowDown and Enter gave ${JSON.stringify(chosen)}`);
      expect(chosen.status.includes("Jerusalem, Israel") && chosen.status.includes("Asia/Jerusalem"), `the location reads "${chosen.status}"`);
      return `typed "${typed}" while ${CITIES_FILE} was held: no list; released: the list opened by itself (${after.rows.slice(0, 3).join(", ")}); ArrowDown + Enter chose ${chosen.value}; ` +
        [mustFail("the old code: no list after the file arrived", () => expectListed({ ...after, open: before.open, rows: before.rows })),
          mustFail("the city list error shown", () => expectListed({ ...after, alerts: ["x"] }))].join("; ");
    },
  },
  {
    // cities.json answers 404: the page must say so (role="alert") instead of staying silent,
    // and the calendar data's own error line must stay hidden.
    name: "Hebrew calendar: city list fails to load",
    page: "/hebrew-calendar-generator/",
    vendor: [],
    noJspdf: true,
    broken: () => ({ path: CITIES_FILE, mode: "404" }),
    async run(page, lang) {
      const want = lang === "es"
        ? "No se pudo cargar la lista de ciudades. Recarga la página para intentarlo de nuevo, o usa tu ubicación o la latitud y la longitud."
        : "The city list could not load. Reload the page to try again, or use your location or latitude and longitude instead.";
      await page.click("#citySearchInput");
      await page.keyboard.type("Jerus");
      await page.locator("#cityLoadError").waitFor({ state: "visible", timeout: 15000 })
        .catch(async () => { throw new Error(`${CITIES_FILE} answered 404 but no city list error showed: ${JSON.stringify(await citySearchState(page))}`); });
      const s = await citySearchState(page);
      const expectError = (got) => {
        expect(got.alerts.length === 1 && got.alerts[0] === want, `the error lines showing are ${JSON.stringify(got.alerts)}`);
        expect(got.errorRole === "alert", `#cityLoadError has role ${JSON.stringify(got.errorRole)}`);
        expect(!got.open && !got.rows.length, `a list opened: ${JSON.stringify(got.rows)}`);
      };
      expectError(s);
      return `the city list error is shown with role="alert", no list, the calendar data error hidden; ` +
        [mustFail("silent failure (no error line)", () => expectError({ ...s, alerts: [] })),
          mustFail("the calendar data error instead", () => expectError({ ...s, alerts: ["⚠️ Calendar data failed to load"] }))].join("; ");
    },
  },
  {
    name: "turndown + turndown-plugin-gfm",
    page: "/convert-to-markdown/",
    vendor: ["/assets/vendor/turndown/7.2.4/turndown.js", "/assets/vendor/turndown-plugin-gfm/1.0.2/turndown-plugin-gfm.js"],
    async run(page) {
      await page.click('#modeRow [data-mode="html"]');
      await page.fill("#htmlInput", "<h2>Fruit</h2><table><thead><tr><th>Name</th><th>Qty</th></tr></thead>" +
        "<tbody><tr><td>Apple</td><td>3</td></tr><tr><td>Pear</td><td>5</td></tr></tbody></table>");
      await page.waitForFunction(() => document.getElementById("markdownOutput").value.includes("| Pear"), null, { timeout: 10000 });
      const md = await page.inputValue("#markdownOutput");
      const want = "## Fruit\n\n| Name | Qty |\n| --- | --- |\n| Apple | 3 |\n| Pear | 5 |";
      expect(md === want, `Markdown was:\n${md}`);
      return "HTML table became a pipe table (## Fruit | Name | Qty | ...)";
    },
  },
  {
    name: "pdf-lib (Merge PDF)",
    page: "/merge-pdf/",
    // PDF.js draws the file list's thumbnails and loads only once a PDF is added, so it may not have loaded by the
    // time this merge is done (checked, with its worker, in "Lazy PDF.js (Merge PDF)" and "Page frame (Merge PDF)").
    vendor: ["/assets/vendor/pdf-lib/1.17.1/pdf-lib.min.js"],
    async run(page, lang, ctl) {
      const a = { name: "a.pdf", mimeType: "application/pdf", buffer: fixturePdf("Fixture A", ["page 1", "page 2"]) };
      const b = { name: "b.pdf", mimeType: "application/pdf", buffer: fixturePdf("Fixture B", ["page 1", "page 2", "page 3"]) };
      const want = pdfPageCount(a.buffer) + pdfPageCount(b.buffer);
      expect(want === 5, `the fixtures have ${want} pages, not 2 + 3`);
      // Merge is clicked right after adding, before pdf-lib (which loads on demand) or the thumbnails have loaded:
      // the click waits for the same load, and pdf-lib is requested once.
      const before = await page.evaluate(() => typeof window.PDFLib);
      await page.setInputFiles("#fileInput", [a, b]);
      await page.click("#mergeBtn");
      const link = page.locator(`#result a[download="a-${lang === "es" ? "unido" : "merged"}-orisod.pdf"]`);
      await settledMergeLink(page, link);
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const bytes = await readFile(await download.path());
      expect(bytes.subarray(0, 5).toString() === "%PDF-", "the download isn't a PDF");
      const pages = pdfPageCount(bytes);
      expect(pages === want, `the merged PDF has ${pages} pages, not ${want}`);
      const order = pdfText(bytes).trim().split("\n");
      const wantOrder = ["Fixture A page 1", "Fixture A page 2", "Fixture B page 1", "Fixture B page 2", "Fixture B page 3"];
      expect(order.join("|") === wantOrder.join("|"), `merged pages read ${JSON.stringify(order)}`);
      const counts = lazyCounts(ctl.requests);
      expect(before === "undefined" && counts.pdflib === 1, `pdf-lib before adding: ${before}; requested ${counts.pdflib} times`);
      return `Merge clicked right after adding: 2-page + 3-page PDF merged into ${pages} pages, in order (${bytes.length} bytes), pdf-lib requested once`;
    },
  },
  // Merge PDF loads PDF.js only when the first PDF is added (the lazy-loading pilot): nothing on page load, one
  // request each for the library and its worker however many files are added and however fast, thumbnails drawn;
  // a library or worker that fails or never answers shows the alert, merging still works without thumbnails,
  // and the next file added loads it and draws every thumbnail.
  {
    name: "Lazy PDF.js (Merge PDF)",
    page: "/merge-pdf/",
    vendor: ["/assets/vendor/pdf-lib/1.17.1/pdf-lib.min.js", PDFJS, PDFJS_WORKER],
    worker: PDFJS_WORKER,
    async run(page, lang, ctl) {
      const out = [];
      await page.waitForTimeout(1500);
      const atLoad = { lib: await page.evaluate(() => typeof window.pdfjsLib), pdfLib: await page.evaluate(() => typeof window.PDFLib), ...lazyCounts(ctl.requests) };
      const expectNothingAtLoad = (s) => expect(s.lib === "undefined" && s.pdfLib === "undefined" && s.pdfjs === 0 && s.worker === 0 && s.pdflib === 0,
        `on page load: ${JSON.stringify(s)}`);
      expectNothingAtLoad(atLoad);
      out.push("on page load no request for pdf.min.js, its worker or pdf-lib, and no pdfjsLib or PDFLib");
      await lazyWatchStatus(page);
      // Two quick adds (reduced motion, so each is read at once, while the first load is still running), then a third.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setInputFiles("#fileInput", lazyPdf("a", 2));
      await page.setInputFiles("#fileInput", lazyPdf("b", 3));
      await lazyThumbs(page, 2);
      const two = lazyCounts(ctl.requests);
      await page.setInputFiles("#fileInput", lazyPdf("c", 1));
      await lazyThumbs(page, 3);
      const three = lazyCounts(ctl.requests);
      const expectOnce = (s, when) => expect(s.pdfjs === 1 && s.worker === 1 && s.pdflib === 1,
        `${when}: pdf.min.js requested ${s.pdfjs} times, the worker ${s.worker} times, pdf-lib ${s.pdflib} times`);
      expectOnce(two, "after two quick adds");
      expectOnce(three, "after a third file");
      await page.waitForFunction(() => window.PDFLib, null, { timeout: 30000 });
      const st = await lazyState(page);
      expect(st.said.includes(LAZY_TEXT[lang].loading), `the status never said "${LAZY_TEXT[lang].loading}" (it said ${JSON.stringify(st.said)})`);
      expect(st.progress === "" && st.error === "", `after loading the status says "${st.progress}" and the error line "${st.error}"`);
      expect(st.metas[0].startsWith(lang === "es" ? "2 páginas · " : "2 pages · "), `file rows: ${st.metas.join(" | ")}`);
      out.push(`two quick adds and a third: pdf.min.js, the worker and pdf-lib requested once each, 3 thumbnails, "${LAZY_TEXT[lang].loading}" shown while loading`);
      out.push(await lazyMerge(page, lang, "a", ["a 1", "a 2", "b 1", "b 2", "b 3", "c 1"]));
      expectOnce(lazyCounts(ctl.requests), "after merging");
      const live = await lazyState(page);
      expectLiveStatus(live, lang);
      out.push(`the status line is role="status" and said "${LAZY_TEXT[lang].loading}" once for three files; each "Processing" line was aria-busy and "Done" was not`);
      // A password-protected PDF (made by jsPDF in the page) keeps its file icon and shows only its size, as before
      // the lazy load, with no new request; merging it reports the merge error.
      await page.addScriptTag({ url: SITE + JSPDF });
      const locked = await page.evaluate(() => {
        const d = new window.jspdf.jsPDF({ encryption: { userPassword: "secret", ownerPassword: "owner", userPermissions: ["print"] } });
        d.text("Locked", 20, 20);
        let s = "";
        for (const b of new Uint8Array(d.output("arraybuffer"))) s += String.fromCharCode(b);
        return btoa(s);
      });
      await page.setInputFiles("#fileInput", { name: "locked.pdf", mimeType: "application/pdf", buffer: Buffer.from(locked, "base64") });
      await page.waitForTimeout(1500);
      const pw = await lazyState(page);
      const expectLocked = (s) => expect(s.imgs === 3 && s.icons === 1 && / KB$/.test(s.metas[3]) && !s.metas[3].includes("·") && s.error === "",
        `with a password-protected 4th file: ${JSON.stringify(s)}`);
      expectLocked(pw);
      expectOnce(lazyCounts(ctl.requests), "after a password-protected file");
      await page.click("#mergeBtn");
      await page.waitForFunction((m) => document.getElementById("errorMsg").textContent === m, LAZY_TEXT[lang].mergeFail, { timeout: 30000 });
      out.push("a password-protected 4th file keeps its file icon and size only, no new request, and merging reports the merge error");
      return out.join("; ") + "; " + [
        mustFail("a thumbnail for the locked file", () => expectLocked({ ...pw, imgs: 4, icons: 0 })),
        mustFail("pdf.min.js requested on load", () => expectNothingAtLoad({ ...atLoad, pdfjs: 1 })),
        mustFail("a second worker request", () => expectOnce({ ...three, worker: 2 }, "test")),
        mustFail("pdf-lib requested on load", () => expectNothingAtLoad({ ...atLoad, pdflib: 1 })),
        mustFail("a second pdf-lib request", () => expectOnce({ ...three, pdflib: 2 }, "test")),
        mustFail("the loading status written twice", () => expectLiveStatus({ ...live, said: [...live.said, "", LAZY_TEXT[lang].loading] }, lang)),
        mustFail("no role on the status line", () => expectLiveStatus({ ...live, role: null }, lang)),
        mustFail("an assertive status line", () => expectLiveStatus({ ...live, live: "assertive" }, lang)),
        mustFail("a Processing line announced", () => expectLiveStatus({ ...live, busy: live.busy.map(([x, b]) => [x, x.startsWith("Pro") ? null : b]) }, lang)),
      ].join("; ");
    },
  },
  ...[["library", PDFJS], ["worker", PDFJS_WORKER]].map(([what, file]) => ({
    name: `Lazy PDF.js (Merge PDF, ${what} 404)`,
    page: "/merge-pdf/",
    vendor: ["/assets/vendor/pdf-lib/1.17.1/pdf-lib.min.js", PDFJS, PDFJS_WORKER],
    broken: () => ({ path: file, mode: "404" }),
    async run(page, lang, ctl) {
      await page.setInputFiles("#fileInput", [lazyPdf("a", 2), lazyPdf("b", 1)]);
      await lazyExpectFailed(page, lang);
      const merged = await lazyMerge(page, lang, "a", ["a 1", "a 2", "b 1"]);
      const failed = lazyCounts(ctl.requests);
      expect(failed.pdflib === 1, `pdf-lib requested ${failed.pdflib} times while PDF.js failed`);
      ctl.repair();
      await page.setInputFiles("#fileInput", lazyPdf("c", 1));
      await lazyThumbs(page, 3);
      const st = await lazyState(page);
      expect(st.error === "", `after the retry the error line still says "${st.error}"`);
      const now = lazyCounts(ctl.requests);
      expect(now.pdflib === 1, `pdf-lib requested ${now.pdflib} times after the retry`);
      return `${file.split("/").pop()} answered 404: the alert shows, the rows keep their file icon, and ${merged} (pdf-lib requested once); ` +
        `the next file added loads PDF.js and draws all 3 thumbnails (pdf.min.js requested ${failed.pdfjs} then ${now.pdfjs} times, the worker ${failed.worker} then ${now.worker})`;
    },
  })),
  {
    name: "Lazy PDF.js (Merge PDF, library stalls)",
    page: "/merge-pdf/",
    vendor: ["/assets/vendor/pdf-lib/1.17.1/pdf-lib.min.js", PDFJS, PDFJS_WORKER],
    broken: () => ({ path: PDFJS, mode: "stall" }),
    async run(page, lang, ctl) {
      await lazyWatchStatus(page);
      await page.setInputFiles("#fileInput", [lazyPdf("a", 2), lazyPdf("b", 1)]);
      await ctl.held;
      await page.waitForFunction((t) => document.getElementById("progressMsg").textContent === t, LAZY_TEXT[lang].loading, { timeout: 10000 });
      // Merging doesn't wait for the previews.
      const merged = await lazyMerge(page, lang, "a", ["a 1", "a 2", "b 1"]);
      await page.clock.runFor(LAZY_TIMEOUT_MS + 1000);
      await lazyExpectFailed(page, lang);
      ctl.repair();
      await page.setInputFiles("#fileInput", lazyPdf("c", 1));
      await lazyThumbs(page, 3);
      const st = await lazyState(page);
      expect(st.error === "", `after the retry the error line still says "${st.error}"`);
      const now = lazyCounts(ctl.requests);
      return `pdf.min.js never answered: "${LAZY_TEXT[lang].loading}" shown, ${merged} meanwhile, and after ${LAZY_TIMEOUT_MS / 1000} s the alert; ` +
        `the next file added draws all 3 thumbnails (pdf.min.js requested ${now.pdfjs} times, the worker ${now.worker})`;
    },
  },
  // Merge PDF loads pdf-lib with PDF.js when the first PDF is added, and Merge waits for that load. If pdf-lib fails
  // or never answers, Merge shows its alert, the files and their thumbnails stay, and the next Merge click (or file
  // added) loads it and merges.
  {
    name: "Lazy pdf-lib (Merge PDF, 404)",
    page: "/merge-pdf/",
    vendor: [PDFLIB, PDFJS, PDFJS_WORKER],
    worker: PDFJS_WORKER,
    broken: () => ({ path: PDFLIB, mode: "404" }),
    async run(page, lang, ctl) {
      await page.setInputFiles("#fileInput", [lazyPdf("a", 2), lazyPdf("b", 1)]);
      await lazyThumbs(page, 2);
      const failMerge = async (when) => {
        await page.click("#mergeBtn");
        await page.waitForFunction((t) => document.getElementById("errorMsg").textContent === t, LAZY_TEXT[lang].libFail, { timeout: 30000 });
        await page.waitForFunction((t) => document.getElementById("mergeBtn").textContent === t, LAZY_TEXT[lang].merge, { timeout: 10000 });
        const s = await lazyState(page);
        expectLibFailed(s, when);
        return s;
      };
      const expectLibFailed = (s, when) => expect(s.errorRole === "alert" && s.rows === 2 && s.imgs === 2 && s.results === 0 && s.merge &&
        s.button === LAZY_TEXT[lang].merge && s.lib === "undefined", `${when}: ${JSON.stringify(s)}`);
      const first = await failMerge("after the first Merge click");
      const once = lazyCounts(ctl.requests);
      await failMerge("after a second Merge click");
      const twice = lazyCounts(ctl.requests);
      expect(twice.pdflib === once.pdflib + 1, `the second click requested pdf-lib ${twice.pdflib - once.pdflib} times`);
      ctl.repair();
      const merged = await lazyMerge(page, lang, "a", ["a 1", "a 2", "b 1"]);
      const st = await lazyState(page);
      expect(st.error === "" && st.lib === "object", `after the retry: ${JSON.stringify(st)}`);
      const now = lazyCounts(ctl.requests);
      expect(now.pdfjs === 1 && now.worker === 1, `PDF.js requested ${now.pdfjs} times, its worker ${now.worker}`);
      return `pdf-lib answered 404: the first and a second Merge click show "${LAZY_TEXT[lang].libFail}" (role="alert"), the 2 files and their thumbnails stay, ` +
        `the button is back; the next click loads it and ${merged} (pdf-lib requested ${once.pdflib}, ${twice.pdflib}, then ${now.pdflib} times; PDF.js once); ` +
        [mustFail("a file dropped", () => expectLibFailed({ ...first, rows: 1 }, "test")),
          mustFail("the thumbnails lost", () => expectLibFailed({ ...first, imgs: 0 }, "test")),
          mustFail("no alert role", () => expectLibFailed({ ...first, errorRole: null }, "test"))].join("; ");
    },
  },
  {
    name: "Lazy pdf-lib (Merge PDF, stalls)",
    page: "/merge-pdf/",
    vendor: [PDFLIB, PDFJS, PDFJS_WORKER],
    worker: PDFJS_WORKER,
    broken: () => ({ path: PDFLIB, mode: "stall" }),
    async run(page, lang, ctl) {
      await page.setInputFiles("#fileInput", [lazyPdf("a", 2), lazyPdf("b", 1)]);
      // Merge right away: it waits for the stalled pdf-lib, with the button busy, while the thumbnails are drawn.
      await page.click("#mergeBtn");
      await ctl.held;
      await lazyThumbs(page, 2);
      const waiting = await lazyState(page);
      expect(!waiting.merge && waiting.button === LAZY_TEXT[lang].merging && waiting.error === "" && waiting.results === 0,
        `while pdf-lib loads: ${JSON.stringify(waiting)}`);
      await page.clock.runFor(LAZY_TIMEOUT_MS + 1000);
      await page.waitForFunction((t) => document.getElementById("errorMsg").textContent === t, LAZY_TEXT[lang].libFail, { timeout: 30000 });
      const failed = await lazyState(page);
      expect(failed.errorRole === "alert" && failed.rows === 2 && failed.imgs === 2 && failed.merge && failed.button === LAZY_TEXT[lang].merge,
        `after ${LAZY_TIMEOUT_MS / 1000} s: ${JSON.stringify(failed)}`);
      // The next file added loads pdf-lib again (the stalled request is answered late, too), and Merge works.
      ctl.repair();
      await page.setInputFiles("#fileInput", lazyPdf("c", 1));
      await page.waitForFunction(() => window.PDFLib, null, { timeout: 30000 });
      await lazyThumbs(page, 3);
      const merged = await lazyMerge(page, lang, "a", ["a 1", "a 2", "b 1", "c 1"]);
      const now = lazyCounts(ctl.requests);
      expect((await lazyState(page)).error === "", "the error line wasn't cleared");
      return `pdf-lib never answered: Merge clicked right after adding waited ("${LAZY_TEXT[lang].merging}", disabled) while 2 thumbnails were drawn, ` +
        `and after ${LAZY_TIMEOUT_MS / 1000} s showed the alert with the files kept; after the next file added, ${merged} (pdf-lib requested ${now.pdflib} times)`;
    },
  },
  {
    name: "pdf-lib (Calendar generator)",
    page: "/calendar-generator/",
    vendor: ["/assets/vendor/pdf-lib/1.17.1/pdf-lib.min.js"],
    noJspdf: true,
    async run(page, lang) {
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.click("#downloadBtn")]);
      const year = (download.suggestedFilename().match(/^calendar(?:io)?-(\d{4})-orisod\.pdf$/) || [])[1];
      expect(year, `the download is called ${download.suggestedFilename()}`);
      const bytes = await readFile(await download.path());
      expect(bytes.subarray(0, 5).toString() === "%PDF-", "the download isn't a PDF");
      const pages = pdfPageCount(bytes);
      expect(pages === 12, `the calendar PDF has ${pages} pages, not 12`);
      const months = lang === "es" ? ["Enero", "Diciembre"] : ["January", "December"];
      const text = pdfText(bytes);
      for (const m of months) expect(text.includes(`${m} ${year}`), `the PDF has no "${m} ${year}" heading`);
      return `${download.suggestedFilename()}: ${pages} pages, "${months[0]} ${year}" to "${months[1]} ${year}" (${bytes.length} bytes)`;
    },
  },
  {
    name: "PDF.js (Extract PDF Text)",
    page: "/extract-pdf-text/",
    vendor: [PDFJS, PDFJS_WORKER],
    worker: PDFJS_WORKER,
    async run(page) {
      const pdf = fixturePdf("Fixture", ["alpha", "bravo", "charlie"]);
      await page.setInputFiles("#fileInput", { name: "text.pdf", mimeType: "application/pdf", buffer: pdf });
      await page.click("#extractBtn");
      await page.waitForFunction(() => document.getElementById("textArea").value.includes("charlie"), null, { timeout: 30000 });
      const text = await page.inputValue("#textArea");
      const found = ["Fixture alpha", "Fixture bravo", "Fixture charlie"].map((s) => text.indexOf(s));
      expect(found.every((at, i) => at >= 0 && (i === 0 || at > found[i - 1])), `extracted text was:\n${text}`);
      return `3-page PDF: "Fixture alpha", "Fixture bravo", "Fixture charlie" extracted in order`;
    },
  },
  {
    name: "PDF.js (Compare PDFs)",
    page: "/compare-pdfs/",
    vendor: [PDFJS, PDFJS_WORKER],
    worker: PDFJS_WORKER,
    async run(page) {
      const a = fixturePdf("Line", ["one", "two"]);
      const b = fixturePdf("Line", ["one", "three"]);
      await page.setInputFiles("#fileInputA", { name: "a.pdf", mimeType: "application/pdf", buffer: a });
      await page.setInputFiles("#fileInputB", { name: "b.pdf", mimeType: "application/pdf", buffer: b });
      await page.click("#compareBtn");
      await page.locator("#diffLines .diff-line").first().waitFor({ timeout: 30000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.click("#downloadDiffBtn")]);
      const lines = (await readFile(await download.path(), "utf-8")).split("\n");
      for (const want of ["  Line one", "- Line two", "+ Line three"])
        expect(lines.includes(want), `the diff has no "${want}" line:\n${lines.join("\n")}`);
      return `diff of two 2-page PDFs: "Line one" unchanged, "- Line two", "+ Line three"`;
    },
  },
  {
    name: "PDF.js + pdf-lib (PDF Page Organizer)",
    page: "/pdf-page-organizer/",
    vendor: [PDFJS, PDFJS_WORKER, "/assets/vendor/pdf-lib/1.17.1/pdf-lib.min.js"],
    worker: PDFJS_WORKER,
    async run(page, lang) {
      const pdf = fixturePdf("Fixture", ["page 1", "page 2", "page 3"]);
      await page.setInputFiles("#fileInput", { name: "three.pdf", mimeType: "application/pdf", buffer: pdf });
      await page.locator("#saveBtn:not([disabled])").waitFor({ timeout: 30000 });
      const thumbs = await page.evaluate(async () => {
        const out = [];
        for (const img of document.querySelectorAll("#pagesGrid .page-card img")) {
          await img.decode();
          const c = document.createElement("canvas");
          c.width = img.naturalWidth; c.height = img.naturalHeight;
          const ctx = c.getContext("2d");
          ctx.drawImage(img, 0, 0);
          const { data } = ctx.getImageData(0, 0, c.width, c.height);
          let dark = 0;
          for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] < 300) dark++;
          out.push(dark);
        }
        return out;
      });
      expect(thumbs.length === 3, `${thumbs.length} thumbnails, not 3`);
      expect(thumbs.every((d) => d > 5), `a thumbnail is blank (dark pixels: ${thumbs.join(", ")})`);
      await page.locator("#pagesGrid .page-card").nth(1).locator(".delete-btn").click();
      await page.click("#saveBtn");
      const link = page.locator(`#result a[download="three-${lang === "es" ? "organizado" : "organized"}-orisod.pdf"]`);
      await link.waitFor({ timeout: 30000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const bytes = await readFile(await download.path());
      const pages = pdfPageCount(bytes);
      const text = pdfText(bytes).trim().split("\n");
      expect(pages === 2 && text.join("|") === "Fixture page 1|Fixture page 3", `saved PDF: ${pages} pages, ${JSON.stringify(text)}`);
      return `3 thumbnails drawn by PDF.js (${thumbs.join("/")} text pixels); page 2 removed, saved PDF has pages 1 and 3`;
    },
  },
  {
    name: "jsPDF (JPG to PDF)",
    page: "/jpg-to-pdf/",
    vendor: [JSPDF],
    async run(page) {
      const a = await fixtureJpeg(page, 400, 300);
      const b = await fixtureJpeg(page, 300, 500);
      await page.setInputFiles("#fileInput", [
        { name: "a.jpg", mimeType: "image/jpeg", buffer: a },
        { name: "b.jpg", mimeType: "image/jpeg", buffer: b },
      ]);
      await page.click("#convertBtn");
      const link = page.locator('#result a[download="a-orisod.pdf"]');
      await link.waitFor({ timeout: 30000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const bytes = await readFile(await download.path());
      expect(bytes.subarray(0, 5).toString() === "%PDF-", "the download isn't a PDF");
      const pages = pdfPageCount(bytes);
      expect(pages === 2, `a-orisod.pdf has ${pages} pages, not 2`);
      const boxes = [...bytes.toString("latin1").matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g)].map((m) => `${+m[1]}x${+m[2]}`);
      expect(boxes.join("|") === "400x300|300x500", `page sizes ${JSON.stringify(boxes)}, not 400x300 and 300x500`);
      const jpegs = pdfJpegs(bytes);
      expect(jpegs.length === 2 && jpegs[0].equals(a) && jpegs[1].equals(b), `the PDF's ${jpegs.length} images aren't the two uploaded JPEGs, in order`);
      return `2 JPEGs became a 2-page PDF (400x300 and 300x500 pt pages, both images embedded unchanged, ${bytes.length} bytes)`;
    },
  },
  {
    // JPG to PDF hands jsPDF the file's own bytes, and jsPDF reads their real format:
    // a PNG named .jpg must still become one page with the whole picture.
    name: "jsPDF (JPG to PDF, a PNG named .jpg)",
    page: "/jpg-to-pdf/",
    vendor: [JSPDF],
    async run(page) {
      const png = await fixtureImage(page, 160, 120, "image/png");
      await page.setInputFiles("#fileInput", { name: "really-a-png.jpg", mimeType: "image/jpeg", buffer: png });
      await page.click("#convertBtn");
      const link = page.locator('#result a[download="really-a-png-orisod.pdf"]');
      await link.waitFor({ timeout: 30000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const bytes = await readFile(await download.path());
      const check = (b) => {
        const pages = jspdfPages(b);
        // jsPDF stores PNG pixels as plain RGB (no filter): check the left edge is black and the right edge white.
        expectImagePages(pages, [{ pw: 160, ph: 120, w: 160, h: 120, filter: "none" }]);
        const px = pages[0].images[0].data;
        expect(px.length === 160 * 120 * 3, `the image holds ${px.length} bytes, not 160x120 RGB`);
        expect(px[0] + px[1] + px[2] === 0 && px[159 * 3] + px[159 * 3 + 1] + px[159 * 3 + 2] === 765, "the image isn't black on the left and white on the right");
      };
      check(bytes);
      const negative = mustFail("an image of the wrong width", () => check(tamper(bytes, "/Width 160", "/Width 161")));
      return `really-a-png.jpg became a 1-page 160x120 pt PDF drawing its 160x120 RGB pixels; ${negative}`;
    },
  },
  {
    name: "jsPDF (Image to PDF)",
    page: "/image-to-pdf/",
    vendor: [JSPDF],
    async run(page) {
      const files = [
        { name: "a.jpg", mimeType: "image/jpeg", buffer: await fixtureJpeg(page, 400, 300) },
        { name: "b.png", mimeType: "image/png", buffer: await fixtureImage(page, 200, 150, "image/png", { transparent: true }) },
        { name: "c.webp", mimeType: "image/webp", buffer: await fixtureImage(page, 120, 160, "image/webp") },
      ];
      await page.setInputFiles("#fileInput", files);
      await page.click("#convertBtn");
      const link = page.locator('#result a[download="a-orisod.pdf"]');
      await link.waitFor({ timeout: 30000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const bytes = await readFile(await download.path());
      // Every format is redrawn on white and stored as a JPEG of the picture's own size, on a page of that size.
      const want = [[400, 300], [200, 150], [120, 160]].map(([w, h]) => ({ pw: w, ph: h, w, h, filter: "DCTDecode" }));
      const pages = jspdfPages(bytes);
      expectImagePages(pages, want);
      for (const [i, p] of pages.entries()) {
        const { dark, total } = await jpegStats(page, p.images[0].data);
        expect(dark / total > 0.4 && dark / total < 0.6, `page ${i + 1}'s image is ${Math.round((100 * dark) / total)}% dark, not its black left half`);
      }
      const negative = mustFail("a page without its image", () => expectImagePages(jspdfPages(tamper(bytes, "/I2 Do", "/I2 Dx")), want));
      return `JPG, transparent PNG and WebP became 3 pages (400x300, 200x150, 120x160 pt), each one JPEG of that size, half dark; ${negative}`;
    },
  },
  {
    // Strong mode redraws each page with PDF.js at 1.5x and stores it as a JPEG through jsPDF,
    // drawn into a page of the original's size (the 1.5x only sets the image's resolution).
    name: "PDF.js + jsPDF (Compress PDF, Strong)",
    page: "/compress-pdf/",
    vendor: [PDFJS, PDFJS_WORKER, JSPDF],
    worker: PDFJS_WORKER,
    async run(page, lang) {
      const pdf = fixtureImagePdf(RASTER_PAGES, [0, 0, 0]);
      const name = `scan-${FILE_NAME_WORDS[lang].compressed}-orisod.pdf`;
      await page.setInputFiles("#fileInput", { name: "scan.pdf", mimeType: "application/pdf", buffer: pdf });
      await page.check('input[name="compressMode"][value="strong"]', { force: true });
      await page.locator("#compressBtn:not([disabled])").waitFor({ timeout: 30000 });
      await page.click("#compressBtn");
      const link = page.locator(`#result a[download="${name}"]`);
      await link.waitFor({ timeout: 60000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const bytes = await readFile(await download.path());
      expect(bytes.length < pdf.length, `${name} is ${bytes.length} bytes, not smaller than the ${pdf.length}-byte original`);
      const want = RASTER_SHOWN.map(([pw, ph]) => ({ pw, ph, w: pw * 1.5, h: ph * 1.5 }));
      const pages = jspdfPages(bytes);
      expectRasterPages(pages, want);
      for (const [i, p] of pages.entries()) {
        const { dark, total } = await jpegStats(page, p.images[0].data);
        expect(dark / total > 0.4 && dark / total < 0.6, `page ${i + 1} is ${Math.round((100 * dark) / total)}% dark, not the scan's black left half`);
      }
      const negatives = [
        mustFail("a page without its image", () => expectRasterPages(jspdfPages(tamper(bytes, "/I1 Do", "/I1 Dx")), want)),
        mustFail("pages at the 1.5x render size", () => expectRasterPages(pages.map((p) => ({ ...p, w: p.w * 1.5, h: p.h * 1.5 })), want)),
      ];
      return `3-page scan (${pdf.length} bytes) became ${name} (${bytes.length} bytes): pages 612x792, 792x612 and the /Rotate 90 page 792x612 pt like the original, each one 1.5x JPEG, half dark; ${negatives.join("; ")}`;
    },
  },
  // Download file names (pilot of orisodFileName(), the "Orisod file name" block): a tricky name in, the
  // name the browser saves under checked exactly, then that output name fed back in must give the same name.
  {
    name: "Download file names (Sign PDF)",
    page: "/sign-pdf/",
    vendor: [PDFJS, PDFLIB],
    async run(page, lang) {
      const t = FILE_NAME_WORDS[lang];
      const sign = async (fileName) => {
        await page.setInputFiles("#fileInput", { name: fileName, mimeType: "application/pdf", buffer: fixturePdf("Sign me", ["page 1"]) });
        await page.waitForFunction((n) => (document.getElementById("fileStatus") || document.getElementById("dropzoneText")).textContent.includes(n), fileName, { timeout: 30000 });
        await page.locator("#sigCanvas").scrollIntoViewIfNeeded();
        const box = await page.locator("#sigCanvas").boundingBox();
        await page.mouse.move(box.x + 40, box.y + 100);
        await page.mouse.down();
        await page.mouse.move(box.x + 200, box.y + 60, { steps: 8 });
        await page.mouse.move(box.x + 360, box.y + 140, { steps: 8 });
        await page.mouse.up();
        // The signature is placed once the page has been drawn; until then Sign asks for a page.
        const link = page.locator("#result a[download]");
        for (let i = 0; i < 40 && !(await link.count()); i++) {
          await page.click("#downloadBtn");
          await page.waitForTimeout(250);
        }
        return fileNameResult(page, link, "#result .result-filename");
      };
      const first = await sign(FILE_NAME_INPUT + ".PDF");
      const want = `${FILE_NAME_INPUT}-${t.signed}-orisod.pdf`;
      expectFileName(first, want, "signed");
      expect(first.bytes.subarray(0, 5).toString() === "%PDF-", "the signed download isn't a PDF");
      const again = await sign(want);
      expectFileName(again, want, "signed again (the output name fed back)");
      return `${FILE_NAME_INPUT}.PDF became ${first.name}, shown as text in the result; fed back it stays ${again.name}; ` +
        mustFail("another name", () => expectFileName({ ...first, name: `${FILE_NAME_INPUT}-signed.pdf` }, want, "test"));
    },
  },
  {
    name: "Download file names (Rotate PDF)",
    page: "/rotate-pdf/",
    vendor: [PDFJS, PDFLIB],
    async run(page, lang) {
      const t = FILE_NAME_WORDS[lang];
      const rotate = async (fileName) => {
        await page.setInputFiles("#fileInput", { name: fileName, mimeType: "application/pdf", buffer: fixturePdf("Rotate me", ["page 1", "page 2"]) });
        await page.waitForFunction((n) => (document.getElementById("fileStatus") || document.getElementById("dropzoneText")).textContent.includes(n), fileName, { timeout: 30000 });
        await page.locator("#editor").waitFor({ state: "visible", timeout: 30000 });
        const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.click("#rotateBtn")]);
        return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
      };
      const first = await rotate(FILE_NAME_INPUT + ".PDF");
      const want = `${FILE_NAME_INPUT}-${t.rotated}-orisod.pdf`;
      expectFileName(first, want, "rotated");
      expect(pdfPageCount(first.bytes) === 2, "the rotated download doesn't have its 2 pages");
      const again = await rotate(want);
      expectFileName(again, want, "rotated again (the output name fed back)");
      return `${FILE_NAME_INPUT}.PDF became ${first.name}; fed back it stays ${again.name}; ` +
        mustFail("the old English word on the ES page", () => expectFileName({ ...first, name: `${FILE_NAME_INPUT}-rotated.pdf` }, `${FILE_NAME_INPUT}-girado-orisod.pdf`, "test"));
    },
  },
  {
    // Rotate PDF Pages reads the typed pages with the shared page range helper: a blank field is every page,
    // the keywords work in both languages, pages past the end, loose readings and a field of only commas are
    // refused with no download, and the range error has its own role="alert" line right under the field.
    name: "Rotate PDF Pages page ranges",
    page: "/rotate-pdf/",
    vendor: [PDFJS, PDFLIB],
    async run(page, lang) {
      const es = lang === "es";
      const LQ = String.fromCharCode(0x201C), RQ = String.fromCharCode(0x201D);
      const MSG = es
        ? { range: (t) => `Rango no válido: ${LQ}${t}${RQ}`, page: (t) => `Número de página no válido: ${LQ}${t}${RQ}`,
          empty: "Escribe las páginas que quieres rotar o deja el campo en blanco para rotarlas todas.",
          hint: `También puedes escribir impares, pares o última, por ejemplo ${LQ}pares${RQ} o ${LQ}5-última${RQ}.` }
        : { range: (t) => `Invalid range: ${LQ}${t}${RQ}`, page: (t) => `Invalid page number: ${LQ}${t}${RQ}`,
          empty: "Enter the pages to rotate, or leave the field blank to rotate every page.",
          hint: `You can also type odd, even, or last, for example ${LQ}even${RQ} or ${LQ}5-last${RQ}.` };
      const stem = "Giros";
      const want = `${stem}-${es ? "girado" : "rotated"}-orisod.pdf`;
      // Ten pages, page n 200 + 10n points wide; page 4 already turned 90 degrees and page 7 270 degrees.
      const START = { 4: 90, 7: 270 };
      const bytes = Buffer.from(await page.evaluate(async (start) => {
        const d = await PDFLib.PDFDocument.create();
        for (let i = 1; i <= 10; i++) {
          const p = d.addPage([200 + 10 * i, 400]);
          if (start[i]) p.setRotation(PDFLib.degrees(start[i]));
        }
        return Array.from(await d.save());
      }, START));
      await page.setInputFiles("#fileInput", { name: `${stem}.PDF`, mimeType: "application/pdf", buffer: bytes });
      await page.locator("#editor").waitFor({ state: "visible", timeout: 30000 });
      await page.waitForFunction(() => document.querySelector('.angle-btn[data-angle="90"]').getAttribute("aria-pressed") === "true", null, { timeout: 30000 });
      let downloads = 0;
      page.on("download", () => downloads++);
      await page.evaluate(() => {
        window.__alerts = [];
        new MutationObserver(() => { const t = document.getElementById("rangeError").textContent; if (t) window.__alerts.push(t); })
          .observe(document.getElementById("rangeError"), { childList: true, characterData: true, subtree: true });
      });
      const state = () => page.evaluate(() => {
        const f = document.getElementById("pagesInput"), e = document.getElementById("rangeError");
        return { error: e.textContent, invalid: f.getAttribute("aria-invalid"), described: f.getAttribute("aria-describedby"), role: e.getAttribute("role"),
          fileError: document.getElementById("errorMsg").textContent, progress: document.getElementById("progressMsg").textContent, alerts: window.__alerts.length };
      });
      // Each page's rotation in the saved PDF, by page number (read from its width).
      const rotations = (pdf) => page.evaluate(async (a) => {
        const d = await PDFLib.PDFDocument.load(new Uint8Array(a));
        const out = {};
        for (const p of d.getPages()) out[Math.round((p.getWidth() - 200) / 10)] = ((p.getRotation().angle % 360) + 360) % 360;
        return out;
      }, Array.from(pdf));
      const rotate = async (raw, angle) => {
        await page.click(`.angle-btn[data-angle="${angle}"]`);
        await page.fill("#pagesInput", raw);
        const before = await state();
        const seen = downloads;
        const label = JSON.stringify(raw);
        const dl = page.waitForEvent("download", { timeout: 30000 }).catch(() => null);
        await page.click("#rotateBtn");
        await page.waitForFunction(() => document.getElementById("rangeError").textContent || /\d/.test(document.getElementById("progressMsg").textContent), null, { timeout: 30000 });
        const s = await state();
        if (s.error) {
          await page.waitForTimeout(500);
          expect(downloads === seen, `${label}: a file was downloaded although the range was refused`);
          expect(s.progress === "", `${label}: the page still says ${JSON.stringify(s.progress)}`);
          expect(s.alerts === before.alerts + 1, `${label}: the error line was written ${s.alerts - before.alerts} times, not once`);
          expect(s.invalid === "true" && s.described === "rangeError rangeHint" && s.role === "alert", `${label}: aria ${JSON.stringify(s)}`);
          expect(s.fileError === "" && !s.error.includes("<item>"), `${label}: ${JSON.stringify(s)}`);
          return { error: s.error };
        }
        const d = await dl;
        expect(d, `${label}: no download`);
        expect(d.suggestedFilename() === want, `${label}: saved as ${d.suggestedFilename()}, not ${want}`);
        expect(s.invalid === null && s.described === "rangeHint", `${label}: after success, aria ${JSON.stringify(s)}`);
        return { rot: await rotations(await readFile(await d.path())), progress: s.progress };
      };
      // The rotation every page should have after turning `pages` by `angle`.
      const expectedRot = (pages, angle) => {
        const out = {};
        for (let n = 1; n <= 10; n++) out[n] = (((START[n] || 0) + (pages.includes(n) ? angle : 0)) % 360 + 360) % 360;
        return out;
      };
      const expectRot = (r, pages, angle, raw) => expect(JSON.stringify(r.rot) === JSON.stringify(expectedRot(pages, angle)),
        `${JSON.stringify(raw)} at ${angle}: ${JSON.stringify(r.rot || r.error)}, not ${JSON.stringify(expectedRot(pages, angle))}`);

      const hint = await page.textContent("#rangeHint");
      expect(hint === MSG.hint, `the hint is ${JSON.stringify(hint)}`);
      const first = await state();
      expect(first.error === "" && first.invalid === null && first.described === "rangeHint" && first.role === "alert", `on load: ${JSON.stringify(first)}`);

      const done = [];
      for (const [raw, angle, pages] of [["", 90, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]], ["even", 180, [2, 4, 6, 8, 10]], ["pares", -90, [2, 4, 6, 8, 10]],
        ["odd", 90, [1, 3, 5, 7, 9]], ["last", 180, [10]], ["5-last", 90, [5, 6, 7, 8, 9, 10]], ["5-2", -90, [2, 3, 4, 5]], ["todas", 180, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]]]) {
        const r = await rotate(raw, angle);
        expectRot(r, pages, angle, raw);
        done.push(`${raw || "blank"} at ${angle}: ${pages.length} pages (${r.progress})`);
      }
      const even = await rotate("even", 180);
      const neg1 = mustFail("the old rotation ignored", () => expect(JSON.stringify(even.rot) === JSON.stringify({ ...expectedRot([2, 4, 6, 8, 10], 180), 4: 180 }), "test"));

      for (const [raw, msg] of [["11", MSG.page("11")], ["8-12", MSG.range("8-12")], [",", MSG.empty], [" , ", MSG.empty], ["0", MSG.page("0")],
        ["2a", MSG.page("2a")], ["1-3-5", MSG.range("1-3-5")], ["x, 11", MSG.page("x")]]) {
        const r = await rotate(raw, 90);
        expect(r.error === msg, `${JSON.stringify(raw)} gave ${JSON.stringify(r.error || r.rot)}, not ${JSON.stringify(msg)}`);
      }
      const eleven = await rotate("11", 90);
      const neg2 = mustFail("straight quotes", () => expect(eleven.error === (es ? 'Número de página no válido: "11"' : 'Invalid page number: "11"'), "test"));
      // Typing clears the error and aria-invalid.
      await page.type("#pagesInput", "0");
      const typed = await state();
      expect(typed.error === "" && typed.invalid === null && typed.described === "rangeHint", `after typing: ${JSON.stringify(typed)}`);

      // Keyboard only: Tab from the last angle button to the field, type, Tab past Start over to Rotate, Enter.
      await page.fill("#pagesInput", "");
      await page.focus('.angle-btn[data-angle="180"]');
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement.id) === "pagesInput", "Tab from the last angle button doesn't reach the pages field");
      await page.keyboard.type("11");
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement.id) === "startOverBtn", "Tab from the pages field doesn't reach Start over");
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement.id) === "rotateBtn", "Tab from Start over doesn't reach Rotate");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.getElementById("rangeError").textContent, null, { timeout: 10000 });
      expect(await page.textContent("#rangeError") === MSG.page("11"), "Enter on Rotate doesn't show the error");

      // At 390 and 320 px the error line sits right under the field, in view, with no sideways scroll.
      const placed = [];
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 700 });
        await rotate("11", 90);
        const g = await page.evaluate(() => {
          const f = document.getElementById("pagesInput").getBoundingClientRect(), e = document.getElementById("rangeError").getBoundingClientRect();
          return { gap: Math.round(e.top - f.bottom), top: Math.round(e.top), bottom: Math.round(e.bottom), left: Math.round(e.left), right: Math.round(e.right),
            vw: document.documentElement.clientWidth, vh: innerHeight, sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth };
        });
        expect(g.gap >= 0 && g.gap <= 12 && g.top >= 0 && g.bottom <= g.vh && g.left >= 0 && g.right <= g.vw && !g.sideways, `${width} px: ${JSON.stringify(g)}`);
        placed.push(`${width} px: ${g.gap} px under the field, in view`);
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      return `${done.join("; ")}; refused 11 8-12 , " , " 0 2a 1-3-5 with their messages, written once, no download; keyboard Tab/Enter; ` +
        `${placed.join(", ")}; saved as ${want}; ${neg1}; ${neg2}`;
    },
  },
  {
    name: "Download file names (Compress PDF, and no gain keeps the original name)",
    page: "/compress-pdf/",
    vendor: [PDFJS, PDFJS_WORKER, JSPDF, PDFLIB],
    async run(page, lang) {
      const t = FILE_NAME_WORDS[lang];
      const compress = async (fileName, buffer) => {
        await page.setInputFiles("#fileInput", { name: fileName, mimeType: "application/pdf", buffer });
        await page.check('input[name="compressMode"][value="strong"]', { force: true });
        await page.locator("#compressBtn:not([disabled])").waitFor({ timeout: 30000 });
        await page.click("#compressBtn");
        const link = page.locator("#result a[download]");
        await link.waitFor({ timeout: 60000 });
        return fileNameResult(page, link, "#result .result-filename");
      };
      const scan = fixtureImagePdf(RASTER_PAGES, [0, 0, 0]);
      const first = await compress(FILE_NAME_INPUT + ".PDF", scan);
      const want = `${FILE_NAME_INPUT}-${t.compressed}-orisod.pdf`;
      expectFileName(first, want, "compressed");
      expect(first.bytes.length < scan.length, `${first.name} isn't smaller than the original`);
      const again = await compress(want, scan);
      expectFileName(again, want, "compressed again (the output name fed back)");
      // Strong compression of a small text PDF would make it bigger, so the page offers the original back.
      const text = fixturePdf("Plain text", ["page 1"]);
      const kept = await compress(FILE_NAME_INPUT + ".PDF", text);
      expectFileName(kept, FILE_NAME_INPUT + ".PDF", "no size gain");
      expect(kept.bytes.equals(text), "with no gain the download isn't the original file");
      return `${FILE_NAME_INPUT}.PDF became ${first.name}; fed back it stays ${again.name}; with no gain the original comes back untouched as ${kept.name}; ` +
        mustFail("an Orisod name with no gain", () => expectFileName({ ...kept, name: want, shown: want }, FILE_NAME_INPUT + ".PDF", "test"));
    },
  },
  {
    name: "Download file names (Crop Image)",
    page: "/crop-image/",
    vendor: [],
    async run(page, lang) {
      const t = FILE_NAME_WORDS[lang];
      const png = await fixtureImage(page, 400, 300, "image/png");
      const crop = async (fileName) => {
        await page.setInputFiles("#fileInput", { name: fileName, mimeType: "image/png", buffer: png });
        await page.waitForFunction((n) => (document.getElementById("fileStatus") || document.getElementById("dropzoneText")).textContent.includes(n), fileName, { timeout: 30000 });
        await page.locator("#sourceCanvas").scrollIntoViewIfNeeded();
        const box = await page.locator("#sourceCanvas").boundingBox();
        await page.mouse.move(box.x + 10, box.y + 10);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
        await page.mouse.up();
        const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.click("#cropBtn")]);
        return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
      };
      const first = await crop(FILE_NAME_INPUT + ".PNG");
      const want = `${FILE_NAME_INPUT}-${t.cropped}-orisod.png`;
      expectFileName(first, want, "cropped");
      expect(bytesFormat(first.bytes) === "png", "the cropped download isn't a PNG");
      const again = await crop(want);
      expectFileName(again, want, "cropped again (the output name fed back)");
      return `${FILE_NAME_INPUT}.PNG became ${first.name} (a PNG); fed back it stays ${again.name}; ` +
        mustFail("the old fixed name", () => expectFileName({ ...first, name: lang === "es" ? "recortada.png" : "cropped.png" }, want, "test"));
    },
  },
  {
    // The "Not supported" banner used to stay hidden: the script cleared its inline display with '', which left the
    // stylesheet's .unsupported-banner{display:none} in force. With speechSynthesis removed before the page script runs,
    // the banner must show and the controls be off; with it present (Chromium has it), the banner stays hidden.
    // The banner is a polite status (role="status", not an alert), and Play is described by it only when it shows: a hidden
    // element named by aria-describedby still gives its text, so the script adds the attribute in the unsupported branch.
    name: "Read Aloud unsupported banner",
    page: "/read-aloud/",
    vendor: [],
    async run(page, lang) {
      const strong = lang === "es" ? "No compatible con este navegador." : "Not supported in this browser.";
      const state = (p) => p.evaluate(() => {
        const b = document.getElementById("unsupportedNotice"), r = b.getBoundingClientRect();
        return { speech: "speechSynthesis" in window, display: getComputedStyle(b).display, width: r.width, height: r.height,
          right: r.right, viewport: document.documentElement.clientWidth, strong: b.querySelector("strong").textContent.trim(),
          disabled: ["playBtn", "pauseBtn", "stopBtn", "voiceSelect", "rateSlider", "pitchSlider"].filter((id) => document.getElementById(id).disabled),
          role: b.getAttribute("role"), describedBy: document.getElementById("playBtn").getAttribute("aria-describedby") };
      }).then(async (s) => ({ ...s, description: await playDescription(p) }));
      // Play's accessible description as Chromium computes it (what a screen reader reads on the button).
      const playDescription = async (p) => {
        const cdp = await p.context().newCDPSession(p);
        try {
          const { root } = await cdp.send("DOM.getDocument");
          const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#playBtn" });
          const { nodes } = await cdp.send("Accessibility.getPartialAXTree", { nodeId, fetchRelatives: false });
          return (nodes[0].description?.value || "").trim();
        } finally { await cdp.detach(); }
      };
      const expectShown = (s, when) => {
        expect(!s.speech, `${when}: speechSynthesis is still in window`);
        expect(s.display !== "none" && s.width > 0 && s.height > 0, `${when}: the banner is hidden (display ${s.display}, ${s.width}x${s.height})`);
        expect(s.right <= s.viewport, `${when}: the banner runs past the page (right ${s.right}, page ${s.viewport})`);
        expect(s.strong === strong, `${when}: the banner says "${s.strong}"`);
        expect(s.disabled.length === 6, `${when}: only ${s.disabled.join(", ") || "nothing"} is disabled`);
        expect(s.role === "status", `${when}: the banner's role is ${s.role}, not status`);
        expect(s.describedBy === "unsupportedNotice", `${when}: Play's aria-describedby is ${s.describedBy}`);
        expect(s.description.startsWith(strong), `${when}: Play is described as "${s.description}"`);
      };
      const present = await state(page);
      expect(present.speech, "this Chromium has no speechSynthesis, so the supported side can't be checked");
      expect(present.display === "none" && present.height === 0, `with speechSynthesis the banner shows (display ${present.display})`);
      expect(!present.disabled.includes("playBtn"), "with speechSynthesis Play is disabled");
      expect(present.role === "status", `with speechSynthesis the banner's role is ${present.role}, not status`);
      expect(present.describedBy === null && present.description === "", `with speechSynthesis Play is described as "${present.description}" (aria-describedby ${present.describedBy})`);
      const removeSpeech = () => { delete Window.prototype.speechSynthesis; delete window.speechSynthesis; delete window.SpeechSynthesisUtterance; };
      const shown = [];
      for (const width of [1280, 390]) {
        const own = await waShareContext(page.context().browser(), lang, { viewport: { width, height: 900 } }, removeSpeech, "/read-aloud/");
        try {
          const s = await state(own.page);
          expectShown(s, `without speechSynthesis at ${width}px`);
          expect(!own.errors.length, `without speechSynthesis the page logged: ${own.errors.join(" / ")}`);
          shown.push(`${width}px ${Math.round(s.width)}x${Math.round(s.height)}`);
          if (width === 390) {
            // The old reveal (style.display = '') must fail this check.
            await own.page.evaluate(() => { document.getElementById("unsupportedNotice").style.display = ""; });
            const old = await state(own.page);
            shown.push(mustFail("the banner revealed with style.display = ''", () => expectShown(old, "old reveal")));
            shown.push(mustFail("a banner without role=status", () => expectShown({ ...s, role: null }, "test")));
            shown.push(mustFail("Play without its description", () => expectShown({ ...s, describedBy: null, description: "" }, "test")));
          }
        } finally { await own.context.close(); }
      }
      return `the banner has role=status; with speechSynthesis it is hidden, Play is on and has no description; without it the banner shows ` +
        `(${shown.slice(0, 2).join(", ")}) with all 6 controls off and Play described by it; ${shown.slice(2).join("; ")}; ` +
        mustFail("a banner shown with speechSynthesis present", () => expectShown(present, "test"));
    },
  },
  {
    // Text read from the file is shown as text: EXIF strings that look like HTML, and a file
    // name that does, must show literally and never become elements or run.
    name: "Image Metadata Viewer (EXIF text shown as text)",
    page: "/image-metadata-viewer/",
    vendor: [],
    async run(page, lang) {
      const es = lang === "es";
      const fields = [
        [0x010F, XSS_EXIF.make], [0x0110, XSS_EXIF.model], [0x0131, XSS_EXIF.software], [0x0132, XSS_EXIF.dateTime],
      ];
      const jpeg = withExif(await fixtureJpeg(page, 40, 30), fields);
      await page.setInputFiles("#fileInput", { name: XSS_FILE_NAME, mimeType: "image/jpeg", buffer: jpeg });
      await page.locator("#metaContainer .meta-table").waitFor({ timeout: 30000 });
      // Give an injected image time to fail to load and fire its onerror.
      await page.waitForTimeout(500);
      const state = await page.evaluate(() => ({
        xss: window.__xss,
        injected: document.querySelectorAll("#metaContainer img, #metaContainer script, #metaContainer svg, #metaContainer b, #metaContainer [onerror], #metaContainer [onload]").length,
        rows: [...document.querySelectorAll("#metaContainer .meta-table tr")].map((tr) => [...tr.children].map((td) => td.textContent)),
        cells: [...document.querySelectorAll("#metaContainer .meta-table tr")].map((tr) => tr.children.length),
        dropText: document.getElementById("fileStatus").textContent,
      }));
      const want = [
        [es ? "Cámara" : "Camera", `${XSS_EXIF.make} ${XSS_EXIF.model}`],
        [es ? "Fecha de captura" : "Date taken", XSS_EXIF.dateTime],
        ["Software", XSS_EXIF.software],
      ];
      const check = (s) => {
        expect(s.xss === undefined, `window.__xss is ${s.xss}: text from the file ran as code`);
        expect(s.injected === 0, `${s.injected} element(s) or event attribute(s) were made from text in the file`);
        expect(s.cells.every((n) => n === 2), `rows have ${JSON.stringify(s.cells)} cells, not 2 each`);
        expect(JSON.stringify(s.rows) === JSON.stringify(want), `the table shows ${JSON.stringify(s.rows)}, not ${JSON.stringify(want)}`);
        expect(s.dropText.includes(XSS_FILE_NAME), `the loaded line is ${JSON.stringify(s.dropText)}, without the file name as text`);
      };
      check(state);
      const negatives = [
        mustFail("code from the file ran", () => check({ ...state, xss: 1 })),
        mustFail("an element made from the file", () => check({ ...state, injected: 1 })),
        mustFail("the Software tag rendered as HTML", () => check({ ...state, rows: state.rows.map((r) => r[0] === "Software" ? [r[0], "bold"] : r) })),
      ];
      return `Make, Model, Software and DateTime holding <img onerror>, <script>, <b> and <svg onload> show literally in ${state.rows.length} rows; ` +
        `no element made, window.__xss undefined; the file name ${XSS_FILE_NAME} shows as text; ${negatives.join("; ")}`;
    },
  },
  {
    // The canvas is shown smaller than its own pixels: the crop must still be the area under the pointer.
    name: "Crop Image (the selected area is the one cropped)",
    page: "/crop-image/",
    vendor: [],
    run: (page) => runCropTool(page, {
      cropped: "25% to 75% of the picture crops to its middle 1200x800",
      presets: [{
        middle: { from: [0.25, 0.25], to: [0.75, 0.75], want: { x: 600, y: 400, w: 1200, h: 800 } },
        edges: {
          "top left to past the bottom right": { from: [0, 0], to: [1.1, 1.1], want: { x: 0, y: 0, w: 2400, h: 1600 } },
          "bottom right to past the top left": { from: [1, 1], to: [-0.03, -0.1], want: { x: 0, y: 0, w: 2400, h: 1600 } },
        },
      }],
    }),
  },
  {
    // The preview is a few hundred pixels wide and the download thousands: both must hide the same details.
    name: "Blur Area Tool (the download is as blurred as the preview)",
    page: "/blur-area-tool/",
    vendor: [],
    run: runBlurTool,
  },
  {
    name: "JPG to PDF (photos upright, without their hidden data)",
    page: "/jpg-to-pdf/",
    vendor: [JSPDF],
    run: runJpgToPdfPhotos,
  },
  {
    name: "Calendar generator (photos upright, without their hidden data)",
    page: "/calendar-generator/",
    vendor: [PDFLIB],
    noJspdf: true,
    run: runCalendarPhotos,
  },
  {
    name: "Hebrew calendar generator (photos upright, without their hidden data)",
    page: "/hebrew-calendar-generator/",
    vendor: [PDFLIB],
    noJspdf: true,
    run: runCalendarPhotos,
  },
  {
    name: "EXIF Remover (photos upright, without their hidden data)",
    page: "/exif-remover/",
    vendor: [],
    run: runExifRemoverPhotos,
  },
  {
    name: "Social Media Crop (the selected area is the one cropped)",
    page: "/social-media-crop/",
    vendor: [],
    run: (page) => runCropTool(page, {
      cropped: "the middle 800x800 (1:1) and 1280x720 (16:9) of the picture",
      presets: [
        {
          pick: 1, out: [1080, 1080], // Instagram Post, 1:1
          middle: { from: [1 / 3, 0.25], to: [2 / 3, 0.75], want: { x: 800, y: 400, w: 800, h: 800 } },
          edges: {
            "1:1 from the top left": { from: [0, 0], to: [1.1, 1.1], want: { x: 0, y: 0, w: 1600, h: 1600 } },
            "1:1 from the bottom right": { from: [1, 1], to: [-0.03, -0.1], want: { x: 800, y: 0, w: 1600, h: 1600 } },
          },
        },
        {
          pick: 5, out: [1280, 720], // YouTube Thumbnail, 16:9
          middle: { from: [560 / 2400, 440 / 1600], to: [1840 / 2400, 1160 / 1600], want: { x: 560, y: 440, w: 1280, h: 720 } },
          edges: {
            "16:9 from the top left": { from: [0, 0], to: [1.1, 1.1], want: { x: 0, y: 0, w: 2400, h: 1350 } },
            "16:9 from the bottom right": { from: [1, 1], to: [-0.03, -0.1], want: { x: 0, y: 250, w: 2400, h: 1350 } },
          },
        },
      ],
    }),
  },
  ...FILE_NAME_CASES,
  ...FILE_NAME_IMAGE_CASES,
  ...UPLOAD_FRAME_CASES,
  ...BATCH3_FIX_CASES,
  ...CONVERTER_FRAME_CASES,
  ...UTILITY_FRAME_CASES,
  ...EDITOR_FRAME_CASES,
  ...EDITOR7_FRAME_CASES,
  ...PDF_BUILDER_CASES,
  ...PDF_READER_CASES,
  ...PDF_ONE_CASES,
  ...PDF_PAGES_CASES,
  ...PDF_LAYOUT_CASES,
  ...PDF_OVERLAY_CASES,
  ...DOC_CONVERTER_CASES,
  ...HTML_FRAME_CASES,
  ...TWO_ZONE_CASES,
  ...PDF_EDIT_CASES,
  ...B16_CASES,
  ...FORMAT_CASES,
  EXIF_ORIENTATION_CASE,
  ...FILE_NAME_ZIP_CASES,
  ...FILE_NAME_GEN_CASES,
  ...FILE_NAME_PR6_CASES,
  ...FOOTER_SWITCH_CASES,
  ...FOOTER_BAR_CASES,
  ...CONTACT_CASES,
  ...FAQ_CASES,
  ...COMPACT_TOOL_CASES,
  {
    name: "PDF.js + jsPDF (PDF color filters)",
    page: "/pdf-color-filters/",
    vendor: [PDFJS, PDFJS_WORKER, JSPDF],
    worker: PDFJS_WORKER,
    async run(page, lang) {
      const pdf = fixtureImagePdf(RASTER_PAGES, [220, 30, 30]);
      await page.setInputFiles("#fileInput", { name: "red.pdf", mimeType: "application/pdf", buffer: pdf });
      await page.locator('[data-filter="grayscale"]').waitFor({ state: "visible", timeout: 30000 });
      await page.click('[data-filter="grayscale"]');
      await page.locator("#applyBtn:not([disabled])").waitFor({ timeout: 30000 });
      await page.click("#applyBtn");
      const name = lang === "es" ? "red-filtrado-orisod.pdf" : "red-filtered-orisod.pdf";
      const link = page.locator(`#result a[download="${name}"]`);
      await link.waitFor({ timeout: 60000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const bytes = await readFile(await download.path());
      // Pages are redrawn at 2x (RENDER_SCALE) and drawn into a page of the original's size.
      const want = RASTER_SHOWN.map(([pw, ph]) => ({ pw, ph, w: pw * 2, h: ph * 2 }));
      const pages = jspdfPages(bytes);
      expectRasterPages(pages, want);
      // Black & White: the red half must come out a dark gray, with no channel far from the others.
      const gray = ({ dark, total, spread }) => expect(spread <= 12 && dark / total > 0.4 && dark / total < 0.6, `the page is ${Math.round((100 * dark) / total)}% dark with channels up to ${spread} apart, not a gray version of the red half`);
      const stats = [];
      for (const p of pages) stats.push(await jpegStats(page, p.images[0].data));
      stats.forEach(gray);
      const red = await jpegStats(page, await fixtureImage(page, 200, 259, "image/jpeg", { left: "rgb(220,30,30)" }));
      const negatives = [
        mustFail("the red page left in color", () => gray(red)),
        mustFail("pages at the 2x render size", () => expectRasterPages(pages.map((p) => ({ ...p, w: p.w * 2, h: p.h * 2 })), want)),
      ];
      return `${name}: pages 612x792, 792x612 and the /Rotate 90 page 792x612 pt like the original, each one 2x JPEG, the red half now gray (channels at most ${Math.max(...stats.map((x) => x.spread))} apart); ${negatives.join("; ")}`;
    },
  },
  {
    // Text drawn with jsPDF's built-in Helvetica: accents and € must be written as their
    // WinAnsi bytes (ó \xf3, ñ \xf1, í \xed, € \x80, • \x95), and a long bullet wrapped
    // into several lines of one paragraph.
    name: "JSZip + jsPDF (PowerPoint to PDF)",
    page: "/powerpoint-to-pdf/",
    vendor: [JSZIP, JSPDF],
    async run(page, lang, ctl) {
      const long = "A long bullet that has to wrap onto more than one line of the PDF page, because its words run far past the width that the slide text is allowed to use.";
      const pptx = fixturePptx([["Smoke deck: Canción de mañana", "Precio: 5 € por día", long], ["Second slide", "Last point"]]);
      await page.setInputFiles("#fileInput", { name: "deck.pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", buffer: pptx });
      await page.locator("#convertBtn").waitFor({ state: "visible", timeout: 30000 });
      await page.click("#convertBtn");
      const link = page.locator('#result a[download="deck-orisod.pdf"]');
      await link.waitFor({ timeout: 30000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const bytes = await readFile(await download.path());
      const slide = lang === "es" ? "Diapositiva" : "Slide";
      const check = (pages) => {
        expect(pages.map((p) => `${p.w}x${p.h}`).join("|") === "612x792|612x792", `pages are ${pages.map((p) => `${p.w}x${p.h}`).join(", ")}, not two Letter pages`);
        const lines = pages[0].blocks.flat();
        expect(lines.includes("Smoke deck: Canci\xf3n de ma\xf1ana"), `page 1 has no "Canci\\xf3n de ma\\xf1ana" title: ${JSON.stringify(lines)}`);
        expect(lines.includes("\x95  Precio: 5 \x80 por d\xeda"), `page 1 has no "\\x95  Precio: 5 \\x80 por d\\xeda" bullet: ${JSON.stringify(lines)}`);
        const wrapped = pages[0].blocks.find((b) => b[0].startsWith("\x95  A long bullet"));
        expect(wrapped && wrapped.length >= 2 && wrapped.join(" ") === "\x95  " + long, `the long bullet isn't wrapped into lines of one paragraph: ${JSON.stringify(wrapped)}`);
        pages.forEach((p, i) => expect(p.blocks.at(-1).join() === `${slide} ${i + 1}`, `page ${i + 1} doesn't end with "${slide} ${i + 1}"`));
        return wrapped.length;
      };
      const wrappedLines = check(jspdfPages(bytes));
      const unwrapped = jspdfPages(bytes).map((p) => ({ ...p, blocks: p.blocks.map((b) => [b.join(" ")]) }));
      const negatives = [
        mustFail("ó written as a plain o", () => check(jspdfPages(tamper(bytes, "Canci\xf3n", "Cancion")))),
        mustFail("€ not written as \\x80", () => check(jspdfPages(tamper(bytes, "5 \x80 por", "5 E por")))),
        mustFail("the long bullet on one line", () => check(unwrapped)),
      ];
      // Windows-1252 only: no font file is fetched and the PDF is exactly what main produced.
      const noFont = (requests) => expect(!requests.some((u) => u.includes("/assets/vendor/liberation-sans/")), `the page fetched Liberation Sans for a Windows-1252 deck: ${requests.filter((u) => u.includes("liberation")).join(", ")}`);
      const sameAsMain = (b) => expect(stableSha(b) === LATIN_DECK_SHA[lang], `deck-orisod.pdf (stamp and date removed) has sha256 ${stableSha(b)}, not main's ${LATIN_DECK_SHA[lang]}`);
      noFont(ctl.requests);
      sameAsMain(bytes);
      expect((await warnState(page)).text === null, "a Windows-1252 deck shows the unsupported-characters warning");
      negatives.push(
        mustFail("a font request", () => noFont([...ctl.requests, SITE + FONT_REGULAR])),
        mustFail("a PDF one byte off main's", () => sameAsMain(tamper(bytes, "Smoke deck", "Smoke deck".replace("S", "Z")))),
      );
      return `deck-orisod.pdf: 2 Letter pages, "Canci\\xf3n de ma\\xf1ana" and "5 \\x80" in WinAnsi, the long bullet wrapped into ${wrappedLines} lines, "${slide} 1/2" footers; no font fetched, identical to main's PDF apart from stamp and date; ${negatives.join("; ")}`;
    },
  },
  {
    // Greek, Cyrillic and Latin Extended (with Vietnamese): the page fetches Liberation Sans and draws
    // the whole deck with it, titles in Bold. FONT_RANGES must be what the vendored fonts' cmaps give.
    name: "JSZip + jsPDF + Liberation Sans (PowerPoint to PDF, Greek, Cyrillic, Latin Extended)",
    page: "/powerpoint-to-pdf/",
    vendor: [JSZIP, JSPDF, FONT_REGULAR, FONT_BOLD],
    async run(page, lang, ctl) {
      const served = {};
      page.on("response", async (r) => {
        const path = new URL(r.url()).pathname;
        if (path === FONT_REGULAR || path === FONT_BOLD) served[path] = { status: r.status(), sha: sha256(await r.body()) };
      });
      const ranges = await page.evaluate(() => FONT_RANGES);
      const sameRanges = (got) => expect(rangesLiteral(got) === rangesLiteral(supportedRanges(REPO_ROOT)),
        `the page's FONT_RANGES (${got.length} ranges) isn't what the vendored Liberation Sans cmaps give; run node scripts/font_ranges.js and paste its output into both pages`);
      sameRanges(ranges);
      const bytes = await convertDeck(page, "greek", LGC_DECK);
      for (const f of [FONT_REGULAR, FONT_BOLD])
        expect(served[f]?.status === 200 && served[f].sha === MANIFEST_SHA[f], `${f} was served with ${JSON.stringify(served[f])}, not HTTP 200 and the manifest's sha256`);
      expect(ctl.requests.filter((u) => u.includes("/liberation-sans/")).length === 2, "the two font files weren't fetched exactly once each");
      const pages = jspdfPages(bytes);
      await loadFontBBoxes();
      expectLiberationFonts(pages);
      const lines = await pdfjsLines(page, bytes);
      const wrapped = expectLgcText(lines, lang);
      expect((await warnState(page)).text === null, "a deck the font covers shows the unsupported-characters warning");
      const sameAsMain = (b) => expect(stableSha(b) === MAIN_SHA.lgc[lang], `greek.pdf (stamp and date removed) has sha256 ${stableSha(b)}, not main's ${MAIN_SHA.lgc[lang]}`);
      sameAsMain(bytes);
      const garbled = lines.map((l) => (l === "• Привет, мир" ? "•    @ 8 2 5 B ,   < 8 @ !" : l));
      const negatives = [
        mustFail("a line in the old garbled text", () => expectLgcText(garbled, lang)),
        mustFail("the font program removed", () => expectLiberationFonts(jspdfPages(tamper(bytes, "/FontFile2", "/FontFileX")))),
        mustFail("titles in Regular", () => expectLiberationFonts(pages.map((p) => ({ ...p, fonts: p.fonts.map((f) => ({ ...f, bbox: FONT_BBOX.regular })) })))),
        mustFail("FONT_RANGES missing a range", () => sameRanges(ranges.slice(1))),
        mustFail("a PDF one byte off main's", () => sameAsMain(tamper(bytes, "/FontFile2", "/FontFilf2"))),
      ];
      return `greek.pdf: ${pages.length} pages drawn with embedded Liberation Sans (titles Bold, text Regular, Identity-H), both fonts HTTP 200 with the manifest sha256, PDF.js reads every Greek, Cyrillic, Polish and Vietnamese line back exactly, the long Cyrillic bullet wraps into ${wrapped} lines, identical to main's PDF apart from stamp and date; FONT_RANGES (${ranges.length} ranges) matches the fonts' cmaps; ${bytes.length} bytes; ${negatives.join("; ")}`;
    },
  },
  {
    // Greek with Arabic: the font is fetched for the Greek, and the Arabic gets the warning.
    name: "JSZip + jsPDF + Liberation Sans (PowerPoint to PDF, Greek and Arabic)",
    page: "/powerpoint-to-pdf/",
    vendor: [JSZIP, JSPDF, FONT_REGULAR, FONT_BOLD],
    async run(page, lang) {
      const want = PPTX_WARNING[lang](lang === "es" ? "árabes" : "Arabic");
      await page.setInputFiles("#fileInput", { name: "mixed.pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", buffer: fixturePptx([["Καλημέρα κόσμε", "مرحبا بالعالم", "Ελληνικά"]]) });
      await page.waitForFunction(() => getComputedStyle(document.getElementById("warnNote")).display !== "none", null, { timeout: 15000 }).catch(() => {});
      expectWarning(await warnState(page), want);
      const bytes = await convertDeck(page, "mixed", [["Καλημέρα κόσμε", "مرحبا بالعالم", "Ελληνικά"]]);
      const lines = await pdfjsLines(page, bytes);
      const greek = (l) => expect(l.includes("Καλημέρα κόσμε") && l.includes("• Ελληνικά"), `PDF.js doesn't read the Greek back: ${JSON.stringify(l)}`);
      greek(lines);
      const after = await warnState(page);
      expectWarning(after, want);
      const negatives = [
        mustFail("the warning without the script name", () => expectWarning({ ...after, text: after.text.replace(lang === "es" ? "árabes" : "Arabic", "") }, want)),
        mustFail("the Greek garbled", () => greek(lines.map((l) => l.replace("Καλημέρα", "š±»·¼-Á±")))),
      ];
      return `mixed.pdf: Greek drawn with Liberation Sans and read back exactly; the warning names ${lang === "es" ? "árabes" : "Arabic"} on selection and after converting; ${negatives.join("; ")}`;
    },
  },
  {
    // The warning on file selection, for each script the converter can't draw yet, and none for decks it can.
    name: "PowerPoint to PDF warnings for unsupported characters",
    page: "/powerpoint-to-pdf/",
    vendor: [JSZIP, JSPDF],
    async run(page, lang, ctl) {
      const es = lang === "es";
      // [label, text runs, script names (null: no warning, "": generic), short: every run has an unsupported character]
      const decks = [
        ["Hebrew", ["שלום עולם"], null],
        ["Arabic", ["مرحبا بالعالم"], es ? "árabes" : "Arabic", true],
        ["Chinese", ["你好，世界"], es ? "chinos" : "Chinese", true],
        ["Japanese", ["こんにちは、世界"], es ? "japoneses" : "Japanese", true],
        ["Korean", ["안녕하세요"], es ? "coreanos" : "Korean", true],
        ["several", ["שלום", "مرحبا", "안녕하세요"], es ? "árabes y coreanos" : "Arabic and Korean", false],
        ["Hebrew and Latin", ["שלום עולם", "Hello world"], null],
        ["Hebrew and Arabic", ["שלום עולם", "مرحبا بالعالم"], es ? "árabes" : "Arabic", false],
        ["symbols", ["Done ✓"], ""],
        ["Latin", ["Café crème, 5 €"], null],
        ["Greek", ["Καλημέρα κόσμε"], null],
      ];
      const noWarning = (state, label) => expect(state.text === null && state.convert, `the ${label} deck shows ${JSON.stringify(state.text)}; it needs no warning`);
      const seen = [];
      for (const [label, texts, names, short] of decks) {
        await page.setInputFiles("#fileInput", { name: `${label}.pptx`, mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", buffer: fixturePptx([texts]) });
        if (names === null) {
          // No signal for "scan finished, nothing found": give the (tiny) deck's scan time to run.
          await page.waitForTimeout(1000);
          const state = await warnState(page);
          noWarning(state, label);
          seen.push({ label, state });
        } else {
          await page.waitForFunction(() => getComputedStyle(document.getElementById("warnNote")).display !== "none", null, { timeout: 15000 }).catch(() => {});
          const state = await warnState(page);
          expectWarning(state, PPTX_WARNING[lang](names, short));
          seen.push({ label, state, names, short });
        }
      }
      // Choosing a file only reads it: the font is fetched when converting, and only if needed.
      expect(!ctl.requests.some((u) => u.includes("/liberation-sans/")), "choosing a file fetched Liberation Sans");
      const named = seen.find((x) => x.label === "several");
      const arabic = seen.find((x) => x.label === "Arabic"), withHebrew = seen.find((x) => x.label === "Hebrew and Arabic");
      const negatives = [
        mustFail("the full warning on an Arabic-only deck", () => expectWarning({ ...arabic.state, text: PPTX_WARNING[lang](arabic.names, false) }, PPTX_WARNING[lang](arabic.names, true))),
        mustFail("the short warning on a Hebrew + Arabic deck", () => expectWarning({ ...withHebrew.state, text: PPTX_WARNING[lang](withHebrew.names, true) }, PPTX_WARNING[lang](withHebrew.names, false))),
        mustFail("Hebrew named in the warning", () => expectWarning({ ...withHebrew.state, text: PPTX_WARNING[lang](es ? "hebreos y árabes" : "Hebrew and Arabic", false) }, PPTX_WARNING[lang](withHebrew.names, false))),
        mustFail("a warning on the Hebrew deck", () => noWarning({ ...seen.find((x) => x.label === "Hebrew").state, text: PPTX_WARNING[lang](es ? "hebreos" : "Hebrew", true) }, "Hebrew")),
        mustFail("a warning missing a script name", () => expectWarning({ ...named.state, text: named.state.text.replace(es ? "árabes y " : "Arabic and ", "") }, PPTX_WARNING[lang](named.names, false))),
        mustFail("a warning with role=alert", () => expectWarning({ ...named.state, role: "alert" }, PPTX_WARNING[lang](named.names, false))),
        mustFail("a warning on the Greek deck", () => noWarning({ ...seen.find((x) => x.label === "Greek").state, text: PPTX_WARNING[lang]("") }, "Greek")),
      ];
      return `warnings on selection: ${seen.filter((x) => x.names !== undefined).map((x) => (x.names || "(generic)") + (x.short ? " (short)" : x.names ? " (full)" : "")).join(" / ")}; none for the Hebrew, Hebrew + Latin, Latin and Greek decks; Convert stays available; ${negatives.join("; ")}`;
    },
  },
  {
    // The font answers 404: the page must say so in its error line and make no PDF at all.
    name: "PowerPoint to PDF font 404",
    page: "/powerpoint-to-pdf/",
    broken: () => ({ path: FONT_REGULAR, mode: "404" }),
    vendor: [JSZIP, JSPDF],
    async run(page, lang) {
      await convertDeck(page, "greek", LGC_DECK, { expectPdf: false });
      await page.waitForFunction((m) => document.getElementById("errorMsg").textContent === m, PPTX_FONT_ERROR[lang], { timeout: 30000 })
        .catch(() => {});
      const state = await page.evaluate(() => ({
        error: document.getElementById("errorMsg").textContent, role: document.getElementById("errorMsg").getAttribute("role"),
        links: document.querySelectorAll("#result a").length, progress: document.getElementById("progressMsg").textContent,
        convert: !document.getElementById("convertBtn").disabled,
      }));
      const check = (st) => {
        expect(st.error === PPTX_FONT_ERROR[lang], `the error line says ${JSON.stringify(st.error)}, not the font error`);
        expect(st.role === "alert", `the error line has role="${st.role}", not "alert"`);
        expect(st.links === 0, `a download link appeared (${st.links}) although the font didn't load`);
        expect(!st.progress && st.convert, "the page still shows progress, or Convert isn't available again to retry");
      };
      check(state);
      const negatives = [
        mustFail("a PDF made without the font", () => check({ ...state, links: 1 })),
        mustFail("no error shown", () => check({ ...state, error: "" })),
      ];
      return `font 404: error line says "${state.error}" (role="alert"), no PDF offered, Convert available again; ${negatives.join("; ")}`;
    },
  },
  {
    // Hebrew, right to left: drawn in visual order (checked through the font's ToUnicode map, read left
    // to right as drawn), brackets the right way round, numbers intact, wrapped lines in reading
    // order, right-aligned like the left edge mirrored, a sentence split into runs kept whole.
    name: "JSZip + jsPDF + Liberation Sans (PowerPoint to PDF, Hebrew right to left)",
    page: "/powerpoint-to-pdf/",
    vendor: [JSZIP, JSPDF, FONT_REGULAR, FONT_BOLD],
    async run(page, lang, ctl) {
      await page.setInputFiles("#fileInput", { name: "hebrew.pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", buffer: fixturePptx(HEBREW_DECK) });
      await page.waitForTimeout(1000);
      expect((await warnState(page)).text === null, "a Hebrew deck shows the unsupported-characters warning");
      const bytes = await convertDeck(page, "hebrew", HEBREW_DECK);
      expect(ctl.requests.filter((u) => u.includes("/liberation-sans/")).length === 2, "the two font files weren't fetched");
      expect((await warnState(page)).text === null, "the warning appeared after converting a Hebrew deck");
      const pages = jspdfPages(bytes);
      expectHebrewDrawing(pages);
      const lines = await pdfjsLines(page, bytes);
      const read = (l) => HEBREW_READ_BACK.forEach((want) => expect(l.includes(want), `PDF.js doesn't read "${want}" back: ${JSON.stringify(l)}`));
      read(lines);
      // Breaking copies of the real result, one way each, must fail the same checks.
      const edit = (fn) => pages.map((p) => ({ ...p, runs: p.runs.map((r) => fn({ ...r })) }));
      const reverse = (t) => [...t].reverse().join("");
      const negatives = [
        mustFail("Hebrew drawn in logical order", () => expectHebrewDrawing(edit((r) => (r.text.includes("םולש") ? { ...r, text: reverse(r.text) } : r)))),
        mustFail("mirrored brackets", () => expectHebrewDrawing(edit((r) => ({ ...r, text: r.text.replace("(", "\0").replace(")", "(").replace("\0", ")") })))),
        mustFail("a broken number", () => expectHebrewDrawing(edit((r) => ({ ...r, text: r.text.replace("1,250.50", "05.052,1") })))),
        mustFail("the wrapped lines swapped", () => expectHebrewDrawing(pages.map((p) => {
          const i = p.runs.findIndex((r) => reverse(r.text).startsWith("•  " + LONG_HE.slice(0, 12)));
          if (i < 0) return p;
          const runs = p.runs.map((r) => ({ ...r }));
          [runs[i].y, runs[i + 1].y] = [runs[i + 1].y, runs[i].y];
          return { ...p, runs };
        }))),
        mustFail("Hebrew left-aligned", () => expectHebrewDrawing(edit((r) => (/[א-ת]/.test(r.text) ? { ...r, x: 64 } : r)))),
        mustFail("the split sentence in three bullets", () => expectHebrewDrawing(edit((r) => (reverse(r.text) === "•  " + SPLIT_HE.join("") ? { ...r, text: reverse("•  " + SPLIT_HE[1]) } : r)))),
        mustFail("a line read back in the wrong order", () => read(lines.map((l) => (l === "• שלום עולם" ? "• םלוע םולש" : l)))),
      ];
      return `hebrew.pdf: no warning, both fonts fetched; pure Hebrew drawn in visual order, ( before ), "100" and "1,250.50" intact, the long bullet wrapped into lines in reading order, right edges at 562/548 pt, the split sentence one bullet, the rtl="1" paragraph right-aligned; PDF.js reads ${HEBREW_READ_BACK.length} lines back exactly; ${negatives.join("; ")}`;
    },
  },
  {
    // A left-to-right slide with one Hebrew word: the word reads right to left in place, the line stays left-aligned.
    name: "JSZip + jsPDF + Liberation Sans (PowerPoint to PDF, Hebrew word in a left-to-right line)",
    page: "/powerpoint-to-pdf/",
    vendor: [JSZIP, JSPDF, FONT_REGULAR, FONT_BOLD],
    async run(page) {
      const deck = [["Product overview", "Our product is called שלום in Hebrew, version 2.0", "Plain English bullet"]];
      const bytes = await convertDeck(page, "ltr", deck);
      const check = (pages) => {
        const run = pages[0].runs.find((r) => r.text.includes("Our product"));
        expect(run && run.text === "•  Our product is called םולש in Hebrew, version 2.0", `the line is drawn as ${JSON.stringify(run?.text)}, not with the Hebrew word in visual order inside a left-to-right line`);
        expect(Math.abs(run.x - 64) <= 1, `the line starts at ${run.x.toFixed(1)} pt, not left-aligned at 64 pt`);
      };
      const pages = jspdfPages(bytes);
      check(pages);
      const lines = await pdfjsLines(page, bytes);
      expect(lines.includes("• Our product is called שלום in Hebrew, version 2.0"), `PDF.js reads ${JSON.stringify(lines)}`);
      const edit = (fn) => pages.map((p) => ({ ...p, runs: p.runs.map((r) => (r.text.includes("Our product") ? fn({ ...r }) : r)) }));
      const negatives = [
        mustFail("the Hebrew word in logical order", () => check(edit((r) => ({ ...r, text: r.text.replace("םולש", "שלום") })))),
        mustFail("the line right-aligned", () => check(edit((r) => ({ ...r, x: 548 - r.width })))),
      ];
      return `ltr.pdf: "Our product is called שלום in Hebrew, version 2.0" drawn left-aligned at 64 pt with the Hebrew word in visual order, PDF.js reads it back exactly; ${negatives.join("; ")}`;
    },
  },
  {
    // Decks without Hebrew must come out exactly as before Hebrew support, also when their paragraphs
    // are split into several runs (those stay one bullet per run, as always).
    name: "JSZip + jsPDF (PowerPoint to PDF, decks without Hebrew unchanged)",
    page: "/powerpoint-to-pdf/",
    vendor: [JSZIP, JSPDF],
    async run(page, lang) {
      const latin = await convertDeck(page, "latin-split", LATIN_SPLIT_DECK);
      const lgc = await convertDeck(page, "lgc-split", LGC_SPLIT_DECK);
      const lgcFull = await convertDeck(page, "greek", LGC_DECK);
      const same = (b, key) => expect(stableSha(b) === MAIN_SHA[key][lang], `${key} (stamp and date removed) has sha256 ${stableSha(b)}, not main's ${MAIN_SHA[key][lang]}`);
      same(latin, "latinSplit");
      same(lgc, "lgcSplit");
      same(lgcFull, "lgc");
      const negatives = [
        mustFail("a Latin PDF one byte off main's", () => same(tamper(latin, "Quarterly", "Quarterlz"), "latinSplit")),
        mustFail("a Greek/Cyrillic PDF one byte off main's", () => same(tamper(lgc, "/FontFile2", "/FontFilf2"), "lgcSplit")),
      ];
      return `Latin and Greek/Cyrillic decks with runs split inside paragraphs, and the Greek/Cyrillic deck: all identical to main's PDFs apart from stamp and date; ${negatives.join("; ")}`;
    },
  },
  {
    // A slide written the way PowerPoint writes it (placeholders, run properties with languages,
    // a run split for spelling, a line break, a slide-number field, an empty paragraph, rtl="1"
    // with algn="r"): Hebrew paragraphs become whole lines; the English one stays one bullet per run.
    name: "JSZip + jsPDF + Liberation Sans (PowerPoint to PDF, real PowerPoint slide structure)",
    page: "/powerpoint-to-pdf/",
    vendor: [JSZIP, JSPDF, FONT_REGULAR, FONT_BOLD],
    async run(page, lang) {
      const bytes = await convertDeck(page, "real", [{ xml: REAL_SLIDE_XML }]);
      const want = ["דוח רבעוני", "• גרסה Orisod 2.0 זמינה בכל הדפדפנים", "• שקופית 1", "• Make sure to", "• always", "• check"];
      const check = (lines) => {
        want.forEach((w) => expect(lines.includes(w), `PDF.js doesn't read "${w}" back: ${JSON.stringify(lines)}`));
        expect(!lines.includes("• רבעוני") && !lines.includes("• Orisod"), `a Hebrew paragraph was split into runs: ${JSON.stringify(lines)}`);
      };
      const lines = await pdfjsLines(page, bytes);
      check(lines);
      const pages = jspdfPages(bytes);
      const title = pages[0].runs.find((r) => r.size === 18);
      expect(title && Math.abs(title.x + title.width - 562) <= 1, `the right-to-left title ends at ${title && (title.x + title.width).toFixed(1)} pt, not 562 pt`);
      const negatives = [
        mustFail("the title split into its two runs", () => check([...lines.filter((l) => l !== "דוח רבעוני"), "דוח", "• רבעוני"])),
        mustFail("the line break lost", () => check(lines.map((l) => l.replace("זמינה בכל", "זמינהבכל")))),
      ];
      return `real.pdf: title "דוח רבעוני" (2 runs) whole and right-aligned, "גרסה Orisod 2.0 זמינה בכל הדפדפנים" (4 runs and a line break) one bullet, "שקופית 1" with its slide-number field, the English paragraph one bullet per run as always, the empty paragraph skipped; ${negatives.join("; ")}`;
    },
  },
  {
    name: "html2canvas + jsPDF (HTML to PDF)",
    page: "/html-to-pdf/",
    vendor: ["/assets/vendor/html2canvas/1.4.1/html2canvas.min.js", JSPDF],
    async run(page, lang) {
      await page.fill("#htmlInput", '<div id="smoke" style="width:300px;height:200px;background:#000"></div><p>Smoke test</p>');
      await page.waitForFunction(() => !!document.getElementById("previewFrame").contentDocument.getElementById("smoke"), null, { timeout: 10000 });
      await page.click("#convertBtn");
      const name = "html-orisod.pdf"; // pasted HTML: the same word in both languages
      const link = page.locator(`#result a[download="${name}"]`);
      await link.waitFor({ timeout: 30000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const bytes = await readFile(await download.path());
      expect(bytes.subarray(0, 5).toString() === "%PDF-", "the download isn't a PDF");
      const pages = pdfPageCount(bytes);
      expect(pages === 1, `${name} has ${pages} pages, not 1`);
      const jpegs = pdfJpegs(bytes);
      expect(jpegs.length === 1, `${name} has ${jpegs.length} images, not 1`);
      const size = jpegSize(jpegs[0]);
      const { dark, total } = await darkPixels(page, jpegs[0]);
      // The black 300x200 block, drawn at html2canvas's scale 2, is 240,000 pixels.
      expect(dark > 200000 && dark < total / 2, `the rendered page has ${dark} dark pixels of ${total}; the black block isn't there`);
      return `${name}: 1 page, html2canvas drew a ${size.w}x${size.h} image with the black block (${dark} dark pixels)`;
    },
  },
  {
    name: "PDF.js + JSZip (PDF to JPG)",
    page: "/pdf-to-jpg/",
    vendor: [PDFJS, PDFJS_WORKER, JSZIP],
    worker: PDFJS_WORKER,
    async run(page, lang) {
      const zipName = lang === "es" ? "three-paginas-orisod.zip" : "three-pages-orisod.zip";
      const pdf = fixturePdf("Fixture", ["page 1", "page 2", "page 3"]);
      await page.setInputFiles("#fileInput", { name: "three.pdf", mimeType: "application/pdf", buffer: pdf });
      await page.locator("#convertBtn:not([disabled])").waitFor({ timeout: 30000 });
      await page.click("#convertBtn");
      await page.locator("#downloadAllWrap").waitFor({ state: "visible", timeout: 60000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.click("#downloadAllBtn")]);
      expect(download.suggestedFilename() === zipName, `the ZIP is called ${download.suggestedFilename()}`);
      const files = zipEntries(await readFile(await download.path()));
      expect(files.length === 3, `the ZIP has ${files.length} files, not 3`);
      for (const f of files) {
        const size = jpegSize(f.data);
        expect(/\.jpg$/.test(f.name) && size && size.w === 1224 && size.h === 1584, `${f.name} isn't a 1224x1584 JPEG`);
        const { dark } = await darkPixels(page, f.data);
        expect(dark > 50, `${f.name} is blank (${dark} dark pixels)`);
      }
      return `${zipName}: ${files.map((f) => f.name).join(", ")}, each a 1224x1584 JPEG with its page's text`;
    },
  },
  {
    name: "pdf-lib + JSZip (Split PDF)",
    page: "/split-pdf/",
    vendor: ["/assets/vendor/pdf-lib/1.17.1/pdf-lib.min.js", JSZIP],
    async run(page, lang) {
      const [zipName, word] = lang === "es" ? ["three-dividido-orisod.zip", "pagina"] : ["three-split-orisod.zip", "page"];
      const pdf = fixturePdf("Fixture", ["page 1", "page 2", "page 3"]);
      await page.setInputFiles("#fileInput", { name: "three.pdf", mimeType: "application/pdf", buffer: pdf });
      await page.locator("#splitAllBtn").waitFor({ state: "visible", timeout: 30000 });
      await page.click("#splitAllBtn");
      const link = page.locator(`#result a[download="${zipName}"]`);
      await link.waitFor({ timeout: 30000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const files = zipEntries(await readFile(await download.path()));
      const got = files.map((f) => `${f.name}: ${pdfPageCount(f.data)} page, ${pdfText(f.data).trim()}`);
      const want = [1, 2, 3].map((n) => `three-${word}-0${n}-orisod.pdf: 1 page, Fixture page ${n}`);
      expect(got.join("|") === want.join("|"), `${zipName} holds ${JSON.stringify(got)}`);
      return `${zipName}: three-${word}-01-orisod.pdf to three-${word}-03-orisod.pdf, one page each, with the right text`;
    },
  },
  {
    // Split PDF reads the typed pages with the shared page range helper: typed order with repeats kept, the
    // keywords in both languages, pages past the end and loose readings refused, at most 10,000 pages, and the
    // range error in its own role="alert" line right under the field (never in #errorMsg, never for the ZIP).
    name: "Split PDF page ranges",
    page: "/split-pdf/",
    vendor: ["/assets/vendor/pdf-lib/1.17.1/pdf-lib.min.js"],
    async run(page, lang) {
      const es = lang === "es";
      const LQ = String.fromCharCode(0x201C), RQ = String.fromCharCode(0x201D);
      const MSG = es
        ? { range: (t) => `Rango no válido: ${LQ}${t}${RQ}`, page: (t) => `Número de página no válido: ${LQ}${t}${RQ}`,
          empty: `Escribe un rango de páginas, p. ej. ${LQ}1-3, 5${RQ}.`, many: "Esta selección tiene demasiadas páginas. Prueba con un rango más corto.",
          hint: `También puedes escribir impares, pares, última o todas, por ejemplo ${LQ}impares${RQ} o ${LQ}5-última${RQ}.` }
        : { range: (t) => `Invalid range: ${LQ}${t}${RQ}`, page: (t) => `Invalid page number: ${LQ}${t}${RQ}`,
          empty: `Enter a page range, e.g. ${LQ}1-3, 5${RQ}.`, many: "This selection has too many pages. Try a shorter range.",
          hint: `You can also type odd, even, last, or all, for example ${LQ}odd${RQ} or ${LQ}5-last${RQ}.` };
      const stem = "Rangos";
      const extracted = `${stem}-${es ? "extraido" : "extracted"}-orisod.pdf`;
      await page.setInputFiles("#fileInput", pdfInput(stem, fixturePdf("Page", Array.from({ length: 10 }, (_, i) => String(i + 1)))));
      await page.locator("#extractBtn").waitFor({ state: "visible", timeout: 30000 });
      // Count the copy steps and every text the error line gets.
      await page.evaluate(() => {
        window.__copies = 0;
        const copy = PDFLib.PDFDocument.prototype.copyPages;
        PDFLib.PDFDocument.prototype.copyPages = function (...a) { window.__copies++; return copy.apply(this, a); };
        window.__alerts = [];
        new MutationObserver(() => { const t = document.getElementById("rangeError").textContent; if (t) window.__alerts.push(t); })
          .observe(document.getElementById("rangeError"), { childList: true, characterData: true, subtree: true });
      });
      const state = () => page.evaluate(() => {
        const f = document.getElementById("rangeInput"), e = document.getElementById("rangeError");
        return { error: e.textContent, invalid: f.getAttribute("aria-invalid"), described: f.getAttribute("aria-describedby"),
          role: e.getAttribute("role"), fileError: document.getElementById("errorMsg").textContent, copies: window.__copies,
          alerts: window.__alerts.length, result: !!document.querySelector("#result a[download]") };
      });
      // Extract with the field set to raw: { lines } read from the saved PDF by PDF.js, or { error }.
      const extract = async (raw) => {
        await page.fill("#rangeInput", raw);
        const before = await state();
        const t = Date.now();
        await page.click("#extractBtn");
        await page.waitForFunction(() => document.querySelector("#result a[download]") || document.getElementById("rangeError").textContent, null, { timeout: 30000 });
        const ms = Date.now() - t;
        const s = await state();
        const label = JSON.stringify(raw.length > 30 ? raw.slice(0, 30) + "..." : raw);
        if (s.error) {
          expect(s.copies === before.copies && !s.result, `${label}: the copy step ran although the range was refused`);
          expect(s.alerts === before.alerts + 1, `${label}: the error line was written ${s.alerts - before.alerts} times, not once`);
          expect(s.invalid === "true" && s.described === "rangeError rangeHint" && s.role === "alert", `${label}: aria ${JSON.stringify(s)}`);
          expect(s.fileError === "", `${label}: the range error also went to #errorMsg`);
          expect(!s.error.includes("<item>"), `${label}: the message shows the placeholder`);
          return { error: s.error, ms };
        }
        expect(s.invalid === null && s.described === "rangeHint", `${label}: after success, aria ${JSON.stringify(s)}`);
        const got = await savedFrom(page, () => page.locator("#result a[download]").click());
        expect(got.name === extracted, `${label}: saved as ${got.name}, not ${extracted}`);
        return { lines: await pdfjsLines(page, got.bytes), ms };
      };
      const pagesOf = (nums) => nums.map((n) => `Page ${n}`);
      const expectPages = (r, nums, raw) => expect(JSON.stringify(r.lines) === JSON.stringify(pagesOf(nums)), `${JSON.stringify(raw)} gave ${JSON.stringify(r.lines || r.error)}, not pages ${nums}`);
      const expectError = (r, msg, raw) => expect(r.error === msg, `${JSON.stringify(raw)} gave ${JSON.stringify(r.error || r.lines)}, not ${JSON.stringify(msg)}`);

      // The hint, the field's description and the empty, silent error line before anything is typed.
      const hint = await page.textContent("#rangeHint");
      expect(hint === MSG.hint, `the hint is ${JSON.stringify(hint)}`);
      const first = await state();
      expect(first.error === "" && first.invalid === null && first.described === "rangeHint" && first.role === "alert", `on load: ${JSON.stringify(first)}`);

      // Pages in typed order, repeats kept, keywords in both languages.
      const done = [];
      for (const [raw, nums] of [["5-2", [5, 4, 3, 2]], ["1-4, 3-6", [1, 2, 3, 4, 3, 4, 5, 6]], ["odd", [1, 3, 5, 7, 9]], ["impares", [1, 3, 5, 7, 9]],
        ["last", [10]], ["última", [10]], ["1-5, last", [1, 2, 3, 4, 5, 10]], ["8-", [8, 9, 10]], ["all", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]],
        ["todas", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]], ["2-3", [2, 3]]]) {
        const r = await extract(raw);
        expectPages(r, nums, raw);
        done.push(`${raw} = ${nums.join(",")}`);
      }
      const order = await extract("5-2");
      const neg1 = mustFail("pages in ascending order", () => expectPages(order, [2, 3, 4, 5], "5-2"));

      // Refused inputs: the message, no copy, no 0-page PDF.
      for (const [raw, msg] of [[",", MSG.empty], ["", MSG.empty], ["11", MSG.page("11")], ["8-12", MSG.range("8-12")], ["0", MSG.page("0")],
        ["2a", MSG.page("2a")], ["1-3-5", MSG.range("1-3-5")], ["x, 11", MSG.page("x")]]) {
        expectError(await extract(raw), msg, raw);
      }
      const eleven = await extract("11");
      const neg2 = mustFail("straight quotes", () => expectError(eleven, es ? 'Número de página no válido: "11"' : 'Invalid page number: "11"', "11"));
      // The same refused input again is announced again (once), and typing clears it and aria-invalid.
      expectError(await extract("11"), MSG.page("11"), "11 again");
      await page.type("#rangeInput", "0");
      const typed = await state();
      expect(typed.error === "" && typed.invalid === null && typed.described === "rangeHint", `after typing: ${JSON.stringify(typed)}`);

      // More than 10,000 pages: refused at once, nothing copied, the page still answers.
      const huge = await extract(Array(1001).fill("1-10").join(","));
      expectError(huge, MSG.many, "1-10 typed 1,001 times");
      const answer = Date.now();
      await page.evaluate(() => 1);
      expect(huge.ms < 5000 && Date.now() - answer < 1000, `too_many took ${huge.ms} ms`);
      const limit = await extract(Array(1000).fill("1-10").join(","));
      expect(limit.lines && limit.lines.length === 10000, `exactly 10,000 pages gave ${limit.lines ? limit.lines.length : limit.error}`);

      // The ZIP takes no range: with a bad range in the field it still splits every page, and writes no range error.
      await page.fill("#rangeInput", "abc");
      await page.click("#splitAllBtn");
      const zipLink = page.locator("#result a[download]");
      await zipLink.waitFor({ timeout: 60000 });
      const zip = await savedFrom(page, () => zipLink.click());
      const zipNames = (await jszipRead(page, zip.bytes)).names;
      const afterZip = await state();
      expect(zipNames.length === 10 && afterZip.error === "" && afterZip.fileError === "", `ZIP: ${zipNames.length} files, range error ${JSON.stringify(afterZip.error)}`);

      // Keyboard only: Tab from the breadcrumb to the field (in the frame, the file picker hides with the upload zone once
      // a PDF is open), type, Tab to Extract, Enter.
      await page.fill("#rangeInput", "");
      await page.focus(".breadcrumbs li:nth-child(2) a");
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement.id) === "rangeInput", "Tab from the breadcrumb doesn't reach the range field");
      await page.keyboard.type("11");
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement.id) === "extractBtn", "Tab from the range field doesn't reach Extract");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.getElementById("rangeError").textContent, null, { timeout: 10000 });
      expect(await page.textContent("#rangeError") === MSG.page("11"), "Enter on Extract doesn't show the error");

      // At 390 and 320 px the error line sits right under the field, in view, with no sideways scroll.
      const placed = [];
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 700 });
        await extract("11");
        const g = await page.evaluate(() => {
          const f = document.getElementById("rangeInput").getBoundingClientRect(), e = document.getElementById("rangeError").getBoundingClientRect();
          return { gap: Math.round(e.top - f.bottom), top: Math.round(e.top), bottom: Math.round(e.bottom), left: Math.round(e.left), right: Math.round(e.right),
            vw: document.documentElement.clientWidth, vh: innerHeight, sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth };
        });
        expect(g.gap >= 0 && g.gap <= 12 && g.top >= 0 && g.bottom <= g.vh && g.left >= 0 && g.right <= g.vw && !g.sideways, `${width} px: ${JSON.stringify(g)}`);
        placed.push(`${width} px: ${g.gap} px under the field, in view`);
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      return `${done.join("; ")}; refused , empty 11 8-12 0 2a 1-3-5 with their messages, written once, no copy; too_many in ${huge.ms} ms; ` +
        `10,000 pages extracted; ZIP unaffected (${zipNames.length} files); keyboard Tab/Enter; ${placed.join(", ")}; ${neg1}; ${neg2}`;
    },
  },
  {
    name: "SheetJS + jspdf-autotable + jsPDF (Excel to PDF)",
    page: "/excel-to-pdf/",
    vendor: [XLSX, JSPDF, AUTOTABLE],
    async run(page) {
      const rows = [["Name", "Qty"], ["Apple", 3], ["Pear", 5], ["Smokeberry", 7]];
      await page.setInputFiles("#fileInput", { name: "fruit.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: fixtureXlsx(rows) });
      await page.locator("#convertBtn").waitFor({ state: "visible", timeout: 30000 });
      await page.click("#convertBtn");
      const link = page.locator('#result a[download="fruit-orisod.pdf"]');
      await link.waitFor({ timeout: 30000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const bytes = await readFile(await download.path());
      expect(bytes.subarray(0, 5).toString() === "%PDF-", "the download isn't a PDF");
      // autotable draws each cell as its own text, so the rows read in order, cell by cell.
      const text = pdfText(bytes).split("\n").map((s) => s.trim()).filter(Boolean).join(" ");
      const want = rows.flat().join(" ");
      expect(text.includes(want), `fruit-orisod.pdf text is "${text}", without "${want}"`);
      return `fruit-orisod.pdf: ${pdfPageCount(bytes)} page, table text "${want}"`;
    },
  },
  {
    // A table too long for one page: autotable must carry it over several pages, repeat
    // the header row on each, and keep every row (the last one included) in order.
    name: "SheetJS + jspdf-autotable + jsPDF (Excel to PDF, multi-page table)",
    page: "/excel-to-pdf/",
    vendor: [XLSX, JSPDF, AUTOTABLE],
    async run(page, lang) {
      const head = ["Row", "Item", "Region", "Qty", "Note"];
      const rows = Array.from({ length: 120 }, (_, i) => [`Row ${i + 1}`, `Item ${i + 1}`, ["North", "South", "East", "West"][i % 4], (i + 1) * 3, i === 119 ? "Last row" : "ok"]);
      await page.setInputFiles("#fileInput", { name: "long.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: fixtureXlsx([head, ...rows]) });
      await page.locator("#convertBtn").waitFor({ state: "visible", timeout: 30000 });
      await page.click("#convertBtn");
      const link = page.locator('#result a[download="long-orisod.pdf"]');
      await link.waitFor({ timeout: 30000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const bytes = await readFile(await download.path());
      const title = `${lang === "es" ? "Hoja" : "Sheet"}: Fruit`;
      const check = (pages) => {
        expect(pages.length >= 3, `the table fills ${pages.length} pages, not several`);
        expect(pages.every((p) => p.w === 792 && p.h === 612), "the pages aren't landscape Letter");
        expect(pages[0].blocks.flat().includes(title), `page 1 has no "${title}" heading`);
        pages.forEach((p, i) => {
          const cells = p.blocks.flat();
          expect(head.every((h) => cells.includes(h)), `page ${i + 1} doesn't repeat the header row`);
        });
        const ids = pages.flatMap((p) => p.blocks.flat().filter((s) => /^Row \d+$/.test(s)));
        expect(ids.join("|") === rows.map((r) => r[0]).join("|"), `the table's rows read ${ids.length ? `${ids[0]} ... ${ids.at(-1)} (${ids.length})` : "nothing"}, not Row 1 to Row 120 in order`);
        const last = pages.at(-1).blocks.flat();
        expect(last.includes("Row 120") && last.includes("Last row") && last.includes("360"), "the last page doesn't hold the last row");
      };
      const pages = jspdfPages(bytes);
      check(pages);
      expect(pages.length === pdfPageCount(bytes), "the page tree and the pages read disagree");
      const negatives = [
        mustFail("the last page cut off", () => check(pages.slice(0, -1))),
        mustFail("a page without the header row", () => check(pages.map((p, i) => (i === 1 ? { ...p, blocks: p.blocks.filter((b) => !b.includes("Region")) } : p)))),
      ];
      return `long-orisod.pdf: 120 rows over ${pages.length} landscape pages, header repeated on each, Row 1 to Row 120 in order, "Last row" on the last page; ${negatives.join("; ")}`;
    },
  },
  {
    // Greek, Cyrillic and Latin Extended cells and sheet name: Liberation Sans is fetched and every
    // text is drawn with it (header row in Bold), read back exactly through the font's ToUnicode map.
    name: "SheetJS + jspdf-autotable + jsPDF + Liberation Sans (Excel to PDF, Greek, Cyrillic, Latin Extended)",
    page: "/excel-to-pdf/",
    vendor: [XLSX, JSPDF, AUTOTABLE, FONT_REGULAR, FONT_BOLD],
    async run(page, lang, ctl) {
      const served = {};
      page.on("response", async (r) => {
        const path = new URL(r.url()).pathname;
        if (path === FONT_REGULAR || path === FONT_BOLD) served[path] = { status: r.status(), sha: sha256(await r.body()) };
      });
      const pagesText = await Promise.all(SHARED_FONT_PAGES.map((f) => readFile(`${REPO_ROOT}/${f}`, "utf-8")));
      expectSameSharedBlock(pagesText);
      const bytes = await convertWorkbook(page, "scripts", XLSX_LGC_ROWS, "Ελληνικά");
      for (const f of [FONT_REGULAR, FONT_BOLD])
        expect(served[f]?.status === 200 && served[f].sha === MANIFEST_SHA[f], `${f} was served with ${JSON.stringify(served[f])}, not HTTP 200 and the manifest's sha256`);
      expect(ctl.requests.filter((u) => u.includes("/liberation-sans/")).length === 2, "the two font files weren't fetched exactly once each");
      expect((await warnState(page)).text === null, "a workbook the font covers shows the unsupported-characters warning");
      await loadFontBBoxes();
      const heading = `${lang === "es" ? "Hoja" : "Sheet"}: Ελληνικά`;
      const check = (pages) => {
        const runs = pages.flatMap((p) => p.runs);
        const find = (t) => runs.find((r) => r.text === t);
        expect(find(heading), `no "${heading}" heading drawn with Liberation Sans: ${JSON.stringify(runs.map((r) => r.text))}`);
        for (const [i, row] of XLSX_LGC_ROWS.entries()) for (const cell of row) {
          const run = find(cell);
          expect(run, `the cell "${cell}" isn't drawn exactly (read through ToUnicode): ${JSON.stringify(runs.map((r) => r.text))}`);
          const want = i === 0 ? "bold" : "regular";
          expect(run.bbox.join() === FONT_BBOX[want].join(), `"${cell}" is drawn with the font box [${run.bbox}], not Liberation Sans ${want === "bold" ? "Bold" : "Regular"}`);
        }
        expect(pages.every((p) => p.fonts.every((f) => f && f.encoding === "Identity-H" && f.fontFile2)), "a text block doesn't use the embedded Identity-H Liberation Sans");
      };
      const pages = jspdfPages(bytes);
      check(pages);
      const edit = (fn) => pages.map((p) => ({ ...p, runs: p.runs.map((r) => fn({ ...r })) }));
      const negatives = [
        mustFail("a cell in the old garbled text", () => check(edit((r) => (r.text === "Привет, мир" ? { ...r, text: "@825B, <8@!" } : r)))),
        mustFail("the font program removed", () => check(jspdfPages(tamper(bytes, "/FontFile2", "/FontFileX")))),
        mustFail("the header row in Regular", () => check(edit((r) => (r.text === "Γλώσσα" ? { ...r, bbox: FONT_BBOX.regular } : r)))),
        mustFail("a shared font loader block that differs", () => expectSameSharedBlock([...pagesText.slice(0, 3), pagesText[3].replace("const FONT_TIMEOUT_MS = 60000;", "const FONT_TIMEOUT_MS = 30000;")])),
      ];
      return `scripts.pdf: heading and all 9 cells drawn with embedded Liberation Sans and read back exactly through ToUnicode, header row Bold, both fonts HTTP 200 with the manifest sha256, no warning; the shared font loader block is identical on the four pages; ${negatives.join("; ")}`;
    },
  },
  {
    // A Windows-1252 workbook: no font fetched, and the PDF is exactly what main produced.
    name: "SheetJS + jspdf-autotable + jsPDF (Excel to PDF, Windows-1252 workbook unchanged)",
    page: "/excel-to-pdf/",
    vendor: [XLSX, JSPDF, AUTOTABLE],
    async run(page, lang, ctl) {
      const bytes = await convertWorkbook(page, "latin", XLSX_LATIN_ROWS, "Ventas");
      const noFont = (requests) => expect(!requests.some((u) => u.includes("/liberation-sans/")), "the page fetched Liberation Sans for a Windows-1252 workbook");
      const same = (b) => expect(stableSha(b) === XLSX_LATIN_SHA[lang], `latin.pdf (stamp and date removed) has sha256 ${stableSha(b)}, not main's ${XLSX_LATIN_SHA[lang]}`);
      noFont(ctl.requests);
      same(bytes);
      expect((await warnState(page)).text === null, "a Windows-1252 workbook shows the unsupported-characters warning");
      const negatives = [
        mustFail("a font request", () => noFont([...ctl.requests, SITE + FONT_REGULAR])),
        mustFail("a PDF one byte off main's", () => same(tamper(bytes, "Ventas", "Ventaz"))),
      ];
      return `latin.pdf: no font fetched, no warning, identical to main's PDF apart from stamp and date; ${negatives.join("; ")}`;
    },
  },
  {
    // Hebrew isn't laid out right to left in this tool: it's named in the warning and never drawn as Hebrew letters
    // (with the built-in font it's unreadable as before; with Liberation Sans each letter becomes a white square).
    name: "SheetJS + jspdf-autotable + jsPDF (Excel to PDF, Hebrew cells)",
    page: "/excel-to-pdf/",
    vendor: [XLSX, JSPDF, AUTOTABLE],
    async run(page, lang) {
      const es = lang === "es";
      const hebrewDrawn = (pages) => pages.flatMap((p) => p.runs.map((r) => r.text)).filter((t) => /[א-ת]/.test(t));
      const noHebrew = (pages) => expect(!hebrewDrawn(pages).length, `Hebrew letters were drawn: ${JSON.stringify(hebrewDrawn(pages))}`);
      // Hebrew only: no font (nothing else needs it), the warning names Hebrew, no Hebrew glyphs.
      await page.setInputFiles("#fileInput", { name: "hebrew.xlsx", mimeType: XLSX_MIME, buffer: fixtureXlsx([["שם", "עיר"], ["שלום עולם", "תל אביב"]]) });
      await page.waitForFunction(() => getComputedStyle(document.getElementById("warnNote")).display !== "none", null, { timeout: 15000 }).catch(() => {});
      const only = await warnState(page);
      expectWarning(only, XLSX_WARNING[lang](es ? "hebreos" : "Hebrew"));
      const onlyPdf = jspdfPages(await convertWorkbook(page, "hebrew", [["שם", "עיר"], ["שלום עולם", "תל אביב"]]));
      noHebrew(onlyPdf);
      // Hebrew next to Greek: Liberation Sans is loaded for the Greek, and the Hebrew is drawn as squares.
      const rows = [["Ελληνικά", "עברית"], ["Καλημέρα", "שלום"]];
      await page.setInputFiles("#fileInput", { name: "mixed.xlsx", mimeType: XLSX_MIME, buffer: fixtureXlsx(rows) });
      await page.waitForFunction(() => getComputedStyle(document.getElementById("warnNote")).display !== "none", null, { timeout: 15000 }).catch(() => {});
      expectWarning(await warnState(page), XLSX_WARNING[lang](es ? "hebreos" : "Hebrew"));
      const mixed = jspdfPages(await convertWorkbook(page, "mixed", rows));
      noHebrew(mixed);
      const squares = mixed.flatMap((p) => p.runs.map((r) => r.text)).filter((t) => t.includes(XLSX_SQUARE));
      expect(squares.includes(XLSX_SQUARE.repeat(4)) && squares.includes(XLSX_SQUARE.repeat(5)), `the Hebrew cells aren't drawn as white squares: ${JSON.stringify(squares)}`);
      expect(mixed.flatMap((p) => p.runs.map((r) => r.text)).includes("Καλημέρα"), "the Greek cell isn't drawn");
      const negatives = [
        mustFail("Hebrew drawn reversed", () => noHebrew([{ runs: [{ text: "םולש" }] }])),
        mustFail("a warning without Hebrew", () => expectWarning({ ...only, text: null }, XLSX_WARNING[lang](es ? "hebreos" : "Hebrew"))),
      ];
      return `Hebrew-only workbook: warning names ${es ? "hebreos" : "Hebrew"}, no font, no Hebrew glyph drawn; Hebrew + Greek: font loaded, Greek drawn, Hebrew cells drawn as white squares, warning names ${es ? "hebreos" : "Hebrew"}; ${negatives.join("; ")}`;
    },
  },
  {
    // Scripts Liberation Sans doesn't cover: the warning names them, short when no text converts normally.
    name: "SheetJS + jspdf-autotable + jsPDF (Excel to PDF, warnings for unsupported characters)",
    page: "/excel-to-pdf/",
    vendor: [XLSX, JSPDF, AUTOTABLE],
    async run(page, lang, ctl) {
      const es = lang === "es";
      const books = [
        ["Arabic and Korean", [["Name", "Note"], ["مرحبا", "안녕하세요"]], "Fruit", es ? "árabes y coreanos" : "Arabic and Korean", false],
        ["only Arabic", [["مرحبا"], ["بالعالم"]], "عربي", es ? "árabes" : "Arabic", true],
        ["Japanese", [["Name"], ["こんにちは世界"]], "Fruit", es ? "japoneses" : "Japanese", false],
        ["symbols", [["Status"], ["Done ✓"]], "Fruit", "", false],
        ["Greek", [["Name"], ["Καλημέρα"]], "Fruit", null],
      ];
      const seen = [];
      for (const [label, rows, sheet, names, short] of books) {
        await page.setInputFiles("#fileInput", { name: "book.xlsx", mimeType: XLSX_MIME, buffer: fixtureXlsx(rows, sheet) });
        if (names === null) {
          await page.waitForTimeout(1000);
          const state = await warnState(page);
          expect(state.text === null && state.convert, `the ${label} workbook shows ${JSON.stringify(state.text)}; it needs no warning`);
          continue;
        }
        await page.waitForFunction(() => getComputedStyle(document.getElementById("warnNote")).display !== "none", null, { timeout: 15000 }).catch(() => {});
        const state = await warnState(page);
        expectWarning(state, XLSX_WARNING[lang](names, short));
        seen.push({ label, state, names, short });
      }
      expect(!ctl.requests.some((u) => u.includes("/liberation-sans/")), "choosing a file fetched Liberation Sans");
      const both = seen[0], arabic = seen[1];
      const negatives = [
        mustFail("the short form when a text converts", () => expectWarning({ ...both.state, text: XLSX_WARNING[lang](both.names, true) }, XLSX_WARNING[lang](both.names, false))),
        mustFail("the full form when nothing converts", () => expectWarning({ ...arabic.state, text: XLSX_WARNING[lang](arabic.names, false) }, XLSX_WARNING[lang](arabic.names, true))),
        mustFail("a warning with role=alert", () => expectWarning({ ...both.state, role: "alert" }, XLSX_WARNING[lang](both.names, false))),
      ];
      return `warnings on selection: ${seen.map((x) => (x.names || "(generic)") + (x.short ? " (short)" : x.names ? " (full)" : "")).join(" / ")}; none for Greek; Convert stays available; ${negatives.join("; ")}`;
    },
  },
  {
    // The font answers 404: the spreadsheet font error in the alert line, and no PDF.
    name: "Excel to PDF font 404",
    page: "/excel-to-pdf/",
    broken: () => ({ path: FONT_REGULAR, mode: "404" }),
    vendor: [XLSX, JSPDF, AUTOTABLE],
    async run(page, lang) {
      await convertWorkbook(page, "scripts", XLSX_LGC_ROWS, "Ελληνικά", { expectPdf: false });
      await page.waitForFunction((m) => document.getElementById("errorMsg").textContent === m, XLSX_FONT_ERROR[lang], { timeout: 30000 }).catch(() => {});
      const state = await page.evaluate(() => ({
        error: document.getElementById("errorMsg").textContent, role: document.getElementById("errorMsg").getAttribute("role"),
        links: document.querySelectorAll("#result a").length, progress: document.getElementById("progressMsg").textContent,
        convert: !document.getElementById("convertBtn").disabled,
      }));
      const check = (st) => {
        expect(st.error === XLSX_FONT_ERROR[lang], `the error line says ${JSON.stringify(st.error)}, not the font error`);
        expect(st.role === "alert", `the error line has role="${st.role}", not "alert"`);
        expect(st.links === 0, `a download link appeared (${st.links}) although the font didn't load`);
        expect(!st.progress && st.convert, "the page still shows progress, or Convert isn't available again to retry");
      };
      check(state);
      const negatives = [
        mustFail("a PDF made without the font", () => check({ ...state, links: 1 })),
        mustFail("the presentation wording", () => check({ ...state, error: PPTX_FONT_ERROR[lang] })),
      ];
      return `font 404: error line says "${state.error}" (role="alert"), no PDF offered, Convert available again; ${negatives.join("; ")}`;
    },
  },
  {
    name: "mammoth + html2canvas + jsPDF (Word to PDF)",
    page: "/word-to-pdf/",
    vendor: ["/assets/vendor/mammoth/1.12.1/mammoth.browser.min.js", "/assets/vendor/html2canvas/1.4.1/html2canvas.min.js", JSPDF],
    async run(page) {
      const docx = fixtureDocx(["Smoke heading for Word to PDF", "Fixture paragraph one", "Fixture paragraph two"]);
      await page.setInputFiles("#fileInput", { name: "smoke.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: docx });
      await page.locator("#convertBtn").waitFor({ state: "visible", timeout: 30000 });
      await page.click("#convertBtn");
      const link = page.locator('#result a[download="smoke-orisod.pdf"]');
      await link.waitFor({ timeout: 60000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const bytes = await readFile(await download.path());
      expect(bytes.subarray(0, 5).toString() === "%PDF-", "the download isn't a PDF");
      const html = await page.$eval("#renderTarget .docx-content", (el) => el.innerHTML);
      expect(html.includes("<p>Fixture paragraph two</p>"), `mammoth's HTML was: ${html.slice(0, 200)}`);
      const pages = pdfPageCount(bytes);
      expect(pages === 1, `smoke-orisod.pdf has ${pages} pages, not 1`);
      const jpegs = pdfJpegs(bytes);
      expect(jpegs.length === 1, `smoke-orisod.pdf has ${jpegs.length} images, not 1`);
      const size = jpegSize(jpegs[0]);
      const { dark } = await darkPixels(page, jpegs[0]);
      expect(dark > 1000, `the rendered page has only ${dark} dark pixels; mammoth's text isn't on it`);
      return `smoke-orisod.pdf: 1 page; mammoth turned the 3 paragraphs into <p>s, drawn as a ${size.w}x${size.h} page image (${dark} dark pixels)`;
    },
  },
  {
    name: "PDF.js + docx (PDF to Word)",
    page: "/pdf-to-word/",
    vendor: [PDFJS, PDFJS_WORKER, "/assets/vendor/docx/9.7.1/index.iife.js"],
    worker: PDFJS_WORKER,
    async run(page) {
      const pdf = fixturePdf("Fixture", ["alpha", "bravo"]);
      await page.setInputFiles("#fileInput", { name: "words.pdf", mimeType: "application/pdf", buffer: pdf });
      await page.locator("#convertBtn").waitFor({ state: "visible", timeout: 30000 });
      await page.click("#convertBtn");
      const link = page.locator('#result a[download="words-orisod.docx"]');
      await link.waitFor({ timeout: 60000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const files = zipEntries(await readFile(await download.path()));
      const names = files.map((f) => f.name);
      for (const part of ["[Content_Types].xml", "_rels/.rels", "word/document.xml"])
        expect(names.includes(part), `words-orisod.docx has no ${part} (files: ${names.join(", ")})`);
      const xml = files.find((f) => f.name === "word/document.xml").data.toString("utf-8");
      const found = ["Fixture alpha", "Fixture bravo"].map((s) => xml.indexOf(s));
      expect(found[0] >= 0 && found[1] > found[0], `word/document.xml doesn't have "Fixture alpha" then "Fixture bravo"`);
      return `words-orisod.docx: a valid Word file (${files.length} parts) whose document.xml has "Fixture alpha" and "Fixture bravo" in order`;
    },
  },
  {
    name: "heic2any (HEIC to JPG)",
    page: "/heic-to-jpg/",
    vendor: ["/assets/vendor/heic2any/0.0.4/heic2any.min.js"],
    // heic2any starts its decoder as a Web Worker from a blob: URL holding code inside
    // heic2any.min.js (libheif and libde265 included), so it fetches no file of its own.
    blobWorker: true,
    async run(page) {
      await page.setInputFiles("#fileInput", { name: "smoke.heic", mimeType: "image/heic", buffer: HEIC_FIXTURE });
      await page.locator("#convertBtn:not([disabled])").waitFor({ timeout: 30000 });
      await page.click("#convertBtn");
      const link = page.locator('#results a[download="smoke-orisod.jpg"]');
      await link.waitFor({ timeout: 60000 });
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const bytes = await readFile(await download.path());
      const size = jpegSize(bytes);
      expect(size, "smoke-orisod.jpg isn't a JPEG");
      expect(size.w === 64 && size.h === 48, `smoke-orisod.jpg is ${size.w}x${size.h}, not 64x48`);
      // libheif's decoded picture: the left half must come out black and the right half white.
      const halves = await page.evaluate(async (b64) => {
        const img = new Image();
        img.src = "data:image/jpeg;base64," + b64;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const ctx = c.getContext("2d");
        ctx.drawImage(img, 0, 0);
        const mean = (x, w) => { const d = ctx.getImageData(x, 0, w, c.height).data; let t = 0; for (let i = 0; i < d.length; i += 4) t += d[i] + d[i + 1] + d[i + 2]; return t / (d.length / 4) / 3; };
        return [mean(0, 28), mean(36, 28)];
      }, bytes.toString("base64"));
      expect(halves[0] < 40 && halves[1] > 215, `smoke-orisod.jpg halves average ${halves.map(Math.round).join(" and ")}, not black and white`);
      return `smoke-orisod.jpg: a 64x48 JPEG, left half black and right half white (averages ${halves.map(Math.round).join(" / ")}), decoded by heic2any's libheif`;
    },
  },
  {
    name: "Tesseract (OCR PDF)",
    page: "/ocr-pdf/",
    // Its worker, one of the three LSTM core builds (the browser's pick) and the page's language data.
    vendor: TESSERACT_VENDOR,
    vendorOneOf: TESSERACT_CORES,
    // Tesseract starts its worker from a blob: URL that importScripts() the vendored worker.min.js.
    blobWorker: true,
    async run(page, lang) {
      await ocrUpload(page, lang);
      return ocrRun(page, lang);
    },
  },
  {
    // The language data answers 404: the page must show its engine error, not stay on the loading text,
    // and pressing Run OCR again once the file is back must work.
    name: "OCR PDF language data 404",
    page: "/ocr-pdf/",
    broken: (lang) => ({ path: TESSERACT_VENDOR(lang)[2], mode: "404" }),
    vendor: TESSERACT_VENDOR,
    vendorOneOf: TESSERACT_CORES,
    blobWorker: true,
    async run(page, lang, ctl) {
      await ocrUpload(page, lang);
      await page.click("#ocrBtn");
      await ocrExpectEngineError(page, lang, 60000);
      ctl.repair();
      const done = await ocrRun(page, lang);
      expect(!(await page.textContent("#errorMsg")), "the engine error is still shown after a successful retry");
      return `engine error shown and announced (role="alert") after a 404 on the language data; retry: ${done}`;
    },
  },
  {
    // The language data never arrives: the engine error must appear once the page's timeout has passed
    // (not before), and a retry must work. The stalled request is answered late, after the timeout.
    name: "OCR PDF language data stalls",
    page: "/ocr-pdf/",
    broken: (lang) => ({ path: TESSERACT_VENDOR(lang)[2], mode: "stall" }),
    vendor: TESSERACT_VENDOR,
    vendorOneOf: TESSERACT_CORES,
    blobWorker: true,
    async run(page, lang, ctl) {
      await ocrUpload(page, lang);
      const timeout = await page.evaluate(() => ENGINE_TIMEOUT_MS);
      await page.click("#ocrBtn");
      await ctl.held;
      await page.clock.fastForward(timeout - 5000);
      await page.waitForTimeout(1000);
      const early = await page.evaluate(() => [document.getElementById("progressMsg").textContent, document.getElementById("errorMsg").textContent]);
      expect(early[0] === OCR_LOADING[lang] && !early[1], `5 seconds before the timeout the page says "${early[0]}" / "${early[1]}", not still loading`);
      await page.clock.fastForward(10000);
      await ocrExpectEngineError(page, lang, 10000);
      ctl.repair();
      const done = await ocrRun(page, lang);
      expect(!(await page.textContent("#errorMsg")), "the engine error is still shown after a successful retry");
      return `still loading 5 s before the ${timeout / 1000} s timeout, engine error shown after it; retry: ${done}`;
    },
  },
  {
    name: "libphonenumber-js (WhatsApp link generator, numbers)",
    page: WA,
    vendor: [LIBPHONE, QRJS],
    async run(page, lang) {
      const got = [];
      for (const [cc, input] of WA_NUMBERS) {
        await waCountry(page, cc);
        got.push((await waNumber(page, input)).href);
      }
      expectNumbers(got);
      // Argentina without the 9: a hint and a button, never a block.
      await waCountry(page, "AR");
      const plain = await waNumber(page, "11 2345 6789");
      expect(plain.href === "https://wa.me/541123456789", `an Argentine number without the 9 gave ${plain.href || "no link"}; the link must still be made`);
      const add = page.locator("#addNineBtn");
      expect((await add.textContent()) === WA_TEXT[lang].add9, `the button says "${await add.textContent()}"`);
      await add.click();
      const nine = await page.getAttribute("#openLink", "href");
      expect(nine === "https://wa.me/5491123456789", `"${WA_TEXT[lang].add9}" gave ${nine}`);
      expect(!(await page.locator("#addNineBtn").count()), "the add-the-9 hint is still shown after adding the 9");
      // Mexico's old 1 after +52: dropped, with a note.
      await waCountry(page, "MX");
      const mx = await waNumber(page, "+52 1 55 1234 5678");
      expect(mx.status.includes(WA_TEXT[lang].mx1), `no note about the dropped 1: "${mx.status}"`);
      return `${WA_NUMBERS.length} numbers give the right wa.me links (Argentina 0/15/9, Mexico's 1 dropped with a note, Brazil, UK, 00 and 011 as +, US); ` +
        `"${WA_TEXT[lang].add9}" turns wa.me/541123456789 into wa.me/5491123456789; ` +
        mustFail("a wrong digit", () => expectNumbers(got.map((h, i) => (i === 3 ? h.replace(/8$/, "9") : h)))) + "; " +
        mustFail("011 under Argentina read as international", () => expectNumbers(got.map((h, i) => (i === 0 ? "https://wa.me/11523456789" : h))));
    },
  },
  {
    name: "WhatsApp link generator (message, preview, actions)",
    page: WA,
    vendor: [LIBPHONE, QRJS],
    async run(page, lang) {
      const t = WA_TEXT[lang];
      const empty = await waState(page);
      expectNoLink(empty, t.reason);
      await waCountry(page, "GB");
      await waNumber(page, "07400 123456");
      await page.fill("#messageInput", WA_MESSAGE);
      const href = await page.getAttribute("#openLink", "href");
      expectEncoded(href, WA_MESSAGE);
      const attrs = await page.evaluate(() => { const a = document.getElementById("openLink"); return [a.target, a.rel, a.hidden]; });
      expect(attrs[0] === "_blank" && attrs[1] === "noopener noreferrer" && !attrs[2], `the open link is ${attrs.join(" / ")}`);
      const preview = await page.evaluate(() => {
        const b = document.getElementById("bubble");
        return { tags: [...b.querySelectorAll("*")].map((e) => e.tagName.toLowerCase() + (e.className ? "." + e.className : "")), text: b.textContent, xss: window.__xss };
      });
      expectPreview(preview);
      // Copy and share, with the browser's clipboard and share sheet replaced by recorders.
      await page.evaluate(() => {
        window.__copied = null; window.__shared = null;
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.__copied = text; } } });
        Object.defineProperty(navigator, "share", { configurable: true, value: async (data) => { window.__shared = data; } });
      });
      await page.click("#copyBtn");
      await page.waitForFunction(() => document.getElementById("copyStatus").textContent !== "", null, { timeout: 5000 });
      const copy = await page.evaluate(() => ({ copied: window.__copied, status: document.getElementById("copyStatus").textContent, live: document.getElementById("copyStatus").getAttribute("aria-live") }));
      expectCopied(copy, href, t.copied);
      await page.click("#shareBtn");
      const shared = await page.evaluate(() => window.__shared);
      expect(shared && shared.url === href, `Share was given ${JSON.stringify(shared)}`);
      // No-number mode: WhatsApp asks who to send the message to.
      await page.click(".mode button >> nth=1");
      await page.fill("#messageInput", "");
      const any = await waState(page);
      expect(any.phoneHidden && any.reason === t.reasonMessage && any.openHidden, `no-number mode without a message: ${JSON.stringify(any)}`);
      await page.fill("#messageInput", "Hi there");
      const anyHref = await page.getAttribute("#openLink", "href");
      expect(anyHref === "https://wa.me/?text=Hi%20there", `no-number mode gave ${anyHref}`);
      return `link ${href.slice(0, 48)}... decodes back exactly; preview has strong, em, s, code and monospace, typed <img> stays text; ` +
        `copied with "${copy.status}" announced; shared; no-number mode gives wa.me/?text=; ` +
        [mustFail("a live link with no number", () => expectNoLink({ ...empty, openHidden: false, href: "https://wa.me/" }, t.reason)),
          mustFail("encoded with escape()", () => expectEncoded("https://wa.me/447400123456?text=" + escape(WA_MESSAGE), WA_MESSAGE)),
          mustFail("an element made from typed text", () => expectPreview({ ...preview, tags: [...preview.tags, "img"] })),
          mustFail("no announcement", () => expectCopied({ ...copy, status: "" }, href, t.copied))].join("; ");
    },
  },
  {
    name: "qrcodejs (WhatsApp link generator, QR code)",
    page: WA,
    vendor: [LIBPHONE, QRJS],
    async run(page, lang) {
      await waCountry(page, "GB");
      await waNumber(page, "07400 123456");
      await page.fill("#messageInput", "Hello");
      const short = await qrDownload(page);
      expectQrPng(short, lang);
      // The longest link qrcodejs can encode at level M still works; one character more is refused with a reason.
      const base = "https://wa.me/447400123456?text=";
      const fill = "a".repeat(WA_QR_MAX - base.length);
      await page.fill("#messageInput", fill);
      expect((await page.inputValue("#linkOutput")).length === WA_QR_MAX, "the test link isn't exactly at the limit");
      expectQrPng(await qrDownload(page), lang);
      await page.fill("#messageInput", fill + "a");
      const over = await page.evaluate(() => ({ disabled: document.getElementById("qrBtn").disabled, note: document.getElementById("qrNote").textContent }));
      expectQrBlocked(over, lang);
      const libFails = await page.evaluate((text) => {
        try { new QRCode(document.createElement("div"), { text, width: 64, height: 64, correctLevel: QRCode.CorrectLevel.M }); return false; } catch (e) { return true; }
      }, base + fill + "a");
      expect(libFails, `qrcodejs encodes ${WA_QR_MAX + 1} characters, so the limit in the page is out of date`);
      return `592x592 PNG ${short.name} with a quiet zone (${Math.round(short.dark * 100)}% dark); a ${WA_QR_MAX}-character link still works, ` +
        `${WA_QR_MAX + 1} is refused with "${over.note}" (qrcodejs itself fails there); ` +
        mustFail("an over-limit link offered as a QR code", () => expectQrBlocked({ ...over, disabled: false }, lang));
    },
  },
  {
    name: "WhatsApp link generator (QR code: generate, then download)",
    page: WA,
    vendor: [LIBPHONE, QRJS],
    async run(page, lang) {
      const t = WA_QR_TEXT[lang];
      const downloads = [];
      page.on("download", (d) => downloads.push(d));
      const read = () => page.evaluate(() => {
        const $ = (id) => document.getElementById(id);
        const shown = (el) => !!el && !el.closest("[hidden]") && el.getClientRects().length > 0;
        return { img: !!document.querySelector("#qrPreview img"), imgShown: shown(document.querySelector("#qrPreview img")),
          download: shown($("qrDownload")), status: $("qrStatus").textContent, live: $("qrStatus").getAttribute("aria-live"),
          genText: $("qrBtn").textContent.trim(), genLabel: $("qrBtn").getAttribute("aria-label"), genDisabled: $("qrBtn").disabled,
          focus: document.activeElement?.id || "" };
      });
      const expectEmpty = (s, when) => expect(!s.img && !s.download && !s.status, `${when}: QR ${s.img}, Download shown ${s.download}, status "${s.status}"`);
      // Before Generate: no QR code and no Download button, also once there's a link.
      expectEmpty(await read(), "on load");
      await waCountry(page, "GB");
      await waNumber(page, "07400 123456");
      await page.fill("#messageInput", "Hello");
      const ready = await read();
      expectEmpty(ready, "with a link, before Generate");
      expect(ready.genText === t.gen && ready.genLabel === null && !ready.genDisabled, `the generate button reads "${ready.genText}" (aria-label ${ready.genLabel}, disabled ${ready.genDisabled})`);
      expect(await page.getByRole("button", { name: t.gen, exact: true }).count() === 1, `no button is named "${t.gen}"`);
      // Keyboard: Enter on Generate shows the QR code, announces it, keeps focus there and downloads nothing; Tab reaches Download.
      await page.focus("#qrBtn");
      await page.keyboard.press("Enter");
      await page.locator("#qrDownload").waitFor({ state: "visible", timeout: 10000 });
      await page.waitForTimeout(600);
      const shown = await read();
      const expectShown = (s) => {
        expect(s.imgShown && s.download, `after Generate: QR shown ${s.imgShown}, Download shown ${s.download}`);
        expect(s.status === t.done && s.live === "polite", `after Generate the live region says "${s.status}" (aria-live ${s.live}), not "${t.done}"`);
        expect(s.focus === "qrBtn", `focus moved to "${s.focus}" when the QR code appeared`);
      };
      expectShown(shown);
      expect(downloads.length === 0, `Generate downloaded ${downloads.length} file(s)`);
      const dlName = await page.textContent("#qrDownload");
      expect(dlName.trim() === t.dl, `the download button reads "${dlName.trim()}"`);
      await page.keyboard.press("Tab");
      const tabbed = await page.evaluate(() => document.activeElement?.id);
      expect(tabbed === "qrDownload", `Tab after Generate went to "${tabbed}", not the download button`);
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 10000 }), page.keyboard.press("Enter")]);
      const bytes = await readFile(await download.path());
      const shownPng = await page.evaluate(() => document.querySelector("#qrPreview img").src);
      const samePng = bytes.equals(Buffer.from(shownPng.split(",")[1], "base64"));
      expect(download.suggestedFilename() === WA_TEXT[lang].qrFile && samePng, `Download saved ${download.suggestedFilename()} (${bytes.length} bytes, the shown image: ${samePng})`);
      const size = pngSize(bytes);
      expect(size[0] === 592 && size[1] === 592, `the QR PNG is ${size.join("x")}`);
      // Any change to the form clears the QR code and hides Download: message, number, country and send-to mode.
      const edits = [["message", () => page.fill("#messageInput", "Hello again")], ["number", () => waNumber(page, "07400 123457")],
        ["country", () => waCountry(page, "IE")], ["send-to mode", () => page.click(".mode button >> nth=1")]];
      for (const [what, change] of edits) {
        await page.click("#qrBtn");
        await page.locator("#qrDownload").waitFor({ state: "visible", timeout: 10000 });
        await change();
        await page.waitForTimeout(100);
        expectEmpty(await read(), `after changing the ${what}`);
      }
      // Too long for a QR code: Generate stays disabled with the length message and no Download button.
      await page.click(".mode button >> nth=0");
      await waCountry(page, "GB");
      await waNumber(page, "07400 123456");
      await page.fill("#messageInput", "a".repeat(WA_QR_MAX + 1 - "https://wa.me/447400123456?text=".length));
      const over = await page.evaluate(() => ({ disabled: document.getElementById("qrBtn").disabled, note: document.getElementById("qrNote").textContent }));
      expectQrBlocked(over, lang);
      expectEmpty(await read(), "with a link too long for a QR code");
      // Both themes at 1280 and 390 px: the QR code and its button inside the frame, 48 px, readable, no sideways scroll.
      await page.fill("#messageInput", "Hello");
      const layouts = [];
      for (const width of [1280, 390]) for (const theme of ["dark", "light"]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((th) => th === "light" ? document.documentElement.setAttribute("data-theme", "light") : document.documentElement.removeAttribute("data-theme"), theme);
        await page.click("#qrBtn");
        await page.locator("#qrDownload").waitFor({ state: "visible", timeout: 10000 });
        await page.waitForTimeout(500);
        await frameSettled(page);
        layouts.push(await page.evaluate(([w, th]) => {
          const box = (el) => el.getBoundingClientRect();
          const tool = box(document.querySelector(".o-frame-top")), img = box(document.querySelector("#qrPreview img")), btn = document.getElementById("qrDownload");
          const cs = getComputedStyle(btn), card = getComputedStyle(document.querySelector(".o-frame-top")).backgroundColor;
          return { at: `${w} px ${th}`, inside: img.left >= tool.left && img.right <= tool.right && box(btn).right <= tool.right, imgW: img.width, btnH: box(btn).height,
            overflow: document.documentElement.scrollWidth - window.innerWidth, text: cs.color, bg: cs.backgroundColor, card };
        }, [width, theme]));
      }
      const expectLayout = (l) => {
        const c = frameContrast(frameRgba(l.text), frameOver(frameRgba(l.bg), frameRgba(l.card)));
        expect(l.inside && l.overflow <= 0 && l.btnH === 48 && l.imgW === 200 && c >= 4.5, `${l.at}: ${JSON.stringify(l)}, button text ${c.toFixed(2)}:1`);
      };
      layouts.forEach(expectLayout);
      await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
      return `no QR code or Download button before Generate; Enter on "${t.gen}" shows the QR code, announces "${t.done}" politely, keeps focus and downloads nothing; ` +
        `Tab reaches "${t.dl}", which saves ${download.suggestedFilename()} (592x592, the image shown); changing the message, number, country or send-to mode clears both; ` +
        `a ${WA_QR_MAX + 1}-character link keeps Generate disabled ("${over.note}"); inside the frame at 1280 and 390 px in both themes; ` + [
        mustFail("a QR code before Generate", () => expectEmpty({ ...ready, img: true }, "test")),
        mustFail("focus lost when the QR code appears", () => expectShown({ ...shown, focus: "" })),
        mustFail("no announcement", () => expectShown({ ...shown, status: "" })),
        mustFail("Download left after an edit", () => expectEmpty({ ...ready, download: true }, "test")),
        mustFail("a button outside the frame at 390 px", () => expectLayout({ ...layouts[2], inside: false })),
      ].join("; ");
    },
  },
  {
    name: "circle-flags (WhatsApp link generator, country picker)",
    page: WA,
    vendor: [LIBPHONE, QRJS, FLAG("pe")],
    async run(page, lang) {
      await page.focus("#countryInput");
      await page.keyboard.press("ArrowDown");
      const opened = await page.evaluate(() => ({ expanded: document.getElementById("countryInput").getAttribute("aria-expanded"),
        active: document.getElementById("countryInput").getAttribute("aria-activedescendant"), shown: !document.getElementById("countryList").hidden }));
      expect(opened.expanded === "true" && opened.shown && opened.active, `ArrowDown didn't open the list: ${JSON.stringify(opened)}`);
      await page.keyboard.press("ArrowDown");
      const moved = await page.getAttribute("#countryInput", "aria-activedescendant");
      expect(moved && moved !== opened.active, "ArrowDown doesn't move the active option");
      await page.keyboard.press("Escape");
      expect((await page.getAttribute("#countryInput", "aria-expanded")) === "false", "Escape didn't close the list");
      const first = () => page.evaluate(() => { const li = [...document.querySelectorAll("#countryList li")].find((x) => !x.hidden); return li ? li.id : null; });
      // Accents and case are ignored ("peru" finds Perú), and a calling code finds its countries.
      await page.fill("#countryInput", "peru");
      const peru = await first();
      expectFirst(peru, "PE");
      await page.keyboard.press("Enter");
      const name = await regionName(page, "PE");
      expect((await page.inputValue("#countryInput")) === `${name} (+51)`, `picked "${await page.inputValue("#countryInput")}"`);
      await page.waitForFunction(() => { const f = document.getElementById("countryFlag"); return !f.hidden && f.complete && f.naturalWidth > 0; }, null, { timeout: 5000 });
      expect((await page.getAttribute("#countryFlag", "src")) === FLAG("pe") && (await page.getAttribute("#countryFlag", "alt")) === "", "the flag isn't the vendored pe.svg with an empty alt");
      await page.fill("#countryInput", "+44");
      expectFirst(await first(), "GB");
      await page.fill("#countryInput", "+1");
      const shared = await page.evaluate(() => [...document.querySelectorAll("#countryList li")].filter((x) => !x.hidden).map((x) => x.id));
      expect(shared.includes("country-US") && shared.includes("country-CA") && shared.includes("country-DO"), `+1 lists ${shared.length} countries, not the US, Canada and the Dominican Republic separately`);
      await page.fill("#countryInput", "zzzz");
      expect(await page.isVisible("#countryEmpty"), "no message when no country matches");
      await page.keyboard.press("Escape");
      expect((await page.inputValue("#countryInput")) === `${name} (+51)`, "Escape didn't restore the chosen country");
      return `ArrowDown opens and moves, Escape closes; "peru" finds ${name}, flag pe.svg loaded with an empty alt; +44 finds the UK; +1 lists ${shared.length} countries separately; ` +
        mustFail("an accented search that finds nothing", () => expectFirst(null, "PE"));
    },
  },
  {
    name: "WhatsApp link generator (remembered country, privacy)",
    page: WA,
    vendor: [LIBPHONE, QRJS],
    async run(page, lang, ctl) {
      const start = page.url();
      // The first browser language's region is the default (en-US, es-ES).
      const home = await regionName(page, lang === "es" ? "ES" : "US");
      const initial = await page.inputValue("#countryInput");
      expect(initial.startsWith(home + " (+"), `the default country is "${initial}", not ${home}`);
      await waCountry(page, "MX");
      expect((await page.evaluate(() => localStorage.getItem("orisod-wa-country"))) === "MX", "the chosen country wasn't saved as orisod-wa-country");
      await page.reload();
      const mexico = await regionName(page, "MX");
      const restored = await page.inputValue("#countryInput");
      const expectRestored = (value) => expect(value.startsWith(mexico + " (+"), `after a reload the country is "${value}", not ${mexico}`);
      expectRestored(restored);
      // A first browser language without a region: no country is guessed.
      await page.evaluate(() => localStorage.removeItem("orisod-wa-country"));
      await page.addInitScript(() => Object.defineProperty(navigator, "languages", { get: () => ["es"] }));
      await page.reload();
      expect((await page.inputValue("#countryInput")) === "", "a country was guessed from a language with no region");
      // This page's storage blocked (its own key throws): it still works and nothing breaks.
      await page.addInitScript(() => {
        const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
        Storage.prototype.getItem = function (k) { if (String(k).startsWith("orisod-wa")) throw new DOMException("blocked", "SecurityError"); return get.call(this, k); };
        Storage.prototype.setItem = function (k, v) { if (String(k).startsWith("orisod-wa")) throw new DOMException("blocked", "SecurityError"); return set.call(this, k, v); };
      });
      await page.reload();
      await waCountry(page, "GB");
      // A whole session with a number and a message: nothing that carries either leaves the page.
      await waNumber(page, "07400 123456");
      await page.fill("#messageInput", `${WA_SECRET.words.join(" ")} 🙌`);
      expect((await page.getAttribute("#openLink", "href")).includes(WA_SECRET.digits), "no link with storage blocked");
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => {} } });
        Object.defineProperty(navigator, "share", { configurable: true, value: async () => {} });
      });
      await page.click("#copyBtn");
      await page.click("#shareBtn");
      await qrDownload(page);
      await page.click(".mode button >> nth=1");
      await page.click(".mode button >> nth=0");
      await page.waitForTimeout(700);
      expectNothingSent(ctl.requests, page.url(), start);
      await page.evaluate(() => history.replaceState(null, "", location.pathname + "?text=Zanahoria"));
      const changed = page.url();
      return `default ${home} from the browser language, MX saved and restored, no guess for "es", works with storage blocked; ` +
        `${ctl.requests.length} requests, none with the number or the message, URL unchanged; ` +
        [mustFail("the saved country not restored", () => expectRestored(initial)),
          mustFail("history.replaceState adding ?text=", () => expectNothingSent(ctl.requests, changed, start)),
          mustFail("a request with the number", () => expectNothingSent([...ctl.requests, "https://orisod.goatcounter.com/count?p=/x&q=447400123456"], start, start))].join("; ");
    },
  },
  {
    name: "WhatsApp link generator (placeholders)",
    page: WA,
    vendor: [LIBPHONE, QRJS, WA_EXAMPLES],
    async run(page, lang) {
      const examples = JSON.parse(await readFile(`${REPO_ROOT}${WA_EXAMPLES}`, "utf-8"));
      expect((await page.getAttribute("#messageInput", "placeholder")) === WA_MSG_PLACEHOLDER[lang], "the message placeholder isn't the approved text");
      const labels = await waLabels(page);
      expectLabels(labels, lang);
      // Both themes: the placeholders stay readable against the field.
      await page.addStyleTag({ content: "*{transition:none !important}" });
      const contrast = {};
      for (const theme of ["dark", "light"]) {
        await page.evaluate((t) => (t === "light" ? document.documentElement.setAttribute("data-theme", "light") : document.documentElement.removeAttribute("data-theme")), theme);
        for (const id of ["phoneInput", "messageInput"]) expectContrast(contrast[theme + " " + id] = await waPlaceholderContrast(page, "#" + id), `${theme} ${id}`);
      }
      // Changing the country changes the example, in its own national format.
      await waPick(page, "US");
      await page.waitForFunction(() => document.getElementById("phoneInput").placeholder === "(201) 555-0123");
      await waPick(page, "GB");
      const gb = await waPlaceholder(page);
      expect(gb === "07400 123456", `the United Kingdom's placeholder is "${gb}"`);
      // A placeholder is not a value: Argentina and Mexico with an empty field give no link, note or hint.
      for (const code of ["AR", "MX"]) {
        await waPick(page, code);
        await waNumber(page, "");
        const s = await page.evaluate(() => ({ href: document.getElementById("openLink").getAttribute("href") || "", status: document.getElementById("phoneStatus").textContent,
          add9: document.querySelectorAll("#addNineBtn").length, value: document.getElementById("phoneInput").value }));
        expect(!s.href && !s.status && !s.add9 && !s.value, `${code} with only its placeholder gave a link, a note or a value: ${JSON.stringify(s)}`);
      }
      // Every country in the list: type its example as it is shown.
      const rows = await waEveryExample(page, examples);
      expectExamples(rows);
      const shared = rows.filter((r) => r.country && r.country !== r.code).map((r) => `${r.code} as ${r.country}`);
      // No country chosen (a first browser language with no region): no placeholder; the label stays.
      await page.addInitScript(() => Object.defineProperty(navigator, "languages", { get: () => ["es"] }));
      await page.evaluate(() => localStorage.removeItem("orisod-wa-country"));
      await page.reload();
      await page.waitForLoadState("networkidle");
      expect((await page.inputValue("#countryInput")) === "", "a country was chosen on load");
      const none = await waPlaceholder(page);
      expect(!none, `with no country the phone placeholder is "${none}"`);
      expectLabels(await waLabels(page), lang);
      const withData = rows.filter((r) => r.want).length;
      return `${withData} of ${rows.length} countries have an example and each typed as shown is valid and gives its wa.me link with no error ` +
        `(read back as the main country: ${shared.join(", ")}); the placeholder follows the country (US "(201) 555-0123", UK "07400 123456"), ` +
        `none with no country, labels kept, Argentina and Mexico ignore it; contrast ${Object.entries(contrast).map(([k, v]) => `${k} ${v.toFixed(1)}:1`).join(", ")}; ` +
        mustFail("a US-format example under another country", () => expectExamples(rows.map((r) => (r.code === "GB" ? { ...r, placeholder: "(201) 555-0123" } : r)))) + "; " +
        mustFail("an example that gives no link", () => expectExamples(rows.map((r) => (r.code === "DE" ? { ...r, href: "" } : r)))) + "; " +
        mustFail("an example read as another country", () => expectExamples(rows.map((r) => (r.code === "ES" ? { ...r, country: "PT" } : r)))) + "; " +
        mustFail("a missing label", () => expectLabels({ ...labels, phoneInput: "" }, lang)) + "; " +
        mustFail("a faint placeholder", () => expectContrast(3.2, "test"));
    },
  },
  {
    name: "WhatsApp link generator (placeholders, examples file missing)",
    page: WA,
    vendor: [LIBPHONE, QRJS],
    broken: () => ({ path: WA_EXAMPLES, mode: "404" }),
    async run(page) {
      await page.waitForLoadState("networkidle");
      await waPick(page, "US");
      const us = await waPlaceholder(page);
      expect(us === WA_US_FALLBACK, `without the examples the United States placeholder is "${us}", not "${WA_US_FALLBACK}"`);
      const s = await waNumber(page, us);
      expect(s.href === "https://wa.me/12025550123", `typing the fallback example gave ${s.href || "no link"}`);
      const others = [];
      for (const code of ["GB", "MX", "AR", "CA"]) {
        await waPick(page, code);
        others.push([code, (await waPlaceholder(page)) || ""]);
      }
      const expectNoneElsewhere = (o) => expect(o.every(([, p]) => !p), "a country other than the US has a placeholder without the examples: " + o.filter(([, p]) => p).map(([c, p]) => `${c} "${p}"`).join(", "));
      expectNoneElsewhere(others);
      return `the United States shows "${WA_US_FALLBACK}" (wa.me/12025550123 when typed), the UK, Mexico, Argentina and Canada (also +1) show none; ` +
        mustFail("a US example under Canada", () => expectNoneElsewhere([...others, ["CA", WA_US_FALLBACK]]));
    },
  },
  {
    // Orisod 2.0 pilot: assets/css/orisod.css is copied into this page's <style> (scripts/sync_styles.py), and the
    // page draws its text with Inter from assets/vendor through the --o-font-sans token.
    name: "WhatsApp link generator (shared tokens, Inter)",
    page: WA,
    vendor: [LIBPHONE, QRJS, INTER_LATIN],
    async run(page) {
      await page.evaluate(() => document.fonts.ready);
      const read = () => page.evaluate(() => {
        const css = (el) => getComputedStyle(el).fontFamily;
        const root = getComputedStyle(document.documentElement);
        // The same text drawn with the token and with Arial: equal widths mean Inter never drew anything.
        const probe = (family) => {
          const s = document.createElement("span");
          s.textContent = "Orisod WhatsApp link generator 0123456789";
          s.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font-size:32px;font-weight:700;font-family:${family}`;
          document.body.append(s);
          const w = s.getBoundingClientRect().width;
          s.remove();
          return w;
        };
        return {
          fonts: { body: css(document.body), h1: css(document.querySelector("h1")), textarea: css(document.querySelector("textarea")),
            button: css(document.querySelector("main button")) },
          loaded: [...document.fonts].some((f) => f.family.replace(/"/g, "") === "Inter" && f.status === "loaded"),
          width: { inter: probe("var(--o-font-sans)"), arial: probe("Arial") },
          tokens: { bg: root.getPropertyValue("--o-bg").trim(), link: root.getPropertyValue("--o-link").trim(),
            space: root.getPropertyValue("--o-space-5").trim(), fast: root.getPropertyValue("--o-duration-fast").trim(),
            slow: root.getPropertyValue("--o-duration-slow").trim(), base: root.getPropertyValue("--o-duration-base").trim(),
            ease: root.getPropertyValue("--o-ease").trim() },
          // The page's own variables are still its own (the tokens are additive for now).
          own: { bg: root.getPropertyValue("--bg").trim(), card: root.getPropertyValue("--card-bg").trim() },
        };
      });
      const dark = await read();
      await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
      const light = await read();
      await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
      await page.emulateMedia({ reducedMotion: "reduce" });
      const reduced = await read();
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const expectInter = (s) => {
        for (const [el, f] of Object.entries(s.fonts)) expect(/^"?Inter"?,/.test(f), `the ${el} font is ${f}, not Inter first`);
        expect(s.loaded, "no Inter font face finished loading");
        expect(Math.abs(s.width.inter - s.width.arial) > 4, `Inter and Arial draw the probe text at the same width (${s.width.inter} px), so Inter isn't drawing`);
      };
      const expectTokens = (d, l, r) => {
        expect(d.tokens.bg === "#0b0f1a" && d.tokens.link === "#7aa7ff", `dark tokens are ${JSON.stringify(d.tokens)}`);
        expect(l.tokens.bg === "#f5f7fb" && l.tokens.link === "#1d4ed8", `light tokens are ${JSON.stringify(l.tokens)}`);
        // Two durations only (owner, 2026-11-15): 150 ms for small changes, 300 ms for large ones, one curve; no third token.
        expect(d.tokens.space === "24px" && d.tokens.fast === "150ms" && d.tokens.slow === "300ms" && d.tokens.base === "" && d.tokens.ease === "cubic-bezier(.2,.8,.2,1)", `spacing and motion tokens are ${JSON.stringify(d.tokens)}`);
        expect(r.tokens.fast === "0ms" && r.tokens.slow === "0ms", `under reduced motion --o-duration-fast is ${r.tokens.fast} and --o-duration-slow ${r.tokens.slow}, not 0ms`);
        expect(d.own.bg === "#0b0f1a" && d.own.card === "#111827", `the page's own --bg/--card-bg changed to ${JSON.stringify(d.own)}`);
      };
      expectInter(dark);
      expectInter(light);
      expectTokens(dark, light, reduced);
      return `body, H1, message box and buttons draw with Inter (loaded from /assets/vendor, ${Math.round(dark.width.inter)} px against Arial's ${Math.round(dark.width.arial)} px for the probe); ` +
        `--o- tokens for dark, light and reduced motion, the page's own colour variables unchanged; ` +
        [mustFail("an Arial body", () => expectInter({ ...dark, fonts: { ...dark.fonts, body: "Arial, Helvetica, sans-serif" } })),
          mustFail("Inter never drawing", () => expectInter({ ...dark, width: { inter: 500, arial: 500 } })),
          mustFail("light theme left on dark tokens", () => expectTokens(dark, dark, reduced)),
          mustFail("motion not instant under reduced motion", () => expectTokens(dark, light, dark)),
          mustFail("a third duration token", () => expectTokens({ ...dark, tokens: { ...dark.tokens, base: "200ms" } }, light, reduced)),
          mustFail("the old 320 ms slow token", () => expectTokens({ ...dark, tokens: { ...dark.tokens, slow: "320ms" } }, light, reduced))].join("; ");
    },
  },
  {
    // Every page that hasn't adopted the shared stylesheet stays exactly as it was: no Inter request, no --o- tokens.
    name: "Pages without the shared stylesheet (no Inter, no tokens)",
    page: "/collage-maker/",
    vendor: [],
    async run(page, lang, ctl) {
      await page.waitForLoadState("networkidle");
      const s = await page.evaluate(() => ({ font: getComputedStyle(document.body).fontFamily,
        token: getComputedStyle(document.documentElement).getPropertyValue("--o-bg").trim() }));
      const expectUntouched = (s, requests) => {
        expect(!requests.some((u) => u.includes("/assets/vendor/inter/")), `Inter was requested: ${requests.filter((u) => u.includes("/inter/")).join(", ")}`);
        expect(/^Arial,/.test(s.font), `the body font is ${s.font}`);
        expect(!s.token, `--o-bg is set to ${s.token}`);
      };
      expectUntouched(s, ctl.requests);
      return `Arial as before, no Inter request, no --o- tokens; ` +
        mustFail("an Inter request", () => expectUntouched(s, [...ctl.requests, SITE + INTER_LATIN]));
    },
  },
  {
    // Orisod 2.0 generated menu (scripts/sync_nav.py): a tool page now has the homepage's category flyouts, as
    // static HTML from the /tools cards. On a desktop, hovering a category opens its panel to the left of the menu.
    name: "Site menu flyouts (hover on a tool page, desktop)",
    page: WA,
    vendor: [LIBPHONE, QRJS],
    async run(page) {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.click("#navMenuBtn");
      const state = () => page.evaluate(() => {
        const menu = document.getElementById("navMenu").getBoundingClientRect();
        return ["image", "pdf", "utility"].map((cat) => {
          const fly = document.getElementById("menuFlyout-" + cat), item = document.querySelector(`#navMenu a.menu-item[data-flyout="menuFlyout-${cat}"]`);
          const r = fly.getBoundingClientRect();
          return { cat, open: !fly.hidden && getComputedStyle(fly).display !== "none", expanded: item.getAttribute("aria-expanded"),
            links: fly.querySelectorAll("li a").length, leftOfMenu: r.right <= menu.left + 1, twoCol: fly.classList.contains("two-col") };
        });
      });
      await page.hover('#navMenu a.menu-item[data-flyout="menuFlyout-image"]');
      const image = await state();
      await page.hover('#navMenu a.menu-item[data-flyout="menuFlyout-pdf"]');
      await page.waitForTimeout(250); // switching waits 150 ms, so a diagonal move toward the open panel doesn't switch it
      const pdf = await state();
      const box = await page.locator("#menuFlyout-pdf li a").first().boundingBox();
      await page.mouse.move(box.x + 5, box.y + 5, { steps: 4 });
      await page.waitForTimeout(300);
      const inside = await state();
      await page.mouse.move(5, 880, { steps: 4 });
      await page.waitForTimeout(400); // closes 200 ms after the pointer leaves both
      const away = await state();
      const expectOnly = (s, cat, label) => {
        for (const f of s) {
          expect(f.open === (f.cat === cat), `${label}: the ${f.cat} flyout is ${f.open ? "open" : "closed"}`);
          expect(f.expanded === String(f.cat === cat), `${label}: the ${f.cat} link has aria-expanded=${f.expanded}`);
        }
        const o = s.find((f) => f.cat === cat);
        if (o) expect(o.links > 0 && o.leftOfMenu, `${label}: the ${cat} panel lists ${o.links} tools, left of the menu: ${o.leftOfMenu}`);
      };
      expectOnly(image, "image", "hovering Image tools");
      expectOnly(pdf, "pdf", "hovering PDF tools");
      expectOnly(inside, "pdf", "moving into the PDF panel");
      expectOnly(away, null, "moving away");
      return `hovering Image tools opens its panel (${image[0].links} tools, left of the menu${image[0].twoCol ? ", two columns" : ""}), PDF tools switches to its own, the panel stays open while the pointer is in it and closes after it leaves; ` +
        mustFail("a panel that didn't open", () => expectOnly(image.map((f) => ({ ...f, open: false })), "image", "test"));
    },
  },
  {
    // Below 600 px there are no panels: the categories stay plain links to /tools/#category.
    name: "Site menu flyouts (none on a phone)",
    page: WA,
    vendor: [LIBPHONE, QRJS],
    async run(page) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload({ waitUntil: "load" });
      await page.click("#navMenuBtn");
      await page.hover('#navMenu a.menu-item[data-flyout="menuFlyout-image"]');
      await page.focus('#navMenu a.menu-item[data-flyout="menuFlyout-pdf"]');
      await page.waitForTimeout(300);
      const s = await page.evaluate(() => ["image", "pdf", "utility"].map((cat) => {
        const fly = document.getElementById("menuFlyout-" + cat), item = document.querySelector(`#navMenu a.menu-item[data-flyout="menuFlyout-${cat}"]`);
        return { cat, visible: getComputedStyle(fly).display !== "none" && fly.getBoundingClientRect().width > 0,
          aria: item.hasAttribute("aria-expanded") || item.hasAttribute("aria-controls"), href: item.getAttribute("href") };
      }));
      const expectNone = (s) => {
        for (const f of s) {
          expect(!f.visible, `the ${f.cat} panel shows at 390 px`);
          expect(!f.aria, `the ${f.cat} link carries aria-expanded or aria-controls at 390 px`);
          expect(f.href.endsWith("/tools/#" + f.cat), `the ${f.cat} link goes to ${f.href}`);
        }
      };
      expectNone(s);
      return "at 390 px hovering or focusing a category opens no panel, the links have no aria-expanded/aria-controls and go to /tools/#category; " +
        mustFail("a panel showing on a phone", () => expectNone(s.map((f, i) => ({ ...f, visible: i === 1 }))));
    },
  },
  {
    // Keyboard: focusing a category opens its panel, Tab reaches its links, Escape closes the panel, then the menu.
    name: "Site menu flyouts (keyboard)",
    page: "/blog/what-is-exif-data/",
    vendor: [],
    async run(page) {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.focus("#navMenuBtn");
      await page.keyboard.press("Enter");
      const where = () => page.evaluate(() => {
        const a = document.activeElement, fly = a && a.closest(".menu-flyout");
        return { id: a && a.id, text: a ? a.textContent.trim() : "", flyout: a ? a.getAttribute("data-flyout") : null, inFlyout: fly ? fly.id : null,
          open: [...document.querySelectorAll(".menu-flyout")].filter((f) => !f.hidden).map((f) => f.id), menuOpen: !document.getElementById("navMenu").hidden };
      });
      const steps = [["opened", await where()]];
      for (const key of ["Tab", "Tab", "Escape", "Escape"]) {
        await page.keyboard.press(key);
        await page.waitForTimeout(50);
        steps.push([key, await where()]);
      }
      const expectSteps = (st) => {
        const [opened, toImage, intoPanel, esc1, esc2] = st.map((x) => x[1]);
        expect(opened.menuOpen && !opened.flyout && !opened.open.length, `opening the menu: ${JSON.stringify(opened)}`);
        expect(toImage.flyout === "menuFlyout-image" && toImage.open.join() === "menuFlyout-image", `Tab to Image tools: ${JSON.stringify(toImage)}`);
        expect(intoPanel.inFlyout === "menuFlyout-image" && intoPanel.text, `Tab into the panel: ${JSON.stringify(intoPanel)}`);
        expect(esc1.flyout === "menuFlyout-image" && !esc1.open.length && esc1.menuOpen, `first Escape: ${JSON.stringify(esc1)}`);
        expect(esc2.id === "navMenuBtn" && !esc2.menuOpen, `second Escape: ${JSON.stringify(esc2)}`);
      };
      expectSteps(steps);
      return `on a blog post, Tab from All tools opens the Image tools panel, the next Tab reaches its first link (${steps[2][1].text}), Escape closes the panel back to its category and a second Escape closes the menu; ` +
        mustFail("Tab skipping the panel", () => expectSteps(steps.map(([k, s], i) => [k, i === 2 ? { ...s, inFlyout: null } : s])));
    },
  },
  {
    // One source: the menu (links and flyout lists) of a page of every kind equals the homepage's, and the lists
    // equal the /tools cards in page order.
    name: "Site menu matches the homepage menu (every kind of page)",
    page: "/",
    vendor: [],
    async run(page, lang) {
      const pre = lang === "es" ? "/es" : "";
      const read = () => page.evaluate(() => ({
        items: [...document.querySelectorAll("#navMenu > a.menu-item")].map((a) => [a.getAttribute("href"), a.textContent.trim(), a.getAttribute("data-flyout")]),
        flyouts: [...document.querySelectorAll("#navMenu .menu-flyout")].map((f) => ({ id: f.id, label: f.getAttribute("aria-label"),
          items: [...f.querySelectorAll("li a")].map((a) => [a.getAttribute("href"), a.textContent]) })),
      }));
      const home = await read();
      const others = [];
      for (const p of ["/whatsapp-link-generator/", "/blog/send-whatsapp-without-saving-contact/", "/blog/what-is-exif-data/",
        "/compress-image/", "/json-formatter/", "/blog/format-json/", "/blog/", "/about/", "/privacy/", "/support/", "/tools/"]) {
        await page.goto(SITE + pre + p, { waitUntil: "load" });
        others.push([pre + p, await read()]);
      }
      const cards = await page.evaluate(() => ["image", "pdf", "utility"].map((cat) =>
        [...document.querySelectorAll(`#${cat} a.tool-card`)].map((a) => [a.getAttribute("href"), a.querySelector(".tool-card-title").textContent])));
      const expectSame = (home, others, cards) => {
        expect(home.flyouts.length === 3 && home.flyouts.every((f) => f.items.length), `the homepage has ${home.flyouts.length} flyouts`);
        for (const [p, m] of others) expect(JSON.stringify(m) === JSON.stringify(home), `${p}'s menu differs from the homepage's`);
        home.flyouts.forEach((f, i) => expect(JSON.stringify(f.items) === JSON.stringify(cards[i]), `the ${f.id} list isn't the /tools cards in order`));
      };
      expectSame(home, others, cards);
      return `the menu links and the ${home.flyouts.map((f) => `${f.label} (${f.items.length})`).join(", ")} flyouts are the same on the homepage and ${others.length} other pages (tool pages, guides and posts, /tools, the blog index, About, Privacy, Support), and equal the /tools cards in order; ` +
        [mustFail("a page with a stale list", () => expectSame(home, [...others, ["x", { ...home, flyouts: home.flyouts.slice(0, 2) }]], cards)),
          mustFail("a list out of /tools order", () => expectSame(home, others, cards.map((c) => [...c].reverse())))].join("; ");
    },
  },
  {
    // Orisod 2.0 step 3: Lucide icons in the nav and the theme button's moon and sun (themeToggleCheck).
    name: "Site menu icons and theme button (Lucide)",
    page: "/collage-maker/",
    vendor: [],
    run: (page, lang) => themeToggleCheck(page, lang, { noJs: true }),
  },
  {
    name: "Site menu icons and theme button on the 404 page (Lucide)",
    page: "/ci-smoke-missing-page/",
    missing: true, // the page itself answers 404, like GitHub Pages; the browser's 404 line for it is expected
    vendor: [],
    run: (page, lang) => themeToggleCheck(page, lang),
  },
  {
    // The 404 page (one English file, translated in place on /es/ URLs) has the same flyouts as every other page:
    // the English lists in the menu and the Spanish ones in an inert <template>, which its script swaps in on /es/
    // URLs, so only the page's language is ever in the document. Desktop hover and keyboard open them; a phone gets none.
    name: "Site menu on the 404 page (flyouts in the page's language)",
    page: "/ci-smoke-missing-page/",
    missing: true, // the page itself answers 404, like GitHub Pages; the browser's 404 line for it is expected
    vendor: [],
    async run(page, lang) {
      const pre = lang === "es" ? "/es" : "";
      const t = lang === "es" ? { label: "Menú del sitio", image: "Herramientas de imagen", pdf: "Herramientas de PDF" }
        : { label: "Site menu", image: "Image tools", pdf: "PDF tools" };
      const read = () => page.evaluate(() => {
        const menu = document.getElementById("navMenu"), mr = menu.getBoundingClientRect();
        return {
          menuLabel: menu.getAttribute("aria-label"),
          items: [...document.querySelectorAll("#navMenu > a.menu-item")].map((a) => [a.getAttribute("href"), a.textContent.trim(), a.getAttribute("data-flyout")]),
          // every flyout in the document (a <template>'s content isn't): exactly the three, once each
          all: [...document.querySelectorAll(".menu-flyout")].map((f) => f.id),
          flyouts: [...document.querySelectorAll("#navMenu .menu-flyout")].map((f) => ({ id: f.id, label: f.getAttribute("aria-label"),
            items: [...f.querySelectorAll("li a")].map((a) => [a.getAttribute("href"), a.textContent]) })),
          open: [...document.querySelectorAll(".menu-flyout")].filter((f) => !f.hidden && getComputedStyle(f).display !== "none")
            .map((f) => ({ id: f.id, leftOfMenu: f.getBoundingClientRect().right <= mr.left + 1, width: f.getBoundingClientRect().width })),
          expanded: [...document.querySelectorAll("#navMenu a.menu-item[data-flyout]")].map((a) => a.getAttribute("aria-expanded")),
          controls: [...document.querySelectorAll("#navMenu a.menu-item[data-flyout]")].filter((a) => a.hasAttribute("aria-controls")).length,
        };
      });
      const where = () => page.evaluate(() => {
        const a = document.activeElement, fly = a && a.closest(".menu-flyout");
        return { id: a && a.id, text: a ? a.textContent.trim() : "", href: a ? a.getAttribute("href") : null, flyout: a ? a.getAttribute("data-flyout") : null,
          inFlyout: fly ? fly.id : null, open: [...document.querySelectorAll(".menu-flyout")].filter((f) => !f.hidden).map((f) => f.id),
          menuOpen: !document.getElementById("navMenu").hidden };
      });

      // Desktop, mouse: hover Image tools, then PDF tools.
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.click("#navMenuBtn");
      const closed = await read();
      await page.hover('#navMenu a.menu-item[data-flyout="menuFlyout-image"]');
      const image = await read();
      await page.hover('#navMenu a.menu-item[data-flyout="menuFlyout-pdf"]');
      await page.waitForTimeout(250);
      const pdf = await read();

      // Desktop, keyboard: the same steps as on a blog post (the pointer out of the way, so it opens nothing).
      await page.mouse.move(5, 880);
      await page.reload({ waitUntil: "load" });
      await page.focus("#navMenuBtn");
      await page.keyboard.press("Enter");
      const steps = [await where()];
      for (const key of ["Tab", "Tab", "Escape", "Escape"]) {
        await page.keyboard.press(key);
        await page.waitForTimeout(50);
        steps.push(await where());
      }

      // Phone: no panels.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload({ waitUntil: "load" });
      await page.click("#navMenuBtn");
      await page.hover('#navMenu a.menu-item[data-flyout="menuFlyout-image"]');
      await page.focus('#navMenu a.menu-item[data-flyout="menuFlyout-pdf"]');
      await page.waitForTimeout(300);
      const phone = await read();

      // The same menu as the homepage of the page's language.
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(SITE + pre + "/", { waitUntil: "load" });
      const home = await page.evaluate(() => ({
        items: [...document.querySelectorAll("#navMenu > a.menu-item")].map((a) => [a.getAttribute("href"), a.textContent.trim(), a.getAttribute("data-flyout")]),
        flyouts: [...document.querySelectorAll("#navMenu .menu-flyout")].map((f) => ({ id: f.id, label: f.getAttribute("aria-label"),
          items: [...f.querySelectorAll("li a")].map((a) => [a.getAttribute("href"), a.textContent]) })),
      }));

      const ids = ["menuFlyout-image", "menuFlyout-pdf", "menuFlyout-utility"];
      const expectAll = (s) => {
        const { closed, image, pdf, steps, phone, home } = s;
        expect(closed.menuLabel === t.label, `the 404 menu isn't in the page's language: ${closed.menuLabel}`);
        expect(JSON.stringify(closed.all) === JSON.stringify(ids), `the document holds these flyouts: ${JSON.stringify(closed.all)}`);
        expect(closed.flyouts.length === 3 && closed.flyouts.every((f) => f.items.length), `the 404 menu has ${closed.flyouts.length} flyouts`);
        for (const f of closed.flyouts)
          for (const [h] of f.items)
            expect(lang === "es" ? h.startsWith("/es/") : !h.startsWith("/es/"), `the ${f.id} list links to ${h} on a ${lang === "es" ? "Spanish" : "English"} address`);
        expect(JSON.stringify({ items: closed.items, flyouts: closed.flyouts }) === JSON.stringify(home),
          `the 404 menu differs from the ${pre}/ homepage's (links and flyout lists)`);
        expect(!closed.open.length, `a flyout is open before any hover: ${JSON.stringify(closed.open)}`);
        expect(image.open.length === 1 && image.open[0].id === "menuFlyout-image" && image.open[0].leftOfMenu, `hovering ${t.image}: ${JSON.stringify(image.open)}`);
        expect(image.expanded.join() === "true,false,false", `hovering ${t.image}: aria-expanded ${image.expanded.join()}`);
        expect(pdf.open.length === 1 && pdf.open[0].id === "menuFlyout-pdf", `hovering ${t.pdf}: ${JSON.stringify(pdf.open)}`);
        const [opened, toImage, intoPanel, esc1, esc2] = steps;
        expect(opened.menuOpen && !opened.flyout && !opened.open.length, `opening the menu: ${JSON.stringify(opened)}`);
        expect(toImage.flyout === "menuFlyout-image" && toImage.open.join() === "menuFlyout-image", `Tab to ${t.image}: ${JSON.stringify(toImage)}`);
        expect(intoPanel.inFlyout === "menuFlyout-image" && intoPanel.text && intoPanel.href.startsWith(pre + "/"), `Tab into the panel: ${JSON.stringify(intoPanel)}`);
        expect(esc1.flyout === "menuFlyout-image" && !esc1.open.length && esc1.menuOpen, `first Escape: ${JSON.stringify(esc1)}`);
        expect(esc2.id === "navMenuBtn" && !esc2.menuOpen, `second Escape: ${JSON.stringify(esc2)}`);
        expect(!phone.open.length && !phone.controls && phone.expanded.every((x) => x === null), `at 390 px: ${JSON.stringify({ open: phone.open, controls: phone.controls, expanded: phone.expanded })}`);
      };
      const s = { closed, image, pdf, steps, phone, home };
      expectAll(s);
      const other = (f) => ({ ...f, items: f.items.map(([h, n]) => [lang === "es" ? h.slice(3) : "/es" + h, n]) });
      return `on ${pre}/ci-smoke-missing-page/ the menu equals the ${pre}/ homepage's (${closed.flyouts.map((f) => `${f.label} ${f.items.length}`).join(", ")}), only the ${lang === "es" ? "Spanish" : "English"} lists are in the document; ` +
        `at 1280 px hover opens ${t.image} then ${t.pdf}, Tab reaches ${steps[2].text} in the panel and Escape twice closes it and the menu; at 390 px no panel; ` +
        [mustFail("the other language's lists", () => expectAll({ ...s, closed: { ...closed, flyouts: closed.flyouts.map(other) } })),
          mustFail("both languages in the document", () => expectAll({ ...s, closed: { ...closed, all: [...ids, ...ids] } })),
          mustFail("a panel that didn't open", () => expectAll({ ...s, image: { ...image, open: [] } })),
          mustFail("Tab skipping the panel", () => expectAll({ ...s, steps: steps.map((x, i) => (i === 2 ? { ...x, inFlyout: null } : x)) })),
          mustFail("a panel on a phone", () => expectAll({ ...s, phone: { ...phone, open: [{ id: "menuFlyout-pdf" }] } }))].join("; ");
    },
  },
  {
    name: "WhatsApp link generator (minimal layout, collapsed block)",
    page: WA,
    vendor: [LIBPHONE, QRJS],
    async run(page, lang) {
      const structure = await page.evaluate(WA_STRUCTURE);
      expectStructure(structure);
      // The operational notes live in the collapsed block (6 sections, FAQ last), not in the tool; the QR note shows only with a link.
      const notes = await page.evaluate(() => {
        const d = document.querySelector("details.more"), tool = document.querySelector(".tool");
        const ids = ["countryHint", "phoneHint", "fmtHelp", "messageHint", "emojiHelp", "emojiLengthNote"];
        return { moved: ids.filter((id) => d.contains(document.getElementById(id)) && !tool.contains(document.getElementById(id))).length,
          sections: d.querySelectorAll(".seo-content > h2").length, faqLast: d.querySelector(".seo-content > h2:last-of-type").nextElementSibling?.className === "faq-item",
          facts: tool.querySelectorAll("ul:not(.combo-list)").length, qrHidden: document.getElementById("qrNote").hidden };
      });
      expectNotes(notes);
      const summary = page.locator("details.more > summary");
      const closed = await page.evaluate(() => {
        const d = document.querySelector("details.more"), s = d.querySelector("summary");
        return { open: d.open, text: d.textContent, label: s.textContent.trim(), height: s.getBoundingClientRect().height,
          interactive: s.querySelectorAll("a, button, input, select, textarea, [tabindex]").length, arrow: getComputedStyle(s, "::before").transform };
      });
      expect(!closed.open, "the collapsed block is open on load");
      expect(closed.label === WA_TEXT[lang].summary && closed.height >= 44 && !closed.interactive, `summary "${closed.label}", ${closed.height}px, ${closed.interactive} controls inside`);
      const faq = await page.evaluate(WA_FAQ);
      expect(faq.visible.every(([q, a]) => closed.text.includes(q) && closed.text.includes(a)), "the FAQ text isn't in the page while the block is closed");
      expectFaq(faq);
      await summary.focus();
      await page.keyboard.press("Enter");
      const afterEnter = await page.evaluate(() => ({ open: document.querySelector("details.more").open, arrow: getComputedStyle(document.querySelector("details.more > summary"), "::before").transform }));
      expect(afterEnter.open, "Enter on the summary didn't open the block");
      // The arrow turns with a 300 ms transition: read it once that's over.
      await page.waitForTimeout(400);
      afterEnter.arrow = await page.evaluate(() => getComputedStyle(document.querySelector("details.more > summary"), "::before").transform);
      expectIndicator(closed.arrow, afterEnter.arrow);
      await page.keyboard.press("Space");
      expect(!(await page.evaluate(() => document.querySelector("details.more").open)), "Space on the summary didn't close the block");
      const ring = await page.evaluate(() => getComputedStyle(document.querySelector("details.more > summary")).outlineStyle);
      expect(ring === "solid", `the focused summary has no visible focus ring (outline ${ring})`);
      // 200% zoom at 320 CSS px: no sideways scrolling, also with the form filled, the list and the block open.
      await page.setViewportSize({ width: 320, height: 640 });
      const widths = [["empty", await waOverflow(page)]];
      await waCountry(page, "AR");
      await waNumber(page, "11 2345 6789");
      const qrShown = await page.evaluate(() => { const n = document.getElementById("qrNote"); return !n.hidden && n.getClientRects().length > 0 && n.textContent.length > 0; });
      expect(qrShown, "the QR note isn't shown once there's a link");
      await page.fill("#messageInput", "https://example.org/" + "x".repeat(300) + "\n*bold* " + "y".repeat(200));
      widths.push(["filled", await waOverflow(page)]);
      await page.click("#qrBtn");
      widths.push(["QR shown", await waOverflow(page)]);
      await page.focus("#countryInput");
      await page.keyboard.press("ArrowDown");
      widths.push(["country list open", await waOverflow(page)]);
      await page.keyboard.press("Escape");
      await summary.click();
      widths.push(["block open", await waOverflow(page)]);
      for (const [when, px] of widths) expectNoOverflow(px, when);
      // Negatives on the live page: the block moved after the footer, a 400px element at 320px.
      await page.evaluate(() => document.querySelector("footer.o-footer").after(document.querySelector("details.more")));
      const moved = await page.evaluate(WA_STRUCTURE);
      await page.evaluate(() => { const d = document.createElement("div"); d.style.width = "400px"; d.style.height = "1px"; document.querySelector(".tool").append(d); });
      const wide = await waOverflow(page);
      // Why waOverflow waits for the frame: held mid-resize (o-resizing, overflow hidden), the same probe reads as no overflow.
      const clipped = await page.evaluate(() => {
        const f = document.querySelector(".o-frame-top"), read = () => document.documentElement.scrollWidth - document.documentElement.clientWidth;
        f.classList.add("o-resizing");
        const px = read();
        f.classList.remove("o-resizing");
        return { px, after: read() };
      });
      expect(wide > 0 && clipped.px <= 0 && clipped.after === wide,
        `the 400px element reads ${wide}px settled, ${clipped.px}px with the frame mid-resize and ${clipped.after}px after: the settle wait is no longer what makes this check work`);
      // Without JavaScript the block is still there, closed, and opens with a click.
      const noJs = await page.context().browser().newContext({ javaScriptEnabled: false });
      await noJs.route("**/*", async (route) => {
        const url = route.request().url();
        return url.startsWith(SITE + "/") ? route.fulfill(await localFile(url)) : route.abort();
      });
      const plain = await noJs.newPage();
      await plain.goto(SITE + (lang === "es" ? "/es" : "") + WA, { waitUntil: "load" });
      const wasOpen = await plain.evaluate(() => document.querySelector("details.more").open);
      await plain.click("details.more > summary");
      const nowOpen = await plain.evaluate(() => ({ open: document.querySelector("details.more").open, faq: document.querySelectorAll("details.more .faq-item").length }));
      await noJs.close();
      expect(!wasOpen && nowOpen.open && nowOpen.faq === 4, `without JavaScript the block was open ${wasOpen}, opened ${nowOpen.open}, ${nowOpen.faq} FAQ items`);
      return `footer last; How it works with 3 steps and the guide link under them, 4 Related tools tiles, one block with its summary first; ` +
        `the field notes in the block's 6 sections, the QR note only once there's a link; closed on load with its text in the page; "${closed.label}" ${Math.round(closed.height)}px; ` +
        `Enter opens, Space closes, the arrow turns, focus ring shown; FAQ equals the FAQPage JSON-LD; no sideways scroll at 320 px (${widths.map((w) => w[0]).join(", ")}), ` +
        `each read once the frame has settled (a 400px element reads ${wide}px then, ${clipped.px}px mid-resize); works without JavaScript; ` +
        [mustFail("the block moved after the footer", () => expectStructure(moved)),
          mustFail("a fourth step", () => expectStructure({ ...structure, steps: 4 })),
          mustFail("the guide link inside the block", () => expectStructure({ ...structure, guideInDetails: true })),
          mustFail("three Related tools tiles", () => expectStructure({ ...structure, cards: 3 })),
          mustFail("a summary with role=button", () => expectStructure({ ...structure, summaryRole: "button" })),
          mustFail("a hint left in the tool", () => expectNotes({ ...notes, moved: 5 })),
          mustFail("the QR note shown with no link", () => expectNotes({ ...notes, qrHidden: false })),
          mustFail("a FAQ answer that differs from the JSON-LD", () => expectFaq({ ...faq, jsonld: faq.jsonld.map((x, i) => (i === 2 ? [x[0], x[1] + " Extra."] : x)) })),
          mustFail("an indicator that doesn't change", () => expectIndicator(closed.arrow, closed.arrow)),
          mustFail("a 400px element at 320 px", () => expectNoOverflow(wide, "with a 400px element"))].join("; ");
    },
  },
  {
    name: "WhatsApp link generator (share this tool)",
    page: WA,
    vendor: [LIBPHONE, QRJS],
    async run(page, lang, ctl) {
      const t = WA_SHARE[lang], prefix = lang === "es" ? "/es" : "";
      // Opened with a query string and a fragment: neither may reach a share link.
      await page.goto(SITE + prefix + WA + "?x=1#y");
      await page.waitForLoadState("networkidle");
      const atLoad = waOutside(ctl.requests);
      const structure = await page.evaluate(WA_STRUCTURE);
      expectStructure(structure);
      const closed = await waShareState(page);
      expect(!closed.open && closed.menuShown && !closed.nativeShown, `on a desktop the share list is open ${closed.open}, shown ${closed.menuShown}, native button ${closed.nativeShown}`);
      expectShareControl(closed, lang);
      expectShareList(closed, lang);
      expect(closed.live === "polite" && closed.status === "", `the share status line is aria-live ${closed.live} with "${closed.status}" on load`);
      // Enter opens, Space closes; the icon changes (a cross while open).
      const icon = () => page.evaluate(() => [...document.querySelectorAll("#shareMenu > summary svg")].map((x) => getComputedStyle(x).display).join(" "));
      const closedIcon = await icon();
      await page.focus("#shareMenu > summary");
      await page.keyboard.press("Enter");
      const openIcon = await icon();
      expect((await waShareState(page)).open, "Enter on the share summary didn't open it");
      expectIndicator(closedIcon, openIcon);
      await page.keyboard.press("Space");
      expect(!(await waShareState(page)).open, "Space on the share summary didn't close it");
      await page.keyboard.press("Enter");
      const opened = await waShareState(page);
      expectShareLinks(opened, lang);
      expectShareRows(opened, await waOverflow(page), [8], "1280px");
      // Every tooltip at 1280px: its own name, inside the page, over no control.
      const tips1280 = await waEveryTip(page, lang);
      expectEveryTip(tips1280, lang, "1280px");
      // The first Escape hides the tooltip (focus stays on the item), the second closes the list and focuses the summary.
      await page.keyboard.press("Escape");
      const esc1 = { ...(await waShareState(page)), tip: await waTipCheck(page) };
      expect(esc1.open && esc1.focus === "list" && esc1.tip.count === 0, `after one Escape the list is open ${esc1.open}, focus on ${esc1.focus}, ${esc1.tip.count} tooltips`);
      await page.keyboard.press("Escape");
      const esc2 = await waShareState(page);
      expect(!esc2.open && esc2.focus === "summary", `after a second Escape the list is open ${esc2.open}, focus on ${esc2.focus}`);
      // Hover shows the tooltip and keeps it while the pointer moves into the space under the list; Escape hides it.
      await page.click("#shareMenu > summary");
      await page.hover('#shareList a[data-share="telegram"]');
      const hoverTip = await waTipCheck(page);
      expectTip(hoverTip, t.labels[2], "Telegram hovered");
      const slot = await page.evaluate(() => { const r = document.getElementById("shareList").getBoundingClientRect(); return [r.left + r.width / 2, r.bottom - 20]; });
      await page.mouse.move(slot[0], slot[1], { steps: 4 });
      expectTip(await waTipCheck(page), t.labels[2], "pointer moved onto the tooltip");
      await page.keyboard.press("Escape");
      const hoverEsc = { ...(await waTipCheck(page)), open: (await waShareState(page)).open };
      expect(hoverEsc.count === 0 && hoverEsc.open, `after Escape on a hover tooltip: ${hoverEsc.count} tooltips, list open ${hoverEsc.open}`);
      await page.mouse.move(0, 0);
      // The tool's number and message never reach the share links, the copied text or the shared data.
      await waCountry(page, "GB");
      await waNumber(page, "07400 123456");
      await page.fill("#messageInput", `${WA_SECRET.words.join(" ")} 🙌`);
      if (!(await waShareState(page)).open) await page.click("#shareMenu > summary");
      const atOpen = waOutside(ctl.requests);
      // Copy: success and failure each update the status line once.
      await waWatchShareStatus(page);
      await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (x) => { window.__toolCopied = x; } } }));
      await page.click("#shareCopy");
      await page.waitForFunction(() => document.getElementById("shareToolStatus").textContent !== "");
      await page.waitForTimeout(200);
      const copied = { ...(await waShareState(page)), text: await page.evaluate(() => window.__toolCopied) };
      const expectCopy = (st, text, changes) => expect(st.status === text && st.changes === changes, `the status says "${st.status}" after ${st.changes} updates, not "${text}" after ${changes}`);
      expectCopy(copied, t.copied, 1);
      expect(copied.text === t.url, `Copy tool link copied ${copied.text}, not ${t.url}`);
      expectShareLinks(copied, lang);
      expectNoSecret([...copied.items.map((i) => i.href), copied.text], "Share this tool");
      await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new DOMException("denied", "NotAllowedError"); } } }));
      await page.click("#shareCopy");
      const copyClickedAt = Date.now();
      await page.waitForFunction((x) => document.getElementById("shareToolStatus").textContent === x, t.copyFail);
      await page.waitForTimeout(200);
      const failed = await waShareState(page);
      expectCopy(failed, t.copyFail, 2);
      const atCopy = waOutside(ctl.requests);
      for (const [when, urls] of [["at load", atLoad], ["on opening the list", atOpen], ["on copying", atCopy]]) expectOutsideRequests(urls, when);
      // Each Copy attempt closes the list WA_COPY_CLOSE (1.2 s) later, on a timer nothing cancels. Let both closes
      // happen now, then open the list again with a click (pinned), so neither lands in the middle of a later step
      // (the 320px tooltips used to finish only a few ms before the second one).
      await page.waitForTimeout(Math.max(0, copyClickedAt + WA_COPY_CLOSE + 300 - Date.now()));
      expect(!(await waShareState(page)).open, "the list is still open 1.5 s after Copy");
      await page.click("#shareMenu > summary");
      expect((await waShareState(page)).open, "a click on the summary didn't open the list again");
      await page.mouse.move(0, 0);
      // The lit state: 150 ms (the fast motion token, as every hover and focus change) normally, none under reduced motion.
      const telegram = '#shareList a[data-share="telegram"]';
      const normalMotion = (await waShareColours(page, telegram)).transition;
      await page.emulateMedia({ reducedMotion: "reduce" });
      const reducedMotion = (await waShareColours(page, telegram)).transition;
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const expectMotion = (normal, reduced) => expect(/^0\.15s/.test(normal) && reduced.split(",").every((d) => parseFloat(d) === 0), `transition ${normal}, under reduced motion ${reduced}`);
      expectMotion(normalMotion, reducedMotion);
      // Both themes, measured without the halo: plain, hovered (lit), focused (lit, with the unchanged solid ring).
      await page.addStyleTag({ content: "*{transition:none !important}" });
      const colours = [];
      let litDark = null;
      for (const theme of ["dark", "light"]) {
        await page.evaluate((x) => (x === "light" ? document.documentElement.setAttribute("data-theme", "light") : document.documentElement.removeAttribute("data-theme")), theme);
        await page.mouse.move(0, 0);
        await page.evaluate(() => document.activeElement.blur());
        const plain = await waShareColours(page, telegram);
        expectShareColours(plain, theme, WA_SHARE_BLUE);
        expect(!plain.halo, `${theme}: a halo with no hover or focus`);
        await page.hover(telegram);
        const lit = await waShareColours(page, telegram);
        expectShareColours(lit, theme + " hovered", WA_SHARE_LIT);
        expect(lit.halo, `${theme}: no halo when hovered`);
        if (theme === "dark") litDark = lit;
        await page.mouse.move(0, 0);
        await page.focus("#shareCopy");
        await page.keyboard.press("Tab");
        const focused = await waShareColours(page, telegram);
        expectShareColours(focused, theme + " focused", WA_SHARE_LIT);
        expectShareRing(focused, theme + " focused");
        await page.hover(telegram);
        const both = await waShareColours(page, telegram);
        expectShareRing(both, theme + " focused and hovered");
        colours.push(`${theme}: plain icon ${waContrast(plain.icon, plain.fill).toFixed(2)}:1, circle ${waContrast(plain.fill, plain.page).toFixed(2)}:1; ` +
          `lit icon ${waContrast(lit.icon, lit.fill).toFixed(2)}:1, circle ${waContrast(lit.fill, lit.page).toFixed(2)}:1; ring ${waContrast(focused.ring.color, focused.page).toFixed(2)}:1`);
      }
      await page.evaluate(() => { document.documentElement.removeAttribute("data-theme"); document.activeElement.blur(); });
      await page.mouse.move(0, 0);
      // 390 and 320 CSS px (320 is a 640px window at 200% zoom): 4 + 4, centred, 44px targets, no overlap, every tooltip clear.
      const narrow = {};
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 700 });
        const st = await waShareState(page);
        expectShareLinks(st, lang);
        expectShareRows(st, await waOverflow(page), [4, 4], width + "px");
        const tips = await waEveryTip(page, lang);
        expectEveryTip(tips, lang, width + "px");
        expectNoOverflow(await waOverflow(page), width + "px with a tooltip shown");
        narrow[width] = { st, tips };
        await page.keyboard.press("Escape");
      }
      // No hover style where the device can't hover (a touch screen without navigator.share keeps the list).
      const touch = await waShareContext(page.context().browser(), lang, { hasTouch: true }, () => { Object.defineProperty(navigator, "share", { configurable: true, value: undefined }); });
      await touch.page.addStyleTag({ content: "*{transition:none !important}" });
      await touch.page.click("#shareMenu > summary");
      await touch.page.hover(telegram);
      const noHover = { ...(await waShareColours(touch.page, telegram)), media: await touch.page.evaluate(() => matchMedia("(hover: none)").matches) };
      await touch.context.close();
      const expectNoHoverStyle = (c) => expect(c.media && JSON.stringify(c.fill) === JSON.stringify(WA_SHARE_BLUE) && !c.halo, `under (hover: none) a hovered circle is rgb(${c.fill}) with halo ${c.halo}`);
      expectNoHoverStyle(noHover);
      // Without JavaScript: the same links in the HTML, no Copy button, the list opens with a click.
      const noJs = await waShareContext(page.context().browser(), lang, { javaScriptEnabled: false });
      const wasOpen = await noJs.page.evaluate(() => document.getElementById("shareMenu").open);
      await noJs.page.click("#shareMenu > summary");
      const plainJs = await waShareState(noJs.page);
      await noJs.context.close();
      expect(!wasOpen && plainJs.open && plainJs.menuShown && !plainJs.nativeShown, `without JavaScript the list was open ${wasOpen}, opened ${plainJs.open}`);
      expectShareLinks(plainJs, lang, WA_SHARE_ORDER.filter((k) => k !== "copy"));
      expectShareList(plainJs, lang);
      // A browser without the Clipboard API: no Copy button.
      const noClip = await waShareContext(page.context().browser(), lang, {}, () => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }); });
      const without = await waShareState(noClip.page);
      await noClip.context.close();
      expectShareLinks(without, lang, WA_SHARE_ORDER.filter((k) => k !== "copy"));
      // Only a click on a link reaches the service: one navigation, to exactly that address.
      const nav = await waShareContext(page.context().browser(), lang);
      await nav.page.click("#shareMenu > summary");
      const before = [...nav.outside];
      const [popup] = await Promise.all([nav.page.waitForEvent("popup"), nav.page.click('#shareList a[data-share="reddit"]')]);
      await popup.waitForLoadState();
      const reddit = waShareHrefs(t.url, t.title).reddit;
      const clicked = [...nav.outside];
      await nav.context.close();
      expect(!before.length && clicked.length === 1 && clicked[0] === reddit, `clicking Reddit requested ${JSON.stringify(clicked)} (before: ${JSON.stringify(before)})`);
      const extra = [...touch.errors, ...noJs.errors, ...noClip.errors, ...nav.errors];
      expect(!extra.length, `errors in the extra contexts: ${extra.join("; ")}`);
      const coverAt = (tips, i, what) => tips.map((x, n) => (n === i ? { ...x, covers: [what] } : x));
      return `one share control, "${t.toggle}", distinct from the result's "${t.resultShare}"; a <ul> named by the summary text; closed on load, Enter opens, Space closes, the icon changes; ` +
        `${opened.items.length} items in order, each href the expected address for ${t.url} (opened with ?x=1#y); 1280px one line, 390px and 320px 4 + 4 with no overlap or sideways scroll; ` +
        `every tooltip (${3 * WA_SHARE_ORDER.length} checked) inside the page and over no control; Escape hides the tooltip, then closes the list and focuses the summary; ` +
        `hover tooltip kept on the way to it; copy announced once ("${t.copied}", then "${t.copyFail}"); no number or message anywhere; ` +
        `no outside request at load, opening or copying, one on clicking Reddit; transition ${normalMotion}, ${reducedMotion} under reduced motion; ${colours.join("; ")}; no hover style under (hover: none); ` +
        `no Copy without JavaScript or the Clipboard API; ` +
        [mustFail("a summary with role=button", () => expectShareControl({ ...closed, summaryRole: "button" }, lang)),
          mustFail("aria-expanded added to the summary", () => expectShareControl({ ...closed, summaryExpanded: "false" }, lang)),
          mustFail("the same name as the result's share button", () => expectShareControl({ ...closed, summaryName: closed.resultShare }, lang)),
          mustFail("a list with role=menu", () => expectShareList({ ...closed, list: { ...closed.list, role: "menu" } }, lang)),
          mustFail("a list without its name", () => expectShareList({ ...closed, list: { ...closed.list, labelledby: null, label: "", labelInSummary: false } }, lang)),
          mustFail("two share controls", () => expectStructure({ ...structure, shareControls: 2 })),
          mustFail("the share block after the collapsed block", () => expectStructure({ ...structure, inOrder: false })),
          mustFail("the page's query string shared", () => expectShareLinks({ ...opened, items: opened.items.map((i) => (i.kind === "facebook" ? { ...i, href: i.href.replace("%2F", "%2F%3Fx%3D1") } : i)) }, lang)),
          mustFail("the fragment shared", () => expectShareLinks({ ...opened, items: opened.items.map((i) => (i.kind === "x" ? { ...i, href: i.href + "%23y" } : i)) }, lang)),
          mustFail("an unencoded Reddit title", () => expectShareLinks({ ...opened, items: opened.items.map((i) => (i.kind === "reddit" ? { ...i, href: `https://www.reddit.com/submit?url=${encodeURIComponent(t.url)}&title=${t.title}` } : i)) }, lang)),
          mustFail("the other language's address", () => expectShareLinks(opened, lang === "es" ? "en" : "es")),
          mustFail("Reddit and email swapped", () => expectShareLinks({ ...opened, items: [...opened.items.slice(0, 6), opened.items[7], opened.items[6]] }, lang)),
          mustFail("a new-tab link without its hidden text", () => expectShareLinks({ ...opened, items: opened.items.map((i) => (i.kind === "reddit" ? { ...i, name: t.labels[6] } : i)) }, lang)),
          mustFail("the number in a share link", () => expectNoSecret([opened.items[0].href + WA_SECRET.digits], "Share this tool")),
          mustFail("the status updated twice", () => expectCopy(copied, t.copied, 2)),
          mustFail("Copy without the Clipboard API", () => expectShareLinks(copied, lang, WA_SHARE_ORDER.filter((k) => k !== "copy"))),
          mustFail("a request at load", () => expectOutsideRequests(["https://www.facebook.com/tr"], "at load")),
          mustFail("5 + 3 at 320px", () => expectShareRows({ ...narrow[320].st, rows: [5, 3] }, 0, [4, 4], "test")),
          mustFail("two lines at 1280px", () => expectShareRows({ ...opened, rows: [4, 4] }, 0, [8], "test")),
          mustFail("overlapping items", () => expectShareRows({ ...narrow[390].st, overlapping: 1 }, 0, [4, 4], "test")),
          mustFail("a tooltip over the toggle", () => expectEveryTip(coverAt(narrow[320].tips, 0, "summary"), lang, "test")),
          mustFail("a last-row tooltip over its neighbour", () => expectEveryTip(coverAt(narrow[390].tips, 7, "reddit"), lang, "test")),
          mustFail("a tooltip left after Escape", () => expectTip(hoverTip, null, "test")),
          mustFail("a 30px link", () => expectShareLinks({ ...opened, items: opened.items.map((i, n) => (n === 3 ? { ...i, box: [30, 30, i.box[2], i.box[3]] } : i)) }, lang)),
          mustFail("a faint lit icon", () => expectShareColours({ ...litDark, icon: [150, 180, 250] }, "test", WA_SHARE_LIT)),
          mustFail("a lit circle too close to the page", () => expectShareColours({ ...litDark, page: [70, 110, 200] }, "test", WA_SHARE_LIT)),
          mustFail("a changed focus ring", () => expectShareRing({ ...litDark, ring: { ...WA_SHARE_RING, style: "dotted" } }, "test")),
          mustFail("a transition under reduced motion", () => expectMotion(normalMotion, "0.3s, 0.3s")),
          mustFail("a hover style under (hover: none)", () => expectNoHoverStyle({ ...noHover, fill: WA_SHARE_LIT }))].join("; ");
    },
  },
  {
    name: "WhatsApp link generator (share this tool, hover and close)",
    page: WA,
    vendor: [LIBPHONE, QRJS],
    async run(page, lang) {
      const t = WA_SHARE[lang], want = waShareHrefs(t.url, t.title), S = "#shareMenu > summary";
      // Share destinations answered here and aborted: nothing reaches them, every attempt is recorded.
      const hits = [];
      await page.context().route(/^https:\/\/(wa\.me|t\.me|www\.facebook\.com|x\.com|www\.linkedin\.com|www\.reddit\.com)\//, (r) => { hits.push(r.request().url()); return r.abort(); });
      // The click's default action is never cancelled (a listener on window runs after the page's own).
      await page.evaluate(() => window.addEventListener("click", (e) => { if (e.target.closest?.("#shareList")) window.__prevented = e.defaultPrevented; }));
      await page.mouse.move(0, 0);
      const log = [];
      // Hover intent: not before the delay, open after it; a pass shorter than the delay opens nothing.
      await waMouseTo(page, S);
      await page.waitForTimeout(WA_HOVER_OPEN / 3);
      const early = await waMenu(page);
      await page.waitForTimeout(WA_HOVER_OPEN * 2);
      const opened = await waMenu(page);
      expectMenu(early, false, "40 ms into a hover");
      expectMenu(opened, true, "after the hover delay");
      // Summary to an icon and back: stays open. A leave shorter than the delay: stays open. A real leave: closed after the delay.
      await waMouseTo(page, '#shareList a[data-share="reddit"]');
      await page.waitForTimeout(WA_HOVER_CLOSE + 200);
      await waMouseTo(page, S);
      await waMouseTo(page, '#shareList a[data-share="whatsapp"]');
      await page.waitForTimeout(WA_HOVER_CLOSE + 200);
      const between = await waMenu(page);
      expectMenu(between, true, "pointer moved between the summary and the icons");
      // Measure the way back first: waMouseTo()'s own round trips (scroll into view, measure) after the leave
      // used to stretch the 50 ms leave past the 150 ms close delay on a busy machine, closing the list.
      const back = await waCentre(page, '#shareList a[data-share="x"]');
      await page.mouse.move(5, 5);
      await page.waitForTimeout(WA_HOVER_CLOSE / 3);
      await page.mouse.move(back[0], back[1], { steps: 3 });
      await page.waitForTimeout(WA_HOVER_CLOSE + 200);
      const shortLeave = await waMenu(page);
      expectMenu(shortLeave, true, `a ${Math.round(WA_HOVER_CLOSE / 3)} ms leave, back on an icon`);
      await page.mouse.move(5, 5, { steps: 3 });
      await page.waitForTimeout(WA_HOVER_CLOSE + 150);
      const left = await waMenu(page);
      expectMenu(left, false, "after the close delay");
      await waMouseTo(page, S);
      await page.waitForTimeout(WA_HOVER_OPEN / 3);
      await page.mouse.move(5, 5, { steps: 2 });
      await page.waitForTimeout(WA_HOVER_OPEN + WA_HOVER_CLOSE);
      const brief = await waMenu(page);
      expectMenu(brief, false, "a hover shorter than the delay");
      log.push(`hover opens after ${WA_HOVER_OPEN} ms, not before; moving between the summary and the icons keeps it open; a ${Math.round(WA_HOVER_CLOSE / 3)} ms leave keeps it open; a real leave closes it after ${WA_HOVER_CLOSE} ms; a brief pass opens nothing`);
      // Focus inside the zone keeps a hover-opened list open; once focus leaves, it closes.
      await waMouseTo(page, S);
      await page.waitForTimeout(WA_HOVER_OPEN * 2);
      await page.focus('#shareList a[data-share="x"]');
      await page.mouse.move(5, 5, { steps: 3 });
      await page.waitForTimeout(WA_HOVER_CLOSE + 200);
      const focusKept = await waMenu(page);
      expectMenu(focusKept, true, "pointer gone, focus on X");
      await page.focus("#messageInput");
      await page.waitForTimeout(WA_HOVER_CLOSE + 200);
      expectMenu(await waMenu(page), false, "focus moved out of the list");
      // A click on a hover-opened list pins it (leaving no longer closes it); the next click closes it.
      await waMouseTo(page, S);
      await page.waitForTimeout(WA_HOVER_OPEN * 2);
      await page.mouse.down();
      await page.mouse.up();
      await page.mouse.move(5, 5, { steps: 3 });
      await page.waitForTimeout(WA_HOVER_CLOSE + 200);
      const pinned = await waMenu(page);
      expectMenu(pinned, true, "pinned by a click, pointer gone");
      await page.click(S);
      await page.mouse.move(5, 5);
      expectMenu(await waMenu(page), false, "second click on the pinned list");
      log.push("focus inside keeps it open; a click pins a hover-opened list, the next click closes it");
      // Keyboard: Enter and Space toggle as before; a keyboard-opened list is pinned; Escape twice.
      await page.focus(S);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(WA_HOVER_CLOSE + 200);
      expectMenu(await waMenu(page), true, "Enter, pointer elsewhere");
      await page.keyboard.press("Space");
      expectMenu(await waMenu(page), false, "Space");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Escape");
      const esc1 = { ...(await waMenu(page)), tip: (await waTipCheck(page)).count };
      await page.keyboard.press("Escape");
      const esc2 = await waMenu(page);
      expect(esc1.open && esc1.tip === 0 && esc1.focus === "list", `first Escape: list open ${esc1.open}, ${esc1.tip} tooltips, focus ${esc1.focus}`);
      expectMenu(esc2, false, "second Escape", "summary", true);
      // A hover-opened list closes on Escape even with focus elsewhere, and focus stays where it was.
      await page.focus("#messageInput");
      await waMouseTo(page, S);
      await page.waitForTimeout(WA_HOVER_OPEN * 2);
      await page.mouse.move(5, 5);
      await page.keyboard.press("Escape");
      const transientEsc = await waMenu(page);
      expectMenu(transientEsc, false, "Escape on a hover-opened list", "TEXTAREA");
      log.push("Enter and Space toggle, keyboard-opened is pinned, Escape hides the tooltip then closes; Escape closes a hover-opened list without moving focus");
      // Choosing each service with the mouse: the browser's action goes ahead (a new tab for 6, mailto not cancelled),
      // the list closes, focus is on the summary without a ring, and hover can't reopen it until the pointer leaves.
      const chosen = [];
      for (const kind of ["whatsapp", "telegram", "facebook", "x", "linkedin", "reddit", "email"]) {
        await page.mouse.move(5, 5);
        await waMouseTo(page, S);
        await page.waitForTimeout(WA_HOVER_OPEN * 2);
        const sel = `#shareList a[data-share="${kind}"]`;
        const before = hits.length;
        let popup = null;
        if (kind === "email") {
          await page.click(sel);
        } else {
          [popup] = await Promise.all([page.waitForEvent("popup"), page.click(sel)]);
        }
        await page.waitForTimeout(50);
        const after = { ...(await waMenu(page)), prevented: await page.evaluate(() => window.__prevented), hit: hits.slice(before) };
        if (popup) await popup.close();
        // Straight back onto the summary in one movement, never outside the share control: hover doesn't reopen it.
        const [sx, sy] = await waCentre(page, S);
        await page.mouse.move(sx, sy);
        await page.waitForTimeout(WA_HOVER_OPEN * 3);
        const stayed = await waMenu(page);
        chosen.push({ kind, after, stayed, popup: !!popup });
      }
      const expectChosen = (c) => {
        expectMenu(c.after, false, `after choosing ${c.kind}`, "summary", false);
        expect(c.after.prevented === false, `the ${c.kind} click was cancelled`);
        expect(c.kind === "email" ? !c.popup && !c.after.hit.length : c.popup && c.after.hit.length === 1 && c.after.hit[0] === want[c.kind],
          `${c.kind}: new tab ${c.popup}, requested ${JSON.stringify(c.after.hit)}`);
        expectMenu(c.stayed, false, `hovering the summary again after ${c.kind}, without leaving`);
      };
      chosen.forEach(expectChosen);
      // Leaving and coming back opens it again.
      await page.mouse.move(5, 5, { steps: 3 });
      await waMouseTo(page, S);
      await page.waitForTimeout(WA_HOVER_OPEN * 2);
      const reentered = await waMenu(page);
      expectMenu(reentered, true, "leaving and hovering again after a choice");
      // Focus is on the summary (inside the zone), so the hover-opened list stays open when the pointer leaves.
      await page.mouse.move(5, 5);
      await page.waitForTimeout(WA_HOVER_CLOSE + 150);
      const focusHolds = await waMenu(page);
      expectMenu(focusHolds, true, "pointer gone, focus on the summary", "summary");
      // From the keyboard: Escape closes it; Enter opens it; Enter on a link closes it and focus lands on the summary with a visible ring.
      await page.focus(S);
      await page.keyboard.press("Escape");
      expectMenu(await waMenu(page), false, "Escape on the summary", "summary");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      const [kbPopup] = await Promise.all([page.waitForEvent("popup"), page.keyboard.press("Enter")]);
      await page.waitForTimeout(50);
      const kb = await waMenu(page);
      await kbPopup.close();
      expectMenu(kb, false, "Enter on Telegram", "summary", true);
      log.push(`each of the 7 links: the browser action goes ahead (${chosen.filter((c) => c.popup).length} new tabs to exactly their href, mailto not cancelled), the list closes, focus on the summary (ring only from the keyboard); no reopen until the pointer leaves`);
      // Copy: the status shows once and stays visible after the list closes (it's outside the <details>).
      await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => {} } }));
      await waWatchShareStatus(page);
      await page.click(S);
      await page.click("#shareCopy");
      await page.waitForTimeout(WA_COPY_CLOSE / 2);
      const copyOpen = await waMenu(page);
      await page.waitForTimeout(WA_COPY_CLOSE / 2 + 300);
      const copyClosed = { ...(await waMenu(page)), ...(await page.evaluate(() => { const st = document.getElementById("shareToolStatus");
        return { text: st.textContent, visible: st.checkVisibility(), live: st.getAttribute("aria-live"), n: window.__shareStatusChanges, outside: !document.getElementById("shareMenu").contains(st) }; })) };
      const expectCopyFlow = (c) => {
        expect(c.text === t.copied && c.visible && c.live === "polite" && c.n === 1 && c.outside, `after Copy the status is "${c.text}" (visible ${c.visible}, ${c.n} updates, aria-live ${c.live})`);
        expectMenu(c, false, "1.5 s after Copy", "summary");
      };
      expectMenu(copyOpen, true, "0.6 s after Copy");
      expectCopyFlow(copyClosed);
      log.push(`Copy: "${copyClosed.text}" announced once and still visible; the list stays ${WA_COPY_CLOSE / 1000} s then closes, focus on the summary`);
      // A touch screen (hover: none, coarse pointer, no navigator.share so the list is used): no hover behaviour; tap
      // toggles; tapping a service closes the list.
      const touch = await waShareContext(page.context().browser(), lang, { hasTouch: true, viewport: { width: 390, height: 800 } },
        () => { Object.defineProperty(navigator, "share", { configurable: true, value: undefined }); });
      await touch.page.mouse.move(0, 0);
      await waMouseTo(touch.page, S);
      await touch.page.waitForTimeout(WA_HOVER_OPEN * 3);
      const tHover = await waMenu(touch.page);
      await touch.page.tap(S);
      const tOpen = await waMenu(touch.page);
      await touch.page.tap(S);
      const tClosed = await waMenu(touch.page);
      await touch.page.tap(S);
      const [tPopup] = await Promise.all([touch.page.waitForEvent("popup"), touch.page.tap('#shareList a[data-share="telegram"]')]);
      await touch.page.waitForTimeout(50);
      const tChosen = await waMenu(touch.page);
      await tPopup.close();
      const tMedia = await touch.page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches);
      await touch.context.close();
      expect(!tMedia, "the touch context matches (hover: hover) and (pointer: fine)");
      const expectTouch = (h, o, c, ch) => {
        expectMenu(h, false, "touch screen, mouse over the summary");
        expectMenu(o, true, "first tap");
        expectMenu(c, false, "second tap");
        expectMenu(ch, false, "tapping Telegram", "summary");
      };
      expectTouch(tHover, tOpen, tClosed, tChosen);
      expect(!touch.errors.length, `errors on the touch screen: ${touch.errors.join("; ")}`);
      log.push("touch screen: no hover opening, tap toggles, tapping a service closes the list");
      return log.join("; ") + "; " +
        [mustFail("opened before the delay", () => expectMenu({ ...early, open: true }, false, "test")),
          mustFail("closed by moving between the summary and the icons", () => expectMenu({ ...between, open: false }, true, "test")),
          mustFail("closed by a leave shorter than the delay", () => expectMenu({ ...shortLeave, open: false }, true, "test")),
          mustFail("still open after a real leave", () => expectMenu({ ...left, open: true }, false, "test")),
          mustFail("not opened after the delay", () => expectMenu({ ...opened, open: false }, true, "test")),
          mustFail("a brief pass that opens it", () => expectMenu({ ...brief, open: true }, false, "test")),
          mustFail("closed while focus is inside", () => expectMenu({ ...focusKept, open: false }, true, "test")),
          mustFail("a click that closes a hover-opened list", () => expectMenu({ ...pinned, open: false }, true, "test")),
          mustFail("focus lost after Escape", () => expectMenu({ ...esc2, focus: "BODY" }, false, "test", "summary", true)),
          mustFail("Escape on a hover-opened list that steals focus", () => expectMenu({ ...transientEsc, focus: "summary" }, false, "test", "TEXTAREA")),
          mustFail("a choice that leaves the list open", () => expectChosen({ ...chosen[2], after: { ...chosen[2].after, open: true } })),
          mustFail("a cancelled click", () => expectChosen({ ...chosen[6], after: { ...chosen[6].after, prevented: true } })),
          mustFail("a ring after a mouse choice", () => expectChosen({ ...chosen[0], after: { ...chosen[0].after, ring: true } })),
          mustFail("a reopen under the pointer", () => expectChosen({ ...chosen[5], stayed: { ...chosen[5].stayed, open: true } })),
          mustFail("a navigation to another address", () => expectChosen({ ...chosen[4], after: { ...chosen[4].after, hit: ["https://www.linkedin.com/feed/"] } })),
          mustFail("the copy status hidden by closing", () => expectCopyFlow({ ...copyClosed, visible: false })),
          mustFail("the copy status announced twice", () => expectCopyFlow({ ...copyClosed, n: 2 })),
          mustFail("hover opening on a touch screen", () => expectTouch({ ...tHover, open: true }, tOpen, tClosed, tChosen)),
          mustFail("a tap that leaves the list open after a service", () => expectTouch(tHover, tOpen, tClosed, { ...tChosen, open: true }))].join("; ");
    },
  },
  {
    name: "WhatsApp link generator (share this tool, no page jump)",
    page: WA,
    vendor: [LIBPHONE, QRJS],
    async run(page, lang) {
      // Both pages carry the rule in their own inline CSS.
      const files = { [WA.slice(1) + "index.html"]: "", ["es" + WA + "index.html"]: "" };
      for (const f of Object.keys(files)) files[f] = await readFile(`${REPO_ROOT}${f}`, "utf-8");
      expectAnchorRule(files);
      const url = page.url();
      const results = [];
      for (const [label, seq] of Object.entries(WA_JUMP_SEQUENCES)) {
        const off = await waJumpRun(page, url, seq, false);
        expectNoJump(off, label);
        // The same sequence with scroll anchoring forced back on must reproduce the jump: the test can see it.
        const on = await waJumpRun(page, url, seq, true);
        results.push({ label, off, on });
      }
      return results.map((r) => `${r.label}: ${r.off.jump}px with the rule (pointer on the button, click pins, second click closes), ${r.on.jump}px with anchoring forced on`).join("; ") + "; " +
        [...results.map((r) => mustFail(`the jump with anchoring on (${r.label})`, () => expectNoJump(r.on, r.label))),
          mustFail("the rule missing from the ES page", () => expectAnchorRule({ ...files, ["es" + WA + "index.html"]: files["es" + WA + "index.html"].replace(WA_ANCHOR_RULE, "") })),
          mustFail("the rule missing from the EN page", () => expectAnchorRule({ ...files, [WA.slice(1) + "index.html"]: files[WA.slice(1) + "index.html"].replace(WA_ANCHOR_RULE, "") }))].join("; ");
    },
  },
  {
    name: "WhatsApp link generator (share this tool, Web Share API)",
    page: WA,
    vendor: [LIBPHONE, QRJS],
    async run(page, lang) {
      const t = WA_SHARE[lang], browser = page.context().browser();
      // The share script on the EN and ES pages is the generated copy of assets/share/share-tool.js.
      const scripts = [["EN", sharePageScript(await sharePageHtml(WA, "en"))], ["ES", sharePageScript(await sharePageHtml(WA, "es"))]];
      const expectSameBlock = (sc) => expectScriptFromSource(sc);
      expectSameBlock(scripts);
      // Every undocumented share address has a complete record (status, lastVerified, verifiedBy, nextCheck, result, testedUrl).
      const records = waShareRecords(SHARE_SOURCE_JS);
      expectShareRecords(records);
      const drop = (name, key) => ({ ...records, [name]: Object.fromEntries(Object.entries(records[name]).filter(([k]) => k !== key)) });
      const data = { title: t.title, text: t.title, url: t.url };
      // A touch device with navigator.share: one real button with the same name, the row hidden.
      const touch = await waShareContext(browser, lang, { hasTouch: true, viewport: { width: 390, height: 800 } }, WA_SHARE_STUB);
      const tp = touch.page;
      const st = await waShareState(tp);
      const expectNative = (st) => expect(!st.menuShown && st.nativeShown && st.nativeName === t.toggle && st.nativeType === "button", `on a touch device: row shown ${st.menuShown}, button shown ${st.nativeShown} named "${st.nativeName}"`);
      expectNative(st);
      expectShareControl(st, lang);
      expect(await tp.evaluate(() => [...document.querySelectorAll(".share-tool")].length === 1), "more than one share block");
      // The tool's number and message are never part of the shared data.
      await waCountry(tp, "GB");
      await waNumber(tp, "07400 123456");
      await tp.fill("#messageInput", `${WA_SECRET.words.join(" ")} 🙌`);
      const quiet = (st) => expect(st.status === "" && st.actionError === "" && st.nativeShown && !st.menuShown && st.focus === "native",
        `after the share sheet: status "${st.status}", error "${st.actionError}", button shown ${st.nativeShown}, focus on ${st.focus}`);
      await tp.click("#shareNative");
      await tp.waitForFunction(() => window.__shareCalls.length === 1 && document.activeElement.id === "shareNative");
      const resolved = await waShareState(tp);
      quiet(resolved);
      const calls = await tp.evaluate(() => window.__shareCalls);
      const expectData = (got) => expect(JSON.stringify(got) === JSON.stringify(data), `navigator.share got ${JSON.stringify(got)}, not ${JSON.stringify(data)}`);
      expectData(calls[0]);
      expectNoSecret([JSON.stringify(calls[0])], "the navigator.share data");
      // Cancelled (AbortError): no message, the button stays.
      await tp.evaluate(() => { window.__shareMode = "abort"; });
      await tp.click("#shareNative");
      await tp.waitForFunction(() => window.__shareCalls.length === 2);
      await tp.waitForTimeout(150);
      const aborted = await waShareState(tp);
      quiet(aborted);
      // Any other error: the row of links instead, open, focus on its summary.
      await tp.evaluate(() => { window.__shareMode = "fail"; });
      await tp.click("#shareNative");
      await tp.waitForFunction(() => window.__shareCalls.length === 3);
      await tp.waitForTimeout(150);
      const fellBack = await waShareState(tp);
      const expectFallback = (st) => expect(st.menuShown && st.open && !st.nativeShown && st.focus === "summary" && st.status === "" && st.actionError === "",
        `after a failed share: row shown ${st.menuShown}, open ${st.open}, button shown ${st.nativeShown}, focus on ${st.focus}, status "${st.status}"`);
      expectFallback(fellBack);
      expectShareLinks(fellBack, lang);
      const touchOutside = [...touch.outside];
      await touch.context.close();
      // A desktop with navigator.share still gets the row; so does a touch device where canShare says no, or without navigator.share.
      const desk = await waShareContext(browser, lang, {}, WA_SHARE_STUB);
      const deskSt = await waShareState(desk.page);
      await desk.context.close();
      const refused = await waShareContext(browser, lang, { hasTouch: true }, () => {
        Object.defineProperty(navigator, "share", { configurable: true, value: async () => {} });
        Object.defineProperty(navigator, "canShare", { configurable: true, value: () => false });
      });
      const refusedSt = await waShareState(refused.page);
      await refused.context.close();
      const bare = await waShareContext(browser, lang, { hasTouch: true }, () => { Object.defineProperty(navigator, "share", { configurable: true, value: undefined }); });
      const bareSt = await waShareState(bare.page);
      await bare.context.close();
      const expectRow = (st, when) => expect(st.menuShown && !st.nativeShown, `${when}: row shown ${st.menuShown}, button shown ${st.nativeShown}`);
      expectRow(deskSt, "desktop with navigator.share");
      expectRow(refusedSt, "touch device where canShare says no");
      expectRow(bareSt, "touch device without navigator.share");
      expectOutsideRequests(touchOutside, "while sharing");
      const errs = [touch, desk, refused, bare].flatMap((x) => x.errors);
      expect(!errs.length, `errors: ${errs.join("; ")}`);
      return `the share script on EN and ES equal to assets/share/share-tool.js, a complete record for each undocumented address (Facebook, LinkedIn, Reddit); touch: one button "${t.toggle}" (row hidden), shared ${JSON.stringify(data)} with no number or message, focus back on the button; cancel: no message, button kept; ` +
        `other error: the row instead, open, focus on its summary; desktop with navigator.share, canShare false and no navigator.share: the row; ` +
        [mustFail("a share script that differs from its source", () => expectSameBlock([scripts[0], ["ES", scripts[1][1] + " "]])),
          mustFail("a record without verifiedBy", () => expectShareRecords(drop("facebook", "verifiedBy"))),
          mustFail("a next check more than six months away", () => expectShareRecords({ ...records, reddit: { ...records.reddit, nextCheck: "2027-06-14" } })),
          mustFail("a record without lastVerified", () => expectShareRecords(drop("reddit", "lastVerified"))),
          mustFail("a record without testedUrl", () => expectShareRecords(drop("facebook", "testedUrl"))),
          mustFail("a record without status", () => expectShareRecords(drop("linkedin", "status"))),
          mustFail("a record with an empty result", () => expectShareRecords({ ...records, facebook: { ...records.facebook, result: " " } })),
          mustFail("an undocumented endpoint with no record", () => expectShareRecords(Object.fromEntries(Object.entries(records).filter(([k]) => k !== "reddit")))),
          mustFail("a future date", () => expectShareRecords({ ...records, facebook: { ...records.facebook, lastVerified: "2999-01-01" } })),
          mustFail("the row on a touch device", () => expectNative({ ...st, menuShown: true })),
          mustFail("an error shown on cancel", () => quiet({ ...aborted, actionError: "The link couldn't be shared." })),
          mustFail("the button gone on cancel", () => quiet({ ...aborted, nativeShown: false })),
          mustFail("focus lost after the sheet", () => quiet({ ...resolved, focus: "BODY" })),
          mustFail("no fallback after an error", () => expectFallback({ ...fellBack, menuShown: false, nativeShown: true })),
          mustFail("the fallback closed", () => expectFallback({ ...fellBack, open: false })),
          mustFail("the generated link shared", () => expectData({ ...data, url: "https://wa.me/" + WA_SECRET.digits })),
          mustFail("the native button on a desktop", () => expectRow({ ...deskSt, menuShown: false, nativeShown: true }, "test"))].join("; ");
    },
  },
  {
    name: "WhatsApp link generator (formatting toolbar)",
    page: WA,
    vendor: [LIBPHONE, QRJS],
    async run(page, lang) {
      const f = WA_FMT[lang];
      await waCountry(page, "GB");
      await waNumber(page, "07400 123456");
      // Wrap: the selection, outer spaces kept outside; one native input event; focus stays; preview and link follow.
      let got = await waFormat(page, "bold", "hello world ", 6, 12);
      expectValue(got, "hello *world* ", "bold on a selection");
      expectOneInput(got, "bold (execCommand path)");
      expect(got.focus === "messageInput" && JSON.stringify(got.sel) === "[7,12]", `focus ${got.focus}, selection ${got.sel}`);
      expect(got.strong.join() === "world" && got.link === "https://wa.me/447400123456?text=" + encodeURIComponent("hello *world* "), `preview ${got.strong}, link ${got.link}`);
      const wrapped = got;
      await page.click('.fmt-btn[data-format="bold"]');
      expectValue(await waMsgState(page), "hello world ", "bold again removes it");
      got = await waFormat(page, "strike", "hi ", 3, 3);
      expectValue(got, "hi ~~", "no selection inserts a pair");
      expect(JSON.stringify(got.sel) === "[4,4]", `the cursor is at ${got.sel}, not between the markers`);
      got = await waFormat(page, "mono", "x ", 2, 2);
      expectValue(got, "x ``````", "monospace pair");
      expect(JSON.stringify(got.sel) === "[5,5]", `the cursor is at ${got.sel} after the monospace pair`);
      expectValue(await waFormat(page, "italic", "a *bold* b", 0, 10), "_a *bold* b_", "nesting");
      got = await waFormat(page, "italic", "a *bold* b", 0, 5);
      expectValue(got, "a *bold* b", "crossing markers refused");
      expect(got.status.startsWith(f.cross), `no hint for crossing markers: "${got.status}"`);
      got = await waFormat(page, "mono", "a *bold* b", 0, 10);
      expect(got.value === "a *bold* b" && got.status.startsWith(f.mono), `monospace around bold: ${got.value} "${got.status}"`);
      expectValue(await waFormat(page, "bold", "x ```code``` y", 0, 14), "x ```code``` y", "bold around monospace refused");
      expectValue(await waFormat(page, "bold", "one\n\n two \nthree", 0, 16), "*one*\n\n *two* \n*three*", "multi-line bold, line by line");
      expectValue(await waFormat(page, "strike", "*one*\n\n *two* \n*three*", 0, 22), "~*one*~\n\n ~*two*~ \n~*three*~", "multi-line strikethrough around bold lines");
      expectValue(await waFormat(page, "mono", "one\ntwo", 0, 7), "```one\ntwo```", "monospace across lines");
      got = await waFormat(page, "bold", "abcdefghi", 3, 6);
      expectValue(got, "abc*def*ghi", "markers inside a word are allowed");
      const edges = await page.evaluate(() => WORD_EDGES_ONLY);
      expect(got.strong.length === (edges ? 0 : 1), `the preview shows ${got.strong.length} bold runs for abc*def*ghi with WORD_EDGES_ONLY ${edges}`);
      const zwj = await page.evaluate(() => String.fromCodePoint(0x1F469, 0x200D, 0x1F4BB));
      expectValue(await waFormat(page, "bold", "a" + zwj + "b", 3, 3), "a" + zwj + "**b", "a cursor inside a joined emoji moves to its end");
      // Ctrl and Command shortcuts, only in the message.
      for (const key of ["Control+b", "Meta+b", "Control+i", "Meta+i"]) {
        await waSelect(page, "hello world", 0, 5);
        await page.keyboard.press(key);
        const want = key.endsWith("b") ? "*hello* world" : "_hello_ world";
        expectValue(await waMsgState(page), want, key);
      }
      await page.focus("#phoneInput");
      const phoneBefore = await page.inputValue("#phoneInput");
      const prevented = await page.evaluate(() => { const ev = new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true, cancelable: true }); document.getElementById("phoneInput").dispatchEvent(ev); return ev.defaultPrevented; });
      expect(!prevented && (await page.inputValue("#phoneInput")) === phoneBefore, "Ctrl+B is handled outside the message field");
      // Native undo and redo: one step per change.
      await page.fill("#messageInput", "");
      await page.click("#messageInput");
      await page.keyboard.type("hello world");
      await page.evaluate(() => document.getElementById("messageInput").setSelectionRange(6, 11));
      await page.click('.fmt-btn[data-format="bold"]');
      await page.keyboard.press("Control+z");
      const undone = (await waMsgState(page)).value;
      await page.keyboard.press("Control+y");
      const redone = (await waMsgState(page)).value;
      expect(undone === "hello world" && redone === "hello *world*", `undo gave ${JSON.stringify(undone)}, redo ${JSON.stringify(redone)}`);
      // The fallback when execCommand is refused: same edit, exactly one input event.
      await page.evaluate(() => { window.__execCommand = document.execCommand; document.execCommand = () => false; });
      got = await waFormat(page, "italic", "hello world", 0, 5);
      await page.evaluate(() => { document.execCommand = window.__execCommand; });
      expectValue(got, "_hello_ world", "fallback path");
      expectOneInput(got, "fallback path");
      expect(got.link.endsWith(encodeURIComponent("_hello_ world")), "the fallback didn't update the link");
      return `wrap with outer spaces kept, remove, pair at the cursor, nesting, crossing and monospace refused with a hint, line by line, monospace across lines, ` +
        `mid-word allowed (WORD_EDGES_ONLY ${edges}), joined emoji kept whole; Ctrl/Meta+B and +I only in the message; undo/redo one step; ` +
        `exactly 1 input event on the execCommand path and on the fallback path; ` +
        [mustFail("a different wrap", () => expectValue(wrapped, "hello *world *", "bold")),
          mustFail("two input events", () => expectOneInput({ ...wrapped, inputs: 2 }, "bold")),
          mustFail("no input event", () => expectOneInput({ ...got, inputs: 0 }, "fallback"))].join("; ");
    },
  },
  {
    name: "WhatsApp link generator (emoji picker)",
    page: WA,
    vendor: [LIBPHONE, QRJS],
    async run(page, lang) {
      const f = WA_FMT[lang];
      const data = await page.evaluate(WA_EMOJI_DATA);
      expectEmojiData(data);
      const [enHtml, esHtml] = await Promise.all(["whatsapp-link-generator/index.html", "es/whatsapp-link-generator/index.html"].map((x) => readFile(`${REPO_ROOT}/${x}`, "utf-8")));
      expectSameEmojiData(enHtml, esHtml);
      const labels = await page.evaluate(() => {
        const key = document.documentElement.lang === "es" ? "name_es" : "name_en";
        const btns = [...document.querySelectorAll(".emoji-btn")], tabs = [...document.querySelectorAll(".emoji-tab")];
        return { buttons: btns.length, wrong: btns.filter((b, i) => b.getAttribute("aria-label") !== EMOJI[i][key] || b.textContent !== EMOJI[i].emoji).length,
          tabs: tabs.map((t) => t.getAttribute("aria-label")), tabsOk: tabs.every((t, i) => t.getAttribute("aria-label") === EMOJI_CATEGORIES[i][key] && t.getAttribute("role") === "tab") };
      });
      expect(labels.buttons === 118 && !labels.wrong && labels.tabsOk, `${labels.buttons} emoji buttons, ${labels.wrong} with the wrong name, tabs ${labels.tabs.join(", ")}`);
      await page.fill("#messageInput", "Hi there");
      await waSelect(page, "Hi there", 2, 2);
      await page.click("#emojiBtn");
      const opened = await page.evaluate(() => ({ expanded: document.getElementById("emojiBtn").getAttribute("aria-expanded"), focus: document.activeElement.getAttribute("aria-label"),
        tabbable: [...document.querySelectorAll("#emojiPicker .emoji-grid button")].filter((b) => b.tabIndex === 0 && b.offsetParent).length }));
      expect(opened.expanded === "true" && opened.focus === f.firstEmoji && opened.tabbable === 1, `open: expanded ${opened.expanded}, focus "${opened.focus}", ${opened.tabbable} emoji in the Tab order`);
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Enter");
      let got = await waMsgState(page);
      expect(got.value === "Hi😄 there" && got.focus === "messageInput" && got.sel[0] === 4, `Enter inserted: ${JSON.stringify(got.value)}, focus ${got.focus}, cursor ${got.sel}`);
      expectOneInput(got, "emoji insert");
      // Tab stops from the message field to the grid: the selected tab, then the remembered emoji.
      const stops = [];
      for (;;) {
        await page.keyboard.press("Tab");
        const s = await page.evaluate(() => { const a = document.activeElement; return { role: a.getAttribute("role"), cls: a.className, selected: a.getAttribute("aria-selected") === "true", label: a.getAttribute("aria-label") }; });
        stops.push(s);
        if (s.cls === "emoji-btn" || stops.length > 6) break;
      }
      expectTabStops(stops, lang);
      expect(stops[1].label === (lang === "en" ? "grinning face with smiling eyes" : "cara sonriendo con ojos sonrientes"), `the grid didn't remember the last emoji (${stops[1].label})`);
      await page.keyboard.down("Shift"); await page.keyboard.press("Tab"); await page.keyboard.up("Shift");
      await page.keyboard.press("ArrowRight");
      const tab = await page.evaluate(() => ({ label: document.activeElement.getAttribute("aria-label"), selected: document.activeElement.getAttribute("aria-selected"),
        panels: [...document.querySelectorAll(".emoji-panel")].filter((p) => !p.hidden).map((p) => p.id) }));
      expect(tab.label === f.gestures && tab.selected === "true" && tab.panels.join() === "emojiPanel-gestures", `ArrowRight on the tabs: ${JSON.stringify(tab)}`);
      await page.keyboard.press("End");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Control+End");
      expect((await page.evaluate(() => document.activeElement.getAttribute("aria-label"))) === f.luggage, "Ctrl+End didn't reach the last emoji");
      await page.keyboard.press("Escape");
      expect((await page.evaluate(() => [document.activeElement.id, document.getElementById("emojiPicker").hidden].join())) === "emojiBtn,true", "Escape didn't close the picker and return focus to its button");
      // Replace a selection, the variation selector included.
      await waSelect(page, "abc", 1, 2);
      await page.click("#emojiBtn");
      await page.click("#emojiTab-hearts");
      await page.click(`.emoji-btn[aria-label="${f.heart}"]`);
      got = await waMsgState(page);
      expect([...got.value].map((c) => c.codePointAt(0).toString(16)).join(" ") === "61 2764 fe0f 63", `the heart replaced the selection as ${JSON.stringify(got.value)}`);
      await page.click("#messageInput");
      const stillOpen = await page.evaluate(() => !document.getElementById("emojiPicker").hidden);
      await page.click("h1");
      const closedOutside = await page.evaluate(() => document.getElementById("emojiPicker").hidden);
      expect(stillOpen && closedOutside, `a click in the message closed it (${!stillOpen}) or one outside didn't (${!closedOutside})`);
      // Layout: in the flow under the message, as wide as the field, 8 or 5 columns, 44px targets, no sideways scroll.
      const layouts = [];
      for (const width of [1280, 479, 320]) {
        await page.setViewportSize({ width, height: 800 });
        await page.click("#emojiBtn");
        await page.click("#emojiTab-work");
        await frameSettled(page);
        const l = await page.evaluate(() => {
          const p = document.getElementById("emojiPicker"), t = document.getElementById("messageInput"), r = p.getBoundingClientRect();
          const rects = [...p.querySelectorAll(".emoji-panel:not([hidden]) .emoji-btn, .emoji-tab, #emojiClose")].map((b) => b.getBoundingClientRect());
          return { cols: p.querySelector(".emoji-panel:not([hidden]) .emoji-row").children.length, width: Math.round(r.width), field: Math.round(t.getBoundingClientRect().width),
            below: r.top >= t.getBoundingClientRect().bottom, position: getComputedStyle(p).position, min: Math.min(...rects.map((x) => Math.min(x.width, x.height))),
            scrolls: getComputedStyle(p.querySelector(".emoji-panel:not([hidden]) .emoji-grid")).overflowY, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
        });
        layouts.push({ viewport: width, ...l });
        await page.click("#emojiBtn");
      }
      for (const l of layouts) {
        expect(l.cols === (l.viewport >= 480 ? 8 : 5), `${l.cols} columns at ${l.viewport}px`);
        expect(l.width === l.field && l.below && l.position === "relative" && l.min >= 44 && l.scrolls === "auto" && l.overflow <= 0, `picker layout: ${JSON.stringify(l)}`);
      }
      const badData = await page.evaluate((fn) => { EMOJI.push({ emoji: String.fromCodePoint(0x1F1EA, 0x1F1F8), category: "symbols", name_en: "flag", name_es: "bandera" }); const d = (0, eval)("(" + fn + ")")(); EMOJI.pop(); return d; }, WA_EMOJI_DATA.toString());
      return `118 emojis in 6 categories, one character each, no joiner, skin tone, flag or duplicate; EN and ES data blocks identical; localized names on every emoji and tab; ` +
        `opens on the first emoji, arrows and Enter insert at the cursor, focus back in the message, 1 input event; ` +
        `Tab stops from the message to the grid: ${stops.length} (${stops.map((s) => s.role || s.cls).join(", ")}); tabs with arrows and End, Ctrl+End, Escape returns focus; ` +
        `replaces a selection with ❤ + U+FE0F; ${layouts.map((l) => `${l.cols} columns at ${l.viewport}px (panel ${l.width}px, as wide as the field)`).join(", ")}, 44px targets, no sideways scroll; ` +
        [mustFail("a flag in the data", () => expectEmojiData(badData)),
          mustFail("EN and ES data that differ", () => expectSameEmojiData(enHtml, esHtml.replace("cara sonriente", "cara sonriendo"))),
          mustFail("a button between the message and the grid", () => expectTabStops([stops[0], { role: null, cls: "fmt-btn emoji-close", selected: false }, stops[1]], lang))].join("; ");
    },
  },
  {
    name: "WhatsApp guide (diagram)",
    page: WA_GUIDE,
    vendor: [],
    async run(page, lang) {
      const seen = [];
      let last;
      for (const width of [320, 375, 560, 639, 640, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(50);
        const svgs = await page.evaluate(WA_DIAGRAM);
        const snap = await page.locator("figure.wa-flow").ariaSnapshot();
        const imgs = (snap.match(/- img\b/g) || []).length;
        expectOneDiagram(svgs, imgs, width);
        expectNoOverflow(width === 320 ? await waOverflow(page) : 0, "guide diagram");
        seen.push(`${width}px ${svgs.find((s) => s.shown).cls.replace("wa-flow-", "")}`);
        last = { svgs, imgs, width };
      }
      const caption = await page.textContent("figure.wa-flow figcaption");
      expect(caption.includes("WhatsApp"), `caption: ${caption}`);
      return `exactly one diagram exposed (${seen.join(", ")}), same role="img" and aria-label, no sideways scroll at 320px; ` +
        [mustFail("both diagrams exposed", () => expectOneDiagram(last.svgs.map((s) => ({ ...s, shown: true, hidden: false })), 2, last.width)),
          mustFail("the wrong version at 320px", () => expectOneDiagram(last.svgs, last.imgs, 320))].join("; ");
    },
  },
  {
    name: "Remove Blank Pages (detection, choices, saving)",
    page: RBP,
    vendor: [PDFJS, PDFJS_WORKER, PDFLIB],
    async run(page, lang, ctl) {
      const t = RBP_TEXT[lang];
      await rbpWatchLive(page);
      await rbpLoad(page);
      await rbpDone(page);
      const conservative = await rbpState(page);
      const said = await page.evaluate(() => window.__live);
      expectMarks(conservative, 0, lang);
      expectCards(conservative, lang);
      expect(conservative.signed, "the signature field didn't bring the signed warning");
      expect(conservative.liveAttr === "polite", `the live region is aria-live ${conservative.liveAttr}`);
      expectLive(said, lang, 2);
      // Each higher sensitivity adds suggestions and says the new total once.
      const levels = [conservative];
      for (const [i, level] of [[1, "balanced"], [2, "aggressive"]]) {
        await page.evaluate(() => { window.__live = []; });
        await page.selectOption("#sensitivity", level);
        const st = await rbpState(page);
        expectMarks(st, i, lang);
        const n = RBP_PAGES.filter((x) => x.expect[i]).length;
        const once = await page.evaluate(() => window.__live);
        expect(once.length === 1 && once[0] === rbpFill(t.totalMany, n), `after choosing ${level} the live region said ${JSON.stringify(once)}`);
        levels.push(st);
      }
      const monotonic = levels.every((st, i) => i === 0 || levels[i - 1].pages.every((p, k) => !p.checked || st.pages[k].checked));
      expect(monotonic, "raising the sensitivity unmarked a page");
      // Manual choices: keep page 3 (suggested at More aggressive), remove page 1; they survive every sensitivity.
      await page.click("#pageCheck3");
      await page.click("#pageCheck1");
      const manual = [];
      for (const level of ["conservative", "balanced", "aggressive"]) {
        await page.selectOption("#sensitivity", level);
        const st = await rbpState(page);
        manual.push([st.pages[0], st.pages[2]]);
      }
      const expectManual = (m) => expect(m.every(([one, three]) => one.state === "manual-remove" && one.checked && one.stateText === t.chosenRemove &&
        three.state === "manual-keep" && !three.checked && three.stateText === t.chosenKeep), `manual choices changed with the sensitivity: ${JSON.stringify(m.map(([a, b]) => [a.state, b.state]))}`);
      expectManual(manual);
      // Save works: some pages marked, some kept.
      const some = await rbpState(page);
      expectSaveState(some, lang, "ok");
      // Nothing marked (every mark cleared by hand): Save disabled, the reason shown and described, no download.
      await page.evaluate(() => { window.__live = []; });
      for (let n = 1; n <= RBP_PAGES.length; n++) await page.uncheck(`#pageCheck${n}`);
      const none = await rbpState(page);
      expect(none.pages.every((p) => !p.checked) && none.live === t.totalNone, `with every mark cleared: ${none.live}`);
      expectSaveState(none, lang, "none");
      let downloads = 0;
      page.on("download", () => downloads++);
      await page.click("#saveBtn", { force: true });
      // Every page marked: disabled again, with the other reason.
      for (let n = 1; n <= RBP_PAGES.length; n++) await page.check(`#pageCheck${n}`);
      await page.waitForTimeout(300);
      const all = await rbpState(page);
      expectSaveState(all, lang, "all");
      const expectBlocked = (st, d) => expect(st.saveDisabled && st.saveNote === t.allSelected && d === 0, `with every page marked: disabled ${st.saveDisabled}, note "${st.saveNote}", ${d} downloads`);
      await page.click("#saveBtn", { force: true });
      await page.waitForTimeout(300);
      expectBlocked(all, downloads);
      // Unmarking one page enables it again and clears the note.
      await page.uncheck("#pageCheck1");
      expectSaveState(await rbpState(page), lang, "ok");
      const saveErrorRole = await page.getAttribute("#saveError", "role");
      expect(saveErrorRole === "alert", "the save error isn't role=alert");
      // Remove pages 2, 4 (faint header "Draft header") and 5; save; reopen with pdf.js.
      for (let n = 1; n <= RBP_PAGES.length; n++) await page.uncheck(`#pageCheck${n}`);
      for (const n of [2, 4, 5]) await page.check(`#pageCheck${n}`);
      const total = await page.textContent("#liveStatus");
      expect(total === rbpFill(t.totalMany, 3), `the running total says "${total}"`);
      const [download] = await Promise.all([page.waitForEvent("download"), page.click("#saveBtn")]);
      const out = (await readFile(await download.path())).toString("base64");
      const saved = await page.evaluate(RBP_STREAM_TEXT, out);
      const expectSaved = (sv) => {
        expect(sv.pages === RBP_PAGES.length - 3, `the saved PDF has ${sv.pages} pages, not ${RBP_PAGES.length - 3}`);
        expect(sv.texts[0].includes("Quarterly report") && sv.texts[1] === "3", `the saved pages are in the wrong order: ${JSON.stringify(sv.texts.slice(0, 3))}`);
        expect(!sv.streams.includes("Draft header") && !/4472616674/i.test(sv.streams), "the removed page's text is still inside the saved file");
      };
      expectSaved(saved);
      expect(download.suggestedFilename() === "report" + t.suffix, `the download is called ${download.suggestedFilename()}`);
      return `at ${t.sens.join(" / ")}: ${levels.map((st) => st.pages.filter((p) => p.checked).length).join(" / ")} of ${RBP_PAGES.length} pages marked as expected (${RBP_PAGES.map((x) => x.what).join(", ")}); ` +
        `the four with hidden content kept with the note; monotonic; one live update per change ("${said[said.length - 1]}"); manual choices survive every sensitivity; ` +
        `Save disabled with its reason shown and described when nothing or every page is marked, and enabled again when that changes; saved ${saved.pages} pages, reopened with pdf.js, the removed page's text gone from the file; ` +
        [mustFail("a page marked at the wrong sensitivity", () => expectMarks({ ...conservative, pages: conservative.pages.map((p, i) => (i === 2 ? { ...p, checked: true } : p)) }, 0, lang)),
          mustFail("a hidden-content page without its note", () => expectMarks({ ...conservative, pages: conservative.pages.map((p, i) => (i === 6 ? { ...p, note: "" } : p)) }, 0, lang)),
          mustFail("a card named after its state", () => expectCards({ ...conservative, pages: conservative.pages.map((p, i) => (i === 1 ? { ...p, name: p.stateText } : p)) }, lang)),
          mustFail("a state shown by colour only", () => expectCards({ ...conservative, pages: conservative.pages.map((p, i) => (i === 1 ? { ...p, icons: 0 } : p)) }, lang)),
          mustFail("a button inside a card", () => expectCards({ ...conservative, pages: conservative.pages.map((p, i) => (i === 1 ? { ...p, buttons: 1 } : p)) }, lang)),
          mustFail("one live update per thumbnail", () => expectLive([...Array(10).fill(lang === "en" ? "Checking page 1 of 10" : "Revisando la página 1 de 10"), ...said], lang, 2)),
          mustFail("a manual choice overwritten by the sensitivity", () => expectManual([[manual[0][0], { ...manual[0][1], state: "auto-remove", checked: true }]])),
          mustFail("saving with every page marked", () => expectBlocked({ ...all, saveDisabled: false }, 1)),
          mustFail("Save enabled with nothing marked", () => expectSaveState({ ...none, saveDisabled: false }, lang, "none")),
          mustFail("the reason not shown", () => expectSaveState({ ...all, saveNoteShown: false }, lang, "all")),
          mustFail("the reason not read with the button", () => expectSaveState({ ...none, saveDescribed: false }, lang, "none")),
          mustFail("Save left disabled when it can save", () => expectSaveState({ ...some, saveDisabled: true }, lang, "ok")),
          mustFail("the removed page's text left in the file", () => expectSaved({ ...saved, streams: saved.streams + "Draft header" })),
          mustFail("a page too many", () => expectSaved({ ...saved, pages: saved.pages + 1 }))].join("; ");
    },
  },
  {
    name: "Remove Blank Pages (password, signature warning, cancel, replace)",
    page: RBP,
    vendor: [PDFJS, PDFJS_WORKER, PDFLIB],
    async run(page, lang) {
      const t = RBP_TEXT[lang];
      // Counts preview URLs made and released.
      await page.evaluate(() => {
        window.__urls = { made: 0, freed: 0 };
        const make = URL.createObjectURL, free = URL.revokeObjectURL;
        URL.createObjectURL = (b) => { window.__urls.made++; return make(b); };
        URL.revokeObjectURL = (u) => { window.__urls.freed++; return free(u); };
      });
      const results = {};
      for (const kind of ["password", "owner-only"]) {
        await rbpLoad(page, kind, kind + ".pdf");
        await page.waitForFunction(() => document.getElementById("errorMsg").textContent !== "", null, { timeout: 20000 });
        const st = await rbpState(page);
        results[kind] = st;
        expect(st.error === t.password && !st.pages.length && !st.actions, `${kind}: "${st.error}", ${st.pages.length} pages`);
      }
      const errorRole = await page.getAttribute("#errorMsg", "role");
      expect(errorRole === "alert", "the load error isn't role=alert");
      // A file that isn't a PDF.
      await page.setInputFiles("#fileInput", { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
      expect((await rbpState(page)).error === t.notPdf, "a text file wasn't refused");
      // The signature warning is up before the first page is checked.
      await page.evaluate(() => {
        window.__signedFirst = null;
        new MutationObserver(() => { if (window.__signedFirst === null && document.querySelector("#pageList > li")) window.__signedFirst = !document.getElementById("signedNote").hidden; })
          .observe(document.getElementById("pageList"), { childList: true });
      });
      await rbpLoad(page);
      await rbpDone(page);
      const signedFirst = await page.evaluate(() => window.__signedFirst);
      const signedText = await page.textContent("#signedNote");
      expect(signedFirst === true && signedText === t.signed, `the signed warning was shown before the pages: ${signedFirst} ("${signedText}")`);
      // Replace: the question; dismissing keeps the PDF, accepting replaces it.
      let asked = "";
      page.once("dialog", (d) => { asked = d.message(); d.dismiss(); });
      await rbpLoad(page, "unsigned", "other.pdf");
      await page.waitForTimeout(400);
      const kept = await rbpState(page);
      expect(asked === t.replace && kept.pages.length === RBP_PAGES.length && kept.signed, `replace dismissed: asked "${asked}", ${kept.pages.length} pages`);
      page.once("dialog", (d) => d.accept());
      await rbpLoad(page, "unsigned", "other.pdf");
      await rbpDone(page);
      const replaced = await rbpState(page);
      expect(!replaced.signed && replaced.pages.length === RBP_PAGES.length, `after replacing, the signed warning is ${replaced.signed}`);
      // Cancel a long PDF part way: everything is released and nothing more is added.
      page.once("dialog", (d) => d.accept());
      await rbpLoad(page, "long", "long.pdf", 240);
      await page.waitForFunction(() => document.querySelectorAll("#pageList > li").length >= 3, null, { timeout: 30000 });
      await page.click("#cancelBtn");
      await page.waitForTimeout(800);
      const cancelled = { ...(await rbpState(page)), urls: await page.evaluate(() => window.__urls) };
      const expectCancelled = (c) => expect(!c.pages.length && !c.progress && !c.actions && c.live === t.stopped && c.urls.made === c.urls.freed &&
        c.frame === "idle" && c.dropzoneShown && c.focus === "fileInput" && c.fileStatus === "",
        `after cancelling: ${c.pages.length} pages, progress ${c.progress}, live "${c.live}", preview URLs made ${c.urls.made}, freed ${c.urls.freed}, frame ${c.frame}, focus ${c.focus}`);
      expectCancelled(cancelled);
      return `password and owner-only encryption refused with the message; a text file refused; the signed warning shown before any page; replace asks first ("${asked}"), dismissing keeps the PDF; ` +
        `cancelling a 240-page PDF stops it, clears the list, frees all ${cancelled.urls.made} preview URLs and goes back to the upload zone with focus on it; ` +
        [mustFail("the password message missing", () => expect(results.password.error === "x", "")),
          mustFail("a preview URL not freed", () => expectCancelled({ ...cancelled, urls: { ...cancelled.urls, freed: cancelled.urls.freed - 1 } })),
          mustFail("pages left after cancelling", () => expectCancelled({ ...cancelled, pages: [{}] })),
          mustFail("focus left on the page after cancelling", () => expectCancelled({ ...cancelled, focus: "BODY" }))].join("; ");
    },
  },
  {
    name: "Remove Blank Pages (start over)",
    page: RBP,
    vendor: [PDFJS, PDFJS_WORKER, PDFLIB],
    async run(page, lang) {
      const t = RBP_TEXT[lang];
      await page.evaluate(() => {
        window.__urls = { made: 0, freed: 0 };
        const make = URL.createObjectURL, free = URL.revokeObjectURL;
        URL.createObjectURL = (b) => { window.__urls.made++; return make(b); };
        URL.revokeObjectURL = (u) => { window.__urls.freed++; return free(u); };
      });
      const empty = await rbpState(page);
      const expectEmpty = (st, when) => expect(st.startOver === null && !st.pages.length && !st.actions && !st.signed && !st.progress && st.error === "" && st.live === "" &&
        st.sensitivity === "conservative" && st.dropzone === empty.dropzone && st.saveNote === "" &&
        st.frame === "idle" && st.dropzoneShown && st.fileStatus === "", `${when}: ${JSON.stringify({ ...st, pages: st.pages.length })}`);
      expect(empty.startOver === null, "Start over is shown before any PDF");
      // While checking a long PDF: Start over is there, and it stops the checking and empties the page.
      await page.selectOption("#sensitivity", "balanced");
      await rbpLoad(page, "long", "long.pdf", 240);
      await page.waitForFunction(() => document.querySelectorAll("#pageList > li").length >= 3, null, { timeout: 30000 });
      const checking = await rbpState(page);
      expect(checking.startOver === t.startOver && checking.startOverType === "button" && checking.progress && checking.saveDisabled,
        `while checking: Start over "${checking.startOver}" (type ${checking.startOverType}), progress ${checking.progress}, Save disabled ${checking.saveDisabled}`);
      await page.click("#startOverBtn");
      await page.waitForTimeout(800);
      const stopped = { ...(await rbpState(page)), urls: await page.evaluate(() => window.__urls) };
      expectEmpty(stopped, "after Start over while checking");
      expect(stopped.focus === "fileInput" && stopped.urls.made === stopped.urls.freed, `after Start over: focus on ${stopped.focus}, preview URLs made ${stopped.urls.made}, freed ${stopped.urls.freed}`);
      // A finished run with choices: change the sensitivity, choose by hand, start over, load the same file: like a fresh load.
      await rbpLoad(page);
      await rbpDone(page);
      const fresh = await rbpState(page);
      expect(fresh.frame === "active" && !fresh.dropzoneShown && fresh.focus === "sensitivity" && fresh.fileStatus.includes("report.pdf"),
        `a loaded PDF: frame ${fresh.frame}, upload zone shown ${fresh.dropzoneShown}, focus on ${fresh.focus}, "${fresh.fileStatus}"`);
      await page.selectOption("#sensitivity", "aggressive");
      await page.click("#pageCheck1");
      await page.click("#pageCheck2");
      await page.click("#startOverBtn");
      const after = await rbpState(page);
      expectEmpty(after, "after Start over with choices");
      await rbpLoad(page);
      await rbpDone(page);
      const again = await rbpState(page);
      const comparable = (st) => JSON.stringify({ pages: st.pages.map((p) => [p.state, p.checked, p.note]), signed: st.signed, sensitivity: st.sensitivity, live: st.live, save: [st.saveDisabled, st.saveNote], notes: st.notes });
      const expectSame = (a, b) => expect(comparable(a) === comparable(b), `the second load differs from a fresh one: ${comparable(b)} vs ${comparable(a)}`);
      expectSame(fresh, again);
      // Another file after Start over: no warning or note from the first one is left.
      await page.click("#startOverBtn");
      await rbpLoad(page, "unsigned", "other.pdf");
      await rbpDone(page);
      const other = await rbpState(page);
      expect(!other.signed && other.fileStatus.includes("other.pdf") && !other.fileStatus.includes("report.pdf"), `another file after Start over: signed ${other.signed}, "${other.fileStatus}"`);
      return `Start over hidden with no PDF; there while checking (a real button, Save disabled until done); it stops the checking, empties the page, puts the sensitivity back to ${t.sens[0]}, ` +
        `focuses the file picker and frees every preview URL; a loaded PDF turns the frame active with focus on the sensitivity; after manual choices and a sensitivity change, loading the same file again is identical to a fresh load; another file carries nothing over; ` +
        [mustFail("Start over shown with no PDF", () => expectEmpty({ ...after, startOver: t.startOver }, "test")),
          mustFail("the sensitivity not reset", () => expectEmpty({ ...after, sensitivity: "aggressive" }, "test")),
          mustFail("a page left after Start over", () => expectEmpty({ ...after, pages: [{}] }, "test")),
          mustFail("the frame still active after Start over", () => expectEmpty({ ...after, frame: "active" }, "test")),
          mustFail("a manual choice surviving Start over", () => expectSame(fresh, { ...again, pages: again.pages.map((p, i) => (i === 0 ? { ...p, state: "manual-remove", checked: true } : p)) }))].join("; ");
    },
  },
  {
    name: "Remove Blank Pages (layout and structure)",
    page: RBP,
    vendor: [PDFJS, PDFJS_WORKER, PDFLIB],
    async run(page, lang) {
      const s = await page.evaluate(RBP_STRUCTURE);
      expectRbpStructure(s, lang);
      const steps = s.steps;
      const saveLabel = (await page.textContent("#saveBtn")).trim();
      expect(saveLabel === RBP_TEXT[lang].save, `the save button says "${saveLabel}", not "${RBP_TEXT[lang].save}"`);
      expect(lang === "en" ? steps[0] === "Add a PDF to preview its pages." : steps[0] === "Añade un PDF para ver sus páginas.", `step 1 is "${steps[0]}"`);
      await rbpLoad(page);
      await rbpDone(page);
      // The focus ring surrounds the card when its checkbox has keyboard focus.
      await page.focus("#sensitivity");
      for (let i = 0; i < 40; i++) { await page.keyboard.press("Tab"); if (await page.evaluate(() => document.activeElement.id === "pageCheck1")) break; }
      const ring = await page.evaluate(() => { const card = document.activeElement.closest(".page-card"); const cs = getComputedStyle(card); return card ? cs.outlineStyle + " " + cs.outlineWidth : ""; });
      expect(ring === "solid 3px", `the focused card's ring is "${ring}"`);
      await page.keyboard.press("Space");
      const toggled = await page.evaluate(() => document.getElementById("pageCheck1").checked);
      expect(toggled, "Space on the focused card didn't mark it");
      // 320 CSS px (200% zoom of a 640px window): no sideways scroll with the pages shown.
      const widths = [];
      for (const width of [1280, 390, 320]) {
        await page.setViewportSize({ width, height: 800 });
        widths.push([width, await waOverflow(page)]);
      }
      for (const [w, px] of widths) expectNoOverflow(px, `${w}px with the pages shown`);
      // Without JavaScript the page and its Help and details block still work.
      const noJs = await page.context().browser().newContext({ javaScriptEnabled: false });
      await noJs.route("**/*", async (route) => { const url = route.request().url(); return url.startsWith(SITE + "/") ? route.fulfill(await localFile(url)) : route.abort(); });
      const plain = await noJs.newPage();
      await plain.goto(SITE + (lang === "es" ? "/es" : "") + RBP, { waitUntil: "load" });
      await plain.click("details.more > summary");
      const plainOpen = await plain.evaluate(() => ({ open: document.querySelector("details.more").open, faq: document.querySelectorAll("details.more .faq-item").length }));
      await noJs.close();
      expect(plainOpen.open && plainOpen.faq === 6, `without JavaScript the block opened ${plainOpen.open} with ${plainOpen.faq} FAQ items`);
      const faq = await page.evaluate(() => {
        const visible = [...document.querySelectorAll("details.more .faq-item")].map((el) => [el.children[0].textContent.trim(), el.children[1].textContent.trim()]);
        const graph = [...document.querySelectorAll('script[type="application/ld+json"]')].flatMap((x) => JSON.parse(x.textContent)["@graph"] || []);
        return { visible, jsonld: graph.find((x) => x["@type"] === "FAQPage").mainEntity.map((x) => [x.name, x.acceptedAnswer.text]) };
      });
      expect(faq.visible.length === 6 && JSON.stringify(faq.visible) === JSON.stringify(faq.jsonld), "the FAQ differs from the FAQPage JSON-LD");
      return `breadcrumb, H1, description, the tool in the page frame, How it works (3 steps, guide link under them) and 4 Related tools tiles, Share this tool, one closed Help and details, footer last; ` +
        `the sensitivity select labelled and described; the page list a plain <ul>; the focused card has a 3px ring and Space marks it; no sideways scroll at 1280, 390 and 320px; works without JavaScript; FAQ equals the JSON-LD; ` +
        [mustFail("the share block after the collapsed block", () => expectRbpStructure({ ...s, inOrder: false }, lang)),
          mustFail("a fourth step", () => expectRbpStructure({ ...s, steps: [...s.steps, "x"] }, lang)),
          mustFail("two collapsed blocks", () => expectRbpStructure({ ...s, details: 2 }, lang)),
          mustFail("the list with role=grid", () => expectRbpStructure({ ...s, listRole: "grid" }, lang)),
          mustFail("the guide link inside the block", () => expectRbpStructure({ ...s, guideInDetails: true }, lang)),
          mustFail("no overflow-anchor rule", () => expectRbpStructure({ ...s, anchorOff: false }, lang)),
          mustFail("a 400px element at 320 px", () => expectNoOverflow(80, "test")),
          mustFail("Keep all still on the page", () => expectRbpStructure({ ...s, html: s.html + `<button>${RBP_TEXT[lang].removedKeepAll}</button>` }, lang))].join("; ");
    },
  },
  ...SHARE_TOOL_PAGES.map(shareCommonCase),
  ...FRAME_MANIFEST_PAGES.map(frameSharedCase),
  MERGE_SHARE_CASE,
  {
    name: "Remove Blank Pages (share this tool)",
    page: RBP,
    vendor: [PDFJS, PDFJS_WORKER, PDFLIB],
    async run(page, lang, ctl) {
      const t = RBP_TEXT[lang], s = WA_SHARE[lang];
      // The share script on every page that carries it is the generated copy of assets/share/share-tool.js.
      const blocks = [];
      for (const path of SHARE_TOOL_PAGES) for (const l of ["en", "es"]) blocks.push([`${l === "es" ? "/es" : ""}${path}`, sharePageScript(await sharePageHtml(path, l))]);
      const expectSame = (b) => expectScriptFromSource(b);
      expectSame(blocks);
      await page.click("#shareMenu > summary");
      const st = await waShareState(page);
      const want = waShareHrefs(t.url, t.title);
      const bad = st.items.filter((i) => i.kind !== "copy" && i.href !== want[i.kind]);
      const kinds = st.items.map((i) => i.kind);
      const expectRow = (st, bad, kinds) => expect(JSON.stringify(kinds) === JSON.stringify(WA_SHARE_ORDER) && !bad.length && st.summaryName === s.toggle,
        `share list ${kinds.join(", ")}; wrong links ${bad.map((i) => i.kind + " " + i.href).join(", ")}; named "${st.summaryName}"`);
      expectRow(st, bad, kinds);
      // The page's own state (file name, choices) never reaches a share link.
      await rbpLoad(page, "unsigned", "Secret-Contract.pdf");
      await rbpDone(page);
      const hrefs = await page.evaluate(() => [...document.querySelectorAll("#shareList a")].map((a) => a.href).join(" "));
      expect(!/Secret|Contract|pageCheck|report/i.test(hrefs), "a share link carries the file name or a choice");
      expect(!waOutside(ctl.requests).length, `requests to another host: ${waOutside(ctl.requests).join(", ")}`);
      // Hover opens it on a pointer device; on a touch device with navigator.share one button replaces the list.
      await page.evaluate(() => { document.getElementById("shareMenu").open = false; });
      await page.mouse.move(5, 5);
      await waMouseTo(page, "#shareMenu > summary");
      await page.waitForTimeout(WA_HOVER_OPEN * 2);
      const hovered = (await waMenu(page)).open;
      expect(hovered, "hover didn't open the share list");
      const touch = await waShareContext(page.context().browser(), lang, { hasTouch: true, viewport: { width: 390, height: 800 } }, WA_SHARE_STUB, RBP);
      const tst = await waShareState(touch.page);
      await touch.context.close();
      expect(!tst.menuShown && tst.nativeShown, `touch with navigator.share: list shown ${tst.menuShown}, button ${tst.nativeShown}`);
      return `the share script equal to its source on all ${blocks.length} pages that carry it; 8 options in order, each href built from ${t.url} and the H1; no file name or choice in any link; ` +
        `no outside request; hover opens the list; the Web Share button on touch; ` +
        [mustFail("a different share script", () => expectSame([...blocks.slice(0, 3), [blocks[3][0], blocks[3][1] + " "]])),
          mustFail("the WhatsApp tool's address shared", () => expectRow(st, [{ kind: "x", href: waShareHrefs(s.url, s.title).x }], kinds))].join("; ");
    },
  },
  {
    name: "Remove Blank Pages guide (diagram)",
    page: RBP_GUIDE,
    vendor: [],
    async run(page, lang) {
      const seen = [];
      let last;
      for (const width of [320, 375, 560, 639, 640, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(50);
        const svgs = await page.evaluate(() => [...document.querySelectorAll("figure.rbp-flow svg")].map((x) => ({
          cls: x.getAttribute("class"), shown: getComputedStyle(x).display !== "none", hidden: x.getAttribute("aria-hidden") === "true", role: x.getAttribute("role"), label: x.getAttribute("aria-label") })));
        const snap = await page.locator("figure.rbp-flow").ariaSnapshot();
        const imgs = (snap.match(/- img\b/g) || []).length;
        expectOneDiagram(svgs, imgs, width, "rbp-flow");
        expectNoOverflow(width === 320 ? await waOverflow(page) : 0, "guide diagram");
        seen.push(`${width}px ${svgs.find((x) => x.shown).cls.replace("rbp-flow-", "")}`);
        last = { svgs, imgs, width };
      }
      const label = last.svgs[0].label;
      const want = lang === "en" ? "Diagram showing a PDF being checked for blank pages, the user reviewing the suggested removals, and a new PDF saved with the selected pages removed."
        : "Diagrama que muestra un PDF revisado para detectar páginas en blanco, al usuario comprobando las eliminaciones sugeridas y un nuevo PDF guardado sin las páginas seleccionadas.";
      expect(label === want, `the diagram's aria-label is "${label}"`);
      // It shows a person's choice the way the tool does: one "Remove page" checkbox per suggested page,
      // unticked on the page kept and ticked on the page removed, and no Keep/Remove pair.
      const expectReview = (svgReview) => {
        for (const r of svgReview) {
          expect(r.labels.length === 2 && r.labels.every((w) => w === (lang === "en" ? "Remove page" : "Eliminar página")), `the review stage labels are ${r.labels.join(" / ")} in ${r.cls}`);
          expect(!r.words.some((w) => /^(Keep|Remove|Conservar|Eliminar)$/.test(w)), `the old Keep/Remove labels are still there in ${r.cls}`);
          expect(r.boxes.join(",") === "false,true", `the checkboxes are ${r.boxes.join(",")} in ${r.cls} (want unticked, then ticked)`);
        }
      };
      const review = await page.evaluate(() => [...document.querySelectorAll("figure.rbp-flow svg")].map((svg) => {
        const boxes = [...svg.querySelectorAll("rect[width='13'][height='13']")];
        return { cls: svg.getAttribute("class"), words: [...svg.querySelectorAll("text")].map((x) => x.textContent),
          labels: boxes.map((b) => { const t = b.nextElementSibling?.tagName === "path" ? b.nextElementSibling.nextElementSibling : b.nextElementSibling; return t ? t.textContent : ""; }),
          boxes: boxes.map((b) => b.getAttribute("fill") !== "none" && b.nextElementSibling?.tagName === "path") };
      }));
      expectReview(review);
      const tiny = await page.evaluate(() => [...document.querySelectorAll("figure.rbp-flow svg text")].filter((x) => Number(x.getAttribute("font-size")) < 12).length);
      expect(!tiny, `${tiny} diagram labels under 12px`);
      // Every label stays inside its panel, in the wide and the stacked version (the longest ES note included).
      const overflow = [];
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 });
        overflow.push(...(await page.evaluate(() => {
          const svg = [...document.querySelectorAll("figure.rbp-flow svg")].find((x) => getComputedStyle(x).display !== "none");
          const panels = [...svg.querySelectorAll("rect[rx='10']")].map((x) => x.getBBox());
          return [...svg.querySelectorAll("text")].map((t) => {
            const b = t.getBBox(), box = panels.find((q) => b.x >= q.x && b.x <= q.x + q.width && b.y >= q.y && b.y <= q.y + q.height);
            return { text: t.textContent, over: box ? Math.round(b.x + b.width - (box.x + box.width - 6)) : 0, where: svg.getAttribute("class") };
          });
        })));
      }
      const expectFit = (rows) => { const bad = rows.filter((r) => r.over > 0); expect(!bad.length, `labels past their panel: ${bad.map((r) => `"${r.text}" by ${r.over}px in ${r.where}`).join(", ")}`); };
      expectFit(overflow);
      // The stage 2 note is two text lines that must read as one complete sentence, in both versions (EN and ES alike).
      const NOTE = { en: "Two pages look blank. You choose for each one", es: "Dos páginas parecen en blanco. Tú eliges en cada una" };
      const notes = await page.evaluate(() => [...document.querySelectorAll("figure.rbp-flow svg")].map((svg) => {
        const t = [...svg.querySelectorAll("text")].map((x) => x.textContent);
        const i = t.findIndex((x) => /^(Two pages|Dos páginas)/.test(x));
        return i < 0 ? "" : `${t[i]} ${t[i + 1]}`;
      }));
      const expectNote = (got) => expect(got.length === 2 && got.every((x) => x === NOTE[lang]), `the stage 2 note reads ${JSON.stringify(got)}, not "${NOTE[lang]}"`);
      expectNote(notes);
      return `exactly one diagram exposed (${seen.join(", ")}), the approved aria-label, one Remove page checkbox per suggested page (unticked, then ticked), no label under 12px, every label inside its panel (wide and stacked), the stage 2 note one complete sentence in both versions, no sideways scroll at 320px; ` +
        [mustFail("both diagrams exposed", () => expectOneDiagram(last.svgs.map((x) => ({ ...x, shown: true, hidden: false })), 2, last.width, "rbp-flow")),
          mustFail("a label past its panel", () => expectFit([...overflow, { text: "x", over: 3, where: "test" }])),
          mustFail("the old Keep/Remove pair", () => expectReview(review.map((r) => ({ ...r, words: [...r.words, lang === "en" ? "Keep" : "Conservar"] })))),
          mustFail("both boxes ticked", () => expectReview(review.map((r) => ({ ...r, boxes: [true, true] })))),
          mustFail("the old half-sentence note", () => expectNote(lang === "es" ? ["Dos páginas parecen Tú eliges en cada una", "Dos páginas parecen Tú eliges en cada una"] : ["Two pages look Tú eliges", "x"])),
          mustFail("the wrong version at 320px", () => expectOneDiagram(last.svgs, last.imgs, 320, "rbp-flow"))].join("; ");
    },
  },
  {
    name: "Page frame (WhatsApp link generator)",
    page: WA,
    vendor: [LIBPHONE, QRJS, INTER_LATIN],
    async run(page, lang) {
      // The frame script is one block, byte for byte the same on the four pilot pages.
      const blocks = await Promise.all(FRAME_PAGES.map(async (p) => { const h = await readFile(`${REPO_ROOT}${p}index.html`, "utf-8");
        const a = h.indexOf("// Orisod frame: start"), b = h.indexOf("// Orisod frame: end"); return a > 0 && b > a ? h.slice(a, b) : ""; }));
      const expectSameFrame = (b) => expect(b[0] && b.every((x) => x === b[0]), "the frame script differs between the pilot pages");
      expectSameFrame(blocks);
      const out = await frameCommon(page, lang);
      // Send to: at 390 px both options fit without a wrapped label or sideways scroll.
      await page.setViewportSize({ width: 390, height: 844 });
      const mode = await page.evaluate(() => [...document.querySelectorAll(".mode button")].map((b) => {
        const r = b.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(b);
        return { lines: range.getClientRects().length, w: r.width, right: r.right, height: r.height, frame: b.closest(".tool").getBoundingClientRect().right };
      }));
      const expectMode = (m) => expect(m.every((b) => b.lines === 1 && b.right <= b.frame + 0.5 && b.height >= 48), `Send to at 390 px: ${JSON.stringify(m)}`);
      expectMode(mode);
      out.push(`Send to at 390 px: ${mode.length} options, each label on one line inside the frame, ${Math.round(mode[0].height)} px high`);
      await page.setViewportSize({ width: 1280, height: 900 });
      // Two states: idle until something is typed; the QR code makes the frame grow (animated), and reduced motion is instant.
      await page.reload();
      await page.evaluate(() => document.getElementById("country-US").click());
      const idle = await page.getAttribute(".o-frame-top", "data-state");
      await page.fill("#phoneInput", "2025550123");
      await page.dispatchEvent("#phoneInput", "blur");
      const typed = await page.getAttribute(".o-frame-top", "data-state");
      expect(idle === "idle" && typed === "active", `the frame is "${idle}" before use and "${typed}" with a number, not idle then active`);
      const grow = async (reduce) => {
        await page.emulateMedia({ reducedMotion: reduce ? "reduce" : "no-preference" });
        await page.evaluate(() => { document.getElementById("qrPreview").replaceChildren(); });
        await page.waitForTimeout(500);
        await page.evaluate(() => document.querySelector(".o-frame-top").setAttribute("data-state", "idle"));
        return frameMotion(page, () => page.evaluate(() => { document.getElementById("qrBtn").click(); window.oFrameState("active"); }), null);
      };
      const animated = await grow(false), instant = await grow(true);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      expectFrameMotion(animated, "QR code");
      expectFrameInstant(instant, "QR code, reduced motion");
      out.push(`idle, then active with a number; the QR code grows the frame from ${Math.round(animated.before.h)} to ${Math.round(animated.after.h)} px through ${Math.round(animated.mid.h)} px (${animated.mid.frames} frames mid-change); instant under reduced motion`);
      await page.reload();
      out.push(await frameGuideLink(page));
      return out.join("; ") + "; " + [
        mustFail("a frame script that differs", () => expectSameFrame([...blocks.slice(0, 3), blocks[3] + " "])),
        mustFail("three tiles", () => expectTiles([{ href: "/x/", name: "x", icon: true, desc: false, h: 130, radius: "14px" }], lang, "test")),
        mustFail("a wrapped Send to label", () => expectMode([{ ...mode[0], lines: 2 }])),
        mustFail("a height that jumps", () => expectFrameMotion({ ...animated, mid: { ...animated.after, resizing: false } }, "test")),
        mustFail("an animation under reduced motion", () => expectFrameInstant(animated, "test")),
        mustFail("stacked panels at 1280 px", () => expectWideLayout({ ...instant, frameCount: 1, bodyClass: "o-frame", cols: 1, how: { w: 1 }, related: { w: 2 } }, "test")),
        mustFail("a faint tile icon", () => expectFrameContrast({ card: "rgb(26, 34, 54)", panel: "rgb(26, 34, 54)", heading: "rgb(255, 255, 255)", stepText: "rgb(255, 255, 255)",
          stepNum: "rgb(255, 255, 255)", stepCircle: "rgb(37, 99, 235)", guideText: "rgb(255, 255, 255)", guideLink: "rgb(255, 255, 255)", guideIcon: "rgb(255, 255, 255)",
          tileBg: "rgb(34, 44, 70)", tileName: "rgb(255, 255, 255)", tileIconBg: "rgb(34, 44, 70)", tileIcon: "rgb(60, 70, 100)", help: "rgb(255, 255, 255)",
          label: "rgb(255, 255, 255)", primaryText: "rgb(255, 255, 255)", primaryBg: "rgb(37, 99, 235)" }, "test")),
      ].join("; ");
    },
  },
  {
    name: "Page frame (Merge PDF)",
    page: "/merge-pdf/",
    vendor: ["/assets/vendor/pdf-lib/1.17.1/pdf-lib.min.js", PDFJS, PDFJS_WORKER, INTER_LATIN],
    worker: PDFJS_WORKER,
    async run(page, lang) {
      const out = await frameCommon(page, lang);
      const files = [
        { name: "a.pdf", mimeType: "application/pdf", buffer: fixturePdf("Fixture A", ["page 1", "page 2"]) },
        { name: "b.pdf", mimeType: "application/pdf", buffer: fixturePdf("Fixture B", ["page 1", "page 2", "page 3"]) },
        { name: "c.pdf", mimeType: "application/pdf", buffer: fixturePdf("Fixture C", ["page 1"]) }];
      // Idle: the drop zone, the related row visible on a laptop screen; in use: the file list grows the frame, animated.
      const idle = await page.evaluate(() => ({ drop: !!document.getElementById("dropzone").getClientRects().length,
        list: !!document.getElementById("fileList").getClientRects().length, rowTop: document.querySelector(".o-row").getBoundingClientRect().top }));
      expect(idle.drop && !idle.list && idle.rowTop < 900, `before use: drop zone ${idle.drop}, file list ${idle.list}, bottom row at ${idle.rowTop} px`);
      const animated = await frameMotion(page, () => page.setInputFiles("#fileInput", files), ".o-frame-top .o-when-active");
      expectFrameMotion(animated, "adding files");
      out.push(`before use only the drop zone (bottom row at ${Math.round(idle.rowTop)} px); adding 3 PDFs grows the frame from ${Math.round(animated.before.h)} to ${Math.round(animated.after.h)} px through ${Math.round(animated.mid.h)} px (${animated.mid.frames} frames mid-change), the list fading in after`);
      // Each row: order number, handle, thumbnail, name, pages and size, arrows and remove; then the actions.
      await page.waitForFunction(() => document.querySelectorAll(".file-thumb img").length === 3, null, { timeout: 15000 });
      const t = lang === "es" ? { pages: ["2 páginas", "3 páginas", "1 página"], add: "Añadir más archivos", start: "Empezar de nuevo", buttons: ["Subir a.pdf", "Bajar a.pdf", "Eliminar a.pdf"] }
        : { pages: ["2 pages", "3 pages", "1 page"], add: "Add more files", start: "Start over", buttons: ["Move a.pdf up", "Move a.pdf down", "Remove a.pdf"] };
      const rows = await page.evaluate(() => [...document.querySelectorAll("#fileList > li")].map((li) => ({ num: li.querySelector(".file-num").textContent,
        grip: !!li.querySelector(".file-grip svg"), thumb: li.querySelector(".file-thumb img")?.naturalWidth || 0, name: li.querySelector(".name").textContent,
        meta: li.querySelector(".file-meta").textContent, buttons: [...li.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")) })));
      const expectRows = (r) => {
        expect(r.length === 3 && r.every((x, i) => x.num === String(i + 1) && x.grip && x.thumb > 0 && x.meta.startsWith(t.pages[i] + " · ") && / KB$/.test(x.meta) && x.buttons.length === 3),
          `file rows: ${JSON.stringify(r)}`);
        expect(JSON.stringify(r[0].buttons) === JSON.stringify(t.buttons), `the first row's buttons are named ${JSON.stringify(r[0].buttons)}`);
      };
      expectRows(rows);
      const actions = await page.evaluate(() => ["addMoreBtn", "startOverBtn", "mergeBtn"].map((id) => { const b = document.getElementById(id);
        return { text: b.textContent.trim(), h: b.getBoundingClientRect().height, radius: getComputedStyle(b).borderTopLeftRadius }; }));
      expect(actions[0].text === t.add && actions[1].text === t.start && actions.every((a) => a.h === 48 && a.radius === "12px"), `actions: ${JSON.stringify(actions)}`);
      out.push(`rows ${rows.map((r) => `${r.num}. ${r.name} (${r.meta})`).join(", ")}, each with handle, thumbnail, arrows and remove; "${t.add}", "${t.start}" and Merge, 48 px with radius 12`);
      // Reorder: c to the top with the arrows, then a below b by dragging its handle; the merged PDF follows the list.
      await page.click('#fileList > li:nth-child(3) .move-up');
      await page.click('#fileList > li:nth-child(2) .move-up');
      await page.dragAndDrop('#fileList > li:nth-child(2) .file-grip', '#fileList > li:nth-child(3)', { targetPosition: { x: 20, y: 40 } });
      const order = await page.evaluate(() => [...document.querySelectorAll("#fileList .name")].map((n) => n.textContent));
      expect(order.join() === "c.pdf,b.pdf,a.pdf", `after the arrows and a drag the list reads ${order.join(", ")}`);
      await page.click("#mergeBtn");
      const link = page.locator(`#result a[download="c-${lang === "es" ? "unido" : "merged"}-orisod.pdf"]`);
      await settledMergeLink(page, link);
      const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), link.click()]);
      const merged = pdfText(await readFile(await download.path())).trim().split("\n");
      const want = ["Fixture C page 1", "Fixture B page 1", "Fixture B page 2", "Fixture B page 3", "Fixture A page 1", "Fixture A page 2"];
      expect(merged.join("|") === want.join("|"), `merged pages read ${JSON.stringify(merged)}`);
      out.push("arrows and a drag put c, b, a in order and the merged PDF follows it");
      // Remove, then Start over: back to the drop zone, focus on the file picker, nothing left.
      await page.click('#fileList > li:nth-child(1) button[aria-label$="c.pdf"]:last-child');
      const afterRemove = await page.evaluate(() => [...document.querySelectorAll("#fileList .name")].map((n) => n.textContent).join());
      await page.click("#startOverBtn");
      await page.waitForTimeout(800);
      const reset = await page.evaluate(() => ({ state: document.querySelector(".o-frame-top").getAttribute("data-state"), rows: document.querySelectorAll("#fileList > li").length,
        result: document.getElementById("result").children.length, focus: document.activeElement?.id, drop: !!document.getElementById("dropzone").getClientRects().length }));
      expect(afterRemove === "b.pdf,a.pdf" && reset.state === "idle" && !reset.rows && !reset.result && reset.focus === "fileInput" && reset.drop,
        `after removing c.pdf the list read "${afterRemove}"; Start over left ${JSON.stringify(reset)}`);
      out.push("remove takes one file out; Start over empties the tool, shows the drop zone and focuses the file picker");
      // Reduced motion: the same growth happens at once.
      await page.emulateMedia({ reducedMotion: "reduce" });
      const instant = await frameMotion(page, () => page.setInputFiles("#fileInput", files.slice(0, 2)), ".o-frame-top .o-when-active");
      await page.emulateMedia({ reducedMotion: "no-preference" });
      expectFrameInstant(instant, "adding files, reduced motion");
      out.push("instant under reduced motion");
      out.push(await frameGuideLink(page));
      return out.join("; ") + "; " + [
        mustFail("a row without its thumbnail", () => expectRows([{ ...rows[0], thumb: 0 }, rows[1], rows[2]])),
        mustFail("a frame that doesn't grow", () => expectFrameMotion({ ...animated, after: animated.before }, "test")),
        mustFail("a list shown before the fade", () => expectFrameMotion({ ...animated, mid: { ...animated.mid, opacity: 1 } }, "test")),
      ].join("; ");
    },
  },
  {
    name: "Tilt cards (Merge PDF Related tools)",
    page: "/merge-pdf/",
    vendor: [INTER_LATIN],
    async run(page, lang) { return tiltCards(page, lang, "/merge-pdf/"); },
  },
  {
    name: "Tilt cards (WhatsApp link generator Related tools)",
    page: WA,
    vendor: [LIBPHONE, QRJS, INTER_LATIN],
    async run(page, lang) { return tiltCards(page, lang, WA); },
  },
  {
    name: "Animated verb (Merge PDF)",
    page: "/merge-pdf/",
    vendor: [INTER_LATIN],
    async run(page, lang) {
      const out = [];
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.mouse.move(0, 0);
      // Idle, on a laptop: one verb in the upload zone, sized from --o-verb-size, looping, decorative.
      const wide = await verbState(page);
      expectVerb(wide, 96, "1280 px");
      expectVerbRunning(wide, "idle");
      const dark = VERB_CONTRAST(wide);
      await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
      const lightState = await verbState(page);
      expectVerb(lightState, 96, "1280 px, light");
      const light = VERB_CONTRAST(lightState);
      await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
      expect(dark.outline >= 3 && light.outline >= 3, `the verb's outline is ${dark.outline.toFixed(2)}:1 (dark) and ${light.outline.toFixed(2)}:1 (light) on its tile (want 3:1 or more)`);
      out.push(`1280 px: one 96 px verb (--o-verb-size), svg inset 8 px, radius 14, in the idle upload zone 12 px above its text, frame ${Math.round(wide.frame)} px; `
        + `outline ${dark.outline.toFixed(2)}:1 dark and ${light.outline.toFixed(2)}:1 light, its 0.7 lines ${dark.lines.toFixed(2)}:1 and ${light.lines.toFixed(2)}:1; o-v-mgl and o-v-mgr running`);
      // The keyboard never stops on it: Tab from the top of the page reaches the file picker without entering the verb.
      await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
      const stops = [];
      for (let i = 0; i < 120; i++) {
        await page.keyboard.press("Tab");
        const s = await page.evaluate(() => { const a = document.activeElement; return { id: a?.id || a?.tagName, inVerb: !!a?.closest?.(".o-v-vs") }; });
        stops.push(s);
        if (s.id === "fileInput") break;
      }
      expect(stops.at(-1).id === "fileInput" && !stops.some((s) => s.inVerb), `Tab from the top: ${stops.length} stops, the last ${stops.at(-1).id}, ${stops.filter((s) => s.inVerb).length} in the verb`);
      out.push(`${stops.length} Tab stops to the file picker, none in the verb`);
      // Narrower: 96 px at 768, 72 px at 390 and 320, no sideways scroll.
      const sizes = [];
      for (const w of [768, 390, 320]) {
        await page.setViewportSize({ width: w, height: 844 });
        await page.waitForTimeout(100);
        const s = await verbState(page);
        expectVerb(s, w <= 599 ? 72 : 96, `${w} px`);
        sizes.push(`${w} px: ${s.w} px, frame ${Math.round(s.frame)} px`);
      }
      out.push(sizes.join(", ") + ", no sideways scroll");
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.waitForTimeout(400);
      // In use: a file loaded, the frame active, the verb not rendered (and so not animating); Start over brings it back.
      await page.setInputFiles("#fileInput", [{ name: "a.pdf", mimeType: "application/pdf", buffer: fixturePdf("Fixture A", ["page 1"]) }]);
      await page.waitForFunction(() => document.querySelector(".o-frame-top").getAttribute("data-state") === "active");
      const active = await page.evaluate(() => { const v = document.querySelector(".o-v-vs"); return { shown: v.getClientRects().length > 0, anims: v.getAnimations({ subtree: true }).length }; });
      expect(!active.shown && active.anims === 0, `with a file loaded the verb is still rendered (${active.shown}) or animating (${active.anims})`);
      await page.click("#startOverBtn");
      await page.waitForTimeout(800);
      const back = await verbState(page);
      expectVerb(back, 96, "after Start over");
      expectVerbRunning(back, "after Start over");
      out.push("hidden and stopped with a file loaded, back and looping after Start over");
      // Reduced motion: the still pose, the same pixels at 0.3 s and 1.8 s, and no animation; without it the pixels change.
      await page.emulateMedia({ reducedMotion: "reduce" });
      const still = await verbFrames(page);
      const stillState = await verbState(page);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const moving = await verbFrames(page);
      expect(still.a.equals(still.b) && !stillState.anims.length, `reduced motion: the verb's pixels at ${still.times.join(" and ")} ms ${still.a.equals(still.b) ? "match" : "differ"}, ${stillState.anims.length} animations`);
      expect(!moving.a.equals(moving.b), `without reduced motion the verb's pixels at ${moving.times.join(" and ")} ms are the same: it doesn't move`);
      out.push(`reduced motion: identical pixels at ${still.times.join(" and ")} ms, no animation; without it they differ (${moving.times.join(" and ")} ms)`);
      return out.join("; ") + "; " + [
        mustFail("a verb of the wrong size", () => expectVerb({ ...wide, w: 72, h: 72 }, 96, "test")),
        mustFail("a verb a screen reader reads", () => expectVerb({ ...wide, hidden: null }, 96, "test")),
        mustFail("a focusable verb", () => expectVerb({ ...wide, tabIndex: 0 }, 96, "test")),
        mustFail("a verb over the text", () => expectVerb({ ...wide, overlap: true }, 96, "test")),
        mustFail("a verb in another colour", () => expectVerb({ ...wide, color: "rgb(255, 255, 255)" }, 96, "test")),
        mustFail("two verbs", () => expectVerb({ ...wide, count: 2 }, 96, "test")),
        mustFail("a verb that doesn't loop", () => expectVerbRunning({ ...wide, anims: [] }, "test")),
      ].join("; ");
    },
  },
  {
    // About: a page that is never framed (it isn't a tool), so this case stays valid through the whole frame rollout.
    name: "Pages without the page frame (Arial)",
    page: "/about/",
    vendor: [],
    async run(page) {
      const s = await page.evaluate(() => ({ frame: document.querySelectorAll(".o-frame-top, .o-tile, .o-row, .o-pr, .o-gears").length, body: document.body.className,
        regions: /<!-- frame(?:-row|\.js): start/.test(document.documentElement.outerHTML),
        font: getComputedStyle(document.body).fontFamily, bg: getComputedStyle(document.body).backgroundColor }));
      const expectPlain = (x) => expect(!x.frame && !x.regions && !/o-frame/.test(x.body) && /^Arial/.test(x.font) && x.bg === "rgb(11, 15, 26)",
        `a page without the frame: ${JSON.stringify(x)}`);
      expectPlain(s);
      return `no frame, no frame regions, ${s.font}, the old background; ${mustFail("a tile on a plain page", () => expectPlain({ ...s, frame: 1 }))}; ` +
        mustFail("the frame's generated row on a plain page", () => expectPlain({ ...s, regions: true }));
    },
  },
  ...geometryCases({ expect, mustFail, savedFrom, PDFJS, PDFJS_WORKER, PDFLIB }),
  ...formCases({ expect, mustFail, savedFrom, PDFJS, PDFJS_WORKER, PDFLIB }),
  EXIF_LINK_CASE,
  PDF_TO_JPG_LINK_CASE,
  HINDU_CASE,
  ISLAMIC_CASE,
  ...pageOutputCases({ expect, mustFail, savedFrom, docxLines, PDFJS, PDFJS_WORKER, PDFLIB, DOCX: "/assets/vendor/docx/9.7.1/index.iife.js" }),
  ...FIX_CASES,
];

async function runCase(browser, c, lang) {
  const context = await browser.newContext({ locale: lang === "es" ? "es-ES" : "en-US", acceptDownloads: true });
  const seen = { vendor: new Map(), requests: [], cdn: [], blocked: [], errors: [], warnings: [], workers: [] };
  let broken = c.broken ? c.broken(lang) : null;
  const stalled = [];
  let heldNow;
  const ctl = {
    requests: seen.requests,
    held: new Promise((resolve) => { heldNow = resolve; }),
    repair() {
      broken = null;
      for (const answer of stalled.splice(0)) answer();
    },
  };
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    seen.requests.push(url);
    if (url.startsWith(GOATCOUNTER)) return route.fulfill({ status: 204, body: "" });
    if (url.startsWith(SITE + "/")) {
      const path = new URL(url).pathname;
      if (broken && path === broken.path) {
        if (broken.mode === "404") {
          seen.vendor.set(path, 404);
          return route.fulfill({ status: 404, body: "not found", contentType: "text/plain" });
        }
        await new Promise((resolve) => { stalled.push(resolve); heldNow(); });
      }
      const res = await localFile(url);
      if (path.startsWith("/assets/vendor/")) seen.vendor.set(path, res.status);
      return route.fulfill(res).catch(() => {});
    }
    if (url.startsWith("data:") || url.startsWith("blob:")) return route.continue();
    if (Object.hasOwn(REMAINING_CDN, url)) {
      seen.cdn.push(url);
      return route.continue();
    }
    seen.blocked.push(url);
    return route.abort();
  });
  const path = (lang === "es" ? "/es" : "") + c.page;
  const openPage = async () => {
    const page = await context.newPage();
    page.on("worker", (w) => seen.workers.push(w.url()));
    page.on("pageerror", (e) => {
      const at = stackLocation(e.stack);
      seen.errors.push({ message: "page error: " + e.message, src: sourceOf(REPO_ROOT, at.url, at.line) });
    });
    page.on("console", (m) => {
      if (m.type() !== "error" && m.type() !== "warning") return;
      const loc = m.location();
      // Playwright's console line numbers are 0-based.
      const src = sourceOf(REPO_ROOT, loc.url, loc.url ? loc.lineNumber + 1 : 0);
      if (m.type() === "warning") return seen.warnings.push(m.text() + where(src));
      // The browser's own line for the file a case answers with a 404 on purpose.
      if (c.broken && loc.url === SITE + c.broken(lang).path && /\b404\b/.test(m.text())) return;
      if (c.missing && loc.url === SITE + path && /\b404\b/.test(m.text())) return;
      // The browser's own line for a failure a case makes on purpose (the Contact form's faked service and network failures).
      if (c.allowConsole && c.allowConsole(m.text(), loc.url)) return;
      // A resource that failed to load is named, at the line of the page that asked for it.
      const named = !src && loc.url ? ` (${loc.url})` : "";
      seen.errors.push({ message: "console error: " + m.text() + named, src: named ? referenceIn(REPO_ROOT, SITE + path, loc.url) : src });
    });
    return page;
  };
  const page = await openPage();
  ctl.freshPage = async () => {
    const fresh = await openPage();
    await fresh.goto(SITE + path, { waitUntil: "load", timeout: 60000 });
    return fresh;
  };
  let detail, failure, src = sourceOf(REPO_ROOT, SITE + path);
  try {
    if (c.broken && c.broken(lang).mode === "stall") await page.clock.install();
    await page.goto(SITE + path, { waitUntil: "load", timeout: 60000 });
    detail = await c.run(page, lang, ctl);
    const vendor = typeof c.vendor === "function" ? c.vendor(lang) : c.vendor;
    for (const v of vendor)
      expect(seen.vendor.get(v) === 200, `${v} wasn't loaded from /assets/vendor (status ${seen.vendor.get(v)})`);
    if (vendor.includes(JSPDF)) {
      const version = await page.evaluate(() => window.jspdf?.jsPDF?.version);
      expectJspdfVersion(version);
      detail += `; jsPDF ${version}, ${mustFail("another jsPDF version", () => expectJspdfVersion("2.5.1"))}`;
    }
    if (vendor.includes(AUTOTABLE))
      expect(await page.evaluate(() => typeof window.jspdf.jsPDF.API.autoTable === "function"), "autotable didn't attach doc.autoTable to jsPDF");
    if (c.noJspdf) {
      const global = await page.evaluate(() => typeof window.jspdf);
      expectNoJspdf(seen.requests, global);
      detail += `; no jsPDF or autotable requested, ${mustFail("a jsPDF request", () => expectNoJspdf([...seen.requests, SITE + JSPDF], global))}`;
    }
    if (c.vendorOneOf) {
      const got = c.vendorOneOf.filter((v) => seen.vendor.has(v));
      expect(got.length === 1 && seen.vendor.get(got[0]) === 200,
        `expected exactly one of ${c.vendorOneOf.join(", ")} from /assets/vendor, got ${got.map((v) => `${v} (${seen.vendor.get(v)})`).join(", ") || "none"}`);
      detail += `; picked ${got[0].split("/").pop()}`;
    }
    // A real Web Worker started straight from the vendored file (not a blob: wrapper,
    // and not PDF.js's main-thread fallback, which starts no worker at all).
    if (c.worker) expect(seen.workers.includes(SITE + c.worker), `no worker started from ${c.worker} (workers: ${seen.workers.join(", ") || "none"})`);
    if (c.blobWorker) expect(seen.workers.some((u) => u.startsWith(`blob:${SITE}/`)), `no blob: worker started on ${SITE} (workers: ${seen.workers.join(", ") || "none"})`);
    if (seen.blocked.length) src = referenceIn(REPO_ROOT, SITE + path, seen.blocked[0]);
    expect(!seen.blocked.length, `requests to outside hosts: ${seen.blocked.join(", ")}`);
    if (seen.errors.length) src = seen.errors.find((e) => e.src?.line)?.src || src;
    expect(!seen.errors.length, seen.errors.map((e) => e.message + where(e.src)).join("; "));
  } catch (e) {
    failure = e.message.replace(/\x1b\[[0-9;]*m/g, "").split("\n").map((l) => l.trimEnd()).filter(Boolean).slice(0, 6).join("\n        ");
    // When the operation itself failed (a timeout, say), name what the page saw too:
    // its errors, vendor files that didn't load and blocked requests.
    const seenToo = [
      ...seen.errors.map((x) => x.message + where(x.src)),
      ...[...seen.vendor].filter(([p, status]) => status !== 200 && p !== c.broken?.(lang).path).map(([p, status]) => `${p} answered ${status}`),
      ...(seen.blocked.length ? [`requests to outside hosts: ${seen.blocked.join(", ")}`] : []),
    ].filter((x) => !failure.includes(x));
    if (seenToo.length) failure += "\n        also seen: " + seenToo.join("; ");
    if (seen.errors.length) src = seen.errors.find((x) => x.src?.line)?.src || src;
  }
  await context.close();
  return { path, detail, failure, src, warnings: seen.warnings, cdn: [...new Set(seen.cdn)] };
}

// --group file-names runs only the "Download file names (...)" cases, --group frame only the shared page frame cases
// (FRAME_CASE_PREFIX, one per page in assets/frame/pages.json), --group image-formats only the image output format
// cases (FORMAT_CASES), --group frame-tools the behaviour cases of the tools moved into the frame from Batch 3 on
// (FRAME_TOOL_CASES), --group tool-results the
// ones that came from main's fixes #304 to #309 (RESULT_CASE), --group fixes the approved 2.0 fixes (FIX_CASES) and --group rest every other case: CI runs the ten groups as parallel jobs (check-smoke.yml). With
// none, every case runs; case names narrow it further.
const FRAME_TOOL_CASES = [...UPLOAD_FRAME_CASES, ...BATCH3_FIX_CASES, ...CONVERTER_FRAME_CASES, ...UTILITY_FRAME_CASES, ...EDITOR_FRAME_CASES, ...EDITOR7_FRAME_CASES, ...PDF_BUILDER_CASES, ...PDF_READER_CASES, ...PDF_ONE_CASES, ...PDF_PAGES_CASES, ...PDF_LAYOUT_CASES, ...PDF_OVERLAY_CASES, ...DOC_CONVERTER_CASES, ...HTML_FRAME_CASES, ...TWO_ZONE_CASES, ...PDF_EDIT_CASES, ...B16_CASES];
const RESULT_CASE = new RegExp(`\\((?:${["the selected area is the one cropped", "the download is as blurred as the preview",
  "photos upright, without their hidden data", "turned and cropped pages", "a PDF with text after a scan", "boxes, values and changes",
  "looks, other scripts, signatures", "the download link stays where it appears", "the download links stay where they appear",
  "Hindu dates", "Islamic dates, twice in a year"].join("|")})\\)$`);
const groupAt = process.argv.indexOf("--group");
const group = groupAt > -1 ? process.argv.splice(groupAt, 2)[1] : null;
const GROUPS = ["file-names", "frame", "image-formats", "frame-tools", "frame-tools-2", "share", "libraries", "tool-results", "fixes", "rest"];
if (group !== null && !GROUPS.includes(group)) {
  console.error(`--group must be ${GROUPS.join(", ")}, not ${group}`);
  process.exit(2);
}
const baseGroupOf = (c) => (c.name.startsWith("Download file names") ? "file-names" : c.name.startsWith(FRAME_CASE_PREFIX) ? "frame"
  : FORMAT_CASES.includes(c) ? "image-formats" : FRAME_TOOL_CASES.includes(c) || c.name.startsWith("Frame batch ") ? "frame-tools"
  : c.name.startsWith("Share this tool (every page that carries it)") ? "share" : RESULT_CASE.test(c.name) ? "tool-results" : FIX_CASES.includes(c) ? "fixes" : "rest");
// Every other case left in "rest" that runs a self-hosted library (it names its files) goes to "libraries", split off
// in frame batch 8 when the smoke job took 8 min 11 s: the two halves take about the same time.
const LIBRARY_HALF = new Set(CASES.filter((c) => baseGroupOf(c) === "rest" && c.vendor && c.vendor.length).filter((_, i) => i % 2 === 0));
// Every other frame tool case goes to "frame-tools-2", split off in frame batch 15 when smoke-frame-tools took
// 6 min 36 s of its 10 on the Batch 14 PR.
const FRAME_TOOLS_HALF = new Set(CASES.filter((c) => baseGroupOf(c) === "frame-tools").filter((_, i) => i % 2 === 1));
const groupOf = (c) => (baseGroupOf(c) === "rest" && LIBRARY_HALF.has(c) ? "libraries"
  : FRAME_TOOLS_HALF.has(c) ? "frame-tools-2" : baseGroupOf(c));
const pool = group ? CASES.filter((c) => groupOf(c) === group) : CASES;
const only = process.argv.slice(2);
const cases = only.length ? pool.filter((c) => only.includes(c.name)) : pool;
if (!cases.length) {
  console.error(`No such case. Cases: ${CASES.map((c) => c.name).join(", ")}`);
  process.exit(2);
}
const browser = await chromium.launch();
const t0 = Date.now();
let failed = 0, cdnPages = 0;
const rows = [], flaky = [], warned = [];
for (const c of cases) {
  for (const lang of ["en", "es"]) {
    const start = Date.now();
    let r = await runCase(browser, c, lang);
    const first = r.failure;
    if (first) {
      console.log(`  RETRY ${c.name} on ${r.path}: ${first}`);
      r = await runCase(browser, c, lang);
    }
    const took = ((Date.now() - start) / 1000).toFixed(1);
    failed += !!r.failure;
    cdnPages += r.cdn.length > 0;
    if (r.failure) {
      console.log(`  FAIL  ${c.name} on ${r.path} (failed twice): ${r.failure}`);
      annotate("error", `Smoke test failed twice: ${c.name} on ${r.path}`, r.failure, r.src);
    } else if (first) {
      flaky.push({ name: c.name, path: r.path, first });
      console.log(`  FLAKY ${c.name} on ${r.path}: passed on the retry after failing with: ${first}`);
      annotate("warning", `Flaky smoke test: ${c.name} on ${r.path}`, `Passed on the retry. First run failed with: ${first}`, r.src);
    } else console.log(`  PASS  ${c.name} on ${r.path}: ${r.detail}`);
    for (const w of r.warnings) console.log(`        WARN console warning (doesn't fail the case): ${w}`);
    if (r.warnings.length) warned.push({ name: c.name, path: r.path, warnings: r.warnings });
    for (const u of r.cdn) console.log(`        still from a CDN (allowed for now in REMAINING_CDN): ${u}`);
    rows.push(`| ${cell(c.name)} | ${r.path} | ${r.failure ? "**failed twice**" : first ? "flaky (passed on the retry)" : "pass"} | ${took} s | ${cell((r.failure || first || "").slice(0, 400))} |`);
  }
}
await browser.close();
const seconds = ((Date.now() - t0) / 1000).toFixed(0);
summary([
  `### Smoke tests${group ? ` (${group})` : ""}: ${cases.length * 2} pages in ${seconds} s, ${failed} failed, ${flaky.length} flaky`,
  "",
  "| Case | Page | Result | Time | Failure |",
  "|---|---|---|---|---|",
  ...rows,
  ...(flaky.length ? ["", "**Flaky (failed once, passed on the retry):**", "", ...flaky.map((f) => `- ${cell(f.name)} on ${f.path}: ${cell(f.first.slice(0, 300))}`)] : []),
  ...(warned.length ? ["", "**Console warnings (listed, don't fail the run):**", "", ...warned.flatMap((x) => x.warnings.map((w) => `- ${cell(x.name)} on ${x.path}: ${cell(w.slice(0, 300))}`))] : []),
].join("\n"));
console.log(failed ? `${failed} case(s) failed.`
  : `All vendor smoke tests passed (${cases.length * 2} pages in ${seconds} s; ${flaky.length} flaky; ${cdnPages} still load a library from a CDN that hasn't moved yet).`);
process.exit(failed ? 1 : 0);
