// ABOUTME: Orchestrates authenticated CLI deployments across instance resolution, packaging, and upload.
// ABOUTME: Checks any Drops folder before packaging, streams archives with progress, and always removes generated files.
import { createReadStream } from 'node:fs';
import type { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';

import { DropsApiClient, type DropsDeploymentResult, type DropsFolderListResult } from './api.js';
import { folderNotFoundError, invalidDropNameError, notAuthenticatedError } from './errors.js';
import { normaliseFolderPath, TOP_LEVEL } from './folderPath.js';
import { resolveInstance } from './instance.js';
import { createCredentialStore } from './credentials.js';
import type { CredentialStore } from './keychain.js';
import type { LifecycleRegistrar } from './lifecycle.js';
import { packageSource, type PackagedSource, type PackageSourceOptions } from './packageSource.js';

export const DROP_SLUG = /^(?!.*--)[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/u;

function warn(callback: DeployOptions['onWarning'], message: string): void {
  try {
    callback?.(message);
  } catch {
    // Diagnostics are best-effort and must not replace the deployment outcome.
  }
}

export interface DeployOptions {
  cwd: string;
  path: string;
  name: string;
  folder?: string;
  instance?: string;
  onProgress?: (uploadedBytes: number, totalBytes: number) => void;
  onWarning?: (message: string) => void;
}

export interface DeployApi {
  discover(origin: string): Promise<unknown>;
  deployZip(options: Parameters<DropsApiClient['deployZip']>[0]): Promise<DropsDeploymentResult>;
  listFolders(origin: string, token: string): Promise<DropsFolderListResult>;
}

export interface DeployDependencies {
  api: DeployApi;
  store: Pick<CredentialStore, 'get'>;
  packageSource(path: string, options?: PackageSourceOptions): Promise<PackagedSource>;
  createReadStream(path: string): Readable;
  resolveInstance?: typeof resolveInstance;
  registerCleanup?: LifecycleRegistrar;
}

export function createDeployDependencies(registerCleanup?: LifecycleRegistrar): DeployDependencies {
  return {
    api: new DropsApiClient(),
    store: createCredentialStore(),
    packageSource,
    createReadStream,
    resolveInstance,
    registerCleanup,
  };
}

export async function deploy(
  options: DeployOptions,
  dependencies: DeployDependencies = createDeployDependencies(),
): Promise<DropsDeploymentResult> {
  if (!DROP_SLUG.test(options.name)) {
    throw invalidDropNameError(options.name, 'drops deploy ./dist --name design-preview');
  }
  const folder = options.folder === undefined ? undefined : normaliseFolderPath(options.folder, 'deploy', true);

  const origin = await (dependencies.resolveInstance ?? resolveInstance)({
    cwd: options.cwd,
    explicit: options.instance,
  });
  const token = await dependencies.store.get(origin);
  if (token === null) throw notAuthenticatedError(origin, 'deploying');

  await dependencies.api.discover(origin);
  // The server checks the folder too, but checking first avoids packaging and uploading for nothing.
  if (folder !== undefined && folder !== TOP_LEVEL) {
    const { folders } = await dependencies.api.listFolders(origin, token);
    if (!folders.some((candidate) => candidate.path === folder)) throw folderNotFoundError(origin, folder);
  }
  const packaged = await dependencies.packageSource(options.path, {
    registerCleanup: dependencies.registerCleanup,
    onCleanupWarning: options.onWarning,
  });
  let body: Readable | undefined;
  let remoteAttempted = false;
  let result: DropsDeploymentResult | undefined;
  let failure: unknown;
  try {
    body = dependencies.createReadStream(packaged.path);
    remoteAttempted = true;
    result = await dependencies.api.deployZip({
      origin,
      token,
      name: options.name,
      ...(folder === undefined ? {} : { folder }),
      body,
      contentLength: packaged.byteSize,
      onProgress: options.onProgress,
    });
  } catch (error) {
    failure = error;
  } finally {
    if (body !== undefined) {
      if (!body.destroyed) body.destroy();
      await finished(body).catch(() => {});
    }
    try {
      await packaged.cleanup();
    } catch (cleanupError) {
      warn(options.onWarning, 'Could not remove the temporary deployment archive');
      if (!remoteAttempted && failure === undefined) failure = cleanupError;
    }
  }
  if (failure !== undefined) throw failure;
  return result!;
}
