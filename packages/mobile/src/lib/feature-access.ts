import { useAuth } from "@/auth/AuthProvider";

/**
 * Who sees the features still behind a gate, the web's lib/feature-access.
 * Financial scenarios and Suggestions are admin only for now: to open one to
 * everyone, return true for it here. The API is not gated, only the app.
 */
export interface FeatureAccess {
  canSeeScenarios: boolean;
  canSeeSuggestions: boolean;
}

export function featureAccess(user: { isAdmin?: boolean } | null | undefined): FeatureAccess {
  const admin = !!user?.isAdmin;
  return { canSeeScenarios: admin, canSeeSuggestions: admin };
}

export function useFeatureAccess(): FeatureAccess {
  return featureAccess(useAuth().user);
}
