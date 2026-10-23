import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { of, Subject, throwError } from 'rxjs';
import { Router } from '@angular/router';
import { AcademicRecordsComponent } from './academic-records.component';
import { AcademicRecordsApi, Envelope, RecordData } from './academic-records-api.service';
import { LessonsApi, Lesson } from '../lessons/lessons-api.service';
import { PeopleApi } from '../users/data-access/people-api.service';
import { AuthService } from '../../core/services/auth.service';
const lesson: Lesson = {
  id: 'l',
  name: 'Aula',
  durationMinutes: 50,
  semester: 2,
  teacherId: 't',
  teacher: { id: 't', displayName: null },
  students: ['a', 'b'].map((id) => ({ id, displayName: null })),
  subjectId: 's',
  state: 'active',
  version: 1,
  studentIds: ['a', 'b'],
  meetings: [{ id: 'm', weekday: 'monday', startTime: '08:00' }],
};
const evaluation: RecordData = {
  id: 'e',
  version: 1,
  state: 'active',
  lessonId: 'l',
  teacherId: 't',
  type: 'Prova',
  maxScore: 5,
};
const grade: RecordData = {
  id: 'g',
  version: 1,
  state: 'active',
  evaluationId: 'e',
  studentId: 'a',
  score: 0,
};
const occurrence: RecordData = {
  id: 'o',
  version: 1,
  state: 'active',
  lessonId: 'l',
  occurredOn: '2026-10-19',
  weekday: 'monday',
  startTime: '08:00',
  presentStudentIds: ['a'],
};
const envelope = (data: RecordData): Envelope => ({ data, meta: { version: data.version } });
const form = { reportValidity: () => true } as HTMLFormElement;
const fail = (status: number) => throwError(() => new HttpErrorResponse({ status }));
describe('FEAT-007 contextual academic records', () => {
  let fixture: ComponentFixture<AcademicRecordsComponent>,
    c: AcademicRecordsComponent,
    api: jasmine.SpyObj<AcademicRecordsApi>,
    lessons: jasmine.SpyObj<LessonsApi>,
    changes: Subject<void>,
    context: ReturnType<typeof signal<{ organizationId: string; role: string }>>;
  beforeEach(async () => {
    changes = new Subject<void>();
    context = signal({ organizationId: 'A', role: 'master' });
    api = jasmine.createSpyObj('records', ['all', 'get', 'create', 'patch', 'deactivate', 'entry']);
    api.all.and.callFake((kind) =>
      of(kind === 'evaluations' ? [evaluation] : kind === 'grades' ? [grade] : [occurrence]),
    );
    api.get.and.callFake((kind) =>
      of(envelope(kind === 'evaluations' ? evaluation : kind === 'grades' ? grade : occurrence)),
    );
    api.create.and.returnValue(of(envelope(evaluation)));
    api.patch.and.returnValue(of(envelope(grade)));
    api.entry.and.returnValue(of(undefined));
    api.deactivate.and.returnValue(of(undefined));
    lessons = jasmine.createSpyObj('lessons', ['all', 'get']);
    lessons.all.and.returnValue(of([lesson]));
    lessons.get.and.returnValue(of({ data: lesson, meta: { version: 1 } }));
    const people = jasmine.createSpyObj('people', ['people', 'profiles']);
    people.people.and.returnValue(of([]));
    people.profiles.and.returnValue(of([]));
    await TestBed.configureTestingModule({
      imports: [AcademicRecordsComponent],
      providers: [
        { provide: AcademicRecordsApi, useValue: api },
        { provide: LessonsApi, useValue: lessons },
        { provide: PeopleApi, useValue: people },
        {
          provide: AuthService,
          useValue: { context, contextChanged: changes, logout: () => of(true) },
        },
        { provide: Router, useValue: { navigate: () => Promise.resolve(true) } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AcademicRecordsComponent);
    c = fixture.componentInstance;
    await c.load();
  });
  async function startGrade(score: number | null = 0) {
    await c.begin('grades', 'create');
    c.draft.evaluationId = 'e';
    c.draft.studentId = 'a';
    c.draft.score = score;
  }
  it('AC-FR-010-01/02 accepts zero and maximum, rejects out of range and missing values before transport', async () => {
    await startGrade();
    api.create.and.returnValue(of(envelope(grade)));
    await c.submit(form);
    expect(api.create.calls.mostRecent().args[1].score).toBe(0);
    expect(c.state()).toBe('success');
    expect(c.open()).toBeTrue();
    for (const score of [-1, 6, null, NaN]) {
      c.close();
      await startGrade(score);
      api.create.calls.reset();
      await c.submit(form);
      expect(api.create).not.toHaveBeenCalled();
    }
    c.close();
    c.evaluations.set([{ ...evaluation, maxScore: 20 }]);
    await startGrade(20);
    api.create.and.returnValue(of(envelope({ ...grade, score: 20 })));
    api.get.and.returnValue(of(envelope({ ...grade, score: 20 })));
    await c.submit(form);
    expect(c.state()).toBe('success');
  });
  it('AC-FR-010-03 correction patches the existing identity with its version', async () => {
    await c.begin('grades', 'edit', grade);
    c.draft.score = 4;
    c.draft.reason = 'Correção';
    api.patch.and.returnValue(of(envelope({ ...grade, version: 2, score: 4 })));
    api.get.and.returnValue(of(envelope({ ...grade, version: 2, score: 4 })));
    await c.submit(form);
    expect(api.patch).toHaveBeenCalledWith('grades', 'g', { score: 4, reason: 'Correção' }, 1);
    expect(api.create).not.toHaveBeenCalled();
    expect(c.record?.id).toBe('g');
  });
  it('D-030 derives teacher from current authorized lesson and confirms the relation after writing', async () => {
    await c.begin('evaluations', 'create');
    c.draft.lessonId = 'l';
    await c.selectLesson();
    c.draft.type = 'Prova';
    c.draft.maxScore = 5;
    c.draft.teacherId = 'forged';
    await c.submit(form);
    expect(api.create.calls.mostRecent().args[1].teacherId).toBe('t');
    expect(lessons.get.calls.count()).toBe(2);
    expect(c.state()).toBe('success');
  });
  it('D-030 never confirms malformed evaluation or mismatching published teacher', async () => {
    await c.begin('evaluations', 'create');
    c.draft.lessonId = 'l';
    c.draft.type = 'Prova';
    c.draft.maxScore = 5;
    lessons.get.and.returnValue(
      of({ data: { ...lesson, teacherId: 'other' }, meta: { version: 1 } }),
    );
    await c.submit(form);
    expect(c.state()).toBe('unknown');
    expect(c.pending()).not.toBeNull();
  });
  it('D-039 rejects impossible dates, inconsistent weekdays and uncatalogued meetings; permits empty attendance', async () => {
    await c.begin('attendance-occurrences', 'create');
    c.draft.lessonId = 'l';
    c.draft.meeting = 'monday|08:00';
    for (const date of ['2026-02-30', '2026-10-20', '']) {
      c.draft.occurredOn = date;
      await c.submit(form);
      expect(api.create).not.toHaveBeenCalled();
    }
    c.draft.occurredOn = '2026-10-19';
    c.draft.meeting = 'monday|10:00';
    await c.submit(form);
    expect(api.create).not.toHaveBeenCalled();
    c.draft.meeting = 'monday|08:00';
    api.create.and.returnValue(of(envelope({ ...occurrence, presentStudentIds: [] })));
    api.get.and.returnValue(of(envelope({ ...occurrence, presentStudentIds: [] })));
    await c.submit(form);
    expect(api.create.calls.mostRecent().args[1].presentStudentIds).toEqual([]);
    expect(c.record?.id).toBe('o');
  });
  it('D-040 temporal correction preserves occurrence identity and excludes attendance snapshots', async () => {
    await c.begin('attendance-occurrences', 'edit', occurrence);
    c.draft.occurredOn = '2026-10-26';
    const current = { ...occurrence, occurredOn: '2026-10-26', version: 2 };
    api.patch.and.returnValue(of(envelope(current)));
    api.get.and.returnValue(of(envelope(current)));
    await c.submit(form);
    expect(api.patch).toHaveBeenCalledWith(
      'attendance-occurrences',
      'o',
      { occurredOn: '2026-10-26' },
      1,
    );
    expect(c.record?.id).toBe('o');
  });
  it('D-040 adjusts one present by PUT/DELETE and verifies published identity', async () => {
    await c.begin('attendance-occurrences', 'entries', occurrence);
    api.get.and.returnValue(
      of(envelope({ ...occurrence, version: 2, presentStudentIds: ['a', 'b'] })),
    );
    await c.entry('b', true);
    expect(api.entry).toHaveBeenCalledWith('o', 'b', true, 1);
    expect(api.patch).not.toHaveBeenCalled();
    expect(c.state()).toBe('success');
  });
  it('D-046 unknown creation stays pending when closed and cannot repeat before consultation', async () => {
    await startGrade();
    api.create.and.returnValue(fail(0));
    await c.submit(form);
    const key = c.pending()!.key;
    expect(c.state()).toBe('unknown');
    c.close();
    expect(c.pending()!.key).toBe(key);
    await c.begin('evaluations', 'create');
    expect(c.open()).toBeFalse();
    c.resume();
    await c.submit(form);
    expect(api.create.calls.count()).toBe(1);
    await c.check();
    expect(c.state()).toBe('verified');
    api.create.and.returnValue(of(envelope(grade)));
    api.get.and.returnValue(of(envelope(grade)));
    await c.review();
    expect(api.create.calls.mostRecent().args[2]).toBe(key);
    expect(c.state()).toBe('success');
  });
  it('D-046 stale conflict requires consultation and preserves original patch intent', async () => {
    await c.begin('grades', 'edit', grade);
    c.draft.score = 4;
    api.patch.and.returnValue(fail(409));
    await c.submit(form);
    expect(c.state()).toBe('conflict');
    api.get.and.returnValue(of(envelope({ ...grade, version: 3, score: 2 })));
    await c.check();
    await c.review();
    expect(c.record?.version).toBe(3);
    expect(c.draft.score).toBe(4);
    expect(c.state()).toBe('ready');
  });
  it('D-046 rejects invalid success payload as unknown and keeps pending', async () => {
    await startGrade();
    api.create.and.returnValue(of({ data: {} as RecordData, meta: { version: 1 } }));
    await c.submit(form);
    expect(c.state()).toBe('unknown');
    expect(c.pending()).not.toBeNull();
  });
  it('D-046 context expiration clears sensitive state and ignores delayed writes', async () => {
    await startGrade();
    const late = new Subject<Envelope>();
    api.create.and.returnValue(late);
    const writing = c.submit(form);
    context.set({ organizationId: 'B', role: 'student' });
    changes.next();
    late.next(envelope(grade));
    late.complete();
    await writing;
    expect(c.open()).toBeFalse();
    expect(c.pending()).toBeNull();
    expect(c.record).toBeNull();
    expect(c.grades()).toEqual([]);
    expect(c.draft.studentId).toBe('');
    expect(c.message()).toBe('');
  });
  it('AC permissions student cannot mutate and worker does not query', async () => {
    context.set({ organizationId: 'A', role: 'student' });
    await c.begin('grades', 'create');
    expect(c.open()).toBeFalse();
    await c.entry('a', true);
    expect(api.entry).not.toHaveBeenCalled();
    context.set({ organizationId: 'A', role: 'worker' });
    api.all.calls.reset();
    await c.load();
    expect(api.all).not.toHaveBeenCalled();
  });
  it('D-046 close discards confirmed draft and reopened edit reads current data', async () => {
    await c.begin('grades', 'edit', grade);
    c.draft.score = 4;
    c.close();
    expect(c.draft.score).toBeNull();
    api.get.and.returnValue(of(envelope({ ...grade, version: 5, score: 3 })));
    await c.begin('grades', 'edit', grade);
    expect(c.draft.score).toBe(3);
    expect(c.record?.version).toBe(5);
  });
  it('D-046 delayed edit response after closing cannot repopulate draft', async () => {
    const late = new Subject<Envelope>();
    api.get.and.returnValue(late);
    const opening = c.begin('grades', 'edit', grade);
    await Promise.resolve();
    c.close();
    late.next(envelope(grade));
    late.complete();
    await opening;
    expect(c.record).toBeNull();
    expect(c.draft.studentId).toBe('');
  });
  it('D-030/046 confirmed creation conflict permits revised intent only after current relation consultation', async () => {
    await c.begin('evaluations', 'create');
    c.draft.lessonId = 'l';
    c.draft.type = 'Prova';
    c.draft.maxScore = 5;
    api.create.and.returnValue(fail(409));
    await c.submit(form);
    const key = c.pending()!.key;
    lessons.get.and.returnValue(
      of({ data: { ...lesson, teacherId: 'new' }, meta: { version: 2 } }),
    );
    await c.check();
    api.create.calls.reset();
    await c.review();
    expect(api.create).not.toHaveBeenCalled();
    expect(c.pending()).toBeNull();
    expect(c.state()).toBe('ready');
    expect(c.draft.teacherId).toBe('new');
    api.create.and.returnValue(of(envelope({ ...evaluation, teacherId: 'new' })));
    api.get.and.returnValue(of(envelope({ ...evaluation, teacherId: 'new' })));
    await c.submit(form);
    expect(api.create.calls.mostRecent().args[2]).not.toBe(key);
    expect(api.create.calls.mostRecent().args[1].teacherId).toBe('new');
    expect(c.state()).toBe('success');
  });
  it('D-046 DELETE 204 confirms inactivation even when subsequent detail is deliberately hidden', async () => {
    await c.begin('grades', 'deactivate', grade);
    api.get.and.returnValue(fail(404));
    await c.deactivate();
    expect(c.state()).toBe('success');
    expect(c.pending()).toBeNull();
    expect(c.open()).toBeTrue();
  });
  it('D-046 unknown DELETE consults authorized collection; only matching inactive identity confirms', async () => {
    await c.begin('grades', 'deactivate', grade);
    api.deactivate.and.returnValue(fail(0));
    await c.deactivate();
    api.get.and.returnValue(fail(404));
    api.all.and.callFake((kind) => of(kind === 'grades' ? [] : [evaluation]));
    await c.check();
    expect(c.state()).toBe('unknown');
    expect(c.pending()).not.toBeNull();
    api.all.and.callFake((kind) =>
      of(kind === 'grades' ? [{ ...grade, state: 'inactive', version: 2 }] : [evaluation]),
    );
    await c.check();
    expect(c.state()).toBe('success');
    expect(api.deactivate.calls.count()).toBe(1);
  });
  it('AC-FR-009-02/FR-010 responsible teacher can confirm inactivation exposed by the API policy', async () => {
    context.set({ organizationId: 'A', role: 'teacher' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Inativar avaliação');
    await c.begin('evaluations', 'deactivate', evaluation);
    expect(c.open()).toBeTrue();
    await c.deactivate();
    expect(api.deactivate).toHaveBeenCalledWith('evaluations', 'e', 1);
    expect(c.state()).toBe('success');
  });
});
