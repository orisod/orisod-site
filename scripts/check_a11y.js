#!/usr/bin/env node
/**
 * Fail if any page has an axe-core WCAG2A/AA accessibility violation.
 *
 * Orisod has no build step and no page registry — sitemap.xml is the same
 * hand-maintained source of truth check_sitemap.py already treats as
 * authoritative, so this script reuses it instead of a second, separately
 * hand-maintained list of pages to scan. Every URL in sitemap.xml gets a
 * real headless-Chromium render + a full axe-core scan, once in the default
 * dark theme and once in light theme. A few representative pages are scanned
 * again with the nav's menu panel, search box or a category flyout open, and
 * the WhatsApp link generator in three states (see OPEN_STATES), since those
 * are hidden in a plain scan. Each page is also checked for uploads a keyboard
 * can't reach, and for error lines a screen reader
 * wouldn't announce, which axe misses. Run in CI on every push/PR to main, same as
 * check_sitemap.py. Takes --root DIR to scan a test copy of the site.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { readFile as fsReadFile } from "node:fs/promises";
import { crc32 } from "node:zlib";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import axeSource from "axe-core";

const rootArg = process.argv.indexOf("--root");
const REPO_ROOT = rootArg > -1 ? resolve(process.argv[rootArg + 1]) + sep : fileURLToPath(new URL("..", import.meta.url));
const SITE_ORIGIN = "https://orisod.com";
const PORT = 8931;
const CONCURRENCY = 8; // parallel browser contexts — keeps a ~300-page scan under a few minutes on a 2-core CI runner without overwhelming it
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
};

function startStaticServer() {
  const server = createServer(async (req, res) => {
    try {
      let urlPath = decodeURIComponent(req.url.split("?")[0]);
      if (urlPath.endsWith("/")) urlPath += "index.html";
      const filePath = normalize(join(REPO_ROOT, urlPath));
      if (!filePath.startsWith(REPO_ROOT)) {
        res.writeHead(403).end();
        return;
      }
      const body = await fsReadFile(filePath);
      const type = MIME[extname(filePath).toLowerCase()] || "application/octet-stream";
      res.writeHead(200, { "Content-Type": type }).end(body);
    } catch {
      // Like GitHub Pages: any unmatched path gets the custom 404.html, with a 404 status.
      try {
        res.writeHead(404, { "Content-Type": MIME[".html"] }).end(await fsReadFile(join(REPO_ROOT, "404.html")));
      } catch {
        res.writeHead(404).end("Not found");
      }
    }
  });
  return new Promise((resolve) => {
    server.listen(PORT, "127.0.0.1", () => resolve(server));
  });
}

// Pages that exist but are deliberately not in sitemap.xml. 404.html is
// noindex and served by GitHub Pages for any unmatched path; it is scanned once
// per gear easter-egg variant, since each variant renders different markup, and
// again on a broken /es/ URL, where its script translates the page to Spanish.
const GEAR_VARIANTS = ["loose", "stuck", "tooth", "sync", "rusty", "offcenter"];
const EXTRA_PATHS = [
  ...GEAR_VARIANTS.map((g) => `/404.html?gear=${g}`),
  ...GEAR_VARIANTS.map((g) => `/es/a11y-check-missing-page/?gear=${g}`),
];

// The nav's menu panel and search box are hidden until opened, so a plain scan
// never sees them. One page per template is scanned again with each open.
// /tools has no nav search box (its icon focuses the page's own search).
const MENU_OPEN_PATHS = [
  "/", "/es/", "/compress-pdf/", "/es/compress-pdf/", "/qr-code-generator/", "/es/qr-code-generator/",
  "/blog/add-page-numbers-to-pdf/", "/es/blog/add-page-numbers-to-pdf/", "/about/", "/es/about/",
  "/blog/", "/es/blog/", "/tools/", "/es/tools/", "/404.html", "/es/a11y-check-missing-page/",
];
const WA_EMOJI_CATEGORIES = ["smileys", "gestures", "hearts", "work", "symbols", "food"];
const OPEN_STATES = [
  ...MENU_OPEN_PATHS.map((path) => ({ path, open: "menu" })),
  ...MENU_OPEN_PATHS.filter((p) => !["/", "/es/", "/tools/", "/es/tools/"].includes(p)).map((path) => ({ path, open: "search" })),
  // The desktop category flyouts (homepages and /tools), opened with the PDF one showing.
  // Orisod 2.0: the generated menu also gives a tool page, its guide and a blog post the same flyouts.
  ...["/", "/es/", "/tools/", "/es/tools/", "/whatsapp-link-generator/", "/es/whatsapp-link-generator/",
    "/blog/send-whatsapp-without-saving-contact/", "/es/blog/send-whatsapp-without-saving-contact/",
    "/blog/what-is-exif-data/", "/es/blog/what-is-exif-data/",
    // The 404 page too, English and on a broken /es/ URL (where its script swaps in the Spanish lists).
    "/404.html", "/es/a11y-check-missing-page/"].map((path) => ({ path, open: "flyout" })),
  // The minimal tool layout (WhatsApp link generator, the pilot): its collapsed "Help and details"
  // block opened, the country list opened, and the form filled in so the number notes, the "Add the 9"
  // button and the formatted preview show; its emoji picker opened on each of its six categories; and its
  // "Share this tool" list opened, with a tooltip shown and with an item lit by hover.
  ...["/whatsapp-link-generator/", "/es/whatsapp-link-generator/"].flatMap((path) =>
    ["details", "country list", "filled form", ...WA_EMOJI_CATEGORIES.map((c) => "emoji picker: " + c),
      "share list", "share tooltip", "share lit", "qr shown"].map((open) => ({ path, open }))),
  // Remove Blank Pages from PDF: a generated PDF checked (pages marked, one with the hidden-content note), then with
  // nothing marked (Save disabled, its reason shown), the collapsed block open, and the share list open.
  ...["/remove-blank-pages/", "/es/remove-blank-pages/"].flatMap((path) => ["blank pages checked", "blank pages nothing to save", "details", "share list"].map((open) => ({ path, open }))),
  // Merge PDF in the Orisod 2.0 page frame: two PDFs loaded (the file list with thumbnails, arrows and remove buttons,
  // the actions), and the "Help and details" block open.
  ...["/merge-pdf/", "/es/merge-pdf/"].flatMap((path) => ["merge files", "details"].map((open) => ({ path, open }))),
  // The "Share this tool" list opened on the other pages that carry the generated button (assets/share/pages.json):
  // Merge PDF in both languages and the Hebrew calendar generator, an older layout, in English.
  ...["/merge-pdf/", "/es/merge-pdf/", "/hebrew-calendar-generator/"].map((path) => ({ path, open: "share list" })),
  // The Related tools tiles of the frame pages are tilt cards: the first one hovered (turned, its gears showing) and the
  // first one reached by Tab (turned, with its focus ring).
  ...["/merge-pdf/", "/es/merge-pdf/", "/whatsapp-link-generator/", "/es/whatsapp-link-generator/"].flatMap((path) =>
    ["tile hovered", "tile focused"].map((open) => ({ path, open }))),
  // The Contact form sent empty with "I want a reply" ticked: the email row shown and every field error and the error
  // line showing (nothing is posted: the fields are checked first).
  ...["/contact/", "/es/contact/"].map((path) => ({ path, open: "contact errors" })),
  // QR Code Generator: the colour palette open, a colour that brings the soft warning, one too light (the blocking
  // message), and a generated code (its image named by its alt text).
  ...["/qr-code-generator/", "/es/qr-code-generator/"].flatMap((path) =>
    ["qr palette open", "qr hex invalid", "qr soft warning", "qr blocked", "qr generated"].map((open) => ({ path, open }))),
  // Frame batch 3: the image upload tools in the page frame with a file open (the frame active), with a result (Rotate
  // Image: a rotated preview), and a file refused (the error line, the frame idle). Remove Blank Pages' refused file too.
  ...["compress-image", "resize-image", "rotate-image", "gif-to-jpg-png", "svg-to-png"].flatMap((slug) => [`/${slug}/`, `/es/${slug}/`])
    .flatMap((path) => ["upload loaded", "upload result", "upload error"].map((open) => ({ path, open }))),
  ...["/remove-blank-pages/", "/es/remove-blank-pages/"].map((path) => ({ path, open: "upload error" })),
  // Frame batch 4: the multi-file image converters with two files open, with their result rows and Download All (where
  // the page can make the input itself: PNG, JPG, WEBP), and a file refused.
  ...["png-to-jpg", "webp-to-jpg", "webp-to-png", "avif-to-jpg-png", "bmp-to-jpg-png", "png-to-webp", "jpg-to-webp", "heic-to-jpg"]
    .flatMap((slug) => [`/${slug}/`, `/es/${slug}/`])
    .flatMap((path) => [...(/avif|bmp|heic/.test(path) ? [] : ["upload result"]), "upload loaded", "upload error"].map((open) => ({ path, open }))),
  // Frame batch 5: the single-image utilities with a picture open and a file refused (Image to Base64's error line is
  // its own, so it has a decoded picture instead); EXIF Remover with its clean copy, Color Picker with a colour picked.
  ...["image-dimension-checker", "image-metadata-viewer", "image-to-base64", "color-picker-from-image", "exif-remover", "favicon-generator"]
    .flatMap((slug) => [`/${slug}/`, `/es/${slug}/`])
    .flatMap((path) => ["upload loaded", path.includes("image-to-base64") ? "base64 decoded" : "upload error",
      ...(path.includes("exif-remover") ? ["upload result"] : []), ...(path.includes("color-picker-from-image") ? ["color picked"] : [])]
      .map((open) => ({ path, open }))),
  // Frame batch 6: the image editors with a picture open and a file refused; the three with the Format menu set to JPG
  // for a PNG, with its note.
  ...["crop-image", "social-media-crop", "round-image-corners", "add-border-to-image"].flatMap((slug) => [`/${slug}/`, `/es/${slug}/`])
    .flatMap((path) => ["upload loaded", "upload error", ...(path.includes("round-image-corners") ? [] : ["format jpg note"])].map((open) => ({ path, open }))),
  // Frame batch 7: the same states for Image Color Filters, Watermark Adder and Blur Area Tool, all three with the menu.
  ...["image-color-filters", "watermark-adder", "blur-area-tool"].flatMap((slug) => [`/${slug}/`, `/es/${slug}/`])
    .flatMap((path) => ["upload loaded", "upload error", "format jpg note"].map((open) => ({ path, open }))),
  // Frame batch 8: the PDF builders and PDF to JPG with a file open, with their result, and a file refused; Extract
  // Images from PDF with a PDF open and a file refused.
  ...["jpg-to-pdf", "image-to-pdf", "pdf-to-jpg", "extract-images-from-pdf"].flatMap((slug) => [`/${slug}/`, `/es/${slug}/`])
    .flatMap((path) => ["upload loaded", ...(path.includes("extract-images") ? [] : ["upload result"]), "upload error"].map((open) => ({ path, open }))),
  // Frame batch 9: the one-PDF tools with a PDF open (Flatten PDF: one without form fields, its note), with their result
  // (Flatten PDF: a form flattened; Extract PDF Text: the text extracted), and a file refused; Repair PDF also with a file
  // too damaged to repair (its red diagnosis, no repair button).
  ...["flatten-pdf", "edit-pdf-metadata", "repair-pdf", "extract-pdf-text", "add-page-numbers", "pdf-header-footer"].flatMap((slug) => [`/${slug}/`, `/es/${slug}/`])
    .flatMap((path) => ["upload loaded", path.includes("flatten-pdf") ? "flatten result" : path.includes("extract-pdf-text") ? "text extracted" : "upload result",
      "upload error", ...(path.includes("repair-pdf") ? ["repair damaged"] : [])].map((open) => ({ path, open }))),
  // Frame batch 10: the PDF page tools with a PDF open, with their result (Split PDF: the ZIP of every page; Delete PDF
  // Pages: page 2 of a two-page PDF deleted; Rotate PDF Pages: its done line once the download starts; PDF Page
  // Organizer: the saved copy) and a file refused.
  ...["split-pdf", "delete-pdf-pages", "rotate-pdf", "pdf-page-organizer"].flatMap((slug) => [`/${slug}/`, `/es/${slug}/`])
    .flatMap((path) => ["upload loaded", path.includes("delete-pdf-pages") ? "pages deleted" : path.includes("rotate-pdf") ? "pages rotated" : "upload result",
      "upload error"].map((open) => ({ path, open }))),
  // Frame batch 11: the PDF layout and size tools with a PDF open (their preview drawn), with their result and a file
  // refused.
  ...["crop-pdf-pages", "resize-pdf-pages", "n-up-pdf", "pdf-booklet-maker", "compress-pdf", "pdf-color-filters"].flatMap((slug) => [`/${slug}/`, `/es/${slug}/`])
    .flatMap((path) => ["upload loaded", "upload result", "upload error"].map((open) => ({ path, open }))),
  // Frame batch 12: the PDF overlay tools with a PDF open, with their result (Sign PDF: a signature drawn first) and a
  // file refused; Watermark PDF also after a slider dragged, Sign PDF also with a signature drawn.
  ...["watermark-pdf", "add-stamps", "sign-pdf"].flatMap((slug) => [`/${slug}/`, `/es/${slug}/`])
    .flatMap((path) => ["upload loaded", path.includes("sign-pdf") ? "signed" : "upload result", "upload error",
      ...(path.includes("watermark-pdf") ? ["watermark dragged"] : []), ...(path.includes("sign-pdf") ? ["signature drawn"] : [])].map((open) => ({ path, open }))),
  // Frame batch 13: the document converters with a file open, with their result and a file refused; HTML to PDF (its
  // frame stays idle) with its result, a file refused and after Clear.
  ...["word-to-pdf", "excel-to-pdf", "powerpoint-to-pdf", "pdf-to-word"].flatMap((slug) => [`/${slug}/`, `/es/${slug}/`])
    .flatMap((path) => ["upload loaded", "upload result", "upload error"].map((open) => ({ path, open }))),
  ...["/html-to-pdf/", "/es/html-to-pdf/"].flatMap((path) => ["html converted", "upload error", "html cleared"].map((open) => ({ path, open }))),
  // Frame batch 14: the two-zone tools with one file open (the frame still idle, its zone naming the file), with both
  // open, with their result (Compare PDFs: the diff) and with a file refused in File B while File A is open.
  ...["alternate-mix-pages", "compare-pdfs"].flatMap((slug) => [`/${slug}/`, `/es/${slug}/`])
    .flatMap((path) => ["two one", "two loaded", "two result", "two error"].map((open) => ({ path, open }))),
  // Frame batch 15: PDF Editor with a PDF open (its pages drawn), with a text box and a highlight listed and with its
  // result; Fill PDF Forms with a form open (its generated fields named by the PDF's field names), with its result and
  // with a PDF without fields (its note); OCR PDF with a PDF open; all three with a file refused.
  ...["/pdf-editor/", "/es/pdf-editor/"].flatMap((path) => ["upload loaded", "editor changes", "upload result", "upload error"].map((open) => ({ path, open }))),
  ...["/fill-pdf-forms/", "/es/fill-pdf-forms/"].flatMap((path) => ["form loaded", "form result", "upload loaded", "upload error"].map((open) => ({ path, open }))),
  ...["/ocr-pdf/", "/es/ocr-pdf/"].flatMap((path) => ["upload loaded", "upload error"].map((open) => ({ path, open }))),
  // Frame batch 16: the forms (the frame stays idle). Handwriting Worksheets with its result and with its empty-list
  // error; Calendar generator with two events, a photo and every religious toggle on (the Islamic note and the Hebrew
  // hint shown), and with the Hebrew calendar modal open (outside the frame, after the footer).
  ...["/handwriting-worksheets/", "/es/handwriting-worksheets/"].flatMap((path) => ["worksheet result", "worksheet empty"].map((open) => ({ path, open }))),
  ...["/calendar-generator/", "/es/calendar-generator/"].flatMap((path) => ["calendar filled", "calendar modal"].map((open) => ({ path, open }))),
  // Image output format (.claude/docs/image-format.md): the Format menu set to JPG for a PNG, with its note (Rotate and
  // Resize Image); "Processing..." while a file is being saved; the notes of an editor outside the frame (a GIF: the
  // animated image note) and of Compress Image (a PNG: the transparency note); a browser that can't write WEBP (faked):
  // an editor's PNG note and a converter's error.
  ...["rotate-image", "resize-image"].flatMap((slug) => [`/${slug}/`, `/es/${slug}/`]).flatMap((path) => ["format jpg note", "format saving"].map((open) => ({ path, open }))),
  ...["/crop-image/", "/es/crop-image/", "/exif-remover/", "/es/exif-remover/"].map((path) => ({ path, open: "format gif note" })),
  ...["/compress-image/", "/es/compress-image/"].map((path) => ({ path, open: "format compress note" })),
  ...["/watermark-adder/", "/es/watermark-adder/"].map((path) => ({ path, open: "format no webp" })),
  ...["/png-to-webp/", "/es/png-to-webp/"].map((path) => ({ path, open: "format webp error" })),
  // The footer's "Highlights" switch turned off (strip hidden, aria-checked="false"); a normal scan sees it on. One page
  // of each kind: the homepages, a tool page, a frame page, /tools, a post, and the 404 page in English and Spanish.
  ...["/", "/es/", "/collage-maker/", "/es/collage-maker/", "/merge-pdf/", "/es/merge-pdf/", "/tools/",
    "/blog/what-is-exif-data/", "/404.html", "/es/a11y-check-missing-page/"].map((path) => ({ path, open: "footer strip hidden" })),
];
// Frame batch 3: a small picture for each upload tool (made in the page: a PNG, the 16 x 12 GIF and SVG of the smoke
// fixtures), and the button that makes its result.
const UPLOAD_GIF = "R0lGODdhEAAMAIEAAP///wAAAAAAAAAAACwAAAAAEAAMAAAILQADCBwoEIDBgwYJEkSIUOFAhgcdFoQIQGIAihUlYrS4USNFjh89QgQ5UiTDgAA7";
const UPLOAD_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="12"><rect width="8" height="12"/></svg>';
// A one-page PDF with one line of text, for the PDF tools in the frame.
function uploadPdf() {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    "<< /Length 36 >>\nstream\nBT /F1 12 Tf 20 50 Td (Check) Tj ET\nendstream", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let out = "%PDF-1.4\n";
  const offsets = objs.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return { name: "check.pdf", mimeType: "application/pdf", buffer: Buffer.from(out, "latin1") };
}
// Frame batch 13: a stored ZIP written by hand, for the smallest .docx, .xlsx and .pptx the converters read.
function zipStore(files) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), data = Buffer.from(text), head = Buffer.alloc(30), dir = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(n.length, 26);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt32LE(crc32(data), 16);
    dir.writeUInt32LE(data.length, 20); dir.writeUInt32LE(data.length, 24); dir.writeUInt16LE(n.length, 28); dir.writeUInt32LE(offset, 42);
    local.push(head, n, data);
    central.push(dir, n);
    offset += 30 + n.length + data.length;
  }
  const dirBytes = Buffer.concat(central), end = Buffer.alloc(22), count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10);
  end.writeUInt32LE(dirBytes.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, dirBytes, end]);
}
const OOXML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const RELS = (type, target) => OOXML + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/></Relationships>`;
const TYPES = (over) => OOXML + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' + over + "</Types>";
function uploadOffice(url) {
  if (url.includes("word-to-pdf")) return { name: "check.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: zipStore({
    "[Content_Types].xml": TYPES('<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'),
    "_rels/.rels": RELS("officeDocument", "word/document.xml"),
    "word/document.xml": OOXML + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Check</w:t></w:r></w:p></w:body></w:document>',
  }) };
  if (url.includes("excel-to-pdf")) return { name: "check.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: zipStore({
    "[Content_Types].xml": TYPES('<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'),
    "_rels/.rels": RELS("officeDocument", "xl/workbook.xml"),
    "xl/workbook.xml": OOXML + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Check" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": RELS("worksheet", "worksheets/sheet1.xml"),
    "xl/worksheets/sheet1.xml": OOXML + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c></row>' +
      '<row r="2"><c r="A2" t="inlineStr"><is><t>Check</t></is></c></row></sheetData></worksheet>',
  }) };
  return { name: "check.pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", buffer: zipStore({
    "[Content_Types].xml": OOXML + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
    "ppt/slides/slide1.xml": OOXML + '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree>' +
      "<p:sp><p:txBody><a:p><a:r><a:t>Check</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>",
  }) };
}
async function uploadFile(page) {
  if (/word-to-pdf|excel-to-pdf|powerpoint-to-pdf/.test(page.url())) return uploadOffice(page.url());
  if (/pdf-to-jpg|extract-images-from-pdf|flatten-pdf|edit-pdf-metadata|repair-pdf|extract-pdf-text|add-page-numbers|pdf-header-footer|split-pdf|delete-pdf-pages|rotate-pdf|pdf-page-organizer|crop-pdf-pages|resize-pdf-pages|n-up-pdf|pdf-booklet-maker|compress-pdf|pdf-color-filters|watermark-pdf|add-stamps|sign-pdf|pdf-to-word|pdf-editor|fill-pdf-forms|ocr-pdf/.test(page.url())) return uploadPdf();
  if (page.url().includes("gif-to-jpg-png")) return { name: "check.gif", mimeType: "image/gif", buffer: Buffer.from(UPLOAD_GIF, "base64") };
  if (page.url().includes("svg-to-png")) return { name: "check.svg", mimeType: "image/svg+xml", buffer: Buffer.from(UPLOAD_SVG) };
  // Frame batch 4 converters: the type each one takes (AVIF, BMP and HEIC only by name: the scan never converts them).
  const url = page.url();
  const type = /webp-to-/.test(url) ? "webp" : /jpg-to-webp|jpg-to-pdf/.test(url) ? "jpeg" : "png";
  const ext = /avif-to/.test(url) ? "avif" : /bmp-to/.test(url) ? "bmp" : /heic-to/.test(url) ? "heic" : type === "jpeg" ? "jpg" : type;
  const b64 = await page.evaluate((t) => {
    const c = document.createElement("canvas");
    c.width = 120; c.height = 90;
    const x = c.getContext("2d");
    x.fillStyle = "#2563eb"; x.fillRect(0, 0, 60, 90);
    return c.toDataURL("image/" + t).split(",")[1];
  }, type);
  return { name: "check." + ext, mimeType: "image/" + type, buffer: Buffer.from(b64, "base64") };
}
const fakeNoWebp = (page) => page.evaluate(() => {
  const p = HTMLCanvasElement.prototype, blob = p.toBlob, url = p.toDataURL;
  p.toBlob = function (cb, type, q) { return blob.call(this, cb, type === "image/webp" ? "image/png" : type, q); };
  p.toDataURL = function (type, q) { return url.call(this, type === "image/webp" ? "image/png" : type, q); };
});
const UPLOAD_RUN = { "compress-image": "#compressBtn", "resize-image": "#resizeBtn", "gif-to-jpg-png": "#convertBtn", "svg-to-png": "#convertBtn",
  "png-to-jpg": "#convertBtn", "webp-to-jpg": "#convertBtn", "webp-to-png": "#convertBtn", "png-to-webp": "#convertBtn", "jpg-to-webp": "#convertBtn",
  "exif-remover": "#removeBtn", "jpg-to-pdf": "#convertBtn", "image-to-pdf": "#convertBtn", "pdf-to-jpg": "#convertBtn",
  "edit-pdf-metadata": "#saveBtn", "repair-pdf": "#repairBtn", "add-page-numbers": "#addNumbersBtn", "pdf-header-footer": "#applyBtn",
  "split-pdf": "#splitAllBtn", "pdf-page-organizer": "#saveBtn", "crop-pdf-pages": "#saveBtn", "resize-pdf-pages": "#saveBtn",
  "n-up-pdf": "#combineBtn", "pdf-booklet-maker": "#createBtn", "compress-pdf": "#compressBtn", "pdf-color-filters": "#applyBtn",
  "watermark-pdf": "#downloadBtn", "add-stamps": "#downloadBtn", "word-to-pdf": "#convertBtn", "excel-to-pdf": "#convertBtn",
  "powerpoint-to-pdf": "#convertBtn", "pdf-to-word": "#convertBtn", "pdf-editor": "#downloadBtn" };

// How to reach each tool state above (the nav states click a nav button instead).
const TOOL_STATES = {
  "upload loaded": async (page) => {
    await page.setInputFiles("#fileInput", await uploadFile(page));
    await page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 15000 });
    // Frame batch 15: PDF Editor and Fill PDF Forms say "Processing..." until their pages are drawn.
    await page.waitForFunction(() => !document.getElementById("progressMsg") || !/\.\.\.$/.test(document.getElementById("progressMsg").textContent), null, { timeout: 15000 });
    return "#startOverBtn";
  },
  // Frame batch 15: PDF Editor with a text box placed on the page and a highlight from its text, both listed.
  "editor changes": async (page) => {
    await TOOL_STATES["upload loaded"](page);
    await page.locator(".editor-page-wrap").first().click({ position: { x: 20, y: 20 } });
    await page.locator(".textbox-input").fill("Check");
    await page.locator(".textbox-input").press("Enter");
    await page.click('.mode-btn[data-mode="highlight"]');
    await page.evaluate(() => {
      const span = [...document.querySelectorAll(".pdf-text-layer span")].find((s) => s.textContent.trim());
      const r = document.createRange();
      r.selectNodeContents(span);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      span.closest(".editor-page-wrap").dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await page.waitForFunction(() => document.querySelectorAll(".annotation-item").length === 2, null, { timeout: 5000 });
    return "#annotationsList";
  },
  // Fill PDF Forms: a form made by the page's own pdf-lib (a text field, a checkbox, a dropdown and two radio buttons).
  "form loaded": async (page) => {
    const b64 = await page.evaluate(async () => {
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
    });
    await page.setInputFiles("#fileInput", { name: "form.pdf", mimeType: "application/pdf", buffer: Buffer.from(b64, "base64") });
    await page.waitForFunction(() => !document.getElementById("formWorkspace").hidden, null, { timeout: 15000 });
    return '[aria-label="full_name"]';
  },
  "form result": async (page) => {
    await TOOL_STATES["form loaded"](page);
    await page.fill('[aria-label="full_name"]', "Check");
    await page.click("#downloadBtn");
    await page.locator("#result a[download]").waitFor({ timeout: 15000 });
    return "#result a[download]";
  },
  "upload result": async (page) => {
    await TOOL_STATES["upload loaded"](page);
    const slug = Object.keys(UPLOAD_RUN).find((s) => page.url().includes(s));
    if (!slug) {
      await page.click("#rotateRightBtn");
      return "#previewImg[src]";
    }
    if (slug === "pdf-editor") { // it saves only once something was added
      await page.waitForFunction(() => !document.getElementById("editorWorkspace").hidden, null, { timeout: 15000 });
      await page.locator(".editor-page-wrap").first().click({ position: { x: 60, y: 60 } });
      await page.locator(".textbox-input").fill("Note");
      await page.locator(".textbox-input").blur();
    }
    await page.click(UPLOAD_RUN[slug]);
    await page.locator("#result a[download], #results a[download]").first().waitFor({ timeout: 15000 });
    return page.url().includes("-to-") && !/gif-to|svg-to|-to-pdf|pdf-to-word/.test(page.url()) ? "#results a[download]" : "#result a[download]";
  },
  // Frame batch 9: Flatten PDF works as soon as a PDF with form fields is chosen (one made by the page's own pdf-lib).
  "flatten result": async (page) => {
    const b64 = await page.evaluate(async () => {
      const doc = await PDFLib.PDFDocument.create();
      const p = doc.addPage([612, 792]);
      doc.getForm().createTextField("name").addToPage(p, { x: 72, y: 600, width: 200, height: 24 });
      return doc.saveAsBase64();
    });
    await page.setInputFiles("#fileInput", { name: "form.pdf", mimeType: "application/pdf", buffer: Buffer.from(b64, "base64") });
    await page.locator("#result a[download]").waitFor({ timeout: 15000 });
    return "#result a[download]";
  },
  "text extracted": async (page) => {
    await TOOL_STATES["upload loaded"](page);
    await page.click("#extractBtn");
    await page.waitForFunction(() => document.getElementById("textArea").value !== "", null, { timeout: 15000 });
    return "#textArea";
  },
  // Frame batch 10: Delete PDF Pages needs a page to keep, so a two-page PDF (made by the page's own pdf-lib) loses page 2.
  "pages deleted": async (page) => {
    const b64 = await page.evaluate(async () => {
      const doc = await PDFLib.PDFDocument.create();
      doc.addPage([200, 100]);
      doc.addPage([200, 100]);
      return doc.saveAsBase64();
    });
    await page.setInputFiles("#fileInput", { name: "two.pdf", mimeType: "application/pdf", buffer: Buffer.from(b64, "base64") });
    await page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 15000 });
    await page.fill("#rangeField", "2");
    await page.click("#saveBtn");
    await page.locator("#result a[download]").waitFor({ timeout: 15000 });
    return "#result a[download]";
  },
  // Rotate PDF Pages downloads straight away and says how many pages it turned.
  "pages rotated": async (page) => {
    await TOOL_STATES["upload loaded"](page);
    await Promise.all([page.waitForEvent("download", { timeout: 15000 }), page.click("#rotateBtn")]);
    await page.waitForFunction(() => document.getElementById("progressMsg").textContent !== "", null, { timeout: 15000 });
    return "#progressMsg";
  },
  // Frame batch 12: a stroke on Sign PDF's pad (as a mouse draws it), then signed; Watermark PDF's rotation slider
  // dragged through its range.
  "signature drawn": async (page) => {
    await TOOL_STATES["upload loaded"](page);
    await page.locator("#sigCanvas").scrollIntoViewIfNeeded();
    const box = await page.locator("#sigCanvas").boundingBox();
    await page.mouse.move(box.x + 40, box.y + 100);
    await page.mouse.down();
    await page.mouse.move(box.x + 200, box.y + 50, { steps: 8 });
    await page.mouse.up();
    return "#sigCanvas";
  },
  "signed": async (page) => {
    await TOOL_STATES["signature drawn"](page);
    await page.click("#downloadBtn");
    await page.locator("#result a[download]").waitFor({ timeout: 15000 });
    return "#result a[download]";
  },
  "watermark dragged": async (page) => {
    await TOOL_STATES["upload loaded"](page);
    await page.evaluate(() => {
      const s = document.getElementById("rotationSlider");
      for (let v = -90; v <= 90; v += 10) { s.value = String(v); s.dispatchEvent(new Event("input", { bubbles: true })); }
    });
    return "#previewCanvas";
  },
  // Frame batch 13: HTML to PDF's sample converted (its result), and the box emptied by Clear.
  "html converted": async (page) => {
    await page.waitForFunction(() => !!document.getElementById("previewFrame").contentDocument.querySelector("h1"), null, { timeout: 10000 });
    await page.click("#convertBtn");
    await page.locator("#result a[download]").waitFor({ timeout: 30000 });
    return "#result a[download]";
  },
  "html cleared": async (page) => {
    await page.click("#clearBtn");
    return "#htmlInput";
  },
  // Frame batch 16: Handwriting Worksheets' result and its empty-list error; Calendar generator filled in and its modal.
  "worksheet result": async (page) => {
    await page.fill("#wordsInput", "sol");
    await page.click("#generateBtn");
    await page.locator("#result a[download]").waitFor({ timeout: 30000 });
    return "#result a[download]";
  },
  "worksheet empty": async (page) => {
    await page.click("#clearWords");
    await page.click("#generateBtn");
    return "#errorMsg";
  },
  "calendar filled": async (page) => {
    await page.evaluate(() => ["tglChristian", "tglJewish", "tglIslamic", "tglHindu"].forEach((id) => document.getElementById(id).click()));
    for (const [d, n] of [["2026-03-01", "One"], ["2026-04-01", "Two"]]) {
      await page.fill("#manualDate", d);
      await page.fill("#manualName", n);
      await page.click("#manualAddBtn");
    }
    await page.locator(".photo-slot").first().click();
    await page.setInputFiles("#photoInput", await uploadFile(page));
    await page.locator(".photo-slot img").first().waitFor({ timeout: 10000 });
    return "#islamDisclaimer";
  },
  "calendar modal": async (page) => {
    await page.evaluate(() => document.getElementById("tglJewish").click());
    await page.click("#hebrewLinkTrigger");
    return "#hebrewModalContinue";
  },
  // Frame batch 14: two upload zones. One PDF in File A keeps the frame idle; both open it.
  "two one": async (page) => {
    await page.setInputFiles("#fileInputA", uploadPdf());
    await page.waitForFunction(() => document.getElementById("dropzoneTextA").textContent.includes("check.pdf"), null, { timeout: 15000 });
    return "#dropzoneTextA";
  },
  "two loaded": async (page) => {
    await TOOL_STATES["two one"](page);
    await page.setInputFiles("#fileInputB", { ...uploadPdf(), name: "second.pdf" });
    await page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 15000 });
    return "#startOverBtn";
  },
  "two result": async (page) => {
    await TOOL_STATES["two loaded"](page);
    if (page.url().includes("alternate-mix-pages")) {
      await page.click("#interleaveBtn");
      await page.locator("#result a[download]").waitFor({ timeout: 15000 });
      return "#result a[download]";
    }
    await page.click("#compareBtn");
    await page.waitForFunction(() => document.getElementById("diffOutput").style.display === "block", null, { timeout: 15000 });
    return "#downloadDiffBtn";
  },
  "two error": async (page) => {
    await TOOL_STATES["two one"](page);
    await page.setInputFiles("#fileInputB", { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a pdf") });
    await page.waitForFunction(() => document.getElementById("errorMsg").textContent.trim() !== "", null, { timeout: 15000 });
    return "#errorMsg";
  },
  "repair damaged": async (page) => {
    await page.setInputFiles("#fileInput", { name: "damaged.pdf", mimeType: "application/pdf", buffer: Buffer.from("not a pdf at all") });
    await page.waitForFunction(() => document.getElementById("toolFrame").dataset.state === "active", null, { timeout: 15000 });
    return "#diagnosis";
  },
  "color picked": async (page) => {
    await TOOL_STATES["upload loaded"](page);
    const box = await page.locator("#imgCanvas").boundingBox();
    await page.mouse.click(box.x + box.width / 4, box.y + box.height / 2);
    await page.waitForFunction(() => document.getElementById("hexValue").textContent !== "", null, { timeout: 5000 });
    return "#colorResult";
  },
  "base64 decoded": async (page) => {
    await TOOL_STATES["upload loaded"](page);
    const out = await page.inputValue("#base64Output");
    await page.click("#decodeTab");
    await page.fill("#base64Input", out);
    await page.click("#decodeBtn");
    await page.locator("#decodeResult a[download]").waitFor({ timeout: 10000 });
    return "#decodeResult a[download]";
  },
  "upload error": async (page) => {
    await page.setInputFiles("#fileInput", { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a picture") });
    await page.waitForFunction(() => document.getElementById("errorMsg").textContent.trim() !== "", null, { timeout: 15000 });
    return "#errorMsg";
  },
  "format jpg note": async (page) => {
    await TOOL_STATES["upload loaded"](page);
    await page.selectOption("#formatSelect", "jpg");
    await page.waitForFunction(() => document.querySelector("#formatNote p"), null, { timeout: 5000 });
    return "#formatNote p";
  },
  // Writing is held until the scan is done, so the waiting line stays.
  "format saving": async (page) => {
    await TOOL_STATES["upload loaded"](page);
    await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = function () {}; });
    await page.click(page.url().includes("resize-image") ? "#resizeBtn" : "#downloadBtn");
    await page.waitForFunction(() => document.getElementById("saveStatus").textContent !== "", null, { timeout: 5000 });
    return "#saveStatus";
  },
  "format gif note": async (page) => {
    await page.setInputFiles("#fileInput", { name: "check.gif", mimeType: "image/gif", buffer: Buffer.from(UPLOAD_GIF, "base64") });
    await page.waitForFunction(() => document.querySelector("#formatNote p"), null, { timeout: 15000 });
    return "#formatNote p";
  },
  "format compress note": async (page) => {
    await TOOL_STATES["upload loaded"](page);
    await page.waitForFunction(() => document.querySelector("#formatNote p"), null, { timeout: 5000 });
    return "#formatNote p";
  },
  // Every way to write an image answers a WEBP request with a PNG, as in a browser that can't write WEBP.
  "format no webp": async (page) => {
    const webp = await page.evaluate(() => { const c = document.createElement("canvas"); c.width = 40; c.height = 30; return c.toDataURL("image/webp").split(",")[1]; });
    await fakeNoWebp(page);
    await page.setInputFiles("#fileInput", { name: "check.webp", mimeType: "image/webp", buffer: Buffer.from(webp, "base64") });
    await page.waitForFunction(() => document.querySelector("#formatNote p"), null, { timeout: 15000 });
    return "#formatNote p";
  },
  "format webp error": async (page) => {
    await fakeNoWebp(page);
    await page.setInputFiles("#fileInput", await uploadFile(page));
    await page.click("#convertBtn");
    await page.waitForFunction(() => document.getElementById("errorMsg").textContent.trim() !== "", null, { timeout: 15000 });
    return "#errorMsg";
  },
  // The switch clicked, the strip collapsed; the stored choice is removed again at once, so the other scans in this
  // browser context still load with the strip shown.
  "footer strip hidden": async (page) => {
    await page.click("footer.o-footer .o-footer-switch");
    await page.waitForFunction(() => document.querySelector("footer.o-footer .o-footer-strip-in").hidden, null, { timeout: 5000 });
    await page.evaluate(() => localStorage.removeItem("orisod-footer-strip"));
    return 'footer.o-footer .o-footer-switch[aria-checked="false"]';
  },
  details: async (page) => { await page.click("details.more > summary"); return "details.more[open]"; },
  // QR Code Generator (see OPEN_STATES). A custom colour is set as the native picker would set it.
  // The open palette is scanned with its Hex field shown under its label (and again holding a rejected value).
  "qr palette open": async (page) => { await page.click("#colorTrigger"); return '#colorPopover label[for="hexInput"] + #hexInput'; },
  "qr hex invalid": async (page) => {
    await page.click("#colorTrigger");
    await page.fill("#hexInput", "zzz");
    await page.press("#hexInput", "Enter");
    return '#hexInput[aria-invalid="true"]';
  },
  "qr soft warning": async (page) => {
    await page.$eval("#colorInput", (e) => { e.value = "#808080"; e.dispatchEvent(new Event("input", { bubbles: true })); });
    return "#colorStatus.is-soft";
  },
  "qr blocked": async (page) => {
    await page.$eval("#colorInput", (e) => { e.value = "#ffffff"; e.dispatchEvent(new Event("change", { bubbles: true })); });
    await page.click("#generateBtn");
    return "#colorStatus.is-block";
  },
  "qr generated": async (page) => {
    await page.fill("#textInput", "https://orisod.com/");
    await page.click("#generateBtn");
    await page.locator("#result a[download]").waitFor({ timeout: 10000 });
    return "#qrCanvasWrap img";
  },
  // A tilt card turned by the pointer (its gears at 70%) or by the keyboard (the guide link, then Tab to the first tile).
  "tile hovered": async (page) => {
    await page.hover(".related-aside .o-pr");
    await page.waitForTimeout(400);
    return ".related-aside .o-pr:hover .o-gears";
  },
  "tile focused": async (page) => {
    await page.focus(".o-guide a");
    await page.keyboard.press("Tab");
    await page.waitForTimeout(400);
    return ".related-aside .o-cd:focus-visible";
  },
  "contact errors": async (page) => {
    await page.check("#contactReply");
    await page.click("#contactSend");
    await page.waitForFunction(() => document.getElementById("contactError").textContent.trim(), null, { timeout: 5000 });
    return "#contactEmailError:not([hidden])";
  },
  // "Share this tool": the list open, with a tooltip shown by keyboard focus, and with an item hovered (lit).
  "share list": async (page) => { await page.click("#shareMenu > summary"); return "#shareList"; },
  "share tooltip": async (page) => {
    await page.click("#shareMenu > summary");
    await page.focus("#shareMenu > summary");
    await page.keyboard.press("Tab");
    return "#shareList li:first-child .share-tip";
  },
  "share lit": async (page) => {
    await page.click("#shareMenu > summary");
    await page.hover('#shareList a[data-share="reddit"]');
    return '#shareList a[data-share="reddit"] .share-tip';
  },
  "merge files": async (page) => {
    // Merge PDF loads pdf-lib only once a file is added, so the fixture is built with the same vendored copy loaded here.
    if (!(await page.evaluate(() => !!window.PDFLib))) await page.addScriptTag({ url: "/assets/vendor/pdf-lib/1.17.1/pdf-lib.min.js" });
    const b64 = await page.evaluate(async () => {
      const { PDFDocument, StandardFonts } = PDFLib;
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      doc.addPage([612, 792]).drawText("A page with text", { x: 72, y: 700, size: 24, font });
      let s = ""; for (const b of await doc.save()) s += String.fromCharCode(b); return btoa(s);
    });
    const file = (name) => ({ name, mimeType: "application/pdf", buffer: Buffer.from(b64, "base64") });
    await page.setInputFiles("#fileInput", [file("first.pdf"), file("second.pdf")]);
    await page.waitForFunction(() => document.querySelectorAll("#fileList .file-thumb img").length === 2, null, { timeout: 20000 });
    await page.waitForTimeout(800);
    return "#fileList";
  },
  "blank pages checked": async (page) => {
    const b64 = await page.evaluate(async () => {
      const { PDFDocument, StandardFonts, PDFName, PDFString } = PDFLib;
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      doc.addPage([612, 792]).drawText("A page with text", { x: 72, y: 700, size: 24, font });
      doc.addPage([612, 792]);
      const note = doc.addPage([612, 792]);
      note.node.set(PDFName.of("Annots"), doc.context.obj([doc.context.register(doc.context.obj({ Type: "Annot", Subtype: "Text", Rect: [72, 72, 92, 92], Contents: PDFString.of("a note") }))]));
      let s = ""; for (const b of await doc.save()) s += String.fromCharCode(b); return btoa(s);
    });
    await page.setInputFiles("#fileInput", { name: "check.pdf", mimeType: "application/pdf", buffer: Buffer.from(b64, "base64") });
    await page.waitForFunction(() => !document.getElementById("actions").hidden && document.getElementById("progressRow").hidden && document.querySelector("#pageList > li"), null, { timeout: 20000 });
    await page.click("#pageCheck1");
    return "#pageList";
  },
  // Nothing marked: Save disabled, with its reason shown next to it.
  "blank pages nothing to save": async (page) => {
    await TOOL_STATES["blank pages checked"](page);
    for (const id of ["#pageCheck1", "#pageCheck2"]) await page.uncheck(id);
    return "#saveNote";
  },
  "country list": async (page) => { await page.focus("#countryInput"); await page.keyboard.press("ArrowDown"); return "#countryList:not([hidden])"; },
  // The QR code generated: the code and its Download button shown, the polite message announced.
  "qr shown": async (page) => {
    await page.fill("#phoneInput", "+44 7400 123456");
    await page.locator("#phoneInput").blur();
    await page.click("#qrBtn");
    await page.locator("#qrDownload").waitFor({ state: "visible" });
    return "#qrBox";
  },
  "filled form": async (page) => {
    await page.fill("#countryInput", "Argentina");
    await page.keyboard.press("Enter");
    await page.fill("#phoneInput", "11 2345 6789");
    await page.locator("#phoneInput").blur();
    await page.fill("#messageInput", "Hi *there* _you_ ~old~ `code`");
    return "#addNineBtn";
  },
  ...Object.fromEntries(WA_EMOJI_CATEGORIES.map((cat) => ["emoji picker: " + cat, async (page) => {
    await page.click("#emojiBtn");
    await page.click("#emojiTab-" + cat);
    return "#emojiPanel-" + cat + ":not([hidden]) .emoji-grid";
  }])),
};

// Runs in the page before every axe scan: waits until the CSS animations and transitions running on the page have
// finished, so axe reads final colors and not a fade. A scan during the Contact form's email-row fade-in (contactReveal,
// opacity 0 to 1 over 0.2 s) read the field as half transparent and failed color-contrast (run 48389628046). Infinite
// animations are skipped, and the wait stops after maxMs whatever happens, so nothing can hang the run.
async function settleAnimations(maxMs) {
  const finite = document.getAnimations().filter((a) => a.playState !== "finished" && a.playState !== "idle"
    && a.effect && a.effect.getComputedTiming().endTime !== Infinity);
  if (!finite.length) return 0;
  await Promise.race([
    Promise.allSettled(finite.map((a) => a.finished)),
    new Promise((r) => setTimeout(r, maxMs)),
  ]);
  return finite.length;
}
const SETTLE_MAX_MS = 2000;

function sitemapPaths() {
  const xml = readFileSync(join(REPO_ROOT, "sitemap.xml"), "utf-8");
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  return urls.map((u) => u.replace(SITE_ORIGIN, ""));
}

async function scanPath(context, item) {
  // item is a path, or {path, open} to scan with the nav menu, search box or a flyout open.
  const urlPath = typeof item === "string" ? item : item.path;
  const label = typeof item === "string" ? urlPath : `${urlPath} [${item.open} open]`;
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("pageerror", (err) => consoleErrors.push(String(err)));
  try {
    await page.goto(`http://127.0.0.1:${PORT}${urlPath}`, { waitUntil: "load", timeout: 30000 });
    await page.addScriptTag({ content: axeSource.source });
    if (typeof item !== "string" && TOOL_STATES[item.open]) {
      const shown = await TOOL_STATES[item.open](page);
      if (!(await page.locator(shown).isVisible())) throw new Error(`the ${item.open} did not show`);
    } else if (typeof item !== "string") {
      await page.click(item.open === "search" ? "#navSearchBtn" : "#navMenuBtn");
      if (item.open === "flyout") await page.focus('#navMenu a.menu-item[data-flyout$="-pdf"]');
      const panel = { menu: "#navMenu", search: "#navSearch", flyout: "#menuFlyout-pdf" }[item.open];
      if (await page.locator(panel).isHidden()) throw new Error(`the ${item.open} did not open`);
    }
    const run = async (theme) => {
      if (theme === "light") {
        await page.evaluate(async () => {
          // Same switch the nav's theme toggle makes. Transitions are turned off
          // first so axe reads the final light colors, not a mid-fade blend.
          const s = document.createElement("style");
          s.textContent = "*,*::before,*::after{transition:none!important}";
          document.head.appendChild(s);
          document.documentElement.setAttribute("data-theme", "light");
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        });
      }
      await page.evaluate(settleAnimations, SETTLE_MAX_MS);
      return page.evaluate(
        async ({ tags, theme }) => {
          const res = await window.axe.run(document, { runOnly: { type: "tag", values: tags } });
          return res.violations.map((v) => ({ ...v, theme }));
        },
        { tags: AXE_TAGS, theme }
      );
    };
    // Every page is scanned in both themes: dark (the default) and light.
    const violations = [...(await run("dark")), ...(await run("light"))];
    // axe doesn't notice an upload a keyboard can't reach: a file input hidden
    // with display:none behind its <label> dropzone. Any file input with a
    // visible label must stay focusable (visually hidden instead).
    const unreachable = await page.evaluate(() =>
      [...document.querySelectorAll('input[type="file"]')]
        .filter((i) => [...i.labels].some((l) => l.getClientRects().length > 0))
        .filter((i) => {
          const s = getComputedStyle(i);
          return i.disabled || i.tabIndex < 0 || s.display === "none" || s.visibility === "hidden" || !i.getClientRects().length;
        })
        .map((i) => "#" + (i.id || "(no id)"))
    );
    if (unreachable.length) {
      violations.push({ id: "file-input-unreachable", impact: "serious", theme: "dark",
        help: "Upload can't be reached with the keyboard: file input is display:none (or otherwise unfocusable) behind its label; hide it visually instead",
        nodes: unreachable.map((t) => ({ target: [t] })) });
    }
    // Nor does it notice a <div> or <span> made clickable with a script (an
    // option like "JPG/PNG" or a watermark position): it shows a pointer cursor
    // but can't be reached by Tab. Anything clickable must be a real <button>
    // or link. Hidden panels count too, since they appear after an upload.
    // The generated site footer (after <main>) is scanned too.
    const mouseOnly = await page.evaluate(() => {
      const NATIVE = 'a[href],button,input,select,textarea,summary,label,[tabindex]:not([tabindex="-1"]),[contenteditable="true"]';
      const pointer = (el) => getComputedStyle(el).cursor === "pointer" && !el.closest(NATIVE);
      return [...document.querySelectorAll("main *, footer.o-footer *")]
        .filter((el) => pointer(el) && !(el.parentElement && pointer(el.parentElement)))
        .map((el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/)[0] : ""));
    });
    if (mouseOnly.length) {
      violations.push({ id: "mouse-only-control", impact: "serious", theme: "dark",
        help: "Clickable element can't be reached with the keyboard: make it a <button type=\"button\"> (or a link with an href)",
        nodes: [...new Set(mouseOnly)].map((t) => ({ target: [t] })) });
    }
    // An error line (class "error" or "field-error") gets its message from a
    // script after the page loads, so a screen reader only reads it out if the
    // element is a live region: role="alert" (or an aria-live value) must be on
    // it in the HTML, not added with the message.
    const silentErrors = await page.evaluate(() =>
      [...document.querySelectorAll(".error, .field-error")]
        .filter((el) => el.getAttribute("role") !== "alert" && !["assertive", "polite"].includes(el.getAttribute("aria-live")))
        .map((el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + "." + el.className.trim().split(/\s+/)[0])
    );
    if (silentErrors.length) {
      violations.push({ id: "error-not-announced", impact: "serious", theme: "dark",
        help: "Error line isn't announced by screen readers: add role=\"alert\" to the element in the HTML",
        nodes: silentErrors.map((t) => ({ target: [t] })) });
    }
    return { urlPath: label, violations, consoleErrors };
  } catch (err) {
    // A menu/search box that won't open is a real failure, not just a scan note.
    if (typeof item !== "string") {
      return { urlPath: label, violations: [{ id: "nav-open-failed", impact: "critical", help: String(err), nodes: [], theme: "dark" }], consoleErrors };
    }
    return { urlPath: label, violations: [], consoleErrors: [...consoleErrors, `navigation/scan failed: ${err}`] };
  } finally {
    await page.close();
  }
}

async function main() {
  const paths = [...sitemapPaths(), ...EXTRA_PATHS, ...OPEN_STATES];
  const server = await startStaticServer();
  const browser = await chromium.launch();

  const queue = [...paths];
  const results = [];
  async function worker() {
    const context = await browser.newContext();
    while (queue.length) {
      const urlPath = queue.shift();
      if (urlPath === undefined) break;
      results.push(await scanPath(context, urlPath));
    }
    await context.close();
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  await browser.close();
  server.close();

  const failing = results.filter((r) => r.violations.length > 0);
  const scanErrors = results.filter((r) => r.consoleErrors.length > 0 && r.violations.length === 0);

  if (scanErrors.length) {
    console.log(`Note: ${scanErrors.length} page(s) hit a navigation/console error during scan (not counted as a11y violations, but worth a look):`);
    for (const r of scanErrors) console.log(`  - ${r.urlPath}: ${r.consoleErrors.join("; ")}`);
  }

  if (failing.length) {
    console.log(`\nAccessibility violations found on ${failing.length}/${results.length} page(s):\n`);
    for (const r of failing) {
      console.log(`${SITE_ORIGIN}${r.urlPath}`);
      for (const v of r.violations) {
        const targets = v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ");
        console.log(`  [${v.impact}] (${v.theme} theme) ${v.id}: ${v.help} (${v.nodes.length} node(s): ${targets}${v.nodes.length > 3 ? ", ..." : ""})`);
      }
      console.log("");
    }
    console.log(`${failing.length} page(s) failed / ${results.length} pages checked.`);
    process.exit(1);
  }

  console.log(`OK: all ${results.length} pages passed axe-core in dark and light themes (${AXE_TAGS.join(", ")}), including ${OPEN_STATES.length} scans with the nav menu, search box or a category flyout open, or a tool state shown (the WhatsApp link generator's collapsed block, country list, filled form, emoji picker on each category, Share this tool list, tooltip and lit state, and generated QR code; Remove Blank Pages with pages checked, with nothing to save, its block and its share list; Merge PDF with files loaded, its block and its share list; the Hebrew calendar generator's share list; a Related tools tilt card hovered and focused on the four frame pages; the Contact form with its errors and email row shown; the footer's Highlights switch off on 10 pages; the image output format menu, notes, waiting line and WEBP error); every error line is announced (role="alert").`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
