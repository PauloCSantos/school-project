import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import CreateAttendance from '@/modules/evaluation-note-attendance-management/application/usecases/attendance/create.usecase';
import AttendanceGateway from '@/modules/evaluation-note-attendance-management/application/gateway/attendance.gateway';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';

describe('CreateAttendance usecase unit test', () => {
  let input: import('../../../application/dto/attendance-usecase.dto').CreateAttendanceInputDto;
  let repository: jest.Mocked<AttendanceGateway>;
  let policieService: jest.Mocked<PoliciesServiceInterface>;
  let token: TokenData;
  let usecase: CreateAttendance;

  const MockRepository = (): jest.Mocked<AttendanceGateway> => {
    return {
      find: jest.fn(),
      findAll: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      addStudent: jest.fn(),
      removeStudent: jest.fn(),
    };
  };

  const MockPolicyService = (): jest.Mocked<PoliciesServiceInterface> =>
    ({
      verifyPolicies: jest.fn(),
    }) as jest.Mocked<PoliciesServiceInterface>;

  beforeEach(() => {
    input = {
      date: new Date(),
      day: 'fri' as DayOfWeek,
      hour: '06:50' as Hour,
      lesson: new Id().value,
      studentsPresent: [new Id().value],
    };
    repository = MockRepository();
    policieService = MockPolicyService();
    token = {
      email: 'caller@domain.com',
      role: RoleUsersEnum.MASTER,
      masterId: new Id().value,
    };
    usecase = new CreateAttendance(repository, policieService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should create an attendance and return its id', async () => {
    repository.create.mockResolvedValueOnce(new Id().value);

    const result = await usecase.execute(input, token);

    expect(repository.create).toHaveBeenCalledTimes(1);
    expect(result).toBeDefined();
    expect(typeof result.id).toBe('string');
  });

  it('should pass the correct entity to repository.create', async () => {
    repository.create.mockResolvedValueOnce(new Id().value);

    await usecase.execute(input, token);

    expect(repository.create).toHaveBeenCalledWith(
      token.masterId,
      expect.objectContaining({
        date: input.date,
        day: input.day,
        hour: input.hour,
        lesson: input.lesson,
        studentsPresent: input.studentsPresent,
      })
    );
  });

  it('should return the result from repository.create', async () => {
    const expectedId = 'some-id';
    repository.find.mockResolvedValueOnce(null);
    repository.create.mockResolvedValueOnce(expectedId);

    const result = await usecase.execute(input, token);

    expect(result.id).toEqual(expectedId);
  });
});
