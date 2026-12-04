// ABOUTME: Defines one agent-readable command catalogue and renders equivalent human help.
// ABOUTME: Parses root and focused help before strict command argument parsing runs.
import { DropsCliError, type DropsCliErrorGuidance } from './errors.js';

export interface HelpField {
  syntax: string;
  description: string;
}

export interface CommandHelp {
  name: HelpCommandName;
  summary: string;
  usage: string;
  arguments: HelpField[];
  options: HelpField[];
  examples: string[];
  notes: string[];
}

export type HelpCommandName =
  | 'login'
  | 'init'
  | 'deploy'
  | 'list'
  | 'view'
  | 'open'
  | 'pull'
  | 'folder create'
  | 'folder list'
  | 'move'
  | 'auth status'
  | 'logout';

export interface RootHelpValue extends Record<string, unknown> {
  helpVersion: 1;
  cli: 'drops';
  summary: string;
  quickStart: string[];
  commands: CommandHelp[];
}

export interface CommandHelpValue extends Record<string, unknown> {
  helpVersion: 1;
  cli: 'drops';
  command: CommandHelp;
}

export interface HelpRequest {
  command?: HelpCommandName;
}

const SUMMARY = 'Publish local files, folders, and zip archives to authenticated Drops instances.';

const QUICK_START = [
  'drops init --instance https://drops.example.com',
  'drops login',
  'drops deploy ./dist --name preview',
];

const COMMANDS: CommandHelp[] = [
  {
    name: 'login',
    summary: 'Authorise this device for one exact Drops instance using the browser.',
    usage: 'drops login [origin] [--instance <origin>] [--json]',
    arguments: [{ syntax: '[origin]', description: 'Exact HTTPS app origin, such as https://drops.example.com.' }],
    options: [
      { syntax: '--instance <origin>', description: 'Override the nearest repository .drops.json instance.' },
      { syntax: '--json', description: 'Write exactly one machine-readable result to stdout.' },
      { syntax: '--help', description: 'Show this command help.' },
    ],
    examples: [
      'drops login',
      'drops login https://drops.example.com',
      'drops login --instance https://drops.other.example --json',
    ],
    notes: [
      'Without an origin the nearest repository .drops.json is used, and the chosen origin is printed before the browser opens.',
      'The browser URL is also printed for copy and paste. On a headless server, forward the printed callback port over SSH before opening it locally.',
      'Credentials are stored separately for each exact origin: macOS Keychain on Mac, or owner-only files on Linux.',
    ],
  },
  {
    name: 'init',
    summary: 'Save a secret-free default Drops instance in the current repository.',
    usage: 'drops init --instance <origin> [--force] [--json]',
    arguments: [],
    options: [
      { syntax: '--instance <origin>', description: 'Exact HTTPS app origin to write to .drops.json.' },
      { syntax: '--force', description: 'Replace an existing .drops.json file.' },
      { syntax: '--json', description: 'Write exactly one machine-readable result to stdout.' },
      { syntax: '--help', description: 'Show this command help.' },
    ],
    examples: [
      'drops init --instance https://drops.example.com',
      'drops init --instance https://drops.other.example --force',
    ],
    notes: ['Commit .drops.json if agents in the repository should share this default instance.'],
  },
  {
    name: 'deploy',
    summary: 'Package and atomically publish one local file, folder, or zip archive.',
    usage: 'drops deploy <path> --name <name> [--folder <path>] [--instance <origin>] [--json]',
    arguments: [{ syntax: '<path>', description: 'Local file, directory, or zip archive to publish.' }],
    options: [
      { syntax: '--name <name>', description: 'Required stable drop slug; redeploying replaces it atomically.' },
      {
        syntax: '--folder <path>',
        description: 'File the drop in this existing Drops folder (as on the dashboard), such as Clients/Northwind, or / for the top level.',
      },
      { syntax: '--instance <origin>', description: 'Override the nearest repository .drops.json instance.' },
      { syntax: '--json', description: 'Write exactly one machine-readable result to stdout.' },
      { syntax: '--help', description: 'Show this command help.' },
    ],
    examples: [
      'drops deploy ./dist --name preview',
      'drops deploy ./storybook-static --name design-system --instance https://drops.other.example',
      'drops deploy ./site.zip --name release --json',
      'drops deploy ./dist --name preview --folder Clients/Northwind',
    ],
    notes: [
      'Run drops login <origin> before the first deployment to an instance.',
      '--instance takes precedence over the repository default.',
      '--folder names a Drops folder on the instance, not a local directory. It must already exist: create it with drops folder create. Without --folder a redeployed drop stays in its current Drops folder.',
    ],
  },
  {
    name: 'list',
    summary: 'List your drops, every drop you can view, or one drop’s files.',
    usage: 'drops list [name|owner/name] [--all] [--instance <origin>] [--json]',
    arguments: [{
      syntax: '[name|owner/name]',
      description: 'Optional drop reference; lists that drop’s files with sizes. A bare name is your own drop.',
    }],
    options: [
      { syntax: '--all', description: 'List every drop you can view, shown as owner/name.' },
      { syntax: '--instance <origin>', description: 'Override the nearest repository .drops.json instance.' },
      { syntax: '--json', description: 'Write exactly one machine-readable result to stdout.' },
      { syntax: '--help', description: 'Show this command help.' },
    ],
    examples: [
      'drops list',
      'drops list --all',
      'drops list preview',
      'drops list alice/report --json',
    ],
    notes: [
      'Without --all only drops you own are listed.',
      'Each drop shows the Drops folder it is filed in on the dashboard, or / at the top level; --json gives folder as a path, or null at the top level.',
      'Only drops you can view in the browser are listed or readable.',
      'Run drops login <origin> before listing an instance.',
    ],
  },
  {
    name: 'view',
    summary: 'Read an existing drop’s entry point or a specific file in the terminal.',
    usage: 'drops view <name|owner/name> [path] [--instance <origin>] [--json]',
    arguments: [
      { syntax: '<name|owner/name>', description: 'Your drop name, or an owner/name shared with you.' },
      { syntax: '[path]', description: 'Relative file or directory path; defaults to the drop’s entry point.' },
    ],
    options: [
      { syntax: '--instance <origin>', description: 'Override the nearest repository .drops.json instance.' },
      { syntax: '--json', description: 'Return content and metadata; binary content is base64 encoded.' },
      { syntax: '--help', description: 'Show this command help.' },
    ],
    examples: ['drops view preview', 'drops view preview assets/app.js', 'drops view alice/report --json'],
    notes: [
      'Uses the saved CLI login and the same viewing permissions as the browser.',
      'Text is printed as source. Files up to 10 MiB are supported; use drops open for larger files.',
    ],
  },
  {
    name: 'open',
    summary: 'Open an existing drop in a browser using your CLI login.',
    usage: 'drops open <name|owner/name> [path] [--instance <origin>] [--no-browser] [--json]',
    arguments: [
      { syntax: '<name|owner/name>', description: 'Your drop name, or an owner/name shared with you.' },
      { syntax: '[path]', description: 'Relative file or directory path; defaults to the drop root.' },
    ],
    options: [
      { syntax: '--instance <origin>', description: 'Override the nearest repository .drops.json instance.' },
      { syntax: '--no-browser', description: 'Return a private browser URL without launching a browser.' },
      { syntax: '--json', description: 'Return the canonical URL, private openUrl, and its lifetime.' },
      { syntax: '--help', description: 'Show this command help.' },
    ],
    examples: ['drops open preview', 'drops open alice/report', 'drops open preview --no-browser --json'],
    notes: [
      'The private openUrl grants access as you to this drop and must be opened within 60 seconds. Do not share it.',
      'On a headless machine, copy the private URL into your local browser; no SSH tunnel is needed.',
      'Browser access is scoped to this drop and ends when the CLI credential is revoked.',
    ],
  },
  {
    name: 'pull',
    summary: 'Download every file of a drop you can view into a local directory.',
    usage: 'drops pull <name|owner/name> [dir] [--instance <origin>] [--json]',
    arguments: [
      { syntax: '<name|owner/name>', description: 'Your drop name, or an owner/name shared with you.' },
      { syntax: '[dir]', description: 'Destination directory; defaults to ./<name>. It must be missing or empty.' },
    ],
    options: [
      { syntax: '--instance <origin>', description: 'Override the nearest repository .drops.json instance.' },
      { syntax: '--json', description: 'Write exactly one machine-readable result to stdout.' },
      { syntax: '--help', description: 'Show this command help.' },
    ],
    examples: ['drops pull preview', 'drops pull alice/report ./report --json'],
    notes: [
      'Only drops you can view in the browser are readable.',
      'The directory appears only once every file has arrived; a failed pull leaves nothing behind.',
      'If the drop is redeployed during the pull, the pull restarts once with the new version.',
    ],
  },
  {
    name: 'folder create',
    summary: 'Create a Drops folder (as on the dashboard) and any missing parent folders.',
    usage: 'drops folder create <path> [--instance <origin>] [--json]',
    arguments: [{
      syntax: '<path>',
      description: 'Drops folder path with names separated by /, such as Clients/Northwind.',
    }],
    options: [
      { syntax: '--instance <origin>', description: 'Override the nearest repository .drops.json instance.' },
      { syntax: '--json', description: 'Write exactly one machine-readable result to stdout.' },
      { syntax: '--help', description: 'Show this command help.' },
    ],
    examples: [
      'drops folder create Clients/Northwind',
      'drops folder create "Client work/2026" --json',
    ],
    notes: [
      'Drops folders are shared by everyone on the instance and are not local directories.',
      'Creating a folder that already exists succeeds without change; --json reports created as false.',
      'Folder names are 1–64 characters with no slashes or control characters.',
    ],
  },
  {
    name: 'folder list',
    summary: 'List every Drops folder on the instance by its full path.',
    usage: 'drops folder list [--instance <origin>] [--json]',
    arguments: [],
    options: [
      { syntax: '--instance <origin>', description: 'Override the nearest repository .drops.json instance.' },
      { syntax: '--json', description: 'Write exactly one machine-readable result to stdout.' },
      { syntax: '--help', description: 'Show this command help.' },
    ],
    examples: ['drops folder list', 'drops folder list --json'],
    notes: ['Empty Drops folders are listed too. Each folder appears directly above its subfolders.'],
  },
  {
    name: 'move',
    summary: 'Move a drop into a Drops folder, or back to the top level.',
    usage: 'drops move <name|owner/name> <path> [--instance <origin>] [--json]',
    arguments: [
      { syntax: '<name|owner/name>', description: 'Your drop name, or an owner/name you can view.' },
      { syntax: '<path>', description: 'Existing Drops folder path such as Clients/Northwind, or / for the top level.' },
    ],
    options: [
      { syntax: '--instance <origin>', description: 'Override the nearest repository .drops.json instance.' },
      { syntax: '--json', description: 'Write exactly one machine-readable result to stdout.' },
      { syntax: '--help', description: 'Show this command help.' },
    ],
    examples: [
      'drops move preview Clients/Northwind',
      'drops move alice/report Reports --json',
      'drops move preview /',
    ],
    notes: [
      'As on the dashboard, you can move any drop you can view, including other people\'s.',
      'The Drops folder must already exist: create it with drops folder create.',
    ],
  },
  {
    name: 'auth status',
    summary: 'Check whether the selected instance credential is present and valid.',
    usage: 'drops auth status [origin] [--instance <origin>] [--json]',
    arguments: [{ syntax: '[origin]', description: 'Optional exact instance origin.' }],
    options: [
      { syntax: '--instance <origin>', description: 'Select an instance instead of repository configuration.' },
      { syntax: '--json', description: 'Write exactly one machine-readable result to stdout.' },
      { syntax: '--help', description: 'Show this command help.' },
    ],
    examples: [
      'drops auth status',
      'drops auth status https://drops.example.com',
      'drops auth status --instance https://drops.other.example --json',
    ],
    notes: ['A revoked credential is removed from local storage when the server reports it invalid.'],
  },
  {
    name: 'logout',
    summary: 'Revoke and remove the credential for one exact Drops instance.',
    usage: 'drops logout [origin] [--instance <origin>] [--json]',
    arguments: [{ syntax: '[origin]', description: 'Optional exact instance origin.' }],
    options: [
      { syntax: '--instance <origin>', description: 'Select an instance instead of repository configuration.' },
      { syntax: '--json', description: 'Write exactly one machine-readable result to stdout.' },
      { syntax: '--help', description: 'Show this command help.' },
    ],
    examples: [
      'drops logout',
      'drops logout https://drops.example.com',
      'drops logout --instance https://drops.other.example --json',
    ],
    notes: ['The server token is revoked before the local credential is deleted.'],
  },
];

const COMMAND_NAME_WIDTH = Math.max(...COMMANDS.map((item) => item.name.length)) + 1;

function commandNamed(value: string): HelpCommandName | undefined {
  return COMMANDS.find((command) => command.name === value)?.name;
}

function command(value: HelpCommandName): CommandHelp {
  return COMMANDS.find((candidate) => candidate.name === value)!;
}

export function parseHelpRequest(argv: string[]): HelpRequest | null {
  const args = argv.filter((argument) => argument !== '--json');
  if (args.length === 0 || (args.length === 1 && (args[0] === '--help' || args[0] === 'help'))) return {};

  let commandTokens: string[] | null = null;
  if (args[0] === 'help') commandTokens = args.slice(1);
  else if (args.at(-1) === '--help') commandTokens = args.slice(0, -1);
  if (commandTokens === null) return null;

  const name = commandNamed(commandTokens.join(' '));
  return name === undefined ? null : { command: name };
}

export function rootHelpValue(): RootHelpValue {
  return { helpVersion: 1, cli: 'drops', summary: SUMMARY, quickStart: [...QUICK_START], commands: COMMANDS };
}

export function commandHelpValue(name: HelpCommandName): CommandHelpValue {
  return { helpVersion: 1, cli: 'drops', command: command(name) };
}

export function commandGuidance(name: HelpCommandName): DropsCliErrorGuidance {
  const item = command(name);
  return {
    usage: item.usage,
    hint: `Run drops ${item.name} --help for full command details.`,
    examples: [item.examples[0]!],
  };
}

export function commandUsageError(name: HelpCommandName, message: string): DropsCliError {
  return new DropsCliError({
    code: 'usage_error',
    message,
    guidance: commandGuidance(name),
    exitCode: 2,
  });
}

export function rootGuidance(): DropsCliErrorGuidance {
  return {
    usage: 'drops <command> [options]',
    hint: 'Run drops --help for human help or drops help --json for the command catalogue.',
    examples: ['drops --help', 'drops help --json'],
  };
}

export function argumentErrorMessage(error: TypeError): string {
  const message = error.message.split('. To specify a positional argument starting with')[0] ?? error.message;
  return `Invalid arguments: ${message.replace(/\.$/u, '')}.`;
}

function renderFields(title: string, fields: HelpField[]): string[] {
  if (fields.length === 0) return [];
  return [title, ...fields.map((field) => `  ${field.syntax.padEnd(22)} ${field.description}`), ''];
}

export function renderRootHelp(): string {
  return [
    'Drops CLI',
    SUMMARY,
    '',
    'Usage: drops <command> [options]',
    '',
    'Quick start:',
    ...QUICK_START.map((example) => `  ${example}`),
    '',
    'Commands:',
    ...COMMANDS.map((item) => `  ${item.name.padEnd(COMMAND_NAME_WIDTH)} ${item.summary}`),
    '',
    'Run drops <command> --help for command details.',
    'For machine-readable help: drops help --json',
  ].join('\n');
}

export function renderCommandHelp(name: HelpCommandName): string {
  const item = command(name);
  return [
    `drops ${item.name} — ${item.summary}`,
    '',
    `Usage: ${item.usage}`,
    '',
    ...renderFields('Arguments:', item.arguments),
    ...renderFields('Options:', item.options),
    'Examples:',
    ...item.examples.map((example) => `  ${example}`),
    '',
    'Notes:',
    ...item.notes.map((note) => `  ${note}`),
  ].join('\n');
}
