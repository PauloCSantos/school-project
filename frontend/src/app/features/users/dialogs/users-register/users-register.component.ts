import { LegacyProfileDraft } from '../../feature/wizard/core/legacy-profile-form';
import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Input,
  Output,
  signal,
  OnChanges,
  SimpleChanges,
} from '@angular/core';
import { RecordModalComponent } from '../../../../shared/ui/record-modal/record-modal.component';
import { CommonModule } from '@angular/common';
import { CreationMode } from '../../feature/wizard/core/types';
import { UserWizardComponent } from '../wizard/user-wizard.component';
import { Role } from '../../../../domain/users/role.type';

@Component({
  selector: 'app-users-register',
  standalone: true,
  imports: [CommonModule, UserWizardComponent, RecordModalComponent],
  templateUrl: './users-register.component.html',
  styleUrls: ['./users-register.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UsersRegisterComponent implements OnChanges {
  @Input() open = false;
  @Output() openChange = new EventEmitter<boolean>();

  @Input() defaultRole: Role = 'administrator';

  selectedRole = signal<Role>(this.defaultRole);
  selectedMode = signal<CreationMode>('full');

  mode: 'create' | 'edit' = 'create';
  initialValue: LegacyProfileDraft | null = null;
  id?: string;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['defaultRole'] && changes['defaultRole'].currentValue) {
      this.selectedRole.set(changes['defaultRole'].currentValue as Role);
    }
  }

  onRoleChange(ev: Event) {
    const sel = ev.target as HTMLSelectElement;
    this.selectedRole.set(sel.value as Role);
  }

  onCreationModeChange(ev: Event) {
    const sel = ev.target as HTMLSelectElement;
    this.selectedMode.set(sel.value as CreationMode);
  }

  onWizardClosed = (success: boolean) => {
    if (success) {
      this.close();
    }
  };

  close() {
    this.openChange.emit(false);
  }
}
