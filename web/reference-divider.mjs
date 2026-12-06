// A side shelf is measured in CSS pixels from the right. A stacked shelf grows down.
export function referenceDivider(handle, stage, pages, saved, commit) {
  const stacked = matchMedia("(max-width:650px)");
  let vertical, key, min, max, size, drag;

  function apply(value) {
    size = Math.max(min, Math.min(max, Math.round(value)));
    stage.style.setProperty(vertical ? "--reference-width" : "--reference-height", size + "px");
    handle.setAttribute("aria-valuenow", size);
    handle.setAttribute("aria-valuetext", size + " pixels");
  }
  function refresh() {
    if (handle.hidden || !stage.clientWidth || !stage.clientHeight) return;
    vertical = !stacked.matches;
    key = vertical ? "panelWidth" : "panelHeight";
    const span = vertical ? stage.clientWidth - pages.offsetWidth : stage.clientHeight;
    min = Math.min(vertical ? 200 : 150, Math.floor(span / 2));
    max = span - Math.min(vertical ? 320 : 220, Math.floor(span / 2));
    const preferred = saved()?.[key];
    const normal = vertical ? Math.min(338, Math.max(232, 0.30 * stage.clientWidth)) :
      Math.min(282, Math.max(202, 0.39 * span));
    handle.setAttribute("aria-orientation", vertical ? "vertical" : "horizontal");
    handle.setAttribute("aria-valuemin", min);
    handle.setAttribute("aria-valuemax", max);
    apply(Number.isFinite(preferred) && preferred > 0 ? preferred : normal);
  }
  function finish(save) {
    if (!drag) return;
    const {id, origin} = drag;
    drag = null;
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    handle.classList.remove("dragging");
    if (save && size !== origin) commit(key, size);
    refresh();
  }
  function sync() { if (drag) finish(false); else refresh(); }
  function position(e) { return vertical ? -e.clientX : e.clientY; }
  function move(e) { apply(drag.origin + position(e) - drag.start); }

  handle.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary || drag) return;
    e.preventDefault();
    refresh();
    handle.focus({preventScroll:true});
    handle.setPointerCapture(e.pointerId);
    drag = {id:e.pointerId, start:position(e), origin:size};
    handle.classList.add("dragging");
  };
  handle.onpointermove = e => { if (drag?.id === e.pointerId) move(e); };
  handle.onpointerup = e => {
    if (drag?.id === e.pointerId) { move(e); finish(true); }
  };
  handle.onpointercancel = handle.onlostpointercapture = e => {
    if (drag?.id === e.pointerId) finish(false);
  };
  handle.onkeydown = e => {
    if (e.key === "Escape" && drag) { finish(false); e.stopPropagation(); return; }
    if (drag || e.altKey || e.ctrlKey || e.metaKey) return;
    const step = e.shiftKey ? 48 : 16;
    const keys = vertical ? {ArrowLeft:size + step, ArrowRight:size - step} :
      {ArrowDown:size + step, ArrowUp:size - step};
    const requested = {Home:min, End:max, ...keys}[e.key];
    if (typeof requested !== "number") return;
    e.preventDefault(); e.stopPropagation();
    const old = size;
    apply(requested);
    if (size !== old) commit(key, size);
  };
  const observer = new ResizeObserver(sync);
  observer.observe(stage); observer.observe(pages);
  stacked.addEventListener("change", sync);
  window.addEventListener("blur", () => finish(false));
  return sync;
}
