import { describe, expect, it } from 'vitest';
import { ADDRESSES, addressesAfterSwitch } from './ZaiCredentialForm';

const PRELIVE = {
  tokenUrl: ADDRESSES.PRELIVE.token,
  coreApiUrl: ADDRESSES.PRELIVE.core,
  platformApiUrl: ADDRESSES.PRELIVE.platform,
};
const PRODUCTION = {
  tokenUrl: ADDRESSES.PRODUCTION.token,
  coreApiUrl: ADDRESSES.PRODUCTION.core,
  platformApiUrl: ADDRESSES.PRODUCTION.platform,
};

describe('the default addresses', () => {
  it('are the ones Zai documents for each environment', () => {
    expect(ADDRESSES.PRELIVE).toEqual({
      token: 'https://au-0000.sandbox.auth.assemblypay.com/tokens',
      core: 'https://test.api.promisepay.com',
      platform: 'https://sandbox.au-0000.api.assemblypay.com',
    });
    expect(ADDRESSES.PRODUCTION.core).toBe('https://secure.api.promisepay.com');
    expect(ADDRESSES.PRODUCTION.token).toBe('https://au-0000.auth.assemblypay.com/tokens');
  });

  it('are https with no trailing slash, which is what the API accepts', () => {
    for (const env of Object.values(ADDRESSES)) {
      for (const url of Object.values(env)) expect(url).toMatch(/^https:\/\/\S+[^/\s]$/);
    }
  });
});

describe('addressesAfterSwitch', () => {
  it('moves untouched defaults to the new environment, both ways', () => {
    expect(addressesAfterSwitch(PRELIVE, 'PRELIVE', 'PRODUCTION')).toEqual(PRODUCTION);
    expect(addressesAfterSwitch(PRODUCTION, 'PRODUCTION', 'PRELIVE')).toEqual(PRELIVE);
  });

  it('keeps an address the operator changed, and replaces only the others', () => {
    const edited = { ...PRELIVE, coreApiUrl: 'https://my.proxy.example/core' };
    expect(addressesAfterSwitch(edited, 'PRELIVE', 'PRODUCTION')).toEqual({
      ...PRODUCTION,
      coreApiUrl: 'https://my.proxy.example/core',
    });
  });

  it('fills a field that was cleared', () => {
    const cleared = { ...PRELIVE, platformApiUrl: '  ' };
    expect(addressesAfterSwitch(cleared, 'PRELIVE', 'PRODUCTION').platformApiUrl).toBe(
      ADDRESSES.PRODUCTION.platform,
    );
  });

  it('changes nothing when the environment is not really switched', () => {
    expect(addressesAfterSwitch(PRELIVE, 'PRELIVE', 'PRELIVE')).toEqual(PRELIVE);
  });
});
