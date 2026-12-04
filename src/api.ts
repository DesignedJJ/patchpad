import { invoke } from '@tauri-apps/api/core';

export interface ApiError {
  kind:
    | 'unknown_host'
    | 'host_key_changed'
    | 'auth_failed'
    | 'unsupported'
    | 'conflict'
    | 'not_found'
    | 'permission_denied'
    | 'too_large'
    | 'not_text'
    | 'network'
    | 'other';
  message?: string;
  host?: string;
  fingerprint?: string;
  key_type?: string;
  mtime?: number;
  size?: number;
}

export function errText(e: unknown): string {
  if (e && typeof e === 'object' && 'kind' in e) {
    const a = e as ApiError;
    if (a.message) return a.message;
    if (a.kind === 'unknown_host') return `${a.host} is not in known_hosts yet`;
    if (a.kind === 'host_key_changed') return `The host key for ${a.host} has changed`;
    return a.kind.replace(/_/g, ' ');
  }
  return String(e);
}

export const isErr = (e: unknown, kind: ApiError['kind']): e is ApiError =>
  !!e && typeof e === 'object' && (e as ApiError).kind === kind;

export interface Host {
  alias: string;
  hostname: string;
  user: string | null;
  port: number;
  proxy: string | null;
  connected: boolean;
}
export interface Entry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  mtime: number;
}
export interface FileData {
  path: string;
  text: string;
  mtime: number;
  size: number;
}
export interface Saved {
  path: string;
  mtime: number;
  size: number;
  atomic?: boolean;
}
export interface Connected {
  alias: string;
  user: string;
  hostname: string;
  home: string;
  auth: string;
}
export interface Note {
  id: string;
  title: string;
  mtime: number;
}
export interface Env {
  home: string;
  notes_dir: string;
  args: string[];
  cwd: string;
}

export const api = {
  env: () => invoke<Env>('app_env'),
  hosts: () => invoke<Host[]>('ssh_hosts'),
  connect: (alias: string, accept?: string) => invoke<Connected>('ssh_connect', { alias, accept: accept ?? null }),
  disconnect: (alias: string) => invoke<void>('ssh_disconnect', { alias }),
  rlist: (alias: string, path: string) => invoke<Entry[]>('sftp_list', { alias, path }),
  rread: (alias: string, path: string) => invoke<FileData>('sftp_read', { alias, path }),
  rwrite: (alias: string, path: string, text: string, expect: { mtime: number; size: number } | null, force: boolean) =>
    invoke<Saved>('sftp_write', { alias, path, text, expectMtime: expect?.mtime ?? null, expectSize: expect?.size ?? null, force }),
  llist: (path: string, hidden: boolean) => invoke<Entry[]>('local_list', { path, hidden }),
  lread: (path: string) => invoke<FileData>('local_read', { path }),
  lwrite: (path: string, text: string, expect: { mtime: number; size: number } | null, force: boolean) =>
    invoke<Saved>('local_write', { path, text, expectMtime: expect?.mtime ?? null, expectSize: expect?.size ?? null, force }),
  notes: () => invoke<Note[]>('notes_list'),
  noteRead: (id: string) => invoke<string>('note_read', { id }),
  noteWrite: (id: string, text: string) => invoke<number>('note_write', { id, text }),
  noteDelete: (id: string) => invoke<void>('note_delete', { id }),
};
