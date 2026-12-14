// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { inPlaceTree, disconnectFolder } from '@/services/inPlaceFolders';
import { saveLibraryBooks } from '@/services/libraryService';
import { safeLoadJSON, safeSaveJSON } from '@/services/persistence';
import { getFolderImportGroupName } from '@/utils/path';
import type { Book } from '@/types/book';
import type { FileSystem } from '@/types/system';
import type { SystemSettings } from '@/types/settings';

vi.mock('@/services/persistence', () => ({ safeLoadJSON: vi.fn(), safeSaveJSON: vi.fn() }));
const book = (hash: string, filePath?: string) => ({ hash, filePath, title: hash }) as Book;
const settings = {
  externalLibraryFolders: ['/Books/', '/Books/LN', '/Comics'],
  autoImportFolders: ['/Books', '/Books/LN', '/Comics'],
  autoImportFlattenFolders: ['/Books/LN', '/Comics'],
  autoImportFolderFormats: { '/Books': ['epub'], '/Books/LN': ['epub'], '/Comics': ['cbz'] },
  localBooksDir: '/Books/app',
} as unknown as SystemSettings;
const novel = book('a', '/Books/LN/JP/物語/05/01.epub');
const other = book('b', '/Books/root.pdf');
const unrelated = [
  book('c', '/Bookshelf/book.epub'),
  book('d', '/Books/app/hash/book.epub'),
  book('e'),
  { ...book('f', '/Books/gone.epub'), deletedAt: 1 },
];
describe('in-place library management', () => {
  it('mirrors deep folders under a root even when a picker supplies a trailing slash', () => {
    expect(getFolderImportGroupName(novel.filePath!, '/Books/')).toBe('Books/LN/JP/物語/05');
    const tree = inPlaceTree([novel, other, ...unrelated], settings, 'android');
    expect(tree.books).toEqual([novel, other]);
    expect(tree.children.map((f) => f.path)).toEqual(['/Books', '/Comics']);
    const ln = tree.children[0]!.children[0]!;
    expect(ln.books).toEqual([novel]);
    expect(ln.children[0]!.children[0]!.children[0]!.path).toBe('/Books/LN/JP/物語/05');
  });
  it('preserves platform casing and distinguishes siblings', () => {
    const books = [book('A', 'C:\\books\\JP\\book.epub'), book('B', 'C:\\Books2\\notes.epub')];
    const roots = { ...settings, externalLibraryFolders: ['C:\\Books'] };
    expect(inPlaceTree(books, roots, 'windows').books).toEqual([books[0]]);
    expect(inPlaceTree(books, roots, 'android').books).toEqual([]);
  });
  it('stops overlapping watchers and keeps other roots', () => {
    expect(disconnectFolder(settings, '/Books/LN', 'ios')).toMatchObject({
      externalLibraryFolders: ['/Books/', '/Comics'],
      autoImportFolders: ['/Comics'],
      autoImportFlattenFolders: ['/Comics'],
      autoImportFolderFormats: { '/Comics': ['cbz'] },
    });
    expect(disconnectFolder(settings, '', 'android')).toMatchObject({
      externalLibraryFolders: [],
      autoImportFolders: [],
      autoImportFlattenFolders: [],
      autoImportFolderFormats: {},
    });
  });
  it('clears the confirmed folder without reviving a book deleted in another window', async () => {
    const deleted = { ...other, updatedAt: 3, deletedAt: 3 };
    vi.mocked(safeLoadJSON).mockResolvedValue([novel, deleted]);
    await saveLibraryBooks({} as FileSystem, [{ ...other, updatedAt: 1 }], {
      forgetInPlace: new Map([[novel.hash, novel.filePath!]]),
    });
    expect(vi.mocked(safeSaveJSON).mock.calls.at(-1)?.[3]).toEqual([deleted]);
  });
  it('drops only confirmed hash and path pairs from disk and never drops a changed source', async () => {
    const changed = book('b', '/Outside/root.pdf');
    vi.mocked(safeLoadJSON).mockResolvedValue([novel, changed, ...unrelated]);
    await saveLibraryBooks({} as FileSystem, [], {
      forgetInPlace: new Map([
        ['a', novel.filePath!],
        ['b', other.filePath!],
      ]),
    });
    expect(vi.mocked(safeSaveJSON).mock.calls.at(-1)?.[3]).toEqual([changed, ...unrelated]);
  });
});

it('freezes a confirmation to the source paths the user reviewed', () => {
  const mutable = { ...novel };
  const snapshot = inPlaceTree([mutable], settings, 'android');
  mutable.filePath = '/Books/elsewhere.epub';
  expect(snapshot.books[0]?.filePath).toBe(novel.filePath);
});

it('keeps a managed copy even when an older import left a source path behind', async () => {
  const { confirmedInPlacePaths } = await import('@/services/inPlaceFolders');
  const exists = vi.fn(async (path: string) => path.startsWith('b/'));
  const candidates = [novel, other].map((entry) => ({ ...entry, format: 'EPUB' as const }));
  const result = await confirmedInPlacePaths(candidates, exists);
  expect(result).toEqual(new Map([[novel.hash, novel.filePath]]));
  expect(exists).toHaveBeenCalledWith('b/b.epub', 'Books');
});
