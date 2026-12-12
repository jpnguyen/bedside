// viewport.js: puts the tab bar back where it belongs when iOS leaves it in the middle of the screen.
//
// Safari on iOS 26 (also Home Screen apps) can leave the visual viewport offset after a long page has been
// scrolled to its end and back, or after the keyboard has closed. Every position: fixed element, the tab bar
// first, is then drawn that far up the screen, with the page still scrolling underneath. It is a WebKit bug
// (WebKit 297779 and 300523); nothing in the stylesheet causes it or can undo it. Scrolling the page by one
// pixel and back makes iOS work the viewport out again (the same nudge other apps ship; confirmed on an
// iPhone by one of them). This does that once per occurrence, after scrolling has settled, never while a
// text field has the keyboard up and never when the page is pinch-zoomed (zooming offsets it on purpose).
// Other browsers never meet the condition, so there it does nothing.

/** True when the visual viewport is left offset or short, the fault described above. */
export function viewportStuck(vv, innerHeight) {
  if (!vv) return false;
  return vv.offsetTop > 0.5 || innerHeight - vv.height > 1;
}

/** True when the nudge must wait: pinch-zoomed, or a field that brings up the keyboard has focus. */
export function nudgeBlocked(vv, active) {
  if (vv && Math.abs(vv.scale - 1) > 0.01) return true;
  return !!active && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName));
}

/** Watch for the fault and nudge the page once each time it appears. */
export function watchViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  let timer = 0, nudged = false;
  const check = () => {
    if (!viewportStuck(vv, window.innerHeight)) { nudged = false; return; }
    if (nudged || nudgeBlocked(vv, document.activeElement)) return;
    nudged = true;
    window.scrollBy(0, 1);
    setTimeout(() => window.scrollBy(0, -1), 50); // a timer, not a frame: frames wait while nothing is painted
  };
  const settle = () => { clearTimeout(timer); timer = setTimeout(check, 150); };
  window.addEventListener('scroll', settle, { passive: true });
  window.addEventListener('resize', settle);
  window.addEventListener('pageshow', settle);
  document.addEventListener('focusout', settle);
  document.addEventListener('visibilitychange', settle);
  vv.addEventListener('resize', settle);
  vv.addEventListener('scroll', settle);
}
