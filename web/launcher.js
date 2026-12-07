(function (global) {
  function mount(host, options) {
    host.innerHTML = `<section class="start-card" aria-labelledby="start-title">
      <div class="identity"><img src="./assets/icon-192.png" width="35" height="35" alt=""><h1 id="start-title">Gridnote</h1><button type="button" class="update-badge" id="launcher-update" hidden>Update</button></div>
      <button id="continue" hidden><span><b>Continue notebook</b><small></small></span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 5 7 7-7 7"/></svg></button>
      <div class="start-actions">
        <button id="new"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>New notebook</button>
        <button id="open"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18V6a1 1 0 0 1 1-1h6l2 3h8v3M3 19l3-8h16l-3 8z"/></svg>Open file…</button>
      </div>
      <input id="notebook-search" type="search" aria-label="Search notebooks" placeholder="Search notebooks…" autocomplete="off" maxlength="200">
      <div id="search-results" aria-label="Search results" hidden></div>
      <small id="offline-status" role="status"></small>
    </section>`;
    const find = (id) => host.querySelector("#" + id);
    const resume = find("continue");
    function recent(name, available) {
      resume.hidden = !available;
      resume.querySelector("small").textContent = name || "";
      find("new").classList.toggle("start-primary", !available);
    }
    recent(options.lastName, options.hasLast);
    for (const action of ["new", "open", "continue"]) {
      const control = find(action);
      // Act on the completed touch. WebKit can discard its later synthetic click
      // while a WKWebView is becoming active. Keep click for keyboard, mouse and VoiceOver.
      let start, lastTouch = -Infinity;
      control.addEventListener("touchstart", event => {
        const finger = event.touches[0];
        start = event.touches.length === 1 ? [finger.clientX, finger.clientY] : null;
      }, { passive: true });
      control.addEventListener("touchcancel", () => { start = null; });
      control.addEventListener("touchend", event => {
        const finger = event.changedTouches[0], origin = start;
        start = null;
        if (!origin || event.touches.length || !finger ||
            Math.hypot(finger.clientX - origin[0], finger.clientY - origin[1]) > 8) return;
        // Touchend stays targeted at the control where the finger started, even during activation.
        if (event.cancelable) event.preventDefault();
        lastTouch = performance.now();
        options.start(action);
      }, { passive: false });
      control.onclick = event => {
        if (event.detail && performance.now() - lastTouch < 750) return;
        options.start(action);
      };
    }
    const update = find("launcher-update");
    update.onclick = () => options.start("update");
    const search = find("notebook-search"),
      list = find("search-results");
    let timer,
      stamp = 0;
    function matches(token, rows, message) {
      if (String(token) !== String(stamp) || !search.value.trim()) return;
      list.replaceChildren();
      list.hidden = false;
      for (const row of rows) {
        const b = document.createElement("button"),
          snippet = document.createElement("span"),
          place = document.createElement("small");
        b.type = "button";
        snippet.dir = "auto";
        snippet.textContent = row.text;
        place.textContent = row.title + " · Page " + (row.page + 1);
        b.append(snippet, place);
        b.onclick = () => options.openMatch(row);
        list.append(b);
      }
      if (!rows.length) list.textContent = message || "No matches.";
    }
    search.hidden = !options.search;
    search.oninput = () => {
      const token = ++stamp,
        value = search.value.trim();
      clearTimeout(timer);
      list.replaceChildren();
      list.hidden = !value;
      if (!value) return;
      list.textContent = "Searching…";
      timer = setTimeout(async () => {
        try {
          const rows = await options.search(value, token, () => stamp === token);
          if (rows) matches(token, rows);
        } catch {
          matches(token, [], "Couldn’t search the notebooks.");
        }
      }, 200);
    };
    return {
      recent,
      matches,
      showUpdate(available) {
        update.hidden = !available;
      },
    };
  }
  global.GridnoteLauncher = { mount };
})(globalThis);
