// ABOUTME: Bearer-authenticated APIs to list and create instance folders by slash path and move drops between them.
// ABOUTME: Moves apply the dashboard's visibility rule and give every refusal the same 404 as a missing drop.
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { config } from '@/config';
import { InvalidFolderPath, parseFolderPath } from '@/lib/folderName';
import { isValidSlug } from '@/lib/slug';
import { requireCliToken } from '@/middleware/cliAuth';
import { findByOwnerAndName } from '@/services/drops';
import {
  DropNotFound,
  DropNotVisible,
  ensureFolderPath,
  FolderNotFound,
  listFolderPaths,
  resolveFolderPath,
  setDropFolder,
} from '@/services/folders';
import { findByUsername } from '@/services/users';

type ApiErrorCode =
  | 'invalid_request'
  | 'invalid_name'
  | 'invalid_folder_path'
  | 'folder_not_found'
  | 'drop_not_found'
  | 'rate_limited'
  | 'internal_error';

const messages: Record<ApiErrorCode, string> = {
  invalid_request: 'Send a JSON object with a string path',
  invalid_name: 'The owner and drop name must be valid slugs',
  invalid_folder_path: 'The folder must be a path such as Clients/Northwind, or / for the top level',
  folder_not_found: 'No folder exists at that path',
  drop_not_found: 'No drop with that name is visible to you',
  rate_limited: 'Too many folder requests',
  internal_error: 'An unexpected error occurred',
};

function apiError(reply: FastifyReply, statusCode: number, code: ApiErrorCode) {
  return reply.code(statusCode).send({ error: { code, message: messages[code], details: null } });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const cliFolderRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler((error, request, reply) => {
    const statusCode = error && typeof error === 'object' && 'statusCode' in error
      ? error.statusCode
      : undefined;
    if (statusCode === 400 || statusCode === 413 || statusCode === 415) return apiError(reply, 400, 'invalid_request');
    if (statusCode === 429) return apiError(reply, 429, 'rate_limited');
    request.log.error({ err: error, request_id: request.id }, 'CLI folder request failed');
    return apiError(reply, 500, 'internal_error');
  });

  app.get('/api/v1/folders', { preHandler: requireCliToken }, async () => {
    const paths = await listFolderPaths();
    return { instance: config.APP_ORIGIN, folders: paths.map((path) => ({ path })) };
  });

  app.post('/api/v1/folders', {
    preHandler: requireCliToken,
    config: { skipCsrf: true },
  }, async (request, reply) => {
    const body = request.body;
    if (!isRecord(body) || typeof body.path !== 'string') return apiError(reply, 400, 'invalid_request');
    try {
      const folder = await ensureFolderPath(request.user!.id, body.path);
      return reply.code(folder.created ? 201 : 200).send({
        instance: config.APP_ORIGIN,
        path: folder.path,
        created: folder.created,
      });
    } catch (error) {
      if (error instanceof InvalidFolderPath) return apiError(reply, 400, 'invalid_folder_path');
      throw error;
    }
  });

  app.put('/api/v1/drops/:name/folder', {
    preHandler: requireCliToken,
    config: { skipCsrf: true },
  }, async (request, reply) => {
    const { name } = request.params as { name: string };
    const body = request.body;
    if (!isRecord(body) || typeof body.path !== 'string' || (body.owner !== undefined && typeof body.owner !== 'string')) {
      return apiError(reply, 400, 'invalid_request');
    }
    const user = request.user!;
    const ownerName = body.owner ?? user.username!;
    if (!isValidSlug(name) || !isValidSlug(ownerName)) return apiError(reply, 400, 'invalid_name');

    let folderNames: string[];
    let folderId: string | null;
    try {
      folderNames = parseFolderPath(body.path);
      folderId = await resolveFolderPath(body.path);
    } catch (error) {
      if (error instanceof InvalidFolderPath) return apiError(reply, 400, 'invalid_folder_path');
      if (error instanceof FolderNotFound) return apiError(reply, 404, 'folder_not_found');
      throw error;
    }

    const owner = await findByUsername(ownerName);
    const drop = owner === null ? null : await findByOwnerAndName(owner.id, name);
    if (drop === null) return apiError(reply, 404, 'drop_not_found');
    try {
      await setDropFolder({ id: user.id, email: user.email }, drop.id, folderId);
    } catch (error) {
      if (error instanceof DropNotFound || error instanceof DropNotVisible) return apiError(reply, 404, 'drop_not_found');
      if (error instanceof FolderNotFound) return apiError(reply, 404, 'folder_not_found');
      throw error;
    }
    return {
      instance: config.APP_ORIGIN,
      owner: ownerName,
      name,
      folder: folderNames.length === 0 ? null : folderNames.join('/'),
    };
  });
};
