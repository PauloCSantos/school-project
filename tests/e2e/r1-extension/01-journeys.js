async (page) => {
  const f = __FIXTURE__;
  const checks = [];
  const assert = (condition, message) => { if (!condition) throw new Error(message); checks.push(message); };
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(f.spa + '/register');
  await page.locator('#cnpj').fill(f.uiCnpj);
  await page.locator('#email').fill(f.uiEmail);
  await page.locator('#password').fill(f.password);
  await page.locator('#confirmPassword').fill(f.password);
  const registered = page.waitForResponse(r => r.url().endsWith('/registerTenant') && r.request().method() === 'POST');
  await page.getByRole('button', {name: 'Criar instituição', exact: true}).click();
  const reg = await registered;
  assert(reg.status() === 201, 'FEAT-001 UI onboarding returns 201');
  const registration = await reg.json();
  assert(Boolean(registration.masterId) && !registration.accessToken, 'FEAT-001 onboarding creates organization without session');
  await page.goto(f.spa + '/login');
  await page.locator('#email').fill(f.a.email);
  await page.locator('#password').fill(f.password);
  await page.getByRole('button', {name:'Entrar na minha escola', exact:true}).click();
  await page.waitForURL('**/users**');
  assert((await page.locator('body').innerText()).includes(f.a.organizationId), 'FEAT-002 login establishes real organization context');
  const routes = [
    ['/users', 'Professor Sintetico', 'FEAT-003 people display authorized names'],
    ['/academic-structure', f.subject.name, 'FEAT-004 subject and curriculum UI'],
    ['/lessons', f.lesson.name, 'FEAT-005 lesson UI with canonical relations'],
    ['/schedules', 'Aluno Sintetico', 'FEAT-006 schedule displays student name'],
    ['/academic-records', f.evaluation.type, 'FEAT-007 evaluations and grade UI'],
    ['/eventos', f.event.name, 'FEAT-009 institutional event UI']
  ];
  for (const [route, text, title] of routes) {
    await page.goto(f.spa + route);
    await page.getByText(text, {exact:false}).first().waitFor();
    assert((await page.locator('body').innerText()).includes(text), title);
  }
  await page.goto(f.spa + '/consulta-academica');
  await page.locator('#academic-from').fill(f.occurredOn);
  await page.locator('#academic-to').fill(f.occurredOn);
  await page.getByRole('button', {name:'Consultar meu recorte', exact:true}).click();
  await page.getByRole('cell').filter({hasText:f.lesson.name}).first().waitFor();
  assert((await page.locator('tbody').innerText()).includes('8 / 10'), 'FEAT-008 query combines canonical lesson, evaluation and grade');
  assert(errors.length === 0, 'representative journeys have no pageerror');
  return {checks};
}
