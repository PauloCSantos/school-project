import { Injectable, DestroyRef, computed, inject, signal } from '@angular/core';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, firstValueFrom, forkJoin, takeUntil } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import { LessonsApi, Lesson } from '../lessons';
import { DisplayReference } from '../users';
import { AcademicRecordsApi } from './academic-records-api.service';
import {
  AcademicRecord,
  AttendanceOccurrence,
  Evaluation,
  Grade,
  Kind,
  Writes,
  Patches,
  isEvaluation,
  isGrade,
  isAttendance,
} from './academic-records.models';
export type Mode = 'create' | 'edit' | 'deactivate' | 'entries';
type State = 'ready' | 'saving' | 'checking' | 'unknown' | 'conflict' | 'verified' | 'success';
type Pending = {
  kind: Kind;
  mode: Mode;
  record: AcademicRecord | null;
  body: Writes[Kind] | Patches[Kind];
  key: string;
  target?: string;
  add?: boolean;
  resultId?: string;
  refused?: boolean;
};
@Injectable()
export class AcademicRecordsCoordinator {
  readonly api = inject(AcademicRecordsApi);
  private readonly destroyRef = inject(DestroyRef);
  private request<T>(request: Observable<T>) {
    return firstValueFrom(
      request.pipe(takeUntil(this.auth.contextChanged), takeUntilDestroyed(this.destroyRef)),
    );
  }
  private readonly lessonApi = inject(LessonsApi);
  readonly auth = inject(AuthService);
  readonly allowed = computed(() =>
    ['master', 'administrator', 'teacher', 'student'].includes(this.auth.context()?.role ?? ''),
  );
  readonly manager = computed(() =>
    ['master', 'administrator'].includes(this.auth.context()?.role ?? ''),
  );
  readonly writer = computed(() => this.manager() || this.auth.context()?.role === 'teacher');
  readonly lessons = signal<Lesson[]>([]);
  readonly evaluations = signal<Evaluation[]>([]);
  readonly grades = signal<Grade[]>([]);
  readonly occurrences = signal<AttendanceOccurrence[]>([]);
  readonly loading = signal(false);
  readonly modalLoading = signal(false);
  readonly error = signal('');
  readonly message = signal('');
  readonly open = signal(false);
  readonly state = signal<State>('ready');
  readonly pending = signal<Pending | null>(null);
  readonly locked = computed(() => this.modalLoading() || this.state() !== 'ready');
  readonly days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  readonly dayNames: Record<string, string> = {
    monday: 'Segunda-feira',
    tuesday: 'Terça-feira',
    wednesday: 'Quarta-feira',
    thursday: 'Quinta-feira',
    friday: 'Sexta-feira',
    saturday: 'Sábado',
    sunday: 'Domingo',
  };
  kind: Kind = 'evaluations';
  mode: Mode = 'create';
  record: AcademicRecord | null = null;
  readonly evaluationForm = new FormGroup({
    lessonId: new FormControl('', { nonNullable: true, validators: Validators.required }),
    type: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(100)],
    }),
    maxScore: new FormControl<number | null>(null, [
      Validators.required,
      Validators.min(Number.MIN_VALUE),
    ]),
  });
  readonly gradeForm = new FormGroup({
    evaluationId: new FormControl('', { nonNullable: true, validators: Validators.required }),
    studentId: new FormControl('', { nonNullable: true, validators: Validators.required }),
    score: new FormControl<number | null>(null, [Validators.required, Validators.min(0)]),
    reason: new FormControl('', { nonNullable: true, validators: Validators.maxLength(500) }),
  });
  readonly attendanceForm = new FormGroup({
    lessonId: new FormControl('', { nonNullable: true, validators: Validators.required }),
    studentId: new FormControl('', { nonNullable: true, validators: Validators.required }),
    occurredOn: new FormControl('', { nonNullable: true, validators: Validators.required }),
    meeting: new FormControl('', { nonNullable: true, validators: Validators.required }),
    present: new FormControl(false, { nonNullable: true }),
  });
  readonly lessonFilter = new FormControl('', { nonNullable: true });
  get form() {
    return this.kind === 'evaluations'
      ? this.evaluationForm
      : this.kind === 'grades'
        ? this.gradeForm
        : this.attendanceForm;
  }
  // Read the active typed form; there is no independent copy of field state.
  get draft() {
    return {
      ...this.evaluationForm.getRawValue(),
      ...this.gradeForm.getRawValue(),
      ...this.attendanceForm.getRawValue(),
      lessonId:
        this.kind === 'evaluations'
          ? this.evaluationForm.controls.lessonId.value
          : this.attendanceForm.controls.lessonId.value,
      studentId:
        this.kind === 'grades'
          ? this.gradeForm.controls.studentId.value
          : this.attendanceForm.controls.studentId.value,
    };
  }
  private resetForms() {
    this.evaluationForm.reset();
    this.gradeForm.reset();
    this.attendanceForm.reset();
    this.evaluationForm.enable();
    this.gradeForm.enable();
    this.attendanceForm.enable();
  }
  private generation = 0;
  private loadVersion = 0;
  private modalVersion = 0;
  constructor() {
    this.auth.contextChanged.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(() => {
      this.generation++;
      this.loadVersion++;
      this.modalVersion++;
      this.open.set(false);
      this.pending.set(null);
      this.record = null;
      this.resetForms();
      this.lessonFilter.reset();
      this.lessons.set([]);
      this.evaluations.set([]);
      this.grades.set([]);
      this.occurrences.set([]);
      this.loading.set(false);
      this.modalLoading.set(false);
      this.state.set('ready');
      this.error.set('');
      this.message.set('');
    });
  }
  lesson(id?: string) {
    return this.lessons().find((x) => x.id === id);
  }
  evaluation(id?: string) {
    return this.evaluations().find((x) => x.id === id);
  }
  displayName(reference: DisplayReference | undefined) {
    return reference?.displayName || 'Nome indisponível';
  }
  studentName(id: string) {
    const current = this.record;
    if (current && !isEvaluation(current) && current.studentId === id)
      return this.displayName(current.student);
    return this.displayName(this.selectedLesson()?.students.find((item) => item.id === id));
  }
  list(kind: Kind) {
    return kind === 'evaluations'
      ? this.evaluations()
      : kind === 'grades'
        ? this.grades()
        : this.occurrences();
  }
  visible(kind: Kind) {
    return this.list(kind).filter(
      (x) =>
        !this.lessonFilter.value ||
        (isGrade(x) ? this.evaluation(x.evaluationId)?.lessonId : x.lessonId) ===
          this.lessonFilter.value,
    );
  }
  title(kind = this.kind) {
    return kind === 'evaluations'
      ? 'avaliação'
      : kind === 'grades'
        ? 'nota'
        : 'ocorrência de presença';
  }
  selectedLesson() {
    return this.lesson(
      this.kind === 'grades'
        ? this.evaluation(this.draft.evaluationId)?.lessonId
        : this.draft.lessonId,
    );
  }
  students() {
    return this.selectedLesson()?.studentIds || [];
  }
  async load() {
    if (!this.allowed()) return;
    const generation = this.generation,
      version = ++this.loadVersion;
    this.loading.set(true);
    this.error.set('');
    try {
      const result = await this.request(
        forkJoin({
          lessons: this.lessonApi.all(),
          evaluations: this.api.all('evaluations'),
          grades: this.api.all('grades'),
          occurrences: this.api.all('attendance-occurrences'),
        }),
      );
      if (generation !== this.generation || version !== this.loadVersion) return;
      this.lessons.set(result.lessons);
      this.evaluations.set(result.evaluations);
      this.grades.set(result.grades);
      this.occurrences.set(result.occurrences);
    } catch (e) {
      if (generation === this.generation && version === this.loadVersion) {
        this.lessons.set([]);
        this.evaluations.set([]);
        this.grades.set([]);
        this.occurrences.set([]);
        this.error.set(this.errorText(e));
      }
    } finally {
      if (generation === this.generation && version === this.loadVersion) this.loading.set(false);
    }
  }
  async begin(kind: Kind, mode: Mode, record: AcademicRecord | null = null) {
    if (!this.writer() || this.pending() || this.loading() || (record && record.state !== 'active'))
      return;
    const generation = this.generation,
      version = ++this.modalVersion;
    this.kind = kind;
    this.mode = mode;
    this.record = null;
    this.resetForms();
    this.message.set('');
    this.state.set('ready');
    this.open.set(true);
    this.modalLoading.set(true);
    try {
      const lessons = await this.request(this.lessonApi.all());
      if (generation !== this.generation || version !== this.modalVersion) return;
      this.lessons.set(lessons);
      if (record) {
        const current = await this.request(this.api.get(kind, record.id));
        if (generation !== this.generation || version !== this.modalVersion) return;
        if (!this.valid(current?.data, kind, record.id))
          throw new Error('Consulta sem registro válido.');
        this.record = current.data;
        this.fill(current.data);
      }
    } catch (e) {
      if (generation === this.generation && version === this.modalVersion) {
        this.state.set('conflict');
        this.say(this.errorText(e));
      }
    } finally {
      if (generation === this.generation && version === this.modalVersion)
        this.modalLoading.set(false);
    }
  }
  private fill(x: AcademicRecord) {
    this.resetForms();
    if (isEvaluation(x)) this.evaluationForm.patchValue(x);
    else if (isGrade(x)) {
      this.gradeForm.patchValue(x);
      this.gradeForm.controls.evaluationId.disable();
      this.gradeForm.controls.studentId.disable();
    } else {
      this.attendanceForm.patchValue({ ...x, meeting: x.weekday + '|' + x.startTime });
      this.attendanceForm.controls.lessonId.disable();
      this.attendanceForm.controls.studentId.disable();
    }
  }
  async selectLesson() {
    if (this.kind === 'attendance-occurrences')
      this.attendanceForm.patchValue({ meeting: '', studentId: '' });
    const id = this.draft.lessonId;
    if (!id || this.locked()) return;
    const generation = this.generation,
      version = ++this.modalVersion;
    this.modalLoading.set(true);
    try {
      const current = await this.request(this.lessonApi.get(id));
      if (generation !== this.generation || version !== this.modalVersion) return;
      if (!current.data || current.data.id !== id || !current.data.teacherId)
        throw new Error('Relação aula/professor inválida.');
      this.lessons.update((items) => items.map((x) => (x.id === id ? current.data : x)));
    } catch (e) {
      if (generation === this.generation && version === this.modalVersion)
        this.say(this.errorText(e));
    } finally {
      if (generation === this.generation && version === this.modalVersion)
        this.modalLoading.set(false);
    }
  }
  async submit(form: HTMLFormElement) {
    if (!this.writer() || this.locked() || !form.reportValidity()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.say('Preencha os campos obrigatórios com valores válidos.');
      return;
    }
    let body: Writes[Kind] | Patches[Kind];
    if (this.kind === 'evaluations') {
      const lesson = this.selectedLesson(),
        max = this.draft.maxScore;
      if (
        !lesson ||
        !this.draft.type.trim() ||
        typeof max !== 'number' ||
        !Number.isFinite(max) ||
        max <= 0
      ) {
        this.say('Informe aula, tipo e valor máximo positivo.');
        return;
      }
      body = {
        lessonId: lesson.id,
        teacherId: lesson.teacherId,
        type: this.draft.type.trim(),
        maxScore: max,
      };
    } else if (this.kind === 'grades') {
      const evaluation = this.evaluation(this.draft.evaluationId),
        score = this.draft.score;
      if (
        !evaluation ||
        typeof score !== 'number' ||
        !Number.isFinite(score) ||
        score < 0 ||
        score > evaluation.maxScore ||
        (this.mode === 'create' && !this.students().includes(this.draft.studentId))
      ) {
        this.say(
          'Selecione avaliação e aluno relacionados; a nota deve estar entre zero e o máximo.',
        );
        return;
      }
      body =
        this.mode === 'create'
          ? { evaluationId: evaluation.id, studentId: this.draft.studentId, score }
          : { score, ...(this.draft.reason.trim() ? { reason: this.draft.reason.trim() } : {}) };
    } else {
      const lesson = this.selectedLesson(),
        [weekday, startTime] = this.draft.meeting.split('|'),
        date = new Date(this.draft.occurredOn + 'T00:00:00Z');
      if (
        (this.mode === 'create' && (!lesson || !this.students().includes(this.draft.studentId))) ||
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== this.draft.occurredOn ||
        this.days[date.getUTCDay()] !== weekday ||
        (this.temporalChange() &&
          !lesson?.meetings.some((x) => x.weekday === weekday && x.startTime === startTime))
      ) {
        this.say('Informe uma data civil válida e um encontro cadastrado coerente com o dia.');
        return;
      }
      body = {
        occurredOn: this.draft.occurredOn,
        weekday,
        startTime,
        present: this.draft.present,
        ...(this.mode === 'create'
          ? { lessonId: lesson!.id, studentId: this.draft.studentId }
          : {}),
      };
    }
    if (this.mode === 'edit' && this.kind !== 'grades' && this.record) {
      body = Object.fromEntries(
        Object.entries(body).filter(([key, value]) => this.field(this.record!, key) !== value),
      );
      if (!Object.keys(body).length) {
        this.say('Nenhuma alteração. Nenhum pedido enviado.');
        return;
      }
    }
    await this.write({
      kind: this.kind,
      mode: this.mode,
      record: this.record,
      body,
      key: crypto.randomUUID(),
    });
  }
  async deactivate() {
    if (!this.writer() || this.locked() || !this.record || this.kind === 'attendance-occurrences')
      return;
    await this.write({
      kind: this.kind,
      mode: 'deactivate',
      record: this.record,
      body: {},
      key: crypto.randomUUID(),
    });
  }
  async entry(id: string, add: boolean) {
    if (
      !this.writer() ||
      this.locked() ||
      !this.record ||
      !isAttendance(this.record) ||
      this.record.studentId !== id
    )
      return;
    await this.write({
      kind: 'attendance-occurrences',
      mode: 'entries',
      record: this.record,
      body: {},
      target: id,
      add,
      key: crypto.randomUUID(),
    });
  }
  hasCurrentMeeting() {
    return !!this.selectedLesson()?.meetings.some(
      (x) => x.weekday + '|' + x.startTime === this.draft.meeting,
    );
  }
  private temporalChange() {
    const x = this.record;
    return (
      this.mode === 'create' ||
      !x ||
      !isAttendance(x) ||
      x.occurredOn !== this.draft.occurredOn ||
      x.weekday + '|' + x.startTime !== this.draft.meeting
    );
  }
  private field(x: AcademicRecord | Writes[Kind] | Patches[Kind], key: string): unknown {
    return Object.entries(x).find(([name]) => name === key)?.[1];
  }
  private valid(x: AcademicRecord | undefined, kind: Kind, id?: string): x is AcademicRecord {
    return (
      !!x &&
      !!x.id &&
      (!id || x.id === id) &&
      Number.isInteger(x.version) &&
      x.version > 0 &&
      (kind === 'evaluations'
        ? isEvaluation(x) &&
          !!x.lessonId &&
          !!x.teacherId &&
          Number.isFinite(x.maxScore) &&
          x.maxScore > 0
        : kind === 'grades'
          ? isGrade(x) &&
            !!x.evaluationId &&
            !!x.studentId &&
            Number.isFinite(x.score) &&
            x.score >= 0
          : isAttendance(x) &&
            !!x.lessonId &&
            !!x.studentId &&
            !!x.occurredOn &&
            !!x.weekday &&
            !!x.startTime &&
            typeof x.present === 'boolean')
    );
  }
  private satisfied(p: Pending, x: AcademicRecord) {
    if (p.mode === 'deactivate') return x.state === 'inactive';
    if (p.mode === 'entries')
      return isAttendance(x) && x.studentId === p.target && x.present === p.add;
    if (
      p.kind === 'attendance-occurrences' &&
      p.record &&
      (!isAttendance(x) ||
        !isAttendance(p.record) ||
        x.studentId !== p.record.studentId ||
        x.lessonId !== p.record.lessonId)
    )
      return false;
    return Object.entries(p.body).every(
      ([key, value]) => key === 'reason' || this.field(x, key) === value,
    );
  }
  private async write(p: Pending) {
    const generation = this.generation;
    this.pending.set(p);
    this.state.set('saving');
    this.say('Salvando…');
    let confirmed = false;
    try {
      if (p.mode === 'deactivate') {
        await this.request(
          this.api.deactivate(p.kind as 'evaluations' | 'grades', p.record!.id, p.record!.version),
        );
        if (generation !== this.generation) return;
        // A received 204 is the API confirmation. The inactive detail may become unavailable.
        this.success();
        await this.load();
        return;
      } else if (p.mode === 'entries')
        await this.request(this.api.entry(p.record!.id, p.target!, p.add!, p.record!.version));
      else {
        const response = await this.request(
          p.mode === 'create'
            ? this.api.create(p.kind, p.body as Writes[Kind], p.key)
            : this.api.patch(p.kind, p.record!.id, p.body as Patches[Kind], p.record!.version),
        );
        if (generation !== this.generation) return;
        if (!this.valid(response?.data, p.kind, p.record?.id))
          throw new Error('Resposta sem confirmação válida.');
        p = { ...p, resultId: response.data.id };
        this.pending.set(p);
      }
      confirmed = true;
      if (generation !== this.generation) return;
      const current = await this.request(this.api.get(p.kind, p.resultId || p.record!.id));
      if (generation !== this.generation) return;
      if (
        !this.valid(current?.data, p.kind, p.resultId || p.record?.id) ||
        !this.satisfied(p, current.data)
      )
        throw new Error('Consulta não confirmou a operação.');
      await this.confirmRelation(p, current.data, generation);
      if (generation !== this.generation) return;
      this.record = current.data;
      this.success();
      await this.load();
    } catch (e) {
      if (generation !== this.generation) return;
      const status = confirmed ? 0 : this.status(e);
      if (status === 409 || status === 403 || status === 404) {
        this.pending.set({ ...p, refused: true });
        this.state.set('conflict');
        this.say('Conflito ou recusa. Consulte a situação vigente antes de continuar.');
      } else if (!status || status >= 500 || (status >= 200 && status < 300)) {
        this.state.set('unknown');
        this.say('Resultado desconhecido. Consulte a situação vigente antes de repetir.');
      } else {
        this.pending.set(null);
        this.state.set('ready');
        this.say(this.errorText(e));
      }
    }
  }
  private async confirmRelation(p: Pending, x: AcademicRecord, generation: number) {
    if (p.kind !== 'evaluations' || p.mode === 'deactivate' || !isEvaluation(x)) return;
    const lesson = await this.request(this.lessonApi.get(x.lessonId!));
    if (generation !== this.generation) return;
    if (!lesson.data || lesson.data.teacherId !== x.teacherId)
      throw new Error('Relação aula/professor sem confirmação.');
    this.lessons.update((items) =>
      items.map((item) => (item.id === lesson.data.id ? lesson.data : item)),
    );
  }
  private success() {
    this.pending.set(null);
    this.state.set('success');
    this.say('Operação confirmada. Feche esta janela para continuar.');
  }
  async check() {
    const p = this.pending();
    if (!p || !this.writer() || !['unknown', 'conflict', 'verified'].includes(this.state())) return;
    const generation = this.generation;
    this.state.set('checking');
    this.say('Consultando a situação vigente…');
    try {
      let current: AcademicRecord | undefined;
      if (p.mode === 'deactivate') {
        const rows = await this.request(this.api.all(p.kind));
        if (generation !== this.generation) return;
        current = rows.find((x) => x.id === p.record!.id);
        if (!this.valid(current, p.kind, p.record!.id))
          throw new Error('A coleção autorizada não confirma o estado desta identidade.');
      } else if (p.record || p.resultId) {
        const response = await this.request(this.api.get(p.kind, p.resultId || p.record!.id));
        if (!this.valid(response?.data, p.kind, p.resultId || p.record?.id))
          throw new Error('Consulta inválida.');
        current = response.data;
      } else {
        await this.request(this.api.all(p.kind));
      }
      if (generation !== this.generation) return;
      if (current && this.satisfied(p, current)) {
        await this.confirmRelation(p, current, generation);
        if (generation !== this.generation) return;
        this.record = current;
        this.success();
        await this.load();
        return;
      }
      await this.load();
      if (generation !== this.generation) return;
      const lessonId = this.field(p.body, 'lessonId');
      if (p.kind === 'evaluations' && typeof lessonId === 'string') {
        const relation = await this.request(this.lessonApi.get(lessonId));
        if (generation !== this.generation) return;
        if (!relation.data?.teacherId) throw new Error('Relação aula/professor inválida.');
        this.lessons.update((items) =>
          items.map((x) => (x.id === relation.data.id ? relation.data : x)),
        );
        // A creation retains its original key and body. A changed teacher requires a new reviewed intent.
      }
      if (current) this.pending.set({ ...p, record: current });
      this.state.set('verified');
      this.say(
        p.mode === 'create'
          ? 'Consulta concluída. Retome com a mesma chave para recuperar o resultado.'
          : 'Consulta concluída. Revise o rascunho sobre a versão atual.',
      );
    } catch (e) {
      if (generation === this.generation) {
        this.state.set('unknown');
        this.say('A consulta falhou. A operação segue sem confirmação. ' + this.errorText(e));
      }
    }
  }
  async review() {
    const p = this.pending();
    if (!p || this.state() !== 'verified') return;
    if (p.mode === 'create') {
      if (!p.refused) {
        await this.write(p);
        return;
      }
      this.pending.set(null);
      this.state.set('ready');
      this.say('Recusa consultada. Revise os dados atuais antes de enviar uma nova operação.');
      return;
    }
    this.record = p.record;
    if (p.record) this.fill(p.record);
    if (p.mode === 'edit') {
      if (p.kind === 'evaluations')
        this.evaluationForm.patchValue(p.body as Patches['evaluations']);
      else if (p.kind === 'grades') this.gradeForm.patchValue(p.body as Patches['grades']);
      else if (p.record && isAttendance(p.record)) {
        const patch = p.body as Patches['attendance-occurrences'];
        this.attendanceForm.patchValue({
          ...patch,
          meeting:
            (patch.weekday ?? p.record.weekday) + '|' + (patch.startTime ?? p.record.startTime),
        });
      }
    }
    this.pending.set(null);
    this.state.set('ready');
    this.say('Base vigente consultada. Revise e confirme novamente.');
  }
  resume() {
    if (this.pending()) {
      this.open.set(true);
    }
  }
  close() {
    this.open.set(false);
    this.modalVersion++;
    this.modalLoading.set(false);
    if (!this.pending()) {
      this.record = null;
      this.resetForms();
      this.state.set('ready');
      this.message.set('');
    }
  }
  private say(value: string) {
    this.message.set(value);
  }
  private status(e: unknown) {
    return e instanceof ApiError
      ? e.envelope.statusCode
      : e && typeof e === 'object' && 'status' in e
        ? Number(e.status)
        : 0;
  }
  private errorText(e: unknown) {
    return e instanceof Error ? e.message : 'Não foi possível concluir a operação.';
  }
}
