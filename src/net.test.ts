import { describe as d, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { classify, describe, findSubnets, ipToNum, maskPrefix, numToIp, parseOui, scanLine, setOui, subnet, usableHosts, vendorFor, macHex } from './net';

// All addresses here are made-up examples.
const row = (info: ReturnType<typeof describe>, k: string) => info!.rows.find((r) => r[0] === k)?.[1];

d('IPv4 parsing', () => {
  it('round-trips', () => {
    expect(numToIp(ipToNum('10.20.0.2')!)).toBe('10.20.0.2');
    expect(ipToNum('255.255.255.255')).toBe(2 ** 32 - 1);
  });
  it('rejects bad octets', () => {
    expect(ipToNum('256.1.1.1')).toBeNull();
    expect(ipToNum('1.2.3')).toBeNull();
  });
});

d('classify', () => {
  it('knows the private and special ranges', () => {
    expect(classify(ipToNum('10.20.8.1')!).cls).toBe('priv');
    expect(classify(ipToNum('172.31.255.1')!).cls).toBe('priv');
    expect(classify(ipToNum('172.32.0.1')!).cls).toBe('pub');
    expect(classify(ipToNum('192.168.1.10')!).cls).toBe('priv');
    expect(classify(ipToNum('100.64.10.2')!).label).toMatch(/Carrier-grade NAT/);
    expect(classify(ipToNum('169.254.12.7')!).label).toMatch(/Link-local/);
    expect(classify(ipToNum('127.0.0.1')!).cls).toBe('loc');
    expect(classify(ipToNum('203.0.113.17')!).label).toMatch(/Documentation/);
    expect(classify(ipToNum('8.8.8.8')!).label).toBe('Public internet');
  });
});

d('subnet math', () => {
  it('/22', () => {
    const i = describe('10.20.0.0/22')!;
    expect(row(i, 'Network')).toBe('10.20.0.0/22');
    expect(row(i, 'Usable')).toBe('10.20.0.1 to 10.20.3.254');
    expect(row(i, 'Broadcast')).toBe('10.20.3.255');
    expect(row(i, 'Netmask')).toBe('255.255.252.0');
    expect(row(i, 'Wildcard')).toBe('0.0.3.255');
    expect(row(i, 'Hosts')).toBe('1,022');
  });
  it('host bits set', () => {
    const i = describe('192.168.5.77/24')!;
    expect(row(i, 'Network')).toBe('192.168.5.0/24');
    expect(row(i, 'Note')).toMatch(/Host bits/);
  });
  it('/31, /32 and /0', () => {
    expect(usableHosts(31)).toBe(2);
    expect(usableHosts(32)).toBe(1);
    expect(row(describe('198.51.100.6/31'), 'Usable')).toBe('198.51.100.6 to 198.51.100.7');
    expect(row(describe('0.0.0.0/0'), 'Hosts')).toBe('4,294,967,294');
    const s = subnet(ipToNum('10.0.0.1')!, 8);
    expect(numToIp(s.broadcast)).toBe('10.255.255.255');
  });
  it('netmasks', () => {
    expect(maskPrefix(ipToNum('255.255.252.0')!)).toBe(22);
    expect(maskPrefix(ipToNum('255.0.255.0')!)).toBeNull();
    const i = describe('255.255.255.0')!;
    expect(i.kind).toBe('Netmask');
    expect(row(i, 'Prefix')).toBe('/24');
  });
  it('finds the subnet an address is inside', () => {
    const subs = findSubnets('allow 10.20.0.0/22;\nset_real_ip_from 203.0.113.0/24;').map((c) => ({ cidr: c, where: 'site.conf' }));
    expect(row(describe('10.20.1.15', subs), 'Inside')).toBe('10.20.0.0/22 in site.conf');
    expect(row(describe('10.20.8.1', subs), 'Inside')).toMatch(/^No subnet/);
  });
});

d('scanning text', () => {
  it('finds IPs, CIDRs and MACs and skips look-alikes', () => {
    const line = 'allow 10.20.0.0/22; mac 00:1b:21:3a:4c:5d alt 00-50-56-9C-1F-22 cisco 001b.213a.4c5d ver 1.2.3.4.5 bad 300.1.1.1 big 10.0.0.0/40 time 12:30:45';
    const toks = scanLine(line).map((t) => [t.text, t.cls]);
    expect(toks).toEqual([
      ['10.20.0.0/22', 'priv'],
      ['00:1b:21:3a:4c:5d', 'mac'],
      ['00-50-56-9C-1F-22', 'mac'],
      ['001b.213a.4c5d', 'mac'],
    ]);
  });
  it('keeps offsets', () => {
    const [t] = scanLine('x=192.0.2.44;', 100);
    expect([t.text, t.from, t.to]).toEqual(['192.0.2.44', 102, 112]);
  });
  it('ignores mixed separators', () => {
    expect(scanLine('00:1b-21:3a:4c:5d')).toEqual([]);
  });
});

d('MAC vendors from the bundled IEEE list', () => {
  const text = readFileSync(new URL('../public/oui.txt', import.meta.url), 'utf8');
  setOui(parseOui(text));
  it('looks up common vendors', () => {
    expect(vendorFor(macHex('b8:27:eb:4f:12:9a')!)).toBe('Raspberry Pi Foundation');
    expect(vendorFor(macHex('00:0c:29:ab:cd:01')!)).toMatch(/VMware/);
    expect(row(describe('00:50:56:9c:1f:22'), 'Vendor')).toMatch(/VMware/);
  });
  it('flags locally administered and multicast', () => {
    expect(row(describe('02:42:ac:11:00:02'), 'Scope')).toMatch(/Locally administered/);
    expect(row(describe('01:00:5e:00:00:fb'), 'Cast')).toBe('Multicast');
  });
});
