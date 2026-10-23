import {
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  computed,
  inject,
  signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom, forkJoin, of, Observable } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import { AcademicApi, Subject } from '../academic-structure/academic-api.service';
import {
  PeopleApi,
  Profile,
  Membership,
  DisplayReference,
} from '../users/data-access/people-api.service';
import {
  Lesson,
  LessonWrite,
  LessonPatch,
  MeetingWrite,
  LessonEvaluation,
  LessonsApi,
} from './lessons-api.service';
type Mode = 'create' | 'edit' | 'relations' | 'deactivate';
type ListingAction = { mode: Exclude<Mode, 'create'>; label: string };
type State = 'ready' | 'saving' | 'unknown' | 'checking' | 'conflict' | 'verified' | 'success';
type Pending = {
  mode: Mode | 'student' | 'addMeeting' | 'removeMeeting';
  record: Lesson | null;
  body: Partial<LessonWrite>;
  key: string;
  target?: string;
  add?: boolean;
  meeting?: MeetingWrite;
};
const blank = () => ({
  name: '',
  subjectId: '',
  teacherId: '',
  durationMinutes: null as number | null,
  semester: '',
});
@Component({
  selector: 'app-lessons',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './lessons.component.html',
  styleUrl: './lessons.component.scss',
})
export class LessonsComponent {
  readonly api = inject(LessonsApi);
  private readonly academic = inject(AcademicApi);
  private readonly peopleApi = inject(PeopleApi);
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
  readonly evaluations = signal<LessonEvaluation[]>([]);
  readonly subjects = signal<Subject[]>([]);
  readonly profiles = signal<Profile[]>([]);
  readonly members = signal<Membership[]>([]);
  readonly loading = signal(false);
  readonly modalLoading = signal(false);
  readonly error = signal('');
  readonly message = signal('');
  readonly open = signal(false);
  readonly openActions = signal<string | null>(null);
  readonly state = signal<State>('ready');
  readonly pending = signal<Pending | null>(null);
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
  draft = blank();
  selected: string[] = [];
  meetings: MeetingWrite[] = [];
  meetingDraft = { weekday: '', startTime: '' };
  studentId = '';
  search = '';
  private generation = 0;
  private loadVersion = 0;
  private modalVersion = 0;
  private dialog: HTMLElement | null = null;
  private opener: HTMLElement | null = null;
  constructor() {
    this.auth.contextChanged.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(() => {
      this.closeActions();
      this.generation++;
      this.loadVersion++;
      this.modalVersion++;
      this.lessons.set([]);
      this.evaluations.set([]);
      this.subjects.set([]);
      this.profiles.set([]);
      this.members.set([]);
      this.open.set(false);
      this.pending.set(null);
      this.record = null;
      this.draft = blank();
      this.selected = [];
      this.meetings = [];
      this.meetingDraft = { weekday: '', startTime: '' };
      this.studentId = '';
      this.search = '';
      this.state.set('ready');
      this.message.set('');
      this.error.set('');
      this.loading.set(false);
      this.modalLoading.set(false);
    });
  }
  ngOnInit() {
    void this.load();
  }
  changeContext() {
    this.auth.logout().subscribe();
    void this.router.navigate(['/login'], { replaceUrl: true });
  }
  get visibleLessons() {
    return this.lessons().filter((x) =>
      [x.name, x.id].join(' ').toLocaleLowerCase().includes(this.search.toLocaleLowerCase()),
    );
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
  availableActions(item: Lesson): ListingAction[] {
    if (!this.writer()) return [];
    return [
      { mode: 'edit', label: 'Editar' },
      { mode: 'relations', label: 'Alunos e encontros' },
      ...(this.manager() && item.state === 'active'
        ? [{ mode: 'deactivate' as const, label: 'Desativar' }]
        : []),
    ];
  }
  actionLabel(item: Lesson) {
    return item.name + ' · ' + item.id;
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
  runAction(mode: ListingAction['mode'], item: Lesson) {
    if (
      this.pending() ||
      this.loading() ||
      this.modalLoading() ||
      !this.availableActions(item).some((action) => action.mode === mode)
    )
      return;
    this.closeActions(true);
    void this.begin(mode, item);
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
    this.draft = blank();
    this.selected = [];
    this.meetings = [];
    this.meetingDraft = { weekday: '', startTime: '' };
    this.studentId = '';
    if (!this.manager()) this.draft.teacherId = this.eligible('teacher')[0]?.id || '';
    this.message.set('');
    this.state.set('ready');
    this.open.set(true);
    if (!record) return;
    this.modalLoading.set(true);
    try {
      const current = await firstValueFrom(this.api.get(record.id));
      if (generation !== this.generation || modal !== this.modalVersion) return;
      if (!this.valid(current?.data, record.id)) throw new Error('Consulta sem registro válido.');
      this.record = current.data;
      this.fill(current.data);
    } catch (e) {
      if (generation === this.generation && modal === this.modalVersion) {
        this.message.set(this.errorText(e));
        this.state.set('conflict');
      }
    } finally {
      if (generation === this.generation && modal === this.modalVersion)
        this.modalLoading.set(false);
    }
  }
  private fill(data: Lesson) {
    this.draft = {
      name: data.name,
      subjectId: data.subjectId,
      teacherId: data.teacherId,
      durationMinutes: data.durationMinutes,
      semester: String(data.semester),
    };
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
    const { weekday, startTime } = this.meetingDraft;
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
      this.meetingDraft = { weekday: '', startTime: '' };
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
  async submit(form: HTMLFormElement) {
    if (!this.writer() || this.locked() || !form.reportValidity()) return;
    const name = this.draft.name.trim(),
      duration = Number(this.draft.durationMinutes),
      semester = Number(this.draft.semester);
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
    const subject = this.subject(this.draft.subjectId);
    if (
      !subject ||
      (subject.state !== 'active' && this.draft.subjectId !== this.record?.subjectId)
    ) {
      this.message.set('Selecione uma disciplina ativa pertinente.');
      return;
    }
    if (
      !this.eligible('teacher').some((p) => p.id === this.draft.teacherId) &&
      this.draft.teacherId !== this.record?.teacherId
    ) {
      this.message.set('Selecione um professor elegível no contexto.');
      return;
    }
    if (!this.manager() && this.draft.teacherId !== this.eligible('teacher')[0]?.id) return;
    const body: LessonWrite = {
      name,
      durationMinutes: duration,
      semester,
      teacherId: this.draft.teacherId,
      subjectId: this.draft.subjectId,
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
    const generation = this.generation;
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
        this.record = response.data;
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
      // Always read the published relationship after a mutation, including teacher transfer.
      const id = this.record?.id || p.record?.id;
      if (!id) throw new Error('Resultado sem identificação.');
      const current = await firstValueFrom(this.api.get(id));
      if (generation !== this.generation) return;
      if (!this.valid(current?.data, id) || !this.satisfied(p, current.data))
        throw new Error('A consulta não confirmou a operação.');
      await this.refreshEvaluations(p, current.data, generation);
      if (generation !== this.generation) return;
      this.record = current.data;
      this.success();
      await this.load();
    } catch (e) {
      if (generation !== this.generation) return;
      const status = confirmed ? 0 : this.status(e);
      if (status === 409) {
        this.state.set('conflict');
        this.message.set('Conflito. Consulte a situação vigente antes de revisar o rascunho.');
      } else if (!status || status >= 500 || (status >= 200 && status < 300)) {
        this.state.set('unknown');
        this.message.set('Resultado desconhecido. Consulte a situação vigente antes de repetir.');
      } else if (status === 403 || status === 404) {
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
  private success() {
    this.pending.set(null);
    this.state.set('success');
    this.message.set('Operação confirmada. Feche esta janela para continuar.');
  }
  async check() {
    const p = this.pending();
    if (!p || !this.writer() || !['unknown', 'conflict', 'verified'].includes(this.state())) return;
    const generation = this.generation;
    this.state.set('checking');
    this.message.set('Consultando a situação vigente…');
    try {
      let current: Lesson | undefined;
      // An unconfirmed creation can only be recovered by replaying its same key after consultation.
      if (!p.record && p.mode === 'create') await firstValueFrom(this.api.all());
      else {
        const result = await firstValueFrom(this.api.get(p.record!.id));
        if (!this.valid(result?.data, p.record!.id)) throw new Error('Consulta inválida.');
        current = result.data;
      }
      if (generation !== this.generation) return;
      if (current) await this.refreshEvaluations(p, current, generation);
      if (generation !== this.generation) return;
      if (current && this.satisfied(p, current)) {
        this.record = current;
        this.success();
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
      await this.write(p);
      return;
    }
    this.record = p.record;
    if (p.mode === 'edit' && p.record) {
      // Rebase only the original intent; preserve unrelated concurrent changes.
      this.fill(p.record);
      this.draft = {
        ...this.draft,
        ...p.body,
        semester: String(p.body.semester ?? p.record.semester),
      };
    }
    this.pending.set(null);
    this.state.set('ready');
    this.message.set('Base vigente consultada. Revise e confirme novamente.');
  }
  resume() {
    if (this.pending()) this.open.set(true);
  }
  close() {
    this.open.set(false);
    this.modalVersion++;
    this.modalLoading.set(false);
    if (!this.pending()) {
      this.record = null;
      this.draft = blank();
      this.selected = [];
      this.meetings = [];
      this.meetingDraft = { weekday: '', startTime: '' };
      this.studentId = '';
      this.message.set('');
      this.state.set('ready');
    }
  }
  @HostListener('document:keydown.escape') escape() {
    if (this.element.nativeElement.querySelector('[popover]:popover-open')) this.closeActions(true);
    else if (this.open()) this.close();
  }
  ngAfterViewChecked() {
    const dialog = this.element.nativeElement.querySelector<HTMLElement>('[role="dialog"]');
    if (dialog && dialog !== this.dialog) {
      this.opener = document.activeElement as HTMLElement;
      this.dialog = dialog;
      (
        dialog.querySelector<HTMLElement>('[data-cancel-action]') ??
        dialog.querySelector<HTMLElement>('input:not(:disabled),select:not(:disabled)') ??
        dialog.querySelector<HTMLElement>('button:not(:disabled)') ??
        dialog
      ).focus({ preventScroll: true });
    } else if (!dialog && this.dialog) {
      this.dialog = null;
      (this.opener?.isConnected && !this.opener.matches(':disabled')
        ? this.opener
        : this.element.nativeElement.querySelector<HTMLElement>('.refresh')
      )?.focus({ preventScroll: true });
      this.opener = null;
    }
  }
  trap(event: KeyboardEvent) {
    if (event.key !== 'Tab') return;
    const nodes = Array.from(
        (event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]',
        ),
      ).filter((x) => x.offsetParent !== null),
      first = nodes[0],
      last = nodes[nodes.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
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
