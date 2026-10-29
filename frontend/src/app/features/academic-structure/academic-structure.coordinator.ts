import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl } from '@angular/forms';
import { Observable, firstValueFrom, forkJoin, takeUntil } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import { AcademicApi } from './academic-api.service';
import { curriculumForm, subjectForm } from './academic.forms';
import {
  Curriculum,
  CurriculumPatch,
  CurriculumWrite,
  Envelope,
  Kind,
  RecordData,
  Subject,
  SubjectPatch,
  SubjectWrite,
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
export type Pending =
  | (Creation & { mode: 'create'; record: null; key: string })
  | (Editing & { mode: 'edit' })
  | { mode: 'deactivate'; kind: Kind; record: RecordData }
  | { mode: 'relations'; kind: 'curricula'; record: Curriculum; subject: string; add: boolean };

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
  readonly pending = signal<Pending | null>(null);
  readonly subjectForm = subjectForm();
  readonly curriculumForm = curriculumForm();
  readonly relationControl = new FormControl('', { nonNullable: true });
  mode: Mode = 'create';
  kind: Kind = 'subjects';
  record: RecordData | null = null;
  private generation = 0;
  private loadVersion = 0;
  private modalGeneration = 0;

  constructor() {
    this.auth.contextChanged.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.generation++;
      this.modalGeneration++;
      this.loadVersion++;
      this.subjects.set([]);
      this.curricula.set([]);
      this.open.set(false);
      this.pending.set(null);
      this.record = null;
      this.resetForms();
      this.state.set('ready');
      this.message.set('');
      this.error.set('');
      this.loading.set(false);
      this.modalLoading.set(false);
    });
  }

  private request<T>(source: Observable<T>): Promise<T> {
    return firstValueFrom(
      source.pipe(takeUntil(this.auth.contextChanged), takeUntilDestroyed(this.destroyRef)),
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
      this.subjects.set(data.subjects);
      this.curricula.set(data.curricula);
    } catch (e) {
      if (generation === this.generation && version === this.loadVersion)
        this.error.set(this.errorText(e));
    } finally {
      if (generation === this.generation && version === this.loadVersion) this.loading.set(false);
    }
  }

  async begin(kind: Kind, mode: Mode, record: RecordData | null = null): Promise<void> {
    if (!this.manager() || this.pending() || this.loading() || this.modalLoading()) return;
    const generation = this.generation,
      modalGeneration = ++this.modalGeneration;
    this.kind = kind;
    this.mode = mode;
    this.record = null;
    this.resetForms();
    this.message.set('');
    this.state.set('ready');
    this.open.set(true);
    if (!record) return;
    this.modalLoading.set(true);
    try {
      const current = await this.request(this.api.get(kind, record.id));
      if (generation !== this.generation || modalGeneration !== this.modalGeneration) return;
      if (!this.valid(current, kind, record.id)) throw new Error('Consulta inválida.');
      this.record = current.data;
      this.fill(current.data);
    } catch (e) {
      if (generation === this.generation && modalGeneration === this.modalGeneration) {
        this.message.set(this.errorText(e));
        this.state.set('conflict');
      }
    } finally {
      if (generation === this.generation && modalGeneration === this.modalGeneration)
        this.modalLoading.set(false);
    }
  }

  private resetForms(): void {
    this.subjectForm.reset({ name: '', description: '' });
    this.curriculumForm.reset({ name: '', yearsToComplete: 1, subjectIds: [] });
    this.relationControl.reset('');
  }
  private fill(data: RecordData): void {
    if ('description' in data)
      this.subjectForm.reset({ name: data.name, description: data.description });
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
      const body: SubjectWrite = { name: draft.name.trim(), description: draft.description };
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

  private async write(p: Pending): Promise<void> {
    const generation = this.generation;
    let mutationConfirmed = false;
    this.pending.set(p);
    this.state.set('saving');
    this.message.set('Salvando…');
    try {
      if (p.mode === 'create' || p.mode === 'edit') {
        const response = await this.request(
          p.mode === 'create'
            ? this.api.create(p.kind, p.body, p.key)
            : this.api.patch(p.kind, p.record.id, p.body, p.record.version),
        );
        if (generation !== this.generation) return;
        if (!this.valid(response, p.kind, p.record?.id))
          throw new Error('Resposta sem confirmação válida.');
        this.record = response.data;
      } else {
        await this.request(
          p.mode === 'deactivate'
            ? this.api.deactivate(p.kind, p.record.id, p.record.version)
            : this.api.relation(p.record.id, p.subject, p.add, p.record.version),
        );
        if (generation !== this.generation) return;
        mutationConfirmed = true;
        const current = await this.request(this.api.get(p.kind, p.record.id));
        if (generation !== this.generation) return;
        if (!this.valid(current, p.kind, p.record.id) || !this.satisfied(p, current.data))
          throw new Error('A consulta não confirmou a operação.');
        this.record = current.data;
      }
      this.success();
      await this.load();
    } catch (e) {
      if (generation !== this.generation) return;
      const status = mutationConfirmed ? 0 : this.status(e);
      if (status === 409) {
        this.state.set('conflict');
        this.message.set('Conflito. Consulte a situação vigente antes de revisar o rascunho.');
      } else if (!status || status >= 500 || (status >= 200 && status < 300)) {
        this.state.set('unknown');
        this.message.set('Resultado desconhecido. Consulte a situação vigente antes de repetir.');
      } else {
        this.pending.set(null);
        this.state.set('ready');
        this.message.set(this.errorText(e));
      }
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
    return true;
  }
  private success(): void {
    this.pending.set(null);
    this.state.set('success');
    this.message.set('Operação confirmada. Feche esta janela para continuar.');
  }

  async check(): Promise<void> {
    const p = this.pending();
    if (!p || !['unknown', 'conflict', 'verified'].includes(this.state()) || !this.manager())
      return;
    const generation = this.generation;
    this.state.set('checking');
    this.message.set('Consultando a situação vigente…');
    try {
      let current: RecordData | undefined;
      if (p.mode === 'create') await this.request(this.api.all(p.kind));
      else {
        const result = await this.request(this.api.get(p.kind, p.record.id));
        if (!this.valid(result, p.kind, p.record.id)) throw new Error('Consulta inválida.');
        current = result.data;
      }
      if (generation !== this.generation) return;
      if (current && this.satisfied(p, current)) {
        this.record = current;
        this.success();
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
        this.state.set('unknown');
        this.message.set(
          'A consulta falhou. O resultado continua desconhecido. ' + this.errorText(e),
        );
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
    this.pending.set(null);
    this.state.set('ready');
    this.message.set('Base vigente consultada. Revise os dados e confirme a operação novamente.');
  }
  resume(): void {
    if (this.pending()) this.open.set(true);
  }
  close(): void {
    this.modalGeneration++;
    this.modalLoading.set(false);
    this.open.set(false);
    if (!this.pending()) {
      this.record = null;
      this.resetForms();
      this.message.set('');
      this.state.set('ready');
    }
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
}
