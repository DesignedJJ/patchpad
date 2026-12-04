import type { Extension } from '@codemirror/state';
import { StreamLanguage } from '@codemirror/language';

export const LANGS = [
  'Plain text',
  'Python',
  'JavaScript',
  'TypeScript',
  'JSX',
  'TSX',
  'PHP',
  'SQL',
  'JSON',
  'YAML',
  'Markdown',
  'Shell',
  'nginx',
  'HTML',
  'CSS',
  'TOML',
  'Dockerfile',
  'INI / env',
] as const;
export type Lang = (typeof LANGS)[number];

/** Guess the language from the file name, its folder and the first lines. */
export function detectLang(path: string, text: string): Lang {
  const name = path.split('/').pop()!.toLowerCase();
  const ext = name.includes('.') ? name.split('.').pop()! : '';
  const first = text.slice(0, 200).split('\n')[0];
  if (first.startsWith('#!')) {
    if (/python/.test(first)) return 'Python';
    if (/node|deno|bun/.test(first)) return 'JavaScript';
    if (/php/.test(first)) return 'PHP';
    if (/(ba|z|da|k)?sh\b/.test(first)) return 'Shell';
  }
  if (name === 'dockerfile' || name.startsWith('dockerfile.') || ext === 'dockerfile') return 'Dockerfile';
  if (name === 'nginx.conf' || /\/nginx\//.test(path) || /\/sites-(available|enabled)\//.test(path)) return 'nginx';
  if (name === '.env' || name.startsWith('.env.') || ['ini', 'cfg', 'env', 'properties'].includes(ext)) return 'INI / env';
  if (['bashrc', '.bashrc', '.zshrc', '.profile', '.bash_profile', '.bash_aliases'].includes(name)) return 'Shell';
  switch (ext) {
    case 'py':
    case 'pyw':
      return 'Python';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'JavaScript';
    case 'jsx':
      return 'JSX';
    case 'ts':
    case 'mts':
    case 'cts':
      return 'TypeScript';
    case 'tsx':
      return 'TSX';
    case 'php':
    case 'phtml':
      return 'PHP';
    case 'sql':
      return 'SQL';
    case 'json':
    case 'jsonc':
    case 'webmanifest':
      return 'JSON';
    case 'yml':
    case 'yaml':
      return 'YAML';
    case 'md':
    case 'markdown':
      return 'Markdown';
    case 'sh':
    case 'bash':
    case 'zsh':
      return 'Shell';
    case 'html':
    case 'htm':
      return 'HTML';
    case 'css':
      return 'CSS';
    case 'toml':
      return 'TOML';
    case 'conf':
      // A .conf with server/location blocks is almost always nginx.
      if (/^\s*(server|upstream|location|http|events)\b[^\n]*\{/m.test(text)) return 'nginx';
      return 'INI / env';
  }
  return 'Plain text';
}

/** Load the CodeMirror support for a language (split into its own chunk). */
export async function langExtension(lang: Lang): Promise<Extension> {
  switch (lang) {
    case 'Python':
      return (await import('@codemirror/lang-python')).python();
    case 'JavaScript':
      return (await import('@codemirror/lang-javascript')).javascript();
    case 'JSX':
      return (await import('@codemirror/lang-javascript')).javascript({ jsx: true });
    case 'TypeScript':
      return (await import('@codemirror/lang-javascript')).javascript({ typescript: true });
    case 'TSX':
      return (await import('@codemirror/lang-javascript')).javascript({ typescript: true, jsx: true });
    case 'PHP':
      return (await import('@codemirror/lang-php')).php();
    case 'SQL':
      return (await import('@codemirror/lang-sql')).sql();
    case 'JSON':
      return (await import('@codemirror/lang-json')).json();
    case 'YAML':
      return (await import('@codemirror/lang-yaml')).yaml();
    case 'Markdown':
      return (await import('@codemirror/lang-markdown')).markdown();
    case 'HTML':
      return (await import('@codemirror/lang-html')).html();
    case 'CSS':
      return (await import('@codemirror/lang-css')).css();
    case 'Shell':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/shell')).shell);
    case 'nginx':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/nginx')).nginx);
    case 'TOML':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/toml')).toml);
    case 'Dockerfile':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/dockerfile')).dockerFile);
    case 'INI / env':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/properties')).properties);
    default:
      return [];
  }
}
