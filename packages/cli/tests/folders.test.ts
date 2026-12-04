// ABOUTME: Verifies the Drops folder commands: argument parsing, orchestration, path checks, and output.
// ABOUTME: Uses injected fakes so no keychain, network, or repository configuration is touched.
import { describe, expect, it, vi } from 'vitest';

import {
  parseFolderCreateArguments,
  parseFolderListArguments,
  parseMoveArguments,
  renderFolderCreated,
  renderFolderList,
  renderMoveResult,
} from '../src/commands/folder.js';
import { normaliseFolderPath } from '../src/folderPath.js';
import { createFolder, listFolders, moveDrop, type FolderDependencies } from '../src/folders.js';
import { runCli } from '../src/index.js';

const ORIGIN = 'https://drops.example.com';

function dependencies(overrides: Partial<FolderDependencies> = {}): FolderDependencies {
  return {
    api: {
      listFolders: vi.fn().mockResolvedValue({ instance: ORIGIN, folders: [{ path: 'Clients' }, { path: 'Clients/Northwind' }] }),
      createFolder: vi.fn().mockImplementation(async (_origin: string, _token: string, path: string) => (
        { instance: ORIGIN, path, created: true }
      )),
      moveDrop: vi.fn().mockImplementation(async (_origin: string, _token: string, options: { owner?: string; name: string; path: string }) => (
        { instance: ORIGIN, owner: options.owner ?? 'alice', name: options.name, folder: options.path === '/' ? null : options.path }
      )),
    },
    store: { get: vi.fn().mockResolvedValue('secret-token') },
    resolveInstance: vi.fn().mockResolvedValue(ORIGIN),
    ...overrides,
  };
}

async function invoke(argv: string[], deps: FolderDependencies) {
  const capture = { stdout: '', stderr: '' };
  const exitCode = await runCli(argv, {
    cwd: '/repo',
    stdout: { write: (value: string) => (capture.stdout += value) },
    stderr: { write: (value: string) => (capture.stderr += value) },
  }, undefined, { folders: deps });
  return { ...capture, exitCode };
}

describe('argument parsing', () => {
  it('parses folder create with one path and flags', () => {
    expect(parseFolderCreateArguments(['Clients/Northwind', '--instance', ORIGIN, '--json'])).toEqual({
      positionals: ['Clients/Northwind'], instance: ORIGIN, json: true,
    });
  });

  it('parses folder list without positionals', () => {
    expect(parseFolderListArguments(['--json'])).toEqual({ positionals: [], json: true });
  });

  it('parses move with a reference and a path', () => {
    expect(parseMoveArguments(['alice/site', '/'])).toEqual({ positionals: ['alice/site', '/'], json: false });
  });

  it.each([
    [() => parseFolderCreateArguments([]), 'Provide one Drops folder path'],
    [() => parseFolderCreateArguments(['a', 'b']), 'Provide one Drops folder path'],
    [() => parseFolderListArguments(['Clients']), 'takes no arguments'],
    [() => parseMoveArguments(['site']), 'Provide a drop name or owner/name and a Drops folder path'],
    [() => parseMoveArguments(['site', 'a', 'b']), 'Provide a drop name or owner/name and a Drops folder path'],
    [() => parseMoveArguments(['site', 'a', '--unknown']), 'Invalid arguments'],
    [() => parseFolderListArguments(['--instance', ORIGIN, '--instance', ORIGIN]), '--instance at most once'],
  ])('rejects invalid arguments %#', (parse, message) => {
    expect(parse).toThrow(expect.objectContaining({ code: 'usage_error', exitCode: 2, message: expect.stringContaining(message) }));
  });
});

describe('normaliseFolderPath', () => {
  it('trims and NFC-normalises each name as the server does', () => {
    expect(normaliseFolderPath(' Clients / Café ', 'move', true)).toBe('Clients/Café');
  });

  it('keeps / for the top level only where it is allowed', () => {
    expect(normaliseFolderPath('/', 'move', true)).toBe('/');
    expect(() => normaliseFolderPath('/', 'folder create', false)).toThrow(expect.objectContaining({
      code: 'invalid_folder_path',
      message: expect.stringContaining('the top level always exists'),
      exitCode: 2,
    }));
  });

  it.each(['', '/Clients', 'Clients/', 'a//b', 'a/ /b', '//'])('rejects %j', (path) => {
    expect(() => normaliseFolderPath(path, 'move', true)).toThrow(expect.objectContaining({
      code: 'invalid_folder_path',
      details: { path },
      guidance: expect.objectContaining({ usage: 'drops move <name|owner/name> <path> [--instance <origin>] [--json]' }),
      exitCode: 2,
    }));
  });
});

describe('orchestration', () => {
  it('creates a folder by its normalised path with the stored credential', async () => {
    const deps = dependencies();
    await expect(createFolder({ cwd: '/repo', path: 'Clients / Northwind' }, deps)).resolves.toMatchObject({
      path: 'Clients/Northwind',
    });
    expect(deps.resolveInstance).toHaveBeenCalledWith({ cwd: '/repo', explicit: undefined });
    expect(deps.api.createFolder).toHaveBeenCalledWith(ORIGIN, 'secret-token', 'Clients/Northwind');
  });

  it('rejects an invalid path before resolving the instance', async () => {
    const deps = dependencies();
    await expect(createFolder({ cwd: '/repo', path: 'a//b' }, deps)).rejects.toMatchObject({ code: 'invalid_folder_path' });
    expect(deps.resolveInstance).not.toHaveBeenCalled();
  });

  it('lists folders for an explicit instance', async () => {
    const deps = dependencies();
    await listFolders({ cwd: '/repo', instance: 'https://drops.other.example' }, deps);
    expect(deps.resolveInstance).toHaveBeenCalledWith({ cwd: '/repo', explicit: 'https://drops.other.example' });
    expect(deps.api.listFolders).toHaveBeenCalledWith(ORIGIN, 'secret-token');
  });

  it('moves the caller\'s own drop without an owner, and another owner\'s drop with one', async () => {
    const deps = dependencies();
    await moveDrop({ cwd: '/repo', reference: 'site', path: 'Clients' }, deps);
    expect(deps.api.moveDrop).toHaveBeenCalledWith(ORIGIN, 'secret-token', { name: 'site', path: 'Clients' });
    await moveDrop({ cwd: '/repo', reference: 'bob/report', path: '/' }, deps);
    expect(deps.api.moveDrop).toHaveBeenLastCalledWith(ORIGIN, 'secret-token', { owner: 'bob', name: 'report', path: '/' });
  });

  it('rejects an invalid drop reference before any network request', async () => {
    const deps = dependencies();
    await expect(moveDrop({ cwd: '/repo', reference: 'a/b/c', path: '/' }, deps)).rejects.toMatchObject({
      code: 'invalid_reference', exitCode: 2,
    });
    expect(deps.resolveInstance).not.toHaveBeenCalled();
  });

  it('requires an origin credential', async () => {
    const deps = dependencies({ store: { get: vi.fn().mockResolvedValue(null) } });
    await expect(listFolders({ cwd: '/repo' }, deps)).rejects.toMatchObject({ code: 'not_authenticated', exitCode: 3 });
    expect(deps.api.listFolders).not.toHaveBeenCalled();
  });
});

describe('rendering', () => {
  it('says whether a folder was created', () => {
    expect(renderFolderCreated({ instance: ORIGIN, path: 'Clients', created: true })).toBe('Created Drops folder Clients');
    expect(renderFolderCreated({ instance: ORIGIN, path: 'Clients', created: false })).toBe('Drops folder Clients already exists');
  });

  it('prints one folder path per line', () => {
    expect(renderFolderList({ instance: ORIGIN, folders: [{ path: 'Clients' }, { path: 'Clients/Northwind' }] }))
      .toBe('Clients\nClients/Northwind');
    expect(renderFolderList({ instance: ORIGIN, folders: [] })).toBe(`No Drops folders on ${ORIGIN}`);
  });

  it('names the destination of a move', () => {
    expect(renderMoveResult({ instance: ORIGIN, owner: 'alice', name: 'site', folder: 'Clients' }))
      .toBe('Moved alice/site to Drops folder Clients');
    expect(renderMoveResult({ instance: ORIGIN, owner: 'alice', name: 'site', folder: null }))
      .toBe('Moved alice/site to the top level');
  });
});

describe('dispatch', () => {
  it('prints one JSON document for folder create', async () => {
    const result = await invoke(['folder', 'create', 'Clients/Northwind', '--json'], dependencies());
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ instance: ORIGIN, path: 'Clients/Northwind', created: true });
    expect(result.stderr).toBe('');
  });

  it('prints folder paths for humans', async () => {
    const result = await invoke(['folder', 'list'], dependencies());
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('Clients\nClients/Northwind\n');
  });

  it('prints the move result for humans and as JSON', async () => {
    const human = await invoke(['move', 'bob/report', 'Clients'], dependencies());
    expect(human.stdout).toBe('Moved bob/report to Drops folder Clients\n');
    const json = await invoke(['move', 'site', '/', '--json'], dependencies());
    expect(JSON.parse(json.stdout)).toEqual({ instance: ORIGIN, owner: 'alice', name: 'site', folder: null });
  });

  it.each([[['folder']], [['folder', 'delete', 'Clients']]])('rejects an unknown folder subcommand %j', async (argv) => {
    const result = await invoke([...argv, '--json'], dependencies());
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: { code: 'usage_error', message: 'The folder command supports folder create and folder list.' },
    });
  });
});
