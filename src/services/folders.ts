// ABOUTME: Folder CRUD, tree and slash-path operations. Structural mutations take a transaction-scoped advisory lock.
// ABOUTME: resolveReparentName is exported for unit testing of the delete-time collision rule.
import { and, eq, isNull, sql, asc } from 'drizzle-orm';
import { db } from '@/db';
import { drops, dropViewers, folders } from '@/db/schema';
import { cleanFolderName, compareFolderPaths, InvalidFolderPath, parseFolderPath } from '@/lib/folderName';
import { normaliseEmail } from '@/lib/email';
import type { DropListItem } from '@/services/drops';
import { listAllVisibleUnpaged } from '@/services/drops';

const REPARENT_ADVISORY_LOCK_KEY = 4137_000_001; // arbitrary constant; documented in the design plan
const MAX_NAME = 64;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class FolderNameTaken extends Error {
  constructor() { super('folder name taken'); this.name = 'FolderNameTaken'; }
}
export class FolderNotFound extends Error {
  constructor() { super('folder not found'); this.name = 'FolderNotFound'; }
}
export class FolderCycle extends Error {
  constructor() { super('folder would create a cycle'); this.name = 'FolderCycle'; }
}
export class FolderParentNotFound extends Error {
  constructor() { super('parent folder not found'); this.name = 'FolderParentNotFound'; }
}
export class DropNotVisible extends Error {
  constructor() { super('drop not visible to actor'); this.name = 'DropNotVisible'; }
}
export class DropNotFound extends Error {
  constructor() { super('drop not found'); this.name = 'DropNotFound'; }
}

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  createdBy: string | null;
  createdAt: Date;
}

function toFolder(r: typeof folders.$inferSelect): Folder {
  return { id: r.id, name: r.name, parentId: r.parentId, createdBy: r.createdBy, createdAt: r.createdAt };
}

async function acquireStructuralLock(tx: Tx): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${REPARENT_ADVISORY_LOCK_KEY})`);
}

export function resolveReparentName(base: string, deletedParentName: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;

  const openSuffix = ' (from ';
  const closeSuffix = ')';
  const overhead = openSuffix.length + closeSuffix.length; // 9
  const parentBudget = MAX_NAME - overhead - 1;           // leave at least 1 char for the base
  const parentPart = deletedParentName.length > parentBudget
    ? deletedParentName.slice(0, Math.max(0, parentBudget - 1)) + '…'
    : deletedParentName;
  const fromSuffix = `${openSuffix}${parentPart}${closeSuffix}`;

  function fit(name: string): string {
    if (name.length <= MAX_NAME) return name;
    const keep = Math.max(1, MAX_NAME - fromSuffix.length);
    return name.slice(0, keep) + fromSuffix;
  }

  const withFrom = fit(base + fromSuffix);
  if (!taken.has(withFrom)) return withFrom;

  for (let n = 1; n < 10_000; n++) {
    const nSuffix = ` (${n})`;
    const cap = MAX_NAME - nSuffix.length;
    const body = withFrom.length > cap ? withFrom.slice(0, cap) : withFrom;
    const candidate = body + nSuffix;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error('could not resolve reparent name — too many collisions');
}

async function insertFolder(tx: Tx, userId: string, name: string, parentId: string | null): Promise<Folder> {
  try {
    const [row] = await tx.insert(folders).values({ name, parentId, createdBy: userId }).returning();
    return toFolder(row!);
  } catch (e: unknown) {
    if (isUniqueViolation(e)) throw new FolderNameTaken();
    throw e;
  }
}

async function findChildFolderId(q: Tx | typeof db, parentId: string | null, name: string): Promise<string | null> {
  const rows = await q.select({ id: folders.id }).from(folders).where(and(
    eq(folders.name, name),
    parentId === null ? isNull(folders.parentId) : eq(folders.parentId, parentId),
  ));
  return rows[0]?.id ?? null;
}

export async function createFolder(userId: string, rawName: string, parentId?: string | null): Promise<Folder> {
  const name = cleanFolderName(rawName);
  return db.transaction(async (tx) => {
    await acquireStructuralLock(tx);
    if (parentId != null) {
      const parent = await tx.select().from(folders).where(eq(folders.id, parentId));
      if (parent.length === 0) throw new FolderParentNotFound();
    }
    return insertFolder(tx, userId, name, parentId ?? null);
  });
}

// Creates the folder at a slash path and any missing folders above it, like `mkdir -p`.
// `created` is false when the folder already existed, in which case nothing changes.
export async function ensureFolderPath(
  userId: string,
  rawPath: string,
): Promise<{ id: string; path: string; created: boolean }> {
  const names = parseFolderPath(rawPath);
  if (names.length === 0) throw new InvalidFolderPath('the top level always exists');
  return db.transaction(async (tx) => {
    await acquireStructuralLock(tx);
    let parentId: string | null = null;
    let created = false;
    for (const name of names) {
      const existingId: string | null = await findChildFolderId(tx, parentId, name);
      if (existingId !== null) {
        parentId = existingId;
        continue;
      }
      parentId = (await insertFolder(tx, userId, name, parentId)).id;
      created = true;
    }
    return { id: parentId!, path: names.join('/'), created };
  });
}

// Resolves a slash path to a folder id, or null for the top level (`/`).
// Throws FolderNotFound when any folder along the path is missing.
export async function resolveFolderPath(rawPath: string): Promise<string | null> {
  let parentId: string | null = null;
  for (const name of parseFolderPath(rawPath)) {
    const id: string | null = await findChildFolderId(db, parentId, name);
    if (id === null) throw new FolderNotFound();
    parentId = id;
  }
  return parentId;
}

// The full slash path of every folder, such as `Clients/Northwind`, keyed by folder id.
export async function folderPathsById(): Promise<Map<string, string>> {
  const rows = await db.select({ id: folders.id, name: folders.name, parentId: folders.parentId }).from(folders);
  const rowsById = new Map(rows.map((r) => [r.id, r]));
  const paths = new Map<string, string>();
  const pathOf = (id: string): string => {
    const known = paths.get(id);
    if (known !== undefined) return known;
    const row = rowsById.get(id)!;
    const path = row.parentId === null ? row.name : `${pathOf(row.parentId)}/${row.name}`;
    paths.set(id, path);
    return path;
  };
  for (const r of rows) pathOf(r.id);
  return paths;
}

// Every folder's full slash path, each folder directly above its subfolders.
export async function listFolderPaths(): Promise<string[]> {
  return [...(await folderPathsById()).values()].sort(compareFolderPaths);
}

async function isDescendantOf(tx: Tx, candidateAncestor: string, start: string | null): Promise<boolean> {
  let cur = start;
  const seen = new Set<string>();
  while (cur) {
    if (cur === candidateAncestor) return true;
    if (seen.has(cur)) return false;
    seen.add(cur);
    const rows = await tx.select({ parentId: folders.parentId }).from(folders).where(eq(folders.id, cur));
    if (rows.length === 0) return false;
    cur = rows[0]!.parentId;
  }
  return false;
}

export async function moveFolder(id: string, newParentId: string | null): Promise<Folder> {
  return db.transaction(async (tx) => {
    await acquireStructuralLock(tx);
    const existing = await tx.select().from(folders).where(eq(folders.id, id));
    if (existing.length === 0) throw new FolderNotFound();
    if (newParentId === id) throw new FolderCycle();
    if (newParentId != null) {
      const parent = await tx.select().from(folders).where(eq(folders.id, newParentId));
      if (parent.length === 0) throw new FolderParentNotFound();
      if (await isDescendantOf(tx, id, newParentId)) throw new FolderCycle();
    }
    try {
      const [row] = await tx.update(folders).set({ parentId: newParentId }).where(eq(folders.id, id)).returning();
      return toFolder(row!);
    } catch (e: unknown) {
      if (isUniqueViolation(e)) throw new FolderNameTaken();
      throw e;
    }
  });
}

export async function renameFolder(id: string, rawName: string): Promise<Folder> {
  const name = cleanFolderName(rawName);
  return db.transaction(async (tx) => {
    await acquireStructuralLock(tx);
    const existing = await tx.select().from(folders).where(eq(folders.id, id));
    if (existing.length === 0) throw new FolderNotFound();
    if (existing[0]!.name === name) return toFolder(existing[0]!);
    try {
      const [row] = await tx.update(folders).set({ name }).where(eq(folders.id, id)).returning();
      return toFolder(row!);
    } catch (e: unknown) {
      if (isUniqueViolation(e)) throw new FolderNameTaken();
      throw e;
    }
  });
}

export async function deleteFolderReparenting(id: string): Promise<void> {
  await db.transaction(async (tx) => {
    await acquireStructuralLock(tx);
    const existing = await tx.select().from(folders).where(eq(folders.id, id));
    if (existing.length === 0) throw new FolderNotFound();
    const toDelete = existing[0]!;
    const newParentId = toDelete.parentId;

    const siblingRows = newParentId == null
      ? await tx.select({ name: folders.name }).from(folders).where(isNull(folders.parentId))
      : await tx.select({ name: folders.name }).from(folders).where(eq(folders.parentId, newParentId));
    const taken = new Set(siblingRows.map((r) => r.name).filter((n) => n !== toDelete.name));

    const children = await tx.select().from(folders).where(eq(folders.parentId, id));
    for (const c of children) {
      const finalName = resolveReparentName(c.name, toDelete.name, taken);
      taken.add(finalName);
      await tx.update(folders).set({ parentId: newParentId, name: finalName }).where(eq(folders.id, c.id));
    }

    await tx.update(drops).set({ folderId: newParentId }).where(eq(drops.folderId, id));

    await tx.delete(folders).where(eq(folders.id, id));
  });
}

async function canUserSeeDrop(tx: Tx, user: { id: string; email: string }, dropId: string): Promise<boolean> {
  const rows = await tx.select({ ownerId: drops.ownerId, viewMode: drops.viewMode })
    .from(drops).where(eq(drops.id, dropId));
  if (rows.length === 0) return false;
  const row = rows[0]!;
  if (row.ownerId === user.id) return true;
  if (row.viewMode === 'public' || row.viewMode === 'authed') return true;
  if (row.viewMode === 'emails') {
    const normEmail = normaliseEmail(user.email);
    const v = await tx.select().from(dropViewers)
      .where(and(eq(dropViewers.dropId, dropId), eq(dropViewers.email, normEmail)));
    return v.length > 0;
  }
  return false;
}

export async function setDropFolder(
  user: { id: string; email: string },
  dropId: string,
  folderId: string | null,
): Promise<void> {
  await db.transaction(async (tx) => {
    const dropRows = await tx.select({ id: drops.id }).from(drops).where(eq(drops.id, dropId));
    if (dropRows.length === 0) throw new DropNotFound();
    const visible = await canUserSeeDrop(tx, user, dropId);
    if (!visible) throw new DropNotVisible();
    if (folderId != null) {
      const f = await tx.select().from(folders).where(eq(folders.id, folderId));
      if (f.length === 0) throw new FolderNotFound();
    }
    await tx.update(drops).set({ folderId }).where(eq(drops.id, dropId));
  });
}

export interface FolderNode {
  id: string;
  name: string;
  parentId: string | null;
  childFolderIds: string[];
  drops: DropListItem[];
  visibleDropCount: number;
}

export interface FolderTree {
  byId: Map<string, FolderNode>;
  rootFolderIds: string[];
  rootDrops: DropListItem[];
}

// Drop order within each folder level. Folders themselves are always listed A–Z.
export type DropSort = 'created' | 'name';

export async function listFolderTree(
  user: { id: string; email: string },
  opts: { mineOnly?: boolean; sort?: DropSort } = {},
): Promise<FolderTree> {
  const allFolders = await db.select().from(folders).orderBy(asc(folders.name));
  // Arrives in name order; the stable sort keeps drops created at the same moment A–Z.
  let visibleDrops = await listAllVisibleUnpaged(user);
  if (opts.mineOnly) visibleDrops = visibleDrops.filter((d) => d.ownerId === user.id);
  if ((opts.sort ?? 'created') === 'created') {
    visibleDrops.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  const dropsByFolder = new Map<string | null, DropListItem[]>();
  for (const d of visibleDrops) {
    const key = d.folderId;
    const list = dropsByFolder.get(key) ?? [];
    list.push(d);
    dropsByFolder.set(key, list);
  }

  const childIdsByParent = new Map<string | null, string[]>();
  for (const f of allFolders) {
    const children = childIdsByParent.get(f.parentId) ?? [];
    children.push(f.id);
    childIdsByParent.set(f.parentId, children);
  }

  const byId = new Map<string, FolderNode>();
  for (const f of allFolders) {
    const folderDrops = dropsByFolder.get(f.id) ?? [];
    byId.set(f.id, {
      id: f.id,
      name: f.name,
      parentId: f.parentId,
      childFolderIds: childIdsByParent.get(f.id) ?? [],
      drops: folderDrops,
      visibleDropCount: folderDrops.length,
    });
  }

  return {
    byId,
    rootFolderIds: childIdsByParent.get(null) ?? [],
    rootDrops: dropsByFolder.get(null) ?? [],
  };
}

function isUniqueViolation(e: unknown): boolean {
  const visited = new Set<unknown>();
  let cur: unknown = e;
  while (cur && typeof cur === 'object' && !visited.has(cur)) {
    visited.add(cur);
    const obj = cur as { code?: string; cause?: unknown };
    if (obj.code === '23505') return true;
    cur = obj.cause;
  }
  return false;
}

