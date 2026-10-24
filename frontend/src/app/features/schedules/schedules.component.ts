import { Component, DestroyRef, ElementRef, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom, forkJoin, of } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import { AcademicApi, Curriculum, Subject } from '../academic-structure/academic-api.service';
import { LessonsApi, Lesson } from '../lessons/lessons-api.service';
import {
  PeopleApi,
  DisplayReference,
  Profile,
  Membership,
} from '../users/data-access/people-api.service';
import {
  SchedulesApi,
  Schedule,
  ScheduleWrite,
  EligibleLesson,
  EligiblePage,
} from './schedules-api.service';
type Mode = 'create' | 'edit' | 'compose' | 'deactivate' | 'enroll';
type ListingAction = { mode: Exclude<Mode, 'create'>; label: string };
type State = 'ready' | 'saving' | 'unknown' | 'conflict' | 'checking' | 'verified' | 'success';
type Pending = {
  mode: Mode;
  record: Schedule | null;
  body: ScheduleWrite;
  key: string;
  target?: string;
  add?: boolean;
  createdId?: string;
};
const blank = (): ScheduleWrite => ({ studentId: '', curriculumId: '', lessonIds: [] });
@Component({
  selector: 'app-schedules',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './schedules.component.html',
  styleUrl: './schedules.component.scss',
})
export class SchedulesComponent {
  readonly api = inject(SchedulesApi);
  private readonly academic = inject(AcademicApi);
  private readonly lessonsApi = inject(LessonsApi);
  private readonly peopleApi = inject(PeopleApi);
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly manager = computed(() =>
    ['master', 'administrator'].includes(this.auth.context()?.role ?? ''),
  );
  readonly student = computed(() => this.auth.context()?.role === 'student');
  readonly allowed = computed(
    () => this.manager() || ['teacher', 'student'].includes(this.auth.context()?.role ?? ''),
  );
  readonly schedules = signal<Schedule[]>([]);
  readonly curricula = signal<Curriculum[]>([]);
  readonly subjects = signal<Subject[]>([]);
  readonly lessons = signal<Lesson[]>([]);
  readonly profiles = signal<Profile[]>([]);
  readonly openActions = signal<string | null>(null);
  readonly catalogError = signal(false);
  readonly members = signal<Membership[]>([]);
  readonly loading = signal(false);
  readonly modalLoading = signal(false);
  readonly error = signal('');
  readonly message = signal('');
  readonly messageTone = signal<'info' | 'success' | 'error'>('info');
  readonly open = signal(false);
  readonly state = signal<State>('ready');
  readonly pending = signal<Pending | null>(null);
  readonly options = signal<EligibleLesson[]>([]);
  readonly period = signal<EligiblePage['period'] | null>(null);
  readonly next = signal<string | null>(null);
  readonly pageIndex = signal(0);
  readonly locked = computed(
    () =>
      this.modalLoading() ||
      ['saving', 'unknown', 'conflict', 'checking', 'verified'].includes(this.state()) ||
      (this.mode !== 'enroll' && this.state() === 'success'),
  );
  readonly days: Record<string, string> = {
    monday: 'Segunda-feira',
    tuesday: 'Terça-feira',
    wednesday: 'Quarta-feira',
    thursday: 'Quinta-feira',
    friday: 'Sexta-feira',
    saturday: 'Sábado',
    sunday: 'Domingo',
  };
  mode: Mode = 'create';
  record: Schedule | null = null;
  draft = blank();
  private cursors: (string | undefined)[] = [undefined];
  private generation = 0;
  private loadVersion = 0;
  private modalVersion = 0;
  private catalogVersion = 0;
  private dialog: HTMLDialogElement | null = null;
  private opener: HTMLElement | null = null;
  private focusFeedback = false;
  constructor() {
    const destroy = inject(DestroyRef);
    this.auth.contextChanged.pipe(takeUntilDestroyed(destroy)).subscribe(() => this.clear());
    destroy.onDestroy(() => {
      this.generation++;
      this.dialog?.close();
    });
  }
  ngOnInit() {
    void this.load();
  }
  changeContext() {
    this.auth.logout().subscribe();
    void this.router.navigate(['/login'], { replaceUrl: true });
  }
  private clear() {
    this.generation++;
    this.loadVersion++;
    this.modalVersion++;
    this.catalogVersion++;
    this.dialog?.close();
    this.open.set(false);
    this.pending.set(null);
    this.record = null;
    this.schedules.set([]);
    this.curricula.set([]);
    this.subjects.set([]);
    this.lessons.set([]);
    this.profiles.set([]);
    this.closeActions();
    this.catalogError.set(false);
    this.members.set([]);
    this.options.set([]);
    this.period.set(null);
    this.next.set(null);
    this.cursors = [undefined];
    this.pageIndex.set(0);
    this.draft = blank();
    this.state.set('ready');
    this.message.set('');
    this.error.set('');
    this.loading.set(false);
    this.modalLoading.set(false);
    this.focusFeedback = false;
  }
  async load() {
    if (!this.allowed()) return;
    const generation = this.generation,
      version = ++this.loadVersion;
    this.loading.set(true);
    this.error.set('');
    try {
      const manager = this.manager();
      const data = await firstValueFrom(
        forkJoin({
          schedules: this.api.all(),
          curricula: this.academic.all<Curriculum>('curricula'),
          subjects: this.academic.all<Subject>('subjects'),
          lessons: this.lessonsApi.all(),
          profiles: manager ? this.peopleApi.profiles('student') : of([] as Profile[]),
          members: manager ? this.peopleApi.memberships() : of([] as Membership[]),
        }),
      );
      if (generation !== this.generation || version !== this.loadVersion) return;
      this.schedules.set(data.schedules);
      this.curricula.set(data.curricula);
      this.subjects.set(data.subjects);
      this.lessons.set(data.lessons);
      this.profiles.set(data.profiles);
      this.members.set(data.members);
    } catch (e) {
      if (generation === this.generation && version === this.loadVersion) {
        this.schedules.set([]);
        this.curricula.set([]);
        this.subjects.set([]);
        this.lessons.set([]);
        this.profiles.set([]);
        this.members.set([]);
        this.error.set(this.errorText(e));
      }
    } finally {
      if (generation === this.generation && version === this.loadVersion) this.loading.set(false);
    }
  }
  curriculum(id: string) {
    return this.curricula().find((x) => x.id === id);
  }
  lesson(id: string) {
    return this.lessons().find((x) => x.id === id);
  }
  subject(id: string) {
    return this.subjects().find((x) => x.id === id)?.name || id;
  }
  displayName(reference: DisplayReference | undefined) {
    return reference?.displayName || 'Nome indisponível';
  }
  name(id: string) {
    const schedule =
      this.record?.studentId === id
        ? this.record
        : this.schedules().find((x) => x.studentId === id);
    return this.displayName(
      schedule ? schedule.student : this.profiles().find((x) => x.id === id)?.person,
    );
  }
  availableActions(item: Schedule): ListingAction[] {
    if (item.state !== 'active') return [];
    if (this.student()) return [{ mode: 'enroll', label: 'Ver aulas disponíveis' }];
    if (!this.manager()) return [];
    return [
      { mode: 'edit', label: 'Editar grade' },
      { mode: 'compose', label: 'Compor aulas' },
      { mode: 'deactivate', label: 'Inativar grade' },
    ];
  }
  actionLabel(item: Schedule) {
    return this.displayName(item.student) + ' · ' + item.id;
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
  runAction(mode: ListingAction['mode'], item: Schedule) {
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
  students() {
    return this.profiles().filter(
      (p) =>
        p.state === 'active' &&
        this.members().some(
          (m) => m.personId === p.personId && m.role === 'student' && m.state === 'active',
        ),
    );
  }
  availableCurricula() {
    return this.curricula().filter(
      (x) => x.state === 'active' || x.id === this.record?.curriculumId,
    );
  }
  compositionLessons() {
    const curriculum = this.curriculum(
      this.mode === 'create' ? this.draft.curriculumId : this.record?.curriculumId || '',
    );
    return this.lessons().filter(
      (x) => x.state === 'active' && curriculum?.subjectIds.includes(x.subjectId),
    );
  }
  toggle(id: string, checked: boolean) {
    if (this.locked() || !this.manager() || !this.compositionLessons().some((x) => x.id === id))
      return;
    this.draft.lessonIds = checked
      ? [...new Set([...(this.draft.lessonIds || []), id])]
      : this.draft.lessonIds?.filter((x) => x !== id);
  }
  async begin(mode: Mode, record: Schedule | null = null) {
    if (
      this.pending() ||
      this.loading() ||
      (mode === 'enroll' ? !this.student() : !this.manager()) ||
      (record && record.state !== 'active')
    )
      return;
    const generation = this.generation,
      modal = ++this.modalVersion;
    this.closeActions();
    this.catalogError.set(false);
    this.mode = mode;
    this.record = null;
    this.draft = blank();
    this.message.set('');
    this.state.set('ready');
    this.options.set([]);
    this.period.set(null);
    this.cursors = [undefined];
    this.pageIndex.set(0);
    this.next.set(null);
    this.opener = document.activeElement as HTMLElement;
    this.open.set(true);
    if (!record) return;
    this.modalLoading.set(true);
    try {
      const response = await firstValueFrom(this.api.get(record.id));
      if (generation !== this.generation || modal !== this.modalVersion) return;
      if (!this.valid(response?.data, record.id)) throw new Error('Consulta sem grade válida.');
      this.record = response.data;
      this.draft = {
        studentId: response.data.studentId,
        curriculumId: response.data.curriculumId,
        lessonIds: [...response.data.lessonIds],
      };
      if (mode === 'enroll') await this.catalog(0);
    } catch (e) {
      if (generation === this.generation && modal === this.modalVersion) {
        this.state.set('conflict');
        this.say(this.errorText(e));
      }
    } finally {
      if (generation === this.generation && modal === this.modalVersion)
        this.modalLoading.set(false);
    }
  }
  async catalog(index: number) {
    if (!this.record || !this.student() || !this.open()) return;
    const generation = this.generation,
      modal = this.modalVersion,
      request = ++this.catalogVersion,
      id = this.record.id;
    this.modalLoading.set(true);
    this.catalogError.set(false);
    try {
      let target = index;
      let page = await firstValueFrom(this.api.eligible(id, this.cursors[target]));
      while (!page.data.length && target > 0) {
        target--;
        page = await firstValueFrom(this.api.eligible(id, this.cursors[target]));
      }
      if (
        generation !== this.generation ||
        modal !== this.modalVersion ||
        request !== this.catalogVersion
      )
        return;
      this.options.set(page.data);
      this.period.set(page.period);
      this.next.set(page.page.next);
      this.pageIndex.set(target);
      this.cursors = this.cursors.slice(0, target + 1);
      if (page.page.next) this.cursors[target + 1] = page.page.next;
    } catch (e) {
      if (
        generation === this.generation &&
        modal === this.modalVersion &&
        request === this.catalogVersion
      ) {
        this.options.set([]);
        this.next.set(null);
        this.catalogError.set(true);
        this.say('Não foi possível consultar as aulas. ' + this.errorText(e), 'error');
      }
    } finally {
      if (
        generation === this.generation &&
        modal === this.modalVersion &&
        request === this.catalogVersion
      )
        this.modalLoading.set(false);
    }
  }
  async page(delta: number) {
    if (!this.locked() && (delta < 0 ? this.pageIndex() > 0 : !!this.next()))
      await this.catalog(this.pageIndex() + delta);
  }
  async submit(form: HTMLFormElement) {
    if (!this.manager() || this.locked() || !form.reportValidity()) return;
    if (!this.draft.studentId || !this.draft.curriculumId) return;
    if (this.mode === 'create' && !this.students().some((x) => x.id === this.draft.studentId))
      return;
    if (!this.availableCurricula().some((x) => x.id === this.draft.curriculumId)) return;
    if (this.mode === 'edit' && this.draft.curriculumId === this.record?.curriculumId) {
      this.say('Nenhuma alteração.');
      return;
    }
    await this.write({
      mode: this.mode,
      record: this.record,
      body: { ...this.draft, lessonIds: [...(this.draft.lessonIds || [])] },
      key: crypto.randomUUID(),
    });
  }
  async enroll(lesson: EligibleLesson) {
    if (
      !this.student() ||
      this.locked() ||
      !this.record ||
      !this.options().some((x) => x.id === lesson.id)
    )
      return;
    await this.write({
      mode: 'enroll',
      record: this.record,
      body: blank(),
      key: '',
      target: lesson.id,
      add: true,
    });
  }
  async relation(id: string, add: boolean) {
    if (
      !this.manager() ||
      this.locked() ||
      !this.record ||
      (add && !this.compositionLessons().some((x) => x.id === id))
    )
      return;
    await this.write({
      mode: 'compose',
      record: this.record,
      body: blank(),
      key: '',
      target: id,
      add,
    });
  }
  async deactivate() {
    if (!this.manager() || this.locked() || !this.record) return;
    await this.write({ mode: 'deactivate', record: this.record, body: blank(), key: '' });
  }
  private async write(p: Pending) {
    const generation = this.generation;
    this.pending.set(p);
    this.state.set('saving');
    this.say('Salvando…');
    let confirmed = false;
    try {
      if (p.mode === 'create' || p.mode === 'edit') {
        const result = await firstValueFrom(
          p.mode === 'create'
            ? this.api.create(p.body, p.key)
            : this.api.patch(p.record!.id, p.body.curriculumId, p.record!.version),
        );
        confirmed = true;
        if (!this.valid(result?.data, p.record?.id))
          throw new Error('Resposta sem confirmação válida.');
        p.createdId = result.data.id;
      } else if (p.mode === 'deactivate') {
        await firstValueFrom(this.api.deactivate(p.record!.id, p.record!.version));
        confirmed = true;
      } else {
        await firstValueFrom(this.api.lesson(p.record!.id, p.target!, p.add!, p.record!.version));
        confirmed = true;
      }
      if (generation !== this.generation) return;
      await this.confirm(p, generation);
    } catch (e) {
      if (generation !== this.generation) return;
      const status = confirmed ? 0 : this.status(e);
      if (status === 409) {
        this.state.set('conflict');
        this.say('Conflito. Consulte a situação vigente antes de repetir.');
      } else if (!status || status >= 500 || (status >= 200 && status < 300)) {
        this.state.set('unknown');
        this.say('Resultado desconhecido. Consulte a situação vigente antes de repetir.');
      } else if ([403, 404].includes(status)) {
        this.state.set('conflict');
        this.say('Operação recusada. Consulte a situação vigente antes de continuar.');
      } else {
        this.pending.set(null);
        this.state.set('ready');
        this.say('Operação recusada. ' + this.errorText(e));
      }
    }
  }
  private async satisfied(p: Pending, current: Schedule): Promise<boolean> {
    if (p.mode === 'enroll') {
      const lesson = await firstValueFrom(this.lessonsApi.get(p.target!));
      if (!lesson?.data || lesson.data.id !== p.target || !Array.isArray(lesson.data.studentIds))
        throw new Error('Consulta da participação inválida.');
      return (
        current.lessonIds.includes(p.target!) && lesson.data.studentIds.includes(current.studentId)
      );
    }
    if (p.mode === 'compose') return current.lessonIds.includes(p.target!) === p.add;
    if (p.mode === 'deactivate') return current.state === 'inactive';
    if (p.mode === 'edit') return current.curriculumId === p.body.curriculumId;
    return (
      current.studentId === p.body.studentId &&
      current.curriculumId === p.body.curriculumId &&
      current.lessonIds.length === (p.body.lessonIds || []).length &&
      (p.body.lessonIds || []).every((x) => current.lessonIds.includes(x))
    );
  }
  private async confirm(p: Pending, generation: number) {
    const result = await firstValueFrom(this.api.get(p.createdId || p.record!.id));
    if (generation !== this.generation) return;
    if (
      !this.valid(result?.data, p.createdId || p.record?.id) ||
      !(await this.satisfied(p, result.data))
    )
      throw new Error('A consulta não confirmou a operação.');
    if (generation !== this.generation) return;
    this.record = result.data;
    this.success();
    await this.load();
    if (generation === this.generation && this.mode === 'enroll' && this.open())
      await this.catalog(this.pageIndex());
  }
  private success() {
    this.pending.set(null);
    this.state.set('success');
    this.say(
      'Operação confirmada. ' +
        (this.mode === 'enroll'
          ? 'Matrícula efetivada; você pode escolher outra aula ou fechar.'
          : 'Feche esta janela para continuar.'),
    );
  }
  async check() {
    const p = this.pending();
    if (
      !p ||
      !['unknown', 'conflict', 'verified'].includes(this.state()) ||
      !(p.mode === 'enroll' ? this.student() : this.manager())
    )
      return;
    const generation = this.generation;
    this.state.set('checking');
    this.say('Consultando a situação vigente…');
    try {
      if (p.mode === 'create' && !p.createdId) {
        // Multiple schedules per student are permitted: matching rows do not identify this creation.
        await firstValueFrom(this.api.all());
        if (generation !== this.generation) return;
        this.state.set('verified');
        this.say('Consulta concluída. Retome com a mesma chave para recuperar a criação.');
        return;
      }
      const result = await firstValueFrom(this.api.get(p.createdId || p.record!.id));
      if (generation !== this.generation) return;
      if (!this.valid(result?.data, p.createdId || p.record?.id))
        throw new Error('Consulta sem grade válida.');
      let applied = false;
      try {
        applied = await this.satisfied(p, result.data);
      } catch (e) {
        // An unregistered student cannot read that lesson. Safe 404 plus absent association permits review.
        if (
          !(
            p.mode === 'enroll' &&
            this.status(e) === 404 &&
            !result.data.lessonIds.includes(p.target!)
          )
        )
          throw e;
      }
      if (generation !== this.generation) return;
      this.record = result.data;
      if (applied) this.success();
      else {
        this.pending.set({ ...p, record: result.data });
        this.state.set('verified');
        this.say(
          'Consulta concluída. Operação sem confirmação; revise e confirme sobre a versão atual.',
        );
      }
      await this.load();
      if (generation === this.generation && this.mode === 'enroll' && this.open())
        await this.catalog(this.pageIndex());
    } catch (e) {
      if (generation === this.generation) {
        this.state.set('unknown');
        this.say('A consulta falhou. Resultado continua desconhecido. ' + this.errorText(e));
      }
    }
  }
  async review() {
    const p = this.pending();
    if (!p || this.state() !== 'verified') return;
    if (
      p.mode === 'create' ||
      p.mode === 'enroll' ||
      p.mode === 'compose' ||
      p.mode === 'deactivate'
    ) {
      await this.write(p);
      return;
    }
    this.record = p.record;
    this.draft = {
      studentId: p.record!.studentId,
      curriculumId: p.body.curriculumId,
      lessonIds: [...p.record!.lessonIds],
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
    this.catalogVersion++;
    this.modalLoading.set(false);
    if (!this.pending()) {
      this.record = null;
      this.draft = blank();
      this.options.set([]);
      this.message.set('');
      this.state.set('ready');
    }
  }
  private say(message: string, tone?: 'info' | 'success' | 'error') {
    this.message.set(message);
    this.messageTone.set(
      tone ??
        (this.state() === 'success'
          ? 'success'
          : ['ready', 'unknown', 'conflict'].includes(this.state())
            ? 'error'
            : 'info'),
    );
    this.focusFeedback = true;
  }
  ngAfterViewChecked() {
    const node = this.element.nativeElement.querySelector<HTMLDialogElement>('dialog');
    if (node && node !== this.dialog) {
      this.dialog = node;
      node.showModal();
      (this.mode === 'deactivate'
        ? node.querySelector<HTMLElement>('[data-cancel-action]')
        : this.mode === 'enroll'
          ? node.querySelector<HTMLElement>('.close-modal')
          : node.querySelector<HTMLElement>('select:not(:disabled),input:not(:disabled)') ||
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
  private valid(data: Schedule | undefined, id?: string): data is Schedule {
    return (
      !!data &&
      (!id || data.id === id) &&
      !!data.id &&
      !!data.studentId &&
      !!data.curriculumId &&
      Array.isArray(data.lessonIds) &&
      Number.isInteger(data.version) &&
      data.version > 0
    );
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
