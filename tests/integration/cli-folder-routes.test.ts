// ABOUTME: Integration coverage for the bearer-authenticated CLI folder APIs.
// ABOUTME: Pins auth, mkdir -p creation, sorted listing, moves, visibility refusals, and JSON errors.
import { createHash, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/db';
import { cliTokens, drops, folders, sessions, users } from '@/db/schema';
import { config } from '@/config';
import { signCookie } from '@/lib/cookies';
import { APP_SESSION_COOKIE } from '@/middleware/auth';
import { onAppHost } from '@/middleware/host';
import { registerCsrf } from '@/middleware/csrf';
import { registerRateLimit } from '@/middleware/rateLimit';
import { cliFolderRoutes } from '@/routes/cli/folders';
import { buildServer } from '@/server';
import { addViewer } from '@/services/dropViewers';
import { createDropAndVersion } from '@/services/drops';
import { createFolder, ensureFolderPath } from '@/services/folders';
import { setViewMode, type ViewMode } from '@/services/permissions';
import { createSession } from '@/services/sessions';

let appInstance: Awaited<ReturnType<typeof buildServer>>;
let ownerId: string;
let rawToken: string;

beforeAll(async () => {
  appInstance = await buildServer();
  await appInstance.register(onAppHost(async (server) => {
    await registerRateLimit(server);
    await registerCsrf(server);
    await server.register(cliFolderRoutes);
  }));
});

afterAll(async () => { await appInstance.close(); });

beforeEach(async () => {
  await db.delete(cliTokens);
  await db.delete(drops);
  await db.delete(folders);
  await db.delete(sessions);
  await db.delete(users);
  const [owner] = await db.insert(users).values({
    email: `${randomUUID()}@example.com`,
    username: 'alice',
  }).returning();
  ownerId = owner!.id;
  rawToken = `drops_cli_${randomUUID().replaceAll('-', '')}`;
  await db.insert(cliTokens).values({
    userId: ownerId,
    tokenHash: createHash('sha256').update(rawToken).digest('hex'),
    label: 'Test token',
  });
});

function request(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, headers: Record<string, string> = {}) {
  return appInstance.inject({
    method,
    url,
    headers: { host: 'drops.localtest.me', authorization: `Bearer ${rawToken}`, ...headers },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

async function insertBob() {
  const [bob] = await db.insert(users).values({
    email: `${randomUUID()}@elsewhere.test`, username: 'bob',
  }).returning();
  return bob!;
}

async function dropFor(ownerUserId: string, name: string, viewMode: ViewMode = 'authed') {
  const created = await createDropAndVersion(ownerUserId, name, {
    r2Prefix: `drops/${randomUUID()}/`, byteSize: 1, fileCount: 1,
  });
  await setViewMode(created.dropId, viewMode);
  return created.dropId;
}

async function folderIdOf(dropId: string) {
  const [row] = await db.select({ folderId: drops.folderId }).from(drops).where(eq(drops.id, dropId));
  return row!.folderId;
}

describe('GET /api/v1/folders', () => {
  it('requires a bearer token', async () => {
    const response = await appInstance.inject({
      method: 'GET', url: '/api/v1/folders', headers: { host: 'drops.localtest.me' },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: { code: 'not_authenticated' } });
  });

  it('lists every folder by full path, including empty folders, sorted', async () => {
    const clients = await createFolder(ownerId, 'Clients');
    await createFolder(ownerId, 'Northwind', clients.id);
    const bob = await insertBob();
    await createFolder(bob.id, 'archive');

    const response = await request('GET', '/api/v1/folders');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      instance: config.APP_ORIGIN,
      folders: [{ path: 'archive' }, { path: 'Clients' }, { path: 'Clients/Northwind' }],
    });
  });

  it('returns an empty list when there are no folders', async () => {
    const response = await request('GET', '/api/v1/folders');
    expect(response.json()).toEqual({ instance: config.APP_ORIGIN, folders: [] });
  });

  it('returns 404 on non-app hosts', async () => {
    const response = await request('GET', '/api/v1/folders', undefined, { host: 'content.localtest.me' });
    expect(response.statusCode).toBe(404);
  });
});

describe('POST /api/v1/folders', () => {
  it('creates missing folders along the path and reports the creation', async () => {
    const response = await request('POST', '/api/v1/folders', { path: 'Clients/Northwind' });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ instance: config.APP_ORIGIN, path: 'Clients/Northwind', created: true });
    const rows = await db.select().from(folders);
    expect(rows.map((r) => r.name).sort()).toEqual(['Clients', 'Northwind']);
    expect(rows.every((r) => r.createdBy === ownerId)).toBe(true);
  });

  it('succeeds without change when the folder already exists', async () => {
    await ensureFolderPath(ownerId, 'Clients/Northwind');
    const response = await request('POST', '/api/v1/folders', { path: ' Clients / Northwind ' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ instance: config.APP_ORIGIN, path: 'Clients/Northwind', created: false });
    expect(await db.select().from(folders)).toHaveLength(2);
  });

  it('rejects invalid paths, including the top level, without creating anything', async () => {
    for (const path of ['/', '', 'a//b', '/Clients', 'Clients/', 'a\\b', 'x'.repeat(65)]) {
      const response = await request('POST', '/api/v1/folders', { path });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        error: { code: 'invalid_folder_path', message: expect.any(String), details: null },
      });
    }
    expect(await db.select().from(folders)).toHaveLength(0);
  });

  it('rejects a body without a string path', async () => {
    for (const payload of [{}, { path: 7 }, ['Clients']]) {
      const response = await request('POST', '/api/v1/folders', payload);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'invalid_request', details: null } });
    }
    const malformed = await request('POST', '/api/v1/folders', '{"path":', { 'content-type': 'application/json' });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toMatchObject({ error: { code: 'invalid_request' } });
  });

  it('is CSRF-exempt but bearer-only', async () => {
    const sid = await createSession(ownerId);
    const response = await appInstance.inject({
      method: 'POST',
      url: '/api/v1/folders',
      headers: {
        host: 'drops.localtest.me',
        cookie: `${APP_SESSION_COOKIE}=${signCookie(sid, config.SESSION_SECRET)}`,
      },
      payload: { path: 'Clients' },
    });
    expect(response.statusCode).toBe(401);
    expect(await db.select().from(folders)).toHaveLength(0);
  });
});

describe('PUT /api/v1/drops/:name/folder', () => {
  it('moves the caller\'s own drop into a nested folder and back to the top level', async () => {
    const dropId = await dropFor(ownerId, 'site');
    const folder = await ensureFolderPath(ownerId, 'Clients/Northwind');

    const moved = await request('PUT', '/api/v1/drops/site/folder', { path: 'Clients/Northwind' });
    expect(moved.statusCode).toBe(200);
    expect(moved.json()).toEqual({
      instance: config.APP_ORIGIN, owner: 'alice', name: 'site', folder: 'Clients/Northwind',
    });
    expect(await folderIdOf(dropId)).toBe(folder.id);

    const top = await request('PUT', '/api/v1/drops/site/folder', { path: '/' });
    expect(top.statusCode).toBe(200);
    expect(top.json()).toMatchObject({ folder: null });
    expect(await folderIdOf(dropId)).toBeNull();
  });

  it('moves another owner\'s drop that the caller can view by owner', async () => {
    const bob = await insertBob();
    const dropId = await dropFor(bob.id, 'shared', 'authed');
    const folder = await createFolder(ownerId, 'Reports');

    const response = await request('PUT', '/api/v1/drops/shared/folder', { path: 'Reports', owner: 'bob' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ instance: config.APP_ORIGIN, owner: 'bob', name: 'shared', folder: 'Reports' });
    expect(await folderIdOf(dropId)).toBe(folder.id);
  });

  it('moves another owner\'s emails drop that lists the caller', async () => {
    const bob = await insertBob();
    const dropId = await dropFor(bob.id, 'listed', 'emails');
    const [alice] = await db.select().from(users).where(eq(users.id, ownerId));
    await addViewer(dropId, alice!.email);
    await createFolder(ownerId, 'Reports');

    const response = await request('PUT', '/api/v1/drops/listed/folder', { path: 'Reports', owner: 'bob' });
    expect(response.statusCode).toBe(200);
  });

  it('refuses another owner\'s drop the caller cannot view with the same 404 as a missing drop', async () => {
    const bob = await insertBob();
    const dropId = await dropFor(bob.id, 'secret', 'emails');
    await createFolder(ownerId, 'Reports');

    const hidden = await request('PUT', '/api/v1/drops/secret/folder', { path: 'Reports', owner: 'bob' });
    const missing = await request('PUT', '/api/v1/drops/nothing/folder', { path: 'Reports', owner: 'bob' });
    const noOwner = await request('PUT', '/api/v1/drops/secret/folder', { path: 'Reports', owner: 'nobody' });
    for (const response of [hidden, missing, noOwner]) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({
        error: { code: 'drop_not_found', message: 'No drop with that name is visible to you', details: null },
      });
    }
    expect(await folderIdOf(dropId)).toBeNull();
  });

  it('treats a bare name as the caller\'s own drop, not another owner\'s', async () => {
    const bob = await insertBob();
    const dropId = await dropFor(bob.id, 'shared', 'public');
    await createFolder(ownerId, 'Reports');

    const response = await request('PUT', '/api/v1/drops/shared/folder', { path: 'Reports' });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'drop_not_found' } });
    expect(await folderIdOf(dropId)).toBeNull();
  });

  it('refuses a missing folder and leaves the drop where it is', async () => {
    const dropId = await dropFor(ownerId, 'site');
    const clients = await createFolder(ownerId, 'Clients');
    await db.update(drops).set({ folderId: clients.id }).where(eq(drops.id, dropId));

    const response = await request('PUT', '/api/v1/drops/site/folder', { path: 'Clients/Missing' });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({
      error: { code: 'folder_not_found', message: 'No folder exists at that path', details: null },
    });
    expect(await folderIdOf(dropId)).toBe(clients.id);
  });

  it('rejects invalid paths, names, and bodies', async () => {
    await dropFor(ownerId, 'site');
    const invalidPath = await request('PUT', '/api/v1/drops/site/folder', { path: 'a//b' });
    expect(invalidPath.statusCode).toBe(400);
    expect(invalidPath.json()).toMatchObject({ error: { code: 'invalid_folder_path' } });

    const invalidName = await request('PUT', '/api/v1/drops/BAD_NAME/folder', { path: '/' });
    expect(invalidName.statusCode).toBe(400);
    expect(invalidName.json()).toMatchObject({ error: { code: 'invalid_name' } });

    const invalidOwner = await request('PUT', '/api/v1/drops/site/folder', { path: '/', owner: 'Not Valid' });
    expect(invalidOwner.statusCode).toBe(400);
    expect(invalidOwner.json()).toMatchObject({ error: { code: 'invalid_name' } });

    for (const payload of [{}, { path: '/', owner: 3 }]) {
      const response = await request('PUT', '/api/v1/drops/site/folder', payload);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'invalid_request' } });
    }
  });

  it('requires a bearer token', async () => {
    const response = await appInstance.inject({
      method: 'PUT',
      url: '/api/v1/drops/site/folder',
      headers: { host: 'drops.localtest.me' },
      payload: { path: '/' },
    });
    expect(response.statusCode).toBe(401);
  });
});
