"use client";

import dynamic from "next/dynamic";

const StudioWorkspace = dynamic(() => import("./StudioWorkspace"), {
  ssr: false,
  loading: () => <div className="p-6 text-sm text-gray-500">Loading Music Studio...</div>,
});

export default function MusicStudioProjectPage() {
  return <StudioWorkspace />;
}
