import { bucketOf } from './address.ts';

describe('bucketOf', () => {
  it('keeps an IPv4 address as its own bucket', () => {
    expect(bucketOf('81.2.69.142')).toBe('81.2.69.142');
  });

  /* One phone or home connection usually gets a whole /64. */
  it('buckets an IPv6 address by its /64', () => {
    expect(bucketOf('2a02:c7c:5b2e:4d00:1c3f:9a2b:7e11:4c09')).toBe(
      '2a02:c7c:5b2e:4d00::/64',
    );
  });

  it('puts two addresses in one /64 in the same bucket', () => {
    expect(bucketOf('2a02:c7c:5b2e:4d00::1')).toBe(
      bucketOf('2a02:c7c:5b2e:4d00:ffff:ffff:ffff:fffe'),
    );
  });

  it.each([
    ['::1', '0:0:0:0::/64'],
    ['2001:db8::', '2001:db8:0:0::/64'],
    ['2001:DB8:0:0:0:0:0:1', '2001:db8:0:0::/64'],
    ['2001:0db8:0000::1', '2001:db8:0:0::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
  ])('reads %s', (address, expected) => {
    expect(bucketOf(address)).toBe(expected);
  });

  it('reads an IPv4 address in IPv6 form as the IPv4 address', () => {
    expect(bucketOf('::ffff:81.2.69.142')).toBe('81.2.69.142');
  });

  /* Unparseable still gets limited, in a bucket of its own. */
  it.each([
    ['two double colons', '2001::db8::1'],
    ['too many groups', '1:2:3:4:5:6:7:8:9'],
    ['too few groups', '1:2:3'],
    ['a double colon with nothing to fill', '1:2:3:4::5:6:7:8'],
    ['a group that is not hex', '2001:db8:zz::1'],
  ])('gives %s a bucket of its own', (_label, address) => {
    expect(bucketOf(address)).toBe(address.toLowerCase());
  });
});
