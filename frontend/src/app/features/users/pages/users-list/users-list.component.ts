import { Component, computed, inject, signal, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { UsersFacade } from '../../data-access';
import { UsersRegisterComponent } from '../../dialogs/users-register';
import { Role } from '../../../../domain/users/role.type';

type ListItem = { id: string; name: { fullName: string }; email: string; graduation?: string };
function isListItem(item: unknown): item is ListItem {
  if (!item || typeof item !== 'object') return false;
  return (
    'id' in item &&
    typeof item.id === 'string' &&
    'email' in item &&
    typeof item.email === 'string' &&
    'name' in item &&
    !!item.name &&
    typeof item.name === 'object' &&
    'fullName' in item.name &&
    typeof item.name.fullName === 'string'
  );
}
type ColumnDef = { key: keyof ListItem; label: string; value?: (user: ListItem) => unknown };

type TableRoleKey = Exclude<Role, 'master'>;
const COLUMNS_CONFIG: Record<TableRoleKey, ColumnDef[]> = {
  administrator: [
    { key: 'name', label: 'Nome', value: (user) => user?.name?.fullName },
    { key: 'email', label: 'Email' },
    { key: 'graduation', label: 'Graduação' },
  ],
  teacher: [
    { key: 'name', label: 'Nome', value: (user) => user?.name?.fullName },
    { key: 'email', label: 'Email' },
    { key: 'graduation', label: 'Graduação' },
  ],
  student: [
    { key: 'name', label: 'Nome', value: (user) => user?.name?.fullName },
    { key: 'email', label: 'Email' },
  ],
  worker: [
    { key: 'name', label: 'Nome', value: (user) => user?.name?.fullName },
    { key: 'email', label: 'Email' },
  ],
};

@Component({
  selector: 'app-users-list',
  standalone: true,
  imports: [UsersRegisterComponent],
  templateUrl: './users-list.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./users-list.component.scss'],
})
export class UsersListComponent implements OnInit {
  private facade = inject(UsersFacade);

  loading = signal(false);
  error = signal<string | null>(null);

  role = signal<TableRoleKey>('administrator');
  quantity = signal<number>(20);
  offset = signal<number>(0);

  items = signal<ListItem[]>([]);
  total = signal<number | undefined>(undefined);

  registerOpen = signal(false);

  columns = computed<ColumnDef[]>(() => {
    const role = this.role();
    return COLUMNS_CONFIG[role] ?? COLUMNS_CONFIG['administrator'];
  });

  ngOnInit() {
    this.load();
  }

  onRoleChange(ev: Event) {
    const select = ev.target as HTMLSelectElement;
    this.role.set(select.value as TableRoleKey);
    this.offset.set(0);
    this.load();
  }

  openRegister() {
    this.registerOpen.set(true);
  }

  onRegisterOpenChange(open: boolean) {
    this.registerOpen.set(open);
  }

  load() {
    this.loading.set(true);
    this.error.set(null);

    this.facade
      .list(this.role(), {
        quantity: this.quantity(),
        offset: this.offset(),
      })
      .subscribe({
        next: (res) => {
          const nextItems = Array.isArray(res) ? res : res?.items ?? [];
          this.items.set(nextItems.filter(isListItem));
          this.total.set(Array.isArray(res) ? undefined : res?.total);
          this.loading.set(false);
        },
        error: (err) => {
          const msg = err?.error?.message || err?.message || 'Erro ao carregar usuários';
          this.error.set(msg);
          this.loading.set(false);
        },
      });
  }

  onUpdate(id: string) {
    console.debug('update clicked', id);
  }

  onRemove(id: string) {
    console.debug('remove clicked', id);
  }

  getCellValue(user: ListItem, column: ColumnDef): string {
    let value: unknown;

    if (column.value) {
      value = column.value(user);
    } else {
      value = user?.[column.key];
    }

    if (value == null || value === '') {
      return '—';
    }

    return String(value);
  }
}
