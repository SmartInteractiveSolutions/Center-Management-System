import { LogOutIcon } from "lucide-react";
import { logout } from "@/app/actions/session";
import { Button } from "@/components/ui/button";

/** Posts to the `logout` server action; works without JavaScript. */
export function LogoutButton({ label }: { label: string }) {
  return (
    <form action={logout}>
      <Button type="submit" variant="outline">
        <LogOutIcon data-icon="inline-start" className="rtl:rotate-180" />
        {label}
      </Button>
    </form>
  );
}
