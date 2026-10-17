import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { of, Subject as Stream, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import { LessonsComponent } from './lessons.component';
import { Lesson, LessonsApi, Envelope } from './lessons-api.service';
import { AcademicApi, Subject } from '../academic-structure/academic-api.service';
import { PeopleApi, Profile, Membership } from '../users/data-access/people-api.service';
import { AuthService } from '../../core/services/auth.service';
const lesson: Lesson = {
  id: 'l',
  name: 'Aula',
  durationMinutes: 50,
  semester: 2,
  subjectId: 's',
  teacherId: 't',
  studentIds: ['a', 'b'],
  meetings: [
    { id: 'm1', weekday: 'monday', startTime: '08:00' },
    { id: 'm2', weekday: 'monday', startTime: '10:00' },
    { id: 'm3', weekday: 'tuesday', startTime: '08:00' },
  ],
  state: 'active',
  version: 1,
};
const subject: Subject = {
  id: 's',
  name: 'Disciplina',
  description: '',
  state: 'active',
  version: 1,
};
const profiles: Profile[] = [
  ['t', 'teacher'],
  ['t2', 'teacher'],
  ['a', 'student'],
  ['b', 'student'],
].map(([id, role]) => ({ id, personId: 'p' + id, role, state: 'active', version: 1 }) as Profile);
const members = profiles.map(
  (p) => ({ id: 'm' + p.id, personId: p.personId, role: p.role, state: 'active' }) as Membership,
);
const envelope = (data: Lesson): Envelope<Lesson> => ({ data, meta: { version: data.version } });
const failure = (status: number) => throwError(() => new HttpErrorResponse({ status }));
const form = () => ({ reportValidity: () => true }) as HTMLFormElement;
describe('FEAT-005 lessons interface', () => {
  let fixture: ComponentFixture<LessonsComponent>,
    component: LessonsComponent,
    api: jasmine.SpyObj<LessonsApi>,
    academic: jasmine.SpyObj<AcademicApi>,
    people: jasmine.SpyObj<PeopleApi>,
    changes: Stream<void>,
    context: ReturnType<typeof signal<{ organizationId: string; role: string }>>;
  beforeEach(async () => {
    changes = new Stream<void>();
    context = signal({ organizationId: 'A', role: 'master' });
    api = jasmine.createSpyObj<LessonsApi>('lessons', [
      'all',
      'get',
      'create',
      'patch',
      'student',
      'meeting',
      'removeMeeting',
      'deactivate',
      'evaluations',
    ]);
    api.all.and.returnValue(of([lesson]));
    api.get.and.returnValue(of(envelope(lesson)));
    api.create.and.returnValue(of(envelope(lesson)));
    api.patch.and.returnValue(of(envelope(lesson)));
    api.student.and.returnValue(of(undefined));
    api.removeMeeting.and.returnValue(of(undefined));
    api.meeting.and.returnValue(of({ data: lesson.meetings[0] }));
    api.deactivate.and.returnValue(of(undefined));
    api.evaluations.and.returnValue(of([]));
    academic = jasmine.createSpyObj<AcademicApi>('academic', ['all']);
    academic.all.and.returnValue(of([subject]));
    people = jasmine.createSpyObj<PeopleApi>('people', ['profiles', 'memberships', 'people']);
    people.profiles.and.callFake((role) => of(profiles.filter((x) => x.role === role)));
    people.memberships.and.returnValue(of(members));
    people.people.and.returnValue(of([]));
    await TestBed.configureTestingModule({
      imports: [LessonsComponent],
      providers: [
        { provide: LessonsApi, useValue: api },
        { provide: AcademicApi, useValue: academic },
        { provide: PeopleApi, useValue: people },
        {
          provide: AuthService,
          useValue: {
            context,
            contextChanged: changes,
            logout: () => {
              changes.next();
              return of(true);
            },
          },
        },
        { provide: Router, useValue: { navigate: jasmine.createSpy().and.resolveTo(true) } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(LessonsComponent);
    component = fixture.componentInstance;
    await component.load();
  });
  async function create() {
    await component.begin('create');
    component.draft = {
      name: 'Aula',
      subjectId: 's',
      teacherId: 't',
      durationMinutes: 50,
      semester: '2',
    };
    component.selected = ['a', 'b'];
    component.meetings = lesson.meetings.map((m) => ({
      weekday: m.weekday,
      startTime: m.startTime,
    }));
  }
  it('AC-FR-007-02 restricts workers, students, and teacher directories without widening authority', async () => {
    context.set({ organizationId: 'A', role: 'student' });
    people.profiles.calls.reset();
    await component.load();
    await component.begin('create');
    expect(component.open()).toBeFalse();
    expect(people.profiles).not.toHaveBeenCalled();
    context.set({ organizationId: 'A', role: 'worker' });
    api.all.calls.reset();
    await component.load();
    expect(api.all).not.toHaveBeenCalled();
    context.set({ organizationId: 'A', role: 'teacher' });
    people.people.calls.reset();
    people.memberships.calls.reset();
    await component.load();
    expect(people.people).not.toHaveBeenCalled();
    expect(people.memberships).not.toHaveBeenCalled();
    expect(component.studentOptions()).toEqual(['a', 'b']);
    await component.begin('deactivate', lesson);
    expect(component.open()).toBeFalse();
    await component.begin('create');
    expect(component.draft.teacherId).toBe('t');
  });
  it('AC-FR-007-01 / approved required-fields: creation has no duration or semester defaults', async () => {
    await component.begin('create');
    expect(component.draft.durationMinutes).toBeNull();
    expect(component.draft.semester).toBe('');
    component.draft.name = 'Aula';
    await component.submit(form());
    expect(api.create).not.toHaveBeenCalled();
  });
  it('AC-FR-007-01/03 / D046 sends IDs and explicit pairs, holds success open, and prevents duplicate create', async () => {
    await create();
    await component.submit(form());
    expect(api.create.calls.mostRecent().args[0]).toEqual({
      name: 'Aula',
      durationMinutes: 50,
      semester: 2,
      subjectId: 's',
      teacherId: 't',
      studentIds: ['a', 'b'],
      meetings: component.meetings,
    });
    expect(component.state()).toBe('success');
    expect(component.open()).toBeTrue();
    await component.submit(form());
    expect(api.create).toHaveBeenCalledTimes(1);
    component.close();
    expect(component.draft.name).toBe('');
  });
  it('AC-FR-007-03 / D035 permits repeated day or time while rejecting only the exact pair', async () => {
    await component.begin('create');
    for (const m of lesson.meetings) {
      component.meetingDraft = { weekday: m.weekday, startTime: m.startTime };
      component.addDraftMeeting();
    }
    expect(component.meetings.length).toBe(3);
    component.meetingDraft = { weekday: 'monday', startTime: '08:00' };
    component.addDraftMeeting();
    expect(component.meetings.length).toBe(3);
    expect(component.message()).toContain('par');
    component.removeDraftMeeting(0);
    expect(component.meetings).toEqual([
      { weekday: 'monday', startTime: '10:00' },
      { weekday: 'tuesday', startTime: '08:00' },
    ]);
  });
  it('AC-FR-007-03 removes exactly the selected meeting ID then reads the published version', async () => {
    await component.begin('relations', lesson);
    api.get.and.returnValue(
      of(envelope({ ...lesson, version: 2, meetings: lesson.meetings.slice(1) })),
    );
    await component.removeMeeting('m1');
    expect(api.removeMeeting).toHaveBeenCalledOnceWith('l', 'm1', 1);
    expect(component.record?.meetings.map((x) => x.id)).toEqual(['m2', 'm3']);
    expect(component.state()).toBe('success');
  });
  it('AC-FR-007-03/04 only permits selected authorized student IDs and de-duplicates them', async () => {
    await component.begin('create');
    component.toggle('foreign', true);
    component.toggle('a', true);
    component.toggle('a', true);
    expect(component.selected).toEqual(['a']);
    component.close();
    await component.begin('relations', lesson);
    await component.student('foreign', true);
    expect(api.student).not.toHaveBeenCalled();
    api.get.and.returnValue(of(envelope({ ...lesson, studentIds: ['b'], version: 2 })));
    await component.student('a', false);
    expect(api.student).toHaveBeenCalledOnceWith('l', 'a', false, 1);
    expect(component.record?.studentIds).toEqual(['b']);
  });
  it('AC-FR-009-01 refreshes the lesson and all affected evaluations after the coordinated transfer', async () => {
    await component.begin('edit', lesson);
    component.draft.teacherId = 't2';
    const transferred = { ...lesson, teacherId: 't2', version: 2 };
    api.patch.and.returnValue(of(envelope(transferred)));
    api.get.and.returnValue(of(envelope(transferred)));
    api.evaluations.and.returnValue(
      of(
        Array.from({ length: 12 }, (_, i) => ({
          id: String(i),
          teacher: 't2',
          lesson: 'l',
          version: 2,
        })),
      ),
    );
    await component.submit(form());
    expect(api.patch).toHaveBeenCalledOnceWith('l', { teacherId: 't2' }, 1);
    expect(api.evaluations).toHaveBeenCalledTimes(1);
    expect(component.evaluations().length).toBe(12);
    expect(component.state()).toBe('success');
  });
  it('AC-FR-009-01 never reports success while evaluation refresh fails or disagrees', async () => {
    await component.begin('edit', lesson);
    component.draft.teacherId = 't2';
    const transferred = { ...lesson, teacherId: 't2', version: 2 };
    api.patch.and.returnValue(of(envelope(transferred)));
    api.get.and.returnValue(of(envelope(transferred)));
    api.evaluations.and.returnValue(of([{ id: 'e', teacher: 't', lesson: 'l' }]));
    await component.submit(form());
    expect(component.state()).toBe('unknown');
    expect(component.pending()).not.toBeNull();
    api.evaluations.and.returnValue(of([{ id: 'e', teacher: 't2', lesson: 'l' }]));
    await component.check();
    expect(component.state()).toBe('success');
  });
  it('AC-FR-007-04 preserves draft after confirmed domain rejection', async () => {
    await create();
    api.create.and.returnValue(failure(422));
    await component.submit(form());
    expect(component.state()).toBe('ready');
    expect(component.draft.name).toBe('Aula');
    expect(component.open()).toBeTrue();
  });
  it('AC-FR-007-01 / D046 unknown creation persists after close and replays only the same key after consultation', async () => {
    await create();
    api.create.and.returnValues(failure(0), of(envelope(lesson)));
    await component.submit(form());
    const key = api.create.calls.first().args[1];
    component.close();
    expect(component.pending()).not.toBeNull();
    await component.begin('create');
    expect(component.open()).toBeFalse();
    component.resume();
    await component.submit(form());
    expect(api.create).toHaveBeenCalledTimes(1);
    await component.check();
    expect(component.state()).toBe('verified');
    expect(api.create).toHaveBeenCalledTimes(1);
    await component.review();
    await fixture.whenStable();
    expect(api.create.calls.mostRecent().args[1]).toBe(key);
    expect(component.state()).toBe('success');
  });
  it('AC-FR-007-01/04 conflict or refusal requires current consultation and fresh explicit confirmation', async () => {
    await component.begin('edit', lesson);
    component.draft.name = 'Novo';
    api.patch.and.returnValue(failure(409));
    await component.submit(form());
    expect(component.state()).toBe('conflict');
    await component.submit(form());
    expect(api.patch).toHaveBeenCalledTimes(1);
    api.get.and.returnValue(of(envelope({ ...lesson, version: 8 })));
    await component.check();
    expect(component.state()).toBe('verified');
    component.review();
    api.patch.and.returnValue(of(envelope({ ...lesson, name: 'Novo', version: 9 })));
    api.get.and.returnValue(of(envelope({ ...lesson, name: 'Novo', version: 9 })));
    await component.submit(form());
    expect(api.patch.calls.mostRecent().args[2]).toBe(8);
  });
  it('D030 conflict recovery preserves concurrent professor and duration changes outside the original patch', async () => {
    await component.begin('edit', lesson);
    component.draft.name = 'Novo nome';
    api.patch.and.returnValue(failure(409));
    await component.submit(form());
    const concurrent = { ...lesson, teacherId: 't2', durationMinutes: 60, version: 2 };
    api.get.and.returnValue(of(envelope(concurrent)));
    await component.check();
    await component.review();
    expect(component.draft.teacherId).toBe('t2');
    expect(component.draft.durationMinutes).toBe(60);
    expect(component.draft.name).toBe('Novo nome');
    const updated = { ...concurrent, name: 'Novo nome', version: 3 };
    api.patch.and.returnValue(of(envelope(updated)));
    api.get.and.returnValue(of(envelope(updated)));
    await component.submit(form());
    expect(api.patch.calls.mostRecent().args).toEqual(['l', { name: 'Novo nome' }, 2]);
    expect(api.evaluations).not.toHaveBeenCalled();
    expect(component.state()).toBe('success');
  });
  it('NFR-002/FEAT002 discards old context data, pending draft and delayed successful mutation', async () => {
    await create();
    const delayed = new Stream<Envelope<Lesson>>();
    api.create.and.returnValue(delayed);
    const writing = component.submit(form());
    changes.next();
    context.set({ organizationId: 'B', role: 'student' });
    delayed.next(envelope(lesson));
    delayed.complete();
    await writing;
    expect(component.lessons()).toEqual([]);
    expect(component.profiles()).toEqual([]);
    expect(component.evaluations()).toEqual([]);
    expect(component.pending()).toBeNull();
    expect(component.open()).toBeFalse();
    expect(component.draft.name).toBe('');
    expect(component.message()).toBe('');
  });
  it('D046 ignores a closed modal read and never publishes it into the next create draft', async () => {
    const delayed = new Stream<Envelope<Lesson>>();
    api.get.and.returnValue(delayed);
    const reading = component.begin('edit', lesson);
    component.close();
    await component.begin('create');
    delayed.next(envelope(lesson));
    delayed.complete();
    await reading;
    expect(component.record).toBeNull();
    expect(component.draft.name).toBe('');
    expect(component.mode).toBe('create');
  });
  it('D046 renders required labels and restores focus to its opener on explicit Escape', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const opener = fixture.nativeElement.querySelector('.list-head button') as HTMLButtonElement;
    opener.focus();
    opener.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Duração em minutos');
    expect(fixture.nativeElement.textContent).toContain('Semestre');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
