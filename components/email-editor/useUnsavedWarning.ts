"use client";

import { useEffect, useRef } from "react";

const MESSAGE = "You have unsaved changes. Leave without saving?";

/**
 * Asks before leaving with unsaved work: closing or reloading the tab, clicking
 * a link in the app, and the browser's Back button. Returns a function that
 * switches the warning off, for use just before a deliberate navigation.
 */
export function useUnsavedWarning(dirty: boolean): () => void {
  const active = useRef(dirty);
  const released = useRef(false);
  active.current = dirty && !released.current;

  // The router reacts to Back before a page can stop it. So while there is
  // unsaved work, keep a spare history entry for this same page: Back then lands
  // here, where we can ask, instead of on the previous page.
  const spareEntry = useRef(false);
  const addSpareEntry = () => {
    window.history.pushState(window.history.state, "", window.location.href);
    spareEntry.current = true;
  };
  useEffect(() => {
    if (dirty && !spareEntry.current && !released.current) addSpareEntry();
  }, [dirty]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!active.current) return;
      e.preventDefault();
      e.returnValue = "";
    };
    const onClick = (e: MouseEvent) => {
      if (!active.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const link = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || link.origin !== window.location.origin) return;
      if (window.confirm(MESSAGE)) {
        active.current = false;
        released.current = true;
      } else {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const onPopState = () => {
      if (!spareEntry.current) return;
      spareEntry.current = false;
      if (active.current && !window.confirm(MESSAGE)) {
        addSpareEntry();
        return;
      }
      active.current = false;
      released.current = true;
      window.history.back();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPopState);
    };
  }, []);

  return () => {
    active.current = false;
    released.current = true;
  };
}
