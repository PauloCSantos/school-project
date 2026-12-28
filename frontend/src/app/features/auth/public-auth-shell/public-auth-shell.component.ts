import { NgTemplateOutlet } from '@angular/common';
import { Component, ViewEncapsulation, computed, input, ChangeDetectionStrategy } from '@angular/core';
import { ThemeToggleComponent } from '../../../shared/ui/theme-toggle/theme-toggle.component';

const illustrations = {
  login: {
    src: '/assets/approved-design/login.png',
    title: 'Toda a escola, em sintonia.',
    description: 'Organize a rotina. Conecte pessoas. Abra espaço para ensinar.',
  },
  register: {
    src: 'assets/cadastro.png',
    title: 'Uma nova etapa começa aqui.',
    description: 'Reúna a sua comunidade e organize o próximo capítulo da sua escola.',
  },
} as const;

@Component({
  selector: 'app-public-auth-shell',
  imports: [NgTemplateOutlet, ThemeToggleComponent],
  templateUrl: './public-auth-shell.component.html',
  styleUrl: './public-auth-shell.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
  encapsulation: ViewEncapsulation.None,
})
export class PublicAuthShellComponent {
  readonly variant = input.required<keyof typeof illustrations>();
  readonly illustration = computed(() => illustrations[this.variant()]);
}
