import { MatButtonModule } from '@angular/material/button';
import {
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  afterNextRender,
  computed,
  inject,
  viewChild,
  ChangeDetectionStrategy,
} from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { PRIMARY_OUTLET, Router } from '@angular/router';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { AuthService } from '../../core/services/auth.service';
import { ContextBadgeComponent } from '../../shared/ui/context-badge/context-badge.component';
import { ListFilterComponent } from '../../shared/ui/list-filter/list-filter.component';
import { RecordListComponent } from '../../shared/ui/record-list/record-list.component';
import { RecordModalComponent } from '../../shared/ui/record-modal/record-modal.component';
import {
  RecordAction,
  RecordActionsComponent,
} from '../../shared/ui/record-actions/record-actions.component';
import {
  PresentationState,
  StateBannerComponent,
} from '../../shared/ui/state-banner/state-banner.component';
import { LessonsCoordinator, Mode } from './lessons.coordinator';
import { Lesson, MeetingWrite } from './lessons-api.service';
import { DisplayReference } from '../users';
import { LessonParticipantsComponent } from './lesson-participants.component';

@Component({
  selector: 'app-lessons',
  standalone: true,
  imports: [
    MatButtonModule,
    ReactiveFormsModule,
    ContextBadgeComponent,
    ListFilterComponent,
    RecordListComponent,
    RecordModalComponent,
    RecordActionsComponent,
    StateBannerComponent,
    LessonParticipantsComponent,
  ],
  providers: [LessonsCoordinator],
  templateUrl: './lessons.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './lessons.component.scss',
})
export class LessonsComponent implements OnInit {
  readonly model = inject(LessonsCoordinator);
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('editorFallback');
  readonly allowed = this.model.allowed;
  readonly manager = this.model.manager;
  readonly writer = this.model.writer;
  readonly lessons = this.model.lessons;
  readonly evaluations = this.model.evaluations;
  readonly subjects = this.model.subjects;
  readonly profiles = this.model.profiles;
  readonly loading = this.model.loading;
  readonly modalLoading = this.model.modalLoading;
  readonly error = this.model.error;
  readonly message = this.model.message;
  readonly open = this.model.open;
  readonly state = this.model.state;
  readonly pending = this.model.pending;
  readonly locked = this.model.locked;
  readonly days = this.model.days;
  readonly form = this.model.form;
  readonly meetingForm = this.model.meetingForm;
  readonly studentControl = this.model.studentControl;
  readonly searchControl = new FormControl('', { nonNullable: true });
  private readonly search = toSignal(this.searchControl.valueChanges, { initialValue: '' });
  readonly visibleLessons = computed(() =>
    this.lessons().filter((x) =>
      [x.name, x.id].join(' ').toLocaleLowerCase().includes(this.search().toLocaleLowerCase()),
    ),
  );
  readonly participantOfferings = computed(() =>
    this.model.offerings().map((offering) => ({
      id: offering.id,
      label: this.model.offeringLabel(offering),
    })),
  );
  readonly participantAction = computed(() =>
    this.model.canWithdraw() ? 'withdraw' : this.model.legacyParticipation() ? 'remove' : null,
  );
  readonly presentation = computed<PresentationState>(() =>
    this.modalLoading() || ['saving', 'checking'].includes(this.state())
      ? 'loading'
      : this.state() === 'conflict'
        ? 'conflict'
        : this.state() === 'unknown'
          ? 'unknown'
          : 'ready',
  );
  constructor() {
    const previous = this.router.currentNavigation()?.previousNavigation?.finalUrl;
    if (previous?.root.children[PRIMARY_OUTLET]?.segments[0]?.path === 'academic-records') {
      afterNextRender(() => this.heading()?.nativeElement.focus());
    }
    this.searchControl.valueChanges
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe(() => this.model.cancelRoutine());
    this.auth.contextChanged
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe(() => this.searchControl.reset());
  }
  ngOnInit(): void {
    void this.load();
  }
  changeContext(): void {
    this.auth.logout().subscribe();
    void this.router.navigate(['/login'], { replaceUrl: true });
  }
  get mode(): Mode {
    return this.model.mode;
  }
  get record(): Lesson | null {
    return this.model.record;
  }
  get selected(): string[] {
    return this.model.selected;
  }
  set selected(value: string[]) {
    this.model.selected = value;
  }
  get meetings(): MeetingWrite[] {
    return this.model.meetings;
  }
  set meetings(value: MeetingWrite[]) {
    this.model.meetings = value;
  }
  availableActions(item: Lesson): RecordAction[] {
    if (!this.allowed() || !this.model.lessons().some(row => row.id === item.id)) return [];
    const disabled = !!this.pending() || this.loading() || this.modalLoading();
    const routine = { id: 'routine', label: 'Ver rotina', disabled };
    if (!this.writer()) return [routine];
    return [
      { id: 'edit', label: 'Editar', disabled: this.loading() || this.modalLoading() ||
        !this.model.canEditWhileRecovering(item.id) },
      { id: 'relations', label: 'Alunos e encontros', disabled },
      routine,
      ...(this.manager() && item.state === 'active'
        ? [{ id: 'deactivate', label: 'Desativar', tone: 'danger' as const, disabled }]
        : []),
    ];
  }
  actionLabel(item: Lesson): string {
    return item.name + ' · ' + item.id;
  }
  runAction(action: string, item: Lesson): void {
    if (!this.availableActions(item).some((x) => x.id === action && !x.disabled)) return;
    if (action === 'routine') void this.model.openRoutine(item);
    if (action === 'edit' || action === 'relations' || action === 'deactivate')
      void this.begin(action, item);
  }
  title(): string {
    if (this.mode === 'routine') return 'Ver rotina';
    return this.mode === 'create'
      ? 'Criar aula'
      : this.mode === 'edit'
        ? 'Editar aula'
        : this.mode === 'relations'
          ? 'Alunos e encontros'
          : 'Desativar aula';
  }
  modalContext(): string {
    return `${this.record?.name ?? 'Nova aula'} · ${this.record?.id ?? 'Organização atual'}`;
  }
  displayName(reference: DisplayReference | undefined): string {
    return this.model.displayName(reference);
  }
  name(id: string): string {
    return this.model.name(id);
  }
  subject(id: string) {
    return this.model.subject(id);
  }
  day(id: string): string {
    return this.model.day(id);
  }
  eligible(role: 'teacher' | 'student') {
    return this.model.eligible(role);
  }
  studentOptions(): string[] {
    return this.model.studentOptions();
  }
  participantRoster() {
    return this.model.canShowRoster()
      ? this.model.rosterIds().map((id) => ({ id, name: this.name(id) }))
      : null;
  }
  withdrawalName(): string | null {
    const target = this.model.withdrawal();
    return target ? this.name(target.studentId) : null;
  }
  legacyEnrollment(record: Lesson) {
    if (!this.model.legacyParticipation()) return null;
    return {
      control: this.studentControl,
      options: this.studentOptions()
        .filter((id) => !record.studentIds.includes(id))
        .map((id) => ({ id, name: this.name(id) })),
    };
  }
  load(): Promise<void> {
    return this.model.load();
  }
  begin(mode: Mode, record: Lesson | null = null): Promise<void> {
    return this.model.begin(mode, record);
  }
  toggle(id: string, event: Event): void {
    if (event.target instanceof HTMLInputElement) this.model.toggle(id, event.target.checked);
  }
  addDraftMeeting(): void {
    this.model.addDraftMeeting();
  }
  removeDraftMeeting(index: number): void {
    this.model.removeDraftMeeting(index);
  }
  submit(): Promise<void> {
    return this.model.submit();
  }
  student(id: string, add: boolean): Promise<void> {
    return this.model.student(id, add);
  }
  removeMeeting(id: string): Promise<void> {
    return this.model.removeMeeting(id);
  }
  deactivate(): Promise<void> {
    return this.model.deactivate();
  }
  check(): Promise<void> {
    return this.model.check();
  }
  review(): Promise<void> {
    return this.model.review();
  }
  resume(): void {
    this.model.resume();
  }
  close(): void {
    this.model.close();
  }
}
