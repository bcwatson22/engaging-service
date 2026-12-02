/* The rate-limit bucket for a client address. An IPv4 address is its own
   bucket. An IPv6 address is bucketed by its /64: a single home or phone
   connection is usually handed a whole /64, so limiting full addresses would
   let one visitor rotate through millions of them. */

const hextetsOf = (address: string): string[] | null => {
  const [head, tail, ...rest] = address.split('::');

  if (rest.length > 0) return null;

  const left = head ? head.split(':') : [];
  const right = tail === undefined ? [] : tail ? tail.split(':') : [];
  const missing = 8 - left.length - right.length;

  if (tail === undefined ? missing !== 0 : missing < 1) return null;

  return [...left, ...Array.from({ length: missing }, () => '0'), ...right];
};

const isHextet = (part: string): boolean => /^[0-9a-f]{1,4}$/i.test(part);

const bucketOf = (address: string): string => {
  if (!address.includes(':')) return address;

  /* An IPv4 address carried in IPv6 form is the IPv4 address. */
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);

  if (mapped) return mapped[1];

  const hextets = hextetsOf(address.split('%')[0]);

  /* Anything unparseable gets a bucket of its own rather than slipping
     through unlimited. */
  if (!hextets || !hextets.every(isHextet)) return address.toLowerCase();

  return `${hextets
    .slice(0, 4)
    .map((part) => Number.parseInt(part, 16).toString(16))
    .join(':')}::/64`;
};

export { bucketOf };
