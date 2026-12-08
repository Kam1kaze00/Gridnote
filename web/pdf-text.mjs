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
const rtlScript = /[\p{Script=Hebrew}\p{Script=Arabic}]/u;

// An embedded left-to-right expression can occupy one contiguous interval within
// a right-to-left line. Respect the shaping engine at ambiguous run boundaries.
function rightToLeftRuns(visible) {
  const glyphs = visible.slice().sort((a, b) => a.index - b.index);
  if (!rtlScript.test(glyphs[0].text)) return null;
  const runs = [];
  let hasIsland = false;
  for (let i = 0; i < glyphs.length;) {
    const first = glyphs[i];
    let end = i + 1;
    if (!rtlScript.test(first.text) && first.text.trim()) {
      while (end < glyphs.length && !rtlScript.test(glyphs[end].text)) end++;
      while (end > i + 1 && !glyphs[end - 1].text.trim()) end--;
    }
    const parts = glyphs.slice(i, end);
    if (parts.some((g, j) => j && (g.index !== parts[j - 1].index + 1 ||
        Math.abs(g.left - parts[j - 1].left - parts[j - 1].width) > 0.1))) return null;
    const width = parts.reduce((sum, g) => sum + g.width, 0);
    const previous = runs.at(-1);
    if (previous && Math.abs(previous.left - first.left - width) > 0.1) return null;
    const island = parts.length > 1;
    hasIsland ||= island;
    runs.push({text:parts.map(g => g.text).join(""), left:first.left, width, island});
    i = end;
  }
  return hasIsland ? runs : null;
}

export function pdfTextLayer(lib, doc) {
  const {context} = doc, fonts = [];
  let metricsSpan, activeFont, boundaryRef;
  function newFont() {
    const entry = {ref:context.nextRef(), widths:new Map(), entries:[]};
    fonts.push(entry);
    return entry;
  }
  function glyphCode(text, width) {
    let font = activeFont;
    const key = width + ":" + text;
    let id = font?.widths.get(key);
    if (id === undefined) {
      if (!font || font.entries.length === 65535) {
        activeFont = font = newFont();
      }
      id = font.entries.push({text, width});
      font.widths.set(key, id);
    }
    return {font, id};
  }
  function writeLogicalLine(page, visible, left, baseline, size, {a,b,c,d,tx,ty,pageTop}) {
    const runs = rightToLeftRuns(visible);
    if (runs) {
      const x = left + runs[0].left + runs[0].width;
      page.pushOperators(lib.pushGraphicsState(), lib.beginText(),
        lib.setTextRenderingMode(lib.TextRenderingMode.Invisible),
        lib.setTextMatrix(a, -b, -c, d, a*x+c*baseline+tx, pageTop+H-(b*x+d*baseline+ty)));
      for (const run of runs) {
        const {font, id} = glyphCode(run.text, Math.round(1000 * run.width / size));
        const name = lib.PDFName.of("GridnoteText" + fonts.indexOf(font));
        page.node.setFontDictionary(name, font.ref);
        page.pushOperators(lib.setFontAndSize(name, size), lib.setCharacterSqueeze(-100),
          lib.PDFOperator.of("BDC", [lib.PDFName.of("Span"),
            context.obj({ActualText:lib.PDFHexString.fromText(run.text)})]),
          lib.showText(lib.PDFHexString.of(hex(id))), lib.endMarkedContent());
        if (run.island) {
          // A zero-advance boundary separates the expression from the next
          // Hebrew word when a reader rounds a drag endpoint to a caret.
          const boundary = lib.PDFName.of("GridnoteBoundary");
          boundaryRef ??= context.nextRef();
          page.node.setFontDictionary(boundary, boundaryRef);
          page.pushOperators(lib.PDFOperator.of("BDC", [lib.PDFName.of("Span"),
            context.obj({ActualText:lib.PDFString.of("")})]), lib.setFontAndSize(boundary, size),
            lib.showText(lib.PDFHexString.of("200b")), lib.endMarkedContent());
        }
      }
      page.pushOperators(lib.endText(), lib.popGraphicsState());
      return;
    }
    const chars = visible.slice().sort((u, v) => u.index - v.index).flatMap(glyph =>
      Array.from(glyph.text, (text, index) => ({text, x:glyph.left, width:index ? 0 : glyph.width})));
    // A separator can have two visual carets at a directional boundary.
    // Give it its measured forward advance into the following character.
    for (let i = chars.length - 2; i >= 0; i--) {
      if (/^\p{Mark}$/u.test(chars[i].text)) {
        // Nonspacing marks paint with the base. PDF readers ignore a nominal
        // advance on the mark, so the base must move the text cursor instead.
        chars[i].x = chars[i+1].x;
      } else if (chars[i].text === " ") {
        chars[i].x = chars[i+1].x - Math.max(chars[i].width, size / 4);
      }
    }
    const x = left + chars[0].x;
    page.pushOperators(lib.pushGraphicsState(), lib.beginText(),
      lib.setTextRenderingMode(lib.TextRenderingMode.Invisible),
      lib.setTextMatrix(a, -b, -c, d, a*x+c*baseline+tx, pageTop+H-(b*x+d*baseline+ty)));
    let currentFont;
    for (const [i, char] of chars.entries()) {
      const next = chars[i+1];
      const advance = (next ? next.x - char.x : char.width) / size;
      const {font, id} = glyphCode(char.text, Math.round(1000*advance));
      if (font !== currentFont) {
        const name = lib.PDFName.of("GridnoteText" + fonts.indexOf(font));
        page.node.setFontDictionary(name, font.ref);
        page.pushOperators(lib.setFontAndSize(name, size));
        currentFont = font;
      }
      // Start a text item at each scalar so the reader can keep logical order
      // without running its paragraph reordering over the whole exercise again.
      page.pushOperators(lib.setCharacterSqueeze(100), lib.PDFOperator.of("BDC", [lib.PDFName.of("Span"),
        context.obj({ActualText:lib.PDFHexString.fromText(char.text)})]),
        lib.showText(lib.PDFHexString.of(hex(id))), lib.endMarkedContent());
    }
    page.pushOperators(lib.endText(), lib.popGraphicsState());
  }
  // Browser ranges provide shaped glyph positions, including kerning, ligatures,
  // emoji clusters and mixed-direction runs. Only PDF export measures this DOM.
  function advances(ctx, line, cellWidth) {
    const chars = segmenter ? Array.from(segmenter.segment(line), s => s.segment) : Array.from(line);
    if (cellWidth) {
      let x = 0;
      return chars.map((text, index) => {
        const width = Array.from(text).length * cellWidth, left = x;
        x += width;
        return {text, index, left, width};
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
      // At a bidi boundary WebKit can return an extra zero-width caret at the
      // opposite end of the run. Only painted fragments contribute to the advance.
      const fragments = Array.from(range.getClientRects()).filter(rect => rect.width > 0);
      const left = fragments.length ? Math.min(...fragments.map(rect => rect.left)) : range.getBoundingClientRect().left;
      const right = fragments.length ? Math.max(...fragments.map(rect => rect.right)) : left;
      visual.push({text, index, left, right});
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
      // Keep Hebrew and Arabic lines in source order even when they contain no
      // numbers. Mixing encodings on one page can reverse neighboring lines in Preview.
      const logicalRuns = rtlScript.test(line);
      function flush() {
        if (!visible.length) return;
        if (logicalRuns) {
          writeLogicalLine(page, visible, left, baseline, size, {a,b,c,d,tx,ty,pageTop});
          visible.length = 0;
          return;
        }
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
          if (!logicalRuns) flush();
          continue;
        }
        if (!logicalRuns) {
          const {font: current, id} = glyphCode(glyph.text, Math.round(1000 * glyph.width / size));
          if (current !== font) { flush(); font = current; }
          if (!codes) start = left + glyph.left;
          codes += hex(id);
        }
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
    if (boundaryRef) {
      const descendant = context.register(context.obj({Type:"Font", Subtype:"CIDFontType2",
        BaseFont:"GlyphLessFont", CIDSystemInfo:cidInfo, CIDToGIDMap:lib.PDFName.of("Identity"),
        FontDescriptor:descriptor, DW:0}));
      context.assign(boundaryRef, context.obj({Type:"Font", Subtype:"Type0", BaseFont:"GlyphLessFont",
        Encoding:"Identity-H", DescendantFonts:[descendant], ToUnicode:stream(unicodeMap([]))}));
    }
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
