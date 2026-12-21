async (page) => {
  const f=__FIXTURE__;
  const checks=[];
  const assert=(ok,name)=>{if(!ok)throw Error(name);checks.push(name);};
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.setViewportSize({width:1440,height:1000});
  await page.goto((f.docs || 'http://127.0.0.1:8775')+'/technical-design/contracts/swagger-ui/index.html');
  await page.locator('.opblock').first().waitFor();
  const contract = JSON.parse(await page.locator('#openapi-spec').textContent());
  const operationIds = paths => Object.values(paths).flatMap(path =>
    Object.values(path).filter(operation => operation?.operationId).map(operation => operation.operationId)).sort();
  const expected = operationIds(contract.paths);
  const loaded = operationIds(await page.evaluate(() => window.ui.specSelectors.paths().toJS()));
  assert(JSON.stringify(loaded)===JSON.stringify(expected), `Swagger loads all ${expected.length} operations from the embedded contract`);
  const filter = page.locator('.operation-filter-input');
  await filter.fill('Attendance');
  const operation=page.locator('#operations-Attendance-getAttendanceOccurrence');
  await operation.locator('.opblock-summary-control').click();
  await operation.locator('.opblock-body').waitFor();
  assert((await operation.innerText()).includes('attendanceId'),'Swagger attendance UUID parameter rendered');
  const create=page.locator('#operations-Attendance-createAttendanceOccurrence');
  await create.locator('.opblock-summary-control').click();
  await create.locator('.opblock-body').waitFor();
  await create.getByRole('tab',{name:'Schema',exact:true}).first().click();
  const requestSchema = create.locator('.canonical').first();
  await requestSchema.getByText('Schema canônico · readOnly/writeOnly preservados',{exact:true}).waitFor();
  await requestSchema.locator('summary').filter({hasText:'Referência '}).first().click();
  await requestSchema.getByText('properties { }',{exact:true}).click();
  await requestSchema.getByText('studentId { }',{exact:true}).waitFor();
  assert(await requestSchema.getByText('present { }',{exact:true}).isVisible(),'Swagger individual attendance request schema rendered');
  const resources=await page.evaluate(()=>performance.getEntriesByType('resource').filter(x=>/swagger-ui\.(css)|swagger-ui-bundle\.js/.test(x.name)).map(x=>({url:x.name,status:x.responseStatus})));
  assert(resources.length===2 && resources.every(x=>x.status===200 && x.url.startsWith(new URL(f.docs || 'http://127.0.0.1:8775').origin)),'Swagger CSS and JS served locally with 200');
  await page.setViewportSize({width:390,height:900});
  for (const [tag, operationId, term] of [
    ['Authentication', 'discoverContextOptions', 'Eligible active contexts; an empty array is valid'],
    ['Authentication', 'startAssistedFirstAccessAttempt', 'Private attempt proof and public handover reference'],
    ['Events', 'listEvents', 'Contextual events'],
  ]) {
    await filter.fill(tag);
    const block = page.locator(`#operations-${tag}-${operationId}`);
    await block.locator('.opblock-summary-control').click();
    await block.locator('.opblock-body').waitFor();
    const response = block.getByText(term,{exact:true});
    await response.waitFor();
    assert(await response.isVisible(), `${operationId} displays its contract response on mobile`);
  }
  assert(await page.locator('.errors-wrapper:not(.hide)').count()===0,'Swagger shows no contract rendering error');
  assert(errors.length===0,'Swagger has no pageerror');
  await page.screenshot({path:f.output+'/swagger-current-1440.png',fullPage:true});
  return {checks,limits:'Navigation and contract schemas only; no Try it out, no certification of every endpoint. A missing favicon is not an application error.'};
}
