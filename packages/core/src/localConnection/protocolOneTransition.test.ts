// The transition to protocol 2, until the first release after 28 December 2026, which removes this file with
// protocolOneTransition.ts: the app 0.2.2 of protocol 1, which the owner decided on 14 December 2026 the page still
// takes, and the app 0.2.4, which speaks protocol 2 with no origin proof and takes only the ready frame
// `{ ready: true }`, which the page still sends it under the owner's decision of 15 December 2026.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCAL_PORTS } from './localPorts.ts';
import { handedOver, INTENT, PAGE, settledYet } from './playedApp.testing.ts';
import { PROBE_WAIT_MS } from './protocolOneTransition.ts';

test('the app of protocol 1 is taken once no port proves the session, and its frames carry no ready frame',
  async () => {
    const { app, connection } = await handedOver();
    app.plays = { [LOCAL_PORTS[0]]: 'refuse', [LOCAL_PORTS[1]]: 'protocol1' };
    const wallet = (await connection.connect())!;
    assert.equal(wallet.host, 'local');
    assert.equal(app.sockets.length, LOCAL_PORTS.length);
    assert.equal(new URL(app.socket.url).port, String(LOCAL_PORTS[1]));
    assert.equal(app.socket.closed, false);
    const status = wallet.request('status');
    const { request } = await app.read() as { request: { id: string } };
    await app.reply({ event: { id: request.id, kind: 'result', result: { connected: true } } });
    assert.deepEqual(await status, { connected: true });
  });

test('another app that greets in protocol 1 and seals nothing fails the probe in 10 seconds, and the app is taken',
  async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { app, connection } = await handedOver();
    app.plays = { [LOCAL_PORTS[0]]: 'squat1', [LOCAL_PORTS[2]]: 'protocol1' };
    const connecting = connection.connect();
    await app.socketCount(LOCAL_PORTS.length);
    const squatter = app.sockets[0];
    // The scan ended with no app of protocol 2, so the page probes the first port of protocol 1.
    await squatter.sentCount(1);
    t.mock.timers.tick(PROBE_WAIT_MS - 1);
    assert.equal(await settledYet(connecting), false);
    assert.equal(squatter.closed, false);
    t.mock.timers.tick(1);
    const wallet = (await connecting)!;
    assert.equal(squatter.closed, true);
    assert.equal(new URL(app.socket.url).port, String(LOCAL_PORTS[2]));
    const status = wallet.request('status');
    const { request } = await app.read() as { request: { id: string } };
    await app.reply({ event: { id: request.id, kind: 'result', result: { connected: true } } });
    assert.deepEqual(await status, { connected: true });
  });

test('a page of this SDK connects to the app 0.2.4, whose hello declares no origin proof, with the ready frame '
  + '{ ready: true } alone, from a site the app knows or not', async () => {
  for (const bound of [true, false]) {
    const { app, connection } = await handedOver({ bound });
    assert.match(await connection.handOver(PAGE), INTENT);
    app.plays = { [LOCAL_PORTS[0]]: 'noOrigin' };
    const wallet = (await connection.connect())!;
    assert.equal(wallet.host, 'local');
    assert.deepEqual(app.readyFrames, [{ ready: true }]);
    assert.equal(app.socket.closed, false);
    const status = wallet.request('status');
    const { request } = await app.read() as { request: { id: string } };
    await app.reply({ event: { id: request.id, kind: 'result', result: { connected: true } } });
    assert.deepEqual(await status, { connected: true });
  }
});
