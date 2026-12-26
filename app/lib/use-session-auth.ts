"use client";

import { useEffect, useState } from "react";

type SessionUser = {
  userId: string;
  email?: string;
  fullName?: string;
  avatarUrl?: string;
};

type AuthState = {
  isLoaded: boolean;
  isSignedIn: boolean;
  user: SessionUser | null;
};

/** Account that this page was loaded for. */
let pageUserId: string | null = null;
let watching = false;

/**
 * Another tab can sign in with a different account while this page stays open,
 * and the Back button can restore a page of the previous account. Everything on
 * the page then belongs to the wrong person, so it is loaded again.
 */
async function reloadIfAccountChanged() {
  if (!pageUserId) return;
  try {
    const res = await fetch('/api/auth/session', { cache: 'no-store' });
    const userId = res.ok ? (await res.json())?.user?.userId : null;
    if (userId && userId !== pageUserId) window.location.reload();
  } catch {
    // Offline: checked again on the next focus.
  }
}

function watchAccount(userId: string) {
  pageUserId ??= userId;
  if (watching) return;
  watching = true;
  window.addEventListener('focus', reloadIfAccountChanged);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void reloadIfAccountChanged();
  });
}

export function useSessionAuth(): AuthState {
  const [state, setState] = useState<AuthState>({
    isLoaded: false,
    isSignedIn: false,
    user: null,
  });

  useEffect(() => {
    let mounted = true;

    fetch('/api/auth/session', { cache: 'no-store' })
      .then(async (res) => {
        if (!mounted) return;
        const data = await res.json();
        if (data?.user?.userId) watchAccount(data.user.userId);
        setState({
          isLoaded: true,
          isSignedIn: !!data?.authenticated,
          user: data?.authenticated ? data.user : null,
        });
      })
      .catch(() => {
        if (!mounted) return;
        setState({
          isLoaded: true,
          isSignedIn: false,
          user: null,
        });
      });

    return () => {
      mounted = false;
    };
  }, []);

  return state;
}
