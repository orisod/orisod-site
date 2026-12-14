// Orisod frame: start. The same block, byte for byte, on every page with the page frame (body.o-frame); the smoke
// test compares the copies. It animates the tool frame's height when its content grows or shrinks (300 ms, the
// motion easing; instant under reduced motion), and gives the tool two helpers: oFrameState("idle" | "active")
// and oFrameReveal(element), which scrolls a result into view once the frame has grown, if it landed off screen.
(function () {
  var frame = document.querySelector(".o-frame-top"), body = frame && frame.querySelector(".o-frame-body");
  if (!frame || !body) return;
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  var MIN_CHANGE = 24; // px: smaller changes (a hint line, a textarea being resized) just happen
  var shown = frame.offsetHeight, resizedAt = -1e9;
  function slow() { return reduce.matches ? 0 : parseFloat(getComputedStyle(frame).getPropertyValue("--o-duration-slow")) || 0; }
  function edges() {
    var s = getComputedStyle(frame);
    return parseFloat(s.paddingTop) + parseFloat(s.paddingBottom) + parseFloat(s.borderTopWidth) + parseFloat(s.borderBottomWidth);
  }
  function settle() { frame.classList.remove("o-resizing"); frame.style.height = ""; }
  frame.addEventListener("transitionend", function (e) { if (e.target === frame && e.propertyName === "height") settle(); });
  function resized() {
    var target = body.offsetHeight + edges();
    var from = frame.classList.contains("o-resizing") ? frame.getBoundingClientRect().height : shown;
    var windowResized = performance.now() - resizedAt < 250; // the window changed size: the page reflows, nothing to animate
    shown = target;
    if (!slow() || windowResized || Math.abs(target - from) < MIN_CHANGE) { settle(); return; }
    frame.classList.remove("o-resizing");
    frame.style.height = from + "px";
    void frame.offsetHeight;
    frame.classList.add("o-resizing");
    frame.style.height = target + "px";
  }
  window.addEventListener("resize", function () { resizedAt = performance.now(); });
  if (window.ResizeObserver) new ResizeObserver(resized).observe(body);
  window.oFrameState = function (state) { frame.setAttribute("data-state", state); };
  window.oFrameReveal = function (el) {
    setTimeout(function () {
      if (!el || !el.getClientRects().length) return;
      var r = el.getBoundingClientRect(), top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--site-nav-h")) || 0;
      if (r.top < top || r.bottom > window.innerHeight) el.scrollIntoView({ block: "nearest", behavior: reduce.matches ? "auto" : "smooth" });
    }, slow() * 2 + 20);
  };
})();
// Orisod frame: end
