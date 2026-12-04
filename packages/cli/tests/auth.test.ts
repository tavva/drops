// ABOUTME: Verifies secure PKCE generation, loopback callback validation, and browser launching.
// ABOUTME: Keeps browser and timing effects injectable so the authentication flow is deterministic.
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { request } from 'node:http';
import { connect, createServer } from 'node:net';

import { describe, expect, it, vi } from 'vitest';

import {
  buildAuthorizeUrl,
  createDeviceLabel,
  createPkce,
  openSystemBrowser,
  browserAuthorizationInstructions,
  waitForBrowserAuthorization,
} from '../src/auth.js';

function get(url: string, options: { method?: string; host?: string } = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method ?? 'GET',
        headers: options.host === undefined ? {} : { host: options.host },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      },
    );
    req.once('error', reject);
    req.end();
  });
}

// Asks the OS for an unused loopback port so tests never collide with other local listeners.
// The callback accepts only IANA dynamic ports, which Linux's ephemeral range does not
// cover, so the test picks a free port from that range itself rather than asking for port 0.
async function freePort(): Promise<number> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const port = 49_152 + Math.floor(Math.random() * (65_535 - 49_152 + 1));
    const server = createServer();
    const bound = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (!bound) continue;
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    return port;
  }
  throw new Error('Could not allocate a test port');
}

describe('PKCE and authorisation URL', () => {
  it('creates a verifier with at least 256 bits and its S256 base64url challenge', () => {
    const first = createPkce();
    const second = createPkce();

    expect(Buffer.from(first.verifier, 'base64url').byteLength).toBeGreaterThanOrEqual(32);
    expect(first.verifier).not.toBe(second.verifier);
    expect(first.state).not.toBe(second.state);
    expect(Buffer.from(first.state, 'base64url').byteLength).toBeGreaterThanOrEqual(32);
    expect(first.challenge).toBe(createHash('sha256').update(first.verifier).digest('base64url'));
  });

  it('builds the exact server authorisation query', () => {
    const result = buildAuthorizeUrl('https://drops.example.com', {
      redirectUri: 'http://127.0.0.1:54321/callback',
      state: 'state-value',
      challenge: 'challenge-value',
    });

    expect(result).toBe(
      'https://drops.example.com/app/cli/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A54321%2Fcallback&state=state-value&code_challenge=challenge-value&code_challenge_method=S256',
    );
  });
});

describe('loopback browser authorisation', () => {
  it('completes headless Linux approval through the printed callback without launching a browser', async () => {
    let reported = '';
    const spawn = vi.fn();
    const pending = waitForBrowserAuthorization({
      origin: 'https://drops.example.com',
      state: 'headless-state',
      challenge: 'challenge',
      timeoutMs: 2_000,
      portCandidates: [await freePort()],
      onAuthorizeUrl: (url) => { reported = url; },
      openBrowser: (url) => openSystemBrowser(url, spawn, 'linux', {}),
    });
    await vi.waitFor(() => expect(reported).not.toBe(''));
    const redirectUri = new URL(reported).searchParams.get('redirect_uri')!;
    await get(`${redirectUri}?state=headless-state&code=approved-code`);
    await expect(pending).resolves.toEqual({ redirectUri, code: 'approved-code' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('reports the copyable authorisation URL before trying to open the browser', async () => {
    let reported = '';
    let opened = '';
    const pending = waitForBrowserAuthorization({
      origin: 'https://drops.example.com',
      state: 'expected-state',
      challenge: 'challenge',
      timeoutMs: 2_000,
      portCandidates: [await freePort()],
      onAuthorizeUrl: (url) => {
        reported = url;
      },
      openBrowser: async (url) => {
        opened = url;
        expect(reported).toBe(url);
        throw new Error('open failed');
      },
    });

    await expect(pending).rejects.toMatchObject({ code: 'authorisation_denied', exitCode: 3 });
    expect(reported).toBe(opened);
    expect(reported).toContain('https://drops.example.com/app/cli/authorize?');
  });

  it('binds in the private dynamic range and accepts only the exact callback, state, and host', async () => {
    let opened = '';
    const pending = waitForBrowserAuthorization({
      origin: 'https://drops.example.com',
      state: 'expected-state',
      challenge: 'challenge',
      timeoutMs: 2_000,
      portCandidates: [50_123],
      openBrowser: async (url) => {
        opened = url;
      },
    });
    await vi.waitFor(() => expect(opened).not.toBe(''));

    const redirect = new URL(new URL(opened).searchParams.get('redirect_uri')!);
    expect(redirect.hostname).toBe('127.0.0.1');
    expect(Number(redirect.port)).toBeGreaterThanOrEqual(49_152);
    expect(Number(redirect.port)).toBeLessThanOrEqual(65_535);

    await expect(get(`${redirect.origin}/other?state=expected-state&code=secret-code`)).resolves.toMatchObject({ status: 404 });
    await expect(get(`${redirect.href}?state=expected-state&code=secret-code`, { method: 'POST' })).resolves.toMatchObject({ status: 405 });
    await expect(get(`${redirect.href}?state=expected-state&code=secret-code`, { host: 'localhost:50123' })).resolves.toMatchObject({ status: 400 });

    const completion = get(`${redirect.href}?state=expected-state&code=one-time-code`);
    await expect(pending).resolves.toEqual({
      code: 'one-time-code',
      redirectUri: 'http://127.0.0.1:50123/callback',
    });
    await expect(completion).resolves.toMatchObject({ status: 200 });
    await expect(get(`${redirect.href}?state=expected-state&code=again`)).rejects.toThrow();
  });

  it.each([
    ['state mismatch', '?state=wrong&code=secret-code'],
    ['missing code', '?state=expected-state'],
    ['browser denial', '?state=expected-state&error=access_denied'],
  ])('denies %s without including callback secrets in the error', async (_name, query) => {
    let redirectUri = '';
    const pending = waitForBrowserAuthorization({
      origin: 'https://drops.example.com',
      state: 'expected-state',
      challenge: 'challenge',
      timeoutMs: 2_000,
      portCandidates: [await freePort()],
      openBrowser: async (url) => {
        redirectUri = new URL(url).searchParams.get('redirect_uri')!;
      },
    });
    const settled = pending.catch((error: unknown) => error);
    await vi.waitFor(() => expect(redirectUri).not.toBe(''));
    await get(`${redirectUri}${query}`);
    const error = await settled;
    expect(error).toMatchObject({ code: 'authorisation_denied', exitCode: 3 });
    expect(JSON.stringify(error)).not.toContain('secret-code');
    await expect(get(`${redirectUri}?state=expected-state&code=again`)).rejects.toThrow();
  });

  it.each([
    ['missing state', '?error=access_denied'],
    ['mismatched state', '?state=wrong&error=access_denied'],
  ])('validates state before accepting a denial with %s', async (_name, query) => {
    let redirectUri = '';
    const pending = waitForBrowserAuthorization({
      origin: 'https://drops.example.com',
      state: 'expected-state',
      challenge: 'challenge',
      timeoutMs: 2_000,
      portCandidates: [await freePort()],
      openBrowser: async (url) => {
        redirectUri = new URL(url).searchParams.get('redirect_uri')!;
      },
    });
    const settled = pending.catch((error: unknown) => error);
    await vi.waitFor(() => expect(redirectUri).not.toBe(''));
    await get(`${redirectUri}${query}`);

    await expect(settled).resolves.toMatchObject({
      code: 'authorisation_denied',
      message: 'The browser returned an invalid authorisation response',
      exitCode: 3,
    });
    await expect(get(`${redirectUri}?state=expected-state&code=again`)).rejects.toThrow();
  });

  it('maps the five-minute timeout to authorisation_denied and closes the listener', async () => {
    let redirectUri = '';
    const pending = waitForBrowserAuthorization({
      origin: 'https://drops.example.com',
      state: 'expected-state',
      challenge: 'challenge',
      timeoutMs: 10,
      portCandidates: [await freePort()],
      openBrowser: async (url) => {
        redirectUri = new URL(url).searchParams.get('redirect_uri')!;
      },
    });

    await expect(pending).rejects.toMatchObject({ code: 'authorisation_denied', exitCode: 3 });
    await expect(get(`${redirectUri}?state=expected-state&code=late`)).rejects.toThrow();
  });

  it('times out within bounds and closes a raw TCP connection that never sends a request', async () => {
    let redirectUri = '';
    let notifyOpened!: () => void;
    const opened = new Promise<void>((resolve) => {
      notifyOpened = resolve;
    });
    const pending = waitForBrowserAuthorization({
      origin: 'https://drops.example.com',
      state: 'expected-state',
      challenge: 'challenge',
      timeoutMs: 100,
      portCandidates: [await freePort()],
      openBrowser: async (url) => {
        redirectUri = new URL(url).searchParams.get('redirect_uri')!;
        notifyOpened();
      },
    });
    const settled = pending.catch((error: unknown) => error);
    await opened;
    const redirect = new URL(redirectUri);
    const socket = connect({ host: redirect.hostname, port: Number(redirect.port) });
    await once(socket, 'connect');
    const socketClosed = once(socket, 'close');

    let deadlineTimer!: NodeJS.Timeout;
    const deadline = new Promise<'deadline'>((resolve) => {
      deadlineTimer = setTimeout(() => resolve('deadline'), 250);
    });
    const outcome = await Promise.race([settled, deadline]);
    clearTimeout(deadlineTimer);
    if (outcome === 'deadline') socket.destroy();

    expect(outcome).toMatchObject({ code: 'authorisation_denied', exitCode: 3 });
    await socketClosed;
    await expect(get(`${redirectUri}?state=expected-state&code=late`)).rejects.toThrow();
  });

  it('settles once and closes the listener when the browser aborts a valid callback response', async () => {
    let redirectUri = '';
    let notifyOpened!: () => void;
    const opened = new Promise<void>((resolve) => {
      notifyOpened = resolve;
    });
    const pending = waitForBrowserAuthorization({
      origin: 'https://drops.example.com',
      state: 'expected-state',
      challenge: 'challenge',
      timeoutMs: 100,
      portCandidates: [await freePort()],
      openBrowser: async (url) => {
        redirectUri = new URL(url).searchParams.get('redirect_uri')!;
        notifyOpened();
      },
    });
    await opened;
    const redirect = new URL(redirectUri);
    const socket = connect({ host: redirect.hostname, port: Number(redirect.port) });
    await once(socket, 'connect');
    socket.write(
      `GET ${redirect.pathname}?state=expected-state&code=one-time-code HTTP/1.1\r\nHost: ${redirect.host}\r\nConnection: keep-alive\r\n\r\n`,
      () => socket.resetAndDestroy(),
    );

    await expect(pending).resolves.toEqual({ code: 'one-time-code', redirectUri });
    await new Promise((resolve) => setTimeout(resolve, 60));
    await expect(get(`${redirectUri}?state=expected-state&code=again`)).rejects.toThrow();
  });

  it('retries a busy candidate port and closes the listener when opening the browser fails', async () => {
    const busyPort = await freePort();
    let fallbackPort = await freePort();
    while (fallbackPort === busyPort) fallbackPort = await freePort();
    let opened = '';
    const first = waitForBrowserAuthorization({
      origin: 'https://drops.example.com',
      state: 'first-state',
      challenge: 'challenge',
      timeoutMs: 2_000,
      portCandidates: [busyPort],
      openBrowser: async (url) => {
        opened = new URL(url).searchParams.get('redirect_uri')!;
      },
    });
    const firstSettled = first.catch((error: unknown) => error);
    await vi.waitFor(() => expect(opened).not.toBe(''));

    const failed = waitForBrowserAuthorization({
      origin: 'https://drops.example.com',
      state: 'second-state',
      challenge: 'challenge',
      timeoutMs: 2_000,
      portCandidates: [busyPort, fallbackPort],
      openBrowser: async (url) => {
        expect(new URL(new URL(url).searchParams.get('redirect_uri')!).port).toBe(String(fallbackPort));
        throw new Error('open failed with drops_cli_secret');
      },
    });
    await expect(failed).rejects.toMatchObject({ code: 'authorisation_denied', exitCode: 3 });
    await expect(get(`http://127.0.0.1:${fallbackPort}/callback`)).rejects.toThrow();

    await get(`${opened}?state=first-state&error=access_denied`);
    await expect(firstSettled).resolves.toMatchObject({ code: 'authorisation_denied' });
  });
});

describe('browser opener and device label', () => {
  it('skips browser launching on headless Linux and SSH sessions', async () => {
    const spawn = vi.fn();
    await openSystemBrowser('https://drops.example.com', spawn, 'linux', {});
    await openSystemBrowser('https://drops.example.com', spawn, 'linux', { DISPLAY: ':0', SSH_CONNECTION: 'remote' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('uses xdg-open on Linux desktops and permits manual approval if it is unavailable', async () => {
    const spawn = vi.fn(() => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('error', new Error('ENOENT')));
      return child;
    });
    await expect(openSystemBrowser('https://drops.example.com', spawn as never, 'linux', { DISPLAY: ':0' })).resolves.toBeUndefined();
    expect(spawn).toHaveBeenCalledWith('/usr/bin/xdg-open', ['https://drops.example.com'], expect.any(Object));
  });

  it('prints an SSH tunnel bound to localhost using the actual callback port', () => {
    const url = buildAuthorizeUrl('https://drops.example.com', {
      redirectUri: 'http://127.0.0.1:54321/callback', state: 'state', challenge: 'challenge',
    });
    expect(browserAuthorizationInstructions(url, 'linux')).toContain(
      'ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:54321:127.0.0.1:54321 user@server',
    );
    expect(browserAuthorizationInstructions(url, 'darwin')).toBe(`Open this URL if the browser does not open:\n${url}`);
  });

  it('uses the absolute trusted macOS opener and waits for its spawn event', async () => {
    const spawn = vi.fn(() => {
      const child = new EventEmitter();
      Object.assign(child, { unref: vi.fn() });
      queueMicrotask(() => child.emit('spawn'));
      return child;
    });

    await openSystemBrowser('https://drops.example.com', spawn as never, 'darwin');

    expect(spawn).toHaveBeenCalledWith('/usr/bin/open', ['https://drops.example.com'], expect.any(Object));
  });

  it('sanitises every Unicode control character, caps the full label, and has a nonempty fallback', () => {
    expect(createDeviceLabel(() => 'Ben\u0000s\u0085Mac')).toBe('Drops CLI on BensMac');
    expect(createDeviceLabel(() => 'x'.repeat(200))).toBe(`Drops CLI on ${'x'.repeat(87)}`);
    expect(createDeviceLabel(() => '\u0000\u0085')).toBe('Drops CLI on unknown host');
  });

  it('truncates by Unicode code point without producing a lone surrogate', () => {
    const label = createDeviceLabel(() => `${'x'.repeat(86)}😀😀`);

    expect(Array.from(label)).toHaveLength(100);
    expect(label).toBe(`Drops CLI on ${'x'.repeat(86)}😀`);
    expect(label).not.toMatch(/[\uD800-\uDFFF]$/u);
    expect(JSON.parse(JSON.stringify({ label }))).toEqual({ label });
  });
});
