// Shared by browser, iPad and native Mac PDF export. All coordinates are PDF points.
globalThis.GridnotePDFEncoding = function(lib, doc, loadFont) {
  const hex = n => n.toString(16).padStart(4, "0");
  const unicodeHex = s => Array.from({length:s.length}, (_, i) => hex(s.charCodeAt(i))).join("");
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
  const rtlScript = /[\p{Script=Hebrew}\p{Script=Arabic}]/u;

  // An embedded left-to-right expression can occupy one contiguous interval within
  // a right-to-left line. Respect the shaping engine at ambiguous run boundaries.
  function rightToLeftRuns(visible, wordSpace) {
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
    if (!hasIsland) return null;
    // Browser caret bounds can overlap the neighboring glyph. Recover the
    // font's actual space advance while keeping the expression at its printed x.
    if (wordSpace > 0) {
      for (let i = 1; i < runs.length; i++) {
        if (runs[i].text !== " ") continue;
        const delta = Math.min(runs[i-1].width / 2, Math.max(0, wordSpace - runs[i].width));
        runs[i-1].width -= delta;
        runs[i].width += delta;
      }
    }
    return runs;
  }

  const {context} = doc, fonts = [];
  let activeFont, boundaryRef;
  const readingOrder = new Map();
  // Give readers the order of the printed lines explicitly. Geometry alone
  // is ambiguous when several consecutive lines start with right-to-left ink.
  function beginLine(page) {
    let lines = readingOrder.get(page);
    if (!lines) { lines = []; readingOrder.set(page, lines); }
    const id = lines.length;
    lines.push(context.nextRef());
    page.pushOperators(lib.PDFOperator.of("BDC", [lib.PDFName.of("P"), context.obj({MCID:id})]));
  }
  function finishReadingOrder() {
    if (!readingOrder.size) return;
    const root = context.nextRef(), document = context.nextRef(), kids = [], parents = [];
    for (const [page, lines] of readingOrder) {
      const key = parents.length / 2;
      page.node.set(lib.PDFName.of("StructParents"), lib.PDFNumber.of(key));
      parents.push(key, lines);
      lines.forEach((ref, id) => {
        context.assign(ref, context.obj({Type:"StructElem", S:"P", P:document, Pg:page.ref, K:id}));
        kids.push(ref);
      });
    }
    context.assign(document, context.obj({Type:"StructElem", S:"Document", P:root, K:kids}));
    context.assign(root, context.obj({Type:"StructTreeRoot", K:[document],
      ParentTree:context.register(context.obj({Nums:parents})), ParentTreeNextKey:parents.length/2}));
    doc.catalog.set(lib.PDFName.of("StructTreeRoot"), root);
    doc.catalog.set(lib.PDFName.of("MarkInfo"), context.obj({Marked:true}));
  }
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
  function writeLogicalLine(page, visible, left, baseline, size, {a,b,c,d,tx,ty,pageTop,continuation,wordSpace}) {
    beginLine(page);
    const H = page.getHeight();
    const runs = rightToLeftRuns(visible, wordSpace);
    if (runs) {
      const x = left + runs[0].left + runs[0].width;
      page.pushOperators(lib.pushGraphicsState(), lib.beginText(),
        lib.setTextRenderingMode(lib.TextRenderingMode.Invisible),
        // A leftward advance also reverses the reader's ascent. Reflect the
        // vertical axis about the center of the font's ascent/descent box.
        lib.setTextMatrix(a, -b, c, -d, a*x+c*(baseline-0.6*size)+tx,
          pageTop+H-(b*x+d*(baseline-0.6*size)+ty)));
      let currentFont;
      for (const run of runs) {
        const {font, id} = glyphCode(run.text, Math.round(1000 * run.width / size));
        const name = lib.PDFName.of("GridnoteText" + fonts.indexOf(font));
        if (currentFont !== font) {
          page.node.setFontDictionary(name, font.ref);
          page.pushOperators(lib.setFontAndSize(name, size));
          currentFont = font;
        }
        page.pushOperators(lib.setCharacterSqueeze(-100),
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
            lib.showText(lib.PDFHexString.of("200b")), lib.setFontAndSize(name, size), lib.endMarkedContent());
        }
      }
      page.pushOperators(lib.endText(), lib.popGraphicsState(), lib.endMarkedContent());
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
    const anchorStart = continuation && rtlScript.test(chars[0].text);
    let currentFont;
    for (const [i, char] of chars.entries()) {
      const next = chars[i+1];
      // The mark has its own absolute caret here. Give the vowel's base its
      // measured ink width so Firefox does not infer a space inside the word.
      const beforeAnchoredMark = anchorStart && i === 0 && next && /^\p{Mark}$/u.test(next.text);
      const advance = (next && !beforeAnchoredMark ? next.x - char.x : char.width) / size;
      const {font, id} = glyphCode(char.text, Math.round(1000*advance));
      if (font !== currentFont) {
        const name = lib.PDFName.of("GridnoteText" + fonts.indexOf(font));
        page.node.setFontDictionary(name, font.ref);
        page.pushOperators(lib.setFontAndSize(name, size));
        currentFont = font;
      }
      // Anchor the first two carets to their measured positions. Readers can
      // otherwise join a right-aligned continuation to the preceding line.
      if (anchorStart && i < 2) {
        const gx = left + char.x;
        page.pushOperators(lib.setTextMatrix(a, -b, -c, d, a*gx+c*baseline+tx, pageTop+H-(b*gx+d*baseline+ty)));
      }
      // Start a text item at each scalar so the reader can keep logical order
      // without running its paragraph reordering over the whole exercise again.
      page.pushOperators(lib.setCharacterSqueeze(100), lib.PDFOperator.of("BDC", [lib.PDFName.of("Span"),
        context.obj({ActualText:lib.PDFHexString.fromText(char.text)})]),
        lib.showText(lib.PDFHexString.of(hex(id))), lib.endMarkedContent());
    }
    page.pushOperators(lib.endText(), lib.popGraphicsState(), lib.endMarkedContent());
  }
  async function embed() {
    if (!fonts.length) return;
    finishReadingOrder();
    const bytes = new Uint8Array(await loadFont());
    const stream = (data, attributes) => context.register(context.flateStream(data, attributes));
    const descriptor = context.register(context.obj({Type:"FontDescriptor", FontName:"GlyphLessFont",
      Flags:4, FontBBox:[0,-200,1000,800], ItalicAngle:0, Ascent:800, Descent:-200, CapHeight:700,
      StemV:80, FontFile2:stream(bytes,{Length1:bytes.length})}));
    const cidInfo = {Registry:lib.PDFString.of("Adobe"), Ordering:lib.PDFString.of("Identity"), Supplement:0};
    if (boundaryRef) {
      const descendant = context.register(context.obj({Type:"Font", Subtype:"CIDFontType2",
        BaseFont:"GlyphLessFont", CIDSystemInfo:cidInfo, CIDToGIDMap:stream(new Uint8Array(2*(0x200b+1))),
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
  return {glyphCode, beginLine, writeLogicalLine, embed, fontName:font => "GridnoteText" + fonts.indexOf(font)};
};
