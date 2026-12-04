// ABOUTME: Integration tests for slash-path folder operations against real Postgres.
// ABOUTME: Covers mkdir -p creation, concurrent creation, path resolution and full-path listing.
import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '@/db';
import { folders, users, drops, dropViewers } from '@/db/schema';
import { InvalidFolderPath } from '@/lib/folderName';
import {
  createFolder,
  ensureFolderPath,
  folderPathsById,
  FolderNotFound,
  listFolderPaths,
  resolveFolderPath,
} from '@/services/folders';

let userId: string;

beforeEach(async () => {
  await db.delete(dropViewers);
  await db.delete(drops);
  await db.delete(folders);
  await db.delete(users);
  const [u] = await db.insert(users).values({ email: 'a@x.test', username: 'alice' }).returning();
  userId = u!.id;
});

describe('ensureFolderPath', () => {
  it('creates every missing folder along the path', async () => {
    const result = await ensureFolderPath(userId, 'Clients/Northwind/2026');
    expect(result).toMatchObject({ path: 'Clients/Northwind/2026', created: true });
    const rows = await db.select().from(folders);
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.createdBy === userId)).toBe(true);
    expect(await resolveFolderPath('Clients/Northwind/2026')).toBe(result.id);
  });

  it('reuses existing parents and creates only what is missing', async () => {
    const clients = await createFolder(userId, 'Clients');
    const result = await ensureFolderPath(userId, 'Clients/Northwind');
    expect(result.created).toBe(true);
    const rows = await db.select().from(folders);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.name === 'Northwind')!.parentId).toBe(clients.id);
  });

  it('succeeds without change when the folder already exists', async () => {
    const first = await ensureFolderPath(userId, 'Clients/Northwind');
    const again = await ensureFolderPath(userId, 'Clients/Northwind');
    expect(again).toEqual({ id: first.id, path: 'Clients/Northwind', created: false });
    expect(await db.select().from(folders)).toHaveLength(2);
  });

  it('returns the cleaned path', async () => {
    const result = await ensureFolderPath(userId, ' Clients / Northwind ');
    expect(result.path).toBe('Clients/Northwind');
  });

  it('rejects the top level and invalid paths without creating anything', async () => {
    await expect(ensureFolderPath(userId, '/')).rejects.toBeInstanceOf(InvalidFolderPath);
    await expect(ensureFolderPath(userId, 'a//b')).rejects.toBeInstanceOf(InvalidFolderPath);
    await expect(ensureFolderPath(userId, 'Clients/')).rejects.toBeInstanceOf(InvalidFolderPath);
    expect(await db.select().from(folders)).toHaveLength(0);
  });

  it('creates each folder once when the same path is requested concurrently', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => ensureFolderPath(userId, 'Clients/Northwind')));
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(await db.select().from(folders)).toHaveLength(2);
  });
});

describe('resolveFolderPath', () => {
  it('resolves / and the empty path to the top level', async () => {
    expect(await resolveFolderPath('/')).toBeNull();
    expect(await resolveFolderPath('')).toBeNull();
  });

  it('resolves a nested path to exactly one folder', async () => {
    const clients = await createFolder(userId, 'Clients');
    const nested = await createFolder(userId, 'Northwind', clients.id);
    await createFolder(userId, 'Northwind');
    expect(await resolveFolderPath('Clients/Northwind')).toBe(nested.id);
    expect(await resolveFolderPath('Clients')).toBe(clients.id);
  });

  it('throws FolderNotFound when any folder along the path is missing', async () => {
    await createFolder(userId, 'Clients');
    await expect(resolveFolderPath('Clients/Missing')).rejects.toBeInstanceOf(FolderNotFound);
    await expect(resolveFolderPath('Missing/Clients')).rejects.toBeInstanceOf(FolderNotFound);
  });

  it('matches names exactly, without changing case', async () => {
    await createFolder(userId, 'Clients');
    await expect(resolveFolderPath('clients')).rejects.toBeInstanceOf(FolderNotFound);
  });

  it('rejects invalid paths', async () => {
    await expect(resolveFolderPath('/Clients')).rejects.toBeInstanceOf(InvalidFolderPath);
  });
});

describe('folderPathsById and listFolderPaths', () => {
  it('gives each folder its full path, including empty folders, sorted', async () => {
    const clients = await createFolder(userId, 'Clients');
    const northwind = await createFolder(userId, 'Northwind', clients.id);
    const archive = await createFolder(userId, 'archive');
    await createFolder(userId, '2026', northwind.id);

    const paths = await folderPathsById();
    expect(paths.get(northwind.id)).toBe('Clients/Northwind');
    expect(paths.get(archive.id)).toBe('archive');
    expect(await listFolderPaths()).toEqual(['archive', 'Clients', 'Clients/Northwind', 'Clients/Northwind/2026']);
  });

  it('lists nothing when there are no folders', async () => {
    expect(await listFolderPaths()).toEqual([]);
  });
});
