import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import type { Role } from "@/lib/types";
import { roleHome } from "@/lib/roles";
import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";

interface ProtectedRouteProps {
  /** Roles allowed to view this route. Leave undefined for any signed-in user. */
  roles?: Role[];
  children: React.ReactNode;
}

function FullScreenLoader() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-background">
      <div className="w-14 h-14 rounded-2xl bg-primary/10 border border-primary/20 grid place-items-center">
        <LoaderCircle className="h-7 w-7 animate-spin text-primary" />
      </div>
      <p className="text-sm font-medium text-muted-foreground">Loading your campus transit…</p>
    </div>
  );
}

function FullScreenError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-4 bg-background px-6">
      <p className="text-sm font-medium text-destructive">{message}</p>
      <button
        onClick={onRetry}
        className="text-sm font-semibold text-primary underline-offset-4 hover:underline"
      >
        Try again
      </button>
    </div>
  );
}

export function ProtectedRoute({ roles, children }: ProtectedRouteProps) {
  const { session, role, loading, refreshProfile } = useAuth();
  const location = useLocation();
  const [error, setError] = useState<string | null>(null);
  const [stuckCount, setStuckCount] = useState(0);

  // Detect if loading is stuck (has been loading for too long)
  useEffect(() => {
    if (!loading) {
      setStuckCount(0);
      setError(null);
      return;
    }

    const timer = setTimeout(() => {
      setStuckCount((c) => {
        if (c >= 2) {
          // Been stuck for ~20s, show error
          setError("Profile is taking too long to load. Please try again.");
          return c;
        }
        return c + 1;
      });
    }, 10000);

    return () => clearTimeout(timer);
  }, [loading]);

  if (error) {
    return <FullScreenError message={error} onRetry={() => {
      setError(null);
      refreshProfile();
    }} />;
  }

  if (loading) return <FullScreenLoader />;

  if (!session) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  if (roles && role && !roles.includes(role)) {
    return <Navigate to={roleHome(role)} replace />;
  }

  // Session exists but the profile hasn't loaded a role yet; wait a beat.
  if (roles && !role) return <FullScreenLoader />;

  return <>{children}</>;
}
