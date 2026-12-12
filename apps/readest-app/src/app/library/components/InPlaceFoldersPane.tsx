import { MdArrowBackIosNew, MdChevronRight, MdFolderOpen, MdMenuBook } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import { getFilename } from '@/utils/path';
import type { InPlaceFolder } from '@/services/inPlaceFolders';

interface Props {
  folder: InPlaceFolder;
  onOpen: (folder: InPlaceFolder) => void;
  onBack: () => void;
  confirming: boolean;
  busy: boolean;
  onClear: () => void;
}

export default function InPlaceFoldersPane({
  folder,
  onOpen,
  onBack,
  confirming,
  busy,
  onClear,
}: Props) {
  const _ = useTranslation();
  const nested = new Set(folder.children.flatMap((child) => child.books));
  const direct = folder.books.filter((book) => !nested.has(book));
  return (
    <div className='flex flex-col gap-3 py-2'>
      <div className='flex items-center gap-1'>
        <button
          type='button'
          className='btn btn-ghost btn-sm px-1'
          aria-label={_('Back')}
          onClick={onBack}
          disabled={busy}
        >
          <MdArrowBackIosNew className='h-4 w-4 rtl:-scale-x-100' />
        </button>
        <h3 className='min-w-0 break-all font-semibold'>{folder.path || _('In-place imports')}</h3>
      </div>
      {confirming ? (
        <>
          <p className='text-sm font-medium'>
            {_('Clear {{count}} book(s) from this device, including subfolders?', {
              count: folder.books.length,
            })}
          </p>
          <p className='text-base-content/75 text-sm'>
            {_(
              'Original files, managed copies, notes and cloud copies are kept. Sync may bring books back. Auto-import stops for this folder, its subfolders and any watched parent.',
            )}
          </p>
          <div className='flex flex-wrap justify-end gap-2'>
            <button type='button' className='btn btn-ghost btn-sm' disabled={busy} onClick={onBack}>
              {_('Cancel')}
            </button>
            <button
              type='button'
              className='btn btn-error btn-sm'
              disabled={busy}
              onClick={onClear}
            >
              {_('Clear imports')}
            </button>
          </div>
        </>
      ) : (
        <>
          <div
            className='border-base-300 divide-base-300 max-h-[45vh] divide-y overflow-y-auto rounded-lg border'
            key={folder.path}
          >
            {folder.children.map((child) => (
              <button
                type='button'
                key={child.path}
                onClick={() => onOpen(child)}
                className='hover:bg-base-200 flex min-h-12 w-full items-center gap-2 px-3 py-2 text-start text-sm'
              >
                <MdFolderOpen className='h-5 w-5 shrink-0' />
                <span className='min-w-0 flex-1 break-all'>
                  {getFilename(child.path) || child.path}
                  {!folder.path && (
                    <span className='text-base-content/60 block text-xs'>{child.path}</span>
                  )}
                </span>
                <span className='text-base-content/65 tabular-nums'>{child.books.length}</span>
                <MdChevronRight className='shrink-0 rtl:-scale-x-100' />
              </button>
            ))}
            {direct.map((book) => (
              <div key={book.hash} className='flex items-center gap-2 px-3 py-2 text-sm'>
                <MdMenuBook className='shrink-0' />
                <span className='min-w-0 break-words'>{book.title}</span>
              </div>
            ))}
            {!folder.children.length && !direct.length && (
              <p className='p-3 text-sm'>{_('No books found')}</p>
            )}
          </div>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <span className='text-base-content/70 text-sm'>
              {_('{{count}} book(s)', { count: folder.books.length })}
            </span>
            <button type='button' className='btn btn-ghost btn-sm text-error' onClick={onClear}>
              {folder.path ? _('Clear this folder') : _('Clear all imports')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
