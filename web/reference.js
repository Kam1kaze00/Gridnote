// The dock is shared by the native Mac window and the portable editor.
(() => {
  const canvas = (w, h) =>
    Object.assign(document.createElement("canvas"), { width: w, height: h });
  const png = (c) => c.toDataURL("image/png").split(",")[1];
  const decode = async (data) => {
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    return image;
  };
  const uid = () =>
    crypto.randomUUID
      ? crypto.randomUUID()
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) =>
          x.toString(16).padStart(2, "0"),
        ).join("");
  // Sample the paper around the perimeter. Unblend pale edge pixels so ink sits cleanly on the grid.
  async function clearPaper(data) {
    const image = await decode(data),
      c = canvas(image.width, image.height),
      g = c.getContext("2d");
    g.drawImage(image, 0, 0);
    const pixels = g.getImageData(0, 0, c.width, c.height),
      v = pixels.data,
      samples = [];
    for (let i = 0; i < 48; i++) {
      const x = Math.round(((c.width - 1) * i) / 47),
        y = Math.round(((c.height - 1) * i) / 47);
      for (const n of [
        x,
        (c.height - 1) * c.width + x,
        y * c.width,
        y * c.width + c.width - 1,
      ])
        if (v[4 * n + 3] > 220)
          samples.push([v[4 * n], v[4 * n + 1], v[4 * n + 2]]);
    }
    if (!samples.length)
      throw Error("This image already has a transparent border.");
    samples.sort((a, b) => a[0] + a[1] + a[2] - b[0] - b[1] - b[2]);
    const bg = samples[Math.floor(samples.length * 0.78)];
    for (let i = 0; i < v.length; i += 4) {
      const d = Math.max(
        Math.abs(bg[0] - v[i]),
        Math.abs(bg[1] - v[i + 1]),
        Math.abs(bg[2] - v[i + 2]),
      );
      if (d <= 6) {
        v[i + 3] = 0;
        continue;
      }
      if (d >= 62) continue;
      const alpha = (d - 6) / 56;
      for (let j = 0; j < 3; j++)
        v[i + j] = (v[i + j] - bg[j] * (1 - alpha)) / alpha;
      v[i + 3] *= alpha;
    }
    g.putImageData(pixels, 0, 0);
    return png(c);
  }
  function mount(host, actions) {
    host.classList.add("ref-panel");
    host.innerHTML = `<div class="ref-title"><strong>Reference</strong><button data-r="hide" aria-label="Hide references">−</button></div>
      <div class="ref-body"><div class="ref-view"><canvas role="img" aria-label="Current reference photo"></canvas><i hidden></i></div>
      <div class="ref-empty">Drop or paste a photo here</div>
      <div class="ref-tools"><button data-r="clip">Clip</button><button data-r="turn" aria-label="Turn reference 90 degrees clockwise">↻</button>
      <button data-r="minus" aria-label="Zoom reference out">−</button><button data-r="plus" aria-label="Zoom reference in">+</button><button data-r="fit" title="Fit reference to view" aria-label="Fit reference to view">100%</button></div>
      <div class="ref-details"><label class="ref-repeat" hidden><input type="checkbox"> Keep clipping this photo</label>
      <div class="ref-links"><button data-r="add">Add photos…</button><button data-r="insert">Add to page</button></div>
      <div class="ref-shelf"><div class="ref-title"><strong>Saved references</strong><button data-r="up" aria-label="Move reference up">↑</button><button data-r="down" aria-label="Move reference down">↓</button><button data-r="remove" aria-label="Remove selected reference">×</button></div>
      <div class="ref-confirm" hidden><span></span><button data-r="cancel">Cancel</button><button data-r="confirm">Delete</button></div><div class="ref-rows" role="group" aria-label="Saved references"></div></div>
      <small class="ref-message" role="status"></small></div><input class="ref-file" type="file" accept="image/*" multiple hidden></div>
      <div class="ref-context" role="menu" aria-label="Reference photo actions" hidden><button role="menuitem" data-r="copy">Copy</button><button role="menuitem" data-r="paste">Paste</button></div>`;
    const q = (s) => host.querySelector(s),
      button = (k) => q('[data-r="' + k + '"]'),
      frame = q(".ref-view"),
      photo = q("canvas"),
      box = q(".ref-view i"),
      rows = q(".ref-rows"),
      menu = q(".ref-context"),
      check = q(".ref-repeat input");
    let state,
      owner,
      selected,
      clipping = false,
      lastClip = null,
      drag = null,
      pending = null,
      renderID = 0,
      queue = Promise.resolve(),
      loaded = null;
    let menuEntry = null, returnFocus = null, hold = null, heldClick = false;
    const rowMap = new Map(),
      thumbs = new Map(),
      images = new Map();
    const say = (s) => (q(".ref-message").textContent = s);
    const report = (e) => say(e?.message || String(e));
    const current = (id) => state.items.find((e) => e.id === id);
    function resetClip() {
      clipping = false;
      lastClip = null;
      cancelCropDrag();
    }
    function set(ownerID, value) {
      dismissMenu();
      for (const row of rowMap.values()) observer.unobserve(row);
      owner = ownerID;
      state = value || { items: [], open: false };
      images.clear();
      thumbs.clear();
      rowMap.clear();
      rows.replaceChildren();
      pending = null;
      loaded = null;
      resetClip();
      say("");
      render();
    }
    function commit(items, active, updates = {}) {
      state = { ...state, ...updates, items, active };
      actions.change(owner, state);
      render();
    }
    function open(value) {
      dismissMenu();
      resetClip();
      pending = null;
      commit(state.items, state.active, { open: value });
      actions.visibility(value);
    }
    function select(id) {
      resetClip();
      pending = null;
      say("");
      commit(state.items, id);
    }
    async function sourceFor(entry) {
      const root = current(entry.parent || entry.id);
      if (!root?.png) throw Error("Missing reference image.");
      let promise = images.get(root.id);
      if (!promise) {
        promise = decode(root.png);
        images.set(root.id, promise);
        if (images.size > 4) images.delete(images.keys().next().value);
      }
      return promise;
    }
    function geometry(entry, img) {
      const [x, y, w, h] = entry.crop || [0, 0, img.width, img.height],
        turn = entry.turns || 0;
      return {
        x,
        y,
        w,
        h,
        turn,
        width: turn % 2 ? h : w,
        height: turn % 2 ? w : h,
      };
    }
    function drawImage(c, entry, img, width, height) {
      const { x, y, w, h, turn } = geometry(entry, img);
      c.width = width;
      c.height = height;
      const g = c.getContext("2d");
      g.translate(width / 2, height / 2);
      g.rotate((turn * Math.PI) / 2);
      const tw = turn % 2 ? height : width,
        th = turn % 2 ? width : height;
      g.drawImage(img, x, y, w, h, -tw / 2, -th / 2, tw, th);
    }
    function drawThumb(row) {
      const entry = current(row.dataset.id);
      if (!entry) return;
      const key = entry.id + ":" + (entry.turns || 0);
      if (thumbs.get(entry.id) === key) return;
      thumbs.set(entry.id, key);
      sourceFor(entry)
        .then((img) => {
          if (thumbs.get(entry.id) !== key || !row.isConnected) return;
          const g = geometry(entry, img),
            s = Math.min(86 / g.width, 60 / g.height);
          drawImage(
            row.firstChild,
            entry,
            img,
            Math.max(1, Math.round(s * g.width)),
            Math.max(1, Math.round(s * g.height)),
          );
        })
        .catch(() => {
          thumbs.delete(entry.id);
        });
    }
    const observer = new IntersectionObserver(
      (events) =>
        events.forEach((e) => {
          if (e.isIntersecting) drawThumb(e.target);
        }),
      { root: rows },
    );
    // Treat 100% as fit-to-view, including tall scans and narrow vertical clips.
    function fitPhoto() {
      if (!selected || frame.hidden || !frame.clientWidth || !photo.height) return;
      const max = parseFloat(getComputedStyle(frame).maxHeight);
      const height = Number.isFinite(max) ? max : frame.clientHeight;
      if (!height) return;
      const fit = Math.min(frame.clientWidth / photo.width, height / photo.height);
      const zoom = clipping ? 1 : (selected.zoom || 100) / 100;
      photo.style.width = Math.max(1, Math.floor(photo.width * fit * zoom)) + "px";
    }
    new ResizeObserver(fitPhoto).observe(frame);
    function render() {
      selected = current(state.active) || state.items[0];
      const ready = !!selected,
        token = ++renderID;
      check.checked = !!state.multiple;
      q(".ref-repeat").hidden = !clipping;
      q(".ref-empty").hidden = ready;
      frame.hidden = !ready;
      frame.classList.toggle("ref-clipping", clipping);
      q(".ref-tools").hidden = !ready;
      q(".ref-shelf").hidden = !state.items.length;
      button("insert").disabled = !ready;
      button("clip").textContent = clipping ? "Done" : "Clip";
      button("clip").setAttribute("aria-pressed", String(clipping));
      photo.style.touchAction = clipping ? "none" : "auto";
      const zoom = selected?.zoom || 100;
      fitPhoto();
      button("fit").textContent = clipping ? "Fit" : zoom + "%";
      button("fit").disabled = clipping;
      button("minus").disabled = clipping || zoom <= 50;
      button("plus").disabled = clipping || zoom >= 250;
      const siblings = state.items.filter(
          (e) => (e.parent || null) === (selected?.parent || null),
        ),
        index = siblings.indexOf(selected);
      button("up").disabled = index <= 0;
      button("down").disabled = index < 0 || index === siblings.length - 1;
      q(".ref-confirm").hidden = !pending;
      const ids = new Set(state.items.map((e) => e.id));
      for (const [id, row] of rowMap)
        if (!ids.has(id)) {
          observer.unobserve(row);
          row.remove();
          rowMap.delete(id);
          thumbs.delete(id);
          images.delete(id);
        }
      state.items.forEach((entry, i) => {
        let row = rowMap.get(entry.id);
        if (!row) {
          row = document.createElement("button");
          row.dataset.id = entry.id;
          row.append(canvas(1, 1), document.createElement("span"));
          row.firstChild.setAttribute("aria-hidden","true");
          row.setAttribute("aria-label",entry.name);
          row.lastChild.textContent = entry.name;
          row.title = entry.name;
          row.onclick = () => select(entry.id);
          rowMap.set(entry.id, row);
          observer.observe(row);
        }
        row.classList.toggle("ref-child", !!entry.parent);
        row.setAttribute("aria-pressed", String(entry === selected));
        if (rows.children[i] !== row)
          rows.insertBefore(row, rows.children[i] || null);
        if (row === rowMap.get(selected?.id) && !host.hidden) drawThumb(row);
      });
      if (!selected) {
        loaded = null;
        photo.width = photo.height = 1;
        return;
      }
      const key = selected.id + ":" + (selected.turns || 0);
      if (!state.open || loaded === key) return;
      const entry = selected;
      sourceFor(entry)
        .then((img) => {
          if (token !== renderID) return;
          const g = geometry(entry, img);
          drawImage(photo, entry, img, g.width, g.height);
          fitPhoto();
          frame.scrollTo(0, 0);
          loaded = key;
        })
        .catch(report);
    }
    function addPNG(data, name) {
      const entry = { id: uid(), name: name || "Photo", png: data };
      resetClip();
      pending = null;
      actions.visibility(true);
      commit([...state.items, entry], entry.id, { open: true });
      say("Reference added.");
    }
    async function importOne(file, doc) {
      const url = URL.createObjectURL(file);
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        if (doc !== owner) return;
        const s = Math.min(1, 4096 / Math.max(img.width, img.height)),
          c = canvas(
            Math.max(1, Math.round(img.width * s)),
            Math.max(1, Math.round(img.height * s)),
          );
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        addPNG(png(c), file.name?.replace(/\.[^.]+$/, "") || "Pasted photo");
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    function files(list) {
      const doc = owner,
        accepted = Array.from(list);
      queue = queue.then(async () => {
        let failed = 0;
        for (const f of accepted) {
          try {
            if (doc === owner) await importOne(f, doc);
          } catch {
            failed++;
          }
        }
        if (failed && owner === doc)
          say("Could not open " + failed + " image(s).");
      });
      return queue;
    }
    function point(e) {
      const r = photo.getBoundingClientRect();
      return [
        Math.max(
          0,
          Math.min(
            photo.width,
            Math.round(((e.clientX - r.left) * photo.width) / r.width),
          ),
        ),
        Math.max(
          0,
          Math.min(
            photo.height,
            Math.round(((e.clientY - r.top) * photo.height) / r.height),
          ),
        ),
      ];
    }
    photo.onpointerdown = (e) => {
      if (
        !clipping ||
        !selected ||
        loaded !== selected.id + ":" + (selected.turns || 0) ||
        drag ||
        e.button !== 0
      )
        return;
      e.preventDefault();
      photo.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, start: point(e), entry: selected };
    };
    photo.onpointermove = (e) => {
      if (drag?.id !== e.pointerId) return;
      const p = point(e),
        a = drag.start,
        sx = photo.clientWidth / photo.width,
        sy = photo.clientHeight / photo.height;
      box.hidden = false;
      Object.assign(box.style, {
        left: photo.offsetLeft + Math.min(a[0], p[0]) * sx + "px",
        top: photo.offsetTop + Math.min(a[1], p[1]) * sy + "px",
        width: Math.abs(a[0] - p[0]) * sx + "px",
        height: Math.abs(a[1] - p[1]) * sy + "px",
      });
    };
    function cancelCropDrag() {
      if (!drag) return;
      const {id} = drag;
      drag = null;
      box.hidden = true;
      if (photo.hasPointerCapture(id)) photo.releasePointerCapture(id);
    }
    photo.onpointercancel = photo.onlostpointercapture = e => {
      if (drag?.id === e.pointerId) cancelCropDrag();
    };
    window.addEventListener("blur", cancelCropDrag);
    photo.onpointerup = async (e) => {
      if (drag?.id !== e.pointerId) return;
      const { start, entry } = drag,
        end = point(e);
      drag = null;
      box.hidden = true;
      if (
        Math.min(Math.abs(end[0] - start[0]), Math.abs(end[1] - start[1])) < 3
      )
        return;
      try {
        const g = geometry(entry, await sourceFor(entry));
        if (selected !== entry || !clipping) return;
        const original = ([u, v]) =>
          [
            [u, v],
            [v, g.h - u],
            [g.w - u, g.h - v],
            [g.w - v, u],
          ][g.turn];
        const [a, b] = [original(start), original(end)],
          parent = entry.parent || entry.id;
        const names = new Set(
          state.items.filter((e) => e.parent === parent).map((e) => e.name),
        );
        let num = 1;
        while (names.has("Clip " + num)) num++;
        const clip = {
          id: uid(),
          parent,
          name: "Clip " + num,
          crop: [
            g.x + Math.min(a[0], b[0]),
            g.y + Math.min(a[1], b[1]),
            Math.abs(a[0] - b[0]),
            Math.abs(a[1] - b[1]),
          ],
          turns: g.turn,
        };
        const items = [...state.items];
        items.splice(
          items.findIndex((e) => e.id === (lastClip || entry.id)) + 1,
          0,
          clip,
        );
        lastClip = clip.id;
        const keep = !!state.multiple;
        if (!keep) resetClip();
        commit(items, keep ? entry.id : clip.id);
        say(
          clip.name + " saved." + (keep ? " Drag around the next part." : ""),
        );
      } catch (err) {
        report(err);
      }
    };
    function move(delta) {
      const e = selected,
        group = state.items.filter((o) => o.parent === e.parent),
        i = group.indexOf(e);
      if (!group[i + delta]) return;
      [group[i], group[i + delta]] = [group[i + delta], group[i]];
      const roots = e.parent ? state.items.filter((o) => !o.parent) : group;
      const items = roots.flatMap((o) => [
        o,
        ...(o.id === e.parent
          ? group
          : state.items.filter((c) => c.parent === o.id)),
      ]);
      pending = null;
      commit(items, e.id);
    }
    function remove() {
      const i = state.items.indexOf(selected),
        id = selected.id,
        items = state.items.filter((o) => o.id !== id && o.parent !== id);
      resetClip();
      pending = null;
      commit(items, (items[i] || items[i - 1])?.id || null);
    }
    function updateEntry(fields) {
      commit(
        state.items.map((e) => (e === selected ? { ...e, ...fields } : e)),
        selected.id,
      );
    }
    async function imageCanvas(entry) {
      const img = await sourceFor(entry), g = geometry(entry, img);
      const c = canvas(g.width, g.height);
      drawImage(c, entry, img, g.width, g.height);
      return c;
    }
    async function copyPhoto(entry) {
      if (!entry) return;
      const doc = owner;
      try {
        if (actions.copy) {
          const c = await imageCanvas(entry);
          if (owner === doc) actions.copy(png(c));
        } else {
          if (!navigator.clipboard?.write || !window.ClipboardItem)
            throw Error("This browser cannot copy images. Use Add to page to place this reference.");
          // Safari requires the write itself to start during the menu click.
          const blob = imageCanvas(entry).then(c => new Promise((resolve, reject) =>
            c.toBlob(b => b ? resolve(b) : reject(Error("Could not copy this photo.")), "image/png")));
          await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
          if (owner === doc) say("Copied.");
        }
      } catch (e) { if (owner === doc) report(e); }
    }
    async function pastePhotos() {
      if (actions.paste) { actions.paste(); return; }
      const doc = owner;
      try {
        if (!navigator.clipboard?.read) throw Error("Use your device’s Paste command or Add photos…");
        const items = await navigator.clipboard.read();
        const images = [];
        for (const item of items) {
          const type = item.types.find(type => type.startsWith("image/"));
          if (type) images.push(await item.getType(type));
        }
        if (owner !== doc) return;
        if (images.length) await files(images);
        else say("Copy a photo first.");
      } catch (e) {
        if (owner === doc) report(e.name === "NotAllowedError" ? "Paste was blocked. Use your device’s Paste command or Add photos…" : e);
      }
    }
    function cancelHold() {
      if (hold) clearTimeout(hold.timer);
      hold = null;
    }
    function dismissMenu(restore = false) {
      cancelHold();
      menu.hidden = true;
      if (restore && returnFocus?.isConnected) returnFocus.focus({preventScroll:true});
      menuEntry = returnFocus = null;
    }
    function showMenu(target, x, y) {
      dismissMenu();
      const row = target.closest(".ref-rows button");
      menuEntry = row ? current(row.dataset.id) : selected;
      returnFocus = row || host;
      button("copy").disabled = !menuEntry;
      menu.hidden = false;
      const bounds = host.getBoundingClientRect();
      menu.style.left = Math.max(bounds.left, Math.min(x, bounds.right - menu.offsetWidth)) + "px";
      menu.style.top = Math.max(bounds.top, Math.min(y, bounds.bottom - menu.offsetHeight)) + "px";
      menu.querySelector("button:enabled").focus({preventScroll:true});
    }
    host.addEventListener("contextmenu", e => {
      e.preventDefault();
      if (!menu.contains(e.target)) showMenu(e.target, e.clientX, e.clientY);
    });
    host.addEventListener("pointerdown", e => {
      heldClick = false;
      cancelHold();
      if (e.pointerType !== "touch" || !e.isPrimary || menu.contains(e.target) ||
          (clipping && frame.contains(e.target)) || e.target.closest("button:not([data-id]), input, label")) return;
      const {target, clientX:x, clientY:y, pointerId:id} = e;
      hold = {id, x, y, timer:setTimeout(() => {
        showMenu(target, x, y);
        heldClick = true;
      }, 550)};
    });
    host.addEventListener("pointermove", e => {
      if (hold?.id === e.pointerId && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 8) cancelHold();
    });
    for (const name of ["pointerup","pointercancel","pointerleave"]) host.addEventListener(name, cancelHold);
    host.addEventListener("click", e => {
      if (heldClick) { e.preventDefault(); e.stopImmediatePropagation(); heldClick = false; }
    }, true);
    document.addEventListener("pointerdown", e => {
      if (!menu.hidden && !menu.contains(e.target)) dismissMenu();
    }, true);
    document.addEventListener("focusin", e => {
      // WebKit may focus the surrounding shelf when a menu button is pressed.
      if (!menu.hidden && !host.contains(e.target)) dismissMenu();
    });
    host.addEventListener("scroll", () => { if (!menu.hidden) dismissMenu(); }, true);
    window.addEventListener("blur", () => dismissMenu());
    host.onclick = (e) => {
      const key = e.target.closest("[data-r]")?.dataset.r;
      if (!key) return;
      switch (key) {
        case "copy": {
          const entry = menuEntry;
          dismissMenu(true);
          copyPhoto(entry);
          break;
        }
        case "paste":
          dismissMenu(true);
          pastePhotos();
          break;
        case "fit":
          frame.scrollTo(0, 0);
          if (selected && (selected.zoom || 100) !== 100) updateEntry({zoom:100});
          break;
        case "add":
          if (actions.pick) actions.pick();
          else q(".ref-file").click();
          break;
        case "hide":
          open(false);
          break;
        case "clip":
          if (clipping) {
            const next = lastClip;
            resetClip();
            if (next) select(next);
            else render();
          } else {
            clipping = true;
            render();
            say("Drag across the part to keep.");
          }
          break;
        case "minus":
        case "plus":
          updateEntry({
            zoom: Math.max(
              50,
              Math.min(
                250,
                (selected.zoom || 100) + (key === "plus" ? 25 : -25),
              ),
            ),
          });
          break;
        case "turn":
          resetClip();
          updateEntry({ turns: ((selected.turns || 0) + 1) % 4 });
          break;
        case "insert": {
          const entry = selected,
            doc = owner;
          imageCanvas(entry)
            .then((c) => {
              if (owner !== doc) return;
              actions.insert(png(c), c.width, c.height);
            })
            .catch(report);
          break;
        }
        case "up":
        case "down":
          move(key === "up" ? -1 : 1);
          break;
        case "remove": {
          const n = state.items.filter((o) => o.parent === selected.id).length;
          if (!n) {
            remove();
            break;
          }
          pending = selected.id;
          q(".ref-confirm span").textContent =
            "Delete " +
            selected.name +
            " and " +
            n +
            " clip" +
            (n === 1 ? "" : "s") +
            "?";
          render();
          button("cancel").focus();
          break;
        }
        case "cancel":
          pending = null;
          render();
          break;
        case "confirm":
          if (selected?.id === pending) remove();
          break;
      }
    };
    check.onchange = () =>
      commit(state.items, state.active, { multiple: check.checked });
    q(".ref-file").onchange = (e) => {
      files(e.target.files);
      e.target.value = "";
    };
    host.addEventListener("dragover", (e) => {
      if (e.dataTransfer.types.includes("Files")) e.preventDefault();
    });
    host.addEventListener("drop", (e) => {
      if (e.dataTransfer.files.length) {
        e.preventDefault();
        e.stopPropagation();
        files(e.dataTransfer.files);
      }
    });
    host.addEventListener("paste", (e) => {
      e.stopPropagation();
      e.preventDefault();
      const d = e.clipboardData;
      const items = [...d.files].filter((f) => f.type.startsWith("image/"));
      if (!items.length)
        for (const i of d.items) {
          if (i.type.startsWith("image/")) items.push(i.getAsFile());
        }
      if (items.length) {
        files(items.filter(Boolean));
      } else say("Copy a photo first.");
    });
    host.addEventListener("copy", e => { e.stopPropagation(); e.preventDefault(); copyPhoto(selected); });
    host.addEventListener("cut", e => e.stopPropagation());
    host.onkeydown = (e) => {
      e.stopPropagation();
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c" && !e.altKey && !e.shiftKey) {
        e.preventDefault(); copyPhoto(menuEntry || selected); return;
      }
      if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
        e.preventDefault();
        const r = e.target.getBoundingClientRect();
        showMenu(e.target, r.left + 8, r.top + 8);
        return;
      }
      if (!menu.hidden) {
        if (e.key === "Escape") { e.preventDefault(); dismissMenu(true); }
        if (e.key === "Tab") dismissMenu(true);
        if (["ArrowUp","ArrowDown","Home","End"].includes(e.key)) {
          e.preventDefault();
          const choices = [...menu.querySelectorAll("button:enabled")];
          const next = e.key === "Home" ? 0 : e.key === "End" ? choices.length - 1 :
            (choices.indexOf(document.activeElement) + (e.key === "ArrowUp" ? -1 : 1) + choices.length) % choices.length;
          choices[next].focus({preventScroll:true});
        }
        return;
      }
      if (e.key === "Escape") {
        resetClip();
        pending = null;
        render();
        actions.focus?.();
      }
    };
    return {
      set,
      open,
      addPNG,
      files,
      setPanelSize(key, size) {
        state = {...state, [key]:size};
        actions.change(owner, state);
      },
      copy: () => copyPhoto(selected),
      say,
      clearPaper,
      settled: () => queue,
      get state() {
        return state;
      },
    };
  }
  window.GridnoteReferences = { mount, clearPaper };
})();
