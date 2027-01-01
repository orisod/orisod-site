// Image output format (see CLAUDE.md, ".claude/docs/image-format.md"): an editor saves in the format it was given
// (JPG, PNG or WEBP), never under an extension its bytes don't match. ORISOD_FORMAT_TEXT, above, holds this page's
// language from assets/format/strings.json.
const ORISOD_QUALITY = 0.92; // JPG and WEBP, in every editor
const ORISOD_WEBP_MAX = 16383; // px a side: above it Chromium cuts a WEBP off without an error, other browsers write nothing
const ORISOD_MIME = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
// The real format of a file, from its first bytes ("" when they say nothing).
function orisodFormatOf(bytes) {
  const at = (from, to) => String.fromCharCode(...bytes.slice(from, to));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (at(0, 8) === "\x89PNG\r\n\x1a\n") return "png";
  if (at(0, 4) === "RIFF" && at(8, 12) === "WEBP") return "webp";
  if (/^GIF8[79]a/.test(at(0, 6))) return "gif";
  if (at(0, 2) === "BM") return "bmp";
  if (at(4, 8) === "ftyp") {
    // The brands: the main one, then (after a version number) the compatible ones, up to the box's end.
    const brands = at(8, Math.min(bytes.length, 256, (bytes[2] << 8) | bytes[3]));
    if (/avi[fs]/.test(brands)) return "avif";
    if (/hei[cxms]|hev[cxms]|mif1|msf1/.test(brands)) return "heic";
  }
  if (/^(II\*\0|MM\0\*)/.test(at(0, 4))) return "tiff";
  if (at(0, 4) === "\0\0\x01\0") return "ico";
  return /<svg[\s>]/i.test(at(0, 4096)) ? "svg" : "";
}
async function orisodReadFormat(file) {
  let found = "";
  try { found = orisodFormatOf(new Uint8Array(await file.slice(0, 4096).arrayBuffer())); } catch (e) {}
  return found || (file.type === "image/svg+xml" ? "svg" : "");
}
const orisodToBlob = (canvas, format, quality) => new Promise((resolve) => canvas.toBlob(resolve, ORISOD_MIME[format], quality));
// Whether this browser writes WEBP: asked once, by writing a tiny one and reading its bytes. A browser that can't
// gives a PNG back, with no error.
let orisodWebp = null;
function orisodCanWriteWebp() {
  return (orisodWebp = orisodWebp || (async () => {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const blob = await orisodToBlob(canvas, "webp", ORISOD_QUALITY);
      return !!blob && (await orisodReadFormat(blob)) === "webp";
    } catch (e) { return false; }
  })());
}
// Whether any pixel of a picture is see-through, read in strips to spare memory. Unreadable counts as see-through.
function orisodSeeThrough(img) {
  try {
    const w = img.naturalWidth, h = img.naturalHeight, strip = 512;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = Math.min(strip, h);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    for (let y = 0; y < h; y += strip) {
      const rows = Math.min(strip, h - y);
      ctx.clearRect(0, 0, w, strip);
      ctx.drawImage(img, 0, -y);
      const data = ctx.getImageData(0, 0, w, rows).data;
      for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true;
    }
    return false;
  } catch (e) { return true; }
}
// JPG has no transparency: the picture on white, as a new canvas (the given one may have a clip or a turn set).
function orisodWhite(canvas) {
  const out = document.createElement("canvas");
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(canvas, 0, 0);
  return out;
}
// The whole rule. source: what orisodReadFormat() said; choice: the Format menu ("auto" without one); opaque: false when
// an AVIF or HEIC has see-through pixels; webp: this browser can write this picture as WEBP; png: this tool needs
// transparency now (rounded corners); jpgOnly: Compress Image. Gives the format to write, the text of the menu's first
// option and the notes to show (keys of ORISOD_FORMAT_TEXT).
function orisodPickFormat({ source, choice = "auto", opaque = true, webp = true, png = false, jpgOnly = false }) {
  const notes = [];
  const photo = source === "avif" || source === "heic";
  const gif = () => { if (source === "gif") notes.push("gif_note"); };
  if (jpgOnly) {
    if (photo || ["png", "webp", "gif", "svg"].includes(source)) notes.push("compress_note");
    gif();
    return { format: "jpg", first: "same", notes };
  }
  const auto = png ? "png" : source === "jpg" || source === "webp" ? source : photo && opaque ? "jpg" : "png";
  const wanted = choice === "auto" ? auto : choice;
  const real = (f) => (f === "webp" && !webp ? "png" : f);
  const format = real(wanted);
  if (format === "jpg" && (png || (photo && !opaque) || ["png", "webp", "gif", "svg", "ico", "tiff"].includes(source))) notes.push("jpg_note");
  if (format !== wanted) notes.push("webp_note");
  gif();
  return { format, first: real(auto) === source ? "same" : "auto_" + real(auto), notes };
}
// Writes the canvas and checks what the browser really wrote: { blob, ext }, with ext from the bytes. A WEBP that can't
// be written becomes a PNG. Throws when nothing can be written (a picture too large for this browser).
async function orisodEncode(canvas, format, quality = ORISOD_QUALITY) {
  const webp = format === "webp" && Math.max(canvas.width, canvas.height) <= ORISOD_WEBP_MAX && (await orisodCanWriteWebp());
  const write = format === "webp" && !webp ? "png" : format;
  let blob = await orisodToBlob(write === "jpg" ? orisodWhite(canvas) : canvas, write, quality);
  if (!blob && write === "webp") blob = await orisodToBlob(canvas, "png");
  const ext = blob ? await orisodReadFormat(blob) : "";
  if (!ORISOD_MIME[ext]) throw new Error("nothing was written");
  return { blob, ext };
}
// One tool's format state: the Format menu (#formatSelect, where the page has one), the notes (#formatNote) and the
// waiting line (#saveStatus). size(): the output's [width, height] when known; png(): this tool needs transparency now;
// changed(): the menu changed.
function orisodFormatTool({ size, png, jpgOnly = false, changed } = {}) {
  const select = document.getElementById("formatSelect");
  const note = document.getElementById("formatNote");
  const wait = document.getElementById("saveStatus");
  const webpOption = select && select.querySelector('option[value="webp"]');
  let info = null, webp = true, opened = 0, job = 0, saving = false;
  function pick() {
    const px = size ? size() : null;
    return orisodPickFormat({ ...info, choice: select ? select.value : "auto", webp: webp && !(px && Math.max(...px) > ORISOD_WEBP_MAX),
      png: !!(png && png()), jpgOnly });
  }
  // Rewritten only when they change, so a screen reader doesn't hear the same note again.
  function show(keys) {
    const texts = keys.map((k) => ORISOD_FORMAT_TEXT[k]);
    if (texts.join("\n") === Array.from(note.children, (p) => p.textContent).join("\n")) return;
    note.replaceChildren(...texts.map((text) => Object.assign(document.createElement("p"), { textContent: text })));
  }
  function refresh() {
    if (!info) return;
    const now = pick();
    if (select) select.options[0].textContent = ORISOD_FORMAT_TEXT[now.first];
    show(now.notes);
  }
  // A save under way is dropped: its file is never shown or downloaded.
  function cancel() {
    job++;
    saving = false;
    wait.textContent = "";
  }
  function clear() {
    cancel();
    opened++;
    info = null;
    show([]);
    if (select) {
      select.value = "auto";
      select.options[0].textContent = ORISOD_FORMAT_TEXT.same;
    }
  }
  // A picture has loaded: reads its real format. False when another file, or Start over, came in meanwhile.
  async function open(file, img) {
    cancel();
    const mine = ++opened;
    const source = await orisodReadFormat(file);
    const canWebp = await orisodCanWriteWebp();
    if (mine !== opened) return false;
    info = { source, opaque: !(source === "avif" || source === "heic") || jpgOnly || !orisodSeeThrough(img) };
    webp = canWebp;
    if (webpOption && !webp) webpOption.remove();
    if (select) select.options[0].textContent = ORISOD_FORMAT_TEXT[pick().first];
    // Once the page has shown the tool, so a screen reader notices the notes being filled.
    setTimeout(() => { if (mine === opened) refresh(); }, 50);
    return true;
  }
  // build() draws the output canvas; done({ blob, ext }) gets the file. A second click while saving does nothing (the
  // button stays enabled, so it keeps the focus). error: the line for "failed" (that text, or the shared one).
  async function save(build, done, { error, failed = ORISOD_FORMAT_TEXT.failed, quality } = {}) {
    if (!info || saving) return;
    const mine = ++job;
    saving = true;
    error.textContent = "";
    refresh();
    const { format, notes } = pick();
    wait.textContent = ORISOD_FORMAT_TEXT.waiting;
    // Lets the waiting line paint first: some browsers write the file without giving the page a turn.
    await new Promise((resolve) => { requestAnimationFrame(() => setTimeout(resolve, 0)); setTimeout(resolve, 100); });
    if (mine !== job) return;
    let out = null;
    try { out = await orisodEncode(build(), format, quality); } catch (e) {}
    if (mine !== job) return;
    saving = false;
    wait.textContent = "";
    if (!out) {
      error.textContent = failed;
      return;
    }
    if (out.ext !== format) show([...notes, "webp_note"]);
    done(out);
  }
  if (select) select.addEventListener("change", () => { refresh(); if (changed) changed(); });
  clear();
  return { open, refresh, cancel, clear, save, format: () => pick().format };
}
