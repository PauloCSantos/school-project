import bcrypt from 'bcrypt';
import { randomBytes, scrypt, timingSafeEqual } from 'crypto';
import { AuthUserServiceInterface } from '../../domain/service/interface/user-entity-service.interface';

const scryptPrefix = 'scrypt-v1:';
const keyLength = 32;

function deriveLongPassword(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      keyLength,
      { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, key) => {
        if (error) reject(error);
        else resolve(key);
      }
    );
  });
}

/**
 * Service responsible for user authentication,
 * including password hash generation and comparison.
 */
export class AuthUserService implements AuthUserServiceInterface {
  /**
   * Number of salt rounds used by bcrypt.
   * Higher values increase security but also processing time.
   */
  private readonly saltRounds: number = 10;

  /**
   * Hashes a password without allowing bcrypt to truncate its UTF-8 bytes.
   *
   * @param password - The plain-text password to be hashed.
   * @returns A Promise that resolves to the hashed password.
   */
  async generateHash(password: string): Promise<string> {
    if (Buffer.byteLength(password) >= 72) {
      const salt = randomBytes(16);
      const key = await deriveLongPassword(password, salt);
      return scryptPrefix + salt.toString('base64url') + ':' + key.toString('base64url');
    }
    const salt = await bcrypt.genSalt(this.saltRounds);
    return await bcrypt.hash(password, salt);
  }

  /**
   * Compares a plain-text password with a hashed password to check if they match.
   *
   * @param password - The plain-text password provided by the user.
   * @param hash - The stored hash to compare against.
   * @returns A Promise that resolves to `true` if the password matches the hash, or `false` otherwise.
   */
  async comparePassword(password: string, hash: string): Promise<boolean> {
    if (!hash.startsWith(scryptPrefix)) return bcrypt.compare(password, hash);
    const [salt, key] = hash
      .slice(scryptPrefix.length)
      .split(':')
      .map(value => Buffer.from(value, 'base64url'));
    if (salt?.length !== 16 || key?.length !== keyLength) return false;
    return timingSafeEqual(await deriveLongPassword(password, salt), key);
  }
}
