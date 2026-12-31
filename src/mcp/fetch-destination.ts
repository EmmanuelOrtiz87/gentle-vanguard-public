import { BlockList, isIP } from 'node:net';
import dns from 'node:dns/promises';

const special = new BlockList();
for (const range of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
]) {
  const [network, bits] = range.split('/');
  special.addSubnet(network, Number(bits), 'ipv4');
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
special.addSubnet('2001::', 23, 'ipv6');
special.addSubnet('2001:db8::', 32, 'ipv6');
special.addSubnet('2002::', 16, 'ipv6');
special.addSubnet('3fff::', 20, 'ipv6');

function publicIP(address: string) {
  if (isIP(address) === 4) return !special.check(address, 'ipv4');
  return (
    isIP(address) === 6 &&
    !address.includes('%') &&
    globalV6.check(address, 'ipv6') &&
    !special.check(address, 'ipv6')
  );
}

async function resolveAll(host: string) {
  return (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address);
}

/** Validate locally before either cache. The reader service resolves its destination independently. */
export async function publicDestination(value: unknown, lookup = resolveAll): Promise<string> {
  const denied = new Error('Destino de lectura no permitido o no verificable');
  if (
    typeof value !== 'string' ||
    !/^https?:\/\//i.test(value) ||
    /[\s\\\x00-\x1f\x7f]/.test(value)
  )
    throw denied;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw denied;
  }
  if (url.username || url.password || value.split(/[/?#]/)[2]?.includes('@')) throw denied;
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isIP(host)) {
    if (!publicIP(host)) throw denied;
  } else {
    if (
      !host.includes('.') ||
      /(?:^|\.)(?:localhost|local|internal|lan|home|onion|arpa)$/i.test(host) ||
      host
        .split('.')
        .some(
          (part) => !/^[a-z0-9-]{1,63}$/i.test(part) || part.startsWith('-') || part.endsWith('-'),
        )
    )
      throw denied;
    let addresses: string[];
    try {
      addresses = await lookup(host);
    } catch {
      throw denied;
    }
    if (!addresses.length || !addresses.every(publicIP)) throw denied;
  }
  url.hash = '';
  return url.href;
}
