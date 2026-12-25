"use client";

import React from "react";
import { AppShell } from "../../components/AppShell";

export default function StatsLayout({ children }: { children: React.ReactNode }) {
  return <AppShell persistent>{children}</AppShell>;
}
