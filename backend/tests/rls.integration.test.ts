import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPrisma, withUserRlsContext, disconnectPrisma } from '../src/db/prisma';

const hasLiveDb = Boolean(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);

describe.skipIf(!hasLiveDb)('PostgreSQL RLS & withUserRlsContext() Integration', () => {
  const user1Id = '11111111-1111-4111-8111-111111111111';
  const user2Id = '22222222-2222-4222-8222-222222222222';
  const proj1Id = 'aaaa1111-1111-4111-8111-111111111111';
  const proj2Id = 'bbbb2222-2222-4222-8222-222222222222';
  const bcryptHash = '$2b$12$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234';

  beforeAll(async () => {
    const prisma = getPrisma();

    // Seed two users via public_auth context (registration flow)
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.auth_context', 'public_auth', true)`;
      await tx.$executeRaw`
        INSERT INTO public.users (id, name, email, password_hash)
        VALUES
          (${user1Id}::uuid, 'RLS User 1', 'rls1@example.test', ${bcryptHash}),
          (${user2Id}::uuid, 'RLS User 2', 'rls2@example.test', ${bcryptHash})
      `;
    });

    await withUserRlsContext(user1Id, async (tx) => {
      await tx.project.create({
        data: { id: proj1Id, ownerId: user1Id, name: 'User 1 Project' },
      });
    });

    await withUserRlsContext(user2Id, async (tx) => {
      await tx.project.create({
        data: { id: proj2Id, ownerId: user2Id, name: 'User 2 Project' },
      });
    });
  });

  afterAll(async () => {
    await disconnectPrisma();
  });

  it('isolates projects per user via SET LOCAL app.current_user_id', async () => {
    const u1Projects = await withUserRlsContext(user1Id, (tx) => tx.project.findMany());
    expect(u1Projects.map((p) => p.id)).toEqual([proj1Id]);

    const u2Projects = await withUserRlsContext(user2Id, (tx) => tx.project.findMany());
    expect(u2Projects.map((p) => p.id)).toEqual([proj2Id]);

    // User 1 cannot update User 2's project
    const updated = await withUserRlsContext(user1Id, (tx) =>
      tx.project.updateMany({
        where: { id: proj2Id },
        data: { name: 'Tampered' },
      }),
    );
    expect(updated.count).toBe(0);
  });

  it('clears RLS context after transaction completes (unauthenticated sees 0 rows)', async () => {
    const prisma = getPrisma();
    const unauthProjects = await prisma.project.findMany();
    expect(unauthProjects).toHaveLength(0);
  });

  it('public_auth context cannot read projects/api_specs or update projects', async () => {
    const prisma = getPrisma();
    const res = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.auth_context', 'public_auth', true)`;
      const projects = await tx.project.findMany();
      const specs = await tx.apiSpec.findMany();
      const updated = await tx.project.updateMany({
        where: { id: proj1Id },
        data: { name: 'PublicAuthTampered' },
      });
      return { projects, specs, updatedCount: updated.count };
    });

    expect(res.projects).toHaveLength(0);
    expect(res.specs).toHaveLength(0);
    expect(res.updatedCount).toBe(0);
  });
});
