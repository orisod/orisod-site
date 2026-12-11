// The footer's "Highlights" switch (Orisod 2.0). scripts/sync_footer.py copies this file, without its whole-line
// comments, into the marked site-footer.js region of every page (right after the site-nav.js region, near the end of
// <body>); edit it here, never in a page. Only whole-line // comments are stripped, so keep comments on their own line.
//
// The switch shows or hides the trust strip at the top of the footer. Without JavaScript the strip is always shown and
// the switch stays hidden (the template renders it with the hidden attribute). The tiny script in <head> (the @head
// section of assets/footer/site-footer.html) runs first: it reads the saved choice and collapses the strip before the
// first frame. The tiny script right after the footer (the @prepaint section) then syncs the switch and shows it.
// This script then binds the switch and syncs it again, which on
// the 404 page also covers the Spanish footer its own script swaps in from a <template> before this script runs.
//
// State: the collapsed look comes from data-o-footer-strip="hidden" on <html> (so a footer swapped in later is already
// collapsed); aria-checked on the switch says whether the strip is shown; once the strip has collapsed, its content
// (.o-footer-strip-in) gets the hidden attribute, so its items leave the Tab order and the accessibility tree, and
// that attribute is removed before it expands again.
//
// Storage: localStorage key orisod-footer-strip, named in /privacy/ and /es/privacy/ (scripts/check_storage_keys.py
// fails otherwise). "hidden" is written only when the visitor hides the strip, the key is removed when they show it
// again (no key means shown), and nothing is written before the switch is used. Every read and write is inside
// try/catch: when storage is blocked the switch still works for the page view. No cookies, no sessionStorage, no events.
(function () {
  // footer strip state: start
  // Pure helpers with no page access; scripts/tests/footer_strip.test.mjs cuts this block out of this file and runs it.
  var STRIP_KEY = "orisod-footer-strip";
  var STRIP_HIDDEN = "hidden";
  function stripStoredHidden(storage) {
    try {
      return !!storage && storage.getItem(STRIP_KEY) === STRIP_HIDDEN;
    } catch (e) {
      return false;
    }
  }
  function stripRemember(storage, hidden) {
    try {
      if (!storage) return false;
      if (hidden) storage.setItem(STRIP_KEY, STRIP_HIDDEN);
      else storage.removeItem(STRIP_KEY);
      return true;
    } catch (e) {
      return false;
    }
  }
  function transitionMs(durations) {
    var most = 0;
    String(durations || "").split(",").forEach(function (part) {
      var value = parseFloat(part);
      if (!isNaN(value)) most = Math.max(most, /ms\s*$/.test(part) ? value : value * 1000);
    });
    return most;
  }
  // footer strip state: end

  var ATTR = "data-o-footer-strip";
  var root = document.documentElement;
  var timer = 0;

  function storage() {
    try {
      return window.localStorage;
    } catch (e) {
      return null;
    }
  }

  // Puts one footer in the shown or hidden state. animate: let the CSS transition run (and hide the strip's content
  // only once it has collapsed); otherwise everything happens at once. Under reduced motion the CSS has no
  // transition, so the measured duration is 0 and it's instant too.
  function setStrip(footer, hidden, animate) {
    var sw = footer.querySelector(".o-footer-switch");
    var strip = footer.querySelector(".o-footer-strip");
    var inner = footer.querySelector(".o-footer-strip-in");
    if (!sw || !strip || !inner) return;
    clearTimeout(timer);
    sw.setAttribute("aria-checked", hidden ? "false" : "true");
    if (hidden) {
      root.setAttribute(ATTR, STRIP_HIDDEN);
      var ms = animate ? transitionMs(getComputedStyle(strip).transitionDuration) : 0;
      if (ms) {
        timer = setTimeout(function () {
          if (root.getAttribute(ATTR) === STRIP_HIDDEN) inner.hidden = true;
        }, ms);
      } else {
        inner.hidden = true;
      }
    } else {
      inner.hidden = false;
      root.removeAttribute(ATTR);
    }
  }

  // One listener on the document, so the switch works on whichever footer is in the page (the 404's swapped one too).
  document.addEventListener("click", function (event) {
    var sw = event.target && event.target.closest ? event.target.closest("footer.o-footer .o-footer-switch") : null;
    if (!sw) return;
    var hide = sw.getAttribute("aria-checked") === "true";
    setStrip(sw.closest("footer.o-footer"), hide, true);
    stripRemember(storage(), hide);
  });

  var footer = document.querySelector("footer.o-footer");
  var sw = footer && footer.querySelector(".o-footer-switch");
  if (sw) {
    setStrip(footer, stripStoredHidden(storage()), false);
    sw.hidden = false;
  }
})();
