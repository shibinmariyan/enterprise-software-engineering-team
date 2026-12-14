import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from './storage.mjs';
import * as tickets from './tickets.mjs';

// Call under the project runner lock before a new producer changes this ticket.
// Inspect inactive runs too: terminal delivery may have failed after ACTIVE cleared.
export function assertTicketReconciled(runsRoot, ticket) {
  if (!tickets.ID.test(ticket)) throw new Error('Invalid outbox ticket id.');
  let root;
  try { root = fs.lstatSync(runsRoot); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  if (!root.isDirectory()) throw new Error('Unsafe ticket outbox runs directory.');
  for (const name of fs.readdirSync(runsRoot).sort()) {
    if (!/^[A-Za-z0-9-]+$/.test(name) || name === 'ACTIVE') continue;
    const dir = path.join(runsRoot, name), info = fs.lstatSync(dir);
    if (info.isFile()) continue;
    if (!info.isDirectory()) throw new Error(`Unsafe run directory ${name}; inspect before changing tickets.`);
    const file = path.join(dir, 'run.json');
    let stat;
    try { stat = fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    if (!stat.isFile()) throw new Error(`Unsafe run state ${name}; inspect before changing tickets.`);
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (state.ticket !== ticket) continue;
    const queue = state.ticketOutbox || [];
    if (!Array.isArray(queue) || queue.length) throw new Error(`Ticket ${ticket} has pending delivery in run ${name}. Inspect and run sync-tickets ${name} before starting another run or changing this ticket.`);
  }
}

// Saved with the state transition, then delivered after its journal commits.
// Delivery IDs bridge a crash after a ticket append but before acknowledgement.
export function enqueueTicket(state, event) {
  if (!state.ticket) return;
  if (!tickets.ID.test(state.ticket)) throw new Error('Invalid outbox ticket id.');
  const queue = state.ticketOutbox || [];
  if (!Array.isArray(queue) || queue.length >= 1000) throw new Error('Ticket outbox is invalid or full; reconcile ticket delivery before continuing.');
  state.ticketOutbox = [...queue, { deliveryId: crypto.randomUUID(), ticket: state.ticket, event }];
}
export function flushTicketOutbox(project, dir) {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('Unsafe ticket outbox directory.');
  const file = path.join(dir, 'run.json');
  if (!fs.lstatSync(file).isFile()) throw new Error('Unsafe ticket outbox state.');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  const queue = state.ticketOutbox || [];
  if (!Array.isArray(queue) || queue.length > 1000 || queue.some(item => !item || typeof item.deliveryId !== 'string'
      || !/^[a-f0-9-]{36}$/.test(item.deliveryId) || item.ticket !== state.ticket || !tickets.ID.test(item.ticket)
      || !item.event || typeof item.event !== 'object' || Array.isArray(item.event)
      || item.event.deliveryId !== undefined || item.event.run !== state.id)) throw new Error('Invalid ticket outbox; inspect before retrying.');
  for (const item of queue) tickets.record(project, item.ticket, { ...item.event, deliveryId: item.deliveryId });
  if (queue.length) { state.ticketOutbox = []; writeJsonAtomic(file, state); }
  return state;
}
