import { Component, DestroyRef, ElementRef, HostListener, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom, forkJoin } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import { AcademicApi, Curriculum, Kind, RecordData, Subject, Write } from './academic-api.service';
type Mode = 'create' | 'edit' | 'relations' | 'deactivate';
type ListingAction = { mode: Exclude<Mode, 'create'>; label: string };
type State = 'ready' | 'saving' | 'unknown' | 'checking' | 'conflict' | 'verified' | 'success';
type Pending = {
    kind: Kind;
    mode: Mode;
    record: RecordData | null;
    body: Partial<Write>;
    key: string;
    subject?: string;
    add?: boolean;
};
@Component({ selector: 'app-academic-structure', standalone: true, imports: [CommonModule, FormsModule], templateUrl: './academic-structure.component.html', styleUrl: './academic-structure.component.scss' })
export class AcademicStructureComponent {
    readonly api = inject(AcademicApi);
    readonly auth = inject(AuthService);
    private readonly router = inject(Router);
    private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
    readonly allowed = computed(() => ['master', 'administrator', 'teacher', 'student'].includes(this.auth.context()?.role ?? ''));
    readonly manager = computed(() => ['master', 'administrator'].includes(this.auth.context()?.role ?? ''));
    readonly subjects = signal<Subject[]>([]);
    readonly curricula = signal<Curriculum[]>([]);
    readonly loading = signal(false);
    readonly error = signal('');
    readonly message = signal('');
    readonly open = signal(false);
    readonly openActions = signal<string | null>(null);
    readonly state = signal<State>('ready');
    readonly modalLoading = signal(false);
    readonly activeSubjects = computed(() => this.subjects().filter(x => x.state === 'active'));
    readonly locked = computed(() => this.modalLoading() || this.state() !== 'ready');
    readonly pending = signal<Pending | null>(null);
    mode: Mode = 'create';
    kind: Kind = 'subjects';
    record: RecordData | null = null;
    draft = { name: '', description: '', yearsToComplete: 1 };
    selected: string[] = [];
    relationSubject = '';
    search = '';
    lifecycle = '';
    private generation = 0;
    private loadVersion = 0;
    private modalGeneration = 0;
    private dialog: HTMLElement | null = null;
    private opener: HTMLElement | null = null;
    constructor() {
        this.auth.contextChanged.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(() => {
            this.closeActions();
            this.generation++;
            this.modalGeneration++;
            this.loadVersion++;
            this.subjects.set([]);
            this.curricula.set([]);
            this.open.set(false);
            this.pending.set(null);
            this.record = null;
            this.draft = { name: '', description: '', yearsToComplete: 1 };
            this.selected = [];
            this.search = '';
            this.lifecycle = '';
            this.relationSubject = '';
            this.state.set('ready');
            this.message.set('');
            this.error.set('');
            this.loading.set(false);
            this.modalLoading.set(false);
        });
    }
    ngOnInit() { void this.load(); }
    changeContext() { this.auth.logout().subscribe(); void this.router.navigate(['/login'], { replaceUrl: true }); }
    matches(x: RecordData) { return (!this.lifecycle || x.state === this.lifecycle) && [x.name, x.id].join(' ').toLocaleLowerCase().includes(this.search.toLocaleLowerCase()); }
    // Getter keeps template-driven filters responsive without caching mutable form fields.
    get visibleSubjects() { return this.subjects().filter(x => this.matches(x)); }
    get visibleCurricula() { return this.curricula().filter(x => this.matches(x)); }
    async load() {
        if (!this.allowed())
            return;
        const generation = this.generation, version = ++this.loadVersion;
        this.loading.set(true);
        this.error.set('');
        try {
            const data = await firstValueFrom(forkJoin({ subjects: this.api.all<Subject>('subjects'), curricula: this.api.all<Curriculum>('curricula') }));
            if (generation !== this.generation || version !== this.loadVersion)
                return;
            this.subjects.set(data.subjects);
            this.curricula.set(data.curricula);
        }
        catch (e) {
            if (generation === this.generation && version === this.loadVersion)
                this.error.set(this.errorText(e));
        }
        finally {
            if (generation === this.generation && version === this.loadVersion)
                this.loading.set(false);
        }
    }
    availableActions(kind: Kind, item: RecordData): ListingAction[] {
        if (!this.manager()) return [];
        return [
            { mode: 'edit' as const, label: 'Editar' },
            ...(kind === 'curricula' ? [{ mode: 'relations' as const, label: 'Disciplinas' }] : []),
            ...(item.state === 'active' ? [{ mode: 'deactivate' as const, label: 'Desativar' }] : []),
        ];
    }
    actionLabel(item: RecordData) { return item.name + ' · ' + item.id; }
    actionsToggle(id: string, event: Event) {
        if ((event.target as HTMLElement).matches(':popover-open')) this.openActions.set(id);
        else if (this.openActions() === id) this.openActions.set(null);
    }
    private closeActions(returnFocus = false) {
        const menu = this.element.nativeElement.querySelector<HTMLElement>('[popover]:popover-open');
        menu?.hidePopover();
        if (menu && returnFocus)
            this.element.nativeElement.querySelector<HTMLElement>(`[popovertarget="${menu.id}"]`)?.focus();
        this.openActions.set(null);
    }
    actionsKeydown(event: KeyboardEvent) {
        if (event.key === 'Escape') {
            event.preventDefault(); event.stopPropagation(); this.closeActions(true); return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const buttons = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
            : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[index]?.focus();
    }
    runAction(kind: Kind, mode: ListingAction['mode'], item: RecordData) {
        if (this.pending() || this.loading() || this.modalLoading() || !this.availableActions(kind, item).some(a => a.mode === mode)) return;
        this.closeActions(true);
        void this.begin(kind, mode, item);
    }
    title() {
        const name = this.kind === 'subjects' ? 'disciplina' : 'currículo';
        return this.mode === 'relations' ? 'Disciplinas do currículo' : (this.mode === 'create' ? 'Criar ' : this.mode === 'edit' ? 'Editar ' : 'Desativar ') + name;
    }
    async begin(kind: Kind, mode: Mode, record: RecordData | null = null) {
        if (!this.manager() || this.pending() || this.loading() || this.modalLoading())
            return;
        const generation = this.generation, modalGeneration = ++this.modalGeneration;
        this.kind = kind;
        this.mode = mode;
        this.record = null;
        this.draft = { name: '', description: '', yearsToComplete: 1 };
        this.selected = [];
        this.relationSubject = '';
        this.message.set('');
        this.state.set('ready');
        this.open.set(true);
        if (!record)
            return;
        this.modalLoading.set(true);
        try {
            const current = await firstValueFrom(this.api.get(kind, record.id));
            if (generation !== this.generation || modalGeneration !== this.modalGeneration)
                return;
            this.record = current.data;
            this.fill(current.data);
        }
        catch (e) {
            if (generation === this.generation && modalGeneration === this.modalGeneration) {
                this.message.set(this.errorText(e));
                this.state.set('conflict');
            }
        }
        finally {
            if (generation === this.generation && modalGeneration === this.modalGeneration)
                this.modalLoading.set(false);
        }
    }
    private fill(data: RecordData) {
        this.draft = { name: data.name, description: 'description' in data ? data.description : '', yearsToComplete: 'yearsToComplete' in data ? data.yearsToComplete : 1 };
        this.selected = 'subjectIds' in data ? [...data.subjectIds] : [];
    }
    subject(id: string) { return this.subjects().find(x => x.id === id); }
    relations(record: RecordData | null = this.record) { return record && 'subjectIds' in record ? record.subjectIds : []; }
    toggle(id: string, checked: boolean) { this.selected = checked ? [...new Set([...this.selected, id])] : this.selected.filter(x => x !== id); }
    async submit(form: HTMLFormElement) {
        if (!this.manager() || this.locked() || !form.reportValidity())
            return;
        const name = this.draft.name.trim();
        if (!name) {
            this.message.set('Informe um nome.');
            return;
        }
        const body: Write = this.kind === 'subjects' ? { name, description: this.draft.description } : { name, yearsToComplete: Number(this.draft.yearsToComplete), ...(this.mode === 'create' ? { subjectIds: [...this.selected] } : {}) };
        if (this.mode === 'edit' && this.record) {
            for (const key of Object.keys(body) as (keyof Write)[])
                if (body[key] === this.record[key as keyof RecordData])
                    delete body[key];
            if (!Object.keys(body).length) {
                this.message.set('Nenhuma alteração. Nenhum pedido enviado.');
                return;
            }
        }
        await this.write({ kind: this.kind, mode: this.mode, record: this.record, body, key: crypto.randomUUID() });
    }
    async deactivate() {
        if (!this.manager() || this.locked() || !this.record)
            return;
        await this.write({ kind: this.kind, mode: 'deactivate', record: this.record, body: {}, key: crypto.randomUUID() });
    }
    async relation(id: string, add: boolean) {
        if (!this.manager() || this.locked() || !this.record || !id)
            return;
        if (add && (this.record.state !== 'active' || this.subject(id)?.state !== 'active'))
            return;
        await this.write({ kind: 'curricula', mode: 'relations', record: this.record, body: {}, key: crypto.randomUUID(), subject: id, add });
    }
    private valid(data: RecordData | undefined, id?: string): data is RecordData { return !!data && (!id || data.id === id) && !!data.id && Number.isInteger(data.version) && data.version > 0; }
    private async write(p: Pending) {
        const generation = this.generation;
        let mutationConfirmed = false;
        this.pending.set(p);
        this.state.set('saving');
        this.message.set('Salvando…');
        try {
            if (p.mode === 'create' || p.mode === 'edit') {
                const response = await firstValueFrom(p.mode === 'create' ? this.api.create(p.kind, p.body as Write, p.key) : this.api.patch(p.kind, p.record!.id, p.body, p.record!.version));
                if (generation !== this.generation)
                    return;
                if (!this.valid(response?.data, p.record?.id))
                    throw new Error('Resposta sem confirmação válida.');
                this.record = response.data;
            }
            else {
                await firstValueFrom(p.mode === 'deactivate' ? this.api.deactivate(p.kind, p.record!.id, p.record!.version) : this.api.relation(p.record!.id, p.subject!, p.add!, p.record!.version));
                if (generation !== this.generation)
                    return;
                mutationConfirmed = true;
                const current = await firstValueFrom(this.api.get(p.kind, p.record!.id));
                if (generation !== this.generation)
                    return;
                if (!this.valid(current?.data, p.record!.id) || !this.satisfied(p, current.data))
                    throw new Error('A consulta não confirmou a operação.');
                this.record = current.data;
            }
            this.success();
            await this.load();
        }
        catch (e) {
            if (generation !== this.generation)
                return;
            const status = mutationConfirmed ? 0 : this.status(e);
            if (status === 409) {
                this.state.set('conflict');
                this.message.set('Conflito. Consulte a situação vigente antes de revisar o rascunho.');
            }
            else if (!status || status >= 500 || (status >= 200 && status < 300)) {
                this.state.set('unknown');
                this.message.set('Resultado desconhecido. Consulte a situação vigente antes de repetir.');
            }
            else {
                this.pending.set(null);
                this.state.set('ready');
                this.message.set(this.errorText(e));
            }
        }
    }
    private satisfied(p: Pending, data: RecordData) {
        if (p.mode === 'deactivate')
            return data.state === 'inactive';
        if (p.mode === 'relations')
            return 'subjectIds' in data && data.subjectIds.includes(p.subject!) === p.add;
        return Object.entries(p.body).every(([key, value]) => key === 'subjectIds' ? 'subjectIds' in data && (value as string[]).length === data.subjectIds.length && (value as string[]).every(id => data.subjectIds.includes(id)) : data[key as keyof RecordData] === value);
    }
    private success() { this.pending.set(null); this.state.set('success'); this.message.set('Operação confirmada. Feche esta janela para continuar.'); }
    async check() {
        const p = this.pending();
        if (!p || !['unknown', 'conflict', 'verified'].includes(this.state()) || !this.manager())
            return;
        const generation = this.generation;
        this.state.set('checking');
        this.message.set('Consultando a situação vigente…');
        try {
            let current: RecordData | undefined;
            if (p.mode === 'create')
                await firstValueFrom(this.api.all(p.kind));
            else {
                const result = await firstValueFrom(this.api.get(p.kind, p.record!.id));
                if (!this.valid(result?.data, p.record!.id))
                    throw new Error('Consulta inválida.');
                current = result.data;
            }
            if (generation !== this.generation)
                return;
            if (current && this.satisfied(p, current)) {
                this.record = current;
                this.success();
                await this.load();
                return;
            }
            if (current)
                this.pending.set({ ...p, record: current });
            this.state.set('verified');
            this.message.set(p.mode === 'create' ? 'Consulta concluída. A criação continua sem confirmação. Retome com a mesma chave para recuperar o resultado com segurança.' : 'Consulta concluída: a alteração não está confirmada. Revise o rascunho e retome explicitamente sobre a versão atual.');
            await this.load();
        }
        catch (e) {
            if (generation === this.generation) {
                this.state.set('unknown');
                this.message.set('A consulta falhou. O resultado continua desconhecido. ' + this.errorText(e));
            }
        }
    }
    review() {
        const p = this.pending();
        if (!p || this.state() !== 'verified')
            return;
        if (p.mode === 'create') {
            void this.write(p);
            return;
        }
        this.record = p.record;
        // A relation/deactivation needs a fresh explicit confirmation against the queried base.
        this.pending.set(null);
        this.state.set('ready');
        this.message.set('Base vigente consultada. Revise os dados e confirme a operação novamente.');
    }
    resume() { if (this.pending())
        this.open.set(true); }
    close() {
        this.modalGeneration++;
        this.modalLoading.set(false);
        this.open.set(false);
        if (!this.pending()) {
            this.record = null;
            this.selected = [];
            this.draft = { name: '', description: '', yearsToComplete: 1 };
            this.message.set('');
            this.state.set('ready');
        }
    }
    @HostListener('document:keydown.escape')
    escape() {
        if (this.element.nativeElement.querySelector('[popover]:popover-open')) this.closeActions(true);
        else if (this.open()) this.close();
    }
    ngAfterViewChecked() {
        const dialog = this.element.nativeElement.querySelector<HTMLElement>('[role="dialog"]');
        if (dialog && dialog !== this.dialog) {
            this.opener = document.activeElement as HTMLElement;
            this.dialog = dialog;
            (dialog.querySelector<HTMLElement>('[data-cancel-action]') ?? dialog.querySelector<HTMLElement>('input:not(:disabled),select:not(:disabled),textarea:not(:disabled)') ?? dialog.querySelector<HTMLElement>('button:not(:disabled)') ?? dialog).focus({ preventScroll: true });
        }
        else if (!dialog && this.dialog) {
            this.dialog = null;
            (this.opener?.isConnected && !this.opener.matches(':disabled') ? this.opener : this.element.nativeElement.querySelector<HTMLElement>('.refresh'))?.focus({ preventScroll: true });
            this.opener = null;
        }
    }
    trap(event: KeyboardEvent) {
        if (event.key !== 'Tab')
            return;
        const nodes = Array.from((event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]')).filter(x => x.offsetParent !== null);
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
        }
        else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
        }
    }
    private status(e: unknown) { return e instanceof ApiError ? e.envelope.statusCode : e && typeof e === 'object' && 'status' in e ? Number(e.status) : 0; }
    private errorText(e: unknown) { return e instanceof Error ? e.message : 'Não foi possível concluir a operação.'; }
}
