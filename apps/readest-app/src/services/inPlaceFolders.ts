import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import { getLocalBookFilename } from '@/utils/book';
import { runWithConcurrency } from '@/utils/concurrency';
import type { OsPlatform, AppService } from '@/types/system';
import { normalizeFilePathForIndex } from './bookService';

export interface InPlaceFolder {
  path: string;
  /** Includes descendants, so the confirmation count is the exact scope. */
  books: Pick<Book, 'hash' | 'title' | 'filePath'>[];
  children: InPlaceFolder[];
}

const folder = (path: string): InPlaceFolder => ({ path, books: [], children: [] });
const within = (path: string, root: string) => path === root || path.startsWith(root + '/');

/** Mirror physical paths, independent of manual collection edits or flattened imports. */
export function inPlaceTree(books: Book[], settings: SystemSettings, platform?: OsPlatform) {
  const norm = (path: string) => normalizeFilePathForIndex(path, platform);
  const tree = folder('');
  const managed = norm(settings.localBooksDir || '');
  const roots = [...(settings.externalLibraryFolders ?? [])]
    .map((path) => normalizeFilePathForIndex(path))
    .filter(Boolean)
    .sort((a, b) => a.length - b.length);
  const nodes = new Map<string, InPlaceFolder>();
  for (const path of roots) {
    const key = norm(path);
    if ([...nodes.keys()].some((root) => within(key, root))) continue;
    const node = folder(path);
    nodes.set(key, node);
    tree.children.push(node);
  }
  for (const book of books) {
    if (book.deletedAt || !book.filePath) continue;
    const source = normalizeFilePathForIndex(book.filePath);
    const key = norm(source);
    if (managed && within(key, managed)) continue;
    const root = tree.children.find((node) => key.startsWith(norm(node.path) + '/'));
    if (!root) continue;
    const parts = source.split('/').slice(root.path.split('/').length, -1);
    if (parts.some((part) => !part || part === '.' || part === '..')) continue;
    // Imports can mutate a live Book in place while a confirmation is open.
    const entry = { hash: book.hash, title: book.title, filePath: book.filePath };
    tree.books.push(entry);
    let parent = root;
    parent.books.push(entry);
    for (const part of parts) {
      const path = parent.path + '/' + part;
      const id = norm(path);
      let child = nodes.get(id);
      if (!child) {
        child = folder(path);
        nodes.set(id, child);
        parent.children.push(child);
      }
      child.books.push(book);
      parent = child;
    }
  }
  for (const node of [tree, ...nodes.values()]) {
    node.children.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  }
  return tree;
}

/** An ancestor watch would re-import the cleared subtree on the next focus. */
export function disconnectFolder(
  settings: SystemSettings,
  path: string,
  platform?: OsPlatform,
): SystemSettings {
  const norm = (value: string) => normalizeFilePathForIndex(value, platform);
  const target = norm(path);
  const keepRoot = (root: string) => !!target && !within(norm(root), target);
  const keepWatch = (root: string) => keepRoot(root) && !within(target, norm(root));
  return {
    ...settings,
    externalLibraryFolders: settings.externalLibraryFolders?.filter(keepRoot),
    autoImportFolders: settings.autoImportFolders?.filter(keepWatch),
    autoImportFlattenFolders: settings.autoImportFlattenFolders?.filter(keepWatch),
    autoImportFolderFormats: Object.fromEntries(
      Object.entries(settings.autoImportFolderFormats ?? {}).filter(([root]) => keepWatch(root)),
    ),
  };
}

// A previous in-place path can survive a later download. Managed copies
// take precedence in resolveBookContentSource and must stay on the shelf.
export async function confirmedInPlacePaths(books: Book[], exists: AppService['exists']) {
  const paths = new Map<string, string>();
  const checks = await runWithConcurrency(books, 8, async (book) => {
    const { hash, filePath } = book;
    if (filePath && !(await exists(getLocalBookFilename(book), 'Books'))) paths.set(hash, filePath);
  });
  for (const check of checks) if ('error' in check) throw check.error;
  return paths;
}
