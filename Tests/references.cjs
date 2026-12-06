const assert = require("node:assert/strict");
const {resolve} = require("node:path");
const {readFileSync} = require("node:fs");
const engines = require("playwright");
(async()=>{
  const engine=process.env.ENGINE||"chromium", browser=await engines[engine].launch(engine==="chromium"&&process.env.BROWSER_BIN?{executablePath:process.env.BROWSER_BIN}:{});
  try{
    const p=await browser.newPage({viewport:{width:1024,height:768},hasTouch:true});
    const errors=[];p.on("pageerror",e=>errors.push(e.message));
    await p.goto(process.env.GRIDNOTE_URL);await p.click("#new");
    const file=resolve(__dirname,"fixtures/exercise.png");
    await p.locator("#imagefile").setInputFiles(file);
    const corner=p.locator("#selection-corner"), handle=p.locator("#rotation-handle");
    await corner.click();await p.getByRole("button",{name:"Keep as reference",exact:true}).click();
    const panel=p.locator("#reference-panel"), rows=panel.locator(".ref-rows button"),ref=panel.locator(".ref-view canvas"),rb=k=>panel.locator('[data-r="'+k+'"]');
    await rows.first().waitFor();await p.waitForFunction(()=>document.querySelector(".ref-view canvas").width>5);
    const pixels=()=>ref.evaluate(c=>c.toDataURL());const original=await pixels();
    await rb("clip").click();await panel.getByLabel("Keep clipping this photo").check();
    for(const x of [.1,.4]){
      const r=await ref.boundingBox();await p.mouse.move(r.x+x*r.width,r.y+r.height*.1);await p.mouse.down();await p.mouse.move(r.x+(x+.3)*r.width,r.y+r.height*.75,{steps:8});await p.mouse.up();
    }
    await rows.nth(2).waitFor();await rb("clip").click();assert.equal(await rows.nth(2).getAttribute("aria-pressed"),"true");assert.notEqual(await pixels(),original);
    await rb("up").click();assert.equal(await rows.nth(1).textContent(),"Clip 2");
    await rb("turn").click();await rb("insert").click();
    await panel.locator("input[type=file]").setInputFiles([{name:"Another.png",mimeType:"image/png",buffer:readFileSync(file)}]);await rows.nth(3).waitFor();
    await rb("hide").click();
    await handle.click();await p.getByRole("spinbutton",{name:"Angle in degrees"}).fill("35");await p.getByRole("button",{name:"Done",exact:true}).click();
    await corner.click();assert.equal(await p.locator("#popover").getByRole("button",{name:"Rotate",exact:true}).count(),0);
    await p.getByRole("button",{name:"Remove paper background",exact:true}).click();await corner.click();await p.getByRole("button",{name:"Restore paper background",exact:true}).click();
    await corner.click();await p.getByRole("button",{name:"Layer order"}).click();
    const down=p.getByRole("button",{name:"Move Photo backward"}).first();await down.click();await p.keyboard.press("Escape");
    await p.click("#saved");await p.reload();await p.click("#continue");await p.click("#references");
    assert.deepEqual(await rows.allTextContents(),["Page selection","Clip 2","Clip 1","Another"]);
    await rows.first().click();await p.waitForFunction(()=>document.querySelector(".ref-view canvas").width>5);assert.equal(await pixels(),original);
    await rb("remove").click();await rb("cancel").click();assert.equal(await rows.count(),4);await rb("remove").click();await rb("confirm").click();assert.deepEqual(await rows.allTextContents(),["Another"]);
    await rb("hide").click();await p.click("#preview");await p.locator("#pdfcanvas").waitFor();assert.deepEqual(errors,[]);
    console.log("PASS reference clipping, ordering, rotation, background, persistence, family deletion and PDF");
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
