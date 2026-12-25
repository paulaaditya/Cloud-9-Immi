"use client";

import { Suspense } from "react";
import { MatchesExplorer } from "@/components/MatchesExplorer";

export default function MatchesPage() {
  return (
    <Suspense fallback={null}>
      <MatchesExplorer />
    </Suspense>
  );
}
