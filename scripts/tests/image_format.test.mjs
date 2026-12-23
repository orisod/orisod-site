// Unit tests for the image output format rule (assets/format/orisod-format.js): the format read from a file's first
// bytes, and orisodPickFormat(), the one place that decides the output format, the menu's first option and the notes.
//
// Run: node --test "scripts/tests/*.test.mjs"   (CI: the "smoke" job of check-smoke)
// Every page's copy equals this source (scripts/sync_format.py --check), so the source is what is tested here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SOURCE = readFileSync(new URL("../../assets/format/orisod-format.js", import.meta.url), "utf-8");
const { orisodFormatOf: formatOf, orisodPickFormat: pick, orisodReadFormat: readFormat } =
  new Function(`const ORISOD_FORMAT_TEXT = {};\n${SOURCE}\nreturn { orisodFormatOf, orisodPickFormat, orisodReadFormat };`)();
const bytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const ftyp = (...brands) => bytes(`\0\0\0${String.fromCharCode(8 + 4 * (brands.length + 1))}ftyp${brands[0]}\0\0\0\0${brands.slice(1).join("")}`);

test("formats are read from the first bytes", () => {
  const cases = { jpg: "\xff\xd8\xff\xe0", png: "\x89PNG\r\n\x1a\n", webp: "RIFF\x10\0\0\0WEBPVP8X", gif: "GIF89a", bmp: "BM\x10\0",
    tiff: "II*\0", ico: "\0\0\x01\0", svg: '<?xml version="1.0"?>\n<!-- logo -->\n<svg xmlns="x">' };
  for (const [want, text] of Object.entries(cases)) assert.equal(formatOf(bytes(text)), want);
  assert.equal(formatOf(bytes("GIF87a")), "gif");
  assert.equal(formatOf(bytes("MM\0*")), "tiff");
  assert.equal(formatOf(ftyp("avif", "mif1", "miaf")), "avif");
  assert.equal(formatOf(ftyp("mif1", "avif")), "avif");
  assert.equal(formatOf(ftyp("avis")), "avif");
  assert.equal(formatOf(ftyp("heic", "mif1")), "heic");
  assert.equal(formatOf(ftyp("isom", "mp42")), "");
  for (const junk of ["", "hello", "RIFF\x10\0\0\0WAVE", "GIF90a", "\x89PNG"]) assert.equal(formatOf(bytes(junk)), "");
});

test("the bytes win over the file's name and type; an SVG the bytes don't show is taken by type", async () => {
  assert.equal(await readFormat(new File([bytes("\x89PNG\r\n\x1a\n")], "photo.jpg", { type: "image/jpeg" })), "png");
  assert.equal(await readFormat(new File([" ".repeat(5000) + "<svg/>"], "logo", { type: "image/svg+xml" })), "svg");
  assert.equal(await readFormat(new File(["nothing"], "a.png", { type: "image/png" })), "");
});

test("JPG, PNG and WEBP keep their format, with no note", () => {
  for (const source of ["jpg", "png", "webp"]) assert.deepEqual(pick({ source }), { format: source, first: "same", notes: [] });
});

test("inputs no browser writes: the table", () => {
  for (const source of ["svg", "bmp", "ico", "tiff", ""]) assert.deepEqual(pick({ source }), { format: "png", first: "auto_png", notes: [] });
  assert.deepEqual(pick({ source: "gif" }), { format: "png", first: "auto_png", notes: ["gif_note"] });
  for (const source of ["avif", "heic"]) {
    assert.deepEqual(pick({ source, opaque: true }), { format: "jpg", first: "auto_jpg", notes: [] });
    assert.deepEqual(pick({ source, opaque: false }), { format: "png", first: "auto_png", notes: [] });
  }
});

test("a browser that can't write WEBP: PNG, named as such, with the note", () => {
  assert.deepEqual(pick({ source: "webp", webp: false }), { format: "png", first: "auto_png", notes: ["webp_note"] });
  assert.deepEqual(pick({ source: "png", webp: false }), { format: "png", first: "same", notes: [] });
  assert.deepEqual(pick({ source: "jpg", choice: "webp", webp: false }), { format: "png", first: "same", notes: ["webp_note"] });
});

test("the menu overrides; JPG from a format that can be transparent brings the note", () => {
  assert.deepEqual(pick({ source: "jpg", choice: "png" }), { format: "png", first: "same", notes: [] });
  for (const source of ["png", "webp", "svg"]) assert.deepEqual(pick({ source, choice: "jpg" }).notes, ["jpg_note"]);
  for (const source of ["jpg", "bmp"]) assert.deepEqual(pick({ source, choice: "jpg" }).notes, []);
  assert.deepEqual(pick({ source: "gif", choice: "jpg" }), { format: "jpg", first: "auto_png", notes: ["jpg_note", "gif_note"] });
  assert.deepEqual(pick({ source: "avif", opaque: true, choice: "jpg" }).notes, []);
  assert.deepEqual(pick({ source: "avif", opaque: false, choice: "jpg" }).notes, ["jpg_note"]);
});

test("rounded corners need PNG for every input, and no WEBP note", () => {
  for (const source of ["jpg", "webp", "avif", "bmp"]) assert.deepEqual(pick({ source, png: true, webp: false }), { format: "png", first: "auto_png", notes: [] });
  assert.equal(pick({ source: "png", png: true }).first, "same");
  assert.deepEqual(pick({ source: "jpg", png: true, choice: "jpg" }).notes, ["jpg_note"]);
});

test("Compress Image always writes JPG; its note covers every format that can be transparent", () => {
  for (const source of ["png", "webp", "svg", "avif", "heic"]) assert.deepEqual(pick({ source, jpgOnly: true }), { format: "jpg", first: "same", notes: ["compress_note"] });
  assert.deepEqual(pick({ source: "gif", jpgOnly: true }).notes, ["compress_note", "gif_note"]);
  for (const source of ["jpg", "bmp"]) assert.deepEqual(pick({ source, jpgOnly: true }).notes, []);
});
