import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl } from '@angular/forms';
import {
  Observable,
  Subject as EventStream,
  catchError,
  firstValueFrom,
  forkJoin,
  of,
  takeUntil,
  throwError,
} from 'rxjs';
import { HttpResponse } from '@angular/common/http';
import { AuthService } from '../../core/services/auth.service';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import { DraftCloseState, DraftValue } from '../../shared/ui/record-modal/draft-close.state';
import { AcademicApi } from './academic-api.service';
import {
  curriculumForm,
  offeringForm,
  policyForm,
  shiftForm,
  structureForm,
  subjectForm,
} from './academic.forms';
import {
  AcademicCommand,
  AcademicOperationReceipts,
} from '../../core/services/academic-operation-receipts.service';
import { Lesson, LessonsApi } from '../lessons';
import {
  CatalogOperation,
  Curriculum,
  CurriculumPatch,
  CurriculumWrite,
  Envelope,
  Kind,
  RecordData,
  Subject,
  SubjectPatch,
  SubjectWrite,
  Offering,
  OfferingLesson,
  OfferingLessonWrite,
  validCatalogResult,
  Policy,
  PolicyWrite,
  ReadyCurriculum,
  Shift,
  Structure,
  weekdays,
} from './academic.models';

export type Mode = 'create' | 'edit' | 'relations' | 'deactivate';
export type State =
  | 'ready'
  | 'saving'
  | 'unknown'
  | 'checking'
  | 'conflict'
  | 'verified'
  | 'success';
type Creation =
  | { kind: 'subjects'; body: SubjectWrite }
  | { kind: 'curricula'; body: CurriculumWrite };
type Editing =
  | { kind: 'subjects'; body: SubjectPatch; record: Subject }
  | { kind: 'curricula'; body: CurriculumPatch; record: Curriculum };
export type Pending = { acknowledged?: boolean; command?: AcademicCommand; receiptRequired?: boolean } & (
  | (Creation & { mode: 'create'; record: null; key: string })
  | (Editing & { mode: 'edit' })
  | { mode: 'deactivate'; kind: Kind; record: RecordData }
  | { mode: 'relations'; kind: 'curricula'; record: Curriculum; subject: string; add: boolean }
);

const resourceId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type StructureEditor = 'shift' | 'policy' | 'structure' | 'offering' | 'associate';
type AssociationMeeting = NonNullable<OfferingLessonWrite['initialSchedule']>['meetings'][number];
type AssociationOptions = {
  lessonId: string;
  lessonVersion: number;
  offeringId: string;
  offeringVersion: number;
  slots: AssociationMeeting[];
  next: string | null;
};
type AcademicWrite = {
  command: AcademicCommand;
  response: Observable<HttpResponse<Envelope<{ id: string; version: number }>>>;
};

/** Owns contextual requests and recovery; shared components only present its state. */
@Injectable()
export class AcademicStructureCoordinator {
  readonly api = inject(AcademicApi);
  readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);
  readonly allowed = computed(() =>
    ['master', 'administrator', 'teacher', 'student'].includes(this.auth.context()?.role ?? ''),
  );
  readonly manager = computed(() =>
    ['master', 'administrator'].includes(this.auth.context()?.role ?? ''),
  );
  readonly subjects = signal<Subject[]>([]);
  readonly curricula = signal<Curriculum[]>([]);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly message = signal('');
  readonly open = signal(false);
  readonly state = signal<State>('ready');
  readonly modalLoading = signal(false);
  readonly activeSubjects = computed(() => this.subjects().filter((x) => x.state === 'active'));
  readonly locked = computed(() => this.modalLoading() || this.state() !== 'ready');
  readonly canStopTracking = signal(false);
  readonly pending = signal<Pending | null>(null);
  readonly pendingReceiptLookup = computed(
    () => this.state() === 'unknown' && this.usesCurriculumReceipt(this.pending()),
  );
  readonly canResumePending = computed(
    () =>
      !!this.pending() &&
      !this.pendingReceiptLookup() &&
      this.state() !== 'saving' &&
      this.state() !== 'checking',
  );
  readonly subjectForm = subjectForm();
  readonly curriculumForm = curriculumForm();
  readonly relationControl = new FormControl('', { nonNullable: true });
  mode: Mode = 'create';
  kind: Kind = 'subjects';
  record: RecordData | null = null;
  private readonly draft = new DraftCloseState();
  private generation = 0;
  private readonly contextReset = new EventStream<void>();
  readonly contextCleared = this.contextReset.asObservable();
  private loadVersion = 0;
  private modalGeneration = 0;

  private readonly receipts = inject(AcademicOperationReceipts);
  private readonly lessonsApi = inject(LessonsApi);
  readonly catalogOpen = signal(false);
  readonly catalogLoading = signal(false);
  readonly catalogError = signal('');
  readonly shifts = signal<Shift[]>([]);
  readonly policies = signal<Policy[]>([]);
  readonly currentPolicy = signal<Policy | null>(null);
  readonly offerings = signal<Offering[]>([]);
  readonly readyCurricula = signal<ReadyCurriculum[]>([]);
  private readonly structureSummaries = signal<ReadonlyMap<string, Structure>>(new Map());
  readonly offering = signal<Offering | null>(null);
  readonly offeringLessons = signal<OfferingLesson[]>([]);
  readonly offeringLessonsLoading = signal(false);
  readonly candidates = signal<Lesson[]>([]);
  readonly structure = signal<Structure | null>(null);
  readonly editor = signal<StructureEditor | null>(null);
  readonly viewComposition = signal(false);
  readonly selectedShift = signal<Shift | undefined>(undefined);
  readonly catalogReadOnly = computed(
    () => this.viewComposition() || (this.editor() === 'shift' && !!this.selectedShift()?.frozen),
  );
  readonly catalogEditorOpen = signal(false);
  readonly catalogVariant = computed(() => {
    const editor = this.editor();
    return editor === 'offering' ||
      editor === 'policy' ||
      (editor === 'shift' && !this.selectedShift())
      ? 'create'
      : 'edit';
  });
  readonly catalogState = signal<State>('ready');
  readonly catalogMessage = signal('');
  readonly catalogPending = signal<AcademicCommand | null>(null);
  readonly catalogBlocked = computed(
    () => !!this.catalogPending() || this.catalogState() === 'checking',
  );
  readonly shiftForm = shiftForm();
  readonly policyForm = policyForm();
  readonly structureForm = structureForm();
  readonly offeringForm = offeringForm();
  readonly lessonId = new FormControl('', { nonNullable: true });
  readonly confirmSchedule = new FormControl(false, { nonNullable: true });
  readonly associationSlot = new FormControl('', { nonNullable: true });
  readonly associationOptions = signal<AssociationOptions | null>(null);
  private readonly linkedLessonIds = signal<ReadonlySet<string> | null>(null);
  readonly selectedCurriculum = signal<Curriculum | null>(null);
  private readonly catalogDraft = new DraftCloseState();
  private offeringRead = 0;
  private editorRead = 0;
  private catalogRead = 0;
  private expectedResult?: { operation: CatalogOperation; targetId?: string };

  constructor() {
    this.auth.contextChanged.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.clearContext();
    });
  }

  private clearContext(): void {
    this.generation++;
    this.loadVersion++;
    this.subjects.set([]);
    this.curricula.set([]);
    this.pending.set(null);
    this.canStopTracking.set(false);
    this.close();
    this.error.set('');
    this.loading.set(false);
    this.clearCatalog();
    this.contextReset.next();
  }

  private request<T>(source: Observable<T>): Promise<T> {
    return firstValueFrom(
      source.pipe(takeUntil(this.contextCleared), takeUntilDestroyed(this.destroyRef)),
    );
  }

  async load(): Promise<void> {
    if (!this.allowed()) return;
    const generation = this.generation,
      version = ++this.loadVersion;
    this.loading.set(true);
    this.error.set('');
    try {
      const data = await this.request(
        forkJoin({
          subjects: this.api.all<Subject>('subjects'),
          curricula: this.api.all<Curriculum>('curricula'),
        }),
      );
      if (generation !== this.generation || version !== this.loadVersion) return;
      if (this.structureSummaries().size || this.readyCurricula().length) {
        const previousSubjects = new Map(this.subjects().map(({ id, state }) => [id, state]));
        const currentSubjects = new Map(data.subjects.map(({ id, state }) => [id, state]));
        const previousCurricula = new Map(this.curricula().map((item) => [item.id, item]));
        const currentCurricula = new Map(data.curricula.map((item) => [item.id, item]));
        const unchangedSubjects = (ids: string[]) =>
          ids.every((id) => previousSubjects.get(id) === currentSubjects.get(id));
        this.structureSummaries.update(
          (summaries) =>
            new Map(
              [...summaries].filter(
                ([id, summary]) =>
                  currentCurricula.get(id)?.version === summary.version &&
                  unchangedSubjects(summary.subjects.map(({ subjectId }) => subjectId)),
              ),
            ),
        );
        this.readyCurricula.update((options) =>
          options.filter(({ curriculumId }) => {
            const before = previousCurricula.get(curriculumId);
            const current = currentCurricula.get(curriculumId);
            return (
              current?.state === 'active' &&
              before?.version === current.version &&
              unchangedSubjects(current.subjectIds)
            );
          }),
        );
      }
      this.subjects.set(data.subjects);
      this.curricula.set(data.curricula);
    } catch (e) {
      if (generation === this.generation && version === this.loadVersion && !this.clearOnDenial(e))
        this.error.set(this.errorText(e));
    } finally {
      if (generation === this.generation && version === this.loadVersion) this.loading.set(false);
    }
  }

  async begin(kind: Kind, mode: Mode, record: RecordData | null = null): Promise<void> {
    if (
      !this.manager() ||
      this.pending() ||
      this.loading() ||
      this.modalLoading() ||
      this.catalogEditorOpen() ||
      this.catalogBlocked()
    )
      return;
    const generation = this.generation,
      modalGeneration = ++this.modalGeneration;
    this.kind = kind;
    this.mode = mode;
    this.record = null;
    this.resetForms();
    this.message.set('');
    this.state.set('ready');
    this.draft.captureBaseline(this.draftValue());
    this.open.set(true);
    if (!record) return;
    this.modalLoading.set(true);
    try {
      const current = await this.request(this.api.get(kind, record.id));
      if (generation !== this.generation || modalGeneration !== this.modalGeneration) return;
      if (!this.valid(current, kind, record.id)) throw new Error('Consulta inválida.');
      this.record = current.data;
      this.fill(current.data);
      this.draft.captureBaseline(this.draftValue());
    } catch (e) {
      if (generation === this.generation && modalGeneration === this.modalGeneration) {
        if (this.rejectAuthority(e, true)) return;
        this.message.set(this.errorText(e));
        this.state.set('conflict');
      }
    } finally {
      if (generation === this.generation && modalGeneration === this.modalGeneration)
        this.modalLoading.set(false);
    }
  }

  hasDraftChanges(): boolean {
    return this.state() !== 'success' && this.draft.hasChanges(this.draftValue());
  }

  private draftValue(): DraftValue {
    if (this.mode === 'deactivate') return undefined;
    if (this.mode === 'relations') return this.relationControl.value;
    if (this.kind === 'subjects') {
      const value = this.subjectForm.getRawValue();
      return { ...value, name: value.name.trim(), gradeCeiling: this.decimal(value.gradeCeiling) };
    }
    const value = this.curriculumForm.getRawValue();
    return {
      ...value,
      name: value.name.trim(),
      subjectIds: this.mode === 'create' ? [...value.subjectIds].sort() : undefined,
    };
  }

  private resetForms(): void {
    this.subjectForm.reset({ name: '', description: '' });
    this.curriculumForm.reset({ name: '', yearsToComplete: 1, subjectIds: [] });
    this.relationControl.reset('');
  }
  private fill(data: RecordData): void {
    if ('description' in data)
      this.subjectForm.reset({
        name: data.name,
        description: data.description,
        gradeCeiling: data.gradeCeiling ?? '',
      });
    else
      this.curriculumForm.reset({
        name: data.name,
        yearsToComplete: data.yearsToComplete,
        subjectIds: [...data.subjectIds],
      });
  }
  subject(id: string): Subject | undefined {
    return this.subjects().find((x) => x.id === id);
  }
  relations(record: RecordData | null = this.record): string[] {
    return record && 'subjectIds' in record ? record.subjectIds : [];
  }
  toggle(id: string, checked: boolean): void {
    const control = this.curriculumForm.controls.subjectIds;
    control.setValue(
      checked ? [...new Set([...control.value, id])] : control.value.filter((x) => x !== id),
    );
    control.markAsDirty();
  }

  async submit(): Promise<void> {
    if (!this.manager() || this.locked() || !['create', 'edit'].includes(this.mode)) return;
    const form = this.kind === 'subjects' ? this.subjectForm : this.curriculumForm;
    form.markAllAsTouched();
    if (form.invalid) {
      this.message.set('Revise os campos indicados.');
      return;
    }
    let pending: Pending;
    if (this.kind === 'subjects') {
      const draft = this.subjectForm.getRawValue();
      const body: SubjectWrite = {
        name: draft.name.trim(),
        description: draft.description,
        ...(draft.gradeCeiling ? { gradeCeiling: draft.gradeCeiling } : {}),
      };
      if (this.mode === 'create')
        pending = {
          kind: 'subjects',
          mode: 'create',
          body,
          key: crypto.randomUUID(),
          record: null,
        };
      else if (this.record && 'description' in this.record) {
        const patch: SubjectPatch = {};
        if (body.name !== this.record.name) patch.name = body.name;
        if (body.description !== this.record.description) patch.description = body.description;
        if (
          body.gradeCeiling &&
          this.decimal(body.gradeCeiling) !== this.decimal(this.record.gradeCeiling)
        )
          patch.gradeCeiling = body.gradeCeiling;
        pending = { kind: 'subjects', mode: 'edit', body: patch, record: this.record };
      } else return;
    } else {
      const draft = this.curriculumForm.getRawValue();
      const body: CurriculumWrite = {
        name: draft.name.trim(),
        yearsToComplete: draft.yearsToComplete,
        subjectIds: [...draft.subjectIds],
      };
      if (this.mode === 'create')
        pending = {
          kind: 'curricula',
          mode: 'create',
          body,
          key: crypto.randomUUID(),
          record: null,
        };
      else if (this.record && 'subjectIds' in this.record) {
        const patch: CurriculumPatch = {};
        if (body.name !== this.record.name) patch.name = body.name;
        if (body.yearsToComplete !== this.record.yearsToComplete)
          patch.yearsToComplete = body.yearsToComplete;
        pending = { kind: 'curricula', mode: 'edit', body: patch, record: this.record };
      } else return;
    }
    if (pending.mode === 'edit' && !Object.keys(pending.body).length) {
      this.message.set('Nenhuma alteração. Nenhum pedido enviado.');
      return;
    }
    await this.write(pending);
  }

  async deactivate(): Promise<void> {
    if (!this.manager() || this.locked() || !this.record) return;
    await this.write({ kind: this.kind, mode: 'deactivate', record: this.record });
  }
  async relation(id: string, add: boolean): Promise<void> {
    if (!this.manager() || this.locked() || !this.record || !('subjectIds' in this.record) || !id)
      return;
    if (add && (this.record.state !== 'active' || this.subject(id)?.state !== 'active')) return;
    await this.write({
      kind: 'curricula',
      mode: 'relations',
      record: this.record,
      subject: id,
      add,
    });
  }

  private valid(response: Envelope<RecordData> | undefined, kind: Kind, id?: string): boolean {
    const data = response?.data;
    return (
      !!data &&
      (!id || data.id === id) &&
      !!data.id &&
      Number.isInteger(data.version) &&
      data.version > 0 &&
      response?.meta?.version === data.version &&
      typeof data.name === 'string' &&
      ['active', 'inactive', 'pending'].includes(data.state) &&
      (kind === 'subjects'
        ? 'description' in data && typeof data.description === 'string'
        : 'subjectIds' in data &&
          Array.isArray(data.subjectIds) &&
          Number.isInteger(data.yearsToComplete))
    );
  }

  private prepareCurriculumWrite(p: Pending) {
    if (p.kind !== 'curricula' || p.mode === 'create') return;
    const { id, version } = p.record;
    switch (p.mode) {
      case 'edit':
        return this.api.prepareCurriculumWrite(id, version, { method: 'PATCH', body: p.body });
      case 'deactivate':
        return this.api.prepareCurriculumWrite(id, version, { method: 'DELETE' });
      case 'relations':
        return this.api.prepareCurriculumWrite(id, version, {
          method: p.add ? 'PUT' : 'DELETE',
          subjectId: p.subject,
        });
    }
  }

  private usesCurriculumReceipt(p: Pending | null): boolean {
    return !!(
      p?.command &&
      (p.receiptRequired ||
        p.command.receiptId ||
        (p.record && 'academicStructureId' in p.record && p.record.academicStructureId))
    );
  }

  private validLinkedCurriculum(p: Pending, data: RecordData | undefined | null): data is Curriculum {
    if (
      !p.record ||
      !data ||
      !('subjectIds' in data) ||
      typeof data.academicStructureId !== 'string'
    )
      return false;
    const original = 'academicStructureId' in p.record ? p.record.academicStructureId : undefined;
    return (
      this.valid({ data, meta: { version: data.version } }, 'curricula', p.record.id) &&
      resourceId.test(data.id) &&
      resourceId.test(data.academicStructureId) &&
      (!original || data.academicStructureId === original) &&
      Number.isSafeInteger(data.version) &&
      data.version >= p.record.version &&
      data.name.trim().length > 0 &&
      data.name.length <= 160 &&
      data.yearsToComplete >= 1 &&
      data.yearsToComplete <= 20 &&
      data.subjectIds.every((id) => typeof id === 'string' && resourceId.test(id)) &&
      new Set(data.subjectIds).size === data.subjectIds.length &&
      this.satisfied(p, data)
    );
  }

  private async readCurriculumReceipt(p: Pending): Promise<Curriculum> {
    if (!p.command || !p.record) throw new Error('Comando sem identidade.');
    const receipt = await this.request(this.receipts.lookup<RecordData>(p.command));
    let operationId: string;
    switch (p.mode) {
      case 'edit':
        operationId = 'updateCurriculum';
        break;
      case 'deactivate':
        operationId = 'deactivateCurriculum';
        break;
      case 'relations':
        operationId = p.add ? 'addSubjectToCurriculum' : 'removeSubjectFromCurriculum';
        break;
    }
    const expectedIds = p.mode === 'relations' ? [p.record.id, p.subject] : [p.record.id];
    if (
      receipt.operationId !== operationId ||
      receipt.resourceIds.length !== expectedIds.length ||
      !expectedIds.every((id) => receipt.resourceIds.includes(id)) ||
      !this.validLinkedCurriculum(p, receipt.result)
    )
      throw new Error('Recibo sem confirmação da operação de currículo.');
    return receipt.result;
  }

  private async write(p: Pending): Promise<void> {
    this.canStopTracking.set(false);
    const prepared = this.prepareCurriculumWrite(p);
    p = { ...p, acknowledged: false, command: prepared?.command };
    const generation = this.generation,
      modalGeneration = this.modalGeneration;
    let confirmedRecord: RecordData;
    let mutationConfirmed = false;
    this.pending.set(p);
    this.state.set('saving');
    this.message.set('Salvando…');
    try {
      const received = prepared ? await this.request(prepared.response) : undefined;
      if (generation !== this.generation) return;
      if (p.mode === 'create' || p.mode === 'edit') {
        let response: Envelope<RecordData> | undefined;
        if (prepared) {
          response = received?.body ?? undefined;
          if (received?.status !== 200) throw new Error('Resposta sem confirmação válida.');
        } else {
          response = await this.request(
            p.mode === 'create'
              ? this.api.create(p.kind, p.body, p.key)
              : this.api.patch(p.kind, p.record.id, p.body, p.record.version),
          );
        }
        if (generation !== this.generation) return;
        if (!this.valid(response, p.kind, p.record?.id) || !response)
          throw new Error('Resposta sem confirmação válida.');
        p = this.recognizeCurriculumMapping(p, response.data);
        if (this.usesCurriculumReceipt(p)) {
          const etag = received?.headers.get('ETag');
          if (
            !p.command?.receiptId ||
            !this.validLinkedCurriculum(p, response.data) ||
            (etag && etag !== `"${response.data.version}"`)
          )
            throw new Error('Resposta sem confirmação válida.');
        }
        confirmedRecord = response.data;
      } else if (this.usesCurriculumReceipt(p)) {
        if (received?.status !== 204) throw new Error('Resposta sem confirmação válida.');
        mutationConfirmed = true;
        confirmedRecord = await this.readCurriculumReceipt(p);
        if (generation !== this.generation) return;
      } else {
        if (prepared) {
          if (received?.status !== 204) throw new Error('Resposta sem confirmação válida.');
        } else if (p.mode === 'deactivate') {
          await this.request(this.api.deactivate(p.kind, p.record.id, p.record.version));
        }
        if (generation !== this.generation) return;
        mutationConfirmed = true;
        p = { ...p, acknowledged: true };
        this.pending.set(p);
        const current = await this.request(this.api.get(p.kind, p.record.id));
        if (generation !== this.generation) return;
        if (!this.valid(current, p.kind, p.record.id))
          throw new Error('Consulta inválida.');
        p = this.recognizeCurriculumMapping(p, current.data);
        if (this.usesCurriculumReceipt(p))
          throw new Error('Consulte o recibo da operação.');
        if (!this.satisfied(p, current.data))
          throw new Error('A consulta não confirmou a operação.');
        confirmedRecord = current.data;
      }
      this.success(confirmedRecord, modalGeneration);
      await this.refreshAfterWrite(p);
    } catch (e) {
      if (generation !== this.generation) return;
      const linked = this.usesCurriculumReceipt(p);
      if (this.rejectAuthority(e, linked ? !mutationConfirmed : mutationConfirmed)) return;
      const status = mutationConfirmed ? 0 : this.status(e);
      const code = e instanceof ApiError ? e.envelope.body.code : '';
      const pendingReceipt = !!p.command && code === 'OPERATION_PENDING';
      if (pendingReceipt || !status || status >= 500 || (status >= 200 && status < 300)) {
        if (pendingReceipt) this.pending.set({ ...p, receiptRequired: true });
        this.state.set('unknown');
        this.message.set(
          linked || pendingReceipt
            ? 'Resultado desconhecido. Consulte o recibo da operação.'
            : 'Resultado desconhecido. Consulte a situação vigente antes de repetir.',
        );
      } else if (
        status === 409 &&
        (!linked || code === 'VERSION_CONFLICT') &&
        (!linked || modalGeneration === this.modalGeneration)
      ) {
        this.state.set('conflict');
        this.message.set('Conflito. Consulte a situação vigente antes de revisar o rascunho.');
      } else {
        this.pending.set(null);
        this.state.set('ready');
        this.message.set(this.errorText(e));
      }
    }
  }

  private recognizeCurriculumMapping(p: Pending, data: RecordData): Pending {
    if (!p.command || !('academicStructureId' in data) || !data.academicStructureId) return p;
    const pending = { ...p, receiptRequired: true };
    this.pending.set(pending);
    return pending;
  }

  private async refreshAfterWrite(p: Pending): Promise<void> {
    const generation = this.generation;
    await this.load();
    if (
      generation === this.generation &&
      this.usesCurriculumReceipt(p) &&
      this.catalogOpen()
    ) {
      await this.loadCatalog();
    }
  }

  private satisfied(p: Pending, data: RecordData): boolean {
    if (p.mode === 'deactivate') return data.state === 'inactive';
    if (p.mode === 'relations')
      return 'subjectIds' in data && data.subjectIds.includes(p.subject) === p.add;
    const body = p.body;
    if (body.name !== undefined && body.name !== data.name) return false;
    if (
      'description' in body &&
      body.description !== undefined &&
      (!('description' in data) || body.description !== data.description)
    )
      return false;
    if (
      'yearsToComplete' in body &&
      body.yearsToComplete !== undefined &&
      (!('yearsToComplete' in data) || body.yearsToComplete !== data.yearsToComplete)
    )
      return false;
    if ('subjectIds' in body && body.subjectIds !== undefined) {
      const ids = body.subjectIds;
      if (
        !('subjectIds' in data) ||
        ids.length !== data.subjectIds.length ||
        !ids.every((id) => data.subjectIds.includes(id))
      )
        return false;
    }
    if (
      'gradeCeiling' in body &&
      body.gradeCeiling !== undefined &&
      (!('gradeCeiling' in data) ||
        this.decimal(body.gradeCeiling) !== this.decimal(data.gradeCeiling))
    )
      return false;
    return true;
  }
  private success(record: RecordData, modalGeneration: number): void {
    this.pending.set(null);
    if (this.open() && modalGeneration === this.modalGeneration) {
      this.record = record;
      this.fill(record);
      this.relationControl.reset();
      this.draft.captureBaseline(this.draftValue());
    }
    this.state.set('success');
    this.message.set(
      this.open() ? 'Operação confirmada. Feche esta janela para continuar.' : 'Operação confirmada.',
    );
  }

  private reportUnconfirmedObservation(): void {
    this.canStopTracking.set(true);
    this.state.set('unknown');
    this.message.set(
      'A consulta encontrou a situação esperada. O resultado do pedido segue sem confirmação.',
    );
  }

  async check(): Promise<void> {
    const p = this.pending();
    if (!p || !['unknown', 'conflict', 'verified'].includes(this.state()) || !this.manager())
      return;
    const generation = this.generation,
      modalGeneration = this.modalGeneration;
    const previousState = this.state();
    const lookupReceipt = this.pendingReceiptLookup();
    this.canStopTracking.set(false);
    this.state.set('checking');
    this.message.set(lookupReceipt ? 'Consultando recibo…' : 'Consultando a situação vigente…');
    try {
      if (lookupReceipt) {
        const confirmed = await this.readCurriculumReceipt(p);
        if (generation !== this.generation) return;
        this.success(confirmed, modalGeneration);
        await this.refreshAfterWrite(p);
        return;
      }
      let current: RecordData | undefined;
      if (p.mode === 'create') await this.request(this.api.all(p.kind));
      else {
        const result = await this.request(this.api.get(p.kind, p.record.id));
        if (!this.valid(result, p.kind, p.record.id)) throw new Error('Consulta inválida.');
        current = result.data;
      }
      if (generation !== this.generation) return;
      const currentLinked =
        !!p.command && !!current && 'academicStructureId' in current && !!current.academicStructureId;
      if (currentLinked && previousState === 'unknown') {
        this.pending.set({ ...p, receiptRequired: true });
        this.state.set('unknown');
        this.message.set('Resultado desconhecido. Consulte o recibo da operação.');
        return;
      }
      const linkedConflict =
        previousState === 'conflict' && (this.usesCurriculumReceipt(p) || currentLinked);
      if (current && this.satisfied(p, current) && !linkedConflict) {
        if (p.acknowledged) this.success(current, modalGeneration);
        else this.reportUnconfirmedObservation();
        await this.load();
        return;
      }
      if (current && p.mode !== 'create') {
        // The read keeps the resource kind established by the pending operation.
        if (p.mode === 'edit' && p.kind === 'subjects' && 'description' in current)
          this.pending.set({ ...p, record: current });
        else if (p.mode === 'edit' && p.kind === 'curricula' && 'subjectIds' in current)
          this.pending.set({ ...p, record: current });
        else if (p.mode === 'deactivate') this.pending.set({ ...p, record: current });
        else if (p.mode === 'relations' && 'subjectIds' in current)
          this.pending.set({ ...p, record: current });
      }
      this.state.set('verified');
      this.message.set(
        p.mode === 'create'
          ? 'Consulta concluída. A criação continua sem confirmação. Retome com a mesma chave para recuperar o resultado com segurança.'
          : 'Consulta concluída: a alteração não está confirmada. Revise o rascunho e retome explicitamente sobre a versão atual.',
      );
      await this.load();
    } catch (e) {
      if (generation === this.generation) {
        if (this.rejectAuthority(e, !lookupReceipt && p.mode !== 'create')) return;
        if (lookupReceipt) {
          this.state.set('unknown');
          this.message.set(
            e instanceof ApiError && e.envelope.body.code === 'OPERATION_PENDING'
              ? 'A operação ainda está pendente. Consulte o recibo novamente quando desejar.'
              : 'O resultado continua desconhecido. O recibo pode ser consultado novamente.',
          );
        } else if (previousState === 'conflict' && this.usesCurriculumReceipt(p)) {
          this.state.set('conflict');
          this.message.set(this.errorText(e));
        } else {
          this.state.set('unknown');
          this.message.set(
            'A consulta falhou. O resultado continua desconhecido. ' + this.errorText(e),
          );
        }
      }
    } finally {
      if (
        generation === this.generation &&
        modalGeneration !== this.modalGeneration &&
        previousState === 'conflict' &&
        this.usesCurriculumReceipt(this.pending())
      ) {
        this.pending.set(null);
        this.state.set('ready');
        this.message.set('');
      }
    }
  }
  review(): void {
    const p = this.pending();
    if (!p || this.state() !== 'verified') return;
    if (p.mode === 'create') {
      void this.write(p);
      return;
    }
    this.record = p.record;
    if (p.mode === 'edit') {
      this.fill(p.record);
      this.draft.captureBaseline(this.draftValue());
      this.restoreIntent(p);
    }
    this.pending.set(null);
    this.state.set('ready');
    this.message.set('Base vigente consultada. Revise os dados e confirme a operação novamente.');
  }
  private restoreIntent(p: Pending): void {
    if (p.mode === 'create' || p.mode === 'edit') {
      if (p.kind === 'subjects') this.subjectForm.patchValue(p.body);
      else this.curriculumForm.patchValue(p.body);
    } else if (p.mode === 'relations' && p.add) {
      this.relationControl.setValue(p.subject);
    }
  }

  resume(): void {
    const p = this.pending();
    if (!p || !this.canResumePending()) return;
    this.record = p.record;
    if (p.record) this.fill(p.record);
    this.draft.captureBaseline(this.draftValue());
    this.restoreIntent(p);
    this.open.set(true);
  }
  close(): void {
    this.modalGeneration++;
    this.modalLoading.set(false);
    this.open.set(false);
    this.draft.clear();
    this.record = null;
    this.resetForms();
    if (this.usesCurriculumReceipt(this.pending()) && ['conflict', 'verified'].includes(this.state()))
      this.pending.set(null);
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
    if (this.clearOnDenial(error)) return true;
    if (status !== 404 || !readingResource) return false;
    this.pending.set(null);
    this.canStopTracking.set(false);
    this.close();
    this.error.set('A edição não está autorizada no contexto atual.');
    return true;
  }

  private status(e: unknown): number {
    return e instanceof ApiError
      ? e.envelope.statusCode
      : e && typeof e === 'object' && 'status' in e
        ? Number(e.status)
        : 0;
  }
  private errorText(e: unknown): string {
    return e instanceof Error ? e.message : 'Não foi possível concluir a operação.';
  }

  async loadCatalog(): Promise<void> {
    if (!this.allowed()) return;
    const manager = this.manager();
    this.catalogOpen.set(true);
    const read = ++this.catalogRead;
    this.catalogLoading.set(true);
    this.catalogError.set('');
    try {
      const data = await this.request(
        forkJoin({
          shifts: manager ? this.api.shifts() : of([]),
          policies: manager ? this.api.policies() : of([]),
          current: manager
            ? this.api
                .currentPolicy()
                .pipe(
                  catchError((error: unknown) =>
                    this.status(error) === 404 ? of(null) : throwError(() => error),
                  ),
                )
            : of(null),
          offerings: this.api.offerings(),
          ready: manager ? this.api.readyCurricula() : of([]),
        }),
      );
      if (read !== this.catalogRead) return;
      this.shifts.set(data.shifts);
      this.policies.set(data.policies);
      this.currentPolicy.set(data.current?.data ?? null);
      this.offerings.set(data.offerings);
      this.readyCurricula.set(data.ready);
      const selected = data.offerings.find((row) => row.id === this.offering()?.id);
      if (selected) await this.selectOffering(selected);
      else this.clearOfferingSelection();
    } catch (error) {
      if (read === this.catalogRead && !this.clearOnDenial(error))
        this.catalogError.set(this.errorText(error));
    } finally {
      if (read === this.catalogRead) this.catalogLoading.set(false);
    }
  }

  async selectOffering(offering: Offering): Promise<void> {
    if (!this.allowed()) return;
    const read = ++this.offeringRead;
    this.offering.set(null);
    this.offeringLessons.set([]);
    this.offeringLessonsLoading.set(true);
    try {
      const lessons = await this.request(this.api.offeringLessons(offering.id));
      if (read === this.offeringRead) {
        this.offering.set(offering);
        this.offeringLessons.set(lessons);
      }
    } catch (error) {
      if (read === this.offeringRead && !this.clearOnDenial(error)) {
        if (this.status(error) === 404) {
          this.offering.set(null);
          this.offerings.update((rows) => rows.filter(({ id }) => id !== offering.id));
        }
        this.catalogError.set(this.errorText(error));
      }
    } finally {
      if (read === this.offeringRead) this.offeringLessonsLoading.set(false);
    }
  }

  clearOfferingSelection(): void {
    this.offeringRead++;
    this.offering.set(null);
    this.offeringLessons.set([]);
    this.offeringLessonsLoading.set(false);
  }

  summaryFor(curriculum: Curriculum): Structure | undefined {
    const structure = this.structureSummaries().get(curriculum.id);
    return structure?.version === curriculum.version ? structure : undefined;
  }

  private rememberStructure(structure: Structure): void {
    this.structureSummaries.update((rows) => new Map(rows).set(structure.curriculumId, structure));
  }

  async beginCatalog(
    editor: StructureEditor,
    curriculum?: Curriculum,
    shift?: Shift,
    viewComposition = false,
  ): Promise<void> {
    if (
      !this.manager() ||
      this.pending() ||
      this.open() ||
      this.catalogBlocked() ||
      this.catalogEditorOpen()
    )
      return;
    this.selectedShift.set(shift);
    this.viewComposition.set(viewComposition);
    this.editor.set(editor);
    this.selectedCurriculum.set(curriculum ?? null);
    this.structure.set(null);
    this.shiftForm.reset(shift);
    this.policyForm.reset();
    const current = this.currentPolicy();
    if (current)
      this.policyForm.patchValue({
        requireGrade: current.requireGrade,
        requireAttendance: current.requireAttendance,
        minimumGradePercent: current.minimumGradePercent ?? '',
        minimumAttendancePercent: current.minimumAttendancePercent ?? '',
        recoveryMode: current.recoveryMode,
      });
    this.structureForm.reset();
    this.offeringForm.reset();
    this.lessonId.reset();
    this.resetAssociationOptions();
    this.candidates.set([]);
    this.catalogMessage.set('');
    this.catalogDraft.captureBaseline(this.catalogValue());
    this.catalogEditorOpen.set(true);
    this.catalogState.set('ready');
    if (editor !== 'structure' && editor !== 'associate') return;
    const read = ++this.editorRead;
    this.catalogState.set('checking');
    try {
      if (curriculum) {
        const current = await this.readStructure(curriculum.id);
        if (read !== this.editorRead) return;
        this.selectedCurriculum.set(current.curriculum);
        this.structure.set(current.structure);
        this.rememberStructure(current.structure);
        this.structureForm.reset({
          shiftId: current.structure.shiftId ?? '',
          subjects: current.structure.subjects,
        });
      } else if (editor === 'associate') {
        const offer = this.offering();
        if (!offer) throw new Error('Selecione uma realização disponível.');
        const { rows, linked } = await this.request(
          forkJoin({ rows: this.lessonsApi.all(), linked: this.relatedOfferingLessons(offer) }),
        );
        if (read !== this.editorRead) return;
        this.linkedLessonIds.set(new Set(linked.flat().map(({ lessonId }) => lessonId)));
        this.candidates.set(
          rows.filter(
            (lesson) =>
              lesson.state === 'active' &&
              offer.subjects.some(({ subjectId }) => subjectId === lesson.subjectId) &&
              !this.offeringLessons().some(({ lessonId }) => lessonId === lesson.id),
          ),
        );
      }
      this.catalogDraft.captureBaseline(this.catalogValue());
      this.catalogState.set('ready');
    } catch (error) {
      if (read === this.editorRead && !this.clearCatalogResourceOnDenial(error, curriculum?.id)) {
        this.catalogState.set('conflict');
        this.catalogMessage.set(this.errorText(error));
      }
    }
  }

  assignOrdinal(subjectId: string, event: Event): void {
    if (!(event.target instanceof HTMLSelectElement)) return;
    const control = this.structureForm.controls.subjects;
    const rows = control.value.filter((row) => row.subjectId !== subjectId);
    const ordinal = Number(event.target.value);
    if (ordinal > 0) rows.push({ subjectId, ordinal });
    control.setValue(rows.sort((left, right) => left.subjectId.localeCompare(right.subjectId)));
  }

  ordinal(subjectId: string): number {
    return (
      this.structureForm.controls.subjects.value.find((row) => row.subjectId === subjectId)
        ?.ordinal ?? 0
    );
  }

  ordinals(years: number): number[] {
    return Array.from({ length: 2 * years }, (_, index) => index + 1);
  }

  private decimal(value: string | undefined): string {
    return (value ?? '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  }

  private catalogValue(): DraftValue {
    switch (this.editor()) {
      case 'shift': {
        const value = this.shiftForm.getRawValue();
        return { ...value, name: value.name.trim() };
      }
      case 'policy': {
        const value = this.policyForm.getRawValue();
        return {
          ...value,
          minimumGradePercent: value.requireGrade
            ? this.decimal(value.minimumGradePercent)
            : undefined,
          minimumAttendancePercent: value.requireAttendance
            ? this.decimal(value.minimumAttendancePercent)
            : undefined,
        };
      }
      case 'structure': {
        const value = this.structureForm.getRawValue();
        return {
          ...value,
          subjects: [...value.subjects].sort((a, b) => a.subjectId.localeCompare(b.subjectId)),
        };
      }
      case 'offering': {
        const value = this.offeringForm.getRawValue();
        return { ...value, cohort: value.cohort.trim() };
      }
      case 'associate':
        return {
          lessonId: this.lessonId.value,
          confirmSchedule: this.confirmSchedule.value,
          associationSlot: this.associationSlot.value,
        };
      default:
        return undefined;
    }
  }

  catalogHasDraft(): boolean {
    return (
      !this.catalogReadOnly() &&
      this.catalogState() !== 'success' &&
      this.catalogDraft.hasChanges(this.catalogValue())
    );
  }

  closeCatalogEditor(): void {
    this.editorRead++;
    this.catalogEditorOpen.set(false);
    this.resetCatalogDraft();
    if (this.catalogPending()) return;
    this.catalogState.set('ready');
    this.catalogMessage.set('');
  }

  private clearCatalog(): void {
    this.catalogRead++;
    this.offeringRead++;
    this.catalogPending.set(null);
    this.expectedResult = undefined;
    this.closeCatalogEditor();
    this.catalogOpen.set(false);
    this.catalogLoading.set(false);
    this.catalogError.set('');
    this.shifts.set([]);
    this.policies.set([]);
    this.currentPolicy.set(null);
    this.offerings.set([]);
    this.readyCurricula.set([]);
    this.structureSummaries.set(new Map());
    this.offering.set(null);
    this.offeringLessons.set([]);
    this.offeringLessonsLoading.set(false);
  }

  private resetCatalogDraft(): void {
    this.editor.set(null);
    this.catalogDraft.clear();
    this.candidates.set([]);
    this.linkedLessonIds.set(null);
    this.structure.set(null);
    this.selectedCurriculum.set(null);
    this.selectedShift.set(undefined);
    this.viewComposition.set(false);
    this.shiftForm.reset();
    this.policyForm.reset();
    this.structureForm.reset();
    this.offeringForm.reset();
    this.lessonId.reset();
    this.resetAssociationOptions();
  }

  private relatedOfferingLessons(offer: Offering): Observable<OfferingLesson[][]> {
    const subjects = new Set(offer.subjects.map(({ subjectId }) => subjectId));
    const queries = this.offerings()
      .filter(
        (row) =>
          row.id !== offer.id && row.subjects.some(({ subjectId }) => subjects.has(subjectId)),
      )
      .map(({ id }) => this.api.offeringLessons(id));
    return queries.length ? forkJoin(queries) : of([]);
  }

  needsInitialAssociation(lesson: Lesson): boolean {
    return this.linkedLessonIds()?.has(lesson.id) === false;
  }

  resetAssociationOptions(): void {
    this.confirmSchedule.reset();
    this.clearAssociationOptions();
  }

  clearAssociationOptions(): void {
    this.associationSlot.reset();
    this.associationOptions.set(null);
  }

  slotKey(slot: AssociationMeeting): string {
    return slot.weekday + ':' + slot.startMinute;
  }

  slotTime(minute: number): string {
    const hour = Math.floor(minute / 60);
    return String(hour).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
  }

  async loadAssociationOptions(more = false): Promise<void> {
    const lesson = this.selectedLesson();
    const offering = this.offering();
    if (
      !this.manager() ||
      !this.catalogEditorOpen() ||
      this.editor() !== 'associate' ||
      this.catalogState() !== 'ready' ||
      !this.confirmSchedule.value ||
      !lesson ||
      !this.needsInitialAssociation(lesson) ||
      offering?.state !== 'open'
    )
      return;
    const initial = this.initialSchedule(lesson);
    if (!initial) {
      this.catalogMessage.set('Revise os encontros cadastrados da aula.');
      return;
    }
    const previous = more ? this.currentAssociationOptions(lesson, offering) : null;
    if (more && !previous?.next) return;
    if (!more) this.clearAssociationOptions();
    const read = ++this.editorRead;
    this.catalogState.set('checking');
    this.catalogMessage.set('');
    try {
      const page = await this.request(
        this.lessonsApi.meetingOptions(
          lesson.teacherId,
          lesson.durationMinutes,
          [offering.id],
          lesson.id,
          previous?.next ?? undefined,
        ),
      );
      if (read !== this.editorRead) return;
      if (this.selectedLesson() !== lesson || this.offering() !== offering) return;
      const slots = [...(previous?.slots ?? [])];
      const seen = new Set(slots.map((slot) => this.slotKey(slot)));
      for (const { weekday, startMinute, endMinute } of page.data) {
        const day = weekdays.find((value) => value === weekday);
        if (
          !day ||
          !Number.isInteger(startMinute) ||
          startMinute < 0 ||
          endMinute > 1440 ||
          endMinute - startMinute !== lesson.durationMinutes ||
          initial.meetings.some(
            (meeting) =>
              meeting.weekday === day &&
              startMinute < meeting.endMinute &&
              meeting.startMinute < endMinute,
          )
        )
          continue;
        const slot = { weekday: day, startMinute, endMinute };
        const key = this.slotKey(slot);
        if (seen.has(key)) continue;
        seen.add(key);
        slots.push(slot);
      }
      this.associationOptions.set({
        lessonId: lesson.id,
        lessonVersion: lesson.version,
        offeringId: offering.id,
        offeringVersion: offering.version,
        slots,
        next: page.page.next,
      });
    } catch (error) {
      if (read === this.editorRead && !this.clearOnDenial(error)) {
        this.catalogMessage.set(this.errorText(error));
      }
    } finally {
      if (read === this.editorRead) this.catalogState.set('ready');
    }
  }

  private currentAssociationOptions(lesson: Lesson, offering: Offering): AssociationOptions | null {
    const options = this.associationOptions();
    if (
      options?.lessonId === lesson.id &&
      options.lessonVersion === lesson.version &&
      options.offeringId === offering.id &&
      options.offeringVersion === offering.version
    )
      return options;
    return null;
  }

  private clearOnDenial(error: unknown): boolean {
    if (![401, 403].includes(this.status(error))) return false;
    this.clearContext();
    this.error.set('A operação não está autorizada no contexto atual.');
    return true;
  }

  private clearCatalogResourceOnDenial(error: unknown, curriculumId?: string): boolean {
    if (this.clearOnDenial(error)) return true;
    if (!curriculumId || this.status(error) !== 404) return false;
    this.loadVersion++;
    this.catalogRead++;
    this.loading.set(false);
    this.catalogLoading.set(false);
    this.curricula.update((rows) => rows.filter(({ id }) => id !== curriculumId));
    this.readyCurricula.update((rows) => rows.filter((row) => row.curriculumId !== curriculumId));
    this.offerings.update((rows) => rows.filter((row) => row.curriculumId !== curriculumId));
    if (!this.offering() || this.offering()?.curriculumId === curriculumId) {
      this.clearOfferingSelection();
    }
    this.forgetStructure(curriculumId);
    if (this.selectedCurriculum()?.id === curriculumId) this.closeCatalogEditor();
    this.catalogError.set('O currículo está indisponível no contexto atual.');
    return true;
  }

  private forgetStructure(id: string): void {
    this.structureSummaries.update(
      (summaries) => new Map([...summaries].filter(([curriculumId]) => curriculumId !== id)),
    );
  }

  selectedLesson(): Lesson | undefined {
    return this.candidates().find(({ id }) => id === this.lessonId.value);
  }

  private initialSchedule(lesson: Lesson): OfferingLessonWrite['initialSchedule'] {
    const meetings = lesson.meetings.flatMap((meeting) => {
      const weekday = weekdays.find((day) => day === meeting.weekday);
      const [hour, minute] = meeting.startTime.split(':').map(Number);
      const startMinute = hour * 60 + minute;
      return weekday && Number.isInteger(startMinute)
        ? [
            {
              weekday,
              startMinute,
              endMinute: startMinute + lesson.durationMinutes,
              meetingId: meeting.id,
            },
          ]
        : [];
    });
    if (meetings.length !== lesson.meetings.length) return undefined;
    return { teacherId: lesson.teacherId, durationMinutes: lesson.durationMinutes, meetings };
  }

  private prepareCatalogWrite():
    | { operation: CatalogOperation; targetId?: string; write: AcademicWrite }
    | undefined {
    switch (this.editor()) {
      case 'shift': {
        const { name, startMinute, endMinute } = this.shiftForm.getRawValue();
        const shift = this.selectedShift();
        if (
          this.shiftForm.invalid ||
          startMinute === null ||
          endMinute === null ||
          startMinute >= endMinute ||
          shift?.frozen
        )
          return;
        return {
          operation: shift ? 'updateUnusedAcademicShift' : 'createAcademicShift',
          targetId: shift?.id,
          write: this.api.saveShift({ name: name.trim(), startMinute, endMinute }, shift),
        };
      }
      case 'policy': {
        const {
          requireGrade,
          requireAttendance,
          minimumGradePercent,
          minimumAttendancePercent,
          recoveryMode,
        } = this.policyForm.getRawValue();
        const controls = this.policyForm.controls;
        if (
          (requireGrade && (!minimumGradePercent || controls.minimumGradePercent.invalid)) ||
          (requireAttendance &&
            (!minimumAttendancePercent || controls.minimumAttendancePercent.invalid))
        )
          return;
        const body: PolicyWrite = {
          requireGrade,
          requireAttendance,
          recoveryMode,
          ...(requireGrade ? { minimumGradePercent } : {}),
          ...(requireAttendance ? { minimumAttendancePercent } : {}),
        };
        return { operation: 'createAcademicPolicy', write: this.api.createPolicy(body) };
      }
      case 'structure': {
        const structure = this.structure();
        const curriculum = this.selectedCurriculum();
        if (!structure || !curriculum) return;
        const { shiftId, subjects } = this.structureForm.getRawValue();
        const legacy = curriculum.subjectIds.filter(
          (id) => !structure.subjects.some((row) => row.subjectId === id),
        );
        if (
          legacy.some((id) => !subjects.some((row) => row.subjectId === id)) ||
          (structure.shiftLocked && shiftId !== structure.shiftId)
        )
          return;
        return {
          operation: 'configureAcademicStructure',
          targetId: curriculum.id,
          write: this.api.configureStructure(curriculum.id, structure.version, {
            ...(shiftId ? { shiftId } : {}),
            subjects,
          }),
        };
      }
      case 'offering': {
        const { curriculumId, ordinal, year, calendarPeriod, cohort, startsOn, endsOn } =
          this.offeringForm.getRawValue();
        const curriculum = this.readyCurricula().find((row) => row.curriculumId === curriculumId);
        if (
          this.offeringForm.invalid ||
          !curriculum ||
          ordinal === null ||
          year === null ||
          calendarPeriod === null ||
          ordinal > 2 * curriculum.yearsToComplete ||
          !startsOn ||
          !endsOn ||
          startsOn > endsOn
        )
          return;
        return {
          operation: 'createAcademicOffering',
          targetId: curriculumId,
          write: this.api.createOffering({
            curriculumId,
            ordinal,
            calendar: { year, calendarPeriod },
            cohort: cohort.trim(),
            startsOn,
            endsOn,
          }),
        };
      }
      case 'associate': {
        const offer = this.offering();
        const lesson = this.selectedLesson();
        if (offer?.state !== 'open' || !lesson || !this.linkedLessonIds()) return;
        const needsInitial = this.needsInitialAssociation(lesson);
        const initialSchedule = needsInitial ? this.initialSchedule(lesson) : undefined;
        if (needsInitial) {
          const options = this.currentAssociationOptions(lesson, offer);
          if (!this.confirmSchedule.value || !initialSchedule || !options) return;
          if (this.associationSlot.value) {
            const slot = options.slots.find((row) => this.slotKey(row) === this.associationSlot.value);
            if (!slot) return;
            initialSchedule.meetings.push(slot);
          }
          if (!initialSchedule.meetings.length) return;
        }
        return {
          operation: 'associateAcademicOfferingLesson',
          targetId: offer.id,
          write: this.api.associateOfferingLesson(offer, lesson.id, {
            lessonVersion: lesson.version,
            ...(initialSchedule ? { initialSchedule } : {}),
          }),
        };
      }
      default:
        return;
    }
  }

  async saveCatalog(): Promise<void> {
    if (
      !this.manager() ||
      !this.catalogEditorOpen() ||
      this.catalogReadOnly() ||
      this.catalogState() !== 'ready'
    )
      return;
    const prepared = this.prepareCatalogWrite();
    if (!prepared) {
      this.catalogMessage.set('Revise os campos e vínculos obrigatórios.');
      return;
    }
    const { write, ...expected } = prepared;
    const generation = this.generation;
    this.expectedResult = expected;
    this.catalogPending.set(write.command);
    this.catalogState.set('saving');
    this.catalogMessage.set('Salvando…');
    try {
      const { body, headers, status } = await this.request(write.response);
      if (generation !== this.generation) return;
      const etag = headers.get('ETag');
      if (
        status !== (write.command.method === 'POST' ? 201 : 200) ||
        !validCatalogResult(expected.operation, body?.data, expected.targetId) ||
        body.data.version !== body.meta?.version ||
        (etag !== null && etag !== '"' + body.data.version + '"')
      )
        throw new Error('Resposta sem confirmação válida.');
      await this.catalogSuccess(body.data);
    } catch (error) {
      if (generation !== this.generation || this.clearOnDenial(error)) return;
      const status = this.status(error);
      const code = error instanceof ApiError ? error.envelope.body.code : '';
      if (
        !status ||
        status >= 500 ||
        (status >= 200 && status < 300) ||
        code === 'OPERATION_PENDING'
      ) {
        this.catalogState.set('unknown');
        this.catalogMessage.set('Resultado desconhecido. Consulte o recibo da operação.');
        return;
      }
      this.catalogPending.set(null);
      this.expectedResult = undefined;
      if (
        expected.operation === 'configureAcademicStructure' &&
        this.clearCatalogResourceOnDenial(error, expected.targetId)
      )
        return;
      if (this.catalogEditorOpen()) {
        const needsCurrentData =
          status === 409 &&
          ['VERSION_CONFLICT', 'SHIFT_FROZEN', 'SHIFT_LOCKED', 'OFFERING_CONCLUDED'].includes(code);
        this.catalogState.set(needsCurrentData ? 'conflict' : 'ready');
        this.catalogMessage.set(this.errorText(error));
      } else {
        this.catalogState.set('ready');
        this.catalogError.set(this.errorText(error));
      }
    }
  }

  async recoverCatalog(): Promise<void> {
    const command = this.catalogPending();
    const expected = this.expectedResult;
    if (!command || !expected || this.catalogState() !== 'unknown' || !this.manager()) return;
    const generation = this.generation;
    this.catalogState.set('checking');
    try {
      const receipt = await this.request(this.receipts.lookup(command));
      if (generation !== this.generation) return;
      if (
        receipt.operationId !== expected.operation ||
        !validCatalogResult(expected.operation, receipt.result, expected.targetId)
      )
        throw new Error('Recibo sem confirmação da operação.');
      await this.catalogSuccess(receipt.result);
    } catch (error) {
      if (generation !== this.generation || this.clearOnDenial(error)) return;
      this.catalogState.set('unknown');
      this.catalogMessage.set(
        error instanceof ApiError && error.envelope.body.code === 'OPERATION_PENDING'
          ? 'A operação ainda está pendente. Consulte novamente quando desejar.'
          : 'O resultado continua desconhecido. O recibo pode ser consultado novamente.',
      );
    }
  }

  async refreshCatalogConflict(): Promise<void> {
    if (!this.manager() || this.catalogState() !== 'conflict') return;
    const read = ++this.editorRead;
    this.catalogState.set('checking');
    try {
      const curriculum = this.selectedCurriculum();
      await this.loadCatalog();
      if (read !== this.editorRead) return;
      if (this.catalogError()) throw new Error(this.catalogError());
      const shift = this.selectedShift();
      if (shift) {
        const current = this.shifts().find(({ id }) => id === shift.id);
        if (!current) throw new Error('O turno está indisponível para edição.');
        if (current.frozen) {
          this.selectedShift.set(current);
          this.shiftForm.reset(current);
          this.catalogState.set('ready');
          this.catalogMessage.set('A faixa vigente está protegida pelo uso do turno.');
          return;
        }
        this.rebaseShift(shift, current);
      }
      if (curriculum) {
        const current = await this.readStructure(curriculum.id);
        if (read !== this.editorRead) return;
        this.selectedCurriculum.set(current.curriculum);
        this.rebaseStructure(current.structure);
      }
      if (this.editor() === 'associate') {
        const lesson = this.selectedLesson();
        const offer = this.offering();
        if (!lesson || offer?.state !== 'open')
          throw new Error('A associação não está disponível.');
        const { current, linked } = await this.request(
          forkJoin({
            current: this.lessonsApi.get(lesson.id),
            linked: this.relatedOfferingLessons(offer),
          }),
        );
        if (read !== this.editorRead) return;
        this.linkedLessonIds.set(new Set(linked.flat().map(({ lessonId }) => lessonId)));
        const lessonData = current.data;
        this.candidates.update((list) =>
          list.map((row) => (row.id === lessonData.id ? lessonData : row)),
        );
        this.resetAssociationOptions();
      }
      this.catalogState.set('ready');
      this.catalogMessage.set('Dados vigentes consultados. Revise os campos antes de salvar.');
    } catch (error) {
      if (
        read === this.editorRead &&
        !this.clearCatalogResourceOnDenial(error, this.selectedCurriculum()?.id)
      ) {
        this.catalogState.set('conflict');
        this.catalogMessage.set(this.errorText(error));
      }
    }
  }

  private async readStructure(id: string): Promise<{ curriculum: Curriculum; structure: Structure }> {
    const { curriculum, structure } = await this.request(
      forkJoin({ curriculum: this.api.get('curricula', id), structure: this.api.structure(id) }),
    );
    if (
      !this.valid(curriculum, 'curricula', id) ||
      !('subjectIds' in curriculum.data) ||
      !validCatalogResult('configureAcademicStructure', structure?.data, id) ||
      structure.meta?.version !== structure.data.version ||
      curriculum.data.version !== structure.data.version
    ) {
      throw new Error('Os dados do currículo mudaram. Consulte a situação vigente.');
    }
    return { curriculum: curriculum.data, structure: structure.data };
  }

  private rebaseShift(previous: Shift, current: Shift): void {
    const draft = this.shiftForm.getRawValue();
    this.selectedShift.set(current);
    this.shiftForm.reset(current);
    this.catalogDraft.captureBaseline(this.catalogValue());
    this.shiftForm.setValue({
      name: draft.name.trim() === previous.name ? current.name : draft.name,
      startMinute: draft.startMinute === previous.startMinute ? current.startMinute : draft.startMinute,
      endMinute: draft.endMinute === previous.endMinute ? current.endMinute : draft.endMinute,
    });
  }

  private rebaseStructure(latest: Structure): void {
    const previous = this.structure();
    const draft = this.structureForm.getRawValue();
    const baseRows = new Map(
      previous?.subjects.map(({ subjectId, ordinal }) => [subjectId, ordinal]),
    );
    const draftRows = new Map(draft.subjects.map(({ subjectId, ordinal }) => [subjectId, ordinal]));
    const nextRows = new Map(latest.subjects.map(({ subjectId, ordinal }) => [subjectId, ordinal]));
    for (const id of new Set([...baseRows.keys(), ...draftRows.keys()])) {
      const ordinal = draftRows.get(id);
      if (ordinal === baseRows.get(id)) continue;
      if (ordinal === undefined) nextRows.delete(id);
      else nextRows.set(id, ordinal);
    }
    const shiftChanged = draft.shiftId !== (previous?.shiftId ?? '');
    this.structure.set(latest);
    this.rememberStructure(latest);
    this.structureForm.reset({ shiftId: latest.shiftId ?? '', subjects: latest.subjects });
    this.catalogDraft.captureBaseline(this.catalogValue());
    this.structureForm.setValue({
      shiftId: shiftChanged && !latest.shiftLocked ? draft.shiftId : latest.shiftId ?? '',
      subjects: Array.from(nextRows, ([subjectId, ordinal]) => ({ subjectId, ordinal })),
    });
  }

  private async catalogSuccess(result: { id: string; version: number }): Promise<void> {
    const operation = this.expectedResult?.operation;
    const firstUseTarget =
      operation === 'createAcademicOffering' ? this.expectedResult?.targetId : undefined;
    const refreshSummary =
      firstUseTarget !== undefined && this.structureSummaries().has(firstUseTarget);
    if (refreshSummary) this.forgetStructure(firstUseTarget);
    if (operation === 'configureAcademicStructure') {
      const saved = result as Structure;
      this.rememberStructure(saved);
      if (this.selectedCurriculum()?.id === saved.curriculumId) this.structure.set(saved);
    }
    const generation = this.generation;
    this.expectedResult = undefined;
    this.catalogPending.set(null);
    this.catalogDraft.captureBaseline(this.catalogValue());
    this.catalogState.set('success');
    this.catalogMessage.set('Operação confirmada.');
    if (firstUseTarget || operation === 'configureAcademicStructure') await this.load();
    if (generation !== this.generation) return;
    await this.loadCatalog();
    if (!refreshSummary || generation !== this.generation) return;
    try {
      const { structure } = await this.readStructure(firstUseTarget);
      if (generation === this.generation) this.rememberStructure(structure);
    } catch (error) {
      if (
        generation === this.generation &&
        !this.clearCatalogResourceOnDenial(error, firstUseTarget)
      ) {
        this.catalogError.set(this.errorText(error));
      }
    }
  }
}
