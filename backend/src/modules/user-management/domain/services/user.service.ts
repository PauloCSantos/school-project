import Id from '@/modules/@shared/domain/value-object/id.value-object';
import { InternalError } from '@/modules/@shared/application/errors/internal.error';
import UserGateway from '../../application/gateway/user.gateway';
import { UserBase, UserBaseProps } from '../entity/user.entity';
import { ValidationError } from '@/modules/@shared/application/errors/validation.error';

export interface UserServiceInterface {
  findBaseUsers<T extends { userId: string }>(
    entities: ReadonlyArray<T>
  ): Promise<ReadonlyArray<{ entity: T; user: UserBase }>>;
  findBaseUser(userId: string): Promise<UserBase | null>;
  findBaseUserByEmail(email: string): Promise<UserBase>;
  update(user: UserBase): Promise<UserBase>;
  getOrCreateUser(email: string, creationMode: 'partial'): Promise<UserBase>;
  getOrCreateUser(
    email: string,
    creationMode: 'full',
    user: UserBaseProps
  ): Promise<UserBase>;
}

export class UserService implements UserServiceInterface {
  constructor(private readonly usersGateway: UserGateway) {}

  async findBaseUsers<T extends { userId: string }>(
    entities: ReadonlyArray<T>
  ): Promise<ReadonlyArray<{ entity: T; user: UserBase }>> {
    if (entities.length === 0) return [];
    const uniqueIds = Array.from(new Set(entities.map(e => e.userId)));
    const users = await this.usersGateway.findManyByIds(uniqueIds);
    const userById = new Map(users.map(u => [u.id.value, u]));

    const out: Array<{ entity: T; user: UserBase }> = [];

    entities.forEach(entity => {
      const user = userById.get(entity.userId);
      if (user) {
        out.push({ entity, user });
      }
    });

    return out;
  }

  async findBaseUser(userId: string): Promise<UserBase | null> {
    const user = await this.usersGateway.find(userId);
    return user;
  }

  async getOrCreateUser(
    email: string,
    creationMode: 'full' | 'partial',
    userProps?: UserBaseProps
  ): Promise<UserBase> {
    const user = await this.usersGateway.findByEmail(email);

    if (creationMode === 'partial') {
      if (!user) {
        throw new ValidationError(
          'A user must already be created for partial creation mode'
        );
      }
      return user;
    }

    if (user) return user;

    if (!userProps) {
      throw new ValidationError(
        'UserBaseProps is required when creating a new user in full mode'
      );
    }

    const reserved = this.usersGateway.reservedId?.(email);
    const newUser = new UserBase({
      ...userProps,
      ...(reserved ? { id: new Id(reserved) } : {}),
    });
    await this.usersGateway.create(newUser);
    return newUser;
  }

  async update(user: UserBase): Promise<UserBase> {
    await this.usersGateway.update(user);
    return user;
  }

  async findBaseUserByEmail(email: string): Promise<UserBase> {
    const user = await this.usersGateway.findByEmail(email);
    if (!user) throw new InternalError('User not found');

    return user;
  }
}
