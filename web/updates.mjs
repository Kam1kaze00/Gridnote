const releases = "https://github.com/Kam1kaze00/Gridnote/releases";

function parts(version) {
  if (!/^\d{1,9}\.\d{1,9}(?:\.\d{1,9})?$/.test(version)) return null;
  const [major, minor, patch = 0] = version.split(".").map(Number);
  return [major, minor, patch];
}

export async function checkRelease(installed, signal) {
  const response = await fetch("https://api.github.com/repos/Kam1kaze00/Gridnote/releases/latest", {
    headers: { Accept: "application/vnd.github+json" }, cache: "no-store",
    credentials: "omit", referrerPolicy: "no-referrer", signal,
  });
  if (response.status === 403 || response.status === 429)
    throw Error("GitHub is limiting requests. Try again later.");
  if (!response.ok) throw Error("GitHub couldn’t return a release. Try again later.");
  const release = await response.json().catch(() => null);
  const version = typeof release?.tag_name === "string" ? release.tag_name.replace(/^v/, "") : "";
  const latest = parts(version), current = parts(installed);
  if (!latest || release.draft !== false || release.prerelease !== false)
    throw Error("GitHub’s latest stable release could not be read.");
  const difference = current && latest.map((n, i) => n - current[i]).find(n => n !== 0);
  return { version, url: releases + "/tag/" + release.tag_name,
    order: current ? Math.sign(difference || 0) : null };
}

// A manual check can join the startup request. Closing a panel only dismisses its UI.
export function releaseLookup(installed, onResult) {
  let pending;
  return () => {
    if (!pending) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      pending = checkRelease(installed, controller.signal).then(release => {
        onResult(release);
        return release;
      }).finally(() => {
        clearTimeout(timer);
        pending = null;
      });
    }
    return pending;
  };
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function prepareEditorUpdate(version, portable, signal) {
  if (portable) {
    const response = await fetch("./_gridnote-update", { method: "POST", signal,
      headers: { "Content-Type": "application/json", "X-Gridnote-Request": "1" },
      body: JSON.stringify({ version }) });
    if (!response.ok) throw Error((await response.text()).trim() || "Gridnote couldn’t install the update.");
    // The new server takes over the same local address, keeping the browser library intact.
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      if (signal.aborted) throw Error("Update canceled.");
      try {
        const result = await fetch("./_gridnote-version", { cache: "no-store", signal });
        if (result.ok && (await result.text()) === version) { ready = true; break; }
      } catch { if (signal.aborted) throw Error("Update canceled."); }
      await pause(250);
    }
    if (!ready) throw Error("The updated desktop app hasn’t opened yet. Reopen Gridnote and try again.");
  }
  const registration = await navigator.serviceWorker?.getRegistration();
  if (registration) await registration.update();
  // A worker can finish downloading after update() resolves. Only reload once the
  // index actually served to this tab contains the new editor.
  const wanted = parts(version);
  for (let attempt = 0; attempt < 100; attempt++) {
    if (signal.aborted) throw Error("Update canceled.");
    const response = await fetch("./index.html", { cache: "reload", signal });
    if (response.ok) {
      const index = new DOMParser().parseFromString(await response.text(), "text/html");
      const available = parts(index.querySelector('meta[name="gridnote-version"]')?.content);
      if (available && (available.map((n, i) => n - wanted[i]).find(n => n !== 0) ?? 0) >= 0) return;
    }
    if (!registration?.installing && !registration?.waiting && attempt > 5) break;
    await pause(500);
  }
  throw Error("The new editor isn’t ready on this device yet. Keep writing and try again shortly.");
}

export function updatePanel(panel, { installed, bundledIPad, hosted, portable, checkpoint, restart, position, lookup, offered }) {
  const status = document.createElement("p"), detail = document.createElement("small");
  status.setAttribute("role", "status");
  const link = document.createElement("a");
  link.textContent = "View release on GitHub";
  link.href = releases + "/latest";
  if (!bundledIPad) link.target = "_blank";
  link.rel = "noopener noreferrer";
  const retry = document.createElement("button");
  retry.textContent = "Try again";
  const actions = document.createElement("div");
  actions.className = "update-actions";
  const install = document.createElement("button");
  install.textContent = "Update";
  install.hidden = true;
  actions.append(install, retry, link);
  panel.append(status, detail, actions);
  let request, closed = false;
  panel.addEventListener("panelclose", () => { closed = true; request?.abort(); }, { once: true });
  async function check(offer) {
    status.textContent = "Checking GitHub for updates…";
    detail.textContent = "Installed version: " + installed;
    link.hidden = retry.hidden = install.hidden = true;
    try {
      const { version, url, order } = await (offer || lookup());
      if (closed) return;
      link.href = url;
      if (order === 0) status.textContent = "Gridnote is up to date.";
      else if (order === null) status.textContent = "The latest public release is " + version + ".";
      else if (order < 0) status.textContent = "Your build is newer than the latest public release, " + version + ".";
      else {
        status.textContent = "Gridnote " + version + " is available.";
        if (hosted || portable) {
          detail.textContent += ". Update and return to the same place in your notebook.";
          install.hidden = false;
          install.onclick = async () => {
            install.disabled = true;
            const update = new AbortController();
            request = update;
            const timeout = setTimeout(() => update.abort(), 150000);
            status.textContent = "Saving your notebook…";
            try {
              await checkpoint();
              if (closed) return;
              status.textContent = "Preparing update…";
              await prepareEditorUpdate(version, portable, update.signal);
              if (closed) return;
              status.textContent = "Saving your place…";
              await restart();
            } catch (error) {
              if (closed) return;
              status.textContent = "Update paused.";
              detail.textContent = update.signal.aborted ? "The update timed out. Try again when connected." : error.message;
            } finally {
              clearTimeout(timeout);
              install.disabled = false;
              if (!closed) position();
            }
          };
          if (offer) install.click();
        } else detail.textContent += bundledIPad ? ". Update through the channel that supplied your iPad build."
          : ". Open the release for downloads and changes.";
      }
    } catch (error) {
      if (closed) return;
      status.textContent = "Couldn’t check for updates.";
      detail.textContent = error.name === "TypeError" || error.name === "AbortError"
        ? "Check your connection and try again." : error.message;
      retry.hidden = false;
    } finally {
      if (!closed) {
        link.hidden = false;
        position();
      }
    }
  }
  retry.onclick = () => check();
  check(offered);
}
