import bcrypt from 'bcrypt';
import { BadRequestError } from '../../lib/errors';
import { COMMON_PASSWORDS } from './commonPasswords';

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_BCRYPT_BYTES = 72;

// Valid bcrypt cost-12 hash used for constant-time dummy compare on unknown emails
const DUMMY_PASSWORD_HASH =
  '$2b$12$C6UzMDM.H6dfI/f/IKxGhu5M8r4R4nN0R1uT2l6wX9yZ0a1b2c3d4';

export function validatePasswordStrength(password: string, email?: string): void {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new BadRequestError(
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters long`,
      'WEAK_PASSWORD',
    );
  }

  if (Buffer.byteLength(password, 'utf8') > MAX_BCRYPT_BYTES) {
    throw new BadRequestError(
      `Password must not exceed ${MAX_BCRYPT_BYTES} bytes`,
      'PASSWORD_TOO_LONG',
    );
  }

  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) {
    throw new BadRequestError(
      'Password is too common; please choose a stronger password',
      'COMMON_PASSWORD',
    );
  }

  if (email) {
    const localPart = email.split('@')[0]?.toLowerCase() ?? '';
    if (localPart.length >= 3 && lower.includes(localPart)) {
      throw new BadRequestError(
        'Password must not contain your email username',
        'PASSWORD_CONTAINS_EMAIL',
      );
    }
  }
}

export async function hashPassword(password: string, cost: number): Promise<string> {
  if (cost < 12) {
    throw new Error('bcrypt cost factor must be >= 12');
  }
  return bcrypt.hash(password, cost);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  if (Buffer.byteLength(password, 'utf8') > MAX_BCRYPT_BYTES) {
    return false;
  }
  return bcrypt.compare(password, hash);
}

export async function verifyDummyPassword(password: string): Promise<void> {
  await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
}
