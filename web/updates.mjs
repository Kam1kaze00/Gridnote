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

export function updatePanel(panel, { installed, bundledIPad, hosted, position }) {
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
  actions.append(retry, link);
  panel.append(status, detail, actions);
  let request, closed = false;
  panel.addEventListener("panelclose", () => { closed = true; request?.abort(); }, { once: true });
  async function check() {
    const controller = new AbortController();
    request = controller;
    const timer = setTimeout(() => controller.abort(), 12000);
    status.textContent = "Checking GitHub for updates…";
    detail.textContent = "Installed version: " + installed;
    link.hidden = retry.hidden = true;
    try {
      const { version, url, order } = await checkRelease(installed, controller.signal);
      if (closed || controller.signal.aborted) return;
      link.href = url;
      if (order === 0) status.textContent = "Gridnote is up to date.";
      else if (order === null) status.textContent = "The latest public release is " + version + ".";
      else if (order < 0) status.textContent = "Your build is newer than the latest public release, " + version + ".";
      else {
        status.textContent = "Gridnote " + version + " is available.";
        detail.textContent += bundledIPad ? ". Update through the channel that supplied your iPad build."
          : hosted ? ". Close and reopen Gridnote online to pick up the web update."
          : ". Open the release for downloads and changes.";
        if (hosted && navigator.serviceWorker)
          navigator.serviceWorker.getRegistration().then(reg => reg?.update()).catch(() => {});
      }
    } catch (error) {
      if (closed) return;
      status.textContent = "Couldn’t check for updates.";
      detail.textContent = error.name === "TypeError" || controller.signal.aborted
        ? "Check your connection and try again." : error.message;
      retry.hidden = false;
    } finally {
      clearTimeout(timer);
      if (!closed) {
        link.hidden = false;
        position();
      }
    }
  }
  retry.onclick = check;
  check();
}
