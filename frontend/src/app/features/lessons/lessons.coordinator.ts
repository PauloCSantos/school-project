import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { FormControl } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom, forkJoin, of, Observable } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import { DraftCloseState, DraftValue } from '../../shared/ui/record-modal/draft-close.state';
import { AcademicApi, Subject } from '../academic-structure';
import { PeopleApi, Profile, Membership, DisplayReference } from '../users';
import {
  Lesson,
  LessonWrite,
  LessonPatch,
  MeetingWrite,
  LessonEvaluation,
  LessonsApi,
} from './lessons-api.service';
import { lessonForm, meetingForm } from './lessons.forms';
export type Mode = 'create' | 'edit' | 'relations' | 'deactivate';
type State = 'ready' | 'saving' | 'unknown' | 'checking' | 'conflict' | 'verified' | 'success';
type Pending = {
  mode: Mode | 'student' | 'addMeeting' | 'removeMeeting';
  record: Lesson | null;
  body: Partial<LessonWrite>;
  key: string;
  target?: string;
  add?: boolean;
  meeting?: MeetingWrite;
  acknowledged?: boolean;
  resultId?: string;
};

/** Owns contextual writes, stale-response guards and explicit recovery. */
@Injectable()
export class LessonsCoordinator {
  readonly api = inject(LessonsApi);
  private readonly academic = inject(AcademicApi);
  private readonly peopleApi = inject(PeopleApi);
  readonly auth = inject(AuthService);
  readonly allowed = computed(() =>
    ['master', 'administrator', 'teacher', 'student'].includes(this.auth.context()?.role ?? ''),
  );
  readonly manager = computed(() =>
    ['master', 'administrator'].includes(this.auth.context()?.role ?? ''),
  );
  readonly writer = computed(() => this.manager() || this.auth.context()?.role === 'teacher');
  readonly lessons = signal<Lesson[]>([]);
  readonly evaluations = signal<LessonEvaluation[]>([]);
  readonly subjects = signal<Subject[]>([]);
  readonly profiles = signal<Profile[]>([]);
  readonly members = signal<Membership[]>([]);
  readonly loading = signal(false);
  readonly modalLoading = signal(false);
  readonly error = signal('');
  readonly message = signal('');
  readonly open = signal(false);
  readonly state = signal<State>('ready');
  readonly canStopTracking = signal(false);
  readonly pending = signal<Pending | null>(null);
  readonly canResumePending = computed(
    () => !!this.pending() && this.state() !== 'saving' && this.state() !== 'checking',
  );
  readonly locked = computed(() => this.modalLoading() || this.state() !== 'ready');
  readonly days = [
    { id: 'monday', name: 'Segunda-feira' },
    { id: 'tuesday', name: 'Terça-feira' },
    { id: 'wednesday', name: 'Quarta-feira' },
    { id: 'thursday', name: 'Quinta-feira' },
    { id: 'friday', name: 'Sexta-feira' },
    { id: 'saturday', name: 'Sábado' },
    { id: 'sunday', name: 'Domingo' },
  ];
  mode: Mode = 'create';
  record: Lesson | null = null;
  readonly form = lessonForm();
  readonly meetingForm = meetingForm();
  readonly studentControl = new FormControl('', { nonNullable: true });
  readonly selectedControl = new FormControl<string[]>([], { nonNullable: true });
  readonly meetingsControl = new FormControl<MeetingWrite[]>([], { nonNullable: true });
  get selected(): string[] {
    return this.selectedControl.value;
  }
  set selected(value: string[]) {
    this.selectedControl.setValue(value);
  }
  get meetings(): MeetingWrite[] {
    return this.meetingsControl.value;
  }
  set meetings(value: MeetingWrite[]) {
    this.meetingsControl.setValue(value);
  }
  private readonly draft = new DraftCloseState();
  private generation = 0;
  private loadVersion = 0;
  private modalVersion = 0;
  constructor() {
    this.auth.contextChanged.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(() => {
      this.generation++;
      this.loadVersion++;
      this.modalVersion++;
      this.lessons.set([]);
      this.evaluations.set([]);
      this.subjects.set([]);
      this.profiles.set([]);
      this.members.set([]);
      this.draft.clear();
      this.open.set(false);
      this.pending.set(null);
      this.canStopTracking.set(false);
      this.record = null;
      this.form.reset();
      this.selected = [];
      this.meetings = [];
      this.meetingForm.reset();
      this.studentControl.reset();
      this.state.set('ready');
      this.message.set('');
      this.error.set('');
      this.loading.set(false);
      this.modalLoading.set(false);
    });
  }
  displayName(reference: DisplayReference | undefined) {
    return reference?.displayName || 'Nome indisponível';
  }
  name(id: string) {
    const lesson =
      this.record?.teacherId === id || this.record?.studentIds.includes(id)
        ? this.record
        : this.lessons().find((item) => item.teacherId === id || item.studentIds.includes(id));
    if (lesson)
      return this.displayName(
        lesson.teacherId === id
          ? lesson.teacher
          : lesson.students.find((student) => student.id === id),
      );
    return this.displayName(this.profiles().find((profile) => profile.id === id)?.person);
  }
  subject(id: string) {
    return this.subjects().find((x) => x.id === id);
  }
  day(id: string) {
    return this.days.find((x) => x.id === id)?.name || id;
  }
  eligible(role: 'teacher' | 'student') {
    return this.profiles().filter(
      (p) =>
        p.role === role &&
        p.state === 'active' &&
        (!this.manager() ||
          this.members().some(
            (m) => m.personId === p.personId && m.role === role && m.state === 'active',
          )),
    );
  }
  studentOptions() {
    return this.manager()
      ? this.eligible('student').map((p) => p.id)
      : [...new Set(this.lessons().flatMap((x) => x.studentIds))];
  }
  async load() {
    if (!this.allowed()) return;
    const generation = this.generation,
      version = ++this.loadVersion;
    this.loading.set(true);
    this.error.set('');
    try {
      const manager = this.manager(),
        teacher = this.auth.context()?.role === 'teacher';
      const data = await firstValueFrom(
        forkJoin({
          lessons: this.api.all(),
          subjects: this.academic.all<Subject>('subjects'),
          teachers: manager || teacher ? this.peopleApi.profiles('teacher') : of([] as Profile[]),
          students: manager ? this.peopleApi.profiles('student') : of([] as Profile[]),
          members: manager ? this.peopleApi.memberships() : of([] as Membership[]),
        }),
      );
      if (generation !== this.generation || version !== this.loadVersion) return;
      this.lessons.set(data.lessons);
      this.subjects.set(data.subjects);
      this.profiles.set([...data.teachers, ...data.students]);
      this.members.set(data.members);
    } catch (e) {
      if (generation === this.generation && version === this.loadVersion) {
        this.lessons.set([]);
        this.evaluations.set([]);
        this.subjects.set([]);
        this.profiles.set([]);
        this.members.set([]);
        this.error.set(this.errorText(e));
      }
    } finally {
      if (generation === this.generation && version === this.loadVersion) this.loading.set(false);
    }
  }
  async begin(mode: Mode, record: Lesson | null = null) {
    if (
      !this.writer() ||
      (mode === 'deactivate' && !this.manager()) ||
      this.pending() ||
      this.loading() ||
      this.modalLoading()
    )
      return;
    const generation = this.generation,
      modal = ++this.modalVersion;
    this.mode = mode;
    this.record = null;
    this.form.reset();
    if (this.manager()) this.form.controls.teacherId.enable();
    else this.form.controls.teacherId.disable();
    this.selected = [];
    this.meetings = [];
    this.meetingForm.reset();
    this.studentControl.reset();
    if (!this.manager())
      this.form.controls.teacherId.setValue(this.eligible('teacher')[0]?.id || '');
    this.message.set('');
    this.state.set('ready');
    this.draft.captureBaseline(this.draftValue());
    this.open.set(true);
    if (!record) return;
    this.modalLoading.set(true);
    try {
      const current = await firstValueFrom(this.api.get(record.id));
      if (generation !== this.generation || modal !== this.modalVersion) return;
      if (!this.valid(current?.data, record.id)) throw new Error('Consulta sem registro válido.');
      this.record = current.data;
      this.fill(current.data);
      this.draft.captureBaseline(this.draftValue());
    } catch (e) {
      if (generation === this.generation && modal === this.modalVersion) {
        if (this.rejectAuthority(e, true)) return;
        this.message.set(this.errorText(e));
        this.state.set('conflict');
      }
    } finally {
      if (generation === this.generation && modal === this.modalVersion)
        this.modalLoading.set(false);
    }
  }
  hasDraftChanges(): boolean {
    return this.state() !== 'success' && this.draft.hasChanges(this.draftValue());
  }

  private draftValue(): DraftValue {
    if (this.mode === 'deactivate') return undefined;
    const meeting = this.meetingForm.getRawValue();
    if (this.mode === 'relations') return { meeting, student: this.studentControl.value };
    const value = this.form.getRawValue();
    const lesson = { ...value, name: value.name.trim(), semester: value.semester || null };
    if (this.mode === 'edit') return lesson;
    return {
      ...lesson,
      students: [...this.selected].sort(),
      meetings: this.meetings.map((item) => item.weekday + ' ' + item.startTime).sort(),
      meeting,
    };
  }

  private fill(data: Lesson) {
    this.form.reset({
      name: data.name,
      subjectId: data.subjectId,
      teacherId: data.teacherId,
      durationMinutes: data.durationMinutes,
      semester: String(data.semester),
    });
    this.selected = [...data.studentIds];
    this.meetings = data.meetings.map((x) => ({ weekday: x.weekday, startTime: x.startTime }));
  }
  toggle(id: string, checked: boolean) {
    if (!this.studentOptions().includes(id)) return;
    this.selected = checked
      ? [...new Set([...this.selected, id])]
      : this.selected.filter((x) => x !== id);
  }
  addDraftMeeting() {
    if (!this.writer() || this.locked()) return;
    const { weekday, startTime } = this.meetingForm.getRawValue();
    if (
      !this.days.some((x) => x.id === weekday) ||
      !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(startTime)
    ) {
      this.message.set('Informe o dia e o horário inicial do encontro.');
      return;
    }
    const meetings = this.mode === 'create' ? this.meetings : this.record?.meetings || [];
    if (meetings.some((x) => x.weekday === weekday && x.startTime === startTime)) {
      this.message.set('Este par dia/horário já existe na aula.');
      return;
    }
    if (this.mode === 'create') {
      this.meetings = [...this.meetings, { weekday, startTime }];
      this.meetingForm.reset();
      this.message.set('Encontro incluído no rascunho.');
    } else if (this.record)
      void this.write({
        mode: 'addMeeting',
        record: this.record,
        body: {},
        key: crypto.randomUUID(),
        meeting: { weekday, startTime },
      });
  }
  removeDraftMeeting(index: number) {
    if (!this.locked()) this.meetings = this.meetings.filter((_, i) => i !== index);
  }
  async submit() {
    if (!this.writer() || this.locked()) return;
    this.form.markAllAsTouched();
    if (this.form.invalid) {
      this.message.set('Preencha os campos obrigatórios com valores válidos.');
      return;
    }
    const draft = this.form.getRawValue();
    const name = draft.name.trim(),
      duration = Number(draft.durationMinutes),
      semester = Number(draft.semester);
    if (
      !name ||
      !Number.isInteger(duration) ||
      duration < 1 ||
      duration > 1440 ||
      ![1, 2].includes(semester)
    ) {
      this.message.set('Informe nome, duração inteira de 1 a 1440 minutos e semestre.');
      return;
    }
    const subject = this.subject(draft.subjectId);
    if (!subject || (subject.state !== 'active' && draft.subjectId !== this.record?.subjectId)) {
      this.message.set('Selecione uma disciplina ativa pertinente.');
      return;
    }
    if (
      !this.eligible('teacher').some((p) => p.id === draft.teacherId) &&
      draft.teacherId !== this.record?.teacherId
    ) {
      this.message.set('Selecione um professor elegível no contexto.');
      return;
    }
    if (!this.manager() && draft.teacherId !== this.eligible('teacher')[0]?.id) return;
    const body: LessonWrite = {
      name,
      durationMinutes: duration,
      semester,
      teacherId: draft.teacherId,
      subjectId: draft.subjectId,
    };
    if (this.mode === 'create') {
      body.studentIds = [...this.selected];
      body.meetings = this.meetings.map((x) => ({ ...x }));
    } else if (this.record) {
      for (const key of Object.keys(body) as (keyof LessonPatch)[])
        if (body[key] === this.record[key]) delete body[key];
      if (!Object.keys(body).length) {
        this.message.set('Nenhuma alteração. Nenhum pedido enviado.');
        return;
      }
    } else return;
    await this.write({ mode: this.mode, record: this.record, body, key: crypto.randomUUID() });
  }
  async student(id: string, add: boolean) {
    if (
      !this.writer() ||
      this.locked() ||
      !this.record ||
      !id ||
      (add && !this.studentOptions().includes(id))
    )
      return;
    await this.write({
      mode: 'student',
      record: this.record,
      body: {},
      key: crypto.randomUUID(),
      target: id,
      add,
    });
  }
  async removeMeeting(id: string) {
    if (
      !this.writer() ||
      this.locked() ||
      !this.record ||
      !this.record.meetings.some((x) => x.id === id)
    )
      return;
    await this.write({
      mode: 'removeMeeting',
      record: this.record,
      body: {},
      key: crypto.randomUUID(),
      target: id,
    });
  }
  async deactivate() {
    if (!this.manager() || this.locked() || !this.record) return;
    await this.write({
      mode: 'deactivate',
      record: this.record,
      body: {},
      key: crypto.randomUUID(),
    });
  }
  private valid(data: Lesson | undefined, id?: string): data is Lesson {
    return (
      !!data &&
      (!id || data.id === id) &&
      !!data.id &&
      Number.isInteger(data.version) &&
      data.version > 0 &&
      Array.isArray(data.meetings) &&
      Array.isArray(data.studentIds)
    );
  }
  private async write(p: Pending) {
    this.canStopTracking.set(false);
    p = { ...p, acknowledged: false };
    const generation = this.generation, modal = this.modalVersion;
    this.pending.set(p);
    this.state.set('saving');
    this.message.set('Salvando…');
    let confirmed = false;
    try {
      if (p.mode === 'create' || p.mode === 'edit') {
        const response = await firstValueFrom(
          p.mode === 'create'
            ? this.api.create(p.body as LessonWrite, p.key)
            : this.api.patch(p.record!.id, p.body, p.record!.version),
        );
        if (generation !== this.generation) return;
        confirmed = true;
        if (!this.valid(response?.data, p.record?.id))
          throw new Error('Resposta sem confirmação válida.');
        p = { ...p, resultId: response.data.id };
      } else {
        const request: Observable<unknown> =
          p.mode === 'student'
            ? this.api.student(p.record!.id, p.target!, p.add!, p.record!.version)
            : p.mode === 'addMeeting'
              ? this.api.meeting(p.record!.id, p.meeting!, p.key, p.record!.version)
              : p.mode === 'removeMeeting'
                ? this.api.removeMeeting(p.record!.id, p.target!, p.record!.version)
                : this.api.deactivate(p.record!.id, p.record!.version);
        await firstValueFrom(request);
        confirmed = true;
      }
      if (generation !== this.generation) return;
      p = { ...p, acknowledged: true };
      this.pending.set(p);
      // Always read the published relationship after a mutation, including teacher transfer.
      const id = p.resultId ?? p.record?.id;
      if (!id) throw new Error('Resultado sem identificação.');
      const current = await firstValueFrom(this.api.get(id));
      if (generation !== this.generation) return;
      if (!this.valid(current?.data, id) || !this.satisfied(p, current.data))
        throw new Error('A consulta não confirmou a operação.');
      await this.refreshEvaluations(p, current.data, generation);
      if (generation !== this.generation) return;
      this.success(current.data, modal);
      await this.load();
    } catch (e) {
      if (generation !== this.generation) return;
      if (this.rejectAuthority(e, confirmed)) return;
      const status = confirmed ? 0 : this.status(e);
      if (status === 409) {
        this.state.set('conflict');
        this.message.set('Conflito. Consulte a situação vigente antes de revisar o rascunho.');
      } else if (!status || status >= 500 || (status >= 200 && status < 300)) {
        this.state.set('unknown');
        this.message.set('Resultado desconhecido. Consulte a situação vigente antes de repetir.');
      } else if (status === 404) {
        this.state.set('conflict');
        this.message.set('Operação recusada. Consulte a situação vigente antes de continuar.');
      } else {
        this.pending.set(null);
        this.state.set('ready');
        this.message.set(this.errorText(e));
      }
    }
  }
  private async refreshEvaluations(p: Pending, lesson: Lesson, generation: number) {
    if (p.mode !== 'edit' || !Object.prototype.hasOwnProperty.call(p.body, 'teacherId')) return;
    const data = await firstValueFrom(this.api.evaluations());
    if (generation !== this.generation) return;
    const affected = data.filter((x) => x.lesson === lesson.id);
    if (affected.some((x) => x.teacher !== lesson.teacherId))
      throw new Error('Relação do professor ainda sem confirmação.');
    this.evaluations.set(affected);
  }
  private satisfied(p: Pending, data: Lesson) {
    if (p.mode === 'deactivate') return data.state === 'inactive';
    if (p.mode === 'student') return data.studentIds.includes(p.target!) === p.add;
    if (p.mode === 'removeMeeting') return !data.meetings.some((x) => x.id === p.target);
    if (p.mode === 'addMeeting')
      return data.meetings.some(
        (x) => x.weekday === p.meeting?.weekday && x.startTime === p.meeting?.startTime,
      );
    return Object.entries(p.body).every(([key, value]) =>
      key === 'studentIds'
        ? (value as string[]).length === data.studentIds.length &&
          (value as string[]).every((id) => data.studentIds.includes(id))
        : key === 'meetings'
          ? (value as MeetingWrite[]).length === data.meetings.length &&
            (value as MeetingWrite[]).every((m) =>
              data.meetings.some((x) => x.weekday === m.weekday && x.startTime === m.startTime),
            )
          : data[key as keyof Lesson] === value,
    );
  }
  private success(record: Lesson, modal: number): void {
    this.pending.set(null);
    if (this.open() && modal === this.modalVersion) {
      this.record = record;
      this.fill(record);
      this.meetingForm.reset();
      this.studentControl.reset();
      this.draft.captureBaseline(this.draftValue());
    }
    this.state.set('success');
    this.message.set('Operação confirmada. Feche esta janela para continuar.');
  }
  private reportUnconfirmedObservation(): void {
    this.canStopTracking.set(true);
    this.state.set('unknown');
    this.message.set('A consulta encontrou a situação esperada. O resultado do pedido segue sem confirmação.');
  }

  async check() {
    const p = this.pending();
    if (!p || !this.writer() || !['unknown', 'conflict', 'verified'].includes(this.state())) return;
    const generation = this.generation, modal = this.modalVersion;
    this.canStopTracking.set(false);
    this.state.set('checking');
    this.message.set('Consultando a situação vigente…');
    try {
      let current: Lesson | undefined;
      // Once the POST identified a lesson, consultation follows that identity.
      const id = p.resultId ?? p.record?.id;
      if (id) {
        const result = await firstValueFrom(this.api.get(id));
        if (!this.valid(result?.data, id)) throw new Error('Consulta inválida.');
        current = result.data;
      } else {
        await firstValueFrom(this.api.all());
      }
      if (generation !== this.generation) return;
      if (current) await this.refreshEvaluations(p, current, generation);
      if (generation !== this.generation) return;
      if (current && this.satisfied(p, current)) {
        if (p.acknowledged) this.success(current, modal);
        else this.reportUnconfirmedObservation();
        await this.load();
        return;
      }
      if (p.mode === 'create' && p.resultId) {
        this.state.set('unknown');
        this.message.set('A aula foi localizada, mas a consulta não confirmou os dados publicados.');
        await this.load();
        return;
      }
      if (current) this.pending.set({ ...p, record: current });
      this.state.set('verified');
      this.message.set(
        p.mode === 'create'
          ? 'Consulta concluída. Criação sem confirmação; retome com a mesma chave para recuperar o resultado.'
          : 'Consulta concluída. Revise o rascunho antes de confirmar sobre a versão atual.',
      );
      await this.load();
    } catch (e) {
      if (generation === this.generation) {
        if (this.rejectAuthority(e, !!(p.resultId || p.record))) return;
        this.state.set('unknown');
        this.message.set(
          'A consulta falhou. A operação continua sem confirmação. ' + this.errorText(e),
        );
      }
    }
  }
  async review() {
    const p = this.pending();
    if (!p || this.state() !== 'verified') return;
    if (p.mode === 'create') {
      if (!p.resultId) await this.write(p);
      return;
    }
    this.record = p.record;
    if (p.mode === 'edit' && p.record) {
      // Rebase only the original intent; preserve unrelated concurrent changes.
      this.fill(p.record);
      this.draft.captureBaseline(this.draftValue());
      this.restoreIntent(p);
    }
    this.pending.set(null);
    this.state.set('ready');
    this.message.set('Base vigente consultada. Revise e confirme novamente.');
  }
  private restoreIntent(p: Pending): void {
    if (p.mode === 'create' || p.mode === 'edit') {
      this.form.patchValue({
        ...p.body,
        semester: String(p.body.semester ?? p.record?.semester ?? ''),
      });
      if (p.mode === 'create') {
        this.selected = p.body.studentIds ?? [];
        this.meetings = p.body.meetings ?? [];
      }
    } else if (p.mode === 'addMeeting' && p.meeting) {
      this.meetingForm.setValue(p.meeting);
    } else if (p.mode === 'student' && p.add) {
      this.studentControl.setValue(p.target ?? '');
    }
  }

  resume() {
    const p = this.pending();
    if (!p || !this.canResumePending()) return;
    this.record = p.record;
    if (p.record) this.fill(p.record);
    else if (!this.manager())
      this.form.controls.teacherId.setValue(this.eligible('teacher')[0]?.id || '');
    this.draft.captureBaseline(this.draftValue());
    this.restoreIntent(p);
    this.open.set(true);
  }
  close() {
    this.open.set(false);
    this.modalVersion++;
    this.modalLoading.set(false);
    this.draft.clear();
    this.record = null;
    this.form.reset();
    this.selected = [];
    this.meetings = [];
    this.meetingForm.reset();
    this.studentControl.reset();
    if (!this.pending()) {
      this.message.set('');
      this.state.set('ready');
    }
  }
  stopTracking(): void {
    if (!this.canStopTracking() || this.state() !== 'unknown') return;
    this.pending.set(null);
    this.canStopTracking.set(false);
    this.close();
  }

  private rejectAuthority(error: unknown, readingResource = false): boolean {
    const status = this.status(error);
    if (status !== 403 && (status !== 404 || !readingResource)) return false;
    this.pending.set(null);
    this.canStopTracking.set(false);
    this.close();
    this.error.set('A edição não está autorizada no contexto atual.');
    return true;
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
