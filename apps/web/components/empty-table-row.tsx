import { TableCell, TableRow } from "@saas/ui/table"

interface EmptyTableRowProps {
  colSpan: number
  children: React.ReactNode
}

/** The only row of a table without data. */
export function EmptyTableRow({ colSpan, children }: EmptyTableRowProps): React.ReactElement {
  return (
    <TableRow>
      <TableCell colSpan={colSpan} className="text-center text-muted-foreground py-8">
        {children}
      </TableCell>
    </TableRow>
  )
}
