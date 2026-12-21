async (page) => {
  const f = __FIXTURE__;
  const checks = [];
  const assert = (condition, message) => { if (!condition) throw new Error(message); checks.push(message); };
  const api = async (path) => {
    const response = await page.request.get(f.api + '/api/v1/' + path, {headers:{Authorization:'Bearer '+f.a.token}});
    assert(response.status() === 200, 'real GET '+path+' returns 200');
    return response.json();
  };
  await page.goto(f.spa + '/academic-records');
  await page.getByRole('button', {name:'Registrar presença',exact:true}).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('select[name=lessonId]').selectOption(f.lesson.id);
  await dialog.locator('select[name=studentId]').selectOption(f.people.student.profileId);
  await dialog.locator('input[name=occurredOn]').fill(f.occurredOn);
  await dialog.locator('select[name=meeting]').selectOption('monday|08:00');
  await dialog.locator('input[name=present]').uncheck();
  const created = page.waitForResponse(r => r.url().endsWith('/api/v1/attendance-occurrences') && r.request().method()==='POST');
  await dialog.getByRole('button', {name:'Salvar',exact:true}).click();
  const response = await created;
  assert(response.status()===201, 'presence individual UI creates explicit absence');
  const filters = new URLSearchParams({lessonId:f.lesson.id,studentId:f.people.student.profileId});
  const matching = (await api(`attendance-occurrences?${filters}`)).data;
  assert(matching.length===1, 'real read returns one record for the selected lesson and student');
  const [attendance] = matching;
  assert(attendance.present === false && attendance.studentId === f.people.student.profileId, 'created absence belongs to one selected student');
  assert(!('presentStudentIds' in attendance), 'individual resource does not expose collective roster');
  const otherBefore = (await api('attendance-occurrences/'+f.otherAttendance.id)).data;
  assert(otherBefore.present===true && otherBefore.version===f.otherAttendance.version, 'creating absence leaves colleague record unchanged');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  const row = page.locator('.item').filter({hasText:attendance.id});
  await row.waitFor();
  const actions = row.getByRole('button', {name:/Ações de/});
  if (await actions.count()) {
    await actions.click();
    await row.getByRole('menuitem', {name:/Corrigir|Editar/}).click();
  } else {
    await row.getByRole('button', {name:/Corrigir|Editar/}).click();
  }
  await dialog.locator('input[name=present]').check();
  assert(await dialog.locator('select[name=studentId]').isDisabled(), 'edit locks immutable student identity');
  const corrected = page.waitForResponse(r => r.url().endsWith('/api/v1/attendance-occurrences/'+attendance.id) && r.request().method()==='PATCH');
  await dialog.getByRole('button', {name:'Salvar correção',exact:true}).click();
  const edit = await corrected;
  assert(edit.status()===200, 'presence-only correction succeeds through real HTTP');
  const updated = (await api('attendance-occurrences/'+attendance.id)).data;
  assert(updated.id===attendance.id && updated.studentId===attendance.studentId && updated.present===true && updated.version===attendance.version+1, 'correction preserves identity and increments only individual version');
  const otherAfter = (await api('attendance-occurrences/'+f.otherAttendance.id)).data;
  assert(JSON.stringify(otherAfter)===JSON.stringify(otherBefore), 'correction does not mutate colleague state or version');
  await page.keyboard.press('Escape');
  await page.screenshot({path:f.output+'/attendance-corrected-1440.png',fullPage:true});
  return {checks,attendanceId:attendance.id};
}
