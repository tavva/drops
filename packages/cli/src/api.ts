// ABOUTME: Provides a typed, redirect-safe client for the Drops v1 CLI API.
// ABOUTME: Maps transport and server failures to stable secret-safe CLI errors.
import type { Readable } from 'node:stream';

import { DropsCliError, folderNotFoundError, type DropsCliErrorDetails } from './errors.js';

export interface DropsDiscovery {
  service: 'drops';
  apiVersion: 1;
  appOrigin: string;
}

export interface DropsUser {
  id: string;
  email: string;
  username: string;
}

export interface DropsTokenExchange {
  token: string;
  user: DropsUser;
}

export interface DropsDeploymentResult {
  instance: string;
  name: string;
  url: string;
  versionId: string;
  fileCount: number;
  byteSize: number;
  entryPath: string | null;
}

export interface DropsListItem {
  name: string;
  owner?: string;
  folder: string | null;
  url: string;
  updatedAt: string;
  byteSize: number;
  fileCount: number;
  entryPath: string | null;
  versionId: string | null;
}

export interface DropsListResult {
  instance: string;
  drops: DropsListItem[];
}

export interface DropsFolderListResult {
  instance: string;
  folders: Array<{ path: string }>;
}

export interface DropsFolderCreateResult {
  instance: string;
  path: string;
  created: boolean;
}

export interface DropsMoveResult {
  instance: string;
  owner: string;
  name: string;
  folder: string | null;
}

export interface MoveDropOptions {
  owner?: string;
  name: string;
  path: string;
}

export interface DropsFileEntry {
  path: string;
  size: number;
}

export interface DropsFilesResult {
  instance: string;
  name: string;
  files: DropsFileEntry[];
}

export interface DropsReadFilesResult extends DropsFilesResult {
  owner: string;
  versionId: string | null;
}

export interface ReadDropFileOptions {
  owner: string;
  name: string;
  path: string;
  versionId?: string;
}

export interface DropsViewResult {
  instance: string;
  name: string;
  path: string;
  contentType: string;
  encoding: 'utf8' | 'base64';
  content: string;
}

export interface DropsOpenResult {
  instance: string;
  name: string;
  url: string;
  openUrl: string;
  expiresIn: number;
}

export interface DropsViewTarget {
  name: string;
  owner?: string;
  path?: string;
}

export interface DropsApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: DropsCliErrorDetails;
  };
}

export type RevokeCurrentTokenResult = { status: 'revoked' } | { status: 'already_invalid' };

export interface FetchRequestInit extends Omit<RequestInit, 'body'> {
  body?: BodyInit | AsyncIterable<Uint8Array>;
  duplex?: 'half';
}

export type FetchLike = (input: string | URL | Request, init?: FetchRequestInit) => Promise<Response>;

export interface ExchangeCodeOptions {
  origin: string;
  code: string;
  verifier: string;
  redirectUri: string;
  label: string;
}

export type ZipBody = Buffer | Uint8Array | Readable | ReadableStream<Uint8Array>;

export interface DeployZipOptions {
  origin: string;
  token: string;
  name: string;
  body: ZipBody;
  contentLength: number;
  folder?: string;
  onProgress?: (uploadedBytes: number, totalBytes: number) => void;
}

interface StructuredError {
  code: string;
  message: string;
  details: DropsCliErrorDetails;
}

const MAX_DISCOVERY_REDIRECTS = 3;

const defaultFetch: FetchLike = (input, init) => fetch(input, init as RequestInit);

function incompatible(origin: string): DropsCliError {
  return new DropsCliError({
    code: 'instance_incompatible',
    message: `The instance at ${origin} is not compatible with Drops CLI API v1`,
    instance: origin,
    exitCode: 5,
  });
}

function networkError(origin: string): DropsCliError {
  return new DropsCliError({
    code: 'network_error',
    message: `Could not connect to ${origin}`,
    instance: origin,
    exitCode: 5,
  });
}

function serverError(origin: string): DropsCliError {
  return new DropsCliError({
    code: 'server_error',
    message: `The instance at ${origin} returned an unexpected response`,
    instance: origin,
    exitCode: 6,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUser(value: unknown): value is DropsUser {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.email === 'string' &&
    typeof value.username === 'string'
  );
}

function isDeployment(value: unknown): value is DropsDeploymentResult {
  return (
    isRecord(value) &&
    typeof value.instance === 'string' &&
    typeof value.name === 'string' &&
    typeof value.url === 'string' &&
    typeof value.versionId === 'string' &&
    typeof value.fileCount === 'number' &&
    typeof value.byteSize === 'number' &&
    (typeof value.entryPath === 'string' || value.entryPath === null)
  );
}

// Instances before scope=all omit owner from a caller's own drops, so it is required only for --all.
function isListItem(value: unknown, requireOwner: boolean): value is DropsListItem {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    (typeof value.owner === 'string' || (!requireOwner && value.owner === undefined)) &&
    (typeof value.folder === 'string' || value.folder === null) &&
    typeof value.url === 'string' &&
    typeof value.updatedAt === 'string' &&
    typeof value.byteSize === 'number' &&
    typeof value.fileCount === 'number' &&
    (typeof value.entryPath === 'string' || value.entryPath === null) &&
    (typeof value.versionId === 'string' || value.versionId === null)
  );
}

function isListResult(value: unknown, requireOwner: boolean): value is DropsListResult {
  return (
    isRecord(value) &&
    typeof value.instance === 'string' &&
    Array.isArray(value.drops) &&
    value.drops.every((item) => isListItem(item, requireOwner))
  );
}

function isFolderListResult(value: unknown): value is DropsFolderListResult {
  return (
    isRecord(value) &&
    typeof value.instance === 'string' &&
    Array.isArray(value.folders) &&
    value.folders.every((folder) => isRecord(folder) && typeof folder.path === 'string')
  );
}

function isFolderCreateResult(value: unknown): value is DropsFolderCreateResult {
  return (
    isRecord(value) &&
    typeof value.instance === 'string' &&
    typeof value.path === 'string' &&
    typeof value.created === 'boolean'
  );
}

function isMoveResult(value: unknown): value is DropsMoveResult {
  return (
    isRecord(value) &&
    typeof value.instance === 'string' &&
    typeof value.owner === 'string' &&
    typeof value.name === 'string' &&
    (typeof value.folder === 'string' || value.folder === null)
  );
}

function isFileEntry(value: unknown): value is DropsFileEntry {
  return isRecord(value) && typeof value.path === 'string' && typeof value.size === 'number';
}

function isFilesResult(value: unknown): value is DropsFilesResult {
  return (
    isRecord(value) &&
    typeof value.instance === 'string' &&
    typeof value.name === 'string' &&
    Array.isArray(value.files) &&
    value.files.every(isFileEntry)
  );
}

function isReadFilesResult(value: unknown): value is DropsReadFilesResult {
  return (
    isFilesResult(value) &&
    isRecord(value) &&
    typeof value.owner === 'string' &&
    (typeof value.versionId === 'string' || value.versionId === null)
  );
}

function dropNotFound(origin: string, owner: string | undefined, name: string): DropsCliError {
  return new DropsCliError({
    code: 'drop_not_found',
    message: `No drop "${owner === undefined ? name : `${owner}/${name}`}" that you can view on ${origin}`,
    instance: origin,
    guidance: { hint: 'List the drops you can view to see available references.', examples: ['drops list --all'] },
    exitCode: 4,
  });
}

async function* networkGuardedBody(
  body: AsyncIterable<Uint8Array> | null,
  origin: string,
): AsyncIterable<Uint8Array> {
  if (body === null) return;
  try {
    yield* body;
  } catch {
    throw networkError(origin);
  }
}

function redactString(value: string, secrets: string[]): string {
  let redacted = value.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
  for (const secret of secrets) {
    if (secret.length > 0) redacted = redacted.split(secret).join('[redacted]');
  }
  return redacted;
}

function sanitizeJsonValue(value: unknown, secrets: string[], depth = 0): unknown {
  if (depth > 10) return '[redacted]';
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return redactString(value, secrets);
  if (Array.isArray(value)) return value.map((item) => sanitizeJsonValue(item, secrets, depth + 1));
  if (!isRecord(value)) return null;

  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    result[redactString(key, secrets)] = sanitizeJsonValue(item, secrets, depth + 1);
  }
  return result;
}

function safeDetails(value: unknown, secrets: string[]): DropsCliErrorDetails {
  if (value === null || !isRecord(value)) return null;
  return sanitizeJsonValue(value, secrets) as Record<string, unknown>;
}

function isSafeErrorCode(value: unknown, secrets: string[]): value is string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(value)) return false;
  if (value.startsWith('drops_cli_')) return false;
  return !secrets.some((secret) => secret.length > 0 && value.includes(secret));
}

function parseStructuredError(value: unknown, secrets: string[]): StructuredError | null {
  if (!isRecord(value) || !isRecord(value.error)) return null;
  if (!isSafeErrorCode(value.error.code, secrets)) return null;
  if (typeof value.error.message !== 'string') return null;

  const message = redactString(value.error.message.slice(0, 1_000), secrets);
  return { code: value.error.code, message, details: safeDetails(value.error.details ?? null, secrets) };
}

async function jsonOrNull(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function isRedirect(response: Response): boolean {
  return response.status >= 300 && response.status < 400;
}

async function* withProgress(
  body: ZipBody,
  totalBytes: number,
  onProgress: (uploadedBytes: number, totalBytes: number) => void,
): AsyncIterable<Uint8Array> {
  let uploadedBytes = 0;
  if (body instanceof Uint8Array) {
    uploadedBytes = body.byteLength;
    yield body;
    onProgress(uploadedBytes, totalBytes);
    return;
  }

  for await (const chunk of body as AsyncIterable<Uint8Array | string>) {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    uploadedBytes += bytes.byteLength;
    yield bytes;
    onProgress(uploadedBytes, totalBytes);
  }
}

export class DropsApiClient {
  constructor(private readonly fetchImpl: FetchLike = defaultFetch) {}

  async discover(origin: string): Promise<DropsDiscovery> {
    let url = `${origin}/.well-known/drops`;
    const visited = new Set([url]);
    let redirectCount = 0;
    let response: Response;

    while (true) {
      response = await this.request(origin, url, { method: 'GET', redirect: 'manual' });
      if (!isRedirect(response)) break;
      if (redirectCount >= MAX_DISCOVERY_REDIRECTS) throw incompatible(origin);

      const location = response.headers.get('location');
      if (location === null) throw incompatible(origin);
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw incompatible(origin);
      }
      if (next.origin !== origin || visited.has(next.href)) throw incompatible(origin);
      url = next.href;
      visited.add(url);
      redirectCount += 1;
    }
    if (response.status !== 200) throw incompatible(origin);

    const document = await jsonOrNull(response);
    if (
      !isRecord(document) ||
      document.service !== 'drops' ||
      document.apiVersion !== 1 ||
      document.appOrigin !== origin
    ) {
      throw incompatible(origin);
    }
    return { service: 'drops', apiVersion: 1, appOrigin: origin };
  }

  async exchangeCode(options: ExchangeCodeOptions): Promise<DropsTokenExchange> {
    const response = await this.request(options.origin, `${options.origin}/api/v1/auth/token`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: options.code,
        verifier: options.verifier,
        redirectUri: options.redirectUri,
        label: options.label,
      }),
    });
    if (response.status !== 200) {
      await this.throwForResponse(response, options.origin, [options.code, options.verifier]);
    }
    const result = await jsonOrNull(response);
    if (!isRecord(result) || typeof result.token !== 'string' || !isUser(result.user)) {
      throw serverError(options.origin);
    }
    return { token: result.token, user: result.user };
  }

  async whoami(origin: string, token: string): Promise<DropsUser> {
    const response = await this.bearerRequest(origin, token, `${origin}/api/v1/whoami`, { method: 'GET' });
    if (response.status !== 200) await this.throwForResponse(response, origin, [token]);
    const user = await jsonOrNull(response);
    if (!isUser(user)) throw serverError(origin);
    return user;
  }

  async listDrops(origin: string, token: string, options: { all?: boolean } = {}): Promise<DropsListResult> {
    const url = `${origin}/api/v1/drops${options.all === true ? '?scope=all' : ''}`;
    const response = await this.bearerRequest(origin, token, url, { method: 'GET' });
    if (response.status !== 200) await this.throwForResponse(response, origin, [token]);
    const result = await jsonOrNull(response);
    if (!isListResult(result, options.all === true)) throw serverError(origin);
    return result;
  }

  async listFolders(origin: string, token: string): Promise<DropsFolderListResult> {
    const response = await this.bearerRequest(origin, token, `${origin}/api/v1/folders`, { method: 'GET' });
    if (response.status !== 200) await this.throwForResponse(response, origin, [token]);
    const result = await jsonOrNull(response);
    if (!isFolderListResult(result)) throw serverError(origin);
    return result;
  }

  async createFolder(origin: string, token: string, path: string): Promise<DropsFolderCreateResult> {
    const response = await this.bearerRequest(origin, token, `${origin}/api/v1/folders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path }),
    });
    if (response.status !== 200 && response.status !== 201) await this.throwForFolderResponse(response, origin, token);
    const result = await jsonOrNull(response);
    if (!isFolderCreateResult(result)) throw serverError(origin);
    return result;
  }

  async moveDrop(origin: string, token: string, options: MoveDropOptions): Promise<DropsMoveResult> {
    const response = await this.bearerRequest(
      origin,
      token,
      `${origin}/api/v1/drops/${encodeURIComponent(options.name)}/folder`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: options.path, ...(options.owner === undefined ? {} : { owner: options.owner }) }),
      },
    );
    if (response.status !== 200) {
      await this.throwForFolderResponse(response, origin, token, { path: options.path, owner: options.owner, name: options.name });
    }
    const result = await jsonOrNull(response);
    if (!isMoveResult(result)) throw serverError(origin);
    return result;
  }

  async readDropFiles(origin: string, token: string, owner: string, name: string): Promise<DropsReadFilesResult> {
    const url = new URL(`/api/v1/drops/${encodeURIComponent(name)}/files`, origin);
    url.searchParams.set('owner', owner);
    const response = await this.bearerRequest(origin, token, url.href, { method: 'GET' });
    if (response.status === 404) {
      const code = parseStructuredError(await jsonOrNull(response), [token])?.code;
      throw code === 'drop_not_found' ? dropNotFound(origin, owner, name) : serverError(origin);
    }
    if (response.status !== 200) await this.throwForResponse(response, origin, [token]);
    const result = await jsonOrNull(response);
    if (!isReadFilesResult(result)) throw serverError(origin);
    return result;
  }

  async readDropFile(origin: string, token: string, options: ReadDropFileOptions): Promise<AsyncIterable<Uint8Array>> {
    const { owner, name, path } = options;
    const url = new URL(this.viewingUrl(origin, { owner, name, path }, 'content'));
    if (options.versionId !== undefined) url.searchParams.set('version', options.versionId);
    const response = await this.bearerRequest(origin, token, url.href, { method: 'GET' });
    if (response.status === 404 || response.status === 409) {
      const code = parseStructuredError(await jsonOrNull(response), [token])?.code;
      if (response.status === 409 && code === 'version_changed') {
        throw new DropsCliError({
          code,
          message: `${owner}/${name} changed while it was being read`,
          instance: origin,
          guidance: { hint: 'Run the command again to read the new version.' },
          exitCode: 4,
        });
      }
      if (response.status === 404 && code === 'file_not_found') {
        throw new DropsCliError({
          code,
          message: `No file "${path}" in ${owner}/${name}`,
          instance: origin,
          guidance: { hint: 'List the drop’s files to see available paths.', examples: [`drops list ${owner}/${name}`] },
          exitCode: 4,
        });
      }
      if (response.status === 404 && code === 'drop_not_found') throw dropNotFound(origin, owner, name);
      throw serverError(origin);
    }
    if (response.status !== 200) await this.throwForResponse(response, origin, [token]);
    return networkGuardedBody(response.body, origin);
  }

  private viewingUrl(origin: string, target: DropsViewTarget, action: 'content' | 'open'): string {
    const url = new URL(`/api/v1/drops/${encodeURIComponent(target.name)}/${action}`, origin);
    if (target.owner !== undefined) url.searchParams.set('owner', target.owner);
    if (target.path !== undefined) url.searchParams.set('path', target.path);
    return url.href;
  }

  private async checkViewingResponse(response: Response, origin: string, token: string): Promise<void> {
    if (response.status === 200) return;
    if (response.status === 404 || response.status === 400) {
      const body = parseStructuredError(await jsonOrNull(response), [token]);
      if (body) throw new DropsCliError({ ...body, instance: origin, exitCode: 4 });
    }
    await this.throwForResponse(response, origin, [token]);
  }

  async viewDrop(origin: string, token: string, target: DropsViewTarget): Promise<DropsViewResult> {
    const response = await this.bearerRequest(origin, token, this.viewingUrl(origin, target, 'content'), { method: 'GET' });
    await this.checkViewingResponse(response, origin, token);
    const limit = 10 * 1024 * 1024;
    const chunks: Uint8Array[] = [];
    let size = 0;
    const tooLarge = () => new DropsCliError({
      code: 'file_too_large', message: 'Terminal viewing supports files up to 10 MiB. Use drops open to view this drop.',
      instance: origin, exitCode: 4,
    });
    if (Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel();
      throw tooLarge();
    }
    try {
      if (response.body) {
        for await (const chunk of response.body) {
          size += chunk.byteLength;
          if (size > limit) throw tooLarge();
          chunks.push(chunk);
        }
      }
    } catch (error) {
      if (error instanceof DropsCliError) throw error;
      throw networkError(origin);
    }
    const bytes = Buffer.concat(chunks);
    let content: string;
    let encoding: 'utf8' | 'base64' = 'utf8';
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      // Escape sequences and binary control bytes are unsafe to print to a terminal.
      if (/[\x00-\x08\x0b-\x1f\x7f-\x9f]/u.test(content)) throw new Error('binary');
    } catch {
      encoding = 'base64';
      content = bytes.toString('base64');
    }
    let path: string;
    try {
      const encodedPath = response.headers.get('x-drops-path');
      path = encodedPath === null ? target.path ?? '' : decodeURIComponent(encodedPath);
    }
    catch { throw serverError(origin); }
    return { instance: origin, name: target.name, path,
      contentType: response.headers.get('x-drops-content-type') ?? 'application/octet-stream', encoding, content };
  }

  async openDrop(origin: string, token: string, target: DropsViewTarget): Promise<DropsOpenResult> {
    const response = await this.bearerRequest(origin, token, this.viewingUrl(origin, target, 'open'), { method: 'POST' });
    await this.checkViewingResponse(response, origin, token);
    const result = await jsonOrNull(response);
    if (!isRecord(result) || result.instance !== origin || result.name !== target.name ||
      typeof result.url !== 'string' || typeof result.openUrl !== 'string' || result.expiresIn !== 60) throw serverError(origin);
    try {
      const url = new URL(result.url);
      const open = new URL(result.openUrl);
      if (!['http:', 'https:'].includes(url.protocol) ||
        (new URL(origin).protocol === 'https:' && url.protocol !== 'https:') ||
        url.username || url.password || open.username || open.password ||
        open.origin !== url.origin || open.pathname !== '/auth/bootstrap' ||
        !open.searchParams.get('token') || open.searchParams.get('next') !== url.pathname) throw new Error('invalid URL');
    } catch { throw serverError(origin); }
    return { instance: origin, name: target.name, url: result.url, openUrl: result.openUrl, expiresIn: result.expiresIn };
  }

  async revokeCurrentToken(origin: string, token: string): Promise<RevokeCurrentTokenResult> {
    const response = await this.bearerRequest(origin, token, `${origin}/api/v1/auth/token`, { method: 'DELETE' });
    if (response.status === 204) return { status: 'revoked' };
    if (response.status === 401) return { status: 'already_invalid' };
    return await this.throwForResponse(response, origin, [token]);
  }

  async deployZip(options: DeployZipOptions): Promise<DropsDeploymentResult> {
    const body = options.onProgress
      ? withProgress(options.body, options.contentLength, options.onProgress)
      : options.body;
    const url = new URL(`/api/v1/drops/${encodeURIComponent(options.name)}/deployments`, options.origin);
    if (options.folder !== undefined) url.searchParams.set('folder', options.folder);
    const response = await this.bearerRequest(
      options.origin,
      options.token,
      url.href,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/zip',
          'content-length': String(options.contentLength),
        },
        body: body as BodyInit | AsyncIterable<Uint8Array>,
        ...(options.onProgress || !(body instanceof Uint8Array) ? { duplex: 'half' as const } : {}),
      },
    );
    if (response.status === 404 && options.folder !== undefined) {
      const code = parseStructuredError(await jsonOrNull(response), [options.token])?.code;
      throw code === 'folder_not_found' ? folderNotFoundError(options.origin, options.folder) : serverError(options.origin);
    }
    if (response.status !== 200 && response.status !== 201) {
      await this.throwForResponse(response, options.origin, [options.token], true);
    }
    const result = await jsonOrNull(response);
    if (!isDeployment(result)) throw serverError(options.origin);
    return result;
  }

  private async bearerRequest(
    origin: string,
    token: string,
    url: string,
    init: FetchRequestInit,
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('authorization', `Bearer ${token}`);
    const response = await this.request(origin, url, { ...init, headers, redirect: 'manual' });
    if (isRedirect(response)) throw serverError(origin);
    return response;
  }

  private async request(origin: string, url: string, init: FetchRequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, redirect: 'manual' });
    } catch {
      throw networkError(origin);
    }
  }

  // Folder requests report bad input as exit 2 and name the missing folder or drop.
  private async throwForFolderResponse(
    response: Response,
    origin: string,
    token: string,
    target?: { path: string; owner?: string; name: string },
  ): Promise<never> {
    if (response.status === 400 || response.status === 404) {
      const body = parseStructuredError(await jsonOrNull(response), [token]);
      if (response.status === 404 && target !== undefined) {
        if (body?.code === 'folder_not_found') throw folderNotFoundError(origin, target.path);
        if (body?.code === 'drop_not_found') throw dropNotFound(origin, target.owner, target.name);
      }
      if (response.status === 400 && body !== null) throw new DropsCliError({ ...body, instance: origin, exitCode: 2 });
      throw serverError(origin);
    }
    return this.throwForResponse(response, origin, [token]);
  }

  private async throwForResponse(
    response: Response,
    origin: string,
    secrets: string[],
    upload = false,
  ): Promise<never> {
    if (response.status === 401) {
      throw new DropsCliError({
        code: 'not_authenticated',
        message: `Run: drops login ${origin}`,
        instance: origin,
        exitCode: 3,
      });
    }
    const body = await jsonOrNull(response);
    if (isRecord(body) && isRecord(body.error) && !isSafeErrorCode(body.error.code, secrets)) {
      throw serverError(origin);
    }
    const structured = parseStructuredError(body, secrets);
    if (structured?.code === 'authorisation_denied') {
      throw new DropsCliError({ ...structured, instance: origin, exitCode: 3 });
    }
    if (upload && (response.status === 400 || response.status === 413)) {
      throw new DropsCliError({
        code: structured?.code ?? 'upload_rejected',
        message: structured?.message ?? 'The instance rejected the upload',
        details: structured?.details ?? null,
        instance: origin,
        exitCode: 4,
      });
    }
    throw serverError(origin);
  }
}
