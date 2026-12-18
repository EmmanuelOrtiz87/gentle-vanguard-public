/** Browser checks for the real public navigation and purchase UI; never submits a sale. */
import {chromium} from 'playwright';
import {mkdirSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {readOnlyQA} from '../web-presence/read-only-qa.js';
const base=process.argv[2]||'http://127.0.0.1:4188/';
const out='.runtime/qa-unified-public-web';mkdirSync(out,{recursive:true});
const browser=await chromium.launch();
const results=[];
try{
 const page=await browser.newPage({reducedMotion:'reduce'});
 await readOnlyQA(page.context(),base);
 const errors:string[]=[];
 page.on('pageerror',e=>errors.push(e.message));
 for(const width of [390,1440]){
  await page.setViewportSize({width,height:1000});
  await page.goto(base);
  await page.locator('a[data-i18n="academyDemo"]').click();
  await page.waitForURL('**/academy/');
  assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'),'https://gentlevanguard.github.io/academy/');
  const links=await page.locator('a[href]').evaluateAll(els=>els.map(e=>e.getAttribute('href')!).filter(h=>!h.startsWith('#')&&!/^[a-z][a-z0-9+.-]*:/i.test(h)));
  for(const href of [...new Set(links)])assert.ok((await page.request.get(new URL(href,page.url()).href)).ok(),href);
  await page.locator('.btn-checkout').first().click();
  await page.locator('#checkout-overlay').waitFor({state:'visible'});
  assert.ok(await page.locator('#checkout-product').innerText());
  await page.locator('#checkout-cancel').click();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:`${out}/academy-${width}.png`});
  await page.locator('.academy-company[href="/"]').click();
  await page.waitForURL(base);
  await page.screenshot({path:`${out}/corporate-${width}.png`});
  results.push({width,navigation:true,relativeLinks:true,checkoutModal:true});
 }
 // A static or reduced-motion-only check cannot detect a lost tour.
 for (const width of [390,1440]) {
  const tour = await browser.newPage({viewport:{width,height:860},reducedMotion:'no-preference'});
  await readOnlyQA(tour.context(),base);
  await tour.clock.install();
  await tour.goto(base);
  await tour.evaluate(()=>document.fonts.ready);
  for (const [selector,attribute,order] of [
    ['.service-explorer','data-active',['software','automation','ai']],
    ['.operation-network','data-entry',['sales','tasks','data']],
  ] as const) {
    const zone = tour.locator(selector);
    const toggle = zone.locator('.tour-toggle');
    const state = () => zone.getAttribute(attribute);
    const tick = () => tour.clock.fastForward(5100);
    const ready = () => tour.waitForFunction(s =>
      document.querySelector(s+' .tour-toggle circle')?.getAnimations().some(a => a.playState === 'running'),
      selector, {timeout:4000});
    const show = async () => {
      await zone.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
      await ready();
    };
    assert.equal(await state(), order[0]);
    await show();
    const height = await zone.evaluate(el=>el.clientHeight);
    await tour.clock.fastForward(3800);
    assert.equal(await state(), order[0], 'The first item gets its own five seconds');
    await tour.clock.fastForward(1300);
    assert.equal(await state(), order[1]);
    await toggle.evaluate(el=>(el as HTMLButtonElement).click());
    await tick();
    assert.equal(await state(), order[1], 'Local pause');
    await toggle.evaluate(el=>(el as HTMLButtonElement).click());
    await ready();
    await tick();
    assert.equal(await state(), order[2]);
    assert.equal(await zone.evaluate(el=>el.clientHeight),height,'No layout jump');
    await tick();
    assert.equal(await state(), order[0], 'Tour wraps around');
    await tour.evaluate(()=>scrollTo({top:0,behavior:'instant'}));
    await tour.waitForFunction(s=>document.querySelector(s+' .tour-toggle circle')?.getAnimations().length===0,selector,{timeout:4000});
    await tick();
    assert.equal(await state(),order[0],'No change off screen');
    await show();
    await tour.emulateMedia({reducedMotion:'reduce'});
    await toggle.waitFor({state:'hidden',timeout:3000});
    await tick();
    assert.equal(await state(),order[0],'Reduced motion');
    await tour.emulateMedia({reducedMotion:'no-preference'});
    await ready();
    const control = zone.locator('.service-tab,.op-input').first();
    await control.press('ArrowRight');
    await tick();
    assert.equal(await state(),order[1],'Keep the keyboard selection');
    assert.equal(await zone.locator('.service-tab[aria-selected=true],.op-input[aria-pressed=true]').count(),1);
  }
  await tour.close();
 }
 assert.deepEqual(errors,[]);
 await page.goto(base+'#sec-cursos');await page.waitForURL('**/academy/#sec-cursos');
 writeFileSync(`${out}/report.json`,JSON.stringify({base,results,automaticTours:true,legacyAnchorRedirect:true,errors,paymentSubmitted:false},null,2));
 console.log('PASS automatic service and process tours, corporate ↔ Academy, relative assets/downloads, checkout open/cancel, mobile reflow and legacy links; no payment submitted.');
}finally{await browser.close();}
