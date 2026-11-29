import { useEffect, useMemo, useState } from "react";
import { Clock, LoaderCircle, Route as RouteIcon, TrendingUp } from "lucide-react";
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip,
  BarChart, Bar, Cell,
} from "recharts";
import { supabase } from "@/integrations/supabase/client";
import { StatCard } from "./StatCard";
import { routeColor } from "@/lib/routeColors";

interface TripRow {
  id: string;
  started_at: string;
  ended_at: string | null;
  route_id: string | null;
  distance_m: number;
  routes: { name: string } | null;
}

const PRIMARY = "#0e7c41";

export function AnalyticsTab() {
  const [trips, setTrips] = useState<TripRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const since = new Date(Date.now() - 14 * 86400000).toISOString();
    supabase
      .from("trips")
      .select("id, started_at, ended_at, route_id, distance_m, routes(name)")
      .gte("started_at", since)
      .order("started_at")
      .then(({ data, error: err }) => {
        setError(err ? err.message : null);
        if (!err) setTrips((data ?? []) as unknown as TripRow[]);
        setLoading(false);
      });
  }, []);

  const byDay = useMemo(() => {
    const days = Array.from({ length: 14 }, (_, i) => {
      const d = new Date(Date.now() - (13 - i) * 86400000);
      return {
        key: d.toDateString(),
        label: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
        trips: 0,
      };
    });
    for (const t of trips) {
      const day = days.find((x) => x.key === new Date(t.started_at).toDateString());
      if (day) day.trips++;
    }
    return days;
  }, [trips]);

  const byHour = useMemo(() => {
    const hours = Array.from({ length: 24 }, (_, h) => ({
      label: h % 12 === 0 ? "12" + (h < 12 ? "a" : "p") : (h % 12) + (h < 12 ? "a" : "p"),
      trips: 0,
    }));
    for (const t of trips) hours[new Date(t.started_at).getHours()].trips++;
    return hours;
  }, [trips]);

  const byRoute = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of trips) {
      const name = t.routes?.name ?? "Unassigned";
      m.set(name, (m.get(name) ?? 0) + 1);
    }
    return [...m.entries()]
      .map(([name, count]) => ({ name, trips: count }))
      .sort((a, b) => b.trips - a.trips)
      .slice(0, 6);
  }, [trips]);

  const stats = useMemo(() => {
    const total = trips.length;
    const avgDistance = total ? Math.round(trips.reduce((s, t) => s + t.distance_m, 0) / total) : 0;
    const activeDays = byDay.filter((d) => d.trips > 0).length;
    const peak = byHour.reduce((best, h) => (h.trips > best.trips ? h : best), byHour[0]);
    return { total, avgDistance, activeDays, peakLabel: peak.label, peakCount: peak.trips };
  }, [trips, byDay, byHour]);

  if (loading) {
    return (
      <div className="grid place-items-center rounded-3xl border border-border/70 bg-card py-24 text-muted-foreground">
        <LoaderCircle className="h-6 w-6 animate-spin" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-3xl border border-dashed border-border bg-card/60 p-8 text-center text-sm text-destructive">
        Couldn’t load analytics: {error}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        <StatCard icon={TrendingUp} label="Trips (14d)" value={stats.total} />
        <StatCard icon={Clock} label="Peak hour" value={stats.peakLabel} hint={`${stats.peakCount} departures`} accent="text-amber-700 bg-amber-100" />
        <StatCard icon={RouteIcon} label="Avg distance" value={stats.avgDistance ? `${(stats.avgDistance / 1000).toFixed(1)} km` : "—"} hint="per completed trip" />
        <StatCard icon={TrendingUp} label="Active days" value={stats.activeDays} hint="of the last 14" accent="text-blue-700 bg-blue-100" />
      </div>

      <div className="rounded-3xl border border-border/70 bg-card p-5 shadow-sm">
        <div className="mb-3 flex items-center justify-between">
          <p className="text-sm font-bold">Trips per day</p>
          <span className="text-[11px] text-muted-foreground">last 14 days</span>
        </div>
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={byDay} margin={{ top: 6, right: 8, left: -22, bottom: 0 }}>
              <defs>
                <linearGradient id="tripsFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={PRIMARY} stopOpacity={0.35} />
                  <stop offset="100%" stopColor={PRIMARY} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.06)" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={32} />
              <Tooltip cursor={{ fill: "rgba(0,0,0,0.04)" }} />
              <Area type="monotone" dataKey="trips" stroke={PRIMARY} strokeWidth={2.5} fill="url(#tripsFill)" />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="rounded-3xl border border-border/70 bg-card p-5 shadow-sm">
        <div className="mb-3 flex items-center justify-between">
          <p className="text-sm font-bold">Departures by hour</p>
          <span className="text-[11px] text-muted-foreground">when drivers start trips</span>
        </div>
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={byHour} margin={{ top: 6, right: 8, left: -22, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.06)" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} interval={1} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={28} />
              <Tooltip cursor={{ fill: "rgba(0,0,0,0.04)" }} />
              <Bar dataKey="trips" radius={[6, 6, 0, 0]} fill={PRIMARY} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="rounded-3xl border border-border/70 bg-card p-5 shadow-sm">
        <p className="mb-3 text-sm font-bold">Busiest routes</p>
        {byRoute.length === 0 ? (
          <p className="text-sm text-muted-foreground">No completed trips in this window yet.</p>
        ) : (
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={byRoute} layout="vertical" margin={{ top: 0, right: 16, left: -8, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.06)" horizontal={false} />
                <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                <YAxis type="category" dataKey="name" width={120} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                <Tooltip cursor={{ fill: "rgba(0,0,0,0.04)" }} />
                <Bar dataKey="trips" radius={[0, 6, 6, 0]}>
                  {byRoute.map((r, i) => (
                    <Cell key={r.name} fill={routeColor(i)} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </div>
  );
}
