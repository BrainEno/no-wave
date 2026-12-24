export type SocialOnboardingInput = Readonly<{
  hasBio: boolean;
  followingCount: number;
  mutualCount: number;
  commentCount: number;
  hasConfiguredDmPreference: boolean;
}>;

export type SocialOnboardingStep = Readonly<{
  id: "bio" | "follow" | "mutual" | "comment" | "dm-pref";
  completed: boolean;
}>;

export type SocialOnboardingStatus = Readonly<{
  steps: readonly SocialOnboardingStep[];
  completedCount: number;
  totalCount: number;
  percent: number;
  isComplete: boolean;
}>;

export function evaluateSocialOnboarding(input: SocialOnboardingInput): SocialOnboardingStatus {
  const steps: SocialOnboardingStep[] = [
    { id: "bio", completed: input.hasBio },
    { id: "follow", completed: input.followingCount > 0 },
    { id: "mutual", completed: input.mutualCount > 0 },
    { id: "comment", completed: input.commentCount > 0 },
    { id: "dm-pref", completed: input.hasConfiguredDmPreference },
  ];
  const completedCount = steps.filter((s) => s.completed).length;
  const totalCount = steps.length;
  return Object.freeze({
    steps: Object.freeze(steps),
    completedCount,
    totalCount,
    percent: Math.round((completedCount / totalCount) * 100),
    isComplete: completedCount === totalCount,
  });
}
