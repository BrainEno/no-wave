import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canModerateReadingClub,
  evaluateJoinReadingClub,
  type ReadingClubSpec,
} from './reading-club-policy.ts';

test('evaluateJoinReadingClub enforces capacity, invite-only, subscriber-only, and archived gates', () => {
  const club: ReadingClubSpec = {
    clubId: 'club-1',
    hostUserId: 'host-1',
    moderatorUserIds: ['mod-1'],
    memberUserIds: ['host-1', 'm-1'],
    invitedUserIds: ['u-invited'],
    visibility: 'invite_only',
    maxMembers: 3,
    slowModeSeconds: 60,
    archived: false,
  };

  assert.equal(evaluateJoinReadingClub(club, 'u-stranger', true).reason, 'INVITE_REQUIRED');
  assert.equal(evaluateJoinReadingClub(club, 'u-invited', false).allowed, true);
  assert.equal(
    evaluateJoinReadingClub({ ...club, maxMembers: 2 }, 'u-invited', true).reason,
    'CLUB_AT_CAPACITY',
  );
  assert.equal(
    evaluateJoinReadingClub({ ...club, visibility: 'subscribers_only' }, 'u-free', false).reason,
    'SUBSCRIBER_REQUIRED',
  );
  assert.equal(
    evaluateJoinReadingClub({ ...club, archived: true }, 'u-invited', true).reason,
    'CLUB_ARCHIVED',
  );
  assert.equal(canModerateReadingClub(club, 'mod-1'), true);
  assert.equal(canModerateReadingClub(club, 'm-1'), false);
});
