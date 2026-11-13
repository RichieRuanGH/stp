import type { ZaiConfig } from '@stp/zai-client';
import { ZaiClientSource } from './zai-client-source';
import type { OpenLookup, ZaiCredentialService } from './zai-credential.service';

const CONFIG: ZaiConfig = {
  clientId: 'id',
  clientSecret: 'secret',
  scope: 'scope',
  authUrl: 'https://auth.example/tokens',
  coreApiUrl: 'https://core.example',
  platformApiUrl: 'https://platform.example',
};

function sourceOver(lookup: () => OpenLookup): { source: ZaiClientSource; opened: () => number } {
  let n = 0;
  const credentials = {
    openEnabled: async () => {
      n += 1;
      return lookup();
    },
  } as unknown as ZaiCredentialService;
  return { source: new ZaiClientSource(credentials), opened: () => n };
}

const open = (version: string): OpenLookup => ({
  ok: true,
  credential: { version, name: `cred-${version}`, environment: 'PRELIVE', config: CONFIG },
});

describe('ZaiClientSource', () => {
  it('has no client when no credential is switched on, whatever the environment holds', async () => {
    // The server's STP_ZAI_* variables are not a way in: nothing here reads them.
    process.env['ZAI_CLIENT_ID'] = 'from-the-environment';
    process.env['ZAI_CLIENT_SECRET'] = 'from-the-environment';
    process.env['ZAI_SCOPE'] = 'from-the-environment';
    try {
      const { source } = sourceOver(() => ({ ok: false, reason: 'NONE' }));
      expect(await source.current()).toEqual({
        client: null,
        origin: { source: 'NONE' },
        hosts: null,
        problem: null,
      });
    } finally {
      delete process.env['ZAI_CLIENT_ID'];
      delete process.env['ZAI_CLIENT_SECRET'];
      delete process.env['ZAI_SCOPE'];
    }
  });

  it('says why when the switched-on credential cannot be opened, and has no client', async () => {
    const { source } = sourceOver(() => ({ ok: false, reason: 'UNREADABLE', problem: 'bad key' }));
    expect(await source.current()).toMatchObject({
      client: null,
      origin: { source: 'NONE' },
      problem: 'bad key',
    });
  });

  it('names the credential and its addresses, and never a secret', async () => {
    const { source } = sourceOver(() => open('c1'));
    const got = await source.current();
    expect(got.origin).toEqual({
      source: 'DATABASE',
      credentialId: 'c1',
      name: 'cred-c1',
      environment: 'PRELIVE',
    });
    expect(got.hosts).toEqual({
      authUrl: CONFIG.authUrl,
      coreApiUrl: CONFIG.coreApiUrl,
      platformApiUrl: CONFIG.platformApiUrl,
    });
    expect(JSON.stringify(got.hosts)).not.toContain('secret');
  });

  it('builds the client once per credential, and again only when another is switched on', async () => {
    let version = 'c1';
    const { source, opened } = sourceOver(() => open(version));
    const a = await source.current();
    const again = await source.current();
    expect(again.client).toBe(a.client);
    expect(opened()).toBe(2); // looked up every call, so a switch is seen at once

    version = 'c2';
    const b = await source.current();
    expect(b.client).not.toBe(a.client);
    expect(b.origin).toMatchObject({ credentialId: 'c2' });
  });
});
