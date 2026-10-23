import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { of, Subject as Stream, throwError } from 'rxjs';
import { Router } from '@angular/router';
import { SchedulesComponent } from './schedules.component';
import { Schedule, SchedulesApi, Envelope, EligiblePage } from './schedules-api.service';
import {
  AcademicApi,
  Curriculum,
  Subject,
  RecordData,
  Kind,
} from '../academic-structure/academic-api.service';
import { LessonsApi, Lesson } from '../lessons/lessons-api.service';
import { PeopleApi, Profile, Membership } from '../users/data-access/people-api.service';
import { AuthService } from '../../core/services/auth.service';
const grade: Schedule = {
  id: 'grade',
  studentId: 'student',
  curriculumId: 'curriculum',
  lessonIds: [],
  state: 'active',
  version: 1,
};
const lesson: Lesson = {
  id: 'lesson',
  name: 'Aula',
  subjectId: 'subject',
  teacherId: 'teacher',
  teacher: { id: 'teacher', displayName: null },
  students: ['student'].map((id) => ({ id, displayName: null })),
  semester: 2,
  durationMinutes: 50,
  meetings: [{ id: 'meeting', weekday: 'monday', startTime: '08:00' }],
  studentIds: ['student'],
  state: 'active',
  version: 1,
};
const curriculum: Curriculum = {
  id: 'curriculum',
  name: 'Currículo',
  subjectIds: ['subject'],
  yearsToComplete: 1,
  state: 'active',
  version: 1,
};
const subject: Subject = {
  id: 'subject',
  name: 'Disciplina',
  description: '',
  state: 'active',
  version: 1,
};
const env = (data: Schedule): Envelope<Schedule> => ({ data, meta: { version: data.version } });
const page = (data = [lesson], next: string | null = null): EligiblePage => ({
  data,
  page: { next },
  period: { semester: 2, year: 2026 },
});
const failure = (status: number) => throwError(() => new HttpErrorResponse({ status }));
const form = () => ({ reportValidity: () => true }) as HTMLFormElement;
describe('FEAT-006 schedules interface', () => {
  let fixture: ComponentFixture<SchedulesComponent>,
    c: SchedulesComponent,
    api: jasmine.SpyObj<SchedulesApi>,
    lessons: jasmine.SpyObj<LessonsApi>,
    academic: jasmine.SpyObj<AcademicApi>,
    people: jasmine.SpyObj<PeopleApi>,
    changes: Stream<void>,
    context: ReturnType<typeof signal<{ organizationId: string; role: string }>>;
  beforeEach(async () => {
    changes = new Stream<void>();
    context = signal({ organizationId: 'A', role: 'student' });
    api = jasmine.createSpyObj<SchedulesApi>('schedules', [
      'all',
      'get',
      'create',
      'patch',
      'deactivate',
      'lesson',
      'eligible',
    ]);
    api.all.and.returnValue(of([grade]));
    api.get.and.returnValue(of(env(grade)));
    api.create.and.returnValue(of(env(grade)));
    api.patch.and.returnValue(of(env(grade)));
    api.lesson.and.returnValue(of(undefined));
    api.deactivate.and.returnValue(of(undefined));
    api.eligible.and.returnValue(of(page()));
    lessons = jasmine.createSpyObj<LessonsApi>('lessons', ['all', 'get']);
    lessons.all.and.returnValue(of([lesson]));
    lessons.get.and.returnValue(of({ data: lesson, meta: { version: 1 } }));
    academic = jasmine.createSpyObj<AcademicApi>('academic', ['all']);
    academic.all.and.callFake(<T extends RecordData>(kind: Kind) =>
      of((kind === 'curricula' ? [curriculum] : [subject]) as T[]),
    );
    people = jasmine.createSpyObj<PeopleApi>('people', ['profiles', 'people', 'memberships']);
    people.profiles.and.returnValue(
      of([
        {
          id: 'student',
          personId: 'person',
          role: 'student',
          state: 'active',
          version: 1,
        } as Profile,
      ]),
    );
    people.people.and.returnValue(of([]));
    people.memberships.and.returnValue(
      of([{ personId: 'person', role: 'student', state: 'active' } as Membership]),
    );
    await TestBed.configureTestingModule({
      imports: [SchedulesComponent],
      providers: [
        { provide: SchedulesApi, useValue: api },
        { provide: LessonsApi, useValue: lessons },
        { provide: AcademicApi, useValue: academic },
        { provide: PeopleApi, useValue: people },
        {
          provide: AuthService,
          useValue: { context, contextChanged: changes, logout: () => of(true) },
        },
        { provide: Router, useValue: { navigate: jasmine.createSpy().and.resolveTo(true) } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(SchedulesComponent);
    c = fixture.componentInstance;
    await c.load();
  });
  async function open() {
    await c.begin('enroll', grade);
  }
  async function enrolled() {
    api.get.and.returnValue(of(env({ ...grade, lessonIds: ['lesson'], version: 2 })));
    api.eligible.and.returnValue(of(page([])));
    await c.enroll(lesson);
  }
  async function create() {
    context.set({ organizationId: 'A', role: 'master' });
    await c.load();
    await c.begin('create');
    c.draft = { studentId: 'student', curriculumId: 'curriculum', lessonIds: [] };
  }
  it('AC-FR-008-03 never fetches student or people directories for student/teacher; worker is refused', async () => {
    expect(people.profiles).not.toHaveBeenCalled();
    await c.begin('create');
    expect(c.open()).toBeFalse();
    context.set({ organizationId: 'A', role: 'teacher' });
    await c.load();
    await open();
    expect(c.open()).toBeFalse();
    expect(api.eligible).not.toHaveBeenCalled();
    context.set({ organizationId: 'A', role: 'worker' });
    api.all.calls.reset();
    await c.load();
    expect(api.all).not.toHaveBeenCalled();
  });
  it('AC-FR-008-01/D037 confirms both grade and participation, preserves modal and removes option', async () => {
    await open();
    await enrolled();
    expect(api.lesson).toHaveBeenCalledOnceWith('grade', 'lesson', true, 1);
    expect(lessons.get).toHaveBeenCalledWith('lesson');
    expect(c.state()).toBe('success');
    expect(c.open()).toBeTrue();
    expect(c.options()).toEqual([]);
  });
  it('D038 blocks duplicate sends while writing and permits explicit close without reopening on response', async () => {
    await open();
    const delayed = new Stream<void>();
    api.lesson.and.returnValue(delayed);
    const writing = c.enroll(lesson);
    await c.enroll(lesson);
    expect(api.lesson).toHaveBeenCalledTimes(1);
    c.close();
    api.get.and.returnValue(of(env({ ...grade, lessonIds: ['lesson'], version: 2 })));
    delayed.next();
    delayed.complete();
    await writing;
    expect(c.open()).toBeFalse();
    expect(c.state()).toBe('success');
  });
  it('D038 follows cursor pages and preserves success feedback', async () => {
    api.eligible.and.returnValues(
      of(page([lesson], 'next')),
      of(page([{ ...lesson, id: 'other' }])),
    );
    await open();
    c.state.set('success');
    c.message.set('Matrícula efetivada');
    await c.page(1);
    expect(api.eligible.calls.mostRecent().args).toEqual(['grade', 'next']);
    expect(c.pageIndex()).toBe(1);
    expect(c.message()).toBe('Matrícula efetivada');
  });
  it('D038 adjusts an emptied last page without closing or erasing confirmation', async () => {
    api.eligible.and.returnValues(
      of(page([lesson], 'next')),
      of(page([{ ...lesson, id: 'other' }])),
      of(page([])),
      of(page([lesson])),
    );
    await open();
    await c.page(1);
    c.message.set('Operação confirmada');
    await c.catalog(1);
    expect(c.pageIndex()).toBe(0);
    expect(c.open()).toBeTrue();
    expect(c.message()).toBe('Operação confirmada');
  });
  it('AC-FR-008-04/D037 uses server period and true empty options without fictitious success', async () => {
    api.eligible.and.returnValue(of({ ...page([]), period: { year: 2030, semester: 1 } }));
    await open();
    expect(c.period()).toEqual({ year: 2030, semester: 1 });
    expect(c.options()).toEqual([]);
    expect(c.state()).toBe('ready');
    expect(api.lesson).not.toHaveBeenCalled();
  });
  it('D038 confirmed rejection preserves modal and permits correction', async () => {
    await open();
    api.lesson.and.returnValue(failure(422));
    await c.enroll(lesson);
    expect(c.open()).toBeTrue();
    expect(c.state()).toBe('ready');
    expect(c.message()).toContain('recusada');
    expect(c.pending()).toBeNull();
  });
  it('D038 presents a failed catalog refresh as error after confirmed enrollment, keeping modal and write result', async () => {
    await open();
    api.get.and.returnValue(of(env({ ...grade, lessonIds: ['lesson'], version: 2 })));
    api.eligible.and.returnValue(failure(500));
    await c.enroll(lesson);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const feedback = fixture.nativeElement.querySelector('dialog .banner') as HTMLElement;
    expect(c.state()).toBe('success');
    expect(c.open()).toBeTrue();
    expect(c.pending()).toBeNull();
    expect(feedback.textContent).toContain('Não foi possível consultar as aulas');
    expect(feedback.classList.contains('error')).toBeTrue();
    expect(feedback.classList.contains('success')).toBeFalse();
  });
  it('D037/D038 unknown persists across close/reopen and recovers through BOTH real resources without rewriting', async () => {
    await open();
    api.lesson.and.returnValue(failure(0));
    await c.enroll(lesson);
    c.close();
    expect(c.pending()).not.toBeNull();
    c.resume();
    expect(c.open()).toBeTrue();
    await c.enroll(lesson);
    expect(api.lesson).toHaveBeenCalledTimes(1);
    api.get.and.returnValue(of(env({ ...grade, lessonIds: ['lesson'], version: 2 })));
    await c.check();
    expect(lessons.get).toHaveBeenCalledWith('lesson');
    expect(c.state()).toBe('success');
    expect(c.pending()).toBeNull();
    expect(api.lesson).toHaveBeenCalledTimes(1);
  });
  it('D037 never treats a schedule entry alone as successful enrollment', async () => {
    await open();
    api.lesson.and.returnValue(failure(0));
    await c.enroll(lesson);
    api.get.and.returnValue(of(env({ ...grade, lessonIds: ['lesson'], version: 2 })));
    lessons.get.and.returnValue(failure(500));
    await c.check();
    expect(c.state()).toBe('unknown');
    expect(c.pending()).not.toBeNull();
    expect(c.message()).not.toContain('confirmada');
  });
  it('D037 conflict requires grade AND participation consultation before explicit retry with fresh version', async () => {
    await open();
    api.lesson.and.returnValues(failure(409), of(undefined));
    await c.enroll(lesson);
    await c.enroll(lesson);
    expect(api.lesson).toHaveBeenCalledTimes(1);
    api.get.and.returnValue(of(env({ ...grade, version: 8 })));
    lessons.get.and.returnValue(failure(404));
    await c.check();
    expect(c.state()).toBe('verified');
    api.get.and.returnValue(of(env({ ...grade, version: 9, lessonIds: ['lesson'] })));
    lessons.get.and.returnValue(of({ data: lesson, meta: { version: 1 } }));
    await c.review();
    expect(api.lesson.calls.mostRecent().args).toEqual(['grade', 'lesson', true, 8]);
    expect(c.state()).toBe('success');
  });
  it('NFR002 clears pending context and ignores delayed write response after context/expiry', async () => {
    await open();
    const delayed = new Stream<void>();
    api.lesson.and.returnValue(delayed);
    const writing = c.enroll(lesson);
    changes.next();
    context.set({ organizationId: 'B', role: 'student' });
    delayed.next();
    delayed.complete();
    await writing;
    expect(c.schedules()).toEqual([]);
    expect(c.options()).toEqual([]);
    expect(c.open()).toBeFalse();
    expect(c.pending()).toBeNull();
    expect(c.message()).toBe('');
  });
  it('D038 discards a catalog response after closing or changing modal base', async () => {
    const delayed = new Stream<EligiblePage>();
    api.eligible.and.returnValue(delayed);
    const reading = open();
    await Promise.resolve();
    c.close();
    delayed.next(page());
    delayed.complete();
    await reading;
    expect(c.open()).toBeFalse();
    expect(c.options()).toEqual([]);
  });
  it('D046/AC-FR-008-01 creates using IDs, keeps success open and does not impose uniqueness by student', async () => {
    await create();
    await c.submit(form());
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(c.open()).toBeTrue();
    expect(c.state()).toBe('success');
    await c.submit(form());
    expect(api.create).toHaveBeenCalledTimes(1);
    c.close();
    await create();
    await c.submit(form());
    expect(api.create).toHaveBeenCalledTimes(2);
  });
  it('D046 unknown creation consults and recovers same key, never adopts a matching existing grade', async () => {
    await create();
    api.create.and.returnValues(failure(0), of(env({ ...grade, id: 'new' })));
    await c.submit(form());
    const key = api.create.calls.first().args[1];
    c.close();
    c.resume();
    await c.check();
    expect(c.state()).toBe('verified');
    expect(api.create).toHaveBeenCalledTimes(1);
    api.get.and.returnValue(of(env({ ...grade, id: 'new' })));
    await c.review();
    expect(api.create.calls.mostRecent().args[1]).toBe(key);
    expect(c.record?.id).toBe('new');
  });
  it('D036 rejected curriculum switch preserves all associations and draft without success', async () => {
    context.set({ organizationId: 'A', role: 'master' });
    await c.load();
    await c.begin('edit', { ...grade, lessonIds: ['lesson'] });
    c.curricula.set([curriculum, { ...curriculum, id: 'new' }]);
    c.draft.curriculumId = 'new';
    api.patch.and.returnValue(failure(422));
    await c.submit(form());
    expect(api.patch).toHaveBeenCalledOnceWith('grade', 'new', 1);
    expect(c.draft.curriculumId).toBe('new');
    expect(c.open()).toBeTrue();
    expect(c.state()).toBe('ready');
  });
  it('D038 native modal starts at Fechar and restores opener after Escape', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const opener = fixture.nativeElement.querySelector('article button') as HTMLButtonElement;
    opener.focus();
    opener.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const dialog = fixture.nativeElement.querySelector('dialog') as HTMLDialogElement;
    expect(dialog.open).toBeTrue();
    expect(document.activeElement).toBe(dialog.querySelector('.close-modal'));
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
