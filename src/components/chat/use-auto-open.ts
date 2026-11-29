"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Open while working, closed once done, until the person opens or closes it themselves. From then
 * on it stays as they left it: new steps streaming in never fold it away again.
 */
export function useAutoOpen(working: boolean) {
  const [open, setOpenState] = useState(working);
  const touched = useRef(false);
  const wasWorking = useRef(working);
  useEffect(() => {
    if (!touched.current) {
      if (!wasWorking.current && working) setOpenState(true);
      if (wasWorking.current && !working) setOpenState(false);
    }
    wasWorking.current = working;
  }, [working]);
  const setOpen = useCallback((next: boolean) => {
    touched.current = true;
    setOpenState(next);
  }, []);
  return [open, setOpen] as const;
}
