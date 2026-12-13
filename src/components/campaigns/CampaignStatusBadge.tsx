import { Badge } from "@/components/ui/badge";
import type { CampaignStatus } from "@/db/schema/campaigns";

const VARIANT = {
  draft: "secondary",
  sending: "default",
  paused: "outline",
  done: "secondary",
  cancelled: "destructive",
} as const satisfies Record<CampaignStatus, "default" | "secondary" | "outline" | "destructive">;

/** A campaign's state as a chip. */
export function CampaignStatusBadge({ status, label }: { status: CampaignStatus; label: string }) {
  return <Badge variant={VARIANT[status]}>{label}</Badge>;
}
