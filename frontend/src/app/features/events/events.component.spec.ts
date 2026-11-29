import { TestBed, ComponentFixture } from '@angular/core/testing';
import { signal } from '@angular/core';
import { of, Subject, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { EventsComponent } from './events.component';
import { EventsApi, SchoolEvent } from './events-api.service';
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
    api = jasmine.createSpyObj('events', ['list', 'get', 'create', 'patch', 'deactivate']);
    api.list.and.returnValue(of({ data: [sample()], page: { next: null } }));
    api.get.and.returnValue(of(sample()));
    api.create.and.returnValue(of(sample()));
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
  it('regression: unknown create stays contextual across query/close and replays exact key/body despite natural duplicates', async () => {
    await c.openEditor();
    c.form.setValue({
      name: 'Duplicado',
      occurredOn: '2099-12-01',
      weekday: 'tuesday',
      startTime: '10:00',
      type: 'Encontro',
      place: 'Sala A',
    });
    api.create.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0 })));
    await c.save();
    const original = api.create.calls.mostRecent().args;
    expect(c.blocked()).toBeTrue();
    await c.recover();
    expect(c.saved()).toBeFalse();
    expect(c.replaying()).toBeTrue();
    c.closeEditor();
    expect(c.blocked()).toBeTrue();
    await c.openEditor();
    expect(c.editing()).toBeFalse();
    await c.recover();
    c.form.controls.name.setValue('Adulterado');
    api.create.and.returnValue(of({ ...sample(), name: 'Duplicado' }));
    await c.save();
    expect(api.create.calls.mostRecent().args).toEqual(original);
    expect(c.saved()).toBeTrue();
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
    expect(c.state()).toBe('invalid');
  });
});
