/**
 * R2 — cables (PLAN §6.1, amended by D171 and D172).
 *
 * - R2a: no note is ever auto-filled; a note that contradicts the end's status is a finding.
 * - R2b: the riser governs To; a To text that does not say what the riser says is a finding.
 * - R2c / R2d: **retired** (T199, D289, D290): they draft nothing. Being a relay panel, an NSPS
 *   or a rack gives a device no cable: what a device takes comes from its library type and the
 *   accessories it carries (R2g, `library.ts`), and the texts these two wrote by role are now
 *   R2g's per-code settings. Both stay registered, so the engine supersedes an open draft an
 *   earlier version raised (a row of an unregistered rule is never touched) and "why?" on a
 *   cable accepted from one still has a text.
 * - R2e: Unison (`unison.ts`, T208, D314): one connection per station and sensor, From the device
 *   To its level's Unison host, and one generic row per host To `Stations & Sensors`; **drafts**
 *   (`cable` proposals, D173).
 * - R2f: nothing is copied between ends (D171); an unsurveyed end stays empty (`Unsurveyed`).
 *   An end on an out-of-scope level, or whose far end is, is offered `Not started` (D171).
 *
 * R2e's host row To text and starting status, and R2f's status, are rule parameters (T102,
 * `../params.ts`).
 */

import { riserCheck } from '@field-survey/core';

import { statusParam } from '../params';
import type { Rule, RuleContext } from '../rule';
import type { CableEndRow, LevelRow } from '../snapshot';
import { cableOf, endLabel, endLevel, endPlaceholder, noteHas, str, subjectOfEnd, takesKits } from './shared';

// ------------------------------------------------------------------ R2a

export const R2a: Rule = {
  id: 'R2a',
  title: 'Note matches status',
  text: 'Notes are never auto-filled (D172). "Not run" goes with `Not installed`, "Run, not terminated" with `Issue`, "no term kit" with a cable that takes termination kits (R4b, D213); a note that says otherwise is flagged.',
  run(ctx) {
    for (const e of ctx.index.cableEnd.values()) {
      const note = str(e.note);
      if (!note) continue;
      const code = cableOf(ctx, e)?.cable ?? null;
      const status = e.status ?? 'Unsurveyed';
      let problem: string | null = null;
      if (e.status === 'Not installed' && noteHas(note, /run, not terminated/i)) problem = `says "Run, not terminated" but the end is Not installed`;
      else if (e.status !== 'Not installed' && /^not run\b/i.test(note)) problem = `says "Not run" but the end is ${status}`;
      else if (noteHas(note, /no term kit/i) && !takesKits(ctx, cableOf(ctx, e))) problem = `says "no term kit" but this ${code ?? ''} cable takes no termination kits`.replace('  ', ' ');
      if (problem) ctx.find({ subject: subjectOfEnd(ctx, e), message: `${endLabel(ctx, e)}: the note ${problem}` });
    }
  },
};

// ------------------------------------------------------------------ R2b

export const R2b: Rule = {
  id: 'R2b',
  title: 'To matches the riser',
  text: 'The riser governs To (R2). A To text that does not say what the riser label says is flagged; the note may keep the alternate guess.',
  run(ctx) {
    for (const cable of ctx.index.cable.values()) {
      const label = str(cable.riser_to_label);
      if (!label) continue;
      const ends = (ctx.index.endsByCable.get(cable.id) ?? []).slice().sort((a, b) => a.side.localeCompare(b.side));
      const end = ends.find((e) => e.side === 'A' && str(e.to_text)) ?? ends.find((e) => str(e.to_text));
      if (!end) continue;
      const check = riserCheck(label, end.to_text);
      if (check.state === 'differs') {
        ctx.find({ subject: subjectOfEnd(ctx, end), message: `${endLabel(ctx, end)}: To "${end.to_text}" does not match the riser "${label}"` });
      }
    }
  },
};

// ------------------------------------------------------------------ R2c / R2d (retired), R2e (Unison: `unison.ts`)

/** Retired (T199, D289, D290): drafts nothing; registered so its old open drafts are superseded. */
export const R2c: Rule = {
  id: 'R2c',
  title: 'Relay panel library cables (retired)',
  text: 'Retired (D289, D290): being a relay panel gives a device no cable. A 0-10V or panic run comes from the device\'s library type or an accessory it carries (R2g); a panic run\'s far end is a device a person picks (D294).',
  run() {},
};

/** Retired (T199, D290): drafts nothing; registered so its old open drafts are superseded. */
export const R2d: Rule = {
  id: 'R2d',
  title: '120V library cable (retired)',
  text: 'Retired (D290): being an NSPS or an equipment rack gives a device no cable. Its 120V feed comes from its library type or the power supply it carries (R2g, D288, D291).',
  run() {},
};

export { R2e } from './unison';

// ------------------------------------------------------------------ R2f

function outOfScope(level: LevelRow | null): boolean {
  return !!level && !level.in_scope;
}

export const R2f: Rule = {
  id: 'R2f',
  title: 'Unsurveyed end',
  text: 'Nothing is copied from the other end (D171): an unsurveyed end stays empty (`Unsurveyed`) until someone surveys it. A run to or on an out-of-scope level is `Not started`, offered as a draft.',
  run(ctx) {
    for (const e of ctx.index.cableEnd.values()) {
      if (e.status != null) continue;
      const level = endLevel(ctx, e);
      let why: string | null = null;
      if (outOfScope(level)) why = `Level ${level!.level} is out of scope; it will not be surveyed.`;
      else {
        const other = ctx.index.otherEnd(e);
        const farLevel = other ? endLevel(ctx, other) : null;
        const farPlaceholder = other ? endPlaceholder(ctx, other) : null;
        if (outOfScope(farLevel)) why = `The far end is on Level ${farLevel!.level}, out of scope.`;
        else if (farPlaceholder?.kind === 'level_not_in_scope') why = `The far end "${farPlaceholder.label}" is out of scope.`;
      }
      if (!why) continue;
      propose(ctx, e, why);
    }
  },
};

function propose(ctx: RuleContext, e: CableEndRow, why: string): void {
  const now = statusParam(ctx.params, 'R2f', 'status');
  if (!now) return; // set to "no status": nothing to offer
  ctx.propose({
    subject: subjectOfEnd(ctx, e),
    kind: 'status',
    payload: { now, extra: { status_source: 'derived' } },
    inputs: { status: e.status, why },
    params: [['R2f', 'status']],
    why: `${endLabel(ctx, e)}: ${why}`,
  });
}
