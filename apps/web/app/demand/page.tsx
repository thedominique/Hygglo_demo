import type { Metadata } from "next";
import { LocalDemandBoard } from "../../components/local-demand-board";

// Private, per-account aggregates: never prerendered or cached.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Demo dashboard | Dominique Demo" };
export default function DemandPage() { return <LocalDemandBoard />; }
