import { MatButtonModule } from '@angular/material/button';
import { Component, DestroyRef, OnInit, computed, inject, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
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
import {
  AcademicStructureCoordinator,
  Mode,
  StructureEditor,
} from './academic-structure.coordinator';
import { Kind, Offering, Policy, RecordData } from './academic.models';
import { AcademicOfferingsListComponent } from './academic-offerings-list.component';

@Component({
  selector: 'app-academic-structure',
  standalone: true,
  imports: [
    MatButtonModule,
    CommonModule,
    ReactiveFormsModule,
    ContextBadgeComponent,
    ListFilterComponent,
    RecordListComponent,
    RecordModalComponent,
    RecordActionsComponent,
    StateBannerComponent,
    AcademicOfferingsListComponent,
  ],
  providers: [AcademicStructureCoordinator],
  templateUrl: './academic-structure.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './academic-structure.component.scss',
})
export class AcademicStructureComponent implements OnInit {
  readonly model = inject(AcademicStructureCoordinator);
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  readonly allowed = this.model.allowed;
  readonly manager = this.model.manager;
  readonly subjects = this.model.subjects;
  readonly curricula = this.model.curricula;
  readonly loading = this.model.loading;
  readonly error = this.model.error;
  readonly message = this.model.message;
  readonly open = this.model.open;
  readonly state = this.model.state;
  readonly modalLoading = this.model.modalLoading;
  readonly activeSubjects = this.model.activeSubjects;
  readonly locked = this.model.locked;
  readonly pending = this.model.pending;
  readonly subjectForm = this.model.subjectForm;
  readonly curriculumForm = this.model.curriculumForm;
  readonly relationControl = this.model.relationControl;
  readonly filters = new FormGroup({
    search: new FormControl('', { nonNullable: true }),
    lifecycle: new FormControl('', { nonNullable: true }),
    catalogScope: new FormControl('', { nonNullable: true }),
  });
  private readonly filterValue = toSignal(this.filters.valueChanges, {
    initialValue: this.filters.getRawValue(),
  });
  readonly visibleSubjects = computed(() => this.subjects().filter((x) => this.matches(x)));
  readonly visibleCurricula = computed(() => this.curricula().filter((x) => this.matches(x)));
  readonly visiblePolicies = computed(() =>
    this.model
      .policies()
      .filter((policy) => this.matchesCatalog(policy.id === this.model.currentPolicy()?.id)),
  );
  readonly visibleOfferings = computed(() =>
    this.model.offerings().filter((offering) => this.matchesCatalog(offering.state === 'open')),
  );
  readonly visibleOffering = computed(() => {
    const selected = this.model.offering();
    return selected && this.visibleOfferings().some(({ id }) => id === selected.id)
      ? selected
      : null;
  });
  readonly offeringRows = computed(() =>
    this.visibleOfferings().map((offering) => ({ offering, label: this.offeringLabel(offering) })),
  );
  readonly offeringListState = computed(() => {
    if (this.model.catalogLoading()) return 'loading';
    if (this.model.catalogError() && !this.model.offerings().length) return 'error';
    return this.visibleOfferings().length ? 'ready' : 'empty';
  });
  readonly offeringDetails = computed(() => {
    const offering = this.visibleOffering();
    if (!offering) return null;
    const policy = this.policy(offering.policyId);
    return {
      offering,
      label: this.offeringLabel(offering),
      policyStatus: this.policyStatus(offering.policyId),
      policySummary: policy ? this.policySummary(policy) : null,
    };
  });
  readonly availableCurricula = computed(
    () => new Map(this.model.readyCurricula().map((item) => [item.curriculumId, item])),
  );
  readonly shiftsById = computed(
    () => new Map(this.model.shifts().map((shift) => [shift.id, shift])),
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
    this.model.contextCleared
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe(() => this.clearFilters());
  }
  ngOnInit(): void {
    void this.load();
  }
  get kind(): Kind {
    return this.model.kind;
  }
  get mode(): Mode {
    return this.model.mode;
  }
  get record(): RecordData | null {
    return this.model.record;
  }
  load(): Promise<void> {
    return this.model.load();
  }
  changeContext(): void {
    this.auth.logout().subscribe();
    void this.router.navigate(['/login'], { replaceUrl: true });
  }
  clearFilters(): void {
    this.filters.reset({ search: '', lifecycle: '', catalogScope: '' });
  }
  private matchesCatalog(current: boolean): boolean {
    const { catalogScope } = this.filterValue();
    return !catalogScope || (catalogScope === 'current' ? current : !current);
  }

  filterCatalog(): void {
    const selected = this.model.offering();
    if (!selected || !this.visibleOfferings().some(({ id }) => id === selected.id)) {
      this.model.clearOfferingSelection();
    }
  }
  private matches(item: RecordData): boolean {
    const { search = '', lifecycle = '' } = this.filterValue();
    return (
      (!lifecycle || item.state === lifecycle) &&
      [item.name, item.id].join(' ').toLocaleLowerCase().includes(search.toLocaleLowerCase())
    );
  }
  availableActions(kind: Kind, item: RecordData): RecordAction[] {
    if (!this.manager()) return [];
    const catalogEditorDisabled = !!this.pending() || this.loading() || this.modalLoading();
    const disabled = catalogEditorDisabled || this.model.catalogBlocked();
    return [
      { id: 'edit', label: 'Editar', disabled: this.loading() || this.modalLoading() ||
        this.model.catalogBlocked() || !this.model.canEditWhileRecovering(kind, item.id) },
      ...(kind === 'curricula'
        ? [
            { id: 'relations', label: 'Disciplinas', disabled },
            { id: 'composition', label: 'Ver composição', disabled: catalogEditorDisabled },
            { id: 'structure', label: 'Períodos e turno', disabled: catalogEditorDisabled },
          ]
        : []),
      ...(item.state === 'active'
        ? [{ id: 'deactivate', label: 'Desativar', tone: 'danger' as const, disabled }]
        : []),
    ];
  }
  actionLabel(item: RecordData): string {
    return item.name + ' · ' + item.id;
  }
  runAction(kind: Kind, action: string, item: RecordData): void {
    if (!this.availableActions(kind, item).some((x) => x.id === action && !x.disabled)) return;
    if ((action === 'structure' || action === 'composition') && 'subjectIds' in item) {
      if (!this.model.catalogOpen()) void this.model.loadCatalog();
      void this.model.beginCatalog('structure', item, undefined, action === 'composition');
    }
    if (action === 'edit' || action === 'relations' || action === 'deactivate')
      void this.begin(kind, action, item);
  }
  title(): string {
    const name = this.kind === 'subjects' ? 'disciplina' : 'currículo';
    return this.mode === 'relations'
      ? 'Disciplinas do currículo'
      : (this.mode === 'create' ? 'Criar ' : this.mode === 'edit' ? 'Editar ' : 'Desativar ') +
          name;
  }
  modalContext(): string {
    return `${this.record?.name ?? 'Novo cadastro'} · ${this.record?.id ?? 'Organização atual'}${
      this.record ? ' · ' + this.record.state : ''
    }`;
  }
  begin(kind: Kind, mode: Mode, record: RecordData | null = null): Promise<void> {
    return this.model.begin(kind, mode, record);
  }
  subject(id: string) {
    return this.model.subject(id);
  }
  relations(): string[] {
    return this.model.relations();
  }
  toggle(id: string, event: Event): void {
    if (event.target instanceof HTMLInputElement) this.model.toggle(id, event.target.checked);
  }
  submit(): Promise<void> {
    return this.model.submit();
  }
  deactivate(): Promise<void> {
    return this.model.deactivate();
  }
  relation(id: string, add: boolean): Promise<void> {
    return this.model.relation(id, add);
  }
  check(): Promise<void> {
    return this.model.check();
  }
  review(): void {
    this.model.review();
  }
  resume(): void {
    this.model.resume();
  }
  close(): void {
    this.model.close();
  }

  readonly catalogTitles: Record<StructureEditor, string> = {
    shift: 'Cadastrar ou editar turno',
    policy: 'Criar política escolar',
    structure: 'Períodos e turno do currículo',
    offering: 'Criar realização',
    associate: 'Associar aula existente',
  };
  readonly days: Readonly<Record<string, string>> = {
    monday: 'Segunda-feira',
    tuesday: 'Terça-feira',
    wednesday: 'Quarta-feira',
    thursday: 'Quinta-feira',
    friday: 'Sexta-feira',
    saturday: 'Sábado',
    sunday: 'Domingo',
  };

  readonly catalogPresentation = computed<PresentationState>(() => {
    const state = this.model.catalogState();
    if (state === 'saving' || state === 'checking') return 'loading';
    return state === 'unknown' || state === 'conflict' ? state : 'ready';
  });

  minutes(value: number): string {
    return [Math.floor(value / 60), value % 60]
      .map((part) => String(part).padStart(2, '0'))
      .join(':');
  }

  offeringLabel(offer: Offering): string {
    const name =
      this.curricula().find(({ id }) => id === offer.curriculumId)?.name ?? offer.curriculumId;
    return `${name} · ${offer.ordinal}º período · ${offer.calendar.year}/${offer.calendar.calendarPeriod} · ${offer.cohort}`;
  }

  policy(id: string): Policy | undefined {
    return this.model.policies().find((policy) => policy.id === id);
  }

  policyStatus(id: string): string {
    const current = this.model.currentPolicy();
    if (!current) return 'Política vinculada';
    return id === current.id ? 'Política vigente' : 'Política histórica';
  }

  policySummary(policy: Policy): string {
    const recovery = {
      none: 'Sem recuperação',
      replace_final: 'Substitui o resultado final',
      replace_lowest: 'Substitui a menor nota',
    }[policy.recoveryMode];
    return [
      policy.requireGrade
        ? 'Nota mínima ' + (policy.minimumGradePercent ?? 'pendente') + '%'
        : 'Nota dispensada',
      policy.requireAttendance
        ? 'Frequência mínima ' + (policy.minimumAttendancePercent ?? 'pendente') + '%'
        : 'Frequência dispensada',
      recovery,
    ].join(' · ');
  }
}
