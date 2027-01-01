/**
 * Smoke cases for Fill PDF Forms: every box lies over its field on every kind of page and at every width, what the
 * form already holds is shown and kept, and only the fields the person changes are written.
 * scripts/test_vendor_smoke.js runs them with its other cases and passes its own helpers in.
 *
 * formPdf() writes a form by hand (not with pdf-lib, which the tool uses): the same fields on each kind of page in
 * SHAPES (page_geometry_cases.js), upright as shown, each look with a thin frame, so the rendered page tells where the
 * field is. A field's place is [x, y, width, height] in points from the top left corner of the page as shown, or a list
 * of them for a field in several places.
 */
import { SHAPES, openGeo, setUpGeo, tap } from "./page_geometry_cases.js";

const near = (a, b, tol) => Math.abs(a - b) <= tol;
const r1 = (v) => Math.round(v * 10) / 10;
const COLORS = ["Red", "Blue", "Green"], CODES = ["R1", "B2", "G3"];
const ROWS = Array.from({ length: 12 }, (_, i) => 20 + i * 28);
// value: what the file holds. look: how it's drawn in the file ("" for an empty frame, null for no look at all).
const FIELDS = [
  { id: "emptyText", kind: "text", at: [20, ROWS[0], 150, 20], value: null, look: "" },
  { id: "filledText", kind: "text", at: [20, ROWS[1], 150, 20], value: "Kept text", look: "Kept text" },
  { id: "readOnlyText", kind: "text", at: [20, ROWS[2], 150, 20], value: "Read only 42", look: "Read only 42", readOnly: true, colour: "0.7 0 0.5 rg" },
  { id: "noLookText", kind: "text", at: [20, ROWS[3], 150, 20], value: "Never drawn", look: null },
  { id: "emptyLines", kind: "lines", at: [20, ROWS[4], 150, 46], value: null, look: null, noTurn: true },
  { id: "filledLines", kind: "lines", at: [20, ROWS[6], 150, 46], value: "First line\\nSecond line", look: ["First line", "Second line"] },
  { id: "clearMe", kind: "text", at: [20, ROWS[8], 150, 20], value: "Clear this", look: "Clear this" },
  { id: "hiddenText", kind: "text", at: [20, ROWS[9], 150, 20], value: "Hidden secret", look: "Hidden secret", flags: 2 },
  { id: "emptyBox", kind: "check", at: [200, ROWS[0], 16, 16], value: "Off" },
  { id: "tickedBox", kind: "check", at: [240, ROWS[0], 16, 16], value: "Yes" },
  { id: "readOnlyBox", kind: "check", at: [280, ROWS[0], 16, 16], value: "Yes", readOnly: true },
  { id: "tinyBox", kind: "check", at: [320, ROWS[0], 7, 7], value: "Yes", noOff: true },
  { id: "emptyRadio", kind: "radio", at: [[200, ROWS[1], 16, 16], [240, ROWS[1], 16, 16]], value: "Off" },
  { id: "pickedRadio", kind: "radio", at: [[290, ROWS[1], 16, 16], [330, ROWS[1], 16, 16]], value: "b" },
  { id: "emptyDrop", kind: "drop", at: [200, ROWS[2], 150, 20], value: null, look: "" },
  { id: "pickedDrop", kind: "drop", at: [200, ROWS[3], 150, 20], value: "B2", look: "Blue" },
  { id: "readOnlyDrop", kind: "drop", at: [200, ROWS[4], 150, 20], value: "G3", look: "Green", readOnly: true },
  { id: "emptyList", kind: "list", at: [200, ROWS[5], 150, 50], value: null, look: "" },
  { id: "pickedList", kind: "list", at: [200, ROWS[7], 150, 50], value: "G3", look: "Green" },
];

export function formPdf(shapes = SHAPES, fields = FIELDS, { needAppearances = false } = {}) {
  const objs = ["<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>", ""];
  const add = (o) => { objs.push(o); return `${objs.length} 0 R`; };
  const roots = [];
  const kids = shapes.map((s, n) => {
    const [l, b, r, t] = s.box;
    const stored = (x, y) => ({ 0: [l + x, b + y], 90: [r - y, b + x], 180: [r - x, t - y], 270: [l + y, t - x] })[s.turn];
    const rectOf = ([x, y, w, h]) => { const p = stored(x, s.h - y - h), q = stored(x + w, s.h - y); return [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])].join(" "); };
    // `shift` draws it away from 0,0 and at half the size, which a reader undoes to fit the field.
    const drawing = ([, , w, h], content, shift) => {
      if (shift) {
        const body = `q 0.5 0 0 0.5 100 50 cm q 0.2 0.2 0.2 RG 1 w 0.5 0.5 ${w - 1} ${h - 1} re S Q ${content} Q`;
        return add(`<< /Type /XObject /Subtype /Form /BBox [100 50 ${100 + w / 2} ${50 + h / 2}] /Resources << /Font << /Helv 3 0 R >> >> /Length ${body.length} >>\nstream\n${body}\nendstream`);
      }
      const matrix = { 0: [1, 0, 0, 1, 0, 0], 90: [0, 1, -1, 0, h, 0], 180: [-1, 0, 0, -1, w, h], 270: [0, -1, 1, 0, 0, w] }[s.turn];
      const body = `q 0.2 0.2 0.2 RG 1 w 0.5 0.5 ${w - 1} ${h - 1} re S Q ${content}`;
      return add(`<< /Type /XObject /Subtype /Form /BBox [0 0 ${w} ${h}] /Matrix [${matrix.join(" ")}] /Resources << /Font << /Helv 3 0 R >> >> /Length ${body.length} >>\nstream\n${body}\nendstream`);
    };
    const words = (at, lines, colour = "0 g") => [lines].flat().filter(Boolean).map((line, i) => `BT /Helv 10 Tf ${colour} 4 ${at[3] - 14 - i * 12} Td (${line}) Tj ET`).join(" ");
    const annots = [], own = [];
    const onPage = (ref) => { annots.push(ref); return ref; };
    for (const f of fields) {
      const widget = (at, rest) => `/Type /Annot /Subtype /Widget /Rect [${rectOf(at)}] /F ${4 | (f.flags || 0)}${s.turn && !f.noTurn ? ` /MK << /R ${s.turn} >>` : ""} ${rest}`;
      const name = `/T (${f.id}${n})`, ff = (bits) => `/Ff ${bits | (f.readOnly ? 1 : 0)}`, da = "/DA (/Helv 10 Tf 0 g)";
      if (f.kind === "radio") {
        const parent = `${objs.length + 1 + f.at.length * 3} 0 R`, states = ["a", "b"];
        const buttons = f.at.map((at, i) => {
          const on = drawing(at, `0 g 4 4 ${at[2] - 8} ${at[3] - 8} re f`), off = drawing(at, "");
          return onPage(add(`<< /Parent ${parent} ${widget(at, `/AS /${f.value === states[i] ? states[i] : "Off"} /AP << /N << /${states[i]} ${on} /Off ${off} >> >>`)} >>`));
        });
        own.push(add(`<< /FT /Btn ${ff(1 << 15)} ${name} /V /${f.value} /Kids [${buttons.join(" ")}] >>`));
        continue;
      }
      if (f.kind === "text" && Array.isArray(f.at[0])) {
        const parent = `${objs.length + 1 + f.at.length * 2} 0 R`;
        const places = f.at.map((at) => { const look = drawing(at, words(at, f.look)); return onPage(add(`<< /Parent ${parent} ${widget(at, `/AP << /N ${look} >>`)} >>`)); });
        own.push(add(`<< /FT /Tx ${ff(0)} ${name} ${da}${f.value === null ? "" : ` /V (${f.value})`} /Kids [${places.join(" ")}] >>`));
        continue;
      }
      let rest;
      if (f.kind === "check") {
        const on = drawing(f.at, `0 g ${f.at[2] / 4} ${f.at[3] / 4} ${f.at[2] / 2} ${f.at[3] / 2} re f`);
        rest = `/FT /Btn ${ff(0)} /V /${f.value} /AS /${f.value} /AP << /N << /Yes ${on}${f.noOff ? "" : ` /Off ${drawing(f.at, "")}`} >> >>`;
      } else {
        const type = { text: `/FT /Tx ${ff(0)}`, lines: `/FT /Tx ${ff(1 << 12)}`, drop: `/FT /Ch ${ff(1 << 17)}`, list: `/FT /Ch ${ff(1 << 21)}` }[f.kind];
        const choices = /drop|list/.test(f.kind) ? ` /Opt [${COLORS.map((c, i) => `[(${CODES[i]}) (${c})]`).join(" ")}]` : "";
        const value = f.hex ? ` /V <${f.hex}>` : f.value === null ? "" : ` /V (${f.value})`;
        rest = `${type} ${da}${choices}${value}${f.look === null ? "" : ` /AP << /N ${drawing(f.at, words(f.at, f.look, f.colour), f.shift)} >>`}`;
      }
      if (f.kind === "signature") rest = "/FT /Sig";
      own.push(onPage(add(`<< ${name} ${widget(f.at, rest)} >>`)));
    }
    roots.push(...own);
    const boxes = `/MediaBox [${s.media.join(" ")}]${s.crop ? ` /CropBox [${s.crop.join(" ")}]` : ""}${s.rotate ? ` /Rotate ${s.rotate}` : ""}`;
    const page = (parent, rest) => `<< /Type /Page /Parent ${parent} ${rest} /Resources << >> /Annots [${annots.join(" ")}] >>`;
    if (!s.inherited) return add(page("2 0 R", boxes));
    const parent = `${objs.length + 2} 0 R`, kid = add(page(parent, ""));
    return add(`<< /Type /Pages /Parent 2 0 R /Kids [${kid}] /Count 1 ${boxes} >>`);
  });
  objs[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${shapes.length} >>`;
  objs[3] = `<< /Fields [${roots.join(" ")}] /DA (/Helv 10 Tf 0 g) /DR << /Font << /Helv 3 0 R >> >>${needAppearances ? " /NeedAppearances true" : ""} >>`;
  let out = "%PDF-1.7\n";
  const offsets = objs.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

export function formCases({ expect, mustFail, savedFrom, PDFJS, PDFJS_WORKER, PDFLIB }) {
  const open = async (page, name, buffer) => {
    await page.setInputFiles("#fileInput", { name, mimeType: "application/pdf", buffer });
    await page.waitForFunction((name) => document.getElementById("fileStatus").textContent.includes(name) && !document.getElementById("formWorkspace").hidden && !document.getElementById("downloadBtn").disabled, name, { timeout: 30000 });
  };
  const save = async (page) => {
    await page.evaluate(() => { document.getElementById("result").innerHTML = ""; });
    await page.click("#downloadBtn");
    const link = page.locator("#result a[download]");
    await link.waitFor({ timeout: 30000 }).catch(async () => { throw new Error(`no download; the page says "${await page.textContent("#errorMsg")}"`); });
    return savedFrom(page, () => link.click());
  };
  // Every box on the screen as parts of its page's picture, in the fields' order, with what it holds.
  const boxes = (page) => page.evaluate(() => [...document.querySelectorAll(".form-page-wrap")].map((wrap) => {
    const c = wrap.querySelector("canvas").getBoundingClientRect();
    return { w: c.width, h: c.height, boxes: [...wrap.querySelectorAll(".field-overlay")].map((o) => {
      const b = o.getBoundingClientRect(), el = o.querySelector("input,select,textarea");
      return { x: (b.left - c.left) / c.width, y: (b.top - c.top) / c.height, w: b.width / c.width, h: b.height / c.height, disabled: el?.disabled,
        holds: !el ? null : /checkbox|radio/.test(el.type) ? el.checked : el.tagName === "SELECT" ? [...el.selectedOptions].map((o) => o.textContent).join() : el.value };
    }) };
  }));
  // The fields that show, one entry per widget (a radio group has several).
  const WIDGETS = FIELDS.filter((f) => !f.flags).flatMap((f) => (f.kind === "radio" ? f.at.map((at, i) => ({ ...f, at, holds: f.value === ["a", "b"][i] })) : [{
    ...f, holds: f.kind === "check" ? f.value === "Yes" : /drop|list/.test(f.kind) ? (f.value ? COLORS[CODES.indexOf(f.value)] : "") : (f.value || "").replace("\\n", "\n") }]));
  const index = (id, n = 0) => WIDGETS.findIndex((w) => w.id === id) + n;

  function expectBoxes(pages, label) {
    expect(pages.length === SHAPES.length, `${label}: ${pages.length} pages with fields`);
    SHAPES.forEach((s, n) => {
      expect(pages[n].boxes.length === WIDGETS.length, `${label}, ${s.label} page: ${pages[n].boxes.length} boxes, not ${WIDGETS.length}`);
      WIDGETS.forEach((f, i) => {
        const b = pages[n].boxes[i], px = [pages[n].w, pages[n].h, pages[n].w, pages[n].h], got = [b.x, b.y, b.w, b.h], want = [f.at[0] / s.w, f.at[1] / s.h, f.at[2] / s.w, f.at[3] / s.h];
        expect(got.every((v, k) => near(v * px[k], want[k] * px[k], 0.75)), `${label}, ${s.label} page: the box of ${f.id} is at ${got.map((v, k) => r1(v * px[k]))} px, its field at ${want.map((v, k) => r1(v * px[k]))}`);
      });
    });
  }
  const expectHeld = (pages, want, label) => SHAPES.forEach((s, n) => WIDGETS.forEach((f, i) => {
    const w = want(f, i, n);
    expect(pages[n].boxes[i].holds === w, `${label}, ${s.label} page: ${f.id} shows ${JSON.stringify(pages[n].boxes[i].holds)}, not ${JSON.stringify(w)}`);
    expect(pages[n].boxes[i].disabled === !!f.readOnly, `${label}: ${f.id} ${f.readOnly ? "can" : "can't"} be changed`);
  }));
  // For each field of page n, in points: the box around what it draws in `key` (null if nothing), how much of its inside is
  // dark, and how far the two files' pictures of it are apart.
  const drawnIn = (page, key, n, other) => page.evaluate(async ([key, n, other, places]) => {
    const S = 2, data = async (k, fields) => { const c = await window.geo.sheet(k, n, S, fields); return c.getContext("2d").getImageData(0, 0, c.width, c.height); };
    const now = await data(key, 1), was = await data(other, 1);
    return places.map(([x, y, w, h]) => {
      let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, dark = 0, apart = 0, count = 0;
      for (let j = Math.round((y - 4) * S); j < (y + h + 4) * S; j++) for (let i = Math.round((x - 4) * S); i < (x + w + 4) * S; i++) {
        if (i < 0 || j < 0 || i >= now.width || j >= now.height) continue;
        const k = (j * now.width + i) * 4, d = now.data;
        if (d[k] + d[k + 1] + d[k + 2] < 600) { x0 = Math.min(x0, i); y0 = Math.min(y0, j); x1 = Math.max(x1, i + 1); y1 = Math.max(y1, j + 1); }
        const inside = i > (x + 2) * S && i < (x + w - 2) * S && j > (y + 2) * S && j < (y + h - 2) * S;
        if (inside) { count++; if (d[k] + d[k + 1] + d[k + 2] < 500) dark++; }
        apart = Math.max(apart, Math.abs(d[k] - was.data[k]), Math.abs(d[k + 1] - was.data[k + 1]), Math.abs(d[k + 2] - was.data[k + 2]));
      }
      return { box: x1 < 0 ? null : [x0 / S, y0 / S, (x1 - x0) / S, (y1 - y0) / S], dark: dark / count, apart };
    });
  }, [key, n, other, WIDGETS.map((f) => f.at)]);
  const texts = (page, key) => page.evaluate((key) => window.geo.texts(key), key);
  const inBox = (t, [x, y, w, h]) => t.angle === 0 && t.x >= x && t.x + t.length <= x + w + 0.5 && t.y > y + 3 && t.y <= y + h;
  function expectTextIn(items, text, f, label) {
    const got = items.filter((t) => t.text === text);
    expect(got.some((t) => inBox(t, f.at)), `${label}: "${text}" isn't upright in the box of ${f.id} (${got.map((t) => `at ${r1(t.x)}, ${r1(t.y)}, ${t.angle} degrees`).join("; ") || "not there"})`);
  }
  const expectNoText = (items, text, label) => expect(!items.some((t) => t.text.includes(text)), `${label}: "${text}" is on the page`);

  async function runFields(page) {
    await setUpGeo(page, { PDFJS, PDFJS_WORKER });
    const pdf = formPdf();
    await openGeo(page, "before", pdf);
    // The fixture itself: PDF.js draws every look exactly where FIELDS says the field is.
    for (const [n, s] of SHAPES.entries()) (await drawnIn(page, "before", n + 1, "before")).forEach((d, i) => {
      const f = WIDGETS[i], none = f.look === null;
      expect(none ? !d.box : d.box && d.box.every((v, k) => near(v, f.at[k], 0.6)), `the test PDF's ${s.label} page draws ${f.id} at ${d.box}, not ${f.at}`);
    });
    let last;
    for (const width of [1280, 390]) {
      const phone = width === 390, label = `at ${width} px`;
      await page.setViewportSize({ width, height: 844 });
      await open(page, `form-${width}.pdf`, pdf);
      const first = await boxes(page);
      expectBoxes(first, label);
      expectHeld(first, (f) => f.holds, label);

      // Nothing changed: the download looks as the form did. The fields that had no look are drawn now, hidden ones aren't.
      const untouched = await save(page);
      expect(/-(filled|rellenado)-orisod\.pdf$/.test(untouched.name), `${label}: the untouched form came out as ${untouched.name}`);
      await openGeo(page, "after", untouched.bytes);
      const kept = await texts(page, "after");
      for (const [n, s] of SHAPES.entries()) {
        const at = `${label}, nothing changed, ${s.label} page`;
        (await drawnIn(page, "after", n + 1, "before")).forEach((d, i) => { if (WIDGETS[i].look !== null) expect(d.apart < 40, `${at}: ${WIDGETS[i].id} doesn't look as it did (${d.apart})`); });
        for (const f of WIDGETS) if (f.value && /text|lines/.test(f.kind)) for (const line of f.holds.split("\n")) expectTextIn(kept[n].items, line, f, at);
        expectNoText(kept[n].items, "secret", at);
        last = { items: kept[n].items };
      }

      // Change some of them, with the mouse or a finger, on every page.
      const control = (n, id, k = 0) => page.locator(".form-page-wrap").nth(n).locator(".field-overlay").nth(index(id, k)).locator("input,select,textarea");
      // Each press at another height of the screen than the one before: two quick taps on one spot are a double tap.
      let presses = 0;
      const press = async (n, id, k) => {
        const el = control(n, id, k);
        await el.evaluate((e, part) => { const r = e.getBoundingClientRect(); window.scrollBy(0, r.top - innerHeight * part); }, [0.35, 0.5, 0.65][presses++ % 3]);
        const b = await el.boundingBox();
        await tap(page, b.x + b.width / 2, b.y + b.height / 2, phone);
        return el;
      };
      const type = async (n, id, text) => {
        const el = await press(n, id);
        await page.waitForFunction((e) => document.activeElement === e, await el.elementHandle(), { timeout: 5000 }).catch(() => { throw new Error(`${label}: a ${phone ? "tap" : "click"} on ${id} of page ${n + 1} reached another place`); });
        await page.keyboard.press("Control+A");
        if (text) await page.keyboard.type(text); else await page.keyboard.press("Delete");
      };
      for (const n of SHAPES.keys()) {
        await type(n, "emptyText", "Typed " + n);
        await type(n, "emptyLines", "Top\nUnder it");
        await type(n, "clearMe", "");
        await press(n, "emptyBox");
        await press(n, "emptyRadio", 1);
        await press(n, "pickedRadio", 0);
        await control(n, "emptyDrop").selectOption({ label: "Green" });
        await control(n, "emptyList").selectOption({ label: "Red" });
      }
      const CHANGED = { emptyText: (n) => "Typed " + n, emptyLines: () => "Top\nUnder it", clearMe: () => "", emptyBox: () => true, emptyRadio: (n, k) => k === 1, pickedRadio: (n, k) => k === 0, emptyDrop: () => "Green", emptyList: () => "Red" };
      const now = (f, i, n) => (CHANGED[f.id] ? CHANGED[f.id](n, i - index(f.id)) : f.holds);
      expectHeld(await boxes(page), now, `${label}, changed`);

      // Other widths, and the phone on its side: the boxes stay on their fields and keep what was typed.
      for (const [w, h] of phone ? [[320, 700], [360, 740], [844, 390], [390, 844]] : [[700, 900], [1280, 844]]) {
        await page.setViewportSize({ width: w, height: h });
        await page.waitForTimeout(120);
        const shown = await boxes(page);
        expectBoxes(shown, `after a resize to ${w} px`);
        expectHeld(shown, now, `after a resize to ${w} px`);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        expect(over <= 0, `at ${w} px the page scrolls ${over} px sideways`);
        last.shown = shown;
      }

      const changed = await save(page);
      await openGeo(page, "after", changed.bytes);
      const pages = await texts(page, "after");
      for (const [n, s] of SHAPES.entries()) {
        const at = `${label}, changed, ${s.label} page`, { items } = pages[n], field = (id, k) => WIDGETS[index(id, k)], drawn = await drawnIn(page, "after", n + 1, "before");
        expectTextIn(items, "Typed " + n, field("emptyText"), at);
        expectTextIn(items, "Top", field("emptyLines"), at);
        expectTextIn(items, "Under it", field("emptyLines"), at);
        expectTextIn(items, "Green", field("emptyDrop"), at);
        expectTextIn(items, "Red", field("emptyList"), at);
        expectNoText(items, "Clear this", at);
        expectNoText(items, "secret", at);
        const ticked = { emptyBox: [1], emptyRadio: [0, 1], pickedRadio: [1, 0], tickedBox: [1], readOnlyBox: [1], tinyBox: [1] };
        for (const [id, want] of Object.entries(ticked)) want.forEach((on, k) => expect(on ? drawn[index(id, k)].dark > 0.15 : drawn[index(id, k)].dark < 0.02, `${at}: ${id} ${k + 1} is ${on ? "not " : ""}ticked`));
        // What wasn't touched is as it was.
        WIDGETS.forEach((f, i) => { if (!CHANGED[f.id] && f.look !== null) expect(drawn[i].apart < 40, `${at}: ${f.id} wasn't touched and doesn't look as it did (${drawn[i].apart})`); });
        expectTextIn(items, "Never drawn", field("noLookText"), at);
      }

      // Everything put back, and saved again: as if nothing had been changed.
      for (const n of SHAPES.keys()) {
        await type(n, "emptyText", ""); await type(n, "emptyLines", ""); await type(n, "clearMe", "Clear this");
        await press(n, "emptyBox"); await press(n, "emptyRadio", 1); await press(n, "pickedRadio", 1);
        await control(n, "emptyDrop").selectOption({ index: 0 });
        await control(n, "emptyList").selectOption([]);
      }
      expectHeld(await boxes(page), (f) => f.holds, `${label}, put back`);
      await openGeo(page, "after", (await save(page)).bytes);
      for (const [n, s] of SHAPES.entries()) (await drawnIn(page, "after", n + 1, "before")).forEach((d, i) => { if (WIDGETS[i].look !== null) expect(d.apart < 40, `${label}, put back, ${s.label} page: ${WIDGETS[i].id} doesn't look as it did`); });
    }
    const moved = last.shown.map((p) => ({ ...p, boxes: p.boxes.map((b) => ({ ...b, x: b.x + 2 / p.w })) }));
    return `${WIDGETS.length} fields (text, lines, checkbox, radio, dropdown, list, read-only; empty and filled) on ${SHAPES.length} kinds of page: each box on its field at 1280, 700, 390, 360, 320 and 844 px, keeping what was typed, no sideways scroll; values shown and kept, changes written upright in their box, a cleared field empty, a hidden one still hidden; ` + [
      mustFail("boxes 2 px away", () => expectBoxes(moved, "negative")),
      mustFail("a value not shown", () => expectHeld(last.shown, () => "", "negative")),
      mustFail("a value lost in the download", () => expectTextIn(last.items.filter((t) => t.text !== "Kept text"), "Kept text", WIDGETS[index("filledText")], "negative")),
      mustFail("a value on its side", () => expectTextIn(last.items.map((t) => ({ ...t, angle: 90 })), "Kept text", WIDGETS[index("filledText")], "negative")),
    ].join("; ");
  }

  // Forms whose looks are out of date, values the font can't write, and a signature field.
  async function runHardForms(page) {
    await setUpGeo(page, { PDFJS, PDFJS_WORKER });
    const one = [SHAPES[0]], held = async () => (await boxes(page))[0].boxes.map((b) => b.holds), editable = /-(filled|rellenado)-editable-orisod\.pdf$/;
    const at = (row) => [20, ROWS[row], 150, 20];

    await open(page, "stale.pdf", formPdf(one, [
      { id: "stale", kind: "text", at: at(0), value: "New value", look: "Old value" },
      { id: "empty", kind: "text", at: at(1), value: "Only a value", look: "" },
      { id: "drop", kind: "drop", at: at(2), value: "B2", look: "" },
      { id: "other", kind: "drop", at: at(3), value: "Mauve", look: "Mauve" }], { needAppearances: true }));
    expect(JSON.stringify(await held()) === '["New value","Only a value","Blue","Mauve"]', `out-of-date looks: the page shows ${JSON.stringify(await held())}`);
    await openGeo(page, "after", (await save(page)).bytes);
    const now = (await texts(page, "after"))[0].items.map((t) => t.text);
    expect(JSON.stringify(now) === '["New value","Only a value","Blue","Mauve"]', `out-of-date looks: the download shows ${JSON.stringify(now)}`);

    // A field in two places is one field: typing in either changes both, and a second change is saved too. A look drawn
    // elsewhere and at another size still fills its field. A ticked radio button can be cleared with another click.
    const twin = { id: "twin", kind: "text", at: [at(0), at(1)], value: "Both", look: "Both" }, shifted = { id: "shifted", kind: "text", at: at(2), value: "Shifted", look: "Shifted", shift: true };
    const radio = { id: "radio", kind: "radio", at: [[20, ROWS[3], 16, 16], [60, ROWS[3], 16, 16]], value: "a" }, tiny = { id: "tiny", kind: "check", at: [20, ROWS[4], 16, 16], value: "Yes", noOff: true };
    const pdf = formPdf(one, [twin, shifted, radio, tiny]);
    await openGeo(page, "before", pdf);
    await open(page, "twins.pdf", pdf);
    expect(JSON.stringify(await held()) === '["Both","Both","Shifted",true,false,true]', `a field in two places: the page shows ${JSON.stringify(await held())}`);
    const controls = page.locator(".field-overlay input");
    for (const [k, word] of [[1, "From the second"], [0, "From the first"]]) {
      await controls.nth(k).fill(word);
      if (k) { await controls.nth(3).click(); await controls.nth(5).click(); }
      expect(JSON.stringify(await held()) === JSON.stringify([word, word, "Shifted", false, false, false]), `a field in two places, after "${word}": the page shows ${JSON.stringify(await held())}`);
      const saved = await save(page);
      expect(!editable.test(saved.name), `a field in two places: saved as ${saved.name}`);
      await openGeo(page, "after", saved.bytes);
      const { items } = (await texts(page, "after"))[0];
      for (const where of twin.at) expectTextIn(items, word, { ...twin, at: where }, "a field in two places");
      expectNoText(items, "Both", "a field in two places");
      const [look, ...boxesNow] = await page.evaluate(async (places) => {
        const was = await window.geo.sheet("before", 1, 2), now = await window.geo.sheet("after", 1, 2), W = 612, H = 792;
        return places.map(([x, y, w, h], i) => {
          if (!i) return window.geo.apart(was, [x / W, y / H, w / W, h / H], now, [x / W, y / H, w / W, h / H]).apart;
          const d = now.getContext("2d").getImageData((x + 4) * 2, (y + 4) * 2, (w - 8) * 2, (h - 8) * 2).data;
          return d.filter((v, k) => k % 4 === 0 && v < 128).length;
        });
      }, [shifted.at, ...radio.at, tiny.at]);
      expect(look < 0.5, `a look drawn elsewhere: it doesn't look as it did (${look})`);
      expect(boxesNow.every((dark) => dark === 0), `cleared radio button and checkbox: still ticked (${boxesNow})`);
    }

    // Hebrew without a look, and a signature field nobody signed: the form can't be flattened, so it stays a form with its values.
    const WORD = "\u05e9\u05dc\u05d5\u05dd";
    for (const [name, field] of [["hebrew", { id: "hebrew", kind: "text", at: at(0), value: WORD, hex: "FEFF05E905DC05D505DD", look: null }], ["signature", { id: "sign", kind: "signature", at: at(0), value: null, look: null }]]) {
      await open(page, `${name}.pdf`, formPdf(one, [field, { id: "kept", kind: "text", at: at(1), value: "Kept text", look: "Kept text" }, { id: "box", kind: "check", at: [20, ROWS[2], 16, 16], value: "Yes" }, { id: "typed", kind: "text", at: at(3), value: null, look: "" }]));
      const want = [name === "hebrew" ? WORD : null, "Kept text", true, ""];
      expect(JSON.stringify(await held()) === JSON.stringify(want), `${name}: the page shows ${JSON.stringify(await held())}`);
      await page.locator(".field-overlay input").last().fill("Typed");
      const saved = await save(page);
      expect(editable.test(saved.name), `${name}: saved as ${saved.name}`);
      await open(page, `again-${name}.pdf`, saved.bytes);
      want[3] = "Typed";
      expect(JSON.stringify(await held()) === JSON.stringify(want), `${name}: the saved form holds ${JSON.stringify(await held())}, not ${JSON.stringify(want)}`);
    }
    return `out-of-date looks are drawn from their values; a field in two places changes in both, twice; a look drawn elsewhere stays in place; a ticked radio button can be cleared; a form with Hebrew and no look, or an unsigned signature field, stays editable with every value; ` + mustFail("a flattened name", () => expect(editable.test("x-filled-orisod.pdf"), "x"));
  }

  return [
    { name: "Fill PDF Forms (boxes, values and changes)", page: "/fill-pdf-forms/", vendor: [PDFJS, PDFLIB], run: runFields },
    { name: "Fill PDF Forms (looks, other scripts, signatures)", page: "/fill-pdf-forms/", vendor: [PDFJS, PDFLIB], run: runHardForms },
  ];
}
