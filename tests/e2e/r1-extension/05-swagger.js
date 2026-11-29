async (page) => {
  const f=__FIXTURE__;
  const checks=[];
  const assert=(ok,name)=>{if(!ok)throw Error(name);checks.push(name);};
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.setViewportSize({width:1440,height:1000});
  await page.goto((f.docs || 'http://127.0.0.1:8775')+'/technical-design/contracts/swagger-ui/index.html');
  await page.locator('.opblock').first().waitFor();
  assert(await page.locator('.opblock').count()===69,'Swagger current contract exposes 69 operations');
  const operation=page.locator('#operations-Attendance-getAttendanceOccurrence');
  await operation.locator('.opblock-summary').click();
  assert((await operation.innerText()).includes('attendanceId'),'Swagger attendance UUID parameter rendered');
  const create=page.locator('#operations-Attendance-createAttendanceOccurrence');
  await create.locator('.opblock-summary').click();
  assert((await create.innerText()).includes('studentId') && (await create.innerText()).includes('present'),'Swagger individual attendance request schema rendered');
  const resources=await page.evaluate(()=>performance.getEntriesByType('resource').filter(x=>/swagger-ui\.(css)|swagger-ui-bundle\.js/.test(x.name)).map(x=>({url:x.name,status:x.responseStatus})));
  assert(resources.length===2 && resources.every(x=>x.status===200 && x.url.startsWith(new URL(f.docs || 'http://127.0.0.1:8775').origin)),'Swagger CSS and JS served locally with 200');
  assert(await page.locator('.errors-wrapper:not(.hide)').count()===0,'Swagger shows no contract rendering error');
  assert(errors.length===0,'Swagger has no pageerror');
  await page.screenshot({path:f.output+'/swagger-current-1440.png',fullPage:true});
  return {checks,limits:'Navigation and contract schemas only; no Try it out, no certification of every endpoint. A missing favicon is not an application error.'};
}
