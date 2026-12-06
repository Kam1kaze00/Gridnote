import {pdfTextLayer} from "./pdf-text.mjs";
import {center,uprightFrame} from "./rotation.mjs";
import {grainReady, grainIndex, grainPattern, printGrain} from "./writer-grain.mjs";
import {inkLayers, graphitePattern, graphitePDFFill} from "./ink-materials.mjs";
import {
  H,
  W,
  G,
  kind,
  inkPath,
  materialCorePath,
  rgb,
  tints,
  paper,
  pageCount,
  sourceIndex,
  pagesThrough,
} from "./engine.mjs";
import { paintBlock, paintText, textFormat } from "./blocks.mjs";
let reader;
async function pdfjs() {
  if (!reader)
    reader = import("./vendor/pdf.mjs").then((module) => {
      module.GlobalWorkerOptions.workerSrc = new URL(
        "./vendor/pdf.worker.mjs",
        import.meta.url,
      ).href;
      return module;
    });
  return reader;
}
export function bytes64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768)
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(binary);
}
export function from64(data) {
  return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
}
export async function readPDF(bytes) {
  const lib = await pdfjs(),
    asset = (folder) =>
      new URL("./vendor/" + folder + "/", import.meta.url).href;
  return lib.getDocument({
    data: bytes,
    cMapUrl: asset("cmaps"),
    cMapPacked: true,
    standardFontDataUrl: asset("standard_fonts"),
    wasmUrl: asset("wasm"),
    iccUrl: asset("iccs"),
    useSystemFonts: true,
    isEvalSupported: false,
  }).promise;
}
export async function pdfTextItems(page) {
  if (page.isPureXfa || typeof ReadableStream.prototype[Symbol.asyncIterator] === "function") {
    return (await page.getTextContent()).items;
  }
  // Some iPad WebKit versions have stream readers but no async iterator.
  const reader = page.streamTextContent().getReader();
  const items = [];
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return items;
      for (const item of value.items) items.push(item);
    }
  } finally {
    reader.releaseLock();
  }
}
export async function pdfBitmap(doc, index, width, originalScale = false) {
  const page = await doc.getPage(index + 1),
    unit = page.getViewport({ scale: 1 });
  const s = (Math.min(W / unit.width, H / unit.height) * width) / W,
    view = page.getViewport({ scale: s });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(view.width);
  canvas.height = Math.ceil(view.height);
  if (originalScale) {
    const f = Math.min(1, W / unit.width, H / unit.height);
    canvas.paperSize = [unit.width * f, unit.height * f];
  }
  await page.render({
    canvasContext: canvas.getContext("2d"),
    viewport: view,
    canvas,
  }).promise;
  return canvas;
}
const paths = new WeakMap(),
  images = new Map();
export function imageOf(o, onReady) {
  const data = o.content.image._0;
  let existing = images.get(o.id);
  if (!existing || existing.data !== data) {
    const img = new Image(), listeners = new Set();
    const promise = new Promise((resolve, reject) => {
      img.onload = () => {
        resolve(img);
        for (const ready of listeners) ready();
        listeners.clear();
      };
      img.onerror = () => { listeners.clear(); reject(Error("Invalid embedded image.")); };
    });
    promise.catch(() => {});
    existing = { data, img, promise, listeners };
    images.set(o.id, existing);
    img.src = "data:image/png;base64," + data;
  }
  if (onReady && !existing.img.complete) existing.listeners.add(onReady);
  return existing;
}
export function resetImageCache() {
  images.clear();
}
export function paintPaper(ctx, page, design) {
  const y = page * H;
  ctx.fillStyle = tints[design.tint] || "#fff";
  ctx.fillRect(0, y, W, H);
  if (design.ruling === "Whiteboard") return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, y, W, H);
  ctx.clip();
  if (design.ruling === "Dotted") {
    ctx.fillStyle = "rgba(112,138,153,.52)";
    ctx.beginPath();
    for (let x = 0; x <= W; x += G)
      for (let j = 0; j <= H; j += G) {
        ctx.moveTo(x + 0.6, y + j);
        ctx.arc(x, y + j, 0.6, 0, 2 * Math.PI);
      }
    ctx.fill();
  } else {
    ctx.lineWidth = 0.35;
    ctx.strokeStyle = "rgba(120,158,181,.37)";
    ctx.beginPath();
    if (design.ruling === "Grid")
      for (let x = 0; x <= W; x += G) {
        ctx.moveTo(x, y);
        ctx.lineTo(x, y + H);
      }
    const spacing = design.ruling === "Ruled" ? (7 * 72) / 25.4 : G;
    for (let j = 0; j <= H; j += spacing) {
      ctx.moveTo(0, y + j);
      ctx.lineTo(W, y + j);
    }
    ctx.stroke();
    ctx.strokeStyle = "rgba(196,94,107,.72)";
    ctx.lineWidth = 0.65;
    ctx.beginPath();
    ctx.moveTo(4 * G, y);
    ctx.lineTo(4 * G, y + H);
    ctx.stroke();
  }
  ctx.restore();
}
export {grainReady};
export {textLines} from "./blocks.mjs";
export function inkFootprint(o) {
  const core = materialCorePath(o);
  return {body: new Path2D(inkPath(o)), core: core ? new Path2D(core) : null, nib:o.inkNib};
}
export function paintFootprint(ctx, paths, color, flow = 1) {
  const nib = paths.nib, grain = grainIndex(nib);
  ctx.fillStyle = grain >= 0 ? grainPattern(ctx, grain, color) : rgb(color);
  if (paths.core) {
    ctx.save();
    const original = ctx.globalAlpha;
    const [body, detail] = inkLayers(nib?.tip, nib?.finish, nib?.materialVersion);
    ctx.globalAlpha = original * flow * body;
    ctx.fill(paths.body);
    ctx.globalAlpha = original * flow * detail;
    if (nib?.tip === "Pencil" && grain < 0) ctx.fillStyle = graphitePattern(ctx, rgb(color));
    ctx.fill(paths.core);
    ctx.restore();
  } else ctx.fill(paths.body);
}
export function paintObject(ctx, o, onReady, record) {
  if (o.rotationMask) {
    ctx.save();ctx.beginPath();ctx.moveTo(...o.rotationMask[0]);
    for (const p of o.rotationMask.slice(1)) ctx.lineTo(...p);
    ctx.closePath();ctx.clip();paintObject(ctx,{...o,rotationMask:null},onReady,record);ctx.restore();return;
  }
  if(o.rotation && o.rotationAspect && kind(o)!=="ink"){
    const f=uprightFrame(o), [cx,cy]=center(f);
    ctx.save();ctx.beginPath();ctx.rect(...o.frame[0],...o.frame[1]);ctx.clip();
    ctx.translate(cx,cy);ctx.rotate(o.rotation*Math.PI/180);ctx.translate(-cx,-cy);
    paintObject(ctx,{...o,rotation:0,frame:f,layoutFrame:null},onReady,record);ctx.restore();return;
  }
  const [[x, y], [w, h]] = o.frame;
  if (o.table || o.codeStyle != null) {
    paintBlock(ctx, o, record);
    return;
  }
  if (kind(o) === "ink") {
    let p = paths.get(o);
    if (!p) {
      p = inkFootprint(o);
      paths.set(o, p);
    }
    ctx.save();
    if (o.layoutFrame) {
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
    }
    if (o.instrument === "marker") {
      ctx.globalCompositeOperation = "multiply";
      ctx.globalAlpha = o.opacity ?? 0.38;
    }
    paintFootprint(ctx, p, o.content.ink._1, o.opacity ?? 1);
    ctx.restore();
    return;
  }
  if (kind(o) === "image") {
    const { img } = imageOf(o, onReady);
    if (img.naturalWidth) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      const [origin, size] = o.layoutFrame || o.frame;
      ctx.drawImage(img, ...origin, ...size);
      ctx.restore();
    }
    return;
  }
  const value = o.content.text._0;
  const [[lx, ly], [lw]] = o.layoutFrame || o.frame;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  paintText(ctx, value, textFormat(o), lx, ly, lw, false, record, o.frame);
  ctx.restore();
}
export function drawPDFImage(ctx, img, index) {
  const f = Math.min(W / img.width, H / img.height),
    w = img.paperSize?.[0] ?? img.width * f,
    h = img.paperSize?.[1] ?? img.height * f;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, index * H, W, H);
  ctx.drawImage(img, (W - w) / 2, index * H + (H - h) / 2, w, h);
}
export async function makePDF(book, source, progress, {firefoxOrder = false} = {}) {
  const [lib] = await Promise.all([import("./vendor/pdf-lib.mjs"), grainReady]),
    doc = await lib.PDFDocument.create();
  doc.setCreator("Gridnote");
  doc.setProducer("Gridnote");
  const textLayer = pdfTextLayer(lib, doc, firefoxOrder);
  try {
    await writePages(book, source, progress, lib, doc, textLayer);
    await textLayer.embed();
    return doc.save();
  } finally {
    textLayer.dispose();
  }
}
async function writePages(book, source, progress, lib, doc, textLayer) {
  const pngs = new Map(), graphite = new Map(), grainCache = new Map();
  const total = pageCount(book);
  const objectsByPage = Array.from({ length: total }, () => []);
  for (const object of book.objects) {
    const [[x, y], [w, h]] = object.frame;
    if (x + w <= 0 || x >= W) continue;
    const first = Math.max(0, Math.floor(y / H)), end = Math.min(total, pagesThrough(y + h));
    for (let page = first; page < end; page++) objectsByPage[page].push(object);
  }
  for (let i = 0; i < total; i++) {
    progress?.(i + 1, total);
    const page = doc.addPage([W, H]),
      top = i * H;
    const raster = async (draw, w, h, f = 2.5) => {
      const surface = document.createElement("canvas");
      surface.width = Math.max(1, Math.ceil(w * f));
      surface.height = Math.max(1, Math.ceil(h * f));
      const ctx = surface.getContext("2d");
      ctx.scale(surface.width / w, surface.height / h);
      await draw(ctx);
      const blob = await new Promise((resolve, reject) =>
        surface.toBlob(
          (b) => (b ? resolve(b) : reject(Error("Image rendering failed."))),
          "image/png",
        ),
      );
      const result = await doc.embedPng(await blob.arrayBuffer());
      surface.width = surface.height = 1;
      return result;
    };
    if (sourceIndex(book, i) != null) {
      const image = await pdfBitmap(
        source,
        book.sourcePageMap?.[i] ?? i,
        Math.ceil(W * 3),
        book.originalPDFScale,
      );
      const base = await raster((ctx) => drawPDFImage(ctx, image, 0), W, H, 3);
      page.drawImage(base, { x: 0, y: 0, width: W, height: H });
      image.width = image.height = 1;
    } else {
      const design = paper(book, i),
        hex = tints[design.tint] || "#ffffff";
      const [r, g, b] = [1, 3, 5].map(
        (k) => parseInt(hex.slice(k, k + 2), 16) / 255,
      );
      page.drawRectangle({
        x: 0,
        y: 0,
        width: W,
        height: H,
        color: lib.rgb(r, g, b),
      });
      const line = (x, y, a, b, color, thickness, opacity) =>
        page.drawLine({
          start: { x, y },
          end: { x: a, y: b },
          color,
          thickness,
          opacity,
        });
      const grid = lib.rgb(0.47, 0.62, 0.71);
      if (design.ruling === "Grid")
        for (let x = 0; x <= W; x += G) line(x, 0, x, H, grid, 0.35, 0.37);
      if (design.ruling === "Grid" || design.ruling === "Ruled") {
        const spacing = design.ruling === "Grid" ? G : (7 * 72) / 25.4;
        for (let y = 0; y <= H; y += spacing)
          line(0, H - y, W, H - y, grid, 0.35, 0.37);
        line(4 * G, 0, 4 * G, H, lib.rgb(0.77, 0.37, 0.42), 0.65, 0.72);
      } else if (design.ruling === "Dotted") {
        // Tile one vector dot using a single graphics-state setup.
        page.pushOperators(
          lib.pushGraphicsState(),
          lib.setFillingRgbColor(0.67, 0.72, 0.75),
        );
        const k = 0.33137,
          r = 0.6;
        for (let x = 0; x <= W; x += G)
          for (let y = H; y >= 0; y -= G) {
            page.pushOperators(
              lib.moveTo(x + r, y),
              lib.appendBezierCurve(x + r, y + k, x + k, y + r, x, y + r),
              lib.appendBezierCurve(x - k, y + r, x - r, y + k, x - r, y),
              lib.appendBezierCurve(x - r, y - k, x - k, y - r, x, y - r),
              lib.appendBezierCurve(x + k, y - r, x + r, y - k, x + r, y),
              lib.closePath(),
            );
          }
        page.pushOperators(lib.fill(), lib.popGraphicsState());
      }
    }
    for (const o of objectsByPage[i]) {
      const [[x, y], [w, h]] = o.frame;
      if (kind(o) === "ink" && !o.rotationMask) {
        const c = o.content.ink._1;
        const core = materialCorePath(o);
        const options = {
          x: 0,
          y: H + top,
          color: lib.rgb(c.r, c.g, c.b),
          opacity: (core ? inkLayers(o.inkNib?.tip, o.inkNib?.finish, o.inkNib?.materialVersion)[0] : 1) * (o.opacity ?? 1),
          blendMode:
            o.instrument === "marker" ? lib.BlendMode.Multiply : undefined,
        };
        if (o.layoutFrame) page.pushOperators(lib.pushGraphicsState(),
          lib.rectangle(x, H + top - y - h, w, h), lib.clip(), lib.endPath());
        const grain = grainIndex(o.inkNib);
        if (grain >= 0) {
          printGrain(lib, doc, page, grainCache, grain, c, inkPath(o), H+top, options.opacity);
          if (core) printGrain(lib, doc, page, grainCache, grain, c, core, H+top,
            inkLayers(o.inkNib.tip, o.inkNib.finish)[1] * (o.opacity ?? 1));
        } else {
          page.drawSvgPath(inkPath(o), options);
          if (core && o.inkNib?.tip === "Pencil") graphitePDFFill(lib, doc, page, graphite, c, core, H+top, inkLayers("Pencil", null, o.inkNib.materialVersion)[1] * (o.opacity ?? 1));
          else if (core) page.drawSvgPath(core, {...options, opacity: inkLayers(o.inkNib?.tip, o.inkNib?.finish, o.inkNib?.materialVersion)[1] * (o.opacity ?? 1)});
        }
        if (o.layoutFrame) page.pushOperators(lib.popGraphicsState());
      } else if (kind(o) === "image" && !o.rotation && !o.rotationMask) {
        let img = pngs.get(o.id);
        if (!img) {
          img = await doc.embedPng(from64(o.content.image._0));
          pngs.set(o.id, img);
        }
        const [[lx, ly], [lw, lh]] = o.layoutFrame || o.frame;
        page.pushOperators(
          lib.pushGraphicsState(),
          lib.rectangle(x, H + top - y - h, w, h),
          lib.clip(),
          lib.endPath(),
        );
        page.drawImage(img, {
          x: lx,
          y: H + top - ly - lh,
          width: lw,
          height: lh,
        });
        page.pushOperators(lib.popGraphicsState());
      } else {
        if (kind(o)==="image") await imageOf(o).promise;
        const img = await raster(
          (ctx) => {
            ctx.translate(-x, -y);
            const record = kind(o) === "text"
              ? textLayer.recorder(ctx, o, page, i, ctx.canvas.width, ctx.canvas.height) : undefined;
            paintObject(ctx, o, undefined, record);
          },
          w,
          h,
          Math.min(3, 4096 / Math.max(w, h)),
        );
        page.drawImage(img, { x, y: H + top - y - h, width: w, height: h });
      }
    }
  }
}
