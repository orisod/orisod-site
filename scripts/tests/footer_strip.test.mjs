// Unit tests for the footer's "Highlights" switch state (assets/footer/site-footer.js; PR 4 of the 2.0 footer).
//
// Run: node --test scripts/tests/   (CI: the "smoke" job of check-smoke, before the browser tests)
//
// They run the exact text of the pure block between "// footer strip state: start" and "// footer strip state: end"
// in the source file, with no DOM. The pages carry the source without its whole-line comments, and
// check_footer_sync.py fails a page whose copy differs, so this is the code every page runs. Each test also checks
// a page copy still holds the block's code. The browser side (animation, focus, no flash, the 404 swap) is in the
// smoke cases "Footer highlights switch (...)".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SOURCE = readFileSync(ROOT + "assets/footer/site-footer.js", "utf-8").replace(/\r\n/g, "\n");
const START = "// footer strip state: start", END = "// footer strip state: end";

function stateBlock(text) {
  const s = text.indexOf(START), e = text.indexOf(END);
  assert.ok(s >= 0 && e > s, "site-footer.js has no footer strip state block");
  assert.equal(text.indexOf(START, s + 1), -1, "site-footer.js has two footer strip state blocks");
  return text.slice(s, e + END.length);
}
const BLOCK = stateBlock(SOURCE);
const S = new Function(`${BLOCK}\nreturn { STRIP_KEY, STRIP_HIDDEN, stripStoredHidden, stripRemember, transitionMs };`)();

// A Storage stand-in that records every call; `fail` makes the named methods throw like a blocked localStorage.
function fakeStorage(initial = {}, fail = []) {
  const data = new Map(Object.entries(initial)), calls = [];
  const guard = (name) => { if (fail.includes(name)) throw new Error(`${name} blocked`); };
  return {
    data, calls,
    getItem(k) { calls.push(["getItem", k]); guard("getItem"); return data.has(k) ? data.get(k) : null; },
    setItem(k, v) { calls.push(["setItem", k, v]); guard("setItem"); data.set(k, String(v)); },
    removeItem(k) { calls.push(["removeItem", k]); guard("removeItem"); data.delete(k); },
  };
}

test("the key and value are the ones the privacy pages and the @prepaint script name", () => {
  assert.equal(S.STRIP_KEY, "orisod-footer-strip");
  assert.equal(S.STRIP_HIDDEN, "hidden");
  const page = readFileSync(ROOT + "index.html", "utf-8").replace(/\r\n/g, "\n");
  assert.ok(page.includes('localStorage.getItem("orisod-footer-strip")==="hidden"'), "the homepage's @prepaint script reads another key or value");
  for (const line of BLOCK.split("\n").filter((l) => l.trim() && !l.trim().startsWith("//")))
    assert.ok(page.includes(line.trimEnd()), `the homepage's footer script lacks the block line ${JSON.stringify(line.trim())}`);
});

test("no key, or any other value, means shown; only \"hidden\" means hidden", () => {
  assert.equal(S.stripStoredHidden(fakeStorage()), false);
  assert.equal(S.stripStoredHidden(fakeStorage({ "orisod-footer-strip": "hidden" })), true);
  for (const v of ["", "shown", "Hidden", "true", "0", "hidden "]) assert.equal(S.stripStoredHidden(fakeStorage({ "orisod-footer-strip": v })), false, v);
  assert.equal(S.stripStoredHidden(fakeStorage({ "orisod-theme": "hidden" })), false, "another key's value");
});

test("reading never writes", () => {
  const st = fakeStorage();
  S.stripStoredHidden(st);
  S.stripStoredHidden(fakeStorage({ "orisod-footer-strip": "hidden" }));
  assert.deepEqual(st.calls, [["getItem", "orisod-footer-strip"]]);
});

test("hiding writes \"hidden\", showing removes the key (no key means shown)", () => {
  const st = fakeStorage();
  assert.equal(S.stripRemember(st, true), true);
  assert.equal(st.data.get("orisod-footer-strip"), "hidden");
  assert.equal(S.stripRemember(st, false), true);
  assert.equal(st.data.has("orisod-footer-strip"), false);
  assert.deepEqual(st.calls, [["setItem", "orisod-footer-strip", "hidden"], ["removeItem", "orisod-footer-strip"]]);
  assert.equal(S.stripStoredHidden(st), false);
});

test("other keys are left alone", () => {
  const st = fakeStorage({ "orisod-theme": "light", "orisod-wa-country": "AR" });
  S.stripRemember(st, true);
  S.stripRemember(st, false);
  assert.deepEqual([...st.data], [["orisod-theme", "light"], ["orisod-wa-country", "AR"]]);
});

test("blocked or missing storage: no throw, read as shown, nothing remembered", () => {
  for (const fail of [["getItem"], ["setItem"], ["removeItem"], ["getItem", "setItem", "removeItem"]]) {
    const st = fakeStorage({ "orisod-footer-strip": "hidden" }, fail);
    assert.doesNotThrow(() => S.stripStoredHidden(st));
    assert.doesNotThrow(() => S.stripRemember(st, true));
    assert.doesNotThrow(() => S.stripRemember(st, false));
  }
  assert.equal(S.stripStoredHidden(fakeStorage({ "orisod-footer-strip": "hidden" }, ["getItem"])), false);
  assert.equal(S.stripRemember(fakeStorage({}, ["setItem"]), true), false);
  assert.equal(S.stripRemember(fakeStorage({}, ["removeItem"]), false), false);
  for (const none of [null, undefined]) {
    assert.equal(S.stripStoredHidden(none), false);
    assert.equal(S.stripRemember(none, true), false);
  }
});

test("transitionMs reads the longest computed transition-duration", () => {
  assert.equal(S.transitionMs("0.32s, 0.32s"), 320);
  assert.equal(S.transitionMs("0s"), 0);
  assert.equal(S.transitionMs("0s, 0s"), 0);
  assert.equal(S.transitionMs("200ms, 0.32s"), 320);
  assert.equal(S.transitionMs("1.5s"), 1500);
  for (const v of ["", undefined, null, "auto"]) assert.equal(S.transitionMs(v), 0, String(v));
});
