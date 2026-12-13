// Share this tool: start
// Shares this page's own address, read only from its canonical link (so never a query string or fragment),
// with the H1 as the text. It never reads the tool's fields. Nothing is requested before a click.
// Generated into every adopting page by scripts/sync_share.py from assets/share/share-tool.js: edit that file, not
// a page's copy (see .claude/docs/share-button.md).
(function () {
  const root = document.getElementById("shareTool"), canonical = document.querySelector('link[rel="canonical"]');
  if (!root || !canonical) return;
  const menu = document.getElementById("shareMenu"), toggle = menu.querySelector("summary");
  const list = document.getElementById("shareList"), nativeBtn = document.getElementById("shareNative");
  const status = document.getElementById("shareToolStatus");
  const page = new URL(canonical.getAttribute("href"), location.href);
  page.search = "";
  page.hash = "";
  const url = page.href, title = document.querySelector("h1").textContent.trim();
  const enc = encodeURIComponent;
  // Each service's share address; every parameter is encoded on its own.
  const SHARE_LINKS = {
    whatsapp: (u, t) => "https://wa.me/?text=" + enc(t + " " + u),
    telegram: (u, t) => "https://t.me/share/url?url=" + enc(u) + "&text=" + enc(t),
    facebook: (u) => "https://www.facebook.com/sharer/sharer.php?u=" + enc(u),
    x: (u, t) => "https://x.com/intent/tweet?text=" + enc(t) + "&url=" + enc(u),
    linkedin: (u) => "https://www.linkedin.com/sharing/share-offsite/?url=" + enc(u),
    reddit: (u, t) => "https://www.reddit.com/submit?url=" + enc(u) + "&title=" + enc(t),
    email: (u, t) => "mailto:?subject=" + enc(t) + "&body=" + enc(t + " " + u),
  };
  // Share addresses their services no longer document (kept by owner decision), with their last manual check.
  // Recheck at least every six months (next: nextCheck), before a site-wide rollout and whenever a sharing failure is
  // reported. Test by clicking the live button, never by pasting the address: LinkedIn showed a blank box once when the
  // address was pasted. The documented destinations' records are in .claude/docs/share-button.md.
  // Kept as JSON so the smoke test can read it.
  const UNDOCUMENTED_ENDPOINTS = {
    "facebook": {"status": "undocumented", "lastVerified": "2026-12-13", "verifiedBy": "Code", "previousChecks": ["2026-11-03"], "nextCheck": "2027-06-13", "testedUrl": "https://orisod.com/whatsapp-link-generator/",
      "result": "Opened by Code in a fresh Chromium context, not logged in: sharer.php answered HTTP 200 and kept the page address unchanged in the u parameter of the login page it showed (posting needs an account)."},
    "linkedin": {"status": "undocumented", "lastVerified": "2026-12-13", "verifiedBy": "owner", "previousChecks": ["2026-11-03"], "nextCheck": "2027-06-13", "testedUrl": "https://orisod.com/whatsapp-link-generator/",
      "result": "Verified by the owner, signed in, by clicking the live button on the WhatsApp Link Generator page: the post composer opened with the page link attached. Logged out (checked by Code on 2026-12-13), LinkedIn redirects to its login page keeping the address, and after sign-in forwards share-offsite to shareArticle. Opening the address pasted into the address bar once showed a blank box, but the button click works: always test by clicking the button. Nothing was posted."},
    "reddit": {"status": "undocumented", "lastVerified": "2026-12-13", "verifiedBy": "owner", "previousChecks": ["2026-11-03"], "nextCheck": "2027-06-13", "testedUrl": "https://orisod.com/whatsapp-link-generator/",
      "result": "Verified by the owner, signed in, by opening the direct address: the post page opened with the title and the page link. Reddit blocks automated browsers (HTTP 403, blocked by network security), so only the owner can verify it. Nothing was posted."}
  };
  list.querySelectorAll("a[data-share]").forEach((a) => { a.href = SHARE_LINKS[a.dataset.share](url, title); });
  // pinned: the list stays open until a click, Enter, Space or Escape closes it; a list opened by hover isn't.
  const COPY_CLOSE_MS = 1200;
  let pinned = false, hoverOpening = false, pointerInside = false, suppressHover = false;

  // Copy tool link: only where the browser can copy, second in the list.
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    const item = document.getElementById("shareCopyTemplate").content.firstElementChild.cloneNode(true);
    list.children[0].after(item);
    item.querySelector("button").addEventListener("click", async (e) => {
      const keyboard = e.detail === 0;
      let ok = true;
      try { await navigator.clipboard.writeText(url); } catch (err) { ok = false; }
      // The status line sits outside the <details>, so it stays visible after the list closes.
      status.textContent = ok ? root.dataset.copied : root.dataset.copyFail;
      afterChoice(COPY_CLOSE_MS, keyboard);
    });
  }

  // On a touch device with the Web Share API, one button opens the system share sheet instead of the list.
  const data = { title, text: title, url };
  let useNative = !!(window.matchMedia && matchMedia("(pointer: coarse)").matches) && typeof navigator.share === "function";
  if (useNative && typeof navigator.canShare === "function") {
    try { useNative = navigator.canShare(data); } catch (e) { useNative = false; }
  }
  if (useNative) {
    menu.hidden = true;
    nativeBtn.hidden = false;
  }
  nativeBtn.addEventListener("click", async () => {
    try {
      await navigator.share(data);
    } catch (e) {
      if (!e || e.name !== "AbortError") {
        // Sharing failed (not a cancel): fall back to the list of links, open, with focus on its button.
        nativeBtn.hidden = true;
        menu.hidden = false;
        menu.open = true;
        toggle.focus();
        return;
      }
    }
    nativeBtn.focus();
  });

  // Tooltips: one at a time, for the item last hovered (mouse or pen) or focused from the keyboard. Moving the
  // pointer into the space under the list keeps it. The first Escape hides it; the next closes the list.
  root.classList.add("js-tips");
  let shown = null, hovered = null, focused = null;
  const show = (item) => {
    if (shown) shown.classList.remove("tip-on");
    shown = item;
    if (item) item.classList.add("tip-on");
  };
  list.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const item = e.target.closest(".share-item");
    if (item && item !== hovered) { hovered = item; root.classList.remove("tips-off"); show(item); }
  });
  list.addEventListener("pointerleave", () => { hovered = null; show(focused); });
  list.addEventListener("focusin", (e) => {
    const item = e.target.closest(".share-item");
    if (item && item.matches(":focus-visible")) { focused = item; root.classList.remove("tips-off"); show(item); }
  });
  list.addEventListener("focusout", (e) => {
    if (e.target.closest(".share-item") === focused) { focused = null; show(hovered); }
  });
  const tipVisible = () => [...root.querySelectorAll(".share-tip")].some((t) => getComputedStyle(t).display !== "none");
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (tipVisible()) {
      e.preventDefault();
      root.classList.add("tips-off");
      show(null);
      return;
    }
    // Then the list: focus goes back to the summary if it was in the list (or nowhere); a list the pointer
    // opened closes even when focus is elsewhere, and focus stays where it is.
    const active = document.activeElement, inside = menu.contains(active) || active === document.body;
    if (menu.open && !menu.hidden && (inside || !pinned)) {
      e.preventDefault();
      closeList(inside, true);
    }
  });

  // Open on hover, only for a mouse or pen on a device that can hover (never on touch or a coarse pointer):
  // HOVER_OPEN_MS over the summary opens the list "transient"; it closes HOVER_CLOSE_MS after the pointer leaves
  // the whole <details> (summary and list), unless focus is inside it or it's pinned. A pointer click on the summary
  // of a transient list pins it instead of closing it; the next click closes it. A list opened by a click or the
  // keyboard is pinned. Enter and Space make clicks with detail 0, so they toggle as before.
  const HOVER_OPEN_MS = 120, HOVER_CLOSE_MS = 150;
  const canHover = () => !!(window.matchMedia && matchMedia("(hover: hover) and (pointer: fine)").matches);
  const byPointer = (e) => e.pointerType === "mouse" || e.pointerType === "pen";
  let openTimer = 0, closeTimer = 0;
  function clearTimers() {
    clearTimeout(openTimer);
    clearTimeout(closeTimer);
    openTimer = closeTimer = 0;
  }
  function closeList(focusSummary, keyboard) {
    clearTimers();
    show(null);
    pinned = false;
    if (menu.open) menu.open = false;
    // A visible focus ring only when the keyboard got us here.
    if (focusSummary) toggle.focus({ focusVisible: keyboard });
  }
  function scheduleClose() {
    clearTimeout(closeTimer);
    closeTimer = 0;
    if (!menu.open || pinned || pointerInside) return;
    closeTimer = setTimeout(() => {
      closeTimer = 0;
      if (menu.open && !pinned && !pointerInside && !menu.contains(document.activeElement)) closeList(false, false);
    }, HOVER_CLOSE_MS);
  }
  menu.addEventListener("toggle", () => {
    if (menu.open) { pinned = !hoverOpening; hoverOpening = false; } else { pinned = false; clearTimers(); }
  });
  toggle.addEventListener("pointerenter", (e) => {
    if (!byPointer(e) || !canHover() || suppressHover || menu.open || menu.hidden) return;
    clearTimeout(openTimer);
    openTimer = setTimeout(() => {
      openTimer = 0;
      if (!menu.open && !suppressHover) { hoverOpening = true; menu.open = true; }
    }, HOVER_OPEN_MS);
  });
  toggle.addEventListener("pointerleave", () => { clearTimeout(openTimer); openTimer = 0; });
  menu.addEventListener("pointerenter", (e) => {
    if (!byPointer(e)) return;
    pointerInside = true;
    clearTimeout(closeTimer);
    closeTimer = 0;
  });
  menu.addEventListener("pointerleave", (e) => {
    if (!byPointer(e)) return;
    pointerInside = false;
    scheduleClose();
  });
  menu.addEventListener("focusout", () => setTimeout(scheduleClose, 0));
  // After a choice, only a real pointer movement outside the share control lets hover open the list again (closing
  // the list moves things under a resting pointer, which must not count).
  document.addEventListener("pointermove", (e) => { if (suppressHover && !menu.contains(e.target)) suppressHover = false; });
  toggle.addEventListener("click", (e) => {
    clearTimeout(openTimer);
    openTimer = 0;
    if (e.detail > 0 && menu.open && !pinned) {
      e.preventDefault();
      pinned = true;
    }
  });

  // Choosing a service (all devices): the link's own navigation or mailto goes ahead untouched; on the next tick
  // (after COPY_CLOSE_MS for Copy) the list closes and focus goes to the summary, and hover can't reopen it until
  // the pointer has moved away and come back.
  function afterChoice(delay, keyboard) {
    suppressHover = true;
    setTimeout(() => {
      const active = document.activeElement;
      closeList(menu.contains(active) || active === document.body, keyboard);
    }, delay);
  }
  list.querySelectorAll("a[data-share]").forEach((a) => a.addEventListener("click", (e) => afterChoice(0, e.detail === 0)));
})();
// Share this tool: end
