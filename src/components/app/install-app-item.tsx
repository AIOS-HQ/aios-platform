"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Download } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

/**
 * Minimal subset of the (non-standard) BeforeInstallPromptEvent the install
 * flow relies on. Chrome/Edge fire it when the app is installable; Safari
 * and Firefox never do, in which case this item simply never renders and
 * users install through the browser's own UI instead.
 */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function isAlreadyInstalled(): boolean {
  if (window.matchMedia("(display-mode: standalone)").matches) return true;
  // iOS Safari exposes installed PWAs via navigator.standalone instead.
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/**
 * "Install app" entry for the user menu. Hidden unless the browser has
 * actually offered an install prompt and the app is not already installed —
 * no dead buttons, no unsupported-platform clutter.
 */
export function InstallAppItem() {
  const t = useTranslations("nav");
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    const onBeforeInstallPrompt = (event: Event) => {
      // Already running as an installed app: nothing to offer.
      if (isAlreadyInstalled()) return;
      // Defer the browser's mini-infobar; the menu item is the prompt now.
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setDeferredPrompt(null);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onAppInstalled);
    };
  }, []);

  if (!deferredPrompt) return null;

  return (
    <DropdownMenuItem
      onSelect={() => {
        void (async () => {
          await deferredPrompt.prompt();
          await deferredPrompt.userChoice;
          // The prompt can only be used once; a fresh one may arrive later.
          setDeferredPrompt(null);
        })();
      }}
    >
      <Download className="size-4" aria-hidden="true" />
      {t("installApp")}
    </DropdownMenuItem>
  );
}
