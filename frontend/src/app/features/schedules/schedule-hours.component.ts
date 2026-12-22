import { Component, computed, input, ChangeDetectionStrategy } from '@angular/core';
import type { Lesson } from '../lessons';

type ScheduledLesson = Pick<Lesson, 'id' | 'name' | 'meetings'>;

@Component({
  selector: 'app-schedule-hours',
  templateUrl: './schedule-hours.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './schedule-hours.component.scss',
})
export class ScheduleHoursComponent {
  readonly lessons = input.required<readonly ScheduledLesson[]>();
  readonly dayLabels = input.required<Readonly<Record<string, string>>>();
  readonly weekly = input(false);

  private readonly slots = computed(() => {
    const slots = new Map<string, Map<string, ScheduledLesson[]>>();
    for (const lesson of this.lessons()) {
      for (const meeting of lesson.meetings) {
        const days = slots.get(meeting.startTime) ?? new Map<string, ScheduledLesson[]>();
        const entries = days.get(meeting.weekday) ?? [];
        if (!entries.some(({ id }) => id === lesson.id)) entries.push(lesson);
        days.set(meeting.weekday, entries);
        slots.set(meeting.startTime, days);
      }
    }
    return slots;
  });

  readonly weekdays = computed(() => {
    const scheduledDays = [...this.slots().values()].flatMap((days) => [...days.keys()]);
    return [...new Set([...Object.keys(this.dayLabels()), ...scheduledDays])];
  });
  readonly times = computed(() => [...this.slots().entries()].sort(([a], [b]) => a.localeCompare(b)));
}
