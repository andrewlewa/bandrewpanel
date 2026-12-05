import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Archive,
  ArrowLeft,
  CheckSquare,
  ChevronRight,
  Download,
  Eye,
  File,
  FileArchive,
  FileCode2,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderUp,
  HardDrive,
  Home,
  Loader2,
  Lock,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, apiErrorMessage, downloadFile } from '../lib/api';
import { formatBytes, formatDate, statusTone } from '../lib/utils';
import { Badge, Button, ConfirmDialog, Field, Input, Menu, MenuItem, MenuSeparator, Modal, PageHeader, SearchInput, Skeleton, Switch, Textarea } from '../components/ui';
import { AccountPicker, useSelectedAccount } from '../components/account-picker';

interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  is_symlink: boolean;
  size: number;
  mode: string;
  permissions: string;
  owner: string;
  group: string;
  modified: string;
  mime: string;
}

const PROTECTED_ACCOUNT_DIRS = new Set(['etc', 'logs', 'public_html', 'tmp']);

function isProtectedEntry(file: FileEntry): boolean {
  return file.is_dir && file.path.split('/').filter(Boolean).length === 1 && PROTECTED_ACCOUNT_DIRS.has(file.name);
}

function iconFor(file: FileEntry) {
  if (file.is_dir) return <Folder className="h-4 w-4 text-warning" />;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (['zip', 'tar', 'gz', 'tgz', 'rar', '7z'].includes(ext)) return <FileArchive className="h-4 w-4 text-muted" />;
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico'].includes(ext)) return <FileImage className="h-4 w-4 text-muted" />;
  if (['php', 'js', 'ts', 'tsx', 'py', 'rb', 'go', 'rs', 'css', 'html', 'json', 'yml', 'yaml'].includes(ext)) return <FileCode2 className="h-4 w-4 text-muted" />;
  if (['txt', 'md', 'log', 'conf', 'ini'].includes(ext)) return <FileText className="h-4 w-4 text-muted" />;
  return <File className="h-4 w-4 text-muted" />;
}

type UploadItem = { file: File; relativePath: string };

type DropEntry = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (ok: (file: File) => void, fail: (error: unknown) => void) => void;
  createReader?: () => { readEntries: (ok: (entries: DropEntry[]) => void, fail: (error: unknown) => void) => void };
};

function safeUploadPath(value: string): string {
  return value
    .split(/[\\/]+/)
    .map((part) => part.trim())
    .filter((part) => part && part !== '.' && part !== '..')
    .join('/');
}

function filesToUploadItems(files: FileList | null, preserveRelativePath = false): UploadItem[] {
  if (!files) return [];
  return Array.from(files)
    .map((file) => ({
      file,
      relativePath: safeUploadPath(preserveRelativePath ? (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name : file.name),
    }))
    .filter((item) => item.relativePath.length > 0);
}

async function readEntryFile(entry: DropEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    if (!entry.file) {
      reject(new Error(`Could not read ${entry.name}`));
      return;
    }
    entry.file(resolve, reject);
  });
}

async function readDirectory(reader: { readEntries: (ok: (entries: DropEntry[]) => void, fail: (error: unknown) => void) => void }): Promise<DropEntry[]> {
  const all: DropEntry[] = [];
  for (;;) {
    const batch = await new Promise<DropEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) return all;
    all.push(...batch);
  }
}

async function entriesToUploadItems(entries: DropEntry[], prefix = ''): Promise<UploadItem[]> {
  const items: UploadItem[] = [];
  for (const entry of entries) {
    const segment = safeUploadPath(entry.name);
    if (!segment) continue;
    if (entry.isDirectory && entry.createReader) {
      items.push(...await entriesToUploadItems(await readDirectory(entry.createReader()), `${prefix}${segment}/`));
    } else if (entry.isFile) {
      items.push({ file: await readEntryFile(entry), relativePath: `${prefix}${segment}` });
    }
  }
  return items;
}


export function FilesPage() {
  const queryClient = useQueryClient();
  const { accountId, selected } = useSelectedAccount();
  const [path, setPath] = useState('');
  const [hidden, setHidden] = useState(false);
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [editor, setEditor] = useState<{ entry: FileEntry; content: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [rename, setRename] = useState<FileEntry | null>(null);
  const [newName, setNewName] = useState('');
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [chmod, setChmod] = useState<FileEntry | null>(null);
  const [mode, setMode] = useState('0644');
  const [deleting, setDeleting] = useState<FileEntry | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const uploadRef = useRef<HTMLInputElement>(null);
  const folderUploadRef = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const [dragActive, setDragActive] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);

  const listing = useQuery({
    queryKey: ['files', accountId, path, hidden],
    queryFn: () => api<{ path: string; items: FileEntry[]; truncated: boolean }>('/files', { query: { account_id: accountId, path, show_hidden: hidden ? '1' : '0' } }),
    enabled: Boolean(accountId),
  });

  const searchResults = useQuery({
    queryKey: ['files-search', accountId, search],
    queryFn: () => api<{ items: FileEntry[] }>('/files/search', { query: { account_id: accountId, q: search, path } }),
    enabled: searchOpen && search.length >= 2 && Boolean(accountId),
  });

  const trash = useQuery({
    queryKey: ['files-trash', accountId],
    queryFn: () => api<{ items: Array<{ id: string; original: string; name: string; deleted_at: string; size: number; is_dir: boolean }> }>('/files/trash', { query: { account_id: accountId } }),
    enabled: trashOpen && Boolean(accountId),
  });

  const items = searchOpen && search.length >= 2 ? (searchResults.data?.items ?? []) : (listing.data?.items ?? []);
  const crumbs = path.split('/').filter(Boolean);
  const selectableItems = items.filter((file) => !isProtectedEntry(file));
  const allSelected = selectableItems.length > 0 && selectableItems.every((file) => selectedPaths.has(file.path));

  useEffect(() => {
    setSelectedPaths(new Set());
    setBulkDeleteOpen(false);
  }, [accountId, path, searchOpen]);

  useEffect(() => {
    if (!selectMode) setSelectedPaths(new Set());
  }, [selectMode]);

  const toggleSelected = (filePath: string) => {
    setSelectedPaths((current) => {
      const next = new Set(current);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      return next;
    });
  };

  const toggleAll = () => {
    if (allSelected) {
      setSelectedPaths(new Set());
      return;
    }
    setSelectedPaths(new Set(selectableItems.map((file) => file.path)));
  };

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['files', accountId] });
    await queryClient.invalidateQueries({ queryKey: ['files-search', accountId] });
  };

  const openFile = async (file: FileEntry) => {
    if (file.is_dir) {
      setPath(file.path);
      setSearch('');
      setSearchOpen(false);
      return;
    }
    if (file.name === '.htaccess') {
      toast.info('OpenLiteSpeed executes .htaccess rewrite rules for this site; nginx nodes do not. Prefer Website settings for portable per-site rules.');
    }
    try {
      const data = await api<{ content: string; path: string }>('/files/read', { query: { account_id: accountId, path: file.path } });
      setEditor({ entry: file, content: data.content });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  const saveFile = async () => {
    if (!editor) return;
    setSaving(true);
    try {
      await api('/files/write', { json: { account_id: accountId, path: editor.entry.path, content: editor.content } });
      toast.success('File saved');
      setEditor(null);
      await refresh();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const uploadItems = async (items: UploadItem[]) => {
    if (!items.length) return;
    setBusy(true);
    setUploadProgress({ done: 0, total: items.length });
    try {
      for (const [index, item] of items.entries()) {
        const form = new FormData();
        form.append('file', item.file, item.file.name);
        const target = path ? `${path}/${item.relativePath}` : item.relativePath;
        const res = await fetch(`/api/v1/files/upload?account_id=${encodeURIComponent(accountId)}&path=${encodeURIComponent(target)}&overwrite=1`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'X-CSRF-Token': document.cookie.match(/bp_csrf=([^;]+)/)?.[1] ?? '' },
          body: form,
        });
        const payload = await res.json().catch(() => null);
        if (!res.ok || !payload?.ok) throw new Error(payload?.error?.message ?? `Upload failed for ${item.relativePath}`);
        setUploadProgress({ done: index + 1, total: items.length });
      }
      toast.success(`${items.length} file${items.length === 1 ? '' : 's'} uploaded`);
      await refresh();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
      setUploadProgress(null);
      if (uploadRef.current) uploadRef.current.value = '';
      if (folderUploadRef.current) folderUploadRef.current.value = '';
    }
  };

  const doUpload = async (files: FileList | null) => {
    await uploadItems(filesToUploadItems(files));
  };

  const doFolderUpload = async (files: FileList | null) => {
    await uploadItems(filesToUploadItems(files, true));
  };

  const handleDrop = async (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepth.current = 0;
    setDragActive(false);
    const items = Array.from(event.dataTransfer.items ?? [])
      .map((item) => item.webkitGetAsEntry?.() as DropEntry | null)
      .filter((entry): entry is DropEntry => Boolean(entry));
    if (items.length) {
      try {
        await uploadItems(await entriesToUploadItems(items));
      } catch (err) {
        toast.error(apiErrorMessage(err));
      }
      return;
    }
    await uploadItems(filesToUploadItems(event.dataTransfer.files));
  };

  const createFolder = async () => {
    setBusy(true);
    try {
      const target = path ? `${path}/${newName}` : newName;
      await api('/files/mkdir', { json: { account_id: accountId, path: target } });
      toast.success('Folder created');
      setMkdirOpen(false);
      setNewName('');
      await refresh();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const createFile = async () => {
    setBusy(true);
    try {
      const target = path ? `${path}/${newName}` : newName;
      await api('/files/write', { json: { account_id: accountId, path: target, content: '' } });
      toast.success('File created');
      setNewFileOpen(false);
      setNewName('');
      await refresh();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const doRename = async () => {
    if (!rename) return;
    setBusy(true);
    try {
      const parent = rename.path.split('/').slice(0, -1).join('/');
      const target = parent ? `${parent}/${newName}` : newName;
      await api('/files/rename', { json: { account_id: accountId, from: rename.path, to: target } });
      toast.success('Renamed');
      setRename(null);
      setNewName('');
      await refresh();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const doChmod = async () => {
    if (!chmod) return;
    setBusy(true);
    try {
      await api('/files/chmod', { json: { account_id: accountId, path: chmod.path, mode } });
      toast.success(`Permissions updated to ${mode}`);
      setChmod(null);
      await refresh();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const doDelete = async () => {
    if (!deleting || isProtectedEntry(deleting)) return;
    setBusy(true);
    try {
      await api('/files/delete', { json: { account_id: accountId, path: deleting.path } });
      toast.success('Moved to trash');
      setDeleting(null);
      await refresh();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const doBulkDelete = async () => {
    const paths = Array.from(selectedPaths);
    if (!paths.length) return;
    setBusy(true);
    let failed = 0;
    try {
      for (const itemPath of paths) {
        try {
          await api('/files/delete', { json: { account_id: accountId, path: itemPath } });
        } catch {
          failed += 1;
        }
      }
      if (failed) toast.warning(`${paths.length - failed} of ${paths.length} items moved to trash`);
      else toast.success(`${paths.length} item${paths.length === 1 ? '' : 's'} moved to trash`);
      setBulkDeleteOpen(false);
      setSelectedPaths(new Set());
      setSelectMode(false);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const compress = async (file: FileEntry) => {
    setBusy(true);
    try {
      const dest = `${file.path}.tar.gz`;
      await api('/files/compress', { json: { account_id: accountId, paths: [file.path], destination: dest, format: 'tar.gz' } });
      toast.success('Archive created');
      await refresh();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const extract = async (file: FileEntry) => {
    setBusy(true);
    try {
      await api('/files/extract', { json: { account_id: accountId, path: file.path, destination: path } });
      toast.success('Archive extracted');
      await refresh();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const download = async (file: FileEntry) => {
    try {
      await downloadFile(`/files/download?account_id=${accountId}&path=${encodeURIComponent(file.path)}`, file.name);
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  };

  return (
    <div
      className="relative"
      onDragEnter={(event) => {
        event.preventDefault();
        dragDepth.current += 1;
        setDragActive(true);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        dragDepth.current = 0;
        setDragActive(false);
      }}
      onDrop={(event) => void handleDrop(event)}
    >
      {dragActive && (
        <div className="pointer-events-none absolute inset-0 z-30 grid place-items-center rounded-2xl border-2 border-dashed border-primary bg-background/85 p-6 backdrop-blur-sm">
          <div className="text-center">
            <FolderUp className="mx-auto mb-3 h-8 w-8 text-primary" />
            <p className="text-sm font-medium">Drop files or folders to upload</p>
            <p className="mt-1 text-xs text-muted">They will be added to {path || 'the account home'}.</p>
          </div>
        </div>
      )}
      <PageHeader
        title="File manager"
        description={selected ? `Managing ${selected.domain} · ${selected.username}` : 'Browse and edit account files.'}
        actions={
          <>
            <AccountPicker />
            <Button variant={selectMode ? 'secondary' : 'ghost'} icon={<CheckSquare className="h-4 w-4" />} onClick={() => setSelectMode((value) => !value)}>{selectMode ? 'Cancel select' : 'Select'}</Button>
            <Button variant="secondary" icon={<Trash2 className="h-4 w-4" />} onClick={() => setTrashOpen(true)}>Trash</Button>
            <input ref={uploadRef} type="file" multiple className="hidden" onChange={(e) => void doUpload(e.target.files)} />
            <input
              ref={folderUploadRef}
              type="file"
              multiple
              className="hidden"
              {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
              onChange={(e) => void doFolderUpload(e.target.files)}
            />
            <Button variant="secondary" icon={<FolderUp className="h-4 w-4" />} loading={busy && Boolean(uploadProgress)} onClick={() => folderUploadRef.current?.click()}>Folder</Button>
            <Button icon={<Upload className="h-4 w-4" />} loading={busy && Boolean(uploadProgress)} onClick={() => uploadRef.current?.click()}>{uploadProgress ? `Uploading ${uploadProgress.done}/${uploadProgress.total}` : 'Upload'}</Button>
          </>
        }
      />

      <div className="mb-4 flex flex-col gap-2 rounded-xl border border-border bg-surface px-3 py-2 lg:flex-row lg:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-[12px]">
          <button onClick={() => { setPath(''); setSearchOpen(false); }} className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-muted hover:bg-surface-2 hover:text-foreground">
            <Home className="h-3.5 w-3.5" /> Home
          </button>
          {crumbs.map((c, i) => (
            <span key={`${c}-${i}`} className="flex shrink-0 items-center gap-1">
              <ChevronRight className="h-3 w-3 text-muted-soft" />
              <button onClick={() => { setPath(crumbs.slice(0, i + 1).join('/')); setSearchOpen(false); }} className="max-w-[160px] truncate rounded-md px-1.5 py-1 text-muted hover:bg-surface-2 hover:text-foreground">{c}</button>
            </span>
          ))}
          {path && (
            <button onClick={() => setPath(path.split('/').slice(0, -1).join('/'))} className="ml-2 rounded-md p-1 text-muted hover:bg-surface-2" aria-label="Up one level"><ArrowLeft className="h-3.5 w-3.5" /></button>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <Button variant="ghost" size="icon-sm" onClick={() => void refresh()} aria-label="Refresh"><RefreshCw className="h-3.5 w-3.5" /></Button>
          <Button variant="ghost" size="icon-sm" onClick={() => setSearchOpen((v) => !v)} aria-label="Search"><Search className="h-3.5 w-3.5" /></Button>
          <Button variant="secondary" size="sm" icon={<FolderPlus className="h-3.5 w-3.5" />} onClick={() => { setNewName(''); setMkdirOpen(true); }}>Folder</Button>
          <Button variant="secondary" size="sm" icon={<FileText className="h-3.5 w-3.5" />} onClick={() => { setNewName(''); setNewFileOpen(true); }}>File</Button>
        </div>
      </div>

      {selectMode && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface px-3 py-2.5 text-[12px]">
          <label className="flex items-center gap-2 font-medium">
            <input type="checkbox" checked={allSelected} onChange={toggleAll} className="h-3.5 w-3.5 rounded border-border accent-primary" />
            Select all
          </label>
          <span className="text-muted">{selectedPaths.size} selected</span>
          <span className="hidden text-[11px] text-muted-soft sm:inline">Protected system folders are locked.</span>
          <Button size="sm" variant="danger" className="ml-auto" disabled={!selectedPaths.size} loading={busy} icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => setBulkDeleteOpen(true)}>Delete selected</Button>
        </div>
      )}

      {searchOpen && <div className="mb-3"><SearchInput value={search} onChange={setSearch} placeholder="Search this account…" /></div>}

      <div className="overflow-hidden rounded-2xl border border-border bg-surface">
        <div className={`grid items-center gap-2 border-b border-border bg-surface-2/60 px-4 py-2.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-muted ${selectMode ? 'grid-cols-[26px_1fr_100px_110px_90px_40px] max-sm:grid-cols-[26px_1fr_80px_40px]' : 'grid-cols-[1fr_100px_110px_90px_40px] max-sm:grid-cols-[1fr_80px_40px]'}`}>
          {selectMode ? <input type="checkbox" checked={allSelected} onChange={toggleAll} aria-label="Select all visible files" className="h-3.5 w-3.5 rounded border-border accent-primary" /> : null}
          <span>Name</span><span className="text-right">Size</span><span className="text-right max-sm:hidden">Modified</span><span className="max-sm:hidden">Permissions</span><span />
        </div>
        {listing.isLoading ? (
          <div className="space-y-2 p-4">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-9" />)}</div>
        ) : items.length ? (
          items.map((file) => (
            <div key={file.path} className={`group grid items-center gap-2 border-b border-border/60 px-4 py-2.5 transition last:border-0 hover:bg-surface-2/50 ${selectMode ? 'grid-cols-[26px_1fr_100px_110px_90px_40px] max-sm:grid-cols-[26px_1fr_80px_40px]' : 'grid-cols-[1fr_100px_110px_90px_40px] max-sm:grid-cols-[1fr_80px_40px]'}`}>
              {selectMode && (
                <input
                  type="checkbox"
                  checked={selectedPaths.has(file.path)}
                  onChange={() => toggleSelected(file.path)}
                  disabled={isProtectedEntry(file)}
                  aria-label={`Select ${file.name}`}
                  className="h-3.5 w-3.5 rounded border-border accent-primary disabled:cursor-not-allowed disabled:opacity-30"
                />
              )}
              <button onClick={() => void openFile(file)} className="flex min-w-0 items-center gap-2.5 text-left">
                {iconFor(file)}
                <span className="truncate text-[12.5px]">{file.name}</span>
                {file.is_symlink && <Badge tone="warning">link</Badge>}
                {isProtectedEntry(file) && <Badge tone="neutral"><Lock className="h-2.5 w-2.5" /> protected</Badge>}
              </button>
              <span className="text-right text-[11px] tabular text-muted">{file.is_dir ? '—' : formatBytes(file.size)}</span>
              <span className="text-right text-[10.5px] text-muted max-sm:hidden">{formatDate(file.modified, false)}</span>
              <span className="font-mono text-[10.5px] text-muted max-sm:hidden">{file.mode}</span>
              <Menu trigger={<Button variant="ghost" size="icon-sm"><MoreHorizontal className="h-3.5 w-3.5" /></Button>}>
                {file.is_dir && <MenuItem icon={<FolderOpen className="h-3.5 w-3.5" />} onSelect={() => { setPath(file.path); setSearchOpen(false); }}>Open</MenuItem>}
                {!file.is_dir && <MenuItem icon={<Eye className="h-3.5 w-3.5" />} onSelect={() => void openFile(file)}>Open editor</MenuItem>}
                {!file.is_dir && <MenuItem icon={<Download className="h-3.5 w-3.5" />} onSelect={() => void download(file)}>Download</MenuItem>}
                {!isProtectedEntry(file) && <MenuItem icon={<Pencil className="h-3.5 w-3.5" />} onSelect={() => { setRename(file); setNewName(file.name); }}>Rename</MenuItem>}
                <MenuItem icon={<Archive className="h-3.5 w-3.5" />} onSelect={() => void compress(file)}>Compress to .tar.gz</MenuItem>
                {/\.(zip|tar|gz|tgz)$/i.test(file.name) && <MenuItem icon={<Archive className="h-3.5 w-3.5" />} onSelect={() => void extract(file)}>Extract here</MenuItem>}
                <MenuItem icon={<HardDrive className="h-3.5 w-3.5" />} onSelect={() => { setChmod(file); setMode(file.mode.slice(-4)); }}>Permissions</MenuItem>
                <MenuSeparator />
                {isProtectedEntry(file) ? <MenuItem disabled icon={<Lock className="h-3.5 w-3.5" />}>Protected folder</MenuItem> : <MenuItem danger icon={<Trash2 className="h-3.5 w-3.5" />} onSelect={() => setDeleting(file)}>Move to trash</MenuItem>}
              </Menu>
            </div>
          ))
        ) : (
          <div className="px-6 py-14 text-center">
            <FolderOpen className="mx-auto mb-2 h-7 w-7 text-muted-soft" />
            <p className="text-sm font-medium">{searchOpen ? 'No matching files' : 'This folder is empty'}</p>
            <p className="mt-1 text-xs text-muted">Upload files or create a folder to get started.</p>
          </div>
        )}
        <div className="flex items-center justify-between border-t border-border px-4 py-2.5 text-[10.5px] text-muted">
          <span>{items.length} items</span>
          <label className="flex items-center gap-2"><Switch checked={hidden} onCheckedChange={setHidden} /> Show hidden files</label>
        </div>
      </div>

      <Modal
        open={Boolean(editor)}
        onOpenChange={(v) => !v && setEditor(null)}
        title={editor?.entry.name ?? 'Edit file'}
        description={editor?.entry.path}
        size="xl"
        footer={<><Button variant="ghost" onClick={() => setEditor(null)}>Cancel</Button><Button loading={saving} onClick={() => void saveFile()}>Save changes</Button></>}
      >
        {editor && (
          <div className="space-y-2">
            <Textarea value={editor.content} onChange={(e) => setEditor({ ...editor, content: e.target.value })} spellCheck={false} className="h-[55vh] resize-none font-mono text-[12px] leading-relaxed" />
            <p className="text-[10px] text-muted">{editor.content.length.toLocaleString()} characters</p>
          </div>
        )}
      </Modal>

      <Modal open={Boolean(rename)} onOpenChange={(v) => !v && setRename(null)} title="Rename" footer={<><Button variant="ghost" onClick={() => setRename(null)}>Cancel</Button><Button loading={busy} onClick={() => void doRename()}>Rename</Button></>}>
        <Field label="New name"><Input value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus /></Field>
      </Modal>

      <Modal open={mkdirOpen} onOpenChange={setMkdirOpen} title="New folder" footer={<><Button variant="ghost" onClick={() => setMkdirOpen(false)}>Cancel</Button><Button loading={busy} onClick={() => void createFolder()} disabled={!newName}>Create folder</Button></>}>
        <Field label="Folder name" hint={path ? `Will be created inside ${path}` : 'Will be created in the account home'}><Input value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus placeholder="assets" /></Field>
      </Modal>

      <Modal open={newFileOpen} onOpenChange={setNewFileOpen} title="New file" footer={<><Button variant="ghost" onClick={() => setNewFileOpen(false)}>Cancel</Button><Button loading={busy} onClick={() => void createFile()} disabled={!newName}>Create file</Button></>}>
        <Field label="File name" hint={path ? `Will be created inside ${path}` : 'Will be created in the account home'}><Input value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus placeholder="index.php" /></Field>
      </Modal>

      <Modal open={Boolean(chmod)} onOpenChange={(v) => !v && setChmod(null)} title="Change permissions" description={chmod?.path} footer={<><Button variant="ghost" onClick={() => setChmod(null)}>Cancel</Button><Button loading={busy} onClick={() => void doChmod()}>Apply</Button></>}>
        <Field label="Octal mode" hint="Example: 0644 for files, 0755 for directories.">
          <Input value={mode} onChange={(e) => setMode(e.target.value.replace(/[^0-7]/g, '').slice(0, 4))} className="font-mono" maxLength={4} />
        </Field>
      </Modal>

      <ConfirmDialog open={Boolean(deleting)} onOpenChange={(v) => !v && setDeleting(null)} title={`Move “${deleting?.name}” to trash?`} description="You can restore it from the account trash for as long as it is kept." confirmLabel="Move to trash" loading={busy} onConfirm={doDelete} />

      <ConfirmDialog open={bulkDeleteOpen} onOpenChange={setBulkDeleteOpen} title={`Move ${selectedPaths.size} item${selectedPaths.size === 1 ? '' : 's'} to trash?`} description="Selected files and folders will be moved to the account trash." confirmLabel="Move to trash" loading={busy} onConfirm={doBulkDelete} />

      <Modal open={trashOpen} onOpenChange={setTrashOpen} title="Trash" description="Deleted files are kept per account until emptied." size="lg" footer={<><Button variant="secondary" onClick={async () => { setBusy(true); try { await api('/files/trash/empty', { json: { account_id: accountId } }); toast.success('Trash emptied'); await trash.refetch(); } catch (err) { toast.error(apiErrorMessage(err)); } finally { setBusy(false); } }}>Empty trash</Button><Button onClick={() => setTrashOpen(false)}>Close</Button></>}>
        <div className="space-y-2">
          {trash.data?.items.length ? trash.data.items.map((t) => (
            <div key={t.id} className="flex items-center gap-3 rounded-xl border border-border px-3 py-2.5">
              <FileArchive className="h-4 w-4 text-muted" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12.5px] font-medium">{t.original}</p>
                <p className="text-[10px] text-muted">{formatBytes(t.size)} · deleted {formatDate(t.deleted_at)}</p>
              </div>
              <Button size="sm" variant="secondary" onClick={async () => { try { await api('/files/trash/restore', { json: { account_id: accountId, id: t.id } }); toast.success('Restored'); await Promise.all([trash.refetch(), refresh()]); } catch (err) { toast.error(apiErrorMessage(err)); } }}>Restore</Button>
            </div>
          )) : <div className="py-10 text-center text-sm text-muted"><Trash2 className="mx-auto mb-2 h-6 w-6 opacity-40" />Trash is empty.</div>}
        </div>
      </Modal>
    </div>
  );
}
