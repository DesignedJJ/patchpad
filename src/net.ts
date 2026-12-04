// Network address math: IPv4, CIDR, netmasks and MAC addresses.
// Everything here runs locally; nothing is looked up online.

export type NetClass = 'priv' | 'pub' | 'loc' | 'mac';

export interface NetInfo {
  token: string;
  cls: NetClass;
  kind: string;
  rows: [string, string][];
}

// One regex finds every candidate; `parseToken` then validates it.
// - MAC: aa:bb:cc:dd:ee:ff or aa-bb-cc-dd-ee-ff (one separator), or aabb.ccdd.eeff
// - IPv4 with an optional /prefix
export const NET_RE =
  /(?<![\w:.-])(?:[0-9A-Fa-f]{2}([:-])(?:[0-9A-Fa-f]{2}\1){4}[0-9A-Fa-f]{2}|[0-9A-Fa-f]{4}\.[0-9A-Fa-f]{4}\.[0-9A-Fa-f]{4})(?![\w:-])|(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?(?![\w/]|\.\d)/g;

export function ipToNum(s: string): number | null {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

export function numToIp(n: number): string {
  return [24, 16, 8, 0].map((b) => Math.floor(n / 2 ** b) % 256).join('.');
}

const inRange = (n: number, base: string, prefix: number) => {
  const size = 2 ** (32 - prefix);
  return Math.floor(n / size) * size === ipToNum(base);
};

const RANGES: [string, number, string, NetClass][] = [
  ['0.0.0.0', 8, '"This network", RFC 1122', 'loc'],
  ['10.0.0.0', 8, 'Private, RFC 1918', 'priv'],
  ['100.64.0.0', 10, 'Carrier-grade NAT, RFC 6598', 'priv'],
  ['127.0.0.0', 8, 'Loopback, this machine', 'loc'],
  ['169.254.0.0', 16, 'Link-local: no DHCP lease', 'loc'],
  ['172.16.0.0', 12, 'Private, RFC 1918', 'priv'],
  ['192.0.0.0', 24, 'IETF protocol assignments', 'loc'],
  ['192.0.2.0', 24, 'Documentation, RFC 5737', 'pub'],
  ['192.168.0.0', 16, 'Private, RFC 1918', 'priv'],
  ['198.18.0.0', 15, 'Benchmarking, RFC 2544', 'loc'],
  ['198.51.100.0', 24, 'Documentation, RFC 5737', 'pub'],
  ['203.0.113.0', 24, 'Documentation, RFC 5737', 'pub'],
  ['224.0.0.0', 4, 'Multicast', 'loc'],
  ['240.0.0.0', 4, 'Reserved', 'loc'],
];

export function classify(n: number): { label: string; cls: NetClass } {
  if (n === 0xffffffff) return { label: 'Limited broadcast', cls: 'loc' };
  for (const [b, p, label, cls] of RANGES) if (inRange(n, b, p)) return { label, cls };
  return { label: 'Public internet', cls: 'pub' };
}

/** Prefix length if `n` is a contiguous netmask like 255.255.252.0, else null. */
export function maskPrefix(n: number): number | null {
  for (let p = 0; p <= 32; p++) {
    if (n === 2 ** 32 - 2 ** (32 - p)) return p;
  }
  return null;
}

export interface Subnet {
  network: number;
  broadcast: number;
  prefix: number;
  size: number;
}

export function subnet(ip: number, prefix: number): Subnet {
  const size = 2 ** (32 - prefix);
  const network = Math.floor(ip / size) * size;
  return { network, broadcast: network + size - 1, prefix, size };
}

export function usableHosts(prefix: number): number {
  if (prefix === 32) return 1;
  if (prefix === 31) return 2; // point-to-point, RFC 3021
  return 2 ** (32 - prefix) - 2;
}

export function contains(s: Subnet, ip: number): boolean {
  return ip >= s.network && ip <= s.broadcast;
}

// ---- MAC addresses ----

export function macHex(token: string): string | null {
  const hex = token.replace(/[:.-]/g, '').toUpperCase();
  return /^[0-9A-F]{12}$/.test(hex) ? hex : null;
}

let ouiMap: Map<string, string> | null = null;
let ouiLoading: Promise<Map<string, string>> | null = null;

/** Parse the bundled oui.txt: "Vendor<TAB>OUI,OUI,..." per line. */
export function parseOui(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of text.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const vendor = line.slice(0, tab);
    for (const p of line.slice(tab + 1).split(',')) if (p) m.set(p, vendor);
  }
  return m;
}

export function setOui(m: Map<string, string>) {
  ouiMap = m;
}

export function loadOui(url = '/oui.txt'): Promise<Map<string, string>> {
  if (ouiMap) return Promise.resolve(ouiMap);
  if (!ouiLoading) {
    ouiLoading = fetch(url)
      .then((r) => r.text())
      .then((t) => (ouiMap = parseOui(t)))
      .catch(() => (ouiMap = new Map()));
  }
  return ouiLoading;
}

/** Longest-prefix vendor match: MA-S (36 bits), MA-M (28 bits), then MA-L (24 bits). */
export function vendorFor(hex: string): string | null {
  if (!ouiMap) return null;
  return ouiMap.get(hex.slice(0, 9)) ?? ouiMap.get(hex.slice(0, 7)) ?? ouiMap.get(hex.slice(0, 6)) ?? null;
}

// ---- tokens ----

export interface Token {
  text: string;
  from: number;
  to: number;
  cls: NetClass;
}

/** Valid network tokens in a line of text, with their color class. */
export function scanLine(line: string, offset = 0): Token[] {
  const out: Token[] = [];
  NET_RE.lastIndex = 0;
  for (let m; (m = NET_RE.exec(line)); ) {
    const t = m[0];
    const cls = tokenClass(t);
    if (cls) out.push({ text: t, from: offset + m.index, to: offset + m.index + t.length, cls });
  }
  return out;
}

export function tokenClass(t: string): NetClass | null {
  if (/[:-]/.test(t) || /^[0-9A-Fa-f]{4}\.[0-9A-Fa-f]{4}\.[0-9A-Fa-f]{4}$/.test(t)) {
    return macHex(t) ? 'mac' : null;
  }
  const [ip, pre] = t.split('/');
  const n = ipToNum(ip);
  if (n === null) return null;
  if (pre !== undefined && Number(pre) > 32) return null;
  return classify(n).cls;
}

const fmt = (n: number) => n.toLocaleString('en-US');

/**
 * Tooltip rows for a token. `subnets` are CIDRs found in open files, used to
 * say which one an address falls inside.
 */
export function describe(t: string, subnets: { cidr: string; where: string }[] = []): NetInfo | null {
  const cls = tokenClass(t);
  if (!cls) return null;
  if (cls === 'mac') {
    const hex = macHex(t)!;
    const b = parseInt(hex.slice(0, 2), 16);
    const local = (b & 2) !== 0;
    const vendor = vendorFor(hex);
    const rows: [string, string][] = [
      ['Vendor', vendor ?? (local ? 'None (locally assigned)' : ouiMap ? 'Unknown OUI' : 'Loading vendor list')],
      ['OUI', hex.slice(0, 6).replace(/(..)(..)(..)/, '$1-$2-$3')],
      ['Cast', b & 1 ? 'Multicast' : 'Unicast'],
      ['Scope', local ? 'Locally administered (often a randomized or VM MAC)' : 'Globally unique'],
    ];
    if (hex === 'FFFFFFFFFFFF') rows.unshift(['Note', 'Broadcast address']);
    return { token: t, cls, kind: 'MAC address', rows };
  }

  const [ipText, preText] = t.split('/');
  const n = ipToNum(ipText)!;
  const k = classify(n);

  if (preText !== undefined) {
    const p = Number(preText);
    const s = subnet(n, p);
    const rows: [string, string][] = [
      ['Network', `${numToIp(s.network)}/${p}`],
      [
        'Usable',
        p >= 31 ? `${numToIp(s.network)} to ${numToIp(s.broadcast)}` : `${numToIp(s.network + 1)} to ${numToIp(s.broadcast - 1)}`,
      ],
      ['Broadcast', p >= 31 ? 'None' : numToIp(s.broadcast)],
      ['Netmask', numToIp(2 ** 32 - s.size)],
      ['Wildcard', numToIp(s.size - 1)],
      ['Hosts', fmt(usableHosts(p))],
    ];
    if (s.network !== n) rows.push(['Note', `Host bits are set; the network is ${numToIp(s.network)}/${p}`]);
    return { token: t, cls: k.cls, kind: k.label, rows };
  }

  // A plain address. Netmasks get their own reading.
  const mp = maskPrefix(n);
  if (mp !== null && mp >= 8 && ipText.startsWith('255.')) {
    return {
      token: t,
      cls: 'loc',
      kind: 'Netmask',
      rows: [
        ['Prefix', `/${mp}`],
        ['Wildcard', numToIp(2 ** (32 - mp) - 1)],
        ['Hosts', fmt(usableHosts(mp))],
      ],
    };
  }
  const klass = n < ipToNum('128.0.0.0')! ? 'A' : n < ipToNum('192.0.0.0')! ? 'B' : n < ipToNum('224.0.0.0')! ? 'C' : 'D/E';
  let inside = 'No subnet in your open tabs';
  for (const { cidr, where } of subnets) {
    const [b, pp] = cidr.split('/');
    const bn = ipToNum(b);
    const p = Number(pp);
    if (bn === null || !(p < 32)) continue;
    if (contains(subnet(bn, p), n)) {
      inside = `${cidr} in ${where}`;
      break;
    }
  }
  return {
    token: t,
    cls: k.cls,
    kind: k.label,
    rows: [
      ['Address', ipText],
      ['Class', klass],
      ['Inside', inside],
    ],
  };
}

/** Every CIDR in a block of text. */
export function findSubnets(text: string): string[] {
  const out: string[] = [];
  NET_RE.lastIndex = 0;
  for (let m; (m = NET_RE.exec(text)); ) if (m[0].includes('/') && tokenClass(m[0])) out.push(m[0]);
  return out;
}
