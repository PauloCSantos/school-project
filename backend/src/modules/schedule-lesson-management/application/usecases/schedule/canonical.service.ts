import { academicInterval } from '../../../domain/value-object/academic-interval.value-object';
import { weeklyIntervalsOverlap } from '../../services/academic-meeting-options.service';
import { createHmac, randomBytes } from 'crypto';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type {
  DisplayReference,
  PeopleReferencesFacade,
} from '@/modules/user-management/application/public';
import type { AcademicStructureFacade } from '@/modules/subject-curriculum-management/application/public';
import type LessonGateway from '../../gateway/lesson.gateway';
import type ScheduleGateway from '../../gateway/schedule.gateway';
import type { ScheduleReplayStore } from '../../gateway/schedule.gateway';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import { AppError } from '@/modules/@shared/errors/errors';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { ScheduleCommands } from './schedule.commands';
import type { LessonEnrollment } from './lesson-enrollment';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  FunctionCalledEnum as Action,
  ModulesNameEnum as Module,
  RoleUsersEnum,
} from '@/modules/@shared/enums/enums';
import { validId } from '@/modules/@shared/utils/validations';
import Schedule from '../../../domain/entity/schedule.entity';
import Lesson from '../../../domain/entity/lesson.entity';

export class ScheduleError extends AppError {
  constructor(kind: ErrorKindEnum, code: string, message: string) {
    super(kind, code, message);
  }
}
const bad = (): never => {
  throw new ScheduleError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Pedido inválido.');
};
const missing = (): never => {
  throw new ScheduleError(
    ErrorKindEnum.NOT_FOUND,
    'NOT_FOUND',
    'Recurso não encontrado.'
  );
};
const forbidden = (): never => {
  throw new ScheduleError(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Ação não permitida.');
};
const ineligible = (): never => {
  throw new ScheduleError(
    ErrorKindEnum.VALIDATION,
    'INELIGIBLE_LESSON',
    'Aula ou currículo inelegível para esta grade.'
  );
};
type Data = {
  id: string;
  studentId: string;
  student: DisplayReference;
  curriculumId: string;
  lessonIds: string[];
  state: string;
  version: number;
};
type Envelope = { data: Data; meta: { version: number } };
type Write = { studentId: string; curriculumId: string; lessonIds?: string[] };

/** Coordinates the student's own enrollment in one shared candidate, never through lesson administration. */
export class CanonicalScheduleService {
  private readonly cursorSecret = randomBytes(32);
  readonly commands: ScheduleCommands;
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly schedules: ScheduleGateway &
      Required<Pick<ScheduleGateway, 'version'>>,
    private readonly lessons: LessonGateway,
    private readonly structure: Pick<AcademicStructureFacade, 'get'>,
    private readonly policies: PoliciesService,
    private readonly replays: ScheduleReplayStore,
    private readonly enrollment: LessonEnrollment,
    private readonly people: Pick<PeopleReferencesFacade, 'authorizedProfileDisplays'>,
    private readonly clock: () => Date = () => new Date(),
    private readonly isAcademic: (context: TokenData, lessonId: string) => boolean = () =>
      false
  ) {
    this.commands = new ScheduleCommands(
      schedules,
      policies,
      (t, e) => this.validateCurriculumCombination(t, e),
      () => missing(),
      (context, ids) => this.verifyUnmapped(context, ids)
    );
  }
  private id(value: unknown): string {
    if (typeof value !== 'string' || !validId(value)) return bad();
    return value;
  }
  private object(raw: unknown): Record<string, unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad();
    return raw as Record<string, unknown>;
  }
  private input(raw: unknown, patch = false): Partial<Write> {
    const b = this.object(raw),
      fields = patch ? ['curriculumId'] : ['studentId', 'curriculumId', 'lessonIds'];
    if (!Object.keys(b).length || Object.keys(b).some(k => !fields.includes(k)))
      return bad();
    if (!patch) this.id(b.studentId);
    this.id(b.curriculumId);
    if (
      b.lessonIds !== undefined &&
      (!Array.isArray(b.lessonIds) ||
        b.lessonIds.some(id => typeof id !== 'string' || !validId(id)) ||
        new Set(b.lessonIds).size !== b.lessonIds.length)
    )
      bad();
    return b as Partial<Write>;
  }
  private manager(t: TokenData): void {
    if (!['master', 'administrator'].includes(t.role)) forbidden();
  }
  private async authorize(
    t: TokenData,
    action: Action,
    input: Record<string, unknown> = {}
  ): Promise<void> {
    if (input.id !== undefined) this.id(input.id);
    await this.policies.verifyPolicies(Module.SCHEDULE, action, t);
    await this.policies.authorizeResource(Module.SCHEDULE, action, input, t);
  }
  private async find(t: TokenData, id: string): Promise<Schedule> {
    this.id(id);
    return (await this.schedules.find(t.masterId, id)) ?? missing();
  }
  private async envelope(t: TokenData, e: Schedule): Promise<Envelope> {
    const scoped = await this.policies.scopeOutput(
      Module.SCHEDULE,
      { lessonsList: [...e.lessonsList] },
      t
    );
    const version = this.schedules.version(t.masterId, e.id.value);
    return {
      data: {
        id: e.id.value,
        studentId: e.student,
        student: (
          await this.people.authorizedProfileDisplays(t, RoleUsersEnum.STUDENT, [
            e.student,
          ])
        )[0],
        curriculumId: e.curriculum,
        lessonIds: scoped.lessonsList,
        state: e.state,
        version,
      },
      meta: { version },
    };
  }
  private match(t: TokenData, id: string, header: unknown): void {
    if (typeof header !== 'string' || !/^"[1-9][0-9]*"$/.test(header)) bad();
    if (header !== '"' + this.schedules.version(t.masterId, id) + '"')
      throw new ScheduleError(
        ErrorKindEnum.CONFLICT,
        'VERSION_CONFLICT',
        'Versão desatualizada. Consulte novamente.'
      );
  }
  private period() {
    const now = this.clock();
    return {
      year: now.getUTCFullYear(),
      semester: (now.getUTCMonth() < 6 ? 1 : 2) as 1 | 2,
    };
  }
  private async curriculum(t: TokenData, e: Schedule) {
    const c = await this.structure
      .get(t, 'curricula', e.curriculum)
      .then(result => result.data);
    if (!c) return missing();
    if (c.state !== 'active' || e.state !== 'active') return ineligible();
    // Revalidate the student reference even when a manager acts and when the grade is not stored yet.
    await this.policies.authorizeResource(
      Module.SCHEDULE,
      Action.FIND,
      { student: e.student },
      t
    );
    return c;
  }
  private hasMappedLesson(t: TokenData, ids: readonly string[]): boolean {
    return ids.some(id => this.isAcademic(t, id));
  }

  private verifyUnmapped(t: TokenData, ids: readonly string[]) {
    if (this.hasMappedLesson(t, ids))
      throw new ScheduleError(
        ErrorKindEnum.VALIDATION,
        'ACADEMIC_MAPPING_REQUIRED',
        'Use uma tentativa com percurso e realização explícitos.'
      );
  }

  private overlaps(lesson: Lesson, peers: readonly Lesson[]): boolean {
    const intervals = (row: Lesson) =>
      row.meetings.flatMap(meeting => {
        const interval = academicInterval(
          meeting.weekday,
          meeting.startTime,
          row.duration
        );
        return interval ? [interval] : [];
      });
    const candidate = intervals(lesson);
    return peers.some(
      peer =>
        peer.id.value !== lesson.id.value &&
        peer.semester === lesson.semester &&
        intervals(peer).some(b => candidate.some(a => weeklyIntervalsOverlap(a, b)))
    );
  }

  private async validateCurriculumCombination(t: TokenData, e: Schedule): Promise<void> {
    const c = await this.curriculum(t, e);
    const retained: Lesson[] = [];
    for (const id of e.lessonsList) {
      const lesson = (await this.lessons.find(t.masterId, id)) ?? missing();
      const subject = (await this.structure.get(t, 'subjects', lesson.subject)).data;
      if (
        lesson.state !== 'active' ||
        subject.state !== 'active' ||
        !c.subjectIds!.includes(lesson.subject)
      )
        ineligible();
      if (this.overlaps(lesson, retained))
        throw new ScheduleError(
          ErrorKindEnum.CONFLICT,
          'SCHEDULE_CONFLICT',
          'A grade já contém um encontro no intervalo.'
        );
      retained.push(lesson);
    }
  }
  private async eligible(
    t: TokenData,
    e: Schedule,
    lesson: Lesson,
    semester: number
  ): Promise<boolean> {
    const c = await this.structure
      .get(t, 'curricula', e.curriculum)
      .then(result => result.data);
    const subject = await this.structure
      .get(t, 'subjects', lesson.subject)
      .then(result => result.data);
    return (
      !!c &&
      c.state === 'active' &&
      e.state === 'active' &&
      !!subject &&
      subject.state === 'active' &&
      c.subjectIds!.includes(lesson.subject) &&
      lesson.state === 'active' &&
      lesson.semester === semester &&
      !this.isAcademic(t, lesson.id.value)
    );
  }
  private paginate<T extends { id: string }>(
    t: TokenData,
    query: Record<string, unknown>,
    all: T[],
    filter: unknown
  ) {
    if (Object.keys(query).some(k => !['page[size]', 'page[after]'].includes(k))) bad();
    const raw = query['page[size]'] ?? '25';
    if (typeof raw !== 'string' || !/^[1-9][0-9]*$/.test(raw) || Number(raw) > 100) bad();
    const size = Number(raw);
    const scope = createHmac('sha256', this.cursorSecret)
      .update(JSON.stringify([t.masterId, t.email, t.role, filter]))
      .digest('base64url');
    let after: string | undefined;
    const cursor = query['page[after]'];
    if (cursor !== undefined) {
      if (typeof cursor !== 'string' || cursor.length > 512) return bad();
      try {
        const [payload, signature, extra] = cursor.split('.');
        if (
          extra ||
          createHmac('sha256', this.cursorSecret).update(payload).digest('base64url') !==
            signature
        )
          return bad();
        const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString());
        if (
          !Array.isArray(parsed) ||
          parsed.length !== 2 ||
          parsed[0] !== scope ||
          typeof parsed[1] !== 'string' ||
          !validId(parsed[1])
        )
          return bad();
        after = parsed[1];
      } catch {
        return bad();
      }
    }
    // Keyset boundary stays valid if its lesson was enrolled after the previous page.
    const remaining = all
      .sort((a, b) => a.id.localeCompare(b.id))
      .filter(e => !after || e.id.localeCompare(after) > 0);
    const data = remaining.slice(0, size);
    let next: string | null = null;
    if (remaining.length > size) {
      const payload = Buffer.from(
        JSON.stringify([scope, data[data.length - 1].id])
      ).toString('base64url');
      next =
        payload +
        '.' +
        createHmac('sha256', this.cursorSecret).update(payload).digest('base64url');
    }
    return { data, page: { next } };
  }
  async list(t: TokenData, query: Record<string, unknown>) {
    return this.unitOfWork.read(async () => {
      await this.authorize(t, Action.FIND_ALL);
      const all: Schedule[] = await this.policies.scopeResources(
        Module.SCHEDULE,
        await this.schedules.findAll(t.masterId, Number.MAX_SAFE_INTEGER, 0),
        t
      );
      return this.paginate(
        t,
        query,
        await Promise.all(all.map(async e => (await this.envelope(t, e)).data)),
        'schedules'
      );
    });
  }
  async get(t: TokenData, id: string): Promise<Envelope> {
    return this.unitOfWork.read(async () => {
      await this.authorize(t, Action.FIND, { id });
      return this.envelope(t, await this.find(t, id));
    });
  }
  async listEligible(t: TokenData, id: string, query: Record<string, unknown>) {
    return this.unitOfWork.read(async () => {
      if (!['master', 'administrator', 'student'].includes(t.role)) forbidden();
      await this.authorize(t, Action.FIND, { id });
      const e = await this.find(t, id);
      await this.curriculum(t, e);
      const period = this.period();
      const all = this.hasMappedLesson(t, e.lessonsList)
        ? []
        : await this.lessons.findAll(t.masterId, Number.MAX_SAFE_INTEGER, 0);
      const retained = all.filter(lesson => e.lessonsList.includes(lesson.id.value));
      const eligible: Lesson[] = [];
      for (const l of all)
        if (
          !e.lessonsList.includes(l.id.value) &&
          !this.overlaps(l, retained) &&
          (await this.eligible(t, e, l, period.semester))
        )
          eligible.push(l);
      const page = this.paginate(
        t,
        query,
        eligible.map(l => ({
          id: l.id.value,
          name: l.name,
          subjectId: l.subject,
          teacherId: l.teacher,
          semester: l.semester,
          durationMinutes: l.duration,
          meetings: l.meetings,
        })),
        ['eligible', id, e.curriculum, period]
      );
      const teachers = await this.people.authorizedProfileDisplays(
        t,
        RoleUsersEnum.TEACHER,
        page.data.map(l => l.teacherId)
      );
      return {
        ...page,
        data: page.data.map((l, index) => ({ ...l, teacher: teachers[index] })),
        period,
      };
    });
  }
  async create(t: TokenData, raw: unknown, key: unknown): Promise<Envelope> {
    return this.unitOfWork.write(async () => {
      this.manager(t);
      const b = this.input(raw) as Write;
      await this.policies.verifyPolicies(Module.SCHEDULE, Action.CREATE, t);
      if (typeof key !== 'string' || key.length < 16 || key.length > 128) return bad();
      const fingerprint = JSON.stringify([
        b.studentId,
        b.curriculumId,
        b.lessonIds ?? [],
      ]);
      const scope = JSON.stringify([t.masterId, t.email, t.role, key]);
      const previous = this.replays.getReplay(scope);
      if (previous && previous.expires > this.clock().getTime()) {
        if (previous.fingerprint !== fingerprint)
          throw new ScheduleError(
            ErrorKindEnum.CONFLICT,
            'IDEMPOTENCY_CONFLICT',
            'Chave já utilizada com outro pedido.'
          );
        await this.authorize(t, Action.FIND, {
          id: (previous.result as Envelope).data.id,
        });
        return structuredClone(previous.result as Envelope);
      }
      const { schedule: e } = await this.commands.create(t, {
        student: b.studentId,
        curriculum: b.curriculumId,
        lessonsList: [...(b.lessonIds ?? [])],
      });
      const result = await this.envelope(t, e);
      this.replays.saveReplay(scope, {
        fingerprint,
        result: structuredClone(result),
        expires: this.clock().getTime() + 86400000,
      });
      return result;
    });
  }
  async patch(t: TokenData, id: string, raw: unknown, match: unknown): Promise<Envelope> {
    return this.unitOfWork.write(async () => {
      this.manager(t);
      const b = this.input(raw, true);
      this.id(id);
      const e = await this.commands.patch(t, id, b.curriculumId, {
        beforeChange: () => this.match(t, id, match),
      });
      return this.envelope(t, e);
    });
  }
  async deactivate(t: TokenData, id: string, match: unknown): Promise<void> {
    return this.unitOfWork.write(async () => {
      this.manager(t);
      this.id(id);
      await this.commands.deactivate(t, id, {
        beforeChange: () => this.match(t, id, match),
      });
    });
  }
  async lesson(
    t: TokenData,
    id: string,
    lessonId: string,
    match: unknown,
    remove: boolean
  ): Promise<void> {
    return this.unitOfWork.write(async () => {
      this.id(lessonId);
      if (remove || t.role !== 'student') this.manager(t);
      this.id(id);
      if (t.role !== 'student') {
        await this.commands.lessons(t, id, [lessonId], remove, {
          idempotent: true,
          beforeChange: () => this.match(t, id, match),
        });
        return;
      }
      await this.authorize(t, Action.FIND, { id });
      const e = await this.find(t, id);
      this.match(t, id, match);
      this.verifyUnmapped(t, [...e.lessonsList, lessonId]);
      const exists = e.lessonsList.includes(lessonId);
      const l = (await this.lessons.find(t.masterId, lessonId)) ?? missing();
      if (t.role === 'student') {
        if (!(await this.eligible(t, e, l, this.period().semester))) ineligible();
        if (!exists) e.addLesson(lessonId);
        // Validate every retained lesson without granting generic UPDATE authority to the student.
        await this.validateCurriculumCombination(t, e);
        // Grade and lesson participate in the same application unit of work.
        if (!exists) await this.schedules.update(t.masterId, e);
        await this.enrollment.enroll(t, lessonId, e.student);
      }
    });
  }
}
