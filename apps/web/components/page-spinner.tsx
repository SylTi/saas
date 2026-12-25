import { Loader2 } from "lucide-react"

/** Shown in place of an admin page while its data loads. */
export function PageSpinner(): React.ReactElement {
  return (
    <div className="flex items-center justify-center h-64">
      <Loader2 className="h-8 w-8 animate-spin text-primary" />
    </div>
  )
}
