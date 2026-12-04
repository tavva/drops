// ABOUTME: Parses the Drops folder commands (folder create, folder list, move) and renders their human output.
// ABOUTME: Each takes an exact number of positionals plus --instance and --json.
import { parseArgs } from 'node:util';

import type { DropsFolderCreateResult, DropsFolderListResult, DropsMoveResult } from '../api.js';
import { argumentErrorMessage, commandUsageError, type HelpCommandName } from '../help.js';

export interface ParsedFolderArguments {
  positionals: string[];
  instance?: string;
  json: boolean;
}

function parseFolderCommandArguments(
  command: HelpCommandName,
  argv: string[],
  positionalCount: number,
  positionalMessage: string,
): ParsedFolderArguments {
  const instanceOccurrences = argv.filter(
    (argument) => argument === '--instance' || argument.startsWith('--instance='),
  ).length;
  if (instanceOccurrences > 1) throw commandUsageError(command, 'Provide --instance at most once.');
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        instance: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    if (error instanceof TypeError) throw commandUsageError(command, argumentErrorMessage(error));
    throw error;
  }
  if (parsed.positionals.length !== positionalCount) throw commandUsageError(command, positionalMessage);
  return {
    positionals: parsed.positionals,
    ...(parsed.values.instance === undefined ? {} : { instance: parsed.values.instance }),
    json: parsed.values.json,
  };
}

export function parseFolderCreateArguments(argv: string[]): ParsedFolderArguments {
  return parseFolderCommandArguments('folder create', argv, 1, 'Provide one Drops folder path, such as Clients/Northwind.');
}

export function parseFolderListArguments(argv: string[]): ParsedFolderArguments {
  return parseFolderCommandArguments('folder list', argv, 0, 'The folder list command takes no arguments.');
}

export function parseMoveArguments(argv: string[]): ParsedFolderArguments {
  return parseFolderCommandArguments('move', argv, 2, 'Provide a drop name or owner/name and a Drops folder path, or / for the top level.');
}

export function renderFolderCreated(result: DropsFolderCreateResult): string {
  return result.created ? `Created Drops folder ${result.path}` : `Drops folder ${result.path} already exists`;
}

export function renderFolderList(result: DropsFolderListResult): string {
  if (result.folders.length === 0) return `No Drops folders on ${result.instance}`;
  return result.folders.map((folder) => folder.path).join('\n');
}

export function renderMoveResult(result: DropsMoveResult): string {
  const destination = result.folder === null ? 'the top level' : `Drops folder ${result.folder}`;
  return `Moved ${result.owner}/${result.name} to ${destination}`;
}
