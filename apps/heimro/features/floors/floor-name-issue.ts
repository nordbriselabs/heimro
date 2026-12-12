/**
 * The text next to a Floor's name field when `home-core` refused the name (`apps/heimro/CLAUDE.md`
 * → "Error messages"). Floors and Rooms share the name rule, so only the missing name gets a text
 * of its own, with a floor as its example.
 */
import type { ValidationIssue } from '@nordbrise/home-core';

import { roomNameIssueText, type RoomNameIssueTextDeps } from '../rooms/room-name-issue';

/** The text for `issue` of a Floor's name. */
export function floorNameIssueText(issue: ValidationIssue, deps: RoomNameIssueTextDeps): string {
  if (issue.code === 'required') return deps.t('floorName.issue.required');
  return roomNameIssueText(issue, deps);
}
