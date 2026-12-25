/**
 * Backend Reading Club & Margin Salon Policy.
 *
 * Enforces:
 * - Club capacity caps (preventing noisy mega-threads in serious literary seminars)
 * - Invite-only vs. public enrollment gates
 * - Per-member slow-mode posting rate limits
 * - Host/moderator pinning and hide permissions
 */

export type SalonVisibility = 'public' | 'invite_only' | 'subscribers_only';

export interface ReadingClubSpec {
  clubId: string;
  hostUserId: string;
  moderatorUserIds: string[];
  memberUserIds: string[];
  invitedUserIds: string[];
  visibility: SalonVisibility;
  maxMembers: number;
  slowModeSeconds: number;
  archived: boolean;
}

export interface JoinClubDecision {
  allowed: boolean;
  reason?: string;
}

export function evaluateJoinReadingClub(
  club: ReadingClubSpec,
  userId: string,
  isSubscriber: boolean,
): JoinClubDecision {
  if (club.archived) {
    return { allowed: false, reason: 'CLUB_ARCHIVED' };
  }
  if (club.memberUserIds.includes(userId)) {
    return { allowed: true };
  }
  if (club.memberUserIds.length >= club.maxMembers) {
    return { allowed: false, reason: 'CLUB_AT_CAPACITY' };
  }
  if (club.visibility === 'invite_only' && !club.invitedUserIds.includes(userId)) {
    return { allowed: false, reason: 'INVITE_REQUIRED' };
  }
  if (club.visibility === 'subscribers_only' && !isSubscriber) {
    return { allowed: false, reason: 'SUBSCRIBER_REQUIRED' };
  }
  return { allowed: true };
}

export function canModerateReadingClub(club: ReadingClubSpec, userId: string): boolean {
  return club.hostUserId === userId || club.moderatorUserIds.includes(userId);
}
