import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { apiErrorInterceptor } from '../../core/interceptors/api-error.interceptor';
import { authInterceptor } from '../../core/interceptors/auth.interceptor';
import { AuthService } from '../../core/services/auth.service';
import { API_BASE_URL } from '../../core/tokens/api-base-url.token';
import type { AcademicAttempt } from '../../core/services/academic-participation-api.service';
import type { Offering } from '../academic-structure';
import type { Lesson } from '../lessons';
import type {
  AcademicDistribution,
  AcademicOccurrence,
  AcademicRecovery,
  AcademicResult,
  AcademicRosterEntry,
  Evaluation,
  Grade,
} from './academic-records.models';
import { AcademicRoutinePanelComponent } from './academic-routine-panel.component';

const base = 'http://academic-routine.test';
const url = (path: string) => base + '/api/v1/' + path;
const page = <T>(data: T[]) => ({ data, page: { next: null } });
const envelope = <T extends { version: number }>(data: T) => ({
  data,
  meta: { version: data.version },
});
const id = (number: number) => `00000000-1111-4111-8111-${String(number).padStart(12, '0')}`;
const studentId = id(1);
const student = { id: studentId, displayName: 'Lia Martins' };
const teacherId = id(2);
const lesson: Lesson = {
  id: id(3),
  version: 6,
  name: 'Álgebra',
  subjectId: id(4),
  teacherId,
  teacher: { id: teacherId, displayName: 'Rui Gomes' },
  students: [student],
  studentIds: [studentId],
  durationMinutes: 60,
  semester: 1,
  state: 'active',
  meetings: [{ id: id(5), weekday: 'monday', startTime: '09:00' }],
};
const offering: Offering = {
  id: id(6),
  version: 7,
  curriculumId: id(7),
  ordinal: 1,
  cohort: 'Turma A',
  calendar: { year: 2026, calendarPeriod: 1 },
  startsOn: '2026-02-01',
  endsOn: '2026-07-31',
  state: 'open',
  policyId: id(8),
  shiftId: id(9),
  subjects: [{ subjectId: lesson.subjectId, subjectName: 'Matemática', gradeCeiling: '10.00' }],
};
const evaluation: Evaluation = {
  id: id(10),
  version: 4,
  state: 'active',
  lessonId: lesson.id,
  teacherId,
  teacher: lesson.teacher,
  type: 'Prova 1',
  maxScore: 10,
  exactMaxScore: '10.00',
  applicationStatus: 'applied',
  assessedOn: '2026-06-01',
  appliedAt: '2026-06-01T10:00:00-03:00',
};
const attempt: AcademicAttempt = {
  id: id(11),
  version: 1,
  journeyId: id(12),
  offeringId: offering.id,
  lessonId: lesson.id,
  obligationId: id(13),
  studentId,
  destinationCurriculumId: offering.curriculumId,
  originCurriculumId: offering.curriculumId,
  participationFrom: offering.startsOn,
  localEvaluationIds: [evaluation.id],
  coveredEvaluationIds: [],
  state: 'active',
};
const occurrence: AcademicOccurrence = {
  id: id(14),
  version: 1,
  lessonId: lesson.id,
  occurredOn: '2026-06-01',
  meetingId: id(15),
  weekday: 'monday',
  startMinute: 480,
  endMinute: 540,
  state: 'realized',
  coverageVersion: 1,
};
const distribution: AcademicDistribution = {
  lessonId: lesson.id,
  gradeCeiling: '10.00',
  regularMaximumTotal: '10.00',
  complete: true,
  evaluations: [{ evaluationId: evaluation.id, version: evaluation.version, maximum: '10.00' }],
  offerings: [{ offeringId: offering.id, version: offering.version, minimumGradePercent: '65.00' }],
};

describe('Angular routine component and academic HTTP integration', () => {
  const distributionUrl = url('lessons/' + lesson.id + '/academic-distribution');
  const occurrencesUrl = url('academic/occurrences');
  const occurrenceUrl = occurrencesUrl + '/' + occurrence.id;
  const rosterUrl = occurrenceUrl + '/roster';
  const attemptUrl = url('academic/attempts');
  const offeringUrl = url('academic/offerings/' + offering.id);
  const resultsUrl = url('academic/journeys/' + attempt.journeyId + '/results');
  const marksUrl = url('attendance-occurrences');
  const batchUrl = url('evaluations/' + evaluation.id + '/grade-batches');
  const gradesUrl = url('grades');
  const recoveriesUrl = url('academic/recoveries');
  const recoveryHistoryUrl = attemptUrl + '/' + attempt.id + '/recoveries';
  const recoveryPolicyUrl = url('academic/policies/' + offering.policyId);
  const receiptsUrl = url('operation-receipts');
  const markId = id(20);
  const pending: AcademicRosterEntry = { studentId, attemptId: attempt.id, status: 'pending' };
  let f: ComponentFixture<AcademicRoutinePanelComponent>;
  let http: HttpTestingController;
  let root: HTMLElement;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [AcademicRoutinePanelComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withXhr(), withInterceptors([apiErrorInterceptor, authInterceptor])),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: base },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(AuthService).setSession({
      accessToken: 'synthetic-token',
      expiresIn: 900,
      context: { organizationId: id(99), role: 'master' },
    });
    f = TestBed.createComponent(AcademicRoutinePanelComponent);
    f.componentRef.setInput('role', 'master');
    f.componentRef.setInput('lesson', lesson);
    f.componentRef.setInput('evaluations', [evaluation]);
    root = f.nativeElement;
  });

  afterEach(() => http.verify());

  async function settle() {
    await f.whenStable();
    f.detectChanges();
  }

  function select(name: string, value: string) {
    const element = root.querySelector<HTMLSelectElement>('select[name="' + name + '"]')!;
    element.value = value;
    element.dispatchEvent(new Event('change'));
    f.detectChanges();
  }

  function button(label: string) {
    return [...root.querySelectorAll('button')].find(
      (candidate) => candidate.textContent?.trim() === label,
    )!;
  }

  async function openPanel(selectedAttempt = attempt, otherAttempts: AcademicAttempt[] = []) {
    f.detectChanges();
    http
      .expectOne(distributionUrl)
      .flush({ data: distribution, meta: { version: lesson.version } });
    http.expectOne((request) => request.url === occurrencesUrl).flush(page([occurrence]));
    await settle();
    http.expectOne(offeringUrl).flush(envelope(offering));
    await settle();
    const attempts = http.expectOne((request) => request.url === attemptUrl);
    expect(attempts.request.params.get('lessonId')).toBe(lesson.id);
    expect(attempts.request.params.get('offeringId')).toBe(offering.id);
    expect(attempts.request.params.has('state')).toBeFalse();
    expect(attempts.request.params.has('studentId')).toBeFalse();
    attempts.flush(page([selectedAttempt, ...otherAttempts]));
    await settle();
  }

  async function refreshMarking(
    records: AcademicRosterEntry[],
    offered: Offering,
    occurrences = [occurrence],
    grades?: Grade[],
    failAttempts = false,
  ) {
    let rosterReads = 0;
    for (let wave = 0; wave < 7; wave++) {
      await settle();
      for (const request of http.match((candidate) => candidate.method === 'GET')) {
        const path = request.request.url;
        if (occurrences.some((entry) => path === occurrencesUrl + '/' + entry.id + '/roster')) {
          rosterReads++;
          request.flush(page(records));
        } else if (path === occurrenceUrl) request.flush(envelope(occurrence));
        else if (path === distributionUrl) {
          request.flush({
            data: {
              ...distribution,
              offerings: [{ offeringId: offered.id, version: offered.version }],
            },
            meta: { version: lesson.version },
          });
        } else if (path === offeringUrl) request.flush(envelope(offered));
        else if (path === occurrencesUrl) request.flush(page(occurrences));
        else if (path === attemptUrl) {
          if (failAttempts) {
            request.flush(
              { error: { code: 'INTERNAL_ERROR', message: 'Falha temporária.' } },
              { status: 500, statusText: 'Internal Server Error' },
            );
          } else request.flush(page([attempt]));
        } else if (path === gradesUrl && grades) {
          expect(request.request.params.get('evaluationId')).toBe(evaluation.id);
          request.flush(page(grades));
        } else fail('GET inesperado: ' + path);
      }
    }
    await settle();
    return rosterReads;
  }

  it('F01-FR011 marca no encontro salvo e usa a versão obtida antes de corrigir', async () => {
    await openPanel();
    select('routineOccurrence', occurrence.id);
    http.expectOne((request) => request.url === rosterUrl).flush(page([pending]));
    await settle();
    expect(root.textContent).toContain('Marcação pendente');
    button('Marcar ausente').click();
    const create = http.expectOne(marksUrl);
    expect(create.request.method).toBe('POST');
    expect(create.request.body).toEqual({
      lessonId: lesson.id,
      studentId,
      occurredOn: occurrence.occurredOn,
      weekday: 'monday',
      startTime: '08:00',
      present: false,
      realizedOccurrenceId: occurrence.id,
    });
    create.flush(
      envelope({
        ...create.request.body,
        id: markId,
        version: 1,
        state: 'active',
        student,
      }),
      {
        status: 201,
        statusText: 'Created',
        headers: { 'Operation-Receipt': '/api/v1/operation-receipts/' + id(21) },
      },
    );
    const marked = {
      ...pending,
      status: 'recorded' as const,
      attendanceId: markId,
      attendanceVersion: 1,
      present: false,
    };
    await refreshMarking([marked], { ...offering, version: 8 });
    button('Marcar presente').click();
    const amend = http.expectOne(marksUrl + '/' + markId + '/entries/' + studentId);
    expect(amend.request.method).toBe('PUT');
    expect(amend.request.headers.get('If-Match')).toBe('"1"');
    expect(amend.request.headers.has('Idempotency-Key')).toBeTrue();
    amend.flush(null, {
      status: 204,
      statusText: 'No Content',
      headers: { 'Operation-Receipt': '/api/v1/operation-receipts/' + id(22) },
    });
    const rereads = await refreshMarking([{ ...marked, attendanceVersion: 2, present: true }], {
      ...offering,
      version: 9,
    });
    expect(rereads).toBeGreaterThan(0);
    expect(button('Marcar presente').disabled).toBeTrue();
  });

  it('F01-FR010/F011 renderiza frequência não apurável somente para a classificação explícita', async () => {
    const ended: AcademicAttempt = { ...attempt, state: 'ended', endedOn: '2026-05-31' };
    await openPanel(ended);
    expect(root.textContent).toContain('65.00%');
    expect(root.textContent).toContain('Desabilitado');
    const result: AcademicResult = {
      journeyId: ended.journeyId,
      obligationId: ended.obligationId,
      attemptId: ended.id,
      sourceKind: 'local',
      ceiling: '10.00',
      regularFinal: null,
      currentFinal: null,
      gradePercent: null,
      attendancePercent: null,
      status: 'pending',
    };
    select('routineResultAttempt', ended.id);
    http
      .expectOne((request) => request.url === resultsUrl)
      .flush(
        page([
          { ...result, attendanceStatus: 'not_assessable', presentCount: 0, realizedCount: 0 },
        ]),
      );
    await settle();
    expect(root.textContent).toContain('Não apurável');
    for (const scenario of [
      { fields: {}, label: 'Não informada' },
      { fields: { attendanceStatus: 'pending', realizedCount: 1 }, label: 'Pendente' },
      {
        fields: {
          attendanceStatus: 'calculated',
          attendancePercent: '50.00',
          realizedCount: 2,
          presentCount: 1,
        },
        label: '50.00%',
      },
    ]) {
      select('routineResultAttempt', '');
      select('routineResultAttempt', ended.id);
      http
        .expectOne((request) => request.url === resultsUrl)
        .flush(page([{ ...result, ...scenario.fields }]));
      await settle();
      const frequency = [...root.querySelectorAll('dt')].find(
        (label) => label.textContent?.trim() === 'Frequência',
      )!;
      expect(frequency.nextElementSibling?.textContent?.trim()).toBe(scenario.label);
    }
  });

  it('AC-001 mantém selecionada a realização aberta recebida de Aulas', async () => {
    const closed: Offering = {
      ...offering,
      id: id(27),
      cohort: 'Turma concluída',
      state: 'concluded',
      closedAt: '2026-12-02T12:00:00Z',
    };
    f.componentRef.setInput('entryOffering', offering);
    f.detectChanges();
    http.expectOne(distributionUrl).flush({
      data: {
        ...distribution,
        offerings: [
          { offeringId: closed.id, version: closed.version },
          ...distribution.offerings!,
        ],
      },
      meta: { version: lesson.version },
    });
    http.expectOne((request) => request.url === occurrencesUrl).flush(page([occurrence]));
    await settle();

    http.expectOne(url('academic/offerings/' + closed.id)).flush(envelope(closed));
    await settle();
    const read = http.expectOne((request) => request.url === attemptUrl);
    expect(read.request.params.get('lessonId')).toBe(lesson.id);
    expect(read.request.params.get('offeringId')).toBe(offering.id);
    read.flush(page([attempt]));
    await settle();

    const control = root.querySelector<HTMLSelectElement>('select[name="routineOffering"]')!;
    expect(Array.from(control.options, (option) => option.value)).toEqual([
      '', closed.id, offering.id,
    ]);
    expect(control.value).toBe(offering.id);
    expect(control.selectedOptions[0]?.textContent).toContain(offering.cohort);
  });

  it('F01-FR010 seleciona os mínimos vinculados a cada realização', async () => {
    const other: Offering = {
      ...offering, id: id(27), version: 3, cohort: 'Turma B', policyId: id(28),
      state: 'concluded', closedAt: '2026-12-02T12:00:00Z',
    };
    f.detectChanges();
    http.expectOne(distributionUrl).flush({
      data: {
        ...distribution,
        offerings: [
          ...distribution.offerings!,
          { offeringId: other.id, version: other.version, minimumAttendancePercent: '80.00' },
        ],
      },
      meta: { version: lesson.version },
    });
    http.expectOne((request) => request.url === occurrencesUrl).flush(page([occurrence]));
    await settle();
    http.expectOne(offeringUrl).flush(envelope(offering));
    http.expectOne(url('academic/offerings/' + other.id)).flush(envelope(other));
    await settle();
    select('routineOffering', offering.id);
    http.expectOne((request) => request.url === attemptUrl).flush(page([attempt]));
    await settle();
    expect(root.textContent).toContain('65.00%');
    expect(root.textContent).not.toContain('80.00%');
    expect(root.textContent).toContain('Uma realização vinculada já foi concluída');
    const occurrenceStart = root.querySelector<HTMLFieldSetElement>('fieldset[aria-label="Nova ocorrência"]');
    expect(occurrenceStart?.disabled).toBeTrue();
    http.expectNone((request) => request.method !== 'GET');
    select('routineOffering', other.id);
    const selected = http.expectOne((request) => request.url === attemptUrl);
    expect(selected.request.params.get('offeringId')).toBe(other.id);
    selected.flush(page([]));
    await settle();
    expect(root.textContent).not.toContain('65.00%');
    expect(root.textContent).toContain('80.00%');
  });

  it('F01-FR011 declara sem marcar e cancela uma ocorrência com versão', async () => {
    await openPanel();
    const date = root.querySelector<HTMLInputElement>('input[formControlName="occurredOn"]')!;
    date.value = '2026-06-08';
    date.dispatchEvent(new Event('input'));
    const meeting = root.querySelector<HTMLSelectElement>('select[formControlName="meetingId"]')!;
    meeting.value = lesson.meetings[0].id;
    meeting.dispatchEvent(new Event('change'));
    await settle();
    button('Declarar ocorrência').click();
    const declaration = http.expectOne(occurrencesUrl);
    expect(declaration.request.method).toBe('POST');
    expect(declaration.request.headers.has('Idempotency-Key')).toBeTrue();
    expect(declaration.request.body).toEqual({
      lessonId: lesson.id,
      lessonVersion: lesson.version,
      occurredOn: '2026-06-08',
      meetingId: lesson.meetings[0].id,
      state: 'realized',
    });
    const created = {
      ...occurrence,
      id: id(29),
      occurredOn: '2026-06-08',
      meetingId: lesson.meetings[0].id,
      startMinute: 540,
      endMinute: 600,
    };
    declaration.flush(envelope(created), {
      status: 201,
      statusText: 'Created',
      headers: { 'Operation-Receipt': '/api/v1/operation-receipts/' + id(30) },
    });
    await refreshMarking([pending], { ...offering, version: 8 }, [occurrence, created]);
    expect(root.textContent).toContain('Marcação pendente');
    http.expectNone(marksUrl);
    const reason = root.querySelector<HTMLInputElement>('input[formControlName="reason"]')!;
    reason.closest('details')!.open = true;
    reason.value = 'Encontro cancelado';
    reason.dispatchEvent(new Event('input'));
    await settle();
    button('Salvar situação').click();
    const cancellation = http.expectOne(occurrencesUrl + '/' + created.id + '/state');
    expect(cancellation.request.method).toBe('PUT');
    expect(cancellation.request.headers.get('If-Match')).toBe('"1"');
    expect(cancellation.request.body).toEqual({ state: 'cancelled', reason: 'Encontro cancelado' });
    const cancelled = { ...created, version: 2, state: 'cancelled' as const };
    cancellation.flush(envelope(cancelled), {
      headers: { 'Operation-Receipt': '/api/v1/operation-receipts/' + id(31) },
    });
    await refreshMarking([pending], { ...offering, version: 9 }, [occurrence, cancelled]);
    expect(button('Marcar presente')).toBeUndefined();
    expect(button('Marcar ausente')).toBeUndefined();
    http.expectNone(marksUrl);
  });

  it('F01-FR008/F018 limita distribuição e restaura o recálculo após conflito sem reenviar', async () => {
    f.componentRef.setInput('grades', [
      {
        id: id(24),
        version: 1,
        state: 'active',
        studentId,
        student,
        evaluationId: evaluation.id,
        attemptId: attempt.id,
        score: 9.995,
        exactScore: '9.995',
      },
    ]);
    await openPanel();
    const maximum = () =>
      root.querySelector<HTMLInputElement>('#routine-distribution-title ~ form input')!;
    const enter = async (value: string) => {
      maximum().value = value;
      maximum().dispatchEvent(new Event('input'));
      await settle();
    };
    await enter('11');
    expect(button('Salvar distribuição').disabled).toBeTrue();
    http.expectNone((request) => request.method === 'PUT');
    await enter('9');
    expect(button('Salvar distribuição').disabled).toBeFalse();
    expect(root.textContent).toContain('9.995 → 9.00');
    expect(root.textContent).toContain('Distribuição incompleta');
    button('Salvar distribuição').click();
    const update = http.expectOne(
      (request) => request.url === distributionUrl && request.method === 'PUT',
    );
    expect(update.request.headers.get('If-Match')).toBe('"6"');
    expect(update.request.body).toEqual({
      offeringVersions: [{ resourceId: offering.id, version: offering.version }],
      evaluations: [{ evaluationId: evaluation.id, version: evaluation.version, maximum: '9' }],
    });
    update.flush(
      { error: { code: 'VERSION_CONFLICT', message: 'A versão mudou.' } },
      { status: 409, statusText: 'Conflict' },
    );
    await settle();
    button('Recarregar e revisar').click();
    await refreshMarking([], { ...offering, version: 8 });
    expect(maximum().value).toBe('9');
    expect(button('Salvar distribuição').disabled).toBeFalse();
    expect(root.textContent).toContain('Alteração não aplicada.');
    http.expectNone((request) => request.method === 'PUT');
  });

  it('FEAT-021 AC-001 vincula a nota do lote à tentativa da realização selecionada', async () => {
    const selectedGrade: Grade = {
      id: id(24), version: 3, state: 'active', studentId, student,
      evaluationId: evaluation.id, attemptId: attempt.id, score: 7, exactScore: '7',
    };
    const otherGrade = {
      ...selectedGrade, id: id(25), attemptId: id(26), score: 2, exactScore: '2',
    };
    f.componentRef.setInput('grades', [selectedGrade, otherGrade]);
    await openPanel();
    select('batchEvaluation', evaluation.id);
    await settle();

    const score = root.querySelector<HTMLInputElement>('#routine-grade-batch-title + form input')!;
    expect(score).not.toBeNull();
    score.value = '8';
    score.dispatchEvent(new Event('input'));
    const save = button('Salvar lote');
    expect(save.getAttribute('matButton')).toBe('filled');
    expect(save.form?.contains(score)).toBeTrue();
    save.click();
    const command = http.expectOne(batchUrl);
    expect(command.request.body.items).toEqual([jasmine.objectContaining({
      attemptId: attempt.id,
      expected: { kind: 'existing', gradeId: selectedGrade.id, version: selectedGrade.version },
    })]);
    command.flush({ error: { code: 'VERSION_CONFLICT', message: 'Versão alterada.' } },
      { status: 409, statusText: 'Conflict' });
    await settle();
  });

  it('F01-FR009 relê a nota após conflito de lote e conserva o valor digitado', async () => {
    await openPanel();
    select('batchEvaluation', evaluation.id);
    await settle();
    const score = () =>
      root.querySelector<HTMLInputElement>('#routine-grade-batch-title + form input')!;
    score().value = '8.5';
    score().dispatchEvent(new Event('input'));
    button('Salvar lote').click();
    const stale = http.expectOne(batchUrl);
    expect(stale.request.body.items[0].expected).toEqual({ kind: 'absent' });
    stale.flush(
      { error: { code: 'VERSION_CONFLICT', message: 'A nota foi publicada em outro envio.' } },
      { status: 409, statusText: 'Conflict' },
    );
    await settle();
    const revisedOffering = { ...offering, version: 8 };
    button('Recarregar e revisar').click();
    await refreshMarking([], revisedOffering, [occurrence], undefined, true);
    expect(score().value).toBe('8.5');
    expect(button('Salvar lote').matches(':disabled')).toBeTrue();
    http.expectNone(batchUrl);

    button('Recarregar e revisar').click();
    const latestGrade: Grade = {
      id: id(24),
      version: 3,
      state: 'active',
      studentId,
      student,
      evaluationId: evaluation.id,
      attemptId: attempt.id,
      score: 7,
      exactScore: '7',
    };
    await refreshMarking([], revisedOffering, [occurrence], [latestGrade]);
    expect(score().value).toBe('8.5');
    expect(button('Salvar lote').matches(':disabled')).toBeFalse();
    http.expectNone(batchUrl);

    button('Salvar lote').click();
    const retry = http.expectOne(batchUrl);
    expect(retry.request.body.items[0]).toEqual({
      studentId,
      attemptId: attempt.id,
      score: '8.5',
      expected: { kind: 'existing', gradeId: latestGrade.id, version: latestGrade.version },
    });
    expect(retry.request.headers.get('Idempotency-Key')).not.toBe(
      stale.request.headers.get('Idempotency-Key'),
    );
    retry.flush(
      { error: { code: 'GRADE_BATCH_INVALID', message: 'Revise o lote.' } },
      { status: 422, statusText: 'Unprocessable Entity' },
    );
    await settle();
  });

  it('F01-FR009 mantém o valor quando um item é recusado e confirma o lote integral', async () => {
    await openPanel();
    select('batchEvaluation', evaluation.id);
    await settle();
    const score = root.querySelector<HTMLInputElement>('#routine-grade-batch-title + form input')!;
    const enter = (text: string) => {
      score.value = text;
      score.dispatchEvent(new Event('input'));
    };
    enter('11');
    button('Salvar lote').click();
    http.expectNone(batchUrl);
    enter('0');
    button('Salvar lote').click();
    http.expectOne(batchUrl).flush(
      {
        error: {
          code: 'GRADE_BATCH_INVALID',
          message: 'Corrija o item indicado.',
          details: { field: 'items[0].score', reason: 'NOT_ELIGIBLE' },
        },
      },
      { status: 422, statusText: 'Unprocessable Entity' },
    );
    await settle();
    expect(score.getAttribute('aria-invalid')).toBe('true');
    expect(score.value).toBe('0');
    expect(button('Salvar lote').disabled).toBeFalse();
    http.expectNone(batchUrl);
    button('Salvar lote').click();
    const committed = http.expectOne(batchUrl);
    const receiptId = id(26);
    committed.flush(
      {
        data: {
          evaluationId: evaluation.id,
          receiptId,
          grades: [
            {
              id: id(25),
              version: 1,
              state: 'active',
              studentId,
              student,
              evaluationId: evaluation.id,
              attemptId: attempt.id,
              score: 0,
              exactScore: '0',
            },
          ],
        },
        meta: { version: evaluation.version },
      },
      { headers: { 'Operation-Receipt': '/api/v1/operation-receipts/' + receiptId } },
    );
    await refreshMarking([], { ...offering, version: 8 }, [occurrence], [{
      id: id(25), version: 1, state: 'active', studentId, student, evaluationId: evaluation.id,
      attemptId: attempt.id, score: 0, exactScore: '0',
    }]);
    expect(root.textContent).toContain('Operação confirmada.');
    const savedScore = root.querySelector<HTMLInputElement>(
      '#routine-grade-batch-title + form input',
    )!;
    expect(savedScore.value).toBe('');
    http.expectNone(url('grades'));
  });

  it('F01-FR002/F009 mantém envio único e consulta a mesma chave após resultado desconhecido', async () => {
    await openPanel();
    select('batchEvaluation', evaluation.id);
    await settle();
    const score = root.querySelector<HTMLInputElement>('#routine-grade-batch-title + form input')!;
    score.value = '0';
    score.dispatchEvent(new Event('input'));
    button('Salvar lote').click();
    const sent = http.expectOne(batchUrl);
    expect(sent.request.method).toBe('POST');
    expect(sent.request.body).toEqual({
      lessonVersion: lesson.version,
      offeringVersions: [{ resourceId: offering.id, version: offering.version }],
      items: [{ studentId, attemptId: attempt.id, score: '0', expected: { kind: 'absent' } }],
    });
    const key = sent.request.headers.get('Idempotency-Key');
    sent.error(new ProgressEvent('error'));
    await settle();
    button('Consultar recibo').click();
    const lookup = http.expectOne((request) => request.url === url('operation-receipts'));
    expect(lookup.request.headers.get('Idempotency-Key')).toBe(key);
    expect(lookup.request.params.get('method')).toBe('POST');
    expect(lookup.request.params.get('path')).toBe(
      '/api/v1/evaluations/' + evaluation.id + '/grade-batches',
    );
    lookup.flush(
      { error: { code: 'RECEIPT_UNAVAILABLE', message: 'Recibo indisponível.' } },
      { status: 404, statusText: 'Not Found' },
    );
    await settle();
    expect(score.value).toBe('0');
    expect(button('Consultar recibo')).toBeDefined();
    http.expectNone(batchUrl);
    http.expectNone(url('grades'));

    button('Consultar recibo').click();
    const confirmed = http.expectOne((request) => request.url === receiptsUrl);
    const original: Grade = {
      id: id(25), version: 1, state: 'active', studentId, student, evaluationId: evaluation.id,
      attemptId: attempt.id, score: 0, exactScore: '0',
    };
    confirmed.flush({ data: {
      receiptId: id(26), state: 'committed', operationId: 'writeAtomicGradeBatch',
      committedAt: '2026-11-28T12:00:00Z', expiresAt: '2026-11-29T12:00:00Z',
      resourceIds: [evaluation.id, attempt.id], result: { evaluationId: evaluation.id, grades: [original] },
    }, meta: { version: 1 } });
    await settle();
    http.expectOne((request) => request.url === occurrencesUrl).flush(page([occurrence]));
    http.expectOne(distributionUrl).flush(
      { error: { code: 'TEMPORARY', message: 'Falha temporária.' } },
      { status: 503, statusText: 'Service Unavailable' },
    );
    await settle();
    await settle();
    expect(root.textContent).toContain('Operação confirmada. A atualização dos dados vigentes segue pendente.');
    expect(score.value).toBe('0');
    expect(button('Salvar lote').matches(':disabled')).toBeTrue();
    button('Atualizar dados vigentes').click();
    await refreshMarking([], { ...offering, version: 8 }, [occurrence], [{
      ...original, version: 2, score: 3, exactScore: '3',
    }]);
    const current = root.querySelector<HTMLInputElement>('#routine-grade-batch-title + form input')!;
    expect(current.value).toBe('');
    expect(current.placeholder).toBe('Nota registrada: 3');
    http.expectNone(receiptsUrl);
    http.expectNone(batchUrl);
  });

  const regularResult: AcademicResult = {
    journeyId: attempt.journeyId,
    obligationId: attempt.obligationId,
    attemptId: attempt.id,
    sourceKind: 'local',
    ceiling: '10.00',
    regularFinal: '6.00',
    currentFinal: '6.00',
    gradePercent: '60.00',
    attendancePercent: null,
    status: 'failed',
  };
  it('requests the selected attempt when two attempts share an obligation', async () => {
    const historical: AcademicAttempt = { ...attempt, id: id(35), state: 'ended', endedOn: '2026-05-31' };
    await openPanel(historical, [attempt]);

    select('routineResultAttempt', historical.id);
    const first = http.expectOne((request) => request.url === resultsUrl);
    expect(first.request.params.get('attemptId')).toBe(historical.id);
    first.flush(page([{
      ...regularResult,
      attemptId: historical.id,
      regularFinal: '4.00',
      currentFinal: '4.00',
    }]));
    await settle();
    expect(root.textContent).toContain('4.00 / 10.00');

    select('routineResultAttempt', attempt.id);
    const second = http.expectOne((request) => request.url === resultsUrl);
    expect(second.request.params.get('attemptId')).toBe(attempt.id);
    second.flush(page([regularResult]));
    await settle();
    expect(root.textContent).toContain('6.00 / 10.00');
    expect(root.textContent).not.toContain('4.00 / 10.00');
  });

  const recoveryResult: AcademicRecovery = {
    id: id(36),
    version: 1,
    attemptId: attempt.id,
    mode: 'replace_lowest',
    maximum: '100',
    score: '80',
    targetEvaluationId: evaluation.id,
    convertedScore: '8.00',
    beforeFinal: '6.00',
    currentFinal: '8.00',
    applied: true,
    createdAt: '2026-06-09T13:00:00.000Z',
  };

  function recoveryDialog() {
    return root.querySelector<HTMLDialogElement>('dialog#routine-recovery')!;
  }

  function recoveryField(name: 'maximum' | 'score') {
    return recoveryDialog().querySelector<HTMLInputElement>('input[formControlName="' + name + '"]')!;
  }

  function fillRecovery(maximum: string, score: string) {
    for (const [name, value] of [
      ['maximum', maximum],
      ['score', score],
    ] as const) {
      const field = recoveryField(name);
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
    f.detectChanges();
  }

  function flushRecoveryReads(
    mode: AcademicRecovery['mode'] | 'none' = 'replace_lowest',
    rows: AcademicRecovery[] = [],
  ) {
    const history = http.expectOne((request) => request.url === recoveryHistoryUrl);
    expect(history.request.method).toBe('GET');
    expect(history.request.params.get('page[size]')).toBe('100');
    history.flush(page(rows));
    http.expectOne(recoveryPolicyUrl).flush(
      envelope({
        id: offering.policyId,
        version: 1,
        requireGrade: true,
        minimumGradePercent: '65.00',
        requireAttendance: false,
        recoveryMode: mode,
        createdAt: '2026-02-01T00:00:00.000Z',
      }),
      { headers: { ETag: '"1"' } },
    );
  }

  async function showRecovery(mode: AcademicRecovery['mode'] | 'none' = 'replace_lowest') {
    select('routineResultAttempt', attempt.id);
    http.expectOne((request) => request.url === resultsUrl).flush(page([regularResult]));
    await settle();
    button('Recuperação').focus();
    button('Recuperação').click();
    flushRecoveryReads(mode);
    await settle();
    expect(recoveryDialog().open).toBeTrue();
  }

  async function reloadRecoveryScope(
    current: AcademicResult,
    currentAttempt: AcademicAttempt,
    offered: Offering,
    evaluationVersion: number,
  ) {
    http.expectOne(distributionUrl).flush({
      data: {
        ...distribution,
        evaluations: [{ ...distribution.evaluations[0], version: evaluationVersion }],
        offerings: [{ offeringId: offered.id, version: offered.version }],
      },
      meta: { version: lesson.version },
    });
    http.expectOne((request) => request.url === occurrencesUrl).flush(page([occurrence]));
    await settle();
    http.expectOne(offeringUrl).flush(envelope(offered));
    await settle();
    http.expectOne((request) => request.url === attemptUrl).flush(page([currentAttempt]));
    await settle();
    http.expectOne((request) => request.url === resultsUrl).flush(page([current]));
    await settle();
  }

  it('DESIGN-POST-01 mantém o recibo da recuperação imediatamente acessível após fechar', async () => {
    const neighbor: AcademicAttempt = { ...attempt, id: id(35), journeyId: id(34) };
    await openPanel(attempt, [neighbor]);
    expect(button('Recuperação')).toBeUndefined();
    await showRecovery();
    fillRecovery('100', '101');
    expect(button('Salvar recuperação').disabled).toBeTrue();
    http.expectNone(recoveriesUrl);
    fillRecovery('100', '80');
    expect(recoveryDialog().textContent).toContain('80.00%');
    const save = button('Salvar recuperação');
    expect(save.getAttribute('matButton')).toBe('filled');
    expect(save.form?.id).toBe('routine-recovery-form');
    save.click();
    const sent = http.expectOne(recoveriesUrl);
    const key = sent.request.headers.get('Idempotency-Key');
    expect(key).toEqual(jasmine.any(String));
    expect(sent.request.method).toBe('POST');
    expect(sent.request.headers.has('If-Match')).toBeFalse();
    expect(sent.request.body).toEqual({
      maximum: '100',
      score: '80',
      attemptId: attempt.id,
      attemptVersion: attempt.version,
      evaluationVersions: [{ resourceId: evaluation.id, version: evaluation.version }],
    });
    sent.error(new ProgressEvent('error'));
    await settle();

    recoveryDialog().querySelector<HTMLButtonElement>('.close-button')!.click();
    await settle();
    expect(recoveryDialog().open).toBeFalse();
    const retryLookup = button('Consultar recibo');
    expect(retryLookup.closest('dialog')).toBeNull();
    expect(retryLookup.disabled).toBeFalse();
    expect(root.ownerDocument.activeElement).toBe(retryLookup);
    for (const name of ['routineOffering', 'routineResultAttempt']) {
      const picker = root.querySelector<HTMLSelectElement>('select[name="' + name + '"]')!;
      expect(picker.disabled).toBeTrue();
    }
    f.componentRef.setInput('lesson', null);
    f.componentRef.setInput('recordsVersion', 1);
    await settle();
    http.expectNone(distributionUrl);
    expect(button('Consultar recibo')).toBe(retryLookup);
    f.componentRef.setInput('lesson', lesson);
    await settle();
    const lookup = () => {
      button('Consultar recibo').click();
      const receipt = http.expectOne((request) => request.url === receiptsUrl);
      expect(receipt.request.method).toBe('GET');
      expect(receipt.request.headers.get('Idempotency-Key')).toBe(key);
      expect(receipt.request.params.get('method')).toBe('POST');
      expect(receipt.request.params.get('path')).toBe('/api/v1/academic/recoveries');
      return receipt;
    };
    lookup().flush(
      { error: { code: 'RECEIPT_UNAVAILABLE', message: 'Recibo indisponível.' } },
      { status: 404, statusText: 'Not Found' },
    );
    await settle();
    expect(button('Consultar recibo').disabled).toBeFalse();
    expect(root.textContent).toContain('Resultado desconhecido');
    expect(root.textContent).not.toContain('Alteração não aplicada');
    http.expectNone(recoveriesUrl);

    lookup().flush(
      {
        data: {
          receiptId: id(37),
          operationId: 'recordAcademicRecovery',
          state: 'committed',
          committedAt: recoveryResult.createdAt,
          expiresAt: '2026-06-10T13:00:00.000Z',
          resourceIds: [attempt.id, recoveryResult.id],
          result: recoveryResult,
        },
        meta: { version: 1 },
      },
      { headers: { ETag: '"1"' } },
    );
    await settle();
    await reloadRecoveryScope(
      {
        ...regularResult,
        currentFinal: '8.00',
        gradePercent: '80.00',
        recoveryScore: '80',
        status: 'approved',
      },
      { ...attempt, version: 2 },
      { ...offering, version: 8 },
      evaluation.version,
    );
    expect(root.textContent).toContain('Operação confirmada.');
    expect(root.textContent).toContain('8.00 / 10.00');
    expect(recoveryDialog().open).toBeFalse();
    expect(button('Consultar recibo')).toBeUndefined();
    http.expectNone(recoveriesUrl);
  });

  it('DESIGN-CP6-01 restaura a recuperação recusada com os valores e precondições atuais', async () => {
    await openPanel();
    await showRecovery('replace_final');
    fillRecovery('100', '80');
    button('Salvar recuperação').click();
    const stale = http.expectOne(recoveriesUrl);
    stale.flush(
      { error: { code: 'VERSION_CONFLICT', message: 'A versão mudou.' } },
      { status: 409, statusText: 'Conflict' },
    );
    await settle();
    recoveryDialog().querySelector<HTMLButtonElement>('.close-button')!.click();
    await settle();
    button('Recarregar e revisar').click();
    await reloadRecoveryScope(
      regularResult,
      { ...attempt, version: 3 },
      { ...offering, version: 9 },
      evaluation.version + 1,
    );
    // Conflict recovery reopens the modal after the joined scope refresh.
    await settle();
    expect(recoveryDialog().open).toBeTrue();
    flushRecoveryReads('replace_final');
    await settle();
    expect(recoveryDialog().open).toBeTrue();
    expect(recoveryField('maximum').value).toBe('100');
    expect(recoveryField('score').value).toBe('80');
    expect(recoveryDialog().textContent).toContain('Substituição da final');
    expect(recoveryDialog().textContent).toContain('Nota convertida: 8.00 / 10.00');
    expect(button('Salvar recuperação').disabled).toBeFalse();
    expect(button('Recarregar e revisar')).toBeUndefined();
    expect(button('Consultar recibo')).toBeUndefined();
    http.expectNone(recoveriesUrl);

    button('Salvar recuperação').click();
    const retry = http.expectOne(recoveriesUrl);
    expect(retry.request.headers.get('Idempotency-Key')).not.toBe(
      stale.request.headers.get('Idempotency-Key'),
    );
    expect(retry.request.body).toEqual({
      ...stale.request.body,
      attemptVersion: 3,
      evaluationVersions: [{ resourceId: evaluation.id, version: evaluation.version + 1 }],
    });
    retry.flush(
      { data: { ...recoveryResult, mode: 'replace_final' }, meta: { version: 3 } },
      {
        status: 201,
        statusText: 'Created',
        headers: { ETag: '"3"', 'Operation-Receipt': '/api/v1/operation-receipts/' + id(37) },
      },
    );
    await settle();
    expect(recoveryDialog().textContent).toContain('Resultado desconhecido');
    expect(button('Consultar recibo')).toBeDefined();
    http.expectNone(recoveriesUrl);
  });

  it('mantém a recuperação aberta após a confirmação direta com feedback e sem rascunho', async () => {
    await openPanel();
    await showRecovery();
    fillRecovery('100', '80');
    button('Salvar recuperação').click();
    http.expectOne(recoveriesUrl).flush(
      { data: recoveryResult, meta: { version: 2 } },
      {
        status: 201,
        statusText: 'Created',
        headers: { ETag: '"2"', 'Operation-Receipt': '/api/v1/operation-receipts/' + id(37) },
      },
    );
    await settle();
    await reloadRecoveryScope(
      { ...regularResult, currentFinal: '8.00', recoveryScore: '80' },
      { ...attempt, version: 2 },
      { ...offering, version: 8 },
      evaluation.version,
    );
    expect(recoveryDialog().open).toBeTrue();
    await settle();
    flushRecoveryReads('replace_lowest', [recoveryResult]);
    await settle();

    expect(recoveryDialog().textContent).toContain('Operação confirmada.');
    expect(recoveryDialog().textContent).toContain('Melhoria aplicada');
    expect(recoveryField('score').value).toBe('');
    expect(button('Salvar recuperação').disabled).toBeTrue();
    recoveryDialog().querySelector<HTMLButtonElement>('.close-button')!.click();
    await settle();
    expect(recoveryDialog().open).toBeFalse();
    http.expectNone(recoveriesUrl);
  });

  for (const mode of ['none', 'replace_final'] as const) {
    it('FEAT-021 AC-001 usa a política histórica do professor com histórico vazio: ' + mode, async () => {
      TestBed.inject(AuthService).setSession({
        accessToken: 'synthetic-token', expiresIn: 900,
        context: { organizationId: id(99), role: 'teacher' },
      });
      f.componentRef.setInput('role', 'teacher');
      await openPanel();
      await showRecovery(mode);

      if (mode === 'none') {
        expect(recoveryDialog().textContent).toContain('Sem recuperação');
        expect(button('Salvar recuperação')).toBeUndefined();
      } else {
        expect(button('Salvar recuperação')).toBeDefined();
      }
      http.expectNone(recoveriesUrl);
    });
  }

  it('F01-FR012 respeita política sem recuperação e limpa histórico ao perder autoridade', async () => {
    const other: AcademicAttempt = { ...attempt, id: id(35), journeyId: id(34) };
    await openPanel(attempt, [other]);
    await showRecovery('none');
    expect(recoveryDialog().textContent).toContain('Sem recuperação');
    expect(button('Salvar recuperação')).toBeUndefined();
    http.expectNone(recoveriesUrl);
    recoveryDialog().querySelector<HTMLButtonElement>('.close-button')!.click();
    await settle();

    button('Recuperação').click();
    flushRecoveryReads('replace_lowest', [
      {
        ...recoveryResult,
        id: id(38),
        score: '50',
        convertedScore: '5.00',
        currentFinal: '6.00',
        applied: false,
      },
      {
        ...recoveryResult,
        id: id(39),
        score: '60',
        convertedScore: '6.00',
        currentFinal: '6.00',
        applied: false,
      },
      recoveryResult,
    ]);
    await settle();
    expect(recoveryDialog().textContent).toContain('Substituição do menor aproveitamento');
    const historyRows = [...recoveryDialog().querySelectorAll('li.record')];
    expect(historyRows.length).toBe(3);
    expect(historyRows[0].textContent).toContain('50 / 100 → 5.00');
    expect(historyRows[0].textContent).toContain('Final anterior preservada');
    expect(historyRows[1].textContent).toContain('60 / 100 → 6.00');
    expect(historyRows[1].textContent).toContain('Final anterior preservada');
    expect(historyRows[2].textContent).toContain('Melhoria aplicada');

    recoveryDialog().querySelector<HTMLButtonElement>('.close-button')!.click();
    await settle();
    button('Recuperação').click();
    const history = http.expectOne((request) => request.url === recoveryHistoryUrl);
    const policy = http.expectOne(recoveryPolicyUrl);
    const auth = TestBed.inject(AuthService);
    f.componentRef.setInput('lesson', null);
    auth.setSession({
      accessToken: 'new-context-token',
      expiresIn: 900,
      context: { organizationId: id(98), role: 'student' },
    });
    f.componentRef.setInput('role', 'student');
    await settle();
    expect(history.cancelled).toBeTrue();
    expect(policy.cancelled).toBeTrue();
    expect(root.querySelector<HTMLDialogElement>('dialog#routine-recovery')?.open ?? false)
      .toBeFalse();
    expect(root.textContent).not.toContain('Melhoria aplicada');
    expect(button('Salvar recuperação')).toBeUndefined();
    http.expectNone(recoveriesUrl);
  });

});
