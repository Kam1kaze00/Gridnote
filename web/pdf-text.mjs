// The visible page is painted by the notebook renderer. This PDF font carries
// selection geometry and Unicode only, including scripts outside WinAnsi.
import { W, H } from "./engine.mjs";

const hex = n => n.toString(16).padStart(4, "0");
const unicodeHex = s => Array.from({length:s.length}, (_, i) => hex(s.charCodeAt(i))).join("");
const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, {granularity:"grapheme"}) : null;

let fontFile;
function loadFont() {
  return fontFile ??= fetch(new URL("./assets/pdf-text.ttf", import.meta.url)).then(response => {
    if (!response.ok) throw Error("Could not load the PDF text font. Please retry the export.");
    return response.arrayBuffer();
  }).catch(error => { fontFile = null; throw error; });
}
function unicodeMap(entries) {
  const parts = ["/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /GridnoteUnicode def /CMapType 2 def",
    "1 begincodespacerange <0000> <FFFF> endcodespacerange"];
  for (let i = 0; i < entries.length; i += 100) {
    const batch = entries.slice(i, i + 100);
    parts.push(batch.length + " beginbfchar");
    batch.forEach(({text}, j) => parts.push("<" + hex(i + j + 1) + "> <" + unicodeHex(text) + ">"));
    parts.push("endbfchar");
  }
  parts.push("endcmap CMapName currentdict /CMap defineresource pop end end");
  return parts.join("\n");
}
function inside(x, y, [[left, top], [width, height]]) {
  return x >= left && x < left + width && y >= top && y < top + height;
}
export function pdfTextLayer(lib, doc) {
  const {context} = doc, fonts = [];
  let metricsSpan;
  function newFont() {
    const entry = {ref:context.nextRef(), widths:new Map(), entries:[]};
    fonts.push(entry);
    return entry;
  }
  // Browser ranges provide shaped glyph positions, including kerning, ligatures,
  // emoji clusters and mixed-direction runs. Only PDF export measures this DOM.
  function advances(ctx, line, cellWidth) {
    const chars = segmenter ? Array.from(segmenter.segment(line), s => s.segment) : Array.from(line);
    if (cellWidth) {
      let x = 0;
      return chars.map(text => {
        const width = Array.from(text).length * cellWidth, left = x;
        x += width;
        return {text, left, width};
      });
    }
    if (!metricsSpan) {
      metricsSpan = document.createElement("span");
      metricsSpan.style.cssText = "all:initial;position:fixed;top:0;left:0;white-space:pre;visibility:hidden;pointer-events:none;unicode-bidi:isolate;";
      document.body.append(metricsSpan);
    }
    metricsSpan.style.font = ctx.font;
    metricsSpan.style.direction = ctx.direction;
    metricsSpan.textContent = line;
    const textNode = metricsSpan.firstChild, range = document.createRange();
    const visual = [];
    let offset = 0;
    for (const [index, text] of chars.entries()) {
      range.setStart(textNode, offset);
      offset += text.length;
      range.setEnd(textNode, offset);
      const rect = range.getBoundingClientRect();
      visual.push({text, index, left:rect.left, right:rect.right});
    }
    visual.sort((a, b) => a.left - b.left);
    const first = visual[0].left, last = visual.at(-1).right;
    const factor = last > first ? ctx.measureText(line).width / (last - first) : 1;
    // Neighboring range bounds can overlap by a device pixel. Use the next
    // caret as the advance, so the highlight ends exactly where the ink does.
    for (let i = 0; i < visual.length; i++) {
      const glyph = visual[i];
      glyph.width = ((visual[i + 1]?.left ?? last) - glyph.left) * factor;
      glyph.left = (glyph.left - first) * factor;
    }
    return visual;
  }
  // Supply the same top-origin coordinate system the canvas is using, then
  // express the baseline in PDF points (bottom origin). Discard clipped glyphs
  // before encoding: clipping paint alone still leaves hidden text searchable.
  function recorder(ctx, object, page, pageIndex, rasterWidth, rasterHeight) {
    const [[x, y], [w, h]] = object.frame;
    const sx = rasterWidth / w, sy = rasterHeight / h, pageTop = pageIndex * H;
    let mask;
    if (object.rotationMask) {
      mask = new Path2D();
      for (const [i, [px, py]] of object.rotationMask.entries()) {
        if (i) mask.lineTo(px, py); else mask.moveTo(px, py);
      }
      mask.closePath();
    }
    return (line, left, top, size, clip, cellWidth) => {
      if (!line || !size || top + size <= clip[0][1] || top >= clip[0][1] + clip[1][1]) return;
      const t = ctx.getTransform(), a=t.a/sx, b=t.b/sy, c=t.c/sx, d=t.d/sy;
      const tx=x+t.e/sx, ty=y+t.f/sy;
      const m = ctx.measureText("Mg"), baseline = top - (m.alphabeticBaseline ?? -0.82 * size);
      let font, codes = "", start = 0;
      const visible = [];
      function flush() {
        if (!codes) return;
        const name = lib.PDFName.of("GridnoteText" + fonts.indexOf(font));
        page.node.setFontDictionary(name, font.ref);
        // Readers that honor ActualText can copy mixed-direction phrases in
        // logical order. Only describe the glyphs surviving this object's clips.
        const reordered = visible.some((glyph, i) => i && glyph.index < visible[i - 1].index);
        if (reordered) {
          const logical = visible.slice().sort((l, r) => l.index - r.index).map(g => g.text).join("");
          page.pushOperators(lib.PDFOperator.of("BDC", [lib.PDFName.of("Span"),
            context.obj({ActualText:lib.PDFHexString.fromText(logical)})]));
        }
        page.pushOperators(lib.pushGraphicsState(), lib.beginText(), lib.setFontAndSize(name, size),
          lib.setTextRenderingMode(lib.TextRenderingMode.Invisible),
          lib.setTextMatrix(a, -b, -c, d, a*start+c*baseline+tx, pageTop+H-(b*start+d*baseline+ty)),
          lib.showText(lib.PDFHexString.of(codes)), lib.endText(), lib.popGraphicsState());
        if (reordered) page.pushOperators(lib.endMarkedContent());
        codes = "";
        visible.length = 0;
      }
      for (const glyph of advances(ctx, line, cellWidth)) {
        const gx=left+glyph.left+glyph.width/2, gy=top+size/2;
        const px=a*gx+c*gy+tx, py=b*gx+d*gy+ty;
        if (!inside(gx, gy, clip) || !inside(px, py, object.frame) || px < 0 || px >= W ||
          py < pageTop || py >= pageTop+H || (mask && !maskContains(mask, px, py))) {
          flush();
          continue;
        }
        const width = Math.round(1000*glyph.width/size), key = width + ":" + glyph.text;
        let current = fonts.at(-1) || newFont(), id = current.widths.get(key);
        if (id == null) {
          if (current.entries.length === 65535) current = newFont();
          id = current.entries.push({text:glyph.text, width});
          current.widths.set(key,id);
        }
        if (current !== font) { flush(); font=current; }
        if (!codes) start=left+glyph.left;
        codes+=hex(id);
        visible.push(glyph);
      }
      flush();
    };
  }
  let hitContext;
  function maskContains(path, x, y) {
    hitContext ??= document.createElement("canvas").getContext("2d");
    return hitContext.isPointInPath(path, x, y);
  }
  async function embed() {
    if (!fonts.length) return;
    const bytes = new Uint8Array(await loadFont());
    const stream = (data, attributes) => context.register(context.flateStream(data, attributes));
    const descriptor = context.register(context.obj({Type:"FontDescriptor", FontName:"GlyphLessFont",
      Flags:4, FontBBox:[0,-200,1000,800], ItalicAngle:0, Ascent:800, Descent:-200, CapHeight:700,
      StemV:80, FontFile2:stream(bytes,{Length1:bytes.length})}));
    const cidInfo = {Registry:lib.PDFString.of("Adobe"), Ordering:lib.PDFString.of("Identity"), Supplement:0};
    for (const {ref,entries} of fonts) {
      const gids = new Uint8Array(2*(entries.length+1));
      entries.forEach((_, i) => { gids[2*i+3] = 1; });
      const descendant = context.register(context.obj({Type:"Font", Subtype:"CIDFontType2",
        BaseFont:"GlyphLessFont", CIDSystemInfo:cidInfo, CIDToGIDMap:stream(gids),
        FontDescriptor:descriptor, W:[1,entries.map(e => e.width)]}));
      context.assign(ref,context.obj({Type:"Font",Subtype:"Type0",BaseFont:"GlyphLessFont",
        Encoding:"Identity-H",DescendantFonts:[descendant],ToUnicode:stream(unicodeMap(entries))}));
    }
  }
  return {recorder, embed, dispose:() => metricsSpan?.remove()};
}
