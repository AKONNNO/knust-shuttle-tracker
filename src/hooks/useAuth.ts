import { useEffect, useMemo, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import type { Profile, Role } from "@/lib/types";

export interface AuthState {
  session: Session | null;
  profile: Profile | null;
  role: Role | null;
  loading: boolean;
  refreshProfile: () => Promise<void>;
}

// Singleton state to avoid duplicate profile fetch race conditions
let profileFetchController: AbortController | null = null;

export function useAuth(): AuthState {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;

    supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return;
      setSession(data.session);
      // Only set loading=false if no session (profile fetch will handle otherwise)
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession);
      if (!nextSession) setProfile(null);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
      // Cancel any in-flight profile fetch
      profileFetchController?.abort();
      profileFetchController = null;
    };
  }, []);

  useEffect(() => {
    if (!session?.user) {
      setProfile(null);
      setLoading(false);
      return;
    }

    let active = true;
    const controller = new AbortController();
    profileFetchController = controller;
    setLoading(true);

    // Add a timeout to prevent infinite loading
    const timeout = setTimeout(() => {
      if (active) {
        console.warn("[useAuth] Profile fetch timeout, continuing anyway");
        setLoading(false);
      }
    }, 10000);

    supabase
      .from("profiles")
      .select("id, full_name, role, created_at, updated_at")
      .eq("id", session.user.id)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!active) return;
        clearTimeout(timeout);

        if (error) {
          console.error("[useAuth] Profile fetch error:", error.message);
        }

        if (data) {
          setProfile(data as Profile);
        } else {
          // No profile exists yet - this is valid for new users
          // Create a default profile entry
          setProfile({
            id: session.user.id,
            full_name: session.user.email?.split("@")[0] ?? "User",
            role: "student",
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          });
        }
        setLoading(false);
      });

    return () => {
      active = false;
      clearTimeout(timeout);
      if (profileFetchController === controller) {
        profileFetchController = null;
      }
    };
  }, [session]);

  const refreshProfile = async () => {
    const { data } = await supabase.auth.getSession();
    if (!data.session) return;
    const { data: p } = await supabase
      .from("profiles")
      .select("id, full_name, role, created_at, updated_at")
      .eq("id", data.session.user.id)
      .maybeSingle();
    if (p) setProfile(p as Profile);
  };

  const role = useMemo(() => (profile ? profile.role : null), [profile]);

  return { session, profile, role, loading, refreshProfile };
}
