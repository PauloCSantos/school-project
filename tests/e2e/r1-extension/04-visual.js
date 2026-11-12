async (page) => {
  const f = __FIXTURE__;
  const checks = [];
  const assert = (ok, name) => { if (!ok) throw Error(name); checks.push(name); };
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const change = page.getByRole('button',{name:/Trocar contexto/});
  if (await change.count()) { await change.click(); await page.waitForURL('**/login'); }
  await page.goto(f.spa + '/login');
  if (await page.locator('#email').count()) {
    await page.locator('#email').fill(f.a.email);
    await page.locator('#password').fill(f.password);
    await page.getByRole('button', {name:'Entrar na minha escola',exact:true}).click();
    await page.waitForURL('**/users**');
  }
  const routes = [['users','Professor Sintetico'],['academic-structure',f.subject.name],['lessons',f.lesson.name],['schedules','Aluno Sintetico'],['academic-records',f.evaluation.type],['eventos',f.event.name]];
  for (const theme of ['light','dark']) {
    await page.emulateMedia({colorScheme:theme});
    for (const width of [390,768,1440]) {
      await page.setViewportSize({width,height:1000});
      for (const [route,text] of routes) {
        await page.goto(f.spa+'/'+route);
        await page.evaluate(t=>{document.documentElement.dataset.theme=t;},theme);
        await page.getByText(text,{exact:false}).first().waitFor();
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1), `${route} ${theme} ${width}: no global horizontal overflow`);
        if (route==='academic-structure') {
          const widths=await page.locator('app-list-filter input, app-list-filter select').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().width));
          assert(widths.length===2 && widths.every(value=>value>=190),`structure ${theme} ${width}: filter controls retain usable widths`);
          await page.getByRole('button',{name:'Criar disciplina',exact:true}).click();
          const editor=page.getByRole('dialog');
          await editor.waitFor();
          const editorBox=await editor.boundingBox();
          assert(editorBox && editorBox.x>=0 && editorBox.x+editorBox.width<=width+1,`structure ${theme} ${width}: create dialog fits viewport`);
          await page.keyboard.press('Escape');
          await editor.waitFor({state:'hidden'});
        }
        const menu = page.getByRole('button',{name:/Ações de/}).first();
        if (await menu.count()) {
          await menu.click();
          const surface = page.getByRole('menu').first();
          await surface.waitFor();
          const box = await surface.boundingBox();
          assert(box && box.x>=-1 && box.x+box.width<=width+1,`${route} ${theme} ${width}: actions within viewport`);
          await page.keyboard.press('Escape');
          assert(await menu.evaluate(el=>document.activeElement===el),`${route} ${theme} ${width}: Escape restores action focus`);
        }
        await page.screenshot({path:f.output+`/visual-${route}-${theme}-${width}.png`,fullPage:true});
      }
    }
  }
  await page.goto(f.spa+'/academic-records');
  await page.setViewportSize({width:390,height:1000});
  await page.evaluate(()=>{document.documentElement.dataset.theme='dark';});
  const trigger=page.getByRole('button',{name:'Registrar presença',exact:true});
  await trigger.click();
  const dialog=page.getByRole('dialog');
  await dialog.waitFor();
  assert(await dialog.locator('select[name=studentId]').count()===1,'mobile attendance create has exactly one student selector');
  const box=await dialog.boundingBox();
  assert(box && box.x>=0 && box.x+box.width<=391,'mobile attendance dialog fits viewport');
  await page.screenshot({path:f.output+'/visual-attendance-dialog-dark-390.png',fullPage:true});
  await page.keyboard.press('Escape');
  assert(await trigger.evaluate(el=>document.activeElement===el),'attendance Escape restores trigger focus');
  assert(errors.length===0,'visual matrix has no application pageerror');
  return {checks,screenshots:37,limits:'Six populated areas, two approved CSS themes and three widths; screenshot inspection is sampled and does not certify WCAG.'};
}
