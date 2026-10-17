import TenantGateway from '@/modules/authentication-authorization-management/application/gateway/tenant.gateway';
import { TokenData, ModulesName, FunctionCalled } from '../../type/sharedTypes';
import { AppError } from '../../errors/errors';
import { ErrorKindEnum } from '../../enums/enums';
import { AcessDeniedError } from '../errors/access-denied.error';
import UserGateway from '@/modules/user-management/application/gateway/user.gateway';
import TeacherGateway from '@/modules/user-management/application/gateway/teacher.gateway';
import StudentGateway from '@/modules/user-management/application/gateway/student.gateway';
type Resource = { id: { value: string }; [field: string]: any };
type Gateway = {
  find(tenant: string, id: string): Promise<any>;
  findAll?(tenant: string, quantity?: number, offset?: number): Promise<any[]>;
};
const profileModules = new Set([
  'master',
  'administrator',
  'teacher',
  'student',
  'worker',
]);
const scopedModules = new Set(['lesson', 'schedule', 'evaluation', 'note', 'attendance']);

/** Resource authorization stays at the application boundary and resolves relations from shared gateways. */
export class ContextualAuthorizationService {
  private readonly resources = new Map<string, Gateway>();
  constructor(
    private readonly users: UserGateway,
    private readonly teachers: TeacherGateway,
    private readonly students: StudentGateway,
    private readonly tenants?: TenantGateway
  ) {}
  register(module: string, gateway: Gateway): void {
    this.resources.set(module, gateway);
  }
  private notFound(): never {
    throw new AppError(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
  }
  private async find(module: string, token: TokenData, id: string): Promise<Resource> {
    if (typeof id !== 'string') return this.notFound();
    const repo = this.resources.get(module);
    if (!repo) throw new Error('Resource gateway not configured');
    const resource = await repo.find(token.masterId, id);
    if (!resource || resource.isActive === false || resource.isPending)
      return this.notFound();
    if (this.tenants && ['teacher', 'student'].includes(module)) {
      const user = await this.users.find(resource.userId);
      const tenant = await this.tenants.find(token.masterId);
      const eligible =
        user &&
        (tenant?.tenantUserRolesMap.get(user.email) ?? []).some(
          m => m.role === module && m.isActive && !m.isPending
        );
      if (!eligible) return this.notFound();
    }
    return resource;
  }
  private async identity(token: TokenData): Promise<string> {
    const user = await this.users.findByEmail(token.email);
    if (
      !user ||
      ('isActive' in user && user.isActive === false) ||
      ('isPending' in user && user.isPending)
    )
      return this.notFound();
    const profile =
      token.role === 'teacher'
        ? await this.teachers.findByBaseUserId(token.masterId, user.id.value)
        : token.role === 'student'
          ? await this.students.findByBaseUserId(token.masterId, user.id.value)
          : null;
    if (!profile || profile.isActive === false || profile.isPending)
      return this.notFound();
    return profile.id.value;
  }
  private async lesson(module: string, resource: any, token: TokenData): Promise<any> {
    if (module === 'lesson') return resource;
    if (module === 'note') {
      const evaluation = await this.find('evaluation', token, resource.evaluation);
      return this.find('lesson', token, evaluation.lesson);
    }
    return this.find('lesson', token, resource.lesson);
  }
  private async permitted(
    module: string,
    resource: any,
    token: TokenData
  ): Promise<boolean> {
    if (token.role === 'master' || token.role === 'administrator') return true;
    if (token.role !== 'teacher' && token.role !== 'student') return false;
    const identity = await this.identity(token);
    if (module === 'schedule') {
      if (token.role === 'student') return resource.student === identity;
      const lessons = await Promise.all(
        resource.lessonsList.map((id: string) => this.find('lesson', token, id))
      );
      return lessons.some(lesson => lesson.teacher === identity);
    }
    const lesson = await this.lesson(module, resource, token);
    if (token.role === 'teacher') return lesson.teacher === identity;
    if (!lesson.studentsList.includes(identity)) return false;
    return module !== 'note' || resource.student === identity;
  }

  async authorize(
    module: ModulesName,
    action: FunctionCalled,
    input: any,
    token: TokenData
  ): Promise<void> {
    if (profileModules.has(module)) {
      if (token.role === 'master' || token.role === 'administrator') return;
      if (String(module) !== String(token.role) || !['find', 'update'].includes(action))
        throw new AcessDeniedError('Perfil fora da identidade autorizada.');
      const profile = await this.find(module, token, input.id);
      const user = await this.users.findByEmail(token.email);
      if (!user || profile.userId !== user.id.value) return this.notFound();
      if (input.email !== undefined && input.email !== token.email)
        throw new AcessDeniedError('Identidade não pode ser substituída.');
      return;
    }
    if (module === 'subject' || module === 'curriculum') {
      // D-034: historical reads/removal resolve inactive records; only new edges require activity.
      const resolve = async (target: string, id: string) => {
        const gateway = this.resources.get(target);
        if (!gateway) throw new Error('Resource gateway not configured');
        const record = await gateway.find(token.masterId, id);
        return record ?? this.notFound();
      };
      const current = input.id ? await resolve(module, input.id) : null;
      for (const field of ['subjectsList', 'newSubjectsList', 'subjectsListToRemove']) {
        if (Array.isArray(input[field])) {
          for (const id of input[field]) {
            const subject = await resolve('subject', id);
            if (
              action !== 'remove' &&
              (subject.state !== 'active' || (current && current.state !== 'active'))
            )
              throw new AppError(
                ErrorKindEnum.VALIDATION,
                'INACTIVE_REFERENCE',
                'Nova associação exige registros ativos.'
              );
          }
        }
      }
      return;
    }
    if (!scopedModules.has(module) || action === 'findAll') return;
    const current = input.id
      ? ['lesson', 'schedule'].includes(module) &&
        ['master', 'administrator'].includes(token.role)
        ? (await this.resources.get(module)?.find(token.masterId, input.id)) ??
          this.notFound()
        : await this.find(module, token, input.id)
      : null;
    if (current && !(await this.permitted(module, current, token)))
      return this.notFound();
    if (token.role === 'student' && action !== 'find')
      throw new AcessDeniedError('Ação não permitida.');
    // Validate every relationship supplied, including retargeting during an update.
    const refs: Record<string, string> = {
      lesson: 'lesson',
      evaluation: 'evaluation',
      student: 'student',
      teacher: 'teacher',
      subject: 'subject',
      curriculum: 'curriculum',
    };
    for (const [field, target] of Object.entries(refs))
      if (input[field] !== undefined) await this.find(target, token, input[field]);
    for (const field of [
      'studentsList',
      'newStudentsList',
      'studentsListToRemove',
      'studentsPresent',
      'newStudentsPresent',
      'studentsToRemove',
    ]) {
      if (Array.isArray(input[field]))
        for (const id of input[field]) await this.find('student', token, id);
    }
    for (const field of ['lessonsList', 'newLessonsList', 'lessonsListToRemove']) {
      if (Array.isArray(input[field]))
        for (const id of input[field]) {
          const lesson = await this.find('lesson', token, id);
          if (token.role === 'teacher' && lesson.teacher !== (await this.identity(token)))
            return this.notFound();
        }
    }
    if (module === 'schedule' && ['create', 'update', 'add'].includes(action)) {
      const curriculum = await this.find(
        'curriculum',
        token,
        input.curriculum ?? current?.curriculum
      );
      const lessonIds = [
        ...new Set<string>([
          ...(input.lessonsList ?? current?.lessonsList ?? []),
          ...(input.newLessonsList ?? []),
        ]),
      ];
      for (const id of lessonIds) {
        const lesson = await this.find('lesson', token, id);
        await this.find('subject', token, lesson.subject);
        if (!curriculum.subjectList.includes(lesson.subject))
          throw new AppError(
            ErrorKindEnum.VALIDATION,
            'CURRICULUM_MISMATCH',
            'A disciplina da aula deve pertencer ao currículo da grade.'
          );
      }
    }
    if (token.role === 'teacher') {
      // Avoid mutating an entity while evaluating proposed relations.
      const proposed = {
        lesson: input.lesson ?? current?.lesson,
        evaluation: input.evaluation ?? current?.evaluation,
        teacher: input.teacher ?? current?.teacher,
        student: input.student ?? current?.student,
        studentsList: input.studentsList ?? current?.studentsList,
        lessonsList: input.lessonsList ?? current?.lessonsList,
      };
      if (!(await this.permitted(module, proposed, token))) return this.notFound();
      if (input.teacher !== undefined && input.teacher !== (await this.identity(token)))
        throw new AcessDeniedError('Professor fora da atuação.');
    }
    if (
      ['evaluation', 'attendance'].includes(module) &&
      (input.lesson !== undefined || input.studentsPresent || input.newStudentsList)
    ) {
      const lesson = await this.find('lesson', token, input.lesson ?? current?.lesson);
      for (const id of [
        ...(input.studentsPresent ?? []),
        ...(input.newStudentsList ?? []),
      ])
        if (!lesson.studentsList.includes(id)) return this.notFound();
    }
    if (module === 'evaluation' && action !== 'find' && action !== 'delete') {
      const finalLesson = await this.find(
        'lesson',
        token,
        input.lesson ?? current?.lesson
      );
      if ((input.teacher ?? current?.teacher) !== finalLesson.teacher)
        throw new AppError(
          ErrorKindEnum.VALIDATION,
          'TEACHER_LESSON_MISMATCH',
          'O professor deve ser o responsável pela aula.'
        );
    }
    if (module === 'evaluation' && current && input.value !== undefined) {
      const notes =
        (await this.resources
          .get('note')
          ?.findAll?.(token.masterId, Number.MAX_SAFE_INTEGER, 0)) ?? [];
      if (
        notes.some(
          n => n.isActive && n.evaluation === current.id.value && n.note > input.value
        )
      )
        throw new AppError(
          ErrorKindEnum.VALIDATION,
          'INVALID_SCORE',
          'O máximo preserva os limites das notas existentes.'
        );
    }
    if (module === 'attendance') {
      if (current && input.lesson !== undefined && input.lesson !== current.lesson)
        throw new AppError(
          ErrorKindEnum.VALIDATION,
          'IMMUTABLE_LESSON',
          'A ocorrência preserva a aula.'
        );
      const lesson = await this.find('lesson', token, input.lesson ?? current?.lesson);
      const requested = [
        ...(input.studentsPresent ?? []),
        ...(input.newStudentsPresent ?? []),
        ...(input.studentsToRemove ?? []),
      ];
      for (const id of requested) {
        await this.find('student', token, id);
        if (!lesson.studentsList.includes(id)) return this.notFound();
      }
      // Legacy temporal fields also obey D-039; entries and reads preserve historical meetings.
      if (
        input.date !== undefined ||
        input.day !== undefined ||
        input.hour !== undefined
      ) {
        const date = input.date ?? current?.date;
        const day = input.day ?? current?.day;
        const hour = input.hour ?? current?.hour;
        const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
        const full = [
          'sunday',
          'monday',
          'tuesday',
          'wednesday',
          'thursday',
          'friday',
          'saturday',
        ];
        if (
          Object.prototype.toString.call(date) !== '[object Date]' ||
          !Number.isFinite(date.getTime()) ||
          days[date.getUTCDay()] !== day ||
          !lesson.meetings.some(
            (m: { weekday: string; startTime: string }) =>
              m.weekday === full[days.indexOf(day)] && m.startTime === hour
          )
        )
          throw new AppError(
            ErrorKindEnum.VALIDATION,
            'INVALID_MEETING',
            'Data e encontro incompatíveis.'
          );
      }
    }
    if (module === 'note') {
      const evaluation = await this.find(
        'evaluation',
        token,
        input.evaluation ?? current?.evaluation
      );
      const lesson = await this.find('lesson', token, evaluation.lesson);
      if (!lesson.studentsList.includes(input.student ?? current?.student))
        return this.notFound();
      if (!['find', 'delete'].includes(action)) {
        const score = input.note ?? input.score ?? current?.note;
        if (
          typeof score !== 'number' ||
          !Number.isFinite(score) ||
          score < 0 ||
          score > evaluation.value
        )
          throw new AppError(
            ErrorKindEnum.VALIDATION,
            'INVALID_SCORE',
            'Nota fora dos limites da avaliação.'
          );
      }
    }
  }

  async filter(module: ModulesName, resources: any[], token: TokenData): Promise<any[]> {
    if (module === 'subject' || module === 'curriculum') return resources;
    const result = [];
    for (const resource of resources) {
      try {
        if (
          resource.isActive !== false &&
          !resource.isPending &&
          (await this.permitted(module, resource, token))
        )
          result.push(resource);
      } catch (error) {
        if (!(error instanceof AppError) || error.kind !== ErrorKindEnum.NOT_FOUND)
          throw error;
      }
    }
    return result;
  }
  async output(module: ModulesName, value: any, token: TokenData): Promise<any> {
    if (
      !scopedModules.has(module) ||
      !value ||
      !['teacher', 'student'].includes(token.role)
    )
      return value;
    if (Array.isArray(value))
      return Promise.all(value.map(item => this.output(module, item, token)));
    const result = { ...value };
    const identity = await this.identity(token);
    if (token.role === 'student') {
      if (Array.isArray(result.studentsList))
        result.studentsList = result.studentsList.filter((id: string) => id === identity);
      if (Array.isArray(result.studentsPresent))
        result.studentsPresent = result.studentsPresent.filter(
          (id: string) => id === identity
        );
    }
    if (
      module === 'schedule' &&
      token.role === 'teacher' &&
      Array.isArray(result.lessonsList)
    ) {
      const allowed = [];
      for (const id of result.lessonsList)
        if ((await this.find('lesson', token, id)).teacher === identity) allowed.push(id);
      result.lessonsList = allowed;
    }
    return result;
  }
}
