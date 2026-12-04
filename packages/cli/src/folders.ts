// ABOUTME: Orchestrates Drops folder creation and listing, and moving drops between Drops folders.
// ABOUTME: Checks paths and drop references before credential lookup and keeps credentials origin-bound.
import {
  DropsApiClient,
  type DropsFolderCreateResult,
  type DropsFolderListResult,
  type DropsMoveResult,
  type MoveDropOptions,
} from './api.js';
import { authenticatedInstance, createCredentialStore, type CredentialDependencies } from './credentials.js';
import { normaliseFolderPath } from './folderPath.js';
import { resolveInstance } from './instance.js';
import { parseDropReference } from './reference.js';

export interface FolderApi {
  listFolders(origin: string, token: string): Promise<DropsFolderListResult>;
  createFolder(origin: string, token: string, path: string): Promise<DropsFolderCreateResult>;
  moveDrop(origin: string, token: string, options: MoveDropOptions): Promise<DropsMoveResult>;
}

export interface FolderDependencies extends CredentialDependencies {
  api: FolderApi;
}

export function createFolderDependencies(): FolderDependencies {
  return { api: new DropsApiClient(), store: createCredentialStore(), resolveInstance };
}

interface InstanceOptions {
  cwd: string;
  instance?: string;
}

export async function createFolder(
  options: InstanceOptions & { path: string },
  dependencies: FolderDependencies = createFolderDependencies(),
): Promise<DropsFolderCreateResult> {
  const path = normaliseFolderPath(options.path, 'folder create', false);
  const { origin, token } = await authenticatedInstance(options, dependencies, 'creating Drops folders');
  return dependencies.api.createFolder(origin, token, path);
}

export async function listFolders(
  options: InstanceOptions,
  dependencies: FolderDependencies = createFolderDependencies(),
): Promise<DropsFolderListResult> {
  const { origin, token } = await authenticatedInstance(options, dependencies, 'listing Drops folders');
  return dependencies.api.listFolders(origin, token);
}

export async function moveDrop(
  options: InstanceOptions & { reference: string; path: string },
  dependencies: FolderDependencies = createFolderDependencies(),
): Promise<DropsMoveResult> {
  const reference = parseDropReference(options.reference, 'drops move preview Clients/Northwind');
  const path = normaliseFolderPath(options.path, 'move', true);
  const { origin, token } = await authenticatedInstance(options, dependencies, 'moving drops');
  return dependencies.api.moveDrop(origin, token, { ...reference, path });
}
