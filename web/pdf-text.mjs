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
export function mixedDirectionText(text) {
  return rtlScript.test(text) && /[\p{Script=Latin}\p{Number}]/u.test(text);
}

// Each run has one reading direction and occupies adjacent positions on the
// paper. A space belongs to its preceding run so copying needs no inferred
// separators or invisible direction-control characters.
function readingRuns(visible) {
  const runs = [];
  let run;
  for (const glyph of visible.slice().sort((l, r) => l.index - r.index)) {
    if (/^\s+$/u.test(glyph.text)) {
      if (run && run.text.length + glyph.text.length <= 120) {
        run.text += glyph.text;
        run.spaceWidth += glyph.width;
      }
      continue;
    }
    const rtl = rtlScript.test(glyph.text);
    const right = glyph.left + glyph.width;
    const adjacent = run && run.lastIndex + 1 === glyph.index && Math.abs(rtl ? right - run.left : glyph.left - run.right) < 0.1;
    // A ToUnicode destination must fit a PDF string in the CMap.
    if (!adjacent || run.spaceWidth || rtl !== run.rtl || run.text.length + glyph.text.length > 120) {
      run = {text:"", left:glyph.left, right, rtl, spaceWidth:0};
      runs.push(run);
    }
    run.text += glyph.text;
    run.lastIndex = glyph.index;
    run.left = Math.min(run.left, glyph.left);
    run.right = Math.max(run.right, right);
  }
  return runs;
}
export function pdfTextLayer(lib, doc, firefoxOrder = false) {
  const {context} = doc, fonts = [];
  let metricsSpan, horizontalFont, readingFont;
  function newFont(vertical = false) {
    const entry = {ref:context.nextRef(), widths:new Map(), entries:[], vertical};
    fonts.push(entry);
    return entry;
  }
  function glyphCode(text, width, vertical = false) {
    let font = vertical ? readingFont : horizontalFont;
    const key = width + ":" + text;
    let id = font?.widths.get(key);
    if (id === undefined) {
      if (!font || font.entries.length === 65535) {
        font = newFont(vertical);
        if (vertical) readingFont = font;
        else horizontalFont = font;
      }
      id = font.entries.push({text, width});
      font.widths.set(key, id);
    }
    return {font, id};
  }
  function writeReadingRuns(page, visible, left, baseline, size, matrix) {
    const {a, b, c, d, tx, ty, pageTop} = matrix;
    const name = lib.PDFName.of("Text");
    for (const run of readingRuns(visible)) {
      const x = left + run.left;
      const width = Math.round(1000 * (run.right - run.left + run.spaceWidth) / size);
      const {font, id} = glyphCode(run.text, width, true);
      // Identity-V carries a logical Unicode sequence. Turning its advance
      // onto the baseline preserves horizontal selection even on rotated text.
      const ops = [
        lib.beginText(), lib.setFontAndSize(name, size),
        lib.setTextRenderingMode(lib.TextRenderingMode.Invisible),
        lib.setTextMatrix(-c, d, -a, b, a*x+c*baseline+tx, pageTop+H-(b*x+d*baseline+ty)),
        lib.showText(lib.PDFHexString.of(hex(id))), lib.endText(),
      ];
      // A form isolates independent positions. A jump from one run to another
      // must not create a line break or an extra space in the reader.
      const form = context.formXObject(ops, {
        Resources:{Font:{Text:font.ref}}, BBox:[0, 0, W, H],
      });
      const key = page.node.newXObject("TextRun", context.register(form));
      page.pushOperators(lib.drawObject(key));
    }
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
      const logicalRuns = firefoxOrder && mixedDirectionText(line);
      function flush() {
        if (!visible.length) return;
        if (logicalRuns) {
          const logical = visible.slice().sort((l, r) => l.index - r.index).map(g => g.text).join("");
          page.pushOperators(lib.PDFOperator.of("BDC", [lib.PDFName.of("Span"),
            context.obj({ActualText:lib.PDFHexString.fromText(logical)})]));
          writeReadingRuns(page, visible, left, baseline, size, {a,b,c,d,tx,ty,pageTop});
          page.pushOperators(lib.endMarkedContent());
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
    for (const {ref,entries,vertical} of fonts) {
      const gids = new Uint8Array(2*(entries.length+1));
      entries.forEach((_, i) => { gids[2*i+3] = 1; });
      const descendant = context.register(context.obj({Type:"Font", Subtype:"CIDFontType2",
        BaseFont:"GlyphLessFont", CIDSystemInfo:cidInfo, CIDToGIDMap:stream(gids),
        FontDescriptor:descriptor, W:[1,entries.map(e => e.width)],
        ...(vertical ? {W2:[1,entries.flatMap(e => [-e.width, 0, 0])]} : {})}));
      context.assign(ref,context.obj({Type:"Font",Subtype:"Type0",BaseFont:"GlyphLessFont",
        Encoding:vertical ? "Identity-V" : "Identity-H",DescendantFonts:[descendant],ToUnicode:stream(unicodeMap(entries))}));
    }
  }
  return {recorder, embed, dispose:() => metricsSpan?.remove()};
}
