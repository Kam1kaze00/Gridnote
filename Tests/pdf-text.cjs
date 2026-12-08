const assert = require("node:assert/strict");
const {readFile, writeFile} = require("node:fs/promises");
const engines = require("playwright");

(async () => {
  const engine = process.env.ENGINE || "chromium";
  const browser = await engines[engine].launch(engine === "chromium" && process.env.BROWSER_BIN
    ? {executablePath:process.env.BROWSER_BIN} : {});
  try {
    const page = await browser.newPage({viewport:{width:820,height:960}, hasTouch:true});
    await page.goto(process.env.GRIDNOTE_URL);
    const fixture = await page.evaluate(async () => {
      const {blank, H, inks} = await import("./engine.mjs");
      const {turned} = await import("./rotation.mjs");
      const note = (value,x,y,w,h,size=15,extra={}) => ({
        id:crypto.randomUUID(),frame:[[x,y],[w,h]],content:{text:{_0:value,_1:inks[0],_2:size}},...extra
      });
      const book = blank();
      book.objects = [
        note("Ohm’s law: V = IR",42,44,400,26,18,{textTraits:7}),
        note("Resistivity Ω · ΔT · 温度 😀",42,88,400,24),
        note("שלום עולם",44,135,390,27),
        note("قوة 20 نيوتن",44,166,390,27),
        note("One line wraps into several lines on this sheet",54,218,170,100,16,{alignment:"Center"}),
        note("",50,336,350,80,16,{table:{rows:2,columns:2,header:true,
          cells:["Quantity","Measured value","Current","20 mA"],formats:{"1:1":{alignment:"Right",size:14,color:inks[2],traits:1}}}}),
        note("if (x > 0) {\n    return x + 1;\n}",50,452,365,95,15,{codeStyle:true}),
        note("Visible row\nMASKED_CONTENT",50,575,230,20,15,{layoutFrame:[[50,575],[230,70]]}),
        note("First sheet\nSecond sheet",60,H-22,240,56),
        turned(note("Rotated label",180,H+115,184,28),30),
      ];
      return book;
    });
    await page.setInputFiles("#file",{name:"Physics.gridnote",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(fixture))});
    await page.waitForFunction(() => document.getElementById("name").textContent === "Physics");
    const download = page.waitForEvent("download");
    await page.click("#export");
    const file = await download, bytes = await readFile(await file.path());
    assert.equal(file.suggestedFilename(),"Physics.pdf");
    const extracted = await page.evaluate(async bytes => {
      const {readPDF} = await import("./render.mjs");
      const doc = await readPDF(Uint8Array.from(bytes)), pages=[];
      for (let n=1; n<=doc.numPages; n++) {
        const items=(await (await doc.getPage(n)).getTextContent()).items.filter(i => i.str);
        pages.push(items.map(({str,transform,width,hasEOL}) => ({str,transform,width,hasEOL})));
      }
      await doc.destroy();
      return pages;
    }, Array.from(bytes));
    assert.equal(extracted.length,2);
    const [first,second] = extracted.map(items => items.map((item, i) => {
      const next = items[i + 1];
      const newLine = next && Math.abs(next.transform[5] - item.transform[5]) > 0.5;
      return item.str + (item.hasEOL || newLine ? " " : "");
    }).join("").replace(/\s+/g, " "));
    for (const text of ["Ohm’s law: V = IR","Resistivity Ω · ΔT · 温度 😀","שלום עולם","قوة 20 نيوتن",
      "One line wraps into several lines on this sheet","Quantity","Measured value","Current","20 mA",
      "if (x > 0) {","return x + 1;","Visible row","First sheet"]) assert(first.includes(text),text + " missing from " + first);
    assert(!first.includes("MASKED_CONTENT") && !first.includes("Second sheet"));
    assert(second.includes("Second sheet") && second.includes("Rotated label") && !second.includes("First sheet"));
    const title = extracted[0].find(i=>i.str.startsWith("Ohm"));
    assert(Math.abs(title.transform[4]-42)<0.2 && title.width>80);
    const turn = extracted[1].find(i=>i.str.includes("Rotated label")).transform;
    assert(Math.abs(Math.atan2(-turn[1],turn[0])*180/Math.PI - 30)<0.2);
    if (process.env.GRIDNOTE_PDF_ARTIFACT) await writeFile(process.env.GRIDNOTE_PDF_ARTIFACT,bytes);
    if (process.env.GRIDNOTE_TEXT_FIXTURE) await writeFile(process.env.GRIDNOTE_TEXT_FIXTURE,JSON.stringify(fixture));
    console.log("PASS",engine,"exported notes, Unicode, table cells, code, line wrapping, clipping, rotation and A4 page ownership");
  } finally { await browser.close(); }
})().catch(e => {console.error(e);process.exitCode=1;});
