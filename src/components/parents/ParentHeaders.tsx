import { Badge } from "@/components/ui/badge";
import { DeleteParentButton } from "./DeleteParentButton";
import { NewParentDialog } from "./NewParentDialog";

// The headings of the Parents pages, with the controls each permission allows. Hiding a
// control is only for the screen: the actions check the same permission themselves.

/** «أولياء الأمور» with «ولي أمر جديد» for `parents.add`. `canWrite`: one branch is chosen. */
export function ParentsPageHeader({ title, canAdd, canWrite }: { title: string; canAdd: boolean; canWrite: boolean }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 id="parents-heading" className="text-2xl font-black">
        {title}
      </h1>
      {canAdd && <NewParentDialog canWrite={canWrite} />}
    </div>
  );
}

/** A family's name, its branch in "All branches", and «امسح ولي الأمر» for `parents.delete`. */
export function ParentPageHeader({
  id,
  name,
  branch,
  canDelete,
}: {
  id: string;
  name: string;
  /** The branch's name, shown in "All branches" only. */
  branch: string | null;
  canDelete: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <h1 className="me-auto text-2xl font-black">
        <bdi>{name}</bdi>
      </h1>
      {branch !== null && (
        <Badge variant="outline">
          <bdi>{branch}</bdi>
        </Badge>
      )}
      {canDelete && <DeleteParentButton id={id} name={name} />}
    </div>
  );
}
