import { useEffect, useRef, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  Bus,
  Smartphone,
  Plus,
  Check,
  ArrowUpRight,
  Download,
  X,
} from "lucide-react";

// Permanent "stop showing this" flag (localStorage) vs. the once-per-session gate.
const DISMISS_KEY = "knust-shuttle-a2hs-dismissed";
const SESSION_SHOWN_KEY = "knust-shuttle-a2hs-shown-session";

type Platform = "ios" | "android" | "desktop";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

function getPlatform(): Platform {
  const ua = navigator.userAgent;
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (isIOS) return "ios";
  if (/Android/.test(ua)) return "android";
  return "desktop";
}

const STEPS: Record<Platform, { icon: typeof Smartphone; title: string }[]> = {
  ios: [
    { icon: ArrowUpRight, title: "Tap the Share button in Safari's toolbar" },
    { icon: Plus, title: "Scroll down and tap “Add to Home Screen”" },
    { icon: Check, title: "Tap “Add” in the top-right corner" },
  ],
  android: [
    { icon: Download, title: "Tap the ⋮ menu in the top-right of your browser" },
    { icon: Plus, title: "Choose “Add to Home screen”" },
    { icon: Check, title: "Tap “Install” to place it on your home screen" },
  ],
  desktop: [
    { icon: Download, title: "Look for the install icon at the end of the address bar" },
    { icon: Plus, title: "Click “Install” and confirm" },
    { icon: Check, title: "Open KNUST Shuttle from your app launcher anytime" },
  ],
};

function PhoneMockup() {
  return (
    <div className="relative mx-auto w-[178px]">
      {/* Phone frame */}
      <div className="rounded-[2rem] border-[6px] border-[#12331F] bg-[#0E3B26] p-2 shadow-[0_24px_50px_-18px_rgba(15,60,40,0.6)]">
        <div className="overflow-hidden rounded-[1.5rem] bg-[#FBF9F1]">
          {/* Status bar */}
          <div className="flex items-center justify-between px-4 pt-3 pb-2 text-[8px] font-bold text-[#12331F]">
            <span>9:41</span>
            <span className="h-2.5 w-8 rounded-full bg-[#12331F]" />
          </div>
          {/* App title */}
          <div className="flex items-center gap-1.5 px-3 pb-2">
            <span className="grid h-5 w-5 place-items-center rounded-md bg-primary text-primary-foreground">
              <Bus className="h-3 w-3" />
            </span>
            <span className="text-[9px] font-extrabold">KNUST Shuttle</span>
          </div>
          {/* Mini map */}
          <div className="relative mx-auto h-[120px] w-[150px] overflow-hidden rounded-xl bg-[#DFEAD8]">
            <div className="absolute left-0 right-0 top-1/3 h-1.5 -rotate-3 rounded-full bg-[#FAF7EE]" />
            <div className="absolute left-0 right-0 top-2/3 h-1.5 rotate-2 rounded-full bg-[#FAF7EE]" />
            <div className="absolute bottom-0 left-6 top-0 w-1.5 -rotate-12 rounded-full bg-[#FAF7EE]" />
            <div className="absolute left-[12%] top-[14%] h-8 w-6 rounded-md bg-[#E5C3B6]/80" />
            <div className="absolute left-[52%] top-[10%] h-9 w-7 rounded-md bg-[#E2BEB2]/70" />
            <div className="absolute left-[60%] bottom-[12%] h-7 w-9 rounded-md bg-[#E5C3B6]/70" />
            <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
              <span className="grid h-7 w-7 place-items-center rounded-xl bg-primary text-primary-foreground shadow-lg rotate-12">
                <Bus className="h-4 w-4 -rotate-12" />
              </span>
            </div>
            <span className="absolute right-2 top-2 rounded-full bg-white/90 px-1.5 py-0.5 text-[7px] font-bold text-emerald-800 shadow">
              · 2 min
            </span>
          </div>
          {/* Bottom card row */}
          <div className="flex gap-1.5 p-3">
            <div className="flex-1 rounded-lg bg-white p-2 shadow-sm">
              <div className="h-1.5 w-3/4 rounded-full bg-muted" />
              <div className="mt-1.5 h-1.5 w-1/2 rounded-full bg-primary/40" />
            </div>
            <div className="flex-1 rounded-lg bg-[#0E3B26] p-2">
              <div className="h-1.5 w-3/4 rounded-full bg-white/30" />
              <div className="mt-1.5 h-1.5 w-1/2 rounded-full bg-[#F5A623]" />
            </div>
          </div>
        </div>
      </div>
      {/* Add-to-home callout */}
      <div className="absolute -right-7 top-6 flex flex-col items-center">
        <div className="flex items-center gap-1 rounded-full bg-[#F5A623] px-2.5 py-1 text-[9px] font-extrabold text-[#3A2606] shadow-md">
          <Plus className="h-3 w-3" />
          Add to Home Screen
        </div>
      </div>
      <div className="absolute -right-2 top-3 h-4 w-4 rotate-45 border-b-2 border-r-2 border-[#F5A623]" />
    </div>
  );
}

export function InstallPrompt() {
  const [open, setOpen] = useState(false);
  const [platform, setPlatform] = useState<Platform>("desktop");
  const installEvent = useRef<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as { standalone?: boolean }).standalone === true;
    if (isStandalone) return;
    // Permanently stopped by the student? Then never show again.
    if (localStorage.getItem(DISMISS_KEY) === "1") return;
    // Already shown earlier in this app session? Then don't repeat it.
    if (sessionStorage.getItem(SESSION_SHOWN_KEY) === "1") return;

    setPlatform(getPlatform());

    const showOnce = () => {
      sessionStorage.setItem(SESSION_SHOWN_KEY, "1");
      setOpen(true);
    };

    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      installEvent.current = e as BeforeInstallPromptEvent;
      setPlatform("android");
      showOnce();
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);

    // Small delay so the popup appears after the entrance animation, not on top of it.
    const t = window.setTimeout(showOnce, 1000);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    };
  }, []);

  const dismissForever = () => {
    localStorage.setItem(DISMISS_KEY, "1");
    setOpen(false);
  };

  const install = async () => {
    const ev = installEvent.current;
    if (ev) {
      installEvent.current = null;
      await ev.prompt();
    }
    setOpen(false);
  };

  const canNativeInstall = Boolean(installEvent.current);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />
        <DialogPrimitive.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[2rem] border border-border/70 bg-background shadow-[0_30px_80px_-20px_rgba(15,60,40,0.55)] outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:slide-in-from-top-[48%] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:slide-out-to-top-[48%]">
          <DialogPrimitive.Title className="sr-only">
            Add KNUST Shuttle to your home screen
          </DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            Follow the steps below to install the KNUST Shuttle app on your device.
          </DialogPrimitive.Description>

          {/* Hero */}
          <div className="relative bg-[#0E3B26] px-6 pb-5 pt-7 text-[#F6EFDD]">
            <div
              className="pointer-events-none absolute inset-0 opacity-20"
              style={{
                backgroundImage:
                  "radial-gradient(circle at 85% 10%, #F5A623 0, transparent 32%), radial-gradient(circle at 10% 90%, #3B8E5F 0, transparent 30%)",
              }}
            />
            <button
              onClick={() => setOpen(false)}
              aria-label="Close"
              className="absolute right-3 top-3 z-10 grid h-8 w-8 place-items-center rounded-full bg-white/10 text-[#F6EFDD]/80 transition hover:bg-white/20 hover:text-[#F6EFDD]"
            >
              <X className="h-4 w-4" />
            </button>
            <p className="relative inline-flex items-center gap-1.5 rounded-full bg-[#F5A623]/15 px-3 py-1 text-[10px] font-extrabold uppercase tracking-widest text-[#F5A623]">
              <Smartphone className="h-3.5 w-3.5" />
              Pro tip
            </p>
            <h3 className="relative mt-2.5 text-xl font-extrabold leading-tight tracking-tight">
              Take the app with you
            </h3>
            <p className="relative mt-1.5 text-[13px] leading-relaxed text-[#F6EFDD]/75">
              Add KNUST Shuttle to your home screen to open the live tracker in
              one tap — just like a native app.
            </p>
          </div>

          {/* Body */}
          <div className="grid gap-5 p-6 sm:grid-cols-[1fr_178px]">
            <div className="order-2 sm:order-1">
              <p className="text-[11px] font-extrabold uppercase tracking-widest text-muted-foreground">
                How to install
              </p>
              <ol className="mt-3 space-y-3">
                {STEPS[platform].map((s, i) => (
                  <li key={i} className="flex items-start gap-3">
                    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
                      <s.icon className="h-4 w-4" />
                    </span>
                    <span className="pt-0.5 text-sm font-medium leading-snug text-foreground/90">
                      {s.title}
                    </span>
                  </li>
                ))}
              </ol>

              {canNativeInstall && (
                <button
                  onClick={install}
                  className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-primary px-4 py-3 text-sm font-bold text-primary-foreground shadow-sm transition hover:bg-primary/90"
                >
                  <Download className="h-4 w-4" />
                  Install app
                </button>
              )}
            </div>

            <div className="order-1 self-center sm:order-2">
              <PhoneMockup />
            </div>
          </div>

          {/* Footer */}
          <div className="flex items-center gap-2 border-t border-border/70 bg-muted/40 px-6 py-4">
            <button
              onClick={dismissForever}
              className="group inline-flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground"
            >
              <span className="grid h-4 w-4 place-items-center rounded border border-muted-foreground/50 group-hover:border-primary group-hover:bg-primary group-hover:text-primary-foreground">
                <Check className="h-3 w-3" />
              </span>
              Don't show this again
            </button>
            <button
              onClick={() => setOpen(false)}
              className="ml-auto rounded-xl bg-[#0E3B26] px-5 py-2.5 text-sm font-bold text-[#F6EFDD] transition hover:bg-[#0E3B26]/90"
            >
              Got it
            </button>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
