const PREFIX = 'twiggy_genie_personalization:';

/**
 * Stores ONLY the user's non-sensitive UI preference for enabling/disabling
 * past-order preference personalization. JWT tokens are never stored here.
 */
export function loadPersonalizationEnabled(userId: string): boolean {
  if (typeof window === 'undefined' || !userId) return true;
  try {
    const raw = window.localStorage.getItem(`${PREFIX}${userId}`);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function savePersonalizationEnabled(userId: string, enabled: boolean): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    window.localStorage.setItem(`${PREFIX}${userId}`, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}
