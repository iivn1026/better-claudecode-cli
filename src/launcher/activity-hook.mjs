import { recordTurn } from '../data/turn-usage.mjs';
import { readFileSync } from 'node:fs';
import { recordActivity } from '../data/activity.mjs';

// Observation must never veto a tool, a task transition or a session exit.
try {
  const event = JSON.parse(readFileSync(0, 'utf8'));
  const file = process.env.BCC_ACTIVITY_FILE;
  if (file) {
    recordTurn(event, file + '.turn.json');
    recordActivity(event, file);
  }
} catch {}
