// ABOUTME: Verifies that the installed CLI teaches its workflow without repository documentation.
// ABOUTME: Covers equivalent human and machine-readable root and command help entry points.
import { describe, expect, it } from 'vitest';

import { runCli } from '../src/index.js';

interface Capture {
  stdout: string;
  stderr: string;
}

async function invoke(argv: string[]): Promise<Capture & { exitCode: number }> {
  const capture: Capture = { stdout: '', stderr: '' };
  const exitCode = await runCli(argv, {
    cwd: '/repo',
    stdout: { write: (value) => (capture.stdout += value) },
    stderr: { write: (value) => (capture.stderr += value) },
  });
  return { ...capture, exitCode };
}

describe('root help', () => {
  it.each([{ argv: [] }, { argv: ['--help'] }, { argv: ['help'] }])('prints a complete human quick start for $argv', async ({ argv }) => {
    const result = await invoke(argv);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('Drops CLI');
    expect(result.stdout).toContain('Quick start:');
    expect(result.stdout).toContain('drops init --instance https://drops.example.com');
    expect(result.stdout).toContain('drops login\n');
    expect(result.stdout).toContain('drops deploy ./dist --name preview');
    for (const command of [
      'login', 'init', 'deploy', 'list', 'view', 'open', 'pull', 'folder create', 'folder list', 'move', 'auth status', 'logout',
    ]) {
      expect(result.stdout).toContain(command);
    }
    expect(result.stdout).toContain('drops help --json');
  });

  it.each([{ argv: ['help', '--json'] }, { argv: ['--help', '--json'] }, { argv: ['--json'] }])(
    'returns the versioned command catalogue for $argv',
    async ({ argv }) => {
      const result = await invoke(argv);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');
      const help = JSON.parse(result.stdout);
      expect(help).toMatchObject({ helpVersion: 1, cli: 'drops' });
      expect(help.quickStart).toEqual([
        'drops init --instance https://drops.example.com',
        'drops login',
        'drops deploy ./dist --name preview',
      ]);
      expect(help.commands[0]).toMatchObject({
        name: 'login',
        usage: 'drops login [origin] [--instance <origin>] [--json]',
        notes: expect.arrayContaining([expect.stringContaining('.drops.json')]),
      });
      expect(help.commands.map((command: { name: string }) => command.name)).toEqual([
        'login',
        'init',
        'deploy',
        'list',
        'view',
        'open',
        'pull',
        'folder create',
        'folder list',
        'move',
        'auth status',
        'logout',
      ]);
      expect(help.commands[3]).toMatchObject({
        name: 'list',
        usage: 'drops list [name|owner/name] [--all] [--instance <origin>] [--json]',
      });
      expect(help.commands[6]).toMatchObject({
        name: 'pull',
        usage: 'drops pull <name|owner/name> [dir] [--instance <origin>] [--json]',
        notes: expect.arrayContaining([expect.stringContaining('can view in the browser')]),
      });
      expect(help.commands[2]).toMatchObject({
        name: 'deploy',
        usage: 'drops deploy <path> --name <name> [--folder <path>] [--instance <origin>] [--json]',
      });
      expect(help.commands[2].options).toContainEqual({
        syntax: '--folder <path>',
        description: expect.stringContaining('Drops folder'),
      });
      expect(help.commands.slice(7, 10)).toEqual([
        expect.objectContaining({ name: 'folder create', usage: 'drops folder create <path> [--instance <origin>] [--json]' }),
        expect.objectContaining({ name: 'folder list', usage: 'drops folder list [--instance <origin>] [--json]' }),
        expect.objectContaining({ name: 'move', usage: 'drops move <name|owner/name> <path> [--instance <origin>] [--json]' }),
      ]);
      expect(help.commands[2].options.length).toBeGreaterThan(0);
      expect(help.commands[2].examples.length).toBeGreaterThan(0);
    },
  );
});

describe('command help', () => {
  it.each([
    [['deploy', '--help'], 'deploy'],
    [['help', 'deploy'], 'deploy'],
    [['auth', 'status', '--help'], 'auth status'],
    [['help', 'auth', 'status'], 'auth status'],
    [['list', '--help'], 'list'],
    [['view', '--help'], 'view'],
    [['help', 'view'], 'view'],
    [['open', '--help'], 'open'],
    [['help', 'open'], 'open'],
    [['pull', '--help'], 'pull'],
    [['help', 'pull'], 'pull'],
    [['help', 'list'], 'list'],
    [['folder', 'create', '--help'], 'folder create'],
    [['help', 'folder', 'list'], 'folder list'],
    [['move', '--help'], 'move'],
    [['help', 'move'], 'move'],
    [['login', '--help'], 'login'],
    [['init', '--help'], 'init'],
    [['logout', '--help'], 'logout'],
  ] as const)('prints focused human help for %j', async (argv, command) => {
    const result = await invoke([...argv]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain(`drops ${command}`);
    expect(result.stdout).toContain('Usage:');
    expect(result.stdout).toContain('Options:');
    expect(result.stdout).toContain('Examples:');
    expect(result.stdout).not.toContain('Quick start:');
  });

  it.each([
    ['help', 'deploy', '--json'],
    ['deploy', '--help', '--json'],
  ])('returns one structured command document for %j', async (...argv) => {
    const result = await invoke(argv);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({
      helpVersion: 1,
      cli: 'drops',
      command: {
        name: 'deploy',
        summary: expect.any(String),
        usage: 'drops deploy <path> --name <name> [--folder <path>] [--instance <origin>] [--json]',
        arguments: expect.any(Array),
        options: expect.any(Array),
        examples: expect.any(Array),
        notes: expect.any(Array),
      },
    });
  });
});

describe('root help layout', () => {
  it('aligns every command summary, including two-word commands', async () => {
    const result = await invoke(['--help']);
    const lines = result.stdout.split('\n');
    const start = lines.indexOf('Commands:') + 1;
    const commandLines = lines.slice(start, lines.indexOf('', start));
    expect(commandLines).toHaveLength(12);
    expect(commandLines).toContainEqual(expect.stringMatching(/^ {2}folder create +Create a Drops folder/u));
    // Command names are lower case and every summary starts with a capital letter.
    expect(new Set(commandLines.map((line) => line.search(/[A-Z]/u))).size).toBe(1);
  });
});
