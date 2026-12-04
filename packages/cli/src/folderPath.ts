// ABOUTME: Checks the shape of Drops folder paths such as Clients/Northwind before any network request.
// ABOUTME: Trims and NFC-normalises each name as the server does; the server checks the names themselves.
import { DropsCliError } from './errors.js';
import { commandGuidance, type HelpCommandName } from './help.js';

export const TOP_LEVEL = '/';

function invalidFolderPath(path: string, message: string, command: HelpCommandName): DropsCliError {
  return new DropsCliError({
    code: 'invalid_folder_path',
    message,
    details: { path },
    guidance: commandGuidance(command),
    exitCode: 2,
  });
}

// Returns the path as the server stores it, or `/` for the top level when that is allowed.
export function normaliseFolderPath(path: string, command: HelpCommandName, allowTopLevel: boolean): string {
  if (path === TOP_LEVEL) {
    if (allowTopLevel) return TOP_LEVEL;
    throw invalidFolderPath(path, 'Provide a Drops folder path such as Clients/Northwind; the top level always exists.', command);
  }
  const names = path.split('/').map((name) => name.trim().normalize('NFC'));
  if (path.startsWith('/') || path.endsWith('/') || names.some((name) => name === '')) {
    throw invalidFolderPath(
      path,
      `A Drops folder path is names separated by single slashes, such as Clients/Northwind${allowTopLevel ? ', or / for the top level' : ''}.`,
      command,
    );
  }
  return names.join('/');
}
