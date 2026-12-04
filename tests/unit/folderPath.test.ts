// ABOUTME: Unit tests for parsing slash folder paths and ordering them.
// ABOUTME: `/` or an empty path is the top level; empty segments and edge slashes are rejected.
import { describe, it, expect } from 'vitest';
import { compareFolderPaths, InvalidFolderPath, parseFolderPath } from '@/lib/folderName';

describe('parseFolderPath', () => {
  it('treats / and the empty path as the top level', () => {
    expect(parseFolderPath('/')).toEqual([]);
    expect(parseFolderPath('')).toEqual([]);
  });

  it('splits a nested path into names, outermost first', () => {
    expect(parseFolderPath('Clients/Northwind')).toEqual(['Clients', 'Northwind']);
    expect(parseFolderPath('Reports')).toEqual(['Reports']);
  });

  it('cleans each name the same way as a dashboard folder name', () => {
    expect(parseFolderPath(' Clients / North wind ')).toEqual(['Clients', 'North wind']);
    expect(parseFolderPath('Café')).toEqual(['Café']);
  });

  it('rejects empty segments', () => {
    expect(() => parseFolderPath('a//b')).toThrow(InvalidFolderPath);
    expect(() => parseFolderPath('a/ /b')).toThrow(InvalidFolderPath);
    expect(() => parseFolderPath(' ')).toThrow(InvalidFolderPath);
  });

  it('rejects leading and trailing slashes other than / alone', () => {
    expect(() => parseFolderPath('/Clients')).toThrow(InvalidFolderPath);
    expect(() => parseFolderPath('Clients/')).toThrow(InvalidFolderPath);
    expect(() => parseFolderPath('//')).toThrow(InvalidFolderPath);
  });

  it('rejects names that are invalid as folder names', () => {
    expect(() => parseFolderPath('a\\b')).toThrow(InvalidFolderPath);
    expect(() => parseFolderPath('a/\u0007')).toThrow(InvalidFolderPath);
    expect(() => parseFolderPath(`Clients/${'x'.repeat(65)}`)).toThrow(InvalidFolderPath);
  });
});

describe('compareFolderPaths', () => {
  it('puts each folder directly above its subfolders', () => {
    const paths = ['A B', 'A/Z', 'B', 'A', 'A/C/D', 'A/C'];
    expect(paths.sort(compareFolderPaths)).toEqual(['A', 'A/C', 'A/C/D', 'A/Z', 'A B', 'B']);
  });

  it('orders names alphabetically regardless of case', () => {
    expect(['beta', 'Alpha'].sort(compareFolderPaths)).toEqual(['Alpha', 'beta']);
  });
});
