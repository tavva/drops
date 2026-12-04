// ABOUTME: Parses the exact drops deploy command shape and invokes deployment orchestration.
// ABOUTME: Produces stable usage errors for missing paths, duplicate paths and flags, and missing names.
import { parseArgs } from 'node:util';

import { deploy, type DeployDependencies } from '../deploy.js';
import { argumentErrorMessage, commandUsageError } from '../help.js';

export interface ParsedDeployArguments {
  path: string;
  name: string;
  folder?: string;
  instance?: string;
  json: boolean;
}

export function parseDeployArguments(argv: string[]): ParsedDeployArguments {
  const nameOccurrences = argv.filter((argument) => argument === '--name' || argument.startsWith('--name=')).length;
  if (nameOccurrences > 1) throw commandUsageError('deploy', 'Provide --name exactly once.');
  const folderOccurrences = argv.filter((argument) => argument === '--folder' || argument.startsWith('--folder=')).length;
  if (folderOccurrences > 1) throw commandUsageError('deploy', 'Provide --folder at most once.');
  const instanceOccurrences = argv.filter(
    (argument) => argument === '--instance' || argument.startsWith('--instance='),
  ).length;
  if (instanceOccurrences > 1) throw commandUsageError('deploy', 'Provide --instance at most once.');

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        name: { type: 'string' },
        folder: { type: 'string' },
        instance: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    if (error instanceof TypeError) throw commandUsageError('deploy', argumentErrorMessage(error));
    throw error;
  }

  if (parsed.positionals.length === 0) {
    throw commandUsageError('deploy', 'Provide one source path and the required --name.');
  }
  if (parsed.positionals.length !== 1) throw commandUsageError('deploy', 'Provide exactly one source path.');
  if (parsed.values.name === undefined) throw commandUsageError('deploy', 'Provide the required --name.');
  return {
    path: parsed.positionals[0]!,
    name: parsed.values.name,
    ...(parsed.values.folder === undefined ? {} : { folder: parsed.values.folder }),
    ...(parsed.values.instance === undefined ? {} : { instance: parsed.values.instance }),
    json: parsed.values.json,
  };
}

export interface RunDeployCommandOptions extends ParsedDeployArguments {
  cwd: string;
  onProgress: (uploadedBytes: number, totalBytes: number) => void;
  onWarning: (message: string) => void;
}

export async function runDeployCommand(options: RunDeployCommandOptions, dependencies?: DeployDependencies) {
  return deploy(
    {
      cwd: options.cwd,
      path: options.path,
      name: options.name,
      folder: options.folder,
      instance: options.instance,
      onProgress: options.onProgress,
      onWarning: options.onWarning,
    },
    dependencies,
  );
}
