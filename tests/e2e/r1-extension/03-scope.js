async (page) => {
  const f = __FIXTURE__;
  const checks = [];
  const assert = (condition,message) => { if(!condition) throw new Error(message); checks.push(message); };
  await page.goto(f.spa+'/academic-records');
  await page.getByRole('button',{name:'Trocar contexto',exact:true}).click();
  await page.waitForURL('**/login');
  assert(!(await page.locator('body').innerText()).includes(f.lesson.name), 'context change discards academic data');
  await page.locator('#email').fill(f.b.email);
  await page.locator('#password').fill(f.password);
  await page.getByRole('button',{name:'Entrar na minha escola',exact:true}).click();
  await page.waitForURL('**/users**');
  await page.goto(f.spa+'/lessons');
  await page.getByText('Nenhuma aula', {exact:false}).first().waitFor();
  assert(!(await page.locator('body').innerText()).includes(f.lesson.name), 'organization B UI does not expose organization A lesson');
  const denied = await page.request.get(f.api+'/api/v1/lessons/'+f.lesson.id,{headers:{Authorization:'Bearer '+f.b.token}});
  assert(denied.status()===404, 'cross-organization real resource access is indistinguishable from missing');
  assert(!(await denied.text()).includes(f.lesson.name), 'cross-organization refusal does not leak lesson name');
  return {checks};
}
