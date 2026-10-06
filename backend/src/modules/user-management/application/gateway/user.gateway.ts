import { UserBase } from '../../domain/entity/user.entity';

export default interface UserGateway {
  reservedId?(email: string): string | undefined;
  find(id: string): Promise<UserBase | null>;
  findByEmail(email: string): Promise<UserBase | null>;
  findManyByIds(ids: ReadonlyArray<string>): Promise<UserBase[]>;
  create(user: UserBase): Promise<string>;
  update(user: UserBase): Promise<UserBase>;
  delete(id: string): Promise<string>;
}
