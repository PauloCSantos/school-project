import UseCaseInterface from '@/modules/@shared/application/usecases/use-case.interface';
import {
  UpdateUserWorkerInputDto,
  UpdateUserWorkerOutputDto,
} from '../../../application/dto/worker-usecase.dto';
import UserWorkerGateway from '@/modules/user-management/application/gateway/worker.gateway';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  FunctionCalledEnum,
  ModulesNameEnum,
  RoleUsersEnum,
} from '@/modules/@shared/enums/enums';
import { UserServiceInterface } from '@/modules/user-management/application/services/user.service';
import { WorkerAssembler } from '../../assemblers/worker.assembler';
import { UserNotFoundError } from '../../errors/user-not-found.error';

export default class UpdateUserWorker
  implements UseCaseInterface<UpdateUserWorkerInputDto, UpdateUserWorkerOutputDto>
{
  private _userWorkerRepository: UserWorkerGateway;

  constructor(
    userWorkerRepository: UserWorkerGateway,
    private readonly policiesService: PoliciesServiceInterface,
    private readonly userService: UserServiceInterface
  ) {
    this._userWorkerRepository = userWorkerRepository;
  }
  async execute(
    { id, name, address, email, birthday, salary }: UpdateUserWorkerInputDto,
    token: TokenData
  ): Promise<UpdateUserWorkerOutputDto> {
    await this.policiesService.verifyPolicies(
      ModulesNameEnum.WORKER,
      FunctionCalledEnum.UPDATE,
      token
    );
    await this.policiesService.authorizeResource?.(
      ModulesNameEnum.WORKER,
      FunctionCalledEnum.UPDATE,
      { id, name, address, email, birthday, salary },
      token
    );

    const userWorker = await this._userWorkerRepository.find(token.masterId, id);
    if (!userWorker) throw new UserNotFoundError(RoleUsersEnum.WORKER, id);
    const baseUser = await this.userService.findBaseUser(userWorker.userId);

    name?.firstName !== undefined && (baseUser!.name.firstName = name.firstName);
    name?.middleName !== undefined && (baseUser!.name.middleName = name.middleName);
    name?.lastName !== undefined && (baseUser!.name.lastName = name.lastName);
    address?.street !== undefined && (baseUser!.address.street = address.street);
    address?.city !== undefined && (baseUser!.address.city = address.city);
    address?.zip !== undefined && (baseUser!.address.zip = address.zip);
    address?.number !== undefined && (baseUser!.address.number = address.number);
    address?.avenue !== undefined && (baseUser!.address.avenue = address.avenue);
    address?.state !== undefined && (baseUser!.address.state = address.state);
    email !== undefined && (baseUser!.email = email);
    birthday !== undefined && (baseUser!.birthday = new Date(birthday));
    salary?.currency !== undefined && (userWorker.salary.currency = salary.currency);
    salary?.salary !== undefined && (userWorker.salary.salary = salary.salary);

    if (userWorker.isPending) {
      userWorker.markVerified();
    }

    const baseUserUpdated = await this.userService.update(baseUser!);
    const result = await this._userWorkerRepository.update(token.masterId, userWorker);

    return WorkerAssembler.toObj(baseUserUpdated, result);
  }
}
