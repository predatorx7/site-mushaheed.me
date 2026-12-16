"use client";

import { useEffect } from "react";
import { getAnalytics, isSupported } from "firebase/analytics";
import { firebaseApp } from "@/lib/firebase";

// Starts Firebase (Google Analytics 4) in the browser only, where supported.
// GA4 records the first page view itself, and its "enhanced measurement"
// (on by default) records later App Router navigations via history changes.
export function FirebaseAnalytics() {
  useEffect(() => {
    isSupported().then((ok) => {
      if (ok) getAnalytics(firebaseApp);
    });
  }, []);

  return null;
}
