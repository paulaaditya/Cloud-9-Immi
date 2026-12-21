"use client";

import { Suspense } from "react";
import { EventsExplorer } from "@/components/EventsExplorer";

export default function EventsPage() {
  return (
    <Suspense fallback={null}>
      <EventsExplorer />
    </Suspense>
  );
}
