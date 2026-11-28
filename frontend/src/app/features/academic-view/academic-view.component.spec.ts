import { TestBed, ComponentFixture } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { of, Subject, throwError } from 'rxjs';
import { AcademicViewComponent } from './academic-view.component';
import {
  AcademicPage,
  AcademicRow,
  AcademicViewApi,
  InvalidAcademicResponse,
} from './academic-view-api.service';
import { AcademicOperationReceipts } from '../../core/services/academic-operation-receipts.service';
import { AuthService } from '../../core/services/auth.service';
import { SidebarComponent } from '../../core/layout/sidebar/sidebar.component';
import { routes } from '../../app.routes';
const row: AcademicRow = {
  rowId: 'l:a:e',
  lesson: { id: 'l', name: 'Matemática', semester: 2, meetings: [] },
  student: { id: 'a', displayName: 'Aluno sintético' },
  evaluation: { id: 'e', type: 'Prova', maxScore: 5 },
  grade: { id: 'g', score: 0 },
  attendance: { occurrenceCount: 2, presentCount: 1 },
};
const page = (data = [row], next: string | null = null): AcademicPage => ({
  data,
  page: { next },
  period: { dateFrom: '2026-10-01', dateTo: '2026-10-17', scope: 'attendance-only' },
});
describe('FEAT-008 contextual academic query', () => {
  let fixture: ComponentFixture<AcademicViewComponent>,
    c: AcademicViewComponent,
    api: jasmine.SpyObj<AcademicViewApi>,
    changes: Subject<void>,
    context: ReturnType<typeof signal<{ organizationId: string; role: string } | null>>;
  beforeEach(async () => {
    context = signal<{ organizationId: string; role: string } | null>({
      organizationId: 'A',
      role: 'master',
    });
    changes = new Subject<void>();
    api = jasmine.createSpyObj('academic view', ['query']);
    api.query.and.returnValue(of(page()));
    await TestBed.configureTestingModule({
      imports: [AcademicViewComponent, SidebarComponent],
      providers: [
        provideRouter(routes),
        { provide: AcademicViewApi, useValue: api },
        { provide: AcademicOperationReceipts, useValue: {} },
        { provide: AuthService, useValue: { context, contextChanged: changes, generation: 0 } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AcademicViewComponent);
    c = fixture.componentInstance;
    c.form.setValue({ dateFrom: '2026-10-01', dateTo: '2026-10-17' });
  });
  it('AC-FR-012-01/02/03 queries each academic reader without identity or role parameters', () => {
    for (const role of ['master', 'administrator', 'teacher', 'student']) {
      context.set({ organizationId: 'A', role });
      c.consult();
      expect(c.state()).toBe('result');
      expect(api.query.calls.mostRecent().args).toEqual([
        { dateFrom: '2026-10-01', dateTo: '2026-10-17' },
        undefined,
      ]);
    }
  });
  it('D-041/042 renders student identity, zero/null and attendance scope without multiplying totals', () => {
    api.query.and.returnValue(
      of(
        page([
          row,
          {
            ...row,
            rowId: 'l:a:e2',
            evaluation: { id: 'e2', type: 'Atividade', maxScore: 20 },
            grade: null,
          },
        ]),
      ),
    );
    c.consult();
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Aluno sintético · a');
    expect(text).toContain('0 / 5');
    expect(text).toContain('Sem nota');
    expect(text).toContain('somente as presenças');
    expect(text).toContain('situação vigente');
    expect(fixture.nativeElement.querySelectorAll('tbody tr').length).toBe(2);
  });
  it('D-042 distinguishes no occurrence, no student and no evaluation', () => {
    api.query.and.returnValue(
      of(
        page([
          { ...row, attendance: { occurrenceCount: 0, presentCount: 0 } },
          { ...row, rowId: 'empty', student: null, grade: null, evaluation: null },
        ]),
      ),
    );
    c.consult();
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Sem ocorrências no período');
    expect(text).toContain('Sem aluno vinculado');
    expect(text).toContain('Sem avaliação');
  });
  it('AC-FR-012-04 only valid successful empty response produces empty state', () => {
    api.query.and.returnValue(of(page([])));
    c.consult();
    expect(c.state()).toBe('empty');
    api.query.and.returnValue(throwError(() => new InvalidAcademicResponse()));
    c.consult();
    expect(c.state()).toBe('unknown');
    expect(c.rows()).toEqual([]);
  });
  it('D-041 rejects missing, impossible and reversed dates but accepts a single day', () => {
    for (const [from, to] of [
      ['', '2026-10-17'],
      ['2026-02-30', '2026-10-17'],
      ['2026-10-18', '2026-10-17'],
    ]) {
      c.form.setValue({ dateFrom: from, dateTo: to });
      c.consult();
      expect(c.state()).toBe('invalid');
    }
    expect(api.query).not.toHaveBeenCalled();
    c.form.setValue({ dateFrom: '2026-10-17', dateTo: '2026-10-17' });
    c.consult();
    expect(api.query).toHaveBeenCalled();
  });
  it('D-041 pages on same interval and replaces rows instead of mixing pages', () => {
    api.query.and.returnValue(of(page([row], 'opaque')));
    c.consult();
    api.query.and.returnValue(of(page([{ ...row, rowId: 'last' }])));
    c.nextPage();
    expect(api.query.calls.mostRecent().args).toEqual([
      { dateFrom: '2026-10-01', dateTo: '2026-10-17' },
      'opaque',
    ]);
    expect(c.rows().map((x) => x.rowId)).toEqual(['last']);
    expect(c.next()).toBeNull();
  });
  it('AC-FR-012-04 cancels pending filter request and ignores later response', () => {
    const late = new Subject<AcademicPage>();
    api.query.and.returnValue(late);
    c.consult();
    expect(late.observed).toBeTrue();
    c.form.controls.dateFrom.setValue('2026-10-02');
    expect(late.observed).toBeFalse();
    late.next(page());
    expect(c.rows()).toEqual([]);
    expect(c.next()).toBeNull();
    expect(c.state()).toBe('ready');
  });
  it('AC-FR-012-04 context expiration cancels old requests and clears sensitive state', () => {
    const late = new Subject<AcademicPage>();
    api.query.and.returnValue(late);
    c.consult();
    context.set(null);
    changes.next();
    late.next(page());
    expect(late.observed).toBeFalse();
    expect(c.rows()).toEqual([]);
    expect(c.form.controls.dateFrom.value).toBe('');
    expect(c.form.controls.dateTo.value).toBe('');
    expect(c.state()).toBe('expired');
  });
  it('AC-FR-012-04 ignores response after organization or role changed without notification', () => {
    const late = new Subject<AcademicPage>();
    api.query.and.returnValue(late);
    c.consult();
    context.set({ organizationId: 'B', role: 'student' });
    late.next(page());
    expect(c.rows()).toEqual([]);
    expect(c.next()).toBeNull();
  });
  it('D-041 prevents double next requests while loading and clears previous rows', () => {
    api.query.and.returnValue(of(page([row], 'next')));
    c.consult();
    const late = new Subject<AcademicPage>();
    api.query.and.returnValue(late);
    c.nextPage();
    c.nextPage();
    expect(api.query.calls.count()).toBe(2);
    expect(c.rows()).toEqual([]);
    expect(c.state()).toBe('loading');
  });
  it('AC-FR-012-04 refusal, error and expiry remain distinct and clear former data', () => {
    for (const status of [403, 404, 0, 500, 401]) {
      api.query.and.returnValue(of(page([row], 'next')));
      c.consult();
      api.query.and.returnValue(throwError(() => new HttpErrorResponse({ status })));
      c.nextPage();
      expect(c.state()).toBe(
        status === 401 ? 'expired' : status === 403 || status === 404 ? 'denied' : 'error',
      );
      expect(c.rows()).toEqual([]);
      expect(c.next()).toBeNull();
    }
  });
  it('D-041 conflict invalidates cursor and requires fresh consultation from page one', () => {
    api.query.and.returnValue(of(page([row], 'old')));
    c.consult();
    api.query.and.returnValue(throwError(() => new HttpErrorResponse({ status: 409 })));
    c.nextPage();
    expect(c.state()).toBe('conflict');
    expect(c.rows()).toEqual([]);
    expect(c.next()).toBeNull();
    c.nextPage();
    expect(api.query.calls.count()).toBe(2);
    api.query.and.returnValue(of(page()));
    c.consult();
    expect(api.query.calls.mostRecent().args[1]).toBeUndefined();
  });
  it('AC-FR-012-04 collaborator has no query control, transport or navigation entry', () => {
    context.set({ organizationId: 'A', role: 'worker' });
    c.consult();
    fixture.detectChanges();
    expect(api.query).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('form')).toBeNull();
    const sidebar = TestBed.createComponent(SidebarComponent);
    sidebar.detectChanges();
    expect(sidebar.nativeElement.querySelector('[href="/consulta-academica"]')).toBeNull();
  });
  it('D-041 integrates real lazy route and preserves previous academic navigation', async () => {
    const route = routes
      .find((r) => r.path === '')
      ?.children?.find((r) => r.path === 'consulta-academica');
    expect(await route?.loadComponent?.()).toBe(AcademicViewComponent);
    for (const role of ['master', 'administrator', 'teacher', 'student']) {
      context.set({ organizationId: 'A', role });
      const sidebar = TestBed.createComponent(SidebarComponent);
      sidebar.detectChanges();
      for (const destination of [
        'consulta-academica',
        'academic-records',
        'schedules',
        'lessons',
        'academic-structure',
        'profile',
      ]) {
        expect(sidebar.nativeElement.querySelector('[href="/' + destination + '"]')).not.toBeNull();
      }
      expect(sidebar.nativeElement.querySelector('[href="/eventos"]')).not.toBeNull();
      sidebar.destroy();
    }
  });
  it('BR-001 shows the current organization and role and removes the old context on expiry', () => {
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-context-badge').textContent).toContain(
      'A · master',
    );
    context.set({ organizationId: 'B', role: 'student' });
    changes.next();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-context-badge').textContent).toContain(
      'B · student',
    );
    expect(fixture.nativeElement.querySelector('app-context-badge').textContent).not.toContain(
      'master',
    );
    context.set(null);
    changes.next();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-context-badge')).toBeNull();
  });
  it('AC-FR-012-04 destruction cancels pending requests', () => {
    const late = new Subject<AcademicPage>();
    api.query.and.returnValue(late);
    c.consult();
    fixture.destroy();
    expect(late.observed).toBeFalse();
  });
});
