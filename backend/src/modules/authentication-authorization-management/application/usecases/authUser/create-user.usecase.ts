import type { RegistrationOperation } from '../../public';
import {
  CreateAuthUserInputDto,
  CreateAuthUserOutputDto,
} from '../../dto/user-usecase.dto';
import { TokenData } from '@/modules/@shared/type/sharedTypes';

/** Compatibility entry used by the existing HTTP/controller/facade adapters. */
export default class CreateAuthUser implements RegistrationOperation {
  constructor(private readonly registration: RegistrationOperation) {}
  execute(
    input: CreateAuthUserInputDto,
    token?: TokenData
  ): Promise<CreateAuthUserOutputDto> {
    return this.registration.execute(input, token);
  }
}
