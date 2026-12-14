import { TestBed, ComponentFixture } from '@angular/core/testing';
import { signal } from '@angular/core';
import { of, Subject, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { EventsComponent } from './events.component';
import { EventReceiptError, EventsApi, SchoolEvent, weekday } from './events-api.service';
import { AuthService } from '../../core/services/auth.service';
import { PeopleApi } from '../users';
const sample = (): SchoolEvent => ({
  id: '00000000-0000-4000-8000-000000000001',
  creatorId: '00000000-0000-4000-8000-000000000090',
  creator: { id: '00000000-0000-4000-8000-000000000090', displayName: 'Ana Martins' },
  name: 'Mostra',
  occurredOn: '2099-12-01',
  weekday: 'tuesday',
  startTime: '10:00',
  type: 'Encontro',
  place: 'Sala A',
  version: 1,
  state: 'active',
});
describe('FEAT-009 interface — AC-FR-013-01/02/03 and D-043/044/045/046', () => {
  let fixture: ComponentFixture<EventsComponent>,
    c: EventsComponent,
    api: jasmine.SpyObj<EventsApi>,
    changes: Subject<void>;
  const context = signal<{ organizationId: string; role: string } | null>({
    organizationId: 'A',
    role: 'master',
  });
  beforeEach(async () => {
    context.set({ organizationId: 'A', role: 'master' });
    changes = new Subject<void>();
    api = jasmine.createSpyObj('events', [
      'list',
      'get',
      'create',
      'replayCreation',
      'patch',
      'deactivate',
    ]);
    api.list.and.returnValue(of({ data: [sample()], page: { next: null } }));
    api.get.and.returnValue(of(sample()));
    api.create.and.callFake((input) => of({ ...sample(), ...input }));
    api.patch.and.returnValue(of({ ...sample(), version: 2 }));
    api.deactivate.and.returnValue(of(undefined));
    const members = [
      {
        personId: '00000000-0000-4000-8000-000000000090',
        role: 'master',
        state: 'active',
        email: 'a@example.test',
      },
    ];
    await TestBed.configureTestingModule({
      imports: [EventsComponent],
      providers: [
        { provide: EventsApi, useValue: api },
        { provide: PeopleApi, useValue: { memberships: () => of(members), people: () => of([]) } },
        {
          provide: AuthService,
          useValue: {
            context,
            contextChanged: changes,
            generation: 0,
            getToken: () => 'x.' + btoa(JSON.stringify({ email: 'a@example.test' })) + '.x',
          },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(EventsComponent);
    c = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  });
  afterEach(() => fixture.destroy());
  it('shows all institutional events and applies current role plus stable personId for writes', () => {
    for (const role of ['master', 'administrator', 'teacher', 'student', 'worker']) {
      context.set({ organizationId: 'A', role });
      expect(c.canEdit(sample())).toBe(['master', 'administrator', 'teacher'].includes(role));
      expect(c.canCreate()).toBe(['master', 'administrator', 'teacher'].includes(role));
      expect(c.manager()).toBe(['master', 'administrator'].includes(role));
    }
    context.set({ organizationId: 'A', role: 'teacher' });
    expect(c.canEdit({ ...sample(), creatorId: 'other' })).toBeFalse();
    expect(c.rows().length).toBe(1);
  });
  it('FEAT-022 AC-001 presents active past records separately from inactive read-only detail', async () => {
    const past = { ...sample(), occurredOn: '2020-01-01', weekday: 'wednesday' };
    const inactive = { ...past, state: 'inactive', version: 2 };
    api.list.and.returnValue(of({ data: [past], page: { next: null } }));
    await c.consult();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('tbody tr').textContent).toContain('Ativo');
    expect(c.availableActions(past).map((action) => action.id)).toEqual(['edit', 'deactivate']);
    api.get.and.returnValue(of(inactive));
    await c.showDetail(past);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('[aria-label="Detalhes do evento"]').textContent,
    ).toContain('Inativo');
    expect(c.availableActions(inactive)).toEqual([]);
    expect(c.canEdit(inactive)).toBeFalse();
    await c.openEditor(inactive);
    expect(c.editing()).toBeFalse();
  });
  it('opens a native modal with read-only creator and retains confirmed success until explicit close', async () => {
    await c.openEditor();
    fixture.detectChanges();
    c.form.setValue({
      name: 'Novo',
      occurredOn: '2099-12-01',
      weekday: 'tuesday',
      startTime: '10:00',
      type: 'Encontro',
      place: 'Sala A',
    });
    await c.save();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#event-modal').open).toBeTrue();
    expect(fixture.nativeElement.querySelector('[name=creator]').readOnly).toBeTrue();
    expect(fixture.nativeElement.querySelector('#save-event').disabled).toBeTrue();
    expect(c.saved()).toBeTrue();
    c.closeEditor();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('#event-modal').open).toBeFalse();
  });
  it('past corrections omit every temporal field and creator', async () => {
    const old = { ...sample(), occurredOn: '2020-01-01', weekday: 'wednesday' };
    api.get.and.returnValue(of(old));
    await c.openEditor(old);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[name=occurredOn]').disabled).toBeTrue();
    expect(fixture.nativeElement.querySelector('[name=startTime]').disabled).toBeTrue();
    c.form.controls.name.setValue('Correção');
    await c.save();
    expect(api.patch.calls.mostRecent().args[1]).toEqual({ name: 'Correção' });
  });
  it('regression: conflict reapplies only original user intent over concurrent values', async () => {
    await c.openEditor(sample());
    c.form.controls.name.setValue('Nome local');
    api.patch.and.returnValue(throwError(() => new HttpErrorResponse({ status: 409 })));
    await c.save();
    expect(c.blocked()).toBeTrue();
    expect(api.patch.calls.mostRecent().args[1]).toEqual({ name: 'Nome local' });
    const current = { ...sample(), place: 'Sala concorrente', version: 2 };
    api.get.and.returnValue(of(current));
    await c.recover();
    expect(c.form.getRawValue().name).toBe('Nome local');
    expect(c.form.getRawValue().place).toBe('Sala concorrente');
    api.patch.and.returnValue(of({ ...current, name: 'Nome local', version: 3 }));
    await c.save();
    expect(api.patch.calls.mostRecent().args).toEqual([current, { name: 'Nome local' }]);
  });
  it('FEAT-022 AC-002 only reapplies permitted changes when the proposed date becomes past', async () => {
    jasmine.clock().install();
    try {
      jasmine.clock().mockDate(new Date('2099-11-30T15:00:00Z'));
      await c.openEditor(sample());
      c.form.patchValue({ name: 'Revisão', occurredOn: '2099-11-30' });
      api.patch.and.returnValue(throwError(() => new HttpErrorResponse({ status: 409 })));
      await c.save();
      expect(api.patch.calls.mostRecent().args[1].occurredOn).toBe('2099-11-30');

      jasmine.clock().mockDate(new Date('2099-12-01T15:00:00Z'));
      api.get.and.returnValue(of({ ...sample(), version: 2 }));
      await c.recover();
      expect(c.form.controls.occurredOn.value).toBe(sample().occurredOn);
      expect(c.form.controls.name.value).toBe('Revisão');
      expect(c.modalMessage()).toContain('divergem');
    } finally {
      jasmine.clock().uninstall();
    }
  });
  it('FEAT-022 AC-002 unknown creation survives closing and uses only the exact receipt request', async () => {
    await c.openEditor();
    c.form.setValue({
      name: 'Duplicado',
      occurredOn: '2099-12-01',
      weekday: weekday('2099-12-01'),
      startTime: '10:00',
      type: 'Encontro',
      place: 'Sala A',
    });
    api.create.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    await c.save();
    const original = api.create.calls.mostRecent().args;
    const received = { ...sample(), ...original[0] };
    api.replayCreation.and.returnValue(throwError(() => new EventReceiptError('unavailable')));
    expect(c.blocked()).toBeTrue();
    c.closeEditor();
    await c.openEditor();
    expect(c.editing()).toBeFalse();
    await c.recover();
    expect(c.saved()).toBeFalse();
    expect(c.blocked()).toBeTrue();
    expect(api.replayCreation.calls.mostRecent().args).toEqual(original);
    expect(api.create.calls.count()).toBe(1);

    api.replayCreation.and.returnValue(of(received));
    api.get.and.returnValue(of({ ...received, place: 'Sala vigente', version: 2 }));
    await c.recover();
    expect(c.editing()).toBeTrue();
    expect(c.saved()).toBeTrue();
    expect(c.form.controls.place.value).toBe('Sala vigente');
    expect(c.blocked()).toBeFalse();
    expect(api.create.calls.count()).toBe(1);
  });
  it('FEAT-022 AC-002 blocks the creation at the local receipt retention boundary', async () => {
    jasmine.clock().install();
    try {
      const sent = Date.parse('2026-12-14T12:00:00Z');
      jasmine.clock().mockDate(new Date(sent));
      await c.openEditor();
      c.form.patchValue({ name: 'Envio de origem', type: 'Cultural', place: 'Pátio' });
      api.create.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
      api.replayCreation.and.returnValue(throwError(() => new EventReceiptError('unavailable')));
      await c.save();
      jasmine.clock().mockDate(new Date(sent + 24 * 60 * 60 * 1000 - 1));
      await c.recover();
      expect(api.replayCreation).toHaveBeenCalledOnceWith(...api.create.calls.mostRecent().args);

      jasmine.clock().mockDate(new Date(sent + 24 * 60 * 60 * 1000));
      await c.recover();
      expect(api.replayCreation).toHaveBeenCalledTimes(1);
      expect(c.modalMessage()).toContain('O prazo de consulta do recibo terminou');
      expect(c.blocked()).toBeTrue();
      await c.save();
      expect(api.create).toHaveBeenCalledTimes(1);
    } finally {
      jasmine.clock().uninstall();
    }
  });
  it('FEAT-022 AC-003 treats a JSON parsing error after a success status as an unknown write', async () => {
    await c.openEditor();
    c.form.patchValue({ name: 'Possível criação', type: 'Cultural', place: 'Pátio' });
    api.create.and.returnValue(
      throwError(
        () =>
          new HttpErrorResponse({
            status: 201,
            error: new SyntaxError('Malformed body'),
          }),
      ),
    );
    await c.save();
    expect(c.blocked()).toBeTrue();
    expect(c.recoveryLabel()).toBe('Consultar recibo');
    expect(c.modalState()).toBe('unknown');
    await c.save();
    expect(api.create).toHaveBeenCalledTimes(1);
  });
  it('retains the draft on confirmed validation failure and refuses invalid/future-calendar input', async () => {
    await c.openEditor();
    c.form.setValue({
      name: 'Teste',
      occurredOn: '2026-02-30',
      weekday: '',
      startTime: '10:00',
      type: 'Encontro',
      place: 'Sala',
    });
    await c.save();
    expect(api.create).not.toHaveBeenCalled();
    c.form.controls.occurredOn.setValue('2099-12-01');
    api.create.and.returnValue(throwError(() => new HttpErrorResponse({ status: 422 })));
    await c.save();
    expect(c.form.getRawValue().name).toBe('Teste');
    expect(c.blocked()).toBeFalse();
    expect(c.modalState()).toBe('invalid');
  });
  it('clears list, dialogs, identities, pending operations and ignores old responses when context ends', async () => {
    await c.openEditor();
    const response = new Subject<SchoolEvent>();
    api.create.and.returnValue(response);
    c.form.setValue({
      name: 'Anterior',
      occurredOn: '2099-12-01',
      weekday: 'tuesday',
      startTime: '10:00',
      type: 'E',
      place: 'A',
    });
    const saving = c.save();
    context.set(null);
    changes.next();
    response.next(sample());
    response.complete();
    await saving;
    expect(c.rows()).toEqual([]);
    expect(c.identity()).toBe('');
    expect(c.editing()).toBeFalse();
    expect(c.saved()).toBeFalse();
    expect(c.state()).toBe('expired');
  });
  it('distinguishes empty, refusal, query failure and date interval validation', async () => {
    api.list.and.returnValue(of({ data: [], page: { next: null } }));
    await c.consult();
    expect(c.state()).toBe('empty');
    api.list.and.returnValue(throwError(() => new HttpErrorResponse({ status: 500 })));
    await c.consult();
    expect(c.state()).toBe('error');
    api.list.and.returnValue(throwError(() => new HttpErrorResponse({ status: 403 })));
    await c.consult();
    expect(c.state()).toBe('denied');
    c.filterForm.controls.dateFrom.setValue('2099-12-02');
    c.filterForm.controls.dateTo.setValue('2099-12-01');
    await c.consult();
    expect(c.periodError()).toContain('Informe datas válidas');
  });
});
