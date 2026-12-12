/**
 * The text next to a Wall's name field when `home-core` refused the name (`apps/heimro/CLAUDE.md`
 * → "Error messages"). Walls and Rooms share the name rule, so only the missing name gets a text
 * of its own, with a wall as its example.
 */
import type { ValidationIssue } from '@nordbrise/home-core';

import { roomNameIssueText, type RoomNameIssueTextDeps } from '../rooms/room-name-issue';

/** The text for `issue` of a Wall's name. */
export function wallNameIssueText(issue: ValidationIssue, deps: RoomNameIssueTextDeps): string {
  if (issue.code === 'required') return deps.t('wallName.issue.required');
  return roomNameIssueText(issue, deps);
}
