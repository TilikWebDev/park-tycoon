#!/usr/bin/env node
/**
 * What a guest does in a visit and how full the rides are (balance stand, base plan): rides and shop visits per
 * guest, money spent, time in the park, queue waits; per ride — riders per game day and per real minute.
 * Watches 8 months and counts whole visits only: guests who arrived in the first 4 months (and have left).
 *
 *   npm run visit                 # build up for 30 months, then watch 8
 *   npm run visit -- --months 20  # build up for 20 months
 */
import { createServer } from 'vite';

const argv = process.argv.slice(2);
const at = argv.indexOf('--months');
const months = at >= 0 ? Number(argv[at + 1]) : 30;
globalThis.document ??= { documentElement: {} };
const server = await createServer({ appType: 'custom', logLevel: 'error', server: { middlewareMode: true, hmr: false } });
try {
  const bal = await server.ssrLoadModule('/src/dev/balance.ts');
  bal.runBalance(months);
  const { world, sim } = bal.last;
  const prev = new Map(), joined = new Map(), stats = new Map(), left = [], rideWaits = new Map(), rideIn = new Map();
  const st = (g) => stats.get(g.id) ?? stats.set(g.id, { rides: 0, shops: 0, waits: [] }).get(g.id);
  let t = 0, guestSum = 0, samples = 0;
  const WATCH = 8 * 120 * 10;
  const ARRIVE_BY = 4 * 120;
  for (let i = 0; i < WATCH; i++) {
    sim.update(0.1);
    t += 0.1;
    if (i % 10 === 0) {
      guestSum += sim.guests.filter((g) => g.state !== 'arriving' && g.state !== 'departing').length;
      samples++;
    }
    for (const g of sim.guests) {
      if (prev.get(g.id) === g.state) continue;
      const b = g.target !== null ? world.buildings.get(g.target) : undefined;
      if (g.state === 'arriving' && t < ARRIVE_BY) st(g);
      if (g.state === 'queuing') joined.set(g.id, t);
      if (g.state === 'entering' && b && b.def.category === 'ride') rideIn.set(b.def.id, (rideIn.get(b.def.id) ?? 0) + 1);
      if (g.state === 'entering' && b && stats.has(g.id)) {
        const s = st(g);
        if (b.def.category === 'ride') {
          s.rides++;
          if (joined.has(g.id)) {
            const w = t - joined.get(g.id);
            s.waits.push(w);
            (rideWaits.get(b.def.id) ?? rideWaits.set(b.def.id, []).get(b.def.id)).push(w);
          }
        } else s.shops++;
        joined.delete(g.id);
      }
      if (g.state === 'departing' && stats.has(g.id)) {
        left.push({ ...stats.get(g.id), stay: g.age, spent: g.spent });
        stats.delete(g.id);
      }
      prev.set(g.id, g.state);
    }
  }
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  console.log(`Guests in the park ~${Math.round(guestSum / samples)}; whole visits counted: ${left.length}`);
  console.log(`Per visit: rides ${avg(left.map((l) => l.rides)).toFixed(1)}, shops ${avg(left.map((l) => l.shops)).toFixed(1)}, spent ${avg(left.map((l) => l.spent)).toFixed(0)}, stay ${avg(left.map((l) => l.stay)).toFixed(0)} s (a game month is 120 s), queue wait ${avg(left.flatMap((l) => l.waits)).toFixed(0)} s`);
  const dist = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const l of left) dist[Math.min(8, l.rides)]++;
  console.log('Rides per visit, 0..8+:', dist.join(' / '));
  console.log('Ride       | seats | session | riders / game day | / real minute | wait, s | line now');
  for (const b of world.buildings.values()) {
    if (b.def.category !== 'ride') continue;
    const n = rideIn.get(b.def.id) ?? 0;
    console.log(`${b.def.id.padEnd(10)} | ${String(b.def.capacity).padStart(5)} | ${String(b.def.duration).padStart(6)}s | ${(n / (WATCH / 10 / 4)).toFixed(1).padStart(16)} | ${(n / (WATCH / 600)).toFixed(1).padStart(13)} | ${avg(rideWaits.get(b.def.id) ?? []).toFixed(0).padStart(7)} | ${b.queue.length}`);
  }
} finally {
  await server.close();
}
