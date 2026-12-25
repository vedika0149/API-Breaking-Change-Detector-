import type { PrismaTx } from '../db/prisma';

export interface UserWithRoles {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  emailVerifiedAt: Date | null;
  isActive: boolean;
  deletedAt: Date | null;
  createdAt: Date;
  roles: string[];
}

export async function findActiveUserByEmail(
  tx: PrismaTx,
  email: string,
): Promise<UserWithRoles | null> {
  const user = await tx.user.findFirst({
    where: {
      email: { equals: email, mode: 'insensitive' },
      deletedAt: null,
    },
    include: {
      userRoles: {
        include: { role: true },
      },
    },
  });

  if (!user) return null;

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    passwordHash: user.passwordHash,
    emailVerifiedAt: user.emailVerifiedAt,
    isActive: user.isActive,
    deletedAt: user.deletedAt,
    createdAt: user.createdAt,
    roles: user.userRoles.map((ur) => ur.role.name),
  };
}

export async function findUserByIdWithRoles(
  tx: PrismaTx,
  userId: string,
): Promise<UserWithRoles | null> {
  const user = await tx.user.findFirst({
    where: { id: userId, deletedAt: null },
    include: {
      userRoles: {
        include: { role: true },
      },
    },
  });

  if (!user) return null;

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    passwordHash: user.passwordHash,
    emailVerifiedAt: user.emailVerifiedAt,
    isActive: user.isActive,
    deletedAt: user.deletedAt,
    createdAt: user.createdAt,
    roles: user.userRoles.map((ur) => ur.role.name),
  };
}

export async function createUserWithDefaultRole(
  tx: PrismaTx,
  input: { name: string; email: string; passwordHash: string },
): Promise<{ id: string; name: string; email: string; roles: string[] }> {
  const defaultRole = await tx.role.findUnique({ where: { name: 'user' } });
  if (!defaultRole) {
    throw new Error('Default "user" role is missing from roles table');
  }

  const user = await tx.user.create({
    data: {
      name: input.name,
      email: input.email.toLowerCase(),
      passwordHash: input.passwordHash,
    },
  });

  await tx.userRole.create({
    data: {
      userId: user.id,
      roleId: defaultRole.id,
    },
  });

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    roles: [defaultRole.name],
  };
}

export async function markUserEmailVerified(tx: PrismaTx, userId: string): Promise<void> {
  await tx.user.update({
    where: { id: userId },
    data: { emailVerifiedAt: new Date() },
  });
}

export async function updateUserPasswordHash(
  tx: PrismaTx,
  userId: string,
  passwordHash: string,
): Promise<void> {
  await tx.user.update({
    where: { id: userId },
    data: { passwordHash },
  });
}
