import { Component, DestroyRef, ElementRef, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { firstValueFrom, forkJoin } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import { LessonsApi, Lesson } from '../lessons/lessons-api.service';
import { DisplayReference } from '../users/data-access/people-api.service';
import { AcademicRecordsApi, Kind, RecordData, RecordWrite } from './academic-records-api.service';
type Mode = 'create' | 'edit' | 'deactivate' | 'entries';
type ListingAction = { mode: Exclude<Mode, 'create'>; label: string };
type State = 'ready' | 'saving' | 'checking' | 'unknown' | 'conflict' | 'verified' | 'success';
type Pending = {
  kind: Kind;
  mode: Mode;
  record: RecordData | null;
  body: RecordWrite;
  key: string;
  target?: string;
  add?: boolean;
  resultId?: string;
  refused?: boolean;
};
const blank = () => ({
  lessonId: '',
  teacherId: '',
  type: '',
  maxScore: null as number | null,
  evaluationId: '',
  studentId: '',
  score: null as number | null,
  reason: '',
  occurredOn: '',
  meeting: '',
  presentStudentIds: [] as string[],
});
@Component({
  selector: 'app-academic-records',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './academic-records.component.html',
  styleUrl: './academic-records.component.scss',
})
export class AcademicRecordsComponent {
  readonly api = inject(AcademicRecordsApi);
  private readonly lessonApi = inject(LessonsApi);
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly allowed = computed(() =>
    ['master', 'administrator', 'teacher', 'student'].includes(this.auth.context()?.role ?? ''),
  );
  readonly manager = computed(() =>
    ['master', 'administrator'].includes(this.auth.context()?.role ?? ''),
  );
  readonly writer = computed(() => this.manager() || this.auth.context()?.role === 'teacher');
  readonly lessons = signal<Lesson[]>([]);
  readonly evaluations = signal<RecordData[]>([]);
  readonly grades = signal<RecordData[]>([]);
  readonly occurrences = signal<RecordData[]>([]);
  readonly openActions = signal<string | null>(null);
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
  record: RecordData | null = null;
  draft = blank();
  lessonFilter = '';
  private generation = 0;
  private loadVersion = 0;
  private modalVersion = 0;
  private dialog: HTMLDialogElement | null = null;
  private opener: HTMLElement | null = null;
  private focusFeedback = false;
  constructor() {
    this.auth.contextChanged.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(() => {
      this.generation++;
      this.loadVersion++;
      this.modalVersion++;
      this.closeActions();
      this.dialog?.close();
      this.open.set(false);
      this.pending.set(null);
      this.record = null;
      this.draft = blank();
      this.lessonFilter = '';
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
  ngOnInit() {
    void this.load();
  }
  changeContext() {
    this.auth.logout().subscribe();
    void this.router.navigate(['/login'], { replaceUrl: true });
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
    if (this.kind === 'grades' && current?.studentId === id)
      return this.displayName(current.student);
    if (this.kind === 'attendance-occurrences' && current?.presentStudentIds?.includes(id))
      return this.displayName(current.presentStudents?.find((item) => item.id === id));
    return this.displayName(this.selectedLesson()?.students.find((item) => item.id === id));
  }
  availableActions(kind: Kind, item: RecordData): ListingAction[] {
    if (!this.writer() || item.state !== 'active') return [];
    return [
      {
        mode: 'edit',
        label:
          kind === 'evaluations'
            ? 'Editar avaliação'
            : kind === 'grades'
              ? 'Corrigir nota'
              : 'Corrigir ocorrência',
      },
      kind === 'attendance-occurrences'
        ? { mode: 'entries', label: 'Gerenciar presentes' }
        : {
            mode: 'deactivate',
            label: 'Inativar ' + (kind === 'evaluations' ? 'avaliação' : 'nota'),
          },
    ];
  }
  actionLabel(kind: Kind, item: RecordData) {
    const label =
      kind === 'evaluations'
        ? item.type + ' · ' + this.displayName(item.teacher)
        : kind === 'grades'
          ? this.displayName(item.student)
          : item.occurredOn + ' · ' + item.startTime;
    return label + ' · ' + item.id;
  }
  actionsToggle(id: string, event: Event) {
    if ((event.target as HTMLElement).matches(':popover-open')) this.openActions.set(id);
    else if (this.openActions() === id) this.openActions.set(null);
  }
  private closeActions(returnFocus = false) {
    const menu = this.element.nativeElement.querySelector<HTMLElement>('[popover]:popover-open');
    menu?.hidePopover();
    if (menu && returnFocus)
      this.element.nativeElement
        .querySelector<HTMLElement>(`[popovertarget="${menu.id}"]`)
        ?.focus();
    this.openActions.set(null);
  }
  actionsKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.closeActions(true);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [
      ...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>(
        'button:not(:disabled)',
      ),
    ];
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const index =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[index]?.focus();
  }
  runAction(kind: Kind, mode: ListingAction['mode'], item: RecordData) {
    if (
      this.pending() ||
      this.loading() ||
      this.modalLoading() ||
      !this.availableActions(kind, item).some((action) => action.mode === mode)
    )
      return;
    this.closeActions(true);
    void this.begin(kind, mode, item);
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
        !this.lessonFilter ||
        (kind === 'grades' ? this.evaluation(x.evaluationId)?.lessonId : x.lessonId) ===
          this.lessonFilter,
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
      const result = await firstValueFrom(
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
  async begin(kind: Kind, mode: Mode, record: RecordData | null = null) {
    if (!this.writer() || this.pending() || this.loading() || (record && record.state !== 'active'))
      return;
    this.closeActions();
    const generation = this.generation,
      version = ++this.modalVersion;
    this.opener = document.activeElement as HTMLElement;
    this.kind = kind;
    this.mode = mode;
    this.record = null;
    this.draft = blank();
    this.message.set('');
    this.state.set('ready');
    this.open.set(true);
    this.modalLoading.set(true);
    try {
      const lessons = await firstValueFrom(this.lessonApi.all());
      if (generation !== this.generation || version !== this.modalVersion) return;
      this.lessons.set(lessons);
      if (record) {
        const current = await firstValueFrom(this.api.get(kind, record.id));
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
  private fill(x: RecordData) {
    this.draft = {
      ...blank(),
      lessonId: x.lessonId || '',
      teacherId: x.teacherId || '',
      type: x.type || '',
      maxScore: x.maxScore ?? null,
      evaluationId: x.evaluationId || '',
      studentId: x.studentId || '',
      score: x.score ?? null,
      occurredOn: x.occurredOn || '',
      meeting: x.weekday && x.startTime ? x.weekday + '|' + x.startTime : '',
      presentStudentIds: [...(x.presentStudentIds || [])],
    };
  }
  async selectLesson() {
    this.draft.teacherId = '';
    this.draft.meeting = '';
    this.draft.presentStudentIds = [];
    const id = this.draft.lessonId;
    if (!id || this.locked()) return;
    const generation = this.generation,
      version = ++this.modalVersion;
    this.modalLoading.set(true);
    try {
      const current = await firstValueFrom(this.lessonApi.get(id));
      if (generation !== this.generation || version !== this.modalVersion) return;
      if (!current.data || current.data.id !== id || !current.data.teacherId)
        throw new Error('Relação aula/professor inválida.');
      this.lessons.update((items) => items.map((x) => (x.id === id ? current.data : x)));
      this.draft.teacherId = current.data.teacherId;
    } catch (e) {
      if (generation === this.generation && version === this.modalVersion)
        this.say(this.errorText(e));
    } finally {
      if (generation === this.generation && version === this.modalVersion)
        this.modalLoading.set(false);
    }
  }
  toggle(id: string, checked: boolean) {
    if (this.locked() || !this.students().includes(id)) return;
    this.draft.presentStudentIds = checked
      ? [...new Set([...this.draft.presentStudentIds, id])]
      : this.draft.presentStudentIds.filter((x) => x !== id);
  }
  async submit(form: HTMLFormElement) {
    if (!this.writer() || this.locked() || !form.reportValidity()) return;
    let body: RecordWrite;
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
        score > evaluation.maxScore! ||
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
        !lesson ||
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== this.draft.occurredOn ||
        this.days[date.getUTCDay()] !== weekday ||
        !lesson.meetings.some((x) => x.weekday === weekday && x.startTime === startTime)
      ) {
        this.say('Informe uma data civil válida e um encontro cadastrado coerente com o dia.');
        return;
      }
      body = {
        occurredOn: this.draft.occurredOn,
        weekday,
        startTime,
        ...(this.mode === 'create'
          ? { lessonId: lesson.id, presentStudentIds: [...this.draft.presentStudentIds] }
          : {}),
      };
    }
    if (this.mode === 'edit' && this.kind !== 'grades' && this.record) {
      body = Object.fromEntries(
        Object.entries(body).filter(
          ([key, value]) => this.record![key as keyof RecordData] !== value,
        ),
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
    if (!this.writer() || this.locked() || !this.record || (!this.students().includes(id) && add))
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
  private valid(x: RecordData | undefined, kind: Kind, id?: string): x is RecordData {
    return (
      !!x &&
      !!x.id &&
      (!id || x.id === id) &&
      Number.isInteger(x.version) &&
      x.version > 0 &&
      (kind === 'evaluations'
        ? !!x.lessonId && !!x.teacherId && typeof x.maxScore === 'number' && x.maxScore > 0
        : kind === 'grades'
          ? !!x.evaluationId && !!x.studentId && typeof x.score === 'number'
          : !!x.lessonId && !!x.occurredOn && Array.isArray(x.presentStudentIds))
    );
  }
  private satisfied(p: Pending, x: RecordData) {
    if (p.mode === 'deactivate') return x.state === 'inactive';
    if (p.mode === 'entries') return x.presentStudentIds?.includes(p.target!) === p.add;
    return Object.entries(p.body).every(
      ([key, value]) =>
        key === 'reason' ||
        (key === 'presentStudentIds'
          ? (value as string[]).length === x.presentStudentIds?.length &&
            (value as string[]).every((id) => x.presentStudentIds!.includes(id))
          : x[key as keyof RecordData] === value),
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
        await firstValueFrom(
          this.api.deactivate(p.kind as 'evaluations' | 'grades', p.record!.id, p.record!.version),
        );
        if (generation !== this.generation) return;
        // A received 204 is the API confirmation. The inactive detail may become unavailable.
        this.success();
        await this.load();
        return;
      } else if (p.mode === 'entries')
        await firstValueFrom(this.api.entry(p.record!.id, p.target!, p.add!, p.record!.version));
      else {
        const response = await firstValueFrom(
          p.mode === 'create'
            ? this.api.create(p.kind, p.body, p.key)
            : this.api.patch(p.kind, p.record!.id, p.body, p.record!.version),
        );
        if (generation !== this.generation) return;
        if (!this.valid(response?.data, p.kind, p.record?.id))
          throw new Error('Resposta sem confirmação válida.');
        p = { ...p, resultId: response.data.id };
        this.pending.set(p);
      }
      confirmed = true;
      if (generation !== this.generation) return;
      const current = await firstValueFrom(this.api.get(p.kind, p.resultId || p.record!.id));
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
  private async confirmRelation(p: Pending, x: RecordData, generation: number) {
    if (p.kind !== 'evaluations' || p.mode === 'deactivate') return;
    const lesson = await firstValueFrom(this.lessonApi.get(x.lessonId!));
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
      let current: RecordData | undefined;
      if (p.mode === 'deactivate') {
        const rows = await firstValueFrom(this.api.all(p.kind));
        if (generation !== this.generation) return;
        current = rows.find((x) => x.id === p.record!.id);
        if (!this.valid(current, p.kind, p.record!.id))
          throw new Error('A coleção autorizada não confirma o estado desta identidade.');
      } else if (p.record || p.resultId) {
        const response = await firstValueFrom(this.api.get(p.kind, p.resultId || p.record!.id));
        if (!this.valid(response?.data, p.kind, p.resultId || p.record?.id))
          throw new Error('Consulta inválida.');
        current = response.data;
      } else {
        await firstValueFrom(this.api.all(p.kind));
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
      if (p.kind === 'evaluations' && p.body.lessonId) {
        const relation = await firstValueFrom(this.lessonApi.get(p.body.lessonId));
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
      this.draft.teacherId = this.lesson(this.draft.lessonId)?.teacherId || '';
      this.pending.set(null);
      this.state.set('ready');
      this.say('Recusa consultada. Revise os dados atuais antes de enviar uma nova operação.');
      return;
    }
    this.record = p.record;
    if (p.record) this.fill(p.record);
    if (p.mode === 'edit')
      this.draft = {
        ...this.draft,
        ...p.body,
        meeting:
          (p.body.weekday ?? p.record?.weekday) + '|' + (p.body.startTime ?? p.record?.startTime),
      };
    this.pending.set(null);
    this.state.set('ready');
    this.say('Base vigente consultada. Revise e confirme novamente.');
  }
  resume() {
    if (this.pending()) {
      this.opener = document.activeElement as HTMLElement;
      this.open.set(true);
    }
  }
  close() {
    this.dialog?.close();
    this.open.set(false);
    this.modalVersion++;
    this.modalLoading.set(false);
    if (!this.pending()) {
      this.record = null;
      this.draft = blank();
      this.state.set('ready');
      this.message.set('');
    }
  }
  private say(value: string) {
    this.message.set(value);
    this.focusFeedback = true;
  }
  ngAfterViewChecked() {
    const node = this.element.nativeElement.querySelector<HTMLDialogElement>('dialog');
    if (node && node !== this.dialog) {
      this.dialog = node;
      node.showModal();
      (
        node.querySelector<HTMLElement>('[data-cancel-action]') ||
        node.querySelector<HTMLElement>('input:not(:disabled),select:not(:disabled)') ||
        node.querySelector<HTMLElement>('.close-modal')
      )?.focus({ preventScroll: true });
    } else if (!node && this.dialog) {
      this.dialog = null;
      (this.opener?.isConnected
        ? this.opener
        : this.element.nativeElement.querySelector<HTMLElement>('.refresh')
      )?.focus({ preventScroll: true });
      this.opener = null;
    }
    if (
      node &&
      this.focusFeedback &&
      this.message() &&
      !['saving', 'checking'].includes(this.state())
    ) {
      node.querySelector<HTMLElement>('[role="status"]')?.focus({ preventScroll: true });
      this.focusFeedback = false;
    }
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
