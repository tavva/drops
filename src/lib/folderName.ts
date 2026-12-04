// ABOUTME: Folder name sanitisation — trims, NFC-normalises, bans control chars and slashes, caps at 64.
// ABOUTME: Also splits slash paths such as Clients/Northwind into cleaned names and orders such paths.
export class InvalidFolderName extends Error {
  constructor(reason: string) {
    super(`invalid folder name: ${reason}`);
    this.name = 'InvalidFolderName';
  }
}

export function cleanFolderName(raw: string): string {
  const trimmed = raw.trim().normalize('NFC');
  if (trimmed.length === 0) throw new InvalidFolderName('empty');
  if (trimmed.length > 64) throw new InvalidFolderName('too long');
  if (/[\x00-\x1f\x7f]/.test(trimmed)) throw new InvalidFolderName('control char');
  if (/[\/\\]/.test(trimmed)) throw new InvalidFolderName('slash not allowed');
  return trimmed;
}

export class InvalidFolderPath extends Error {
  constructor(reason: string) {
    super(`invalid folder path: ${reason}`);
    this.name = 'InvalidFolderPath';
  }
}

// Splits a slash path such as `Clients/Northwind` into cleaned folder names, outermost first.
// `/` or an empty path names the top level and gives no names.
export function parseFolderPath(raw: string): string[] {
  if (raw === '' || raw === '/') return [];
  if (raw.startsWith('/') || raw.endsWith('/')) throw new InvalidFolderPath('leading or trailing slash');
  return raw.split('/').map((segment) => {
    try {
      return cleanFolderName(segment);
    } catch (e) {
      if (e instanceof InvalidFolderName) throw new InvalidFolderPath(e.message);
      throw e;
    }
  });
}

const pathCollator = new Intl.Collator('en');

// Orders folder paths name by name, so every folder sits directly above its subfolders.
export function compareFolderPaths(a: string, b: string): number {
  const left = a.split('/');
  const right = b.split('/');
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const order = pathCollator.compare(left[i]!, right[i]!);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}
