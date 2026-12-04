// ABOUTME: Drop/version CRUD plus the atomic create-or-update and version-swap transactions.
// ABOUTME: The composite FK drops.current_version -> drop_versions(id, drop_id) is DEFERRABLE so both
// ABOUTME: the drop row and its first version can be inserted inside a single transaction.
import { eq, and, sql, desc } from 'drizzle-orm';
import { db } from '@/db';
import { drops, dropVersions } from '@/db/schema';
import type { ViewMode } from '@/services/permissions';
import { normaliseEmail } from '@/lib/email';

export class DropConflictError extends Error {
  constructor() {
    super('drop with that name already exists');
    this.name = 'DropConflictError';
  }
}

export interface VersionInput {
  r2Prefix: string;
  byteSize: number;
  fileCount: number;
}

export interface DropSummary {
  id: string;
  name: string;
  ownerId: string;
  viewMode: ViewMode;
  includeDomain: boolean;
  currentVersion: string | null;
  folderId: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: {
    id: string;
    r2Prefix: string;
    byteSize: number;
    fileCount: number;
    entryPath: string | null;
    createdAt: Date;
  } | null;
}

function pgErrorFrom(e: unknown): { code?: string; constraint_name?: string; constraint?: string } | null {
  const visited = new Set<unknown>();
  let cur: unknown = e;
  while (cur && typeof cur === 'object' && !visited.has(cur)) {
    visited.add(cur);
    const obj = cur as { code?: string; cause?: unknown };
    if (obj.code) return obj as never;
    cur = obj.cause;
  }
  return null;
}

export async function createDropAndVersion(
  ownerId: string,
  name: string,
  version: VersionInput,
): Promise<{ dropId: string; versionId: string }> {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SET CONSTRAINTS ALL DEFERRED`);
      const [drop] = await tx.insert(drops).values({ ownerId, name }).returning();
      const [ver] = await tx.insert(dropVersions).values({
        dropId: drop!.id,
        r2Prefix: version.r2Prefix,
        byteSize: version.byteSize,
        fileCount: version.fileCount,
      }).returning();
      await tx.update(drops).set({ currentVersion: ver!.id, updatedAt: new Date() }).where(eq(drops.id, drop!.id));
      return { dropId: drop!.id, versionId: ver!.id };
    });
  } catch (e: unknown) {
    const pg = pgErrorFrom(e);
    if (pg?.code === '23505') throw new DropConflictError();
    throw e;
  }
}

export async function replaceVersion(
  dropId: string,
  ownerId: string,
  version: VersionInput,
): Promise<{ oldVersionId: string | null; newVersionId: string }> {
  return db.transaction(async (tx) => {
    const [row] = await tx.execute<{ id: string; current_version: string | null }>(sql`
      SELECT id, current_version FROM drops
      WHERE id = ${dropId} AND owner_id = ${ownerId}
      FOR UPDATE
    `);
    if (!row) throw new Error('drop not found');
    const oldVersionId = row.current_version ?? null;
    const [ver] = await tx.insert(dropVersions).values({
      dropId,
      r2Prefix: version.r2Prefix,
      byteSize: version.byteSize,
      fileCount: version.fileCount,
    }).returning();
    await tx.update(drops).set({ currentVersion: ver!.id, updatedAt: new Date() }).where(eq(drops.id, dropId));
    return { oldVersionId, newVersionId: ver!.id };
  });
}

export async function findByOwnerAndName(ownerId: string, name: string): Promise<DropSummary | null> {
  const rows = await db.select({
    d: drops,
    v: dropVersions,
  }).from(drops)
    .leftJoin(dropVersions, eq(dropVersions.id, drops.currentVersion))
    .where(and(eq(drops.ownerId, ownerId), eq(drops.name, name)))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  return toSummary(r.d, r.v);
}

export async function listByOwner(ownerId: string): Promise<DropSummary[]> {
  const rows = await db.select({ d: drops, v: dropVersions }).from(drops)
    .leftJoin(dropVersions, eq(dropVersions.id, drops.currentVersion))
    .where(eq(drops.ownerId, ownerId))
    .orderBy(desc(drops.updatedAt));
  return rows.map((r) => toSummary(r.d, r.v));
}

export interface DropListItem extends DropSummary {
  ownerUsername: string | null;
}

type VisibleRow = {
  d_id: string; owner_id: string; name: string; view_mode: string; include_domain: boolean;
  current_version: string | null; created_at: string; updated_at: string;
  folder_id: string | null;
  v_id: string | null; r2_prefix: string | null; byte_size: number | null;
  file_count: number | null; entry_path: string | null; v_created_at: string | null;
  username: string | null;
  [key: string]: unknown;
};

function toListItem(row: VisibleRow): DropListItem {
  return {
    id: row.d_id,
    name: row.name,
    ownerId: row.owner_id,
    viewMode: row.view_mode as ViewMode,
    includeDomain: row.include_domain,
    currentVersion: row.current_version,
    folderId: row.folder_id,
    // Raw queries return timestamps as strings; convert them to match DropSummary.
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    version: row.v_id ? {
      id: row.v_id, r2Prefix: row.r2_prefix!, byteSize: Number(row.byte_size!),
      fileCount: row.file_count!, entryPath: row.entry_path, createdAt: new Date(row.v_created_at!),
    } : null,
    ownerUsername: row.username,
  };
}

export async function listAllVisible(
  user: { id: string; email: string },
  limit: number,
  offset: number,
): Promise<DropListItem[]> {
  const normEmail = normaliseEmail(user.email);
  const rows = await db.execute<VisibleRow>(sql`
    SELECT d.id AS d_id, d.owner_id, d.name, d.view_mode, d.include_domain,
           d.current_version, d.created_at, d.updated_at, d.folder_id,
           v.id AS v_id, v.r2_prefix, v.byte_size, v.file_count, v.entry_path, v.created_at AS v_created_at,
           u.username
    FROM drops d
    INNER JOIN users u ON u.id = d.owner_id
    LEFT JOIN drop_versions v ON v.id = d.current_version
    WHERE d.owner_id = ${user.id}
       OR d.view_mode = 'public'
       OR d.view_mode = 'authed'
       OR (d.view_mode = 'emails' AND d.include_domain = true)
       OR (d.view_mode = 'emails' AND EXISTS (
             SELECT 1 FROM drop_viewers dv WHERE dv.drop_id = d.id AND dv.email = ${normEmail}))
    ORDER BY d.updated_at DESC
    LIMIT ${limit} OFFSET ${offset}
  `);
  return rows.map(toListItem);
}

export async function listAllVisibleUnpaged(
  user: { id: string; email: string },
): Promise<DropListItem[]> {
  const normEmail = normaliseEmail(user.email);
  const rows = await db.execute<VisibleRow>(sql`
    SELECT d.id AS d_id, d.owner_id, d.name, d.view_mode, d.include_domain,
           d.current_version, d.created_at, d.updated_at, d.folder_id,
           v.id AS v_id, v.r2_prefix, v.byte_size, v.file_count, v.entry_path, v.created_at AS v_created_at,
           u.username
    FROM drops d
    INNER JOIN users u ON u.id = d.owner_id
    LEFT JOIN drop_versions v ON v.id = d.current_version
    WHERE d.owner_id = ${user.id}
       OR d.view_mode = 'public'
       OR d.view_mode = 'authed'
       OR (d.view_mode = 'emails' AND d.include_domain = true)
       OR (d.view_mode = 'emails' AND EXISTS (
             SELECT 1 FROM drop_viewers dv WHERE dv.drop_id = d.id AND dv.email = ${normEmail}))
    ORDER BY d.name ASC
  `);
  return rows.map(toListItem);
}

export async function deleteDrop(dropId: string, ownerId: string): Promise<boolean> {
  const rows = await db.delete(drops)
    .where(and(eq(drops.id, dropId), eq(drops.ownerId, ownerId)))
    .returning({ id: drops.id });
  return rows.length > 0;
}

export async function deleteDropWithPrefixes(
  ownerId: string,
  name: string,
  dependencies: {
    beforeLock?: () => Promise<void>;
    afterLock?: () => Promise<void>;
  } = {},
): Promise<{ dropId: string; prefixes: string[] } | null> {
  return db.transaction(async (tx) => {
    await dependencies.beforeLock?.();
    const [drop] = await tx.execute<{ id: string }>(sql`
      SELECT id FROM drops
      WHERE owner_id = ${ownerId} AND name = ${name}
      FOR UPDATE
    `);
    if (!drop) return null;
    await dependencies.afterLock?.();

    const versions = await tx.select({ r2Prefix: dropVersions.r2Prefix })
      .from(dropVersions)
      .where(eq(dropVersions.dropId, drop.id));
    await tx.delete(drops).where(and(eq(drops.id, drop.id), eq(drops.ownerId, ownerId)));
    return { dropId: drop.id, prefixes: versions.map((version) => version.r2Prefix) };
  });
}

export async function listVersionsForDrop(dropId: string) {
  return db.select().from(dropVersions).where(eq(dropVersions.dropId, dropId));
}

export async function setEntryPath(versionId: string, entryPath: string | null): Promise<void> {
  await db.update(dropVersions).set({ entryPath }).where(eq(dropVersions.id, versionId));
}

function toSummary(
  d: typeof drops.$inferSelect,
  v: typeof dropVersions.$inferSelect | null,
): DropSummary {
  return {
    id: d.id,
    name: d.name,
    ownerId: d.ownerId,
    viewMode: d.viewMode as ViewMode,
    includeDomain: d.includeDomain,
    currentVersion: d.currentVersion,
    folderId: d.folderId,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    version: v
      ? {
          id: v.id,
          r2Prefix: v.r2Prefix,
          byteSize: v.byteSize,
          fileCount: v.fileCount,
          entryPath: v.entryPath,
          createdAt: v.createdAt,
        }
      : null,
  };
}
