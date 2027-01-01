// Unit tests for the page view helper, orisodPageView(), which the tools that draw on a PDF's pages share.
//
// Run: node --test "scripts/tests/*.test.mjs"   (CI: the "smoke" job of check-smoke, before the browser tests)
//
// They run the source, assets/js/orisod-page-view.js, on pages made with the site's own pdf-lib, saved and loaded
// again, and check that every page carrying the "Orisod page view" block carries it byte for byte.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8").replace(/\r\n/g, "\n");
const source = read("assets/js/orisod-page-view.js");
const orisodPageView = new Function(`${source}\nreturn orisodPageView;`)();
const module = { exports: {} };
new Function("module", "exports", read("assets/vendor/pdf-lib/1.17.1/pdf-lib.min.js"))(module, module.exports);
const { PDFDocument, PDFName } = module.exports;

// A saved and reloaded one-page PDF whose page has these entries; those in inherited are on its parent instead.
async function pageWith({ inherited = {}, ...own }) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.node.delete(PDFName.of("MediaBox"));
  const put = (node, entries) => Object.entries(entries).forEach(([k, v]) => node.set(PDFName.of(k), doc.context.obj(v)));
  put(page.node, own);
  put(page.node.Parent(), inherited);
  return (await PDFDocument.load(await doc.save())).getPages()[0];
}
const LETTER = [0, 0, 612, 792], CROP = [100, 150, 500, 700];

// The page as stored, its size as shown, and where the shown page's bottom left corner and a point 10 right and 20 up are stored.
const CASES = [
  ["a normal page", { MediaBox: LETTER }, [612, 792, 0], [0, 0], [10, 20]],
  ["turned 90", { MediaBox: LETTER, Rotate: 90 }, [792, 612, 90], [612, 0], [592, 10]],
  ["turned 180", { MediaBox: LETTER, Rotate: 180 }, [612, 792, 180], [612, 792], [602, 772]],
  ["turned 270", { MediaBox: LETTER, Rotate: 270 }, [792, 612, 270], [0, 792], [20, 782]],
  ["turned -90, the same as 270", { MediaBox: LETTER, Rotate: -90 }, [792, 612, 270], [0, 792], [20, 782]],
  ["turned -270, the same as 90", { MediaBox: LETTER, Rotate: -270 }, [792, 612, 90], [612, 0], [592, 10]],
  ["turned 450, the same as 90", { MediaBox: LETTER, Rotate: 450 }, [792, 612, 90], [612, 0], [592, 10]],
  ["turned 360, not at all", { MediaBox: LETTER, Rotate: 360 }, [612, 792, 0], [0, 0], [10, 20]],
  ["a turn of 45, which counts as none", { MediaBox: LETTER, Rotate: 45 }, [612, 792, 0], [0, 0], [10, 20]],
  ["landscape", { MediaBox: [0, 0, 792, 612] }, [792, 612, 0], [0, 0], [10, 20]],
  ["not starting at 0,0", { MediaBox: [50, 100, 662, 892] }, [612, 792, 0], [50, 100], [60, 120]],
  ["starting below 0,0", { MediaBox: [-50, -100, 562, 692] }, [612, 792, 0], [-50, -100], [-40, -80]],
  ["corners the other way round", { MediaBox: [612, 792, 0, 0] }, [612, 792, 0], [0, 0], [10, 20]],
  ["cropped", { MediaBox: LETTER, CropBox: CROP }, [400, 550, 0], [100, 150], [110, 170]],
  ["cropped and turned 90", { MediaBox: LETTER, CropBox: CROP, Rotate: 90 }, [550, 400, 90], [500, 150], [480, 160]],
  ["cropped and turned 180", { MediaBox: LETTER, CropBox: CROP, Rotate: 180 }, [400, 550, 180], [500, 700], [490, 680]],
  ["cropped and turned 270", { MediaBox: LETTER, CropBox: CROP, Rotate: 270 }, [550, 400, 270], [100, 700], [120, 690]],
  ["a crop reaching outside the page", { MediaBox: LETTER, CropBox: [-20, 40, 380, 900] }, [380, 752, 0], [0, 40], [10, 60]],
  ["a crop outside the page, which is ignored", { MediaBox: LETTER, CropBox: [700, 800, 900, 1000] }, [612, 792, 0], [0, 0], [10, 20]],
  ["an empty crop, which is ignored", { MediaBox: LETTER, CropBox: [0, 0, 0, 0] }, [612, 792, 0], [0, 0], [10, 20]],
  ["a crop of three numbers, which is ignored", { MediaBox: LETTER, CropBox: [0, 0, 100] }, [612, 792, 0], [0, 0], [10, 20]],
  ["everything from the parent", { inherited: { MediaBox: LETTER, CropBox: CROP, Rotate: -90 } }, [550, 400, 270], [100, 700], [120, 690]],
  ["the page's own turn over its parent's", { Rotate: 0, inherited: { MediaBox: LETTER, Rotate: 90 } }, [612, 792, 0], [0, 0], [10, 20]],
  ["no media box, taken as Letter", { inherited: {} }, [612, 792, 0], [0, 0], [10, 20]],
];
for (const [label, entries, [width, height, rotation], corner, point] of CASES) {
  test(label, async () => {
    const page = await pageWith(entries), before = page.node.toString();
    const view = orisodPageView(page);
    assert.deepEqual([view.width, view.height, view.rotation], [width, height, rotation]);
    const place = ({ x, y }) => [x, y];
    assert.deepEqual(place(view.at(0, 0)), corner);
    assert.deepEqual(place(view.at(10, 20)), point);
    assert.deepEqual(view.at(0, 0).rotate, { type: "degrees", angle: rotation });
    assert.deepEqual(view.at(0, 0, 30).rotate, { type: "degrees", angle: rotation + 30 });
    assert.equal(page.node.toString(), before, "the page was changed");
  });
}

test("the four corners of the page as shown are the four corners of the part that shows", async () => {
  for (const Rotate of [0, 90, 180, 270]) {
    const view = orisodPageView(await pageWith({ MediaBox: LETTER, CropBox: CROP, Rotate }));
    const corners = [[0, 0], [view.width, 0], [0, view.height], [view.width, view.height]].map(([x, y]) => { const p = view.at(x, y); return `${p.x},${p.y}`; });
    assert.deepEqual(corners.sort(), ["100,150", "100,700", "500,150", "500,700"]);
  }
});

test("box and matrix put the part that shows upright, with its corner at 0,0", async () => {
  for (const Rotate of [0, 90, 180, 270]) {
    const view = orisodPageView(await pageWith({ MediaBox: LETTER, CropBox: CROP, Rotate }));
    assert.deepEqual(view.box, { left: 100, bottom: 150, right: 500, top: 700 });
    const [a, b, c, d, e, f] = view.matrix;
    for (const [x, y] of [[0, 0], [10, 20], [view.width, view.height]]) {
      const p = view.at(x, y);
      assert.deepEqual([a * p.x + c * p.y + e, b * p.x + d * p.y + f], [x, y], `turned ${Rotate}`);
    }
  }
});

test("on a normal page box and matrix are the ones pdf-lib uses by itself", async () => {
  const embed = async (...args) => {
    const from = await PDFDocument.create(), page = from.addPage([612, 792]);
    page.drawRectangle({ x: 10, y: 20, width: 30, height: 40 });
    const doc = await PDFDocument.create(), view = orisodPageView(page);
    const [embedded] = await doc.embedPages([page], ...(args.length ? [[view.box], [view.matrix]] : []));
    await embedded.embed();
    const dict = doc.context.lookup(embedded.ref).dict;
    return [embedded.width, embedded.height, ...["BBox", "Matrix"].map((k) => String(dict.get(PDFName.of(k))))];
  };
  assert.deepEqual(await embed("ours"), await embed());
});

test("on a normal page nothing pdf-lib writes changes", async () => {
  const write = async (through) => {
    const doc = await PDFDocument.create(), page = doc.addPage([595.28, 841.89]), view = orisodPageView(page);
    const { width, height } = page.getSize();
    assert.deepEqual([view.width, view.height], [width, height]);
    const at = (x, y) => (through ? view.at(x, y) : { x, y });
    page.drawRectangle({ ...at(10.1, 20.2), width: 30, height: 40 });
    page.drawLine({ start: at(1.1, 2.2), end: at(3.3, 4.4) });
    return page.node.Contents().toString() + page.getContentStream().getContentsString();
  };
  assert.equal(await write(true), await write(false));
});

test("every page with the block has the source, and they are the twenty tool pages", async () => {
  const tools = ["add-page-numbers", "add-stamps", "crop-pdf-pages", "n-up-pdf", "pdf-booklet-maker", "pdf-editor", "pdf-header-footer", "resize-pdf-pages",
    "sign-pdf", "watermark-pdf"];
  for (const page of tools.flatMap((t) => [`${t}/index.html`, `es/${t}/index.html`])) {
    const html = read(page), start = html.indexOf("// Orisod page view: start"), end = html.indexOf("// Orisod page view: end");
    assert.ok(start > 0 && end > start, `${page} has no "Orisod page view" block`);
    assert.equal(html.slice(html.indexOf("\n", start) + 1, end), source, `${page} has another copy`);
  }
});
