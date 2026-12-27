const assert=require('node:assert/strict');
const {chromium}=require('playwright');
async function run(){
  const browser=await chromium.launch({executablePath:process.env.BROWSER_EXE||undefined,headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const base=process.env.MOBILE_TEST_URL||'http://127.0.0.1:4176';
    await page.addInitScript(()=>{localStorage.setItem('token','test');localStorage.setItem('user',JSON.stringify({id:1,username:'test',roles:['Admin'],permissions:[]}));});
    const location={tower:'Tower A',floor:'Floor 1',towerKey:'1',floorKey:'11'};
    const source={id:71,description:'Slab reinforcement',path:'Structure / Tower A / Floor 1 / Slab',boq:'Steel reinforcement',measurement:'Slab S1',location,allocated:1000,mapped:0,remaining:1000,uom:'kg',vendor:'Contractor A',workOrder:'WO-101',eligible:true,reason:'',existing:[]};
    const candidate={id:80,code:'A-100',name:'Slab reinforcement',path:'Tower A / Floor 1 / RCC',location,compatibility:'MATCH'};
    let confirmed=0;
    await page.route('**/api/**',async route=>{const path=new URL(route.request().url()).pathname;
      if(path.endsWith('/ai/catalog'))return route.fulfill({json:{sources:[source],candidates:[candidate,{...candidate,id:81,code:'A-110',location:{...location,floor:'Floor 10',floorKey:'110'}}],limits:{enabled:true,maxRows:12,maxCandidates:6,maxInputChars:18000,maxOutputTokens:1200}}});
      if(path.endsWith('/ai/suggest')){assert.deepEqual(route.request().postDataJSON().ids,[71]);return route.fulfill({json:{queue:[{workOrderItemId:71,status:'PROPOSED',activityId:80,origin:'AI',reason:'Matching tower, floor and reinforcement scope'}],rows:[{source,choices:[candidate],activityId:80,reason:'Matching tower, floor and reinforcement scope'}],model:'configured-model',tokens:322,inputChars:1020,trace:[{at:new Date().toISOString(),stage:'RESPONSE',message:'322 tokens consumed'}]}});}
      if(path.endsWith('/ai/confirm')){const {rows}=route.request().postDataJSON();assert.equal(rows.length,1);assert.equal(rows[0].activityId,80);assert.equal(rows[0].quantity,800);assert.equal(rows[0].expectedRemaining,1000);confirmed++;return route.fulfill({json:{created:1,ids:[1]}});}
      return route.fulfill({json:[]});});
    await page.goto(base+'/dashboard/projects/7/planning?view=mapper');
    await page.getByRole('button',{name:'Map using AI',exact:true}).click();
    await page.getByRole('checkbox',{name:'Select measurement 71'}).check();
    await page.getByRole('button',{name:'Suggest links'}).click();
    await page.getByText('Matching tower, floor and reinforcement scope').waitFor();
    await page.getByRole('log',{name:'AI execution log'}).getByText('322 tokens consumed').waitFor();
    assert.equal(await page.getByRole('button',{name:'Confirm links'}).isDisabled(),true);
    await page.getByRole('button',{name:'Close review'}).click();
    await page.getByRole('button',{name:'Recommendations'}).first().click();
    await page.getByRole('button',{name:'Review & link'}).click();
    await page.getByLabel('Link quantity for 71').fill('800');
    await page.getByLabel('Review reason for 71').fill('Verified slab reinforcement on drawing S1');
    await page.getByRole('checkbox',{name:'Approve measurement 71'}).check();
    if(process.env.WO_AI_SCREENSHOT)await page.screenshot({path:process.env.WO_AI_SCREENSHOT});
    page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Confirm links'}).click();
    await page.getByText('1 links saved.').waitFor();assert.equal(confirmed,1);assert.deepEqual(errors,[]);
    console.log('AI WO mapping review and confirmation workflow passed.');
  }finally{await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
