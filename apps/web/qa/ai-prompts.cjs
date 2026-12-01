/* AI search typed placeholder + info tooltip QA. QA_BASE=http://127.0.0.1:4380 PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/ai-prompts.cjs */
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright-core');
const assert=require('node:assert/strict');
const base=process.env.QA_BASE||'http://127.0.0.1:4380';
const exe=process.env.CHROME_PATH;
(async()=>{const b=await chromium.launch({executablePath:exe});
for(const [w,rm] of [[390,'no-preference'],[1280,'no-preference'],[390,'reduce']]){
const p=await b.newPage({viewport:{width:w,height:800},reducedMotion:rm});
await p.goto(base+'/',{timeout:90000,waitUntil:'networkidle'});
const panel=p.locator('[data-ai-search-panel]');
for(let i=0;i<10&&(await panel.getAttribute('data-ai-search-panel'))!=='open';i++){await p.locator('button[aria-label="AI search"]').first().click();await p.waitForTimeout(700);}
assert.equal(await panel.getAttribute('data-ai-search-panel'),'open');
const ta=p.locator('textarea').first();const t=()=>ta.getAttribute('placeholder');
const seen=new Set();for(let i=0;i<8;i++){seen.add(await t());await p.waitForTimeout(250);}
assert.equal(await ta.inputValue(),'');
if(rm==='reduce')assert.equal(seen.size,1);else assert.ok(seen.size>2,'animates '+[...seen]);
const tip=p.locator('button[aria-label="What to include"]');await tip.hover();await p.waitForTimeout(500);
assert.ok(await p.locator('[role=tooltip]').first().isVisible(),'tooltip');
await ta.click();await p.waitForTimeout(300);const d=await t();await p.waitForTimeout(700);const e=await t();
if(rm!=='reduce')assert.equal(d,e,'stops on click');
await ta.fill('x');assert.equal(await ta.inputValue(),'x');
console.log('PASS',w,rm,[...seen].length);await p.close()}
await b.close()})().catch(e=>{console.log('FAIL',e.message);process.exit(1)})
