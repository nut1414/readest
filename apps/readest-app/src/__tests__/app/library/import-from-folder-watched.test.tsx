// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ImportFromFolderDialog from '@/app/library/components/ImportFromFolderDialog';
import type { WatchedFolder } from '@/app/library/components/WatchedFoldersPane';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, string | number>) => {
    if (!options) return key;
    return key.replace(/{{(\w+)}}/g, (_match, name) => String(options[name] ?? ''));
  },
}));

vi.mock('@/hooks/useKeyDownActions', () => ({
  useKeyDownActions: () => ({ current: null }),
}));

vi.mock('@/components/Dialog', () => ({
  __esModule: true,
  default: ({
    isOpen,
    title,
    children,
  }: {
    isOpen: boolean;
    title?: string;
    children: React.ReactNode;
  }) =>
    isOpen ? (
      <div role='dialog' aria-label={title}>
        {children}
      </div>
    ) : null,
}));

const WATCHED: WatchedFolder[] = [
  { path: '/Users/me/Books', flatten: false },
  { path: '/Users/me/Comics', flatten: true },
];

const setup = (overrides: Partial<React.ComponentProps<typeof ImportFromFolderDialog>> = {}) => {
  const props = {
    initialDirectory: '/Users/me/Books',
    initialReadInPlace: true,
    initialAutoImport: true,
    watchedFolders: WATCHED,
    onPickDirectory: vi.fn(),
    onCancel: vi.fn(),
    onConfirm: vi.fn(),
    onUnwatchFolder: vi.fn(),
    onSetWatchedFolderFlatten: vi.fn(),
    ...overrides,
  };
  const utils = render(<ImportFromFolderDialog {...props} />);
  return { ...utils, props };
};

const openPane = () => fireEvent.click(screen.getByText('Watched Folders'));

afterEach(cleanup);

describe('Import-from-Folder dialog: watched folders pane', () => {
  it('hides the entry row when no folder is watched', () => {
    setup({ watchedFolders: [] });

    expect(screen.queryByText('Watched Folders')).toBeNull();
  });

  it('opens the pane in place of the import form and comes back', () => {
    setup();
    expect(screen.getByText('File Formats')).toBeTruthy();

    openPane();
    // The import form is replaced, not merely scrolled past — no OK button to
    // hit while managing folders.
    expect(screen.queryByText('File Formats')).toBeNull();
    expect(screen.queryByText('OK')).toBeNull();
    expect(screen.getByText('/Users/me/Books')).toBeTruthy();
    expect(screen.getByText('/Users/me/Comics')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Back'));
    expect(screen.getByText('File Formats')).toBeTruthy();
  });

  it('shows each folder by name with its current structure', () => {
    setup();
    openPane();

    expect(screen.getByText('Books')).toBeTruthy();
    expect(screen.getByText('Comics')).toBeTruthy();
    const selects = screen.getAllByLabelText('Folder Structure');
    expect((selects[0] as HTMLSelectElement).value).toBe('keep');
    expect((selects[1] as HTMLSelectElement).value).toBe('flatten');
  });

  it('reports a structure change for the right folder', () => {
    const { props } = setup();
    openPane();

    fireEvent.change(screen.getAllByLabelText('Folder Structure')[1]!, {
      target: { value: 'keep' },
    });

    expect(props.onSetWatchedFolderFlatten).toHaveBeenCalledWith('/Users/me/Comics', false);
  });

  it('reports a removal for the right folder', () => {
    const { props } = setup();
    openPane();

    fireEvent.click(screen.getAllByLabelText('Stop watching')[0]!);

    expect(props.onUnwatchFolder).toHaveBeenCalledWith('/Users/me/Books');
  });

  it('unticks auto-import when the folder being imported is unwatched', () => {
    const { props } = setup();
    openPane();
    fireEvent.click(screen.getAllByLabelText('Stop watching')[0]!);
    fireEvent.click(screen.getByLabelText('Back'));

    // Confirming now must not re-add the folder the user just stopped watching.
    fireEvent.click(screen.getByText('OK'));
    expect(props.onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ directory: '/Users/me/Books', autoImport: false }),
    );
  });

  it('keeps the import form in sync when the current folder changes structure', () => {
    const { props } = setup();
    openPane();
    fireEvent.change(screen.getAllByLabelText('Folder Structure')[0]!, {
      target: { value: 'flatten' },
    });
    fireEvent.click(screen.getByLabelText('Back'));

    fireEvent.click(screen.getByText('OK'));
    expect(props.onConfirm).toHaveBeenCalledWith(expect.objectContaining({ flatten: true }));
  });
});

it('requires a second action to clear a nested import and lets the reader back out', () => {
  const books = [
    { hash: 'one', title: 'Volume 1', filePath: '/Books/LN/01.epub' },
  ] as import('@/types/book').Book[];
  const child = { path: '/Books/LN', books, children: [] };
  const tree = { path: '', books, children: [{ path: '/Books', books, children: [child] }] };
  const onClearInPlace = vi.fn().mockResolvedValue(undefined);
  setup({ inPlaceFolders: tree, onClearInPlace, watchedFolders: [] });
  fireEvent.click(screen.getByText('In-place imports'));
  expect(screen.getByText('Clear all imports')).toBeTruthy();
  fireEvent.click(screen.getByText('Books'));
  fireEvent.click(screen.getByText('LN'));
  expect(screen.getByText('Volume 1')).toBeTruthy();
  fireEvent.click(screen.getByText('Clear this folder'));
  fireEvent.click(screen.getByText('Cancel'));
  expect(onClearInPlace).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Clear this folder'));
  fireEvent.click(screen.getByText('Clear imports'));
  expect(onClearInPlace).toHaveBeenCalledWith(child);
});

it('confirms all roots together and never fires a fresh import while clearing', () => {
  const tree = {
    path: '',
    books: [],
    children: WATCHED.map(({ path }) => ({ path, books: [], children: [] })),
  };
  const onClearInPlace = vi.fn().mockResolvedValue(undefined);
  const { props } = setup({ inPlaceFolders: tree, onClearInPlace });
  fireEvent.click(screen.getByText('In-place imports'));
  fireEvent.click(screen.getByText('Clear all imports'));
  expect(onClearInPlace).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Clear imports'));
  expect(onClearInPlace).toHaveBeenCalledWith(tree);
  expect(props.onConfirm).not.toHaveBeenCalled();
});

it('requires explicit consent to regroup books that have already been imported', () => {
  const { props } = setup({ isRegisteredExternalRoot: () => true });
  const regroup = screen
    .getByText('Apply structure to existing books')
    .closest('label')!
    .querySelector('input')!;
  expect(regroup.checked).toBe(false);
  fireEvent.click(regroup);
  fireEvent.click(screen.getByText('OK'));
  expect(props.onConfirm).toHaveBeenCalledWith(
    expect.objectContaining({ regroupExisting: true, flatten: false }),
  );
});
