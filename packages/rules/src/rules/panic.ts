/**
 * Panic runs (T206, D300 (6); amends D294, which stays for the destination). Landry, 2026-11-18:
 * "The only device that creates a panic output is the EBDK. All other devices receive a panic
 * from a third party device."
 *
 * - A `P` run on a device of a panic **output** role (`ebdk`) is the EBDK's own run: From the EBDK
 *   To the device a person picks; its far end is never assumed (D294).
 * - A `P` run on any other device is an **input**: From a third-party source — the project's
 *   placeholder `R2g.panic_source` (`Panic source (by others)`, kind `external`), which a person
 *   may change to another placeholder or to an EBDK — To the device. Never the device's own name
 *   as the source.
 * - An input whose source is an EBDK **is** that EBDK's run: one cable, and R2g drafts no second
 *   one for either device (it counts the device's `P` ends, whichever side).
 *
 * Pure: no store, no React.
 */

import type { Role } from '@field-survey/core';

import { DEFAULT_PARAMS, type RuleParams } from '../params';

/** The panic cable code (CLAUDE.md §3). */
export const PANIC_CODE = 'P';

/** The roles whose devices create a panic output (D300 (6)): the EBDK only. */
export const PANIC_OUTPUT_ROLES: readonly Role[] = ['ebdk'];

/** The placeholder kind a panic source is made with (an `external` far end, D26). */
export const PANIC_SOURCE_KIND = 'external';

/** Does a device of this role create a panic output (an EBDK)? */
export function isPanicOutputRole(role: Role | string | null | undefined): boolean {
  return !!role && (PANIC_OUTPUT_ROLES as readonly string[]).includes(role);
}

/** Is a run of `code` on a device of `role` a panic input (a `P` run on anything but an EBDK)? */
export function isPanicInput(code: string | null | undefined, role: Role | string | null | undefined): boolean {
  return code === PANIC_CODE && !isPanicOutputRole(role);
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/**
 * The label of a panic input's source: the project's `R2g.panic_source`; a blank value reads the
 * catalogue default, so an input never falls back to the device's own name.
 */
export function panicSource(params: RuleParams = DEFAULT_PARAMS): string {
  return text(params.get('R2g', 'panic_source')) ?? String(DEFAULT_PARAMS.get('R2g', 'panic_source'));
}
